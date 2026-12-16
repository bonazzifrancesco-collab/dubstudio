// Orchestratore del doppiaggio (lato browser).
//   1) estrazione audio (ffmpeg.wasm, 16 kHz mono + traccia originale)
//   2) riconoscimento voce (Whisper via Groq, fallback Gemini) in chunk da 3 min
//   3) traduzione in italiano (LLM BYOK, fallback tra i provider)
//   4) sintesi voci italiane Neural (Edge, gratuito) con durata misurata
//   5) mix: voce sopra musica/effetti originali (ducking) + mux video + SRT

import { mapLimit, probeDurationMs, synthesizeBatch, synthesizeVoice } from "./tts";
import { mergeAdjacent, normalizeForSpeech, translateCues } from "./ai";
import {
  buildSrt,
  extractAudio,
  extractOriginalAudio,
  getFFmpeg,
  mixDubbing,
  mp3ToWav,
  muxToMp4,
  planMix,
  splitAudioByTime,
  wrapLines,
  type MediaInfo,
} from "./pipeline";
import type { Cue } from "./types";

export const CHUNK_MS = 3 * 60_000;

export type Phase = "extract" | "transcribe" | "translate" | "tts" | "mix" | "render";

export interface RunOptions {
  jobId: string;
  title: string;
  file: File;
  media: MediaInfo;
  voice: string;
  /** null = voci generate solo con il WebSocket del browser */
  keys: Partial<Record<"groq" | "gemini", string>>;
  duckDb: number;
  originalVolume: number;
  /** salva i risultati intermedi quando ci sono (es. solo SRT) */
  onSaveCues?: (cues: Cue[], srt: string) => Promise<void>;
}

export interface EmitFn {
  (u: { stage: Phase; progress: number; note?: string }): void;
}

export interface CuesOutput {
  cues: Cue[];
  srt: string;
}

export interface FullOutput extends CuesOutput {
  videoMp3: Blob;
}

export interface RenderOutput {
  videoFull: Blob;
}

class AbortedError extends Error {
  constructor() {
    super("Operazione annullata.");
  }
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new AbortedError();
}

// ---------------------------------------------------------------- fasi

export async function extractPhase(o: RunOptions, emit: EmitFn, signal?: AbortSignal) {
  emit({ stage: "extract", progress: 0.02, note: "Carico il motore video (ffmpeg.wasm, ~32 MB la prima volta)…" });
  await getFFmpeg();
  check(signal);
  emit({ stage: "extract", progress: 0.05, note: "Estraggo l'audio per il riconoscimento (16 kHz mono)…" });
  const isMp3 = o.file.type === "audio/mpeg" || /\.mp3$/i.test(o.file.name);
  const { audio } = await extractAudio(o.file, o.file.name, { preserveMp3: isMp3, signal }, (p) =>
    emit({ stage: "extract", progress: 0.05 + p * 0.25 }),
  );
  check(signal);
  emit({ stage: "extract", progress: 0.3, note: "Decodifico la traccia originale (musica, effetti, ambiente)…" });
  let original: Blob | null = null;
  try {
    original = (await extractOriginalAudio(o.file, o.file.name, true, signal)).blob;
  } catch {
    original = null; // video senza audio
  }
  emit({ stage: "extract", progress: 0.4, note: "Audio pronto." });
  return { audio, original };
}

export async function transcribePhase(
  o: RunOptions,
  audio: Blob,
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<CuesOutput> {
  const from = 0.42;
  const to = 0.55;

  // L'audio viene diviso in blocchi da 2 minuti con i TEMPI reali (prima si
  // tagliava per byte: i "pezzi" duravano decine di minuti e ogni richiesta
  // veniva rifiutata). Più blocchi viaggiano insieme in una sola richiesta:
  // meno chiamate = molto meno rischio di sforare i limiti gratuiti.
  emit({ stage: "transcribe", progress: from, note: "Preparo l'audio per il riconoscimento…" });
  const segmentsStarted = Date.now();
  const segments = await splitAudioByTime(audio, SEGMENT_MS, signal, (p) =>
    emit({
      stage: "transcribe",
      progress: from,
      note: `Preparo l'audio (${Math.round(p * 100)}%)… ${Math.round((Date.now() - segmentsStarted) / 1000)} s`,
    }),
  );
  const groups = packGroups(segments.map((s) => s.audio), MAX_BYTES_PER_REQUEST);
  const results: Cue[][] = new Array(segments.length).fill([]);
  const segIndex = new Map<Blob, number>(segments.map((s, i) => [s.audio, i]));
  let parcels = 0;
  let done = 0;
  let total = segments.length;

  emit({
    stage: "transcribe",
    progress: from,
    note: `Riconoscimento voce: ${segments.length} blocchi in ${groups.length} richieste…`,
  });

  await mapLimit(groups, 2, async (group) => {
    check(signal);
    const first = segIndex.get(group[0]) ?? 0;
    const blobs = new FormData();
    group.forEach((b, k) => blobs.append(`audio${k}`, b, `part${k}.mp3`));
    blobs.append("provider", "auto");
    blobs.append("offsetMs", String(segments[first].startMs));
    blobs.append("keys", JSON.stringify(o.keys));

    const sizeMb = (group.reduce((n, b) => n + b.size, 0) / (1024 * 1024)).toFixed(1);
    /** Invia il pacchetto; se il motore e' saturo (429) aspetta e riprova. */
    const ask = async (blobsToSend: FormData, where = "Richiesta") => {
      let waited = 0;
      for (let attempt = 1; ; attempt++) {
        const res = await fetch("/api/transcribe", { method: "POST", body: blobsToSend, signal }).catch((e) => {
          throw new Error(`Rete: ${(e as Error).message}`);
        });
        const data = (await res.json().catch(() => ({}))) as {
          cues?: Cue[];
          segmentsReturned?: number;
          error?: string;
          code?: string;
          retryAfterMs?: number;
          waitedMs?: number;
        };
        waited += data.waitedMs || 0;
        if (res.status !== 429) return { res, data, waited };

        // Limite gratuito (Groq: 10 richieste/minuto): non e' un errore da
        // mostrare, e' un'attesa. Il server usa i suoi 60 s; oltre, aspetto qui.
        const waitMs = Math.min(
          Math.max(data.retryAfterMs || Number(res.headers.get("retry-after")) * 1000 || 0, 15_000) + 1_000,
          5 * 60_000,
        );
        if (attempt >= 14) throw new Error(`Limite gratuito del motore AI ancora attivo. ${data.error || ""}`);
        const until = Date.now() + waitMs;
        while (Date.now() < until) {
          check(signal);
          const left = Math.ceil((until - Date.now()) / 1000);
          emit({
            stage: "transcribe",
            progress: from + (done / Math.max(1, total)) * (to - from),
            note:
              `Limite gratuito di Groq raggiunto (10 richieste/minuto): riprendo da solo tra ${left} s. ` +
              `${where} ${parcels + 1}/${groups.length} · ${done}/${total} parti già fatte e salvate.`,
          });
          await new Promise((r) => setTimeout(r, 1_000));
        }
        emit({
          stage: "transcribe",
          progress: from + (done / Math.max(1, total)) * (to - from),
          note: "Riprendo il riconoscimento voce…",
        });
        waited += waitMs;
      }
    };

    const { res, data } = await ask(blobs);

    // 413 = richiesta troppo grande per il server: dimezzo il pacchetto e
    // riprovo. Prima questo caso fermava tutto il doppiaggio.
    if (res.status === 413 && group.length > 1) {
      const half = Math.ceil(group.length / 2);
      const halves = [group.slice(0, half), group.slice(half)].filter((g) => g.length);
      for (const part of halves) {
        const fd = new FormData();
        const firstOfPart = segIndex.get(part[0]) ?? 0;
        part.forEach((b, k) => fd.append(`audio${k}`, b, `part${k}.mp3`));
        fd.append("provider", "auto");
        fd.append("offsetMs", String(segments[firstOfPart].startMs));
        fd.append("keys", JSON.stringify(o.keys));
        const r = await ask(fd, "Parte");
        if (!r.res.ok) throw new Error(r.data.error || `HTTP ${r.res.status}`);
        if (Array.isArray(r.data.cues)) results[firstOfPart] = r.data.cues;
        done += r.data.segmentsReturned ?? part.length;
      }
      parcels++;
      emit({
        stage: "transcribe",
        progress: from + (done / Math.max(1, total)) * (to - from),
        note: `Riconosciute ${done}/${total} parti di audio (richiesta ${parcels}/${groups.length}).`,
      });
      return;
    }
    if (res.status === 413) {
      throw new Error(
        `Richiesta troppo grande per il server (${sizeMb} MB). L'audio viene diviso in blocchi più piccoli: riprova.`,
      );
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const returned = data.segmentsReturned ?? group.length;
    if (Array.isArray(data.cues)) {
      // i cue arrivano già assoluti (offset gestito dal server)
      results[first] = data.cues;
      for (let k = 1; k < returned; k++) results[first + k] = [];
      done += returned;
    } else {
      done += group.length;
      total = Math.max(total, done);
    }
    parcels++;
    emit({
      stage: "transcribe",
      progress: from + (done / Math.max(1, total)) * (to - from),
      note: `Riconosciute ${done}/${total} parti di audio (richiesta ${parcels}/${groups.length}).`,
    });
  });

  check(signal);
  const all = results.flat().sort((a, b) => a.start - b.start);
  const cues = mergeAdjacent(all);
  if (!cues.length) throw new Error("Nessun parlato riconosciuto: il video non contiene voci?");
  const srt = buildSrt(cues);
  emit({ stage: "transcribe", progress: to, note: `${cues.length} battute riconosciute.` });
  return { cues, srt };
}

/** Blocco audio per il riconoscimento: 2 minuti (dentro i tempi di Vercel). */
export const SEGMENT_MS = 120_000;
/** Peso massimo per richiesta (base64 in JSON resta sotto i 4,5 MB di Vercel). */
const MAX_BYTES_PER_REQUEST = 5.5 * 1024 * 1024;

/** Raggruppa i blocchi in "pacchetti" che stanno nel limite di peso. */
function packGroups(items: Blob[], maxBytes: number): Blob[][] {
  const groups: Blob[][] = [];
  let cur: Blob[] = [];
  let size = 0;
  for (const b of items) {
    if (cur.length && size + b.size > maxBytes) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(b);
    size += b.size;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export async function translatePhase(o: RunOptions, cues: Cue[], emit: EmitFn, signal?: AbortSignal): Promise<CuesOutput> {
  const texts = await translateCues({
    cues,
    engine: "auto",
    keys: o.keys,
    context: `Il video s'intitola "${o.title}". Lingua di destinazione: italiano.`,
    onProgress: (d, t) => emit({ stage: "translate", progress: 0.55 + (d / Math.max(1, t)) * 0.1, note: `Traduzione: ${d}/${t} righe` }),
    onNote: (note) => emit({ stage: "translate", progress: 0.55, note }),
  });
  check(signal);
  const out = cues.map((c, i) => ({ ...c, original: c.original || c.text, text: normalizeForSpeech(texts[i] || c.text) }));
  const srt = buildSrt(out);
  if (o.onSaveCues) await o.onSaveCues(out, srt).catch(() => {});
  emit({ stage: "translate", progress: 0.65, note: "Traduzione completata." });
  return { cues: out, srt };
}

export async function ttsPhase(o: RunOptions, cues: Cue[], emit: EmitFn, signal?: AbortSignal): Promise<Blob> {
  // 8 frasi per richiesta: e' il massimo accettato da /api/tts (oltre, il
  // server risponde con un JSON troncato). Non alzarlo senza cambiare il server.
  const BATCH = 6;
  const groups: number[][] = [];
  for (let i = 0; i < cues.length; i += BATCH) groups.push(Array.from({ length: Math.min(BATCH, cues.length - i) }, (_, k) => i + k));
  const wavs: Blob[] = new Array(cues.length);
  let done = 0;
  let failed = 0;
  const reported = (extra = "") => `Sintesi voce (${done}/${cues.length})…${extra}`;

  await mapLimit(groups, 4, async (idx) => {
    check(signal);
    emit({ stage: "tts", progress: 0.66 + ((done / Math.max(1, cues.length)) * 0.2), note: reported() });
    const audios = await synthesizeBatch(idx.map((i) => cues[i].text), o.voice, 1);
    for (let k = 0; k < idx.length; k++) {
      const cue = cues[idx[k]];
      let mp3: Uint8Array | null = audios[k];
      // un blocco può fallire per un timeout: riprovo quella frase da sola
      for (let attempt = 0; !mp3 && attempt < 2; attempt++) {
        mp3 = await synthesizeVoice(cue.text, o.voice, 1).catch(() => null);
      }
      if (!mp3?.length) {
        // nessun audio per questa riga: la salto invece di bloccare tutto il video
        failed++;
        cue.ttsMs = 0;
        wavs[idx[k]] = new Blob([], { type: "audio/wav" });
        continue;
      }
      const blob = new Blob([mp3 as BlobPart], { type: "audio/mpeg" });
      cue.ttsMs = await probeDurationMs(blob);
      if (!cue.ttsMs) throw new Error("Durata voce non misurabile: riprova la sintesi.");
      wavs[idx[k]] = await mp3ToWav(blob, signal);
    }
    done += idx.length;
    emit({
      stage: "tts",
      progress: 0.66 + ((done / Math.max(1, cues.length)) * 0.2),
      note: reported(failed ? ` · ${failed} righe senza voce (restano nei sottotitoli)` : ""),
    });
  });
  check(signal);
  if (failed === cues.length) throw new Error("La sintesi vocale non ha prodotto audio: riprova tra poco.");
  emit({ stage: "tts", progress: 0.87, note: `Voci pronte${failed ? ` (${failed} righe senza voce)` : ""}.` });
  return new Blob(wavs, { type: "audio/wav" });
}

export function planFinalCues(cues: Cue[], totalMs: number, duckDb: number, originalVolume: number): Cue[] {
  const plan = planMix(cues, { duckDb, originalVolume, maxSpeed: 1.35, totalMs });
  return plan.lines.map((l) => ({ ...l.cue, start: l.outStart, end: l.outEnd }));
}

// ---------------------------------------------------------------- pipeline complete

export async function produceCues(o: RunOptions, emit: EmitFn, signal?: AbortSignal): Promise<CuesOutput> {
  const { audio } = await extractPhase(o, emit, signal);
  const { cues } = await transcribePhase(o, audio, emit, signal);
  const out = await translatePhase(o, cues, emit, signal);
  if (o.onSaveCues) await o.onSaveCues(out.cues, out.srt).catch(() => {});
  return out;
}

export async function produceFull(o: RunOptions, emit: EmitFn, signal?: AbortSignal): Promise<FullOutput> {
  const { audio, original } = await extractPhase(o, emit, signal);
  const t = await transcribePhase(o, audio, emit, signal);
  const tr = await translatePhase(o, t.cues, emit, signal);
  const voiceWav = await ttsPhase(o, tr.cues, emit, signal);
  emit({ stage: "mix", progress: 0.88, note: "Mix: voce italiana + musica/effetti originali…" });
  const mixed = await mixDubbing({
    voiceWav,
    original,
    cues: tr.cues,
    totalMs: o.media.durationMs,
    duckDb: o.duckDb,
    originalVolume: o.originalVolume,
    onProgress: (p: number) => emit({ stage: "mix", progress: 0.88 + p * 0.04 }),
  });
  const srt = buildSrt(planFinalCues(tr.cues, o.media.durationMs, o.duckDb, o.originalVolume));
  if (o.onSaveCues) await o.onSaveCues(tr.cues, srt).catch(() => {});
  emit({ stage: "mix", progress: 0.93, note: "Mux video + audio doppiato (MP3)…" });
  const videoMp3 = await muxToMp4(o.file, o.file.name, mixed.mp3, "mp3");
  emit({ stage: "mix", progress: 1, note: "Doppiaggio completato." });
  return { cues: tr.cues, srt, videoMp3 };
}

// ---------------------------------------------------------------- sottotitoli impressi

function assTime(ms: number) {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${h}:${p(m)}:${p(s)}.${p(c)}`;
}

function escAss(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\r?\n/g, "\\N");
}

export function buildAss(cues: { start: number; end: number; text: string }[], width: number, height: number): string {
  const w = Math.max(2, Math.round(width || 1280));
  const h = Math.max(2, Math.round(height || 720));
  const fs = Math.round(Math.min(64, Math.max(16, (w / 1280) * 48)));
  const head = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: IT,Arial,${fs},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(fs / 12))},1,2,${Math.round(fs * 0.6)},${Math.round(fs * 0.6)},${Math.round(fs * 1.0)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ].join("\n");
  const events = cues
    .filter((c) => c.text.trim() && c.end > c.start)
    .map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},IT,,0,0,0,,${escAss(wrapLines(c.text, 40).join("\n"))}`);
  return `${head}\n${events.join("\n")}\n`;
}

export async function renderFinalPhase(
  o: RunOptions,
  cues: Cue[],
  mixedMp3: Blob,
  emit: EmitFn,
  signal?: AbortSignal,
): Promise<RenderOutput> {
  emit({ stage: "render", progress: 0, note: "Render finale: sottotitoli impressi + audio AAC (può richiedere qualche minuto)…" });
  const ff = await getFFmpeg();
  const safe = o.file.name.replace(/[^\w.-]/g, "_").slice(-70) || "video.mp4";
  await ff.writeFile(`f-${safe}`, new Uint8Array(await o.file.arrayBuffer()));
  await ff.writeFile("mix.mp3", new Uint8Array(await mixedMp3.arrayBuffer()));
  const width = o.media.width || 1280;
  const height = o.media.height || 720;
  await ff.writeFile("sub.ass", new TextEncoder().encode(buildAss(cues, width, height)));
  const onP = (e: { progress?: number }) => emit({ stage: "render", progress: Math.min(0.99, e.progress || 0), note: "Render finale…" });
  ff.on("progress", onP);
  try {
    const code = await ff.exec(
      [
        "-y",
        "-i",
        `f-${safe}`,
        "-i",
        "mix.mp3",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-vf",
        "ass=sub.ass",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "final.mp4",
      ],
      -1,
      signal ? { signal } : undefined,
    );
    if (code !== 0) throw new Error("Render finale fallito (ffmpeg): riprova senza sottotitoli impressi.");
  } finally {
    ff.off("progress", onP);
  }
  const bytes = await ff.readFile("final.mp4");
  emit({ stage: "render", progress: 1, note: "Render finale completato." });
  return { videoFull: new Blob([bytes as BlobPart], { type: "video/mp4" }) };
}

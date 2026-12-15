// Esecuzione di un doppiaggio dal browser con stato del job persistente.
// - Il job parte SUBITO (nessuna attesa prima di tornare all'interfaccia):
//   caricamento del motore video, lettura del file e fasi AI avvengono in
//   background e aggiornano lo stato dentro la pagina del job.
// - Ogni fase aggiorna localStorage (sempre) e Firestore (se configurato).
// - I cue (testi + tempi) sono salvati separatamente: se qualcosa fallisce il
//   video doppiato si può ricostruire dal video originale senza rifare l'AI.

import { getCues, saveCues } from "./cueStore";
import { ownerTokenOf, saveJob, updateJob } from "./jobs";
import {
  extractPhase,
  renderFinalPhase,
  transcribePhase,
  translatePhase,
  ttsPhase,
  type EmitFn,
  type RunOptions,
} from "./orchestrator";
import { buildSrt, extractDubbedAudio, mixDubbing, muxToMp4, probeMedia, type MediaInfo } from "./pipeline";
import { attachResults, getArtifactBlob, putArtifact } from "./storage";
import { STAGE_HINTS, STAGE_NAMES, type Cue, type Job } from "./types";

export type Keys = Partial<Record<"groq" | "gemini", string>>;

export interface StartInput {
  file: File;
  title?: string;
  voice: string;
  duckDb: number;
  originalVolume: number;
  tracks: "auto" | "dual";
  keys: Keys;
  /** false = genera solo i sottotitoli SRT (niente sintesi/mix) */
  dubbed: boolean;
}

function slug(name: string) {
  return (
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "video"
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Traduce gli errori tecnici in indicazioni pratiche (con la causa originale). */
export function friendlyError(e: unknown): string {
  const raw = ((e as Error)?.message || String(e)).trim();
  const msg = raw || "Errore sconosciuto.";
  const cause = `\n\nDettaglio tecnico: ${msg.slice(0, 400)}`;
  if (/out of memory|RangeError|Aborted|memory access|Cannot enlarge|wasm memory/i.test(msg)) {
    return "La memoria del browser non basta per questo video. Prova con un file più corto o a 720p, chiudi altre schede e riprova." + cause;
  }
  if (/webassembly|ffmpeg-core|Failed to fetch dynamically imported module|motore video/i.test(msg)) {
    return "Il motore video (ffmpeg.wasm) non si è caricato. Controlla la connessione, ricarica la pagina e riprova." + cause;
  }
  if (/nessun parlato|non contiene voci/i.test(msg)) {
    return "Nel video non è stato riconosciuto parlato. Verifica che ci sia la voce (non solo musica) e che sia in una lingua supportata." + cause;
  }
  if (/rate.?limit|limite gratuito|quota/i.test(msg)) {
    return "Hai raggiunto il limite gratuito del motore AI. Attendi qualche minuto e riprova: la trascrizione già fatta resta salvata." + cause;
  }
  // prima "manca la chiave", poi "la chiave e' rifiutata": messaggi diversi
  if (/nessuna chiave|no_key|non configurata/i.test(msg)) {
    return "Nessuna chiave AI impostata: aprine una gratuita (Groq o Gemini) e inseriscila in Impostazioni AI." + cause;
  }
  if (/^HTTP 413$|413/.test(msg)) {
    return (
      "Il file inviato al server è troppo grande (HTTP 413): il video dura " +
      "molto e l'audio non è stato diviso abbastanza. Ricarica la pagina e riprova: " +
      "ora i blocchi vengono dimezzati automaticamente." + cause
    );
  }
  if (/^HTTP 5\d\d$/.test(msg)) {
    return (
      "Il server gratuito ha risposto con un errore temporaneo (" + msg + "). " +
      "Attendi un minuto e riprova: l'elaborazione avviene nel browser, i file già scaricati restano validi." + cause
    );
  }
  if (/^HTTP 4\d\d$/.test(msg)) {
    return "Il server ha rifiutato la richiesta (" + msg + "). Ricarica la pagina e riprova." + cause;
  }
  if (/401|403|invalid api key|chiave non valida|api key not valid/i.test(msg)) {
    return "La chiave API è stata rifiutata. Controlla in Impostazioni AI che sia copiata intera e valida (premi Salva e verifica)." + cause;
  }
  if (/Rete|network|Failed to fetch|fetch failed|ECONN|timeout/i.test(msg)) {
    return "Problema di rete durante l'elaborazione. Controlla la connessione e riprova dallo Storico." + cause;
  }
  if (/Nel video non|MP4|H\.264|non leggibile|Metadati/i.test(msg)) {
    return "Formato non supportato dal browser. Converti il video in MP4 (H.264 + AAC) e riprova." + cause;
  }
  return msg;
}

/** Stato e coda di salvataggio delle fasi (scrittura al massimo ogni secondo). */
function makePatcher(id: string, ownerToken: string) {
  let savedAt = 0;
  let pending: Partial<Job> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const write = () => {
    timer = null;
    if (closed) return;
    const payload = pending;
    pending = {};
    savedAt = Date.now();
    updateJob(id, payload, ownerToken).catch(() => {});
  };

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (Object.keys(pending).length) write();
  };

  const patch = async (p: Partial<Job>, immediate = false) => {
    pending = { ...pending, ...p };
    if (immediate) flush();
    else if (!timer) timer = setTimeout(write, Math.max(120, 1000 - (Date.now() - savedAt)));
  };

  const close = () => {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    flush();
    closed = true;
  };

  return { patch, flush, close };
}

/** Avvia il job (doppiaggio e/o sottotitoli) e ne restituisce subito l'id. */
export async function startJob(input: StartInput): Promise<string> {
  const { file, dubbed } = input;
  const title = (input.title || file.name).trim();
  const now = Date.now();
  const id = crypto.randomUUID();
  const ownerToken = crypto.randomUUID().replace(/-/g, "");
  const job: Job = {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    sourceSize: file.size,
    sourceKind: "file",
    // la durata si legge in background: l'interfaccia non deve aspettare
    durationMs: 0,
    stage: "queued",
    progress: 0,
    note: "In coda…",
    asr: "groq",
    translate: "auto",
    voice: input.voice,
    duckDb: input.duckDb,
    originalVolume: input.originalVolume,
    tracks: input.tracks,
    cues: 0,
    ownerToken,
  };
  try {
    await saveJob(job);
  } catch (e) {
    console.warn("[dubstudio] stato non salvato su Firestore: procedo in locale", e);
  }

  const { patch, close } = makePatcher(id, ownerToken);
  let watchdog: ReturnType<typeof setInterval> | null = null;

  void (async () => {
    try {
      await patch({ stage: "extract", progress: 1, note: "Leggo il file e carico il motore video…" }, true);
      const media: MediaInfo = await withTimeout(
        probeMedia(file),
        45_000,
        "Metadati del video non leggibili: convertilo in MP4 (H.264 + AAC) e riprova.",
      );
      if (!media.durationMs) throw new Error("Nessuna traccia audio trovata nel file.");
      await patch({ durationMs: media.durationMs }, true);

      const opts: RunOptions = {
        jobId: id,
        title,
        file,
        media,
        voice: input.voice,
        keys: input.keys,
        duckDb: input.duckDb,
        originalVolume: input.originalVolume,
        onSaveCues: (cues) => saveCues(id, title, cues),
      };
      // watchdog: se una fase resta muta troppo a lungo lo diciamo apertamente
      let lastBeat = Date.now();
      let lastStage = "extract";
      const emit: EmitFn = ({ stage, progress, note }) => {
        lastBeat = Date.now();
        lastStage = stage;
        void patch({ stage: stage as Job["stage"], progress: Math.round(progress * 100), note });
      };
      watchdog = setInterval(() => {
        const silent = Math.round((Date.now() - lastBeat) / 1000);
        if (silent < 120) return;
        void patch({
          note:
            "Ancora al lavoro nella fase " + (STAGE_NAMES[lastStage] || lastStage) + " da " + silent +
            " secondi. " + (STAGE_HINTS[lastStage] || "") +
            " Se resta fermo cosi' a lungo, conviene riprovare: la trascrizione gia' fatta non va persa.",
        });
        // non ripetere il messaggio ogni 5 secondi
        lastBeat = Date.now() - 60_000;
      }, 5000);

      await runPipeline(id, title, opts, media.durationMs, dubbed, emit, patch);
      if (watchdog) clearInterval(watchdog);
      close();
    } catch (e) {
      if (watchdog) clearInterval(watchdog);
      console.error("[dubstudio] job fallito", e);
      const saved = await getCues(id).catch(() => null);
      const message = friendlyError(e);
      await patch(
        {
          stage: "error",
          note: saved?.cues?.length ? "La trascrizione è salvata: puoi riprovare voce e mix dallo Storico." : "",
          error: { stage: "extract", code: "failed", message },
        },
        true,
      );
      close();
    }
  })();

  return id;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([p, sleep(ms).then((): T => Promise.reject(new Error(message)) as unknown as T)]);
}

type Patcher = (p: Partial<Job>, immediate?: boolean) => Promise<void>;

async function runPipeline(
  id: string,
  title: string,
  opts: RunOptions,
  durationMs: number,
  dubbed: boolean,
  emit: EmitFn,
  patch: Patcher,
) {
  const { audio, original } = await extractPhase(opts, emit);
  const t = await transcribePhase(opts, audio, emit);
  const tr = await translatePhase(opts, t.cues, emit);
  await patch({ cues: tr.cues.length }, true);

  if (!dubbed) {
    const srtName = `${slug(title)}.it.srt`;
    const srt = await putArtifact(id, "srt", new Blob([tr.srt], { type: "text/plain;charset=utf-8" }), srtName);
    await attachResults(id, { srt });
    await patch({ stage: "done", progress: 100, note: "Sottotitoli pronti.", results: { srt } }, true);
    return;
  }

  const voiceWav = await ttsPhase(opts, tr.cues, emit);
  emit({ stage: "mix", progress: 0.9, note: "Mix: voce italiana + musica ed effetti originali…" });
  const mixed = await mixDubbing({
    voiceWav,
    original,
    cues: tr.cues,
    totalMs: durationMs,
    duckDb: opts.duckDb,
    originalVolume: opts.originalVolume,
    withWav: false,
    onProgress: (p: number) => emit({ stage: "mix", progress: 0.9 + p * 0.03 }),
  });
  emit({ stage: "mix", progress: 0.95, note: "Mux video + audio doppiato…" });
  const videoMp3 = await muxToMp4(opts.file, opts.file.name, mixed.mp3, "mp3");
  const base = slug(title);
  const [videoArt, srtArt] = await Promise.all([
    putArtifact(id, "videoMp3", videoMp3, `${base}.it.mp4`),
    putArtifact(id, "srt", new Blob([tr.srt], { type: "text/plain;charset=utf-8" }), `${base}.it.srt`),
  ]);
  const results = { videoMp3: videoArt, srt: srtArt };
  await attachResults(id, results);
  await patch({ stage: "done", progress: 100, cues: tr.cues.length, note: "Doppiaggio completato.", results }, true);
}

/** Ricostruisce il video doppiato dai cue già salvati (senza rifare trascrizione/traduzione). */
export async function redoMix(
  job: Job,
  file: File,
  keys: Keys,
  emit: EmitFn,
): Promise<{ results: NonNullable<Job["results"]> }> {
  const meta = await getCues(job.id);
  if (!meta?.cues?.length) throw new Error("Nessuna trascrizione salvata per questo video: ricomincia dal file originale.");
  const token = ownerTokenOf(job.id);
  const patch: Patcher = (p) => updateJob(job.id, p, token).catch(() => {});
  await patch({ stage: "extract", progress: 1, error: undefined as never, note: "Riprendo dalla sintesi vocale…" }, true);
  try {
    const media = await withTimeout(probeMedia(file), 45_000, "Metadati del video non leggibili.");
    const opts: RunOptions = {
      jobId: job.id,
      title: job.title,
      file,
      media,
      voice: job.voice,
      keys,
      duckDb: job.duckDb,
      originalVolume: job.originalVolume,
      onSaveCues: (cues: Cue[]) => saveCues(job.id, job.title, cues),
    };
    await patch({ stage: "tts", progress: 1, note: "Sintesi vocale…" }, true);
    const cues: Cue[] = meta.cues.map((c) => ({ ...c, ttsMs: undefined }));
    const { original } = await extractPhase(opts, emit);
    const voiceWav = await ttsPhase(opts, cues, emit);
    emit({ stage: "mix", progress: 0.9, note: "Mix…" });
    const mixed = await mixDubbing({
      voiceWav,
      original,
      cues,
      totalMs: media.durationMs,
      duckDb: job.duckDb,
      originalVolume: job.originalVolume,
      withWav: false,
      onProgress: (p: number) => emit({ stage: "mix", progress: 0.9 + p * 0.03 }),
    });
    const videoMp3 = await muxToMp4(file, file.name, mixed.mp3, "mp3");
    const base = slug(job.title);
    const [videoArt, srtArt] = await Promise.all([
      putArtifact(job.id, "videoMp3", videoMp3, `${base}.it.mp4`),
      putArtifact(job.id, "srt", new Blob([buildSrt(cues)], { type: "text/plain;charset=utf-8" }), `${base}.it.srt`),
    ]);
    const results = { ...(job.results || {}), videoMp3: videoArt, srt: srtArt };
    await attachResults(job.id, results);
    await patch({ stage: "done", progress: 100, cues: cues.length, note: "Doppiaggio ricostruito.", results }, true);
    return { results };
  } catch (e) {
    await patch({ stage: "error", note: "", error: { stage: "tts", code: "failed", message: friendlyError(e) } }, true);
    throw e;
  }
}

/** Render finale opzionale: sottotitoli impressi + audio AAC (file nuovo, video originale). */
export async function renderSubtitled(
  job: Job,
  file: File,
  keys: Keys,
  emit: EmitFn,
): Promise<{ results: NonNullable<Job["results"]> }> {
  const meta = await getCues(job.id);
  if (!meta?.cues?.length) throw new Error("Nessuna trascrizione salvata per questo video.");
  const media = await withTimeout(probeMedia(file), 45_000, "Metadati del video non leggibili.");
  const token = ownerTokenOf(job.id);
  const opts: RunOptions = {
    jobId: job.id,
    title: job.title,
    file,
    media,
    voice: job.voice,
    keys,
    duckDb: job.duckDb,
    originalVolume: job.originalVolume,
  };
  let mixed: Blob | null = null;
  if (job.results?.videoMp3) {
    try {
      mixed = await extractDubbedAudio(await getArtifactBlob(job.results.videoMp3.url), "dubbed.mp4");
    } catch {
      mixed = null;
    }
  }
  if (!mixed) throw new Error("Audio doppiato non disponibile: ricostruisci prima il video doppiato.");
  const out = await renderFinalPhase(opts, meta.cues, mixed, emit);
  const base = slug(job.title);
  const videoFull = await putArtifact(job.id, "videoFull", out.videoFull, `${base}.it.sottotitoli.mp4`);
  const results = { ...(job.results || {}), videoFull };
  await attachResults(job.id, results);
  await updateJob(job.id, { results }, token).catch(() => {});
  return { results };
}

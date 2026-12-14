// Esecuzione di un doppiaggio dal browser con stato del job persistente.
// - Ogni fase aggiorna Firestore (se configurato) + localStorage: lo storico
//   mostra l'avanzamento e i file già prodotti.
// - I cue (testi + tempi) sono salvati separatamente: se qualcosa fallisce il
//   video doppiato si può ricostruire dal video originale senza rifare l'AI.

import { getCues, saveCues } from "./cueStore";
import { ownerTokenOf, saveJob, updateJob } from "./jobs";
import {
  extractPhase,
  transcribePhase,
  translatePhase,
  ttsPhase,
  type EmitFn,
  type RunOptions,
} from "./orchestrator";
import { buildSrt, extractDubbedAudio, mixDubbing, muxToMp4, probeMedia } from "./pipeline";
import { renderFinalPhase } from "./orchestrator";
import { attachResults, getArtifactBlob, putArtifact } from "./storage";
import type { Cue, Job } from "./types";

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

function friendlyError(e: unknown): string {
  const msg = (e as Error)?.message || String(e);
  if (/webassembly|memory|out of memory|Aborted/i.test(msg)) {
    return `${msg} — il file è troppo grande per il browser: prova con un video più corto o a risoluzione più bassa.`;
  }
  return msg;
}

/** Avvia il job (doppiaggio e/o sottotitoli) e ne restituisce l'id. */
export async function startJob(input: StartInput): Promise<string> {
  const { file, dubbed } = input;
  const media = await probeMedia(file).catch((e: unknown) => {
    throw new Error(`File non leggibile: ${(e as Error).message}`);
  });
  if (!media.durationMs) throw new Error("Nessuna traccia audio trovata nel file.");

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
    durationMs: media.durationMs,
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
    updateJob(id, { ownerToken }, ownerToken).catch(() => {});
  }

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

  let lastSaved = 0;
  let lastPayload: Partial<Job> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resultsReady = false;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    lastSaved = Date.now();
    void updateJob(id, lastPayload, ownerToken).catch(() => {});
  };
  // max 1 scrittura/s (Firestore con limiti di quota gratuiti)
  const patch = (p: Partial<Job>, immediate = false) => {
    lastPayload = { ...lastPayload, ...p };
    if (immediate && !resultsReady) flush();
    else if (!timer) {
      timer = setTimeout(flush, Math.max(0, 1000 - (Date.now() - lastSaved)));
    }
    return Promise.resolve();
  };
  const emit: EmitFn = ({ stage, progress, note }) =>
    patch({ stage: stage as Job["stage"], progress: Math.round(progress * 100), note });

  void runJob(id, opts, media.durationMs, dubbed, emit, patch, () => {
    resultsReady = true;
  });

  return id;
}

async function runJob(
  id: string,
  opts: RunOptions,
  durationMs: number,
  dubbed: boolean,
  emit: EmitFn,
  patch: (p: Partial<Job>, immediate?: boolean) => Promise<void>,
  markDone: () => void,
) {
  try {
    await patch({ stage: "extract", progress: 1, note: "Avvio…" }, true);
    const { audio, original } = await extractPhase(opts, emit);
    const t = await transcribePhase(opts, audio, emit);
    const tr = await translatePhase(opts, t.cues, emit);
    await patch({ cues: tr.cues.length }, true);

    if (!dubbed) {
      const srtName = `${slug(opts.title)}.it.srt`;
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
    const base = slug(opts.title);
    const [videoArt, srtArt] = await Promise.all([
      putArtifact(id, "videoMp3", videoMp3, `${base}.it.mp4`),
      putArtifact(id, "srt", new Blob([tr.srt], { type: "text/plain;charset=utf-8" }), `${base}.it.srt`),
    ]);
    const results = { videoMp3: videoArt, srt: srtArt };
    await attachResults(id, results);
    markDone();
    await patch({ stage: "done", progress: 100, cues: tr.cues.length, note: "Doppiaggio completato.", results }, true);
  } catch (e) {
    console.error("[dubstudio] job fallito", e);
    const saved = await getCues(id).catch(() => null);
    markDone();
    await patch(
      {
        stage: "error",
        note: saved?.cues?.length ? "La trascrizione è salvata: puoi riprovare voce e mix." : "",
        error: { stage: "tts", code: "failed", message: friendlyError(e) },
      },
      true,
    );
  }
}

/** Ricostruisce il video doppiato dai cue già salvati (senza rifare trascrizione/traduzione). */
export async function redoMix(job: Job, file: File, keys: Keys, emit: EmitFn): Promise<{ results: NonNullable<Job["results"]> }> {
  const meta = await getCues(job.id);
  if (!meta?.cues?.length) throw new Error("Nessuna trascrizione salvata per questo video: ricomincia dal file originale.");
  const media = await probeMedia(file);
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
  const token = ownerTokenOf(job.id);
  const patch = (p: Partial<Job>) => updateJob(job.id, p, token).catch(() => {});
  await patch({ stage: "tts", progress: 1, error: undefined as never, note: "Riprendo dalla sintesi vocale…" });
  try {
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
    await patch({ stage: "done", progress: 100, cues: cues.length, note: "Doppiaggio ricostruito.", results });
    return { results };
  } catch (e) {
    await patch({ stage: "error", note: "", error: { stage: "tts", code: "failed", message: friendlyError(e) } });
    throw e;
  }
}

/** Render finale opzionale: sottotitoli impressi + audio AAC (file nuovo, video originale). */
export async function renderSubtitled(job: Job, file: File, keys: Keys, emit: EmitFn): Promise<{ results: NonNullable<Job["results"]> }> {
  const meta = await getCues(job.id);
  if (!meta?.cues?.length) throw new Error("Nessuna trascrizione salvata per questo video.");
  const media = await probeMedia(file);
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

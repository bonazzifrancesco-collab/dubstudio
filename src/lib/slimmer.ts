// Motore video (ffmpeg.wasm) e operazioni sui file: importato dinamicamente.
// Tutto avviene nel browser: nessun upload su server.

import type { Cue } from "./types";

type FFmpegLike = {
  load(o: { coreURL: string; wasmURL: string }): Promise<boolean>;
  writeFile(p: string, d: Uint8Array): Promise<boolean>;
  readFile(p: string): Promise<Uint8Array>;
  exec(args: string[], timeout?: number, opts?: { signal?: AbortSignal }): Promise<number>;
  terminate(): void;
  on(ev: "log" | "progress", cb: (e: { message?: string; progress?: number }) => void): void;
  off(ev: "log" | "progress", cb: (e: { message?: string; progress?: number }) => void): void;
};

let ff: FFmpegLike | null = null;
let loading: Promise<FFmpegLike> | null = null;
let logs: string[] = [];

export function ffmpegLogs(): string[] {
  return logs.slice(-30);
}

export async function getFFmpeg(): Promise<FFmpegLike> {
  if (ff) return ff;
  if (!loading) {
    loading = (async () => {
      const { FFmpeg } = await import("@ffmpeg/ffmpeg");
      const instance = new FFmpeg() as unknown as FFmpegLike;
      instance.on("log", (e) => {
        if (e.message) {
          logs.push(e.message);
          if (logs.length > 400) logs = logs.slice(-200);
        }
      });
      await instance.load({ coreURL: "/ffmpeg/ffmpeg-core.js", wasmURL: "/ffmpeg/ffmpeg-core.wasm" });
      ff = instance;
      return instance;
    })().catch((e) => {
      loading = null;
      throw new Error(`Impossibile caricare il motore video (ffmpeg.wasm): ${(e as Error)?.message || e}`);
    });
  }
  return loading;
}

export function safeName(name: string) {
  return name.replace(/[^\w.-]/g, "_").slice(-80);
}

async function exec(args: string[], signal?: AbortSignal) {
  const f = await getFFmpeg();
  logs = [];
  try {
    const code = await f.exec(args, -1, signal ? { signal } : undefined);
    if (code !== 0) {
      const tail = logs
        .filter((l) => /error|invalid|failed|no such|unable|could not|does not contain/i.test(l))
        .slice(-3)
        .join(" | ");
      throw new Error(`ffmpeg: ${tail || `codice ${code}`}`);
    }
  } catch (e) {
    if (signal?.aborted) throw new Error("Operazione annullata.");
    throw e;
  }
}

async function write(path: string, data: Blob | Uint8Array) {
  const f = await getFFmpeg();
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
  await f.writeFile(path, bytes);
}

async function read(path: string): Promise<Uint8Array> {
  const f = await getFFmpeg();
  return f.readFile(path);
}

export function sliceBlob(blob: Blob, startMs: number, lengthMs: number): Blob {
  const parts: Blob[] = [];
  const step = 4 * 1024 * 1024;
  const end = Math.min(startMs + lengthMs, blob.size);
  for (let o = startMs; o < end; o += step) parts.push(blob.slice(o, Math.min(o + step, end)));
  return new Blob(parts, { type: blob.type });
}

// ------------------------------------------------------------------ audio

/** Estrae l'audio mono 16 kHz MP3; se la sorgente è già un MP3 adatto non lo ricodifica. */
export async function extractAudio(
  file: Blob,
  name: string,
  opts: { preserveMp3?: boolean; signal?: AbortSignal } = {},
  onProgress?: (p: number) => void,
): Promise<{ audio: Blob; preserved: boolean }> {
  const isMp3 = file.type === "audio/mpeg" || /\.mp3$/i.test(name);
  if (opts.preserveMp3 && isMp3) return { audio: file, preserved: true };
  const input = `in-${safeName(name)}`;
  onProgress?.(0.1);
  await write(input, file);
  await exec(["-y", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k", "a.mp3"], opts.signal);
  onProgress?.(0.4);
  return { audio: new Blob([(await read("a.mp3")) as BlobPart], { type: "audio/mpeg" }), preserved: false };
}

export async function mp3ToWav(mp3: Blob | Uint8Array, signal?: AbortSignal): Promise<Blob> {
  if (signal?.aborted) throw new Error("Operazione annullata.");
  await write("v.mp3", mp3);
  await exec(["-y", "-i", "v.mp3", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "v.wav"], signal);
  return new Blob([(await read("v.wav")) as BlobPart], { type: "audio/wav" });
}

export async function extractOriginalAudio(
  file: Blob,
  name: string,
  wav = false,
  signal?: AbortSignal,
): Promise<{ blob: Blob; ext: "wav" | "mp3" }> {
  const input = `in-${safeName(name)}`;
  await write(input, file);
  if (wav) {
    await exec(["-y", "-i", input, "-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "o.wav"], signal);
    return { blob: new Blob([(await read("o.wav")) as BlobPart], { type: "audio/wav" }), ext: "wav" };
  }
  await exec(["-y", "-i", input, "-vn", "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "64k", "o.mp3"], signal);
  return { blob: new Blob([(await read("o.mp3")) as BlobPart], { type: "audio/mpeg" }), ext: "mp3" };
}

/** Traccia audio di un video già doppiato (MP3): serve per il render finale con sottotitoli impressi. */
export async function extractDubbedAudio(video: Blob, name: string, signal?: AbortSignal): Promise<Blob> {
  const input = `in-${safeName(name)}`;
  await write(input, video);
  await exec(["-y", "-i", input, "-vn", "-c:a", "copy", "dubbed.mp3"], signal);
  return new Blob([(await read("dubbed.mp3")) as BlobPart], { type: "audio/mpeg" });
}

/**
 * Taglia un MP3 in blocchi da "segMs" di AUDIO (non di byte): il taglio
 * ricodifica l'audio con i tempi esatti, così ogni blocco ha la sua durata
 * reale e il riconoscimento può passare più blocchi in una sola richiesta.
 */
export async function splitAudioByTime(
  audio: Blob,
  segMs: number,
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<{ audio: Blob; startMs: number; durationMs: number }[]> {
  const total = await mediaDurationMs(audio);
  if (!total || total <= segMs) return [{ audio, startMs: 0, durationMs: total || 0 }];
  await write("full.mp3", audio);
  const count = Math.ceil(total / segMs);
  const out: { audio: Blob; startMs: number; durationMs: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (signal?.aborted) throw new Error("Operazione annullata.");
    const ss = (i * segMs) / 1000;
    const len = Math.min(segMs, total - i * segMs);
    await exec(
      ["-y", "-ss", ss.toFixed(3), "-i", "full.mp3", "-t", (len / 1000).toFixed(3), "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k", `p${i}.mp3`],
      signal,
    );
    out.push({
      audio: new Blob([(await read(`p${i}.mp3`)) as BlobPart], { type: "audio/mpeg" }),
      startMs: i * segMs,
      durationMs: len,
    });
    onProgress?.((i + 1) / count);
  }
  return out;
}

/** Durata (ms) di un file audio/video, letta dal browser (niente ffmpeg). */
export function mediaDurationMs(blob: Blob): Promise<number> {
  if (typeof window === "undefined") return Promise.resolve(0);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const el = document.createElement("video");
    el.preload = "metadata";
    el.muted = true;
    let settled = false;
    const done = (ms: number) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(ms);
    };
    el.onloadedmetadata = () => done(Math.round((Number.isFinite(el.duration) ? el.duration : 0) * 1000));
    el.onerror = () => done(0);
    setTimeout(() => done(0), 20_000);
    el.src = url;
  });
}

// ------------------------------------------------------------------ tempi e mixer

export interface TempoInfo {
  speed: number;
  newLen: number;
}

/**
 * Decide di quanto accelerare una battuta per stare nello slot.
 * 1) il testo doppiato non deve superare la fine del sottotitolo;
 * 2) se la battuta dopo parte presto, può sconfinare solo fino al suo inizio.
 */
export function planTempo(
  start: number,
  end: number,
  ttsMs: number,
  nextStart: number | undefined,
  maxSpeed = 1.35,
): TempoInfo {
  const slot = Math.max(300, end - start);
  let avail = slot;
  if (typeof nextStart === "number" && nextStart > start) {
    const gap = nextStart - end;
    avail = Math.max(slot, Math.min(slot + 500, end + Math.max(gap, 0) - start));
  }
  if (ttsMs <= avail) return { speed: 1, newLen: ttsMs };
  const speed = Math.min(maxSpeed, ttsMs / avail);
  return { speed, newLen: Math.round(ttsMs / speed) };
}

function atempo(speed: number): string {
  const parts: string[] = [];
  let s = speed;
  while (s > 2) {
    parts.push("atempo=2");
    s /= 2;
  }
  while (s < 0.5) {
    parts.push("atempo=0.5");
    s /= 0.5;
  }
  parts.push(`atempo=${s.toFixed(4)}`);
  return parts.join(",");
}

// ------------------------------------------------------------------ mixer

export interface MixPlanLine {
  cue: Cue;
  speed: number;
  outStart: number;
  outEnd: number;
}

export interface MixPlan {
  filter: string;
  lines: MixPlanLine[];
  totalEnd: number;
}

export interface PlanOptions {
  duckDb: number;
  originalVolume: number;
  maxSpeed?: number;
  totalMs: number;
}

export interface MixOptions extends PlanOptions {
  /** WAV 24 kHz mono con le voci (una dopo l'altra, misurate in ttsMs). */
  voiceWav: Blob;
  /** Traccia originale (musica/effetti/ambiente) o null per il silenzio. */
  original: Blob | null;
  cues: Cue[];
  /** Conserva anche il WAV finale (48 kHz stereo) — usato solo dal render finale. */
  withWav?: boolean;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
}

/**
 * Catena di filtri unica per il mixer:
 * - ogni battuta doppiata viene inserita nel suo punto di inizio (catturata tra)
 * - nei "buchi" (musica, effetti) si concatenano pezzi della traccia originale
 * - la traccia originale completa viene "abbassata" (ducking) e sommata sotto la voce
 */
export function planMix(
  cues: Cue[],
  opts: { duckDb: number; originalVolume: number; maxSpeed: number; totalMs: number },
): MixPlan {
  const sorted = [...cues].filter((c) => c.text.trim() && c.ttsMs).sort((a, b) => a.start - b.start);
  const lines: MixPlanLine[] = [];
  let prevOut = 0;
  sorted.forEach((cue, i) => {
    const t = planTempo(cue.start, cue.end, cue.ttsMs || 0, sorted[i + 1]?.start, opts.maxSpeed);
    const outStart = Math.max(cue.start, prevOut + 40);
    const outEnd = outStart + t.newLen;
    prevOut = outEnd;
    lines.push({ cue, speed: t.speed, outStart, outEnd });
  });

  // durata totale della catena: fino alla fine della sorgente o dell'ultima battuta
  let cursor = 0;
  const segs: string[] = [];
  const parts: string[] = [];
  let n = 0;
  if (!lines.length) {
    // solo originale: la voce è il silenzio
    parts.push(`anullsrc=r=24000:cl=mono[zz]`);
    parts.push(`[zz]atrim=end=0.05[s0]`);
    segs.push("[s0]");
  }
  lines.forEach((l, i) => {
    if (l.outStart > cursor + 80) {
      // buco: audio originale (musica/effetti/ambiente)
      const tag = `o${n++}`;
      parts.push(
        `[1:a]atrim=start=${(cursor / 1000).toFixed(3)}:end=${(l.outStart / 1000).toFixed(3)},asetpts=PTS-STARTPTS[${tag}]`,
      );
      segs.push(`[${tag}]`);
    }
    const tag = `s${i}`;
    const len = (l.outEnd - l.outStart) / 1000;
    let chain = `[0:a]atrim=start=0:end=${(l.cue.ttsMs! / 1000).toFixed(3)},asetpts=PTS-STARTPTS`;
    if (l.speed > 1.001) chain += `,${atempo(l.speed)}`;
    chain += `,apad=whole_dur=${len.toFixed(3)},atrim=end=${len.toFixed(3)},asetpts=PTS-STARTPTS`;
    parts.push(`${chain}[${tag}]`);
    segs.push(`[${tag}]`);
    cursor = l.outEnd;
  });
  // coda: originale fino alla fine
  const end = Math.max(cursor, opts.totalMs);
  if (end > cursor + 80) {
    parts.push(`[1:a]atrim=start=${(cursor / 1000).toFixed(3)}:end=${(end / 1000).toFixed(3)},asetpts=PTS-STARTPTS[oc]`);
    segs.push("[oc]");
  }
  const duck = opts.duckDb > 0 ? `volume=-${opts.duckDb}dB` : "volume=0dB";
  const ov = opts.originalVolume !== 0 ? `volume=${opts.originalVolume}dB` : "volume=0dB";
  const filter =
    `${parts.join(";")};` +
    `${segs.join("")}concat=n=${segs.length}:v=0:a=1,volume=1.0[vc];` +
    `[vc]aformat=sample_rates=24000:channel_layouts=mono[v];` +
    `[1:a]atrim=start=0:end=${(end / 1000).toFixed(3)},${duck},${ov},aformat=sample_rates=24000:channel_layouts=mono[o];` +
    `[v][o]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[out]`;
  return { filter, lines, totalEnd: end };
}

export interface MixOptions extends PlanOptions {
  /** WAV 24 kHz mono con le voci (una dopo l'altra, misurate in ttsMs). */
  voiceWav: Blob;
  /** Traccia originale (musica/effetti/ambiente) o null per il silenzio. */
  original: Blob | null;
  cues: Cue[];
  /** Conserva anche il WAV finale (48 kHz stereo) — usato solo dal render finale. */
  withWav?: boolean;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
}

export async function mixDubbing(o: MixOptions): Promise<{ mp3: Blob; wav: Blob | null; plan: MixPlan }> {
  await write("voice.wav", o.voiceWav);
  if (o.original) await write("orig", o.original);
  else {
    // silenzio della stessa durata: nessun audio originale da conservare
    await exec([
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=24000:cl=mono",
      "-t",
      (o.totalMs / 1000).toFixed(3),
      "-c:a",
      "pcm_s16le",
      "orig",
    ]);
  }
  const plan = planMix(o.cues, {
    duckDb: o.duckDb,
    originalVolume: o.originalVolume,
    maxSpeed: o.maxSpeed ?? 1.35,
    totalMs: o.totalMs,
  });
  const f = await getFFmpeg();
  const onP = (e: { progress?: number }) => o.onProgress?.(Math.min(0.99, e.progress || 0));
  f.on("progress", onP);
  try {
    await exec(
      [
        "-y",
        "-i",
        "voice.wav",
        "-i",
        "orig",
        "-filter_complex",
        plan.filter,
        "-map",
        "[out]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "mix.mp3",
      ],
      o.signal,
    );
    let wav: Blob | null = null;
    if (o.withWav !== false) {
      await exec(["-y", "-i", "mix.mp3", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", "mix.wav"], o.signal);
      wav = new Blob([(await read("mix.wav")) as BlobPart], { type: "audio/wav" });
    }
    const mp3 = new Blob([(await read("mix.mp3")) as BlobPart], { type: "audio/mpeg" });
    o.onProgress?.(1);
    return { mp3, wav, plan };
  } finally {
    f.off("progress", onP);
  }
}

// ------------------------------------------------------------------ mux
/** Sostituisce la traccia audio del video conservando il flusso video originale. */
export async function muxToMp4(
  video: Blob,
  videoName: string,
  audio: Blob,
  codec: "aac" | "mp3" = "aac",
): Promise<Blob> {
  const input = `in-${safeName(videoName)}`;
  await write(input, video);
  const audioName = codec === "mp3" ? "mix.mp3" : "mix.wav";
  await write(audioName, audio);
  await exec([
    "-y",
    "-i",
    input,
    "-i",
    audioName,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    codec,
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    "out.mp4",
  ]);
  return new Blob([(await read("out.mp4")) as BlobPart], { type: "video/mp4" });
}

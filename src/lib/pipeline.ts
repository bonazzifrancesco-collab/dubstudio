// Funzioni pure della pipeline (nessun ffmpeg, nessun worker): media info,
// tempi/mixer (stringa di filtri) e generazione SRT/VTT. Girano anche sotto
// vitest/node. Le operazioni su file stanno in ./slimmer.ts (dove vive
// ffmpeg.wasm), importato solo quando serve davvero.

import type { Cue, Word } from "./types";

export {
  getFFmpeg,
  ffmpegLogs,
  safeName,
  sliceBlob,
  splitAudioByTime,
  mediaDurationMs,
  extractAudio,
  extractOriginalAudio,
  extractDubbedAudio,
  mp3ToWav,
  planTempo,
  planMix,
  mixDubbing,
  muxToMp4,
  type TempoInfo,
  type MixPlan,
  type MixPlanLine,
  type MixOptions,
} from "./slimmer";

// ------------------------------------------------------------------ media info

export interface MediaInfo {
  durationMs: number;
  hasVideo: boolean;
  width?: number;
  height?: number;
}

/** Legge durata e risoluzione usando un <video> nascosto (niente ffmpeg). */
export function probeMedia(file: Blob, timeoutMs = 30_000): Promise<MediaInfo> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    (v as HTMLVideoElement & { playsInline: boolean }).playsInline = true;
    let done = false;
    const cleanup = () => {
      v.removeAttribute("src");
      v.load();
      URL.revokeObjectURL(url);
    };
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        cleanup();
        reject(new Error("Metadati non leggibili: il formato potrebbe non essere supportato dal browser (usa MP4/H.264)."));
      }
    }, timeoutMs);
    v.onloadedmetadata = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const info: MediaInfo = {
        durationMs: Math.round((isFinite(v.duration) ? v.duration : 0) * 1000),
        hasVideo: v.videoWidth > 0,
        width: v.videoWidth || undefined,
        height: v.videoHeight || undefined,
      };
      cleanup();
      resolve(info);
    };
    v.onerror = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error("Video non leggibile dal browser: convertilo in MP4 (H.264 + AAC) e riprova."));
    };
    v.src = url;
  });
}

export function fmtTime(ms: number): string {
  const v = Math.max(0, Math.round(ms));
  const h = Math.floor(v / 3_600_000);
  const m = Math.floor((v % 3_600_000) / 60_000);
  const s = Math.floor((v % 60_000) / 1000);
  const r = v % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

export const SRT_MAX_CHARS = 42;
export const SRT_MAX_LINES = 2;

export function wrapLines(text: string, width = SRT_MAX_CHARS): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= width) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function fromWords(words: Word[]): string {
  return words
    .map((w) => w.w)
    .join(" ")
    .replace(/\s+([.,!?;:…%])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sottotitoli SRT: tempi per-parola (Whisper) o proporzionali, max 2 righe da 42 caratteri. */
export function buildSrt(cues: Cue[]): string {
  const blocks: string[] = [];
  let n = 1;
  for (const cue of cues) {
    const text = (cue.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const words = cue.words && cue.words.length > 1 ? cue.words : [];
    const pieces: { start: number; end: number; text: string }[] = [];
    if (words.length) {
      // spezza in pezzi di max 2 righe seguendo i tempi reali delle parole
      // (e con pause naturali di almeno 500 ms tra un pezzo e l'altro)
      const width = Math.max(SRT_MAX_CHARS, Math.ceil(text.length / Math.max(1, Math.ceil(text.length / (SRT_MAX_CHARS * SRT_MAX_LINES)))));
      let acc: Word[] = [];
      let cur = "";
      for (const w of words) {
        const cand = (cur + " " + w.w).trim();
        const longPause = acc.length > 0 && w.s - acc[acc.length - 1].e >= 500;
        if (acc.length && (wrapLines(cand, width).length > SRT_MAX_LINES || longPause)) {
          pieces.push({ start: acc[0].s, end: acc[acc.length - 1].e, text: fromWords(acc) });
          acc = [w];
          cur = w.w;
        } else {
          acc.push(w);
          cur = cand;
        }
      }
      if (acc.length) pieces.push({ start: acc[0].s, end: acc[acc.length - 1].e, text: fromWords(acc) });
    } else {
      const chunks = wrapLines(text, SRT_MAX_CHARS * SRT_MAX_LINES);
      const total = chunks.reduce((a, c) => a + c.length, 0) || 1;
      let t = cue.start;
      for (const c of chunks) {
        const d = ((cue.end - cue.start) * c.length) / total;
        pieces.push({ start: Math.round(t), end: Math.round(t + d), text: c });
        t += d;
      }
    }
    // durate minime e spaziatura
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      const next = pieces[i + 1];
      if (p.end - p.start < 700) p.end = p.start + 700;
      if (next && p.end > next.start - 20) p.end = Math.max(p.start + 300, next.start - 20);
    }
    for (const p of pieces) {
      const block = wrapLines(p.text).slice(0, SRT_MAX_LINES).join("\n");
      if (!block) continue;
      blocks.push(`${n}\n${fmtTime(p.start)} --> ${fmtTime(p.end)}\n${block}`);
      n++;
    }
  }
  return blocks.join("\n\n") + (blocks.length ? "\n" : "");
}

export function buildVtt(cues: Cue[]): string {
  return `WEBVTT\n\n${buildSrt(cues)
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
    .replace(/^\d+\r?\n/gm, "")}`;
}

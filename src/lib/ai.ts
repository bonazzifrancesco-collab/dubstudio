//   ripiega su Gemini.
// - groq / gemini: motori fissi.

import { TARGET_LANG_NAME, type AsrProvider, type Cue, type Engine, type Transcript } from "./types";

type Keys = Partial<Record<Engine, string>>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function postJson<T>(url: string, body: unknown): Promise<T> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as T & { error?: string };
      if (!res.ok) {
        const err = new Error(data?.error || `HTTP ${res.status}`);
        if (res.status === 429 || res.status >= 500) {
          lastErr = err;
          await sleep(1500 * (attempt + 1) + Math.random() * 800);
          continue;
        }
        throw err;
      }
      return data;
    } catch (e) {
      lastErr = e as Error;
      if (attempt === 2) break;
      await sleep(1500 * (attempt + 1) + Math.random() * 800);
    }
  }
  throw lastErr || new Error("Richiesta fallita");
}

export async function transcribeChunk(opts: {
  audio: Blob;
  provider: AsrProvider;
  offsetMs: number;
  language?: string;
  keys: Keys;
  onAttempt?: (msg: string) => void;
}): Promise<Transcript> {
  const { audio, provider, offsetMs, language, keys } = opts;
  const order: AsrProvider[] = provider === "auto" ? ["groq", "gemini"] : [provider];
  const errors: string[] = [];

  for (const p of order) {
    try {
      if ((p as string) === "browser") return await browserTranscript(audio, offsetMs);
      if (p === "groq" || p === "gemini") {
        if (!keys[p]) {
          errors.push(`${p}: chiave non configurata`);
          continue;
        }
        const form = new FormData();
        form.append("audio", audio, "chunk.mp3");
        form.append("provider", p);
        form.append("offsetMs", String(Math.round(offsetMs)));
        form.append("keys", JSON.stringify({ [p]: keys[p] }));
        if (language) form.append("language", language);
        const res = await fetch("/api/transcribe", { method: "POST", body: form });
        const data = (await res.json()) as { cues?: Cue[]; language?: string; error?: string };
        if (!res.ok || !data.cues) throw new Error(data.error || `HTTP ${res.status}`);
        if (!data.cues.length) return { language: data.language, segments: [] };
        return { language: data.language, segments: data.cues };
      }
    } catch (e) {
      errors.push(`${p}: ${(e as Error).message}`);
      opts.onAttempt?.(`Riconoscimento con ${p} fallito (${(e as Error).message.slice(0, 120)}): provo il fallback…`);
    }
  }
  throw new Error(`Riconoscimento voce non riuscito. ${errors.join(" | ")}`);
}


export function browserTranscript(_audio: Blob, _offsetMs: number): Promise<Transcript> {
  return Promise.reject(
    new Error("Il riconoscimento nel browser non è affidabile: usa una chiave Groq o Gemini (gratuita)."),
  );
}

export async function translateCues(opts: {
  cues: Cue[];
  engine: Engine | "auto";
  keys: Keys;
  context?: string;
  onProgress?: (done: number, total: number) => void;
  /** messaggi di attesa leggibili in interfaccia (limite gratuito raggiunto) */
  onNote?: (note: string) => void;
}): Promise<string[]> {
  const { cues, keys, context } = opts;
  const out: string[] = new Array(cues.length).fill("");
  const order: Engine[] = opts.engine === "auto" ? ["groq", "gemini"] : [opts.engine];
  // 20 battute per richiesta: resta sotto i limiti del server e dei token
  const BATCH = 20;
  const batches: number[][] = [];
  for (let i = 0; i < cues.length; i += BATCH) batches.push(Array.from({ length: Math.min(BATCH, cues.length - i) }, (_, k) => i + k));

  let done = 0;
  for (const engine of order) {
    if (!keys[engine]) continue;
    try {
      for (const idx of batches) {
        if (idx.every((i) => out[i])) continue;
        const chunk = idx.map((i) => cues[i]);
        // un lotto che sbatte contro il limite gratuito non deve far saltare
        // tutta la traduzione: aspetto e riprovo lo stesso lotto.
        let res: { translations?: string[]; error?: string } | null = null;
        let waitMs = 20_000;
        for (let attempt = 0; attempt < 12 && !res; attempt++) {
          try {
            res = await postJson<{ translations?: string[]; error?: string }>("/api/translate", {
              cues: chunk.map((c) => ({ start: c.start, end: c.end, original: c.original || c.text, text: c.text })),
              engine,
              keys: { [engine]: keys[engine] },
              context,
            });
          } catch (e) {
            const msg = (e as Error).message || "";
            if (!/429|limite|rate|quota/i.test(msg) || attempt === 11) throw e;
            const until = Date.now() + waitMs;
            while (Date.now() < until) {
              const left = Math.ceil((until - Date.now()) / 1000);
              opts.onNote?.(
                `Limite gratuito del traduttore: riprendo da solo tra ${left} s · ${done}/${cues.length} righe già tradotte`,
              );
              await sleep(1_000);
            }
            waitMs = Math.min(waitMs * 1.5, 120_000);
          }
        }
        if (!res?.translations || res.translations.length !== idx.length) throw new Error("traduzione incompleta");
        idx.forEach((ci, k) => (out[ci] = res!.translations![k]));
        done += idx.length;
        opts.onProgress?.(done, cues.length);
      }
      return out;
    } catch (e) {
      if (engine === order[order.length - 1]) throw new Error(`Traduzione non riuscita: ${(e as Error).message}`);
      opts.onProgress?.(done, cues.length);
      console.warn(`Traduzione con ${engine} fallita, provo il fallback`, e);
    }
  }
  throw new Error(`Nessun motore di traduzione disponibile (${TARGET_LANG_NAME}).`);
}

/** Numeri/date/enumerazioni "parlabili" in italiano per una voce migliore. */
export function normalizeForSpeech(text: string): string {
  return text
    .replace(/(\d),(\d)/g, "$1 virgola $2")
    .replace(/(\d)\.(\d{3})(?!\d)/g, (_m, a, b) => `${a} ${b}`)
    .replace(/%/g, " per cento")
    .replace(/\s+/g, " ")
    .trim();
}

export function mergeAdjacent(cues: Cue[], maxGap = 900, maxLen = 160): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const last = out[out.length - 1];
    if (
      last &&
      c.start - last.end < maxGap &&
      (last.text + " " + c.text).length < maxLen &&
      last.text.length + c.text.length < 220 &&
      !/[.!?…:]$/.test(last.text)
    ) {
      last.end = c.end;
      last.text = `${last.text} ${c.text}`;
      last.original = last.original ? `${last.original} ${c.original || c.text}` : last.original;
      if (last.words && c.words) last.words = [...last.words, ...c.words];
      continue;
    }
    out.push({ ...c });
  }
  return out.map((c, i) => ({ ...c, id: i + 1 }));
}

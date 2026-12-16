import { NextResponse } from "next/server";
import {
  capture,
  geminiTranscribe,
  groqWhisper,
  normalizeProviderError,
  resolveKey,
  type Captured,
  type KeyMap,
} from "@/lib/server/providers";
import { parseRetryMs, withRateLimit } from "@/lib/limits";
import type { Cue } from "@/lib/types";

export const maxDuration = 60;

/** Tipo di ritorno delle chiamate di trascrizione ritentabili. */
type AsrOut = { language: string; cues: Cue[] };

/**
 * Riconoscimento vocale.
 * - Un audio (campo "audio", formato storico) oppure più segmenti consecutivi
 *   in una sola richiesta (campi "audio0", "audio1", …): ogni segmento viene
 *   trascritto con il suo offset reale e i testi vengono uniti.
 * - Se il motore gratuito risponde 429 (Groq: 10 richieste/minuto), la stessa
 *   richiesta viene ritentata NEL SERVER dopo l'attesa indicata: al browser
 *   arriva una risposta valida, non un errore.
 */
export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const blobs: Blob[] = [];
    const single = form.get("audio");
    if (single instanceof Blob) blobs.push(single);
    for (let i = 0; ; i++) {
      const part = form.get(`audio${i}`);
      if (!(part instanceof Blob)) break;
      blobs.push(part);
      if (blobs.length > 12) break;
    }
    if (!blobs.length) return NextResponse.json({ error: "Audio mancante" }, { status: 400 });

    const baseOffset = Number(form.get("offsetMs") || 0) || 0;
    let keys: KeyMap = {};
    try {
      keys = (JSON.parse(String(form.get("keys") || "{}")) as KeyMap) || {};
    } catch {
      keys = {};
    }
    const wanted = String(form.get("provider") || "auto");
    const order: ("groq" | "gemini")[] =
      wanted === "groq" || wanted === "gemini" ? [wanted] : keys.groq ? ["groq", "gemini"] : ["gemini", "groq"];

    // Vercel concede 60 s: se devo aspettare piu' che posso, meglio dirlo al
    // browser che lo riprende lui (dopo il conto alla rovescia).
    const startedAt = Date.now();
    const budgetMs = 45_000;
    let waitedMs = 0;

    const errors: string[] = [];
    for (const provider of order) {
      if (!keys[provider]) continue;
      const hasFallback = order.some((p) => p !== provider && Boolean(keys[p]));
      const key = resolveKey(provider, keys[provider]);
      const cues: Cue[] = [];
      let language = "und";
      let offset = baseOffset;
      try {
        for (const blob of blobs) {
          const out = await withRateLimit<AsrOut>(
            provider,
            "asr",
            (): Promise<Captured<AsrOut>> =>
              capture(() =>
                provider === "groq" ? groqWhisper(key, blob, { filename: "chunk.mp3" }) : geminiTranscribe(key, blob, 0),
              ),
            {
              // se c'e' un altro motore, non aspetto qui: passo subito a quello
              maxWaitMs: hasFallback ? 0 : Math.max(budgetMs - (Date.now() - startedAt), 0),
              onWait: (info) => {
                waitedMs += info.waitMs;
              },
            },
          );
          language = out.language || language;
          for (const c of out.cues) {
            cues.push({
              ...c,
              start: c.start + offset,
              end: c.end + offset,
              words: c.words?.map((w) => ({ ...w, s: w.s + offset, e: w.e + offset })),
            });
          }
          // il segmento successivo parte dopo la fine reale di questo
          const lastEnd = out.cues.reduce((m, c) => Math.max(m, c.end), 0);
          offset = offset + (lastEnd || 0);
        }
        return NextResponse.json({ language, cues, segmentsReturned: blobs.length, provider, waitedMs });
      } catch (e) {
        const err = normalizeProviderError(e);
        errors.push(`${provider}: ${err.message}`);
        if (provider !== order[order.length - 1]) continue;
        const retryAfter = parseRetryMs(undefined, err.message);
        return NextResponse.json(
          { error: errors.join(" | "), code: err.code, retryAfterMs: retryAfter ?? undefined },
          { status: err.status, headers: retryAfter ? { "Retry-After": String(Math.ceil(retryAfter / 1000)) } : {} },
        );
      }
    }
    const missing = order.filter((p) => !keys[p]).map((p) => (p === "groq" ? "Groq" : "Gemini"));
    return NextResponse.json(
      {
        error: errors.length
          ? errors.join(" | ")
          : `Nessuna chiave inserita per: ${missing.join(", ")}. Aggiungila in "Impostazioni AI".`,
        code: "no_key",
      },
      { status: 400 },
    );
  } catch (e) {
    const err = normalizeProviderError(e);
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
}

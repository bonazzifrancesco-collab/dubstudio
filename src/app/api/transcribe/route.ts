import { NextResponse } from "next/server";
import {
  geminiTranscribe,
  groqWhisper,
  normalizeProviderError,
  resolveKey,
  type KeyMap,
} from "@/lib/server/providers";
import type { Cue } from "@/lib/types";

export const maxDuration = 60;

/**
 * Riconoscimento vocale.
 * - Un audio (campo "audio", formato storico) oppure più segmenti consecutivi
 *   in una sola richiesta (campi "audio0", "audio1", …): ogni segmento viene
 *   trascritto con il suo offset reale e i testi vengono uniti, così una sola
 *   chiamata copre più minuti di video (meno rischio di sforare i limiti Groq).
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

    const errors: string[] = [];
    for (const provider of order) {
      if (!keys[provider]) continue;
      try {
        const key = resolveKey(provider, keys[provider]);
        const cues: Cue[] = [];
        let language = "und";
        let offset = baseOffset;
        for (const blob of blobs) {
          const out =
            provider === "groq"
              ? await groqWhisper(key, blob, { filename: "chunk.mp3" })
              : await geminiTranscribe(key, blob, 0);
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
        return NextResponse.json({
          language,
          cues,
          segmentsReturned: blobs.length,
          provider,
        });
      } catch (e) {
        const err = normalizeProviderError(e);
        errors.push(`${provider}: ${err.message}`);
        // chiave non valida o limite raggiunto: provo l'altro motore se c'è
        if (provider !== order[order.length - 1]) continue;
        return NextResponse.json({ error: errors.join(" | "), code: err.code }, { status: err.status });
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

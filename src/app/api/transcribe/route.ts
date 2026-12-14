import { NextResponse } from "next/server";
import {
  geminiTranscribe,
  groqWhisper,
  normalizeProviderError,
  resolveKey,
  type KeyMap,
} from "@/lib/server/providers";
import type { AsrProvider } from "@/lib/types";

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const audio = form.get("audio");
    if (!(audio instanceof Blob)) {
      return NextResponse.json({ error: "Audio mancante" }, { status: 400 });
    }
    if (audio.size > 24 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Chunk audio troppo grande (max 24 MB): riduci la dimensione dei chunk nelle impostazioni." },
        { status: 413 },
      );
    }
    const provider = (String(form.get("provider") || "groq") as AsrProvider) || "groq";
    const language = String(form.get("language") || "").trim() || undefined;
    const offsetMs = Number(form.get("offsetMs") || 0) || 0;
    let keys: KeyMap = {};
    try {
      keys = (JSON.parse(String(form.get("keys") || "{}")) as { keys?: KeyMap }).keys || {};
    } catch {
      keys = {};
    }

    if (provider === "groq") {
      const key = resolveKey("groq", keys.groq);
      const out = await groqWhisper(key, audio, { language, filename: "chunk.mp3" });
      return NextResponse.json({ language: out.language, cues: out.cues.map((c) => ({ ...c, start: c.start + offsetMs, end: c.end + offsetMs, words: c.words?.map((w) => ({ ...w, s: w.s + offsetMs, e: w.e + offsetMs })) })) });
    }
    if (provider === "gemini") {
      const key = resolveKey("gemini", keys.gemini);
      const out = await geminiTranscribe(key, audio, offsetMs);
      return NextResponse.json({ language: out.language, cues: out.cues });
    }
    return NextResponse.json({ error: "Provider di riconoscimento non valido per il server" }, { status: 400 });
  } catch (e) {
    const err = normalizeProviderError(e);
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
}

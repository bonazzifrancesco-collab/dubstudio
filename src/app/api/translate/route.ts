import { NextResponse } from "next/server";
import {
  geminiTranslate,
  groqTranslate,
  normalizeProviderError,
  resolveKey,
  type KeyMap,
} from "@/lib/server/providers";
import type { Cue, Engine } from "@/lib/types";

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      cues?: Pick<Cue, "original" | "text">[];
      engine?: Engine;
      keys?: KeyMap;
      context?: string;
    };
    const cues = (body.cues || []).slice(0, 80) as Cue[];
    if (!cues.length) return NextResponse.json({ error: "Nessun testo da tradurre" }, { status: 400 });
    const engine = body.engine === "gemini" ? "gemini" : "groq";
    const key = resolveKey(engine, body.keys?.[engine]);
    const context = (body.context || "").slice(0, 400);
    const out = engine === "groq" ? await groqTranslate(key, cues, context) : await geminiTranslate(key, cues, context);
    return NextResponse.json({ translations: out });
  } catch (e) {
    const err = normalizeProviderError(e);
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
}

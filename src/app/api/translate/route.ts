import { NextResponse } from "next/server";
import {
  capture,
  geminiTranslate,
  groqTranslate,
  normalizeProviderError,
  resolveKey,
  type KeyMap,
} from "@/lib/server/providers";
import { parseRetryMs, withRateLimit } from "@/lib/limits";
import type { Cue, Engine } from "@/lib/types";

export const maxDuration = 60;

/**
 * Traduzione delle battute in italiano.
 * Se il motore gratuito risponde 429/503 si attende quello che chiede e si
 * riprova (fino a ~45 s): la traduzione non si interrompe per un picco di richieste.
 */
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
    const engine: Engine = body.engine === "gemini" ? "gemini" : "groq";
    const key = resolveKey(engine, body.keys?.[engine]);
    const context = (body.context || "").slice(0, 400);

    const startedAt = Date.now();
    let waitedMs = 0;
    const translations = await withRateLimit<string[]>(
      engine === "gemini" ? "gemini" : "groq",
      "chat",
      () => capture(() => (engine === "groq" ? groqTranslate(key, cues, context) : geminiTranslate(key, cues, context))),
      {
        maxWaitMs: 45_000,
        onWait: (info) => {
          waitedMs += info.waitMs;
        },
      },
    );
    return NextResponse.json({ translations, waitedMs, serverMs: Date.now() - startedAt });
  } catch (e) {
    const err = normalizeProviderError(e);
    const retryAfter = parseRetryMs(undefined, err.message);
    return NextResponse.json(
      { error: err.message, code: err.code, retryAfterMs: retryAfter ?? undefined },
      { status: err.status, headers: retryAfter ? { "Retry-After": String(Math.ceil(retryAfter / 1000)) } : {} },
    );
  }
}

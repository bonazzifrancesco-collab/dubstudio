import { NextResponse } from "next/server";
import { normalizeProviderError, resolveKey, type KeyMap } from "@/lib/server/providers";

const CHECKS = [
  { engine: "groq" as const, url: "https://api.groq.com/openai/v1/models", label: "Groq" },
  { engine: "gemini" as const, url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", label: "Gemini" },
];

export async function POST(req: Request) {
  let keys: KeyMap = {};
  try {
    const body = (await req.json()) as { keys?: KeyMap };
    keys = body.keys || {};
  } catch {
    /* corpo vuoto */
  }

  const results = await Promise.all(
    CHECKS.map(async ({ engine, url, label }) => {
      let key: string;
      try {
        key = resolveKey(engine, keys[engine]);
      } catch {
        return { engine, ok: false, message: "Chiave non impostata" };
      }
      try {
        const res = await fetch(url, {
          headers:
            engine === "groq"
              ? { Authorization: `Bearer ${key}` }
              : { "x-goog-api-key": key },
          signal: AbortSignal.timeout(20_000),
          cache: "no-store",
        });
        if (res.ok) return { engine, ok: true, message: `${label}: chiave valida ✓` };
        const txt = await res.text();
        const e = normalizeProviderError(`${res.status} ${txt}`);
        return { engine, ok: false, message: `${label}: ${e.message}` };
      } catch (err) {
        return { engine, ok: false, message: `${label}: ${normalizeProviderError(err).message}` };
      }
    }),
  );

  return NextResponse.json({ results });
}

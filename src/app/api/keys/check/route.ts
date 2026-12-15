import { NextResponse } from "next/server";
import { normalizeProviderError, resolveKey, type KeyMap } from "@/lib/server/providers";
import type { KeyCheck } from "@/lib/types";

export const maxDuration = 30;

const CHECKS = [
  { engine: "groq" as const, url: "https://api.groq.com/openai/v1/models", label: "Groq" },
  { engine: "gemini" as const, url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", label: "Gemini" },
];

/** Verifica delle chiavi BYOK: chiama davvero i due provider e dice
 *  chiaramente se la chiave è valida, scaduta o assente. */
export async function POST(req: Request) {
  let keys: KeyMap = {};
  try {
    const body = (await req.json()) as { keys?: KeyMap };
    keys = body.keys || {};
  } catch {
    /* corpo vuoto */
  }

  const results = await Promise.all(
    CHECKS.map(async ({ engine, url, label }): Promise<KeyCheck> => {
      let key: string;
      try {
        key = resolveKey(engine, keys[engine]);
      } catch (e) {
        const raw = String(keys[engine] || "").trim();
        return {
          engine,
          ok: true,
          valid: false,
          message: raw
            ? `${label}: ${(e as Error).message}`
            : `${label}: nessuna chiave inserita`,
        };
      }
      try {
        const res = await fetch(url, {
          headers: engine === "groq" ? { Authorization: `Bearer ${key}` } : { "x-goog-api-key": key },
          signal: AbortSignal.timeout(20_000),
          cache: "no-store",
        });
        if (res.ok) return { engine, ok: true, valid: true, message: `${label}: chiave valida ✓` };
        const err = normalizeProviderError(`${res.status} ${await res.text()}`);
        if (res.status === 401 || res.status === 403 || err.code === "bad_key") {
          return { engine, ok: true, valid: false, message: `${label}: chiave non valida ✗ (${res.status}) — controlla di aver copiato la chiave intera` };
        }
        if (res.status === 429) {
          return { engine, ok: true, valid: true, message: `${label}: chiave valida ✓ (al momento hai raggiunto il limite gratuito)` };
        }
        return { engine, ok: false, valid: false, message: `${label}: ${err.message}` };
      } catch (err) {
        return { engine, ok: false, valid: false, message: `${label}: ${normalizeProviderError(err).message}` };
      }
    }),
  );

  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}

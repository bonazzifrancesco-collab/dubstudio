import { describe, expect, it } from "vitest";
import { normalizeProviderError, ProviderError } from "../src/lib/server/providers";

/** Il corpo reale restituito da Google per un modello ritirato. */
const RETIRED = `Gemini 404: {"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements."}}`;

describe("errori del motore AI, classificati bene", () => {
  it("un modello ritirato non e' un limite gratuito", () => {
    const err = normalizeProviderError(new ProviderError("gemini_failed", RETIRED, 404));
    expect(err.code).toBe("model_unavailable");
    expect(err.message).not.toMatch(/limite gratuito/i);
  });

  it("un vero 429 resta un limite gratuito", () => {
    const err = normalizeProviderError(
      new ProviderError("asr_failed", 'Whisper (Groq) 429: {"code":"rate_limit_exceeded","message":"Rate limit reached"}', 429),
    );
    expect(err.code).toBe("rate_limit");
  });

  it("una chiave sbagliata e' riconosciuta come tale", () => {
    expect(normalizeProviderError(new ProviderError("x", "Gemini 403: API_KEY_INVALID", 403)).code).toBe("bad_key");
  });

  it("i modelli configurati sono quelli correnti, non i ritirati", async () => {
    const { GEMINI_ASR, GEMINI_TRANSLATE } = await import("../src/lib/types");
    expect(GEMINI_ASR).not.toBe("gemini-2.5-flash");
    expect(GEMINI_TRANSLATE).not.toBe("gemini-2.5-flash");
    // nomi con versione (gemini-3.5-flash-lite) o alias stabili (…-latest)
    for (const m of [GEMINI_ASR, GEMINI_TRANSLATE]) expect(m).toMatch(/^gemini-[\d.]+|^gemini-[a-z-]+-latest$/);
  });
});

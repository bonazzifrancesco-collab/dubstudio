import { describe, expect, it } from "vitest";
import { isRateLimited, limitFor, parseRetryMs, withRateLimit } from "../src/lib/limits";

/** Il messaggio reale di Groq quando si usa Whisper sul piano gratuito. */
const GROQ_429 = JSON.stringify({
  error: {
    message:
      "Rate limit reached for model `whisper-large-v3-turbo` in organization `org_01mnk7saeqnamtcefcq4qgqb` service tier `on_demand` on requests per minute (RPM): Limit 10, Used 10, Requested 1. Please try again in 6s.",
    type: "requests",
    code: "rate_limit_exceeded",
  },
});

describe("limiti gratuiti", () => {
  it("Groq e' piu' stretto sulla trascrizione che sulla chat", () => {
    expect(limitFor("groq", "asr").perMinute).toBeLessThan(limitFor("groq", "chat").perMinute);
  });

  it("legge l'attesa dalla frase di Groq", () => {
    expect(parseRetryMs(undefined, GROQ_429)).toBe(6000);
  });

  it("legge attese lunghe (2m59.56s) e retryDelay di Gemini", () => {
    expect(parseRetryMs(undefined, "Please try again in 2m59.56s.")).toBe(179_560);
    expect(parseRetryMs(undefined, '{"retryDelay":"7s"}')).toBe(7_000);
  });

  it("usa Retry-After se presente", () => {
    expect(parseRetryMs(new Headers({ "retry-after": "12" }), "")).toBe(12_000);
  });

  it("riconosce 429 e sovraccarico come limite", () => {
    expect(isRateLimited(429)).toBe(true);
    expect(isRateLimited(503, "model overloaded")).toBe(true);
    expect(isRateLimited(400, "bad request")).toBe(false);
  });

  it("dopo un 429 aspetta e riprova finche' la richiesta passa", async () => {
    let calls = 0;
    const waits: number[] = [];
    // il parser applica +1,5 s di margine: 6 s reali renderebbero il test lento
    const quick429 = GROQ_429.replace("in 6s", "in 0.01s");
    const value = await withRateLimit<string>("groq", "asr", async () => {
      calls++;
      return calls < 3 ? { status: 429, text: quick429 } : { status: 200, text: "", value: "trascritto" };
    }, {
      onWait: (info) => waits.push(info.waitMs),
    });
    expect(value).toBe("trascritto");
    expect(calls).toBe(3);
    expect(waits.length).toBe(2);
    // margine di sicurezza: attesa reale = indicata dal motore + 1,5 s arrotondato
    expect(waits[0]).toBeGreaterThanOrEqual(1_500);
    expect(waits[0]).toBeLessThan(3_000);
  }, 30_000);

  it("se l'attesa supera il budget, smette subito (passa all'altro motore)", async () => {
    let calls = 0;
    await expect(
      withRateLimit<string>(
        "groq",
        "asr",
        async () => {
          calls++;
          return { status: 429, text: GROQ_429 };
        },
        { maxWaitMs: 100 },
      ),
    ).rejects.toThrow(/riprendo tra/);
    expect(calls).toBe(1);
  });
});

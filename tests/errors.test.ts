import { describe, expect, it } from "vitest";
import { friendlyError } from "../src/lib/runner";

/** Gli errori mostrati all'utente devono dire cosa fare, non solo cosa e' rotto. */
describe("messaggi d'errore", () => {
  const cases: [string, RegExp][] = [
    ["Whisper (Groq) 401: invalid api key", /chiave API.*rifiutata/i],
    ["RangeError: WebAssembly.Memory(): could not allocate memory", /memoria del browser/i],
    ["Failed to fetch dynamically imported module: ffmpeg-core.js", /motore video/i],
    ["Nessun parlato riconosciuto: il video non contiene voci?", /non è stato riconosciuto parlato/i],
    ["ProviderError: 429 rate limit reached", /limite gratuito/i],
    ["Nessuna chiave Groq configurata.", /Nessuna chiave AI/i],
    ["TypeError: Failed to fetch", /rete/i],
    ["Video non leggibile dal browser: convertilo in MP4", /MP4 \(H.264/i],
  ];

  for (const [input, pattern] of cases) {
    it(`spiega: ${input.slice(0, 40)}`, () => {
      const out = friendlyError(new Error(input));
      expect(out).toMatch(pattern);
      expect(out.length).toBeGreaterThan(30);
    });
  }

  it("conserva il dettaglio tecnico originale", () => {
    const out = friendlyError(new Error("Whisper (Groq) 401: invalid api key"));
    expect(out).toContain("Dettaglio tecnico");
    expect(out).toContain("invalid api key");
  });

  it("non inventa nulla su un errore sconosciuto", () => {
    expect(friendlyError(new Error("errore strano xyz"))).toBe("errore strano xyz");
  });
});
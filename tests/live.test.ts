// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { synthesizeEdgeMp3 } from "@/lib/edgeTts";
import { groqWhisper, geminiTranscribe, normalizeProviderError } from "@/lib/server/providers";

const hasGroq = Boolean(process.env.GROQ_API_KEY);
const hasGemini = Boolean(process.env.GEMINI_API_KEY);

describe.skipIf(!true)("Edge TTS live (API gratuita, WebSocket server)", () => {
  it("sintetizza italiano e restituisce un MP3 valido", async () => {
    const mp3 = await synthesizeEdgeMp3("Ciao! Questo è un test della voce italiana per il doppiaggio.", "it-IT-DiegoNeural", 1);
    expect(mp3.length).toBeGreaterThan(1000);
    // frame ID3 o sync MP3
    const head = new TextDecoder("latin1").decode(mp3.slice(0, 3));
    const sync = (mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0) || head === "ID3";
    expect(sync).toBe(true);
    mkdirSync(".test-output", { recursive: true });
    writeFileSync(".test-output/tts-live.mp3", mp3);
  }, 60_000);
});

describe.skipIf(!hasGroq)("Groq Whisper live", () => {
  it("trascrive l'MP3 di prova", async () => {
    if (!true) return;
    const mp3 = await synthesizeEdgeMp3("Domani andiamo al mare con tutta la famiglia.", "it-IT-DiegoNeural");
    const out = await groqWhisper(process.env.GROQ_API_KEY as string, new Blob([mp3 as BlobPart], { type: "audio/mpeg" }), {});
    expect(out.cues.length).toBeGreaterThan(0);
    expect(out.cues[0].words?.length).toBeGreaterThan(0);
  }, 90_000);
});

describe.skipIf(!hasGemini)("Gemini live", () => {
  it("trascrive l'MP3 di prova", async () => {
    if (!true) return;
    const mp3 = await synthesizeEdgeMp3("Domani andiamo al mare con tutta la famiglia.", "it-IT-DiegoNeural");
    const out = await geminiTranscribe(process.env.GEMINI_API_KEY as string, new Blob([mp3 as BlobPart], { type: "audio/mpeg" }));
    expect(out.cues.length).toBeGreaterThan(0);
  }, 120_000);
});

describe("errori provider", () => {
  it("normalizza quota e chiavi errate", () => {
    expect(normalizeProviderError("429 rate limit").code).toBe("rate_limit");
    expect(normalizeProviderError("API key not valid").status).toBe(400);
  });
});

import { describe, expect, it } from "vitest";
import { buildSrt, buildVtt, planMix, planTempo, wrapLines, fmtTime } from "@/lib/pipeline";
import { secMsGec, buildSSML, edgeUrl } from "@/lib/edgeTts";
import { mergeAdjacent, normalizeForSpeech } from "@/lib/ai";
import { buildAss } from "@/lib/orchestrator";
import type { Cue } from "@/lib/types";

const cue = (id: number, start: number, end: number, text: string, ttsMs?: number): Cue => ({ id, start, end, text, ttsMs });

describe("SRT", () => {
  it("formatta i tempi SRT", () => {
    expect(fmtTime(0)).toBe("00:00:00,000");
    expect(fmtTime(3723456)).toBe("01:02:03,456");
  });

  it("genera blocchi numerati validi con righe max 42 caratteri", () => {
    const srt = buildSrt([
      cue(1, 1000, 3400, "Ciao, questo è un test del doppiaggio automatico in italiano per vedere come vanno a capo le righe."),
      cue(2, 4000, 5000, "Seconda frase."),
    ]);
    expect(srt).toMatch(/^1\r?\n00:00:01,000 --> /);
    expect(srt).toContain("2\n00:00:0");
    for (const line of srt.split("\n")) {
      if (/-->/.test(line) || /^\d+$/.test(line) || !line) continue;
      expect(line.length).toBeLessThanOrEqual(42);
    }
  });

  it("usa i tempi parola quando disponibili", () => {
    const words = [
      { w: "Oggi", s: 1000, e: 1300 },
      { w: "piove", s: 1300, e: 1700 },
      { w: "molto", s: 5000, e: 5300 },
      { w: "forte", s: 5300, e: 5800 },
    ];
    const srt = buildSrt([{ id: 1, start: 1000, end: 5800, text: "Oggi piove molto forte", words }]);
    expect(srt).toContain("00:00:01,000 --> 00:00:01,700");
    expect(srt).toContain("00:00:05,000 --> 00:00:05,800");
  });

  it("VTT ha l'intestazione e i punti decimali", () => {
    const vtt = buildVtt([cue(1, 0, 1000, "Ciao")]);
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("00:00:00.000 --> 00:00:01.000");
  });

  it("spezza in righe da 42 caratteri senza perdere parole", () => {
    const lines = wrapLines("Uno due tre quattro cinque sei sette otto nove dieci undici dodici");
    expect(lines.join(" ")).toBe("Uno due tre quattro cinque sei sette otto nove dieci undici dodici");
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(42);
  });
});

describe("timing del doppiaggio", () => {
  it("non accelera se la voce entra nello slot", () => {
    expect(planTempo(1000, 3000, 1500, 5000).speed).toBe(1);
  });
  it("accelera (max 1.35) se la voce è troppo lunga", () => {
    const t = planTempo(1000, 3000, 4000, 5000);
    expect(t.speed).toBeGreaterThan(1);
    expect(t.speed).toBeLessThanOrEqual(1.35);
    expect(t.newLen).toBeLessThan(4000);
  });
});

describe("mixer (filtri ffmpeg)", () => {
  it("costruisce una catena con concatenazione + ducking + amix", () => {
    const plan = planMix([cue(1, 1000, 2500, "Ciao", 1200), cue(2, 4000, 5000, "Mondo", 900)], {
      duckDb: 14,
      originalVolume: 0,
      maxSpeed: 1.35,
      totalMs: 8000,
    });
    expect(plan.lines).toHaveLength(2);
    expect(plan.filter).toContain("concat=n=");
    expect(plan.filter).toContain("volume=-14dB");
    expect(plan.filter).toContain("amix=inputs=2");
    // silenzio iniziale + battute + traccia originale nei "buchi"
    expect(plan.filter).toContain("[1:a]atrim=start=0.000:end=1.000");
    expect(plan.filter).toContain("[1:a]atrim=start=2.200:end=4.000");
    expect(plan.filter).toContain("[1:a]atrim=start=4.900:end=8.000");
    expect(plan.totalEnd).toBe(8000);
  });

  it("gestisce un video senza battute", () => {
    const plan = planMix([], { duckDb: 0, originalVolume: 0, maxSpeed: 1.35, totalMs: 5000 });
    expect(plan.filter).toContain("[s0]");
  });
});

describe("Edge TTS", () => {
  it("token Sec-MS-GEC è un SHA-256 esadecimale stabile", async () => {
    const a = await secMsGec();
    const b = await secMsGec();
    expect(a).toMatch(/^[0-9A-F]{16}-[0-9A-F]{64}$/);
    expect(a).toBe(b);
  });
  it("URL WebSocket con token e parametri obbligatori", async () => {
    const u = await edgeUrl();
    expect(u).toMatch(/^wss:\/\/speech\.platform\.bing\.com\/consumer\/speech\/synthesize\/readaloud\/edge\/v1\?/);
    expect(u).toContain("TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4");
    expect(u).toContain("Sec-MS-GEC=");
    expect(u).toContain("Sec-MS-GEC-Version=");
  });
  it("SSML ben formato e con escape", () => {
    const ssml = buildSSML('Ciao "A&B" <3', "it-IT-DiegoNeural", 1);
    expect(ssml).toContain("<voice name='it-IT-DiegoNeural'>");
    expect(ssml).toContain("Ciao &quot;A&amp;B&quot; &lt;3");
    expect(ssml).toContain("rate='+0%'");
  });
});

describe("utilità testo", () => {
  it("unisce battute adiacenti dello stesso periodo", () => {
    const merged = mergeAdjacent([cue(1, 0, 1000, "Ciao a tutti"), cue(2, 1200, 2500, "come state?")]);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe("Ciao a tutti come state?");
  });
  it("non unisce dopo un punto", () => {
    const merged = mergeAdjacent([cue(1, 0, 1000, "Ciao."), cue(2, 1200, 2500, "Come state?")]);
    expect(merged).toHaveLength(2);
  });
  it("normalizza numeri per la sintesi", () => {
    expect(normalizeForSpeech("il 20%")).toBe("il 20 per cento");
    expect(normalizeForSpeech("1,5")).toBe("1 virgola 5");
  });
});

describe("sottotitoli impressi (ASS)", () => {
  it("genera un file ASS con stile e dialoghi", () => {
    const ass = buildAss([{ start: 0, end: 1000, text: "Ciao {a tutti}" }], 1280, 720);
    expect(ass).toContain("[V4+ Styles]");
    expect(ass).toContain("PlayResX: 1280");
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:01.00,IT,,0,0,0,,Ciao a tutti");
  });
});

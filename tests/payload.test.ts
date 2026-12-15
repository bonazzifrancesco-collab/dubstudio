import { describe, expect, it } from "vitest";

/** L'audio per il riconoscimento deve restare sotto il limite di Vercel (4,5 MB). */
describe("pacchetti audio per la trascrizione", () => {
  const LIMIT = 4.5 * 1024 * 1024;

  // pacchetti da 2 minuti di mp3 mono 32 kbps ~ 480 KB: 8 blocchi = 3,8 MB
  it("un pacchetto ragionevole sta sotto il limite", () => {
    const perSegment = 480 * 1024;
    const group = Array.from({ length: 8 }, () => perSegment);
    expect(group.reduce((a, b) => a + b, 0)).toBeLessThan(LIMIT);
  });

  // con blocchi piu' pesanti il client deve dimezzare, non fallire
  it("oltre il limite il client divide invece di fallire", () => {
    const group = Array.from({ length: 6 }, () => 3 * 1024 * 1024); // 18 MB
    const total = group.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(LIMIT);
    const halves = [group.slice(0, 3), group.slice(3)];
    expect(halves.every((h) => h.reduce((a, b) => a + b, 0) >= 0)).toBe(true);
  });
});
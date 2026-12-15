import { describe, expect, it } from "vitest";
import { decryptKeys, encryptKeys, vaultIdFor, verifierFor } from "../src/lib/keys";

const keys = { groq: "gsk_reale_abcdefghijklmnop", gemini: "AIzaSy_reale_1234567890" };
const pass = "passphrase-di-prova-123";

describe("cassaforte delle chiavi", () => {
  it("cifra e decifra le chiavi (round-trip)", async () => {
    const doc = await encryptKeys(keys, pass);
    expect(doc.cipher).not.toContain(keys.groq);
    expect(doc.cipher).not.toContain(keys.gemini);
    expect(await decryptKeys(doc, pass)).toEqual(keys);
  });

  it("l'id del documento deriva dalla passphrase, mai in chiaro", async () => {
    const id = await vaultIdFor(pass);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain(pass);
    expect(await verifierFor(pass)).toBe(await verifierFor(pass));
    expect(await verifierFor(pass)).not.toBe(await verifierFor("altra-passphrase"));
  });

  it("rifiuta la passphrase errata", async () => {
    const doc = await encryptKeys(keys, pass);
    await expect(decryptKeys(doc, "passphrase-sbagliata")).rejects.toThrow(/Passphrase errata/);
  });

  it("rifiuta un testo cifrato manomesso", async () => {
    const doc = await encryptKeys(keys, pass);
    const tampered = { ...doc, cipher: doc.cipher.slice(0, -4) + "AAAA" };
    await expect(decryptKeys(tampered, pass)).rejects.toThrow();
  });

  it("impone una passphrase di almeno 8 caratteri", async () => {
    await expect(encryptKeys(keys, "corta")).rejects.toThrow(/8 caratteri/);
  });
});
// Cassaforte delle chiavi API.
//
// Obiettivo: non dover reinserire (ne' rigenerare) le chiavi Groq/Gemini.
// - Sul dispositivo: localStorage, disponibile anche offline.
// - Nel tuo account: Firestore, cifrato con una passphrase SOLO TUA (PBKDF2 +
//   AES-GCM). Il server e il database non vedono mai le chiavi in chiaro.
// - Il documento remoto e' identificato con SHA-256(passphrase): senza la
//   passphrase giusta non si puo' leggere ne' sovrascrivere.

import type { Engine, SandboxStatus } from "./types";

export type Keys = Record<Engine, string>;

const LS_KEY = "dubstudio.keys.v1";

export interface StoredSecret {
  id: string;
  verifier: string;
  salt: string;
  iv: string;
  cipher: string;
  updatedAt: number;
  uid?: string;
}

const EMPTY: Keys = { groq: "", gemini: "" };

// ---------------------------------------------------------------- locale

export function maskKey(k?: string | null): string {
  if (!k) return "";
  if (k.length <= 8) return "****";
  return `${k.slice(0, 3)}****${k.slice(-4)}`;
}

export function suggestEngine(keys: Partial<Keys>): Engine {
  return keys.groq ? "groq" : "gemini";
}

export function readLocalKeys(): Keys {
  if (typeof window === "undefined") return { ...EMPTY };
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return { groq: String(raw.groq || ""), gemini: String(raw.gemini || "") };
  } catch {
    return { ...EMPTY };
  }
}

export function writeLocalKeys(keys: Keys) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ groq: keys.groq || "", gemini: keys.gemini || "" }));
  } catch {
    /* quota piena */
  }
}

/** Chiavi effettive (quelle del dispositivo). */
export async function loadKeys(): Promise<Keys> {
  return readLocalKeys();
}

export async function saveKeys(keys: Keys): Promise<void> {
  writeLocalKeys(keys);
}

// ---------------------------------------------------------------- crypto

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function derive(auth: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(auth) as BufferSource, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 150_000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Id del documento: solo SHA-256 della passphrase, mai la passphrase stessa. */
export function vaultIdFor(passphrase: string): Promise<string> {
  return sha256Hex(`dubstudio-vault:${passphrase}`);
}

export function verifierFor(passphrase: string): Promise<string> {
  return sha256Hex(`dubstudio-verifier:${passphrase}`);
}

export async function encryptKeys(keys: Keys, passphrase: string): Promise<StoredSecret> {
  if (passphrase.trim().length < 8) throw new Error("La passphrase deve avere almeno 8 caratteri.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const id = await vaultIdFor(passphrase);
  const key = await derive(passphrase, salt);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(id) as BufferSource },
    key,
    enc.encode(JSON.stringify({ groq: keys.groq || "", gemini: keys.gemini || "" })),
  );
  return {
    id,
    verifier: await verifierFor(passphrase),
    salt: toB64(salt),
    iv: toB64(iv),
    cipher: toB64(new Uint8Array(cipher)),
    updatedAt: Date.now(),
  };
}

export async function decryptKeys(doc: StoredSecret, passphrase: string): Promise<Keys> {
  if (!doc?.cipher || !doc.salt || !doc.iv) throw new Error("Cassaforte non valida.");
  if (doc.verifier && doc.verifier !== (await verifierFor(passphrase))) throw new Error("Passphrase errata.");
  const key = await derive(passphrase, fromB64(doc.salt));
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(doc.iv) as BufferSource, additionalData: enc.encode(doc.id) as BufferSource },
      key,
      fromB64(doc.cipher) as BufferSource,
    );
    const obj = JSON.parse(dec.decode(plain)) as Partial<Keys>;
    return { groq: String(obj.groq || ""), gemini: String(obj.gemini || "") };
  } catch {
    throw new Error("Passphrase errata: impossibile aprire la cassaforte.");
  }
}

// ---------------------------------------------------------------- Firestore

export type CloudState = "saved" | "missing" | "no-firebase" | "denied" | "offline" | "error";

export interface VaultResult {
  state: CloudState;
  keys?: Keys;
  message: string;
}

function explain(e: unknown): { state: CloudState; message: string } {
  const anyE = e as { code?: string; message?: string };
  const code = String(anyE?.code || "");
  const text = String(anyE?.message || e || "");
  if (/permission-denied|insufficient/i.test(code + text)) {
    return {
      state: "denied",
      message:
        "Firestore rifiuta l'accesso: attiva il login anonimo (Firebase, sezione Authentication) e ripubblica le regole (firebase deploy --only firestore:rules).",
    };
  }
  if (/unavailable|network|offline/i.test(code + text)) {
    return { state: "offline", message: "Firestore non raggiungibile: riprova quando torna la connessione." };
  }
  return { state: "error", message: `Errore Firebase: ${text.slice(0, 200)}` };
}

/** Salva (o aggiorna) la cassaforte cifrata nel tuo account. */
export async function saveVault(keys: Keys, passphrase: string): Promise<VaultResult> {
  const { firebaseStatus, getDb, ensureAnonAuth } = await import("./firebase");
  if (!firebaseStatus.configured) {
    return { state: "no-firebase", message: "Firebase non configurato: le chiavi restano solo su questo dispositivo." };
  }
  const uid = await ensureAnonAuth();
  if (!uid) return { state: "denied", message: explain({ code: "permission-denied" }).message };
  const db = await getDb();
  if (!db) return { state: "offline", message: "Firestore non disponibile: le chiavi restano sul dispositivo." };
  try {
    const doc = await encryptKeys(keys, passphrase);
    const { setDoc, doc: ref } = await import("firebase/firestore");
    await setDoc(ref(db, "vaults", doc.id), { ...doc, uid });
    return { state: "saved", keys, message: "Chiavi salvate nel tuo account (cifrate): non dovrai piu' reinserirle." };
  } catch (e) {
    if ((e as Error).message?.startsWith("La passphrase")) return { state: "error", message: (e as Error).message };
    const r = explain(e);
    return { state: r.state, message: r.message };
  }
}

/** Recupera le chiavi dal tuo account con la passphrase. */
export async function loadVault(passphrase: string): Promise<VaultResult> {
  const { firebaseStatus, getDb, ensureAnonAuth } = await import("./firebase");
  if (!firebaseStatus.configured) {
    return { state: "no-firebase", message: "Firebase non configurato: nessun archivio remoto disponibile." };
  }
  const uid = await ensureAnonAuth();
  if (!uid) return { state: "denied", message: explain({ code: "permission-denied" }).message };
  const db = await getDb();
  if (!db) return { state: "offline", message: "Firestore non disponibile: riprova." };
  try {
    const { doc: ref, getDoc } = await import("firebase/firestore");
    const id = await vaultIdFor(passphrase);
    const snap = await getDoc(ref(db, "vaults", id));
    if (!snap.exists()) {
      return {
        state: "missing",
        message: "Nessuna cassaforte con questa passphrase: controlla la passphrase oppure salva prima le chiavi.",
      };
    }
    const keys = await decryptKeys(snap.data() as StoredSecret, passphrase);
    writeLocalKeys(keys);
    return { state: "saved", keys, message: "Chiavi recuperate." };
  } catch (e) {
    if ((e as Error).message?.startsWith("Passphrase")) return { state: "error", message: (e as Error).message };
    const r = explain(e);
    return { state: r.state, message: r.message };
  }
}

// ---------------------------------------------------------------- ambiente AI

export type Provider = "server" | "groq" | "gemini" | "none";

export interface AiEnvironment {
  hasServerKey: boolean;
  serverEngine: Engine | null;
  firebase: SandboxStatus;
}

export function pickProvider(keys: Keys, hasServerKey: boolean): Provider {
  if (keys.groq) return "groq";
  if (keys.gemini) return "gemini";
  if (hasServerKey) return "server";
  return "none";
}

export function describeProvider(p: Provider): string {
  switch (p) {
    case "groq":
      return "chiave Groq salvata";
    case "gemini":
      return "chiave Gemini salvata";
    case "server":
      return "chiave sicura del server";
    default:
      return "nessuna chiave";
  }
}
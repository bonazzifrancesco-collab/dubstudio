// Gestione chiavi API: il DB (Firestore) è la fonte di verità condivisa,
// localStorage è solo cache/fallback se Firestore non è configurato.

import type { Engine } from "./types";

export type Keys = Record<Engine, string>;

const LS_KEY = "dubstudio.keys.v1";

export function maskKey(k?: string | null): string {
  if (!k) return "";
  if (k.length <= 8) return "••••";
  return `${k.slice(0, 3)}••••${k.slice(-4)}`;
}

export function suggestEngine(keys: Partial<Keys>): Engine {
  return keys.groq ? "groq" : "gemini";
}

export function readLocalKeys(): Keys {
  if (typeof window === "undefined") return { groq: "", gemini: "" };
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return { groq: String(raw.groq || ""), gemini: String(raw.gemini || "") };
  } catch {
    return { groq: "", gemini: "" };
  }
}

export function writeLocalKeys(keys: Keys) {
  if (typeof window === "undefined") return;
  localStorage.setItem(LS_KEY, JSON.stringify(keys));
}

async function db() {
  if (typeof window === "undefined") return null;
  const { getDb } = await import("./firebase");
  return getDb();
}

export async function loadKeys(): Promise<Keys> {
  const local = readLocalKeys();
  try {
    const d = await db();
    if (!d) return local;
    const { doc, getDoc } = await import("firebase/firestore");
    const snap = await getDoc(doc(d, "config", "keys"));
    if (!snap.exists()) return local;
    const data = snap.data() as Partial<Keys>;
    const merged = { groq: data.groq || "", gemini: data.gemini || "" };
    writeLocalKeys(merged);
    return merged;
  } catch {
    return local;
  }
}

export async function saveKeys(keys: Keys): Promise<void> {
  writeLocalKeys(keys);
  const d = await db();
  if (!d) return;
  const { doc, setDoc } = await import("firebase/firestore");
  await setDoc(doc(d, "config", "keys"), {
    groq: keys.groq || "",
    gemini: keys.gemini || "",
    updatedAt: Date.now(),
  });
}

// Scrittura Firestore indipendente dallo schema dei singoli moduli:
// funziona sia con regole "allowlist" (solo il proprietario, token del job)
// sia con regole aperte di sviluppo.

import { firestoreEnabled, getDb } from "./firebase";

const OPEN = process.env.NEXT_PUBLIC_FIRESTORE_OPEN !== "0";

export function readErrorMessage(e: unknown): string {
  const anyE = e as { code?: string; message?: string };
  if (anyE?.code === "permission-denied") {
    return "Firestore rifiuta la scrittura: verifica le regole (firestore.rules) oppure imposta NEXT_PUBLIC_FIRESTORE_OPEN=1.";
  }
  if (anyE?.code === "unavailable") return "Firestore non raggiungibile: riprova.";
  if (anyE?.code === "invalid-argument" || /maximum.*size|too large/i.test(anyE?.message || "")) {
    return "Documento troppo grande per Firestore (limite 1 MiB).";
  }
  return anyE?.message || String(e);
}

/** Blob → data URL (SRT/ASS/testo: piccoli, stanno in un documento). */
export async function toDataUrl(blob: Blob, name: string): Promise<string> {
  const type = /\.srt$/.test(name) ? "text/plain" : blob.type || "application/octet-stream";
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH));
  return `data:${type};base64,${btoa(bin)}`;
}

export async function putDoc(path: string, data: unknown, withToken = false, token?: string): Promise<void> {
  if (!firestoreEnabled) return;
  const db = await getDb();
  if (!db) return;
  const { doc, setDoc } = await import("firebase/firestore");
  const payload = withToken && token ? { ...(data as object), ownerToken: token } : data;
  await setDoc(doc(db, path), payload as never, { merge: true });
}

export async function getDocShared<T>(path: string): Promise<T | null> {
  if (!firestoreEnabled) return null;
  const db = await getDb();
  if (!db) return null;
  const { doc, getDoc } = await import("firebase/firestore");
  const snap = await getDoc(doc(db, path));
  return snap.exists() ? (snap.data() as T) : null;
}

export async function deleteDocShared(path: string): Promise<void> {
  if (!firestoreEnabled) return;
  const db = await getDb();
  if (!db) return;
  const { doc, deleteDoc } = await import("firebase/firestore");
  await deleteDoc(doc(db, path));
}

export { OPEN };

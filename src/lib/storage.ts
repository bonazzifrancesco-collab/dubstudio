// Storage dei file generati (tutto gratuito):
// - IndexedDB nel browser: copia sempre presente, download immediato (video inclusi);
// - Firestore: i file piccoli (SRT/ASS/testo) sono salvati in "artifacts/{jobId}" come
//   data URL, così restano disponibili anche da altri dispositivi con lo stesso progetto.
//   Per i video servirebbe Firebase Storage (piano Blaze): non necessario.

import type { JobResults } from "./types";
import { firestoreEnabled } from "./firebase";
async function fsdb() {
  return import("./fsdb");
}

export type ResultKey = keyof JobResults;
export const RESULT_KEYS: ResultKey[] = ["videoMp3", "srt", "videoFull", "zip"];

/** Limite prudente per un singolo documento Firestore (1 MiB). */
export const FS_MAX_BYTES = 800_000;

export const KIND_LABEL = {
  videoMp3: "Video doppiato in italiano (musiche ed effetti originali)",
  srt: "Sottotitoli SRT in italiano",
  videoFull: "Video con sottotitoli impressi + audio AAC",
  zip: "Pacchetto ZIP",
} as const;

// ---------------------------------------------------------------- IndexedDB

const DB_NAME = "dubstudio-files";
const STORE = "files";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key: string, value: Blob): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbGet(key: string): Promise<Blob | null> {
  const db = await openDb();
  const value = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as Blob) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return value;
}

async function idbDelete(key: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

// ---------------------------------------------------------------- API

export async function putArtifact(
  jobId: string,
  key: ResultKey,
  file: Blob,
  name: string,
  onProgress?: (pct: number) => void,
): Promise<NonNullable<JobResults[ResultKey]>> {
  // 1) IndexedDB: copia locale sempre presente (download immediato, video inclusi)
  let localOk = true;
  try {
    await idbPut(`${jobId}/${key}`, file);
  } catch {
    localOk = false;
  }
  onProgress?.(0.5);
  // 2) Firestore: solo i file piccoli (SRT), accessibili anche da altri dispositivi
  if (firestoreEnabled && file.size <= FS_MAX_BYTES) {
    try {
      const { putDoc, toDataUrl } = await fsdb();
      await putDoc(`artifacts/${jobId}`, {
        [key]: { url: await toDataUrl(file, name), name, size: file.size },
        updatedAt: Date.now(),
      });
    } catch (e) {
      console.warn("[dubstudio] archivio Firestore non disponibile (file solo in locale)", e);
    }
  }
  onProgress?.(1);
  if (localOk) return { url: `idb:${jobId}/${key}`, size: file.size, name };
  throw new Error("Spazio del browser esaurito: libera spazio e riprova.");
}

export async function getArtifactBlob(url: string): Promise<Blob> {
  if (url.startsWith("idb:")) {
    const blob = await idbGet(url.slice(4));
    if (!blob) throw new Error("File non piu presente nel browser: rielabora il video.");
    return blob;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fallito (${res.status})`);
  return res.blob();
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Link per l'anteprima: `release()` revoca l'URL temporaneo dei file locali. */
export async function previewUrl(url: string): Promise<{ src: string; release: () => void }> {
  if (!url.startsWith("idb:")) return { src: url, release: () => {} };
  const objectUrl = URL.createObjectURL(await getArtifactBlob(url));
  return { src: objectUrl, release: () => URL.revokeObjectURL(objectUrl) };
}

export async function localArtifact(jobId: string, key: ResultKey): Promise<Blob | null> {
  return idbGet(`${jobId}/${key}`).catch(() => null);
}

/** Scarica un artefatto: prima la copia locale, poi l'archivio Firestore, poi l'SRT dai cue. */
export async function downloadArtifact(jobId: string, key: ResultKey, name: string) {
  if (firestoreEnabled) {
    try {
      const { getDocShared } = await fsdb();
      const doc = await getDocShared<Record<string, { url: string; name?: string }>>(`artifacts/${jobId}`);
      const art = doc?.[key];
      if (art?.url && art.url.startsWith("data:")) {
        downloadBlob(await getArtifactBlob(art.url), art.name || name);
        return;
      }
    } catch {
      /* ignora */
    }
  }
  const local = await localArtifact(jobId, key);
  if (local) {
    downloadBlob(local, name);
    return;
  }
  const { buildSrt } = await import("./pipeline");
  const { getCues } = await import("./cueStore");
  const meta = await getCues(jobId);
  if (meta && key === "srt") {
    downloadBlob(new Blob([buildSrt(meta.cues)], { type: "text/plain;charset=utf-8" }), name);
    return;
  }
  throw new Error("File non piu disponibile: libera spazio nel browser o rielabora il video.");
}

export async function readResults(jobId: string): Promise<JobResults | undefined> {
  if (!firestoreEnabled) return undefined;
  try {
    const { getDocShared } = await fsdb();
    const doc = await getDocShared<{ results?: JobResults }>(`jobs/${jobId}`);
    return doc?.results;
  } catch {
    return undefined;
  }
}

/** Rimuove i file di un job (browser + archivio Firestore). */
export async function deleteArtifacts(jobId: string) {
  for (const key of RESULT_KEYS) await idbDelete(`${jobId}/${key}`).catch(() => {});
  if (firestoreEnabled) {
    try {
      const { deleteDocShared } = await fsdb();
      await deleteDocShared(`artifacts/${jobId}`);
    } catch {
      /* ignora */
    }
  }
}

/** Copia i risultati nel documento del job (best effort, regole permettendo). */
export async function attachResults(jobId: string, results: JobResults) {
  if (!firestoreEnabled) return;
  try {
    const { putDoc } = await fsdb();
    await putDoc(`jobs/${jobId}`, { results });
  } catch (e) {
    console.warn("[dubstudio] results non salvati su Firestore", e);
  }
}

/**
 * Conserva il VIDEO ORIGINALE in locale: senza di esso un lavoro interrotto
 * (limite gratuito, ricarica della pagina) non si puo' riprendere senza
 * ricaricare il file a mano.
 */
export async function keepSource(jobId: string, file: Blob) {
  try {
    await idbPut(`${jobId}/source`, file);
  } catch (e) {
    console.warn("[dubstudio] video originale non conservato in locale", e);
  }
}

export async function getSource(jobId: string): Promise<Blob | null> {
  try {
    return await idbGet(`${jobId}/source`);
  } catch {
    return null;
  }
}

export async function dropSource(jobId: string) {
  await idbDelete(`${jobId}/source`).catch(() => {});
}
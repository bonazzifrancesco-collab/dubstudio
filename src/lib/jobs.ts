// Job di doppiaggio: metadati su Firestore (+ cache localStorage),
// file su Firebase Storage se configurato, altrimenti storage locale (IDB).

import type { Job, JobStage } from "./types";
import { firestoreEnabled, getDb, readErrorMessage, storageEnabled } from "./firebase";

const LS_JOBS = "dubstudio.jobs.v1";
const MAX_LOCAL_JOBS = 40;

function stripToken(job: Job): Job {
  return { ...job, ownerToken: undefined };
}

function readLocal(): Job[] {
  if (typeof window === "undefined") return [];
  try {
    const arr = JSON.parse(localStorage.getItem(LS_JOBS) || "[]") as Job[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeLocal(jobs: Job[]) {
  if (typeof window === "undefined") return;
  const trimmed = [...jobs].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_LOCAL_JOBS);
  try {
    localStorage.setItem(LS_JOBS, JSON.stringify(trimmed));
  } catch {
    /* quota */
  }
}

export function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function token(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function listJobs(): Promise<Job[]> {
  let jobs = readLocal();
  const db = firestoreEnabled ? await getDb() : null;
  if (db) {
    try {
      const { collection, getDocs, limit, orderBy, query } = await import("firebase/firestore");
      const snap = await getDocs(query(collection(db, "jobs"), orderBy("createdAt", "desc"), limit(MAX_LOCAL_JOBS)));
      jobs = snap.docs.map((d) => stripToken(d.data() as Job));
      writeLocal(jobs);
    } catch (e) {
      console.warn("[dubstudio] lettura job da Firestore fallita, uso la cache locale", e);
    }
  }
  return jobs.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getJob(id: string): Promise<Job | null> {
  const local = readLocal().find((j) => j.id === id) || null;
  const db = firestoreEnabled ? await getDb() : null;
  if (db) {
    try {
      const { doc, getDoc } = await import("firebase/firestore");
      const snap = await getDoc(doc(db, "jobs", id));
      if (snap.exists()) return stripToken(snap.data() as Job);
    } catch (e) {
      console.warn("[dubstudio] lettura job fallita", e);
    }
  }
  return local ? stripToken(local) : null;
}

export function createLocalJob(partial: Partial<Job> & { title: string; sourceSize: number; sourceKind: Job["sourceKind"] }): Job & { ownerToken: string } {
  const now = Date.now();
  const job = {
    id: newId(),
    createdAt: now,
    updatedAt: now,
    durationMs: 0,
    stage: "queued" as JobStage,
    progress: 0,
    asr: "groq" as const,
    translate: "groq" as const,
    voice: "it-IT-DiegoNeural",
    duckDb: 0,
    originalVolume: 0,
    tracks: "auto" as const,
    cues: 0,
    ...partial,
    ownerToken: token(),
  };
  const all = readLocal().filter((j) => j.id !== job.id);
  all.push(job);
  writeLocal(all);
  return job;
}

export async function saveJob(job: Job): Promise<void> {
  const now = Date.now();
  const toSave: Job = { ...job, updatedAt: now };
  const all = readLocal().filter((j) => j.id !== job.id);
  all.push(toSave);
  writeLocal(all);
  const db = firestoreEnabled ? await getDb() : null;
  if (!db) return;
  try {
    const { doc, setDoc } = await import("firebase/firestore");
    const data: Record<string, unknown> = { ...toSave };
    Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
    await setDoc(doc(db, "jobs", job.id), data);
  } catch (e) {
    throw new Error(`Salvataggio su Firestore fallito: ${readErrorMessage(e)}`);
  }
}

export async function updateJob(
  id: string,
  patch: Partial<Job>,
  ownerToken?: string,
  opts: { firestore?: boolean } = {},
): Promise<void> {
  const all = readLocal();
  const idx = all.findIndex((j) => j.id === id);
  if (idx >= 0) {
    all[idx] = { ...all[idx], ...patch, updatedAt: Date.now() };
    writeLocal(all);
  }
  if (opts.firestore === false || !firestoreEnabled) return;
  const db = await getDb();
  if (!db) return;
  try {
    const { doc, setDoc } = await import("firebase/firestore");
    const data: Record<string, unknown> = { ...patch, updatedAt: Date.now() };
    Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
    if (ownerToken) data.ownerToken = ownerToken;
    await setDoc(doc(db, "jobs", id), data, { merge: true });
  } catch (e) {
    throw new Error(`Aggiornamento su Firestore fallito: ${readErrorMessage(e)}`);
  }
}

export async function deleteJob(id: string, ownerToken?: string): Promise<void> {
  writeLocal(readLocal().filter((j) => j.id !== id));
  if (storageEnabled) {
    try {
      const { deleteArtifacts } = await import("./storage");
      await deleteArtifacts(id);
    } catch (e) {
      console.warn("[dubstudio] eliminazione file Storage fallita", e);
    }
  }
  if (!firestoreEnabled) return;
  const db = await getDb();
  if (!db) return;
  try {
    const { deleteDoc, doc } = await import("firebase/firestore");
    const ref = doc(db, "jobs", id);
    let lastError: unknown = null;
    // Le regole possono limitare la cancellazione ad alcuni campi:
    // in quel caso si ripete DELETE finché il documento è eliminato.
    for (let i = 0; i < 4; i++) {
      try {
        await deleteDoc(ref);
        return;
      } catch (e) {
        lastError = e;
        await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
    }
    throw lastError;
  } catch (e) {
    throw new Error(`Eliminazione su Firestore fallita: ${readErrorMessage(e)}`);
  }
}

export function ownerTokenOf(id: string): string | undefined {
  return readLocal().find((j) => j.id === id)?.ownerToken;
}

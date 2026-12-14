// Archivio dei cue (testi/tempi/voci) per ogni job: Firestore se configurato,
// inoltre cache locale in localStorage (minuscoli).

import type { Cue, VoiceOption } from "./types";
import { firestoreEnabled, getDb } from "./firebase";

const LS = "dubstudio.cues.v1";
const MAX = 15;

export interface CueMeta {
  jobId: string;
  title: string;
  cues: Cue[];
  updatedAt: number;
}

function readLocal(): CueMeta[] {
  if (typeof window === "undefined") return [];
  try {
    const arr = JSON.parse(localStorage.getItem(LS) || "[]") as CueMeta[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeLocal(meta: CueMeta) {
  const all = readLocal().filter((m) => m.jobId !== meta.jobId);
  all.unshift(meta);
  try {
    localStorage.setItem(LS, JSON.stringify(all.slice(0, MAX)));
  } catch {
    try {
      localStorage.setItem(LS, JSON.stringify([meta]));
    } catch {
      /* quota piena: si resta solo su Firestore */
    }
  }
}

export async function saveCues(jobId: string, title: string, cues: Cue[]): Promise<void> {
  const meta: CueMeta = { jobId, title, cues, updatedAt: Date.now() };
  writeLocal(meta);
  if (!firestoreEnabled) return;
  try {
    const db = await getDb();
    if (!db) return;
    const { doc, setDoc } = await import("firebase/firestore");
    await setDoc(doc(db, "cues", jobId), { jobId, title, cues, updatedAt: meta.updatedAt });
  } catch (e) {
    console.warn("[dubstudio] cue non salvati su Firestore", e);
  }
}

export async function getCues(jobId: string): Promise<CueMeta | null> {
  const local = readLocal().find((m) => m.jobId === jobId) || null;
  if (firestoreEnabled) {
    try {
      const db = await getDb();
      if (db) {
        const { doc, getDoc } = await import("firebase/firestore");
        const snap = await getDoc(doc(db, "cues", jobId));
        if (snap.exists()) return snap.data() as CueMeta;
      }
    } catch (e) {
      console.warn("[dubstudio] lettura cue fallita", e);
    }
  }
  return local;
}

export async function deleteCues(jobId: string): Promise<void> {
  const all = readLocal().filter((m) => m.jobId !== jobId);
  localStorage.setItem(LS, JSON.stringify(all));
  if (!firestoreEnabled) return;
  try {
    const db = await getDb();
    if (!db) return;
    const { deleteDoc, doc } = await import("firebase/firestore");
    await deleteDoc(doc(db, "cues", jobId)).catch(() => {});
  } catch {
    /* ignora */
  }
}

export function voiceCacheGet(): VoiceOption[] | null {
  try {
    const raw = localStorage.getItem("dubstudio.voices.v1");
    if (!raw) return null;
    const { at, voices } = JSON.parse(raw) as { at: number; voices: VoiceOption[] };
    if (Date.now() - at > 24 * 3600_000) return null;
    return voices;
  } catch {
    return null;
  }
}

export function voiceCacheSet(voices: VoiceOption[]) {
  try {
    localStorage.setItem("dubstudio.voices.v1", JSON.stringify({ at: Date.now(), voices }));
  } catch {
    /* ignora */
  }
}

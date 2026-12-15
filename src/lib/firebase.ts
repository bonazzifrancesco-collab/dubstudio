// Firebase: configurazione condivisa da Firestore (cassaforte delle chiavi,
// storico lavori) e Auth (login anonimo, per tenere ogni cassaforte privata).
// Se il progetto Firebase non è configurato l'app resta 100% locale nel browser:
// nessuna credenziale inventata, nessuna chiamata inutile.

import type { FirebaseOptions } from "firebase/app";
import type { SandboxStatus } from "./types";

const env = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

/** Configurato solo se ci sono i valori veri (chiave + progetto). */
export const firebaseStatus: SandboxStatus = {
  configured: Boolean(env.apiKey && env.projectId),
  anonAuth: process.env.NEXT_PUBLIC_FIREBASE_ANON !== "0",
  projectId: env.projectId || null,
};

export const firestoreEnabled = firebaseStatus.configured;
export const storageEnabled = Boolean(env.storageBucket && env.apiKey);

const options: FirebaseOptions = {
  apiKey: env.apiKey,
  authDomain: env.authDomain,
  projectId: env.projectId,
  storageBucket: env.storageBucket,
  messagingSenderId: env.messagingSenderId,
  appId: env.appId,
};

let appPromise: Promise<import("firebase/app").FirebaseApp> | null = null;

export async function getFirebaseApp() {
  if (typeof window === "undefined") throw new Error("Firebase è disponibile solo nel browser");
  if (!appPromise) {
    appPromise = (async () => {
      const { initializeApp, getApps, getApp } = await import("firebase/app");
      return getApps().length ? getApp() : initializeApp(options);
    })();
  }
  return appPromise;
}

/** Login anonimo: dà a ogni browser un uid stabile, così Firestore può
 *  permettere a ciascuno di leggere SOLO la propria cassaforte. */
export async function ensureAnonAuth(): Promise<string | null> {
  if (!firebaseStatus.configured) return null;
  const app = await getFirebaseApp();
  const { getAuth, onAuthStateChanged, signInAnonymously } = await import("firebase/auth");
  const auth = getAuth(app);
  if (auth.currentUser) return auth.currentUser.uid;
  try {
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  } catch (e) {
    const code = (e as { code?: string }).code || "";
    console.warn("[dubstudio] login anonimo non disponibile", code, e);
    if (/operation-not-allowed|admin-restricted/i.test(code)) {
      console.warn("[dubstudio] Attiva Authentication → Anonymous nella console Firebase.");
      return null;
    }
    // attesa breve: a volte il login anonimo parte con qualche istante di ritardo
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 8000);
      const unsub = onAuthStateChanged(auth, (u) => {
        clearTimeout(t);
        unsub();
        resolve(u?.uid || null);
      });
    });
  }
}

let dbPromise: Promise<import("firebase/firestore").Firestore | null> | null = null;

export async function getDb(): Promise<import("firebase/firestore").Firestore | null> {
  if (typeof window === "undefined" || !firestoreEnabled) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      // il login (se attivo) precede l'uso: le regole Firestore confrontano uid
      await ensureAnonAuth();
      const app = await getFirebaseApp();
      const { initializeFirestore, persistentLocalCache, getFirestore } = await import("firebase/firestore");
      try {
        return initializeFirestore(app, { localCache: persistentLocalCache() });
      } catch {
        return getFirestore(app);
      }
    })().catch((e) => {
      console.warn("[dubstudio] Firestore non disponibile", e);
      return null;
    });
  }
  return dbPromise;
}

export function readErrorMessage(e: unknown): string {
  const anyE = e as { code?: string; message?: string };
  if (anyE?.code === "permission-denied") {
    return "Firestore rifiuta la scrittura: verifica le regole (firestore.rules) e il login anonimo.";
  }
  if (anyE?.code === "unavailable") return "Firestore non raggiungibile: riprova.";
  if (anyE?.code === "storage/quota-exceeded") return "Quota Firebase Storage esaurita (piano Spark: 5 GB).";
  return anyE?.message || String(e);
}

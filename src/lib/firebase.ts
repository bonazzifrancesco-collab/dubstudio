// Firebase: configurazione base condivisa da Firestore, Auth e Storage.
// Se il progetto Firebase non è configurato l'app resta 100% locale nel browser.

import type { FirebaseOptions } from "firebase/app";

const defaults: FirebaseOptions = {
  apiKey: "AIzaSyBn69G5RD5EeRHskmD71UAbJRB3fVZD6w0",
  authDomain: "dubstudio-8f4c2.firebaseapp.com",
  projectId: "dubstudio-8f4c2",
  storageBucket: "dubstudio-8f4c2.firebasestorage.app",
  messagingSenderId: "599775744768",
  appId: "1:599775744768:web:3b1f0c2f8f7a91c4e0d5a6",
};

const env = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const options: FirebaseOptions = { ...defaults };
for (const [k, v] of Object.entries(env)) {
  if (v) (options as Record<string, string>)[k] = v;
}

/** Account "senza login" stabile per browser: le regole Firestore possono
 *  così consentire lettura/scrittura solo al proprietario del job. */
export const anonAuth = process.env.NEXT_PUBLIC_FIREBASE_ANON === "1";

export const firestoreEnabled = Boolean(options.projectId && options.apiKey);
export const storageEnabled = Boolean(options.storageBucket && options.apiKey);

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

/** Accesso anonimo (se abilitato): necessario per le regole di sicurezza per-owner. */
export async function ensureAnonAuth(): Promise<string | null> {
  if (!anonAuth) return null;
  const app = await getFirebaseApp();
  const { getAuth, signInAnonymously } = await import("firebase/auth");
  const auth = getAuth(app);
  if (auth.currentUser) return auth.currentUser.uid;
  try {
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  } catch (e) {
    console.warn("[dubstudio] auth anonima non disponibile: le regole Firestore devono consentire l'accesso.", e);
    return null;
  }
}

let dbPromise: Promise<import("firebase/firestore").Firestore | null> | null = null;

export async function getDb(): Promise<import("firebase/firestore").Firestore | null> {
  if (typeof window === "undefined" || !firestoreEnabled) return null;
  if (!dbPromise) {
    dbPromise = (async () => {
      // Nessun login: le regole Firestore lavorano per "oscurazione dell'id"
      // (vedi firestore.rules). L'auth anonima resta opzionale.
      if (anonAuth) await ensureAnonAuth();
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
    return "Firestore rifiuta la scrittura: controlla le regole (firestore.rules nel repo) e l'Anonymous auth.";
  }
  if (anyE?.code === "unavailable") return "Firestore non raggiungibile: riprova.";
  if (anyE?.code === "storage/quota-exceeded") return "Quota Firebase Storage esaurita (piano Spark: 5 GB).";
  return anyE?.message || String(e);
}

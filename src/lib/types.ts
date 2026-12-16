// Tipi condivisi tra client e server (nessuna dipendenza, importabili ovunque).

export type Engine = "groq" | "gemini";

export type AsrProvider = "auto" | "groq" | "gemini";

/** Word con timing in millisecondi (relativi all'inizio del file audio). */
export interface Word {
  w: string;
  s: number;
  e: number;
}

export interface Cue {
  id: number;
  start: number;
  end: number;
  /** Testo nella lingua originale (quando il motore lo restituisce). */
  original?: string;
  /** Testo tradotto: è questo che viene doppiato e sottotitolato. */
  text: string;
  words?: Word[];
  /** Durata (ms) dell'audio generato per il doppiaggio. */
  ttsMs?: number;
}

export interface Transcript {
  language?: string;
  segments: Cue[];
}

export interface VoiceOption {
  id: string;
  name: string;
  gender: string;
  locale: string;
  friendly: string;
  tags: string[];
}

/** Esito di una verifica di chiave API (Groq/Gemini). */
export interface KeyCheck {
  engine: Engine;
  /** true = verifica completata (indipendentemente dal risultato) */
  ok: boolean;
  /** chiave accettata dal provider */
  valid: boolean;
  message: string;
}

/** Stato della configurazione Firebase (cassaforte chiavi e storico). */
export interface SandboxStatus {
  configured: boolean;
  anonAuth: boolean;
  projectId: string | null;
}

export type JobStage =
  | "queued"
  | "extract"
  | "transcribe"
  | "translate"
  | "tts"
  | "mix"
  | "done"
  | "error";

export interface JobError {
  stage: JobStage;
  code: string;
  message: string;
}

/** Come riprendere un lavoro interrotto. */
export interface JobRecovery {
  /** auto = attesa + ripresa da sola; retry/keys/shorter = serve l'utente */
  kind: "auto" | "retry" | "keys" | "shorter";
  resumeAt?: number;
  reason?: "limite" | "memoria" | "chiave" | "errore";
}

export interface JobResults {
  videoMp3?: { url: string; size: number; name: string };
  srt?: { url: string; size: number; name: string };
  videoFull?: { url: string; size: number; name: string };
  zip?: { url: string; size: number; name: string };
}

/** Metadati di un job di doppiaggio, salvati su Firestore. */
export interface Job {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  sourceSize: number;
  sourceKind: "file" | "url";
  durationMs: number;
  stage: JobStage;
  progress: number;
  note?: string;
  sourceLanguage?: string;
  asr: AsrProvider;
  translate: Engine | "auto";
  voice: string;
  duckDb: number;
  originalVolume: number;
  tracks: "auto" | "dual";
  cues: number;
  error?: JobError;
  /** il job si e' fermato per il limite gratuito: riprende da solo a questo orario (ms) */
  resumeAt?: number;
  /** come si puo' riprendere dopo un'interruzione */
  recovery?: JobRecovery;
  results?: JobResults;
  /** token segreto per leggere/cancellare il job senza account. */
  ownerToken?: string;
  deletedAt?: number;
}

/** Nomi leggibili delle fasi (per i messaggi di avanzamento). */
export const STAGE_NAMES: Record<string, string> = {
  queued: "in coda",
  extract: "estrazione audio",
  transcribe: "riconoscimento voce",
  translate: "traduzione",
  tts: "sintesi vocale",
  mix: "mix e mux",
  render: "render finale",
};

/** Cosa succede, in parole semplici, in ogni fase. */
export const STAGE_HINTS: Record<string, string> = {
  extract: "Si sta leggendo il video e preparando l'audio.",
  transcribe: "L'AI sta ascoltando il video e scrivendo le battute.",
  translate: "Le battute vengono adattate in italiano.",
  tts: "Le battute italiane diventano voce.",
  mix: "La voce viene unita a musiche ed effetti originali.",
  render: "I sottotitoli vengono impressi nel video.",
};
export const STAGES: { id: JobStage; label: string }[] = [
  { id: "extract", label: "Estrazione audio" },
  { id: "transcribe", label: "Riconoscimento voce" },
  { id: "translate", label: "Traduzione" },
  { id: "tts", label: "Sintesi vocale" },
  { id: "mix", label: "Mix e mux" },
];

export const GROQ_WHISPER = "whisper-large-v3-turbo";
// Gemini 2.5 Flash non e' piu' disponibile per i nuovi account (Google risponde
// 404 "no longer available to new users"). Per la trascrizione uso l'alias
// "-latest" del modello lite: non viene ritirato come i nomi con la versione.
export const GEMINI_ASR = "gemini-flash-lite-latest";
export const GROQ_TRANSLATE = "llama-3.3-70b-versatile";
export const GEMINI_TRANSLATE = "gemini-3.5-flash-lite";

export const GROQ_URL = "https://api.groq.com/openai/v1";
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta";

/** Lingua di destinazione del doppiaggio. */
export const TARGET_LOCALE = "it-IT";
export const TARGET_LANG_NAME = "italiano";

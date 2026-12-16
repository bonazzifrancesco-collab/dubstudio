// Server-side: richieste verso Groq e Google Gemini con chiavi "BYOK".
// Le chiavi arrivano dall'utente e sono salvate nel suo archivio privato
// (Firestore), oppure da variabili d'ambiente per un'istanza personale.

import {
  GEMINI_ASR,
  GEMINI_TRANSLATE,
  GEMINI_URL,
  GROQ_TRANSLATE,
  GROQ_URL,
  GROQ_WHISPER,
  type Cue,
  type Engine,
} from "@/lib/types";

export type KeyMap = Partial<Record<Engine, string>>;

export class ProviderError extends Error {
  status: number;
  code: string;
  constructor(code: string, message: string, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function normalizeProviderError(e: unknown): ProviderError {
  const status = e instanceof ProviderError ? e.status : 502;
  const msg = (e instanceof Error ? e.message : String(e)) || "Errore sconosciuto";
  if (/no longer available|NOT_FOUND|is not found|not supported for/i.test(msg)) {
    return new ProviderError("model_unavailable", "Modello AI non piu' disponibile: aggiorna la pagina e riprova.", 502);
  }
  if (/api key not valid|API_KEY_INVALID|invalid api key|PERMISSION_DENIED|auth|Whisper \(Groq\) 401/i.test(msg)) {
    return new ProviderError("bad_key", "Chiave API non valida: controlla le Impostazioni.", 400);
  }
  if (/429|rate.?limit|quota exceeded|resource_exhausted/i.test(msg)) {
    return new ProviderError(
      "rate_limit",
      "Limite gratuito raggiunto (Groq/Gemini). Riprovo automaticamente tra poco.",
      429,
    );
  }
  if (e instanceof ProviderError) return e;
  return new ProviderError("provider_error", msg.slice(0, 600), status);
}

function timeoutSignal(ms: number) {
  return AbortSignal.timeout(ms);
}

export interface Captured<T> {
  status: number;
  text: string;
  headers: Headers;
  value?: T;
}

/**
 * Esegue una chiamata al motore e restituisce stato/corpo anche quando la
 * risposta e' un errore (429, 500…), cosi' chi chiama puo' applicare l'attesa
 * automatica invece di interrompere il doppiaggio.
 */
/**
 * Copia dell'errore con messaggio pulito (senza il JSON grezzo con status/code).
 * Serve a classificare bene: prima un 404 "model not found" conteneva la parola
 * "quota" nel corpo e veniva mostrato come "limite gratuito raggiunto".
 */
function cleanProviderError(e: ProviderError): ProviderError {
  return normalizeProviderError(e);
}

export async function capture<T>(run: () => Promise<T>): Promise<Captured<T>> {
  try {
    return { status: 200, text: "", headers: new Headers(), value: await run() };
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    const clean = cleanProviderError(e);
    return { status: clean.status, text: clean.message, headers: new Headers(), value: undefined };
  }
}

export function resolveKey(engine: Engine, bodyKey: unknown): string {
  const fromBody = typeof bodyKey === "string" && bodyKey.trim().length > 10 ? bodyKey.trim() : "";
  if (fromBody) {
    // le chiavi finte dei test non devono mai finire in una richiesta
    if (/^(gsk_test|test|dummy|fake)/i.test(fromBody)) {
      throw new ProviderError("bad_key", "Chiave di prova: inserisci la tua chiave gratuita reale.", 400);
    }
    return fromBody;
  }
  // Modalità "uso personale": una chiave sicura nel server permette a chiunque
  // apra l'app di elaborare senza inserire nulla. Le quote gratuite sono comuni.
  const envKey =
    engine === "groq"
      ? process.env.GROQ_API_KEY
      : process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (envKey) return envKey;
  throw new ProviderError("no_key", `Nessuna chiave ${engine === "groq" ? "Groq" : "Gemini"} configurata.`, 400);
}

/** true se esiste almeno una chiave dell'ambiente (uso personale). */
export function hasServerKey(): boolean {
  return Boolean(process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
}

/** Motore da usare quando il browser non invia nessuna chiave. */
export function serverEngine(): Engine | null {
  if (process.env.GROQ_API_KEY) return "groq";
  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) return "gemini";
  return null;
}

// ------------------------------------------------------------------ Groq

export async function groqWhisper(
  key: string,
  audio: Blob,
  opts: { language?: string; filename?: string },
): Promise<{ language: string; cues: Cue[] }> {
  const form = new FormData();
  form.append("file", audio, opts.filename || "audio.mp3");
  form.append("model", GROQ_WHISPER);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  if (opts.language) form.append("language", opts.language);
  form.append("temperature", "0");

  const res = await fetch(`${GROQ_URL}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: timeoutSignal(100_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ProviderError("asr_failed", `Whisper (Groq) ${res.status}: ${text.slice(0, 400)}`, res.status);
  const data = JSON.parse(text) as {
    language?: string;
    segments?: { start: number; end: number; text: string; no_speech_prob?: number }[];
    words?: { word: string; start: number; end: number }[];
  };
  const allWords = (data.words || []).map((w) => ({
    w: w.word,
    s: Math.round(w.start * 1000),
    e: Math.round(w.end * 1000),
  }));

  // Assegna ogni parola al segmento Whisper che contiene il suo punto medio.
  const segments = data.segments || [];
  const cues: Cue[] = [];
  let wi = 0;
  segments.forEach((seg, i) => {
    const s = seg.start * 1000;
    const e = seg.end * 1000;
    const words: typeof allWords = [];
    while (wi < allWords.length && (allWords[wi].s + allWords[wi].e) / 2 < e) {
      if ((allWords[wi].s + allWords[wi].e) / 2 >= s - 50) words.push(allWords[wi]);
      wi++;
    }
    const clean = seg.text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    cues.push({ id: i + 1, start: Math.round(s), end: Math.round(e), original: clean, text: clean, words });
  });
  if (!cues.length) {
    return { language: data.language || "und", cues: allWords.map((w, i) => ({ id: i + 1, start: w.s, end: w.e, text: w.w })) };
  }
  return { language: data.language || "und", cues };
}

export async function groqTranslate(
  key: string,
  cues: Cue[],
  context: string,
): Promise<string[]> {
  const sys = [
    "Sei un adattatore dialoghista professionista per doppiaggio italiano.",
    "Traduci ogni frase in italiano naturale, parlato e sincronizzabile con il labiale.",
    "Regole: mantieni il senso, lo stile e l'ironia; usa un fraseggio BREVE (idealmente non oltre il 10% più lungo dell'originale).",
    "Mantieni nomi propri, termini tecnici, numeri e sigle. Niente note, niente traduzioni letterali, niente aggiunte.",
    "Rispondi SOLO con JSON valido: {\"t\": [\"traduzione 1\", \"traduzione 2\", ...]} con un elemento per ogni testo ricevuto, nello stesso ordine.",
    context ? `Contesto del video: ${context}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const res = await fetch(`${GROQ_URL}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: GROQ_TRANSLATE,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: sys },
        { role: "user", content: JSON.stringify({ testi: cues.map((c) => c.original || c.text) }) },
      ],
    }),
    signal: timeoutSignal(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ProviderError("translate_failed", `Traduzione (Groq) ${res.status}: ${text.slice(0, 400)}`, res.status);
  const data = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content || "";
  let arr: unknown;
  try {
    const parsed = JSON.parse(content) as { t?: unknown; traduzioni?: unknown };
    arr = parsed.t || parsed.traduzioni;
  } catch {
    throw new ProviderError("translate_failed", "Risposta del traduttore non valida: riprova.");
  }
  if (!Array.isArray(arr) || arr.length !== cues.length) {
    throw new ProviderError("translate_failed", `Il traduttore ha restituito ${Array.isArray(arr) ? arr.length : 0} righe su ${cues.length}.`);
  }
  return arr.map((x) => String(x ?? "").trim());
}

// ------------------------------------------------------------------ Gemini

function geminiUrl(model: string, action: string) {
  return `${GEMINI_URL}/models/${model}:${action}`;
}

async function geminiFetch(key: string, url: string, body: unknown, timeoutMs = 120_000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: timeoutSignal(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    const msg = /API_KEY_INVALID/.test(text) ? "API key not valid" : `Gemini ${res.status}: ${text.slice(0, 400)}`;
    throw new ProviderError("gemini_failed", msg, res.status);
  }
  return JSON.parse(text) as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  };
}

function geminiText(resp: { candidates?: { content?: { parts?: { text?: string }[] } }[] }): string {
  return (resp.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
}

const GEMINI_ASR_PROMPT = `Sei un trascrittore professionista. Trascrivi SOLO il parlato presente nell'audio.
Rispondi con JSON valido, senza testo fuori dal JSON, in questo formato:
{"language":"<codice ISO della lingua parlata>","segments":[{"start":<secondi con decimali>,"end":<secondi>,"text":"<testo originale>"}]}
Regole:
- segmenti di una frase (max ~7 secondi), con start/end in secondi dall'inizio dell'audio, non sovrapposti e in ordine crescente;
- copy fedele, punteggiatura curata, niente traduzioni;
- ignora musica e rumori senza voce; se non c'è parlato restituisci segments vuoto.`;

export async function geminiTranscribe(key: string, audio: Blob, offsetMs = 0): Promise<{ language: string; cues: Cue[] }> {
  const b64 = Buffer.from(await audio.arrayBuffer()).toString("base64");
  const resp = await geminiFetch(key, geminiUrl(GEMINI_ASR, "generateContent"), {
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "audio/mp3", data: b64 } },
          { text: GEMINI_ASR_PROMPT },
        ],
      },
    ],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  });
  const raw = geminiText(resp);
  let parsed: { language?: string; segments?: { start: number; end: number; text: string }[] };
  try {
    parsed = JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new ProviderError("asr_failed", "Gemini non ha restituito una trascrizione valida.");
    parsed = JSON.parse(m[0]);
  }
  const cues = (parsed.segments || [])
    .filter((s) => s.text && s.text.trim())
    .map((s, i) => ({
      id: i + 1,
      start: Math.round(s.start * 1000 + offsetMs),
      end: Math.round(s.end * 1000 + offsetMs),
      original: s.text.trim(),
      text: s.text.trim(),
    }));
  return { language: parsed.language || "und", cues };
}

export async function geminiTranslate(key: string, cues: Cue[], context: string): Promise<string[]> {
  const prompt = `Sei un adattatore dialoghista professionista per doppiaggio italiano.
Traduci in italiano naturale e parlato, sincronizzabile con il labiale, mantenendo senso, stile e ironia; fraseggio breve (non oltre ~10% più lungo dell'originale). Mantieni nomi propri, numeri e sigle. Niente note.
${context ? `Contesto del video: ${context}\n` : ""}
Restituisci JSON: {"t":["traduzione 1","traduzione 2", ...]} con un elemento per ogni testo, nello stesso ordine.
Testi: ${JSON.stringify(cues.map((c) => c.original || c.text))}`;
  const resp = await geminiFetch(key, geminiUrl(GEMINI_TRANSLATE, "generateContent"), {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.3 },
  });
  const raw = geminiText(resp);
  let parsed: { t?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new ProviderError("translate_failed", "Gemini: risposta non valida.");
    parsed = JSON.parse(m[0]);
  }
  if (!Array.isArray(parsed.t) || parsed.t.length !== cues.length) {
    throw new ProviderError("translate_failed", `Gemini ha restituito ${Array.isArray(parsed.t) ? parsed.t.length : 0} righe su ${cues.length}.`);
  }
  return (parsed.t as unknown[]).map((x) => String(x ?? "").trim());
}

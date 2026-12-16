// Limiti gratuiti dei motori AI e attese automatiche.
//
// Groq (free, "on-demand") limita Whisper a 10 richieste al minuto e la chat a
// 20-30 al minuto; Gemini free a 15 al minuto. Prima, superato il limite, il
// doppiaggio si interrompeva (429). Ora:
//  - se il motore risponde 429 si attende quanto dice lui (o 20 s) e si riprova
//    la stessa richiesta, fino a esaurimento dei tentativi;
//  - l'attesa e' visibile nell'interfaccia (conto alla rovescia), non un blocco muto;
//  - chi chiama decide il tetto di attesa (budget), cosi' non si sforano i tempi
//    massimi delle funzioni serverless di Vercel.

export type Provider = "groq" | "gemini" | "altri";

export interface ProviderLimit {
  /** richieste al minuto concesse dal piano gratuito */
  perMinute: number;
  /** richieste al giorno */
  perDay?: number;
  /** secondi di AUDIO al giorno (il vero tetto della trascrizione: 7,2K = 2 ore) */
  audioSecondsPerDay?: number;
  /** attesa usata quando il 429 non dice quanto attendere */
  defaultWaitMs: number;
  /** tentativi massimi per una singola richiesta */
  maxRetries: number;
}

// Valori ufficiali del piano gratuito (console.groq.com/docs/rate-limits):
// Whisper large-v3 / turbo: 10 richieste/minuto, 100 al giorno, 1.800 s di audio
// all'ora, 7.200 s (2 ore) al giorno. La chat: 30 richieste/minuto.
// Gemini 2.5 Flash free: ~10 richieste/minuto. La trascrizione verbosa di
// Gemini condivide la quota "token al giorno", quindi dopo 1-2 video lunghi si
// esaurisce per 24 ore: per questo al limite audio/giorno va Groq.
export const LIMITS: Record<Provider, ProviderLimit> = {
  groq: { perMinute: 10, perDay: 100, audioSecondsPerDay: 7_200, defaultWaitMs: 25_000, maxRetries: 5 },
  gemini: { perMinute: 10, defaultWaitMs: 20_000, maxRetries: 5 },
  altri: { perMinute: 30, defaultWaitMs: 15_000, maxRetries: 3 },
};

/** Groq ha limiti diversi per trascrizione e chat: la chat e' piu' generosa. */
export function limitFor(provider: Provider, kind: "asr" | "chat"): ProviderLimit {
  if (provider === "groq" && kind === "chat") return { ...LIMITS.groq, perMinute: 25, defaultWaitMs: 15_000 };
  return LIMITS[provider];
}

/** La risposta e' un rifiuto per limite/abuso? */
export function isRateLimited(status: number, text = ""): boolean {
  if (status === 429) return true;
  return status >= 500 && /rate.?limit|quota|RESOURCE_EXHAUSTED|overloaded/i.test(text);
}

/**
 * Quanto aspettare secondo il motore: header Retry-After, oppure la frase
 * "Please try again in 6s" / "2m59.56s" / `"retryDelay":"7s"` nella risposta.
 */
export function parseRetryMs(headers: Headers | undefined, text = ""): number | null {
  const ra = headers?.get("retry-after");
  if (ra) {
    const seconds = Number(ra);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15 * 60_000);
    const date = Date.parse(ra);
    if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 15 * 60_000));
  }
  const m = text.match(/try again in\s+(?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i);
  if (m) {
    const ms = (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 1000;
    if (Number.isFinite(ms)) return Math.min(ms, 15 * 60_000);
  }
  const g = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (g) return Math.min(Number(g[1]) * 1000, 15 * 60_000);
  return null;
}

export interface WaitInfo {
  provider: Provider;
  waitMs: number;
  attempt: number;
  reason: string;
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("annullato"));
    const done = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const t = setTimeout(done, ms);
    function onAbort() {
      clearTimeout(t);
      reject(new Error("annullato"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface Attempt<T> {
  status: number;
  text: string;
  headers?: Headers;
  value?: T;
}

/**
 * Esegue `send` finche' non ottiene una risposta diversa da 429/limite.
 * `maxWaitMs`: se l'attesa necessaria supera questo tetto, si smette subito e si
 * lancia l'errore (serve a passare all'altro motore, o a non sforare i tempi).
 */
export async function withRateLimit<T>(
  provider: Provider,
  kind: "asr" | "chat",
  send: () => Promise<Attempt<T>>,
  opts: { signal?: AbortSignal; maxWaitMs?: number; maxRetries?: number; onWait?: (info: WaitInfo) => void } = {},
): Promise<T> {
  const limit = limitFor(provider, kind);
  const maxRetries = opts.maxRetries ?? limit.maxRetries;
  const maxWaitMs = opts.maxWaitMs ?? 10 * 60_000;
  const name = provider === "groq" ? "Groq" : provider === "gemini" ? "Gemini" : "il motore AI";

  for (let attempt = 1; ; attempt++) {
    const r = await send();
    if (!isRateLimited(r.status, r.text)) {
      if (r.value === undefined) throw new Error(r.text.slice(0, 400) || `HTTP ${r.status}`);
      return r.value;
    }
    if (attempt > maxRetries) {
      throw new Error(`Limite gratuito di ${name}: ${r.text.slice(0, 300)}`);
    }
    const suggested = parseRetryMs(r.headers, r.text);
    const waitMs = Math.min((suggested ?? limit.defaultWaitMs) + 1_500, 15 * 60_000);
    if (waitMs > maxWaitMs) {
      // non conviene aspettare qui (budget della funzione o c'e' un altro motore)
      throw new Error(`Limite gratuito di ${name}: riprendo tra ${Math.ceil(waitMs / 1000)} s. ${r.text.slice(0, 300)}`);
    }
    opts.onWait?.({ provider, waitMs, attempt, reason: r.text.slice(0, 200) });
    await sleep(waitMs, opts.signal);
  }
}

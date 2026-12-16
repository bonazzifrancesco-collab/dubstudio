// Sintesi vocale gratuita (voci neurali Microsoft Edge "Read Aloud").
// Percorso preferito: endpoint /api/tts (WebSocket lato server: nessun limite del
// browser); fallback: WebSocket direttamente dal browser.

import { synthesizeEdgeMp3 } from "./edgeTts";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function synthesizeVoice(text: string, voice: string, rate = 1): Promise<Uint8Array> {
  const payload = { text, voice, rate };
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { audio?: string; error?: string };
  if (res.ok && data.audio) return base64ToBytes(data.audio);
  // fallback diretto dal browser (WebSocket del browser, nessun proxy)
  try {
    return await synthesizeEdgeMp3(text, voice, rate);
  } catch (browserErr) {
    throw new Error(`Voce non disponibile: ${data.error || res.status} / ${(browserErr as Error).message}`);
  }
}

/**
 * Sintesi in blocco tramite l'endpoint server (una sola richiesta per 8 frasi:
 * molto più rapido). Ritorna null per le frasi non generate dal server.
 */
export async function synthesizeBatch(texts: string[], voice: string, rate = 1): Promise<(Uint8Array | null)[]> {
  if (!texts.length) return [];
  try {
    // Edge TTS a volte rifiuta le richieste ravvicinate (429/503): aspetto e
    // riprovo lo stesso blocco, invece di lasciare righe senza voce.
    for (let attempt = 0; ; attempt++) {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: texts.map((text) => ({ text, voice, rate })) }),
      });
      const data = (await res.json().catch(() => ({}))) as { audios?: (string | null)[] };
      const audios = Array.isArray(data.audios) ? data.audios : [];
      if (res.ok && audios.length) {
        return texts.map((_, i) => (audios[i] ? base64ToBytes(audios[i] as string) : null));
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 3_000 * (attempt + 1)));
        continue;
      }
      return texts.map(() => null);
    }
  } catch {
    return texts.map(() => null);
  }
}

/** Concorrenza limitata (Edge TTS tollera poche connessioni simultanee). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function probeDurationMs(blob: Blob): Promise<number> {
  if (typeof window === "undefined") return 0;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("audio");
    a.preload = "metadata";
    const done = (ms: number) => {
      URL.revokeObjectURL(url);
      resolve(ms);
    };
    a.onloadedmetadata = () => done(Math.round((a.duration || 0) * 1000));
    a.onerror = () => done(0);
    a.src = url;
  });
}

// Sintesi vocale gratuita con le voci Neural di Microsoft Edge
// (stesso endpoint usato dal browser Edge per "Leggi ad alta voce").
// - Server: WebSocket in Node (import dinamico di "ws": nessun bundle)
// - Client (fallback): WebSocket del browser, senza proxy

export const EDGE_VOICES_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";

const WS_BASE = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const TRUSTED = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM = "143.0.3650.75";
const WIN_EPOCH = 11644473600n;

export const EDGE_HEADERS: Record<string, string> = {
  Pragma: "no-cache",
  "Cache-Control": "no-cache",
  Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
  "Accept-Encoding": "gzip, deflate, br, zstd",
  "Accept-Language": "en-US,en;q=0.9",
  "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM.split(".")[0]}.0.0.0 Safari/537.36 Edg/${CHROMIUM.split(".")[0]}.0.0.0`,
};

const EDGE_COPYRIGHT = "Copyright (C) Microsoft Corporation. All rights reserved.";
const SWAP_FIRST_WORD = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 };
const SWAP_SECOND_WORD = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 };
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83];
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69];
const SEC_MS_GEC_VERSION = "2-143.0.3650.96";

function swapHalves(v: number) {
  return ((v << 16) | (v >>> 16)) >>> 0;
}
function swapTerm(word: number, key: number, m: { swappedWord: number; swappedSum: number; swappedProduct: number }) {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), m.swappedWord);
  const product = Math.imul(swapHalves(sum), m.swappedSum) >>> 0;
  return (Math.imul(swapHalves(product), m.swappedProduct) + product) >>> 0;
}
function swapAndMultiply(value: number, multipliers: number[]) {
  let v = value;
  for (const m of multipliers) v = Math.imul(swapHalves(v), m) >>> 0;
  return v;
}
/** Checksum CS64 della libreria Edge (sintesi "anti-bot" v2). */
function cs64(message: Uint8Array, digest: Uint8Array) {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const k1 = (dv.getUint32(0, true) | 1) >>> 0;
  const k2 = (dv.getUint32(4, true) | 1) >>> 0;
  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
  padded.set(message);
  const w = new DataView(padded.buffer);
  let swapSum = 0;
  let lastSwap = 0;
  let mix = 0;
  let mixSum = 0;
  for (let o = 0; o < padded.length; o += 8) {
    const a = w.getUint32(o, true);
    const b = w.getUint32(o + 4, true);
    const fa = swapTerm(a, k1, SWAP_FIRST_WORD);
    lastSwap = swapTerm(b, k2, SWAP_SECOND_WORD);
    swapSum = (swapSum + fa + lastSwap) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + a, k1), MIX_FIRST_WORD);
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + b, k2), MIX_SECOND_WORD);
    mixSum = (mixSum + mix) >>> 0;
  }
  const out = new Uint8Array(8);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, lastSwap ^ mix, true);
  ov.setUint32(4, swapSum ^ mixSum, true);
  return out;
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();

/** Offset dei server rispetto all'orologio locale (401/403 lo richiedono). */
let clockOffsetMs = 0;

function ticksWindows(offsetMs = clockOffsetMs): bigint {
  let ticks = BigInt(Math.floor((Date.now() + offsetMs) / 1000)) + WIN_EPOCH;
  ticks -= ticks % 300n;
  return ticks * 10_000_000n;
}

/** Token Sec-MS-GEC v2: "<CS64>-<SHA-256>" dell'header Microsoft + timestamp Windows + token. */
export async function secMsGec(): Promise<string> {
  const input = `${ticksWindows()}${TRUSTED}`;
  const message = new TextEncoder().encode(EDGE_COPYRIGHT + input);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", message));
  return `${hex(cs64(message, digest))}-${hex(digest)}`;
}

export function edgeUrlParts(gec: string) {
  return {
    path: `${WS_BASE}?TrustedClientToken=${TRUSTED}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${crypto.randomUUID().replace(/-/g, "")}`,
    gec,
  };
}

export async function edgeUrl(): Promise<string> {
  return edgeUrlParts(await secMsGec()).path;
}

// ------------------------------------------------------------------ SSML

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildSSML(text: string, voice: string, rate: number): string {
  const pct = Math.round((rate - 1) * 100);
  const rateStr = `${pct >= 0 ? "+" : ""}${pct}%`;
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='it-IT'>` +
    `<voice name='${voice}'><prosody rate='${rateStr}' pitch='+0Hz'>${escapeXml(text)}</prosody></voice></speak>`
  );
}

// ------------------------------------------------------------------ socket

interface RawSocket {
  on(event: "message" | "error" | "close" | "open", cb: (arg?: never) => void): void;
  send(data: string): void;
  close(): void;
  terminate?(): void;
}

type Conn = { sock: RawSocket; isNode: boolean };

const OPEN_TIMEOUT = 20_000;

async function connect(): Promise<Conn> {
  const url = await edgeUrl();
  if (typeof window === "undefined") {
    const { default: WS } = await import("ws");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sock = new WS(url, { headers: EDGE_HEADERS }) as any as RawSocket;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Edge TTS: timeout apertura")), OPEN_TIMEOUT);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sock as any).once("open", () => {
        clearTimeout(t);
        resolve();
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sock as any).once(
        "unexpected-response",
        (_req: unknown, res: { statusCode: number; headers: Record<string, unknown>; resume?: () => void }) => {
          clearTimeout(t);
          res.resume?.();
          const d = res.headers?.date;
          reject(
            Object.assign(new Error(`handshake HTTP ${res.statusCode}`), {
              status: res.statusCode,
              serverDate: typeof d === "string" ? d : undefined,
            }),
          );
        },
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sock as any).once("error", (e: Error & { status?: number; serverDate?: string }) => {
        clearTimeout(t);
        reject(e);
      });
    });
    return { sock, isNode: true };
  }

  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Edge TTS: timeout apertura")), OPEN_TIMEOUT);
    ws.onopen = () => {
      clearTimeout(t);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error("Edge TTS: connessione browser rifiutata"));
    };
  });
  const adapter: RawSocket = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(ev: string, cb: (arg?: any) => void) {
      if (ev === "message") ws.onmessage = (e) => cb(e.data);
      else if (ev === "error") ws.onerror = () => cb(new Error("errore WebSocket"));
      else if (ev === "close") ws.onclose = () => cb();
    },
    send: (d) => ws.send(d),
    close: () => ws.close(),
  };
  return { sock: adapter, isNode: false };
}

/** Connessione; se il server risponde 403 con header Date, allinea l'orologio (token GEC) e riprova. */
async function connectWithRetry(): Promise<Conn> {
  try {
    return await connect();
  } catch (e) {
    const err = e as Error & { status?: number; serverDate?: string };
    if (err.status === 403 && err.serverDate) {
      const server = Date.parse(err.serverDate);
      if (Number.isFinite(server)) clockOffsetMs = server - Date.now();
      return await connect();
    }
    throw err;
  }
}

// ------------------------------------------------------------------ parsing
function parseHeaders(buf: Uint8Array): { type?: string; len?: number } {
  // il blocco header finisce con una riga vuota (servono almeno 2 righe)
  const text = new TextDecoder().decode(buf.slice(0, Math.min(buf.length, 1024)));
  const cut = text.indexOf("\r\n\r\n");
  const head = cut >= 0 ? text.slice(0, cut) : text;
  const out: { type?: string; len?: number } = {};
  for (const line of head.split("\r\n")) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k === "Path") out.type = v;
    else if (k === "Content-Length") out.len = Number(v);
  }
  return out;
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

/** Estrae l'MP3 da un messaggio Edge: header testuale (turn.end) o frame binario audio. */
export function extractAudio(bytes: Uint8Array): { audio?: Uint8Array; end: boolean } {
  if (bytes.length < 2) return { end: false };
  // 1) messaggio testuale (solo header): inizia con "X-RequestId"
  if (bytes[0] === 0x58 && bytes[1] === 0x2d) {
    const h = parseHeaders(bytes);
    return { end: h.type === "turn.end" };
  }
  // 2) frame binario: uint16 BE lunghezza header, header, payload
  const hLen = (bytes[0] << 8) | bytes[1];
  const h = parseHeaders(bytes.slice(2, 2 + hLen));
  if (h.type !== "audio") return { end: false };
  const start = 2 + (h.len && h.len > 0 ? h.len : hLen);
  const payload = bytes.slice(start);
  return { audio: payload.length ? payload : undefined, end: false };
}

// ------------------------------------------------------------------ sintesi

const CONFIG = `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`;

/** Sintetizza un SSML completo su una nuova connessione. */
async function synthesizeOnce(ssml: string): Promise<Uint8Array> {
  const { sock, isNode } = await connectWithRetry();
  const chunks: Uint8Array[] = [];
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return new Promise<Uint8Array>((resolve, reject) => {
    function finish(err?: Error) {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        if (isNode) sock.terminate?.();
        else sock.close();
      } catch {
        /* ignora */
      }
      if (err) return reject(err);
      if (!chunks.length) return reject(new Error("Nessun audio ricevuto dalla voce Edge"));
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.length;
      }
      resolve(out);
    }

    timer = setTimeout(() => finish(new Error("Timeout sintesi vocale Edge")), 40_000);

    // listener PRIMA dell'invio: il server risponde in pochi millisecondi
    sock.on("message", ((data: unknown) => {
      const bytes = toBytes(data);
      if (!bytes) return;
      const r = extractAudio(bytes);
      if (r.audio) chunks.push(r.audio);
      if (r.end) finish();
    }) as never);
    sock.on("error", ((e: Error) => finish(new Error(`Connessione al servizio voce Edge fallita: ${e.message}`))) as never);
    sock.on("close", (() => finish()) as never);

    const id = crypto.randomUUID().replace(/-/g, "");
    const ts = new Date().toISOString();
    sock.send("X-RequestId:" + id + "\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" + CONFIG);
    sock.send("X-RequestId:" + id + "\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:" + ts + "\r\nPath:ssml\r\n\r\n" + ssml);
  });
}

/** Sintetizza un testo e restituisce l'MP3 completo (fallback su un'altra voce Neural). */
export async function synthesizeEdgeMp3(text: string, voice: string, rate = 1): Promise<Uint8Array> {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return new Uint8Array();
  try {
    return await synthesizeOnce(buildSSML(clean, voice, rate));
  } catch (first) {
    const alt = voice === "it-IT-IsabellaNeural" ? "it-IT-DiegoNeural" : "it-IT-IsabellaNeural";
    if (/Connessione|chiusa|Nessun audio|timeout/i.test((first as Error).message)) {
      return await synthesizeOnce(buildSSML(clean, alt, rate));
    }
    throw first;
  }
}

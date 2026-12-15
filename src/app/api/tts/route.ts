import { NextResponse } from "next/server";
import { synthesizeEdgeMp3 } from "@/lib/edgeTts";
import { listItalianVoices } from "@/lib/server/voices";

export const maxDuration = 60;

const MAX_CHARS = 1500;

type Item = { text?: string; voice?: string; rate?: number };

const voiceRe = /^it-[A-Z]{2}-[A-Za-z]+Neural$/;

/** Voce richiesta: accettata se è nell'elenco Edge attuale o ha un id valido. */
function voiceAllowed(voice: string, allowed: Set<string>): boolean {
  if (allowed.size && allowed.has(voice)) return true;
  // elenco non disponibile (Microsoft giù): accetto gli id con formato corretto
  return !allowed.size && voiceRe.test(voice);
}

async function synthesize(item: Item, allowed: Set<string>): Promise<string | null> {
  const text = String(item.text || "").slice(0, MAX_CHARS);
  const voice = String(item.voice || "it-IT-DiegoNeural");
  const rate = Math.min(1.6, Math.max(0.7, Number(item.rate) || 1));
  if (!text.trim() || !voiceAllowed(voice, allowed)) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const bytes = await synthesizeEdgeMp3(text, voice, rate);
      if (bytes?.length) return Buffer.from(bytes).toString("base64");
    } catch {
      /* riprova */
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return null;
}

/** Sintesi vocale Edge (gratuita, voci Neural italiane).
 *  - singola: { text, voice, rate } → { audio }
 *  - batch:   { items: [{ text, voice, rate }] } → { audios: (string|null)[] } */
export async function POST(req: Request) {
  let body: Item & { items?: Item[] };
  try {
    body = (await req.json()) as Item & { items?: Item[] };
  } catch {
    return NextResponse.json({ error: "JSON non valido" }, { status: 400 });
  }

  const allowed = new Set((await listItalianVoices()).voices.map((v) => v.id));

  if (Array.isArray(body.items)) {
    const items = body.items.slice(0, 8);
    if (!items.length) return NextResponse.json({ error: "items vuoto" }, { status: 400 });
    const audios = await Promise.all(items.map((it) => synthesize(it, allowed)));
    return NextResponse.json({ audios }, { headers: { "Cache-Control": "no-store" } });
  }

  const text = String(body.text || "");
  const voice = String(body.voice || "it-IT-DiegoNeural");
  if (!text.trim()) return NextResponse.json({ error: "testo vuoto" }, { status: 400 });
  if (!voiceAllowed(voice, allowed)) {
    return NextResponse.json({ error: `voce non disponibile: ${voice}` }, { status: 400 });
  }
  const audio = await synthesize(body, allowed);
  if (!audio) return NextResponse.json({ error: "Sintesi vocale fallita" }, { status: 502 });
  return NextResponse.json({ audio }, { headers: { "Cache-Control": "no-store" } });
}

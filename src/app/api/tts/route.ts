import { NextResponse } from "next/server";
import { synthesizeEdgeMp3 } from "@/lib/edgeTts";
import { FALLBACK_VOICES } from "@/lib/server/voices";

export const maxDuration = 60;

const ALLOWED = new Set(FALLBACK_VOICES.map((v) => v.id));
const MAX_CHARS = 1500;

type Item = { text?: string; voice?: string; rate?: number };

async function synthesize(item: Item): Promise<string | null> {
  const text = String(item.text || "").slice(0, MAX_CHARS);
  const voice = String(item.voice || "it-IT-DiegoNeural");
  const rate = Math.min(1.6, Math.max(0.7, Number(item.rate) || 1));
  if (!text.trim() || !ALLOWED.has(voice)) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const bytes = await synthesizeEdgeMp3(text, voice, rate);
      return Buffer.from(bytes).toString("base64");
    } catch {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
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

  if (Array.isArray(body.items)) {
    const items = body.items.slice(0, 8);
    if (!items.length) return NextResponse.json({ error: "items vuoto" }, { status: 400 });
    const audios = await Promise.all(items.map((it) => synthesize(it)));
    return NextResponse.json({ audios }, { headers: { "Cache-Control": "no-store" } });
  }

  const text = String(body.text || "");
  const voice = String(body.voice || "it-IT-DiegoNeural");
  if (!text.trim()) return NextResponse.json({ error: "testo vuoto" }, { status: 400 });
  if (!ALLOWED.has(voice)) return NextResponse.json({ error: "voce non supportata" }, { status: 400 });
  const audio = await synthesize(body);
  if (!audio) return NextResponse.json({ error: "Sintesi vocale fallita" }, { status: 502 });
  return NextResponse.json({ audio }, { headers: { "Cache-Control": "no-store" } });
}

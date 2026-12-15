import { NextResponse } from "next/server";
import { listItalianVoices } from "@/lib/server/voices";

/** Elenco voci italiane Neural. Sempre dinamico: se Microsoft cambia l'elenco
 *  lo si vede subito, senza attendere la cache CDN. */
export const maxDuration = 30;

export async function GET() {
  const { voices, source } = await listItalianVoices();
  return NextResponse.json(
    { voices, source },
    { headers: { "Cache-Control": "no-store" } },
  );
}

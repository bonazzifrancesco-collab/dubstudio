import { NextResponse } from "next/server";
import { firebaseStatus } from "@/lib/firebase";
import { hasServerKey, serverEngine } from "@/lib/server/providers";

export const maxDuration = 15;

/** Stato dell'ambiente (nessun segreto): dice se esiste una chiave AI sicura
 *  sul server e se la cassaforte nel cloud (Firebase) e' disponibile. */
export async function GET() {
  return NextResponse.json(
    {
      hasServerKey: hasServerKey(),
      serverEngine: serverEngine(),
      firebase: firebaseStatus,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
import { NextResponse } from "next/server";
import { listItalianVoices } from "@/lib/server/voices";

export async function GET() {
  const voices = await listItalianVoices();
  return NextResponse.json(
    { voices },
    { headers: { "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=86400" } },
  );
}

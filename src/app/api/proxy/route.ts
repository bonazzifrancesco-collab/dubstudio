import { NextResponse } from "next/server";

/** Proxy CORS per link pubblici (es. bibacomau.altervista.org) che non espongono
 *  gli header Access-Control-*. Accetta solo risposte audio/video. */
export async function GET(req: Request) {
  const target = new URL(req.url).searchParams.get("url");
  if (!target) return NextResponse.json({ error: "url mancante" }, { status: 400 });
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return NextResponse.json({ error: "url non valido" }, { status: 400 });
  }
  if (!/^https?:$/.test(parsed.protocol)) return NextResponse.json({ error: "protocollo non supportato" }, { status: 400 });
  const host = parsed.hostname;
  if (/^(localhost|127\.|10\.|0\.|192\.168\.|169\.254\.|\[::1\])/i.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    return NextResponse.json({ error: "host non consentito" }, { status: 400 });
  }

  const range = req.headers.get("range");
  let upstream: Response;
  try {
    upstream = await fetch(parsed, {
      headers: range ? { Range: range } : {},
      redirect: "follow",
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) {
    const msg = (e as Error)?.name === "TimeoutError" ? "origine troppo lenta (timeout)" : (e as Error).message;
    return NextResponse.json({ error: `non raggiungibile: ${msg}` }, { status: 502 });
  }
  const type = upstream.headers.get("content-type") || "";
  if (!upstream.ok && upstream.status !== 206) {
    return NextResponse.json({ error: `origine: HTTP ${upstream.status}` }, { status: 502 });
  }
  if (!/^(audio|video|application\/octet-stream)/i.test(type)) {
    return NextResponse.json({ error: `contenuto non audio/video (${type || "sconosciuto"})` }, { status: 415 });
  }
  const headers = new Headers();
  for (const h of ["content-length", "content-range", "accept-ranges", "last-modified"]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set("content-type", type);
  headers.set("cache-control", "private, max-age=3600");
  headers.set("access-control-allow-origin", "*");
  return new Response(upstream.body, { status: upstream.status, headers });
}

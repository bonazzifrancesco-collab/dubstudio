// Elenco voci italiane Neural (API Microsoft Edge Read Aloud, gratuita,
// usata dal browser e anche da "Leggi ad alta voce").
// ATTENZIONE: l'elenco ufficiale cambia nel tempo (oggi Microsoft espone solo
// Diego e Isabella): non va MAI usato come filtro rigido, solo per suggerimenti.
// Il fallback qui sotto è usato unicamente se Microsoft non risponde.

import type { VoiceOption } from "../types";
import { EDGE_HEADERS, EDGE_VOICES_URL } from "../edgeTts";

export const FALLBACK_VOICES: VoiceOption[] = [
  { id: "it-IT-DiegoNeural", name: "Diego", gender: "Male", locale: "it-IT", friendly: "Diego (uomo)", tags: [] },
  { id: "it-IT-IsabellaNeural", name: "Isabella", gender: "Female", locale: "it-IT", friendly: "Isabella (donna)", tags: [] },
  { id: "it-IT-ElsaNeural", name: "Elsa", gender: "Female", locale: "it-IT", friendly: "Elsa (donna)", tags: [] },
  { id: "it-IT-GianniNeural", name: "Gianni", gender: "Male", locale: "it-IT", friendly: "Gianni (uomo)", tags: [] },
];

interface RawVoice {
  ShortName?: string;
  Gender?: string;
  Locale?: string;
  FriendlyName?: string;
  VoiceTag?: { ContentCategories?: string[]; VoicePersonalities?: string[] };
}

let cache: { at: number; voices: VoiceOption[] } | null = null;

/** Nome breve e leggibile: "it-IT-DiegoNeural" → "Diego (uomo)". */
export function friendlyName(shortName: string, gender = ""): string {
  const base = shortName
    .replace(/^[a-z]{2}-[A-Z]{2}-/i, "")
    .replace(/Neural$/, "")
    .replace(/Multilingual/i, " multilingua")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  const who = gender === "Female" ? "donna" : gender === "Male" ? "uomo" : "";
  return who ? `${base} (${who})` : base;
}

/**
 * Voci italiane secondo Microsoft. Varianti "Multilingual" incluse: capiscono
 * e parlano comunque italiano, quindi restano selezionabili.
 */
export async function listItalianVoices(): Promise<{ voices: VoiceOption[]; source: "edge" | "fallback" }> {
  if (cache && Date.now() - cache.at < 3 * 3600_000) return { voices: cache.voices, source: "edge" };
  try {
    const res = await fetch(EDGE_VOICES_URL, {
      headers: EDGE_HEADERS,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`voci: HTTP ${res.status}`);
    const raw = (await res.json()) as RawVoice[];
    const it = raw
      .filter((v) => v.ShortName && /Neural$/i.test(v.ShortName))
      .filter((v) => /^it(-|_)/i.test(v.Locale || "") || /Multilingual/i.test(v.ShortName as string))
      .map<VoiceOption>((v) => ({
        id: v.ShortName as string,
        name: (v.ShortName as string).replace(/^it-IT-/, "").replace(/Neural$/, ""),
        gender: v.Gender || "",
        locale: v.Locale || "it-IT",
        friendly: friendlyName(v.ShortName as string, v.Gender),
        tags: v.VoiceTag?.ContentCategories || [],
      }));
    if (!it.length) throw new Error("nessuna voce italiana nell'elenco");
    // prima le voci italiane, poi le multilingua
    it.sort((a, b) => Number(/Multilingual/i.test(a.id)) - Number(/Multilingual/i.test(b.id)) || a.id.localeCompare(b.id));
    cache = { at: Date.now(), voices: it };
    return { voices: it, source: "edge" };
  } catch (e) {
    console.warn("[dubstudio] elenco voci non disponibile, uso il fallback", e);
    return { voices: FALLBACK_VOICES, source: "fallback" };
  }
}

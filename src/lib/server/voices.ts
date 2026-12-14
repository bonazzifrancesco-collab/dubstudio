// Elenco voci italiane Neural (API Microsoft Edge Read Aloud, gratuita,
// usata dal browser e anche da "Leggi ad alta voce"). Fallback statico se offline.

import type { VoiceOption } from "../types";

const VOICE_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";

export const FALLBACK_VOICES: VoiceOption[] = [
  { id: "it-IT-DiegoNeural", name: "Diego", gender: "Male", locale: "it-IT", friendly: "Diego (uomini, caldo)", tags: [] },
  { id: "it-IT-IsabellaNeural", name: "Isabella", gender: "Female", locale: "it-IT", friendly: "Isabella (donna, brillante)", tags: [] },
  { id: "it-IT-ElsaNeural", name: "Elsa", gender: "Female", locale: "it-IT", friendly: "Elsa (donna)", tags: [] },
  { id: "it-IT-BenignoNeural", name: "Benigno", gender: "Male", locale: "it-IT", friendly: "Benigno (uomo)", tags: [] },
  { id: "it-IT-CalimeroNeural", name: "Calimero", gender: "Male", locale: "it-IT", friendly: "Calimero (bambino)", tags: [] },
  { id: "it-IT-CataldoNeural", name: "Cataldo", gender: "Male", locale: "it-IT", friendly: "Cataldo (uomo)", tags: [] },
  { id: "it-IT-FabiolaNeural", name: "Fabiola", gender: "Female", locale: "it-IT", friendly: "Fabiola (donna)", tags: [] },
  { id: "it-IT-FiammaNeural", name: "Fiamma", gender: "Female", locale: "it-IT", friendly: "Fiamma (donna)", tags: [] },
  { id: "it-IT-GianniNeural", name: "Gianni", gender: "Male", locale: "it-IT", friendly: "Gianni (uomo)", tags: [] },
  { id: "it-IT-ImeldaNeural", name: "Imelda", gender: "Female", locale: "it-IT", friendly: "Imelda (donna)", tags: [] },
  { id: "it-IT-IrmaNeural", name: "Irma", gender: "Female", locale: "it-IT", friendly: "Irma (donna)", tags: [] },
  { id: "it-IT-LisandroNeural", name: "Lisandro", gender: "Male", locale: "it-IT", friendly: "Lisandro (uomo)", tags: [] },
  { id: "it-IT-PalmiraNeural", name: "Palmira", gender: "Female", locale: "it-IT", friendly: "Palmira (donna)", tags: [] },
  { id: "it-IT-PierinaNeural", name: "Pierina", gender: "Female", locale: "it-IT", friendly: "Pierina (donna)", tags: [] },
  { id: "it-IT-RinaldoNeural", name: "Rinaldo", gender: "Male", locale: "it-IT", friendly: "Rinaldo (uomo)", tags: [] },
  { id: "it-IT-AlessioNeural", name: "Alessio", gender: "Male", locale: "it-IT", friendly: "Alessio (uomo)", tags: [] },
  { id: "it-IT-BiancaNeural", name: "Bianca", gender: "Female", locale: "it-IT", friendly: "Bianca (donna)", tags: [] },
];

type RawVoice = { ShortName?: string; DisplayName?: string; Gender?: string; Locale?: string; VoiceTag?: { ContentCategories?: string[] } };

let cache: { at: number; voices: VoiceOption[] } | null = null;

export async function listItalianVoices(): Promise<VoiceOption[]> {
  if (cache && Date.now() - cache.at < 6 * 3600_000) return cache.voices;
  try {
    const res = await fetch(VOICE_URL, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
        Accept: "*/*",
      },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`voce: ${res.status}`);
    const raw = (await res.json()) as RawVoice[];
    const it = raw
      .filter((v) => v.Locale?.startsWith("it") && v.ShortName?.endsWith("Neural"))
      .filter((v) => v.ShortName && !/Multilingual/i.test(v.ShortName))
      .map<VoiceOption>((v) => ({
        id: v.ShortName as string,
        name: (v.DisplayName || v.ShortName || "").split(" Online")[0].replace(/^Microsoft\s+/, ""),
        gender: v.Gender || "",
        locale: v.Locale || "it-IT",
        friendly: (v.DisplayName || "").replace(/^Microsoft\s+/, "").replace(/\s*Online.*$/, ""),
        tags: v.VoiceTag?.ContentCategories || [],
      }));
    if (!it.length) throw new Error("nessuna voce it");
    cache = { at: Date.now(), voices: it };
    return it;
  } catch {
    return FALLBACK_VOICES;
  }
}

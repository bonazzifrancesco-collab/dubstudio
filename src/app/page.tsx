"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { voiceCacheGet, voiceCacheSet } from "@/lib/cueStore";
import { describeProvider, loadKeys, pickProvider, saveKeys, type Keys } from "@/lib/keys";
import { JobProgress } from "./job-progress";
import { QuotaPanel } from "./quota-panel";
import { listJobs } from "@/lib/jobs";
import { KeyVault } from "./key-vault";
import { startJob } from "@/lib/runner";
import type { KeyCheck, SandboxStatus, VoiceOption } from "@/lib/types";

// Elenco di emergenza: se l'elenco ufficiale non arriva, le voci si vedono
// comunque (così il menu non resta mai vuoto). Microsoft oggi espone solo
// Diego e Isabella; le altre voci italiane note restano selezionabili.
const VOICE_FALLBACK: VoiceOption[] = [
  { id: "it-IT-DiegoNeural", name: "Diego", gender: "Male", locale: "it-IT", friendly: "Diego (uomo)", tags: [] },
  { id: "it-IT-IsabellaNeural", name: "Isabella", gender: "Female", locale: "it-IT", friendly: "Isabella (donna)", tags: [] },
  { id: "it-IT-ElsaNeural", name: "Elsa", gender: "Female", locale: "it-IT", friendly: "Elsa (donna)", tags: [] },
  { id: "it-IT-GianniNeural", name: "Gianni", gender: "Male", locale: "it-IT", friendly: "Gianni (uomo)", tags: [] },
];

const MAX_MB = 350;

function humanSize(bytes: number) {
  if (bytes > 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes > 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export default function Home() {
  const [voices, setVoices] = useState<VoiceOption[]>(VOICE_FALLBACK);
  // Preferenze salvate sul dispositivo: lette al primo render lato client,
  // così non servono setState dentro un effect. Su SSR restano i default.
  const [voice, setVoice] = useState(() => (typeof window === "undefined" ? "it-IT-DiegoNeural" : localStorage.getItem("dubstudio.voice") || "it-IT-DiegoNeural"));
  const [duckDb, setDuckDb] = useState(() => (typeof window === "undefined" ? 14 : Number(localStorage.getItem("dubstudio.duck") ?? 14)));
  const [originalVolume, setOriginalVolume] = useState(() => (typeof window === "undefined" ? 0 : Number(localStorage.getItem("dubstudio.orig") ?? 0)));
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [fetching, setFetching] = useState(false);
  const [keys, setKeys] = useState<Keys>({ groq: "", gemini: "" });
  const [envInfo, setEnvInfo] = useState<{ hasServerKey: boolean; firebase: SandboxStatus | null }>({
    hasServerKey: false,
    firebase: null,
  });
  const [vaultTone, setVaultTone] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<Record<string, { ok: boolean; valid: boolean; text: string }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [jobId, setJobId] = useState("");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cached = voiceCacheGet();
    if (!cached?.length) return;
    // Il cache delle voci è stato letto dal client dopo l'idratazione: è uno
    // stato esterno (localStorage), quindi il setState qui è legittimo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setVoices(cached);
  }, []);

  useEffect(() => {
    void fetch("/api/voices", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ voices?: VoiceOption[] }>)
      .then((d) => {
        if (d.voices?.length) {
          setVoices(d.voices);
          voiceCacheSet(d.voices);
        }
      })
      .catch(() => {});
    void loadKeys().then(setKeys);
    void fetch("/api/env", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ hasServerKey: boolean; firebase: SandboxStatus }>)
      .then((d) => setEnvInfo({ hasServerKey: d.hasServerKey, firebase: d.firebase }))
      .catch(() => {});
  }, []);

  // Le chiavi caricate dopo l'idratazione possono contenere una voce non più
  // valida (es. Elsa è stata dismessa da Microsoft): in quel caso uso la prima.
  useEffect(() => {
    if (!voices.length || voices.some((v) => v.id === voice)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setVoice(voices[0].id);
  }, [voices, voice]);

  // all'avvio il lavoro e' visibile subito: porto la barra sotto gli occhi
  useEffect(() => {
    if (jobId) progressRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [jobId]);
  // Se la pagina viene ricaricata a lavoro in corso, la barra ricompare:
  // il lavoro e' salvato, non deve sembrare sparito.
  useEffect(() => {
    void listJobs()
      .then((jobs) => {
        const active = jobs.find((j) => ["queued", "extract", "transcribe", "translate", "tts", "mix"].includes(j.stage));
        if (active) setJobId((cur) => cur || active.id);
      })
      .catch(() => {});
  }, []);
  const pickFile = useCallback((f: File | null) => {
    setError("");
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) {
      setError(`File troppo grande (${humanSize(f.size)}): il limite consigliato è ${MAX_MB} MB.`);
      return;
    }
    setFile(f);
    setJobId("");
  }, []);

  async function loadFromUrl() {
    setError("");
    const raw = url.trim();
    if (!raw) return;
    setFetching(true);
    try {
      // 1) ultimo tentativo: accesso diretto (se il server espone i CORS)
      let res = await fetch(raw, { mode: "cors" }).catch(() => null);
      // 2) proxy dell'app (link senza CORS, es. altervista)
      if (!res || !res.ok) res = await fetch(`/api/proxy?url=${encodeURIComponent(raw)}`);
      if (!res || !res.ok) {
        const data = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : { error: "link non raggiungibile" };
        throw new Error(data.error || `HTTP ${res?.status}`);
      }
      const type = res.headers.get("content-type") || "video/mp4";
      if (!/^(video|audio|application\/octet-stream)/i.test(type)) throw new Error(`il link non è un file audio/video (${type})`);
      const blob = await res.blob();
      if (blob.size > MAX_MB * 1024 * 1024) throw new Error(`il video è troppo grande (${humanSize(blob.size)})`);
      const name = decodeURIComponent(new URL(raw, location.origin).pathname.split("/").pop() || "video.mp4");
      pickFile(new File([blob], name.includes(".") ? name : `${name}.mp4`, { type }));
    } catch (e) {
      const raw2 = (e as Error).message || "errore sconosciuto";
      const help = /youtube|youtu\.be|tiktok|instagram|facebook/i.test(raw)
        ? "I link YouTube/TikTok/Instagram non sono supportati: scarica il file sul dispositivo e caricalo con &quot;Scegli file&quot;."
        : /troppo grande|MAX_MB/i.test(raw2)
          ? `Il file supera ${MAX_MB} MB: scaricalo e carica una versione piu' leggera (o a 720p).`
          : /non e' un file|tipo/i.test(raw2)
            ? "Il link non punta a un file video/audio diretto (spesso e' una pagina web): serve un indirizzo che finisca in .mp4, .webm, .mp3."
            : "Non riesco a scaricare il link. Se la pagina non e' pubblica o richiede un login, scarica il file e caricalo con &quot;Scegli file&quot;.";
      setError(`${help} (Dettaglio: ${raw2})`);
    } finally {
      setFetching(false);
    }
  }

  async function checkKeys(current: Keys = keys) {
    setChecking(true);
    setCheckMsg({});
    try {
      const res = await fetch("/api/keys/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: current }),
        cache: "no-store",
      });
      const data = (await res.json()) as { results?: KeyCheck[]; error?: string };
      if (!res.ok || !data.results) throw new Error(data.error || `HTTP ${res.status}`);
      const map: Record<string, { ok: boolean; valid: boolean; text: string }> = {};
      for (const r of data.results) map[r.engine] = { ok: r.ok, valid: r.valid, text: r.message };
      setCheckMsg(map);
      return map;
    } catch (e) {
      const msg = `Verifica non riuscita: ${(e as Error).message}`;
      setCheckMsg({ groq: { ok: false, valid: false, text: msg } });
      return {} as Record<string, { ok: boolean; valid: boolean; text: string }>;
    } finally {
      setChecking(false);
    }
  }

  /** Salva e TESTA le chiavi: prima sul dispositivo, poi chiamata reale a Groq/Gemini. */
  async function persistKeys() {
    const toSave = { groq: keys.groq.trim(), gemini: keys.gemini.trim() };
    try {
      await saveKeys(toSave);
    } catch (e) {
      setError(`Chiavi salvate solo su questo browser: ${(e as Error).message}`);
    }
    const result = await checkKeys(toSave);
    const good = Object.values(result).some((r) => r.valid);
    setError(good ? "" : "Nessuna delle chiavi inserite è valida: ricontrolla di averle copiate intere.");
  }

  async function go(dubbed: boolean) {
    setError("");
    if (!file) {
      setError("Scegli un video (o incolla un link pubblico) prima di avviare.");
      return;
    }
    if (!keys.groq && !keys.gemini && !envInfo.hasServerKey) {
      setError("Serve una chiave gratuita Groq o Gemini (campo Impostazioni AI): inseriscila e premi Salva e verifica.");
      return;
    }
    setBusy(true);
    try {
      localStorage.setItem("dubstudio.voice", voice);
      localStorage.setItem("dubstudio.duck", String(duckDb));
      localStorage.setItem("dubstudio.orig", String(originalVolume));
      // startJob torna subito (l'elaborazione prosegue in background)
      const id = await startJob({
        file,
        title: file.name,
        voice,
        duckDb,
        originalVolume,
        tracks: "auto",
        keys,
        dubbed,
      });
      setJobId(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-zinc-800 bg-gradient-to-br from-zinc-900 to-zinc-950 p-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Doppiaggio in italiano + sottotitoli <span className="text-sky-400">gratis</span>
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-zinc-400">
          Carica un video (o incolla il link pubblico) e ottieni lo stesso video con la voce italiana, mantenendo
          musiche ed effetti sonori originali, più il file SRT dei sottotitoli italiani. Tutto nel tuo browser, con
          servizi gratuiti (Edge Neural Voice, Groq/Gemini free tier).
        </p>
      </section>

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <section className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">1. Video</h2>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFile(e.dataTransfer.files?.[0] || null);
            }}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition ${
              dragging ? "border-sky-400 bg-sky-400/5" : "border-zinc-700 hover:border-zinc-500"
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept="video/*,audio/*,.mp4,.mov,.webm,.mkv,.mp3,.m4a,.wav"
              className="hidden"
              onChange={(e) => pickFile(e.target.files?.[0] || null)}
            />
            {file ? (
              <div className="space-y-1">
                <div className="font-medium text-zinc-100">{file.name}</div>
                <div className="text-xs text-zinc-400">
                  {humanSize(file.size)} — {file.type || "tipo sconosciuto"} · clicca per cambiare
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-3xl">🎬</div>
                <div className="font-medium">Trascina qui un video o clicca per sceglierlo</div>
                <div className="text-xs text-zinc-400">MP4 consigliato (H.264/AAC). Max {MAX_MB} MB.</div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="…oppure incolla il link pubblico di un video (es. https://sito.org/video.mp4)"
              className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={loadFromUrl}
              disabled={fetching || !url.trim()}
              className="rounded-lg border border-zinc-700 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50"
            >
              {fetching ? "Scarico…" : "Usa link"}
            </button>
          </div>
          <p className="text-xs text-zinc-500">
            Il link deve puntare direttamente a un file video/audio pubblico (mp4, webm, mp3…). I link YouTube/TikTok
            non sono supportati (servirebbe un downloader, vietato dai loro termini).
          </p>
        </section>

        <section className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">2. Impostazioni</h2>
            <Link href="/history" className="text-xs text-sky-400 hover:underline">
              Storico →
            </Link>
          </div>

          <label className="block space-y-1">
            <span className="text-sm text-zinc-300">Voce italiana</span>
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
            >
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.friendly}
                  {v.locale !== "it-IT" ? ` — ${v.locale}` : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-sm text-zinc-300">Abbassamento musica/effetti durante la voce: {duckDb} dB</span>
            <input
              type="range"
              min={0}
              max={30}
              value={duckDb}
              onChange={(e) => setDuckDb(Number(e.target.value))}
              className="w-full accent-sky-500"
            />
            <span className="text-xs text-zinc-500">Più alto = la voce si sente meglio, ma abbassa di più musiche ed effetti.</span>
          </label>

          <label className="block space-y-1">
            <span className="text-sm text-zinc-300">Volume traccia originale: {originalVolume > 0 ? "+" : ""}{originalVolume} dB</span>
            <input
              type="range"
              min={-10}
              max={10}
              value={originalVolume}
              onChange={(e) => setOriginalVolume(Number(e.target.value))}
              className="w-full accent-sky-500"
            />
          </label>

          <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
            <KeyVault
              keys={keys}
              firebase={envInfo.firebase || { configured: false, anonAuth: false, projectId: null }}
              hasServerKey={envInfo.hasServerKey}
              onKeys={(k) => setKeys(k)}
              onNote={(n) => setVaultTone(n)}
            />

            <div className="space-y-2 border-t border-zinc-800 pt-3">
              <p className="text-xs text-zinc-400">
                Chiave gratuita su{" "}
                <a className="text-sky-400 hover:underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
                  console.groq.com/keys
                </a>{" "}
                (Groq: riconoscimento + traduzione) e/o{" "}
                <a className="text-sky-400 hover:underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                  aistudio.google.com/apikey
                </a>{" "}
                (Gemini).
              </p>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-300">Groq API key</span>
                <input
                  type="password"
                  value={keys.groq}
                  onChange={(e) => setKeys({ ...keys, groq: e.target.value.trim() })}
                  placeholder="gsk_... (vuoto = chiave del server, se disponibile)"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none focus:border-sky-500"
                />
                {checkMsg.groq && (
                  <span className={checkMsg.groq.valid ? "text-xs text-emerald-400" : "text-xs text-amber-400"}>
                    {checkMsg.groq.text}
                  </span>
                )}
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-300">Gemini API key (fallback)</span>
                <input
                  type="password"
                  value={keys.gemini}
                  onChange={(e) => setKeys({ ...keys, gemini: e.target.value.trim() })}
                  placeholder="AIza..."
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none focus:border-sky-500"
                />
                {checkMsg.gemini && (
                  <span className={checkMsg.gemini.valid ? "text-xs text-emerald-400" : "text-xs text-amber-400"}>
                    {checkMsg.gemini.text}
                  </span>
                )}
              </label>
              <button
                type="button"
                onClick={persistKeys}
                disabled={checking}
                className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-50"
              >
                {checking ? "Verifico..." : "Salva e verifica"}
              </button>
              {vaultTone && (
                <p className={`text-xs ${vaultTone.tone === "ok" ? "text-emerald-300" : vaultTone.tone === "warn" ? "text-amber-300" : "text-red-300"}`}>
                  {vaultTone.text}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      <section className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">3. Avvia</h2>
          <span className="text-xs text-zinc-400">
            Chiave in uso:{" "}
            <span className={pickProvider(keys, envInfo.hasServerKey) === "none" ? "text-amber-400" : "text-emerald-400"}>
              {describeProvider(pickProvider(keys, envInfo.hasServerKey))}
            </span>
          </span>
        </div>
        {error && <div className="rounded-lg border border-red-900 bg-red-950/50 p-3 text-sm text-red-200">{error}</div>}

        <div ref={progressRef}>
          {jobId ? (
            <JobProgress jobId={jobId} onReset={() => setJobId("")} />
          ) : (
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void go(true)}
                disabled={busy}
                className="rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-sky-900/40 hover:brightness-110 disabled:opacity-50"
              >
                {busy ? "Avvio…" : "Doppia in italiano + SRT"}
              </button>
              <button
                type="button"
                onClick={() => void go(false)}
                disabled={busy}
                className="rounded-xl border border-zinc-700 px-5 py-2.5 text-sm font-semibold hover:bg-zinc-800 disabled:opacity-50"
              >
                Solo sottotitoli SRT
              </button>
            </div>
          )}
        </div>
        <QuotaPanel />
        <p className="text-xs text-zinc-500">
          Tempi indicativi: 1 minuto di video ≈ 1–3 minuti di elaborazione (la prima volta il browser scarica il motore
          video, ~32 MB).
        </p>
      </section>
    </div>
  );
}

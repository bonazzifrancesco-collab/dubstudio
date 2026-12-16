"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { deleteCues, getCues } from "@/lib/cueStore";
import { deleteJob, getJob, listJobs } from "@/lib/jobs";
import { loadKeys } from "@/lib/keys";
import { redoMix, renderSubtitled, resumeJob } from "@/lib/runner";
import {
  downloadArtifact,
  keepSource,
  KIND_LABEL,
  localArtifact,
  previewUrl,
  readResults,
  type ResultKey,
} from "@/lib/storage";
import { STAGES, type Cue, type Job } from "@/lib/types";

function humanSize(bytes: number) {
  if (bytes > 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes > 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function fmtSeconds(ms: number) {
  const s = Math.max(0, ms) / 1000;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(3).padStart(6, "0");
  return [String(h).padStart(2, "0"), String(m).padStart(2, "0"), sec].join(":");
}

function dateLabel(ts: number) {
  return new Date(ts).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" });
}

const STAGE_LABEL: Record<string, string> = {
  queued: "In coda",
  extract: "Estrazione audio",
  transcribe: "Riconoscimento voce",
  translate: "Traduzione",
  tts: "Sintesi vocale",
  mix: "Mix e mux",
  done: "Completato",
  error: "Errore",
};

export default function HistoryClient() {
  const params = useSearchParams();
  const selected = params.get("job") || "";
  const [jobs, setJobs] = useState<Job[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [videoUrl, setVideoUrl] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [origFile, setOrigFile] = useState<File | null>(null);
  const [locally, setLocally] = useState<Record<string, boolean>>({});
  const [waited, setWaited] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const list = await listJobs();
    setJobs(list);
    if (selected) {
      const j = await getJob(selected);
      setJob(j);
      const meta = await getCues(selected);
      setCues(meta?.cues || []);
      const res = (j?.results || (await readResults(selected)) || {}) as Record<string, { url: string }>;
      const flags: Record<string, boolean> = {};
      for (const key of ["videoMp3", "srt", "videoFull"] as ResultKey[]) {
        flags[key] = Boolean(await localArtifact(selected, key));
      }
      setLocally(flags);
      // anteprima: blocco locale se presente, altrimenti archivio Firestore
      const previewSource = flags.videoMp3 ? `idb:${selected}/videoMp3` : res.videoMp3?.url;
      const vid = previewSource ? await previewUrl(previewSource).catch(() => null) : null;
      setVideoUrl(vid?.src || "");
    }
  }, [selected]);

  // Un lavoro appena avviato può non essere ancora scritto: si riprova per un po'
  // invece di mostrare "Lavoro non trovato".
  const waiting = Boolean(selected) && !job && waited < 20;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const t = setInterval(() => {
      if (job?.stage && ["queued", "extract", "transcribe", "translate", "tts", "mix"].includes(job.stage)) void refresh();
    }, 3000);
    return () => clearInterval(t);
  }, [refresh, job?.stage]);

  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => {
      setWaited((w) => w + 1);
      void refresh();
    }, 1000);
    return () => clearTimeout(t);
  }, [waiting, waited, refresh]);

  async function doDownload(id: string, key: ResultKey, name: string) {
    setMessage("");
    try {
      await downloadArtifact(id, key, name);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  /** Ripresa completa: dal punto giusto, senza chiedere di ricaricare il video. */
  async function doResume() {
    if (!job) return;
    setBusy(true);
    setMessage("");
    try {
      const keys = await loadKeys();
      if (origFile) await keepSource(job.id, origFile);
      const from = await resumeJob(job, keys);
      await refresh();
      setMessage(
        from === "mix"
          ? "Doppiaggio ripreso da voce e mix: trascrizione e traduzione erano già salvate."
          : "Lavoro ripreso e portato a termine.",
      );
    } catch (e) {
      setMessage((e as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function doRedo() {
    if (!job || !origFile) {
      setMessage("Seleziona il video originale per ricostruire il doppiaggio senza rifare trascrizione e traduzione.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const keys = await loadKeys();
      await redoMix(job, origFile, keys, () => {});
      await refresh();
      setMessage("Video doppiato ricostruito.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function doRender() {
    if (!job || !origFile) {
      setMessage("Seleziona il video originale per generare la versione con sottotitoli impressi (richiede un paio di minuti).");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const keys = await loadKeys();
      await renderSubtitled(job, origFile, keys, () => {});
      await refresh();
      setMessage("Video con sottotitoli impressi generato.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function doDelete(id: string) {
    if (!confirm("Eliminare questo lavoro e i file salvati?")) return;
    try {
      await deleteCues(id);
      await deleteJob(id);
      setJob(null);
      setMessage("Lavoro eliminato.");
      await refresh();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  const srtText = cues.length ? cues.map((c, i) => [String(i + 1), fmtSeconds(c.start) + " --> " + fmtSeconds(c.end), c.text].join("\n")).join("\n\n") : "";

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Storico lavori</h1>
        <Link href="/" className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm hover:bg-zinc-800">
          + Nuovo doppiaggio
        </Link>
      </div>

      {message && <div className="rounded-lg border border-amber-900 bg-amber-950/40 p-3 text-sm text-amber-100">{message}</div>}

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <section className="space-y-2">
          {!jobs.length && <p className="text-sm text-zinc-400">Nessun lavoro: avvia un doppiaggio dalla home.</p>}
          {jobs.map((j) => (
            <Link
              key={j.id}
              href={`/history?job=${j.id}`}
              className={`block rounded-xl border p-3 text-sm transition ${
                j.id === selected ? "border-sky-500 bg-sky-500/10" : "border-zinc-800 bg-zinc-900/50 hover:border-zinc-600"
              }`}
            >
              <div className="truncate font-medium">{j.title}</div>
              <div className="mt-1 flex items-center gap-2 text-xs text-zinc-400">
                <span>{dateLabel(j.createdAt)}</span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5">{STAGE_LABEL[j.stage] || j.stage}</span>
                {j.stage !== "done" && j.stage !== "error" && <span>{j.progress}%</span>}
              </div>
            </Link>
          ))}
        </section>

        <section className="space-y-4">
          {!selected && <p className="text-sm text-zinc-400">Seleziona un lavoro a sinistra per vedere e scaricare i file.</p>}
          {selected && !job && (
            <p className="text-sm text-zinc-400">
              {waiting ? "Preparo il lavoro…" : "Lavoro non trovato (forse eliminato o salvato in un altro browser)."}
            </p>
          )}
          {job && (
            <>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                <h2 className="text-base font-semibold">{job.title}</h2>
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs text-zinc-400 sm:grid-cols-2">
                  <div>
                    Stato:{" "}
                    <span className={job.stage === "error" ? "text-red-300" : job.stage === "done" ? "text-emerald-300" : "text-sky-300"}>
                      {STAGE_LABEL[job.stage] || job.stage} {job.stage !== "done" && job.stage !== "error" ? `· ${job.progress}%` : ""}
                    </span>
                  </div>
                  <div>Durata: {Math.round(job.durationMs / 1000)} s</div>
                  <div>Voce: {job.voice}</div>
                  <div>Battute: {job.cues}</div>
                </dl>
                {job.stage !== "done" && job.stage !== "error" && (
                  <div className="mt-2 h-1.5 overflow-hidden rounded bg-zinc-800">
                    <div className="h-full bg-sky-500 transition-all" style={{ width: `${Math.max(3, job.progress)}%` }} />
                  </div>
                )}
                {job.note && <p className="mt-2 text-xs text-zinc-400">{job.note}</p>}
                {job.stage !== "done" && job.stage !== "error" && (
                  <ol className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                    {STAGES.map((s) => {
                      const idxNow = STAGES.findIndex((x) => x.id === job.stage);
                      const idxStep = STAGES.findIndex((x) => x.id === s.id);
                      const state = idxStep < idxNow ? "done" : idxStep === idxNow ? "now" : "next";
                      return (
                        <li
                          key={s.id}
                          className={
                            state === "done"
                              ? "text-emerald-400"
                              : state === "now"
                                ? "font-semibold text-sky-300"
                                : "text-zinc-500"
                          }
                        >
                          {state === "done" ? "✓ " : state === "now" ? "→ " : "· "}
                          {s.label}
                          {state === "now" ? " (in corso)" : ""}
                        </li>
                      );
                    })}
                  </ol>
                )}
                {job.stage !== "done" && job.stage !== "error" && (
                  <p className="mt-2 text-[11px] text-zinc-500">
                    L&apos;elaborazione gira in questa scheda: lasciala aperta e in primo piano. Un video di{" "}
                    {Math.max(1, Math.round(job.durationMs / 60_000))} minuti richiede in genere 1–3 volte la sua durata.
                  </p>
                )}
                {job.error?.message && (
                  <div className="mt-2 rounded-lg border border-red-900 bg-red-950/40 p-3 text-xs text-red-200">
                    <div className="font-semibold">Elaborazione interrotta</div>
                    <div className="mt-1">{job.error.message}</div>
                  </div>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {(job.results?.videoMp3 || locally.videoMp3) && (
                    <button
                      type="button"
                      onClick={() => doDownload(job.id, "videoMp3", `${job.title}.it.mp4`)}
                      className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-400"
                    >
                      Scarica video doppiato (MP4)
                    </button>
                  )}
                  {(job.results?.srt || locally.srt || cues.length > 0) && (
                    <button
                      type="button"
                      onClick={() => doDownload(job.id, "srt", `${job.title}.it.srt`)}
                      className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white"
                    >
                      Scarica SRT
                    </button>
                  )}
                  {cues.length > 0 && (
                    <button
                      type="button"
                      onClick={doRender}
                      disabled={busy}
                      className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Sottotitoli impressi (MP4)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => doDelete(job.id)}
                    className="rounded-lg border border-red-900 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-950/50"
                  >
                    Elimina
                  </button>
                </div>
                {(job.stage === "error" || job.note?.includes("riprovare")) && (
                  <div className="mt-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                    <p className="text-xs text-zinc-400">
                      {job.recovery?.kind === "auto"
                        ? "In pausa per il limite gratuito: riparte da solo, oppure premi Riprendi adesso."
                        : "Riprendi da dove sono arrivato: trascrizione e traduzione già fatte non si rifanno. Il video originale è in memoria in questo browser; se l'hai cancellata dai dati del sito, ricaricalo qui."}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input
                        ref={inputRef}
                        type="file"
                        accept="video/*,audio/*"
                        onChange={(e) => setOrigFile(e.target.files?.[0] || null)}
                        className="text-xs text-zinc-300"
                      />
                      <button
                        type="button"
                        onClick={() => doResume()}
                        disabled={busy}
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        {busy ? "Riprendo…" : job.recovery?.kind === "auto" ? "Riprendi adesso" : "Riprendi il lavoro"}
                      </button>
                      <button
                        type="button"
                        onClick={doRedo}
                        disabled={busy}
                        className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
                      >
                        Rifai solo voce e mix
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {(videoUrl || locally.videoMp3) && (
                <div className="rounded-xl border border-zinc-800 bg-black/60 p-3">
                  <div className="mb-2 text-xs text-zinc-400">{KIND_LABEL.videoMp3}</div>
                  {videoUrl ? (
                    <video src={videoUrl} controls className="w-full max-h-[420px] rounded-lg" />
                  ) : (
                    <p className="text-xs text-zinc-500">Anteprima non disponibile.</p>
                  )}
                </div>
              )}

              {cues.length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Sottotitoli italiani ({cues.length})</h3>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard?.writeText(srtText)}
                      className="text-xs text-sky-400 hover:underline"
                    >
                      Copia tutto
                    </button>
                  </div>
                  <div className="mt-2 max-h-80 overflow-auto space-y-2 text-sm">
                    {cues.slice(0, 400).map((c) => (
                      <div key={c.id} className="flex gap-3">
                        <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                          {new Date(c.start).toISOString().slice(14, 19)}
                        </span>
                        <span>
                          {c.text}
                          {c.original && c.original !== c.text && (
                            <span className="block text-[11px] text-zinc-500">{c.original}</span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(job.results?.videoFull || locally.videoFull) && (
                <div className="rounded-xl border border-emerald-900 bg-emerald-950/30 p-3 text-xs text-emerald-200">
                  {KIND_LABEL.videoFull} pronto.{" "}
                  <button
                    type="button"
                    onClick={() => doDownload(job.id, "videoFull", `${job.title}.it.sottotitoli.mp4`)}
                    className="font-semibold underline"
                  >
                    Scarica
                  </button>
                </div>
              )}

              <p className="text-xs text-zinc-500">
                I file restano in questo browser (IndexedDB: {humanSize(job.sourceSize)} di origine, risultati inclusi)
                finché non elimini il lavoro. I sottotitoli possono essere copiati anche come testo qui sopra.
              </p>
              <p className="text-xs text-zinc-500">
                Fasi: {STAGES.map((s) => s.label).join(" · ")}
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

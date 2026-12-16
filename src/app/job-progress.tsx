"use client";

// Barra d'avanzamento del lavoro: si aggiorna ogni secondo leggendo lo stato
// del job (localStorage, quindi la stessa scheda lo vede subito) e rende
// evidente se sta lavorando, dove si trova e soprattutto se si e' fermato.

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getCues } from "@/lib/cueStore";
import { getJob } from "@/lib/jobs";
import { downloadArtifact } from "@/lib/storage";
import { STAGES, STAGE_HINTS, STAGE_NAMES, type Cue, type Job } from "@/lib/types";

const RUNNING = ["queued", "extract", "transcribe", "translate", "tts", "mix"];

const STEP_ORDER = ["extract", "transcribe", "translate", "tts", "mix"];

function mmss(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m ? `${m} min ${String(s).padStart(2, "0")} s` : `${s} s`;
}

export function JobProgress({ jobId, onReset }: { jobId: string; onReset: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [cues, setCues] = useState<Cue[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [notes, setNotes] = useState(0);
  const router = useRouter();

  useEffect(() => {
    let alive = true;
    async function tick() {
      const [j, meta] = await Promise.all([getJob(jobId), getCues(jobId)]);
      if (!alive) return;
      setJob(j);
      setCues(meta?.cues || []);
      setNow(Date.now());
      setNotes((n) => n + 1);
    }
    void tick();
    const t = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [jobId]);

  const stage = job?.stage || "queued";
  const running = RUNNING.includes(stage);
  const seconds = job ? Math.max(0, Math.round((now - job.createdAt) / 1000)) : 0;
  const stepIdx = STEP_ORDER.indexOf(stage);
  const pct = Math.max(stage === "done" ? 100 : stage === "error" ? (job?.progress || 0) : 3, Math.min(100, job?.progress || 0));

  // "si e' fermato?": nessun avanzamento da troppo tempo
  const silent = job ? Math.round((now - (job.updatedAt || job.createdAt)) / 1000) : 0;
  const stalled = running && silent > 90;

  const tone = stage === "error" ? "red" : stage === "done" ? "emerald" : stalled ? "amber" : "sky";
  const bar: Record<string, string> = {
    red: "bg-red-500",
    emerald: "bg-emerald-500",
    amber: "bg-amber-500",
    sky: "bg-sky-500",
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-medium">
          {stage === "done"
            ? "Completato"
            : stage === "error"
              ? "Interrotto per un errore"
              : `Al lavoro: ${STAGE_NAMES[stage] || stage}`}
          {running && <span className="ml-2 animate-pulse text-sky-400">●</span>}
        </div>
        <div className="text-xs text-zinc-400">
          {job?.durationMs ? `video di ${mmss(job.durationMs / 1000)} · ` : ""}
          {mmss(seconds)} trascorsi
          {running && job ? ` · ${pct}%` : ""}
        </div>
      </div>

      <div className={`mt-2 h-2 overflow-hidden rounded ${stage === "error" ? "bg-red-950" : "bg-zinc-800"}`}>
        <div
          className={`h-full transition-all duration-700 ${bar[tone]}`}
          style={{ width: `${stage === "queued" ? 3 : pct}%` }}
        />
      </div>

      {running && (
        <ol className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          {STAGES.filter((s) => STEP_ORDER.includes(s.id)).map((s) => {
            const i = STEP_ORDER.indexOf(s.id);
            const state = i < stepIdx ? "done" : i === stepIdx ? "now" : "next";
            return (
              <li
                key={s.id}
                className={
                  state === "done" ? "text-emerald-400" : state === "now" ? "font-semibold text-sky-300" : "text-zinc-500"
                }
              >
                {state === "done" ? "ok " : state === "now" ? "> " : "- "}
                {s.label}
                {state === "now" ? " (in corso)" : ""}
              </li>
            );
          })}
        </ol>
      )}

      {running && (
        <p className="mt-2 text-xs text-zinc-400">
          {job?.note || STAGE_HINTS[stage] || "Preparazione…"}
          {job && job.cues > 0 ? ` · ${job.cues} battute` : ""}
        </p>
      )}

      {running && notes > 2 && notes % 30 === 0 && (
        <p className="mt-1 text-[11px] text-zinc-500">
          Nessun cambio da {mmss(silent)}: l&apos;elaborazione puo&apos; essere lenta (video lunghi) o essersi fermata.
        </p>
      )}

      {stalled && (
        <div className="mt-2 rounded-lg border border-amber-900 bg-amber-950/40 p-3 text-xs text-amber-100">
          Fermo da {mmss(silent)} nella fase &quot;{STAGE_NAMES[stage] || stage}&quot;. {STAGE_HINTS[stage] || ""} Se non si
          muove, apri lo <b>Storico</b> per vedere il punto esatto e riprovare: la trascrizione gia&apos; fatta non va persa.
        </div>
      )}

      {stage === "done" && (
        <div className="mt-3 flex flex-wrap gap-2">
          {job?.results?.videoMp3 && (
            <button
              type="button"
              onClick={() => downloadArtifact(jobId, "videoMp3", job.results?.videoMp3?.name || "video.it.mp4")}
              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
            >
              Scarica video doppiato
            </button>
          )}
          {(job?.results?.srt || cues.length > 0) && (
            <button
              type="button"
              onClick={() => downloadArtifact(jobId, "srt", job?.results?.srt?.name || "sottotitoli.it.srt")}
              className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white"
            >
              Scarica SRT
            </button>
          )}
        </div>
      )}

      {stage === "done" && cues.length > 0 && (
        <div className="mt-3 max-h-56 space-y-1 overflow-auto rounded-lg border border-zinc-800 p-2 text-xs">
          {cues.slice(0, 40).map((c) => (
            <div key={c.id} className="flex gap-2">
              <span className="shrink-0 font-mono text-[10px] text-zinc-500">{Math.floor(c.start / 1000)}s</span>
              <span className="text-zinc-300">{c.text}</span>
            </div>
          ))}
        </div>
      )}

      {stage === "error" && (
        <div className="mt-3 rounded-lg border border-red-900 bg-red-950/40 p-3 text-xs text-red-100">
          <div className="font-semibold">
            {job?.recovery?.kind === "auto" ? "In pausa: limite gratuito raggiunto" : "L'elaborazione non è andata a buon fine"}
          </div>
          <p className="mt-1 whitespace-pre-wrap">{job?.error?.message || "Errore sconosciuto."}</p>
          {job?.recovery?.kind === "auto" && (
            <p className="mt-2 text-amber-200">
              Riparti automatico tra <b>{Math.max(0, Math.ceil(((job?.recovery?.resumeAt || 0) - (now || 0)) / 1000))} s</b>: non
              devi fare nulla, lascia aperta questa scheda. Quello che era già fatto non si ripete.
            </p>
          )}
          <p className="mt-2 text-red-200/80">
            {job?.recovery?.kind === "keys"
              ? "Apri Impostazioni AI, correggi la chiave e premi Riprova."
              : job?.recovery?.kind === "shorter"
                ? "Il video è troppo pesante per questo browser: prova un file più corto o a 720p."
                : "Dallo Storico premi Riprova: riprendo da dove ero arrivato, senza rifare trascrizione e traduzione."}
          </p>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {stage !== "done" && (
          <a href={`/history?job=${jobId}`} className="text-sky-400 hover:underline">
            Apri il dettaglio nello Storico
          </a>
        )}
        {!running && (
          <button type="button" onClick={onReset} className="text-zinc-400 hover:underline">
            Nuovo doppiaggio
          </button>
        )}
        {(stage === "done" || stage === "error") && (
          <button
            type="button"
            onClick={() => router.push(`/history?job=${jobId}`)}
            className="text-zinc-400 hover:underline"
          >
            Vedi tutti i file
          </button>
        )}
      </div>
    </div>
  );
}
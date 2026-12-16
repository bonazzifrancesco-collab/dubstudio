"use client";

// Quanto audio ho gia' trascritto oggi e quanto il piano gratuito concede.
// Serve a capire in anticipo se un video lungo non partira' (Groq free: 2 ore
// di audio al giorno) e perche' un lavoro si e' fermato.

import { useEffect, useState } from "react";
import { listJobs } from "@/lib/jobs";
import { LIMITS } from "@/lib/limits";

const DAY_MS = 86_400_000;

function humanDur(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  if (!h) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

export function QuotaPanel({ videoMs }: { videoMs?: number }) {
  const [usedSec, setUsedSec] = useState<number | null>(null);

  useEffect(() => {
    void listJobs()
      .then((jobs) => {
        const today = jobs.filter((j) => Date.now() - j.createdAt < DAY_MS);
        const seconds = today.reduce((n, j) => n + (j.durationMs || 0) / 1000, 0);
        setUsedSec(Math.round(seconds));
      })
      .catch(() => setUsedSec(0));
  }, []);

  const quotaSec = LIMITS.groq.audioSecondsPerDay || 7200;
  const used = usedSec ?? 0;
  const nextVideo = (videoMs || 0) / 1000;
  const wouldExceed = used + nextVideo > quotaSec;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-zinc-400">
          Audio trascritto oggi: <b className="text-zinc-200">{usedSec === null ? "…" : humanDur(used)}</b> su{" "}
          {humanDur(quotaSec)} gratis (Groq: 10 richieste/minuto, 2 ore di audio al giorno)
        </span>
        <span className="text-zinc-500">Gemini ha una quota token ridotta: il lavoro lungo va su Groq</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded bg-zinc-800">
        <div
          className={`h-full ${wouldExceed ? "bg-red-500" : used / quotaSec > 0.75 ? "bg-amber-500" : "bg-emerald-500"}`}
          style={{ width: `${Math.min(100, (used / quotaSec) * 100)}%` }}
        />
      </div>
      {wouldExceed && (
        <p className="mt-2 text-amber-300">
          Con questo video superi le 2 ore gratuite di oggi: parti comunque, ma il riconoscimento voce potrebbe fermarsi e
          riprendere dopo le 00:00 (ora del Pacifico) o usando un secondo account Groq.
        </p>
      )}
    </div>
  );
}

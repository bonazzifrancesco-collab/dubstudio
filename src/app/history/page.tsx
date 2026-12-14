import { Suspense } from "react";
import HistoryClient from "./history-client";

export default function HistoryPage() {
  return (
    <Suspense fallback={<div className="text-sm text-zinc-400">Carico lo storico…</div>}>
      <HistoryClient />
    </Suspense>
  );
}

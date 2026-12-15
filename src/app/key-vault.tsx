"use client";

// Cassaforte delle chiavi API: le salva cifrate nel tuo account (Firebase) cosi'
// non vanno reinserite/rigenerate, e le recupera su un altro dispositivo con la
// stessa passphrase. Il server non vede mai le chiavi in chiaro.

import { useState } from "react";
import { loadVault, saveVault, verifierFor, type Keys } from "@/lib/keys";
import type { SandboxStatus } from "@/lib/types";

type Tone = "ok" | "warn" | "err";
type Note = { tone: Tone; text: string };

const toneColor: Record<Tone, string> = {
  ok: "text-emerald-300",
  warn: "text-amber-300",
  err: "text-red-300",
};

export function KeyVault({
  keys,
  firebase,
  hasServerKey,
  onKeys,
  onNote,
}: {
  keys: Keys;
  firebase: SandboxStatus;
  hasServerKey: boolean;
  onKeys: (k: Keys) => void;
  onNote: (n: Note) => void;
}) {
  const [pass, setPass] = useState("");
  const [verifier, setVerifier] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "load" | "">("");
  const [note, setNote] = useState<Note | null>(null);
  const configured = Boolean(keys.groq || keys.gemini);

  function flash(tone: Tone, text: string) {
    setNote({ tone, text });
    onNote({ tone, text });
  }

  async function onSave() {
    if (pass.trim().length < 8) {
      flash("warn", "Serve una passphrase di almeno 8 caratteri (solo tu la conosci).");
      return;
    }
    if (!configured) {
      flash("warn", "Inserisci prima la chiave Groq o Gemini nel campo qui sotto.");
      return;
    }
    setBusy("save");
    const res = await saveVault(keys, pass);
    setBusy("");
    if (res.state === "saved") setVerifier(await verifierFor(pass));
    flash(res.state === "saved" ? "ok" : res.state === "no-firebase" ? "warn" : "err", res.message);
  }

  async function onLoad() {
    if (pass.trim().length < 8) {
      flash("warn", "Inserisci la passphrase con cui hai salvato le chiavi.");
      return;
    }
    setBusy("load");
    const res = await loadVault(pass);
    setBusy("");
    if (res.state === "saved" && res.keys) {
      onKeys(res.keys);
      setVerifier(await verifierFor(pass));
      const check = await fetch("/api/keys/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keys: res.keys }),
        cache: "no-store",
      })
        .then((r) => r.json() as Promise<{ results?: { valid: boolean; message: string }[] }>)
        .catch(() => null);
      const good = check?.results?.filter((r) => r.valid).map((r) => r.message) || [];
      flash("ok", good.length ? `Chiavi recuperate - ${good.join(" - ")}` : res.message);
      return;
    }
    flash(res.state === "missing" ? "warn" : "err", res.message);
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="text-sm font-medium">Cassaforte chiavi</span>
          <p className="mt-1 text-xs text-zinc-400">
            {hasServerKey
              ? "Il sito ha una chiave sicura sul server: puoi lavorare subito, senza inserire nulla."
              : configured
                ? "Chiavi su questo dispositivo. Salva la cassaforte per averle su ogni browser."
                : "Nessuna chiave: inseriscine una e salvala nella cassaforte del tuo account."}
          </p>
        </div>
        <span className={`shrink-0 text-xs ${configured || hasServerKey ? "text-emerald-400" : "text-amber-400"}`}>
          {hasServerKey ? "ok server" : configured ? "ok salvate" : "da configurare"}
        </span>
      </div>

      <div className="mt-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            placeholder="Passphrase (almeno 8 caratteri)"
            autoComplete="new-password"
            className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
          />
          <button
            type="button"
            onClick={onSave}
            disabled={busy !== ""}
            className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-50"
          >
            {busy === "save" ? "Salvo..." : "Salva nel mio account"}
          </button>
          <button
            type="button"
            onClick={onLoad}
            disabled={busy !== ""}
            className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
          >
            {busy === "load" ? "Recupero..." : "Recupera"}
          </button>
        </div>

        {note && <p className={`text-xs ${toneColor[note.tone]}`}>{note.text}</p>}
        {!note && verifier && (
          <p className="text-xs text-zinc-500">Cassaforte presente (impronta {verifier.slice(0, 10)}).</p>
        )}
        {!firebase.configured && (
          <p className="text-xs text-zinc-500">
            Per ritrovare le chiavi su altri dispositivi serve Firebase (gratuito, istruzioni nel README): senza,
            restano solo in questo browser.
          </p>
        )}
        {firebase.configured && !firebase.anonAuth && (
          <p className="text-xs text-amber-300">Login anonimo disattivato: attivalo in Firebase, sezione Authentication.</p>
        )}
        <p className="text-[11px] text-zinc-500">
          Cifratura AES-GCM con chiave derivata dalla passphrase (PBKDF2): ne il sito ne il database possono leggere
          le chiavi. Cambiare passphrase = salvare di nuovo la cassaforte.
        </p>
      </div>
    </div>
  );
}
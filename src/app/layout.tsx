import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "DubStudio — doppiaggio e sottotitoli in italiano",
  description:
    "Carica un video (o un link pubblico) e ottieni: video con audio doppiato in italiano (musiche ed effetti originali preservati) e file SRT dei sottotitoli.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="it" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-zinc-950 text-zinc-100">
        <header className="border-b border-zinc-800 bg-zinc-950/80 backdrop-blur sticky top-0 z-10">
          <nav className="mx-auto max-w-6xl flex items-center gap-4 px-4 py-3 text-sm">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span className="inline-flex h-6 w-7 items-center justify-center rounded bg-gradient-to-br from-sky-500 to-indigo-500 text-[11px] font-bold text-white">
                IT
              </span>
              <span>DubStudio</span>
            </Link>
            <span className="hidden sm:block text-zinc-500">
              doppiaggio + sottotitoli in italiano, 100% gratuito
            </span>
            <div className="ml-auto flex items-center gap-4">
              <Link href="/" className="text-zinc-300 hover:text-white">
                Nuovo doppiaggio
              </Link>
              <Link href="/history" className="text-zinc-300 hover:text-white">
                Storico
              </Link>
            </div>
          </nav>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
        <footer className="border-t border-zinc-800 px-4 py-4 text-xs text-zinc-500">
          <div className="mx-auto max-w-6xl">
            DubStudio usa solo servizi gratuiti: GitHub (codice), Vercel (hosting), opzionale Firebase Firestore
            (storico). L&apos;elaborazione video avviene nel tuo browser (ffmpeg.wasm); le chiavi API per
            trascrizione/traduzione restano sul tuo dispositivo.
          </div>
        </footer>
      </body>
    </html>
  );
}

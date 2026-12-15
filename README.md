# DubStudio — doppiaggio in italiano + sottotitoli, tutto gratis

WebApp che prende un video (file o link pubblico), lo **ascolta**, lo **traduce** e restituisce:

1. **lo stesso video doppiato in italiano** (voce neurale italiana, con musiche ed effetti sonori originali mantenuti e "abbassati" sotto la voce);
2. **il file dei sottotitoli `.srt` in italiano** da applicare al video;
3. (opzionale) il video con i **sottotitoli impressi** nel fotogramma.

Stack 100% gratuito: **GitHub** (codice) · **Vercel** (hosting) · **Firestore Spark** (opzionale) · **Groq / Gemini free tier** (trascrizione e traduzione, chiave dell'utente) · **voci neurali Microsoft Edge "Read Aloud"** (sintesi vocale, senza chiave).

L'elaborazione del video (ffmpeg.wasm) **avviene nel browser**: il file non viene caricato su nessun server.

**App online:** <https://dubstudio-delta.vercel.app> · **Codice:** <https://github.com/bonazzifrancesco-collab/dubstudio>

---

## 1. Come si usa

1. **Le chiavi si salvano una volta sola.** Due modi, combinabili:
   * **Cassaforte nel tuo account** (consigliato): inserisci la chiave, scegli una *passphrase* e premi **Salva nel mio account**.
     La chiave viene **cifrata (AES-GCM, PBKDF2)** e salvata in Firestore; su qualsiasi altro browser basta la stessa
     passphrase + **Recupera**. Nessuno può leggere la chiave, nemmeno il database.
   * **Solo su questo browser**: premi **Salva e verifica** e la chiave resta nel `localStorage` del dispositivo.
   * **Chiave del server**: se chi pubblica il sito ha impostato `GROQ_API_KEY`/`GEMINI_API_KEY` su Vercel, funziona
     subito senza inserire nulla (vedi sezione 4bis). In basso, accanto a "Avvia", si vede sempre *quale* chiave si sta usando.
   Chiavi gratuite: *Groq* (<https://console.groq.com/keys>) e/o *Gemini* (<https://aistudio.google.com/apikey>).
2. Trascina il video (MP4 H.264/AAC consigliato, fino a ~350 MB) o incolla un **link pubblico diretto** (`.mp4`, `.webm`, `.mp3`…).
3. Scegli la voce italiana, il livello di "abbassamento" di musica/effetti durante la voce e avvia:
   * **Doppia in italiano + SRT** → video doppiato + sottotitoli;
   * **Solo sottotitoli SRT** → solo il file dei sottotitoli.
4. Segui l'avanzamento in `/history?job=…`: alla fine scarichi `video.it.mp4` e `video.it.srt`
   (e, se vuoi, "Sottotitoli impressi" per un MP4 con i sottotitoli nel video).

> Tempi indicativi: ~1–3 minuti di elaborazione per minuto di video. La prima volta il browser scarica il motore video (~32 MB da `/ffmpeg/`, in cache dopo).

## 2. Come funziona (pipeline)

| Fase | Tecnologia | Costo |
| --- | --- | --- |
| Estrazione audio (16 kHz mono) e traccia originale | ffmpeg.wasm nel browser | 0 |
| Riconoscimento voce (chunk da 3 min, timestamps per parola) | Groq `whisper-large-v3-turbo`, fallback Gemini `2.5-flash` | free tier |
| Traduzione in italiano a battute (JSON con timing) | Groq `llama-3.3-70b-versatile`, fallback Gemini | free tier |
| Sintesi voci italiane (Diego, Isabella, Elsa, Gianni…) | WebSocket Edge "Read Aloud" via `/api/tts` | 0 |
| Mix: voce sopra musica/effetti originali, ducking, limiter | ffmpeg `filter_complex` | 0 |
| Mux: video originale + audio MP3 (nessuna ricodifica del video) | ffmpeg.wasm | 0 |
| SRT con tempi per parola e righe max 42 caratteri | codice locale | 0 |

Il server (Vercel) fa solo da ponte per le API AI e per la sintesi vocale: nessun file video transita dal server.

## 3. Sviluppo locale

```bash
git clone https://github.com/bonazzifrancesco-collab/dubstudio
cd dubstudio
npm install
npm run dev        # copia il motore ffmpeg e avvia su http://localhost:3000
```

Altri comandi: `npm run build`, `npm start`, `npm test` (vitest), `npm run typecheck`, `npm run lint`.

Struttura:

```
src/app/page.tsx               interfaccia principale (upload, link, impostazioni, avvio)
src/app/history/               storico lavori + download + ricostruzione
src/app/api/{tts,transcribe,translate,proxy,voices,keys/check}
src/lib/edgeTts.ts             client Edge TTS (SSML, token Sec-MS-GEC, retry clock)
src/lib/{orchestrator,runner}.ts  fasi del doppiaggio e stato del job
src/lib/{pipeline,slimmer}.ts   funzioni pure (SRT, mixer) + motore ffmpeg.wasm
src/lib/{storage,jobs,cueStore,keys,fsdb}.ts  IndexedDB, Firestore, chiavi BYOK
tests/                         test della pipeline + test live Edge TTS
scripts/                       copia motore ffmpeg, patch build Turbopack
```

## 4. Deploy su Vercel (gratis)

```bash
npx vercel link          # crea il progetto
npx vercel --prod        # build + deploy
```

Variabili d'ambiente **facoltative** (vedi `.env.example`): quelle `NEXT_PUBLIC_FIREBASE_*` per lo storico condiviso su Firestore. **Non servono chiavi AI**: le inserisce l'utente nell'interfaccia.

## 4bis. Chiave AI del server (uso personale, consigliato per non rigenerare nulla)

Se il sito è tuo, non serve inserire la chiave ogni volta: mettila una volta nell'ambiente.

1. Vercel → progetto → **Settings → Environment Variables** (oppure `.env.local` in locale):
   `GEMINI_API_KEY=...` (oppure `GROQ_API_KEY=...`, o entrambe).
2. **Redeploy**. Da quel momento l'app usa la chiave del server: chi apre il sito lavora subito.
3. La chiave **non arriva mai al browser**: resta nelle funzioni server (`/api/transcribe`, `/api/translate`).

> Attenzione: con una chiave del server chiunque apra il sito consuma le tue quote gratuite.
> Gemini è più adatto come motore unico (~1 GB di audio al giorno in input, contro le 8 ore giornaliere di Whisper su Groq).
> Per un uso privato (solo tu) è la soluzione più comoda: zero reinserimenti, zero rigenerazioni.
## 5. Firebase (facoltativo, gratis)

Serve per la **cassaforte delle chiavi** (le chiavi ti seguono su ogni browser) e per lo storico condiviso.

1. Crea un progetto su <https://console.firebase.google.com> (piano **Spark**, carta non richiesta).
2. **Authentication → Attiva → Anonymous** (login anonimo: dà a ogni browser un id privato stabile).
3. Aggiungi una *Web App* e copia i valori in `.env.local` / su Vercel (`NEXT_PUBLIC_FIREBASE_*`).
4. **Firestore → Create database** → pubblica le regole del repo: `firebase deploy --only firestore:rules`.

Con le regole del repo ogni cassaforte è leggibile **solo dal proprietario** (`/vaults`: `request.auth.uid == data.uid`),
e il contenuto è comunque cifrato con la passphrase dell'utente: il database non contiene chiavi in chiaro.

Senza Firebase l'app funziona comunque: job, sottotitoli e video restano nel browser (IndexedDB).

## 6. Limiti e note

* **Voci disponibili**: cambiano con gli aggiornamenti di Microsoft. Oggi l'elenco ufficiale contiene solo **Diego** e **Isabella** (+ voci "multilingua", che parlano comunque italiano). L'app legge l'elenco in tempo reale da `/api/voices` e non rifiuta mai una voce nuova o rimossa: se un giorno il menu si svuota, lo si ripopola da sé.
* **Link YouTube/TikTok/Instagram**: non supportati (servirebbe un downloader, vietato dai loro termini). Usa un link diretto al file o carica il video.
* File molto grandi o 4K lunghi possono esaurire la memoria del browser: meglio spezzoni o 720p.
* Il piano gratuito Groq ha limiti di richieste/minuto: la pipeline riparte da sola dopo il mix (tasto **Ricostruisci doppiaggio**, senza rifare trascrizione e traduzione).
* La sintesi vocale usa le voci di Microsoft Edge: se il servizio cambia, c'è il fallback diretto dal browser.
* Uso personale: rispetta i diritti dei contenuti che carichi.

Licenza: MIT. Nessun dato o segreto è incluso nel repository.

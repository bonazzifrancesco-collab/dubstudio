// Fix deterministico per il build Next/Turbopack: @ffmpeg/ffmpeg contiene
//   new Worker(new URL(classWorkerURL, import.meta.url), ...)
// che Turbopack prova a risolvere a compile time ("Couldn't resolve
// 'undefined'"). L'URL è solo runtime: va marcato con turbopackIgnore.
// Lo script è idempotente e gira in predev/prebuild, così il patch
// sopravvive a un `npm ci` su Vercel.
import fs from "node:fs";
import path from "node:path";

const target = path.join(process.cwd(), "node_modules", "@ffmpeg", "ffmpeg", "dist", "esm", "classes.js");
if (!fs.existsSync(target)) {
  console.error("[ffmpeg-patch] @ffmpeg/ffmpeg non installato: esegui `npm install`");
  process.exit(1);
}

const before = "new URL(classWorkerURL, import.meta.url)";
const after = "new URL(/* turbopackIgnore: true */ classWorkerURL, import.meta.url)";
let code = fs.readFileSync(target, "utf8");
if (code.includes(after)) {
  console.log("[ffmpeg-patch] già applicato");
} else if (code.includes(before)) {
  code = code.split(before).join(after);
  fs.writeFileSync(target, code);
  console.log("[ffmpeg-patch] applicato a @ffmpeg/ffmpeg");
} else {
  console.warn("[ffmpeg-patch] pattern non trovato: nessuna modifica (versione diversa?)");
}

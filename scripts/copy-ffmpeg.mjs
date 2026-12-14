// Copia il motore ffmpeg.wasm dentro public/ffmpeg così il sito lo serve
// staticamente (niente CDN a pagamento, niente problemi di CORS).
// Esecuzione: `npm run ffmpeg` (automatico in predev / prebuild).
import fs from "node:fs";
import path from "node:path";

const src = path.join(process.cwd(), "node_modules", "@ffmpeg", "core", "dist", "umd");
const dst = path.join(process.cwd(), "public", "ffmpeg");
const files = ["ffmpeg-core.js", "ffmpeg-core.wasm"];

if (!fs.existsSync(src)) {
  console.error("[ffmpeg] dipendenze mancanti: esegui `npm install`");
  process.exit(1);
}
fs.mkdirSync(dst, { recursive: true });
for (const name of files) {
  const from = path.join(src, name);
  const to = path.join(dst, name);
  const size = fs.statSync(from).size;
  const done = fs.existsSync(to) && fs.statSync(to).size === size;
  if (done) {
    console.log(`[ffmpeg] ${name} già presente (${(size / 1024 / 1024).toFixed(1)} MB)`);
    continue;
  }
  fs.copyFileSync(from, to);
  console.log(`[ffmpeg] copiato ${name} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

// Kopiert die single-threaded Lite-Variante von Stockfish (kein SharedArrayBuffer nötig)
// aus node_modules/stockfish nach public/stockfish. Die JS-Datei lädt die .wasm-Datei
// mit gleichem Basisnamen aus demselben Verzeichnis.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = join(root, 'node_modules', 'stockfish');
const binDir = join(pkgDir, 'bin');
const outDir = join(root, 'public', 'stockfish');

const js = readdirSync(binDir).find((f) => /^stockfish-[\d.]+-lite-single\.js$/.test(f));
if (!js) throw new Error(`Keine lite-single Engine in ${binDir} gefunden`);
const wasm = js.replace(/\.js$/, '.wasm');
if (!existsSync(join(binDir, wasm))) throw new Error(`${wasm} fehlt in ${binDir}`);

mkdirSync(outDir, { recursive: true });
copyFileSync(join(binDir, js), join(outDir, 'stockfish.js'));
copyFileSync(join(binDir, wasm), join(outDir, 'stockfish.wasm'));
if (existsSync(join(pkgDir, 'Copying.txt'))) {
  copyFileSync(join(pkgDir, 'Copying.txt'), join(outDir, 'COPYING.txt'));
}
console.log(`Stockfish: ${js} + ${wasm} -> public/stockfish/`);

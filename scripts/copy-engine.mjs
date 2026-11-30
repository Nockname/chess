// Copies the single-threaded Stockfish build out of node_modules so it is
// served as a static file (it must load as a classic Worker next to its .wasm).
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('public/engine', { recursive: true });
for (const file of ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm']) {
  copyFileSync(`node_modules/stockfish/bin/${file}`, `public/engine/${file}`);
}

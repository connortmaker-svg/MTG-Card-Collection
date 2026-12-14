// Dedicated Node.js Worker Thread hosting the Ironsmith WebAssembly Battle Arena engine on the server.
// Keeps the 84 MB WASM engine & compiled card cache warm in server RAM across all devices & page reloads,
// so browsers & phones download 0 MB of WASM and never freeze during compilation or AI turns!
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pathToFileURL } from 'url';
import { parentPort, workerData } from 'worker_threads';

const port = Number(workerData?.port) || 3456;
const arenaWebDir = String(workerData?.arenaWebDir || '');
const vendorDir = path.join(arenaWebDir, 'vendor', 'ironsmith');

// Provide minimal browser-like `self.location` for decks.js Archidekt same-origin proxy resolution
if (typeof globalThis.self === 'undefined') {
  globalThis.self = { location: { href: `http://127.0.0.1:${port}/arena/` } };
}

process.on('unhandledRejection', (err) => {
  console.error('[ArenaWorker] Unhandled rejection:', err);
});

const engineMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'engine.js')).href);
const apiMod = await import(pathToFileURL(path.join(arenaWebDir, 'runtime', 'api.js')).href);

const wasmPath = path.join(vendorDir, 'engine_bg.wasm');
const wasmGzPath = path.join(vendorDir, 'engine_bg.wasm.gz');
const wasmBytes = fs.existsSync(wasmPath)
  ? fs.readFileSync(wasmPath)
  : fs.existsSync(wasmGzPath)
    ? zlib.gunzipSync(fs.readFileSync(wasmGzPath))
    : null;

if (!wasmBytes) {
  throw new Error('Ironsmith WASM engine not found in arena/web/vendor/ironsmith.');
}

engineMod.setEngineSource({
  module: pathToFileURL(path.join(vendorDir, 'ironsmith.js')).href,
  wasm: wasmBytes,
});

// Pre-warm Ironsmith WASM runtime once (~350ms in Node V8) so first match starts immediately!
await engineMod.loadIronsmith();

let currentSiteUrl = `http://127.0.0.1:${port}/arena`;
const readOptionalText = (rel) => {
  try {
    const p = path.join(arenaWebDir, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch {
    return '';
  }
};

const arena = new apiMod.Arena({
  siteUrl: () => currentSiteUrl,
  peerId: () => null,
  docs: () => readOptionalText('AGENT_API.md'),
  openapi: () => readOptionalText('openapi.json'),
});

// Bound memory: prune abandoned/finished games older than 2 hours (or keep newest 8) & recycle warm WasmGame pool
const MAX_GAMES = 8;
const MAX_IDLE_MS = 2 * 60 * 60 * 1000;
const lastTouched = new Map();

function pruneOldGames() {
  const now = Date.now();
  const entries = [...arena.games.entries()];
  for (const [id, g] of entries) {
    const touched = lastTouched.get(id) || g.startedAt || now;
    if (now - touched > MAX_IDLE_MS) {
      try {
        g.end?.();
        arena.discard(g);
      } catch {
        // ignore
      }
      lastTouched.delete(id);
    }
  }
  if (arena.games.size > MAX_GAMES) {
    const sorted = [...arena.games.entries()].sort(
      (a, b) => (lastTouched.get(a[0]) || 0) - (lastTouched.get(b[0]) || 0)
    );
    while (sorted.length > MAX_GAMES) {
      const [id, g] = sorted.shift();
      try {
        g.end?.();
        arena.discard(g);
      } catch {
        // ignore
      }
      lastTouched.delete(id);
    }
  }
}

setInterval(pruneOldGames, 10 * 60 * 1000).unref();

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  const { id, req, siteUrl } = msg;
  if (siteUrl && typeof siteUrl === 'string') {
    currentSiteUrl = siteUrl.replace(/\/+$/, '');
  }
  try {
    // Track touched game id so active games are never pruned
    const m = /^\/api\/games\/([^/]+)/.exec(String(req?.path || ''));
    if (m) lastTouched.set(decodeURIComponent(m[1]), Date.now());

    const res = await arena.handle(req);
    if (res?.body?.game_id) {
      lastTouched.set(String(res.body.game_id), Date.now());
      pruneOldGames();
    }
    parentPort.postMessage({ id, res });
  } catch (err) {
    parentPort.postMessage({
      id,
      res: {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      },
    });
  }
});

parentPort.postMessage({ kind: 'ready' });

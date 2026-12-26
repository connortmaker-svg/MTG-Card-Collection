import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { Worker as WorkerThread } from 'worker_threads';
import { GauntletManager } from './gauntletManager.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.VAULT_DATA_DIR
  ? path.resolve(process.env.VAULT_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const VAULT_FILE = path.join(DATA_DIR, 'vault.json');

const PORT = Number(process.env.PORT) || 3456;
const SCRYFALL_HEADERS = {
  'User-Agent': 'MyMTGCollection/1.0 (Local Collection Manager)',
  'Accept': 'application/json',
};

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '25mb' }));

// Lightweight security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Zero-dependency native gzip response compression (cuts /api/vault, JS/CSS, and Arena JSON payloads ~80%)
const COMPRESSIBLE_CONTENT_TYPE =
  /^(?:text\/|application\/(?:json|javascript|x-javascript|xml)|image\/svg\+xml)/i;
const GZIP_MIN_BYTES = 1024;

app.use((req, res, next) => {
  if (
    req.method === 'HEAD' ||
    req.headers.range ||
    !/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))
  ) {
    return next();
  }

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  let decided = false;
  let gzStream = null;

  const shouldCompress = (singleChunkBytes = null) => {
    if (res.headersSent) return false;
    if (res.statusCode !== 200) return false;
    if (res.getHeader('content-encoding')) return false;
    const ct = String(res.getHeader('content-type') || '');
    if (!COMPRESSIBLE_CONTENT_TYPE.test(ct)) return false;
    if (singleChunkBytes !== null) {
      return singleChunkBytes >= GZIP_MIN_BYTES;
    }
    const cl = Number(res.getHeader('content-length'));
    if (Number.isFinite(cl) && cl > 0 && cl < GZIP_MIN_BYTES) return false;
    return true;
  };

  const setVaryAcceptEncoding = () => {
    const existing = String(res.getHeader('vary') || '');
    if (!existing) {
      res.setHeader('Vary', 'Accept-Encoding');
    } else if (!/\baccept-encoding\b/i.test(existing)) {
      res.setHeader('Vary', `${existing}, Accept-Encoding`);
    }
  };

  res.write = function compressedWrite(chunk, encoding, cb) {
    if (!decided) {
      decided = true;
      if (shouldCompress(null)) {
        setVaryAcceptEncoding();
        res.removeHeader('content-length');
        res.setHeader('Content-Encoding', 'gzip');
        gzStream = zlib.createGzip({ level: 6 });
        gzStream.on('data', (buf) => {
          if (!origWrite(buf)) {
            gzStream.pause();
            res.once('drain', () => gzStream && gzStream.resume());
          }
        });
        gzStream.on('drain', () => res.emit('drain'));
        gzStream.on('end', () => origEnd());
        gzStream.on('error', () => {
          if (!res.writableEnded) origEnd();
        });
        res.once('close', () => {
          if (gzStream) gzStream.destroy();
        });
      }
    }
    if (gzStream) {
      return gzStream.write(chunk, encoding, cb);
    }
    return origWrite(chunk, encoding, cb);
  };

  res.end = function compressedEnd(chunk, encoding, cb) {
    if (typeof chunk === 'function') {
      cb = chunk;
      chunk = undefined;
      encoding = undefined;
    } else if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }

    // Fast path for buffered single-shot responses (res.json / res.send)
    if (!decided) {
      decided = true;
      if (chunk !== undefined && chunk !== null) {
        const buf = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
        if (shouldCompress(buf.length)) {
          setVaryAcceptEncoding();
          zlib.gzip(buf, { level: 6 }, (err, compressed) => {
            if (err || res.writableEnded) {
              if (!res.writableEnded) origEnd(buf, cb);
              return;
            }
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Content-Length', String(compressed.length));
            origEnd(compressed, cb);
          });
          return res;
        }
        return origEnd(buf, cb);
      }
      return origEnd(chunk, encoding, cb);
    }

    if (gzStream) {
      if (cb) res.once('finish', cb);
      if (chunk !== undefined && chunk !== null) {
        gzStream.end(chunk, encoding);
      } else {
        gzStream.end();
      }
      return res;
    }
    return origEnd(chunk, encoding, cb);
  };

  next();
});

// Health check for cloud hosts (Render, Railway, Fly.io, Docker)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Optional single-user password gate for personal web hosting (set VAULT_PASSWORD env var)
const VAULT_PASSWORD = (process.env.VAULT_PASSWORD || '').trim();
const VAULT_USERNAME = (process.env.VAULT_USERNAME || 'admin').trim();
if (VAULT_PASSWORD) {
  const expectedBuf = Buffer.from(`${VAULT_USERNAME}:${VAULT_PASSWORD}`, 'utf8');
  app.use((req, res, next) => {
    if (req.path === '/api/health') return next();
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
        const actualBuf = Buffer.from(decoded, 'utf8');
        if (
          actualBuf.length === expectedBuf.length &&
          crypto.timingSafeEqual(actualBuf, expectedBuf)
        ) {
          return next();
        }
        // Also allow password-only match (any username + matching password)
        const colonIdx = decoded.indexOf(':');
        if (colonIdx !== -1) {
          const passBuf = Buffer.from(decoded.slice(colonIdx + 1), 'utf8');
          const targetPassBuf = Buffer.from(VAULT_PASSWORD, 'utf8');
          if (
            passBuf.length === targetPassBuf.length &&
            crypto.timingSafeEqual(passBuf, targetPassBuf)
          ) {
            return next();
          }
        }
      } catch {
        // invalid base64 header
      }
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="My MTG Collection"');
    return res.status(401).send('Authentication required.');
  });
}

// Simple LRU + TTL cache for Scryfall & Arena metadata requests
const cache = new Map();
const CACHE_TTL_MS = 15 * 60 * 1000;
const inFlightScryfall = new Map();

function getCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU recency so hot entries aren't evicted
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function setCache(key, value, ttl = CACHE_TTL_MS) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= 600) {
    const firstKey = cache.keys().next().value;
    cache.delete(firstKey);
  }
  cache.set(key, { value, expiresAt: Date.now() + ttl });
}

// Persistent Vault Store
const CUSTOM_ART_DIR = path.join(DATA_DIR, 'custom-art');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function ensureCustomArtDir() {
  ensureDataDir();
  if (!fs.existsSync(CUSTOM_ART_DIR)) {
    fs.mkdirSync(CUSTOM_ART_DIR, { recursive: true });
  }
}

function isProxyCardObj(card) {
  return Boolean(card && (card.isProxy || String(card.id || '').startsWith('proxy:')));
}

function defaultVault() {
  return {
    version: 1,
    collection: {},
    decks: [],
    wantList: [],
  };
}

function loadVault() {
  ensureDataDir();
  if (!fs.existsSync(VAULT_FILE)) {
    const initial = defaultVault();
    saveVault(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(VAULT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: parsed.version || 1,
      collection: parsed.collection || {},
      decks: Array.isArray(parsed.decks) ? parsed.decks : [],
      wantList: Array.isArray(parsed.wantList) ? parsed.wantList : [],
    };
  } catch (err) {
    console.error('Failed to read vault.json, starting fresh:', err.message);
    return defaultVault();
  }
}

let saveTimer = null;
let pendingVaultToSave = null;
let saveInFlight = false;

async function atomicReplace(tmpPath, targetPath) {
  try {
    await fs.promises.rename(tmpPath, targetPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'EACCES')) {
      await fs.promises.copyFile(tmpPath, targetPath);
      await fs.promises.unlink(tmpPath).catch(() => {});
    } else {
      throw err;
    }
  }
}

function atomicReplaceSync(tmpPath, targetPath) {
  try {
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'EACCES')) {
      fs.copyFileSync(tmpPath, targetPath);
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    } else {
      throw err;
    }
  }
}

async function drainVaultSave() {
  if (saveInFlight || !pendingVaultToSave) return;
  saveInFlight = true;
  try {
    while (pendingVaultToSave) {
      const snapshot = pendingVaultToSave;
      pendingVaultToSave = null;
      ensureDataDir();
      const tmpFile = VAULT_FILE + '.tmp';
      await fs.promises.writeFile(tmpFile, JSON.stringify(snapshot), 'utf8');
      await atomicReplace(tmpFile, VAULT_FILE);
    }
  } catch (err) {
    console.error('Failed to persist vault.json:', err.message);
  } finally {
    saveInFlight = false;
  }
}

function saveVault(nextVault) {
  pendingVaultToSave = nextVault;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    drainVaultSave();
  }, 150);
}

export function flushVaultSync() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!pendingVaultToSave) return;
  try {
    ensureDataDir();
    const tmpFile = VAULT_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(pendingVaultToSave), 'utf8');
    atomicReplaceSync(tmpFile, VAULT_FILE);
    pendingVaultToSave = null;
  } catch (err) {
    console.error('Failed to flush vault.json on exit:', err.message);
  }
}

process.on('beforeExit', flushVaultSync);
process.on('SIGINT', () => {
  flushVaultSync();
  process.exit(0);
});
process.on('SIGTERM', () => {
  flushVaultSync();
  process.exit(0);
});

let vault = loadVault();

// Official WotC Commander Format Panel Dec 14, 2026 overrides
// (Ensures accuracy even before Scryfall/Archidekt finish propagating or while 7-day caches expire)
const DEC2026_UNBANNED_COMMANDER = new Set([
  'griselbrand',
  'sylvan primordial',
]);

const DEC2026_ADDED_GAME_CHANGERS = new Set([
  'griselbrand',
  'sylvan primordial',
  'entomb',
  'demonic consultation',
  'tainted pact',
  'displacer kitten',
  'mana drain',
  'mox opal',
  'mox amber',
  'gemstone caverns',
]);

const DEC2026_REMOVED_GAME_CHANGERS = new Set([
  'biorhythm',
  'coalition victory',
  'consecrated sphinx',
  'panoptic mirror',
]);

function applyCommanderLegalityOverride(cardName, rawLegality) {
  const full = String(cardName || '').trim().toLowerCase();
  const front = full.split(' // ')[0].trim();
  if (
    rawLegality === 'banned' &&
    (DEC2026_UNBANNED_COMMANDER.has(full) || DEC2026_UNBANNED_COMMANDER.has(front))
  ) {
    return 'legal';
  }
  return rawLegality || 'not_legal';
}

function applyGameChangerOverride(cardName, rawFlag) {
  const full = String(cardName || '').trim().toLowerCase();
  const front = full.split(' // ')[0].trim();
  if (DEC2026_ADDED_GAME_CHANGERS.has(full) || DEC2026_ADDED_GAME_CHANGERS.has(front)) {
    return true;
  }
  if (DEC2026_REMOVED_GAME_CHANGERS.has(full) || DEC2026_REMOVED_GAME_CHANGERS.has(front)) {
    return false;
  }
  return Boolean(rawFlag);
}

// Normalize a raw Scryfall card object into our compact CardData format
function normalizeScryfallCard(raw) {
  if (!raw) return null;
  const frontFace = Array.isArray(raw.card_faces) && raw.card_faces.length > 0 ? raw.card_faces[0] : null;
  const backFace = Array.isArray(raw.card_faces) && raw.card_faces.length > 1 ? raw.card_faces[1] : null;

  const frontImages = raw.image_uris || frontFace?.image_uris || {};
  const backImages = backFace?.image_uris || null;

  const faces = Array.isArray(raw.card_faces)
    ? raw.card_faces.map((f) => ({
        name: f.name || '',
        manaCost: f.mana_cost || '',
        typeLine: f.type_line || '',
        oracleText: f.oracle_text || '',
        flavorText: f.flavor_text || undefined,
        power: f.power || undefined,
        toughness: f.toughness || undefined,
        loyalty: f.loyalty || undefined,
        imageNormal: f.image_uris?.normal || frontImages.normal || '',
        imageLarge: f.image_uris?.large || frontImages.large || '',
        artCrop: f.image_uris?.art_crop || frontImages.art_crop || '',
      }))
    : undefined;

  const oracleText =
    raw.oracle_text !== undefined
      ? raw.oracle_text
      : Array.isArray(raw.card_faces)
        ? raw.card_faces.map((f) => `${f.name}\n${f.oracle_text || ''}`).join('\n//\n')
        : '';

  const manaCost =
    raw.mana_cost !== undefined
      ? raw.mana_cost
      : frontFace?.mana_cost || '';

  const colors = Array.isArray(raw.colors)
    ? raw.colors
    : Array.isArray(frontFace?.colors)
      ? frontFace.colors
      : [];

  const priceUsd = raw.prices?.usd ? parseFloat(raw.prices.usd) : null;
  const priceUsdFoil = raw.prices?.usd_foil
    ? parseFloat(raw.prices.usd_foil)
    : raw.prices?.usd_etched
      ? parseFloat(raw.prices.usd_etched)
      : null;

  return {
    id: raw.id,
    oracleId: raw.oracle_id || frontFace?.oracle_id || raw.id,
    name: raw.name,
    manaCost,
    cmc: typeof raw.cmc === 'number' ? raw.cmc : 0,
    typeLine: raw.type_line || frontFace?.type_line || '',
    oracleText,
    flavorText: raw.flavor_text || frontFace?.flavor_text || undefined,
    colors,
    colorIdentity: Array.isArray(raw.color_identity) ? raw.color_identity : [],
    rarity: raw.rarity || 'common',
    setCode: (raw.set || '').toUpperCase(),
    setName: raw.set_name || '',
    collectorNumber: raw.collector_number || '',
    releasedAt: raw.released_at || '',
    artist: raw.artist || frontFace?.artist || undefined,
    layout: raw.layout || 'normal',
    power: raw.power ?? frontFace?.power ?? undefined,
    toughness: raw.toughness ?? frontFace?.toughness ?? undefined,
    loyalty: raw.loyalty ?? frontFace?.loyalty ?? undefined,
    imageNormal: frontImages.normal || frontImages.large || frontImages.small || '',
    imageLarge: frontImages.large || frontImages.normal || '',
    imageSmall: frontImages.small || frontImages.normal || '',
    artCrop: frontImages.art_crop || frontImages.normal || '',
    backImageNormal: backImages?.normal || undefined,
    backImageLarge: backImages?.large || backImages?.normal || undefined,
    faces,
    priceUsd: Number.isFinite(priceUsd) ? priceUsd : null,
    priceUsdFoil: Number.isFinite(priceUsdFoil) ? priceUsdFoil : null,
    finishes: Array.isArray(raw.finishes) ? raw.finishes : ['nonfoil'],
    frameEffects: Array.isArray(raw.frame_effects) ? raw.frame_effects : undefined,
    promoTypes: Array.isArray(raw.promo_types) ? raw.promo_types : undefined,
    borderColor: raw.border_color || 'black',
    fullArt: Boolean(raw.full_art),
    commanderLegal: applyCommanderLegalityOverride(raw.name, raw.legalities?.commander),
    scryfallUri: raw.scryfall_uri || undefined,
    printsSearchUri: raw.prints_search_uri || undefined,
  };
}

async function fetchScryfallJson(url) {
  const cached = getCache(url);
  if (cached) return cached;

  const existing = inFlightScryfall.get(url);
  if (existing) return existing;

  const promise = (async () => {
    const res = await fetch(url, { headers: SCRYFALL_HEADERS });
    if (res.status === 404) {
      return { notFound: true, data: [], total_cards: 0 };
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Scryfall error ${res.status}: ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    setCache(url, json);
    return json;
  })();

  inFlightScryfall.set(url, promise);
  try {
    return await promise;
  } finally {
    inFlightScryfall.delete(url);
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const RARITY_LETTERS = new Set(['C', 'U', 'R', 'M', 'L', 'T', 'S', 'B', 'P']);
const LANG_CODES = new Set(['EN', 'JP', 'JA', 'DE', 'FR', 'IT', 'ES', 'PT', 'RU', 'KO', 'ZHS', 'ZHT', 'PH']);

/**
 * Parse physical bottom-of-card Magic collector codes such as:
 *   "EOE M 0255", "[ EOE M 0255 ]", "M 0255 EOE EN", "EOE • EN M 0255",
 *   "UNF L 0236", "EOE 0255", "EOE 255/261", "SOC #10"
 */
function parseCollectorCode(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return null;

  // Strip Scryfall filter clauses (e.g., f:commander id<=ug) so Deck Picker queries still match
  const withoutFilters = rawInput
    .replace(/\b(?:f|format|id|c|color|mv|cmc|t|type|r|rarity|is|set|cn|o|oracle)(?:[:=<>!]+)(?:"[^"]*"|\S+)/gi, ' ')
    .trim();

  if (!withoutFilters) return null;

  // Clean decorative brackets, bullets, slashes-between-tokens, pipes
  const cleaned = withoutFilters
    .replace(/[\[\]\(\)•·|,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // Allow shorthand like "EOE/0255" or "EOE-0255" (but keep fraction "0255/0261" intact)
  const normalized = cleaned.replace(/^([A-Za-z0-9]{3,5})[-/](0*\d+[a-z★†]?)$/i, '$1 $2');
  const rawTokens = normalized.split(' ').filter(Boolean);
  if (rawTokens.length < 2 || rawTokens.length > 5) return null;

  let setCode = null;
  let collectorRaw = null;
  let collectorStripped = null;
  let extraTokens = 0;

  for (const tok of rawTokens) {
    const upper = tok.toUpperCase();
    // Collector number token: optional #, digits (optionally with letter/star suffix or /total like 0255/0261)
    const cnMatch = tok.match(/^#?(0*(\d+)([a-z★†])?)(?:\/\d+)?$/i);
    if (cnMatch && !collectorRaw) {
      collectorRaw = cnMatch[1].toLowerCase();
      const numPart = String(parseInt(cnMatch[2], 10));
      const suffix = cnMatch[3] ? cnMatch[3].toLowerCase() : '';
      collectorStripped = `${numPart}${suffix}`;
      continue;
    }
    if (RARITY_LETTERS.has(upper) || LANG_CODES.has(upper)) {
      continue;
    }
    // Set code: 3-5 alphanumeric chars with at least one letter (e.g. EOE, CMM, 2X2, MH3, PLST)
    if (!setCode && /^[A-Z0-9]{3,5}$/.test(upper) && /[A-Z]/.test(upper)) {
      setCode = upper.toLowerCase();
      continue;
    }
    extraTokens++;
  }

  if (!setCode || !collectorStripped || extraTokens > 0) return null;

  return {
    set: setCode,
    collectorNumber: collectorStripped,
    collectorNumberRaw: collectorRaw,
  };
}

async function lookupByCollectorCode(parsed) {
  if (!parsed) return null;
  const primaryUrl = `https://api.scryfall.com/cards/${encodeURIComponent(parsed.set)}/${encodeURIComponent(parsed.collectorNumber)}`;
  const raw = await fetchScryfallJson(primaryUrl);
  if (raw && !raw.notFound && raw.id) {
    return normalizeScryfallCard(raw);
  }
  if (parsed.collectorNumberRaw && parsed.collectorNumberRaw !== parsed.collectorNumber) {
    const rawUrl = `https://api.scryfall.com/cards/${encodeURIComponent(parsed.set)}/${encodeURIComponent(parsed.collectorNumberRaw)}`;
    const raw2 = await fetchScryfallJson(rawUrl);
    if (raw2 && !raw2.notFound && raw2.id) {
      return normalizeScryfallCard(raw2);
    }
  }
  return null;
}

// ========================
// VAULT CRUD ENDPOINTS
// ========================

function sanitizePriceVal(val) {
  if (val === undefined || val === null || val === '') return null;
  const parsed = Number(val);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 10000) / 10000;
}

function getExistingCopyPrices(existing) {
  if (!existing) return [];
  const total = Math.max(0, (existing.quantity || 0) + (existing.foilQuantity || 0));
  if (total === 0) return [];
  const fallback = sanitizePriceVal(existing.purchasePriceUsd);
  if (Array.isArray(existing.copyPrices) && existing.copyPrices.length > 0) {
    const out = [];
    for (let i = 0; i < total; i++) {
      out.push(i < existing.copyPrices.length ? sanitizePriceVal(existing.copyPrices[i]) : fallback);
    }
    return out;
  }
  return Array.from({ length: total }, () => fallback);
}

function computeAvgPurchasePrice(copyPrices) {
  if (!Array.isArray(copyPrices) || copyPrices.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const p of copyPrices) {
    if (typeof p === 'number' && Number.isFinite(p) && p >= 0) {
      sum += p;
      count++;
    }
  }
  if (count === 0) return null;
  return Math.round((sum / count) * 10000) / 10000;
}

/**
 * Adjust copyPrices array (non-foil copies first [0..prevQty-1], foil copies next [prevQty..prevQty+prevFoil-1])
 * when quantities change, preserving existing individual copy prices and appending newPrice for added copies.
 */
function adjustCopyPricesForQtyChange(existing, nextQty, nextFoil, addedPrice = null) {
  const prevQty = Math.max(0, existing?.quantity || 0);
  const prevFoil = Math.max(0, existing?.foilQuantity || 0);
  const prevPrices = getExistingCopyPrices(existing);
  const nfPrices = prevPrices.slice(0, prevQty);
  const fPrices = prevPrices.slice(prevQty, prevQty + prevFoil);

  while (nfPrices.length < nextQty) nfPrices.push(addedPrice);
  if (nfPrices.length > nextQty) nfPrices.length = nextQty;

  while (fPrices.length < nextFoil) fPrices.push(addedPrice);
  if (fPrices.length > nextFoil) fPrices.length = nextFoil;

  return [...nfPrices, ...fPrices];
}

app.get('/api/vault', (_req, res) => {
  res.json(vault);
});

// Upload custom card artwork image (stored locally inside gitignored data/custom-art/)
app.post('/api/vault/custom-art', async (req, res) => {
  try {
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(dataUrl);
    if (!match) {
      return res.status(400).json({ error: 'Please upload a valid PNG, JPEG, or WebP image.' });
    }
    const rawExt = match[1].toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buf.length === 0 || buf.length > 6 * 1024 * 1024) {
      return res.status(400).json({ error: 'Custom artwork image must be under 6 MB.' });
    }

    // Verify image magic bytes to ensure only real PNG / JPEG / WebP images are stored
    const isPng =
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47;
    const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp =
      buf.length >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP';
    if ((ext === 'png' && !isPng) || (ext === 'jpg' && !isJpg) || (ext === 'webp' && !isWebp)) {
      return res.status(400).json({ error: 'Uploaded file does not match its declared image format.' });
    }

    ensureCustomArtDir();
    const filename = `${crypto.randomUUID()}.${ext}`;
    const fullPath = path.join(CUSTOM_ART_DIR, filename);
    await fs.promises.writeFile(fullPath, buf);
    res.json({ ok: true, filename, url: `/api/custom-art/${filename}` });
  } catch (err) {
    console.error('Custom art upload error:', err);
    res.status(500).json({ error: 'Failed to save custom artwork image.' });
  }
});

app.get('/api/custom-art/:filename', (req, res) => {
  const filename = String(req.params.filename || '');
  if (!/^[a-f0-9-]+\.(png|jpg|jpeg|webp)$/i.test(filename)) {
    return res.status(400).json({ error: 'Invalid artwork filename.' });
  }
  const fullPath = path.join(CUSTOM_ART_DIR, filename);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Artwork not found.' });
  }
  const lower = filename.toLowerCase();
  const contentType = lower.endsWith('.png')
    ? 'image/png'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  fs.createReadStream(fullPath).pipe(res);
});

// Strict allowlisted same-origin Scryfall card image proxy (prevents canvas CORS taint during full-deck image export)
app.get('/api/scryfall-image', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ error: 'Missing url parameter.' });
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'Invalid image URL.' });
    }
    if (
      parsed.protocol !== 'https:' ||
      (parsed.hostname !== 'cards.scryfall.io' && parsed.hostname !== 'c1.scryfall.com')
    ) {
      return res.status(403).json({ error: 'Only Scryfall card image URLs are allowed.' });
    }
    const upstream = await fetch(parsed.toString(), {
      headers: {
        'User-Agent': SCRYFALL_HEADERS['User-Agent'],
        Accept: 'image/jpeg,image/png,image/webp,*/*',
      },
    });
    if (!upstream.ok) {
      return res.status(upstream.status).end();
    }
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//i.test(ct)) {
      return res.status(400).end();
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', ct);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch (err) {
    console.error('Scryfall image proxy error:', err?.message || err);
    return res.status(502).end();
  }
});

app.put('/api/vault/collection/:cardId', async (req, res) => {
  const { cardId } = req.params;
  const {
    card,
    quantity = 0,
    foilQuantity = 0,
    purchasePriceUsd,
    copyPrices,
    addedCopyPriceUsd,
    notes,
  } = req.body;
  const qty = Math.max(0, Math.floor(Number(quantity) || 0));
  const foilQty = Math.max(0, Math.floor(Number(foilQuantity) || 0));
  const totalCopies = qty + foilQty;

  if (totalCopies === 0) {
    delete vault.collection[cardId];
  } else {
    const existing = vault.collection[cardId];
    const now = new Date().toISOString();
    const prevTotal = (existing?.quantity || 0) + (existing?.foilQuantity || 0);

    let nextCopyPrices;
    if (Array.isArray(copyPrices)) {
      nextCopyPrices = Array.from({ length: totalCopies }, (_, i) =>
        i < copyPrices.length ? sanitizePriceVal(copyPrices[i]) : null
      );
    } else if (addedCopyPriceUsd !== undefined) {
      const addedVal = sanitizePriceVal(addedCopyPriceUsd);
      nextCopyPrices = adjustCopyPricesForQtyChange(existing, qty, foilQty, addedVal);
    } else if (purchasePriceUsd !== undefined) {
      const val = sanitizePriceVal(purchasePriceUsd);
      if (totalCopies > prevTotal && prevTotal > 0) {
        // Adding copies while specifying a price: only apply to the newly added copies, preserving existing copies!
        nextCopyPrices = adjustCopyPricesForQtyChange(existing, qty, foilQty, val);
      } else {
        // Explicit flat override (e.g. inline edit or first copy)
        nextCopyPrices = Array.from({ length: totalCopies }, () => val);
      }
    } else {
      nextCopyPrices = adjustCopyPricesForQtyChange(existing, qty, foilQty, null);
    }

    const nextPaid = computeAvgPurchasePrice(nextCopyPrices);

    const cardObj = card ? { ...card } : existing?.card;
    if (cardObj?.id && !isProxyCardObj(cardObj)) {
      const cached = archidektMetaCache[cardObj.id];
      if (!cached || cached.priceFetchedAt === undefined) {
        // Never block a user's +1/-1 click on an external HTTP call — warm Archidekt price in background!
        void fetchArchidektMetaForUids([cardObj.id])
          .then(() => {
            const liveEntry = vault.collection[cardId];
            if (liveEntry?.card?.id && archidektMetaCache[liveEntry.card.id]) {
              applyArchidektPriceToCard(liveEntry.card, archidektMetaCache[liveEntry.card.id]);
              saveVault(vault);
            }
          })
          .catch(() => {});
      } else {
        applyArchidektPriceToCard(cardObj, cached);
      }
    }
    vault.collection[cardId] = {
      card: cardObj,
      quantity: qty,
      foilQuantity: foilQty,
      purchasePriceUsd: nextPaid,
      copyPrices: nextCopyPrices,
      notes: notes !== undefined ? notes : existing?.notes || '',
      addedAt: existing?.addedAt || now,
      updatedAt: now,
    };
  }
  saveVault(vault);
  // Delta response (~1.5 KB instead of serializing/gzipping the entire 1.3 MB vault.collection on every +1/-1 click!)
  res.json({ ok: true, cardId, entry: vault.collection[cardId] || null });
});

app.post('/api/vault/collection/swap-printing', (req, res) => {
  const { fromCardId, toCard } = req.body;
  if (!toCard?.id) {
    return res.status(400).json({ error: 'Target card printing is required' });
  }

  const now = new Date().toISOString();
  const fromEntry = fromCardId ? vault.collection[fromCardId] : null;

  if (fromEntry && fromCardId !== toCard.id) {
    const existingTarget = vault.collection[toCard.id];
    const targetQty = existingTarget?.quantity || 0;
    const targetFoil = existingTarget?.foilQuantity || 0;
    const fromQty = fromEntry.quantity || 0;
    const fromFoil = fromEntry.foilQuantity || 0;

    const targetPrices = getExistingCopyPrices(existingTarget);
    const fromPrices = getExistingCopyPrices(fromEntry);
    const mergedCopyPrices = [
      ...targetPrices.slice(0, targetQty),
      ...fromPrices.slice(0, fromQty),
      ...targetPrices.slice(targetQty, targetQty + targetFoil),
      ...fromPrices.slice(fromQty, fromQty + fromFoil),
    ];

    vault.collection[toCard.id] = {
      card: toCard,
      quantity: targetQty + fromQty,
      foilQuantity: targetFoil + fromFoil,
      purchasePriceUsd: computeAvgPurchasePrice(mergedCopyPrices),
      copyPrices: mergedCopyPrices,
      notes: existingTarget?.notes || fromEntry.notes || '',
      addedAt: existingTarget?.addedAt || fromEntry.addedAt || now,
      updatedAt: now,
    };
    delete vault.collection[fromCardId];
  } else if (!vault.collection[toCard.id]) {
    vault.collection[toCard.id] = {
      card: toCard,
      quantity: 1,
      foilQuantity: 0,
      purchasePriceUsd: null,
      copyPrices: [null],
      notes: '',
      addedAt: now,
      updatedAt: now,
    };
  }

  saveVault(vault);
  res.json({ ok: true, fromCardId: fromCardId || null, entry: vault.collection[toCard.id] });
});

app.post('/api/vault/collection/bulk-add', async (req, res) => {
  try {
    const { lines, items, totalBulkCost } = req.body;
    const now = new Date().toISOString();

    // Direct card objects array (e.g. "Add all cards from deck" or "Bulk Camera Scanner")
    if (Array.isArray(items)) {
      let totalIncomingCopies = 0;
      for (const item of items) {
        if (!item?.card?.id) continue;
        totalIncomingCopies +=
          Math.max(0, Math.floor(Number(item.quantity) || 0)) +
          Math.max(0, Math.floor(Number(item.foilQuantity) || 0));
      }

      const parsedBulkTotal = sanitizePriceVal(totalBulkCost);
      const evenPerCardCost =
        parsedBulkTotal !== null && totalIncomingCopies > 0
          ? Math.round((parsedBulkTotal / totalIncomingCopies) * 10000) / 10000
          : null;

      let addedCount = 0;
      for (const item of items) {
        if (!item?.card?.id) continue;
        const cid = item.card.id;
        const existing = vault.collection[cid];
        const addQty = Math.max(0, Math.floor(Number(item.quantity) || 0));
        const addFoil = Math.max(0, Math.floor(Number(item.foilQuantity) || 0));
        if (addQty === 0 && addFoil === 0) continue;

        const nextQty = (existing?.quantity || 0) + addQty;
        const nextFoil = (existing?.foilQuantity || 0) + addFoil;
        const itemUnitPaid =
          evenPerCardCost !== null
            ? evenPerCardCost
            : sanitizePriceVal(item.purchasePriceUsd);
        const nextCopyPrices = adjustCopyPricesForQtyChange(
          existing,
          nextQty,
          nextFoil,
          itemUnitPaid
        );

        vault.collection[cid] = {
          card: item.card,
          quantity: nextQty,
          foilQuantity: nextFoil,
          purchasePriceUsd: computeAvgPurchasePrice(nextCopyPrices),
          copyPrices: nextCopyPrices,
          notes: existing?.notes || '',
          addedAt: existing?.addedAt || now,
          updatedAt: now,
        };
        addedCount += addQty + addFoil;
      }
      saveVault(vault);
      return res.json({
        ok: true,
        addedCount,
        perCardCost: evenPerCardCost,
        collection: vault.collection,
      });
    }

    // Text-based bulk import (e.g. "1 Sol Ring (CMM) 410 *F*" or "4 Lightning Bolt")
    if (typeof lines !== 'string' || !lines.trim()) {
      return res.status(400).json({ error: 'No lines or items provided' });
    }

    const parsedRequests = [];
    const rawLines = lines.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    for (const line of rawLines) {
      if (line.startsWith('//') || line.startsWith('#')) continue;
      // Match: optional qty, card name, optional (SET) optional collectorNum, optional *F*
      // Also supports bottom-of-card collector codes like "EOE M 0255" or "3 UNF L 0236 *F*"
      const isFoil = /\*F\*|\(foil\)|\[foil\]/i.test(line);
      const cleaned = line.replace(/\*F\*|\(foil\)|\[foil\]/gi, '').trim();

      let qty = 1;
      let rest = cleaned;
      const qtyPrefix = cleaned.match(/^(\d+)x?\s+(.+)$/i);
      if (qtyPrefix) {
        qty = Math.max(1, parseInt(qtyPrefix[1], 10) || 1);
        rest = qtyPrefix[2].trim();
      }

      const codeParsed = parseCollectorCode(rest);
      if (codeParsed) {
        parsedRequests.push({
          qty,
          name: rest,
          setCode: codeParsed.set,
          collectorNumber: codeParsed.collectorNumber,
          isFoil,
          original: line,
        });
        continue;
      }

      const match = cleaned.match(/^(\d+)x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9\-★]+))?)?$/i);

      let name = cleaned;
      let setCode = null;
      let collectorNumber = null;

      if (match) {
        qty = Math.max(1, parseInt(match[1], 10) || 1);
        name = match[2].trim();
        setCode = match[3] ? match[3].toLowerCase() : null;
        collectorNumber = match[4] ? match[4].replace(/^0+(\d)/, '$1').trim() : null;
      }

      parsedRequests.push({ qty, name, setCode, collectorNumber, isFoil, original: line });
    }

    const identifiers = parsedRequests.map((r) => {
      if (r.setCode && r.collectorNumber) {
        return { set: r.setCode, collector_number: r.collectorNumber };
      }
      if (r.setCode) {
        return { name: r.name, set: r.setCode };
      }
      return { name: r.name };
    });

    const foundMap = new Map();
    const notFoundLines = [];

    for (let i = 0; i < identifiers.length; i += 75) {
      const chunk = identifiers.slice(i, i + 75);
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          foundMap.set(`${norm.setCode.toLowerCase()}:${norm.collectorNumber}`, norm);
          foundMap.set(`${norm.name.toLowerCase()}:${norm.setCode.toLowerCase()}`, norm);
          foundMap.set(norm.name.toLowerCase(), norm);
          if (norm.name.includes(' // ')) {
            foundMap.set(norm.name.split(' // ')[0].toLowerCase(), norm);
          }
        }
      }
      if (i + 75 < identifiers.length) await delay(100);
    }

    let addedCount = 0;
    for (const reqItem of parsedRequests) {
      let card = null;
      if (reqItem.setCode && reqItem.collectorNumber) {
        card = foundMap.get(`${reqItem.setCode}:${reqItem.collectorNumber}`);
      }
      if (!card && reqItem.setCode) {
        card = foundMap.get(`${reqItem.name.toLowerCase()}:${reqItem.setCode}`);
      }
      if (!card) {
        card = foundMap.get(reqItem.name.toLowerCase());
      }
      if (!card) {
        notFoundLines.push(reqItem.original);
        continue;
      }

      const existing = vault.collection[card.id];
      vault.collection[card.id] = {
        card,
        quantity: (existing?.quantity || 0) + (reqItem.isFoil ? 0 : reqItem.qty),
        foilQuantity: (existing?.foilQuantity || 0) + (reqItem.isFoil ? reqItem.qty : 0),
        notes: existing?.notes || '',
        addedAt: existing?.addedAt || now,
        updatedAt: now,
      };
      addedCount += reqItem.qty;
    }

    saveVault(vault);
    res.json({ ok: true, addedCount, notFound: notFoundLines, collection: vault.collection });
  } catch (err) {
    console.error('Bulk add error:', err);
    res.status(500).json({ error: err.message });
  }
});

// DECKS
app.post('/api/vault/decks', (req, res) => {
  const {
    name,
    kind,
    ownerName,
    derivedFromDeckId,
    derivedFromDeckName,
    preconDeconstruct,
    description,
    sourceUrl,
    archidektId,
    coverArt,
    cards,
    tokens,
  } = req.body;
  const now = new Date().toISOString();
  const normalizedKind =
    kind === 'whatif' || kind === 'sandbox' || kind === 'friend' ? kind : 'collection';
  const trimmedOwner = typeof ownerName === 'string' ? ownerName.trim() : '';
  const deck = {
    id: crypto.randomUUID(),
    name: (name || 'Untitled Commander Deck').trim(),
    kind: normalizedKind,
    ownerName: trimmedOwner || undefined,
    derivedFromDeckId: derivedFromDeckId || undefined,
    derivedFromDeckName: derivedFromDeckName || undefined,
    preconDeconstruct: preconDeconstruct || undefined,
    description: description || '',
    sourceUrl: sourceUrl || undefined,
    archidektId: archidektId || undefined,
    coverArt: coverArt || undefined,
    cards: Array.isArray(cards) ? cards : [],
    tokens: Array.isArray(tokens) ? tokens : undefined,
    createdAt: now,
    updatedAt: now,
  };
  vault.decks.unshift(deck);
  saveVault(vault);
  res.json({ ok: true, deck, decks: vault.decks });
});

app.put('/api/vault/decks/:deckId', (req, res) => {
  const { deckId } = req.params;
  const idx = vault.decks.findIndex((d) => d.id === deckId);
  if (idx === -1) return res.status(404).json({ error: 'Deck not found' });

  const existing = vault.decks[idx];
  const updated = {
    ...existing,
    ...req.body,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
  };
  if (req.body.derivedFromDeckId === '' || req.body.derivedFromDeckId === null) {
    delete updated.derivedFromDeckId;
  }
  if (req.body.derivedFromDeckName === '' || req.body.derivedFromDeckName === null) {
    delete updated.derivedFromDeckName;
  }
  if (req.body.ownerName === '' || req.body.ownerName === null) {
    delete updated.ownerName;
  }
  if (req.body.gauntletReport === null) {
    delete updated.gauntletReport;
  }
  vault.decks[idx] = updated;
  saveVault(vault);
  res.json({ ok: true, deck: updated });
});

app.delete('/api/vault/decks/:deckId', (req, res) => {
  const { deckId } = req.params;
  vault.decks = vault.decks.filter((d) => d.id !== deckId);
  saveVault(vault);
  res.json({ ok: true, decks: vault.decks });
});

app.post('/api/vault/decks/:deckId/give-away', (req, res) => {
  try {
    const { deckId } = req.params;
    const deductFromCollection = req.body?.deductFromCollection !== false;
    const idx = vault.decks.findIndex((d) => d.id === deckId);
    if (idx === -1) return res.status(404).json({ error: 'Deck not found' });

    const deck = vault.decks[idx];
    const now = new Date().toISOString();
    let deductedCount = 0;

    if (deductFromCollection && Array.isArray(deck.cards)) {
      const deductFromEntry = (cardId, needCount, preferFoil) => {
        const existing = vault.collection[cardId];
        if (!existing || needCount <= 0) return 0;

        const prevNorm = Math.max(0, Number(existing.quantity) || 0);
        const prevFoil = Math.max(0, Number(existing.foilQuantity) || 0);
        if (prevNorm + prevFoil <= 0) return 0;

        let takeNorm = 0;
        let takeFoil = 0;
        if (preferFoil) {
          takeFoil = Math.min(prevFoil, needCount);
          const rem = needCount - takeFoil;
          if (rem > 0) takeNorm = Math.min(prevNorm, rem);
        } else {
          takeNorm = Math.min(prevNorm, needCount);
          const rem = needCount - takeNorm;
          if (rem > 0) takeFoil = Math.min(prevFoil, rem);
        }

        const taken = takeNorm + takeFoil;
        if (taken <= 0) return 0;

        const prevPrices = getExistingCopyPrices(existing);
        const normPrices = prevPrices.slice(0, prevNorm);
        const foilPrices = prevPrices.slice(prevNorm, prevNorm + prevFoil);
        const nextNormPrices = normPrices.slice(0, Math.max(0, prevNorm - takeNorm));
        const nextFoilPrices = foilPrices.slice(0, Math.max(0, prevFoil - takeFoil));
        const nextNorm = prevNorm - takeNorm;
        const nextFoil = prevFoil - takeFoil;

        if (nextNorm + nextFoil <= 0) {
          delete vault.collection[cardId];
        } else {
          const nextCopyPrices = [...nextNormPrices, ...nextFoilPrices];
          vault.collection[cardId] = {
            ...existing,
            quantity: nextNorm,
            foilQuantity: nextFoil,
            copyPrices: nextCopyPrices,
            purchasePriceUsd: computeAvgPurchasePrice(nextCopyPrices),
            updatedAt: now,
          };
        }
        return taken;
      };

      for (const entry of deck.cards) {
        if (entry.isMaybeboard || !entry.card) continue;
        let remaining = Math.max(0, Math.floor(Number(entry.quantity) || 0));
        if (remaining <= 0) continue;
        const preferFoil = Boolean(entry.isFoil);

        // 1. Exact printing match first
        if (entry.card.id && vault.collection[entry.card.id]) {
          const taken = deductFromEntry(entry.card.id, remaining, preferFoil);
          remaining -= taken;
          deductedCount += taken;
        }

        // 2. Fallback to same oracleId or card name if deck used a different printing
        if (remaining > 0) {
          const oracleId = entry.card.oracleId || '';
          const nameLow = (entry.card.name || '').trim().toLowerCase();
          const frontLow = nameLow.split(' // ')[0].trim();
          const candidates = Object.keys(vault.collection).filter((cid) => {
            const col = vault.collection[cid];
            if (!col?.card) return false;
            if (oracleId && col.card.oracleId === oracleId) return true;
            const cName = (col.card.name || '').trim().toLowerCase();
            return cName === nameLow || cName.split(' // ')[0].trim() === frontLow;
          });
          for (const cid of candidates) {
            if (remaining <= 0) break;
            const taken = deductFromEntry(cid, remaining, preferFoil);
            remaining -= taken;
            deductedCount += taken;
          }
        }
      }
    }

    vault.decks.splice(idx, 1);
    saveVault(vault);
    res.json({
      ok: true,
      deckName: deck.name,
      deductedCount,
      vault,
    });
  } catch (err) {
    console.error('Give away deck error:', err);
    res.status(500).json({ error: err.message || 'Could not give away deck' });
  }
});

// WANT LIST
app.post('/api/vault/wantlist', (req, res) => {
  const { card, quantity = 1, preferFoil = false, anyPrinting = false, priority = 'medium', targetDeckId, targetDeckName, notes = '' } = req.body;
  if (!card?.id) return res.status(400).json({ error: 'Card is required' });

  const existingIdx = vault.wantList.findIndex(
    (w) => w.card.id === card.id && Boolean(w.preferFoil) === Boolean(preferFoil)
  );
  const now = new Date().toISOString();

  if (existingIdx !== -1) {
    vault.wantList[existingIdx] = {
      ...vault.wantList[existingIdx],
      quantity: vault.wantList[existingIdx].quantity + Math.max(1, Number(quantity) || 1),
      priority: priority || vault.wantList[existingIdx].priority,
      targetDeckId: targetDeckId ?? vault.wantList[existingIdx].targetDeckId,
      targetDeckName: targetDeckName ?? vault.wantList[existingIdx].targetDeckName,
      notes: notes || vault.wantList[existingIdx].notes,
    };
  } else {
    vault.wantList.unshift({
      id: crypto.randomUUID(),
      card,
      quantity: Math.max(1, Number(quantity) || 1),
      preferFoil: Boolean(preferFoil),
      anyPrinting: Boolean(anyPrinting),
      priority,
      targetDeckId,
      targetDeckName,
      notes,
      addedAt: now,
    });
  }
  saveVault(vault);
  res.json({ ok: true, wantList: vault.wantList });
});

app.post('/api/vault/wantlist/bulk', (req, res) => {
  const { items } = req.body;
  if (!Array.isArray(items)) return res.status(400).json({ error: 'Items array required' });

  const now = new Date().toISOString();
  let added = 0;

  for (const item of items) {
    if (!item?.card?.id) continue;
    const existingIdx = vault.wantList.findIndex(
      (w) => w.card.oracleId === item.card.oracleId && (w.targetDeckId || '') === (item.targetDeckId || '')
    );
    if (existingIdx === -1) {
      vault.wantList.unshift({
        id: crypto.randomUUID(),
        card: item.card,
        quantity: Math.max(1, Number(item.quantity) || 1),
        preferFoil: Boolean(item.preferFoil),
        anyPrinting: item.anyPrinting !== undefined ? Boolean(item.anyPrinting) : true,
        priority: item.priority || 'medium',
        targetDeckId: item.targetDeckId,
        targetDeckName: item.targetDeckName,
        notes: item.notes || '',
        addedAt: now,
      });
      added++;
    }
  }

  saveVault(vault);
  res.json({ ok: true, added, wantList: vault.wantList });
});

app.put('/api/vault/wantlist/:itemId', (req, res) => {
  const { itemId } = req.params;
  const idx = vault.wantList.findIndex((w) => w.id === itemId);
  if (idx === -1) return res.status(404).json({ error: 'Want list item not found' });

  const next = {
    ...vault.wantList[idx],
    ...req.body,
    id: vault.wantList[idx].id,
  };
  if (next.targetDeckId === '' || next.targetDeckId === null) {
    delete next.targetDeckId;
    delete next.targetDeckName;
  }
  vault.wantList[idx] = next;
  saveVault(vault);
  res.json({ ok: true, wantList: vault.wantList });
});

app.delete('/api/vault/wantlist/:itemId', (req, res) => {
  const { itemId } = req.params;
  vault.wantList = vault.wantList.filter((w) => w.id !== itemId);
  saveVault(vault);
  res.json({ ok: true, wantList: vault.wantList });
});

app.post('/api/vault/wantlist/:itemId/acquire', (req, res) => {
  const { itemId } = req.params;
  const { purchasePriceUsd, card: cardOverride } = req.body || {};
  const idx = vault.wantList.findIndex((w) => w.id === itemId);
  if (idx === -1) return res.status(404).json({ error: 'Want list item not found' });

  const item = vault.wantList[idx];
  const resolvedCard = cardOverride && cardOverride.id ? cardOverride : item.card;
  const now = new Date().toISOString();
  const existing = vault.collection[resolvedCard.id];
  const nextQty = (existing?.quantity || 0) + (item.preferFoil ? 0 : item.quantity);
  const nextFoil = (existing?.foilQuantity || 0) + (item.preferFoil ? item.quantity : 0);
  const addedPaid = sanitizePriceVal(purchasePriceUsd);
  const nextCopyPrices = adjustCopyPricesForQtyChange(existing, nextQty, nextFoil, addedPaid);
  vault.collection[resolvedCard.id] = {
    card: resolvedCard,
    quantity: nextQty,
    foilQuantity: nextFoil,
    purchasePriceUsd: computeAvgPurchasePrice(nextCopyPrices),
    copyPrices: nextCopyPrices,
    notes: existing?.notes || item.notes || '',
    addedAt: existing?.addedAt || now,
    updatedAt: now,
  };
  vault.wantList.splice(idx, 1);
  saveVault(vault);
  res.json({ ok: true, collection: vault.collection, wantList: vault.wantList });
});

// BACKUP EXPORT / IMPORT
app.get('/api/vault/backup/export', (_req, res) => {
  res.setHeader('Content-Disposition', 'attachment; filename="mtg-arena-vault-backup.json"');
  res.json(vault);
});

app.post('/api/vault/backup/import', (req, res) => {
  const incoming = req.body;
  if (!incoming || typeof incoming !== 'object') {
    return res.status(400).json({ error: 'Invalid backup payload' });
  }
  vault = {
    version: 1,
    collection: incoming.collection || {},
    decks: Array.isArray(incoming.decks) ? incoming.decks : [],
    wantList: Array.isArray(incoming.wantList) ? incoming.wantList : [],
  };
  saveVault(vault);
  res.json({ ok: true, vault });
});

// ========================
// SCRYFALL PROXY ENDPOINTS
// ========================

app.get('/api/scryfall/search', async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim();
    if (!q) return res.json({ data: [], totalCards: 0, hasMore: false });

    const page = Math.max(1, parseInt(req.query.page?.toString() || '1', 10));
    const unique = req.query.unique?.toString() || 'cards';
    const order = req.query.order?.toString() || 'edhrec';
    const dir = req.query.dir?.toString() || 'auto';

    // Smart bottom-of-card collector code lookup (e.g. "EOE M 0255", "M 0255 EOE", "UNF L 0236")
    if (page === 1) {
      const codeParsed = parseCollectorCode(q);
      if (codeParsed) {
        const directCard = await lookupByCollectorCode(codeParsed);
        if (directCard) {
          return res.json({
            data: [directCard],
            totalCards: 1,
            hasMore: false,
          });
        }
      }
    }

    const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=${encodeURIComponent(unique)}&order=${encodeURIComponent(order)}&dir=${encodeURIComponent(dir)}&page=${page}`;
    const raw = await fetchScryfallJson(url);

    if (raw.notFound) {
      return res.json({ data: [], totalCards: 0, hasMore: false });
    }

    const cards = (raw.data || []).map(normalizeScryfallCard).filter(Boolean);
    res.json({
      data: cards,
      totalCards: raw.total_cards || cards.length,
      hasMore: Boolean(raw.has_more),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/scryfall/autocomplete', async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim();
    if (q.length < 2) return res.json({ data: [] });
    const url = `https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(q)}`;
    const raw = await fetchScryfallJson(url);
    res.json({ data: raw.data || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/scryfall/prints/:oracleId', async (req, res) => {
  try {
    const { oracleId } = req.params;
    const cacheKey = `prints:${oracleId}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const allCards = [];
    let nextUrl = `https://api.scryfall.com/cards/search?order=released&q=${encodeURIComponent(`oracleid:${oracleId}`)}&unique=prints`;
    let pageCount = 0;

    while (nextUrl && pageCount < 7) {
      const raw = await fetchScryfallJson(nextUrl);
      if (raw.notFound) break;
      for (const c of raw.data || []) {
        const norm = normalizeScryfallCard(c);
        if (norm) allCards.push(norm);
      }
      nextUrl = raw.has_more ? raw.next_page : null;
      pageCount++;
      if (nextUrl) await delay(65);
    }

    const payload = { data: allCards, totalPrints: allCards.length };
    setCache(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Detailed live stats for a single card (Scryfall EDHREC rank, all format legalities, keywords, rulings, multi-market prices + Archidekt salt/bracket/combo meta)
app.get('/api/scryfall/card-stats/:cardId', async (req, res) => {
  try {
    const cardId = String(req.params.cardId || '').trim();
    if (!cardId) {
      return res.status(400).json({ error: 'Missing cardId' });
    }
    const cacheKey = `card-stats:${cardId}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const parseNum = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const now = Date.now();
    const archCached = archidektMetaCache[cardId];
    const needsArch = !archCached || now - (archCached.fetchedAt || 0) > ARCHIDEKT_META_TTL_MS;

    const [rawCard] = await Promise.all([
      fetchScryfallJson(`https://api.scryfall.com/cards/${encodeURIComponent(cardId)}`).catch(() => null),
      needsArch ? fetchArchidektMetaForUids([cardId]).catch(() => {}) : Promise.resolve(),
    ]);

    const archEntry = archidektMetaCache[cardId] || null;
    const archidektMeta = archEntry
      ? {
          salt: Number.isFinite(Number(archEntry.salt)) ? Number(archEntry.salt) : 0,
          gameChanger: Boolean(archEntry.gameChanger),
          extraTurns: Boolean(archEntry.extraTurns),
          tutor: Boolean(archEntry.tutor),
          massLandDenial: Boolean(archEntry.massLandDenial),
          twoCardComboIds: Array.isArray(archEntry.twoCardComboIds) ? archEntry.twoCardComboIds : [],
        }
      : null;

    let rulings = [];
    if (rawCard && !rawCard.notFound && rawCard.rulings_uri) {
      try {
        const rulingsRaw = await fetchScryfallJson(rawCard.rulings_uri);
        if (Array.isArray(rulingsRaw?.data)) {
          rulings = rulingsRaw.data
            .map((r) => ({
              source: String(r.source || 'wotc'),
              publishedAt: String(r.published_at || ''),
              comment: String(r.comment || ''),
            }))
            .filter((r) => r.comment.length > 0)
            .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
            .slice(0, 30);
        }
      } catch {
        // non-fatal if rulings request fails
      }
    }

    const validRaw = rawCard && !rawCard.notFound ? rawCard : null;
    const rawName = validRaw?.name || '';
    const resolvedLegalities =
      validRaw && validRaw.legalities && typeof validRaw.legalities === 'object'
        ? {
            ...validRaw.legalities,
            commander: applyCommanderLegalityOverride(rawName, validRaw.legalities.commander),
          }
        : {};
    const resolvedGameChanger = applyGameChangerOverride(
      rawName,
      Boolean(validRaw?.game_changer || archidektMeta?.gameChanger)
    );
    const resolvedArchidektMeta = archidektMeta
      ? {
          ...archidektMeta,
          gameChanger: applyGameChangerOverride(rawName, archidektMeta.gameChanger),
        }
      : null;

    const payload = {
      ok: true,
      cardId,
      edhrecRank: validRaw && typeof validRaw.edhrec_rank === 'number' ? validRaw.edhrec_rank : null,
      pennyRank: validRaw && typeof validRaw.penny_rank === 'number' ? validRaw.penny_rank : null,
      legalities: resolvedLegalities,
      keywords: validRaw && Array.isArray(validRaw.keywords) ? validRaw.keywords : [],
      producedMana: validRaw && Array.isArray(validRaw.produced_mana) ? validRaw.produced_mana : [],
      reserved: Boolean(validRaw?.reserved),
      gameChanger: resolvedGameChanger,
      reprint: Boolean(validRaw?.reprint),
      storySpotlight: Boolean(validRaw?.story_spotlight),
      games: validRaw && Array.isArray(validRaw.games) ? validRaw.games : [],
      defense: validRaw?.defense ?? validRaw?.card_faces?.[0]?.defense ?? null,
      prices: {
        usd: parseNum(validRaw?.prices?.usd),
        usdFoil: parseNum(validRaw?.prices?.usd_foil),
        usdEtched: parseNum(validRaw?.prices?.usd_etched),
        eur: parseNum(validRaw?.prices?.eur),
        eurFoil: parseNum(validRaw?.prices?.eur_foil),
        tix: parseNum(validRaw?.prices?.tix),
        ck: archEntry?.priceCk ?? null,
        ckFoil: archEntry?.priceCkFoil ?? null,
        tcg: archEntry?.priceTcg ?? null,
        tcgFoil: archEntry?.priceTcgFoil ?? null,
      },
      archidektMeta: resolvedArchidektMeta,
      rulings,
      links: {
        scryfall: validRaw?.scryfall_uri || null,
        edhrec: validRaw?.related_uris?.edhrec || null,
        gatherer: validRaw?.related_uris?.gatherer || null,
        tcgplayer: validRaw?.purchase_uris?.tcgplayer || null,
        cardkingdom: validRaw?.purchase_uris?.cardkingdom || null,
      },
    };

    setCache(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    console.error('Card stats error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Scan all cards in a deck to discover every token / emblem / helper card they can create
app.post('/api/scryfall/deck-tokens', async (req, res) => {
  try {
    const inputCards = Array.isArray(req.body?.cards) ? req.body.cards : [];
    if (inputCards.length === 0) {
      return res.json({ ok: true, tokens: [], scannedCards: 0 });
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const uniqueInputs = [];
    const seenKeys = new Set();
    for (const c of inputCards) {
      const id = typeof c?.id === 'string' && UUID_RE.test(c.id) ? c.id : '';
      const name = typeof c?.name === 'string' ? c.name.trim() : '';
      if (!id && !name) continue;
      const key = id || name.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      uniqueInputs.push({ id, name, key });
    }

    // 1. Check cache for each card's token part IDs, fetch uncached cards in batches of 75
    const uncached = [];
    const cardTokenParts = new Map(); // cardKey -> { sourceName, tokenIds: string[] }
    for (const item of uniqueInputs) {
      const cached = getCache(`card_tokens:${item.key}`);
      if (cached) {
        cardTokenParts.set(item.key, cached);
      } else {
        uncached.push(item);
      }
    }

    for (let i = 0; i < uncached.length; i += 75) {
      const chunk = uncached.slice(i, i + 75);
      const identifiers = chunk.map((c) => (c.id ? { id: c.id } : { name: c.name }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'MTGArenaVault/1.0',
          Accept: 'application/json',
        },
        body: JSON.stringify({ identifiers }),
      });

      if (sfRes.ok) {
        const sfData = await sfRes.json();
        const foundById = new Map();
        const foundByName = new Map();
        for (const raw of sfData.data || []) {
          foundById.set(raw.id, raw);
          foundByName.set((raw.name || '').toLowerCase(), raw);
        }
        for (const item of chunk) {
          const raw = (item.id && foundById.get(item.id)) || foundByName.get(item.name.toLowerCase());
          const tokenIds = [];
          if (raw && Array.isArray(raw.all_parts)) {
            for (const part of raw.all_parts) {
              if (part?.component === 'token' && part?.id && part.id !== raw.id) {
                tokenIds.push(part.id);
              }
            }
          }
          const entry = {
            sourceName: raw?.name || item.name,
            tokenIds,
          };
          setCache(`card_tokens:${item.key}`, entry);
          cardTokenParts.set(item.key, entry);
        }
      }
      if (i + 75 < uncached.length) await delay(75);
    }

    // 2. Collect all unique token IDs -> list of creator card names
    const tokenCreatorsById = new Map(); // tokenId -> Set<string>
    for (const { sourceName, tokenIds } of cardTokenParts.values()) {
      for (const tid of tokenIds) {
        if (!tokenCreatorsById.has(tid)) tokenCreatorsById.set(tid, new Set());
        tokenCreatorsById.get(tid).add(sourceName);
      }
    }

    const allTokenIds = [...tokenCreatorsById.keys()];
    if (allTokenIds.length === 0) {
      return res.json({ ok: true, tokens: [], scannedCards: uniqueInputs.length });
    }

    // 3. Batch-fetch full Scryfall token card data (cached per token ID)
    const tokenCardById = new Map();
    const uncachedTokenIds = [];
    for (const tid of allTokenIds) {
      const cachedTok = getCache(`token_card:${tid}`);
      if (cachedTok) {
        tokenCardById.set(tid, cachedTok);
      } else {
        uncachedTokenIds.push(tid);
      }
    }

    for (let i = 0; i < uncachedTokenIds.length; i += 75) {
      const chunk = uncachedTokenIds.slice(i, i + 75);
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'MTGArenaVault/1.0',
          Accept: 'application/json',
        },
        body: JSON.stringify({ identifiers: chunk.map((id) => ({ id })) }),
      });

      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const raw of sfData.data || []) {
          const norm = normalizeScryfallCard(raw);
          if (norm) {
            setCache(`token_card:${raw.id}`, norm);
            tokenCardById.set(raw.id, norm);
          }
        }
      }
      if (i + 75 < uncachedTokenIds.length) await delay(75);
    }

    // 4. Deduplicate tokens by oracleId (so multiple Treasure/Elf producers merge cleanly)
    const mergedByOracle = new Map(); // dedupeKey -> { card, createdBy: Set<string> }
    for (const [tid, creators] of tokenCreatorsById.entries()) {
      const card = tokenCardById.get(tid);
      if (!card) continue;
      const dedupeKey =
        card.oracleId && card.oracleId !== card.id
          ? card.oracleId
          : `${card.name}|${card.typeLine}|${card.power || ''}/${card.toughness || ''}|${(card.colors || []).join('')}`;
      if (!mergedByOracle.has(dedupeKey)) {
        mergedByOracle.set(dedupeKey, { card, createdBy: new Set() });
      }
      const bucket = mergedByOracle.get(dedupeKey);
      for (const name of creators) bucket.createdBy.add(name);
    }

    const tokens = [...mergedByOracle.values()]
      .map(({ card, createdBy }) => ({
        card,
        createdBy: [...createdBy].sort((a, b) => a.localeCompare(b)),
      }))
      .sort((a, b) => {
        if (b.createdBy.length !== a.createdBy.length) {
          return b.createdBy.length - a.createdBy.length;
        }
        return a.card.name.localeCompare(b.card.name);
      });

    res.json({ ok: true, tokens, scannedCards: uniqueInputs.length });
  } catch (err) {
    console.error('[Deck Tokens] Scan error:', err);
    res.status(500).json({ error: err.message || 'Failed to scan deck tokens' });
  }
});

// Cached catalog of valid Scryfall set codes + printed sizes for OCR footer disambiguation
let validSetCodesCache = { codes: null, meta: null, fetchedAt: 0 };
const VALID_SETS_TTL_MS = 6 * 60 * 60 * 1000;
const OCR_FOOTER_STOPWORDS = new Set([
  'THE', 'AND', 'FOR', 'ART', 'LLC', 'INC', 'USA', 'ALL', 'NOT', 'ILL',
  'TM', 'WOTC', 'EN', 'JP', 'DE', 'FR', 'IT', 'ES', 'PT', 'RU', 'KO',
]);

async function getValidSetCatalog() {
  if (validSetCodesCache.codes && validSetCodesCache.meta && Date.now() - validSetCodesCache.fetchedAt < VALID_SETS_TTL_MS) {
    return { codes: validSetCodesCache.codes, meta: validSetCodesCache.meta };
  }
  try {
    const raw = await fetchScryfallJson('https://api.scryfall.com/sets');
    const codes = new Set();
    const meta = new Map();
    for (const s of raw.data || []) {
      if (s?.code && s.card_count > 0) {
        const lc = String(s.code).toLowerCase();
        codes.add(lc);
        meta.set(lc, {
          printedSize: typeof s.printed_size === 'number' ? s.printed_size : null,
          cardCount: typeof s.card_count === 'number' ? s.card_count : null,
          releasedAt: s.released_at || '',
        });
      }
    }
    if (codes.size > 50) {
      validSetCodesCache = { codes, meta, fetchedAt: Date.now() };
      return { codes, meta };
    }
  } catch {
    // fallback
  }
  return {
    codes: validSetCodesCache.codes || new Set(),
    meta: validSetCodesCache.meta || new Map(),
  };
}

function setCodeDistance(a, b) {
  const s1 = a.toLowerCase();
  const s2 = b.toLowerCase();
  if (s1 === s2) return 0;
  if (Math.abs(s1.length - s2.length) > 1) return 99;
  const maxLen = Math.max(s1.length, s2.length);
  let diffs = Math.abs(s1.length - s2.length);
  const minLen = Math.min(s1.length, s2.length);
  for (let i = 0; i < minLen; i++) {
    if (s1[i] !== s2[i]) diffs++;
  }
  return diffs <= maxLen ? diffs : 99;
}

const BASIC_LAND_NAMES = [
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
  'Wastes',
  'Snow-Covered Plains',
  'Snow-Covered Island',
  'Snow-Covered Swamp',
  'Snow-Covered Mountain',
  'Snow-Covered Forest',
];

function matchBasicLandTitle(cleanedTitle) {
  if (!cleanedTitle) return null;
  const low = cleanedTitle.toLowerCase().replace(/[^a-z\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!low) return null;
  for (const name of BASIC_LAND_NAMES) {
    if (low === name.toLowerCase()) return name;
  }
  // Handle trailing short OCR speckle noise after a basic land title (e.g. "Forest i", "Forest Bo", "Forest Lo")
  const words = low.split(' ').filter(Boolean);
  if (words.length >= 1) {
    const firstWord = words[0];
    const remainingLongWords = words.slice(1).filter((w) => w.length >= 4);
    if (remainingLongWords.length === 0) {
      for (const name of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']) {
        if (firstWord === name.toLowerCase()) return name;
      }
    }
  }
  // Tolerate 1-2 OCR character glitches on short basic land names (e.g. "F0rest", "Plalns", "lsland")
  const ocrNorm = (words[0] || cleanedTitle)
    .replace(/0/g, 'o')
    .replace(/[1|!]/g, 'i')
    .replace(/5/g, 's')
    .toLowerCase()
    .replace(/[^a-z\s-]/g, '')
    .trim();
  for (const name of BASIC_LAND_NAMES) {
    const target = name.toLowerCase();
    if (ocrNorm === target) return name;
    if (Math.abs(ocrNorm.length - target.length) <= 1 && target.length >= 5) {
      let diffs = 0;
      const minLen = Math.min(ocrNorm.length, target.length);
      for (let i = 0; i < minLen; i++) {
        if (ocrNorm[i] !== target[i]) diffs++;
      }
      diffs += Math.abs(ocrNorm.length - target.length);
      if (diffs <= 1 && words.slice(1).filter((w) => w.length >= 4).length === 0) return name;
    }
  }
  return null;
}

function fixOcrDigits(tok) {
  return tok
    .replace(/[OoQq]/g, '0')
    .replace(/[Il|!]/g, '1')
    .replace(/[Ss]/g, '5')
    .replace(/[Bb]/g, '8')
    .replace(/[Zz]/g, '2');
}

function extractFooterSignals(bottomText, validSets, validSetsMeta = new Map()) {
  const result = {
    setCode: null,
    rawSetCandidate: null,
    collectorNumber: null,
    collectorNumberRaw: null,
    collectorTotal: null,
    year: null,
    artist: null,
  };
  if (!bottomText || typeof bottomText !== 'string') return result;

  // 1. Copyright year (1993-2029) — on 1995-2013 cards ("TM & © 1993-2001 Wizards"), take the LAST year (2001)!
  const yearMatches = [...bottomText.matchAll(/\b(199[3-9]|20[0-2]\d)\b/g)].map((m) => m[1]);
  if (yearMatches.length > 0) result.year = yearMatches[yearMatches.length - 1];

  // 2. Clean text into tokens
  const flat = bottomText.replace(/[\[\]\(\)•·|,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const tokens = flat.split(' ').filter(Boolean);

  // 3. Look for set code explicitly paired with language (e.g. "BLB • EN", "AKH + EN", "AnH - En")
  const langPairMatch = bottomText.match(/\b([A-Za-z0-9]{2,5})\s*[•·\-–—.+*~°:=»«,\s]+\s*(?:EN|JP|JA|DE|FR|IT|ES|PT)\b/i);
  if (langPairMatch) {
    const cand = langPairMatch[1].toLowerCase();
    result.rawSetCandidate = cand;
    if (validSets.size === 0 || validSets.has(cand)) {
      result.setCode = cand;
    }
  }

  // 4. Scan tokens for collector number (exact digits or fraction like 267/269 or OCR-noisy 4-digit code like O278)
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (result.year && tok === result.year) continue;

    // Fraction form: 267/269 or 0278/0281 (gives BOTH collectorNumber AND set printed_size!)
    const fracMatch = tok.match(/^#?([0-9OoIl]{1,4})\/([0-9OoIl]{1,4})$/);
    if (fracMatch && !result.collectorNumber) {
      const fixedNum = fixOcrDigits(fracMatch[1]);
      const fixedTot = fixOcrDigits(fracMatch[2]);
      if (/^\d+$/.test(fixedNum)) {
        result.collectorNumberRaw = fixedNum;
        result.collectorNumber = String(parseInt(fixedNum, 10));
        if (/^\d+$/.test(fixedTot)) {
          const totVal = parseInt(fixedTot, 10);
          if (totVal >= 10 && totVal <= 999) result.collectorTotal = totVal;
        }
        continue;
      }
    }

    // Standard collector number: 0278, 278, 0278a, #278 (not a 4-digit year 1993-2029)
    const cnMatch = tok.match(/^#?(0*(\d{1,4})([a-z★†])?)$/i);
    if (cnMatch && !result.collectorNumber) {
      const numVal = parseInt(cnMatch[2], 10);
      if (numVal > 0 && !(numVal >= 1993 && numVal <= 2029)) {
        result.collectorNumberRaw = cnMatch[1].toLowerCase();
        result.collectorNumber = `${numVal}${cnMatch[3] ? cnMatch[3].toLowerCase() : ''}`;
        continue;
      }
    }

    // OCR-noisy collector number adjacent to a rarity letter (e.g. "L O278" or "027B L")
    if (!result.collectorNumber && /^[0-9OoIlSsBb]{3,4}$/.test(tok) && /\d/.test(tok)) {
      const prevUp = (tokens[i - 1] || '').toUpperCase();
      const nextUp = (tokens[i + 1] || '').toUpperCase();
      if (RARITY_LETTERS.has(prevUp) || RARITY_LETTERS.has(nextUp)) {
        const fixed = fixOcrDigits(tok);
        const numVal = parseInt(fixed, 10);
        if (Number.isFinite(numVal) && numVal > 0 && !(numVal >= 1993 && numVal <= 2029)) {
          result.collectorNumberRaw = fixed;
          result.collectorNumber = String(numVal);
          continue;
        }
      }
    }
  }

  // 5. If exact set code not yet found, check all 3-5 char tokens against valid Scryfall set codes
  if (!result.setCode && validSets.size > 0) {
    for (const tok of tokens) {
      const up = tok.toUpperCase();
      if (OCR_FOOTER_STOPWORDS.has(up) || RARITY_LETTERS.has(up)) continue;
      if (/^[A-Z0-9]{3,5}$/.test(up) && /[A-Z]/.test(up)) {
        const low = up.toLowerCase();
        if (validSets.has(low)) {
          result.setCode = low;
          break;
        }
      }
    }
  }

  // 5b. Smart Disambiguation: if we have a fraction total (e.g. 267/269 -> printedSize=269) AND a fuzzy OCR set code
  // (like "AKM", "AnH", "AxH", "Ans" next to EN), find the Scryfall set whose printed_size matches 269 & closest code!
  if (!result.setCode && result.collectorTotal && validSetsMeta.size > 0) {
    let bestCode = null;
    let bestScore = -1;
    const rawCand = (result.rawSetCandidate || '').toLowerCase();
    for (const [code, info] of validSetsMeta.entries()) {
      const sizeExact = info.printedSize === result.collectorTotal || info.cardCount === result.collectorTotal;
      const sizeClose =
        !sizeExact &&
        ((info.printedSize && Math.abs(info.printedSize - result.collectorTotal) <= 2) ||
          (info.cardCount && Math.abs(info.cardCount - result.collectorTotal) <= 2));
      if (!sizeExact && !sizeClose) continue;

      let score = sizeExact ? 100 : 50;
      if (rawCand) {
        const d = setCodeDistance(rawCand, code);
        if (d === 0) score += 80;
        else if (d === 1) score += 60;
        else if (d === 2 && rawCand[0] === code[0]) score += 35;
        else if (rawCand[0] === code[0]) score += 15;
      }
      if (score > bestScore) {
        bestScore = score;
        bestCode = code;
      }
    }
    if (bestCode && bestScore >= 115) {
      result.setCode = bestCode;
    }
  }

  // 6. Extract potential artist name (handles retro bottom-middle "Illus. Mark Tedin" with OCR typos!)
  const illusMatch = bottomText.match(
    /(?:^|[^A-Za-z])[Ii1l|]{2,3}us[.,:\s]+([A-Za-z][A-Za-z'.\-]+(?:\s+[A-Za-z][A-Za-z'.\-]+){0,2})/i
  );
  if (illusMatch) {
    const cleanedArtist = illusMatch[1]
      .replace(/\b(?:wizards|coast|tm|magic|gathering|all|rights)\b.*$/i, '')
      .trim();
    if (cleanedArtist.length >= 3) {
      result.artist = cleanedArtist;
    }
  }
  if (!result.artist) {
    const artistTokens = tokens.filter((t) => {
      if (!/^[A-Za-z][A-Za-z'.\-]{2,}$/.test(t)) return false;
      const up = t.toUpperCase();
      if (OCR_FOOTER_STOPWORDS.has(up)) return false;
      if (result.setCode && t.toLowerCase() === result.setCode) return false;
      if (result.rawSetCandidate && t.toLowerCase() === result.rawSetCandidate) return false;
      if (/^(wizards|coast|magic|gathering|tm|illus|lllus|not|for|sale|rights|reserved)$/i.test(t)) return false;
      return true;
    });
    if (artistTokens.length >= 2) {
      result.artist = artistTokens.slice(0, 2).join(' ');
    }
  }

  return result;
}

app.post('/api/scryfall/recognize', async (req, res) => {
  try {
    const titleText = (req.body?.titleText || '').toString();
    const bottomText = (req.body?.bottomText || '').toString();
    const preferredSet = (req.body?.preferredSet || '').toString().trim().toLowerCase() || null;
    const rawBorderColor = (req.body?.borderColor || '').toString().trim().toLowerCase();
    const borderColor =
      rawBorderColor === 'white' || rawBorderColor === 'black' || rawBorderColor === 'borderless'
        ? rawBorderColor
        : null;
    const splitTitles = Array.isArray(req.body?.splitTitles)
      ? req.body.splitTitles
          .map((s) =>
            String(s || '')
              .replace(/[^A-Za-z0-9',\-\s]/g, ' ')
              .replace(/\b\d+\b/g, ' ')
              .replace(/\s+[A-Za-z]\s*$/g, '')
              .replace(/\s+/g, ' ')
              .trim()
          )
          .filter((s) => s.length >= 2)
          .slice(0, 4)
      : [];

    const { codes: validSets, meta: validSetsMeta } = await getValidSetCatalog();
    const signals = extractFooterSignals(bottomText, validSets, validSetsMeta);

    const candidates = [];
    const seenIds = new Set();
    let exactPrintingMatched = false;
    const pushCandidate = (card, reason) => {
      if (!card?.id || seenIds.has(card.id)) return;
      seenIds.add(card.id);
      candidates.push({ card, reason });
    };

    // 1. Try exact bottom-of-card collector code first (gives exact printing!)
    const bottomLines = [bottomText, ...bottomText.split(/\r?\n/)]
      .map((s) => s.trim())
      .filter(Boolean);

    for (const line of bottomLines) {
      const parsed = parseCollectorCode(line);
      if (parsed) {
        if (!signals.setCode) signals.setCode = parsed.set;
        if (!signals.collectorNumber) signals.collectorNumber = parsed.collectorNumber;
        const exact = await lookupByCollectorCode(parsed);
        if (exact) {
          exactPrintingMatched = true;
          pushCandidate(exact, `Exact code (${parsed.set.toUpperCase()} #${parsed.collectorNumber})`);
          break;
        }
      }
    }

    // Also try extracted multi-signal setCode + collectorNumber (tolerates noisy extra footer tokens!)
    if (!exactPrintingMatched && signals.setCode && signals.collectorNumber) {
      const exact = await lookupByCollectorCode({
        set: signals.setCode,
        collectorNumber: signals.collectorNumber,
        collectorNumberRaw: signals.collectorNumberRaw,
      });
      if (exact) {
        exactPrintingMatched = true;
        pushCandidate(exact, `Exact code (${signals.setCode.toUpperCase()} #${signals.collectorNumber})`);
      }
    }

    // If we have a preferredSet (bulk box/bundle set lock) + collectorNumber, try that too!
    if (!exactPrintingMatched && preferredSet && signals.collectorNumber) {
      const exactPref = await lookupByCollectorCode({
        set: preferredSet,
        collectorNumber: signals.collectorNumber,
        collectorNumberRaw: signals.collectorNumberRaw,
      });
      if (exactPref) {
        exactPrintingMatched = true;
        pushCandidate(
          exactPref,
          `Set lock + # (${preferredSet.toUpperCase()} #${signals.collectorNumber})`
        );
      }
    }

    // 2. Clean OCR'd title lines
    const rawTitleLines = titleText
      .split(/\r?\n/)
      .map((l) =>
        l
          .replace(/[^A-Za-z0-9',\-\s]/g, ' ')
          .replace(/\b\d+\b/g, ' ') // strip stray mana cost digits read on the right side
          .replace(/\s+[A-Za-z]\s*$/g, '') // strip single-letter trailing mana pip noise (e.g. "G", "U")
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter((l) => l.length >= 3);

    const uniqueTitleQueries = [...new Set(rawTitleLines)].slice(0, 3);
    const detectedBasicLand =
      uniqueTitleQueries.map(matchBasicLandTitle).find(Boolean) ||
      (candidates[0]?.card &&
      /\bbasic\b/i.test(candidates[0].card.typeLine || '') &&
      /\bland\b/i.test(candidates[0].card.typeLine || '')
        ? candidates[0].card.name
        : null);

    const effectiveSet = signals.setCode || preferredSet;

    // 3. Special Smart Basic Land Handling: fetch narrowed printings so art-matching & 1-click pick work effortlessly!
    if (detectedBasicLand) {
      const qBase = `!"${detectedBasicLand}"`;

      // 3-pre. If we have collectorNumber (e.g. 267 from "267/269"), narrow immediately by `!"Forest" cn:267`!
      if (!exactPrintingMatched && signals.collectorNumber) {
        const cnUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          `${qBase} cn:${signals.collectorNumber}`
        )}&unique=prints&order=released`;
        const rawCn = await fetchScryfallJson(cnUrl);
        if (rawCn && !rawCn.notFound && Array.isArray(rawCn.data) && rawCn.data.length > 0) {
          const scored = rawCn.data.map((c) => {
            const lc = (c.set || '').toLowerCase();
            const info = validSetsMeta.get(lc);
            let score = 0;
            if (signals.collectorTotal && info) {
              if (info.printedSize === signals.collectorTotal || info.cardCount === signals.collectorTotal) score += 100;
            }
            if (signals.rawSetCandidate) {
              const dist = setCodeDistance(signals.rawSetCandidate, lc);
              if (dist === 0) score += 80;
              else if (dist === 1) score += 55;
              else if (dist === 2 && signals.rawSetCandidate[0] === lc[0]) score += 30;
              else if (signals.rawSetCandidate[0] === lc[0]) score += 12;
            }
            if (preferredSet && lc === preferredSet) score += 40;
            return { raw: c, score };
          });
          scored.sort((a, b) => b.score - a.score);
          if (scored[0].score >= 100) {
            exactPrintingMatched = true;
          }
          for (const item of scored.slice(0, 16)) {
            const norm = normalizeScryfallCard(item.raw);
            if (norm) {
              pushCandidate(
                norm,
                item.score >= 100
                  ? `Exact #${signals.collectorNumber}/${signals.collectorTotal} (${norm.setCode})`
                  : `Land #${signals.collectorNumber} (${norm.setCode})`
              );
            }
          }
        }
      }

      // 3-wb. White-Bordered Old Basic Lands (Unlimited, Revised, 4th-9th Ed — including giant center mana symbol lands!)
      if (!exactPrintingMatched && borderColor === 'white') {
        const wbQueries = [];
        if (signals.artist) {
          wbQueries.push({
            q: `${qBase} border:white artist:"${signals.artist}"`,
            label: `White border • ${signals.artist}`,
          });
        }
        if (signals.year) {
          wbQueries.push({
            q: `${qBase} border:white year:${signals.year}`,
            label: `White border • ${signals.year}`,
          });
        }
        wbQueries.push({
          q: `${qBase} border:white`,
          label: 'White border',
        });
        for (const wq of wbQueries) {
          if (candidates.length >= 28) break;
          const wbUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
            wq.q
          )}&unique=prints&order=released&dir=asc`;
          const rawWb = await fetchScryfallJson(wbUrl);
          if (rawWb && !rawWb.notFound && Array.isArray(rawWb.data)) {
            for (const c of rawWb.data.slice(0, 28)) {
              const norm = normalizeScryfallCard(c);
              if (norm) {
                pushCandidate(norm, `${wq.label} (${norm.setCode})`);
              }
            }
          }
        }
      }

      // 3a. Narrow by detected or preferred set (returns all 4-10 arts from that exact set!)
      if (effectiveSet) {
        const setPrintsUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          `${qBase} set:${effectiveSet}`
        )}&unique=prints&order=set`;
        const rawSetPrints = await fetchScryfallJson(setPrintsUrl);
        if (rawSetPrints && !rawSetPrints.notFound && Array.isArray(rawSetPrints.data)) {
          for (const c of rawSetPrints.data.slice(0, 24)) {
            pushCandidate(
              normalizeScryfallCard(c),
              signals.setCode
                ? `Land in ${effectiveSet.toUpperCase()}`
                : `Preferred set (${effectiveSet.toUpperCase()})`
            );
          }
        }
      }

      // 3b. Narrow by artist if OCR caught an artist name
      if (!exactPrintingMatched && signals.artist && candidates.length < 12) {
        const artistUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          `${qBase} artist:"${signals.artist}"`
        )}&unique=art&order=released`;
        const rawArtist = await fetchScryfallJson(artistUrl);
        if (rawArtist && !rawArtist.notFound && Array.isArray(rawArtist.data)) {
          for (const c of rawArtist.data.slice(0, 16)) {
            pushCandidate(normalizeScryfallCard(c), `Artist: ${signals.artist}`);
          }
        }
      }

      // 3c. Narrow by copyright year if OCR caught a year
      if (!exactPrintingMatched && signals.year && candidates.length < 16) {
        const yearUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          `${qBase} year:${signals.year}`
        )}&unique=art&order=released`;
        const rawYear = await fetchScryfallJson(yearUrl);
        if (rawYear && !rawYear.notFound && Array.isArray(rawYear.data)) {
          for (const c of rawYear.data.slice(0, 24)) {
            pushCandidate(normalizeScryfallCard(c), `Year ${signals.year}`);
          }
        }
      }

      // 3d. Fallback: pull recent distinct artworks so client-side visual art matching can rank them!
      if (candidates.length < 24) {
        const artUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          qBase
        )}&unique=art&order=released`;
        const rawArt = await fetchScryfallJson(artUrl);
        if (rawArt && !rawArt.notFound && Array.isArray(rawArt.data)) {
          for (const c of rawArt.data.slice(0, 36)) {
            pushCandidate(normalizeScryfallCard(c), `${c.set?.toUpperCase() || ''} #${c.collector_number || ''}`);
          }
        }
      }
    } else {
      // 4-split. Sideways Dual Cards (Split / Fuse / Room / Aftermath — e.g. Fire // Ice, Wear // Tear, Glassworks // Shattered Yard)
      if (splitTitles.length > 0) {
        if (splitTitles.length >= 2) {
          const combinedSplit = `${splitTitles[0]} // ${splitTitles[1]}`;
          const splitNamedUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(combinedSplit)}`;
          const rawSplitNamed = await fetchScryfallJson(splitNamedUrl);
          if (rawSplitNamed && !rawSplitNamed.notFound && rawSplitNamed.id) {
            pushCandidate(normalizeScryfallCard(rawSplitNamed), `Split match ("${combinedSplit}")`);
          }
          const splitSearchQ = `(is:split OR layout:room OR layout:aftermath) (${splitTitles[0]} OR ${splitTitles[1]})`;
          const splitSearchUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(splitSearchQ)}&order=edhrec`;
          const rawSplitSearch = await fetchScryfallJson(splitSearchUrl);
          if (rawSplitSearch && !rawSplitSearch.notFound && Array.isArray(rawSplitSearch.data)) {
            for (const c of rawSplitSearch.data.slice(0, 8)) {
              pushCandidate(normalizeScryfallCard(c), `Split/Room match`);
            }
          }
        }
        if (candidates.length < 4) {
          for (const half of splitTitles.slice(0, 2)) {
            const halfWords = half.split(' ').filter((w) => w.length >= 3).slice(0, 2).join(' ');
            if (!halfWords) continue;
            const halfUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
              `(is:split OR layout:room OR layout:aftermath) name:"${halfWords}"`
            )}&order=edhrec`;
            const rawHalf = await fetchScryfallJson(halfUrl);
            if (rawHalf && !rawHalf.notFound && Array.isArray(rawHalf.data)) {
              for (const c of rawHalf.data.slice(0, 6)) {
                pushCandidate(normalizeScryfallCard(c), `Split half ("${halfWords}")`);
              }
            }
          }
        }
      }

      // 4. Non-basic cards: fuzzy title + optional set lock / detected set + all-printings expansion for visual matching
      for (const q of uniqueTitleQueries) {
        if (effectiveSet) {
          const setUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(q)}&set=${encodeURIComponent(effectiveSet)}`;
          const rawSet = await fetchScryfallJson(setUrl);
          if (rawSet && !rawSet.notFound && rawSet.id) {
            pushCandidate(
              normalizeScryfallCard(rawSet),
              signals.setCode
                ? `Title + set (${effectiveSet.toUpperCase()})`
                : `Title + preferred set (${effectiveSet.toUpperCase()})`
            );
          }
        }

        const fuzzyUrl = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(q)}`;
        const rawFuzzy = await fetchScryfallJson(fuzzyUrl);
        if (rawFuzzy && !rawFuzzy.notFound && rawFuzzy.id) {
          pushCandidate(normalizeScryfallCard(rawFuzzy), `Title match ("${q}")`);
        }

        if (candidates.length < 4) {
          const words = q
            .split(' ')
            .filter((w) => w.length >= 3)
            .slice(0, 3);
          if (words.length > 0) {
            // Pass include_extras=true when borderless/colored so Art Series cards (layout:art_series) are included!
            const extrasFlag = borderColor === 'borderless' ? '&include_extras=true' : '';
            const searchUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(words.join(' '))}&order=edhrec${extrasFlag}`;
            const rawSearch = await fetchScryfallJson(searchUrl);
            if (rawSearch && !rawSearch.notFound && Array.isArray(rawSearch.data)) {
              for (const c of rawSearch.data.slice(0, 6)) {
                pushCandidate(normalizeScryfallCard(c), `Similar to "${words.join(' ')}"`);
              }
            }
          }
        }
      }

      // 4a. Artist / Art-Series Fallback (when title is missing/colored/obscured on Art Series or retro cards,
      //     but bottom-middle artist name was read cleanly!)
      if (candidates.length === 0 && signals.artist) {
        const artistParts = [`artist:"${signals.artist}"`];
        if (effectiveSet) artistParts.push(`set:${effectiveSet}`);
        else if (borderColor === 'white') artistParts.push('border:white');
        else if (borderColor === 'borderless') artistParts.push('(layout:art_series OR is:borderless OR is:fullart)');
        if (signals.year) artistParts.push(`year:${signals.year}`);
        const artFallbackUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(
          artistParts.join(' ')
        )}&unique=prints&include_extras=true&order=released`;
        const rawArtFb = await fetchScryfallJson(artFallbackUrl);
        if (rawArtFb && !rawArtFb.notFound && Array.isArray(rawArtFb.data)) {
          for (const c of rawArtFb.data.slice(0, 20)) {
            pushCandidate(normalizeScryfallCard(c), `Artist: ${signals.artist}`);
          }
        }
      }

      // 4b. Exact-Printing Protocol: if we know the card (oracleId) but didn't get a 100% exact collector code,
      // pull its printings (narrowed by border/year/artist/set first, then all printings) so the Multi-Region Visual Matcher
      // can compare artwork, border/frame, and set symbol!
      const topCard = candidates[0]?.card || null;
      if (topCard?.oracleId && !exactPrintingMatched) {
        const printQueries = [];
        if (effectiveSet) {
          printQueries.push({
            q: `oracleid:${topCard.oracleId} set:${effectiveSet}`,
            label: `In ${effectiveSet.toUpperCase()}`,
          });
        }
        if (borderColor === 'white') {
          if (signals.artist) {
            printQueries.push({
              q: `oracleid:${topCard.oracleId} border:white artist:"${signals.artist}"`,
              label: `White border • ${signals.artist}`,
            });
          }
          if (signals.year) {
            printQueries.push({
              q: `oracleid:${topCard.oracleId} border:white year:${signals.year}`,
              label: `White border • ${signals.year}`,
            });
          }
          printQueries.push({
            q: `oracleid:${topCard.oracleId} border:white`,
            label: 'White border',
          });
        }
        if (borderColor === 'borderless') {
          printQueries.push({
            q: `oracleid:${topCard.oracleId} (is:borderless OR is:fullart OR frame:showcase)`,
            label: 'Borderless / Showcase',
          });
        }
        if (signals.year) {
          printQueries.push({
            q: `oracleid:${topCard.oracleId} year:${signals.year}`,
            label: `Year ${signals.year}`,
          });
        }
        if (signals.artist) {
          printQueries.push({
            q: `oracleid:${topCard.oracleId} artist:"${signals.artist}"`,
            label: `Artist: ${signals.artist}`,
          });
        }
        printQueries.push({
          q: `oracleid:${topCard.oracleId}`,
          label: null,
        });

        for (const pq of printQueries) {
          if (candidates.length >= 36) break;
          const extrasParam = borderColor === 'borderless' ? '&include_extras=true' : '';
          const pUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(pq.q)}&unique=prints&order=released${extrasParam}`;
          const rawPrints = await fetchScryfallJson(pUrl);
          if (rawPrints && !rawPrints.notFound && Array.isArray(rawPrints.data)) {
            for (const c of rawPrints.data) {
              if (candidates.length >= 36) break;
              const norm = normalizeScryfallCard(c);
              if (norm) {
                pushCandidate(norm, pq.label || `${norm.setCode} #${norm.collectorNumber}`);
              }
            }
          }
        }
      }
    }

    const bestCard = candidates[0]?.card || null;
    const isBasicLandResult = Boolean(
      detectedBasicLand ||
        (bestCard &&
          /\bbasic\b/i.test(bestCard.typeLine || '') &&
          /\bland\b/i.test(bestCard.typeLine || ''))
    );

    const sameOracleCount = bestCard?.oracleId
      ? candidates.filter((c) => c.card.oracleId === bestCard.oracleId).length
      : 0;

    res.json({
      ok: true,
      bestMatch: bestCard,
      bestReason: candidates[0]?.reason || null,
      candidates: candidates.slice(0, 40),
      cleanedTitle: detectedBasicLand || uniqueTitleQueries[0] || '',
      isBasicLand: isBasicLandResult,
      hasMultiplePrintings: sameOracleCount > 1,
      exactPrintingMatched,
      detectedSignals: {
        setCode: signals.setCode ? signals.setCode.toUpperCase() : null,
        collectorNumber: signals.collectorNumber || null,
        year: signals.year || null,
        artist: signals.artist || null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Fetch all printings in a specific set for local Moss Machine RGB-256 pHash indexing
app.get('/api/scryfall/set-cards/:setCode', async (req, res) => {
  try {
    const setCode = (req.params.setCode || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!setCode || setCode.length < 2 || setCode.length > 6) {
      return res.status(400).json({ error: 'Valid 3-5 letter set code is required (e.g. BLB, FDN, MH3).' });
    }

    const cacheKey = `set_cards:${setCode}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const allCards = [];
    let nextUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`set:${setCode}`)}&unique=prints&order=set`;
    let pageCount = 0;

    while (nextUrl && pageCount < 6) {
      const raw = await fetchScryfallJson(nextUrl);
      if (raw.notFound) break;
      for (const c of raw.data || []) {
        const norm = normalizeScryfallCard(c);
        if (norm) allCards.push(norm);
      }
      nextUrl = raw.has_more ? raw.next_page : null;
      pageCount++;
      if (nextUrl) await delay(70);
    }

    if (allCards.length === 0) {
      return res.status(404).json({ error: `No cards found for set code "${setCode.toUpperCase()}".` });
    }

    const payload = { ok: true, setCode: setCode.toUpperCase(), totalCards: allCards.length, data: allCards };
    setCache(cacheKey, payload, 60 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load set cards' });
  }
});

// ========================
// ARCHIDEKT IMPORTER
// ========================

function extractArchidektId(input) {
  const trimmed = (input || '').trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/archidekt\.com\/decks\/(\d+)/i);
  return match ? match[1] : null;
}

app.post('/api/import/archidekt', async (req, res) => {
  try {
    const { url } = req.body;
    const deckId = extractArchidektId(url);
    if (!deckId) {
      return res.status(400).json({
        error: 'Could not find an Archidekt deck ID. Paste a link like https://archidekt.com/decks/28756186/blue_green_boi',
      });
    }

    const archRes = await fetch(`https://archidekt.com/api/decks/${deckId}/`, {
      headers: {
        'User-Agent': 'MTGArenaVault/1.0',
        'Accept': 'application/json',
      },
    });

    if (!archRes.ok) {
      return res.status(archRes.status === 404 ? 404 : 502).json({
        error: `Archidekt returned HTTP ${archRes.status}. Make sure the deck is public and the URL is valid.`,
      });
    }

    const archDeck = await archRes.json();
    const rawCards = Array.isArray(archDeck.cards) ? archDeck.cards : [];

    // Build category inclusion lookup from Archidekt deck categories
    const categoryMap = new Map();
    for (const cat of archDeck.categories || []) {
      categoryMap.set(cat.name, {
        includedInDeck: cat.includedInDeck !== false,
        isPremier: Boolean(cat.isPremier),
      });
    }

    // Resolve all unique Scryfall IDs in batches of 75
    const uniqueUids = [...new Set(rawCards.map((c) => c.card?.uid).filter(Boolean))];
    const scryfallById = new Map();
    const scryfallByName = new Map();

    for (let i = 0; i < uniqueUids.length; i += 75) {
      const chunk = uniqueUids.slice(i, i + 75).map((id) => ({ id }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          scryfallById.set(norm.id, norm);
          scryfallByName.set(norm.name.toLowerCase(), norm);
        }
      }
      if (i + 75 < uniqueUids.length) await delay(90);
    }

    // Fallback resolution for any cards whose UID wasn't found in Scryfall
    const missingNames = [];
    for (const entry of rawCards) {
      const uid = entry.card?.uid;
      const name = entry.card?.oracleCard?.name;
      if (uid && !scryfallById.has(uid) && name && !scryfallByName.has(name.toLowerCase())) {
        missingNames.push(name);
      }
    }
    const uniqueMissingNames = [...new Set(missingNames)];
    for (let i = 0; i < uniqueMissingNames.length; i += 75) {
      const chunk = uniqueMissingNames.slice(i, i + 75).map((name) => ({ name }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          scryfallByName.set(norm.name.toLowerCase(), norm);
        }
      }
      if (i + 75 < uniqueMissingNames.length) await delay(90);
    }

    // Build normalized deck card entries
    const deckCards = [];
    const unresolved = [];

    for (const entry of rawCards) {
      const uid = entry.card?.uid;
      const oracleName = entry.card?.oracleCard?.name || '';
      const resolvedCard =
        (uid && scryfallById.get(uid)) ||
        (oracleName && scryfallByName.get(oracleName.toLowerCase())) ||
        null;

      if (!resolvedCard) {
        unresolved.push(oracleName || uid || 'Unknown Card');
        continue;
      }

      // Prefer Archidekt's default Card Kingdom pricing (ck / ckfoil) when present
      const archPrices = entry.card?.prices;
      const pricedCard = { ...resolvedCard };
      if (archPrices) {
        const ck = Number(archPrices.ck);
        const ckFoil = Number(archPrices.ckfoil);
        const tcg = Number(archPrices.tcg);
        const tcgFoil = Number(archPrices.tcgfoil);
        if (Number.isFinite(ck) && ck > 0) pricedCard.priceUsd = ck;
        else if (Number.isFinite(tcg) && tcg > 0) pricedCard.priceUsd = tcg;
        if (Number.isFinite(ckFoil) && ckFoil > 0) pricedCard.priceUsdFoil = ckFoil;
        else if (Number.isFinite(tcgFoil) && tcgFoil > 0) pricedCard.priceUsdFoil = tcgFoil;
      }

      const cats = Array.isArray(entry.categories) ? entry.categories : [];
      const primaryCat = cats[0] || 'Mainboard';
      const isCommander =
        cats.some((c) => c.toLowerCase() === 'commander' || categoryMap.get(c)?.isPremier);
      const isMaybeboard =
        !isCommander &&
        (cats.some((c) => c.toLowerCase() === 'maybeboard' || c.toLowerCase() === 'sideboard') ||
          (cats.length > 0 && cats.every((c) => categoryMap.get(c)?.includedInDeck === false)));

      const isFoil = typeof entry.modifier === 'string' && /foil|etched/i.test(entry.modifier);

      deckCards.push({
        card: pricedCard,
        quantity: Math.max(1, Number(entry.quantity) || 1),
        isFoil,
        category: isCommander ? 'Commander' : primaryCat,
        isCommander,
        isMaybeboard,
      });
    }

    const commanderCard = deckCards.find((c) => c.isCommander)?.card || deckCards[0]?.card;

    res.json({
      ok: true,
      preview: {
        name: archDeck.name || `Archidekt Deck #${deckId}`,
        description: archDeck.description || '',
        sourceUrl: `https://archidekt.com/decks/${deckId}`,
        archidektId: deckId,
        owner: archDeck.owner?.username || '',
        coverArt: commanderCard?.artCrop || commanderCard?.imageNormal || '',
        cards: deckCards,
        unresolved,
      },
    });
  } catch (err) {
    console.error('Archidekt import error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========================
// DECKLIST TEXT IMPORTER (Moxfield, Archidekt, Arena, MTGO, ManaBox, Plain)
// ========================
function parseDecklistText(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  let section = 'main'; // 'commander' | 'main' | 'maybeboard'
  let detectedDeckName = '';
  const parsed = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Comment or section header line (e.g. "// Commander", "Commander:", "SIDEBOARD:", "About", "Name ...")
    if (/^(?:\/\/|#)\s*/.test(trimmed)) {
      const heading = trimmed.replace(/^(?:\/\/|#)\s*/, '').trim();
      const hLow = heading.toLowerCase();
      if (/^commander\b|^command zone\b/.test(hLow)) {
        section = 'commander';
      } else if (/^maybeboard\b|^sideboard\b|^considering\b/.test(hLow)) {
        section = 'maybeboard';
      } else if (/^deck\b|^mainboard\b|^main\b|^creatures\b|^instants\b|^sorceries\b|^artifacts\b|^enchantments\b|^planeswalkers\b|^lands\b/.test(hLow)) {
        section = 'main';
      } else if (!detectedDeckName && parsed.length === 0 && heading.length > 0 && heading.length <= 80 && !/^name\b/i.test(heading)) {
        detectedDeckName = heading;
      }
      continue;
    }

    const bareHeader = trimmed.replace(/:$/, '').trim().toLowerCase();
    if (bareHeader === 'commander' || bareHeader === 'commanders' || bareHeader === 'command zone') {
      section = 'commander';
      continue;
    }
    if (bareHeader === 'sideboard' || bareHeader === 'maybeboard' || bareHeader === 'considering') {
      section = 'maybeboard';
      continue;
    }
    if (bareHeader === 'deck' || bareHeader === 'mainboard' || bareHeader === 'main' || bareHeader === 'companion') {
      section = 'main';
      continue;
    }
    if (/^about$/i.test(bareHeader)) continue;
    const namePrefix = trimmed.match(/^name\s+(.+)$/i);
    if (namePrefix && parsed.length === 0 && !detectedDeckName) {
      detectedDeckName = namePrefix[1].trim();
      continue;
    }

    let work = trimmed;
    let isCommander = section === 'commander';
    let isMaybeboard = section === 'maybeboard';
    let isFoil = false;
    let customCategory = '';

    // Quantity prefix (e.g. "1 ", "1x ", "4X ")
    let quantity = 1;
    const qtyMatch = work.match(/^(\d+)\s*[xX]?\s+(.+)$/);
    if (qtyMatch) {
      quantity = Math.max(1, Math.min(99, parseInt(qtyMatch[1], 10) || 1));
      work = qtyMatch[2].trim();
    }

    // Detect commander markers (*CMDR*, #Commander, [Commander{top}], [Commander])
    if (/\*cmdr\*|#commander\b|\[commander(?:\{[^}]*\})?\]/i.test(work)) {
      isCommander = true;
      isMaybeboard = false;
    }
    if (/\*f\*|\*e\*|\(foil\)|\[foil\]/i.test(work)) {
      isFoil = true;
    }

    // Extract Archidekt/Moxfield bracketed categories like [Ramp], [Maybeboard{noDeck}], [Commander{top}]
    const catMatches = [...work.matchAll(/\[([^\]]+)\]/g)];
    for (const m of catMatches) {
      const rawCat = m[1].replace(/\{[^}]*\}/g, '').trim();
      const cLow = rawCat.toLowerCase();
      if (cLow === 'commander') {
        isCommander = true;
        isMaybeboard = false;
      } else if (cLow === 'maybeboard' || cLow === 'sideboard' || cLow === 'considering') {
        if (!isCommander) isMaybeboard = true;
      } else if (cLow === 'foil' || cLow === 'etched') {
        isFoil = true;
      } else if (!/^[a-z0-9]{2,6}$/i.test(rawCat) && !customCategory) {
        customCategory = rawCat;
      }
    }

    // Strip foil/commander tags, color labels (^...^), hash tags, and category brackets
    work = work
      .replace(/\*[a-z]+\*/gi, ' ')
      .replace(/\^[^^]+\^/g, ' ')
      .replace(/#[^\s]+/g, ' ')
      .replace(/\[[^\]]+\]/g, ' ')
      .replace(/\(foil\)/gi, ' ')
      .trim();

    // Parse optional trailing "(SET) 123" or "(SET)"
    let setCode = '';
    let collectorNumber = '';
    const setColMatch = work.match(/^(.*?)\s*\(([A-Za-z0-9]{2,6})\)\s*([A-Za-z0-9★\-]+)?\s*$/);
    if (setColMatch && setColMatch[1].trim()) {
      work = setColMatch[1].trim();
      setCode = setColMatch[2].toLowerCase();
      collectorNumber = (setColMatch[3] || '').trim();
    }

    // Clean stray punctuation or double spaces
    const cardName = work.replace(/\s+/g, ' ').trim();
    if (!cardName) continue;

    parsed.push({
      name: cardName,
      quantity,
      setCode,
      collectorNumber,
      isCommander,
      isMaybeboard,
      isFoil,
      customCategory,
    });
  }

  return { parsed, detectedDeckName };
}

app.post('/api/import/decklist', async (req, res) => {
  try {
    const rawText = String(req.body?.text || '');
    const customName = String(req.body?.name || '').trim();
    if (!rawText.trim()) {
      return res.status(400).json({ error: 'Paste a decklist first.' });
    }

    const { parsed, detectedDeckName } = parseDecklistText(rawText);
    if (parsed.length === 0) {
      return res.status(400).json({ error: 'Could not find any card lines in that decklist.' });
    }

    const scryfallByExact = new Map();
    const scryfallByName = new Map();

    // 1. Resolve exact (set + collector_number) entries first when provided
    const exactIdents = [];
    const seenExact = new Set();
    for (const p of parsed) {
      if (p.setCode && p.collectorNumber) {
        const key = `${p.setCode}|${p.collectorNumber.toLowerCase()}`;
        if (!seenExact.has(key)) {
          seenExact.add(key);
          exactIdents.push({ set: p.setCode, collector_number: p.collectorNumber });
        }
      }
    }
    for (let i = 0; i < exactIdents.length; i += 75) {
      const chunk = exactIdents.slice(i, i + 75);
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          if (!norm) continue;
          const eKey = `${(norm.setCode || '').toLowerCase()}|${(norm.collectorNumber || '').toLowerCase()}`;
          scryfallByExact.set(eKey, norm);
          const nLow = norm.name.toLowerCase();
          if (!scryfallByName.has(nLow)) scryfallByName.set(nLow, norm);
          const front = nLow.split(' // ')[0].trim();
          if (front && !scryfallByName.has(front)) scryfallByName.set(front, norm);
        }
      }
      if (i + 75 < exactIdents.length) await delay(85);
    }

    // 2. Resolve remaining entries by exact card name (with optional set)
    const nameIdents = [];
    const seenNames = new Set();
    for (const p of parsed) {
      const eKey = p.setCode && p.collectorNumber ? `${p.setCode}|${p.collectorNumber.toLowerCase()}` : '';
      if (eKey && scryfallByExact.has(eKey)) continue;
      const nKey = `${p.name.toLowerCase()}|${p.setCode || ''}`;
      if (!seenNames.has(nKey)) {
        seenNames.add(nKey);
        const ident = p.setCode ? { name: p.name, set: p.setCode } : { name: p.name };
        nameIdents.push(ident);
      }
    }
    for (let i = 0; i < nameIdents.length; i += 75) {
      const chunk = nameIdents.slice(i, i + 75);
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          if (!norm) continue;
          const setKey = `${norm.name.toLowerCase()}|${(norm.setCode || '').toLowerCase()}`;
          scryfallByExact.set(setKey, norm);
          const nLow = norm.name.toLowerCase();
          if (!scryfallByName.has(nLow)) scryfallByName.set(nLow, norm);
          const front = nLow.split(' // ')[0].trim();
          if (front && !scryfallByName.has(front)) scryfallByName.set(front, norm);
        }
      }
      if (i + 75 < nameIdents.length) await delay(85);
    }

    // 3. Fallback: any card whose set+name didn't match gets retried by bare name (and fuzzy lookup for typos)
    const fallbackBareNames = [];
    const seenBare = new Set();
    for (const p of parsed) {
      const eKey = p.setCode && p.collectorNumber ? `${p.setCode}|${p.collectorNumber.toLowerCase()}` : '';
      const setNameKey = p.setCode ? `${p.name.toLowerCase()}|${p.setCode}` : '';
      const nLow = p.name.toLowerCase();
      const frontLow = nLow.split(' // ')[0].trim();
      if (
        (eKey && scryfallByExact.has(eKey)) ||
        (setNameKey && scryfallByExact.has(setNameKey)) ||
        scryfallByName.has(nLow) ||
        scryfallByName.has(frontLow)
      ) {
        continue;
      }
      if (!seenBare.has(nLow)) {
        seenBare.add(nLow);
        fallbackBareNames.push(p.name);
      }
    }
    for (let i = 0; i < fallbackBareNames.length; i += 75) {
      const chunk = fallbackBareNames.slice(i, i + 75).map((name) => ({ name }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          if (!norm) continue;
          const nLow = norm.name.toLowerCase();
          scryfallByName.set(nLow, norm);
          const front = nLow.split(' // ')[0].trim();
          if (front) scryfallByName.set(front, norm);
        }
      }
      if (i + 75 < fallbackBareNames.length) await delay(85);
    }

    // Apply Archidekt Card Kingdom prices for consistency
    const allResolved = new Map();
    for (const c of [...scryfallByExact.values(), ...scryfallByName.values()]) {
      allResolved.set(c.id, c);
    }
    const uids = [...allResolved.keys()];
    const now = Date.now();
    const missingMeta = uids.filter((uid) => {
      const cached = archidektMetaCache[uid];
      return !cached || now - (cached.fetchedAt || 0) > ARCHIDEKT_META_TTL_MS;
    });
    if (missingMeta.length > 0) {
      await fetchArchidektMetaForUids(missingMeta).catch(() => {});
    }
    for (const [uid, cardObj] of allResolved.entries()) {
      if (archidektMetaCache[uid]) {
        applyArchidektPriceToCard(cardObj, archidektMetaCache[uid]);
      }
    }

    // Build normalized DeckCardEntry list (merging duplicate exact printings in same section)
    const deckCards = [];
    const unresolved = [];
    const mergedByKey = new Map();

    for (const p of parsed) {
      const eKey = p.setCode && p.collectorNumber ? `${p.setCode}|${p.collectorNumber.toLowerCase()}` : '';
      const setNameKey = p.setCode ? `${p.name.toLowerCase()}|${p.setCode}` : '';
      const nLow = p.name.toLowerCase();
      const frontLow = nLow.split(' // ')[0].trim();
      const resolved =
        (eKey && scryfallByExact.get(eKey)) ||
        (setNameKey && scryfallByExact.get(setNameKey)) ||
        scryfallByName.get(nLow) ||
        scryfallByName.get(frontLow) ||
        null;

      if (!resolved) {
        unresolved.push(p.name);
        continue;
      }

      const mergeKey = `${resolved.id}:${p.isCommander ? 'cmdr' : p.isMaybeboard ? 'maybe' : 'main'}:${p.isFoil ? 'foil' : 'reg'}`;
      const existing = mergedByKey.get(mergeKey);
      if (existing) {
        existing.quantity += p.quantity;
      } else {
        const entry = {
          card: resolved,
          quantity: p.quantity,
          isFoil: p.isFoil,
          category: p.isCommander
            ? 'Commander'
            : p.customCategory || getPrimaryTypeLabel(resolved.typeLine),
          isCommander: p.isCommander,
          isMaybeboard: p.isMaybeboard,
        };
        mergedByKey.set(mergeKey, entry);
        deckCards.push(entry);
      }
    }

    // Auto-select first Commander-eligible card if none was explicitly tagged
    const hasCommander = deckCards.some((c) => c.isCommander);
    if (!hasCommander) {
      const autoCmdr = deckCards.find((c) => {
        if (c.isMaybeboard) return false;
        const t = (c.card.typeLine || '').toLowerCase();
        const o = (c.card.oracleText || '').toLowerCase();
        return (t.includes('legendary') && t.includes('creature')) || o.includes('can be your commander');
      });
      if (autoCmdr) {
        autoCmdr.isCommander = true;
        autoCmdr.category = 'Commander';
      }
    }

    const commanderCard = deckCards.find((c) => c.isCommander)?.card || deckCards[0]?.card || null;
    const defaultName =
      customName ||
      detectedDeckName ||
      (commanderCard ? `${commanderCard.name} Deck` : 'Imported Commander Deck');

    res.json({
      ok: true,
      preview: {
        name: defaultName,
        description: 'Imported from pasted decklist.',
        sourceUrl: '',
        archidektId: '',
        owner: '',
        coverArt: commanderCard?.artCrop || commanderCard?.imageNormal || '',
        cards: deckCards,
        unresolved,
      },
    });
  } catch (err) {
    console.error('Decklist import error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// ARCHIDEKT CARD METADATA & CARD KINGDOM PRICING
// ============================================================
const ARCHIDEKT_META_FILE = path.join(DATA_DIR, 'archidekt-meta-cache.json');
const ARCHIDEKT_META_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days for salt/bracket meta
const ARCHIDEKT_PRICE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for Card Kingdom prices

function loadArchidektMetaCache() {
  ensureDataDir();
  if (!fs.existsSync(ARCHIDEKT_META_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(ARCHIDEKT_META_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveArchidektMetaCache(store) {
  try {
    ensureDataDir();
    const tmp = ARCHIDEKT_META_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    fs.renameSync(tmp, ARCHIDEKT_META_FILE);
  } catch {
    // ignore cache write errors
  }
}

let archidektMetaCache = loadArchidektMetaCache();

async function fetchArchidektMetaForUids(uids) {
  if (!uids.length) return;
  const now = Date.now();
  const chunks = [];
  for (let i = 0; i < uids.length; i += 45) {
    chunks.push(uids.slice(i, i + 45));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const url = `https://archidekt.com/api/cards/v2/?uids=${encodeURIComponent(
          chunk.join(',')
        )}&pageSize=100`;
        const resp = await fetch(url, { headers: SCRYFALL_HEADERS });
        if (!resp.ok) return;
        const json = await resp.json();
        for (const item of json.results || []) {
          const oc = item.oracleCard;
          if (!item.uid || !oc) continue;
          const p = item.prices || {};
          const ck = Number(p.ck);
          const ckfoil = Number(p.ckfoil);
          const tcg = Number(p.tcg);
          const tcgfoil = Number(p.tcgfoil);
          archidektMetaCache[item.uid] = {
            salt: Number.isFinite(Number(oc.salt)) ? Number(oc.salt) : 0,
            gameChanger: applyGameChangerOverride(oc.name || '', Boolean(oc.gameChanger)),
            extraTurns: Boolean(oc.extraTurns),
            tutor: Boolean(oc.tutor),
            massLandDenial: Boolean(oc.massLandDenial),
            twoCardComboIds: Array.isArray(oc.twoCardComboIds) ? oc.twoCardComboIds : [],
            priceCk: Number.isFinite(ck) && ck > 0 ? ck : null,
            priceCkFoil: Number.isFinite(ckfoil) && ckfoil > 0 ? ckfoil : null,
            priceTcg: Number.isFinite(tcg) && tcg > 0 ? tcg : null,
            priceTcgFoil: Number.isFinite(tcgfoil) && tcgfoil > 0 ? tcgfoil : null,
            fetchedAt: now,
            priceFetchedAt: now,
          };
        }
      } catch {
        // graceful fallback on network hiccup
      }
    })
  );

  saveArchidektMetaCache(archidektMetaCache);
}

function applyArchidektPriceToCard(card, cached) {
  if (!card || !cached) return false;
  const nextUsd = cached.priceCk ?? cached.priceTcg ?? card.priceUsd;
  const nextFoil = cached.priceCkFoil ?? cached.priceTcgFoil ?? card.priceUsdFoil;
  let changed = false;
  if (nextUsd !== undefined && nextUsd !== null && nextUsd !== card.priceUsd) {
    card.priceUsd = nextUsd;
    changed = true;
  }
  if (nextFoil !== undefined && nextFoil !== null && nextFoil !== card.priceUsdFoil) {
    card.priceUsdFoil = nextFoil;
    changed = true;
  }
  return changed;
}

app.post('/api/archidekt/card-meta', async (req, res) => {
  try {
    const rawUids = Array.isArray(req.body?.uids) ? req.body.uids : [];
    const uids = [...new Set(rawUids.filter((u) => typeof u === 'string' && u.trim().length > 0))];
    if (uids.length === 0) {
      return res.json({ ok: true, meta: {} });
    }

    const now = Date.now();
    const missing = uids.filter((uid) => {
      const cached = archidektMetaCache[uid];
      return !cached || now - (cached.fetchedAt || 0) > ARCHIDEKT_META_TTL_MS;
    });

    if (missing.length > 0) {
      await fetchArchidektMetaForUids(missing);
    }

    const meta = {};
    for (const uid of uids) {
      if (archidektMetaCache[uid]) {
        const { fetchedAt: _ts, priceFetchedAt: _pts, ...clean } = archidektMetaCache[uid];
        meta[uid] = clean;
      }
    }

    res.json({ ok: true, meta });
  } catch (err) {
    console.error('Archidekt card-meta error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/archidekt/sync-prices', async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const uidSet = new Set();

    for (const entry of Object.values(vault.collection || {})) {
      if (entry?.card?.id && !isProxyCardObj(entry.card)) uidSet.add(entry.card.id);
    }
    for (const deck of vault.decks || []) {
      for (const entry of deck.cards || []) {
        if (entry?.card?.id && !isProxyCardObj(entry.card)) uidSet.add(entry.card.id);
      }
    }
    for (const item of vault.wantList || []) {
      if (item?.card?.id && !isProxyCardObj(item.card)) uidSet.add(item.card.id);
    }

    const now = Date.now();
    const toFetch = [...uidSet].filter((uid) => {
      if (force) return true;
      const cached = archidektMetaCache[uid];
      return (
        !cached ||
        cached.priceFetchedAt === undefined ||
        now - cached.priceFetchedAt > ARCHIDEKT_PRICE_TTL_MS
      );
    });

    if (toFetch.length > 0) {
      await fetchArchidektMetaForUids(toFetch);
    }

    let updatedCards = 0;
    for (const entry of Object.values(vault.collection || {})) {
      if (
        entry?.card?.id &&
        !isProxyCardObj(entry.card) &&
        applyArchidektPriceToCard(entry.card, archidektMetaCache[entry.card.id])
      ) {
        updatedCards++;
      }
    }
    for (const deck of vault.decks || []) {
      for (const entry of deck.cards || []) {
        if (
          entry?.card?.id &&
          !isProxyCardObj(entry.card) &&
          applyArchidektPriceToCard(entry.card, archidektMetaCache[entry.card.id])
        ) {
          updatedCards++;
        }
      }
    }
    for (const item of vault.wantList || []) {
      if (
        item?.card?.id &&
        !isProxyCardObj(item.card) &&
        applyArchidektPriceToCard(item.card, archidektMetaCache[item.card.id])
      ) {
        updatedCards++;
      }
    }

    if (updatedCards > 0) {
      saveVault(vault);
    }

    res.json({ ok: true, updatedCards, fetchedCount: toFetch.length, vault });
  } catch (err) {
    console.error('Archidekt sync-prices error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================================
// PRECON LIST & EVEN COST SPLITTER (MTGJSON)
// ============================================================
const PRECON_LIST_CACHE_FILE = path.join(DATA_DIR, 'precon-list-cache.json');
const PRECON_DECK_CACHE_DIR = path.join(DATA_DIR, 'precon-cache');
const PRECON_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function getPreconList() {
  ensureDataDir();
  if (fs.existsSync(PRECON_LIST_CACHE_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(PRECON_LIST_CACHE_FILE, 'utf8'));
      if (cached && Array.isArray(cached.decks) && Date.now() - (cached.fetchedAt || 0) < PRECON_TTL_MS) {
        return cached.decks;
      }
    } catch {
      // refetch
    }
  }

  const resp = await fetch('https://mtgjson.com/api/v5/DeckList.json', { headers: SCRYFALL_HEADERS });
  if (!resp.ok) throw new Error(`Could not load precon list (${resp.status})`);
  const json = await resp.json();
  const decks = (json.data || [])
    .filter((d) => /commander/i.test(d.type || ''))
    .map((d) => ({
      code: d.code || '',
      fileName: d.fileName || '',
      name: d.name || '',
      releaseDate: d.releaseDate || '',
      type: d.type || 'Commander Deck',
    }))
    .filter((d) => d.fileName && d.name)
    .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || '') || a.name.localeCompare(b.name));

  try {
    fs.writeFileSync(PRECON_LIST_CACHE_FILE, JSON.stringify({ fetchedAt: Date.now(), decks }), 'utf8');
  } catch {
    // ignore cache write errors
  }
  return decks;
}

async function getPreconDeckData(fileName) {
  const safeName = fileName.replace(/[^A-Za-z0-9_\-]/g, '');
  if (!safeName) throw new Error('Invalid precon file name');
  ensureDataDir();
  if (!fs.existsSync(PRECON_DECK_CACHE_DIR)) {
    fs.mkdirSync(PRECON_DECK_CACHE_DIR, { recursive: true });
  }
  const cachePath = path.join(PRECON_DECK_CACHE_DIR, `${safeName}.json`);
  if (fs.existsSync(cachePath)) {
    try {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {
      // refetch
    }
  }

  const url = `https://mtgjson.com/api/v5/decks/${encodeURIComponent(safeName)}.json`;
  const resp = await fetch(url, { headers: SCRYFALL_HEADERS });
  if (!resp.ok) throw new Error(`Could not load precon decklist (${resp.status})`);
  const json = await resp.json();
  const data = json.data;
  if (!data) throw new Error('Precon decklist was empty');

  try {
    fs.writeFileSync(cachePath, JSON.stringify(data), 'utf8');
  } catch {
    // ignore cache write errors
  }
  return data;
}

app.get('/api/precons', async (_req, res) => {
  try {
    const decks = await getPreconList();
    res.json({ ok: true, decks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getPrimaryTypeLabel(typeLine) {
  const front = String(typeLine || '').split(' // ')[0].toLowerCase();
  if (front.includes('land')) return 'Lands';
  if (front.includes('creature')) return 'Creatures';
  if (front.includes('planeswalker')) return 'Planeswalkers';
  if (front.includes('instant')) return 'Instants';
  if (front.includes('sorcery')) return 'Sorceries';
  if (front.includes('artifact')) return 'Artifacts';
  if (front.includes('enchantment')) return 'Enchantments';
  if (front.includes('battle')) return 'Battles';
  return 'Other';
}

// Load a full Commander precon decklist with normalized Scryfall CardData + Archidekt cardMeta (for Precon Deconstruct What-If flow)
app.get('/api/precons/:fileName/cards', async (req, res) => {
  try {
    const safeName = String(req.params.fileName || '').replace(/[^A-Za-z0-9_\-]/g, '');
    if (!safeName) return res.status(400).json({ error: 'Invalid precon file name' });

    const cacheKey = `precon-cards:${safeName}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const data = await getPreconDeckData(safeName);
    const commanderRaw = Array.isArray(data.commander) ? data.commander : [];
    const mainRaw = Array.isArray(data.mainBoard) ? data.mainBoard : [];
    const allRaw = [
      ...commanderRaw.map((c) => ({ ...c, _isCommander: true })),
      ...mainRaw.map((c) => ({ ...c, _isCommander: false })),
    ];

    const uniqueIds = [
      ...new Set(allRaw.map((c) => c.identifiers?.scryfallId).filter(Boolean)),
    ];
    const scryfallById = new Map();
    const scryfallByName = new Map();

    for (let i = 0; i < uniqueIds.length; i += 75) {
      const chunk = uniqueIds.slice(i, i + 75).map((id) => ({ id }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          if (!norm) continue;
          scryfallById.set(norm.id, norm);
          scryfallByName.set(norm.name.toLowerCase(), norm);
          const front = norm.name.split(' // ')[0].trim().toLowerCase();
          if (front && !scryfallByName.has(front)) scryfallByName.set(front, norm);
        }
      }
      if (i + 75 < uniqueIds.length) await delay(85);
    }

    // Fallback by card name for any entry whose Scryfall UUID wasn't found
    const missingNames = [];
    for (const item of allRaw) {
      const sfId = item.identifiers?.scryfallId;
      const nLow = (item.name || '').toLowerCase();
      const frontLow = nLow.split(' // ')[0].trim();
      if ((!sfId || !scryfallById.has(sfId)) && nLow && !scryfallByName.has(nLow) && !scryfallByName.has(frontLow)) {
        missingNames.push(item.name);
      }
    }
    const uniqueMissing = [...new Set(missingNames)];
    for (let i = 0; i < uniqueMissing.length; i += 75) {
      const chunk = uniqueMissing.slice(i, i + 75).map((name) => ({ name }));
      const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
        method: 'POST',
        headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: chunk }),
      });
      if (sfRes.ok) {
        const sfData = await sfRes.json();
        for (const rawCard of sfData.data || []) {
          const norm = normalizeScryfallCard(rawCard);
          if (!norm) continue;
          scryfallById.set(norm.id, norm);
          scryfallByName.set(norm.name.toLowerCase(), norm);
          const front = norm.name.split(' // ')[0].trim().toLowerCase();
          if (front && !scryfallByName.has(front)) scryfallByName.set(front, norm);
        }
      }
      if (i + 75 < uniqueMissing.length) await delay(85);
    }

    // Fetch Archidekt prices & salt/bracket metadata for all resolved printings
    const resolvedIds = [...scryfallById.keys()];
    const now = Date.now();
    const missingMeta = resolvedIds.filter((uid) => {
      const c = archidektMetaCache[uid];
      return !c || now - (c.fetchedAt || 0) > ARCHIDEKT_META_TTL_MS;
    });
    if (missingMeta.length > 0) {
      await fetchArchidektMetaForUids(missingMeta).catch(() => {});
    }

    const cardMeta = {};
    for (const [uid, cardObj] of scryfallById.entries()) {
      const cachedMeta = archidektMetaCache[uid];
      if (cachedMeta) {
        applyArchidektPriceToCard(cardObj, cachedMeta);
        const { fetchedAt: _ts, priceFetchedAt: _pts, ...clean } = cachedMeta;
        cardMeta[uid] = clean;
      }
    }

    const cards = [];
    const unresolved = [];
    const mergedByKey = new Map();

    for (const item of allRaw) {
      const sfId = item.identifiers?.scryfallId || '';
      const nLow = (item.name || '').toLowerCase();
      const frontLow = nLow.split(' // ')[0].trim();
      const resolved =
        (sfId && scryfallById.get(sfId)) ||
        scryfallByName.get(nLow) ||
        scryfallByName.get(frontLow) ||
        null;

      if (!resolved) {
        unresolved.push(item.name || sfId || 'Unknown Card');
        continue;
      }

      const qty = Math.max(1, Number(item.count) || 1);
      const isCmdr = Boolean(item._isCommander);
      const isFoil = Boolean(item.isFoil);
      const mergeKey = `${resolved.id}:${isCmdr ? 'cmdr' : 'main'}:${isFoil ? 'foil' : 'reg'}`;
      const existing = mergedByKey.get(mergeKey);
      if (existing) {
        existing.quantity += qty;
      } else {
        const entry = {
          card: resolved,
          quantity: qty,
          isFoil,
          category: isCmdr ? 'Commander' : getPrimaryTypeLabel(resolved.typeLine),
          isCommander: isCmdr,
          isMaybeboard: false,
        };
        mergedByKey.set(mergeKey, entry);
        cards.push(entry);
      }
    }

    const firstCmdr = cards.find((c) => c.isCommander)?.card || cards[0]?.card || null;
    const payload = {
      ok: true,
      fileName: safeName,
      name: data.name || safeName,
      code: (data.code || '').toUpperCase(),
      releaseDate: data.releaseDate || '',
      coverArt: firstCmdr?.artCrop || firstCmdr?.imageNormal || '',
      cards,
      cardMeta,
      unresolved,
    };

    setCache(cacheKey, payload, 30 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('Precon cards load error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Atomically finalize a Precon Deconstruct & Giveaway:
// 1. Add kept precon cards into Collection (with optional per-card paid cost)
// 2. Deduct any replacement cards pulled from Collection for the giveaway deck
// 3. Optionally delete or mark-finalized the associated What-If deck
app.post('/api/vault/precon-deconstruct/finalize', (req, res) => {
  try {
    const {
      keptItems = [],
      removedCollectionItems = [],
      whatIfDeckId = null,
      deleteWhatIfDeck = false,
      archiveDeckPayload = null,
    } = req.body || {};

    const now = new Date().toISOString();
    let addedKeptCount = 0;
    let deductedReplacementCount = 0;

    // 1. Add kept precon cards into collection
    if (Array.isArray(keptItems)) {
      for (const item of keptItems) {
        if (!item?.card?.id) continue;
        const addNorm = Math.max(0, Math.floor(Number(item.quantity) || 0));
        const addFoil = Math.max(0, Math.floor(Number(item.foilQuantity) || 0));
        const totalAdd = addNorm + addFoil;
        if (totalAdd <= 0) continue;

        const unitPaid =
          item.purchasePriceUsd !== undefined &&
          item.purchasePriceUsd !== null &&
          Number.isFinite(Number(item.purchasePriceUsd)) &&
          Number(item.purchasePriceUsd) >= 0
            ? Math.round(Number(item.purchasePriceUsd) * 100) / 100
            : null;

        const existing = vault.collection[item.card.id];
        if (existing) {
          const prevNorm = Math.max(0, Number(existing.quantity) || 0);
          const prevFoil = Math.max(0, Number(existing.foilQuantity) || 0);
          const prevPrices = getExistingCopyPrices(existing);
          const normPrices = prevPrices.slice(0, prevNorm);
          const foilPrices = prevPrices.slice(prevNorm, prevNorm + prevFoil);

          for (let i = 0; i < addNorm; i++) normPrices.push(unitPaid);
          for (let i = 0; i < addFoil; i++) foilPrices.push(unitPaid);

          const nextCopyPrices = [...normPrices, ...foilPrices];
          const avg = computeAvgPurchasePrice(nextCopyPrices);

          vault.collection[item.card.id] = {
            ...existing,
            card: item.card,
            quantity: prevNorm + addNorm,
            foilQuantity: prevFoil + addFoil,
            copyPrices: nextCopyPrices,
            purchasePriceUsd: avg,
            updatedAt: now,
          };
        } else {
          const nextCopyPrices = Array.from({ length: totalAdd }, () => unitPaid);
          vault.collection[item.card.id] = {
            card: item.card,
            quantity: addNorm,
            foilQuantity: addFoil,
            copyPrices: nextCopyPrices,
            purchasePriceUsd: unitPaid,
            addedAt: now,
            updatedAt: now,
          };
        }
        addedKeptCount += totalAdd;
      }
    }

    // 2. Deduct replacement cards taken from the user's collection for the giveaway deck
    if (Array.isArray(removedCollectionItems)) {
      for (const rem of removedCollectionItems) {
        const cardId = String(rem?.cardId || '').trim();
        if (!cardId) continue;
        const existing = vault.collection[cardId];
        if (!existing) continue;

        let prevNorm = Math.max(0, Number(existing.quantity) || 0);
        let prevFoil = Math.max(0, Number(existing.foilQuantity) || 0);
        let needNorm = Math.max(0, Math.floor(Number(rem.quantity) || 0));
        let needFoil = Math.max(0, Math.floor(Number(rem.foilQuantity) || 0));

        // If requested normal copies exceed normal stock, overflow to foil (and vice-versa)
        let takeNorm = Math.min(prevNorm, needNorm);
        let takeFoil = Math.min(prevFoil, needFoil);
        const remNorm = needNorm - takeNorm;
        const remFoil = needFoil - takeFoil;
        if (remNorm > 0) {
          const extraFoil = Math.min(prevFoil - takeFoil, remNorm);
          takeFoil += extraFoil;
        }
        if (remFoil > 0) {
          const extraNorm = Math.min(prevNorm - takeNorm, remFoil);
          takeNorm += extraNorm;
        }

        const totalTaken = takeNorm + takeFoil;
        if (totalTaken <= 0) continue;

        const prevPrices = getExistingCopyPrices(existing);
        const normPrices = prevPrices.slice(0, prevNorm);
        const foilPrices = prevPrices.slice(prevNorm, prevNorm + prevFoil);
        const nextNormPrices = normPrices.slice(0, Math.max(0, prevNorm - takeNorm));
        const nextFoilPrices = foilPrices.slice(0, Math.max(0, prevFoil - takeFoil));
        const nextNorm = prevNorm - takeNorm;
        const nextFoil = prevFoil - takeFoil;

        if (nextNorm + nextFoil <= 0) {
          delete vault.collection[cardId];
        } else {
          const nextCopyPrices = [...nextNormPrices, ...nextFoilPrices];
          vault.collection[cardId] = {
            ...existing,
            quantity: nextNorm,
            foilQuantity: nextFoil,
            copyPrices: nextCopyPrices,
            purchasePriceUsd: computeAvgPurchasePrice(nextCopyPrices),
            updatedAt: now,
          };
        }
        deductedReplacementCount += totalTaken;
      }
    }

    // 3. Optionally update/delete or archive the What-If giveaway deck
    if (whatIfDeckId) {
      const idx = vault.decks.findIndex((d) => d.id === whatIfDeckId);
      if (idx !== -1) {
        if (deleteWhatIfDeck) {
          vault.decks.splice(idx, 1);
        } else {
          const target = vault.decks[idx];
          vault.decks[idx] = {
            ...target,
            preconDeconstruct: target.preconDeconstruct
              ? { ...target.preconDeconstruct, finalizedAt: now }
              : undefined,
            updatedAt: now,
          };
        }
      }
    } else if (archiveDeckPayload && !deleteWhatIfDeck && Array.isArray(archiveDeckPayload.cards)) {
      const newDeck = {
        id: crypto.randomUUID(),
        name: archiveDeckPayload.name || 'Precon Giveaway Deck',
        kind: 'sandbox',
        description: archiveDeckPayload.description || '',
        coverArt: archiveDeckPayload.coverArt || '',
        cards: archiveDeckPayload.cards,
        preconDeconstruct: archiveDeckPayload.preconDeconstruct
          ? { ...archiveDeckPayload.preconDeconstruct, finalizedAt: now }
          : undefined,
        createdAt: now,
        updatedAt: now,
      };
      vault.decks.unshift(newDeck);
    }

    saveVault(vault);
    res.json({
      ok: true,
      addedKeptCount,
      deductedReplacementCount,
      vault,
    });
  } catch (err) {
    console.error('Finalize precon deconstruct error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/precons/:fileName/match', async (req, res) => {
  try {
    const data = await getPreconDeckData(req.params.fileName);
    const rawList = [...(data.commander || []), ...(data.mainBoard || [])];

    // Build fast lookup indexes over current collection
    const byId = new Map();
    const byOracle = new Map();
    const byName = new Map();
    for (const entry of Object.values(vault.collection || {})) {
      const owned = (entry.quantity || 0) + (entry.foilQuantity || 0);
      if (owned <= 0) continue;
      byId.set(entry.card.id, entry);
      if (entry.card.oracleId) {
        if (!byOracle.has(entry.card.oracleId)) byOracle.set(entry.card.oracleId, []);
        byOracle.get(entry.card.oracleId).push(entry);
      }
      const nLower = (entry.card.name || '').toLowerCase();
      if (nLower) {
        if (!byName.has(nLower)) byName.set(nLower, []);
        byName.get(nLower).push(entry);
      }
    }

    const matchedByCardId = new Map();
    const unmatched = [];
    let totalPreconCards = 0;

    for (const item of rawList) {
      const count = Math.max(1, Number(item.count) || 1);
      totalPreconCards += count;
      const sfId = item.identifiers?.scryfallId || '';
      const oracleId = item.identifiers?.scryfallOracleId || '';
      const nameLower = (item.name || '').toLowerCase();
      const frontNameLower = nameLower.split(' // ')[0].trim();

      let colEntry = (sfId && byId.get(sfId)) || null;
      let matchType = colEntry ? 'exact' : '';

      if (!colEntry && oracleId && byOracle.has(oracleId)) {
        const list = byOracle.get(oracleId);
        // Prefer same setCode if owned
        colEntry =
          list.find((e) => (e.card.setCode || '').toUpperCase() === (item.setCode || '').toUpperCase()) ||
          list[0];
        matchType = 'oracle';
      }
      if (!colEntry && (byName.has(nameLower) || byName.has(frontNameLower))) {
        const list = byName.get(nameLower) || byName.get(frontNameLower);
        colEntry =
          list.find((e) => (e.card.setCode || '').toUpperCase() === (item.setCode || '').toUpperCase()) ||
          list[0];
        matchType = 'name';
      }

      if (colEntry) {
        const prev = matchedByCardId.get(colEntry.card.id);
        const ownedCount = (colEntry.quantity || 0) + (colEntry.foilQuantity || 0);
        const isBasic =
          /\bbasic\b/i.test(colEntry.card.typeLine || '') && /\bland\b/i.test(colEntry.card.typeLine || '');
        if (prev) {
          prev.preconCount += count;
        } else {
          matchedByCardId.set(colEntry.card.id, {
            cardId: colEntry.card.id,
            name: colEntry.card.name,
            setCode: colEntry.card.setCode,
            collectorNumber: colEntry.card.collectorNumber,
            preconCount: count,
            ownedCount,
            existingPaid:
              colEntry.purchasePriceUsd !== undefined && colEntry.purchasePriceUsd !== null
                ? colEntry.purchasePriceUsd
                : null,
            isBasicLand: isBasic,
            matchType,
          });
        }
      } else {
        unmatched.push({
          name: item.name || 'Unknown Card',
          count,
          setCode: item.setCode || '',
        });
      }
    }

    res.json({
      ok: true,
      deckName: data.name || req.params.fileName,
      code: data.code || '',
      releaseDate: data.releaseDate || '',
      totalPreconCards,
      matched: [...matchedByCardId.values()],
      unmatched,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/vault/collection/apply-precon-cost', (req, res) => {
  const { items, totalCost } = req.body || {};
  const cost = Number(totalCost);
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No matched cards selected to apply cost to' });
  }
  if (!Number.isFinite(cost) || cost < 0) {
    return res.status(400).json({ error: 'Valid total precon cost is required' });
  }

  // Sum total copies across the selected matched cards so even split sums to exact precon total
  let totalCopies = 0;
  const validItems = [];
  for (const it of items) {
    const entry = vault.collection[it.cardId];
    if (!entry) continue;
    const weight = Math.max(1, Math.floor(Number(it.preconCount) || 1));
    totalCopies += weight;
    validItems.push(entry);
  }

  if (validItems.length === 0 || totalCopies <= 0) {
    return res.status(400).json({ error: 'None of the selected cards exist in your collection' });
  }

  const perCardCost = Math.round((cost / totalCopies) * 10000) / 10000;
  const now = new Date().toISOString();
  for (const entry of validItems) {
    const totalOwned = (entry.quantity || 0) + (entry.foilQuantity || 0);
    entry.copyPrices = Array.from({ length: totalOwned }, () => perCardCost);
    entry.purchasePriceUsd = perCardCost;
    entry.updatedAt = now;
  }

  saveVault(vault);
  res.json({
    ok: true,
    updatedPrintings: validItems.length,
    totalCopies,
    perCardCost,
    collection: vault.collection,
  });
});

// ============================================================
// COMMANDER SPELLBOOK VERIFIED 2-CARD COMBOS
// ============================================================
const SPELLBOOK_CACHE_FILE = path.join(DATA_DIR, 'spellbook-combo-cache.json');
const SPELLBOOK_TTL_MS = 24 * 60 * 60 * 1000;

function loadSpellbookCache() {
  ensureDataDir();
  if (!fs.existsSync(SPELLBOOK_CACHE_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(SPELLBOOK_CACHE_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveSpellbookCache(store) {
  try {
    ensureDataDir();
    const tmp = SPELLBOOK_CACHE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store), 'utf8');
    atomicReplaceSync(tmp, SPELLBOOK_CACHE_FILE);
  } catch {
    // ignore cache write errors
  }
}

let spellbookCache = loadSpellbookCache();

function mapSpellbookVariant(v, deckNameSet) {
  const uses = Array.isArray(v.uses) ? v.uses : [];
  const allCards = uses.map((u) => u.card?.name || '').filter(Boolean);
  const inDeckCards = [];
  const missingCards = [];
  for (const name of allCards) {
    const low = name.toLowerCase();
    const front = low.split(' // ')[0].trim();
    if (deckNameSet.has(low) || deckNameSet.has(front)) {
      inDeckCards.push(name);
    } else {
      missingCards.push(name);
    }
  }
  const requiresText = Array.isArray(v.requires) && v.requires.length > 0
    ? v.requires.map((r) => r.template?.name || '').filter(Boolean).join(', ')
    : '';
  const prereqParts = [
    requiresText ? `Also requires: ${requiresText}` : '',
    String(v.otherPrerequisites || '').trim(),
  ].filter(Boolean);

  return {
    id: String(v.id || ''),
    cards: allCards,
    inDeckCards,
    missingCards,
    bracketTag: String(v.bracketTag || ''),
    produces: Array.isArray(v.produces)
      ? v.produces.map((p) => p.feature?.name || '').filter(Boolean)
      : [],
    prerequisites: prereqParts.join(' • ') || undefined,
    manaNeeded: String(v.manaNeeded || '').trim() || undefined,
    description: String(v.description || '').trim(),
    popularity: Number.isFinite(Number(v.popularity)) ? Number(v.popularity) : 0,
    url: v.id ? `https://commanderspellbook.com/combo/${encodeURIComponent(v.id)}/` : 'https://commanderspellbook.com/',
  };
}

app.post('/api/spellbook/combos', async (req, res) => {
  try {
    const main = Array.isArray(req.body?.main) ? req.body.main : [];
    const commanders = Array.isArray(req.body?.commanders) ? req.body.commanders : [];
    if (main.length === 0 && commanders.length === 0) {
      return res.json({ ok: true, combos: [], allIncluded: [], almostIncluded: [] });
    }

    const deckNameSet = new Set();
    for (const item of [...commanders, ...main]) {
      const n = String(item?.card || '').trim().toLowerCase();
      if (n) {
        deckNameSet.add(n);
        deckNameSet.add(n.split(' // ')[0].trim());
      }
    }

    const sig = [...commanders.map((c) => `C:${c.card}`), ...main.map((c) => c.card)]
      .sort()
      .join('|');
    const hash = 'v2:' + crypto.createHash('sha1').update(sig).digest('hex');

    const cached = spellbookCache[hash];
    if (cached && Date.now() - (cached.fetchedAt || 0) < SPELLBOOK_TTL_MS) {
      return res.json({
        ok: true,
        combos: cached.combos || [],
        allIncluded: cached.allIncluded || [],
        almostIncluded: cached.almostIncluded || [],
      });
    }

    const resp = await fetch('https://backend.commanderspellbook.com/find-my-combos/', {
      method: 'POST',
      headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ main, commanders }),
    });
    if (!resp.ok) {
      return res.json({ ok: true, combos: [], allIncluded: [], almostIncluded: [] });
    }

    const json = await resp.json();
    const includedRaw = Array.isArray(json.results?.included) ? json.results.included : [];
    const almostRaw = Array.isArray(json.results?.almostIncluded) ? json.results.almostIncluded : [];

    // 1. Strict 2-card self-contained combos (used by bracket calculator)
    const combos = includedRaw
      .filter(
        (v) =>
          Array.isArray(v.uses) &&
          v.uses.length === 2 &&
          (!Array.isArray(v.requires) || v.requires.length === 0)
      )
      .map((v) => mapSpellbookVariant(v, deckNameSet))
      .sort((a, b) => (b.popularity || 0) - (a.popularity || 0));

    // 2. All complete combos already in the deck (2-card, 3-card, 4+ card)
    const allIncluded = includedRaw
      .filter((v) => Array.isArray(v.uses) && v.uses.length >= 2)
      .map((v) => mapSpellbookVariant(v, deckNameSet))
      .sort((a, b) => a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0))
      .slice(0, 40);

    // 3. Good available combos (1 card away, color-identity-legal, no extra unspecified template requirements)
    const almostIncluded = almostRaw
      .filter(
        (v) =>
          Array.isArray(v.uses) &&
          v.uses.length >= 2 &&
          v.uses.length <= 4 &&
          (!Array.isArray(v.requires) || v.requires.length === 0)
      )
      .map((v) => mapSpellbookVariant(v, deckNameSet))
      .filter((c) => c.missingCards.length === 1 && c.inDeckCards.length >= 1)
      .sort((a, b) => a.cards.length - b.cards.length || (b.popularity || 0) - (a.popularity || 0))
      .slice(0, 36);

    // Batch-resolve all unique missing card names on Scryfall so the UI has images, prices & 1-click Add!
    const missingNames = [...new Set(almostIncluded.flatMap((c) => c.missingCards))].slice(0, 60);
    const resolvedByName = new Map();
    if (missingNames.length > 0) {
      for (let i = 0; i < missingNames.length; i += 75) {
        const chunk = missingNames.slice(i, i + 75).map((name) => ({ name }));
        try {
          const sfRes = await fetch('https://api.scryfall.com/cards/collection', {
            method: 'POST',
            headers: { ...SCRYFALL_HEADERS, 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifiers: chunk }),
          });
          if (sfRes.ok) {
            const sfJson = await sfRes.json();
            for (const rawCard of sfJson.data || []) {
              const norm = normalizeScryfallCard(rawCard);
              if (norm) {
                resolvedByName.set(norm.name.toLowerCase(), norm);
                resolvedByName.set(norm.name.split(' // ')[0].trim().toLowerCase(), norm);
              }
            }
          }
        } catch {
          // graceful fallback without images
        }
      }
    }

    for (const combo of almostIncluded) {
      combo.missingCardData = combo.missingCards
        .map((n) => resolvedByName.get(n.toLowerCase()) || resolvedByName.get(n.split(' // ')[0].trim().toLowerCase()))
        .filter(Boolean);
    }

    spellbookCache[hash] = { fetchedAt: Date.now(), combos, allIncluded, almostIncluded };
    saveSpellbookCache(spellbookCache);

    res.json({ ok: true, combos, allIncluded, almostIncluded });
  } catch (err) {
    console.error('Spellbook combos error:', err);
    res.json({ ok: true, combos: [], allIncluded: [], almostIncluded: [] });
  }
});

// ============================================================
// WHAT-IF DECK OPTIMIZATION SUGGESTIONS (Scryfall EDHREC + Synergy)
// ============================================================
const ROLE_SCRYFALL_QUERIES = {
  ramp: '(otag:ramp OR (t:artifact mv<=2 o:"add {") OR (o:"search your library for" o:"land" mv<=4)) -t:land',
  draw: '(otag:draw OR (o:"draw" o:"card" mv<=4)) -t:land',
  removal: '(otag:removal OR (o:"destroy target" mv<=3) OR (o:"exile target" mv<=3)) -t:land',
  wipes: '(otag:board-wipe OR o:"destroy all" OR o:"exile all") -t:land',
  protection: '(o:"hexproof" OR o:"indestructible" OR o:"counter target" OR o:"phase out") mv<=3 -t:land',
  lands: 't:land -t:basic',
};

const SYNERGY_THEME_PATTERNS = [
  { id: 'counters', label: '+1/+1 Counters', re: /\+1\/\+1 counter|proliferate|evolve|adapt|modular/i, query: '(o:"+1/+1 counter" OR o:"proliferate") -t:land' },
  { id: 'landfall', label: 'Landfall & Lands', re: /landfall|whenever a land|play an additional land|lands? from your graveyard/i, query: '(o:"landfall" OR o:"additional land" OR o:"whenever a land") -t:land' },
  { id: 'tokens', label: 'Tokens & Go-Wide', re: /create (?:a|an|two|three|x|that many) .*token|populate/i, query: '(o:"create" o:"token" OR o:"tokens you control") -t:land' },
  { id: 'artifacts', label: 'Artifacts Matter', re: /artifact|treasure|clue|food|affinity|improvise/i, query: '(t:artifact OR o:"artifact you control") mv<=4 -t:land' },
  { id: 'enchantments', label: 'Enchantress / Auras', re: /enchantment|constellation|aura|constellation/i, query: '(t:enchantment OR o:"whenever you cast an enchantment") mv<=4 -t:land' },
  { id: 'graveyard', label: 'Graveyard & Reanimator', re: /graveyard|mill|reanimate|return target creature card|unearth|delve|escape/i, query: '(o:"from your graveyard" OR o:"mill") mv<=4 -t:land' },
  { id: 'sacrifice', label: 'Sacrifice & Aristocrats', re: /sacrifice a|whenever .* dies|death trigger/i, query: '(o:"whenever a creature dies" OR o:"sacrifice a creature:") mv<=4 -t:land' },
  { id: 'spellslinger', label: 'Instant & Sorcery Spellslinger', re: /instant or sorcery|magecraft|prowess|storm/i, query: '(o:"instant or sorcery" OR o:"magecraft") mv<=4 -t:land' },
  { id: 'lifegain', label: 'Lifegain Synergy', re: /whenever you gain life|lifelink|you gain .* life/i, query: '(o:"whenever you gain life" OR o:"lifelink") mv<=4 -t:land' },
  { id: 'blink', label: 'Blink & ETB Flicker', re: /exile target .* return .* to the battlefield|enters the battlefield/i, query: '(o:"exile" o:"return" o:"battlefield") mv<=4 -t:land' },
  { id: 'voltron', label: 'Equipment & Voltron', re: /equip|equipped creature|enchanted creature|commander damage/i, query: '(t:equipment OR o:"equipped creature") mv<=3 -t:land' },
  { id: 'tribal_dragon', label: 'Dragon Kindred', re: /\bdragon/i, query: '(t:dragon OR o:"dragon") -t:land' },
  { id: 'tribal_elf', label: 'Elf Kindred', re: /\belf\b|\belves\b/i, query: '(t:elf OR o:"elf") mv<=4 -t:land' },
  { id: 'tribal_zombie', label: 'Zombie Kindred', re: /\bzombie/i, query: '(t:zombie OR o:"zombie") mv<=4 -t:land' },
  { id: 'tribal_vampire', label: 'Vampire Kindred', re: /\bvampire/i, query: '(t:vampire OR o:"vampire") mv<=4 -t:land' },
  { id: 'tribal_dino', label: 'Dinosaur Kindred', re: /\bdinosaur/i, query: '(t:dinosaur OR o:"dinosaur") -t:land' },
  { id: 'tribal_goblin', label: 'Goblin Kindred', re: /\bgoblin/i, query: '(t:goblin OR o:"goblin") mv<=4 -t:land' },
  { id: 'tribal_wizard', label: 'Wizard Kindred', re: /\bwizard/i, query: '(t:wizard OR o:"wizard") mv<=4 -t:land' },
  { id: 'tribal_angel', label: 'Angel Kindred', re: /\bangel/i, query: '(t:angel OR o:"angel") -t:land' },
];

app.post('/api/decks/optimize-suggestions', async (req, res) => {
  try {
    const colorIdentity = Array.isArray(req.body?.colorIdentity) ? req.body.colorIdentity : [];
    const commanderNames = Array.isArray(req.body?.commanderNames) ? req.body.commanderNames : [];
    const commanderOracleText = String(req.body?.commanderOracleText || '');
    const existingNames = Array.isArray(req.body?.existingNames) ? req.body.existingNames : [];
    const neededRoles = Array.isArray(req.body?.neededRoles) ? req.body.neededRoles : [];

    const existingSet = new Set(
      existingNames.flatMap((n) => {
        const low = String(n || '').toLowerCase().trim();
        return low ? [low, low.split(' // ')[0].trim()] : [];
      })
    );

    const idClause = colorIdentity.length > 0 ? `id<=${colorIdentity.join('').toLowerCase()}` : 'id:c';
    const baseFilter = `f:commander ${idClause} -is:digital -is:funny`;

    const fetchTopCards = async (extraQuery, limit = 8) => {
      const fullQ = `${baseFilter} ${extraQuery}`;
      const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(fullQ)}&unique=cards&order=edhrec`;
      const raw = await fetchScryfallJson(url);
      if (!raw || raw.notFound || !Array.isArray(raw.data)) return [];
      const out = [];
      for (const c of raw.data) {
        if (out.length >= limit) break;
        const norm = normalizeScryfallCard(c);
        if (!norm) continue;
        const low = norm.name.toLowerCase();
        const front = low.split(' // ')[0].trim();
        if (existingSet.has(low) || existingSet.has(front)) continue;
        out.push(norm);
      }
      return out;
    };

    const buckets = [];

    // 1. Fetch cards for each weak/needed deck role (Ramp, Draw, Removal, Wipes, Protection, Lands)
    for (const role of neededRoles.slice(0, 4)) {
      const roleQ = ROLE_SCRYFALL_QUERIES[role.id];
      if (!roleQ) continue;
      const cards = await fetchTopCards(roleQ, 8);
      if (cards.length > 0) {
        buckets.push({
          id: role.id,
          title: role.title,
          reason: role.reason,
          priority: role.priority || 'high',
          cards,
        });
      }
      await delay(65);
    }

    // 2. Detect Commander synergy themes and fetch tailored synergy upgrades!
    const combinedText = `${commanderNames.join(' ')} ${commanderOracleText}`;
    const matchedThemes = SYNERGY_THEME_PATTERNS.filter((t) => t.re.test(combinedText)).slice(0, 2);
    const detectedThemes = matchedThemes.map((t) => t.label);

    for (const theme of matchedThemes) {
      const cards = await fetchTopCards(theme.query, 8);
      if (cards.length > 0) {
        buckets.push({
          id: `synergy_${theme.id}`,
          title: `${theme.label} Synergy Upgrades`,
          reason: `High-impact Commander cards that directly amplify ${commanderNames[0] || 'your commander'}'s ${theme.label.toLowerCase()} game plan.`,
          priority: 'synergy',
          cards,
        });
      }
      await delay(65);
    }

    // 3. Always include a top Color-Identity Commander Staples bucket if fewer than 2 buckets matched
    if (buckets.length < 2) {
      const staples = await fetchTopCards('-t:land mv<=4', 8);
      if (staples.length > 0) {
        buckets.push({
          id: 'staples',
          title: 'Top Commander Staples In Your Colors',
          reason: 'Proven high-efficiency cards legal in your commander\'s color identity.',
          priority: 'medium',
          cards: staples,
        });
      }
    }

    res.json({ ok: true, buckets, detectedThemes });
  } catch (err) {
    console.error('Deck optimize suggestions error:', err);
    res.status(500).json({ error: err.message || 'Could not generate optimization suggestions' });
  }
});

// =========================================================================
// BATTLE ARENA (SERVER-SIDE IRONSMITH WORKER THREAD — 0 MB CLIENT WASM!)
// =========================================================================
const ARENA_WEB_DIR = path.join(ROOT_DIR, 'arena', 'web');
const ARENA_VENDOR_DIR = path.join(ARENA_WEB_DIR, 'vendor', 'ironsmith');
const ARENA_WASM_FILE = path.join(ARENA_VENDOR_DIR, 'engine_bg.wasm');
const ARENA_WASM_GZ_FILE = path.join(ARENA_VENDOR_DIR, 'engine_bg.wasm.gz');
const ARENA_VERSION_FILE = path.join(ARENA_VENDOR_DIR, '.version');
const ARENA_WORKER_SCRIPT = path.join(__dirname, 'arenaWorker.mjs');

let arenaWorker = null;
let arenaWorkerReadyPromise = null;
let arenaReqSeq = 0;
const arenaPendingReqs = new Map();

function isArenaEngineInstalled() {
  return (
    fs.existsSync(ARENA_WORKER_SCRIPT) &&
    (fs.existsSync(ARENA_WASM_FILE) || fs.existsSync(ARENA_WASM_GZ_FILE))
  );
}

function resetArenaWorker(reason) {
  for (const [, p] of arenaPendingReqs) {
    p.reject(new Error(reason || 'Arena worker restarted'));
  }
  arenaPendingReqs.clear();
  arenaWorker = null;
  arenaWorkerReadyPromise = null;
}

function ensureArenaWorker() {
  if (!isArenaEngineInstalled()) {
    return Promise.reject(new Error('Battle Arena engine not installed. Run "npm run arena:setup" on the server.'));
  }
  if (arenaWorkerReadyPromise) return arenaWorkerReadyPromise;

  arenaWorkerReadyPromise = new Promise((resolve, reject) => {
    try {
      const w = new WorkerThread(ARENA_WORKER_SCRIPT, {
        workerData: { port: PORT, arenaWebDir: ARENA_WEB_DIR },
        execArgv: [],
      });
      arenaWorker = w;
      let booted = false;

      w.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.kind === 'ready') {
          booted = true;
          resolve(w);
          return;
        }
        const pending = arenaPendingReqs.get(msg.id);
        if (pending) {
          arenaPendingReqs.delete(msg.id);
          pending.resolve(msg.res);
        }
      });

      w.on('error', (err) => {
        console.error('[ArenaWorker] Error:', err);
        const msg = err instanceof Error ? err.message : String(err);
        if (!booted) reject(new Error(msg));
        resetArenaWorker(msg);
      });

      w.on('exit', (code) => {
        if (code !== 0) {
          console.error(`[ArenaWorker] Exited with code ${code}`);
        }
        if (!booted) reject(new Error(`Arena worker exited with code ${code}`));
        resetArenaWorker(`Arena worker exited (${code})`);
      });
    } catch (err) {
      resetArenaWorker(err instanceof Error ? err.message : String(err));
      reject(err);
    }
  });

  return arenaWorkerReadyPromise;
}

async function callArenaWorker(reqPayload, siteUrl) {
  const w = await ensureArenaWorker();
  const id = ++arenaReqSeq;
  return new Promise((resolve, reject) => {
    arenaPendingReqs.set(id, { resolve, reject });
    w.postMessage({ id, req: reqPayload, siteUrl });
  });
}

app.get('/api/arena/status', (req, res) => {
  const ready = isArenaEngineInstalled();
  let version = '1.0.4';
  if (ready && fs.existsSync(ARENA_VERSION_FILE)) {
    try {
      version = fs.readFileSync(ARENA_VERSION_FILE, 'utf8').trim() || version;
    } catch {
      // ignore version read error
    }
  }
  // Pre-warm the server-side Arena worker in the background when user opens the Arena tab (~375ms)
  if (ready && String(req.query.warm || '') === '1') {
    void ensureArenaWorker().catch(() => {});
  }
  return res.json({
    ok: true,
    ready,
    engine: 'ironsmith-server',
    mode: 'server',
    workerWarm: Boolean(arenaWorker),
    version,
    arenaUrl: '/arena/',
  });
});

// =============================================================================
// HEADLESS COMMANDER GAUNTLET SIMULATOR (Multi-Worker Ironsmith Benchmark)
// =============================================================================
const gauntletManager = new GauntletManager({
  arenaWebDir: ARENA_WEB_DIR,
  isArenaReady: isArenaEngineInstalled,
});

app.get('/api/arena/gauntlet/archetypes', (_req, res) => {
  try {
    const info = gauntletManager.getInfo();
    return res.json({ ok: true, ...info });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load gauntlet archetypes.' });
  }
});

app.post('/api/arena/gauntlet/start', async (req, res) => {
  try {
    const body = req.body || {};
    const deckName = String(body.deckName || 'Commander Deck').trim();
    const cards = Array.isArray(body.cards) ? body.cards : [];
    const gamesPerArchetype = Number(body.gamesPerArchetype) || 5;
    const archetypeIds = Array.isArray(body.archetypeIds) ? body.archetypeIds : null;
    const engineMode = body.engineMode === 'wasm' ? 'wasm' : 'fast';

    if (cards.length < 15) {
      return res.status(400).json({ error: 'Deck needs at least 15 cards to simulate in the Gauntlet.' });
    }

    const started = await gauntletManager.startJob({
      deckName,
      cards,
      gamesPerArchetype,
      archetypeIds,
      engineMode,
    });
    return res.json(started);
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Could not start gauntlet simulation.' });
  }
});

app.get('/api/arena/gauntlet/status/:jobId', (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  const status = gauntletManager.getJobStatus(jobId);
  if (!status) {
    return res.status(404).json({ error: 'Gauntlet simulation job not found or expired.' });
  }
  return res.json(status);
});

app.post('/api/arena/gauntlet/cancel/:jobId', (req, res) => {
  const jobId = String(req.params.jobId || '').trim();
  const cancelled = gauntletManager.cancelJob(jobId);
  return res.json({ ok: true, cancelled });
});

// Server-side Battle Arena HTTP+JSON API proxy -> dedicated Node worker thread (keeps Express 100% responsive!)
app.all(/^\/api\/arena\/engine(\/.*)?$/, async (req, res) => {
  try {
    const subPath = req.path.replace(/^\/api\/arena\/engine/, '') || '/';
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      const low = k.toLowerCase();
      // Never forward the site's HTTP Basic Auth header into the Arena engine worker
      if (low === 'authorization' && /^basic\s+/i.test(String(v || ''))) continue;
      if (typeof v === 'string') headers[low] = v;
      else if (Array.isArray(v)) headers[low] = v.join(', ');
    }
    const query = {};
    for (const [k, v] of Object.entries(req.query || {})) {
      if (typeof v === 'string') query[k] = v;
      else if (Array.isArray(v) && typeof v[0] === 'string') query[k] = v[0];
    }
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`).split(',')[0].trim();
    const siteUrl = `${proto}://${host}/arena`;

    const out = await callArenaWorker(
      {
        method: req.method.toUpperCase(),
        path: subPath,
        query,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? null : req.body ?? null,
      },
      siteUrl
    );

    const status = Number(out?.status) || 200;
    if (out?.headers && typeof out.headers === 'object') {
      for (const [hk, hv] of Object.entries(out.headers)) {
        if (hv != null) res.setHeader(hk, String(hv));
      }
    }
    if (status === 302 && out?.headers?.Location) {
      return res.redirect(302, String(out.headers.Location));
    }
    if (status === 204) {
      return res.status(204).end();
    }
    if (out?.type) {
      res.setHeader('Content-Type', String(out.type));
      return res.status(status).send(out.body ?? '');
    }
    return res.status(status).json(out?.body ?? {});
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Server Arena engine error' });
  }
});

// Dynamic /arena/config.json: tells shim.js to run Battle Arena on the server (0 MB browser WASM!)
app.get('/arena/config.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    server_mode: isArenaEngineInstalled(),
    server_api_base: '/api/arena/engine',
    enable_p2p: false,
  });
});

// Same-origin Archidekt deck JSON proxy so Battle Arena can load Archidekt links from any domain (avoids CORS)
app.get('/api/arena/archidekt', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!/^\d{1,12}$/.test(id)) {
    return res.status(400).json({ error: 'Valid numeric Archidekt deck id is required.' });
  }
  const cacheKey = `arena:archidekt:${id}`;
  const cached = getCache(cacheKey);
  if (cached) return res.json(cached);
  try {
    const r = await fetch(`https://archidekt.com/api/decks/${id}/`, {
      headers: { ...SCRYFALL_HEADERS, Accept: 'application/json' },
    });
    if (!r.ok) {
      return res.status(r.status).json({ error: `Archidekt returned HTTP ${r.status} for deck ${id}` });
    }
    const data = await r.json();
    setCache(cacheKey, data, 10 * 60 * 1000);
    return res.json(data);
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Could not reach Archidekt.' });
  }
});

// Redirect ONLY exact /arena (no trailing slash) -> /arena/ so relative assets resolve cleanly without looping!
app.use((req, res, next) => {
  if (req.originalUrl === '/arena') {
    return res.redirect(302, '/arena/');
  }
  return next();
});

// Fast pre-compressed WASM delivery (streams ~7 MB .wasm.gz at 0% CPU with immutable browser caching)
app.get('/arena/vendor/ironsmith/engine_bg.wasm', (req, res, next) => {
  if (
    /\bgzip\b/i.test(String(req.headers['accept-encoding'] || '')) &&
    fs.existsSync(ARENA_WASM_GZ_FILE)
  ) {
    res.setHeader('Content-Type', 'application/wasm');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.sendFile(ARENA_WASM_GZ_FILE);
  }
  return next();
});

// Serve browser-native Ironsmith Battle Arena static files behind VAULT_PASSWORD
if (fs.existsSync(ARENA_WEB_DIR)) {
  app.use(
    '/arena/vendor',
    express.static(path.join(ARENA_WEB_DIR, 'vendor'), {
      maxAge: '1y',
      immutable: true,
    })
  );
  app.use(
    '/arena',
    express.static(ARENA_WEB_DIR, {
      maxAge: '5m',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('config.json')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
}

// Production static files serving (immutable long-term cache for Vite hashed /assets/*, no-cache for index.html)
const distDir = path.join(ROOT_DIR, 'dist');
function attachStaticFrontend() {
  if (fs.existsSync(distDir)) {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use(
        '/assets',
        express.static(assetsDir, {
          maxAge: '1y',
          immutable: true,
          fallthrough: false,
        })
      );
    }
    app.use(
      express.static(distDir, {
        maxAge: '1h',
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('/{*splat}', (req, res) => {
      if (req.path.startsWith('/assets/')) {
        return res.status(404).end();
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
}

export function startServer({ port = PORT, serveStatic = false } = {}) {
  if (serveStatic) {
    attachStaticFrontend();
  }
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`My MTG Collection server running at http://localhost:${actualPort}`);
      resolve({ server, port: actualPort });
    });
    server.on('error', reject);
  });
}

// Run directly when launched from CLI (`node server/index.js` or `node server/index.js --prod`)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const serveStatic = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
  if (serveStatic) {
    attachStaticFrontend();
  }
  const host = process.env.HOST || (serveStatic ? '0.0.0.0' : '127.0.0.1');
  app.listen(PORT, host, () => {
    console.log(
      `My MTG Collection server running at http://${host}:${PORT}${VAULT_PASSWORD ? ' (password-protected)' : ''}`
    );
  });
}

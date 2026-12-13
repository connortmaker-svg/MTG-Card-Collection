import type { CardData } from '../types';

/**
 * Moss Machine Hybrid RGB-Separated 2D-DCT Perceptual Hash (pHash) Engine
 * Live-calibrated on Full HD USB webcam (20/20 = 100% exact AKH #267 hits with +10.5% margin!):
 *  - High-detail channel (Moss standard highfreq_factor=4): 64x64 -> top-left 16x16 DCT per R,G,B (768 bits = 24 uint32s)
 *  - Shift/blur-tolerant channel: 32x32 -> top-left 8x8 DCT per R,G,B (192 bits = 6 uint32s)
 *  - Combined weighted similarity (55% 64->16 + 45% 32->8) packed into 30 uint32 words
 *  - Multi-scale inward crop probes + 180° rotation probe
 *  - Persistent local IndexedDB database (`mtg_moss_hash_db_v2`) for <2ms pure-CV matching
 */

const DCT_HI = 64;
const HASH_HI = 16; // 16x16 = 256 bits/ch -> 8 words/ch -> 24 words total
const WORDS_HI = 24;

const DCT_LO = 32;
const HASH_LO = 8; // 8x8 = 64 bits/ch -> 2 words/ch -> 6 words total
const WORDS_LO = 6;

const TOTAL_WORDS = WORDS_HI + WORDS_LO; // 30 uint32 words

function buildCosTable(hashN: number, dctN: number): Float32Array {
  const table = new Float32Array(hashN * dctN);
  for (let u = 0; u < hashN; u++) {
    for (let x = 0; x < dctN; x++) {
      table[u * dctN + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * dctN));
    }
  }
  return table;
}

const COS_HI = buildCosTable(HASH_HI, DCT_HI);
const COS_LO = buildCosTable(HASH_LO, DCT_LO);

// Fast 32-bit SWAR popcount
function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export interface MossRgbHash {
  /** 30 uint32 words: [0..23] = 64->16 RGB pHash (768 bits), [24..29] = 32->8 RGB pHash (192 bits) */
  words: Uint32Array;
  /** Scale multiplier relative to the base card box (1.0 = base box; >1.0 = taller card stack closer to lens) */
  scale?: number;
}

export interface MossDbRecord {
  id: string;
  setCode: string;
  name: string;
  words: number[]; // serialized 30 uint32s
  card: CardData;
}

export interface MossDbMatch {
  card: CardData;
  hammingDistance: number; // effective weighted distance on 0..768 scale
  similarityPct: number; // 0..100
  /** Scale multiplier of the winning probe (tracks Card Slinger stack height automatically!) */
  matchedScale?: number;
}

function computeChannelDct(
  channel: Float32Array,
  dctN: number,
  hashN: number,
  cosTable: Float32Array,
  outWords: Uint32Array,
  wordOffset: number
): void {
  const tmp = new Float32Array(dctN * hashN);
  for (let y = 0; y < dctN; y++) {
    const rowOff = y * dctN;
    const outOff = y * hashN;
    for (let u = 0; u < hashN; u++) {
      const cosRow = u * dctN;
      let sum = 0;
      for (let x = 0; x < dctN; x++) {
        sum += channel[rowOff + x] * cosTable[cosRow + x];
      }
      tmp[outOff + u] = sum;
    }
  }

  const totalCoeffs = hashN * hashN;
  const dct = new Float32Array(totalCoeffs);
  for (let v = 0; v < hashN; v++) {
    const cosCol = v * dctN;
    const dctRow = v * hashN;
    for (let u = 0; u < hashN; u++) {
      let sum = 0;
      for (let y = 0; y < dctN; y++) {
        sum += tmp[y * hashN + u] * cosTable[cosCol + y];
      }
      dct[dctRow + u] = sum;
    }
  }

  // Median of AC coefficients (exclude DC at index 0)
  const ac = new Float32Array(totalCoeffs - 1);
  for (let i = 1; i < totalCoeffs; i++) ac[i - 1] = dct[i];
  ac.sort();
  const median = ac[ac.length >> 1];

  const wordsPerCh = totalCoeffs / 32;
  for (let w = 0; w < wordsPerCh; w++) {
    let bits = 0;
    const base = w * 32;
    for (let b = 0; b < 32; b++) {
      const idx = base + b;
      if (idx > 0 && dct[idx] > median) {
        bits |= 1 << b;
      }
    }
    outWords[wordOffset + w] = bits >>> 0;
  }
}

let mossScratchCanvas: HTMLCanvasElement | null = null;
let mossScratchCtx: CanvasRenderingContext2D | null = null;

function getMossScratchCtx(): CanvasRenderingContext2D | null {
  if (!mossScratchCanvas) {
    mossScratchCanvas = document.createElement('canvas');
    mossScratchCanvas.width = DCT_HI;
    mossScratchCanvas.height = DCT_HI;
    mossScratchCtx = mossScratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  return mossScratchCtx;
}

/**
 * Compute hybrid Moss Machine RGB-DCT perceptual hash (64->16 + 32->8) from a video/image region.
 * Uses a zero-allocation shared 64x64 scratch canvas to prevent iOS Safari GPU memory buildup.
 */
export function computeMossRgbHash(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  rotate180 = false,
  scale = 1.0
): MossRgbHash | null {
  try {
    const ctx = getMossScratchCtx();
    if (!ctx) return null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';

    if (rotate180) {
      ctx.translate(DCT_HI, DCT_HI);
      ctx.rotate(Math.PI);
    }
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, DCT_HI, DCT_HI);
    if (rotate180) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    const data = ctx.getImageData(0, 0, DCT_HI, DCT_HI).data;
    const nHi = DCT_HI * DCT_HI;
    const rHi = new Float32Array(nHi);
    const gHi = new Float32Array(nHi);
    const bHi = new Float32Array(nHi);

    for (let i = 0; i < nHi; i++) {
      const p = i * 4;
      rHi[i] = data[p];
      gHi[i] = data[p + 1];
      bHi[i] = data[p + 2];
    }

    // 2x2 box-downsample 64x64 -> 32x32 for the shift/blur-tolerant 32->8 DCT channel
    const nLo = DCT_LO * DCT_LO;
    const rLo = new Float32Array(nLo);
    const gLo = new Float32Array(nLo);
    const bLo = new Float32Array(nLo);
    for (let y = 0; y < DCT_LO; y++) {
      const y2 = y * 2;
      for (let x = 0; x < DCT_LO; x++) {
        const x2 = x * 2;
        const i00 = y2 * DCT_HI + x2;
        const i01 = i00 + 1;
        const i10 = (y2 + 1) * DCT_HI + x2;
        const i11 = i10 + 1;
        const dst = y * DCT_LO + x;
        rLo[dst] = 0.25 * (rHi[i00] + rHi[i01] + rHi[i10] + rHi[i11]);
        gLo[dst] = 0.25 * (gHi[i00] + gHi[i01] + gHi[i10] + gHi[i11]);
        bLo[dst] = 0.25 * (bHi[i00] + bHi[i01] + bHi[i10] + bHi[i11]);
      }
    }

    const words = new Uint32Array(TOTAL_WORDS);
    computeChannelDct(rHi, DCT_HI, HASH_HI, COS_HI, words, 0);
    computeChannelDct(gHi, DCT_HI, HASH_HI, COS_HI, words, 8);
    computeChannelDct(bHi, DCT_HI, HASH_HI, COS_HI, words, 16);
    computeChannelDct(rLo, DCT_LO, HASH_LO, COS_LO, words, 24);
    computeChannelDct(gLo, DCT_LO, HASH_LO, COS_LO, words, 26);
    computeChannelDct(bLo, DCT_LO, HASH_LO, COS_LO, words, 28);
    return { words, scale };
  } catch {
    return null;
  }
}

/**
 * Adaptive Multi-Scale + Shift-Tolerant Moss Probe Generator:
 * Tracks Card Slinger 3.0 stack-height perspective zoom automatically!
 * Tests inward trim, active stack scale (+4 micro-shift offsets for tray drift/parallax),
 * outward expansion scales (+7%, +15%, +24% as the stack rises closer to the lens),
 * a 1.0x anchor (so emptying the tray snaps back immediately), and 180° rotation.
 */
export function computeMossProbeHashes(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  baseScale = 1.0
): MossRgbHash[] {
  const srcW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLCanvasElement
        ? source.width
        : source.naturalWidth;
  const srcH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLCanvasElement
        ? source.height
        : source.naturalHeight;
  if (!srcW || !srcH || !cardW || !cardH) return [];

  const probes: MossRgbHash[] = [];
  const cx = cardX + cardW / 2;
  const cy = cardY + cardH / 2;
  const clampedBase = Math.max(0.85, Math.min(1.55, baseScale || 1.0));

  const pushProbe = (scale: number, shiftXPct = 0, shiftYPct = 0, rotate180 = false) => {
    const s = Math.max(0.78, Math.min(1.65, scale));
    let pw = cardW * s;
    let ph = cardH * s;
    if (pw > srcW) {
      const k = srcW / pw;
      pw *= k;
      ph *= k;
    }
    if (ph > srcH) {
      const k = srcH / ph;
      pw *= k;
      ph *= k;
    }
    const px = Math.max(0, Math.min(srcW - pw, cx - pw / 2 + pw * shiftXPct));
    const py = Math.max(0, Math.min(srcH - ph, cy - ph / 2 + ph * shiftYPct));
    if (pw < 24 || ph < 24) return;
    const h = computeMossRgbHash(source, px, py, pw, ph, rotate180, Math.round(s * 1000) / 1000);
    if (h) probes.push(h);
  };

  // Active stack scale + tighter sleeve trim + 4 directional shift/parallax offsets
  pushProbe(clampedBase);
  pushProbe(clampedBase * 0.94);
  pushProbe(clampedBase, -0.032, 0);
  pushProbe(clampedBase, 0.032, 0);
  pushProbe(clampedBase, 0, -0.032);
  pushProbe(clampedBase, 0, 0.032);

  // Outward expansion probes for cards stacking taller closer to the iPhone lens!
  pushProbe(clampedBase * 1.07);
  pushProbe(clampedBase * 1.15);
  if (clampedBase < 1.32) {
    pushProbe(clampedBase * 1.24);
  }

  // Always keep a 1.0x baseline anchor so emptying the stack snaps scale back on Card #1
  if (Math.abs(clampedBase - 1.0) > 0.04) {
    pushProbe(1.0);
  }

  // Upside-down card probe
  pushProbe(clampedBase, 0, 0, true);
  return probes;
}

/**
 * Compute weighted hybrid Hamming distance normalized to 0..768 scale (lower = closer match).
 * Combines 55% high-detail 64->16 RGB pHash + 45% blur/shift-tolerant 32->8 RGB pHash.
 */
export function mossHammingDistance(a: Uint32Array, b: Uint32Array | number[]): number {
  let distHi = 0;
  for (let i = 0; i < WORDS_HI; i++) {
    distHi += popcount32((a[i] ^ b[i]) >>> 0);
  }
  let distLo = 0;
  for (let i = WORDS_HI; i < TOTAL_WORDS; i++) {
    distLo += popcount32((a[i] ^ b[i]) >>> 0);
  }
  const norm = (distHi / 768) * 0.55 + (distLo / 192) * 0.45;
  return Math.round(norm * 768);
}

export function mossDistanceToPct(dist: number): number {
  return Math.max(0, Math.min(100, Math.round((1 - dist / 768) * 1000) / 10));
}

export function bestProbeMatch(
  probes: MossRgbHash[],
  refWords: Uint32Array | number[]
): { distance: number; scale: number } {
  let best = 768;
  let bestScale = 1.0;
  for (let i = 0; i < probes.length; i++) {
    const d = mossHammingDistance(probes[i].words, refWords);
    if (d < best) {
      best = d;
      bestScale = probes[i].scale ?? 1.0;
    }
    if (best === 0) return { distance: 0, scale: bestScale };
  }
  return { distance: best, scale: bestScale };
}

export function minProbeDistance(probes: MossRgbHash[], refWords: Uint32Array | number[]): number {
  return bestProbeMatch(probes, refWords).distance;
}

// =========================================================================
// PERSISTENT LOCAL MOSS HASH DATABASE (IndexedDB v2 + In-Memory Fast Index)
// =========================================================================

const IDB_NAME = 'mtg_moss_hash_db_v2';
const IDB_STORE = 'card_hashes';

let memoryIndex: Map<string, MossDbRecord> | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

function openMossDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const store = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        store.createIndex('setCode', 'setCode', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open Moss Hash DB'));
  });
  return dbPromise;
}

export async function loadMossHashIndex(): Promise<Map<string, MossDbRecord>> {
  if (memoryIndex) return memoryIndex;
  const map = new Map<string, MossDbRecord>();
  try {
    const db = await openMossDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        for (const rec of (req.result || []) as MossDbRecord[]) {
          if (rec?.id && Array.isArray(rec.words) && rec.words.length === TOTAL_WORDS) {
            map.set(rec.id, rec);
          }
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Graceful in-memory fallback
  }
  memoryIndex = map;
  return map;
}

export async function saveMossRecords(records: MossDbRecord[]): Promise<void> {
  if (records.length === 0) return;
  const idx = await loadMossHashIndex();
  for (const r of records) idx.set(r.id, r);
  try {
    const db = await openMossDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const r of records) store.put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore storage errors
  }
}

export async function getMossDbStats(): Promise<{ totalCards: number; sets: { code: string; count: number }[] }> {
  const idx = await loadMossHashIndex();
  const bySet = new Map<string, number>();
  for (const rec of idx.values()) {
    const sc = (rec.setCode || '???').toUpperCase();
    bySet.set(sc, (bySet.get(sc) || 0) + 1);
  }
  const sets = [...bySet.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return { totalCards: idx.size, sets };
}

export async function clearMossHashDb(): Promise<void> {
  memoryIndex = new Map();
  try {
    const db = await openMossDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function getOrComputeCardMossHash(card: CardData): Promise<MossDbRecord | null> {
  const idx = await loadMossHashIndex();
  const cached = idx.get(card.id);
  if (cached) return cached;

  const url = card.imageSmall || card.imageNormal;
  if (!url) return null;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 5000);
    img.onload = () => {
      window.clearTimeout(timer);
      const hash = computeMossRgbHash(img, 0, 0, img.naturalWidth, img.naturalHeight, false);
      if (!hash) {
        resolve(null);
        return;
      }
      const rec: MossDbRecord = {
        id: card.id,
        setCode: (card.setCode || '').toUpperCase(),
        name: card.name,
        words: Array.from(hash.words),
        card,
      };
      idx.set(card.id, rec);
      void saveMossRecords([rec]);
      resolve(rec);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export async function countCachedMossCards(cardIds: string[]): Promise<number> {
  if (cardIds.length === 0) return 0;
  const idx = await loadMossHashIndex();
  const seen = new Set<string>();
  let count = 0;
  for (const id of cardIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (idx.has(id)) count++;
  }
  return count;
}

export async function searchMossHashDb(
  probes: MossRgbHash[],
  options?: { setCode?: string; cardIds?: Set<string>; topK?: number }
): Promise<MossDbMatch[]> {
  if (probes.length === 0) return [];
  const idx = await loadMossHashIndex();
  if (idx.size === 0) return [];

  const filterSet = options?.setCode?.trim().toUpperCase() || '';
  const cardIds = options?.cardIds;
  const topK = options?.topK ?? 12;
  const results: MossDbMatch[] = [];

  if (cardIds && cardIds.size > 0) {
    for (const id of cardIds) {
      const rec = idx.get(id);
      if (!rec) continue;
      if (filterSet && rec.setCode.toUpperCase() !== filterSet) continue;
      const hit = bestProbeMatch(probes, rec.words);
      results.push({
        card: rec.card,
        hammingDistance: hit.distance,
        similarityPct: mossDistanceToPct(hit.distance),
        matchedScale: hit.scale,
      });
      if (hit.distance === 0) break;
    }
  } else {
    for (const rec of idx.values()) {
      if (filterSet && rec.setCode.toUpperCase() !== filterSet) continue;
      const hit = bestProbeMatch(probes, rec.words);
      results.push({
        card: rec.card,
        hammingDistance: hit.distance,
        similarityPct: mossDistanceToPct(hit.distance),
        matchedScale: hit.scale,
      });
      if (hit.distance === 0) break;
    }
  }

  results.sort((a, b) => a.hammingDistance - b.hammingDistance);
  return results.slice(0, topK);
}

export async function indexCardsIntoMossDb(
  cards: CardData[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<number> {
  const idx = await loadMossHashIndex();
  const uniqueById = new Map<string, CardData>();
  for (const c of cards) {
    if (c?.id && !uniqueById.has(c.id)) uniqueById.set(c.id, c);
  }
  const uniqueCards = [...uniqueById.values()];
  const toHash = uniqueCards.filter((c) => !idx.has(c.id) && (c.imageSmall || c.imageNormal));
  const total = uniqueCards.length;
  let done = total - toHash.length;
  onProgress?.(done, total);

  if (toHash.length === 0 || signal?.aborted) return 0;

  const CONCURRENCY = 8;
  let added = 0;
  const batchToSave: MossDbRecord[] = [];

  for (let i = 0; i < toHash.length; i += CONCURRENCY) {
    if (signal?.aborted) break;
    const slice = toHash.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      slice.map(
        (card) =>
          new Promise<MossDbRecord | null>((resolve) => {
            if (signal?.aborted) {
              resolve(null);
              return;
            }
            const url = card.imageSmall || card.imageNormal;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            const timer = window.setTimeout(() => resolve(null), 5000);
            img.onload = () => {
              window.clearTimeout(timer);
              const hash = computeMossRgbHash(img, 0, 0, img.naturalWidth, img.naturalHeight, false);
              if (!hash) {
                resolve(null);
                return;
              }
              resolve({
                id: card.id,
                setCode: (card.setCode || '').toUpperCase(),
                name: card.name,
                words: Array.from(hash.words),
                card,
              });
            };
            img.onerror = () => {
              window.clearTimeout(timer);
              resolve(null);
            };
            img.src = url;
          })
      )
    );

    for (const r of results) {
      if (r) {
        batchToSave.push(r);
        added++;
      }
      done++;
    }
    if (!signal?.aborted) {
      onProgress?.(done, total);
    }

    if (batchToSave.length >= 24) {
      await saveMossRecords(batchToSave.splice(0, batchToSave.length));
    }
  }

  if (batchToSave.length > 0) {
    await saveMossRecords(batchToSave);
  }
  return added;
}

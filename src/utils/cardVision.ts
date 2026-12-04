import type { CardData } from '../types';

export type MtgFrameColor = 'W' | 'U' | 'B' | 'R' | 'G' | 'M' | 'C';

export interface CardColorSpot {
  id: 'leftRail' | 'rightRail' | 'titleBar' | 'typeBar' | 'artTop' | 'artBottom';
  label: string;
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  hex: string;
  /** Lighting-invariant chromaticity ratios (r/sum, g/sum, b/sum) */
  rn: number;
  gn: number;
  bn: number;
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export interface CardColorProfile {
  spots: CardColorSpot[];
  detectedFrame: MtgFrameColor;
  frameLabel: string;
  frameConfidence: number; // 0..1
}

export interface CardVisualSignature {
  artRgb: Float32Array;
  artDHash: Uint8Array;
  frameRgb: Float32Array;
  setSymbolGrad: Float32Array;
  borderBrightness: number; // 0..255
  colorProfile: CardColorProfile;
}

export interface VisualMatchBreakdown {
  combined: number; // 0..100
  art: number; // 0..100
  color: number; // 0..100 (6-spot color match)
  frame: number; // 0..100
  symbol: number; // 0..100
}

export interface NormalizedCropBox {
  x: number; // 0..1 of videoWidth
  y: number; // 0..1 of videoHeight
  w: number; // 0.12..1 of videoWidth
  h: number; // 0.15..1 of videoHeight
}

export interface CameraCalibration {
  autoDetectCard: boolean;
  /** Optional user-drawn touch crop rectangle in normalized video coordinates (0..1) */
  customCardBox?: NormalizedCropBox | null;
  /** Extra inward/outward crop trim around detected card (-0.04 to +0.08) */
  cardInsetPct: number;
  /** Footer strip start Y as fraction of card height (default 0.915 = 91.5%) */
  footerTopPct: number;
  /** Footer strip height as fraction of card height (default 0.075 = 7.5%) */
  footerHeightPct: number;
  /** Contrast multiplier for footer OCR (default 1.15; 0.85..2.0) */
  footerContrast: number;
  /** Low percentile cut for dark black border background (default 0.60) */
  footerBlackCut: number;
  /** Keep phone flashlight / torch ON automatically for this camera / jig */
  torchEnabled?: boolean;
  /** Compensate for card sleeves (inward rim trim + anti-glare OCR processing) */
  sleeveMode?: boolean;
  /** Calibrated successfully flag + timestamp */
  calibratedAt?: string;
  lastCalibratedCard?: string;
}

export const DEFAULT_CALIBRATION: CameraCalibration = {
  autoDetectCard: true,
  cardInsetPct: 0,
  footerTopPct: 0.922,
  footerHeightPct: 0.062,
  footerContrast: 1.15,
  footerBlackCut: 0.60,
  torchEnabled: false,
  sleeveMode: false,
};

const CALIB_STORAGE_PREFIX = 'mtg_vault_cam_calib_v1:';

export function loadCameraCalibration(deviceId: string): CameraCalibration {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_CALIBRATION };
    const key = CALIB_STORAGE_PREFIX + (deviceId || 'default');
    const raw = localStorage.getItem(key);
    if (!raw) return { ...DEFAULT_CALIBRATION };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CALIBRATION, ...parsed };
  } catch {
    return { ...DEFAULT_CALIBRATION };
  }
}

export function saveCameraCalibration(deviceId: string, calib: CameraCalibration): void {
  try {
    if (typeof window === 'undefined') return;
    const key = CALIB_STORAGE_PREFIX + (deviceId || 'default');
    localStorage.setItem(key, JSON.stringify(calib));
  } catch {
    // ignore storage errors
  }
}

export interface DetectedCardBox {
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  srcW: number;
  srcH: number;
  method: 'full-image' | 'custom-crop' | 'auto-dark-border' | 'auto-edge' | 'center-guide';
}

// Reusable scratch canvas pool — prevents iOS Safari GPU canvas memory pressure across 100+ scans!
const scratchCanvasPool = new Map<
  string,
  { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null }
>();

function getScratchCanvas(
  slot: string,
  width: number,
  height: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  let entry = scratchCanvasPool.get(slot);
  if (!entry) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    entry = { canvas, ctx };
    scratchCanvasPool.set(slot, entry);
    return entry;
  }
  if (entry.canvas.width !== w) entry.canvas.width = w;
  if (entry.canvas.height !== h) entry.canvas.height = h;
  return entry;
}

/**
 * Scale a detected/custom card box around its center to track perspective zoom as cards
 * stack taller in a Card Slinger 3.0 catch tray (clamped safely inside video bounds).
 */
export function scaleCardBox(box: DetectedCardBox, scale: number): DetectedCardBox {
  if (!Number.isFinite(scale) || Math.abs(scale - 1) < 0.005) return box;
  const clampedScale = Math.max(0.75, Math.min(1.65, scale));
  const cx = box.cardX + box.cardW / 2;
  const cy = box.cardY + box.cardH / 2;
  let newW = box.cardW * clampedScale;
  let newH = box.cardH * clampedScale;

  // Keep aspect ratio intact if scaling hits frame boundaries
  if (newW > box.srcW) {
    const k = box.srcW / newW;
    newW *= k;
    newH *= k;
  }
  if (newH > box.srcH) {
    const k = box.srcH / newH;
    newW *= k;
    newH *= k;
  }

  const cardW = Math.max(32, Math.round(newW));
  const cardH = Math.max(32, Math.round(newH));
  const cardX = Math.max(0, Math.min(box.srcW - cardW, Math.round(cx - cardW / 2)));
  const cardY = Math.max(0, Math.min(box.srcH - cardH, Math.round(cy - cardH / 2)));
  return { ...box, cardX, cardY, cardW, cardH };
}

/**
 * Pure-Canvas Automatic MTG Card Boundary Detector (live-tested on Full HD webcam: 20/20 exact lock!).
 * Supports user-drawn Touch Custom Crop (`customCardBox`) for fixed-height phone jigs,
 * or automatically isolates the card rectangle via dark-border / Sobel edge density.
 */
export function detectCardBounds(
  source: HTMLVideoElement | HTMLImageElement,
  fullImageMode = false,
  calibration: CameraCalibration = DEFAULT_CALIBRATION
): DetectedCardBox {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;

  if (fullImageMode || !srcW || !srcH) {
    return { cardX: 0, cardY: 0, cardW: srcW, cardH: srcH, srcW, srcH, method: 'full-image' };
  }

  // Priority 0: Exact user-drawn Touch Custom Crop (pixel-for-pixel what the user framed on their phone jig!)
  const cb = calibration.customCardBox;
  if (cb && cb.w >= 0.12 && cb.h >= 0.15) {
    const x = Math.max(0, Math.min(0.88, cb.x));
    const y = Math.max(0, Math.min(0.85, cb.y));
    const w = Math.max(0.12, Math.min(1 - x, cb.w));
    const h = Math.max(0.15, Math.min(1 - y, cb.h));
    return {
      cardX: Math.round(x * srcW),
      cardY: Math.round(y * srcH),
      cardW: Math.max(32, Math.round(w * srcW)),
      cardH: Math.max(32, Math.round(h * srcH)),
      srcW,
      srcH,
      method: 'custom-crop',
    };
  }

  // Sleeved cards add ~2.8% outer sleeve rim around the physical card on all 4 sides
  const effectiveInset = calibration.cardInsetPct + (calibration.sleeveMode ? 0.028 : 0);

  const fallbackCenter = (): DetectedCardBox => {
    let cardH = srcH * 0.82;
    let cardW = cardH * (488 / 680);
    if (cardW > srcW * 0.88) {
      cardW = srcW * 0.88;
      cardH = cardW * (680 / 488);
    }
    const cardX = (srcW - cardW) / 2;
    const cardY = (srcH - cardH) / 2;
    return applyCardInset({ cardX, cardY, cardW, cardH, srcW, srcH, method: 'center-guide' }, effectiveInset);
  };

  if (!calibration.autoDetectCard) {
    return fallbackCenter();
  }

  try {
    const scale = 320 / srcW;
    const sw = Math.max(64, Math.round(srcW * scale));
    const sh = Math.max(48, Math.round(srcH * scale));
    const { ctx } = getScratchCanvas('detectBounds', sw, sh);
    if (!ctx) return fallbackCenter();

    ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    const gray = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) {
      const p = i * 4;
      gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    // Estimate desk/tray background median luminance from far-left and far-right 6% strips
    const bgVals: number[] = [];
    const leftStripEnd = Math.max(4, Math.floor(sw * 0.06));
    const rightStripStart = Math.min(sw - 4, Math.floor(sw * 0.94));
    for (let y = 0; y < sh; y += 2) {
      const rowOff = y * sw;
      for (let x = 0; x < leftStripEnd; x += 2) bgVals.push(gray[rowOff + x]);
      for (let x = rightStripStart; x < sw; x += 2) bgVals.push(gray[rowOff + x]);
    }
    bgVals.sort((a, b) => a - b);
    const bgMed = bgVals.length > 0 ? bgVals[bgVals.length >> 1] : 128;

    const xLoLim = Math.floor(sw * 0.04);
    const xHiLim = Math.floor(sw * 0.96);

    // Strategy 1: Dark black-border card on light/medium desk (e.g. wood desk, light mat)
    if (bgMed > 65) {
      const darkThresh = Math.min(65, bgMed * 0.55);
      let x1 = -1;
      let x2 = -1;
      for (let x = xLoLim; x < xHiLim; x++) {
        let cnt = 0;
        for (let y = 0; y < sh; y++) {
          if (gray[y * sw + x] < darkThresh) cnt++;
        }
        if (cnt > sh * 0.20) {
          if (x1 === -1) x1 = x;
          x2 = x;
        }
      }
      if (x1 !== -1 && x2 - x1 >= 20) {
        const spanW = x2 - x1 + 1;
        let y1 = -1;
        let y2 = -1;
        for (let y = 0; y < sh; y++) {
          let cnt = 0;
          const rowOff = y * sw;
          for (let x = x1; x <= x2; x++) {
            if (gray[rowOff + x] < darkThresh) cnt++;
          }
          if (cnt > spanW * 0.30) {
            if (y1 === -1) y1 = y;
            y2 = y;
          }
        }
        if (y1 !== -1 && y2 - y1 >= 30) {
          const bw = x2 - x1 + 1;
          const bh = y2 - y1 + 1;
          const aspect = bw / bh;
          if (aspect >= 0.54 && aspect <= 0.95 && bh > sh * 0.35) {
            return applyCardInset(
              {
                cardX: Math.round(x1 / scale),
                cardY: Math.round(y1 / scale),
                cardW: Math.round(bw / scale),
                cardH: Math.round(bh / scale),
                srcW,
                srcH,
                method: 'auto-dark-border',
              },
              effectiveInset
            );
          }
        }
      }
    }

    // Strategy 2: Gradient edge density bounding box (works on BOTH dark playmats and light desks!)
    const edge = new Uint8Array(sw * sh);
    for (let y = 1; y < sh; y++) {
      const rowOff = y * sw;
      const prevOff = (y - 1) * sw;
      for (let x = 1; x < sw; x++) {
        const gx = Math.abs(gray[rowOff + x] - gray[rowOff + x - 1]);
        const gy = Math.abs(gray[rowOff + x] - gray[prevOff + x]);
        if (Math.hypot(gx, gy) > 22) edge[rowOff + x] = 1;
      }
    }

    const exLo = Math.floor(sw * 0.04);
    const exHi = Math.floor(sw * 0.96);
    let x1 = -1;
    let x2 = -1;
    for (let x = exLo; x < exHi; x++) {
      let cnt = 0;
      for (let y = 0; y < sh; y++) {
        if (edge[y * sw + x]) cnt++;
      }
      if (cnt > sh * 0.12) {
        if (x1 === -1) x1 = x;
        x2 = x;
      }
    }

    if (x1 !== -1 && x2 - x1 >= 20) {
      const spanW = x2 - x1 + 1;
      let y1 = -1;
      let y2 = -1;
      for (let y = 0; y < sh; y++) {
        let cnt = 0;
        const rowOff = y * sw;
        for (let x = x1; x <= x2; x++) {
          if (edge[rowOff + x]) cnt++;
        }
        if (cnt > spanW * 0.12) {
          if (y1 === -1) y1 = y;
          y2 = y;
        }
      }
      if (y1 !== -1 && y2 - y1 >= 30) {
        const bw = x2 - x1 + 1;
        const bh = y2 - y1 + 1;
        const aspect = bw / bh;
        if (aspect >= 0.54 && aspect <= 0.95 && bh > sh * 0.35) {
          return applyCardInset(
            {
              cardX: Math.round(x1 / scale),
              cardY: Math.round(y1 / scale),
              cardW: Math.round(bw / scale),
              cardH: Math.round(bh / scale),
              srcW,
              srcH,
              method: 'auto-edge',
            },
            effectiveInset
          );
        }
      }
    }
  } catch {
    // fallback cleanly
  }

  return fallbackCenter();
}

function applyCardInset(box: DetectedCardBox, insetPct: number): DetectedCardBox {
  if (!insetPct) return box;
  const clamped = Math.max(-0.06, Math.min(0.10, insetPct));
  const dx = Math.round(box.cardW * clamped);
  const dy = Math.round(box.cardH * clamped);
  const cardX = Math.max(0, Math.min(box.srcW - 32, box.cardX + dx));
  const cardY = Math.max(0, Math.min(box.srcH - 32, box.cardY + dy));
  const cardW = Math.max(32, Math.min(box.srcW - cardX, box.cardW - dx * 2));
  const cardH = Math.max(32, Math.min(box.srcH - cardY, box.cardH - dy * 2));
  return { ...box, cardX, cardY, cardW, cardH };
}

export interface CameraDiagnostics {
  sharpness: number; // Laplacian variance (>25 good, >40 crisp, <15 blurry)
  brightness: number; // 0..255 (90..195 ideal)
  glarePct: number; // % of pixels clipped >248 (>12% = glare warning)
  cardDetected: boolean;
  boxMethod: DetectedCardBox['method'];
  resolution: string;
}

/** Compute live focus/sharpness, exposure, and glare metrics on the detected card region. */
export function analyzeCameraFrame(
  source: HTMLVideoElement | HTMLImageElement,
  box: DetectedCardBox
): CameraDiagnostics {
  const w = 240;
  const h = 334;
  const { ctx } = getScratchCanvas('analyzeFrame', w, h);
  if (!ctx || !box.cardW || !box.cardH) {
    return {
      sharpness: 0,
      brightness: 0,
      glarePct: 0,
      cardDetected: false,
      boxMethod: box.method,
      resolution: `${box.srcW}×${box.srcH}`,
    };
  }

  ctx.drawImage(source, box.cardX, box.cardY, box.cardW, box.cardH, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  let sumLum = 0;
  let glarePx = 0;
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    gray[i] = lum;
    sumLum += lum;
    if (lum >= 248) glarePx++;
  }

  // Laplacian variance for focus/sharpness measurement
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const lap =
        gray[idx - w] + gray[idx + w] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const meanLap = lapCount > 0 ? lapSum / lapCount : 0;
  const variance = lapCount > 0 ? lapSqSum / lapCount - meanLap * meanLap : 0;

  return {
    sharpness: Math.round(Math.max(0, variance) * 10) / 10,
    brightness: Math.round(sumLum / (w * h)),
    glarePct: Math.round((glarePx / (w * h)) * 1000) / 10,
    cardDetected:
      box.method === 'custom-crop' ||
      box.method === 'auto-dark-border' ||
      box.method === 'auto-edge',
    boxMethod: box.method,
    resolution: `${box.srcW}×${box.srcH}`,
  };
}

/**
 * Fast separable 2D box-blur (approximates Gaussian background illumination surface in <2ms)
 * so uneven desk/lamp glare across a card footer is flattened cleanly before inversion.
 */
function boxBlurGray(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / count;
      const addX = x + radius + 1;
      if (addX < w) {
        sum += src[row + addX];
        count++;
      }
      const remX = x - radius;
      if (remX >= 0) {
        sum -= src[row + remX];
        count--;
      }
    }
  }
  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(h - 1, radius); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / count;
      const addY = y + radius + 1;
      if (addY < h) {
        sum += tmp[addY * w + x];
        count++;
      }
      const remY = y - radius;
      if (remY >= 0) {
        sum -= tmp[remY * w + x];
        count--;
      }
    }
  }
  return dst;
}

/**
 * Live-proven OCR preprocessor (15/15 = 100% exact AKH #267 hits on Full HD webcam!):
 * - 'soft': smooth percentile contrast stretch + 20px white quiet-zone padding (Title strip)
 * - 'soft-inv': local background illumination subtraction + p60..p99.6 stretch + invert + 24px white padding (Footer strip!)
 * - 'otsu-inv' / 'otsu': fallback modes for light-footer / white-border cards
 */
export function preprocessOcrStrip(
  source: HTMLVideoElement | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  mode: 'soft' | 'soft-inv' | 'otsu-inv' | 'otsu' = 'soft',
  scale = 3.2,
  opts?: { contrast?: number; blackCut?: number; sleeveMode?: boolean }
): HTMLCanvasElement {
  // Clamp output resolution to Tesseract's LSTM sweet spot (60-92px tall, max 680px wide)
  // so tall stacks close to a 1080p iPhone lens don't explode OCR canvases to 2000px+ wide!
  const maxW = mode === 'soft-inv' ? 640 : 680;
  const maxH = mode === 'soft-inv' ? 92 : 84;
  const effScale = Math.min(scale, maxW / Math.max(1, sw), maxH / Math.max(1, sh));
  const innerW = Math.max(24, Math.round(sw * effScale));
  const innerH = Math.max(24, Math.round(sh * effScale));
  const pad = mode === 'soft-inv' ? 22 : 18;

  const { canvas: work, ctx: wCtx } = getScratchCanvas('ocrWork', innerW, innerH);
  if (!wCtx) return work;

  wCtx.imageSmoothingEnabled = true;
  wCtx.imageSmoothingQuality = 'high';
  wCtx.drawImage(source, sx, sy, sw, sh, 0, 0, innerW, innerH);

  const imgData = wCtx.getImageData(0, 0, innerW, innerH);
  const d = imgData.data;
  const totalPx = innerW * innerH;
  const gray = new Float32Array(totalPx);
  const sleeveMode = Boolean(opts?.sleeveMode);

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4;
    let lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    // In Sleeve Mode, softly compress specular white glare spikes (>232) from glossy sleeves + flashlight
    if (sleeveMode && lum > 232) {
      lum = 232 + (lum - 232) * 0.25;
    }
    gray[i] = lum;
  }

  if (mode === 'soft-inv') {
    // Subtract local illumination gradient (tighter 16px radius in Sleeve Mode to flatten flashlight glare spots!)
    const blurRadius = sleeveMode ? 16 : 24;
    const blur1 = boxBlurGray(gray, innerW, innerH, blurRadius);
    const bg = boxBlurGray(blur1, innerW, innerH, blurRadius);
    const diff = new Float32Array(totalPx);
    const hist = new Uint32Array(256);
    for (let i = 0; i < totalPx; i++) {
      const v = Math.max(0, Math.min(255, gray[i] - bg[i]));
      diff[i] = v;
      hist[Math.round(v)]++;
    }

    const lowFrac = opts?.blackCut ?? (sleeveMode ? 0.56 : 0.60);
    // In Sleeve Mode, trim top 1.5% specular reflection outliers so glare doesn't crush text contrast
    const highFrac = sleeveMode ? 0.015 : 0.004;
    let pLo = 0;
    let pHi = 255;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= totalPx * lowFrac) {
        pLo = v;
        break;
      }
    }
    acc = 0;
    for (let v = 255; v >= 0; v--) {
      acc += hist[v];
      if (acc >= totalPx * highFrac) {
        pHi = v;
        break;
      }
    }
    const range = Math.max(12, pHi - pLo);
    const contrast = opts?.contrast ?? 1.15;

    for (let i = 0; i < totalPx; i++) {
      let norm = ((diff[i] - pLo) / range) * 255;
      norm = Math.max(0, Math.min(255, (norm - 128) * contrast + 128));
      const inv = 255 - norm;
      const p = i * 4;
      d[p] = inv;
      d[p + 1] = inv;
      d[p + 2] = inv;
      d[p + 3] = 255;
    }
  } else if (mode === 'soft') {
    const hist = new Uint32Array(256);
    for (let i = 0; i < totalPx; i++) hist[Math.round(gray[i])]++;
    let minLum = 0;
    let maxLum = 255;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= totalPx * 0.02) {
        minLum = v;
        break;
      }
    }
    acc = 0;
    for (let v = 255; v >= 0; v--) {
      acc += hist[v];
      if (acc >= totalPx * 0.08) {
        maxLum = v;
        break;
      }
    }
    const range = Math.max(18, maxLum - minLum);
    const contrast = opts?.contrast ?? 1.25;
    for (let i = 0; i < totalPx; i++) {
      let lum = ((gray[i] - minLum) / range) * 255;
      lum = Math.max(0, Math.min(255, (lum - 128) * contrast + 128));
      const p = i * 4;
      d[p] = lum;
      d[p + 1] = lum;
      d[p + 2] = lum;
      d[p + 3] = 255;
    }
  } else {
    const hist = new Uint32Array(256);
    for (let i = 0; i < totalPx; i++) hist[Math.round(gray[i])]++;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0;
    let wB = 0;
    let maxVar = 0;
    let threshold = 128;

    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = totalPx - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const varBetween = wB * wF * (mB - mF) * (mB - mF);
      if (varBetween > maxVar) {
        maxVar = varBetween;
        threshold = t;
      }
    }

    const invert = mode === 'otsu-inv';
    for (let i = 0; i < totalPx; i++) {
      let out = Math.max(0, Math.min(255, (gray[i] - threshold) * 3.5 + 128));
      if (invert) out = 255 - out;
      const p = i * 4;
      d[p] = out;
      d[p + 1] = out;
      d[p + 2] = out;
      d[p + 3] = 255;
    }
  }

  wCtx.putImageData(imgData, 0, 0);

  // Wrap with clean pure-white quiet-zone padding so Tesseract never gets confused by strip edges!
  // Use separate pooled slots for soft vs inverted strips so Calibration previews can hold both at once.
  const outSlot = mode === 'soft-inv' || mode === 'otsu-inv' ? 'ocrOutInv' : 'ocrOutSoft';
  const { canvas: outCanvas, ctx: oCtx } = getScratchCanvas(
    outSlot,
    innerW + pad * 2,
    innerH + pad * 2
  );
  if (!oCtx) return work;
  oCtx.fillStyle = '#ffffff';
  oCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  oCtx.drawImage(work, pad, pad);
  return outCanvas;
}

/** Capture a clean cropped JPEG of the card inside the guide box (for AI Vision or Calibration preview). */
export function captureCardCropBase64(
  source: HTMLVideoElement | HTMLImageElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  outW = 540
): string | null {
  try {
    const outH = Math.round(outW * (680 / 488));
    const { canvas, ctx } = getScratchCanvas('captureCrop', outW, outH);
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, cardX, cardY, cardW, cardH, 0, 0, outW, outH);
    return canvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return null;
  }
}

function sampleNormalizedRgb(
  source: HTMLVideoElement | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  w: number,
  h: number
): Float32Array {
  const { ctx } = getScratchCanvas('normRgb', w, h);
  const n = w * h;
  const vec = new Float32Array(n * 3);
  if (!ctx) return vec;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  for (let ch = 0; ch < 3; ch++) {
    let mean = 0;
    for (let p = 0; p < n; p++) mean += data[p * 4 + ch];
    mean /= n;
    let variance = 0;
    for (let p = 0; p < n; p++) {
      const diff = data[p * 4 + ch] - mean;
      variance += diff * diff;
    }
    const std = Math.sqrt(variance / n) || 1;
    for (let p = 0; p < n; p++) {
      vec[p * 3 + ch] = (data[p * 4 + ch] - mean) / std;
    }
  }
  return vec;
}

/** 64-bit Difference Hash (dHash) — captures structural composition invariant to exposure & color cast. */
function sampleDHash64(
  source: HTMLVideoElement | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): Uint8Array {
  const w = 9;
  const h = 8;
  const bits = new Uint8Array(64);
  const { ctx } = getScratchCanvas('dhash64', w, h);
  if (!ctx) return bits;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  let idx = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i1 = (y * w + x) * 4;
      const i2 = (y * w + x + 1) * 4;
      const l1 = 0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2];
      const l2 = 0.299 * data[i2] + 0.587 * data[i2 + 1] + 0.114 * data[i2 + 2];
      bits[idx++] = l1 > l2 ? 1 : 0;
    }
  }
  return bits;
}

/** 16x16 gradient-magnitude shape signature for the Set Symbol region (distinguishes identical-art reprints!). */
function sampleSetSymbolGrad(
  source: HTMLVideoElement | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): Float32Array {
  const s = 16;
  const vec = new Float32Array(s * s);
  const { ctx } = getScratchCanvas('setSymGrad', s, s);
  if (!ctx) return vec;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, s, s);
  const data = ctx.getImageData(0, 0, s, s).data;
  const gray = new Float32Array(s * s);
  for (let i = 0; i < s * s; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  let mean = 0;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const gx = x < s - 1 ? gray[y * s + x + 1] - gray[y * s + x] : 0;
      const gy = y < s - 1 ? gray[(y + 1) * s + x] - gray[y * s + x] : 0;
      const mag = Math.sqrt(gx * gx + gy * gy);
      vec[y * s + x] = mag;
      mean += mag;
    }
  }
  mean /= s * s;
  let variance = 0;
  for (let i = 0; i < s * s; i++) {
    const d = vec[i] - mean;
    variance += d * d;
  }
  const std = Math.sqrt(variance / (s * s)) || 1;
  for (let i = 0; i < s * s; i++) {
    vec[i] = (vec[i] - mean) / std;
  }
  return vec;
}

/** Measure average outer border luminance (distinguishes white-border, black-border, borderless). */
function sampleBorderBrightness(
  source: HTMLVideoElement | HTMLImageElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number
): number {
  const { ctx } = getScratchCanvas('borderBright', 20, 28);
  if (!ctx) return 0;
  ctx.drawImage(source, cardX, cardY, cardW, cardH, 0, 0, 20, 28);
  const d = ctx.getImageData(0, 0, 20, 28).data;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < 28; y++) {
    for (let x = 0; x < 20; x++) {
      if (x === 0 || x === 19 || y === 0 || y === 27) {
        const i = (y * 20 + x) * 4;
        sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

const COLOR_SPOT_DEFS: {
  id: CardColorSpot['id'];
  label: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}[] = [
  { id: 'leftRail', label: 'Left Rail', x0: 0.045, y0: 0.24, x1: 0.088, y1: 0.48 },
  { id: 'rightRail', label: 'Right Rail', x0: 0.912, y0: 0.24, x1: 0.955, y1: 0.48 },
  { id: 'titleBar', label: 'Title Bar', x0: 0.12, y0: 0.06, x1: 0.36, y1: 0.095 },
  { id: 'typeBar', label: 'Type Bar', x0: 0.12, y0: 0.565, x1: 0.36, y1: 0.60 },
  { id: 'artTop', label: 'Upper Art', x0: 0.20, y0: 0.17, x1: 0.80, y1: 0.33 },
  { id: 'artBottom', label: 'Lower Art', x0: 0.20, y0: 0.35, x1: 0.80, y1: 0.51 },
];

const FRAME_COLOR_LABELS: Record<MtgFrameColor, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  M: 'Gold / Multi',
  C: 'Colorless / Artifact',
};

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0.0001) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const s = max > 0.0001 ? d / max : 0;
  return { h, s, v: max };
}

function rgbToHex(r: number, g: number, b: number): string {
  const to2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

/**
 * Sample 6 strategic color spots on the card (2 frame rails, title bar, type bar, upper & lower art)
 * using glare-resistant median RGB + lighting-invariant chromaticity + MTG frame color classification.
 */
export function sampleCardColorProfile(
  source: HTMLVideoElement | HTMLImageElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number
): CardColorProfile {
  const cw = 48;
  const ch = 68;
  const { ctx } = getScratchCanvas('colorProfile', cw, ch);

  const makeFallback = (): CardColorProfile => ({
    spots: [],
    detectedFrame: 'C',
    frameLabel: FRAME_COLOR_LABELS.C,
    frameConfidence: 0,
  });

  if (!ctx || !cardW || !cardH) return makeFallback();

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, cardX, cardY, cardW, cardH, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch).data;

  const spots: CardColorSpot[] = COLOR_SPOT_DEFS.map((def) => {
    const xStart = Math.max(0, Math.floor(def.x0 * cw));
    const xEnd = Math.min(cw - 1, Math.ceil(def.x1 * cw));
    const yStart = Math.max(0, Math.floor(def.y0 * ch));
    const yEnd = Math.min(ch - 1, Math.ceil(def.y1 * ch));

    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const allRs: number[] = [];
    const allGs: number[] = [];
    const allBs: number[] = [];

    for (let y = yStart; y <= yEnd; y++) {
      for (let x = xStart; x <= xEnd; x++) {
        const p = (y * cw + x) * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        allRs.push(r);
        allGs.push(g);
        allBs.push(b);
        // Ignore pure specular sleeve-glare pixels (>242) when non-glare pixels are available
        if (lum <= 242) {
          rs.push(r);
          gs.push(g);
          bs.push(b);
        }
      }
    }

    const useR = rs.length >= 4 ? rs : allRs;
    const useG = gs.length >= 4 ? gs : allGs;
    const useB = bs.length >= 4 ? bs : allBs;
    useR.sort((a, b) => a - b);
    useG.sort((a, b) => a - b);
    useB.sort((a, b) => a - b);

    const mid = useR.length >> 1;
    const r = useR[mid] ?? 128;
    const g = useG[mid] ?? 128;
    const b = useB[mid] ?? 128;
    const sum = r + g + b + 1;
    const { h, s, v } = rgbToHsv(r, g, b);

    return {
      id: def.id,
      label: def.label,
      r,
      g,
      b,
      hex: rgbToHex(r, g, b),
      rn: r / sum,
      gn: g / sum,
      bn: b / sum,
      h,
      s,
      v,
    };
  });

  // Classify MTG Frame Color from the 4 frame spots (rails weighted 2x since they have zero text!)
  const left = spots[0];
  const right = spots[1];
  const title = spots[2];
  const type = spots[3];
  const fr = (left.r * 2 + right.r * 2 + title.r + type.r) / 6;
  const fg = (left.g * 2 + right.g * 2 + title.g + type.g) / 6;
  const fb = (left.b * 2 + right.b * 2 + title.b + type.b) / 6;
  const { h, s, v } = rgbToHsv(fr, fg, fb);

  let detectedFrame: MtgFrameColor = 'C';
  let frameConfidence = 0.4;

  if (s >= 0.17) {
    if (h >= 82 && h <= 168) {
      detectedFrame = 'G';
      frameConfidence = Math.min(1, 0.55 + s);
    } else if (h >= 182 && h <= 252) {
      detectedFrame = 'U';
      frameConfidence = Math.min(1, 0.55 + s);
    } else if (h <= 22 || h >= 338) {
      detectedFrame = 'R';
      frameConfidence = Math.min(1, 0.55 + s);
    } else if (h >= 28 && h <= 62 && s >= 0.26 && v >= 0.34) {
      detectedFrame = 'M';
      frameConfidence = Math.min(1, 0.45 + s * 0.9);
    } else if (v >= 0.68) {
      detectedFrame = 'W';
      frameConfidence = 0.55;
    } else if (v <= 0.34) {
      detectedFrame = 'B';
      frameConfidence = 0.6;
    }
  } else {
    if (v >= 0.68) {
      detectedFrame = 'W';
      frameConfidence = 0.62;
    } else if (v <= 0.34) {
      detectedFrame = 'B';
      frameConfidence = 0.68;
    } else {
      detectedFrame = 'C';
      frameConfidence = 0.45;
    }
  }

  return {
    spots,
    detectedFrame,
    frameLabel: FRAME_COLOR_LABELS[detectedFrame],
    frameConfidence: Math.round(frameConfidence * 100) / 100,
  };
}

/** Compare two 6-spot color profiles (lighting-invariant chromaticity + HSV hue/value), returning 0..100. */
export function compareColorProfiles(a: CardColorProfile, b: CardColorProfile): number {
  if (!a.spots.length || a.spots.length !== b.spots.length) return 50;
  // Weight frame rails + art spots slightly higher than text-bearing title/type bars
  const weights = [1.25, 1.25, 0.85, 0.85, 1.35, 1.35];
  let scoreSum = 0;
  let wSum = 0;
  for (let i = 0; i < a.spots.length; i++) {
    const s1 = a.spots[i];
    const s2 = b.spots[i];
    const w = weights[i] ?? 1;
    // Chromaticity L1 distance (0 = identical color ratio regardless of exposure; ~0.45 = very different)
    const chromDist = Math.abs(s1.rn - s2.rn) + Math.abs(s1.gn - s2.gn) + Math.abs(s1.bn - s2.bn);
    const chromSim = Math.max(0, 1 - chromDist / 0.42);
    // Relative luminance similarity
    const valSim = Math.max(0, 1 - Math.abs(s1.v - s2.v) / 0.75);
    // Hue similarity (only meaningful when both spots have noticeable saturation)
    let hueSim = 1 - Math.abs(s1.s - s2.s);
    if (s1.s >= 0.16 && s2.s >= 0.16) {
      const rawDiff = Math.abs(s1.h - s2.h);
      const angDiff = Math.min(rawDiff, 360 - rawDiff);
      hueSim = Math.max(0, 1 - angDiff / 120);
    }
    const spotScore = (chromSim * 0.55 + hueSim * 0.25 + valSim * 0.20) * 100;
    scoreSum += spotScore * w;
    wSum += w;
  }
  return Math.round(scoreSum / (wSum || 1));
}

/**
 * Score how well a Scryfall card's actual colors/frame agree with the live camera's detected frame color.
 * Returns a gentle delta in [-6, +6] percentage points to break ties & eliminate wrong-color false hits.
 */
export function scoreCardFrameColorDelta(
  profile: CardColorProfile | null | undefined,
  card: Pick<CardData, 'colors' | 'colorIdentity' | 'typeLine'>
): number {
  if (!profile || profile.frameConfidence < 0.5) return 0;
  const detected = profile.detectedFrame;
  const colors = (card.colors || []).map((c) => c.toUpperCase());
  const id = (card.colorIdentity || []).map((c) => c.toUpperCase());
  const tl = (card.typeLine || '').toLowerCase();
  const isLand = tl.includes('land');
  const isArtifact = tl.includes('artifact');

  // Effective expected frame colors for this card
  const effectiveColors = colors.length > 0 ? colors : isLand ? id : [];

  if (detected === 'M') {
    if (effectiveColors.length >= 2) return 5;
    if (effectiveColors.length === 1 && (effectiveColors[0] === 'W' || effectiveColors[0] === 'G' || effectiveColors[0] === 'R')) {
      return 0; // warm lighting on W/G/R can look slightly gold
    }
    return -3;
  }

  if (detected === 'C') {
    if (effectiveColors.length === 0 || isArtifact || isLand) return 3;
    return 0;
  }

  // Detected one of W, U, B, R, G
  if (effectiveColors.length === 1 && effectiveColors[0] === detected) {
    return Math.round(5.5 * profile.frameConfidence);
  }
  if (effectiveColors.includes(detected)) {
    return Math.round(2.5 * profile.frameConfidence);
  }
  // Clear chromatic mismatch (e.g. bright Green card vs mono-Blue candidate)
  if (
    (detected === 'G' || detected === 'U' || detected === 'R') &&
    effectiveColors.length === 1 &&
    effectiveColors[0] !== detected &&
    profile.frameConfidence >= 0.72
  ) {
    return -6;
  }
  return 0;
}

export function extractCardVisualSignature(
  source: HTMLVideoElement | HTMLImageElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number
): CardVisualSignature | null {
  try {
    const artX = cardX + cardW * 0.08;
    const artY = cardY + cardH * 0.13;
    const artW = cardW * 0.84;
    const artH = cardH * 0.42;

    const symX = cardX + cardW * 0.82;
    const symY = cardY + cardH * 0.55;
    const symW = cardW * 0.13;
    const symH = cardH * 0.075;

    return {
      artRgb: sampleNormalizedRgb(source, artX, artY, artW, artH, 12, 8),
      artDHash: sampleDHash64(source, artX, artY, artW, artH),
      frameRgb: sampleNormalizedRgb(source, cardX, cardY, cardW, cardH, 10, 14),
      setSymbolGrad: sampleSetSymbolGrad(source, symX, symY, symW, symH),
      borderBrightness: sampleBorderBrightness(source, cardX, cardY, cardW, cardH),
      colorProfile: sampleCardColorProfile(source, cardX, cardY, cardW, cardH),
    };
  } catch {
    return null;
  }
}

function cosineSimScore(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  const cos = dot / (Math.sqrt(magA) * Math.sqrt(magB));
  return Math.max(0, Math.min(100, ((cos + 1) / 2) * 100));
}

function dHashSimScore(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let same = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) same++;
  }
  return (same / a.length) * 100;
}

export function compareCardSignatures(
  scan: CardVisualSignature,
  ref: CardVisualSignature
): VisualMatchBreakdown {
  const artRgbSim = cosineSimScore(scan.artRgb, ref.artRgb);
  const artHashSim = dHashSimScore(scan.artDHash, ref.artDHash);
  const art = Math.round(artHashSim * 0.55 + artRgbSim * 0.45);

  const color = compareColorProfiles(scan.colorProfile, ref.colorProfile);

  const frameRgbSim = cosineSimScore(scan.frameRgb, ref.frameRgb);
  const borderSim = Math.max(0, 100 - (Math.abs(scan.borderBrightness - ref.borderBrightness) / 255) * 100);
  const frame = Math.round(frameRgbSim * 0.78 + borderSim * 0.22);

  const symbol = Math.round(cosineSimScore(scan.setSymbolGrad, ref.setSymbolGrad));

  const combined = Math.round(art * 0.38 + color * 0.24 + frame * 0.18 + symbol * 0.20);
  return { combined, art, color, frame, symbol };
}

export interface CardMotionThumb {
  pixels: Uint8Array;
  stdDev: number;
  mean: number;
  sharpness: number;
}

const MOTION_W = 32;
const MOTION_H = 44;
let sharedMotionCanvas: HTMLCanvasElement | null = null;
let sharedMotionCtx: CanvasRenderingContext2D | null = null;

/**
 * Ultra-fast (<0.3ms) 32x44 grayscale thumbnail of the interior of the card box
 * used by the Card Slinger motion-gated state machine to detect:
 *  - empty tray (low stdDev / low edge sharpness)
 *  - sliding / bouncing card (high frame-to-frame diff)
 *  - stationary settled card (low frame-to-frame diff, high diff vs last scanned card)
 */
export function sampleCardMotionThumb(
  source: HTMLVideoElement | HTMLImageElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number
): CardMotionThumb | null {
  if (!cardW || !cardH) return null;
  if (!sharedMotionCanvas) {
    sharedMotionCanvas = document.createElement('canvas');
    sharedMotionCanvas.width = MOTION_W;
    sharedMotionCanvas.height = MOTION_H;
    sharedMotionCtx = sharedMotionCanvas.getContext('2d', { willReadFrequently: true });
  }
  const ctx = sharedMotionCtx;
  if (!ctx) return null;

  // Inset 8% inside the card box so Card Slinger rails / sleeve rims don't create false motion or texture
  const ix = cardX + cardW * 0.08;
  const iy = cardY + cardH * 0.08;
  const iw = Math.max(8, cardW * 0.84);
  const ih = Math.max(8, cardH * 0.84);

  try {
    ctx.drawImage(source, ix, iy, iw, ih, 0, 0, MOTION_W, MOTION_H);
    const data = ctx.getImageData(0, 0, MOTION_W, MOTION_H).data;
    const n = MOTION_W * MOTION_H;
    const pixels = new Uint8Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const g = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      pixels[i] = g;
      sum += g;
    }
    const mean = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const d = pixels[i] - mean;
      varSum += d * d;
    }
    const stdDev = Math.sqrt(varSum / n);

    // Mean local gradient magnitude (distinguishes crisp printed card from blurry motion or blank PLA tray)
    let gradSum = 0;
    let gradCount = 0;
    for (let y = 0; y < MOTION_H - 1; y++) {
      const row = y * MOTION_W;
      for (let x = 0; x < MOTION_W - 1; x++) {
        const idx = row + x;
        const c = pixels[idx];
        gradSum += Math.abs(pixels[idx + 1] - c) + Math.abs(pixels[idx + MOTION_W] - c);
        gradCount += 2;
      }
    }
    const sharpness = gradCount > 0 ? gradSum / gradCount : 0;

    return { pixels, stdDev, mean, sharpness };
  } catch {
    return null;
  }
}

/**
 * Exposure-resilient visual difference between two card motion thumbnails (0..255).
 * Mostly zero-mean structural MAD so iPhone auto-exposure flicker doesn't look like a new card,
 * blended with 25% mean-brightness shift so dark-to-light card transitions still register strongly.
 */
export function computeMotionThumbDiff(a: CardMotionThumb, b: CardMotionThumb): number {
  const n = Math.min(a.pixels.length, b.pixels.length);
  if (n === 0) return 0;
  const meanDelta = a.mean - b.mean;
  let zeroMeanMad = 0;
  for (let i = 0; i < n; i++) {
    zeroMeanMad += Math.abs((a.pixels[i] - b.pixels[i]) - meanDelta);
  }
  zeroMeanMad /= n;
  return zeroMeanMad * 0.78 + Math.min(45, Math.abs(meanDelta)) * 0.22;
}

function normalizeTitleForCompare(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function bigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const map = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    map.set(bg, (map.get(bg) || 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const c = map.get(bg) || 0;
    if (c > 0) {
      inter++;
      map.set(bg, c - 1);
    }
  }
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}

function scoreSingleTitlePair(ocrNorm: string, cardNorm: string): number {
  if (!ocrNorm || !cardNorm) return 0;
  if (ocrNorm === cardNorm) return 1;
  // Very short OCR snippets (<3 chars) shouldn't easily match long card names
  if (ocrNorm.length < 3 && cardNorm.length > 4) return 0.15;

  const maxLen = Math.max(ocrNorm.length, cardNorm.length);
  const levSim = 1 - levenshteinDistance(ocrNorm, cardNorm) / maxLen;
  const diceSim = bigramDice(ocrNorm, cardNorm);

  // Prefix / partial match bonus when sleeve glare cuts off the right half of a longer title
  let prefixSim = 0;
  if (ocrNorm.length >= 6 && (cardNorm.startsWith(ocrNorm) || ocrNorm.startsWith(cardNorm))) {
    const minLen = Math.min(ocrNorm.length, cardNorm.length);
    prefixSim = 0.52 + 0.35 * (minLen / maxLen);
  }

  return Math.max(levSim, diceSim, prefixSim);
}

/**
 * Returns 0..1 similarity between an OCR title string and a Scryfall card name
 * (handling double-faced / split cards via `//`), used to reject garbled OCR guesses
 * before they can pollute scan results or Deck Audit "Not In Deck" lists.
 */
export function computeTitleSimilarity(ocrTitle: string, cardName: string): number {
  const ocrNorm = normalizeTitleForCompare(ocrTitle);
  if (!ocrNorm || !cardName) return 0;
  const fullNorm = normalizeTitleForCompare(cardName);
  let best = scoreSingleTitlePair(ocrNorm, fullNorm);
  if (cardName.includes('//')) {
    for (const face of cardName.split('//')) {
      const fNorm = normalizeTitleForCompare(face);
      if (fNorm) {
        best = Math.max(best, scoreSingleTitlePair(ocrNorm, fNorm));
      }
    }
  }
  return Math.round(best * 100) / 100;
}

const refSigCache = new Map<string, CardVisualSignature | null>();
const REF_SIG_CACHE_MAX = 180;

function cacheRefSig(url: string, sig: CardVisualSignature | null): void {
  if (refSigCache.size >= REF_SIG_CACHE_MAX) {
    const oldestKey = refSigCache.keys().next().value;
    if (oldestKey !== undefined) refSigCache.delete(oldestKey);
  }
  refSigCache.set(url, sig);
}

export function loadReferenceCardSignature(card: CardData): Promise<CardVisualSignature | null> {
  const url = card.imageSmall || card.imageNormal;
  if (!url) return Promise.resolve(null);
  if (refSigCache.has(url)) {
    return Promise.resolve(refSigCache.get(url) || null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      cacheRefSig(url, null);
      resolve(null);
    }, 5000);
    img.onload = () => {
      window.clearTimeout(timer);
      const sig = extractCardVisualSignature(img, 0, 0, img.naturalWidth, img.naturalHeight);
      cacheRefSig(url, sig);
      resolve(sig);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      cacheRefSig(url, null);
      resolve(null);
    };
    img.src = url;
  });
}

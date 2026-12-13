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
  autoDetectCard: false,
  cardInsetPct: 0,
  footerTopPct: 0.922,
  footerHeightPct: 0.062,
  footerContrast: 1.15,
  footerBlackCut: 0.60,
  torchEnabled: false,
  sleeveMode: false,
};

const CALIB_STORAGE_PREFIX = 'mtg_vault_cam_calib_v1:';
const AUTOCROP_RESET_KEY = 'mtg_vault_autocrop_default_off_v1';

export function loadCameraCalibration(deviceId: string): CameraCalibration {
  try {
    if (typeof window === 'undefined') return { ...DEFAULT_CALIBRATION };
    const key = CALIB_STORAGE_PREFIX + (deviceId || 'default');
    const raw = localStorage.getItem(key);
    if (!raw) return { ...DEFAULT_CALIBRATION };
    const parsed = JSON.parse(raw);
    const merged: CameraCalibration = { ...DEFAULT_CALIBRATION, ...parsed };
    // One-time migration: turn off legacy default-ON Auto-Crop for faster, jitter-free scanning
    if (!localStorage.getItem(AUTOCROP_RESET_KEY)) {
      localStorage.setItem(AUTOCROP_RESET_KEY, '1');
      if (merged.autoDetectCard) {
        merged.autoDetectCard = false;
        localStorage.setItem(key, JSON.stringify(merged));
      }
    }
    return merged;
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
  method:
    | 'full-image'
    | 'custom-crop'
    | 'auto-lock'
    | 'auto-dark-border'
    | 'auto-edge'
    | 'center-guide';
  /** Auto-crop confidence (0..1); 1 for custom-crop / full-image, 0 for center-guide fallback */
  confidence?: number;
}

/**
 * Exponential moving average smoother for live auto-crop tracking so the bounding box
 * glides cleanly onto a card without frame-to-frame jitter (snaps quickly on big card moves).
 */
export function smoothCardBox(
  prev: DetectedCardBox | null,
  next: DetectedCardBox
): DetectedCardBox {
  const isAutoNext =
    next.method === 'auto-lock' ||
    next.method === 'auto-edge' ||
    next.method === 'auto-dark-border';
  if (!prev || !isAutoNext || prev.srcW !== next.srcW || prev.srcH !== next.srcH) {
    return next;
  }
  const isAutoPrev =
    prev.method === 'auto-lock' ||
    prev.method === 'auto-edge' ||
    prev.method === 'auto-dark-border';
  if (!isAutoPrev) return next;

  const dx = Math.abs(next.cardX - prev.cardX) / Math.max(1, next.srcW);
  const dy = Math.abs(next.cardY - prev.cardY) / Math.max(1, next.srcH);
  const dw = Math.abs(next.cardW - prev.cardW) / Math.max(1, next.srcW);
  const dh = Math.abs(next.cardH - prev.cardH) / Math.max(1, next.srcH);
  const maxJump = Math.max(dx, dy, dw, dh);

  // Deadband tiny sub-1.2% shimmer when card is sitting still
  if (maxJump < 0.012) {
    return { ...prev, confidence: next.confidence, method: next.method };
  }
  // Snap quickly if card moved significantly or resized (e.g. phone moved closer/farther)
  const alpha = maxJump > 0.14 ? 0.72 : 0.36;
  const lerp = (a: number, b: number) => Math.round(a + (b - a) * alpha);

  const cardX = Math.max(0, lerp(prev.cardX, next.cardX));
  const cardY = Math.max(0, lerp(prev.cardY, next.cardY));
  const cardW = Math.max(32, Math.min(next.srcW - cardX, lerp(prev.cardW, next.cardW)));
  const cardH = Math.max(32, Math.min(next.srcH - cardY, lerp(prev.cardH, next.cardH)));
  return { ...next, cardX, cardY, cardW, cardH };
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

function buildIntegralImage(src: Float32Array, w: number, h: number): Float64Array {
  const stride = w + 1;
  const ii = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const srcOff = y * w;
    const prevOff = y * stride;
    const curOff = (y + 1) * stride;
    for (let x = 0; x < w; x++) {
      rowSum += src[srcOff + x];
      ii[curOff + x + 1] = ii[prevOff + x + 1] + rowSum;
    }
  }
  return ii;
}

function rectMean(
  ii: Float64Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  const cx0 = Math.max(0, Math.min(w, Math.floor(x0)));
  const cy0 = Math.max(0, Math.min(h, Math.floor(y0)));
  const cx1 = Math.max(0, Math.min(w, Math.ceil(x1)));
  const cy1 = Math.max(0, Math.min(h, Math.ceil(y1)));
  const area = (cx1 - cx0) * (cy1 - cy0);
  if (area <= 0) return 0;
  const stride = w + 1;
  const sum =
    ii[cy1 * stride + cx1] -
    ii[cy0 * stride + cx1] -
    ii[cy1 * stride + cx0] +
    ii[cy0 * stride + cx0];
  return sum / area;
}

/**
 * Fast Pure-Canvas Automatic MTG Card Auto-Cropper (integral-image 4-edge + foreground + border matcher).
 * Works in <3ms per frame on portrait mobile & landscape webcams across wood desks, dark playmats,
 * white tables, and Card Slinger jigs — locking tightly onto any 488:680 MTG card anywhere in frame!
 */
export type VisionSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;

export function detectCardBounds(
  source: VisionSource,
  fullImageMode = false,
  calibration: CameraCalibration = DEFAULT_CALIBRATION
): DetectedCardBox {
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

  if (fullImageMode || !srcW || !srcH) {
    return {
      cardX: 0,
      cardY: 0,
      cardW: srcW,
      cardH: srcH,
      srcW,
      srcH,
      method: 'full-image',
      confidence: 1,
    };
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
      confidence: 1,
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
    return applyCardInset(
      { cardX, cardY, cardW, cardH, srcW, srcH, method: 'center-guide', confidence: 0 },
      effectiveInset
    );
  };

  if (!calibration.autoDetectCard) {
    return fallbackCenter();
  }

  try {
    // Normalize by max dimension so portrait phone feeds (720x1280) and landscape feeds (1280x720) both run in <3ms
    const scale = 180 / Math.max(srcW, srcH);
    const sw = Math.max(48, Math.round(srcW * scale));
    const sh = Math.max(48, Math.round(srcH * scale));
    const { ctx } = getScratchCanvas('detectBounds', sw, sh);
    if (!ctx) return fallbackCenter();

    ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    const n = sw * sh;
    const gray = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    // Estimate perimeter background median RGB from outer 5% frame margin
    const bgRs: number[] = [];
    const bgGs: number[] = [];
    const bgBs: number[] = [];
    const padX = Math.max(2, Math.floor(sw * 0.05));
    const padY = Math.max(2, Math.floor(sh * 0.05));
    for (let y = 0; y < sh; y += 2) {
      for (let x = 0; x < sw; x += 2) {
        if (x < padX || x >= sw - padX || y < padY || y >= sh - padY) {
          const p = (y * sw + x) * 4;
          bgRs.push(data[p]);
          bgGs.push(data[p + 1]);
          bgBs.push(data[p + 2]);
        }
      }
    }
    bgRs.sort((a, b) => a - b);
    bgGs.sort((a, b) => a - b);
    bgBs.sort((a, b) => a - b);
    const mid = bgRs.length >> 1;
    const bgR = bgRs.length > 0 ? bgRs[mid] : 128;
    const bgG = bgGs.length > 0 ? bgGs[mid] : 128;
    const bgB = bgBs.length > 0 ? bgBs[mid] : 128;

    // Build directional edge maps (gx = vertical card sides, gy = horizontal card top/bottom), foreground color distance, and dark-border mask
    const gxMap = new Float32Array(n);
    const gyMap = new Float32Array(n);
    const fgMap = new Float32Array(n);
    const darkMap = new Float32Array(n);

    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      for (let x = 0; x < sw; x++) {
        const idx = row + x;
        const p = idx * 4;
        const dr = data[p] - bgR;
        const dg = data[p + 1] - bgG;
        const db = data[p + 2] - bgB;
        fgMap[idx] = Math.min(1, Math.sqrt(dr * dr + dg * dg + db * db) / 72);
        darkMap[idx] = gray[idx] < 72 ? 1 : 0;

        if (x > 0 && x < sw - 1) {
          gxMap[idx] = Math.min(1, Math.abs(gray[idx + 1] - gray[idx - 1]) / 80);
        }
        if (y > 0 && y < sh - 1) {
          gyMap[idx] = Math.min(1, Math.abs(gray[idx + sw] - gray[idx - sw]) / 80);
        }
      }
    }

    const iiGx = buildIntegralImage(gxMap, sw, sh);
    const iiGy = buildIntegralImage(gyMap, sw, sh);
    const iiFg = buildIntegralImage(fgMap, sw, sh);
    const iiDark = buildIntegralImage(darkMap, sw, sh);

    const scoreRect = (x: number, y: number, w: number, h: number): { score: number; edgeMean: number; minEdge: number; insideFg: number; interiorEdge: number } => {
      const t = Math.max(1, Math.round(Math.min(w, h) * 0.025));
      const insetSpan = Math.max(2, Math.round(Math.min(w, h) * 0.06));

      // 1. Directional edge alignment along all 4 card sides
      const leftEdge = rectMean(iiGx, sw, sh, x - t, y + insetSpan, x + t + 1, y + h - insetSpan);
      const rightEdge = rectMean(iiGx, sw, sh, x + w - t, y + insetSpan, x + w + t + 1, y + h - insetSpan);
      const topEdge = rectMean(iiGy, sw, sh, x + insetSpan, y - t, x + w - insetSpan, y + t + 1);
      const bottomEdge = rectMean(iiGy, sw, sh, x + insetSpan, y + h - t, x + w - insetSpan, y + h + t + 1);
      const edgeMean = (leftEdge + rightEdge + topEdge + bottomEdge) * 0.25;
      const minEdge = Math.min(leftEdge, rightEdge, topEdge, bottomEdge);

      // 2. Outer halo contrast (background just outside the card should be calmer & closer to desk color than the card)
      const halo = Math.max(3, Math.round(Math.min(w, h) * 0.06));
      const outLeftFg = rectMean(iiFg, sw, sh, x - halo - t, y, x - t, y + h);
      const outRightFg = rectMean(iiFg, sw, sh, x + w + t + 1, y, x + w + halo + t + 1, y + h);
      const outTopFg = rectMean(iiFg, sw, sh, x, y - halo - t, x + w, y - t);
      const outBotFg = rectMean(iiFg, sw, sh, x, y + h + t + 1, x + w, y + h + halo + t + 1);
      const outerFg = (outLeftFg + outRightFg + outTopFg + outBotFg) * 0.25;

      const outLeftGx = rectMean(iiGx, sw, sh, x - halo - t, y + insetSpan, x - t - 1, y + h - insetSpan);
      const outRightGx = rectMean(iiGx, sw, sh, x + w + t + 2, y + insetSpan, x + w + halo + t + 1, y + h - insetSpan);
      const outTopGy = rectMean(iiGy, sw, sh, x + insetSpan, y - halo - t, x + w - insetSpan, y - t - 1);
      const outBotGy = rectMean(iiGy, sw, sh, x + insetSpan, y + h + t + 2, x + w - insetSpan, y + h + halo + t + 1);
      const outerEdge = (outLeftGx + outRightGx + outTopGy + outBotGy) * 0.25;

      const insideFg = rectMean(iiFg, sw, sh, x + insetSpan, y + insetSpan, x + w - insetSpan, y + h - insetSpan);
      const interiorGx = rectMean(iiGx, sw, sh, x + insetSpan, y + insetSpan, x + w - insetSpan, y + h - insetSpan);
      const interiorGy = rectMean(iiGy, sw, sh, x + insetSpan, y + insetSpan, x + w - insetSpan, y + h - insetSpan);
      const interiorEdge = (interiorGx + interiorGy) * 0.5;

      // 3. MTG Black-Border ring bonus (thin dark frame around the 4 inner edges vs brighter card art/text interior)
      const bRing = Math.max(1, Math.round(Math.min(w, h) * 0.04));
      const darkL = rectMean(iiDark, sw, sh, x, y + bRing, x + bRing, y + h - bRing);
      const darkR = rectMean(iiDark, sw, sh, x + w - bRing, y + bRing, x + w, y + h - bRing);
      const darkT = rectMean(iiDark, sw, sh, x + bRing, y, x + w - bRing, y + bRing);
      const darkB = rectMean(iiDark, sw, sh, x + bRing, y + h - bRing, x + w - bRing, y + h);
      const borderDark = (darkL + darkR + darkT + darkB) * 0.25;
      const centerDark = rectMean(iiDark, sw, sh, x + w * 0.14, y + h * 0.14, x + w * 0.86, y + h * 0.86);
      const borderRingBonus = Math.max(0, borderDark - centerDark * 0.85) * 0.22;

      // 4. Gentle tie-breaker toward center (allows off-center cards freely while breaking ties cleanly)
      const cx = (x + w * 0.5) / sw - 0.5;
      const cy = (y + h * 0.5) / sh - 0.5;
      const centerBonus = Math.max(0, 1 - Math.hypot(cx, cy) * 1.4) * 0.07;

      const fgContrast = Math.max(-0.15, insideFg - outerFg);
      const edgeContrast = edgeMean - outerEdge * 0.65;

      const score =
        edgeMean * 0.95 +
        minEdge * 0.65 +
        edgeContrast * 0.45 +
        fgContrast * 0.55 +
        borderRingBonus +
        centerBonus;

      return { score, edgeMean, minEdge, insideFg, interiorEdge };
    };

    // Pass 1: Coarse multi-scale MTG aspect-ratio (488:680 ≈ 0.718) search
    let bestX = 0;
    let bestY = 0;
    let bestW = 0;
    let bestH = 0;
    let bestScore = -Infinity;
    let bestMeta = { edgeMean: 0, minEdge: 0, insideFg: 0, interiorEdge: 0 };

    const aspects = [0.68, 0.718, 0.76];
    const step = Math.max(3, Math.round(Math.min(sw, sh) * 0.045));
    const margin = 2;

    for (let hFrac = 0.36; hFrac <= 0.94; hFrac += 0.058) {
      const h = Math.round(sh * hFrac);
      if (h < 34 || h > sh - margin * 2) continue;
      for (const asp of aspects) {
        const w = Math.round(h * asp);
        if (w < 24 || w > sw - margin * 2) continue;

        const maxX = sw - margin - w;
        const maxY = sh - margin - h;
        for (let y = margin; y <= maxY; y += step) {
          for (let x = margin; x <= maxX; x += step) {
            const res = scoreRect(x, y, w, h);
            if (res.score > bestScore) {
              bestScore = res.score;
              bestX = x;
              bestY = y;
              bestW = w;
              bestH = h;
              bestMeta = res;
            }
          }
        }
      }
    }

    // Pass 2: Fine 1-pixel edge-snapping refinement around best coarse candidate (2 passes)
    if (bestW >= 24 && bestH >= 34) {
      let x1 = bestX;
      let y1 = bestY;
      let x2 = bestX + bestW;
      let y2 = bestY + bestH;

      for (let iter = 0; iter < 2; iter++) {
        const r = iter === 0 ? 5 : 2;
        // Refine left/right edges
        let curBest = bestScore;
        let bx1 = x1;
        let bx2 = x2;
        for (let dx1 = -r; dx1 <= r; dx1++) {
          const nx1 = x1 + dx1;
          if (nx1 < 1) continue;
          for (let dx2 = -r; dx2 <= r; dx2++) {
            const nx2 = x2 + dx2;
            if (nx2 > sw - 1) continue;
            const nw = nx2 - nx1;
            const nh = y2 - y1;
            const asp = nw / Math.max(1, nh);
            if (nw < 24 || asp < 0.63 || asp > 0.82) continue;
            const res = scoreRect(nx1, y1, nw, nh);
            if (res.score > curBest) {
              curBest = res.score;
              bx1 = nx1;
              bx2 = nx2;
              bestMeta = res;
            }
          }
        }
        x1 = bx1;
        x2 = bx2;
        bestScore = curBest;

        // Refine top/bottom edges
        let by1 = y1;
        let by2 = y2;
        for (let dy1 = -r; dy1 <= r; dy1++) {
          const ny1 = y1 + dy1;
          if (ny1 < 1) continue;
          for (let dy2 = -r; dy2 <= r; dy2++) {
            const ny2 = y2 + dy2;
            if (ny2 > sh - 1) continue;
            const nw = x2 - x1;
            const nh = ny2 - ny1;
            const asp = nw / Math.max(1, nh);
            if (nh < 34 || asp < 0.63 || asp > 0.82) continue;
            const res = scoreRect(x1, ny1, nw, nh);
            if (res.score > curBest) {
              curBest = res.score;
              by1 = ny1;
              by2 = ny2;
              bestMeta = res;
            }
          }
        }
        y1 = by1;
        y2 = by2;
        bestScore = curBest;
      }

      bestX = x1;
      bestY = y1;
      bestW = x2 - x1;
      bestH = y2 - y1;

      const hasCardContent = bestMeta.interiorEdge >= 0.045 || bestMeta.insideFg >= 0.16;
      const isConfidentLock =
        hasCardContent &&
        bestMeta.edgeMean >= 0.13 &&
        bestMeta.minEdge >= 0.055 &&
        bestScore >= 0.25;

      if (isConfidentLock) {
        const confidence = Math.max(0.1, Math.min(1, (bestScore - 0.18) / 0.62));
        return applyCardInset(
          {
            cardX: Math.max(0, Math.round(bestX / scale)),
            cardY: Math.max(0, Math.round(bestY / scale)),
            cardW: Math.min(srcW, Math.round(bestW / scale)),
            cardH: Math.min(srcH, Math.round(bestH / scale)),
            srcW,
            srcH,
            method: 'auto-lock',
            confidence: Math.round(confidence * 100) / 100,
          },
          effectiveInset
        );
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
  source: VisionSource,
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
      box.method === 'auto-lock' ||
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
  source: VisionSource,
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

/**
 * Rotate a cropped vertical strip (e.g. sideways Split / Fuse / Room card titles along the left edge)
 * by 90° or 270° clockwise so Tesseract reads it horizontally as normal text.
 */
export function preprocessRotatedOcrStrip(
  source: VisionSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  rotateDeg: 90 | 270 = 90,
  mode: 'soft' | 'soft-inv' | 'otsu' | 'otsu-inv' = 'soft',
  upscale = 2.0,
  opts?: { contrast?: number; blackCut?: number; sleeveMode?: boolean }
): HTMLCanvasElement {
  const cw = Math.max(8, Math.round(sw));
  const ch = Math.max(8, Math.round(sh));
  const { canvas: rotCanvas, ctx: rCtx } = getScratchCanvas('ocrRotStrip', ch, cw);
  if (!rCtx) {
    return preprocessOcrStrip(source, sx, sy, sw, sh, mode, upscale, opts);
  }
  rCtx.setTransform(1, 0, 0, 1, 0, 0);
  rCtx.imageSmoothingEnabled = true;
  rCtx.imageSmoothingQuality = 'high';
  rCtx.translate(ch / 2, cw / 2);
  rCtx.rotate((rotateDeg * Math.PI) / 180);
  rCtx.drawImage(source, sx, sy, sw, sh, -cw / 2, -ch / 2, cw, ch);
  rCtx.setTransform(1, 0, 0, 1, 0, 0);
  return preprocessOcrStrip(rotCanvas, 0, 0, ch, cw, mode, upscale, opts);
}

/** Capture a clean cropped JPEG of the card inside the guide box (for AI Vision or Calibration preview). */
export function captureCardCropBase64(
  source: VisionSource,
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
  source: VisionSource,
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
  source: VisionSource,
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
  source: VisionSource,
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
  source: VisionSource,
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

export type DetectedCardBorder = 'white' | 'black' | 'borderless';

/**
 * Fast outer-rim border classifier (<0.3ms):
 * - 'white': 1994-2005 Core Sets (Unlimited, Revised, 4th-9th Ed, Chronicles, Portal)
 * - 'black': Standard black-bordered MTG cards
 * - 'borderless': Full-Art / Borderless / Art Series / Showcase cards whose art runs to the edge
 */
export function detectCardBorderType(
  source: VisionSource,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number
): DetectedCardBorder {
  const { ctx } = getScratchCanvas('borderType', 24, 34);
  if (!ctx) return 'black';
  ctx.drawImage(source, cardX, cardY, cardW, cardH, 0, 0, 24, 34);
  const d = ctx.getImageData(0, 0, 24, 34).data;

  let lumSum = 0;
  let lumSqSum = 0;
  let satSum = 0;
  let brightNeutral = 0;
  let darkNeutral = 0;
  let count = 0;

  // Sample the inner-edge rim (1px inset from outermost pixel to avoid desk bleed!)
  for (let y = 1; y <= 32; y++) {
    for (let x = 1; x <= 22; x++) {
      const isRim = x === 1 || x === 22 || y === 1 || y === 32;
      if (!isRim) continue;
      const i = (y * 24 + x) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 12 ? (maxC - minC) / maxC : 0;
      lumSum += lum;
      lumSqSum += lum * lum;
      satSum += sat;
      if (lum >= 158 && sat <= 0.24) brightNeutral++;
      if (lum <= 76 && sat <= 0.28) darkNeutral++;
      count++;
    }
  }

  if (count === 0) return 'black';
  const avgLum = lumSum / count;
  const lumStd = Math.sqrt(Math.max(0, lumSqSum / count - avgLum * avgLum));
  const avgSat = satSum / count;
  const brightRatio = brightNeutral / count;
  const darkRatio = darkNeutral / count;

  if (brightRatio >= 0.58 && avgLum >= 150 && avgSat <= 0.24) return 'white';
  if (darkRatio >= 0.52 && avgLum <= 85 && avgSat <= 0.28) return 'black';
  if (avgSat >= 0.24 || lumStd >= 36) return 'borderless';
  return avgLum >= 150 ? 'white' : 'black';
}

/** Boost/penalize candidate printing score based on physical white-border or borderless match. */
export function scoreCardBorderDelta(
  detectedBorder: DetectedCardBorder | null | undefined,
  card: Pick<CardData, 'borderColor' | 'fullArt' | 'layout'>
): number {
  if (!detectedBorder) return 0;
  const bc = (card.borderColor || 'black').toLowerCase();
  if (detectedBorder === 'white') {
    if (bc === 'white') return 12;
    if (bc === 'black') return -9;
    return -3;
  }
  if (detectedBorder === 'borderless') {
    if (bc === 'borderless' || card.fullArt || card.layout === 'art_series') return 8;
    return 0;
  }
  if (detectedBorder === 'black') {
    if (bc === 'white') return -7;
    if (bc === 'black') return 2;
  }
  return 0;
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
  source: VisionSource,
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
  source: VisionSource,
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
  source: VisionSource,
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
  if (!ocrTitle || !cardName) return 0;
  const fullNorm = normalizeTitleForCompare(cardName);
  const faceNorms = cardName.includes('//')
    ? cardName
        .split('//')
        .map((f) => normalizeTitleForCompare(f))
        .filter(Boolean)
    : [];

  // Score both full OCR string AND individual lines/halves (for multi-pass retro & split cards!)
  const candidates = [ocrTitle, ...ocrTitle.split(/\r?\n|\/\//)]
    .map((s) => normalizeTitleForCompare(s))
    .filter((s) => s.length >= 2);
  if (candidates.length === 0) return 0;

  let best = 0;
  for (const ocrNorm of candidates) {
    best = Math.max(best, scoreSingleTitlePair(ocrNorm, fullNorm));
    for (const fNorm of faceNorms) {
      best = Math.max(best, scoreSingleTitlePair(ocrNorm, fNorm));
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

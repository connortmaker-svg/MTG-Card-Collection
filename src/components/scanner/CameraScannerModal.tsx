import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Camera,
  Upload,
  Loader2,
  Plus,
  Minus,
  Check,
  Eye,
  AlertCircle,
  ScanLine,
  Search,
  Layers,
  Trash2,
  Image as ImageIcon,
  DollarSign,
  Database,
  Volume2,
  VolumeX,
  Zap,
  Crown,
  Focus,
  RefreshCw,
  ZoomIn,
  Settings,
  ChevronRight,
  Inbox,
  RotateCw,
  Maximize2,
} from 'lucide-react';
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';
import { api } from '../../api';
import type { CardData, CollectionEntry, CommanderDeck, DeckCardEntry } from '../../types';
import {
  allowsMultipleCopies,
  canBeCommander,
  formatUsd,
  getPrimaryCardType,
  isBasicLand,
} from '../../utils/mtg';
import {
  compareCardSignatures,
  computeMotionThumbDiff,
  computeTitleSimilarity,
  detectCardBorderType,
  detectCardBounds,
  extractCardVisualSignature,
  loadCameraCalibration,
  loadReferenceCardSignature,
  preprocessOcrStrip,
  preprocessRotatedOcrStrip,
  sampleCardMotionThumb,
  saveCameraCalibration,
  scaleCardBox,
  scoreCardBorderDelta,
  scoreCardFrameColorDelta,
  smoothCardBox,
  type CameraCalibration,
  type CardMotionThumb,
  type CardVisualSignature,
  type DetectedCardBorder,
  type DetectedCardBox,
  type VisualMatchBreakdown,
} from '../../utils/cardVision';
import {
  bestProbeMatch,
  clearMossHashDb,
  computeMossProbeHashes,
  countCachedMossCards,
  getMossDbStats,
  getOrComputeCardMossHash,
  indexCardsIntoMossDb,
  minProbeDistance,
  mossDistanceToPct,
  searchMossHashDb,
  type MossRgbHash,
} from '../../utils/mossHash';
import {
  applySafeTrackConstraint,
  getShortCameraLensLabel,
  isLikelyUltraWideLabel,
  isRearCameraLabel,
  openMobileFriendlyCameraStream,
  readCameraCapabilities,
  scoreRearCameraDevice,
  triggerCameraTapFocus,
  wakeCameraAutofocus,
  type CameraControlCapabilities,
} from '../../utils/mobileCamera';

interface CameraScannerModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  onClose: () => void;
  onAddCollection: (card: CardData, isFoil: boolean, purchasePriceUsd?: number | null) => Promise<void>;
  onBulkAddCollection?: (
    items: { card: CardData; quantity: number; foilQuantity: number; purchasePriceUsd?: number | null }[],
    totalBulkCost?: number | null
  ) => Promise<{ addedCount: number; perCardCost: number | null }>;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  /** Optional: open scanner directly in Physical Deck Validation mode to verify every card in this deck */
  validateDeck?: CommanderDeck | null;
  /** Optional: open scanner in Collection Validation mode to verify your entire collection */
  validateCollection?: boolean;
  /** Optional: open scanner in Physical Deck Builder mode to scan a brand-new physical deck */
  buildPhysicalDeckMode?: boolean;
  /** Optional: scan cards directly into an existing physical deck */
  buildPhysicalDeckTarget?: CommanderDeck | null;
  /** Optional: preset name, collection sync mode, and paid price (e.g. from Bulk Insert -> Scan Cards) */
  buildDeckPreset?: {
    name?: string;
    collectionSync?: 'ensure' | 'add-all' | 'none';
    totalPaidUsd?: number | null;
  } | null;
  /** Save handler invoked when committing a scanned Physical Deck */
  onSaveScannedPhysicalDeck?: (payload: {
    targetDeckId?: string | null;
    name: string;
    coverArt: string;
    cards: DeckCardEntry[];
    collectionSync: 'ensure' | 'add-all' | 'none';
    totalPaidUsd?: number | null;
  }) => Promise<void>;
}

interface CandidateMatch {
  card: CardData;
  reason: string;
  artScore?: number; // 0..100 combined multi-region visual printing match score
  matchBreakdown?: VisualMatchBreakdown;
}

interface BulkQueueItem {
  key: string; // `${card.id}:${isFoil ? 'f' : 'n'}`
  card: CardData;
  isFoil: boolean;
  quantity: number;
  isCommander?: boolean;
}

function getRarityBadgeMeta(rarity?: string): {
  label: string;
  short: string;
  darkPill: string;
  lightPill: string;
} {
  const r = (rarity || '').trim().toLowerCase();
  if (r === 'mythic') {
    return {
      label: 'Mythic',
      short: 'M',
      darkPill: 'bg-[#ea580c]/30 border-[#fb923c] text-[#fed7aa]',
      lightPill: 'bg-[#ffedd5] border-[#ea580c] text-[#9a3412]',
    };
  }
  if (r === 'rare') {
    return {
      label: 'Rare',
      short: 'R',
      darkPill: 'bg-[#ca8a04]/30 border-[#facc15] text-[#fef08a]',
      lightPill: 'bg-[#fef9c3] border-[#b45309] text-[#854d0e]',
    };
  }
  if (r === 'uncommon') {
    return {
      label: 'Uncommon',
      short: 'U',
      darkPill: 'bg-[#94a3b8]/25 border-[#cbd5e1] text-[#e2e8f0]',
      lightPill: 'bg-[#e2e8f0] border-[#64748b] text-[#334155]',
    };
  }
  if (r === 'special' || r === 'bonus') {
    return {
      label: r === 'bonus' ? 'Bonus' : 'Special',
      short: 'S',
      darkPill: 'bg-[#9333ea]/30 border-[#c084fc] text-[#e9d5ff]',
      lightPill: 'bg-[#f3e8ff] border-[#7e22ce] text-[#6b21a8]',
    };
  }
  return {
    label: r ? r.charAt(0).toUpperCase() + r.slice(1) : 'Common',
    short: 'C',
    darkPill: 'bg-white/10 border-white/30 text-white/85',
    lightPill: 'bg-[#e7dec8] border-[#8a7554] text-[#3f311c]',
  };
}

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  open,
  collection,
  onClose,
  onAddCollection,
  onBulkAddCollection,
  onInspectCard,
  validateDeck = null,
  validateCollection = false,
  buildPhysicalDeckMode = false,
  buildPhysicalDeckTarget = null,
  buildDeckPreset = null,
  onSaveScannedPhysicalDeck,
}) => {
  const isDeckValidateMode = Boolean(validateDeck || validateCollection);
  const isDeckBuildMode = !isDeckValidateMode && Boolean(buildPhysicalDeckMode || buildPhysicalDeckTarget);
  const [mode, setMode] = useState<'camera' | 'upload'>('camera');
  const [scanWorkflow, setScanWorkflow] = useState<'single' | 'bulk'>('bulk');

  // Moss Machine Local RGB-256 pHash Database state
  const [mossStats, setMossStats] = useState<{ totalCards: number; sets: { code: string; count: number }[] }>({
    totalCards: 0,
    sets: [],
  });
  const [indexSetInput, setIndexSetInput] = useState('');
  const [indexingState, setIndexingState] = useState<{
    setCode: string;
    done: number;
    total: number;
  } | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);
  const lastMossProbesRef = useRef<MossRgbHash[]>([]);

  // Per-camera stage, movable/resizable golden guide box & full-screen bottom-sheet state
  const [cropEditMode, setCropEditMode] = useState(false);
  const [guideBox, setGuideBox] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const guideBoxRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  guideBoxRef.current = guideBox;
  const guideDragRef = useRef<{
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se';
    pointerId: number;
    startClientX: number;
    startClientY: number;
    stageW: number;
    stageH: number;
    startBox: { x: number; y: number; w: number; h: number };
    moved: boolean;
  } | null>(null);
  const dragSuppressClickAtRef = useRef(0);
  const [videoDrawRect, setVideoDrawRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const videoStageRef = useRef<HTMLDivElement>(null);
  const guideFrameRef = useRef<HTMLDivElement>(null);
  const [activeSheet, setActiveSheet] = useState<
    'none' | 'queue' | 'settings' | 'printings' | 'lookup'
  >('none');
  const [selectedFoil, setSelectedFoil] = useState(false);
  const [addedToast, setAddedToast] = useState<string | null>(null);
  const addedToastTimerRef = useRef<number | null>(null);

  const loadSavedGuideBox = useCallback((deviceId: string) => {
    try {
      const raw = localStorage.getItem(`mtg_scanner_guide_box_${deviceId || 'default'}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { x?: number; y?: number; w?: number; h?: number };
      if (
        typeof parsed.x === 'number' &&
        typeof parsed.y === 'number' &&
        typeof parsed.w === 'number' &&
        typeof parsed.h === 'number' &&
        Number.isFinite(parsed.x) &&
        Number.isFinite(parsed.y) &&
        Number.isFinite(parsed.w) &&
        Number.isFinite(parsed.h) &&
        parsed.w >= 0.025 &&
        parsed.h >= 0.035 &&
        parsed.w <= 0.98 &&
        parsed.h <= 0.92
      ) {
        return {
          x: Math.max(0.01, Math.min(0.99 - parsed.w, parsed.x)),
          y: Math.max(0.01, Math.min(0.99 - parsed.h, parsed.y)),
          w: parsed.w,
          h: parsed.h,
        };
      }
    } catch {
      // ignore storage errors
    }
    return null;
  }, []);

  const saveGuideBoxForCamera = useCallback(
    (deviceId: string, box: { x: number; y: number; w: number; h: number } | null) => {
      try {
        const key = `mtg_scanner_guide_box_${deviceId || 'default'}`;
        if (!box) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, JSON.stringify(box));
        }
      } catch {
        // ignore storage errors
      }
    },
    []
  );

  // Physical Deck Validator state (check off cards in `validateDeck` as you scan!)
  const [deckCheckedMap, setDeckCheckedMap] = useState<Record<string, number>>({});
  const [deckUnexpected, setDeckUnexpected] = useState<{ card: CardData; count: number }[]>([]);
  const [deckLastVerdict, setDeckLastVerdict] = useState<{
    status: 'exact' | 'alt-printing' | 'already-checked' | 'not-in-deck';
    card: CardData;
    message: string;
  } | null>(null);
  const [deckAuditTab, setDeckAuditTab] = useState<'remaining' | 'verified' | 'unexpected'>('remaining');
  const [deckAuditFilter, setDeckAuditFilter] = useState('');
  const [deckSoundEnabled, setDeckSoundEnabled] = useState(true);
  const [valueAlertEnabled, setValueAlertEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('mtg_bulk_value_alert_on');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [valueAlertThreshold, setValueAlertThreshold] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('mtg_bulk_value_alert_usd'));
      return Number.isFinite(saved) && saved >= 1 ? saved : 5;
    } catch {
      return 5;
    }
  });
  const lastValueAlertRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastDeckAutoCheckRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });

  // Unlock & play crisp Web Audio feedback chimes (works on iPhone 15 Safari after first tap!)
  const unlockAudio = useCallback(() => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new Ctx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  const playAuditPing = useCallback(
    (kind: 'exact' | 'alt-printing' | 'already-checked' | 'not-in-deck') => {
      if (!deckSoundEnabled) return;
      const ctx = unlockAudio();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        const playTone = (
          freq: number,
          startOffset: number,
          duration: number,
          type: OscillatorType = 'sine',
          gainPeak = 0.22
        ) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type;
          osc.frequency.setValueAtTime(freq, now + startOffset);
          gain.gain.setValueAtTime(0.0001, now + startOffset);
          gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + startOffset);
          osc.stop(now + startOffset + duration + 0.02);
        };

        if (kind === 'exact' || kind === 'alt-printing') {
          // Crisp, pleasant two-note verification ping (A5 -> E6)
          playTone(880, 0, 0.11, 'sine', 0.22);
          playTone(1318.5, 0.075, 0.18, 'sine', 0.24);
        } else if (kind === 'not-in-deck') {
          // Low double-buzz alert so you hear immediately if a wrong card is in the deck
          playTone(260, 0, 0.12, 'triangle', 0.22);
          playTone(195, 0.12, 0.18, 'triangle', 0.22);
        } else {
          // Soft neutral blip for already-checked card
          playTone(523.25, 0, 0.09, 'sine', 0.14);
        }
      } catch {
        // ignore audio errors
      }
    },
    [deckSoundEnabled, unlockAudio]
  );

  // LOUD, unmistakable "Cha-Ching / Jackpot" sound for high-value $$$ cards during bulk scanning!
  const playHighValueJackpot = useCallback(
    (tier: 'money' | 'huge') => {
      const ctx = unlockAudio();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-12, now);
        comp.knee.setValueAtTime(16, now);
        comp.ratio.setValueAtTime(6, now);
        comp.connect(ctx.destination);

        const hitNote = (
          freq: number,
          offset: number,
          dur: number,
          type: OscillatorType,
          peak: number
        ) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type;
          osc.frequency.setValueAtTime(freq, now + offset);
          gain.gain.setValueAtTime(0.0001, now + offset);
          gain.gain.exponentialRampToValueAtTime(peak, now + offset + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
          osc.connect(gain);
          gain.connect(comp);
          osc.start(now + offset);
          osc.stop(now + offset + dur + 0.03);
        };

        if (tier === 'huge') {
          // HUGE MONEY HIT (e.g. $25+): Loud brassy rising jackpot fanfare + ringing cash-register bells!
          const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98, 2093.0];
          notes.forEach((f, idx) => {
            hitNote(f, idx * 0.065, 0.28, 'triangle', 0.58);
            hitNote(f * 2, idx * 0.065, 0.22, 'sine', 0.34);
          });
          // Sustained loud bell chord shimmer
          hitNote(1046.5, 0.44, 0.72, 'triangle', 0.52);
          hitNote(1318.5, 0.44, 0.72, 'sine', 0.46);
          hitNote(1567.98, 0.44, 0.72, 'sine', 0.44);
          hitNote(2093.0, 0.46, 0.85, 'sine', 0.50);
          hitNote(3135.96, 0.48, 0.65, 'sine', 0.28);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([140, 60, 140, 60, 260]);
          }
        } else {
          // MONEY CARD HIT (>= threshold): Loud bright cash-register "CHA-CHING!" + coin sparkle
          hitNote(1046.5, 0.0, 0.14, 'triangle', 0.55);
          hitNote(1318.5, 0.07, 0.16, 'triangle', 0.55);
          hitNote(1567.98, 0.14, 0.22, 'triangle', 0.58);
          // Metallic cash-register bell ring
          hitNote(2093.0, 0.20, 0.62, 'sine', 0.62);
          hitNote(2637.02, 0.20, 0.58, 'sine', 0.44);
          hitNote(3135.96, 0.22, 0.48, 'sine', 0.32);
          hitNote(4186.01, 0.22, 0.36, 'sine', 0.22);
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([110, 50, 190]);
          }
        }
      } catch {
        // ignore audio errors
      }
    },
    [unlockAudio]
  );

  const [calibration, setCalibration] = useState<CameraCalibration>(() =>
    loadCameraCalibration('default')
  );
  const [, setLiveBox] = useState<DetectedCardBox | null>(null);
  const liveBoxRef = useRef<DetectedCardBox | null>(null);
  const [uploadAutoCrop, setUploadAutoCrop] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem('mtg_scanner_last_camera_id') || '';
    } catch {
      return '';
    }
  });
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const rotationDegRef = useRef<0 | 90 | 180 | 270>(0);
  rotationDegRef.current = rotationDeg;
  const [videoFitMode, setVideoFitMode] = useState<'cover' | 'contain'>('cover');
  const videoFitModeRef = useRef<'cover' | 'contain'>('cover');
  videoFitModeRef.current = videoFitMode;
  // Universal digital viewfinder zoom (1.0x..6.0x) & pan (-0.48..0.48) so ANY webcam/phone can zoom tightly onto small desk cards!
  const [viewZoom, setViewZoom] = useState<number>(1);
  const viewZoomRef = useRef<number>(1);
  viewZoomRef.current = viewZoom;
  const [viewPan, setViewPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const viewPanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  viewPanRef.current = viewPan;
  const panDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    dispW: number;
    dispH: number;
    moved: boolean;
  } | null>(null);
  const [videoLayout, setVideoLayout] = useState<{
    cssW: number;
    cssH: number;
    centerX: number;
    centerY: number;
    dispLeft: number;
    dispTop: number;
    dispW: number;
    dispH: number;
    scale: number;
    effW: number;
    effH: number;
  } | null>(null);
  const rotatedFrameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [camCaps, setCamCaps] = useState<CameraControlCapabilities | null>(null);
  const [cameraZoom, setCameraZoom] = useState<number>(1);
  const [manualFocusEnabled, setManualFocusEnabled] = useState(false);
  const [manualFocusDist, setManualFocusDist] = useState<number>(0);
  const [tapFocusReticle, setTapFocusReticle] = useState<{
    left: number;
    top: number;
    status: 'focusing' | 'locked';
  } | null>(null);
  const tapFocusTimerRef = useRef<number | null>(null);
  const autoPickedBestLensRef = useRef(false);
  const cameraSessionRef = useRef(0);
  const nativeCamInputRef = useRef<HTMLInputElement | null>(null);

  // OCR engine & Card Slinger motion-gated auto-scan state
  const workerRef = useRef<TesseractWorker | null>(null);
  const [ocrReady, setOcrReady] = useState(false);
  const [, setOcrStatus] = useState('Initializing local OCR engine...');
  const [scanning, setScanning] = useState(false);
  const [, setArtMatching] = useState(false);
  const [autoScan, setAutoScan] = useState(false);
  const [quickSling, setQuickSling] = useState(false);
  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  const awaitingConfirmRef = useRef(false);
  const lastAutoQueuedRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });
  const [slingerState, setSlingerState] = useState<
    'idle' | 'empty' | 'moving' | 'settling' | 'scanning' | 'awaiting-confirm' | 'waiting-next' | 'unclear'
  >('idle');
  // Adaptive stack-height zoom factor (1.00 = bottom of tray; grows smoothly to ~1.45x as sleeved cards pile up!)
  const [, setStackScale] = useState(1.0);
  const stackScaleRef = useRef(1.0);
  const resetStackScale = useCallback(() => {
    stackScaleRef.current = 1.0;
    setStackScale(1.0);
  }, []);
  const updateStackScale = useCallback((matchedScale?: number) => {
    if (!matchedScale || !Number.isFinite(matchedScale)) return;
    const prev = stackScaleRef.current;
    let next: number;
    // If the 1.0x baseline anchor won after a tall stack, the user emptied the tray -> snap back immediately!
    if (Math.abs(matchedScale - 1.0) <= 0.02 && prev > 1.08) {
      next = 1.0;
    } else {
      next = Math.max(0.88, Math.min(1.55, prev * 0.35 + matchedScale * 0.65));
    }
    const rounded = Math.round(next * 100) / 100;
    stackScaleRef.current = rounded;
    setStackScale(rounded);
  }, []);
  const [auditIndexState, setAuditIndexState] = useState<{
    cached: number;
    total: number;
    indexing: boolean;
  }>({ cached: 0, total: 0, indexing: false });

  // Smart set-lock helper for scanning a box / bundle / precon of bulk cards
  const [preferredSet, setPreferredSet] = useState<string>('');
  const [, setLastDetectedSet] = useState<string>('');

  // Recognition results
  const [bestMatch, setBestMatch] = useState<CardData | null>(null);
  const [bestReason, setBestReason] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<CandidateMatch[]>([]);
  const [, setIsLandMode] = useState(false);
  const [, setHasMultiPrints] = useState(false);
  const [landFilter, setLandFilter] = useState('');
  const [landFullArtOnly, setLandFullArtOnly] = useState(false);
  const [, setDetectedSignals] = useState<{
    setCode: string | null;
    collectorNumber: string | null;
    year: string | null;
    artist: string | null;
  } | null>(null);
  const [, setOcrDebug] = useState<{ title: string; bottom: string }>({ title: '', bottom: '' });
  const [manualCorrection, setManualCorrection] = useState('');
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  // 2-Line Bottom-of-Card Code Lookup (matches the 2 physical lines printed on the bottom-left of MTG cards)
  const [bottomLine1, setBottomLine1] = useState(''); // e.g. "0278" or "L 0278" or "M 0255"
  const [bottomLine2, setBottomLine2] = useState(''); // e.g. "BLB" or "BLB • EN"
  const [bottomLookupError, setBottomLookupError] = useState<string | null>(null);
  const lastCardSigRef = useRef<CardVisualSignature | null>(null);

  // Single-card mode state (resets per card so a price never leaks across printings!)
  const [scanPaidInput, setScanPaidInput] = useState('');
  const [scanUseMarket, setScanUseMarket] = useState(false);
  const [, setScanPaidError] = useState<string | null>(null);
  const [sessionAdded, setSessionAdded] = useState<
    { card: CardData; isFoil: boolean; paidUsd: number | null; time: string }[]
  >([]);
  const [, setJustAddedId] = useState<string | null>(null);

  // Bulk Lot Queue + Bulk Purchase Price Splitter state
  const [bulkQueue, setBulkQueue] = useState<BulkQueueItem[]>([]);
  const [bulkQtyInput, setBulkQtyInput] = useState('1');
  const [bulkTotalPriceInput, setBulkTotalPriceInput] = useState('');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkSuccessBanner, setBulkSuccessBanner] = useState<string | null>(null);

  // Build Physical Deck Scanner state (when scanning cards directly into a new or existing Physical Deck)
  const [deckBuildName, setDeckBuildName] = useState('');
  const [deckBuildNameEdited, setDeckBuildNameEdited] = useState(false);
  const [deckBuildSync, setDeckBuildSync] = useState<'ensure' | 'add-all' | 'none'>('ensure');
  const [, setDeckBuildDuplicateNotice] = useState<{
    card: CardData;
    isFoil: boolean;
    source: 'queue' | 'deck';
  } | null>(null);

  const existingTargetDeckHasCommander = useMemo(
    () =>
      Boolean(
        buildPhysicalDeckTarget?.cards.some((e) => !e.isMaybeboard && e.isCommander)
      ),
    [buildPhysicalDeckTarget]
  );

  const existingTargetSingletonKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!buildPhysicalDeckTarget) return keys;
    for (const e of buildPhysicalDeckTarget.cards) {
      if (e.isMaybeboard) continue;
      if (e.card.oracleId) keys.add(`o:${e.card.oracleId}`);
      keys.add(`n:${(e.card.name || '').trim().toLowerCase()}`);
    }
    return keys;
  }, [buildPhysicalDeckTarget]);

  // Keep scanWorkflow locked to 'bulk' and reset deck build form state when opening in Build Physical Deck mode
  useEffect(() => {
    if (!open || !isDeckBuildMode) return;
    setScanWorkflow('bulk');
    const presetName = buildPhysicalDeckTarget?.name || buildDeckPreset?.name || '';
    setDeckBuildName(presetName);
    setDeckBuildNameEdited(Boolean(presetName));
    setDeckBuildSync(buildDeckPreset?.collectionSync || 'ensure');
    setBulkTotalPriceInput(
      buildDeckPreset?.totalPaidUsd !== undefined && buildDeckPreset?.totalPaidUsd !== null
        ? buildDeckPreset.totalPaidUsd.toFixed(2)
        : ''
    );
    setDeckBuildDuplicateNotice(null);
    setBulkError(null);
    setBulkSuccessBanner(null);
  }, [open, isDeckBuildMode, buildPhysicalDeckTarget?.id, buildDeckPreset]);

  const parsedBulkQty = useMemo(() => {
    const n = Math.floor(Number(bulkQtyInput));
    return Number.isFinite(n) && n >= 1 ? Math.min(999, n) : 1;
  }, [bulkQtyInput]);

  // Upload photo state
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const uploadedImgRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Video, stream & Card Slinger motion-gate refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const autoScanTimerRef = useRef<number | null>(null);
  const isBusyRef = useRef(false);
  const slingerMotionRef = useRef<{
    prevThumb: CardMotionThumb | null;
    lastScannedThumb: CardMotionThumb | null;
    stableCount: number;
    motionCount: number;
    peakDiffDuringMotion: number;
    sawCardTransition: boolean;
    retryCount: number;
    lastScanAt: number;
    nextAllowedAt: number;
  }>({
    prevThumb: null,
    lastScannedThumb: null,
    stableCount: 0,
    motionCount: 0,
    peakDiffDuringMotion: 0,
    sawCardTransition: false,
    retryCount: 0,
    lastScanAt: 0,
    nextAllowedAt: 0,
  });
  const pendingUnexpectedRef = useRef<{ id: string; at: number } | null>(null);
  const auditIndexAbortRef = useRef<AbortController | null>(null);
  const calibRef = useRef(calibration);
  calibRef.current = calibration;
  const cropEditModeRef = useRef(cropEditMode);
  cropEditModeRef.current = cropEditMode;

  // Reset per-card paid input & bulk quantity whenever the detected card changes
  useEffect(() => {
    setScanPaidInput('');
    setScanUseMarket(false);
    setScanPaidError(null);
    setBulkQtyInput('1');
    setSelectedFoil(false);
  }, [bestMatch?.id]);

  // Fire loud $$$ jackpot sound immediately when scanning a high-value card in Bulk mode!
  const bestMatchValueHit = useMemo(() => {
    if (!bestMatch || isDeckValidateMode || scanWorkflow !== 'bulk') return null;
    const regPrice = bestMatch.priceUsd ?? 0;
    const foilPrice = bestMatch.priceUsdFoil ?? 0;
    const primaryPrice = regPrice > 0 ? regPrice : foilPrice;
    const hugeCutoff = Math.max(25, valueAlertThreshold * 5);
    if (primaryPrice >= valueAlertThreshold) {
      return {
        price: primaryPrice,
        isFoilOnly: regPrice <= 0 && foilPrice > 0,
        tier: (primaryPrice >= hugeCutoff ? 'huge' : 'money') as 'huge' | 'money',
      };
    }
    return null;
  }, [bestMatch, isDeckValidateMode, scanWorkflow, valueAlertThreshold]);

  useEffect(() => {
    if (!open || !valueAlertEnabled || !bestMatch || !bestMatchValueHit) return;
    const now = Date.now();
    const prev = lastValueAlertRef.current;
    if (prev.id === bestMatch.id && now - prev.at < 2500) return;
    lastValueAlertRef.current = { id: bestMatch.id, at: now };
    playHighValueJackpot(bestMatchValueHit.tier);
  }, [open, valueAlertEnabled, bestMatch, bestMatchValueHit, playHighValueJackpot]);

  // Initialize local Tesseract OCR worker once when modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      if (workerRef.current) {
        setOcrReady(true);
        setOcrStatus('OCR Ready');
        return;
      }
      try {
        setOcrStatus('Loading local OCR engine (first run takes a few seconds)...');
        const worker = await createWorker('eng');
        if (cancelled) {
          await worker.terminate();
          return;
        }
        workerRef.current = worker;
        setOcrReady(true);
        setOcrStatus('OCR Ready');
      } catch (err) {
        if (!cancelled) {
          setOcrStatus(
            `OCR failed to initialize: ${err instanceof Error ? err.message : 'Unknown error'}`
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Clean up worker on unmount
  useEffect(() => {
    return () => {
      if (workerRef.current) {
        workerRef.current.terminate().catch(() => {});
        workerRef.current = null;
      }
    };
  }, []);

  const applyTorchToStream = useCallback(async (stream: MediaStream | null, on: boolean): Promise<boolean> => {
    const track = stream?.getVideoTracks?.()[0];
    if (!track) return false;
    try {
      const caps = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
      if (!caps || !caps.torch) return false;
      await track.applyConstraints({
        advanced: [{ torch: on } as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }, []);

  const stopCamera = useCallback(() => {
    cameraSessionRef.current += 1;
    if (autoScanTimerRef.current) {
      window.clearInterval(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }
    setAutoScan(false);
    awaitingConfirmRef.current = false;
    setAwaitingConfirm(false);
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          const caps = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
          if (caps?.torch) {
            void track.applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => {});
          }
        } catch {
          // ignore
        }
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setCamCaps(null);
    setManualFocusEnabled(false);
    setTapFocusReticle(null);
    setVideoLayout(null);
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopCamera();
      const session = ++cameraSessionRef.current;
      setCameraError(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError(
            window.isSecureContext === false
              ? 'Live webcam access is blocked by the browser on plain HTTP. Open this site via HTTPS or http://localhost, or upload a card photo below.'
              : 'Your browser does not expose camera access (navigator.mediaDevices is unavailable). Check browser permissions or upload a photo below.'
          );
          return;
        }
        let stream: MediaStream;
        let usedDeviceId = deviceId;
        try {
          stream = await openMobileFriendlyCameraStream(deviceId);
        } catch (openErr) {
          // If a previously saved USB webcam was unplugged, cleanly fall back to any available webcam
          if (
            deviceId &&
            !(openErr instanceof DOMException && (openErr.name === 'NotAllowedError' || openErr.name === 'SecurityError'))
          ) {
            usedDeviceId = undefined;
            try {
              localStorage.removeItem('mtg_scanner_last_camera_id');
            } catch {
              // ignore
            }
            stream = await openMobileFriendlyCameraStream(undefined);
          } else {
            throw openErr;
          }
        }

        // Guard against React StrictMode / rapid camera switch holding a stale Windows USB webcam lock!
        if (cameraSessionRef.current !== session) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          try {
            await videoRef.current.play();
          } catch (playErr) {
            if (cameraSessionRef.current !== session) return;
            if (!(playErr instanceof DOMException && playErr.name === 'AbortError')) {
              throw playErr;
            }
          }
          if (cameraSessionRef.current !== session) return;
          setCameraReady(true);
        }

        const all = await navigator.mediaDevices.enumerateDevices();
        if (cameraSessionRef.current !== session) return;
        const cams = all.filter((d) => d.kind === 'videoinput');
        setDevices(cams);
        const activeTrack = stream.getVideoTracks()[0];
        const activeId = usedDeviceId || activeTrack?.getSettings?.().deviceId || cams[0]?.deviceId || 'default';
        const activeDev = cams.find((c) => c.deviceId === activeId);

        // Read hardware capabilities (AF modes, focusDistance, zoom, torch)
        const caps = readCameraCapabilities(activeTrack);

        // Multi-lens Android fix (e.g. Samsung Galaxy A15 50MP Main vs 5MP fixed-focus Ultrawide):
        // ONLY runs when mobile rear lenses exist — never overrides a desktop USB webcam!
        const hasMobileRearLenses = cams.some((c) => isRearCameraLabel(c.label));
        if (!usedDeviceId && !autoPickedBestLensRef.current && hasMobileRearLenses && cams.length > 1) {
          const rearCams = cams
            .map((d, idx) => ({ device: d, score: scoreRearCameraDevice(d, idx) }))
            .filter((x) => x.score > -50)
            .sort((a, b) => b.score - a.score);
          const bestRear = rearCams[0]?.device;
          const activeHasNoAf = !caps.supportsContinuousFocus && !caps.supportsSingleShotFocus;
          const activeIsUltraWide = Boolean(activeDev && isLikelyUltraWideLabel(activeDev.label));
          if (bestRear && bestRear.deviceId && bestRear.deviceId !== activeId && (activeIsUltraWide || activeHasNoAf)) {
            autoPickedBestLensRef.current = true;
            setSelectedDeviceId(bestRear.deviceId);
            void startCamera(bestRear.deviceId);
            return;
          }
        }

        if (cams.length > 0 && activeId !== 'default') {
          setSelectedDeviceId(activeId);
          try {
            localStorage.setItem('mtg_scanner_last_camera_id', activeId);
          } catch {
            // ignore
          }
        }
        const loadedCalib = loadCameraCalibration(activeId);
        setCalibration(loadedCalib);
        setGuideBox(loadSavedGuideBox(activeId));

        // Restore per-camera rotation & Fit/Fill mode (desktop webcams default to Fit Full Frame so edges aren't cropped!)
        try {
          const savedRot = Number(localStorage.getItem(`mtg_scanner_rot_${activeId}`));
          const validRot = savedRot === 90 || savedRot === 180 || savedRot === 270 ? savedRot : 0;
          setRotationDeg(validRot);
        } catch {
          setRotationDeg(0);
        }
        try {
          const savedFit = localStorage.getItem(`mtg_scanner_fit_${activeId}`);
          if (savedFit === 'cover' || savedFit === 'contain') {
            setVideoFitMode(savedFit);
          } else {
            const isDesktopWebcam = !hasMobileRearLenses && window.innerWidth >= 768;
            setVideoFitMode(isDesktopWebcam ? 'contain' : 'cover');
          }
        } catch {
          setVideoFitMode(!hasMobileRearLenses && window.innerWidth >= 768 ? 'contain' : 'cover');
        }
        try {
          const savedViewRaw = localStorage.getItem(`mtg_scanner_viewzoom_${activeId}`);
          if (savedViewRaw) {
            const pv = JSON.parse(savedViewRaw) as { z?: number; x?: number; y?: number };
            const z = typeof pv.z === 'number' && Number.isFinite(pv.z) ? Math.max(1, Math.min(6, pv.z)) : 1;
            const px = typeof pv.x === 'number' && Number.isFinite(pv.x) ? Math.max(-0.48, Math.min(0.48, pv.x)) : 0;
            const py = typeof pv.y === 'number' && Number.isFinite(pv.y) ? Math.max(-0.48, Math.min(0.48, pv.y)) : 0;
            setViewZoom(z);
            setViewPan(z > 1.01 ? { x: px, y: py } : { x: 0, y: 0 });
          } else {
            setViewZoom(1);
            setViewPan({ x: 0, y: 0 });
          }
        } catch {
          setViewZoom(1);
          setViewPan({ x: 0, y: 0 });
        }

        setCamCaps(caps);
        setManualFocusEnabled(false);
        if (caps.focusDistance && caps.currentFocusDistance !== null) {
          setManualFocusDist(caps.currentFocusDistance);
        }

        // Restore saved zoom per camera lens (huge win on phones with 12-15cm minimum focus distance!)
        let targetZoom = caps.currentZoom;
        if (caps.zoom) {
          try {
            const savedZoomRaw = localStorage.getItem(`mtg_cam_zoom_${activeId}`);
            if (savedZoomRaw) {
              const parsed = Number(savedZoomRaw);
              if (Number.isFinite(parsed) && parsed >= caps.zoom.min && parsed <= caps.zoom.max) {
                targetZoom = parsed;
              }
            }
          } catch {
            // ignore storage errors
          }
          setCameraZoom(targetZoom);
          if (Math.abs(targetZoom - caps.currentZoom) > 0.02) {
            void applySafeTrackConstraint(activeTrack, { zoom: targetZoom });
          }
        } else {
          setCameraZoom(1);
        }

        // Wake up continuous autofocus + exposure + white balance (fires single-shot -> continuous kick on Android!)
        void wakeCameraAutofocus(activeTrack);

        setTorchSupported(caps.torch);
        if (caps.torch && loadedCalib.torchEnabled) {
          const ok = await applyTorchToStream(stream, true);
          setTorchOn(ok);
        } else {
          setTorchOn(false);
        }
      } catch (err) {
        if (cameraSessionRef.current !== session) return;
        // Still enumerate video inputs so the user can see & manually pick any detected USB webcam!
        let detectedCount = 0;
        try {
          if (navigator.mediaDevices?.enumerateDevices) {
            const all = await navigator.mediaDevices.enumerateDevices();
            const cams = all.filter((d) => d.kind === 'videoinput');
            detectedCount = cams.length;
            setDevices(cams);
          }
        } catch {
          // ignore
        }

        const errName = err instanceof DOMException ? err.name : '';
        const errMsg = err instanceof Error ? err.message : '';
        if (errName === 'NotAllowedError' || errName === 'SecurityError') {
          setCameraError(
            'Camera permission is blocked in your browser. Click the camera/lock icon in the address bar, set Camera to Allow, then click Retry Camera.'
          );
        } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          setCameraError(
            `Browser reported no usable camera (${detectedCount} detected). On Windows, check Settings → Privacy & security → Camera (allow browser access), confirm your webcam works in Windows Camera app, or click Retry Camera.`
          );
        } else if (errName === 'NotReadableError' || errName === 'TrackStartError' || errName === 'AbortError') {
          setCameraError(
            'Your webcam is busy or could not start (NotReadableError). Close Discord, OBS, Zoom, or the Windows Camera app if open, pick another camera below, or replug the USB cable and click Retry Camera.'
          );
        } else {
          setCameraError(
            errMsg
              ? `Could not access live camera: ${errMsg}. Try picking a camera below or click Retry Camera.`
              : 'Could not access live camera. Check browser camera permissions and click Retry Camera.'
          );
        }
      }
    },
    [stopCamera, applyTorchToStream]
  );

  const handleSetCameraZoom = useCallback(
    async (nextZoom: number) => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track || !camCaps?.zoom) return;
      const rounded = camCaps.zoom.min >= 10 ? Math.round(nextZoom) : Math.round(nextZoom * 10) / 10;
      const clamped = Math.max(camCaps.zoom.min, Math.min(camCaps.zoom.max, rounded));
      setCameraZoom(clamped);
      await applySafeTrackConstraint(track, { zoom: clamped });
      try {
        localStorage.setItem(`mtg_cam_zoom_${selectedDeviceId || 'default'}`, String(clamped));
      } catch {
        // ignore
      }
    },
    [camCaps, selectedDeviceId]
  );

  const handleSetManualFocus = useCallback(
    async (dist: number) => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track || !camCaps?.focusDistance) return;
      const clamped = Math.max(camCaps.focusDistance.min, Math.min(camCaps.focusDistance.max, dist));
      setManualFocusEnabled(true);
      setManualFocusDist(clamped);
      await applySafeTrackConstraint(track, { focusMode: 'manual' });
      await applySafeTrackConstraint(track, { focusDistance: clamped });
    },
    [camCaps]
  );

  const handleReturnToAutoFocus = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    setManualFocusEnabled(false);
    if (!track) return;
    await wakeCameraAutofocus(track);
  }, []);

  const handleViewfinderTapFocus = useCallback(
    async (e: React.MouseEvent<HTMLDivElement>) => {
      if (
        cropEditMode ||
        Date.now() - dragSuppressClickAtRef.current < 260 ||
        !cameraReady ||
        !videoStageRef.current
      ) {
        return;
      }
      const stageRect = videoStageRef.current.getBoundingClientRect();
      const relX = e.clientX - stageRect.left;
      const relY = e.clientY - stageRect.top;
      const draw = videoDrawRect || { left: 0, top: 0, width: stageRect.width, height: stageRect.height };
      const normX = Math.max(0.05, Math.min(0.95, (relX - draw.left) / Math.max(1, draw.width)));
      const normY = Math.max(0.05, Math.min(0.95, (relY - draw.top) / Math.max(1, draw.height)));

      setTapFocusReticle({ left: relX, top: relY, status: 'focusing' });
      if (tapFocusTimerRef.current) window.clearTimeout(tapFocusTimerRef.current);

      setManualFocusEnabled(false);
      const track = streamRef.current?.getVideoTracks?.()[0];
      await triggerCameraTapFocus(track, mirrorPreview ? 1 - normX : normX, normY);

      setTapFocusReticle({ left: relX, top: relY, status: 'locked' });
      tapFocusTimerRef.current = window.setTimeout(() => {
        setTapFocusReticle(null);
      }, 950);
    },
    [cropEditMode, cameraReady, videoDrawRect, mirrorPreview]
  );

  // Ordered rear lenses first, then any other cameras, for 1-tap lens cycling on multi-lens phones (Galaxy A15, iPhone Pro, etc.)
  const orderedCameras = useMemo(() => {
    if (devices.length <= 1) return devices;
    const rear = devices.filter((d) => isRearCameraLabel(d.label));
    if (rear.length >= 2) return rear;
    return devices;
  }, [devices]);

  const activeLensIndex = useMemo(() => {
    const idx = orderedCameras.findIndex((d) => d.deviceId === selectedDeviceId);
    return idx >= 0 ? idx : 0;
  }, [orderedCameras, selectedDeviceId]);

  const handleCycleLens = useCallback(() => {
    if (orderedCameras.length <= 1) return;
    const next = orderedCameras[(activeLensIndex + 1) % orderedCameras.length];
    if (next?.deviceId) {
      autoPickedBestLensRef.current = true;
      setSelectedDeviceId(next.deviceId);
      try {
        localStorage.setItem('mtg_scanner_last_camera_id', next.deviceId);
      } catch {
        // ignore
      }
      void startCamera(next.deviceId);
    }
  }, [orderedCameras, activeLensIndex, startCamera]);

  const handleCycleRotation = useCallback(() => {
    setRotationDeg((prev) => {
      const next = ((prev + 90) % 360) as 0 | 90 | 180 | 270;
      try {
        localStorage.setItem(`mtg_scanner_rot_${selectedDeviceId || 'default'}`, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [selectedDeviceId]);

  const handleToggleFitMode = useCallback(() => {
    setVideoFitMode((prev) => {
      const next = prev === 'cover' ? 'contain' : 'cover';
      try {
        localStorage.setItem(`mtg_scanner_fit_${selectedDeviceId || 'default'}`, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, [selectedDeviceId]);

  // Live USB webcam hot-plug / unplug listener
  useEffect(() => {
    if (!open || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = async () => {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        setDevices(all.filter((d) => d.kind === 'videoinput'));
      } catch {
        // ignore
      }
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
    };
  }, [open]);

  const toggleTorch = useCallback(async () => {
    const next = !torchOn;
    const ok = await applyTorchToStream(streamRef.current, next);
    if (ok) {
      setTorchOn(next);
      setCalibration((prev) => {
        const updated = { ...prev, torchEnabled: next };
        saveCameraCalibration(selectedDeviceId || 'default', updated);
        return updated;
      });
    }
  }, [torchOn, applyTorchToStream, selectedDeviceId]);

  // Manage camera lifecycle based on modal open & active tab
  useEffect(() => {
    if (open && mode === 'camera') {
      startCamera(selectedDeviceId || undefined);
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [open, mode]);

  // Load Moss Machine Local Hash DB stats when modal opens
  const refreshMossStats = useCallback(async () => {
    const st = await getMossDbStats();
    setMossStats(st);
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshMossStats();
  }, [open, refreshMossStats]);

  const handleIndexSetIntoMossDb = async (rawCode?: string) => {
    const code = (rawCode ?? indexSetInput ?? preferredSet).trim().toUpperCase();
    if (!code) {
      setIndexError('Enter a 3-5 letter set code (e.g. BLB, FDN, MH3, DSK).');
      return;
    }
    setIndexError(null);
    setIndexingState({ setCode: code, done: 0, total: 0 });
    try {
      const res = await api.getSetCards(code);
      setIndexingState({ setCode: res.setCode, done: 0, total: res.data.length });
      await indexCardsIntoMossDb(res.data, (done, total) => {
        setIndexingState({ setCode: res.setCode, done, total });
      });
      await refreshMossStats();
      setPreferredSet(res.setCode);
      setIndexSetInput('');
    } catch (err) {
      setIndexError(err instanceof Error ? err.message : `Could not index set ${code}`);
    } finally {
      setIndexingState(null);
    }
  };

  // Rank candidate printings using Moss Machine RGB-256 DCT pHash + 4-region Art/Frame/Set-Symbol + Border matching
  const rankCandidatesByArt = useCallback(
    async (
      cands: CandidateMatch[],
      scanSig: CardVisualSignature | null,
      keepTopExact: boolean,
      mossProbes?: MossRgbHash[],
      detectedBorder?: DetectedCardBorder | null
    ): Promise<CandidateMatch[]> => {
      const probes = mossProbes && mossProbes.length > 0 ? mossProbes : lastMossProbesRef.current;
      if ((!scanSig && probes.length === 0) || cands.length <= 1) return cands;
      setArtMatching(true);
      try {
        // Cap visual ranking to top 16 printings & race against a 2.5s budget so scans NEVER stall >10s on mobile!
        const head = cands.slice(0, 16);
        const tail = cands.slice(16);
        const rankPromise = Promise.all(
          head.map(async (item) => {
            const [refSig, mossRec] = await Promise.all([
              scanSig ? loadReferenceCardSignature(item.card) : Promise.resolve(null),
              probes.length > 0 ? getOrComputeCardMossHash(item.card) : Promise.resolve(null),
            ]);
            const breakdown = scanSig && refSig ? compareCardSignatures(scanSig, refSig) : undefined;
            const mossPct =
              mossRec && probes.length > 0
                ? mossDistanceToPct(minProbeDistance(probes, mossRec.words))
                : undefined;

            let combinedScore: number | undefined;
            const frameDelta =
              scoreCardFrameColorDelta(scanSig?.colorProfile, item.card) +
              scoreCardBorderDelta(detectedBorder, item.card);
            if (mossPct !== undefined && breakdown) {
              combinedScore = Math.max(
                0,
                Math.min(100, Math.round(mossPct * 0.50 + breakdown.combined * 0.50 + frameDelta))
              );
            } else if (mossPct !== undefined) {
              combinedScore = Math.max(0, Math.min(100, Math.round(mossPct + frameDelta)));
            } else if (breakdown) {
              combinedScore = Math.max(0, Math.min(100, Math.round(breakdown.combined + frameDelta)));
            }

            return {
              ...item,
              artScore: combinedScore,
              matchBreakdown: breakdown,
            };
          })
        );

        const timeoutPromise = new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 2500)
        );
        const scored = await Promise.race([rankPromise, timeoutPromise]);
        if (!scored) {
          return cands;
        }

        void refreshMossStats();

        if (keepTopExact && scored.length > 1) {
          const [first, ...rest] = scored;
          rest.sort((a, b) => (b.artScore ?? -1) - (a.artScore ?? -1));
          return [first, ...rest, ...tail];
        }

        scored.sort((a, b) => (b.artScore ?? -1) - (a.artScore ?? -1));
        return [...scored, ...tail];
      } finally {
        setArtMatching(false);
      }
    },
    [refreshMossStats]
  );

  // Persist calibration changes for the active camera
  const updateCalibration = useCallback(
    (patch: Partial<CameraCalibration>) => {
      setCalibration((prev) => {
        const next = { ...prev, ...patch };
        saveCameraCalibration(selectedDeviceId || 'default', next);
        return next;
      });
    },
    [selectedDeviceId]
  );

  // Produce an upright frame source for scanning/motion gating (0ms direct <video> at 0°, reusable canvas when rotated 90°/180°/270°)
  const getAlignedVideoSource = useCallback(
    (video: HTMLVideoElement): HTMLVideoElement | HTMLCanvasElement => {
      const rot = rotationDegRef.current;
      if (rot === 0 || !video.videoWidth || !video.videoHeight) return video;
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const effW = rot === 90 || rot === 270 ? vh : vw;
      const effH = rot === 90 || rot === 270 ? vw : vh;
      let canvas = rotatedFrameCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement('canvas');
        rotatedFrameCanvasRef.current = canvas;
      }
      if (canvas.width !== effW || canvas.height !== effH) {
        canvas.width = effW;
        canvas.height = effH;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return video;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(effW / 2, effH / 2);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.drawImage(video, -vw / 2, -vh / 2, vw, vh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      return canvas;
    },
    []
  );

  const saveViewZoomState = useCallback(
    (z: number, pan: { x: number; y: number }) => {
      try {
        const key = `mtg_scanner_viewzoom_${selectedDeviceId || 'default'}`;
        if (z <= 1.01 && Math.abs(pan.x) < 0.005 && Math.abs(pan.y) < 0.005) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, JSON.stringify({ z, x: pan.x, y: pan.y }));
        }
      } catch {
        // ignore
      }
    },
    [selectedDeviceId]
  );

  const handleSetViewZoom = useCallback(
    (nextZ: number, nextPan?: { x: number; y: number }) => {
      const clampedZ = Math.round(Math.max(1, Math.min(6, nextZ)) * 10) / 10;
      const pan =
        clampedZ <= 1.01
          ? { x: 0, y: 0 }
          : nextPan
            ? {
                x: Math.max(-0.48, Math.min(0.48, nextPan.x)),
                y: Math.max(-0.48, Math.min(0.48, nextPan.y)),
              }
            : viewPanRef.current;
      viewZoomRef.current = clampedZ;
      viewPanRef.current = pan;
      setViewZoom(clampedZ);
      setViewPan(pan);
      saveViewZoomState(clampedZ, pan);
    },
    [saveViewZoomState]
  );

  const handleResetViewZoom = useCallback(() => {
    handleSetViewZoom(1, { x: 0, y: 0 });
  }, [handleSetViewZoom]);

  // 1-Tap "Zoom to Box": magnifies the webcam/camera feed onto whatever card is framed inside the golden box!
  const handleZoomToGuideBox = useCallback(() => {
    const stage = videoStageRef.current;
    const guide = guideFrameRef.current;
    const video = videoRef.current;
    if (!stage || !guide || !video || !video.videoWidth || !video.videoHeight) return;

    const stageRect = stage.getBoundingClientRect();
    const guideRect = guide.getBoundingClientRect();
    if (stageRect.width < 40 || stageRect.height < 40 || guideRect.width < 16 || guideRect.height < 16) {
      return;
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const rot = rotationDegRef.current;
    const effW = rot === 90 || rot === 270 ? vh : vw;
    const effH = rot === 90 || rot === 270 ? vw : vh;
    const fit = videoFitModeRef.current;
    const baseScale =
      fit === 'contain'
        ? Math.min(stageRect.width / effW, stageRect.height / effH)
        : Math.max(stageRect.width / effW, stageRect.height / effH);
    const curScale = baseScale * viewZoomRef.current;
    const curDispW = effW * curScale;
    const curDispH = effH * curScale;
    const curDispLeft = stageRect.width / 2 - viewPanRef.current.x * curDispW - curDispW / 2;
    const curDispTop = stageRect.height / 2 - viewPanRef.current.y * curDispH - curDispH / 2;

    // Guide box in screen-space rotated video pixels (0..effW, 0..effH)
    const boxScreenX = (guideRect.left - stageRect.left - curDispLeft) / curScale;
    const boxScreenY = (guideRect.top - stageRect.top - curDispTop) / curScale;
    const boxSrcW = Math.max(24, guideRect.width / curScale);
    const boxSrcH = Math.max(24, guideRect.height / curScale);
    const boxCenterX = boxScreenX + boxSrcW / 2;
    const boxCenterY = boxScreenY + boxSrcH / 2;

    // Target zoomed scale so the framed card fills ~52% of stage height cleanly above the bottom card pill
    const targetScale = Math.min((stageRect.height * 0.52) / boxSrcH, (stageRect.width * 0.72) / boxSrcW);
    const targetZoom = Math.round(Math.max(1, Math.min(6, targetScale / baseScale)) * 10) / 10;
    const finalScale = baseScale * targetZoom;
    const finalDispW = effW * finalScale;
    const finalDispH = effH * finalScale;

    // Place card centered horizontally and slightly above vertical center (above bottom pills)
    const desiredCenterX = stageRect.width / 2;
    const desiredCenterY = Math.max(stageRect.height * 0.38, (stageRect.height - 132) / 2);
    const rawPanX = (boxCenterX / effW - 0.5) - (desiredCenterX - stageRect.width / 2) / finalDispW;
    const rawPanY = (boxCenterY / effH - 0.5) - (desiredCenterY - stageRect.height / 2) / finalDispH;
    const nextPan = {
      x: Math.max(-0.48, Math.min(0.48, Math.round(rawPanX * 1000) / 1000)),
      y: Math.max(-0.48, Math.min(0.48, Math.round(rawPanY * 1000) / 1000)),
    };

    handleSetViewZoom(targetZoom, nextPan);

    // Keep the golden bounding box glued pixel-for-pixel onto the magnified card!
    const finalDispLeft = stageRect.width / 2 - nextPan.x * finalDispW - finalDispW / 2;
    const finalDispTop = stageRect.height / 2 - nextPan.y * finalDispH - finalDispH / 2;
    const newLeft = (finalDispLeft + boxScreenX * finalScale) / stageRect.width;
    const newTop = (finalDispTop + boxScreenY * finalScale) / stageRect.height;
    const newW = (boxSrcW * finalScale) / stageRect.width;
    const newH = (boxSrcH * finalScale) / stageRect.height;
    const clampedW = Math.max(0.04, Math.min(0.96, newW));
    const clampedH = Math.max(0.05, Math.min(0.88, newH));
    const nextBox = {
      x: Math.round(Math.max(0.01, Math.min(0.99 - clampedW, newLeft)) * 1000) / 1000,
      y: Math.round(Math.max(0.01, Math.min(0.99 - clampedH, newTop)) * 1000) / 1000,
      w: Math.round(clampedW * 1000) / 1000,
      h: Math.round(clampedH * 1000) / 1000,
    };
    guideBoxRef.current = nextBox;
    setGuideBox(nextBox);
    saveGuideBoxForCamera(selectedDeviceId || 'default', nextBox);
    if (calibRef.current.autoDetectCard || calibRef.current.customCardBox) {
      updateCalibration({ autoDetectCard: false, customCardBox: null });
    }
  }, [handleSetViewZoom, saveGuideBoxForCamera, selectedDeviceId, updateCalibration]);

  // Drag anywhere outside the golden frame / HUD buttons while zoomed (>1x) to pan the webcam view smoothly
  const handleStagePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (viewZoomRef.current <= 1.02 || !videoLayout) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button, a, input, select, textarea, [data-scanner-hud]')) {
      return;
    }
    panDragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: viewPanRef.current.x,
      startPanY: viewPanRef.current.y,
      dispW: videoLayout.dispW,
      dispH: videoLayout.dispH,
      moved: false,
    };
  }, [videoLayout]);

  const handleStagePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      setCropEditMode(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    const nextPan = {
      x: Math.max(-0.48, Math.min(0.48, Math.round((drag.startPanX - dx / Math.max(1, drag.dispW)) * 1000) / 1000)),
      y: Math.max(-0.48, Math.min(0.48, Math.round((drag.startPanY - dy / Math.max(1, drag.dispH)) * 1000) / 1000)),
    };
    viewPanRef.current = nextPan;
    setViewPan(nextPan);
  }, []);

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = panDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      panDragRef.current = null;
      setCropEditMode(false);
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      if (drag.moved) {
        dragSuppressClickAtRef.current = Date.now();
        saveViewZoomState(viewZoomRef.current, viewPanRef.current);
      }
    },
    [saveViewZoomState]
  );

  // Compute exact source pixel crop matching the visible golden card guide across Fit/Fill, Zoom/Pan, 0°/90°/180°/270° rotation, and Mirror
  const getVisibleGuideBox = useCallback(
    (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      calib: CameraCalibration
    ): DetectedCardBox | null => {
      if (source instanceof HTMLImageElement) return null;
      const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
      const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
      const stage = videoStageRef.current;
      const guide = guideFrameRef.current;
      if (!srcW || !srcH || !stage || !guide) return null;
      const stageRect = stage.getBoundingClientRect();
      const guideRect = guide.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0 || guideRect.width <= 16 || guideRect.height <= 16) {
        return null;
      }

      const fit = videoFitModeRef.current;
      const baseScale =
        fit === 'contain'
          ? Math.min(stageRect.width / srcW, stageRect.height / srcH)
          : Math.max(stageRect.width / srcW, stageRect.height / srcH);
      const scale = baseScale * viewZoomRef.current;
      const dispW = srcW * scale;
      const dispH = srcH * scale;
      const dispLeft = stageRect.width / 2 - viewPanRef.current.x * dispW - dispW / 2;
      const dispTop = stageRect.height / 2 - viewPanRef.current.y * dispH - dispH / 2;

      const gx = guideRect.left - stageRect.left - dispLeft;
      const gy = guideRect.top - stageRect.top - dispTop;
      const rawXUnmirrored = gx / scale;
      const rawW = guideRect.width / scale;
      const rawH = guideRect.height / scale;
      const rawX = mirrorPreview ? srcW - rawXUnmirrored - rawW : rawXUnmirrored;
      const rawY = gy / scale;

      const inset = (calib.cardInsetPct || 0) + (calib.sleeveMode ? 0.024 : 0);
      const dx = rawW * inset;
      const dy = rawH * inset;
      const cardX = Math.max(0, Math.min(srcW - 32, Math.round(rawX + dx)));
      const cardY = Math.max(0, Math.min(srcH - 32, Math.round(rawY + dy)));
      const cardW = Math.max(32, Math.min(srcW - cardX, Math.round(rawW - dx * 2)));
      const cardH = Math.max(32, Math.min(srcH - cardY, Math.round(rawH - dy * 2)));

      return {
        cardX,
        cardY,
        cardW,
        cardH,
        srcW,
        srcH,
        method: 'center-guide',
        confidence: 1,
      };
    },
    [mirrorPreview]
  );

  // Direct touch/mouse drag & 4-corner resize for the golden card bounding box
  const handleGuidePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>, dragMode: 'move' | 'nw' | 'ne' | 'sw' | 'se') => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const stage = videoStageRef.current;
      const guide = guideFrameRef.current;
      if (!stage || !guide) return;
      e.stopPropagation();

      const stageRect = stage.getBoundingClientRect();
      const guideRect = guide.getBoundingClientRect();
      if (stageRect.width < 40 || stageRect.height < 40) return;

      const startBox = guideBoxRef.current || {
        x: (guideRect.left - stageRect.left) / stageRect.width,
        y: (guideRect.top - stageRect.top) / stageRect.height,
        w: guideRect.width / stageRect.width,
        h: guideRect.height / stageRect.height,
      };

      guideDragRef.current = {
        mode: dragMode,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        stageW: stageRect.width,
        stageH: stageRect.height,
        startBox,
        moved: dragMode !== 'move',
      };

      if (dragMode !== 'move') {
        setCropEditMode(true);
      }

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if unsupported
      }
    },
    []
  );

  const handleGuidePointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = guideDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();

    const dxPx = e.clientX - drag.startClientX;
    const dyPx = e.clientY - drag.startClientY;
    if (!drag.moved) {
      if (Math.hypot(dxPx, dyPx) < 6) return;
      drag.moved = true;
      setCropEditMode(true);
    }

    const dx = dxPx / drag.stageW;
    const dy = dyPx / drag.stageH;
    // Allow shrinking very small (down to 3%x4% or 28px) for small cards under overhead webcams!
    const minW = Math.max(0.03, 28 / Math.max(1, drag.stageW));
    const minH = Math.max(0.04, 28 / Math.max(1, drag.stageH));
    const pad = 0.005;
    let { x, y, w, h } = drag.startBox;

    if (drag.mode === 'move') {
      x = Math.max(pad, Math.min(1 - pad - w, x + dx));
      y = Math.max(pad, Math.min(1 - pad - h, y + dy));
    } else {
      const right = x + w;
      const bottom = y + h;
      if (drag.mode === 'nw' || drag.mode === 'sw') {
        const nextX = Math.max(pad, Math.min(right - minW, x + dx));
        w = right - nextX;
        x = nextX;
      } else {
        w = Math.max(minW, Math.min(1 - pad - x, w + dx));
      }
      if (drag.mode === 'nw' || drag.mode === 'ne') {
        const nextY = Math.max(pad, Math.min(bottom - minH, y + dy));
        h = bottom - nextY;
        y = nextY;
      } else {
        h = Math.max(minH, Math.min(1 - pad - y, h + dy));
      }
    }

    const nextBox = {
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      w: Math.round(w * 1000) / 1000,
      h: Math.round(h * 1000) / 1000,
    };
    guideBoxRef.current = nextBox;
    setGuideBox(nextBox);
  }, []);

  const handleGuidePointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = guideDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      guideDragRef.current = null;
      setCropEditMode(false);
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      if (drag.moved) {
        dragSuppressClickAtRef.current = Date.now();
        if (guideBoxRef.current) {
          saveGuideBoxForCamera(selectedDeviceId || 'default', guideBoxRef.current);
        }
        // Make sure scanning follows this moved/resized frame rather than legacy custom/auto crop
        if (calibRef.current.autoDetectCard || calibRef.current.customCardBox) {
          updateCalibration({ autoDetectCard: false, customCardBox: null });
        }
      }
    },
    [saveGuideBoxForCamera, selectedDeviceId, updateCalibration]
  );

  const resetGuideBox = useCallback(() => {
    setGuideBox(null);
    guideBoxRef.current = null;
    saveGuideBoxForCamera(selectedDeviceId || 'default', null);
    if (calibRef.current.customCardBox) {
      updateCalibration({ customCardBox: null });
    }
  }, [saveGuideBoxForCamera, selectedDeviceId, updateCalibration]);

  // Track exact rendered video rectangle inside `videoStageRef` (supports Fit/Fill + Zoom/Pan + 0°/90°/180°/270° webcam rotation)
  const recomputeVideoDrawRect = useCallback(() => {
    const stage = videoStageRef.current;
    const video = videoRef.current;
    if (!stage || !video || !video.videoWidth || !video.videoHeight) return;
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    if (!stageW || !stageH) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const effW = rotationDeg === 90 || rotationDeg === 270 ? vh : vw;
    const effH = rotationDeg === 90 || rotationDeg === 270 ? vw : vh;
    const baseScale =
      videoFitMode === 'contain'
        ? Math.min(stageW / effW, stageH / effH)
        : Math.max(stageW / effW, stageH / effH);
    const scale = baseScale * viewZoom;
    const dispW = effW * scale;
    const dispH = effH * scale;
    const centerX = stageW / 2 - viewPan.x * dispW;
    const centerY = stageH / 2 - viewPan.y * dispH;
    const dispLeft = centerX - dispW / 2;
    const dispTop = centerY - dispH / 2;
    setVideoLayout({
      cssW: vw * scale,
      cssH: vh * scale,
      centerX,
      centerY,
      dispLeft,
      dispTop,
      dispW,
      dispH,
      scale,
      effW,
      effH,
    });
    setVideoDrawRect({ left: dispLeft, top: dispTop, width: dispW, height: dispH });
  }, [rotationDeg, videoFitMode, viewZoom, viewPan]);

  useEffect(() => {
    if (!open || mode !== 'camera' || !cameraReady) return;
    recomputeVideoDrawRect();
    const stage = videoStageRef.current;
    const ro = stage && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recomputeVideoDrawRect) : null;
    if (ro && stage) ro.observe(stage);
    window.addEventListener('resize', recomputeVideoDrawRect);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recomputeVideoDrawRect);
    };
  }, [open, mode, cameraReady, recomputeVideoDrawRect]);

  // Physical Deck OR Whole-Collection Validation derived list & match recorder
  const deckMainEntries = useMemo(() => {
    if (validateDeck) {
      return validateDeck.cards
        .filter((c) => !c.isMaybeboard)
        .map((c) => ({ card: c.card, quantity: c.quantity }));
    }
    if (validateCollection) {
      return Object.values(collection)
        .filter((e) => (e.quantity || 0) + (e.foilQuantity || 0) > 0)
        .map((e) => ({ card: e.card, quantity: (e.quantity || 0) + (e.foilQuantity || 0) }));
    }
    return [];
  }, [validateDeck, validateCollection, collection]);

  const auditUniqueCards = useMemo(() => {
    const byId = new Map<string, CardData>();
    for (const e of deckMainEntries) {
      if (e.card?.id && !byId.has(e.card.id)) byId.set(e.card.id, e.card);
    }
    return [...byId.values()];
  }, [deckMainEntries]);

  const auditCardIdSet = useMemo(
    () => new Set(auditUniqueCards.map((c) => c.id)),
    [auditUniqueCards]
  );

  const isCardInAuditList = useCallback(
    (card: CardData): boolean => {
      if (auditCardIdSet.has(card.id)) return true;
      const lower = card.name.toLowerCase();
      return deckMainEntries.some(
        (e) =>
          (card.oracleId && e.card.oracleId === card.oracleId) ||
          e.card.name.toLowerCase() === lower
      );
    },
    [auditCardIdSet, deckMainEntries]
  );

  const stopAuditPreIndex = useCallback(() => {
    if (auditIndexAbortRef.current) {
      auditIndexAbortRef.current.abort();
      auditIndexAbortRef.current = null;
    }
    setAuditIndexState((prev) => ({ ...prev, indexing: false }));
  }, []);

  const startAuditPreIndex = useCallback(
    async (cardsToIndex: CardData[]) => {
      if (cardsToIndex.length === 0) return;
      stopAuditPreIndex();
      const ctrl = new AbortController();
      auditIndexAbortRef.current = ctrl;
      const total = cardsToIndex.length;
      const initialCached = await countCachedMossCards(cardsToIndex.map((c) => c.id));
      if (ctrl.signal.aborted) return;
      if (initialCached >= total) {
        setAuditIndexState({ cached: total, total, indexing: false });
        return;
      }
      setAuditIndexState({ cached: initialCached, total, indexing: true });
      try {
        await indexCardsIntoMossDb(
          cardsToIndex,
          (done, tot) => {
            if (!ctrl.signal.aborted) {
              setAuditIndexState({ cached: done, total: tot, indexing: done < tot });
            }
          },
          ctrl.signal
        );
        if (!ctrl.signal.aborted) {
          const finalCached = await countCachedMossCards(cardsToIndex.map((c) => c.id));
          setAuditIndexState({ cached: finalCached, total, indexing: false });
          void refreshMossStats();
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setAuditIndexState((prev) => ({ ...prev, indexing: false }));
        }
      }
    },
    [refreshMossStats, stopAuditPreIndex]
  );

  // Auto-pre-index deck cards (or collections <= 250 unique cards) into local Moss Visual DB for ~15ms matching!
  useEffect(() => {
    if (!open || !isDeckValidateMode) {
      stopAuditPreIndex();
      return;
    }
    let cancelled = false;
    const total = auditUniqueCards.length;
    if (total === 0) {
      setAuditIndexState({ cached: 0, total: 0, indexing: false });
      return;
    }
    (async () => {
      const cached = await countCachedMossCards(auditUniqueCards.map((c) => c.id));
      if (cancelled) return;
      setAuditIndexState({ cached, total, indexing: false });
      const shouldAutoIndex = Boolean(validateDeck) || total <= 250;
      if (shouldAutoIndex && cached < total) {
        void startAuditPreIndex(auditUniqueCards);
      }
    })();
    return () => {
      cancelled = true;
      stopAuditPreIndex();
    };
  }, [open, isDeckValidateMode, validateDeck, auditUniqueCards, startAuditPreIndex, stopAuditPreIndex]);

  useEffect(() => {
    setDeckCheckedMap({});
    setDeckUnexpected([]);
    setDeckLastVerdict(null);
    setDeckAuditTab('remaining');
    setDeckAuditFilter('');
    lastDeckAutoCheckRef.current = { id: '', at: 0 };
    pendingUnexpectedRef.current = null;
    resetStackScale();
  }, [validateDeck?.id, validateCollection, open, resetStackScale]);

  const deckTotalExpected = useMemo(
    () => deckMainEntries.reduce((s, e) => s + e.quantity, 0),
    [deckMainEntries]
  );

  const deckTotalVerified = useMemo(
    () =>
      deckMainEntries.reduce(
        (s, e) => s + Math.min(e.quantity, deckCheckedMap[e.card.id] || 0),
        0
      ),
    [deckMainEntries, deckCheckedMap]
  );

  const recordDeckScanMatch = useCallback(
    (scannedCard: CardData, fromAutoScan = false) => {
      if (!isDeckValidateMode) return;
      const now = Date.now();
      const targetNoun = validateDeck ? 'deck' : 'collection';
      // Short guard against double-triggering within <900ms; Card Slinger motion gate handles stationary cards
      if (
        fromAutoScan &&
        lastDeckAutoCheckRef.current.id === scannedCard.id &&
        now - lastDeckAutoCheckRef.current.at < 900
      ) {
        return;
      }
      lastDeckAutoCheckRef.current = { id: scannedCard.id, at: now };

      // 1. Exact printing match
      const exactEntry = deckMainEntries.find((e) => e.card.id === scannedCard.id);
      if (exactEntry) {
        const prevChecked = deckCheckedMap[exactEntry.card.id] || 0;
        if (prevChecked < exactEntry.quantity) {
          const nextCount = prevChecked + 1;
          setDeckCheckedMap((prev) => ({ ...prev, [exactEntry.card.id]: nextCount }));
          setDeckLastVerdict({
            status: 'exact',
            card: scannedCard,
            message: `Verified in ${targetNoun}! (${nextCount}/${exactEntry.quantity} — exact printing)`,
          });
          playAuditPing('exact');
        } else {
          setDeckLastVerdict({
            status: 'already-checked',
            card: scannedCard,
            message: `Already verified (${prevChecked}/${exactEntry.quantity}) — possible extra copy`,
          });
          playAuditPing('already-checked');
        }
        return;
      }

      // 2. Match by oracleId or card name (different printing!)
      const scannedNameLower = scannedCard.name.toLowerCase();
      const nameEntry = deckMainEntries.find(
        (e) =>
          (scannedCard.oracleId && e.card.oracleId === scannedCard.oracleId) ||
          e.card.name.toLowerCase() === scannedNameLower
      );
      if (nameEntry) {
        const prevChecked = deckCheckedMap[nameEntry.card.id] || 0;
        if (prevChecked < nameEntry.quantity) {
          const nextCount = prevChecked + 1;
          setDeckCheckedMap((prev) => ({ ...prev, [nameEntry.card.id]: nextCount }));
          setDeckLastVerdict({
            status: 'alt-printing',
            card: scannedCard,
            message: `In ${targetNoun} (${nextCount}/${nameEntry.quantity}), different printing (listed as ${nameEntry.card.setCode} #${nameEntry.card.collectorNumber})`,
          });
          playAuditPing('alt-printing');
        } else {
          setDeckLastVerdict({
            status: 'already-checked',
            card: scannedCard,
            message: `Already verified (${prevChecked}/${nameEntry.quantity}) — alt printing ${scannedCard.setCode} #${scannedCard.collectorNumber}`,
          });
          playAuditPing('already-checked');
        }
        return;
      }

      // 3. Not in this deck / collection!
      setDeckUnexpected((prev) => {
        const idx = prev.findIndex((u) => u.card.id === scannedCard.id);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = { ...next[idx], count: next[idx].count + 1 };
          return next;
        }
        return [{ card: scannedCard, count: 1 }, ...prev];
      });
      setDeckLastVerdict({
        status: 'not-in-deck',
        card: scannedCard,
        message: validateDeck
          ? `NOT in "${validateDeck.name}"!`
          : 'NOT logged in your Collection yet!',
      });
      playAuditPing('not-in-deck');
    },
    [isDeckValidateMode, validateDeck, deckMainEntries, deckCheckedMap, playAuditPing]
  );

  // Real-time smoothed Auto-Crop Card Tracking loop (~5fps lightweight integral-image detector)
  // Tracks any MTG card anywhere in frame and draws the live green auto-crop rectangle over the camera feed!
  useEffect(() => {
    if (
      !open ||
      mode !== 'camera' ||
      !cameraReady ||
      !calibration.autoDetectCard ||
      calibration.customCardBox ||
      cropEditMode
    ) {
      if (calibration.customCardBox || !calibration.autoDetectCard) {
        liveBoxRef.current = null;
        setLiveBox(null);
      }
      return;
    }

    let missedFrames = 0;
    const tick = () => {
      const video = videoRef.current;
      if (
        !video ||
        !video.videoWidth ||
        !video.videoHeight ||
        isBusyRef.current ||
        awaitingConfirmRef.current
      ) {
        return;
      }

      if (!videoDrawRect) {
        recomputeVideoDrawRect();
      }

      const aligned = getAlignedVideoSource(video);
      const raw = detectCardBounds(aligned, false, calibRef.current);
      const isLocked =
        raw.method === 'auto-lock' ||
        raw.method === 'auto-edge' ||
        raw.method === 'auto-dark-border';

      if (isLocked) {
        missedFrames = 0;
        const prevBox = liveBoxRef.current;
        const smoothed = smoothCardBox(prevBox, raw);
        liveBoxRef.current = smoothed;
        // Only trigger a React re-render if the box actually moved >= 2.5% (avoids 5x/sec mobile CPU churn!)
        const movedEnough =
          !prevBox ||
          Math.abs(smoothed.cardX - prevBox.cardX) / Math.max(1, smoothed.srcW) >= 0.025 ||
          Math.abs(smoothed.cardY - prevBox.cardY) / Math.max(1, smoothed.srcH) >= 0.025 ||
          Math.abs(smoothed.cardW - prevBox.cardW) / Math.max(1, smoothed.srcW) >= 0.025 ||
          Math.abs(smoothed.cardH - prevBox.cardH) / Math.max(1, smoothed.srcH) >= 0.025;
        if (movedEnough) {
          setLiveBox(smoothed);
        }
      } else {
        missedFrames++;
        // Hold last locked auto-crop box for 2 missed ticks to avoid flicker from brief hand shadows
        if (missedFrames >= 2) {
          liveBoxRef.current = raw;
          setLiveBox(raw);
        }
      }
    };

    tick();
    const id = window.setInterval(tick, 650);
    return () => window.clearInterval(id);
  }, [
    open,
    mode,
    cameraReady,
    calibration.autoDetectCard,
    calibration.customCardBox,
    cropEditMode,
    videoDrawRect,
    recomputeVideoDrawRect,
  ]);

  // Sideways Dual / Split / Fuse / Room Card OCR Helper:
  // Reads the two sideways titles printed vertically along the left edge (rotated 90° CW into horizontal text!)
  const runSidewaysSplitTitleOcr = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      box: DetectedCardBox,
      calib: CameraCalibration
    ): Promise<string[]> => {
      const worker = workerRef.current;
      if (!worker) return [];
      const readHalf = async (yStartPct: number, yHeightPct: number): Promise<string> => {
        const softCanvas = preprocessRotatedOcrStrip(
          source,
          box.cardX + box.cardW * 0.025,
          box.cardY + box.cardH * yStartPct,
          box.cardW * 0.17,
          box.cardH * yHeightPct,
          90,
          'soft',
          2.0,
          { sleeveMode: Boolean(calib.sleeveMode) }
        );
        const softRes = await worker.recognize(softCanvas);
        const softTxt = (softRes.data?.text || '').replace(/\s+/g, ' ').trim();
        const softLetters = softTxt.replace(/[^A-Za-z]/g, '').length;
        const softConf = Number(softRes.data?.confidence || 0);
        if (softLetters >= 4 && softConf >= 62) return softTxt;

        // Also try inverted pass for dark/colored split frames with white sideways titles
        const invCanvas = preprocessRotatedOcrStrip(
          source,
          box.cardX + box.cardW * 0.03,
          box.cardY + box.cardH * yStartPct,
          box.cardW * 0.16,
          box.cardH * yHeightPct,
          90,
          'soft-inv',
          2.0,
          { contrast: 1.5, blackCut: 0.45, sleeveMode: Boolean(calib.sleeveMode) }
        );
        const invRes = await worker.recognize(invCanvas);
        const invTxt = (invRes.data?.text || '').replace(/\s+/g, ' ').trim();
        const invLetters = invTxt.replace(/[^A-Za-z]/g, '').length;
        const invConf = Number(invRes.data?.confidence || 0);
        if (invLetters > softLetters || (invLetters >= 3 && invConf > softConf + 10)) {
          return invTxt;
        }
        return softTxt;
      };

      const topHalf = await readHalf(0.03, 0.46);
      const bottomHalf = await readHalf(0.51, 0.45);
      // Note: rotated 90° CW puts the lower-left card half on the left and upper-left half on the right (standard Split order: Left // Right)
      return [bottomHalf, topHalf]
        .map((s) => s.replace(/[^A-Za-z0-9',\-\s]/g, ' ').replace(/\s+/g, ' ').trim())
        .filter((s) => s.replace(/[^A-Za-z]/g, '').length >= 2);
    },
    []
  );

  const runSequentialOcrWithCalib = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      box: DetectedCardBox,
      calib: CameraCalibration,
      detectedBorder: DetectedCardBorder = 'black'
    ): Promise<{ titleText: string; bottomText: string; splitTitles: string[] }> => {
      const worker = workerRef.current;
      if (!worker) return { titleText: '', bottomText: '', splitTitles: [] };

      // 1. Standard Title Strip (fast 2.0x upscale for modern dark-on-light frames)
      const titleCanvas = preprocessOcrStrip(
        source,
        box.cardX + box.cardW * 0.04,
        box.cardY + box.cardH * 0.025,
        box.cardW * 0.80,
        box.cardH * 0.095,
        'soft',
        2.0,
        { sleeveMode: Boolean(calib.sleeveMode) }
      );
      const titleRes = await worker.recognize(titleCanvas);
      let titleText = (titleRes.data?.text || '').trim();
      let titleLetterCount = titleText.replace(/[^A-Za-z]/g, '').length;
      let titleConf = Number(titleRes.data?.confidence || 0);

      // 1b. Retro White-Text / Colored Showcase / White-Border Inset Title Pass:
      // 1993-2003 retro cards (Revised, 4th-7th, Mirage, Urza, Invasion, etc.) & colored showcase/artist frames
      // print WHITE text on a dark/colored bar, and white outer borders blow out standard top-edge normalization!
      const needsRetroOrInsetTitle =
        titleLetterCount < 5 ||
        titleConf < 68 ||
        detectedBorder === 'white' ||
        detectedBorder === 'borderless';

      if (needsRetroOrInsetTitle) {
        const invTitleCanvas = preprocessOcrStrip(
          source,
          box.cardX + box.cardW * 0.055,
          box.cardY + box.cardH * 0.042,
          box.cardW * 0.78,
          box.cardH * 0.09,
          'soft-inv',
          2.1,
          { contrast: 1.5, blackCut: 0.45, sleeveMode: Boolean(calib.sleeveMode) }
        );
        const invTitleRes = await worker.recognize(invTitleCanvas);
        const invTitleText = (invTitleRes.data?.text || '').trim();
        const invLetters = invTitleText.replace(/[^A-Za-z]/g, '').length;
        const invConf = Number(invTitleRes.data?.confidence || 0);

        const invBetter =
          invLetters >= 3 &&
          (titleLetterCount < 4 ||
            (invConf >= titleConf + 8 && invLetters >= Math.min(4, titleLetterCount)) ||
            (invLetters >= titleLetterCount + 2 && invConf >= 50));

        if (invBetter) {
          titleText = titleLetterCount >= 3 ? `${invTitleText}\n${titleText}` : invTitleText;
          titleLetterCount = invLetters;
          titleConf = invConf;
        } else if (invLetters >= 4 && invConf >= 55 && invTitleText.toLowerCase() !== titleText.toLowerCase()) {
          titleText = titleText ? `${titleText}\n${invTitleText}` : invTitleText;
        }

        // For 8th/9th Edition white-bordered cards with BLACK text inset past the bright white outer rim:
        if (detectedBorder === 'white' && (titleLetterCount < 5 || titleConf < 70)) {
          const wbSoftCanvas = preprocessOcrStrip(
            source,
            box.cardX + box.cardW * 0.06,
            box.cardY + box.cardH * 0.044,
            box.cardW * 0.76,
            box.cardH * 0.088,
            'soft',
            2.1,
            { sleeveMode: Boolean(calib.sleeveMode) }
          );
          const wbSoftRes = await worker.recognize(wbSoftCanvas);
          const wbSoftTxt = (wbSoftRes.data?.text || '').trim();
          const wbLetters = wbSoftTxt.replace(/[^A-Za-z]/g, '').length;
          const wbConf = Number(wbSoftRes.data?.confidence || 0);
          if (wbLetters >= 3 && (wbConf > titleConf + 5 || wbLetters > titleLetterCount)) {
            titleText = titleText ? `${wbSoftTxt}\n${titleText}` : wbSoftTxt;
            titleLetterCount = wbLetters;
            titleConf = wbConf;
          }
        }
      }

      // 2. Modern Bottom-Left Collector Code Strip (fast 2.4x upscale)
      const footerCanvas = preprocessOcrStrip(
        source,
        box.cardX + box.cardW * 0.04,
        box.cardY + box.cardH * calib.footerTopPct,
        box.cardW * 0.52,
        box.cardH * calib.footerHeightPct,
        'soft-inv',
        2.4,
        {
          contrast: calib.footerContrast,
          blackCut: calib.footerBlackCut,
          sleeveMode: Boolean(calib.sleeveMode),
        }
      );
      const footerRes = await worker.recognize(footerCanvas);
      let bottomText = (footerRes.data?.text || '').trim();
      const hasModernCollectorCode =
        /\b[A-Z0-9]{3,5}\s*[•·\-–—.+*,\s]+\s*(?:EN|JP|DE|FR|IT|ES|PT)\b/i.test(bottomText) ||
        /\b\d{1,4}\/\d{2,4}\b/.test(bottomText);

      // 2b. Old Card Bottom-Middle Artist & Copyright Strip (1993-2003 Retro & White-Bordered Cards: "Illus. Mark Tedin" centered!)
      if (!hasModernCollectorCode) {
        const midFooterCanvas = preprocessOcrStrip(
          source,
          box.cardX + box.cardW * 0.10,
          box.cardY + box.cardH * 0.855,
          box.cardW * 0.80,
          box.cardH * 0.11,
          'soft-inv',
          2.2,
          { contrast: 1.5, blackCut: 0.45, sleeveMode: Boolean(calib.sleeveMode) }
        );
        const midRes = await worker.recognize(midFooterCanvas);
        const midText = (midRes.data?.text || '').trim();
        if (midText.replace(/[^A-Za-z0-9]/g, '').length >= 4) {
          bottomText = bottomText ? `${bottomText}\n${midText}` : midText;
        }

        // White-bordered / light-bottom cards often print dark "Illus. ..." text at bottom-middle
        if (detectedBorder === 'white' || bottomText.replace(/[^A-Za-z0-9]/g, '').length < 6) {
          const midLightCanvas = preprocessOcrStrip(
            source,
            box.cardX + box.cardW * 0.10,
            box.cardY + box.cardH * 0.855,
            box.cardW * 0.80,
            box.cardH * 0.11,
            'soft',
            2.2,
            { sleeveMode: Boolean(calib.sleeveMode) }
          );
          const midLightRes = await worker.recognize(midLightCanvas);
          const midLightText = (midLightRes.data?.text || '').trim();
          if (midLightText.replace(/[^A-Za-z0-9]/g, '').length >= 4) {
            bottomText = bottomText ? `${bottomText}\n${midLightText}` : midLightText;
          }
        }
      }

      // 3. Tight left-code fallback only if title wasn't cleanly read AND footer has no collector number
      if (titleLetterCount < 5 && (!/\d{1,4}/.test(bottomText) || bottomText.length < 5)) {
        const leftCodeCanvas = preprocessOcrStrip(
          source,
          box.cardX + box.cardW * 0.03,
          box.cardY + box.cardH * calib.footerTopPct,
          box.cardW * 0.28,
          box.cardH * calib.footerHeightPct,
          'soft-inv',
          2.4,
          {
            contrast: calib.footerContrast,
            blackCut: calib.footerBlackCut,
            sleeveMode: Boolean(calib.sleeveMode),
          }
        );
        const leftRes = await worker.recognize(leftCodeCanvas);
        const leftText = (leftRes.data?.text || '').trim();
        if (leftText.length >= 4) {
          bottomText = bottomText ? `${leftText}\n${bottomText}` : leftText;
        }
      }

      // 4. Sideways Dual / Split / Fuse / Room Card Pass (only when top horizontal title came back empty or very low confidence!)
      let splitTitles: string[] = [];
      if (titleLetterCount < 4 || titleConf < 52) {
        splitTitles = await runSidewaysSplitTitleOcr(source, box, calib);
      }

      return { titleText, bottomText, splitTitles };
    },
    [runSidewaysSplitTitleOcr]
  );

  const bulkQueueRef = useRef<BulkQueueItem[]>([]);
  bulkQueueRef.current = bulkQueue;

  // Bulk queue helper (placed above scanSourceElement so Quick Sling can auto-queue verified hits)
  const queueBulkCard = useCallback(
    (card: CardData, isFoil: boolean, count = 1, forceAllowDuplicate = false): 'added' | 'duplicate' => {
      const addCount = Math.max(1, Math.min(999, Math.floor(count) || 1));
      const key = `${card.id}:${isFoil ? 'f' : 'n'}`;
      const nameLow = (card.name || '').trim().toLowerCase();

      // In Build Physical Deck mode, guard against accidental double-scanning of Commander singletons!
      if (isDeckBuildMode && !forceAllowDuplicate && !allowsMultipleCopies(card)) {
        const inQueue = bulkQueueRef.current.some(
          (it) =>
            it.card.id === card.id ||
            (card.oracleId && it.card.oracleId === card.oracleId) ||
            it.card.name.trim().toLowerCase() === nameLow
        );
        const inTargetDeck =
          (card.oracleId ? existingTargetSingletonKeys.has(`o:${card.oracleId}`) : false) ||
          existingTargetSingletonKeys.has(`n:${nameLow}`);
        if (inQueue || inTargetDeck) {
          setDeckBuildDuplicateNotice({
            card,
            isFoil,
            source: inQueue ? 'queue' : 'deck',
          });
          return 'duplicate';
        }
      }

      setDeckBuildDuplicateNotice(null);

      let autoAssignedCommander = false;
      setBulkQueue((prev) => {
        const idx = prev.findIndex((item) => item.key === key);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = { ...next[idx], quantity: next[idx].quantity + addCount };
          return next;
        }
        const alreadyHasCmdr =
          existingTargetDeckHasCommander || prev.some((it) => Boolean(it.isCommander));
        const shouldMarkCmdr = isDeckBuildMode && !alreadyHasCmdr && canBeCommander(card);
        if (shouldMarkCmdr) autoAssignedCommander = true;
        return [
          {
            key,
            card,
            isFoil,
            quantity: shouldMarkCmdr ? 1 : addCount,
            isCommander: shouldMarkCmdr,
          },
          ...prev,
        ];
      });

      if (autoAssignedCommander && !buildPhysicalDeckTarget && !deckBuildNameEdited) {
        setDeckBuildName(card.name.split(',')[0].trim());
      }

      if (card.setCode) setLastDetectedSet(card.setCode);
      setBulkError(null);
      setBulkSuccessBanner(null);
      setJustAddedId(`${card.id}-${isFoil ? 'f' : 'n'}`);
      window.setTimeout(() => setJustAddedId(null), 900);
      return 'added';
    },
    [
      isDeckBuildMode,
      existingTargetSingletonKeys,
      existingTargetDeckHasCommander,
      buildPhysicalDeckTarget,
      deckBuildNameEdited,
    ]
  );

  const toggleBulkItemCommander = useCallback(
    (key: string) => {
      setBulkQueue((prev) => {
        const target = prev.find((it) => it.key === key);
        if (!target) return prev;
        const turningOn = !target.isCommander;
        const currentCmdrCount = prev.filter((it) => it.isCommander).length;
        return prev.map((it) => {
          if (it.key === key) {
            return {
              ...it,
              isCommander: turningOn,
              quantity: turningOn ? 1 : it.quantity,
            };
          }
          // Allow up to 2 commanders (Partner / Background); if already 2, demote oldest when turning on a new one
          if (turningOn && currentCmdrCount >= 2 && it.isCommander) {
            return { ...it, isCommander: false };
          }
          return it;
        });
      });
    },
    []
  );

  // Core Exact-Printing Recognition Protocol:
  //   Stage 0a: Closed-Set Audit Local Visual Match (~15ms, zero OCR, zero network!)
  //   Stage 0b: Full Local Visual Index Match (zero OCR!)
  //   Stage 1:  Sequential Live-Calibrated OCR (with pure-noise pre-filter)
  //   Stage 1.5: Local Audit Title + Visual Shortcut (zero network!)
  //   Stage 2+3: Scryfall Lookup + Multi-Printing Visual Ranking
  //   Stage 3.5: Mandatory Visual + Title Confidence Gate (eliminates bogus reads & false "Not In Deck"!)
  const scanSourceElement = useCallback(
    async (
      rawSource: HTMLVideoElement | HTMLImageElement,
      fullImageMode = false,
      opts?: { fromAuto?: boolean; capturedThumb?: CardMotionThumb | null }
    ): Promise<'matched' | 'unclear' | 'error'> => {
      const fromAuto = Boolean(opts?.fromAuto);
      if (isBusyRef.current) return 'unclear';
      const source =
        rawSource instanceof HTMLVideoElement ? getAlignedVideoSource(rawSource) : rawSource;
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
      if (!srcW || !srcH) return 'unclear';

      isBusyRef.current = true;
      setScanning(true);
      if (!fromAuto) setScanFeedback(null);
      try {
        // Exact golden card-guide frame crop by default (0ms, zero jitter!), or Auto-Crop if explicitly enabled
        const guideBoxCrop =
          !fullImageMode && !calibration.autoDetectCard
            ? getVisibleGuideBox(source, calibration)
            : null;
        const rawBaseBox = guideBoxCrop || detectCardBounds(source, fullImageMode, calibration);
        const isRawAuto =
          rawBaseBox.method === 'auto-lock' ||
          rawBaseBox.method === 'auto-edge' ||
          rawBaseBox.method === 'auto-dark-border';
        const prevLive = liveBoxRef.current;
        const isPrevAuto =
          prevLive &&
          prevLive.srcW === rawBaseBox.srcW &&
          prevLive.srcH === rawBaseBox.srcH &&
          (prevLive.method === 'auto-lock' ||
            prevLive.method === 'auto-edge' ||
            prevLive.method === 'auto-dark-border');
        const baseBox =
          !fullImageMode && !calibration.customCardBox && calibration.autoDetectCard
            ? isRawAuto
              ? smoothCardBox(prevLive, rawBaseBox)
              : isPrevAuto
                ? prevLive
                : rawBaseBox
            : rawBaseBox;
        const activeScale = fullImageMode ? 1.0 : stackScaleRef.current;
        const box = scaleCardBox(baseBox, activeScale);
        liveBoxRef.current = box;
        setLiveBox(box);
        const { cardX, cardY, cardW, cardH } = box;

        // Capture Adaptive Multi-Scale Moss RGB-DCT pHash probes (tracks rising Card Slinger stacks!) + 6-spot color signature
        const mossProbes = computeMossProbeHashes(
          source,
          baseBox.cardX,
          baseBox.cardY,
          baseBox.cardW,
          baseBox.cardH,
          activeScale
        );
        lastMossProbesRef.current = mossProbes;
        const cardSig = extractCardVisualSignature(source, cardX, cardY, cardW, cardH);
        lastCardSigRef.current = cardSig;

        const finalizeAcceptedCard = (
          card: CardData,
          reasonText: string,
          candList: CandidateMatch[],
          debugTitle: string,
          debugBottom: string,
          highConfidenceExternal: boolean
        ): 'matched' | 'unclear' => {
          const inAudit = isDeckValidateMode ? isCardInAuditList(card) : false;

          // In Audit Auto/Slinger mode, require 2-frame consensus before recording an unexpected "Not In Deck" card
          if (isDeckValidateMode && !inAudit && fromAuto && !highConfidenceExternal) {
            const now = Date.now();
            const pending = pendingUnexpectedRef.current;
            if (!pending || pending.id !== card.id || now - pending.at > 4500) {
              pendingUnexpectedRef.current = { id: card.id, at: now };
              return 'unclear';
            }
            pendingUnexpectedRef.current = null;
          } else {
            pendingUnexpectedRef.current = null;
          }

          const landFlag = isBasicLand(card);
          setScanFeedback(null);
          setBestMatch(card);
          setBestReason(reasonText);
          setCandidates(candList);
          setIsLandMode(landFlag);
          setHasMultiPrints(candList.length > 1 || landFlag);
          setManualCorrection(card.name);
          setDetectedSignals({
            setCode: card.setCode || null,
            collectorNumber: card.collectorNumber || null,
            year: card.releasedAt?.slice(0, 4) || null,
            artist: card.artist || null,
          });
          setOcrDebug({ title: debugTitle, bottom: debugBottom });
          if (card.setCode) setLastDetectedSet(card.setCode);

          if (isDeckValidateMode) {
            recordDeckScanMatch(card, fromAuto);
          } else if (fromAuto && scanWorkflow === 'bulk' && quickSling) {
            // Strict 2.5s same-card cooldown so autofocus jitter NEVER double-counts even in Hands-Free mode
            const nowMs = Date.now();
            if (
              lastAutoQueuedRef.current.id === card.id &&
              nowMs - lastAutoQueuedRef.current.at < 2500
            ) {
              return 'matched';
            }
            lastAutoQueuedRef.current = { id: card.id, at: nowMs };
            const res = queueBulkCard(card, false, 1);
            playAuditPing(res === 'duplicate' ? 'already-checked' : 'exact');
          } else if (!isDeckValidateMode) {
            // Default Confirm-Before-Add mode: lock on the scanned card & pause auto-scan until user clicks Add & Next or Skip!
            awaitingConfirmRef.current = true;
            setAwaitingConfirm(true);
            setSlingerState('awaiting-confirm');
            if (fromAuto) {
              playAuditPing('exact');
            }
          }

          // Remember manual scan thumb so toggling Slinger ON won't immediately duplicate-scan the same card
          if (!fromAuto && source instanceof HTMLVideoElement) {
            const snap = opts?.capturedThumb ?? sampleCardMotionThumb(source, cardX, cardY, cardW, cardH);
            if (snap) {
              slingerMotionRef.current.lastScannedThumb = snap;
              slingerMotionRef.current.sawCardTransition = false;
              slingerMotionRef.current.lastScanAt = Date.now();
            }
          }
          return 'matched';
        };

        // Stage 0a (CLOSED-SET AUDIT INSTANT MATCH): Search ONLY target Deck / Collection cards first (~15ms total!)
        if (isDeckValidateMode && mossProbes.length > 0 && auditCardIdSet.size > 0) {
          const rawAuditHits = await searchMossHashDb(mossProbes, {
            cardIds: auditCardIdSet,
            topK: 8,
          });
          if (rawAuditHits.length > 0) {
            const auditMatches = rawAuditHits
              .map((m) => {
                const colorDelta = scoreCardFrameColorDelta(cardSig?.colorProfile, m.card);
                const blendedPct = Math.max(
                  0,
                  Math.min(100, Math.round((m.similarityPct + colorDelta * 0.75) * 10) / 10)
                );
                return { ...m, similarityPct: blendedPct, rawHashPct: m.similarityPct };
              })
              .sort((a, b) => b.similarityPct - a.similarityPct);

            const topHit = auditMatches[0];
            const secondHit = auditMatches[1];
            const marginPct =
              topHit && secondHit ? topHit.similarityPct - secondHit.similarityPct : 100;
            const isSmallDeck = auditCardIdSet.size <= 300;
            const isConfidentAuditHit =
              Boolean(topHit) &&
              topHit.rawHashPct >= (isSmallDeck ? 66 : 69) &&
              (topHit.similarityPct >= (isSmallDeck ? 75 : 77) ||
                (topHit.similarityPct >= (isSmallDeck ? 69 : 71) &&
                  marginPct >= (isSmallDeck ? 4.5 : 5.0)));

            if (isConfidentAuditHit && topHit) {
              if (!fullImageMode) updateStackScale(topHit.matchedScale);
              return finalizeAcceptedCard(
                topHit.card,
                `Instant Visual (${topHit.similarityPct}% • ${cardSig?.colorProfile.frameLabel || 'Auto'} • +${marginPct.toFixed(1)}%)`,
                auditMatches.map((m) => ({
                  card: m.card,
                  reason: `Deck Visual ${m.similarityPct}%`,
                  artScore: m.similarityPct,
                })),
                `[Instant Deck Visual ${box.method}] ${topHit.card.name}`,
                `${topHit.card.setCode} #${topHit.card.collectorNumber} • Sim ${topHit.similarityPct}% (d=${topHit.hammingDistance}/768)`,
                true
              );
            }
          }
        }

        // Stage 0b (Full Local Moss Visual DB Fast Path + 6-Spot Frame Color Scoring)
        if (mossProbes.length > 0) {
          const rawDbMatches = await searchMossHashDb(mossProbes, {
            setCode: preferredSet.trim() || undefined,
            topK: 16,
          });
          if (rawDbMatches.length > 0) {
            const dbMatches = rawDbMatches
              .map((m) => {
                const colorDelta = scoreCardFrameColorDelta(cardSig?.colorProfile, m.card);
                const blendedPct = Math.max(
                  0,
                  Math.min(100, Math.round((m.similarityPct + colorDelta * 0.75) * 10) / 10)
                );
                return { ...m, similarityPct: blendedPct, rawHashPct: m.similarityPct };
              })
              .sort((a, b) => b.similarityPct - a.similarityPct);

            const topHit = dbMatches[0];
            const secondHit = dbMatches[1];
            const marginPct =
              topHit && secondHit ? topHit.similarityPct - secondHit.similarityPct : 100;
            const isConfidentMossHit =
              Boolean(topHit) &&
              topHit.rawHashPct >= 70 &&
              (topHit.similarityPct >= 78 || (topHit.similarityPct >= 72 && marginPct >= 5));

            if (isConfidentMossHit && topHit) {
              if (!fullImageMode) updateStackScale(topHit.matchedScale);
              return finalizeAcceptedCard(
                topHit.card,
                `Visual + Color (${topHit.similarityPct}% • ${cardSig?.colorProfile.frameLabel || 'Auto'} • +${marginPct.toFixed(1)}%)`,
                dbMatches.map((m) => ({
                  card: m.card,
                  reason: `Moss pHash ${m.similarityPct}%`,
                  artScore: m.similarityPct,
                })),
                `[Moss pHash ${box.method}] ${topHit.card.name}`,
                `${topHit.card.setCode} #${topHit.card.collectorNumber} • Sim ${topHit.similarityPct}% (d=${topHit.hammingDistance}/768)`,
                topHit.similarityPct >= 78
              );
            }
          }
        }

        // Stage 1: Sequential live-calibrated OCR + border-aware retro/split/white-border passes
        if (!workerRef.current) {
          if (!fromAuto) {
            setScanFeedback('OCR engine is still loading — wait a moment or pre-index your deck/set.');
          }
          return 'unclear';
        }
        const detectedBorder = detectCardBorderType(source, cardX, cardY, cardW, cardH);
        const {
          titleText,
          bottomText,
          splitTitles: initialSplitTitles,
        } = await runSequentialOcrWithCalib(source, box, calibration, detectedBorder);
        let splitTitles = initialSplitTitles;
        const effectiveTitleForDebug =
          splitTitles.length > 0 && titleText.replace(/[^A-Za-z]/g, '').length < 4
            ? splitTitles.join(' // ')
            : titleText;
        setOcrDebug({ title: effectiveTitleForDebug, bottom: bottomText });

        const cleanTitleAlnum = titleText.replace(/[^A-Za-z0-9]/g, '');
        const cleanBottomAlnum = bottomText.replace(/[^A-Za-z0-9]/g, '');
        const cleanSplitAlnum = splitTitles.join('').replace(/[^A-Za-z0-9]/g, '');
        if (cleanTitleAlnum.length < 3 && cleanBottomAlnum.length < 3 && cleanSplitAlnum.length < 3) {
          if (!fromAuto) {
            setScanFeedback(
              'Could not read clear text (glare or blur). Tap to focus, adjust Zoom/Rotate, or nudge the card.'
            );
          }
          return 'unclear';
        }

        // Stage 1.5 (Local Audit Title + Visual Shortcut — zero Scryfall latency!)
        if (isDeckValidateMode && cleanTitleAlnum.length >= 3 && deckMainEntries.length > 0) {
          const titleScored = auditUniqueCards
            .map((card) => ({
              card,
              titleSim: computeTitleSimilarity(titleText, card.name),
              colorDelta: scoreCardFrameColorDelta(cardSig?.colorProfile, card),
            }))
            .filter((x) => x.titleSim >= 0.74 && x.colorDelta >= -3)
            .sort((a, b) => b.titleSim - a.titleSim || b.colorDelta - a.colorDelta);

          if (titleScored.length > 0) {
            const topTitle = titleScored[0];
            // If multiple printings of the same card name exist in the audit list, pick the best visual match
            const sameNameGroup = titleScored.filter(
              (x) => x.card.name.toLowerCase() === topTitle.card.name.toLowerCase()
            );
            let bestLocal = topTitle.card;
            let bestLocalVisual: number | undefined;
            let bestLocalScale: number | undefined;
            if (mossProbes.length > 0) {
              const checked = await Promise.all(
                sameNameGroup.slice(0, 6).map(async (item) => {
                  const rec = await getOrComputeCardMossHash(item.card);
                  const hit = rec ? bestProbeMatch(mossProbes, rec.words) : null;
                  const pct = hit ? mossDistanceToPct(hit.distance) : undefined;
                  return { card: item.card, pct, scale: hit?.scale };
                })
              );
              checked.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
              if (checked[0]) {
                bestLocal = checked[0].card;
                bestLocalVisual = checked[0].pct;
                bestLocalScale = checked[0].scale;
              }
            }
            if (
              topTitle.titleSim >= 0.86 ||
              (bestLocalVisual !== undefined && bestLocalVisual >= 60)
            ) {
              if (!fullImageMode && bestLocalVisual !== undefined && bestLocalVisual >= 62) {
                updateStackScale(bestLocalScale);
              }
              return finalizeAcceptedCard(
                bestLocal,
                bestLocalVisual !== undefined
                  ? `Local Title + Visual (${Math.round(topTitle.titleSim * 100)}% name • ${bestLocalVisual}% art)`
                  : `Local Title Match (${Math.round(topTitle.titleSim * 100)}%)`,
                sameNameGroup.map((x) => ({
                  card: x.card,
                  reason: `Title ${Math.round(x.titleSim * 100)}%`,
                })),
                titleText,
                bottomText,
                true
              );
            }
          }
        }

        // Stage 2: Server exact-code + white-border / split / retro artist / borderless expansion
        let matched = await api.recognizeCard({
          titleText,
          bottomText,
          preferredSet: preferredSet.trim() || undefined,
          borderColor: detectedBorder,
          splitTitles: splitTitles.length > 0 ? splitTitles : undefined,
        });

        // Second-chance Sideways Split/Room fallback: if top horizontal title had noisy letters that missed Scryfall,
        // read the sideways left-edge split titles now and re-query!
        if ((!matched || !matched.bestMatch) && splitTitles.length === 0) {
          const retrySplits = await runSidewaysSplitTitleOcr(source, box, calibration);
          if (retrySplits.length > 0) {
            splitTitles = retrySplits;
            matched = await api.recognizeCard({
              titleText: retrySplits.join(' // '),
              bottomText,
              preferredSet: preferredSet.trim() || undefined,
              borderColor: detectedBorder,
              splitTitles: retrySplits,
            });
          }
        }

        if (!matched || !matched.bestMatch) {
          if (!fromAuto) {
            if (matched?.cleanedTitle) setManualCorrection(matched.cleanedTitle);
            setScanFeedback(
              matched?.cleanedTitle
                ? `Could not find a Scryfall match for "${matched.cleanedTitle}". Adjust box/zoom or tap Lookup.`
                : 'Could not recognize the card from this frame. Adjust framing/zoom or tap Lookup.'
            );
          }
          return 'unclear';
        }

        setLandFilter('');
        setLandFullArtOnly(false);

        const initialCands: CandidateMatch[] = matched.candidates || [];
        let finalResolvedCard = matched.bestMatch;
        let finalReason = matched.bestReason || 'OCR Match';
        let finalCandidates = initialCands;
        let rankedTopScore: number | undefined;

        // Stage 3: Moss Machine RGB-256 pHash + 4-Region Visual Printing + Border Matcher for multi-printing cards
        if (
          !matched.exactPrintingMatched &&
          (matched.hasMultiplePrintings || matched.isBasicLand || initialCands.length > 1) &&
          initialCands.length > 1 &&
          (cardSig || mossProbes.length > 0)
        ) {
          const ranked = await rankCandidatesByArt(
            initialCands,
            cardSig,
            false,
            mossProbes,
            detectedBorder
          );
          finalCandidates = ranked;
          if (ranked[0]?.card) {
            finalResolvedCard = ranked[0].card;
            rankedTopScore = ranked[0].artScore;
            finalReason =
              ranked[0].artScore !== undefined
                ? `Visual + OCR (${ranked[0].artScore}%) • ${ranked[0].card.setCode} #${ranked[0].card.collectorNumber}`
                : ranked[0].reason;
          }
        }

        // Stage 3.5: MANDATORY Visual + Title Confidence Gate (supports retro, split, white-border & art-series cards!)
        const combinedTitleForSim =
          splitTitles.length > 0
            ? [titleText, splitTitles.join(' // '), ...splitTitles].filter(Boolean).join('\n')
            : titleText;
        const titleSim = computeTitleSimilarity(combinedTitleForSim, finalResolvedCard.name);
        const colorDelta = scoreCardFrameColorDelta(cardSig?.colorProfile, finalResolvedCard);
        let visualPct = rankedTopScore;
        let matchedVisualScale: number | undefined;
        let matchedRawVisualPct: number | undefined;
        const alreadyVerifiedFast =
          titleSim >= 0.84 ||
          (Boolean(matched.exactPrintingMatched) &&
            (titleSim >= 0.36 || cleanTitleAlnum.length < 3));
        if (mossProbes.length > 0) {
          if (alreadyVerifiedFast) {
            // Don't block card reveal on an extra image download when OCR/exact-code already nailed it!
            void getOrComputeCardMossHash(finalResolvedCard).then(() => refreshMossStats());
          } else {
            const rec = await Promise.race([
              getOrComputeCardMossHash(finalResolvedCard),
              new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
            ]);
            if (rec) {
              const hit = bestProbeMatch(mossProbes, rec.words);
              matchedRawVisualPct = mossDistanceToPct(hit.distance);
              matchedVisualScale = hit.scale;
              if (visualPct === undefined) {
                visualPct = Math.max(0, Math.min(100, Math.round(matchedRawVisualPct + colorDelta * 0.75)));
              }
              void refreshMossStats();
            }
          }
        }

        const verifiedByExactCode =
          Boolean(matched.exactPrintingMatched) &&
          (titleSim >= 0.36 ||
            cleanTitleAlnum.length < 3 ||
            (visualPct !== undefined && visualPct >= 61));
        const verifiedByTitle =
          titleSim >= 0.84 ||
          (titleSim >= 0.72 && colorDelta >= -5 && (visualPct === undefined || visualPct >= 48));
        const verifiedByTitleAndVisual =
          visualPct !== undefined && visualPct >= 68 && titleSim >= 0.48 && colorDelta >= -3;
        const verifiedByStrongVisual = visualPct !== undefined && visualPct >= 76;
        const verifiedByArtistAndVisual =
          Boolean(matched.detectedSignals?.artist) &&
          visualPct !== undefined &&
          visualPct >= 62;

        const isVerifiedMatch =
          verifiedByExactCode ||
          verifiedByTitle ||
          verifiedByTitleAndVisual ||
          verifiedByStrongVisual ||
          verifiedByArtistAndVisual;

        if (!isVerifiedMatch) {
          if (!fromAuto) {
            if (matched.cleanedTitle) setManualCorrection(matched.cleanedTitle);
            setScanFeedback(
              `Unclear read ("${matched.cleanedTitle || titleText || bottomText}") didn't visually match ${finalResolvedCard.name} (${Math.round(titleSim * 100)}% name${visualPct !== undefined ? `, ${visualPct}% art` : ''}). Adjust glare/card or tap Lookup.`
            );
          }
          return 'unclear';
        }

        // Adapt stack-height zoom even on brand-new un-indexed cards!
        if (!fullImageMode && matchedRawVisualPct !== undefined && matchedRawVisualPct >= 62) {
          updateStackScale(matchedVisualScale);
        }

        // Cache verified card's visual hash so future scans lock in <15ms
        if (matched.exactPrintingMatched || (visualPct !== undefined && visualPct >= 68)) {
          void getOrComputeCardMossHash(finalResolvedCard).then(() => refreshMossStats());
        }

        const highConfidenceExternal =
          (Boolean(matched.exactPrintingMatched) && titleSim >= 0.65) ||
          (visualPct !== undefined && visualPct >= 75 && titleSim >= 0.65);

        return finalizeAcceptedCard(
          finalResolvedCard,
          finalReason,
          finalCandidates,
          titleText,
          bottomText,
          highConfidenceExternal
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Scan failed';
        if (!fromAuto) setScanFeedback(`Scan error: ${msg}`);
        console.error('Scan error:', err);
        return 'error';
      } finally {
        isBusyRef.current = false;
        setScanning(false);
      }
    },
    [
      preferredSet,
      rankCandidatesByArt,
      calibration,
      runSequentialOcrWithCalib,
      runSidewaysSplitTitleOcr,
      refreshMossStats,
      isDeckValidateMode,
      isCardInAuditList,
      auditCardIdSet,
      auditUniqueCards,
      deckMainEntries.length,
      recordDeckScanMatch,
      scanWorkflow,
      quickSling,
      queueBulkCard,
      playAuditPing,
      updateStackScale,
    ]
  );

  // Keep latest scanSourceElement accessible to the Card Slinger motion loop without resetting motion state
  const scanFnRef = useRef(scanSourceElement);
  scanFnRef.current = scanSourceElement;
  const canScanVisualOrOcr = ocrReady || (isDeckValidateMode && auditIndexState.cached > 0);
  const canScanRef = useRef(canScanVisualOrOcr);
  canScanRef.current = canScanVisualOrOcr;

  // Auto-enable automatic card scanning as soon as the camera opens in intake mode
  // (it automatically pauses on each detected card until the user clicks Add & Next or Skip!)
  useEffect(() => {
    if (open && mode === 'camera' && cameraReady && !isDeckValidateMode) {
      setAutoScan(true);
    }
  }, [open, mode, cameraReady, isDeckValidateMode]);

  // Card Slinger 3.0 Motion-Gated Auto-Scan Loop (~9fps lightweight thumbnail diff, scans ONLY when a new card settles!)
  useEffect(() => {
    if (autoScanTimerRef.current) {
      window.clearInterval(autoScanTimerRef.current);
      autoScanTimerRef.current = null;
    }

    if (!open || mode !== 'camera' || !autoScan || !cameraReady) {
      setSlingerState('idle');
      return;
    }

    // Reset motion gate when toggling Auto-Scan ON
    slingerMotionRef.current = {
      prevThumb: null,
      lastScannedThumb: null,
      stableCount: 0,
      motionCount: 0,
      peakDiffDuringMotion: 0,
      sawCardTransition: false,
      retryCount: 0,
      lastScanAt: 0,
      nextAllowedAt: 0,
    };
    pendingUnexpectedRef.current = null;
    if (!awaitingConfirmRef.current) {
      setSlingerState('empty');
    }

    let tickCount = 0;
    let emptyTicks = 0;
    let cachedBaseBox: DetectedCardBox | null = null;

    autoScanTimerRef.current = window.setInterval(() => {
      const video = videoRef.current;
      if (
        !video ||
        !video.videoWidth ||
        isBusyRef.current ||
        cropEditModeRef.current ||
        !canScanRef.current
      ) {
        return;
      }

      // Pause completely while waiting for the user to confirm Add & Next or Skip (guarantees zero double-counting!)
      if (awaitingConfirmRef.current) {
        return;
      }

      tickCount++;
      const calib = calibRef.current;
      const aligned = getAlignedVideoSource(video);
      // Always sample the motion gate on the exact visible golden card guide so moving/resizing updates immediately!
      cachedBaseBox =
        getVisibleGuideBox(aligned, calib) ||
        cachedBaseBox ||
        detectCardBounds(aligned, false, {
          ...calib,
          autoDetectCard: false,
        });
      const box = scaleCardBox(cachedBaseBox, stackScaleRef.current);
      const thumb = sampleCardMotionThumb(aligned, box.cardX, box.cardY, box.cardW, box.cardH);
      if (!thumb) return;

      const m = slingerMotionRef.current;

      // 1. Empty Card Slinger tray / uniform surface -> wait quietly without scanning!
      const isEmptyTray = thumb.stdDev < 13 || thumb.sharpness < 3.4;
      if (isEmptyTray) {
        emptyTicks++;
        if (emptyTicks >= 3 && stackScaleRef.current > 1.05) {
          // User removed the stack from the tray -> snap stack zoom cleanly back to 1.00x!
          stackScaleRef.current = 1.0;
          setStackScale(1.0);
        }
        if (m.lastScannedThumb) {
          m.sawCardTransition = true;
          m.lastScannedThumb = null;
          m.retryCount = 0;
        }
        m.stableCount = 0;
        m.motionCount = 0;
        m.peakDiffDuringMotion = 0;
        m.prevThumb = thumb;
        setSlingerState('empty');
        return;
      }
      emptyTicks = 0;

      const frameDiff = m.prevThumb ? computeMotionThumbDiff(thumb, m.prevThumb) : 99;
      m.prevThumb = thumb;
      const diffFromLast = m.lastScannedThumb
        ? computeMotionThumbDiff(thumb, m.lastScannedThumb)
        : 99;

      // 2. Card is sliding / dropping / hand in frame -> wait for it to settle cleanly!
      if (frameDiff > 4.0) {
        m.stableCount = 0;
        m.motionCount++;
        if (diffFromLast > m.peakDiffDuringMotion) {
          m.peakDiffDuringMotion = diffFromLast;
        }
        // Detect a physical card drop/swap even when two identical basic lands stack back-to-back!
        if (m.motionCount >= 3 && m.peakDiffDuringMotion >= 18.0) {
          m.sawCardTransition = true;
          m.retryCount = 0;
        }
        setSlingerState('moving');
        return;
      }

      // 3. Card is stationary -> require 2 consecutive crisp frames (~220ms) before locking!
      m.stableCount++;
      if (m.stableCount < 2) {
        setSlingerState(m.lastScannedThumb ? 'waiting-next' : 'settling');
        return;
      }

      const now = Date.now();
      if (now < m.nextAllowedAt) return;

      const isNewCardVisual = !m.lastScannedThumb || diffFromLast >= 12.0;
      const isSameArtDropped = m.sawCardTransition && now - m.lastScanAt >= 1300;

      if (!isNewCardVisual && !isSameArtDropped) {
        m.motionCount = 0;
        m.peakDiffDuringMotion = 0;
        setSlingerState(m.retryCount >= 2 ? 'unclear' : 'waiting-next');
        return;
      }

      // 4. Fire recognition on the crisp, stationary new card!
      setSlingerState('scanning');
      m.motionCount = 0;
      m.peakDiffDuringMotion = 0;
      const capturedThumb = thumb;
      void scanFnRef.current(video, false, { fromAuto: true, capturedThumb }).then((status) => {
        if (status === 'matched') {
          m.lastScannedThumb = capturedThumb;
          m.sawCardTransition = false;
          m.retryCount = 0;
          m.lastScanAt = Date.now();
          m.nextAllowedAt = m.lastScanAt + 450;
          setSlingerState(awaitingConfirmRef.current ? 'awaiting-confirm' : 'waiting-next');
        } else {
          m.retryCount++;
          if (m.retryCount >= 2) {
            // Stop spinning on an unreadable glare frame until card moves/nudges
            m.lastScannedThumb = capturedThumb;
            m.sawCardTransition = false;
            setSlingerState('unclear');
          } else {
            // Brief retry after focus settles (also confirms 2-frame "Not In Deck" consensus!)
            m.nextAllowedAt = Date.now() + 380;
            setSlingerState('settling');
          }
        }
      });
    }, 110);

    return () => {
      if (autoScanTimerRef.current) {
        window.clearInterval(autoScanTimerRef.current);
        autoScanTimerRef.current = null;
      }
    };
  }, [open, mode, autoScan, cameraReady]);

  const adjustBulkItemQty = (key: string, delta: number) => {
    setBulkQueue((prev) =>
      prev
        .map((it) => (it.key === key ? { ...it, quantity: it.quantity + delta } : it))
        .filter((it) => it.quantity > 0)
    );
  };

  const bulkTotalCards = useMemo(
    () => bulkQueue.reduce((sum, it) => sum + it.quantity, 0),
    [bulkQueue]
  );

  const bulkMarketTotal = useMemo(
    () =>
      bulkQueue.reduce((sum, it) => {
        const unit = it.isFoil
          ? (it.card.priceUsdFoil ?? it.card.priceUsd ?? 0)
          : (it.card.priceUsd ?? it.card.priceUsdFoil ?? 0);
        return sum + unit * it.quantity;
      }, 0),
    [bulkQueue]
  );

  const parsedBulkTotalPrice = useMemo(() => {
    const cleaned = bulkTotalPriceInput.replace(/[$,\s]/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }, [bulkTotalPriceInput]);

  const handleFinishDeckBuildCommit = async () => {
    if (!onSaveScannedPhysicalDeck || bulkQueue.length === 0 || bulkTotalCards === 0) return;
    const trimmedName = deckBuildName.trim();
    const cmdrItem = bulkQueue.find((it) => it.isCommander);
    const finalName =
      buildPhysicalDeckTarget?.name ||
      trimmedName ||
      (cmdrItem ? cmdrItem.card.name.split(',')[0].trim() : 'Scanned Physical Deck');

    setBulkSubmitting(true);
    setBulkError(null);
    try {
      const deckEntries: DeckCardEntry[] = bulkQueue.map((item) => ({
        card: item.card,
        quantity: item.isCommander ? 1 : item.quantity,
        isFoil: item.isFoil,
        category: item.isCommander ? 'Commander' : getPrimaryCardType(item.card.typeLine),
        isCommander: Boolean(item.isCommander),
        isMaybeboard: false,
      }));

      const coverArt =
        cmdrItem?.card.artCrop ||
        cmdrItem?.card.imageNormal ||
        bulkQueue[0]?.card.artCrop ||
        bulkQueue[0]?.card.imageNormal ||
        '';

      await onSaveScannedPhysicalDeck({
        targetDeckId: buildPhysicalDeckTarget?.id || null,
        name: finalName,
        coverArt,
        cards: deckEntries,
        collectionSync: deckBuildSync,
        totalPaidUsd: deckBuildSync !== 'none' ? parsedBulkTotalPrice : null,
      });

      setBulkQueue([]);
      setBulkTotalPriceInput('');
      setDeckBuildDuplicateNotice(null);
      onClose();
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Failed to save scanned physical deck');
    } finally {
      setBulkSubmitting(false);
    }
  };

  const handleFinishBulkCommit = async () => {
    if (bulkQueue.length === 0 || bulkTotalCards === 0) return;
    if (parsedBulkTotalPrice === null) {
      setBulkError('Enter the total price you paid for this bulk lot (or click $0 Free Bulk).');
      return;
    }
    setBulkSubmitting(true);
    setBulkError(null);
    try {
      // Group non-foil & foil by card.id so server adds them cleanly in one batch
      const byId = new Map<string, { card: CardData; quantity: number; foilQuantity: number }>();
      for (const item of bulkQueue) {
        const existing = byId.get(item.card.id) || {
          card: item.card,
          quantity: 0,
          foilQuantity: 0,
        };
        if (item.isFoil) existing.foilQuantity += item.quantity;
        else existing.quantity += item.quantity;
        byId.set(item.card.id, existing);
      }

      const payloadItems = [...byId.values()];
      if (onBulkAddCollection) {
        await onBulkAddCollection(payloadItems, parsedBulkTotalPrice);
      } else {
        const perCard = Math.round((parsedBulkTotalPrice / bulkTotalCards) * 10000) / 10000;
        for (const item of bulkQueue) {
          for (let i = 0; i < item.quantity; i++) {
            await onAddCollection(item.card, item.isFoil, perCard);
          }
        }
      }

      const perCardDisplay = parsedBulkTotalPrice / bulkTotalCards;
      setBulkSuccessBanner(
        `Added ${bulkTotalCards} card${bulkTotalCards === 1 ? '' : 's'}! ${formatUsd(parsedBulkTotalPrice)} divided evenly = ${formatUsd(perCardDisplay)}/card.`
      );
      setBulkQueue([]);
      setBulkTotalPriceInput('');
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : 'Failed to save bulk cards');
    } finally {
      setBulkSubmitting(false);
    }
  };

  // Single-card instant add (strict card-by-card paid price)
  const handleSingleQuickAdd = async (card: CardData, isFoil: boolean) => {
    let paidUsd: number | null = null;
    if (scanUseMarket) {
      const mkt = isFoil
        ? card.priceUsdFoil ?? card.priceUsd ?? 0
        : card.priceUsd ?? card.priceUsdFoil ?? 0;
      paidUsd = Math.round(mkt * 100) / 100;
    } else {
      const cleaned = scanPaidInput.replace(/[$,\s]/g, '').trim();
      if (!cleaned) {
        setScanPaidError('Enter what you paid for this card (or click $0 / Mkt).');
        return;
      }
      const parsed = Number(cleaned);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setScanPaidError('Enter a valid non-negative dollar amount.');
        return;
      }
      paidUsd = Math.round(parsed * 100) / 100;
    }
    setScanPaidError(null);
    await onAddCollection(card, isFoil, paidUsd);
    if (card.setCode) setLastDetectedSet(card.setCode);
    setJustAddedId(`${card.id}-${isFoil ? 'f' : 'n'}`);
    setSessionAdded((prev) => [
      {
        card,
        isFoil,
        paidUsd,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      ...prev.slice(0, 19),
    ]);
    window.setTimeout(() => setJustAddedId(null), 1000);
    return true;
  };

  // Unlock scanner after user confirms Add & Next or Skip/Rescan
  const advanceToNextCard = useCallback(
    (waitForNewCard: boolean) => {
      awaitingConfirmRef.current = false;
      setAwaitingConfirm(false);
      setBestMatch(null);
      setBestReason(null);
      setCandidates([]);
      setIsLandMode(false);
      setHasMultiPrints(false);
      setScanFeedback(null);
      setBulkQtyInput('1');

      const m = slingerMotionRef.current;
      m.stableCount = 0;
      m.motionCount = 0;
      m.peakDiffDuringMotion = 0;
      m.sawCardTransition = false;
      m.retryCount = 0;

      if (waitForNewCard) {
        // Snapshot the current card frame so Auto-Scan waits for the user to slide the next card in
        const video = videoRef.current;
        if (video && video.videoWidth && video.videoHeight) {
          const aligned = getAlignedVideoSource(video);
          const baseBox =
            getVisibleGuideBox(aligned, calibRef.current) ||
            detectCardBounds(aligned, false, { ...calibRef.current, autoDetectCard: false });
          const box = scaleCardBox(baseBox, stackScaleRef.current);
          const snap = sampleCardMotionThumb(aligned, box.cardX, box.cardY, box.cardW, box.cardH);
          if (snap) {
            m.lastScannedThumb = snap;
          }
        }
        m.lastScanAt = Date.now();
        m.nextAllowedAt = m.lastScanAt + 450;
        setSlingerState(autoScan ? 'waiting-next' : 'idle');
      } else {
        // Skip / Rescan: clear lastScannedThumb so camera immediately scans whatever is underneath
        m.lastScannedThumb = null;
        m.nextAllowedAt = Date.now() + 300;
        setSlingerState(autoScan ? 'empty' : 'idle');
      }
    },
    [autoScan]
  );

  const flashAddedToast = (card: CardData, isFoil: boolean, qty: number) => {
    setAddedToast(
      `✓ Added ${qty > 1 ? `${qty}× ` : ''}${card.name}${isFoil ? ' ★' : ''} (${card.setCode})`
    );
    if (addedToastTimerRef.current) window.clearTimeout(addedToastTimerRef.current);
    addedToastTimerRef.current = window.setTimeout(() => {
      setAddedToast(null);
    }, 1500);
  };

  const handleCardAction = (card: CardData, isFoil: boolean, qtyOverride?: number) => {
    const qty = qtyOverride ?? (scanWorkflow === 'bulk' ? parsedBulkQty : 1);
    if (scanWorkflow === 'bulk') {
      queueBulkCard(card, isFoil, qty);
      const foilVal = isFoil ? card.priceUsdFoil ?? 0 : 0;
      const regVal = card.priceUsd ?? 0;
      if (valueAlertEnabled && isFoil && foilVal >= valueAlertThreshold && regVal < valueAlertThreshold) {
        const hugeCutoff = Math.max(25, valueAlertThreshold * 5);
        playHighValueJackpot(foilVal >= hugeCutoff ? 'huge' : 'money');
      } else {
        playAuditPing('exact');
      }
      flashAddedToast(card, isFoil, qty);
      advanceToNextCard(true);
    } else {
      void handleSingleQuickAdd(card, isFoil).then((ok) => {
        if (ok) {
          flashAddedToast(card, isFoil, 1);
          advanceToNextCard(true);
        }
      });
    }
  };

  // 2-Line Bottom-of-Card Exact Printing Lookup (Line 1: Collector # / Rarity, Line 2: Set Code / Lang)
  const handleBottomTwoLineLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const l1 = bottomLine1.trim();
    const l2 = bottomLine2.trim() || preferredSet.trim();
    if (!l1 && !l2) {
      setBottomLookupError('Enter the 2 bottom-left lines from the card (e.g. Line 1: "0278" or "L 0278", Line 2: "BLB").');
      return;
    }
    setBottomLookupError(null);
    setScanFeedback(null);
    setScanning(true);
    try {
      const combinedFooter = [l1, l2].filter(Boolean).join('\n');
      const matched = await api.recognizeCard({
        titleText: '',
        bottomText: combinedFooter,
        preferredSet: (l2 || preferredSet).trim() || undefined,
      });
      if (matched.bestMatch) {
        setBestMatch(matched.bestMatch);
        setBestReason(matched.bestReason || `Bottom code (${matched.bestMatch.setCode} #${matched.bestMatch.collectorNumber})`);
        setCandidates(matched.candidates || [{ card: matched.bestMatch, reason: matched.bestReason || '' }]);
        setIsLandMode(Boolean(matched.isBasicLand));
        setHasMultiPrints(Boolean(matched.hasMultiplePrintings || matched.isBasicLand));
        setDetectedSignals(matched.detectedSignals || null);
        setManualCorrection(matched.bestMatch.name);
        if (matched.bestMatch.setCode) {
          setLastDetectedSet(matched.bestMatch.setCode);
          if (!bottomLine2.trim()) setBottomLine2(matched.bestMatch.setCode);
        }
        // Clear Line 1 (collector #) while keeping Line 2 (set code) sticky for rapid same-set entry!
        setBottomLine1('');
      } else {
        setBottomLookupError(
          `No card found for "${l1}${l2 ? ` / ${l2}` : ''}". Check the collector # (Line 1) and 3-4 letter set code (Line 2).`
        );
      }
    } catch (err) {
      setBottomLookupError(err instanceof Error ? err.message : 'Bottom code lookup failed.');
    } finally {
      setScanning(false);
    }
  };

  // Keyboard shortcuts: Space = scan, Enter (in Bulk Mode outside input) = queue detected card
  // Note: Escape does NOT close the scanner so you never lose an active scan session or bulk queue.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const inInput =
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA' ||
        document.activeElement?.tagName === 'SELECT';
      if (e.code === 'Space' && mode === 'camera' && cameraReady && canScanVisualOrOcr && !inInput) {
        e.preventDefault();
        if (awaitingConfirmRef.current) {
          advanceToNextCard(false);
        }
        if (videoRef.current) void scanSourceElement(videoRef.current, false);
      } else if (e.key === 'Enter' && scanWorkflow === 'bulk' && bestMatch && !inInput) {
        e.preventDefault();
        handleCardAction(bestMatch, false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mode, cameraReady, canScanVisualOrOcr, scanSourceElement, scanWorkflow, bestMatch, advanceToNextCard, handleCardAction]);

  // Manual search / tweak (also supports typing "Forest BLB" or "BLB 278"!)
  const handleManualSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = manualCorrection.trim();
    if (!raw) return;
    setScanning(true);
    try {
      const res = await api.searchCards({ q: raw, unique: 'prints', order: 'released' });
      const cards = res.data.slice(0, 36);
      const landDetected = Boolean(cards[0] && isBasicLand(cards[0]));
      const sameOracle =
        cards.length > 1 && cards[0]?.oracleId
          ? cards.filter((c) => c.oracleId === cards[0].oracleId).length > 1
          : false;
      setIsLandMode(landDetected);
      setHasMultiPrints(sameOracle || landDetected);
      setLandFilter('');
      setLandFullArtOnly(false);

      let mapped: CandidateMatch[] = cards.map((card) => ({
        card,
        reason: `${card.setCode} #${card.collectorNumber}`,
      }));

      if ((landDetected || sameOracle) && lastCardSigRef.current && mapped.length > 1) {
        mapped = await rankCandidatesByArt(mapped, lastCardSigRef.current, false);
      }

      setBestMatch(mapped[0]?.card || null);
      setBestReason(
        mapped[0]
          ? mapped[0].artScore !== undefined
            ? `Visual match (${mapped[0].artScore}%)`
            : `Lookup ("${raw}")`
          : null
      );
      setCandidates(mapped);
    } finally {
      setScanning(false);
    }
  };

  // Load all printings of the current card (optionally narrowed to a set) and visually match art/frame/symbol!
  const handleLoadLandPrintingsBySet = async (setCodeOverride?: string) => {
    if (!bestMatch) return;
    setScanning(true);
    try {
      const setQuery = (setCodeOverride ?? landFilter).trim();
      const q = setQuery
        ? `!"${bestMatch.name}" (set:${setQuery} OR cn:${setQuery} OR artist:"${setQuery}" OR year:${setQuery})`
        : `!"${bestMatch.name}"`;
      const res = await api.searchCards({
        q,
        unique: 'prints',
        order: 'released',
      });
      let mapped: CandidateMatch[] = res.data.slice(0, 40).map((card) => ({
        card,
        reason: `${card.setCode} #${card.collectorNumber}`,
      }));
      if (lastCardSigRef.current && mapped.length > 1) {
        mapped = await rankCandidatesByArt(mapped, lastCardSigRef.current, false);
      }
      if (mapped.length > 0) {
        setHasMultiPrints(mapped.length > 1);
        setCandidates(mapped);
        setBestMatch(mapped[0].card);
        setBestReason(
          mapped[0].artScore !== undefined
            ? `Visual match (${mapped[0].artScore}%) • ${mapped[0].card.setCode} #${mapped[0].card.collectorNumber}`
            : `Matched ${mapped[0].card.setCode} #${mapped[0].card.collectorNumber}`
        );
      }
    } finally {
      setScanning(false);
    }
  };

  const handlePhotoSelect = (file: File) => {
    if (uploadedUrl) URL.revokeObjectURL(uploadedUrl);
    const url = URL.createObjectURL(file);
    setUploadedUrl(url);
    setBestMatch(null);
    setCandidates([]);
  };

  // Filtered candidates for the inline Basic Land / Printing Picker
  const visibleLandCandidates = useMemo(() => {
    const q = landFilter.trim().toLowerCase();
    return candidates.filter(({ card }) => {
      if (landFullArtOnly && !card.fullArt) return false;
      if (!q) return true;
      return (
        (card.setCode || '').toLowerCase().includes(q) ||
        (card.setName || '').toLowerCase().includes(q) ||
        (card.collectorNumber || '').toLowerCase().includes(q) ||
        (card.artist || '').toLowerCase().includes(q) ||
        (card.releasedAt || '').includes(q)
      );
    });
  }, [candidates, landFilter, landFullArtOnly]);

  // Desktop & Webcam Keyboard Shortcuts:
  // Enter / Y / Space (when card matched): Accept & Add (+1)
  // Space (when idle): Scan now
  // X / N / S / Backspace: Skip / Rescan
  // F: Foil | P: Printings | R: Rotate 90° | A: Auto-Scan | + / - / 0: Zoom | Esc: Close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmCloseOpen) {
          setConfirmCloseOpen(false);
        } else if (activeSheet !== 'none') {
          setActiveSheet('none');
        } else {
          if (!isDeckValidateMode && scanWorkflow === 'bulk' && bulkQueue.length > 0) {
            setConfirmCloseOpen(true);
          } else {
            stopCamera();
            onClose();
          }
        }
        return;
      }
      if (activeSheet !== 'none' || confirmCloseOpen) return;

      if (e.key === 'Enter' || e.key === 'y' || e.key === 'Y') {
        if (bestMatch && !isDeckValidateMode) {
          e.preventDefault();
          unlockAudio();
          handleCardAction(bestMatch, selectedFoil);
        } else if (e.key === 'Enter' && mode === 'camera' && videoRef.current && cameraReady && !scanning) {
          e.preventDefault();
          unlockAudio();
          void scanSourceElement(videoRef.current, false);
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        unlockAudio();
        if (bestMatch && !isDeckValidateMode) {
          handleCardAction(bestMatch, selectedFoil);
        } else if (mode === 'camera' && videoRef.current && cameraReady && !scanning) {
          void scanSourceElement(videoRef.current, false);
        } else if (mode === 'upload' && uploadedImgRef.current && !scanning) {
          void scanSourceElement(uploadedImgRef.current, !uploadAutoCrop);
        }
      } else if (e.key === 'x' || e.key === 'X' || e.key === 'n' || e.key === 'N' || e.key === 's' || e.key === 'S' || e.key === 'Backspace') {
        e.preventDefault();
        unlockAudio();
        if (bestMatch) {
          advanceToNextCard(false);
        } else if (mode === 'camera' && videoRef.current && cameraReady && !scanning) {
          void scanSourceElement(videoRef.current, false);
        }
      } else if (e.key === 'p' || e.key === 'P') {
        if (bestMatch) {
          e.preventDefault();
          setActiveSheet('printings');
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setSelectedFoil((v) => !v);
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleCycleRotation();
      } else if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        unlockAudio();
        setAutoScan((v) => !v);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleSetViewZoom(viewZoomRef.current + 0.3);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleSetViewZoom(viewZoomRef.current - 0.3);
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetViewZoom();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!open) return null;

  const totalTrayBadge = isDeckValidateMode
    ? deckTotalVerified
    : scanWorkflow === 'bulk'
      ? bulkTotalCards
      : sessionAdded.length;

  const activePrice = bestMatch
    ? selectedFoil
      ? (bestMatch.priceUsdFoil ?? bestMatch.priceUsd ?? null)
      : (bestMatch.priceUsd ?? bestMatch.priceUsdFoil ?? null)
    : null;

  const attemptClose = () => {
    if (!isDeckValidateMode && scanWorkflow === 'bulk' && bulkQueue.length > 0) {
      setConfirmCloseOpen(true);
      return;
    }
    stopCamera();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 h-[100dvh] w-screen overflow-hidden bg-black text-white flex flex-col select-none">
      {/* Hidden Native Phone Camera & Photo Inputs */}
      <input
        ref={nativeCamInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setUploadAutoCrop(true);
            setMode('upload');
            setActiveSheet('none');
            handlePhotoSelect(f);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            setUploadAutoCrop(true);
            setMode('upload');
            setActiveSheet('none');
            handlePhotoSelect(f);
          }
          e.target.value = '';
        }}
      />

      {/* FULL-BLEED NON-SCROLLING CAMERA / PHOTO STAGE */}
      <div
        ref={videoStageRef}
        onPointerDown={(e) => {
          if (mode === 'camera') handleStagePointerDown(e);
        }}
        onPointerMove={(e) => {
          if (mode === 'camera') handleStagePointerMove(e);
        }}
        onPointerUp={(e) => {
          if (mode === 'camera') handleStagePointerUp(e);
        }}
        onPointerCancel={(e) => {
          if (mode === 'camera') handleStagePointerUp(e);
        }}
        onWheel={(e) => {
          if (mode !== 'camera' || !cameraReady || activeSheet !== 'none') return;
          e.preventDefault();
          const step = e.deltaY < 0 ? 0.25 : -0.25;
          handleSetViewZoom(viewZoomRef.current + step);
        }}
        onClick={(e) => {
          if (mode === 'camera') void handleViewfinderTapFocus(e);
        }}
        className={`relative flex-1 min-h-0 w-full overflow-hidden bg-[#0c0b09] ${
          mode === 'camera' && viewZoom > 1.02 ? 'cursor-move' : ''
        }`}
      >
        {mode === 'camera' ? (
          <>
            <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden isolate">
              <video
                ref={videoRef}
                playsInline
                autoPlay
                muted
                onLoadedMetadata={recomputeVideoDrawRect}
                style={
                  videoLayout
                    ? {
                        position: 'absolute',
                        left: `${videoLayout.centerX}px`,
                        top: `${videoLayout.centerY}px`,
                        width: `${videoLayout.cssW}px`,
                        height: `${videoLayout.cssH}px`,
                        maxWidth: 'none',
                        maxHeight: 'none',
                        transform: `translate(-50%, -50%) ${mirrorPreview ? 'scaleX(-1) ' : ''}rotate(${rotationDeg}deg)`,
                      }
                    : undefined
                }
                className={
                  videoLayout
                    ? 'pointer-events-none object-fill'
                    : `pointer-events-none w-full h-full ${videoFitMode === 'contain' ? 'object-contain' : 'object-cover'} ${mirrorPreview ? '-scale-x-100' : ''}`
                }
              />
            </div>
            {cameraError && (
              <div
                data-scanner-hud="1"
                className="absolute inset-0 z-[22] flex flex-col items-center justify-center p-6 pb-40 text-center gap-3 bg-[#120e0a]/95"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <AlertCircle className="w-10 h-10 text-[#f3dc8f]" />
                <div className="text-sm font-semibold text-[#f0e4c6] max-w-md leading-relaxed">
                  {cameraError}
                </div>

                {devices.length > 0 && (
                  <div className="w-full max-w-xs space-y-1 text-left">
                    <label className="text-[11px] font-arena font-bold uppercase text-[#f3dc8f]/90">
                      Detected Cameras ({devices.length})
                    </label>
                    <select
                      value={selectedDeviceId}
                      onChange={(e) => {
                        autoPickedBestLensRef.current = true;
                        setSelectedDeviceId(e.target.value);
                        try {
                          localStorage.setItem('mtg_scanner_last_camera_id', e.target.value);
                        } catch {
                          // ignore
                        }
                        void startCamera(e.target.value);
                      }}
                      className="w-full rounded-lg bg-black/70 border border-[#f5a623]/60 text-white px-3 py-2 text-xs"
                    >
                      <option value="">Auto-detect camera</option>
                      {devices.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || `Camera ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      autoPickedBestLensRef.current = true;
                      void startCamera(undefined);
                    }}
                    className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Retry Camera
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="arena-btn-secondary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    Upload Photo
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div
            className="absolute inset-0 flex items-center justify-center bg-[#0f0c09] p-4 pb-44"
            onClick={(e) => e.stopPropagation()}
          >
            {uploadedUrl ? (
              <img
                ref={uploadedImgRef}
                src={uploadedUrl}
                alt="Captured card"
                onLoad={() => {
                  if (uploadedImgRef.current && ocrReady) {
                    void scanSourceElement(uploadedImgRef.current, !uploadAutoCrop);
                  }
                }}
                className="max-h-full max-w-full object-contain rounded-xl border-2 border-[#f5a623] shadow-2xl"
              />
            ) : (
              <button
                type="button"
                onClick={() => nativeCamInputRef.current?.click()}
                className="px-5 py-4 rounded-2xl bg-white/10 border border-white/20 text-sm font-arena font-bold text-[#f3dc8f] flex flex-col items-center gap-2 cursor-pointer"
              >
                <Camera className="w-8 h-8" />
                Tap to Snap a Card Photo
              </button>
            )}
          </div>
        )}

        {/* Tap-to-Focus Animated Reticle */}
        {tapFocusReticle && mode === 'camera' && (
          <div
            className={`pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 w-16 h-16 rounded-lg border-2 transition-all duration-200 ${
              tapFocusReticle.status === 'locked'
                ? 'border-[#4ade80] scale-90 shadow-[0_0_16px_rgba(74,222,128,0.85)]'
                : 'border-[#f5a623] scale-110 shadow-[0_0_16px_rgba(245,166,35,0.85)]'
            }`}
            style={{ left: `${tapFocusReticle.left}px`, top: `${tapFocusReticle.top}px` }}
          />
        )}

        {/* MOVABLE & RESIZABLE GOLDEN MTG CARD BOUNDING BOX */}
        {mode === 'camera' && !cameraError && (
          <div
            className={
              guideBox
                ? 'pointer-events-none absolute inset-0 z-20'
                : 'pointer-events-none absolute inset-0 z-20 flex items-center justify-center pb-[152px] pt-[56px] px-8'
            }
          >
            <div
              ref={guideFrameRef}
              onPointerDown={(e) => handleGuidePointerDown(e, 'move')}
              onPointerMove={handleGuidePointerMove}
              onPointerUp={handleGuidePointerUp}
              onPointerCancel={handleGuidePointerUp}
              style={
                guideBox
                  ? {
                      position: 'absolute',
                      left: `${guideBox.x * 100}%`,
                      top: `${guideBox.y * 100}%`,
                      width: `${guideBox.w * 100}%`,
                      height: `${guideBox.h * 100}%`,
                    }
                  : undefined
              }
              className={`pointer-events-auto touch-none relative rounded-[18px] border-[3.5px] transition-colors duration-150 ${
                guideBox ? '' : 'aspect-[488/680] h-full max-h-[54dvh] max-w-[78vw]'
              } ${
                cropEditMode
                  ? 'cursor-grabbing border-[#ffe066] shadow-[0_0_28px_rgba(255,224,102,0.75)] bg-[#f5a623]/10'
                  : bestMatchValueHit
                    ? 'cursor-grab border-[#fde047] shadow-[0_0_32px_rgba(253,224,71,0.75)]'
                    : bestMatch && awaitingConfirm
                      ? 'cursor-grab border-[#4ade80] shadow-[0_0_24px_rgba(74,222,128,0.5)]'
                      : 'cursor-grab border-[#f5a623] shadow-[0_0_22px_rgba(245,166,35,0.32)]'
              }`}
            >
              {/* Floating Zoom-to-Box & Reset Box pills right above the golden frame */}
              {guideBox && (
                <div
                  className="absolute -top-8 left-1/2 -translate-x-1/2 flex items-center gap-1 whitespace-nowrap"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleZoomToGuideBox();
                    }}
                    title="Zoom camera cleanly onto this bounding box"
                    className="px-2.5 py-0.5 rounded-full bg-[#f5a623] hover:bg-[#ffba42] text-[10px] font-arena font-black text-[#1a1006] cursor-pointer shadow-lg flex items-center gap-1"
                  >
                    <ZoomIn className="w-3 h-3" />
                    Zoom to Box
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      resetGuideBox();
                    }}
                    title="Reset bounding box to center"
                    className="px-2.5 py-0.5 rounded-full bg-black/75 hover:bg-black/90 border border-[#f5a623]/70 text-[10px] font-arena font-bold text-[#fde68a] cursor-pointer shadow-lg"
                  >
                    Reset
                  </button>
                </div>
              )}

              {/* 4 Corner Resize Handles (works cleanly even on very small boxes!) */}
              <div
                onPointerDown={(e) => handleGuidePointerDown(e, 'nw')}
                onPointerMove={handleGuidePointerMove}
                onPointerUp={handleGuidePointerUp}
                onPointerCancel={handleGuidePointerUp}
                title="Drag corner to resize"
                className="touch-none absolute -top-2.5 -left-2.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize"
              >
                <span className="w-3.5 h-3.5 rounded-tl-[6px] border-t-[3.5px] border-l-[3.5px] border-[#ffe066] shadow" />
              </div>
              <div
                onPointerDown={(e) => handleGuidePointerDown(e, 'ne')}
                onPointerMove={handleGuidePointerMove}
                onPointerUp={handleGuidePointerUp}
                onPointerCancel={handleGuidePointerUp}
                title="Drag corner to resize"
                className="touch-none absolute -top-2.5 -right-2.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize"
              >
                <span className="w-3.5 h-3.5 rounded-tr-[6px] border-t-[3.5px] border-r-[3.5px] border-[#ffe066] shadow" />
              </div>
              <div
                onPointerDown={(e) => handleGuidePointerDown(e, 'sw')}
                onPointerMove={handleGuidePointerMove}
                onPointerUp={handleGuidePointerUp}
                onPointerCancel={handleGuidePointerUp}
                title="Drag corner to resize"
                className="touch-none absolute -bottom-2.5 -left-2.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize"
              >
                <span className="w-3.5 h-3.5 rounded-bl-[6px] border-b-[3.5px] border-l-[3.5px] border-[#ffe066] shadow" />
              </div>
              <div
                onPointerDown={(e) => handleGuidePointerDown(e, 'se')}
                onPointerMove={handleGuidePointerMove}
                onPointerUp={handleGuidePointerUp}
                onPointerCancel={handleGuidePointerUp}
                title="Drag corner to resize"
                className="touch-none absolute -bottom-2.5 -right-2.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize"
              >
                <span className="w-3.5 h-3.5 rounded-br-[6px] border-b-[3.5px] border-r-[3.5px] border-[#ffe066] shadow" />
              </div>

              {scanning && (
                <div className="pointer-events-none absolute inset-x-3 top-1/2 h-[2px] bg-[#f5a623]/90 shadow-[0_0_12px_#f5a623] animate-pulse" />
              )}
            </div>
          </div>
        )}

        {/* TOP-LEFT FLOATING PILL: CLOSE + MODE + 1-TAP LENS SWITCHER */}
        <div
          data-scanner-hud="1"
          className="absolute top-3 left-3 pt-safe z-30 flex items-center gap-2"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={attemptClose}
            aria-label="Close scanner"
            className="w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 flex items-center justify-center text-white cursor-pointer shadow-lg"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="px-3 py-1.5 rounded-full bg-black/55 backdrop-blur-md border border-white/15 flex items-center gap-1.5 text-xs font-arena font-bold text-[#f3dc8f] shadow-lg">
            <span>
              {isDeckValidateMode
                ? `Audit ${deckTotalVerified}/${deckTotalExpected}`
                : isDeckBuildMode
                  ? `Deck Scan`
                  : scanWorkflow === 'bulk'
                    ? 'Bulk Scan'
                    : 'Single Scan'}
            </span>
            {autoScan && mode === 'camera' && (
              <span className="w-2 h-2 rounded-full bg-[#4ade80] animate-pulse" title="Auto-Scan ON" />
            )}
          </div>

          {mode === 'camera' && cameraReady && orderedCameras.length > 1 && (
            <button
              type="button"
              onClick={handleCycleLens}
              title="Switch camera / webcam lens"
              className="px-2.5 py-1.5 rounded-full bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 flex items-center gap-1 text-[11px] font-semibold text-white/90 cursor-pointer shadow-lg"
            >
              <RefreshCw className="w-3 h-3 text-[#f3dc8f]" />
              <span className="hidden sm:inline">
                {getShortCameraLensLabel(orderedCameras[activeLensIndex], activeLensIndex)}
              </span>
              <span>
                {activeLensIndex + 1}/{orderedCameras.length}
              </span>
            </button>
          )}

          {mode === 'camera' && cameraReady && (
            <>
              <button
                type="button"
                onClick={handleCycleRotation}
                title="Rotate camera 90° (great for sideways/overhead webcams — shortcut: R)"
                className={`px-2.5 py-1.5 rounded-full backdrop-blur-md border flex items-center gap-1 text-[11px] font-semibold cursor-pointer shadow-lg ${
                  rotationDeg !== 0
                    ? 'bg-[#f5a623]/25 border-[#f5a623]/70 text-[#fde047]'
                    : 'bg-black/55 hover:bg-black/75 border-white/15 text-white/90'
                }`}
              >
                <RotateCw className="w-3.5 h-3.5" />
                {rotationDeg !== 0 && <span className="font-mono-num">{rotationDeg}°</span>}
              </button>

              <button
                type="button"
                onClick={handleToggleFitMode}
                title={
                  videoFitMode === 'contain'
                    ? 'Showing full webcam frame (Fit) — click to fill screen'
                    : 'Filling screen (Fill) — click to show full uncropped webcam frame'
                }
                className={`hidden sm:flex px-2.5 py-1.5 rounded-full backdrop-blur-md border items-center gap-1 text-[11px] font-semibold cursor-pointer shadow-lg ${
                  videoFitMode === 'contain'
                    ? 'bg-[#f5a623]/20 border-[#f5a623]/60 text-[#fde68a]'
                    : 'bg-black/55 hover:bg-black/75 border-white/15 text-white/90'
                }`}
              >
                <Maximize2 className="w-3 h-3" />
                <span>{videoFitMode === 'contain' ? 'Fit' : 'Fill'}</span>
              </button>
            </>
          )}
        </div>

        {/* TOP-RIGHT VERTICAL FLOATING GLASS PILL (EXACT MANABOX LAYOUT: TRAY + FLASH + SETTINGS + ZOOM) */}
        <div
          data-scanner-hud="1"
          className="absolute top-3 right-3 pt-safe z-30 flex flex-col items-center gap-1 rounded-full bg-black/55 backdrop-blur-md border border-white/15 p-1.5 shadow-xl"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Queue / Tray Button with Gold Counter Badge */}
          <button
            type="button"
            onClick={() => setActiveSheet((s) => (s === 'queue' ? 'none' : 'queue'))}
            title={isDeckValidateMode ? 'Open Audit Checklist' : 'Open Scanned Queue & Save'}
            className="relative w-10 h-10 rounded-full hover:bg-white/15 flex items-center justify-center text-white cursor-pointer"
          >
            <Inbox className="w-5 h-5" />
            {totalTrayBadge > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#f5a623] text-[#1a1006] text-[10px] font-mono-num font-black flex items-center justify-center shadow">
                {totalTrayBadge > 99 ? '99+' : totalTrayBadge}
              </span>
            )}
          </button>

          {/* Flashlight / Torch Button */}
          <button
            type="button"
            onClick={() => {
              if (torchSupported) {
                void toggleTorch();
              } else {
                setActiveSheet('settings');
              }
            }}
            title={
              torchSupported
                ? torchOn
                  ? 'Turn flashlight OFF'
                  : 'Turn flashlight ON'
                : 'Camera settings & zoom'
            }
            className={`w-10 h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
              torchOn
                ? 'bg-[#f5a623] text-[#1a1006]'
                : torchSupported
                  ? 'text-white hover:bg-white/15'
                  : 'text-white/40 hover:bg-white/10'
            }`}
          >
            <Zap className="w-5 h-5" />
          </button>

          {/* Settings Gear Button (Zoom, Focus, $$$ Alert, Index, Sleeve Mode) */}
          <button
            type="button"
            onClick={() => setActiveSheet((s) => (s === 'settings' ? 'none' : 'settings'))}
            title="Scanner settings (Zoom, Focus, $$$ Alert, Set Index)"
            className={`w-10 h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
              activeSheet === 'settings' ? 'bg-white/25 text-[#f3dc8f]' : 'text-white hover:bg-white/15'
            }`}
          >
            <Settings className="w-5 h-5" />
          </button>

          {/* Direct Live Zoom Controls (+ / 1.0x / -) — Works on ALL webcams & phones! */}
          {mode === 'camera' && cameraReady && (
            <>
              <div className="w-6 h-px bg-white/15 my-0.5" />
              <button
                type="button"
                onClick={() => handleSetViewZoom(viewZoom + 0.4)}
                disabled={viewZoom >= 6}
                title="Zoom in (+ key or scroll wheel)"
                className="w-9 h-9 rounded-full hover:bg-white/15 disabled:opacity-35 flex items-center justify-center text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (viewZoom > 1.01) handleResetViewZoom();
                  else handleSetViewZoom(2);
                }}
                title={viewZoom > 1.01 ? 'Click to reset zoom to 1.0× (0 key)' : 'Quick 2.0× zoom'}
                className={`px-1 py-0.5 rounded-full text-[10px] font-mono-num font-bold cursor-pointer ${
                  viewZoom > 1.01 ? 'text-[#fde047] bg-[#f5a623]/20' : 'text-white/80 hover:text-white'
                }`}
              >
                {viewZoom.toFixed(1)}×
              </button>
              <button
                type="button"
                onClick={() => handleSetViewZoom(viewZoom - 0.4)}
                disabled={viewZoom <= 1}
                title="Zoom out (- key or scroll wheel)"
                className="w-9 h-9 rounded-full hover:bg-white/15 disabled:opacity-35 flex items-center justify-center text-white cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
            </>
          )}
        </div>

        {/* FLOATING BOTTOM OVERLAY STACK (DETECTED CARD PILL + QUICK ACTION PILL) */}
        <div
          data-scanner-hud="1"
          className="absolute inset-x-0 bottom-3 z-30 px-3 flex flex-col items-center gap-2 pointer-events-none"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Brief Green Confirmation Toast when Accepting a Card */}
          {addedToast && (
            <div className="pointer-events-none max-w-md w-full rounded-full bg-[#1e5c2a]/95 border border-[#86efac] text-white px-4 py-1.5 text-xs font-arena font-bold text-center shadow-2xl">
              {addedToast}
            </div>
          )}
          {/* Floating $$$ High-Value Money Card Alert Banner */}
          {bestMatchValueHit && bestMatch && (
            <div className="pointer-events-auto max-w-md w-full rounded-full bg-gradient-to-r from-[#f5c842] via-[#ffe27a] to-[#f5c842] text-[#221404] px-4 py-1.5 flex items-center justify-between gap-2 shadow-2xl border border-[#fff2b2]">
              <span className="font-arena text-xs font-black tracking-wider flex items-center gap-1.5">
                <DollarSign className="w-4 h-4 text-[#145922]" />
                {bestMatchValueHit.tier === 'huge' ? 'HUGE MONEY CARD!' : 'HIGH-VALUE HIT!'}
              </span>
              <span className="font-mono-num text-sm font-black text-[#145922]">
                {formatUsd(bestMatchValueHit.price)}
              </span>
            </div>
          )}

          {/* Floating Deck Audit Verdict Badge */}
          {isDeckValidateMode && deckLastVerdict && (
            <div
              className={`pointer-events-auto max-w-md w-full rounded-full px-4 py-1.5 text-xs font-bold flex items-center justify-between gap-2 shadow-xl backdrop-blur-md border ${
                deckLastVerdict.status === 'not-in-deck'
                  ? 'bg-[#7a1b12]/90 border-[#f87171] text-white'
                  : deckLastVerdict.status === 'already-checked'
                    ? 'bg-[#6e4c14]/90 border-[#f3dc8f] text-[#fff6d6]'
                    : 'bg-[#1e5c2a]/90 border-[#86efac] text-white'
              }`}
            >
              <span className="truncate">{deckLastVerdict.message}</span>
              <span className="font-mono-num shrink-0">
                {deckTotalVerified}/{deckTotalExpected}
              </span>
            </div>
          )}

          {/* Subtle Scan Feedback Notice */}
          {scanFeedback && !bestMatch && (
            <div className="pointer-events-auto max-w-md w-full rounded-xl bg-black/75 backdrop-blur-md border border-[#f5a623]/60 px-3.5 py-2 text-xs text-[#fde68a] flex items-center justify-between gap-2">
              <span className="truncate">{scanFeedback}</span>
              <button
                type="button"
                onClick={() => setActiveSheet('lookup')}
                className="text-white font-bold underline shrink-0 cursor-pointer"
              >
                Lookup
              </button>
            </div>
          )}

          {/* DETECTED CARD GLASS PILL (EXACT MANABOX CARD BANNER) */}
          <div className="pointer-events-auto max-w-md w-full">
            {bestMatch ? (
              <div
                className={`rounded-2xl bg-[#181512]/88 backdrop-blur-md border px-3 py-2.5 flex items-center gap-3 shadow-2xl ${
                  bestMatchValueHit ? 'border-[#fde047]' : 'border-white/15'
                }`}
              >
                <img
                  src={bestMatch.imageSmall || bestMatch.imageNormal}
                  alt={bestMatch.name}
                  onClick={() => onInspectCard(bestMatch, 'details')}
                  className="w-11 h-[61px] rounded-[6px] object-cover border border-white/25 shrink-0 cursor-pointer"
                />
                <div
                  onClick={() => setActiveSheet('printings')}
                  className="flex-1 min-w-0 cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-[#f5a623]/25 border border-[#f5a623]/60 text-[#f5c842] font-mono-num text-[10px] font-bold uppercase shrink-0">
                      {bestMatch.setCode}
                    </span>
                    <span className="text-sm sm:text-[15px] font-bold text-white truncate">
                      {bestMatch.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5 text-xs flex-wrap">
                    {(() => {
                      const rm = getRarityBadgeMeta(bestMatch.rarity);
                      return (
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-arena font-extrabold uppercase tracking-wide shrink-0 ${rm.darkPill}`}
                        >
                          {rm.label}
                        </span>
                      );
                    })()}
                    <span className="font-arena font-bold text-[#7cc4fa] tracking-wider text-[11px]">
                      {selectedFoil ? 'FOIL' : 'MARKET'}
                    </span>
                    <span className="font-mono-num font-bold text-white text-sm">
                      {activePrice !== null ? formatUsd(activePrice) : '—'}
                    </span>
                    {bestReason && (
                      <span className="text-[10px] text-white/55 truncate hidden sm:inline">
                        • {bestReason}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSheet('printings')}
                  title="Switch printing or view alternates"
                  className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-white/80 cursor-pointer shrink-0"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            ) : (
              <div className="rounded-2xl bg-[#181512]/80 backdrop-blur-md border border-white/12 px-4 py-2.5 flex items-center justify-between gap-3 shadow-xl">
                <div className="flex items-center gap-2.5 min-w-0 text-xs text-white/85">
                  {scanning ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#f5a623] shrink-0" />
                  ) : (
                    <ScanLine className="w-4 h-4 text-[#f5a623] shrink-0" />
                  )}
                  <span className="truncate">
                    {scanning
                      ? 'Recognizing card…'
                      : !ocrReady && !canScanVisualOrOcr
                        ? 'Loading OCR engine…'
                        : slingerState === 'moving'
                          ? 'Hold steady…'
                          : slingerState === 'settling'
                            ? 'Focusing…'
                            : 'Drag box to move • Corners to resize • Tap to focus'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={
                    scanning ||
                    !canScanVisualOrOcr ||
                    (mode === 'camera' ? !cameraReady : !uploadedUrl)
                  }
                  onClick={() => {
                    unlockAudio();
                    if (mode === 'camera' && videoRef.current) {
                      void scanSourceElement(videoRef.current, false);
                    } else if (mode === 'upload' && uploadedImgRef.current) {
                      void scanSourceElement(uploadedImgRef.current, !uploadAutoCrop);
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-[#f5a623] hover:bg-[#ffba42] text-[#1a1006] font-arena text-xs font-black tracking-wider cursor-pointer disabled:opacity-40 shrink-0"
                >
                  SCAN
                </button>
              </div>
            )}
          </div>

          {/* BOTTOM QUICK-ACTION PILL (EXACT MANABOX "Normal | #190 | Skip/Scan | Accept +1" PILL) */}
          <div className="pointer-events-auto max-w-md w-full rounded-full bg-[#181512]/88 backdrop-blur-md border border-white/15 px-2 py-1.5 flex items-center justify-between gap-1 shadow-2xl">
            {/* Finish Toggle: Normal / Foil */}
            <button
              type="button"
              onClick={() => setSelectedFoil((f) => !f)}
              title="Toggle Normal / Foil (hotkey: F)"
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                selectedFoil
                  ? 'bg-[#f5a623]/25 text-[#fde047] border border-[#f5a623]/70'
                  : 'text-white/90 hover:bg-white/10'
              }`}
            >
              {selectedFoil ? '★ Foil' : 'Normal'}
            </button>

            {/* Set / Collector # (opens Printings Picker) */}
            <button
              type="button"
              disabled={!bestMatch}
              onClick={() => setActiveSheet('printings')}
              title="Switch printing (hotkey: P)"
              className="px-2.5 py-1.5 rounded-full text-xs font-mono-num font-semibold text-white/90 hover:bg-white/10 disabled:opacity-35 flex items-center gap-1 cursor-pointer truncate max-w-[110px]"
            >
              <span>
                {bestMatch ? `${bestMatch.setCode} #${bestMatch.collectorNumber}` : 'Set #'}
              </span>
            </button>

            {/* Quick Scan / Skip */}
            <button
              type="button"
              disabled={scanning || (mode === 'camera' && !cameraReady)}
              onClick={() => {
                unlockAudio();
                if (bestMatch) {
                  advanceToNextCard(false);
                } else if (mode === 'camera' && videoRef.current) {
                  void scanSourceElement(videoRef.current, false);
                } else if (mode === 'upload' && uploadedImgRef.current) {
                  void scanSourceElement(uploadedImgRef.current, !uploadAutoCrop);
                }
              }}
              title={bestMatch ? 'Reject / Skip card (hotkey: X or N)' : 'Scan card now (hotkey: Space)'}
              className="px-3 py-1.5 rounded-full text-xs font-semibold text-white/85 hover:bg-white/10 disabled:opacity-35 cursor-pointer flex items-center gap-1"
            >
              <span>{bestMatch ? 'Skip' : 'Scan'}</span>
              <kbd className="hidden sm:inline px-1 py-0.2 rounded bg-white/10 text-[9px] font-mono-num text-white/65">
                {bestMatch ? 'X' : 'Space'}
              </kbd>
            </button>

            {/* Primary Accept +1 / Add Action */}
            {!isDeckValidateMode ? (
              <button
                type="button"
                disabled={!bestMatch}
                onClick={() => {
                  if (!bestMatch) return;
                  unlockAudio();
                  handleCardAction(bestMatch, selectedFoil);
                }}
                title="Accept & Add card (hotkeys: Enter, Y, or Space)"
                className="px-3.5 py-1.5 rounded-full bg-[#4ade80] hover:bg-[#86efac] disabled:bg-white/15 disabled:text-white/35 text-[#092413] font-arena text-xs font-black tracking-wider flex items-center gap-1 cursor-pointer shrink-0 shadow"
              >
                <Check className="w-3.5 h-3.5" />
                <span>+{scanWorkflow === 'bulk' ? parsedBulkQty : 1}</span>
                {bestMatch && (
                  <kbd className="hidden sm:inline ml-0.5 px-1 rounded bg-black/15 text-[9px] font-mono-num font-bold text-[#092413]">
                    Enter
                  </kbd>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveSheet('queue')}
                className="px-3.5 py-1.5 rounded-full bg-[#2f6e3a] hover:bg-[#3a8447] text-white font-arena text-xs font-bold cursor-pointer shrink-0"
              >
                List
              </button>
            )}
          </div>
        </div>
      </div>

      {/* SLIM FIXED BOTTOM NAV BAR (MATCHES MANABOX BOTTOM BAR — ZERO SCROLL!) */}
      <div className="bg-[#12100d] border-t border-white/10 pb-safe px-2 py-1.5 grid grid-cols-4 gap-1 shrink-0 z-40">
        <button
          type="button"
          onClick={() => {
            setMode('camera');
            setActiveSheet('none');
          }}
          className={`flex flex-col items-center justify-center py-1 rounded-xl text-[10px] font-semibold gap-0.5 cursor-pointer transition-colors ${
            mode === 'camera' && activeSheet === 'none'
              ? 'bg-[#f5a623]/20 text-[#f5c842]'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <Camera className="w-4 h-4" />
          <span>Scan</span>
        </button>

        <button
          type="button"
          onClick={() => nativeCamInputRef.current?.click()}
          className={`flex flex-col items-center justify-center py-1 rounded-xl text-[10px] font-semibold gap-0.5 cursor-pointer transition-colors ${
            mode === 'upload' && activeSheet === 'none'
              ? 'bg-[#f5a623]/20 text-[#f5c842]'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <ImageIcon className="w-4 h-4" />
          <span>Photo</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSheet((s) => (s === 'lookup' ? 'none' : 'lookup'))}
          className={`flex flex-col items-center justify-center py-1 rounded-xl text-[10px] font-semibold gap-0.5 cursor-pointer transition-colors ${
            activeSheet === 'lookup'
              ? 'bg-[#f5a623]/20 text-[#f5c842]'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <Search className="w-4 h-4" />
          <span>Lookup</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSheet((s) => (s === 'queue' ? 'none' : 'queue'))}
          className={`relative flex flex-col items-center justify-center py-1 rounded-xl text-[10px] font-semibold gap-0.5 cursor-pointer transition-colors ${
            activeSheet === 'queue'
              ? 'bg-[#f5a623]/20 text-[#f5c842]'
              : 'text-white/70 hover:text-white'
          }`}
        >
          <div className="relative">
            <Layers className="w-4 h-4" />
            {totalTrayBadge > 0 && (
              <span className="absolute -top-1.5 -right-3 px-1 min-w-[16px] h-4 rounded-full bg-[#f5a623] text-[#1a1006] text-[9px] font-mono-num font-black flex items-center justify-center">
                {totalTrayBadge > 99 ? '99+' : totalTrayBadge}
              </span>
            )}
          </div>
          <span>{isDeckValidateMode ? 'Checklist' : 'Queue'}</span>
        </button>
      </div>

      {/* ================================================================= */}
      {/* SLIDE-UP BOTTOM SHEETS (ONLY ONE OPEN AT A TIME)                  */}
      {/* ================================================================= */}
      {activeSheet !== 'none' && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-end justify-center"
          onClick={() => setActiveSheet('none')}
        >
          <div
            className="arena-panel-gold w-full max-w-2xl max-h-[82dvh] rounded-t-2xl overflow-hidden flex flex-col text-[#2a1606] shadow-2xl pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sheet Header */}
            <div className="px-4 py-3 wood-bar flex items-center justify-between gap-2 shrink-0">
              <h3 className="font-arena text-sm font-black text-[#f3dc8f] tracking-wider uppercase">
                {activeSheet === 'queue'
                  ? isDeckValidateMode
                    ? `Audit Checklist (${deckTotalVerified}/${deckTotalExpected})`
                    : isDeckBuildMode
                      ? `Scanned Deck (${bulkTotalCards} Cards)`
                      : scanWorkflow === 'bulk'
                        ? `Scanned Bulk Queue (${bulkTotalCards} Cards)`
                        : `Recently Added (${sessionAdded.length})`
                  : activeSheet === 'settings'
                    ? 'Scanner Settings & Focus'
                    : activeSheet === 'printings'
                      ? `Select Printing${bestMatch ? ` — ${bestMatch.name}` : ''}`
                      : 'Manual Lookup & Photo Upload'}
              </h3>
              <button
                type="button"
                onClick={() => setActiveSheet('none')}
                className="p-1 text-[#f0e4c6] hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Sheet Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* ---------- SHEET 1: SETTINGS & FOCUS ---------- */}
              {activeSheet === 'settings' && (
                <div className="space-y-3.5 text-xs">
                  {/* Universal Viewfinder Zoom (works on EVERY USB webcam & phone, 1.0x - 6.0x!) */}
                  <div className="parch-inset p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-arena font-bold text-[#4a2c0c] flex items-center gap-1.5">
                        <ZoomIn className="w-4 h-4 text-[#7a5428]" />
                        Viewfinder Zoom ({viewZoom.toFixed(1)}×)
                      </span>
                      <div className="flex gap-1">
                        {[1, 1.5, 2, 3, 4].map((z) => (
                          <button
                            key={z}
                            type="button"
                            onClick={() => handleSetViewZoom(z)}
                            className={`px-2 py-0.5 rounded font-mono-num font-bold border cursor-pointer ${
                              Math.abs(viewZoom - z) < 0.15
                                ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                                : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                            }`}
                          >
                            {z}×
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      step={0.1}
                      value={viewZoom}
                      onChange={(e) => handleSetViewZoom(Number(e.target.value))}
                      className="w-full accent-[#7a5428]"
                    />
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#5a4325]">
                      <span>Scroll wheel or drag background to pan when zoomed; OCR still uses full native 1080p pixels.</span>
                      {viewZoom > 1.01 && (
                        <button
                          type="button"
                          onClick={handleResetViewZoom}
                          className="font-bold text-[#9e2a1e] hover:underline shrink-0 cursor-pointer"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Hardware Lens Zoom Slider (when supported by phone or UVC webcam) */}
                  {camCaps?.zoom && (() => {
                    const zoomBase = Math.max(1, camCaps.zoom.min);
                    const zoomDisplayMult = cameraZoom / zoomBase;
                    return (
                    <div className="parch-inset p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-arena font-bold text-[#4a2c0c] flex items-center gap-1.5">
                          <ZoomIn className="w-4 h-4 text-[#2b5276]" />
                          Hardware Lens Zoom ({zoomDisplayMult.toFixed(1)}×)
                        </span>
                        <div className="flex gap-1">
                          {[1, 1.5, 2, 2.5]
                            .map((mult) => ({
                              mult,
                              raw: zoomBase >= 10 ? Math.round(zoomBase * mult) : mult,
                            }))
                            .filter(({ raw }) => raw >= camCaps.zoom!.min && raw <= camCaps.zoom!.max)
                            .map(({ mult, raw }) => (
                              <button
                                key={mult}
                                type="button"
                                onClick={() => void handleSetCameraZoom(raw)}
                                className={`px-2 py-0.5 rounded font-mono-num font-bold border cursor-pointer ${
                                  Math.abs(zoomDisplayMult - mult) < 0.12
                                    ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                                    : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                                }`}
                              >
                                {mult}×
                              </button>
                            ))}
                        </div>
                      </div>
                      <input
                        type="range"
                        min={camCaps.zoom.min}
                        max={camCaps.zoom.max}
                        step={camCaps.zoom.step}
                        value={cameraZoom}
                        onChange={(e) => void handleSetCameraZoom(Number(e.target.value))}
                        className="w-full accent-[#2b5276]"
                      />
                    </div>
                    );
                  })()}

                  {/* Manual Focus Distance Slider */}
                  {camCaps?.supportsManualFocus && camCaps.focusDistance && (
                    <div className="parch-inset p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-arena font-bold text-[#4a2c0c] flex items-center gap-1.5">
                          <Focus className="w-4 h-4 text-[#2b5276]" />
                          Lens Focus
                        </span>
                        <div className="inline-flex rounded border border-[#8a682a] overflow-hidden">
                          <button
                            type="button"
                            onClick={() => void handleReturnToAutoFocus()}
                            className={`px-2.5 py-0.5 font-bold cursor-pointer ${
                              !manualFocusEnabled ? 'bg-[#2f6e3a] text-white' : 'bg-[#fbf3dc] text-[#4a2c0c]'
                            }`}
                          >
                            Auto
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSetManualFocus(manualFocusDist)}
                            className={`px-2.5 py-0.5 font-bold cursor-pointer ${
                              manualFocusEnabled ? 'bg-[#2b5276] text-white' : 'bg-[#fbf3dc] text-[#4a2c0c]'
                            }`}
                          >
                            Manual
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-[#5a4325]">Near</span>
                        <input
                          type="range"
                          min={camCaps.focusDistance.min}
                          max={camCaps.focusDistance.max}
                          step={camCaps.focusDistance.step}
                          value={manualFocusDist}
                          onChange={(e) => void handleSetManualFocus(Number(e.target.value))}
                          className="flex-1 accent-[#2b5276]"
                        />
                        <span className="text-[10px] text-[#5a4325]">Far</span>
                      </div>
                    </div>
                  )}

                  {/* Camera Lens Picker + Mode Toggles */}
                  <div className="parch-inset p-3 space-y-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                          Camera / Webcam ({devices.length})
                        </label>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const all = await navigator.mediaDevices?.enumerateDevices?.();
                              if (all) setDevices(all.filter((d) => d.kind === 'videoinput'));
                            } catch {
                              // ignore
                            }
                            void startCamera(selectedDeviceId || undefined);
                          }}
                          className="text-[11px] font-bold text-[#2b5276] hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Refresh
                        </button>
                      </div>
                      {devices.length > 0 ? (
                        <select
                          value={selectedDeviceId}
                          onChange={(e) => {
                            autoPickedBestLensRef.current = true;
                            setSelectedDeviceId(e.target.value);
                            try {
                              localStorage.setItem('mtg_scanner_last_camera_id', e.target.value);
                            } catch {
                              // ignore
                            }
                            void startCamera(e.target.value);
                          }}
                          className="parch-input w-full px-2.5 py-1.5 text-xs"
                        >
                          {devices.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Camera ${i + 1}`}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-[11px] text-[#7a1b12]">
                          No camera detected yet — click Refresh after allowing browser camera permission.
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          unlockAudio();
                          setAutoScan((v) => !v);
                        }}
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          autoScan
                            ? 'bg-[#2f6e3a] text-white border-[#1e4d26]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        Auto-Scan: {autoScan ? 'ON' : 'OFF'}
                      </button>

                      {!isDeckValidateMode && !isDeckBuildMode && (
                        <button
                          type="button"
                          onClick={() =>
                            setScanWorkflow((w) => (w === 'bulk' ? 'single' : 'bulk'))
                          }
                          className="py-2 px-2.5 rounded font-arena text-xs font-bold border bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] cursor-pointer"
                        >
                          Mode: {scanWorkflow === 'bulk' ? 'Bulk Queue' : 'Single Add'}
                        </button>
                      )}

                      {!isDeckValidateMode && scanWorkflow === 'bulk' && (
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudio();
                            setQuickSling((v) => !v);
                          }}
                          className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                            quickSling
                              ? 'bg-[#2f6e3a] text-white border-[#1e4d26]'
                              : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                          }`}
                        >
                          {quickSling ? 'Hands-Free: ON' : 'Tap-to-Add ✓'}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          updateCalibration({ sleeveMode: !calibration.sleeveMode })
                        }
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          calibration.sleeveMode
                            ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        Sleeved: {calibration.sleeveMode ? 'ON' : 'OFF'}
                      </button>

                      <button
                        type="button"
                        onClick={() => setMirrorPreview((v) => !v)}
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          mirrorPreview
                            ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        Mirror: {mirrorPreview ? 'ON' : 'OFF'}
                      </button>

                      <button
                        type="button"
                        onClick={handleCycleRotation}
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          rotationDeg !== 0
                            ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        Rotate: {rotationDeg}°
                      </button>

                      <button
                        type="button"
                        onClick={handleToggleFitMode}
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          videoFitMode === 'contain'
                            ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        View: {videoFitMode === 'contain' ? 'Fit Full' : 'Fill Screen'}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          updateCalibration({ autoDetectCard: !calibration.autoDetectCard })
                        }
                        className={`py-2 px-2.5 rounded font-arena text-xs font-bold border cursor-pointer ${
                          calibration.autoDetectCard
                            ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        Auto-Crop: {calibration.autoDetectCard ? 'ON' : 'OFF'}
                      </button>
                    </div>

                    {guideBox && (
                      <button
                        type="button"
                        onClick={() => resetGuideBox()}
                        className="w-full py-1.5 px-3 rounded font-arena text-xs font-bold border border-[#a9874f] bg-[#fbf3dc] hover:bg-[#f2e2ba] text-[#4a2c0c] cursor-pointer"
                      >
                        Reset Bounding Box to Center
                      </button>
                    )}

                    <div className="hidden sm:block text-[11px] text-[#5a4325] pt-1 border-t border-[#d4be8e]/60">
                      Hotkeys: <strong>Enter / Y / Space</strong> Accept +1 • <strong>Space</strong> Scan • <strong>X / N</strong> Skip • <strong>F</strong> Foil • <strong>P</strong> Printings • <strong>R</strong> Rotate • <strong>A</strong> Auto • <strong>+/−/0</strong> Zoom
                    </div>
                  </div>

                  {/* Bulk $$$ High-Value Sound Alert */}
                  {!isDeckValidateMode && scanWorkflow === 'bulk' && (
                    <div className="parch-inset p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-arena font-bold text-[#4a2c0c] flex items-center gap-1.5">
                          <DollarSign className="w-4 h-4 text-[#2f6e3a]" />
                          Bulk $$$ Money Card Alert
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudio();
                            setValueAlertEnabled((prev) => {
                              const next = !prev;
                              try {
                                localStorage.setItem('mtg_bulk_value_alert_on', next ? '1' : '0');
                              } catch {
                                // ignore
                              }
                              if (next) playHighValueJackpot('money');
                              return next;
                            });
                          }}
                          className={`px-3 py-1 rounded font-arena text-xs font-bold cursor-pointer ${
                            valueAlertEnabled
                              ? 'bg-[#c9a24a] text-[#2a1606]'
                              : 'bg-[#e6d5ad] text-[#5a4325]'
                          }`}
                        >
                          {valueAlertEnabled ? 'ON' : 'OFF'}
                        </button>
                      </div>
                      {valueAlertEnabled && (
                        <div className="flex items-center gap-2">
                          <span className="text-[#5a4325]">Loud chime at:</span>
                          <select
                            value={valueAlertThreshold}
                            onChange={(e) => {
                              const nextVal = Number(e.target.value) || 5;
                              setValueAlertThreshold(nextVal);
                              try {
                                localStorage.setItem('mtg_bulk_value_alert_usd', String(nextVal));
                              } catch {
                                // ignore
                              }
                            }}
                            className="parch-input px-2 py-1 text-xs font-mono-num font-bold"
                          >
                            <option value={2}>$2+</option>
                            <option value={5}>$5+</option>
                            <option value={10}>$10+</option>
                            <option value={20}>$20+</option>
                            <option value={50}>$50+</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => playHighValueJackpot('huge')}
                            className="arena-btn-primary px-3 py-1 text-xs cursor-pointer"
                          >
                            Test Sound
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Lock Set & Instant Visual Set Indexer */}
                  <div className="parch-inset p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-arena font-bold text-[#4a2c0c] flex items-center gap-1.5">
                        <Database className="w-4 h-4 text-[#2b5276]" />
                        Visual Set Index ({mossStats.totalCards} cached)
                      </span>
                      {mossStats.totalCards > 0 && !indexingState && (
                        <button
                          type="button"
                          onClick={async () => {
                            await clearMossHashDb();
                            await refreshMossStats();
                          }}
                          className="text-[11px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={indexSetInput}
                        onChange={(e) => {
                          setIndexSetInput(e.target.value.toUpperCase().slice(0, 6));
                          setIndexError(null);
                        }}
                        placeholder="Set code (e.g. BLB, FDN, MH3)"
                        className="parch-input flex-1 px-2.5 py-1.5 text-xs font-mono-num font-bold uppercase"
                      />
                      <button
                        type="button"
                        disabled={Boolean(indexingState)}
                        onClick={() => void handleIndexSetIntoMossDb()}
                        className="arena-btn-primary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-45"
                      >
                        {indexingState
                          ? `${indexingState.done}/${indexingState.total || '…'}`
                          : 'Index Set'}
                      </button>
                    </div>
                    {indexError && <div className="text-[#9e2a1e] font-semibold">{indexError}</div>}

                    <div className="flex items-center gap-2 pt-1 border-t border-[#d4be8e]/60">
                      <span className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                        Lock Set:
                      </span>
                      <input
                        type="text"
                        value={preferredSet}
                        onChange={(e) => setPreferredSet(e.target.value.toUpperCase().slice(0, 6))}
                        placeholder="Optional (e.g. BLB)"
                        className="parch-input w-32 px-2 py-1 text-xs font-mono-num font-bold uppercase"
                      />
                      {preferredSet && (
                        <button
                          type="button"
                          onClick={() => setPreferredSet('')}
                          className="text-[11px] font-bold text-[#9e2a1e] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ---------- SHEET 2: PRINTINGS / CANDIDATES ---------- */}
              {activeSheet === 'printings' && (
                <div className="space-y-3">
                  {bestMatch && (
                    <div className="flex flex-wrap items-center gap-2">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleLoadLandPrintingsBySet();
                        }}
                        className="flex-1 flex gap-1.5"
                      >
                        <input
                          type="text"
                          value={landFilter}
                          onChange={(e) => setLandFilter(e.target.value)}
                          placeholder="Filter by set (BLB), #, artist, or year + Enter"
                          className="parch-input flex-1 px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={scanning}
                          className="arena-btn-primary px-3 py-1.5 text-xs cursor-pointer"
                        >
                          Search
                        </button>
                      </form>
                      <button
                        type="button"
                        onClick={() => onInspectCard(bestMatch, 'details')}
                        className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Stats
                      </button>
                    </div>
                  )}

                  {visibleLandCandidates.length === 0 ? (
                    <div className="parch-inset p-6 text-center text-xs text-[#5a4325]">
                      No alternate printings loaded yet. Type a set code, artist name, or year above and tap Search.
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
                      {visibleLandCandidates.map(({ card: cand, reason, artScore }) => {
                        const isSel = bestMatch?.id === cand.id;
                        return (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => {
                              setBestMatch(cand);
                              setBestReason(
                                artScore !== undefined ? `Match ${artScore}%` : reason
                              );
                              setActiveSheet('none');
                            }}
                            className={`rounded-lg overflow-hidden border-2 text-left cursor-pointer transition-transform ${
                              isSel
                                ? 'border-[#2f6e3a] ring-2 ring-[#2f6e3a]/50'
                                : 'border-[#8a682a] hover:border-[#2a1606]'
                            }`}
                          >
                            <div className="aspect-[488/680] bg-[#140c06]">
                              {cand.imageSmall || cand.imageNormal ? (
                                <img
                                  src={cand.imageSmall || cand.imageNormal}
                                  alt={cand.name}
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                              ) : null}
                            </div>
                            <div className="p-1.5 bg-[#fbf3dc] text-[10px] leading-tight">
                              <div className="font-mono-num font-bold text-[#2a1606] truncate">
                                {cand.setCode} #{cand.collectorNumber}
                              </div>
                              <div className="flex items-center justify-between gap-1 mt-0.5">
                                <span className="text-[#2f6e3a] font-mono-num font-bold">
                                  {cand.priceUsd ? formatUsd(cand.priceUsd) : '—'}
                                </span>
                                {(() => {
                                  const rm = getRarityBadgeMeta(cand.rarity);
                                  return (
                                    <span
                                      title={rm.label}
                                      className={`px-1 rounded border text-[9px] font-arena font-extrabold uppercase ${rm.lightPill}`}
                                    >
                                      {rm.short}
                                    </span>
                                  );
                                })()}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ---------- SHEET 3: MANUAL LOOKUP & PHOTO UPLOAD ---------- */}
              {activeSheet === 'lookup' && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => nativeCamInputRef.current?.click()}
                      className="arena-btn-primary py-2.5 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      Snap With Phone Cam
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="arena-btn-secondary py-2.5 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      Upload Card Photo
                    </button>
                  </div>

                  {/* 2-Line Bottom-of-Card Code Lookup */}
                  <form
                    onSubmit={async (e) => {
                      await handleBottomTwoLineLookup(e);
                      setActiveSheet('none');
                    }}
                    className="parch-inset p-3 space-y-2"
                  >
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                      Exact Printing — 2 Bottom-Left Lines
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={bottomLine1}
                        onChange={(e) => {
                          setBottomLine1(e.target.value);
                          setBottomLookupError(null);
                        }}
                        placeholder="Line 1: 0278 or M 0255"
                        className="parch-input px-2.5 py-1.5 text-xs font-mono-num font-bold uppercase"
                      />
                      <input
                        type="text"
                        value={bottomLine2}
                        onChange={(e) => {
                          setBottomLine2(e.target.value.toUpperCase());
                          setBottomLookupError(null);
                        }}
                        placeholder="Line 2: BLB"
                        className="parch-input px-2.5 py-1.5 text-xs font-mono-num font-bold uppercase"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={scanning}
                      className="arena-btn-primary w-full py-2 text-xs cursor-pointer"
                    >
                      Find Exact Printing
                    </button>
                    {bottomLookupError && (
                      <div className="text-xs font-semibold text-[#9e2a1e]">{bottomLookupError}</div>
                    )}
                  </form>

                  {/* Card Name / Artist / Year Search */}
                  <form
                    onSubmit={async (e) => {
                      await handleManualSearch(e);
                      setActiveSheet('none');
                    }}
                    className="parch-inset p-3 space-y-2"
                  >
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                      Search by Name, Artist, or Year
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={manualCorrection}
                        onChange={(e) => setManualCorrection(e.target.value)}
                        placeholder='e.g. Sol Ring artist:"Mark Tedin" or Forest year:2001'
                        className="parch-input flex-1 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={scanning}
                        className="arena-btn-secondary px-3.5 py-1.5 text-xs cursor-pointer"
                      >
                        Lookup
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* ---------- SHEET 4: QUEUE / DECK BUILDER / AUDIT CHECKLIST ---------- */}
              {activeSheet === 'queue' && (
                <div className="space-y-3">
                  {isDeckValidateMode ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex gap-1.5">
                          {(['remaining', 'verified', 'unexpected'] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setDeckAuditTab(t)}
                              className={`px-2.5 py-1 rounded font-arena text-[11px] font-bold capitalize cursor-pointer ${
                                deckAuditTab === t
                                  ? 'bg-[#2a1606] text-[#f3dc8f]'
                                  : 'bg-[#fbf3dc] text-[#4a2c0c] border border-[#a9874f]'
                              }`}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setDeckSoundEnabled((v) => !v)}
                          className="text-xs font-bold text-[#4a2c0c] flex items-center gap-1 cursor-pointer"
                        >
                          {deckSoundEnabled ? (
                            <Volume2 className="w-4 h-4" />
                          ) : (
                            <VolumeX className="w-4 h-4" />
                          )}
                          Sound
                        </button>
                      </div>

                      <input
                        type="text"
                        value={deckAuditFilter}
                        onChange={(e) => setDeckAuditFilter(e.target.value)}
                        placeholder="Filter checklist cards..."
                        className="parch-input w-full px-3 py-1.5 text-xs"
                      />

                      <div className="space-y-1.5">
                        {deckAuditTab === 'unexpected'
                          ? deckUnexpected.map((u) => (
                              <div
                                key={u.card.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#f8d7d0] border border-[#9e2a1e]/60 text-xs"
                              >
                                <span className="font-semibold truncate">
                                  ×{u.count} {u.card.name} ({u.card.setCode})
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeckUnexpected((prev) =>
                                      prev.filter((x) => x.card.id !== u.card.id)
                                    )
                                  }
                                  className="text-[#7a1b12] font-bold cursor-pointer"
                                >
                                  Dismiss
                                </button>
                              </div>
                            ))
                          : deckMainEntries
                              .filter((e) => {
                                const checked = deckCheckedMap[e.card.id] || 0;
                                if (deckAuditTab === 'remaining' && checked >= e.quantity) return false;
                                if (deckAuditTab === 'verified' && checked <= 0) return false;
                                if (
                                  deckAuditFilter.trim() &&
                                  !e.card.name
                                    .toLowerCase()
                                    .includes(deckAuditFilter.trim().toLowerCase())
                                ) {
                                  return false;
                                }
                                return true;
                              })
                              .slice(0, 80)
                              .map((e) => {
                                const checked = deckCheckedMap[e.card.id] || 0;
                                return (
                                  <div
                                    key={e.card.id}
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#fbf3dc] border border-[#a9874f]/60 text-xs"
                                  >
                                    <span className="truncate font-medium">
                                      {checked}/{e.quantity} {e.card.name}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDeckCheckedMap((prev) => ({
                                          ...prev,
                                          [e.card.id]:
                                            checked >= e.quantity ? 0 : e.quantity,
                                        }))
                                      }
                                      className="px-2 py-0.5 rounded bg-[#2f6e3a] text-white text-[10px] font-bold cursor-pointer shrink-0"
                                    >
                                      {checked >= e.quantity ? 'Undo' : 'Check ✓'}
                                    </button>
                                  </div>
                                );
                              })}
                      </div>
                    </div>
                  ) : scanWorkflow === 'bulk' ? (
                    <div className="space-y-3">
                      {isDeckBuildMode && (
                        <div className="parch-inset p-3 space-y-2 text-xs">
                          <input
                            type="text"
                            value={deckBuildName}
                            onChange={(e) => {
                              setDeckBuildName(e.target.value);
                              setDeckBuildNameEdited(true);
                            }}
                            placeholder="Physical Deck Name"
                            className="parch-input w-full px-2.5 py-1.5 text-sm font-bold"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                              Collection:
                            </span>
                            {(['add-all', 'ensure', 'none'] as const).map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setDeckBuildSync(m)}
                                className={`px-2 py-1 rounded text-[11px] font-bold border cursor-pointer ${
                                  deckBuildSync === m
                                    ? 'bg-[#2f6e3a] text-white border-[#1e4d26]'
                                    : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                                }`}
                              >
                                {m === 'add-all'
                                  ? 'Add All'
                                  : m === 'ensure'
                                    ? 'Ensure Owned'
                                    : 'Deck Only'}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Market Total + Optional Bulk Paid Cost Splitter */}
                      <div className="parch-inset p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                            Queued Cards
                          </div>
                          <div className="font-mono-num text-base font-bold text-[#2a1606]">
                            {bulkTotalCards} cards •{' '}
                            <span className="text-[#2f6e3a]">{formatUsd(bulkMarketTotal)}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[#5a4325] font-semibold">Total Paid $:</span>
                          <input
                            type="text"
                            value={bulkTotalPriceInput}
                            onChange={(e) => setBulkTotalPriceInput(e.target.value)}
                            placeholder="0.00"
                            className="parch-input w-24 px-2 py-1 text-xs font-mono-num"
                          />
                        </div>
                      </div>

                      {bulkError && (
                        <div className="rounded bg-[#f8d7d0] border border-[#9e2a1e] px-3 py-2 text-xs font-semibold text-[#7a1b12]">
                          {bulkError}
                        </div>
                      )}
                      {bulkSuccessBanner && (
                        <div className="rounded bg-[#e5f3e2] border border-[#2f6e3a] px-3 py-2 text-xs font-semibold text-[#1e4d26]">
                          {bulkSuccessBanner}
                        </div>
                      )}

                      {bulkQueue.length === 0 ? (
                        <div className="parch-inset p-6 text-center text-xs text-[#5a4325]">
                          No cards queued yet. Close this drawer and tap <strong>+1</strong> on scanned cards!
                        </div>
                      ) : (
                        <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                          {bulkQueue.map((it) => (
                            <div
                              key={it.key}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#fbf3dc] border border-[#a9874f]/60 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {isDeckBuildMode && canBeCommander(it.card) && (
                                  <button
                                    type="button"
                                    onClick={() => toggleBulkItemCommander(it.key)}
                                    title="Toggle Commander"
                                    className={`p-1 rounded cursor-pointer ${
                                      it.isCommander
                                        ? 'bg-[#c9a24a] text-[#2a1606]'
                                        : 'text-[#8a682a] hover:bg-[#ead9b1]'
                                    }`}
                                  >
                                    <Crown className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <span className="font-semibold truncate">
                                  {it.card.name}
                                  {it.isFoil ? ' ★' : ''}
                                </span>
                                {(() => {
                                  const rm = getRarityBadgeMeta(it.card.rarity);
                                  return (
                                    <span
                                      className={`px-1.5 py-0.5 rounded border text-[9px] font-arena font-extrabold uppercase shrink-0 ${rm.lightPill}`}
                                    >
                                      {rm.label}
                                    </span>
                                  );
                                })()}
                                <span className="text-[10px] font-mono-num text-[#5a4325] shrink-0">
                                  {it.card.setCode}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => adjustBulkItemQty(it.key, -1)}
                                  className="w-6 h-6 rounded bg-[#e8d5a7] flex items-center justify-center cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="w-6 text-center font-mono-num font-bold">
                                  {it.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => adjustBulkItemQty(it.key, 1)}
                                  className="w-6 h-6 rounded bg-[#e8d5a7] flex items-center justify-center cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {bulkQueue.length > 0 && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setBulkQueue([])}
                            className="arena-btn-secondary px-3 py-2.5 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Clear
                          </button>
                          <button
                            type="button"
                            disabled={bulkSubmitting}
                            onClick={() =>
                              void (isDeckBuildMode
                                ? handleFinishDeckBuildCommit()
                                : handleFinishBulkCommit())
                            }
                            className="flex-1 arena-btn-primary py-2.5 px-4 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {bulkSubmitting ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Check className="w-4 h-4" />
                            )}
                            {isDeckBuildMode
                              ? `Save Physical Deck (${bulkTotalCards})`
                              : `Add All ${bulkTotalCards} to Collection`}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {sessionAdded.length === 0 ? (
                        <div className="parch-inset p-6 text-center text-xs text-[#5a4325]">
                          No cards added yet in this session.
                        </div>
                      ) : (
                        sessionAdded.map((s, idx) => (
                          <div
                            key={`${s.card.id}-${idx}`}
                            className="flex items-center justify-between px-3 py-2 rounded bg-[#fbf3dc] border border-[#a9874f]/60 text-xs"
                          >
                            <span className="font-semibold truncate">
                              {s.card.name}
                              {s.isFoil ? ' ★ Foil' : ''} ({s.card.setCode})
                            </span>
                            <span className="text-[11px] font-mono-num text-[#5a4325]">
                              {s.time}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unsaved Bulk Queue Close Confirmation */}
      {confirmCloseOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setConfirmCloseOpen(false)}
        >
          <div
            className="arena-panel-gold max-w-sm w-full p-5 space-y-3 text-[#2a1606]"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-arena text-base font-black">Unsaved Scanned Cards</h3>
            <p className="text-xs text-[#5a4325]">
              You have <strong>{bulkTotalCards} card(s)</strong> in your queue that haven&apos;t been saved yet.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setConfirmCloseOpen(false);
                  setActiveSheet('queue');
                }}
                className="arena-btn-primary px-3.5 py-2 text-xs cursor-pointer"
              >
                Review &amp; Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmCloseOpen(false);
                  stopCamera();
                  onClose();
                }}
                className="px-3.5 py-2 rounded bg-[#9e2a1e] text-white font-arena text-xs font-bold cursor-pointer"
              >
                Discard &amp; Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

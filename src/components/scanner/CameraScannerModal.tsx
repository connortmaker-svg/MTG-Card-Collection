import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Camera,
  Upload,
  Loader2,
  Sparkles,
  Plus,
  Minus,
  Check,
  Eye,
  FlipHorizontal2,
  Play,
  Square,
  AlertCircle,
  ScanLine,
  Search,
  Layers,
  Lock,
  Unlock,
  Trash2,
  Image as ImageIcon,
  DollarSign,
  Database,
  Sliders,
  Target,
  ChevronDown,
  Flashlight,
  Shield,
  Crop,
  ClipboardCheck,
  Volume2,
  VolumeX,
  Zap,
  Crown,
  Focus,
  RefreshCw,
  ZoomIn,
} from 'lucide-react';
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';
import { api } from '../../api';
import type { CardData, CollectionEntry, CommanderDeck, DeckCardEntry } from '../../types';
import {
  allowsMultipleCopies,
  canBeCommander,
  formatUsd,
  getOwnershipSummary,
  getPrimaryCardType,
  isBasicLand,
} from '../../utils/mtg';
import {
  analyzeCameraFrame,
  captureCardCropBase64,
  compareCardSignatures,
  computeMotionThumbDiff,
  computeTitleSimilarity,
  DEFAULT_CALIBRATION,
  detectCardBounds,
  extractCardVisualSignature,
  loadCameraCalibration,
  loadReferenceCardSignature,
  preprocessOcrStrip,
  sampleCardColorProfile,
  sampleCardMotionThumb,
  saveCameraCalibration,
  scaleCardBox,
  scoreCardFrameColorDelta,
  smoothCardBox,
  type CameraCalibration,
  type CameraDiagnostics,
  type CardColorProfile,
  type CardMotionThumb,
  type CardVisualSignature,
  type DetectedCardBox,
  type NormalizedCropBox,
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
  const auditLabel = validateDeck ? validateDeck.name : 'Collection';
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

  // Per-camera Calibration Check & live diagnostics state
  const [calibOpen, setCalibOpen] = useState(false);
  const [cropEditMode, setCropEditMode] = useState(false);
  const [videoDrawRect, setVideoDrawRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const videoStageRef = useRef<HTMLDivElement>(null);
  const cropDragRef = useRef<{
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se';
    startX: number;
    startY: number;
    startBox: NormalizedCropBox;
  } | null>(null);

  // Known-card Ground-Truth Verification state ("tell it what card is underneath")
  const [verifyQuery, setVerifyQuery] = useState('');
  const [verifySearching, setVerifySearching] = useState(false);
  const [verifyCandidates, setVerifyCandidates] = useState<CardData[]>([]);
  const [verifyTarget, setVerifyTarget] = useState<CardData | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);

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

  const [manualLookupOpen, setManualLookupOpen] = useState(false);
  const [cameraToolsOpen, setCameraToolsOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const detectedCardRef = useRef<HTMLDivElement>(null);
  const [calibration, setCalibration] = useState<CameraCalibration>(() =>
    loadCameraCalibration('default')
  );
  const [liveDiag, setLiveDiag] = useState<CameraDiagnostics | null>(null);
  const [liveBox, setLiveBox] = useState<DetectedCardBox | null>(null);
  const liveBoxRef = useRef<DetectedCardBox | null>(null);
  const [uploadAutoCrop, setUploadAutoCrop] = useState(true);
  const [liveColorProfile, setLiveColorProfile] = useState<CardColorProfile | null>(null);
  const [calibPreviews, setCalibPreviews] = useState<{
    cardUrl: string;
    titleUrl: string;
    footerUrl: string;
  } | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [calibReport, setCalibReport] = useState<{
    ok: boolean;
    summary: string;
    detail?: string;
  } | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [mirrorPreview, setMirrorPreview] = useState(false);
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
  const nativeCamInputRef = useRef<HTMLInputElement | null>(null);

  // OCR engine & Card Slinger motion-gated auto-scan state
  const workerRef = useRef<TesseractWorker | null>(null);
  const [ocrReady, setOcrReady] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('Initializing local OCR engine...');
  const [scanning, setScanning] = useState(false);
  const [artMatching, setArtMatching] = useState(false);
  const [autoScan, setAutoScan] = useState(false);
  const [quickSling, setQuickSling] = useState(false);
  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  const awaitingConfirmRef = useRef(false);
  const lastAutoQueuedRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });
  const [indexDrawerOpen, setIndexDrawerOpen] = useState(false);
  const bulkQueueSectionRef = useRef<HTMLDivElement>(null);
  const [slingerState, setSlingerState] = useState<
    'idle' | 'empty' | 'moving' | 'settling' | 'scanning' | 'awaiting-confirm' | 'waiting-next' | 'unclear'
  >('idle');
  // Adaptive stack-height zoom factor (1.00 = bottom of tray; grows smoothly to ~1.45x as sleeved cards pile up!)
  const [stackScale, setStackScale] = useState(1.0);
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
  const [lastDetectedSet, setLastDetectedSet] = useState<string>('');

  // Recognition results
  const [bestMatch, setBestMatch] = useState<CardData | null>(null);
  const [bestReason, setBestReason] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<CandidateMatch[]>([]);
  const [isLandMode, setIsLandMode] = useState(false);
  const [hasMultiPrints, setHasMultiPrints] = useState(false);
  const [landFilter, setLandFilter] = useState('');
  const [landFullArtOnly, setLandFullArtOnly] = useState(false);
  const [detectedSignals, setDetectedSignals] = useState<{
    setCode: string | null;
    collectorNumber: string | null;
    year: string | null;
    artist: string | null;
  } | null>(null);
  const [ocrDebug, setOcrDebug] = useState<{ title: string; bottom: string }>({ title: '', bottom: '' });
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
  const [scanPaidError, setScanPaidError] = useState<string | null>(null);
  const [sessionAdded, setSessionAdded] = useState<
    { card: CardData; isFoil: boolean; paidUsd: number | null; time: string }[]
  >([]);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);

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
  const [deckBuildDuplicateNotice, setDeckBuildDuplicateNotice] = useState<{
    card: CardData;
    isFoil: boolean;
    source: 'queue' | 'deck';
  } | null>(null);

  const existingTargetDeckCount = useMemo(
    () =>
      buildPhysicalDeckTarget
        ? buildPhysicalDeckTarget.cards.reduce(
            (sum, e) => (e.isMaybeboard ? sum : sum + e.quantity),
            0
          )
        : 0,
    [buildPhysicalDeckTarget]
  );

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
    if (bestMatch && typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.setTimeout(() => {
        detectedCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    }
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
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopCamera();
      setCameraError(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError(
            'Live browser camera requires HTTPS or localhost. Tap "Use Phone Camera" below to snap cards with your phone’s native camera!'
          );
          return;
        }
        const stream = await openMobileFriendlyCameraStream(deviceId);
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraReady(true);
        }

        const all = await navigator.mediaDevices.enumerateDevices();
        const cams = all.filter((d) => d.kind === 'videoinput');
        setDevices(cams);
        const activeTrack = stream.getVideoTracks()[0];
        const activeId = deviceId || activeTrack?.getSettings?.().deviceId || cams[0]?.deviceId || 'default';
        const activeDev = cams.find((c) => c.deviceId === activeId);

        // Read hardware capabilities (AF modes, focusDistance, zoom, torch)
        const caps = readCameraCapabilities(activeTrack);

        // Multi-lens Android fix (e.g. Samsung Galaxy A15 50MP Main vs 5MP fixed-focus Ultrawide):
        // If browser auto-picked a fixed-focus ultrawide or non-AF lens while a better rear lens exists, switch once!
        if (!deviceId && !autoPickedBestLensRef.current && cams.length > 1) {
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

        if (!deviceId && cams.length > 0) {
          setSelectedDeviceId(activeId);
        }
        const loadedCalib = loadCameraCalibration(activeId);
        setCalibration(loadedCalib);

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
        setCameraError(
          err instanceof Error
            ? `Could not access live camera: ${err.message}. Use your phone's native camera button below or check browser permissions.`
            : 'Could not access live camera.'
        );
      }
    },
    [stopCamera, applyTorchToStream]
  );

  const handleSetCameraZoom = useCallback(
    async (nextZoom: number) => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track || !camCaps?.zoom) return;
      const clamped = Math.max(
        camCaps.zoom.min,
        Math.min(camCaps.zoom.max, Math.round(nextZoom * 10) / 10)
      );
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
      if (cropEditMode || !cameraReady || !videoStageRef.current) return;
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
      void startCamera(next.deviceId);
    }
  }, [orderedCameras, activeLensIndex, startCamera]);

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

  // Rank candidate printings using Moss Machine RGB-256 DCT pHash + 4-region Art/Frame/Set-Symbol matching
  const rankCandidatesByArt = useCallback(
    async (
      cands: CandidateMatch[],
      scanSig: CardVisualSignature | null,
      keepTopExact: boolean,
      mossProbes?: MossRgbHash[]
    ): Promise<CandidateMatch[]> => {
      const probes = mossProbes && mossProbes.length > 0 ? mossProbes : lastMossProbesRef.current;
      if ((!scanSig && probes.length === 0) || cands.length <= 1) return cands;
      setArtMatching(true);
      try {
        // Cap visual ranking to top 12 printings & race against a 2.5s budget so scans NEVER stall >10s on mobile!
        const head = cands.slice(0, 12);
        const tail = cands.slice(12);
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
            const frameDelta = scoreCardFrameColorDelta(scanSig?.colorProfile, item.card);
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

  // Track exact rendered video rectangle inside `videoStageRef` (object-contain) for pixel-accurate Touch Custom Crop
  const recomputeVideoDrawRect = useCallback(() => {
    const stage = videoStageRef.current;
    const video = videoRef.current;
    if (!stage || !video || !video.videoWidth || !video.videoHeight) return;
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    if (!stageW || !stageH) return;
    const scale = Math.min(stageW / video.videoWidth, stageH / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    const left = (stageW - width) / 2;
    const top = (stageH - height) / 2;
    setVideoDrawRect({ left, top, width, height });
  }, []);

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

  const startCustomCrop = useCallback(() => {
    resetStackScale();
    recomputeVideoDrawRect();
    if (!calibration.customCardBox) {
      const video = videoRef.current;
      let initial: NormalizedCropBox = { x: 0.22, y: 0.08, w: 0.56, h: 0.84 };
      if (video && video.videoWidth && video.videoHeight) {
        const box = detectCardBounds(video, false, calibration);
        initial = {
          x: Math.max(0.02, Math.min(0.84, box.cardX / video.videoWidth)),
          y: Math.max(0.02, Math.min(0.80, box.cardY / video.videoHeight)),
          w: Math.max(0.16, Math.min(0.96, box.cardW / video.videoWidth)),
          h: Math.max(0.20, Math.min(0.96, box.cardH / video.videoHeight)),
        };
      }
      updateCalibration({ customCardBox: initial });
    }
    setCropEditMode(true);
    setCalibOpen(true);
  }, [calibration, recomputeVideoDrawRect, resetStackScale, updateCalibration]);

  const clearCustomCrop = useCallback(() => {
    resetStackScale();
    updateCalibration({ customCardBox: null });
    setCropEditMode(false);
  }, [resetStackScale, updateCalibration]);

  const handleCropPointerDown = useCallback(
    (e: React.PointerEvent, dragMode: 'move' | 'nw' | 'ne' | 'sw' | 'se') => {
      if (!calibration.customCardBox || !videoDrawRect) return;
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      cropDragRef.current = {
        mode: dragMode,
        startX: e.clientX,
        startY: e.clientY,
        startBox: { ...calibration.customCardBox },
      };
    },
    [calibration.customCardBox, videoDrawRect]
  );

  const handleCropPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const drag = cropDragRef.current;
      if (!drag || !videoDrawRect || videoDrawRect.width <= 0 || videoDrawRect.height <= 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rawDx = (e.clientX - drag.startX) / videoDrawRect.width;
      const dx = mirrorPreview ? -rawDx : rawDx;
      const dy = (e.clientY - drag.startY) / videoDrawRect.height;
      const b = drag.startBox;
      const minW = 0.14;
      const minH = 0.18;
      let { x, y, w, h } = b;

      if (drag.mode === 'move') {
        x = Math.max(0, Math.min(1 - w, b.x + dx));
        y = Math.max(0, Math.min(1 - h, b.y + dy));
      } else {
        const isWest = drag.mode === 'nw' || drag.mode === 'sw';
        const isNorth = drag.mode === 'nw' || drag.mode === 'ne';
        if (isWest) {
          const nextX = Math.max(0, Math.min(b.x + b.w - minW, b.x + dx));
          w = b.w + (b.x - nextX);
          x = nextX;
        } else {
          w = Math.max(minW, Math.min(1 - b.x, b.w + dx));
        }
        if (isNorth) {
          const nextY = Math.max(0, Math.min(b.y + b.h - minH, b.y + dy));
          h = b.h + (b.y - nextY);
          y = nextY;
        } else {
          h = Math.max(minH, Math.min(1 - b.y, b.h + dy));
        }
      }

      setCalibration((prev) => ({
        ...prev,
        customCardBox: {
          x: Math.round(x * 1000) / 1000,
          y: Math.round(y * 1000) / 1000,
          w: Math.round(w * 1000) / 1000,
          h: Math.round(h * 1000) / 1000,
        },
      }));
    },
    [videoDrawRect, mirrorPreview]
  );

  const handleCropPointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (!cropDragRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      cropDragRef.current = null;
      setCalibration((prev) => {
        saveCameraCalibration(selectedDeviceId || 'default', prev);
        return prev;
      });
    },
    [selectedDeviceId]
  );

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

  // Known-card search for Ground-Truth Calibration Check ("tell it what card is underneath")
  const handleSearchVerifyCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = verifyQuery.trim();
    if (!raw) return;
    setVerifySearching(true);
    setVerifyCandidates([]);
    try {
      // Support both "AKH 267" / "267/269 AKH" exact code AND card names like "Forest" or "Sol Ring"
      const codeMatch =
        raw.match(/^([A-Za-z0-9]{2,5})\s+#?(\d+[A-Za-z]?)$/) ||
        raw.match(/^#?(\d+[A-Za-z]?)(?:\/\d+)?\s+([A-Za-z0-9]{2,5})$/);
      if (codeMatch) {
        const isSetFirst = /^[A-Za-z]/.test(codeMatch[1]);
        const setCode = (isSetFirst ? codeMatch[1] : codeMatch[2]).toUpperCase();
        const cn = (isSetFirst ? codeMatch[2] : codeMatch[1]).replace(/^0+(\d)/, '$1');
        const res = await api.recognizeCard({
          titleText: '',
          bottomText: `${cn} ${setCode}`,
          preferredSet: setCode,
        });
        if (res.bestMatch) {
          setVerifyTarget(res.bestMatch);
          setVerifyCandidates([res.bestMatch]);
          return;
        }
      }
      const res = await api.searchCards({ q: raw, unique: 'prints', order: 'released' });
      const list = (res.data || []).slice(0, 12);
      setVerifyCandidates(list);
      if (list.length === 1) {
        setVerifyTarget(list[0]);
      }
    } catch {
      setVerifyCandidates([]);
    } finally {
      setVerifySearching(false);
    }
  };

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

      const raw = detectCardBounds(video, false, calibRef.current);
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

  const lockCurrentAutoCrop = useCallback(() => {
    const lb = liveBoxRef.current || liveBox;
    if (!lb || !lb.srcW || !lb.srcH) return;
    const norm: NormalizedCropBox = {
      x: Math.max(0, Math.min(0.88, lb.cardX / lb.srcW)),
      y: Math.max(0, Math.min(0.85, lb.cardY / lb.srcH)),
      w: Math.max(0.12, Math.min(1, lb.cardW / lb.srcW)),
      h: Math.max(0.15, Math.min(1, lb.cardH / lb.srcH)),
    };
    updateCalibration({ customCardBox: norm });
    recomputeVideoDrawRect();
  }, [liveBox, updateCalibration, recomputeVideoDrawRect]);

  // Live Calibration Check loop: updates focus/exposure/glare diagnostics + live crop previews every 600ms
  useEffect(() => {
    if (!open || mode !== 'camera' || !cameraReady || !calibOpen) return;
    const tick = () => {
      const video = videoRef.current;
      if (!video || !video.videoWidth || !video.videoHeight || isBusyRef.current) return;
      const box = detectCardBounds(video, false, calibration);
      setLiveBox(box);
      const diag = analyzeCameraFrame(video, box);
      setLiveDiag(diag);
      setLiveColorProfile(sampleCardColorProfile(video, box.cardX, box.cardY, box.cardW, box.cardH));

      const cardUrl = captureCardCropBase64(video, box.cardX, box.cardY, box.cardW, box.cardH, 220) || '';
      const titleCanvas = preprocessOcrStrip(
        video,
        box.cardX + box.cardW * 0.04,
        box.cardY + box.cardH * 0.025,
        box.cardW * 0.80,
        box.cardH * 0.095,
        'soft',
        2.2,
        { sleeveMode: Boolean(calibration.sleeveMode) }
      );
      const footerCanvas = preprocessOcrStrip(
        video,
        box.cardX + box.cardW * 0.04,
        box.cardY + box.cardH * calibration.footerTopPct,
        box.cardW * 0.52,
        box.cardH * calibration.footerHeightPct,
        'soft-inv',
        3.0,
        {
          contrast: calibration.footerContrast,
          blackCut: calibration.footerBlackCut,
          sleeveMode: Boolean(calibration.sleeveMode),
        }
      );
      setCalibPreviews({
        cardUrl,
        titleUrl: titleCanvas.toDataURL('image/png'),
        footerUrl: footerCanvas.toDataURL('image/png'),
      });
    };
    tick();
    const id = window.setInterval(tick, 650);
    return () => window.clearInterval(id);
  }, [open, mode, cameraReady, calibOpen, calibration]);

  // Helper: read title + bottom footer cleanly (sequentially on worker, using live-proven soft-inv stretch!)
  const runSequentialOcrWithCalib = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement,
      box: DetectedCardBox,
      calib: CameraCalibration
    ): Promise<{ titleText: string; bottomText: string }> => {
      const worker = workerRef.current;
      if (!worker) return { titleText: '', bottomText: '' };

      // 1. Title strip (fast 2.0x upscale cuts mobile Tesseract CPU nearly in half while staying sharp!)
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
      const titleText = (titleRes.data?.text || '').trim();
      const titleLetterCount = titleText.replace(/[^A-Za-z]/g, '').length;

      // 2. Bottom-left collector code strip (fast 2.4x upscale)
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

      // 3. Only run tight left-code fallback if title wasn't cleanly read OR footer was completely empty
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

      // 4. Only run light-border fallback if BOTH title and footer came back empty/unreadable
      if (titleLetterCount < 4 && bottomText.replace(/[^A-Za-z0-9]/g, '').length < 4) {
        const lightCanvas = preprocessOcrStrip(
          source,
          box.cardX + box.cardW * 0.03,
          box.cardY + box.cardH * calib.footerTopPct,
          box.cardW * 0.56,
          box.cardH * calib.footerHeightPct,
          'soft',
          2.2,
          { sleeveMode: Boolean(calib.sleeveMode) }
        );
        const lightRes = await worker.recognize(lightCanvas);
        const lightText = (lightRes.data?.text || '').trim();
        if (lightText.length > bottomText.length) bottomText = lightText;
      }

      return { titleText, bottomText };
    },
    []
  );

  // Auto-Calibrate on the card currently under the camera + 5-frame repeatability check!
  const runAutoCalibration = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !workerRef.current || isBusyRef.current) return;

    isBusyRef.current = true;
    setCalibrating(true);
    setCalibReport(null);
    try {
      const box = detectCardBounds(video, false, { ...calibration, autoDetectCard: true });
      setLiveBox(box);
      const diag = analyzeCameraFrame(video, box);
      setLiveDiag(diag);

      // Sweep proven footer offsets & contrast profiles (accounting for active Flashlight + Sleeve Mode!)
      const candidatesToTry: Partial<CameraCalibration>[] = [
        { autoDetectCard: true, footerTopPct: 0.922, footerHeightPct: 0.062, footerContrast: 1.15, footerBlackCut: 0.60, torchEnabled: torchOn },
        { autoDetectCard: true, footerTopPct: 0.915, footerHeightPct: 0.070, footerContrast: 1.25, footerBlackCut: 0.55, torchEnabled: torchOn },
        // Sleeve anti-glare & slight inward rim-trim presets (automatically tested if card is sleeved!)
        { autoDetectCard: true, sleeveMode: true, footerTopPct: 0.920, footerHeightPct: 0.065, footerContrast: 1.25, footerBlackCut: 0.52, torchEnabled: torchOn },
        { autoDetectCard: true, footerTopPct: 0.928, footerHeightPct: 0.060, footerContrast: 1.30, footerBlackCut: 0.65, torchEnabled: torchOn },
        { autoDetectCard: true, footerTopPct: 0.905, footerHeightPct: 0.080, footerContrast: 1.15, footerBlackCut: 0.58, torchEnabled: torchOn },
      ];

      let bestCalib: CameraCalibration = { ...calibration, autoDetectCard: true, torchEnabled: torchOn };
      let matchedCard: CardData | null = null;
      let matchedExact = false;

      for (const preset of candidatesToTry) {
        const trialCalib: CameraCalibration = { ...calibration, ...preset };
        const trialBox = detectCardBounds(video, false, trialCalib);
        const { titleText, bottomText } = await runSequentialOcrWithCalib(video, trialBox, trialCalib);
        setOcrDebug({ title: titleText, bottom: bottomText });
        if (!titleText && !bottomText) continue;
        const res = await api.recognizeCard({
          titleText,
          bottomText,
          preferredSet: preferredSet.trim() || undefined,
        });
        if (res.bestMatch && res.exactPrintingMatched) {
          bestCalib = trialCalib;
          matchedCard = res.bestMatch;
          matchedExact = true;
          break;
        }
        if (res.bestMatch && !matchedCard) {
          bestCalib = trialCalib;
          matchedCard = res.bestMatch;
        }
      }

      if (!matchedCard) {
        setCalibReport({
          ok: false,
          summary: 'Calibration could not lock onto a card yet.',
          detail: `Resolution ${diag.resolution} • Sharpness ${diag.sharpness} • Brightness ${diag.brightness}. Ensure card is flat, focused, and footer text is clearly visible in the preview below.`,
        });
        return;
      }

      // Cache this card's Moss pHash immediately so the 5-frame stability check tests BOTH OCR + Moss pHash!
      await getOrComputeCardMossHash(matchedCard);
      await refreshMossStats();

      // Run 5 consecutive live-frame repeatability tests using bestCalib!
      let exactHits = 0;
      let mossHits = 0;
      for (let trial = 0; trial < 5; trial++) {
        await new Promise((r) => window.setTimeout(r, 90));
        const tBox = detectCardBounds(video, false, bestCalib);
        const probes = computeMossProbeHashes(video, tBox.cardX, tBox.cardY, tBox.cardW, tBox.cardH);
        const dbHits = await searchMossHashDb(probes, { topK: 5 });
        if (dbHits[0]?.card?.id === matchedCard.id && dbHits[0].similarityPct >= 70) {
          mossHits++;
        }
        const { titleText, bottomText } = await runSequentialOcrWithCalib(video, tBox, bestCalib);
        const res = await api.recognizeCard({
          titleText,
          bottomText,
          preferredSet: preferredSet.trim() || undefined,
        });
        if (res.bestMatch?.id === matchedCard.id) {
          exactHits++;
        }
      }

      const finalCalib: CameraCalibration = {
        ...bestCalib,
        calibratedAt: new Date().toISOString(),
        lastCalibratedCard: `${matchedCard.name} (${matchedCard.setCode} #${matchedCard.collectorNumber})`,
      };
      setCalibration(finalCalib);
      saveCameraCalibration(selectedDeviceId || 'default', finalCalib);

      setBestMatch(matchedCard);
      setBestReason(`Calibrated (${exactHits}/5 OCR • ${mossHits}/5 Moss pHash)`);
      setManualCorrection(matchedCard.name);
      if (matchedCard.setCode) setLastDetectedSet(matchedCard.setCode);

      setCalibReport({
        ok: exactHits >= 4 || mossHits >= 4,
        summary: `Calibrated on ${matchedCard.name} (${matchedCard.setCode} #${matchedCard.collectorNumber}) — ${exactHits}/5 OCR exact, ${mossHits}/5 Visual hits!`,
        detail: `Saved for this jig (${diag.resolution}, Focus ${diag.sharpness}, Glare ${diag.glarePct}%, Flashlight ${finalCalib.torchEnabled ? 'ON' : 'OFF'}, Sleeved ${finalCalib.sleeveMode ? 'ON' : 'OFF'}${matchedExact ? ', Exact Code Locked' : ''}).`,
      });
    } catch (err) {
      setCalibReport({
        ok: false,
        summary: `Calibration error: ${err instanceof Error ? err.message : 'Unknown error'}`,
      });
    } finally {
      isBusyRef.current = false;
      setCalibrating(false);
    }
  }, [calibration, preferredSet, refreshMossStats, runSequentialOcrWithCalib, selectedDeviceId, torchOn]);

  // Run 5-frame Ground-Truth Verification against the known card sitting under the phone jig!
  const runVerifyAgainstKnownCard = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !workerRef.current || !verifyTarget || isBusyRef.current) return;

    isBusyRef.current = true;
    setVerifyBusy(true);
    setCalibReport(null);
    try {
      const targetRec = await getOrComputeCardMossHash(verifyTarget);
      await refreshMossStats();

      let exactHits = 0;
      let nameHits = 0;
      let visualHits = 0;
      let lastTitle = '';
      let lastBottom = '';
      const activeBox = detectCardBounds(video, false, calibration);
      setLiveBox(activeBox);
      const diag = analyzeCameraFrame(video, activeBox);
      setLiveDiag(diag);

      for (let i = 0; i < 5; i++) {
        if (i > 0) await new Promise((r) => window.setTimeout(r, 220));
        const box = detectCardBounds(video, false, calibration);
        const probes = computeMossProbeHashes(video, box.cardX, box.cardY, box.cardW, box.cardH);
        if (targetRec && probes.length > 0) {
          const pct = mossDistanceToPct(minProbeDistance(probes, targetRec.words));
          if (pct >= 72) visualHits++;
        }
        const { titleText, bottomText } = await runSequentialOcrWithCalib(video, box, calibration);
        lastTitle = titleText;
        lastBottom = bottomText;
        setOcrDebug({ title: titleText, bottom: bottomText });
        if (!titleText && !bottomText) continue;
        const res = await api.recognizeCard({
          titleText,
          bottomText,
          preferredSet: preferredSet.trim() || verifyTarget.setCode || undefined,
        });
        if (res.bestMatch) {
          if (res.bestMatch.id === verifyTarget.id) {
            exactHits++;
            nameHits++;
          } else if (res.bestMatch.name.toLowerCase() === verifyTarget.name.toLowerCase()) {
            nameHits++;
          }
        }
      }

      const passed = exactHits >= 4 || (visualHits >= 4 && nameHits >= 3);
      if (passed) {
        const finalCalib: CameraCalibration = {
          ...calibration,
          torchEnabled: torchOn,
          calibratedAt: new Date().toISOString(),
          lastCalibratedCard: `${verifyTarget.name} (${verifyTarget.setCode} #${verifyTarget.collectorNumber})`,
        };
        setCalibration(finalCalib);
        saveCameraCalibration(selectedDeviceId || 'default', finalCalib);
        setCropEditMode(false);
      }

      setCalibReport({
        ok: passed,
        summary: passed
          ? `VERIFIED (${exactHits}/5 Exact OCR, ${visualHits}/5 Visual Match) on ${verifyTarget.name} (${verifyTarget.setCode} #${verifyTarget.collectorNumber})!`
          : `Needs tweak (${exactHits}/5 Exact OCR, ${nameHits}/5 Name, ${visualHits}/5 Visual) on ${verifyTarget.name} (${verifyTarget.setCode} #${verifyTarget.collectorNumber}).`,
        detail: passed
          ? `Crop & jig settings saved (${calibration.customCardBox ? 'Custom Touch Crop' : 'Auto-Detect'}, Sleeved ${calibration.sleeveMode ? 'ON' : 'OFF'}, Light ${torchOn ? 'ON' : 'OFF'}, Glare ${diag.glarePct}%).`
          : `Last read: Title="${lastTitle || '—'}" | Footer="${lastBottom || '—'}". Drag the touch crop corners snugly onto the card border so the blue Footer strip covers the bottom-left code, then re-test.`,
      });
    } catch (err) {
      setCalibReport({
        ok: false,
        summary: `Verification failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
      });
    } finally {
      isBusyRef.current = false;
      setVerifyBusy(false);
    }
  }, [calibration, preferredSet, refreshMossStats, runSequentialOcrWithCalib, selectedDeviceId, torchOn, verifyTarget]);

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
      source: HTMLVideoElement | HTMLImageElement,
      fullImageMode = false,
      opts?: { fromAuto?: boolean; capturedThumb?: CardMotionThumb | null }
    ): Promise<'matched' | 'unclear' | 'error'> => {
      const fromAuto = Boolean(opts?.fromAuto);
      if (isBusyRef.current) return 'unclear';
      const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
      const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
      if (!srcW || !srcH) return 'unclear';

      isBusyRef.current = true;
      setScanning(true);
      if (!fromAuto) setScanFeedback(null);
      try {
        // Automatic card-boundary detection (or user's locked Touch Custom Crop!)
        const rawBaseBox = detectCardBounds(source, fullImageMode, calibration);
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
        if (cardSig?.colorProfile) setLiveColorProfile(cardSig.colorProfile);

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

        // Stage 1: Sequential live-calibrated OCR (fallback when card is not yet in local Visual DB)
        if (!workerRef.current) {
          if (!fromAuto) {
            setScanFeedback('OCR engine is still loading — wait a moment or pre-index your deck/set.');
          }
          return 'unclear';
        }
        const { titleText, bottomText } = await runSequentialOcrWithCalib(source, box, calibration);
        setOcrDebug({ title: titleText, bottom: bottomText });

        const cleanTitleAlnum = titleText.replace(/[^A-Za-z0-9]/g, '');
        const cleanBottomAlnum = bottomText.replace(/[^A-Za-z0-9]/g, '');
        if (cleanTitleAlnum.length < 3 && cleanBottomAlnum.length < 3) {
          if (!fromAuto) {
            setScanFeedback(
              'Could not read clear text from the card (glare or blur). Tap CALIBRATE or nudge card slightly.'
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

        // Stage 2: Server exact-code + all-printings expansion
        const matched = await api.recognizeCard({
          titleText,
          bottomText,
          preferredSet: preferredSet.trim() || undefined,
        });

        if (!matched || !matched.bestMatch) {
          if (!fromAuto) {
            if (matched?.cleanedTitle) setManualCorrection(matched.cleanedTitle);
            setScanFeedback(
              matched?.cleanedTitle
                ? `Could not find a Scryfall match for "${matched.cleanedTitle}". Try CALIBRATE or the 2-line bottom code lookup.`
                : 'Could not recognize the card from this frame. Click CALIBRATE to inspect crops & focus, or type the 2 bottom lines.'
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

        // Stage 3: Moss Machine RGB-256 pHash + 4-Region Visual Printing Matcher for multi-printing cards
        if (
          !matched.exactPrintingMatched &&
          (matched.hasMultiplePrintings || matched.isBasicLand) &&
          initialCands.length > 1 &&
          (cardSig || mossProbes.length > 0)
        ) {
          const ranked = await rankCandidatesByArt(initialCands, cardSig, false, mossProbes);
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

        // Stage 3.5: MANDATORY Visual + Title Confidence Gate (prevents garbled sleeve glare from logging bogus cards!)
        const titleSim = computeTitleSimilarity(titleText, finalResolvedCard.name);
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

        const isVerifiedMatch =
          verifiedByExactCode ||
          verifiedByTitle ||
          verifiedByTitleAndVisual ||
          verifiedByStrongVisual;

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
      // Always sample the motion gate on a STABLE anchor box (custom crop or center guide) so a floating
      // auto-crop rectangle NEVER causes false "Card moving..." resets!
      if (!cachedBaseBox || tickCount % 8 === 1 || calib.customCardBox) {
        cachedBaseBox = detectCardBounds(video, false, {
          ...calib,
          autoDetectCard: false,
        });
      }
      const box = scaleCardBox(cachedBaseBox, stackScaleRef.current);
      const thumb = sampleCardMotionThumb(video, box.cardX, box.cardY, box.cardW, box.cardH);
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

  const setBulkItemExactQty = (key: string, nextQty: number) => {
    const clamped = Math.max(0, Math.min(999, Math.floor(nextQty) || 0));
    setBulkQueue((prev) =>
      prev
        .map((it) => (it.key === key ? { ...it, quantity: clamped } : it))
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

  const bulkPerCardPreview = useMemo(() => {
    if (parsedBulkTotalPrice === null || bulkTotalCards <= 0) return null;
    return parsedBulkTotalPrice / bulkTotalCards;
  }, [parsedBulkTotalPrice, bulkTotalCards]);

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
          const baseBox = detectCardBounds(video, false, calibRef.current);
          const box = scaleCardBox(baseBox, stackScaleRef.current);
          const snap = sampleCardMotionThumb(video, box.cardX, box.cardY, box.cardW, box.cardH);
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

  const handleCardAction = (card: CardData, isFoil: boolean, qtyOverride?: number) => {
    if (scanWorkflow === 'bulk') {
      queueBulkCard(card, isFoil, qtyOverride ?? parsedBulkQty);
      const foilVal = isFoil ? card.priceUsdFoil ?? 0 : 0;
      const regVal = card.priceUsd ?? 0;
      if (valueAlertEnabled && isFoil && foilVal >= valueAlertThreshold && regVal < valueAlertThreshold) {
        const hugeCutoff = Math.max(25, valueAlertThreshold * 5);
        playHighValueJackpot(foilVal >= hugeCutoff ? 'huge' : 'money');
      } else {
        playAuditPing('exact');
      }
      advanceToNextCard(true);
    } else {
      void handleSingleQuickAdd(card, isFoil).then((ok) => {
        if (ok) advanceToNextCard(true);
      });
    }
  };

  // Safe close handler: scanner can ONLY be closed via the X button (never backdrop click or Escape)
  const requestSafeClose = useCallback(() => {
    if (bulkQueue.length > 0) {
      setConfirmCloseOpen(true);
      return;
    }
    setConfirmCloseOpen(false);
    onClose();
  }, [bulkQueue.length, onClose]);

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

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-black/85 backdrop-blur-sm">
      <div className="arena-panel-gold w-full max-w-6xl h-[100dvh] sm:h-auto sm:max-h-[94dvh] flex flex-col rounded-none sm:rounded-xl overflow-hidden">
        {/* Header (compact 2-tier on mobile, single row on desktop) */}
        <div className="px-3 sm:px-5 py-2.5 sm:py-3 wood-bar pt-safe flex flex-col md:flex-row md:items-center md:justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isDeckValidateMode ? (
                <ClipboardCheck className="w-5 h-5 text-[#f3dc8f] shrink-0" />
              ) : isDeckBuildMode ? (
                <Layers className="w-5 h-5 text-[#f3dc8f] shrink-0" />
              ) : (
                <Camera className="w-5 h-5 text-[#f3dc8f] shrink-0" />
              )}
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                {isDeckValidateMode
                  ? validateDeck
                    ? `VERIFY DECK: ${validateDeck.name.toUpperCase()}`
                    : 'VERIFY COLLECTION'
                  : isDeckBuildMode
                    ? buildPhysicalDeckTarget
                      ? `SCAN INTO DECK: ${buildPhysicalDeckTarget.name.toUpperCase()}`
                      : 'SCAN PHYSICAL DECK'
                    : 'CARD SCANNER'}
              </h2>
              {isDeckValidateMode ? (
                <span className="px-2 py-0.5 rounded-[2px] text-[10px] font-mono-num font-bold border bg-[#2f6e3a] text-white border-[#9fe0a8] shrink-0">
                  {deckTotalVerified}/{deckTotalExpected}
                </span>
              ) : isDeckBuildMode ? (
                <span
                  className={`px-2 py-0.5 rounded-[2px] text-[10px] font-mono-num font-bold border shrink-0 ${
                    existingTargetDeckCount + bulkTotalCards === 100
                      ? 'bg-[#2f6e3a] text-white border-[#9fe0a8]'
                      : 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                  }`}
                >
                  {existingTargetDeckCount + bulkTotalCards}/100
                </span>
              ) : (
                <span
                  className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold uppercase border shrink-0 ${
                    ocrReady
                      ? 'bg-[#2f6e3a] text-white border-[#9fe0a8]'
                      : 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                  }`}
                >
                  {ocrReady ? 'Ready' : 'Loading…'}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={requestSafeClose}
              title="Close scanner"
              className="md:hidden p-2 -mr-1 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-2 md:flex items-center gap-2">
            {/* Camera vs Photo Upload Toggle */}
            <div className="grid grid-cols-2 md:flex rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5">
              <button
                type="button"
                onClick={() => setMode('camera')}
                className={`px-2 sm:px-2.5 py-1.5 md:py-1 text-[11px] font-arena font-bold tracking-wider rounded-[2px] flex items-center justify-center gap-1 cursor-pointer ${
                  mode === 'camera'
                    ? 'bg-[#2b5276] text-white'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                <Camera className="w-3.5 h-3.5 shrink-0" />
                <span>Camera</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('upload')}
                className={`px-2 sm:px-2.5 py-1.5 md:py-1 text-[11px] font-arena font-bold tracking-wider rounded-[2px] flex items-center justify-center gap-1 cursor-pointer ${
                  mode === 'upload'
                    ? 'bg-[#2b5276] text-white'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>Photo</span>
              </button>
            </div>

            {/* Bulk Stack vs Single Card Workflow Toggle (hidden in Deck Build / Verify modes) */}
            {!isDeckBuildMode && !isDeckValidateMode && (
              <div className="grid grid-cols-2 md:flex rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5">
                <button
                  type="button"
                  onClick={() => setScanWorkflow('bulk')}
                  className={`px-2 sm:px-2.5 py-1.5 md:py-1 text-[11px] font-arena font-bold tracking-wider rounded-[2px] flex items-center justify-center gap-1 cursor-pointer ${
                    scanWorkflow === 'bulk'
                      ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                      : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                  }`}
                  title="Scan a stack of cards, then enter one total bulk price to divide evenly across all of them"
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Bulk{bulkTotalCards > 0 ? ` (${bulkTotalCards})` : ''}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setScanWorkflow('single')}
                  className={`px-2 sm:px-2.5 py-1.5 md:py-1 text-[11px] font-arena font-bold tracking-wider rounded-[2px] flex items-center justify-center gap-1 cursor-pointer ${
                    scanWorkflow === 'single'
                      ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                      : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                  }`}
                  title="Add cards one by one with an individual paid price per card"
                >
                  <DollarSign className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Single</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={requestSafeClose}
              title="Close scanner"
              className="hidden md:inline-flex p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {confirmCloseOpen && (
          <div className="px-4 py-2.5 bg-[#752718] border-b border-[#c9a24a] flex flex-wrap items-center justify-between gap-2 text-xs text-[#fff4d6]">
            <span className="font-semibold">
              You still have <strong>{bulkTotalCards} card{bulkTotalCards === 1 ? '' : 's'}</strong> in your{' '}
              {isDeckBuildMode ? 'Physical Deck Scan Queue' : 'Bulk Lot Queue'}. Close scanner and discard the queue?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmCloseOpen(false)}
                className="arena-btn-primary px-3 py-1 text-[11px] cursor-pointer"
              >
                KEEP SCANNING
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmCloseOpen(false);
                  onClose();
                }}
                className="px-3 py-1 rounded-[2px] border border-[#f0c0b8] bg-[#4a160c] hover:bg-[#5e1d10] text-white font-arena text-[11px] font-bold cursor-pointer"
              >
                DISCARD &amp; CLOSE
              </button>
            </div>
          </div>
        )}

        {/* Body: on mobile, Camera (1) -> Detected Card (2) -> Tools & Manual Lookup (3); on desktop, 2 columns */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 pb-safe grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_1fr] gap-3 sm:gap-4 items-start">
          {/* SECTION 1: Live Camera Viewfinder OR Uploaded Photo + Big Thumb-Friendly Scan Bar */}
          <div className="order-1 lg:order-none lg:col-span-6 lg:col-start-1 lg:row-start-1 flex flex-col gap-2.5">
            {mode === 'camera' ? (
              <>
                {/* Live Video Stage (tap anywhere on the card to refocus!) */}
                <div
                  ref={videoStageRef}
                  onClick={(e) => void handleViewfinderTapFocus(e)}
                  className="relative rounded-[6px] overflow-hidden bg-[#0c1b13] border-2 border-[#6e5018] h-[30dvh] min-h-[185px] max-h-[255px] sm:h-auto sm:max-h-none sm:aspect-video flex items-center justify-center shadow-inner select-none cursor-crosshair"
                >
                  {cameraError ? (
                    <div className="p-6 text-center space-y-3 max-w-md" onClick={(e) => e.stopPropagation()}>
                      <AlertCircle className="w-8 h-8 text-[#f3dc8f] mx-auto" />
                      <div className="text-sm font-semibold text-[#f0e4c6]">{cameraError}</div>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => nativeCamInputRef.current?.click()}
                          className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          USE PHONE CAMERA
                        </button>
                        <button
                          type="button"
                          onClick={() => setMode('upload')}
                          className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                        >
                          UPLOAD PHOTO
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <video
                        ref={videoRef}
                        playsInline
                        autoPlay
                        muted
                        onLoadedMetadata={recomputeVideoDrawRect}
                        className={`w-full h-full object-contain ${mirrorPreview ? '-scale-x-100' : ''}`}
                      />

                      {/* Tap-to-Focus Animated Golden Reticle */}
                      {tapFocusReticle && (
                        <div
                          className={`pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 w-14 h-14 rounded-[4px] border-2 transition-all duration-200 ${
                            tapFocusReticle.status === 'locked'
                              ? 'border-[#86efac] scale-90 shadow-[0_0_12px_rgba(134,239,172,0.85)]'
                              : 'border-[#f3dc8f] scale-110 shadow-[0_0_12px_rgba(243,220,143,0.85)]'
                          }`}
                          style={{ left: `${tapFocusReticle.left}px`, top: `${tapFocusReticle.top}px` }}
                        />
                      )}

                      {/* Top-Left Mobile HUD: 1-Tap Lens Switcher + Refocus (crucial for Galaxy A15 & multi-lens phones!) */}
                      {cameraReady && !cropEditMode && (
                        <div
                          className="absolute top-2.5 left-2.5 flex items-center gap-1.5 z-20"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {orderedCameras.length > 1 && (
                            <button
                              type="button"
                              onClick={handleCycleLens}
                              title="Switch rear camera lens (e.g. Main vs Macro vs Wide)"
                              className="px-2 py-1 rounded-[2px] bg-[#1f130a]/90 hover:bg-[#3b2413] border border-[#c9a24a] text-[10px] font-arena font-bold text-[#f3dc8f] flex items-center gap-1 cursor-pointer shadow"
                            >
                              <RefreshCw className="w-3 h-3" />
                              <span>
                                {getShortCameraLensLabel(orderedCameras[activeLensIndex], activeLensIndex)} (
                                {activeLensIndex + 1}/{orderedCameras.length})
                              </span>
                            </button>
                          )}
                          {(camCaps?.supportsContinuousFocus || camCaps?.supportsSingleShotFocus) && (
                            <button
                              type="button"
                              onClick={() => {
                                setManualFocusEnabled(false);
                                const track = streamRef.current?.getVideoTracks?.()[0];
                                void triggerCameraTapFocus(track, 0.5, 0.5);
                                if (videoStageRef.current) {
                                  const r = videoStageRef.current.getBoundingClientRect();
                                  setTapFocusReticle({ left: r.width / 2, top: r.height / 2, status: 'locked' });
                                  if (tapFocusTimerRef.current) window.clearTimeout(tapFocusTimerRef.current);
                                  tapFocusTimerRef.current = window.setTimeout(() => setTapFocusReticle(null), 900);
                                }
                              }}
                              title="Force camera lens to refocus on the center card"
                              className="px-2 py-1 rounded-[2px] bg-[#1f130a]/90 hover:bg-[#3b2413] border border-[#c9a24a] text-[10px] font-arena font-bold text-[#f3dc8f] flex items-center gap-1 cursor-pointer shadow"
                            >
                              <Focus className="w-3 h-3" />
                              <span>Focus</span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Auto-Detected / Custom Crop Lock Badge + 1-Tap Lock + Live Stack-Height Zoom Indicator */}
                      <div className="absolute top-2.5 right-2.5 flex flex-col items-end gap-1 z-10">
                        {calibration.customCardBox ? (
                          <div className="pointer-events-none px-2 py-0.5 rounded-[2px] bg-[#2b5276]/95 border border-[#9cc7ea] text-[10px] font-mono-num font-bold text-[#e8f4ff] flex items-center gap-1">
                            <Crop className="w-3 h-3" />
                            {cropEditMode ? 'Drag Corners to Crop' : 'Locked Crop Active'}
                          </div>
                        ) : liveBox &&
                          (liveBox.method === 'auto-lock' ||
                            liveBox.method === 'auto-edge' ||
                            liveBox.method === 'auto-dark-border') ? (
                          <div className="flex items-center gap-1">
                            <div className="pointer-events-none px-2 py-0.5 rounded-[2px] bg-[#1d4a25]/92 border border-[#9fe0a8] text-[10px] font-mono-num font-bold text-[#dff2e1] flex items-center gap-1 shadow">
                              <Target className="w-3 h-3" />
                              Auto-Crop Locked
                            </div>
                            <button
                              type="button"
                              onClick={lockCurrentAutoCrop}
                              title="Pin this auto-cropped rectangle for stationary jig scanning"
                              className="px-1.5 py-0.5 rounded-[2px] bg-[#1f130a]/90 hover:bg-[#3b2413] border border-[#f3dc8f] text-[10px] font-arena font-bold text-[#f3dc8f] cursor-pointer shadow"
                            >
                              Pin
                            </button>
                          </div>
                        ) : calibration.autoDetectCard ? (
                          <div className="pointer-events-none px-2 py-0.5 rounded-[2px] bg-[#1f130a]/80 border border-[#c9a24a]/70 text-[10px] font-mono-num font-bold text-[#f3dc8f] flex items-center gap-1">
                            <Target className="w-3 h-3 opacity-80" />
                            Auto-Crop Searching…
                          </div>
                        ) : null}
                        {!cropEditMode && Math.abs(stackScale - 1) >= 0.04 && (
                          <button
                            type="button"
                            onClick={resetStackScale}
                            title="Auto-tracking card stack height (tap to reset to 1.00×)"
                            className="px-2 py-0.5 rounded-[2px] bg-[#1f130a]/90 hover:bg-[#332011] border border-[#f3dc8f]/80 text-[10px] font-mono-num font-bold text-[#f3dc8f] cursor-pointer"
                          >
                            Stack Zoom {stackScale.toFixed(2)}× ↺
                          </button>
                        )}
                      </div>

                      {/* Interactive Touch Custom Crop Box OR Live Animated Auto-Crop Bounding Box OR Center Guide */}
                      {calibration.customCardBox && videoDrawRect ? (
                        (() => {
                          const cb = calibration.customCardBox;
                          // When not actively editing crop, smoothly expand overlay to match live stack-height scale!
                          const visScale = cropEditMode ? 1 : stackScale;
                          let sw = cb.w * visScale;
                          let sh = cb.h * visScale;
                          if (sw > 1) {
                            const k = 1 / sw;
                            sw *= k;
                            sh *= k;
                          }
                          if (sh > 1) {
                            const k = 1 / sh;
                            sw *= k;
                            sh *= k;
                          }
                          const cx = cb.x + cb.w / 2;
                          const cy = cb.y + cb.h / 2;
                          const sx = Math.max(0, Math.min(1 - sw, cx - sw / 2));
                          const sy = Math.max(0, Math.min(1 - sh, cy - sh / 2));
                          const drawLeft =
                            videoDrawRect.left +
                            (mirrorPreview ? 1 - sx - sw : sx) * videoDrawRect.width;
                          const drawTop = videoDrawRect.top + sy * videoDrawRect.height;
                          const drawWidth = sw * videoDrawRect.width;
                          const drawHeight = sh * videoDrawRect.height;
                          return (
                            <div
                              style={{
                                left: `${drawLeft}px`,
                                top: `${drawTop}px`,
                                width: `${drawWidth}px`,
                                height: `${drawHeight}px`,
                                touchAction: cropEditMode ? 'none' : 'auto',
                              }}
                              onPointerDown={cropEditMode ? (e) => handleCropPointerDown(e, 'move') : undefined}
                              onPointerMove={cropEditMode ? handleCropPointerMove : undefined}
                              onPointerUp={cropEditMode ? handleCropPointerUp : undefined}
                              onPointerCancel={cropEditMode ? handleCropPointerUp : undefined}
                              className={`absolute rounded-lg border-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.34)] ${
                                cropEditMode
                                  ? 'border-[#f3dc8f] cursor-move'
                                  : 'border-[#9fe0a8] pointer-events-none'
                              }`}
                            >
                              {(cropEditMode || calibOpen) && (
                                <>
                                  <div className="pointer-events-none absolute left-[4%] right-[12%] top-[2.5%] h-[13.5%] rounded border border-dashed border-[#f3dc8f] bg-[#f3dc8f]/15 flex items-center justify-center">
                                    <span className="text-[8px] font-arena font-bold uppercase text-[#f3dc8f] bg-black/75 px-1 rounded">
                                      Title
                                    </span>
                                  </div>
                                  <div className="pointer-events-none absolute left-[3%] w-[60%] bottom-[1%] h-[10%] rounded border border-dashed border-[#9cc7ea] bg-[#9cc7ea]/20 flex items-center justify-center">
                                    <span className="text-[8px] font-arena font-bold uppercase text-[#9cc7ea] bg-black/75 px-1 rounded">
                                      Set / #
                                    </span>
                                  </div>
                                </>
                              )}

                              {/* 4 Large 44x44 Touch-Friendly Corner Drag Handles (iPhone 15 friendly!) */}
                              {cropEditMode && (
                                <>
                                  {(
                                    [
                                      { id: 'nw', pos: '-top-5 -left-5', corner: 'border-t-4 border-l-4 rounded-tl-md' },
                                      { id: 'ne', pos: '-top-5 -right-5', corner: 'border-t-4 border-r-4 rounded-tr-md' },
                                      { id: 'sw', pos: '-bottom-5 -left-5', corner: 'border-b-4 border-l-4 rounded-bl-md' },
                                      { id: 'se', pos: '-bottom-5 -right-5', corner: 'border-b-4 border-r-4 rounded-br-md' },
                                    ] as const
                                  ).map((h) => (
                                    <div
                                      key={h.id}
                                      style={{ touchAction: 'none' }}
                                      onPointerDown={(e) => handleCropPointerDown(e, h.id)}
                                      onPointerMove={handleCropPointerMove}
                                      onPointerUp={handleCropPointerUp}
                                      onPointerCancel={handleCropPointerUp}
                                      className={`absolute ${h.pos} w-11 h-11 flex items-center justify-center z-20 cursor-grab active:cursor-grabbing`}
                                    >
                                      <div className={`w-5 h-5 border-[#f3dc8f] bg-black/35 ${h.corner}`} />
                                    </div>
                                  ))}
                                </>
                              )}
                            </div>
                          );
                        })()
                      ) : calibration.autoDetectCard &&
                        liveBox &&
                        videoDrawRect &&
                        liveBox.srcW > 0 &&
                        liveBox.srcH > 0 &&
                        (liveBox.method === 'auto-lock' ||
                          liveBox.method === 'auto-edge' ||
                          liveBox.method === 'auto-dark-border') ? (
                        (() => {
                          const nx = liveBox.cardX / liveBox.srcW;
                          const ny = liveBox.cardY / liveBox.srcH;
                          const nw = liveBox.cardW / liveBox.srcW;
                          const nh = liveBox.cardH / liveBox.srcH;
                          const drawLeft =
                            videoDrawRect.left +
                            (mirrorPreview ? 1 - nx - nw : nx) * videoDrawRect.width;
                          const drawTop = videoDrawRect.top + ny * videoDrawRect.height;
                          const drawWidth = nw * videoDrawRect.width;
                          const drawHeight = nh * videoDrawRect.height;
                          return (
                            <div
                              style={{
                                left: `${drawLeft}px`,
                                top: `${drawTop}px`,
                                width: `${drawWidth}px`,
                                height: `${drawHeight}px`,
                              }}
                              className="pointer-events-none absolute rounded-lg border-2 border-[#7ef29a] shadow-[0_0_0_9999px_rgba(0,0,0,0.30),0_0_14px_rgba(126,242,154,0.55)] transition-[left,top,width,height] duration-150 ease-out"
                            >
                              {/* Crisp Auto-Crop Corner Brackets */}
                              <span className="absolute -top-0.5 -left-0.5 w-4 h-4 border-t-[3px] border-l-[3px] border-[#c8ffd5] rounded-tl-md" />
                              <span className="absolute -top-0.5 -right-0.5 w-4 h-4 border-t-[3px] border-r-[3px] border-[#c8ffd5] rounded-tr-md" />
                              <span className="absolute -bottom-0.5 -left-0.5 w-4 h-4 border-b-[3px] border-l-[3px] border-[#c8ffd5] rounded-bl-md" />
                              <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 border-b-[3px] border-r-[3px] border-[#c8ffd5] rounded-br-md" />
                              {calibOpen && (
                                <>
                                  <div className="absolute left-[4%] right-[12%] top-[2.5%] h-[13.5%] rounded border border-dashed border-[#f3dc8f] bg-[#f3dc8f]/15 flex items-center justify-center">
                                    <span className="text-[8px] font-arena font-bold uppercase text-[#f3dc8f] bg-black/75 px-1 rounded">
                                      Title
                                    </span>
                                  </div>
                                  <div className="absolute left-[3%] w-[60%] bottom-[1%] h-[10%] rounded border border-dashed border-[#9cc7ea] bg-[#9cc7ea]/20 flex items-center justify-center">
                                    <span className="text-[8px] font-arena font-bold uppercase text-[#9cc7ea] bg-black/75 px-1 rounded">
                                      Set / #
                                    </span>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                          <div
                            className={`relative h-[84%] aspect-[488/680] rounded-xl border-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.18)] ${
                              calibration.autoDetectCard
                                ? 'border-dashed border-[#f3dc8f]/65'
                                : 'border-[#f3dc8f]/90'
                            }`}
                          >
                            {calibOpen && (
                              <>
                                <div className="absolute left-[4%] right-[12%] top-[2.5%] h-[13.5%] rounded border border-dashed border-[#f3dc8f] bg-[#f3dc8f]/10 flex items-center justify-center">
                                  <span className="text-[9px] font-arena font-bold uppercase tracking-wider text-[#f3dc8f] bg-black/75 px-1.5 py-0.5 rounded">
                                    Title
                                  </span>
                                </div>
                                <div className="absolute left-[8%] right-[8%] top-[13.5%] h-[41%] rounded border border-dotted border-[#9fe0a8]/60 flex items-end justify-end p-1">
                                  <span className="text-[8px] font-arena font-bold uppercase tracking-wider text-[#9fe0a8] bg-black/70 px-1 rounded">
                                    Art Match
                                  </span>
                                </div>
                                <div className="absolute right-[5%] top-[55%] w-[13%] h-[7.5%] rounded border border-dashed border-[#f3a65e] bg-[#f3a65e]/15 flex items-center justify-center">
                                  <span className="text-[7px] font-arena font-bold text-[#ffd29d] bg-black/80 px-0.5 rounded">
                                    Set
                                  </span>
                                </div>
                                <div className="absolute left-[3%] w-[65%] bottom-[1%] h-[11.5%] rounded border border-dashed border-[#9cc7ea] bg-[#9cc7ea]/10 flex items-center justify-center">
                                  <span className="text-[8px] font-arena font-bold uppercase tracking-wider text-[#9cc7ea] bg-black/75 px-1 rounded">
                                    Set / # / Artist
                                  </span>
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {(scanning || artMatching) ? (
                        <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-[2px] bg-[#1f130a]/90 border border-[#c9a24a] text-xs font-semibold text-[#f3dc8f] flex items-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {artMatching
                            ? 'Matching art, frame & set symbol...'
                            : 'Matching card...'}
                        </div>
                      ) : awaitingConfirm && bestMatch ? (
                        <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-[2px] border text-[11px] font-arena font-bold flex items-center gap-1.5 shadow bg-[#c9a24a] border-[#fff0b8] text-[#2a1c0d]">
                          <Check className="w-3.5 h-3.5" />
                          <span>Card Ready — Tap Add &amp; Next</span>
                        </div>
                      ) : autoScan && slingerState !== 'idle' ? (
                        <div
                          className={`pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-[2px] border text-[11px] font-arena font-bold flex items-center gap-1.5 shadow ${
                            slingerState === 'waiting-next'
                              ? 'bg-[#1d4a25]/95 border-[#9fe0a8] text-[#dff2e1]'
                              : slingerState === 'moving'
                                ? 'bg-[#1d3c5c]/95 border-[#9cc7ea] text-[#e8f4ff]'
                                : slingerState === 'unclear'
                                  ? 'bg-[#752718]/95 border-[#f0c0b8] text-[#fff4d6]'
                                  : 'bg-[#1f130a]/90 border-[#c9a24a] text-[#f3dc8f]'
                          }`}
                        >
                          {slingerState === 'waiting-next' ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Ready — slide next card</span>
                            </>
                          ) : slingerState === 'moving' ? (
                            <span>Card moving…</span>
                          ) : slingerState === 'settling' ? (
                            <span>Focusing…</span>
                          ) : slingerState === 'unclear' ? (
                            <span>Glare / unclear — nudge or tap SCAN</span>
                          ) : (
                            <span>Auto-scan ready — show card…</span>
                          )}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>

                {/* Big Thumb-Friendly Primary Action Bar: SCAN + AUTO + DEDICATED INDEX + LIGHT */}
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      if (awaitingConfirmRef.current) {
                        advanceToNextCard(false);
                      }
                      if (videoRef.current) void scanSourceElement(videoRef.current, false);
                    }}
                    disabled={!cameraReady || !canScanVisualOrOcr || scanning}
                    className="flex-1 arena-btn-primary py-3 sm:py-2.5 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    {scanning ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ScanLine className="w-4 h-4" />
                    )}
                    <span>
                      {scanning ? 'SCANNING…' : awaitingConfirm ? 'RESCAN' : 'SCAN'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      setAutoScan((v) => !v);
                    }}
                    disabled={!cameraReady || !canScanVisualOrOcr}
                    title="Auto-detect each card automatically, then pause until you tap Add & Next"
                    className={`px-3 py-3 sm:py-2.5 text-xs flex items-center justify-center gap-1 cursor-pointer shrink-0 disabled:opacity-40 ${
                      autoScan ? 'arena-btn-pink' : 'arena-btn-secondary'
                    }`}
                  >
                    {autoScan ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{autoScan ? 'Auto: ON' : 'Auto: OFF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIndexDrawerOpen((v) => !v)}
                    title="Index a Magic set locally for instant exact-printing visual matching"
                    className={`px-3 py-3 sm:py-2.5 text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0 ${
                      indexingState || indexDrawerOpen ? 'arena-btn-cyan' : 'arena-btn-secondary'
                    }`}
                  >
                    {indexingState ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Database className="w-3.5 h-3.5 text-[#f3dc8f]" />
                    )}
                    <span>
                      {indexingState
                        ? `${indexingState.setCode} ${indexingState.done}/${indexingState.total || '…'}`
                        : mossStats.totalCards > 0
                          ? `Index (${mossStats.totalCards})`
                          : 'Index'}
                    </span>
                  </button>

                  {torchSupported && (
                    <button
                      type="button"
                      onClick={() => void toggleTorch()}
                      disabled={!cameraReady}
                      title={torchOn ? 'Turn phone flashlight OFF' : 'Turn phone flashlight ON for clearer jig scans'}
                      className={`px-2.5 py-3 sm:py-2.5 text-xs flex items-center justify-center gap-1 cursor-pointer shrink-0 disabled:opacity-40 ${
                        torchOn ? 'arena-btn-cyan' : 'arena-btn-secondary'
                      }`}
                    >
                      <Flashlight className="w-4 h-4" />
                      <span className="hidden sm:inline">{torchOn ? 'On' : 'Light'}</span>
                    </button>
                  )}

                  {/* Native Phone Camera 1-Tap Capture (foolproof hardware AF fallback for any phone!) */}
                  <button
                    type="button"
                    onClick={() => nativeCamInputRef.current?.click()}
                    title="Snap a razor-sharp photo with your phone's built-in Camera app (best fallback if browser autofocus struggles)"
                    className="px-2.5 py-3 sm:py-2.5 text-xs arena-btn-secondary flex items-center justify-center gap-1 cursor-pointer shrink-0"
                  >
                    <Camera className="w-4 h-4 text-[#f3dc8f]" />
                    <span className="hidden sm:inline">Phone Cam</span>
                  </button>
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
                        handlePhotoSelect(f);
                      }
                      e.target.value = '';
                    }}
                  />
                </div>

                {/* Mobile Optical Zoom + Manual Focus Assist Strip (solves minimum-focus-distance blur on Galaxy A15 & Android!) */}
                {cameraReady && (camCaps?.zoom || camCaps?.supportsManualFocus) && (
                  <div className="parch-inset px-2.5 py-2 space-y-2 text-[11px]">
                    {camCaps.zoom && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1 shrink-0">
                          <ZoomIn className="w-3.5 h-3.5 text-[#7a5428]" />
                          Zoom {cameraZoom.toFixed(1)}×
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {[1, 1.5, 2, 2.5]
                            .filter((z) => z >= camCaps.zoom!.min && z <= camCaps.zoom!.max)
                            .map((z) => (
                              <button
                                key={z}
                                type="button"
                                onClick={() => void handleSetCameraZoom(z)}
                                className={`px-1.5 py-0.5 rounded-[2px] font-mono-num text-[10px] font-bold border cursor-pointer ${
                                  Math.abs(cameraZoom - z) < 0.12
                                    ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                                    : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                                }`}
                              >
                                {z}×
                              </button>
                            ))}
                        </div>
                        <input
                          type="range"
                          min={camCaps.zoom.min}
                          max={camCaps.zoom.max}
                          step={camCaps.zoom.step}
                          value={cameraZoom}
                          onChange={(e) => void handleSetCameraZoom(Number(e.target.value))}
                          className="flex-1 min-w-[90px] accent-[#7a5428]"
                        />
                        <span className="text-[10px] text-[#5a4325] hidden sm:inline">
                          Tip: hold phone ~8&quot; back at 1.5–2× for sharp focus
                        </span>
                      </div>
                    )}

                    {camCaps.supportsManualFocus && camCaps.focusDistance && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#a9874f]/40">
                        <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1 shrink-0">
                          <Focus className="w-3.5 h-3.5 text-[#7a5428]" />
                          Focus
                        </span>
                        <div className="inline-flex rounded-[2px] border border-[#8a682a] overflow-hidden shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleReturnToAutoFocus()}
                            className={`px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                              !manualFocusEnabled
                                ? 'bg-[#2f6e3a] text-white'
                                : 'bg-[#fbf3dc] text-[#4a2c0c]'
                            }`}
                          >
                            Auto
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSetManualFocus(manualFocusDist)}
                            className={`px-2 py-0.5 text-[10px] font-bold cursor-pointer ${
                              manualFocusEnabled
                                ? 'bg-[#2b5276] text-white'
                                : 'bg-[#fbf3dc] text-[#4a2c0c]'
                            }`}
                          >
                            Manual
                          </button>
                        </div>
                        <span className="text-[10px] text-[#5a4325]">Near</span>
                        <input
                          type="range"
                          min={camCaps.focusDistance.min}
                          max={camCaps.focusDistance.max}
                          step={camCaps.focusDistance.step}
                          value={manualFocusDist}
                          onChange={(e) => void handleSetManualFocus(Number(e.target.value))}
                          className="flex-1 min-w-[90px] accent-[#2b5276]"
                        />
                        <span className="text-[10px] text-[#5a4325]">Far</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Dedicated Mobile-Friendly Visual Set Indexing Panel (1 tap from primary bar!) */}
                {(indexDrawerOpen || Boolean(indexingState)) && (
                  <div className="parch-inset p-3 space-y-2 border-2 border-[#2b5276]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#1d3c5c] flex items-center gap-1.5">
                        <Database className="w-3.5 h-3.5 text-[#2b5276]" />
                        VISUAL SET INDEX ({mossStats.totalCards} cards cached)
                      </span>
                      <div className="flex items-center gap-2">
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
                        <button
                          type="button"
                          onClick={() => setIndexDrawerOpen(false)}
                          className="p-0.5 text-[#5a4325] hover:text-black cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={indexSetInput}
                        onChange={(e) => {
                          setIndexSetInput(e.target.value.toUpperCase().slice(0, 6));
                          setIndexError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleIndexSetIntoMossDb();
                          }
                        }}
                        placeholder={
                          preferredSet || lastDetectedSet
                            ? `Set code (e.g. ${preferredSet || lastDetectedSet})`
                            : 'Set code (e.g. BLB, EOC, FDN, MH3)'
                        }
                        className="parch-input flex-1 px-2.5 py-2 text-xs font-mono-num font-bold uppercase"
                        disabled={Boolean(indexingState)}
                      />
                      <button
                        type="button"
                        onClick={() => handleIndexSetIntoMossDb()}
                        disabled={Boolean(indexingState)}
                        className="arena-btn-cyan px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {indexingState ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Database className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {indexingState
                            ? `${indexingState.done}/${indexingState.total || '…'}`
                            : 'INDEX SET'}
                        </span>
                      </button>
                    </div>

                    {lastDetectedSet && !indexingState && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-[#5a4325]">Quick index:</span>
                        <button
                          type="button"
                          onClick={() => {
                            setIndexSetInput(lastDetectedSet);
                            void handleIndexSetIntoMossDb(lastDetectedSet);
                          }}
                          className="px-2 py-0.5 rounded-[2px] bg-[#dce8f5] hover:bg-[#c5dcf2] border border-[#2b5276] text-[#1d3c5c] font-mono-num font-bold cursor-pointer"
                        >
                          Index {lastDetectedSet}
                        </button>
                        {mossStats.sets.length > 0 && (
                          <span className="text-[#5a4325] font-mono-num truncate">
                            Cached:{' '}
                            {mossStats.sets
                              .slice(0, 5)
                              .map((s) => `${s.code}(${s.count})`)
                              .join(', ')}
                          </span>
                        )}
                      </div>
                    )}

                    {indexingState && indexingState.total > 0 && (
                      <div className="w-full h-2 rounded-full bg-[#dec792] overflow-hidden">
                        <div
                          className="h-full bg-[#2f6e3a] transition-all duration-150"
                          style={{
                            width: `${Math.min(100, Math.round((indexingState.done / indexingState.total) * 100))}%`,
                          }}
                        />
                      </div>
                    )}
                    {indexError && (
                      <div className="text-[11px] font-semibold text-[#9e2a1e]">{indexError}</div>
                    )}
                  </div>
                )}

                {/* Compact Single-Row Scrollable Quick Toggles (mobile friendly, zero clutter) */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (calibration.customCardBox) {
                        clearCustomCrop();
                        updateCalibration({ autoDetectCard: true });
                      } else {
                        updateCalibration({ autoDetectCard: !calibration.autoDetectCard });
                      }
                    }}
                    className={`px-2.5 py-1.5 sm:py-1 rounded-[3px] text-[11px] font-arena font-bold flex items-center gap-1 border cursor-pointer transition-colors shrink-0 ${
                      !calibration.customCardBox && calibration.autoDetectCard
                        ? 'bg-[#1d4a25] text-white border-[#9fe0a8]'
                        : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                    }`}
                    title="Automatically locate and crop around the card anywhere in the camera view"
                  >
                    <Target className="w-3.5 h-3.5" />
                    <span>
                      Auto-Crop: {!calibration.customCardBox && calibration.autoDetectCard ? 'ON' : 'OFF'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => (cropEditMode ? setCropEditMode(false) : startCustomCrop())}
                    className={`px-2.5 py-1.5 sm:py-1 rounded-[3px] text-[11px] font-arena font-bold flex items-center gap-1 border cursor-pointer transition-colors shrink-0 ${
                      cropEditMode
                        ? 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                        : calibration.customCardBox
                          ? 'bg-[#2b5276] text-white border-[#9cc7ea]'
                          : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                    }`}
                    title="Drag 4 touch handles directly on the camera preview to lock an exact custom crop for your jig"
                  >
                    <Crop className="w-3.5 h-3.5" />
                    <span>
                      {cropEditMode
                        ? 'Done Crop ✓'
                        : calibration.customCardBox
                          ? 'Edit Crop'
                          : 'Manual Crop'}
                    </span>
                  </button>

                  {calibration.customCardBox && (
                    <button
                      type="button"
                      onClick={clearCustomCrop}
                      className="px-2 py-1.5 sm:py-1 rounded-[3px] text-[10px] font-bold text-[#9e2a1e] bg-[#f8d7d0] border border-[#9e2a1e]/50 cursor-pointer shrink-0"
                      title="Clear custom touch crop and return to Auto-Detect"
                    >
                      Auto
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => updateCalibration({ sleeveMode: !calibration.sleeveMode })}
                    className={`px-2.5 py-1.5 sm:py-1 rounded-[3px] text-[11px] font-arena font-bold flex items-center gap-1 border cursor-pointer transition-colors shrink-0 ${
                      calibration.sleeveMode
                        ? 'bg-[#2b5276] text-white border-[#9cc7ea]'
                        : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                    }`}
                    title="Compensate for card sleeves (inward rim trim + anti-glare OCR processing)"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Sleeved: {calibration.sleeveMode ? 'ON' : 'OFF'}</span>
                  </button>

                  {!isDeckValidateMode && scanWorkflow === 'bulk' && (
                    <button
                      type="button"
                      onClick={() => {
                        unlockAudio();
                        setQuickSling((v) => {
                          const next = !v;
                          if (next && awaitingConfirmRef.current) {
                            advanceToNextCard(false);
                          }
                          return next;
                        });
                      }}
                      className={`px-2.5 py-1.5 sm:py-1 rounded-[3px] text-[11px] font-arena font-bold flex items-center gap-1 border cursor-pointer transition-colors shrink-0 ${
                        quickSling
                          ? 'bg-[#2f6e3a] text-white border-[#9fe0a8]'
                          : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                      }`}
                      title="OFF (Recommended): Scan automatically and wait for your tap before adding 1 card at a time. ON: Hands-free auto-add."
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>{quickSling ? 'Hands-Free: ON' : 'Tap-to-Add ✓'}</span>
                    </button>
                  )}

                  {!isDeckValidateMode && scanWorkflow === 'bulk' && (
                    <div className="inline-flex items-center rounded-[3px] border border-[#8a6518] bg-[#fbf3dc] overflow-hidden shrink-0">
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
                        title="Play a loud cash-register jackpot noise whenever a scanned bulk card is worth your $$$ threshold or more!"
                        className={`px-2 py-1.5 sm:py-1 text-[11px] font-arena font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                          valueAlertEnabled
                            ? 'bg-[#c9a24a] text-[#2a1606]'
                            : 'bg-[#fbf3dc] text-[#7c623d]'
                        }`}
                      >
                        {valueAlertEnabled ? (
                          <Volume2 className="w-3.5 h-3.5" />
                        ) : (
                          <VolumeX className="w-3.5 h-3.5" />
                        )}
                        <span>$$$ Alert</span>
                      </button>
                      {valueAlertEnabled && (
                        <>
                          <select
                            aria-label="High-value card alert threshold"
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
                            className="bg-[#fff7df] text-[#2a1606] text-[11px] font-mono-num font-bold px-1.5 py-1 border-l border-[#a9874f] focus:outline-none cursor-pointer"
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
                            title="Test the loud $$$ jackpot alert sound"
                            className="px-1.5 py-1 bg-[#f3dc8f] hover:bg-[#ffe9a3] text-[#2a1606] text-[10px] font-arena font-bold border-l border-[#a9874f] cursor-pointer"
                          >
                            Test
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setCalibOpen((v) => !v)}
                    className={`px-2.5 py-1.5 sm:py-1 rounded-[3px] text-[11px] font-arena font-bold flex items-center gap-1 border cursor-pointer transition-colors shrink-0 ${
                      calibOpen
                        ? 'bg-[#c9a24a] text-[#2a1c0d] border-[#5a4012]'
                        : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                    }`}
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    <span>{calibration.calibratedAt ? 'Calibrated ✓' : 'Calibrate'}</span>
                  </button>

                  {!ocrReady && !canScanVisualOrOcr && (
                    <span className="text-[11px] text-[#8a5a14] font-semibold shrink-0">{ocrStatus}</span>
                  )}
                </div>

                <div className="hidden sm:flex text-[11px] text-[#5a4325] flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-[#2a1c0d]">Space</strong> to scan
                    {scanWorkflow === 'bulk' && (
                      <>
                        {' • '}
                        <strong className="text-[#2f6e3a]">Enter</strong> to queue detected card
                      </>
                    )}
                    {' • '}Auto card-edge detection active.
                  </span>
                  {!ocrReady && <span className="text-[#8a5a14] font-semibold">{ocrStatus}</span>}
                </div>

                {/* Live Camera Calibration Check & Auto-Tuner Panel */}
                {calibOpen && (
                  <div className="parch-inset p-3 space-y-2.5 border-2 border-[#2b5276]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-1.5">
                      <span className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#1d3c5c] flex items-center gap-1.5">
                        <Sliders className="w-3.5 h-3.5" />
                        CAMERA CALIBRATION CHECK
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={runAutoCalibration}
                          disabled={!cameraReady || !ocrReady || calibrating || scanning}
                          className="arena-btn-primary px-2.5 py-1 text-[10px] flex items-center gap-1 cursor-pointer disabled:opacity-45"
                          title="Sweep settings on the card currently under the camera and run a 5-frame repeatability test"
                        >
                          {calibrating ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Target className="w-3 h-3" />
                          )}
                          {calibrating ? 'CALIBRATING (5×)...' : 'AUTO-CALIBRATE & 5× TEST'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const reset = { ...DEFAULT_CALIBRATION };
                            setCalibration(reset);
                            saveCameraCalibration(selectedDeviceId || 'default', reset);
                            setCalibReport(null);
                          }}
                          className="text-[10px] font-bold text-[#5a4325] hover:underline cursor-pointer"
                        >
                          Reset
                        </button>
                      </div>
                    </div>

                    {/* Live Health Meters (including Sleeve Glare %) */}
                    {liveDiag && (
                      <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 text-center font-mono-num">
                        <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-1.5 py-1">
                          <div className="text-[9px] font-arena uppercase text-[#5a4325]">Res</div>
                          <div className="text-[11px] font-bold text-[#2a1c0d]">{liveDiag.resolution}</div>
                        </div>
                        <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-1.5 py-1">
                          <div className="text-[9px] font-arena uppercase text-[#5a4325]">Focus</div>
                          <div
                            className={`text-[11px] font-bold ${
                              liveDiag.sharpness >= 28
                                ? 'text-[#2f6e3a]'
                                : liveDiag.sharpness >= 15
                                  ? 'text-[#8a5a14]'
                                  : 'text-[#9e2a1e]'
                            }`}
                          >
                            {liveDiag.sharpness} {liveDiag.sharpness >= 28 ? 'Crisp' : liveDiag.sharpness >= 15 ? 'OK' : 'Blurry'}
                          </div>
                        </div>
                        <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-1.5 py-1">
                          <div className="text-[9px] font-arena uppercase text-[#5a4325]">Light</div>
                          <div
                            className={`text-[11px] font-bold ${
                              liveDiag.brightness >= 85 && liveDiag.brightness <= 200
                                ? 'text-[#2f6e3a]'
                                : 'text-[#8a5a14]'
                            }`}
                          >
                            {liveDiag.brightness} {liveDiag.brightness < 85 ? 'Dim' : liveDiag.brightness > 200 ? 'Bright' : 'Good'}
                          </div>
                        </div>
                        <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-1.5 py-1">
                          <div className="text-[9px] font-arena uppercase text-[#5a4325]">Glare</div>
                          <div
                            className={`text-[11px] font-bold ${
                              liveDiag.glarePct < 6
                                ? 'text-[#2f6e3a]'
                                : liveDiag.glarePct < 12
                                  ? 'text-[#8a5a14]'
                                  : 'text-[#9e2a1e]'
                            }`}
                          >
                            {liveDiag.glarePct}% {liveDiag.glarePct < 6 ? 'Clean' : liveDiag.glarePct < 12 ? 'Mild' : 'High'}
                          </div>
                        </div>
                        <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-1.5 py-1 col-span-2 sm:col-span-1">
                          <div className="text-[9px] font-arena uppercase text-[#5a4325]">Card Lock</div>
                          <div
                            className={`text-[11px] font-bold ${
                              liveDiag.cardDetected ? 'text-[#2f6e3a]' : 'text-[#9e2a1e]'
                            }`}
                          >
                            {liveDiag.cardDetected ? 'Locked ✓' : 'Manual'}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Jig Flashlight + Sleeve Mode Calibration Controls */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(calibration.sleeveMode)}
                          onChange={(e) => updateCalibration({ sleeveMode: e.target.checked })}
                          className="accent-[#2b5276]"
                        />
                        <span className="font-semibold text-[#2a1c0d]">
                          Sleeved Cards (Anti-Glare + 2.8% Rim Trim)
                        </span>
                      </label>

                      {torchSupported ? (
                        <button
                          type="button"
                          onClick={() => void toggleTorch()}
                          className={`px-2.5 py-1 rounded-[2px] font-arena text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
                            torchOn ? 'arena-btn-cyan' : 'arena-btn-secondary'
                          }`}
                        >
                          <Flashlight className="w-3.5 h-3.5" />
                          {torchOn ? 'Flashlight: ON (Saved)' : 'Flashlight: OFF'}
                        </button>
                      ) : (
                        <span className="text-[10px] italic text-[#5a4325]">
                          Flashlight control is available on supported phone rear cameras (HTTPS).
                        </span>
                      )}
                    </div>

                    {/* Live What-The-Scanner-Sees Crop Previews */}
                    {calibPreviews && (
                      <div className="grid grid-cols-12 gap-2 items-center bg-[#1f130a] border border-[#6e5018] rounded-[3px] p-2">
                        <div className="col-span-3 flex flex-col items-center gap-1">
                          <span className="text-[9px] font-arena uppercase text-[#f3dc8f]">Card Crop</span>
                          {calibPreviews.cardUrl && (
                            <img
                              src={calibPreviews.cardUrl}
                              alt="Detected card crop"
                              className="h-20 w-auto rounded border border-[#c9a24a] object-contain"
                            />
                          )}
                        </div>
                        <div className="col-span-9 space-y-1.5">
                          <div>
                            <div className="text-[9px] font-arena uppercase text-[#f3dc8f] mb-0.5">
                              Title Strip Seen by OCR
                            </div>
                            <img
                              src={calibPreviews.titleUrl}
                              alt="Title OCR crop"
                              className="h-7 w-full object-contain object-left bg-white rounded-[2px] border border-[#6e5018]"
                            />
                          </div>
                          <div>
                            <div className="text-[9px] font-arena uppercase text-[#9cc7ea] mb-0.5">
                              Footer Strip Seen by OCR (Should show crisp black text on white!)
                            </div>
                            <img
                              src={calibPreviews.footerUrl}
                              alt="Footer OCR crop"
                              className="h-9 w-full object-contain object-left bg-white rounded-[2px] border border-[#9cc7ea]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Live 6-Spot Color Fingerprint Preview (shows exact colors sampled across the card!) */}
                    {liveColorProfile && liveColorProfile.spots.length > 0 && (
                      <div className="rounded-[3px] bg-[#fbf3dc] border border-[#a9874f] px-2.5 py-2 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                          <span className="font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                            6-SPOT COLOR MATCHER
                          </span>
                          <span className="px-1.5 py-0.5 rounded-[2px] bg-[#2a1c0d] text-[#f3dc8f] font-mono-num font-bold">
                            Frame: {liveColorProfile.frameLabel} ({Math.round(liveColorProfile.frameConfidence * 100)}%)
                          </span>
                        </div>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                          {liveColorProfile.spots.map((spot) => (
                            <div
                              key={spot.id}
                              title={`${spot.label}: ${spot.hex} (H:${Math.round(spot.h)}° S:${Math.round(spot.s * 100)}%)`}
                              className="flex items-center gap-1.5 rounded-[2px] bg-[#f0e4c6] border border-[#a9874f]/70 px-1.5 py-1 min-w-0"
                            >
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-black/40 shrink-0 shadow-inner"
                                style={{ backgroundColor: spot.hex }}
                              />
                              <span className="text-[9px] font-semibold text-[#2a1c0d] truncate">
                                {spot.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Fine-Tune Sliders (Saved Per Camera) */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10px]">
                      <label className="space-y-0.5">
                        <span className="font-arena font-bold uppercase text-[#4a2c0c] flex justify-between">
                          <span>Footer Y Start</span>
                          <span className="font-mono-num">{Math.round(calibration.footerTopPct * 100)}%</span>
                        </span>
                        <input
                          type="range"
                          min="0.87"
                          max="0.94"
                          step="0.005"
                          value={calibration.footerTopPct}
                          onChange={(e) =>
                            updateCalibration({
                              footerTopPct: Number(e.target.value),
                              footerHeightPct: Math.max(0.055, 0.992 - Number(e.target.value)),
                            })
                          }
                          className="w-full accent-[#7a5428]"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-arena font-bold uppercase text-[#4a2c0c] flex justify-between">
                          <span>Footer Contrast</span>
                          <span className="font-mono-num">{calibration.footerContrast.toFixed(2)}×</span>
                        </span>
                        <input
                          type="range"
                          min="0.85"
                          max="1.85"
                          step="0.05"
                          value={calibration.footerContrast}
                          onChange={(e) => updateCalibration({ footerContrast: Number(e.target.value) })}
                          className="w-full accent-[#7a5428]"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-arena font-bold uppercase text-[#4a2c0c] flex justify-between">
                          <span>Card Trim</span>
                          <span className="font-mono-num">{Math.round(calibration.cardInsetPct * 100)}%</span>
                        </span>
                        <input
                          type="range"
                          min="-0.04"
                          max="0.08"
                          step="0.01"
                          value={calibration.cardInsetPct}
                          onChange={(e) => updateCalibration({ cardInsetPct: Number(e.target.value) })}
                          className="w-full accent-[#7a5428]"
                        />
                      </label>
                    </div>

                    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[#2a1c0d] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={calibration.autoDetectCard}
                        onChange={(e) => updateCalibration({ autoDetectCard: e.target.checked })}
                        className="accent-[#7a5428]"
                      />
                      Auto-detect physical card edges (recommended — ignores desk background)
                    </label>

                    {/* Ground-Truth Verification: Tell the scanner what card is under the jig & double-check! */}
                    <div className="rounded-[3px] bg-[#fbf3dc] border border-[#2b5276]/70 p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#1d3c5c] flex items-center gap-1">
                          <Target className="w-3.5 h-3.5" />
                          VERIFY AGAINST KNOWN CARD UNDER CAMERA
                        </span>
                        {verifyTarget && (
                          <button
                            type="button"
                            onClick={() => {
                              setVerifyTarget(null);
                              setVerifyCandidates([]);
                            }}
                            className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                          >
                            Change
                          </button>
                        )}
                      </div>

                      {!verifyTarget ? (
                        <>
                          <form onSubmit={handleSearchVerifyCard} className="flex gap-1.5">
                            <input
                              type="text"
                              value={verifyQuery}
                              onChange={(e) => setVerifyQuery(e.target.value)}
                              placeholder='Type card under jig (e.g. "AKH 267" or "Sol Ring")'
                              className="parch-input flex-1 px-2.5 py-1.5 text-xs"
                            />
                            <button
                              type="submit"
                              disabled={verifySearching || !verifyQuery.trim()}
                              className="arena-btn-cyan px-3 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                            >
                              {verifySearching ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Search className="w-3.5 h-3.5" />
                              )}
                              Find
                            </button>
                          </form>
                          {verifyCandidates.length > 0 && (
                            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-36 overflow-y-auto pt-1">
                              {verifyCandidates.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => setVerifyTarget(c)}
                                  className="p-1 rounded-[2px] bg-[#1f130a] border border-[#6e5018] hover:border-[#f3dc8f] text-left cursor-pointer"
                                >
                                  {c.imageSmall && (
                                    <img
                                      src={c.imageSmall}
                                      alt={c.name}
                                      className="w-full aspect-[488/680] object-cover rounded-[2px]"
                                    />
                                  )}
                                  <div className="text-[9px] font-mono-num text-[#f3dc8f] truncate mt-0.5">
                                    {c.setCode} #{c.collectorNumber}
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {verifyTarget.imageSmall && (
                              <img
                                src={verifyTarget.imageSmall}
                                alt={verifyTarget.name}
                                className="w-8 h-11 rounded object-cover border border-[#5c4318] shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[#2a1606] truncate">
                                {verifyTarget.name}
                              </div>
                              <div className="text-[10px] font-mono-num text-[#5a4325]">
                                {verifyTarget.setCode} #{verifyTarget.collectorNumber}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={runVerifyAgainstKnownCard}
                            disabled={!cameraReady || !ocrReady || verifyBusy || scanning}
                            className="arena-btn-primary px-3 py-1.5 text-[11px] flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-45"
                          >
                            {verifyBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            {verifyBusy ? 'TESTING 5×...' : 'VERIFY CROP (5× TEST)'}
                          </button>
                        </div>
                      )}
                    </div>

                    {calibReport && (
                      <div
                        className={`rounded-[2px] px-2.5 py-2 text-xs font-semibold space-y-0.5 border ${
                          calibReport.ok
                            ? 'bg-[#dff2e1] border-[#2f6e3a] text-[#1d4a25]'
                            : 'bg-[#f8e6c8] border-[#b07d2b] text-[#5a3208]'
                        }`}
                      >
                        <div>{calibReport.summary}</div>
                        {calibReport.detail && (
                          <div className="text-[10px] font-mono-num opacity-90">{calibReport.detail}</div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              /* PHOTO UPLOAD MODE */
              <div className="space-y-3">
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file && file.type.startsWith('image/')) handlePhotoSelect(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-[4px] border-2 border-dashed border-[#8a682a] hover:border-[#5c4318] bg-[#fbf3dc] p-5 text-center cursor-pointer transition-colors"
                >
                  <Upload className="w-7 h-7 text-[#7a5428] mx-auto mb-1.5" />
                  <div className="font-arena text-sm font-bold text-[#2a1606]">
                    DROP A CARD PHOTO HERE OR CLICK TO BROWSE
                  </div>
                  <p className="text-xs text-[#5a4325] mt-1">
                    Reads card title, bottom collector code, artist/year, and visually matches Basic Land art.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handlePhotoSelect(f);
                      e.target.value = '';
                    }}
                  />
                </div>

                {uploadedUrl && (
                  <div className="space-y-2.5">
                    <div className="relative rounded-[4px] overflow-hidden bg-[#0c1b13] border-2 border-[#6e5018] max-h-[340px] flex items-center justify-center">
                      <img
                        ref={uploadedImgRef}
                        src={uploadedUrl}
                        alt="Uploaded card"
                        onLoad={() => {
                          if (uploadedImgRef.current && ocrReady) {
                            scanSourceElement(uploadedImgRef.current, !uploadAutoCrop);
                          }
                        }}
                        className="max-h-[340px] w-auto object-contain"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-[#4a2c0c] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={uploadAutoCrop}
                          onChange={(e) => setUploadAutoCrop(e.target.checked)}
                        />
                        Auto-crop card from photo
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          uploadedImgRef.current &&
                          scanSourceElement(uploadedImgRef.current, !uploadAutoCrop)
                        }
                        disabled={!ocrReady || scanning}
                        className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        {scanning ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ScanLine className="w-3.5 h-3.5" />
                        )}
                        RE-SCAN PHOTO
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* SECTION 2: Camera Tools, Set Lock / Visual Set Index & Manual Lookup (below Detected Card on mobile, below Camera on desktop) */}
          <div className="order-3 lg:order-none lg:col-span-6 lg:col-start-1 lg:row-start-2 flex flex-col gap-2.5">
            {/* Collapsible Camera Tools & Visual Set Index */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setCameraToolsOpen((v) => !v)}
                aria-expanded={cameraToolsOpen}
                className="w-full parch-inset px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#fff7df] transition-colors cursor-pointer"
              >
                <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-[#7a5428]" />
                  <span>
                    Camera Settings &amp; Set Index
                    {preferredSet ? ` (Locked: ${preferredSet})` : ''}
                  </span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-[#5a4325] transition-transform ${
                    cameraToolsOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {cameraToolsOpen && (
                <div className="parch-inset px-3 py-2.5 space-y-2.5">
                  {mode === 'camera' && (
                    <div className="flex flex-wrap items-center gap-2 pb-2 border-b border-[#a9874f]/45">
                      {devices.length > 0 && (
                        <select
                          value={selectedDeviceId}
                          onChange={(e) => {
                            setSelectedDeviceId(e.target.value);
                            startCamera(e.target.value);
                          }}
                          className="parch-input px-2 py-1.5 text-xs flex-1 min-w-[140px]"
                        >
                          {devices.map((d, i) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || `Camera ${i + 1}`}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => setMirrorPreview((v) => !v)}
                        className={`px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer ${
                          mirrorPreview ? 'arena-btn-cyan' : 'arena-btn-secondary'
                        }`}
                        title="Mirror preview (OCR always reads un-mirrored)"
                      >
                        <FlipHorizontal2 className="w-3.5 h-3.5" />
                        Mirror
                      </button>
                      <button
                        type="button"
                        onClick={() => setCalibOpen((v) => !v)}
                        className={`px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer ${
                          calibOpen ? 'arena-btn-primary' : 'arena-btn-secondary'
                        }`}
                        title="Open live Camera Calibration Check"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        {calibration.calibratedAt ? 'Calibrated ✓' : 'Calibrate'}
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {preferredSet ? (
                    <Lock className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5 text-[#7a5428] shrink-0" />
                  )}
                  <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                    LOCK SET:
                  </span>
                  <input
                    type="text"
                    value={preferredSet}
                    onChange={(e) => setPreferredSet(e.target.value.toUpperCase().slice(0, 6))}
                    placeholder="e.g. BLB, FDN, AKH"
                    className="parch-input w-28 px-2 py-0.5 text-xs font-mono-num font-bold uppercase"
                  />
                  {preferredSet && (
                    <button
                      type="button"
                      onClick={() => setPreferredSet('')}
                      className="text-[11px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {lastDetectedSet && lastDetectedSet !== preferredSet && (
                  <button
                    type="button"
                    onClick={() => setPreferredSet(lastDetectedSet)}
                    className="px-2 py-0.5 rounded-[2px] border border-[#2b5276] bg-[#dce8f5] hover:bg-[#c5dcf2] text-[10px] font-mono-num font-bold text-[#1d3c5c] cursor-pointer"
                    title="Prefer this set for upcoming basic lands and bulk cards"
                  >
                    Lock {lastDetectedSet}
                  </button>
                )}
              </div>

              <div className="pt-1.5 border-t border-[#a9874f]/45 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono-num text-[#4a2c0c]">
                    <Database className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />
                    <span>
                      <strong className="font-arena uppercase">Visual Set Index:</strong>{' '}
                      <strong className="text-[#2f6e3a]">{mossStats.totalCards}</strong> cards
                      {mossStats.sets.length > 0 && (
                        <span className="text-[#5a4325]">
                          {' '}
                          ({mossStats.sets
                            .slice(0, 4)
                            .map((s) => `${s.code}:${s.count}`)
                            .join(', ')}
                          {mossStats.sets.length > 4 ? '…' : ''})
                        </span>
                      )}
                    </span>
                  </div>
                  {mossStats.totalCards > 0 && !indexingState && (
                    <button
                      type="button"
                      onClick={async () => {
                        await clearMossHashDb();
                        await refreshMossStats();
                      }}
                      className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                      title="Clear local Visual Set Index"
                    >
                      Clear Index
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
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleIndexSetIntoMossDb();
                      }
                    }}
                    placeholder={
                      preferredSet
                        ? `Set code (e.g. ${preferredSet})`
                        : 'Index a set for instant visual matching (e.g. BLB, AKH)'
                    }
                    className="parch-input flex-1 px-2 py-1 text-xs font-mono-num font-bold uppercase"
                    disabled={Boolean(indexingState)}
                  />
                  <button
                    type="button"
                    onClick={() => handleIndexSetIntoMossDb()}
                    disabled={Boolean(indexingState)}
                    className="arena-btn-cyan px-2.5 py-1 text-[10px] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                    title="Download & index card art hashes for this set locally for instant exact-printing matching (great for Basic Lands!)"
                  >
                    {indexingState ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Database className="w-3 h-3" />
                    )}
                    {indexingState
                      ? `${indexingState.setCode} ${indexingState.done}/${indexingState.total || '…'}`
                      : 'INDEX SET'}
                  </button>
                </div>

                {indexingState && indexingState.total > 0 && (
                  <div className="w-full h-1.5 rounded-full bg-[#dec792] overflow-hidden">
                    <div
                      className="h-full bg-[#2f6e3a] transition-all duration-150"
                      style={{
                        width: `${Math.min(100, Math.round((indexingState.done / indexingState.total) * 100))}%`,
                      }}
                    />
                  </div>
                )}
                {indexError && <div className="text-[10px] font-semibold text-[#9e2a1e]">{indexError}</div>}
              </div>
                </div>
              )}
            </div>

            {/* Collapsible Manual Fallback (2-Line Bottom Code Lookup + Name Search) */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setManualLookupOpen((v) => !v)}
                aria-expanded={manualLookupOpen || Boolean(scanFeedback)}
                className="w-full parch-inset px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#fff7df] transition-colors cursor-pointer"
              >
                <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-[#7a5428]" />
                  <span>Manual Lookup (2-Line Bottom Code or Card Name)</span>
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-[#5a4325] transition-transform ${
                    manualLookupOpen || Boolean(scanFeedback) ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {(manualLookupOpen || Boolean(scanFeedback)) && (
                <div className="space-y-2.5">
                  {/* 2-Line Bottom-of-Card Exact Printing Lookup (matches the 2 lines on the bottom-left of MTG cards) */}
                  <form onSubmit={handleBottomTwoLineLookup} className="parch-inset p-3 space-y-2 border-2 border-[#8a6518]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  EXACT PRINTING — 2 BOTTOM-LEFT CARD LINES
                </span>
                <span className="text-[10px] font-mono-num text-[#5a4325]">
                  e.g. Line 1: <strong className="text-[#2a1c0d]">L 0278</strong> / Line 2: <strong className="text-[#2a1c0d]">BLB • EN</strong>
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <div className="sm:col-span-5">
                  <label className="block text-[9px] font-arena font-bold uppercase text-[#5a4325] mb-0.5">
                    LINE 1 (COLLECTOR # / RARITY)
                  </label>
                  <input
                    type="text"
                    value={bottomLine1}
                    onChange={(e) => {
                      setBottomLine1(e.target.value);
                      setBottomLookupError(null);
                    }}
                    placeholder="0278  or  M 0255"
                    className="parch-input w-full px-2.5 py-1.5 text-xs font-mono-num font-bold uppercase"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[9px] font-arena font-bold uppercase text-[#5a4325] mb-0.5">
                    LINE 2 (SET CODE / LANG)
                  </label>
                  <input
                    type="text"
                    value={bottomLine2}
                    onChange={(e) => {
                      setBottomLine2(e.target.value.toUpperCase());
                      setBottomLookupError(null);
                    }}
                    placeholder={preferredSet ? `${preferredSet} (locked)` : 'BLB  or  BLB EN'}
                    className="parch-input w-full px-2.5 py-1.5 text-xs font-mono-num font-bold uppercase"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="submit"
                    disabled={scanning}
                    className="w-full arena-btn-primary py-1.5 px-2.5 text-[11px] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    FIND EXACT
                  </button>
                </div>
              </div>
              {bottomLookupError && (
                <div className="text-[11px] font-semibold text-[#9e2a1e]">{bottomLookupError}</div>
              )}
            </form>

            {/* OCR Readout & Quick Tweak Bar */}
            <form onSubmit={handleManualSearch} className="parch-inset p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1 font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                <span>OCR READOUT / QUICK TWEAK</span>
                <div className="flex flex-wrap items-center gap-1.5 font-mono-num">
                  {detectedSignals?.setCode && (
                    <span className="px-1.5 py-0.2 rounded bg-[#dce8f5] text-[#1d3c5c]">
                      Set: {detectedSignals.setCode}
                    </span>
                  )}
                  {detectedSignals?.collectorNumber && (
                    <span className="px-1.5 py-0.2 rounded bg-[#dce8f5] text-[#1d3c5c]">
                      #{detectedSignals.collectorNumber}
                    </span>
                  )}
                  {detectedSignals?.year && (
                    <span className="px-1.5 py-0.2 rounded bg-[#ead9b1] text-[#4a2c0c]">
                      {detectedSignals.year}
                    </span>
                  )}
                  {detectedSignals?.artist && (
                    <span className="px-1.5 py-0.2 rounded bg-[#ead9b1] text-[#4a2c0c] truncate max-w-[140px]">
                      {detectedSignals.artist}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualCorrection}
                  onChange={(e) => setManualCorrection(e.target.value)}
                  placeholder='Tweak name or type code (e.g. "BLB 278" or "Forest set:fdn")...'
                  className="parch-input flex-1 px-3 py-1.5 text-xs sm:text-sm"
                />
                <button
                  type="submit"
                  className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  Lookup
                </button>
              </div>
              {ocrDebug.bottom && (
                <div className="text-[10px] font-mono-num text-[#7c623d] truncate">
                  Raw footer OCR: {ocrDebug.bottom.replace(/\s+/g, ' ')}
                </div>
              )}
            </form>
                </div>
              )}
            </div>
          </div>

          {/* SECTION 3: Detected Card (immediately below Scan button on mobile; Right column on desktop) */}
          <div
            ref={detectedCardRef}
            className="order-2 lg:order-none lg:col-span-6 lg:col-start-7 lg:row-start-1 lg:row-span-2 flex flex-col gap-3"
          >
            {/* Physical Deck OR Whole-Collection Validator Live Verdict & Interactive Checklist */}
            {isDeckValidateMode && (() => {
              const pct =
                deckTotalExpected > 0
                  ? Math.round((deckTotalVerified / deckTotalExpected) * 100)
                  : 0;
              const fq = deckAuditFilter.trim().toLowerCase();
              const matchesFilter = (c: CardData) =>
                !fq ||
                c.name.toLowerCase().includes(fq) ||
                (c.setCode || '').toLowerCase().includes(fq) ||
                (c.collectorNumber || '').toLowerCase().includes(fq);
              const remainingEntries = deckMainEntries
                .filter((e) => (deckCheckedMap[e.card.id] || 0) < e.quantity && matchesFilter(e.card))
                .sort((a, b) => a.card.name.localeCompare(b.card.name));
              const verifiedEntries = deckMainEntries
                .filter((e) => (deckCheckedMap[e.card.id] || 0) > 0 && matchesFilter(e.card))
                .sort((a, b) => a.card.name.localeCompare(b.card.name));
              const unexpectedFiltered = deckUnexpected.filter((u) => matchesFilter(u.card));
              const remainingCount = deckTotalExpected - deckTotalVerified;
              const unexpectedTotal = deckUnexpected.reduce((s, u) => s + u.count, 0);

              return (
                <div className="parch-inset p-3.5 space-y-2.5 border-2 border-[#2b5276]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#1d3c5c] flex items-center gap-1.5">
                      <ClipboardCheck className="w-4 h-4" />
                      {validateDeck ? 'DECK' : 'COLLECTION'} AUDIT: {deckTotalVerified} / {deckTotalExpected} ({pct}%)
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !deckSoundEnabled;
                          setDeckSoundEnabled(next);
                          if (next) unlockAudio();
                        }}
                        title={deckSoundEnabled ? 'Mute Deck Audit ping sound' : 'Enable Deck Audit ping sound'}
                        className={`px-2 py-0.5 rounded-[2px] border text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer ${
                          deckSoundEnabled
                            ? 'bg-[#dff2e1] border-[#2f6e3a] text-[#1d4a25]'
                            : 'bg-[#ead9b1] border-[#a9874f] text-[#5a4325]'
                        }`}
                      >
                        {deckSoundEnabled ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                        <span>{deckSoundEnabled ? 'Ping ON' : 'Muted'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeckCheckedMap({});
                          setDeckUnexpected([]);
                          setDeckLastVerdict(null);
                        }}
                        className="text-[11px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                      >
                        Reset Audit
                      </button>
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div className="w-full h-2 rounded-full bg-[#dec792] overflow-hidden border border-[#a9874f]">
                    <div
                      className="h-full bg-[#2f6e3a] transition-all duration-200"
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </div>

                  {/* Instant Visual Index Status Bar (~15ms closed-set Card Slinger matching!) */}
                  {auditIndexState.total > 0 && (
                    <div className="rounded-[3px] px-2.5 py-1.5 bg-[#fbf3dc] border border-[#a9874f]/80 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        {auditIndexState.indexing ? (
                          <>
                            <span className="font-semibold text-[#1d3c5c] flex items-center gap-1.5">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Indexing visuals for ~15ms matching ({auditIndexState.cached}/{auditIndexState.total})…
                            </span>
                            <button
                              type="button"
                              onClick={stopAuditPreIndex}
                              className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                            >
                              Pause
                            </button>
                          </>
                        ) : auditIndexState.cached >= auditIndexState.total ? (
                          <span className="font-semibold text-[#1d4a25] flex items-center gap-1.5">
                            <Zap className="w-3.5 h-3.5 text-[#2f6e3a]" />
                            Instant Visual Ready ({auditIndexState.cached}/{auditIndexState.total} cached — zero OCR lag!)
                          </span>
                        ) : (
                          <>
                            <span className="font-semibold text-[#4a2c0c] flex items-center gap-1">
                              <Zap className="w-3.5 h-3.5 text-[#8a5a14]" />
                              Visual Cache: {auditIndexState.cached}/{auditIndexState.total}
                            </span>
                            <button
                              type="button"
                              onClick={() => void startAuditPreIndex(auditUniqueCards)}
                              className="px-2 py-0.5 rounded-[2px] bg-[#2b5276] hover:bg-[#1d3c5c] text-white text-[10px] font-arena font-bold cursor-pointer"
                            >
                              Pre-Index All (10× Faster)
                            </button>
                          </>
                        )}
                      </div>
                      {auditIndexState.indexing && (
                        <div className="w-full h-1.5 rounded-full bg-[#dec792] overflow-hidden">
                          <div
                            className="h-full bg-[#2b5276] transition-all duration-150"
                            style={{
                              width: `${Math.min(100, Math.round((auditIndexState.cached / auditIndexState.total) * 100))}%`,
                            }}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Live Verdict Banner for Last Scanned Card */}
                  {deckLastVerdict && (
                    <div
                      className={`rounded-[3px] px-3 py-2 border text-xs font-semibold flex items-center justify-between gap-2 ${
                        deckLastVerdict.status === 'exact'
                          ? 'bg-[#dff2e1] border-[#2f6e3a] text-[#1d4a25]'
                          : deckLastVerdict.status === 'alt-printing'
                            ? 'bg-[#dce8f5] border-[#2b5276] text-[#1d3c5c]'
                            : deckLastVerdict.status === 'already-checked'
                              ? 'bg-[#f8e6c8] border-[#b07d2b] text-[#5a3208]'
                              : 'bg-[#f8d7d0] border-[#9e2a1e] text-[#7a1b12]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">
                          {deckLastVerdict.card.name} ({deckLastVerdict.card.setCode} #{deckLastVerdict.card.collectorNumber})
                        </div>
                        <div className="text-[11px]">{deckLastVerdict.message}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onInspectCard(deckLastVerdict.card, 'printings')}
                        className="px-2 py-1 rounded-[2px] bg-white/70 hover:bg-white text-[10px] font-bold shrink-0 cursor-pointer"
                      >
                        Inspect
                      </button>
                    </div>
                  )}

                  {/* 3 Audit Tabs: Remaining / Verified / Unexpected */}
                  <div className="grid grid-cols-3 gap-1 bg-[#e6d5ad] p-0.5 rounded-[3px] border border-[#a9874f]">
                    <button
                      type="button"
                      onClick={() => setDeckAuditTab('remaining')}
                      className={`py-1.5 text-[10px] font-arena font-bold rounded-[2px] cursor-pointer ${
                        deckAuditTab === 'remaining'
                          ? 'bg-[#2a1c0d] text-[#f3dc8f]'
                          : 'text-[#4a2c0c] hover:text-[#2a1606]'
                      }`}
                    >
                      Missing ({remainingCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeckAuditTab('verified')}
                      className={`py-1.5 text-[10px] font-arena font-bold rounded-[2px] cursor-pointer ${
                        deckAuditTab === 'verified'
                          ? 'bg-[#2f6e3a] text-white'
                          : 'text-[#4a2c0c] hover:text-[#2a1606]'
                      }`}
                    >
                      Verified ({deckTotalVerified})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeckAuditTab('unexpected')}
                      className={`py-1.5 text-[10px] font-arena font-bold rounded-[2px] cursor-pointer ${
                        deckAuditTab === 'unexpected'
                          ? 'bg-[#9e2a1e] text-white'
                          : 'text-[#4a2c0c] hover:text-[#2a1606]'
                      }`}
                    >
                      {validateDeck ? 'Not In Deck' : 'Not Logged'} ({unexpectedTotal})
                    </button>
                  </div>

                  {/* Quick filter for large collections/decks */}
                  {deckMainEntries.length > 25 && (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#7a5428] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={deckAuditFilter}
                        onChange={(e) => setDeckAuditFilter(e.target.value)}
                        placeholder={`Filter ${auditLabel.toLowerCase()} list (name, set, #)...`}
                        className="parch-input w-full pl-8 pr-2.5 py-1 text-xs"
                      />
                    </div>
                  )}

                  {/* Checklist Body */}
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                    {deckAuditTab === 'remaining' ? (
                      remainingEntries.length === 0 ? (
                        <div className="py-5 text-center text-xs font-bold text-[#1d4a25]">
                          {fq
                            ? 'No missing cards match that filter.'
                            : `All ${deckTotalExpected} cards in "${auditLabel}" are verified!`}
                        </div>
                      ) : (
                        <>
                          {remainingEntries.slice(0, 80).map((entry) => {
                            const checked = deckCheckedMap[entry.card.id] || 0;
                            return (
                              <div
                                key={entry.card.id}
                                className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2.5 py-1.5 text-xs"
                              >
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(entry.card, 'printings')}
                                  className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                                >
                                  <span className="font-mono-num text-[11px] font-bold text-[#7a5414] shrink-0">
                                    {checked}/{entry.quantity}
                                  </span>
                                  <span className="font-semibold text-[#2a1606] truncate">
                                    {entry.card.name}
                                  </span>
                                  <span className="text-[10px] font-mono-num text-[#5a4325] shrink-0">
                                    {entry.card.setCode} #{entry.card.collectorNumber}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeckCheckedMap((prev) => ({
                                      ...prev,
                                      [entry.card.id]: Math.min(entry.quantity, (prev[entry.card.id] || 0) + 1),
                                    }));
                                    playAuditPing('exact');
                                  }}
                                  title="Manually check off 1 copy"
                                  className="px-2 py-0.5 rounded-[2px] bg-[#dff2e1] hover:bg-[#c5e8c9] border border-[#2f6e3a] text-[#1d4a25] text-[10px] font-bold cursor-pointer shrink-0"
                                >
                                  ✓ Check
                                </button>
                              </div>
                            );
                          })}
                          {remainingEntries.length > 80 && (
                            <div className="py-1.5 text-center text-[10px] italic text-[#5a4325]">
                              Showing 80 of {remainingEntries.length} remaining — type above to filter.
                            </div>
                          )}
                        </>
                      )
                    ) : deckAuditTab === 'verified' ? (
                      verifiedEntries.length === 0 ? (
                        <div className="py-5 text-center text-xs italic text-[#5a4325]">
                          Scan cards to check them off here.
                        </div>
                      ) : (
                        verifiedEntries.slice(0, 80).map((entry) => {
                          const checked = deckCheckedMap[entry.card.id] || 0;
                          return (
                            <div
                              key={entry.card.id}
                              className="flex items-center justify-between gap-2 bg-[#dff2e1]/75 border border-[#2f6e3a]/60 rounded-[2px] px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />
                                <span className="font-mono-num text-[11px] font-bold text-[#1d4a25] shrink-0">
                                  {checked}/{entry.quantity}
                                </span>
                                <span className="font-semibold text-[#2a1606] truncate">
                                  {entry.card.name}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setDeckCheckedMap((prev) => ({
                                    ...prev,
                                    [entry.card.id]: Math.max(0, (prev[entry.card.id] || 0) - 1),
                                  }))
                                }
                                className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer shrink-0"
                              >
                                Undo
                              </button>
                            </div>
                          );
                        })
                      )
                    ) : unexpectedFiltered.length === 0 ? (
                      <div className="py-5 text-center text-xs italic text-[#5a4325]">
                        No unexpected cards scanned so far!
                      </div>
                    ) : (
                      unexpectedFiltered.map((u) => (
                        <div
                          key={u.card.id}
                          className="flex items-center justify-between gap-2 bg-[#f8d7d0]/80 border border-[#9e2a1e]/60 rounded-[2px] px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => onInspectCard(u.card, 'printings')}
                            className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                          >
                            <span className="font-mono-num font-bold text-[#7a1b12]">×{u.count}</span>
                            <span className="font-semibold text-[#2a1606] truncate">{u.card.name}</span>
                            <span className="text-[10px] font-mono-num text-[#5a4325] shrink-0">
                              {u.card.setCode} #{u.card.collectorNumber}
                            </span>
                          </button>
                          <div className="flex items-center gap-2 shrink-0">
                            {validateCollection && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await onAddCollection(u.card, false, 0);
                                  setDeckCheckedMap((prev) => ({
                                    ...prev,
                                    [u.card.id]: (prev[u.card.id] || 0) + 1,
                                  }));
                                  setDeckUnexpected((prev) => prev.filter((item) => item.card.id !== u.card.id));
                                }}
                                className="px-2 py-0.5 rounded-[2px] bg-[#2f6e3a] text-white text-[10px] font-bold cursor-pointer"
                              >
                                + Add
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setDeckUnexpected((prev) => prev.filter((item) => item.card.id !== u.card.id))
                              }
                              className="text-[10px] font-bold text-[#7a1b12] hover:underline cursor-pointer"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Best Match Panel (Mobile-First Horizontal Card + Huge Thumb Confirm & Next Buttons) */}
            <div
              className={`parch-inset p-3 sm:p-3.5 space-y-2.5 border-2 transition-colors ${
                bestMatchValueHit
                  ? 'border-[#b8861d] ring-2 ring-[#f3dc8f] bg-[#fff7dc]'
                  : awaitingConfirm && bestMatch
                    ? 'border-[#2f6e3a] ring-2 ring-[#2f6e3a]/35 bg-[#f9f4df]'
                    : 'border-[#a9874f]'
              }`}
            >
              {bestMatchValueHit && bestMatch && (
                <div
                  className={`rounded-[3px] px-3 py-2 border-2 flex items-center justify-between gap-2 shadow-sm ${
                    bestMatchValueHit.tier === 'huge'
                      ? 'bg-gradient-to-r from-[#fff0a6] via-[#f3c64f] to-[#fff0a6] border-[#7a4b06] text-[#2a1606]'
                      : 'bg-[#f8e7b0] border-[#9c7216] text-[#3a2206]'
                  }`}
                >
                  <div className="flex items-center gap-2 font-arena text-xs font-black tracking-wider">
                    <DollarSign className="w-4 h-4 text-[#1e6e2e] shrink-0" />
                    <span>
                      {bestMatchValueHit.tier === 'huge' ? 'HUGE MONEY CARD!' : 'HIGH-VALUE HIT!'}
                    </span>
                  </div>
                  <span className="font-mono-num text-sm font-black text-[#145922]">
                    {formatUsd(bestMatchValueHit.price)}
                    {bestMatchValueHit.isFoilOnly ? ' (Foil)' : ''}
                  </span>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-1.5">
                <span className="font-arena text-xs font-bold tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                  {awaitingConfirm && bestMatch ? 'READY TO ADD' : 'DETECTED CARD'}
                  {isLandMode && (
                    <span className="px-1.5 py-0.5 rounded-[2px] text-[9px] bg-[#2f6e3a] text-white">
                      BASIC LAND
                    </span>
                  )}
                </span>
                {bestReason && (
                  <span className="text-[10px] sm:text-[11px] px-2 py-0.5 rounded-[2px] bg-[#e3edf7] border border-[#2b5276] text-[#1d3c5c] font-semibold truncate max-w-[180px] sm:max-w-[260px]">
                    {bestReason}
                  </span>
                )}
              </div>

              {scanFeedback && (
                <div className="rounded-[2px] bg-[#f8e6c8] border border-[#b07d2b] px-2.5 py-2 text-xs font-semibold text-[#5a3208] flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9e2a1e]" />
                  <span>{scanFeedback}</span>
                </div>
              )}

              {bestMatch ? (
                <div className="space-y-2.5">
                  {/* Compact Horizontal Card Header (stays sleek & thumb-friendly on phones!) */}
                  <div className="flex flex-row items-start gap-3">
                    <div
                      onClick={() => onInspectCard(bestMatch, 'details')}
                      className="w-20 sm:w-28 rounded-lg overflow-hidden aspect-[488/680] border-2 border-[#5c4318] shadow-md cursor-pointer hover:border-[#c9a24a] transition-colors shrink-0"
                    >
                      {bestMatch.imageNormal ? (
                        <img
                          src={bestMatch.imageNormal}
                          alt={bestMatch.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full bg-[#1f130a] text-[#f3dc8f] flex items-center justify-center p-1.5 text-center text-[10px] font-bold">
                          {bestMatch.name}
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="font-arena font-black text-base sm:text-lg text-[#2a1606] leading-tight">
                        {bestMatch.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="plaque-gilt px-2 py-0.5 text-[11px] font-mono-num font-bold uppercase">
                          {bestMatch.setCode} #{bestMatch.collectorNumber}
                        </span>
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#dff2e1] border border-[#2f6e3a] text-[#1d4a25] text-xs font-mono-num font-bold">
                          {formatUsd(bestMatch.priceUsd ?? bestMatch.priceUsdFoil)}
                        </span>
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] text-[#4a2c0c] text-[11px] font-mono-num">
                          Own: <strong>{getOwnershipSummary(bestMatch, collection).anyPrintingTotal}</strong>
                        </span>
                      </div>
                      <div className="text-[11px] text-[#5a4325] truncate">
                        {bestMatch.setName}
                        {bestMatch.artist ? ` • ${bestMatch.artist}` : ''}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onInspectCard(bestMatch, 'printings')}
                          className="text-[11px] font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          Switch Printing
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Single Card Mode Paid Input */}
                  {scanWorkflow === 'single' && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <div className="relative flex-1">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                            $
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={scanUseMarket}
                            value={scanUseMarket ? '' : scanPaidInput}
                            onChange={(e) => {
                              setScanPaidInput(e.target.value);
                              setScanPaidError(null);
                            }}
                            placeholder={scanUseMarket ? 'Auto: Market' : 'Paid for this card *'}
                            className={`parch-input w-full pl-6 pr-2 py-2 sm:py-1 text-xs font-mono-num font-bold ${
                              scanPaidError ? 'ring-2 ring-[#9e2a1e]' : ''
                            }`}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setScanUseMarket(false);
                            setScanPaidInput('0');
                            setScanPaidError(null);
                          }}
                          className="px-2.5 py-2 sm:py-1 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-xs font-bold text-[#2a1c0d] cursor-pointer shrink-0"
                        >
                          $0
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setScanUseMarket((v) => !v);
                            setScanPaidError(null);
                          }}
                          className={`px-2.5 py-2 sm:py-1 rounded-[2px] border text-xs font-bold cursor-pointer shrink-0 ${
                            scanUseMarket
                              ? 'bg-[#2b5276] border-[#1d3c5c] text-white'
                              : 'bg-[#dce8f5] border-[#2b5276] text-[#1d3c5c]'
                          }`}
                        >
                          Mkt
                        </button>
                      </div>
                      {scanPaidError && (
                        <div className="text-[11px] font-semibold text-[#9e2a1e]">{scanPaidError}</div>
                      )}
                    </div>
                  )}

                  {/* BIG THUMB-FRIENDLY ONE-AT-A-TIME CONFIRM & NEXT BAR */}
                  <div className="flex items-stretch gap-2">
                    <button
                      type="button"
                      onClick={() => handleCardAction(bestMatch, false)}
                      className="flex-1 arena-btn-primary py-3.5 sm:py-2.5 px-3 text-sm sm:text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
                    >
                      {justAddedId === `${bestMatch.id}-n` ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <Plus className="w-4 h-4" />
                      )}
                      <span>
                        {isDeckBuildMode
                          ? `ADD TO DECK & NEXT${parsedBulkQty > 1 ? ` (+${parsedBulkQty})` : ''}`
                          : scanWorkflow === 'bulk'
                            ? `ADD & NEXT (+${parsedBulkQty})`
                            : 'ADD & NEXT'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCardAction(bestMatch, true)}
                      title="Add Foil copy and move to next card"
                      className="arena-btn-secondary px-3.5 sm:px-3 py-3.5 sm:py-2.5 text-xs flex items-center justify-center gap-1 cursor-pointer shrink-0"
                    >
                      <Sparkles className="w-4 h-4 text-[#f3dc8f]" />
                      <span>{scanWorkflow === 'bulk' && parsedBulkQty > 1 ? `★+${parsedBulkQty}` : 'FOIL'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => advanceToNextCard(false)}
                      title="Skip this card without adding and scan next card"
                      className="px-3 py-3.5 sm:py-2.5 rounded-[3px] border border-[#9e2a1e]/60 bg-[#f8e1dd] hover:bg-[#f2cbc4] text-[#752718] font-arena text-xs font-bold flex items-center justify-center gap-1 cursor-pointer shrink-0"
                    >
                      <X className="w-4 h-4" />
                      <span>SKIP</span>
                    </button>
                  </div>

                  {/* Compact Bulk Qty Presets (for stacking multiples like Basic Lands) */}
                  {scanWorkflow === 'bulk' && (
                    <div className="flex items-center gap-1.5 pt-0.5 overflow-x-auto no-scrollbar">
                      <span className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325] shrink-0">
                        Qty:
                      </span>
                      <input
                        type="number"
                        min="1"
                        max="999"
                        value={bulkQtyInput}
                        onChange={(e) => setBulkQtyInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && bestMatch) {
                            e.preventDefault();
                            handleCardAction(bestMatch, false);
                          }
                        }}
                        className="parch-input w-12 px-1.5 py-0.5 text-xs font-mono-num font-bold text-center shrink-0"
                      />
                      {[1, 2, 4, 10].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setBulkQtyInput(String(preset))}
                          className={`px-2 py-0.5 rounded-[2px] border text-[11px] font-mono-num font-bold cursor-pointer shrink-0 ${
                            parsedBulkQty === preset
                              ? 'bg-[#c9a24a] border-[#5a4012] text-[#2a1c0d]'
                              : 'bg-[#ead9b1] hover:bg-[#dec792] border-[#a9874f] text-[#4a2c0c]'
                          }`}
                        >
                          ×{preset}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-5 sm:py-7 text-center text-sm text-[#5a4325] space-y-1">
                  <ScanLine className="w-6 h-6 mx-auto text-[#8a6518]/70" />
                  <div className="font-semibold text-[#2a1c0d]">
                    {autoScan
                      ? 'Hold a card in the frame — it will scan automatically!'
                      : 'Hold a card in frame and tap SCAN.'}
                  </div>
                  <div className="text-xs italic">
                    Nothing is added until you tap <strong>ADD &amp; NEXT</strong> (zero double-counting).
                  </div>
                </div>
              )}

              {/* Inline Visual Printing Picker for ANY multi-printing card (Basic Lands, Sol Ring, Command Tower, etc.) */}
              {bestMatch && (isLandMode || hasMultiPrints) ? (
                <div className="pt-2 border-t border-[#a9874f]/60 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
                      <ImageIcon className="w-3 h-3 text-[#2f6e3a]" />
                      EXACT {bestMatch.name.toUpperCase()} PRINTINGS ({visibleLandCandidates.length})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <label className="flex items-center gap-1 text-[10px] font-semibold text-[#4a2c0c] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={landFullArtOnly}
                          onChange={(e) => setLandFullArtOnly(e.target.checked)}
                          className="accent-[#7a5428]"
                        />
                        Full-Art
                      </label>
                      <button
                        type="button"
                        onClick={() => handleLoadLandPrintingsBySet()}
                        disabled={scanning || artMatching}
                        className="px-2 py-0.5 rounded-[2px] border border-[#2b5276] bg-[#dce8f5] hover:bg-[#c5dcf2] text-[10px] font-bold text-[#1d3c5c] cursor-pointer"
                        title="Fetch printings matching the filter below & rank by Art + Frame + Set Symbol"
                      >
                        Match Printing
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={landFilter}
                    onChange={(e) => setLandFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleLoadLandPrintingsBySet();
                      }
                    }}
                    placeholder="Filter by set code (BLB, CMM), #, artist, or year — press Enter to fetch..."
                    className="parch-input w-full px-2.5 py-1 text-xs"
                  />

                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                    {visibleLandCandidates.slice(0, 28).map(({ card: cand, artScore, matchBreakdown }) => {
                      const isSel = cand.id === bestMatch.id;
                      const scoreTitle = matchBreakdown
                        ? `Combined ${matchBreakdown.combined}% (Art ${matchBreakdown.art}% • Frame ${matchBreakdown.frame}% • Set Symbol ${matchBreakdown.symbol}%)`
                        : undefined;
                      return (
                        <div
                          key={cand.id}
                          title={scoreTitle}
                          onClick={() => {
                            setBestMatch(cand);
                            setBestReason(
                              artScore !== undefined
                                ? `Selected (${artScore}% match)`
                                : `Selected (${cand.setCode} #${cand.collectorNumber})`
                            );
                          }}
                          className={`rounded-[3px] p-1 border cursor-pointer transition-all flex flex-col gap-1 ${
                            isSel
                              ? 'bg-[#3b2413] border-[#f3dc8f] ring-1 ring-[#f3dc8f]'
                              : 'bg-[#1f130a]/85 border-[#6e5018] hover:border-[#c9a24a]'
                          }`}
                        >
                          <div
                            className={`relative rounded overflow-hidden bg-[#120b06] ${
                              isLandMode ? 'aspect-[4/3]' : 'aspect-[488/680]'
                            }`}
                          >
                            <img
                              src={
                                isLandMode
                                  ? cand.artCrop || cand.imageSmall || cand.imageNormal
                                  : cand.imageSmall || cand.imageNormal
                              }
                              alt={`${cand.name} (${cand.setCode})`}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                            {artScore !== undefined && (
                              <span className="absolute top-0.5 right-0.5 px-1 py-0.2 rounded bg-black/80 text-[9px] font-mono-num font-bold text-[#a3f0ae]">
                                {artScore}%
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono-num">
                            <span className="text-[#f3dc8f] font-bold truncate">
                              {cand.setCode} #{cand.collectorNumber}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setBestMatch(cand);
                                handleCardAction(cand, false);
                              }}
                              className="px-1.5 py-0.2 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white font-bold cursor-pointer shrink-0"
                              title={scanWorkflow === 'bulk' ? `Queue +${parsedBulkQty}` : 'Add +1'}
                            >
                              +{scanWorkflow === 'bulk' ? parsedBulkQty : 1}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : candidates.length > 1 ? (
                <div className="pt-2 border-t border-[#a9874f]/60 space-y-1.5">
                  <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                    OTHER MATCHES
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 max-h-32 overflow-y-auto">
                    {candidates.slice(1, 6).map(({ card: cand }) => (
                      <div
                        key={cand.id}
                        className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2 py-1 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => setBestMatch(cand)}
                          className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                        >
                          <img
                            src={cand.imageSmall || cand.imageNormal}
                            alt={cand.name}
                            className="w-6 h-8 rounded object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-[#2a1c0d] font-semibold truncate">{cand.name}</div>
                            <div className="text-[11px] font-mono-num text-[#5a4325]">
                              {cand.setCode} #{cand.collectorNumber}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCardAction(cand, false)}
                          className="px-2 py-1 rounded-[2px] text-[10px] font-mono-num font-bold bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white shrink-0 cursor-pointer"
                        >
                          +1
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            {/* PHYSICAL DECK BUILD QUEUE (in Deck Build Mode) OR BULK LOT QUEUE (in Bulk Mode) OR SESSION HISTORY (in Single Mode) */}
            {isDeckBuildMode ? (
              <div ref={bulkQueueSectionRef} className="parch-inset p-3.5 space-y-2.5 flex-1 flex flex-col">
                <div className="flex items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-1.5">
                  <span className="text-[11px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                    {buildPhysicalDeckTarget ? 'SCANNED CARDS TO ADD' : 'PHYSICAL DECK BUILD QUEUE'}
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-mono-num font-black ${
                        existingTargetDeckCount + bulkTotalCards === 100
                          ? 'text-[#2f6e3a]'
                          : existingTargetDeckCount + bulkTotalCards > 100
                            ? 'text-[#9e2a1e]'
                            : 'text-[#2b5276]'
                      }`}
                    >
                      {existingTargetDeckCount + bulkTotalCards} / 100
                    </span>
                    {bulkQueue.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setBulkQueue([]);
                          setDeckBuildDuplicateNotice(null);
                        }}
                        className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar + Deck Name */}
                <div className="space-y-2">
                  <div className="h-2 rounded-full bg-[#e6d5ad] border border-[#a9874f] overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        existingTargetDeckCount + bulkTotalCards === 100
                          ? 'bg-[#2f6e3a]'
                          : existingTargetDeckCount + bulkTotalCards > 100
                            ? 'bg-[#9e2a1e]'
                            : 'bg-[#2b5276]'
                      }`}
                      style={{
                        width: `${Math.min(100, existingTargetDeckCount + bulkTotalCards)}%`,
                      }}
                    />
                  </div>

                  {buildPhysicalDeckTarget ? (
                    <div className="rounded-[2px] bg-[#f3e5c0] border border-[#a9874f] px-2.5 py-1.5 text-xs text-[#2a1c0d] flex items-center justify-between gap-2">
                      <span className="font-bold truncate">
                        Adding to: {buildPhysicalDeckTarget.name}
                      </span>
                      <span className="font-mono-num text-[11px] text-[#5a4325] shrink-0">
                        {existingTargetDeckCount} + {bulkTotalCards} new
                      </span>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] mb-0.5">
                        PHYSICAL DECK NAME
                      </label>
                      <input
                        type="text"
                        value={deckBuildName}
                        onChange={(e) => {
                          setDeckBuildName(e.target.value);
                          setDeckBuildNameEdited(true);
                        }}
                        placeholder="Auto-filled when you scan a Commander..."
                        className="parch-input w-full px-2.5 py-1 text-xs font-bold"
                      />
                    </div>
                  )}

                  {/* Active Commander Indicator */}
                  {(() => {
                    const queuedCmdrs = bulkQueue.filter((it) => it.isCommander);
                    const existingCmdrs = (buildPhysicalDeckTarget?.cards || []).filter(
                      (c) => !c.isMaybeboard && c.isCommander
                    );
                    const allCmdrNames = [
                      ...existingCmdrs.map((c) => c.card.name),
                      ...queuedCmdrs.map((c) => c.card.name),
                    ];
                    return (
                      <div className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded-[2px] bg-[#efe2be] border border-[#c9a24a]/80">
                        <span className="flex items-center gap-1 font-bold text-[#4a2c0c] truncate">
                          <Crown className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                          {allCmdrNames.length > 0 ? (
                            <span className="truncate">{allCmdrNames.join(' + ')}</span>
                          ) : (
                            <span className="italic font-normal text-[#6e5018]">
                              Scan a Legendary Creature (auto-sets Commander) or click ★ below
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })()}
                </div>

                {/* Singleton Duplicate Guard Warning */}
                {deckBuildDuplicateNotice && (
                  <div className="rounded-[2px] bg-[#f8e6c8] border border-[#b07d2b] px-2.5 py-1.5 text-[11px] text-[#5a3208] flex items-center justify-between gap-2">
                    <span className="font-semibold">
                      <strong>{deckBuildDuplicateNotice.card.name}</strong> is already in{' '}
                      {deckBuildDuplicateNotice.source === 'queue' ? 'this scan queue' : 'this deck'} (Commander singleton).
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          queueBulkCard(
                            deckBuildDuplicateNotice.card,
                            deckBuildDuplicateNotice.isFoil,
                            1,
                            true
                          );
                        }}
                        className="px-1.5 py-0.5 rounded-[2px] bg-[#b07d2b] hover:bg-[#8a5e18] text-white font-arena text-[10px] font-bold cursor-pointer"
                      >
                        Add Anyway
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeckBuildDuplicateNotice(null)}
                        className="p-0.5 text-[#5a3208] hover:text-black cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}

                {bulkQueue.length === 0 ? (
                  <div className="py-5 text-center text-xs italic text-[#5a4325] space-y-1">
                    <div>Scan each card of your physical deck — Quick Sling auto-queues cards as you drop them!</div>
                    <div>
                      Basic lands stack automatically; singleton duplicates are caught so you never double-scan.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                    {bulkQueue.map((item) => {
                      const eligibleCmdr = canBeCommander(item.card);
                      return (
                        <div
                          key={item.key}
                          className={`flex items-center justify-between gap-2 border rounded-[2px] px-2 py-1 text-xs ${
                            item.isCommander
                              ? 'bg-[#2a1c0d] border-[#f3dc8f] text-[#f0e4c6]'
                              : 'bg-[#fbf3dc] border-[#a9874f] text-[#2a1c0d]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <img
                              src={item.card.imageSmall || item.card.imageNormal}
                              alt={item.card.name}
                              className="w-5 h-7 rounded object-cover shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold truncate flex items-center gap-1">
                                {item.isCommander && (
                                  <Crown className="w-3 h-3 text-[#f3dc8f] shrink-0" />
                                )}
                                <span className="truncate">{item.card.name}</span>
                                {item.isFoil && <span className="text-[#c9a24a]">★</span>}
                              </div>
                              <div
                                className={`text-[10px] font-mono-num ${
                                  item.isCommander ? 'text-[#e6d5ad]' : 'text-[#5a4325]'
                                }`}
                              >
                                {item.card.setCode} #{item.card.collectorNumber}
                                {item.isCommander ? ' • Commander' : ''}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {eligibleCmdr && (
                              <button
                                type="button"
                                onClick={() => toggleBulkItemCommander(item.key)}
                                title={
                                  item.isCommander
                                    ? 'Unmark as Commander'
                                    : 'Set as Commander'
                                }
                                className={`p-1 rounded-[2px] border cursor-pointer ${
                                  item.isCommander
                                    ? 'bg-[#c9a24a] border-[#fff0b8] text-[#2a1c0d]'
                                    : 'bg-[#ead9b1] hover:bg-[#dec792] border-[#a9874f] text-[#5a4325]'
                                }`}
                              >
                                <Crown className="w-3 h-3" />
                              </button>
                            )}
                            {!item.isCommander && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => adjustBulkItemQty(item.key, -1)}
                                  className="w-5 h-5 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] border border-[#a9874f] text-[#2a1c0d] flex items-center justify-center cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <input
                                  type="number"
                                  min="1"
                                  max="99"
                                  value={item.quantity}
                                  onChange={(e) => {
                                    const n = parseInt(e.target.value, 10);
                                    if (Number.isFinite(n) && n >= 1) {
                                      setBulkItemExactQty(item.key, n);
                                    }
                                  }}
                                  className="parch-input w-10 px-1 py-0.5 text-center font-mono-num font-bold text-xs text-[#2a1c0d]"
                                />
                                <button
                                  type="button"
                                  onClick={() => adjustBulkItemQty(item.key, 1)}
                                  className="w-5 h-5 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white flex items-center justify-center cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => adjustBulkItemQty(item.key, -item.quantity)}
                              className={`p-1 cursor-pointer ${
                                item.isCommander
                                  ? 'text-[#f0e4c6] hover:text-[#ff9c92]'
                                  : 'text-[#7c623d] hover:text-[#9e2a1e]'
                              }`}
                              title="Remove from deck queue"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Collection Sync + Optional Cost + Save Physical Deck */}
                <div className="mt-auto pt-2 border-t border-[#a9874f]/60 space-y-2">
                  <div className="space-y-1">
                    <label className="block text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                      COLLECTION SYNC
                    </label>
                    <select
                      value={deckBuildSync}
                      onChange={(e) =>
                        setDeckBuildSync(e.target.value as 'ensure' | 'add-all' | 'none')
                      }
                      className="parch-input w-full px-2 py-1 text-xs font-semibold"
                    >
                      <option value="ensure">
                        Sync missing copies to Collection (Recommended — avoids double-counting)
                      </option>
                      <option value="add-all">
                        Add all scanned cards as new copies to Collection (+{bulkTotalCards})
                      </option>
                      <option value="none">
                        Deck only (all cards are already in my Collection)
                      </option>
                    </select>
                  </div>

                  {deckBuildSync !== 'none' && (
                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                          $
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={bulkTotalPriceInput}
                          onChange={(e) => {
                            setBulkTotalPriceInput(e.target.value);
                            setBulkError(null);
                          }}
                          placeholder="Optional total paid for deck (leave blank to skip)"
                          className="parch-input w-full pl-6 pr-2 py-1 text-xs font-mono-num font-bold"
                        />
                      </div>
                    </div>
                  )}

                  {bulkError && (
                    <div className="text-[11px] font-semibold text-[#9e2a1e]">{bulkError}</div>
                  )}

                  <button
                    type="button"
                    onClick={handleFinishDeckBuildCommit}
                    disabled={bulkTotalCards === 0 || bulkSubmitting}
                    className="w-full arena-btn-primary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    {bulkSubmitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    {buildPhysicalDeckTarget
                      ? `ADD ${bulkTotalCards} SCANNED CARD${bulkTotalCards === 1 ? '' : 'S'} TO DECK (${existingTargetDeckCount + bulkTotalCards}/100)`
                      : `SAVE PHYSICAL DECK (${bulkTotalCards} CARD${bulkTotalCards === 1 ? '' : 'S'})`}
                  </button>
                </div>
              </div>
            ) : scanWorkflow === 'bulk' ? (
              <div ref={bulkQueueSectionRef} className="parch-inset p-3.5 space-y-2.5 flex-1 flex flex-col">
                <div className="flex items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-1.5">
                  <span className="text-[11px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                    BULK LOT QUEUE
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono-num font-bold text-[#2f6e3a]">
                      {bulkTotalCards} card{bulkTotalCards === 1 ? '' : 's'}
                    </span>
                    {bulkQueue.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setBulkQueue([])}
                        className="text-[10px] font-bold text-[#9e2a1e] hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {bulkSuccessBanner && (
                  <div className="rounded-[2px] bg-[#dff2e1] border border-[#2f6e3a] px-2.5 py-1.5 text-xs font-semibold text-[#1d4a25] flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>{bulkSuccessBanner}</span>
                  </div>
                )}

                {bulkQueue.length === 0 ? (
                  <div className="py-5 text-center text-xs italic text-[#5a4325] space-y-1">
                    <div>Scan &amp; queue all the cards in your bulk lot first.</div>
                    <div>
                      Then enter the <strong className="text-[#2a1c0d]">Total Paid</strong> below to divide it evenly across every card!
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                    {bulkQueue.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2 py-1 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <img
                            src={item.card.imageSmall || item.card.imageNormal}
                            alt={item.card.name}
                            className="w-5 h-7 rounded object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-[#2a1c0d] font-semibold truncate">
                              {item.card.name}
                              {item.isFoil && <span className="text-[#8a5a14] ml-1">★</span>}
                            </div>
                            <div className="text-[10px] font-mono-num text-[#5a4325]">
                              {item.card.setCode} #{item.card.collectorNumber}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => adjustBulkItemQty(item.key, -1)}
                            className="w-5 h-5 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] border border-[#a9874f] text-[#2a1c0d] flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min="1"
                            max="999"
                            value={item.quantity}
                            onChange={(e) => {
                              const n = parseInt(e.target.value, 10);
                              if (Number.isFinite(n) && n >= 1) {
                                setBulkItemExactQty(item.key, n);
                              }
                            }}
                            className="parch-input w-11 px-1 py-0.5 text-center font-mono-num font-bold text-xs text-[#2a1c0d]"
                            title="Type exact quantity for this queued card"
                          />
                          <button
                            type="button"
                            onClick={() => adjustBulkItemQty(item.key, 1)}
                            className="w-5 h-5 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => adjustBulkItemQty(item.key, -item.quantity)}
                            className="p-1 text-[#7c623d] hover:text-[#9e2a1e] cursor-pointer"
                            title="Remove from queue"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Bulk Price Split Footer */}
                <div className="mt-auto pt-2 border-t border-[#a9874f]/60 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                      TOTAL PAID FOR BULK LOT ($)
                    </label>
                    {bulkPerCardPreview !== null && (
                      <span className="text-[11px] font-mono-num font-bold text-[#2b5276]">
                        {formatUsd(parsedBulkTotalPrice)} ÷ {bulkTotalCards} ={' '}
                        <span className="text-[#2f6e3a]">
                          ${bulkPerCardPreview < 0.01 && bulkPerCardPreview > 0
                            ? bulkPerCardPreview.toFixed(4)
                            : bulkPerCardPreview.toFixed(2)}
                          /card
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                        $
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={bulkTotalPriceInput}
                        onChange={(e) => {
                          setBulkTotalPriceInput(e.target.value);
                          setBulkError(null);
                        }}
                        placeholder="e.g. 25.00"
                        className={`parch-input w-full pl-6 pr-2 py-1.5 text-sm font-mono-num font-bold ${
                          bulkError ? 'ring-2 ring-[#9e2a1e]' : ''
                        }`}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setBulkTotalPriceInput('0');
                        setBulkError(null);
                      }}
                      className="arena-btn-secondary px-2.5 py-1.5 text-[11px] cursor-pointer shrink-0"
                    >
                      $0 Free Bulk
                    </button>
                  </div>

                  {bulkError && (
                    <div className="text-[11px] font-semibold text-[#9e2a1e]">{bulkError}</div>
                  )}

                  <button
                    type="button"
                    onClick={handleFinishBulkCommit}
                    disabled={bulkTotalCards === 0 || bulkSubmitting}
                    className="w-full arena-btn-primary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    {bulkSubmitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    FINISH &amp; ADD ALL ({bulkTotalCards} CARD{bulkTotalCards === 1 ? '' : 'S'}) TO COLLECTION
                  </button>
                </div>
              </div>
            ) : (
              /* Single Card Session History */
              <div className="parch-inset p-3.5 space-y-2 flex-1">
                <div className="flex items-center justify-between text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">
                  <span>ADDED THIS SESSION</span>
                  <span className="text-[#2f6e3a] font-mono-num font-bold">{sessionAdded.length}</span>
                </div>
                {sessionAdded.length === 0 ? (
                  <div className="py-5 text-center text-xs italic text-[#5a4325]">
                    Cards you add one-by-one will appear here with their individual paid price.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    {sessionAdded.map((item, idx) => (
                      <div
                        key={`${item.card.id}-${idx}`}
                        className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Check className="w-3.5 h-3.5 text-[#2f6e3a] shrink-0" />
                          <span className="text-[#2a1c0d] font-semibold truncate">{item.card.name}</span>
                          <span className="text-[11px] font-mono-num text-[#5a4325] shrink-0">
                            {item.card.setCode} #{item.card.collectorNumber}
                            {item.isFoil ? ' ★' : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 font-mono-num">
                          {item.paidUsd !== null && (
                            <span className="text-[11px] font-bold text-[#2b5276]">
                              {formatUsd(item.paidUsd)}
                            </span>
                          )}
                          <span className="text-[10px] text-[#5a4325]">{item.time}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Sticky Mobile Bottom Queue Bar (always reachable with thumb when cards are in bulk/deck stack!) */}
        {!isDeckValidateMode && scanWorkflow === 'bulk' && bulkTotalCards > 0 && (
          <div className="lg:hidden px-3 py-2.5 bg-[#1f130a] border-t-2 border-[#c9a24a] pb-safe flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0 text-xs text-[#f0e4c6]">
              <div className="font-arena font-bold text-[#f3dc8f] truncate">
                {isDeckBuildMode
                  ? `Deck Queue: ${existingTargetDeckCount + bulkTotalCards}/100`
                  : `Bulk Stack: ${bulkTotalCards} card${bulkTotalCards === 1 ? '' : 's'}`}
              </div>
              <div className="text-[11px] font-mono-num text-[#a3f0ae]">
                Market {formatUsd(bulkMarketTotal)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                bulkQueueSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="arena-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Layers className="w-3.5 h-3.5" />
              REVIEW &amp; SAVE ({bulkTotalCards})
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

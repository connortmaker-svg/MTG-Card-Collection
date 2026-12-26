import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Flame,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Swords,
  Target,
  TrendingDown,
  TrendingUp,
  Trophy,
  X,
} from 'lucide-react';
import { api } from '../../api';
import type {
  CommanderDeck,
  GauntletArchetypeInfo,
  GauntletArchetypeResult,
  GauntletCategoryId,
  GauntletCategoryInfo,
  GauntletJobStatus,
  GauntletSummary,
} from '../../types';
import { ColorIdentityPips } from '../common/ManaCost';
import { computeDeckCardSignature } from './DeckGauntletCard';

interface DeckGauntletModalProps {
  open: boolean;
  deck: CommanderDeck;
  onSaveReport?: (summary: GauntletSummary) => void | Promise<void>;
  onClose: () => void;
}

const STORAGE_PREFIX = 'mtg_gauntlet_report_v1:';

type SortMode = 'best' | 'worst' | 'category' | 'fastest';

function loadSavedReport(deckId: string): GauntletSummary | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + deckId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GauntletSummary;
    if (parsed && typeof parsed.powerScore === 'number' && Array.isArray(parsed.archetypes)) {
      return parsed;
    }
  } catch {
    // ignore corrupted storage
  }
  return null;
}

function saveReport(deckId: string, summary: GauntletSummary) {
  try {
    localStorage.setItem(STORAGE_PREFIX + deckId, JSON.stringify(summary));
  } catch {
    // ignore quota errors
  }
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function winRateColor(wr: number): string {
  if (wr >= 70) return 'text-[#1b6b3a]';
  if (wr >= 55) return 'text-[#287a45]';
  if (wr >= 45) return 'text-[#8a5d10]';
  if (wr >= 30) return 'text-[#b45309]';
  return 'text-[#a3221d]';
}

function winRateBarColor(wr: number): string {
  if (wr >= 70) return 'bg-emerald-600';
  if (wr >= 55) return 'bg-green-600';
  if (wr >= 45) return 'bg-amber-500';
  if (wr >= 30) return 'bg-orange-500';
  return 'bg-red-600';
}

function powerBadgeStyle(score: number): {
  bg: string;
  border: string;
  text: string;
  accent: string;
} {
  if (score >= 88) {
    return {
      bg: 'from-[#2e1042] via-[#4a1769] to-[#230b33]',
      border: 'border-[#c084fc]',
      text: 'text-[#f3e8ff]',
      accent: 'text-[#e9d5ff]',
    };
  }
  if (score >= 73) {
    return {
      bg: 'from-[#1a3324] via-[#224d34] to-[#12261b]',
      border: 'border-[#4ade80]',
      text: 'text-[#ecfdf5]',
      accent: 'text-[#bbf7d0]',
    };
  }
  if (score >= 54) {
    return {
      bg: 'from-[#172b45] via-[#1f3d63] to-[#112036]',
      border: 'border-[#60a5fa]',
      text: 'text-[#eff6ff]',
      accent: 'text-[#bfdbfe]',
    };
  }
  if (score >= 36) {
    return {
      bg: 'from-[#3b2912] via-[#573d1a] to-[#291c0b]',
      border: 'border-[#f59e0b]',
      text: 'text-[#fffbeb]',
      accent: 'text-[#fde68a]',
    };
  }
  return {
    bg: 'from-[#3d1717] via-[#5c2020] to-[#290f0f]',
    border: 'border-[#f87171]',
    text: 'text-[#fef2f2]',
    accent: 'text-[#fecaca]',
  };
}

export const DeckGauntletModal: React.FC<DeckGauntletModalProps> = ({
  open,
  deck,
  onSaveReport,
  onClose,
}) => {
  const [engineReady, setEngineReady] = useState<boolean>(true);
  const [wasmReady, setWasmReady] = useState<boolean>(true);
  const [engineMode, setEngineMode] = useState<'fast' | 'wasm'>('fast');
  const [workerCount, setWorkerCount] = useState<number>(4);
  const [categories, setCategories] = useState<GauntletCategoryInfo[]>([]);
  const [archetypes, setArchetypes] = useState<GauntletArchetypeInfo[]>([]);
  const [loadingMeta, setLoadingMeta] = useState<boolean>(false);

  // Configuration
  const [gamesPerArchetype, setGamesPerArchetype] = useState<number>(5);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showCustomize, setShowCustomize] = useState<boolean>(false);

  // Run state
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<GauntletJobStatus | null>(null);
  const [savedSummary, setSavedSummary] = useState<GauntletSummary | null>(null);
  const [starting, setStarting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Table filter & sort
  const [categoryFilter, setCategoryFilter] = useState<GauntletCategoryId | 'all'>('all');
  const [sortMode, setSortMode] = useState<SortMode>('best');

  const pollTimerRef = useRef<number | null>(null);
  const persistedJobRef = useRef<string | null>(null);
  const onSaveReportRef = useRef(onSaveReport);
  onSaveReportRef.current = onSaveReport;

  const playableCards = useMemo(
    () => deck.cards.filter((c) => !c.isMaybeboard && c.quantity > 0),
    [deck.cards]
  );
  const totalMainCards = useMemo(
    () => playableCards.reduce((s, c) => s + c.quantity, 0),
    [playableCards]
  );

  // Load saved report (deck.gauntletReport first, fallback to localStorage) + gauntlet archetypes on open
  useEffect(() => {
    if (!open) return;
    if (deck.gauntletReport) {
      setSavedSummary(deck.gauntletReport);
    } else {
      const local = loadSavedReport(deck.id);
      setSavedSummary(local);
      if (local && onSaveReportRef.current) {
        void onSaveReportRef.current(local);
      }
    }
    setError(null);

    let cancelled = false;
    setLoadingMeta(true);
    api
      .getGauntletArchetypes()
      .then((res) => {
        if (cancelled) return;
        setEngineReady(Boolean(res.ready));
        setWasmReady(res.wasmReady !== false);
        setWorkerCount(Number(res.workerCount || 1));
        setCategories(res.categories || []);
        setArchetypes(res.archetypes || []);
        setSelectedIds((prev) =>
          prev.size > 0 ? prev : new Set((res.archetypes || []).map((a) => a.id))
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load Gauntlet archetypes.');
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, deck.id]);

  // Poll job status while active
  useEffect(() => {
    if (!open || !jobId) return;
    const isTerminal = (phase?: string) =>
      phase === 'done' || phase === 'cancelled' || phase === 'error';

    if (jobStatus && jobStatus.jobId === jobId && isTerminal(jobStatus.phase)) {
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const st = await api.getGauntletStatus(jobId);
        if (cancelled) return;
        setJobStatus(st);
        if (st.phase === 'done' || (st.phase === 'cancelled' && st.completedGames > 0)) {
          const enriched: GauntletSummary = {
            ...st.summary,
            deckCardSignature: computeDeckCardSignature(deck.cards),
          };
          setSavedSummary(enriched);
          saveReport(deck.id, enriched);
          if (persistedJobRef.current !== jobId && onSaveReportRef.current) {
            persistedJobRef.current = jobId;
            void onSaveReportRef.current(enriched);
          }
        }
        if (st.phase === 'error' && st.error) {
          setError(st.error);
        }
        if (!isTerminal(st.phase)) {
          pollTimerRef.current = window.setTimeout(poll, st.engineMode === 'fast' ? 180 : 700);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Lost connection to Gauntlet simulator.');
      }
    };

    pollTimerRef.current = window.setTimeout(poll, engineMode === 'fast' ? 120 : 500);
    return () => {
      cancelled = true;
      if (pollTimerRef.current != null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [open, jobId, jobStatus?.phase, deck.id]);

  const isRunning = Boolean(
    starting ||
      (jobStatus &&
        jobStatus.jobId === jobId &&
        (jobStatus.phase === 'queued' ||
          jobStatus.phase === 'compiling' ||
          jobStatus.phase === 'simulating'))
  );

  const activeSummary: GauntletSummary | null = useMemo(() => {
    if (jobStatus && jobStatus.summary) return jobStatus.summary;
    return savedSummary;
  }, [jobStatus, savedSummary]);

  const totalPlannedGames = selectedIds.size * gamesPerArchetype;

  const handleStart = useCallback(async () => {
    if (playableCards.length === 0) {
      setError('Add cards to this deck before running the Gauntlet.');
      return;
    }
    if (selectedIds.size === 0) {
      setError('Select at least one archetype opponent.');
      return;
    }
    setError(null);
    setStarting(true);
    try {
      const res = await api.startGauntlet({
        deckId: deck.id,
        deckName: deck.name,
        cards: playableCards.map((c) => ({
          name: c.card.name,
          quantity: c.quantity,
          isCommander: Boolean(c.isCommander),
          isMaybeboard: false,
        })),
        gamesPerArchetype,
        archetypeIds: [...selectedIds],
        engineMode,
      });
      setJobId(res.jobId);
      setJobStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Gauntlet simulation.');
    } finally {
      setStarting(false);
    }
  }, [deck.id, deck.name, playableCards, gamesPerArchetype, selectedIds, engineMode]);

  const handleCancel = useCallback(async () => {
    if (!jobId) return;
    try {
      await api.cancelGauntlet(jobId);
      const st = await api.getGauntletStatus(jobId).catch(() => null);
      if (st) {
        setJobStatus(st);
        if (st.completedGames > 0) {
          const enriched: GauntletSummary = {
            ...st.summary,
            deckCardSignature: computeDeckCardSignature(deck.cards),
          };
          setSavedSummary(enriched);
          saveReport(deck.id, enriched);
          if (persistedJobRef.current !== jobId && onSaveReportRef.current) {
            persistedJobRef.current = jobId;
            void onSaveReportRef.current(enriched);
          }
        }
      }
    } catch {
      // ignore cancel errors
    }
  }, [jobId, deck.id, deck.cards]);

  const toggleArchetype = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCategory = (catId: GauntletCategoryId) => {
    const inCat = archetypes.filter((a) => a.category === catId).map((a) => a.id);
    const allSelected = inCat.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of inCat) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const filteredArchetypes = useMemo<GauntletArchetypeResult[]>(() => {
    if (!activeSummary) return [];
    let list = [...activeSummary.archetypes];
    if (categoryFilter !== 'all') {
      list = list.filter((a) => a.category === categoryFilter);
    }
    if (sortMode === 'best') {
      list.sort(
        (a, b) =>
          (b.gamesCompleted > 0 ? 1 : 0) - (a.gamesCompleted > 0 ? 1 : 0) ||
          b.winRate - a.winRate ||
          b.wins - a.wins
      );
    } else if (sortMode === 'worst') {
      list.sort(
        (a, b) =>
          (b.gamesCompleted > 0 ? 1 : 0) - (a.gamesCompleted > 0 ? 1 : 0) ||
          a.winRate - b.winRate ||
          b.losses - a.losses
      );
    } else if (sortMode === 'fastest') {
      list.sort(
        (a, b) =>
          (a.avgTurn || 99) - (b.avgTurn || 99) ||
          b.winRate - a.winRate
      );
    }
    return list;
  }, [activeSummary, categoryFilter, sortMode]);

  if (!open) return null;

  const compilePct =
    jobStatus && jobStatus.compileTotal > 0
      ? Math.min(100, Math.round((jobStatus.compileDone / jobStatus.compileTotal) * 100))
      : 0;
  const simPct =
    jobStatus && jobStatus.totalGames > 0
      ? Math.min(100, Math.round((jobStatus.completedGames / jobStatus.totalGames) * 100))
      : 0;

  const heroStyle = powerBadgeStyle(activeSummary?.powerScore || 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isRunning) onClose();
      }}
    >
      <div className="relative w-full max-w-6xl max-h-[94dvh] flex flex-col rounded-[4px] border-2 border-[#7a5b28] bg-[#f7eed4] text-[#2a1606] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 bg-gradient-to-r from-[#24160a] via-[#342110] to-[#24160a] border-b-2 border-[#8c6930] px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-[3px] bg-gradient-to-br from-[#c9983e] to-[#7c5316] border border-[#f5dfa0] flex items-center justify-center shadow-inner shrink-0">
              <BarChart3 className="w-5 h-5 text-[#1c1005]" />
            </div>
            <div className="min-w-0">
              <h2 className="font-arena text-base sm:text-lg font-bold tracking-wide text-[#f6e3b3] truncate">
                COMMANDER POWER GAUNTLET
              </h2>
              <p className="text-[11px] sm:text-xs text-[#cbb58a] truncate">
                Headless Ironsmith Battle Benchmark ·{' '}
                <span className="text-[#f3dc8f] font-semibold">{deck.name}</span> ({totalMainCards}{' '}
                cards) vs 20 Standardized Archetypes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[3px] border border-[#6e5224] bg-[#2e1e0f] text-[#e6cf9b] hover:bg-[#442d17] cursor-pointer shrink-0"
            title={isRunning ? 'Hide modal (simulation continues in background)' : 'Close'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!engineReady && (
            <div className="rounded-[3px] border border-red-400 bg-red-50 px-4 py-3 text-sm text-red-900 flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-red-700" />
              <div>
                <div className="font-bold">Ironsmith WASM Engine Not Installed</div>
                <div className="text-xs mt-0.5">
                  Run <code className="px-1 py-0.5 bg-red-100 rounded">npm run arena:setup</code> on
                  the server to install the Ironsmith WebAssembly rules engine.
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-[3px] border border-red-400 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
              <span className="flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-red-700 hover:text-red-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Control Bar & Presets */}
          <div className="rounded-[4px] border border-[#bfa16a] bg-[#fbf5e3] p-3.5 sm:p-4 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs font-arena font-bold uppercase tracking-wider text-[#5c3e14]">
                  <Cpu className="w-3.5 h-3.5 text-[#8a5d10]" />
                  <span>
                    {selectedIds.size} Strategies × {gamesPerArchetype} Battles ={' '}
                    <span className="text-[#2a1606]">{totalPlannedGames} Battles</span>
                  </span>
                  <span className="inline-flex rounded-[3px] border border-[#bfa16a] bg-[#efe0b8] p-0.5 text-[10px] normal-case tracking-normal">
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => {
                        setEngineMode('fast');
                        if (gamesPerArchetype < 5) setGamesPerArchetype(5);
                      }}
                      className={`px-2 py-0.5 rounded-[2px] font-bold cursor-pointer ${
                        engineMode === 'fast'
                          ? 'bg-[#1f5c3a] text-white'
                          : 'text-[#4a3214] hover:bg-[#e5d19b]'
                      }`}
                      title="Card-aware Fast Headless Commander Engine — simulates 100 to 400 battles across all 20 strategies in ~1–2 seconds"
                    >
                      Fast Engine (~1s)
                    </button>
                    {wasmReady && (
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => {
                          setEngineMode('wasm');
                          if (gamesPerArchetype > 5) setGamesPerArchetype(1);
                        }}
                        className={`px-2 py-0.5 rounded-[2px] font-bold cursor-pointer ${
                          engineMode === 'wasm'
                            ? 'bg-[#3b250e] text-[#f5dfa0]'
                            : 'text-[#4a3214] hover:bg-[#e5d19b]'
                        }`}
                        title="Exact Ironsmith Rust WASM Engine — much slower (~2–6 min) due to full per-priority WASM rules solver"
                      >
                        Ironsmith WASM (Slow)
                      </button>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(engineMode === 'fast'
                    ? [
                        { label: 'Full Gauntlet (100)', per: 5, desc: '5 battles per strategy (~1 second)' },
                        { label: 'High Precision (200)', per: 10, desc: '10 battles per strategy (~1.5 seconds · tighter CI)' },
                        { label: 'Tournament (400)', per: 20, desc: '20 battles per strategy (~2 seconds · ±3% CI)' },
                      ]
                    : [
                        { label: 'Quick (20)', per: 1, desc: '1 WASM battle per strategy (~1–2 min)' },
                        { label: 'Standard (60)', per: 3, desc: '3 WASM battles per strategy (~4–5 min)' },
                        { label: 'Full (100)', per: 5, desc: '5 WASM battles per strategy (~6–10 min)' },
                      ]
                  ).map((preset) => {
                    const active = gamesPerArchetype === preset.per;
                    return (
                      <button
                        key={preset.per}
                        type="button"
                        disabled={isRunning}
                        onClick={() => setGamesPerArchetype(preset.per)}
                        title={preset.desc}
                        className={`px-3 py-1.5 rounded-[3px] text-xs font-semibold border transition-all cursor-pointer disabled:opacity-50 ${
                          active
                            ? 'bg-[#3b250e] text-[#f5dfa0] border-[#8c6930] shadow-xs'
                            : 'bg-[#f4e8c9] text-[#4a3214] border-[#c5aa78] hover:bg-[#ecdcaf]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={isRunning || loadingMeta}
                    onClick={() => setShowCustomize((v) => !v)}
                    className="px-2.5 py-1.5 rounded-[3px] text-xs font-semibold border border-[#c5aa78] bg-[#f4e8c9] text-[#4a3214] hover:bg-[#ecdcaf] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <span>Opponents ({selectedIds.size}/20)</span>
                    {showCustomize ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {isRunning ? (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-4 py-2.5 rounded-[3px] bg-[#9e2a1e] hover:bg-[#7f1d1d] text-white text-xs font-arena font-bold tracking-wider uppercase flex items-center gap-2 shadow-sm cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    Cancel Run
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!engineReady || totalPlannedGames === 0 || playableCards.length < 15}
                    onClick={handleStart}
                    className="arena-btn-primary px-5 py-2.5 text-xs font-bold tracking-wider uppercase flex items-center gap-2 shadow-md cursor-pointer disabled:opacity-50"
                  >
                    {activeSummary ? (
                      <RotateCcw className="w-4 h-4" />
                    ) : (
                      <Play className="w-4 h-4 fill-current" />
                    )}
                    {activeSummary
                      ? `Re-Run ${totalPlannedGames}-Battle Gauntlet`
                      : `Simulate ${totalPlannedGames} Battles`}
                  </button>
                )}
              </div>
            </div>

            {/* Customize 20 Archetypes Panel */}
            {showCustomize && (
              <div className="pt-3 border-t border-[#d7c195] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[#5a4325]">
                    Every Gauntlet deck is a standardized Bracket 3 Commander list verified in
                    Ironsmith WASM ({workerCount} parallel engine threads).
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set(archetypes.map((a) => a.id)))}
                      className="text-[#7a5414] hover:underline font-semibold cursor-pointer"
                    >
                      Select All 20
                    </button>
                    <span className="text-[#b89f6e]">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="text-[#8a3b2c] hover:underline font-semibold cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {categories.map((cat) => {
                    const catArchs = archetypes.filter((a) => a.category === cat.id);
                    const allIn = catArchs.length > 0 && catArchs.every((a) => selectedIds.has(a.id));
                    return (
                      <div
                        key={cat.id}
                        className="rounded-[3px] border border-[#d4bd91] bg-[#f7edd2] p-2.5 space-y-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => toggleCategory(cat.id)}
                          className="w-full flex items-center justify-between text-left cursor-pointer"
                        >
                          <span className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                            {cat.name}
                          </span>
                          <span className="text-[10px] font-semibold text-[#7a5414]">
                            {allIn ? 'Uncheck group' : 'Check all'}
                          </span>
                        </button>
                        <div className="space-y-1">
                          {catArchs.map((arch) => {
                            const checked = selectedIds.has(arch.id);
                            return (
                              <label
                                key={arch.id}
                                className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#efe0b8] cursor-pointer text-xs"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleArchetype(arch.id)}
                                  className="accent-[#7a5414]"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold text-[#2a1606] truncate leading-tight">
                                    {arch.name}
                                  </div>
                                  <div className="text-[10px] text-[#6d5432] truncate">
                                    {arch.commander}
                                  </div>
                                </div>
                                <ColorIdentityPips colors={arch.colorIdentity} size="xs" />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Live Progress Banner */}
          {isRunning && jobStatus && (
            <div className="rounded-[4px] border-2 border-[#9e7733] bg-gradient-to-r from-[#2c1c0d] via-[#382411] to-[#2c1c0d] text-[#f6e5bc] p-4 shadow-md space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Loader2 className="w-5 h-5 animate-spin text-[#f3c969]" />
                  <div>
                    <div className="font-arena text-sm font-bold tracking-wide">
                      {jobStatus.phase === 'compiling'
                        ? `COMPILING CARD RULES IN HEADLESS ENGINE (${compilePct}%)`
                        : `SIMULATING HEADLESS COMMANDER BATTLES (${jobStatus.completedGames} / ${jobStatus.totalGames})`}
                    </div>
                    <div className="text-[11px] text-[#d4bc8c]">
                      {jobStatus.phase === 'compiling'
                        ? `Compiling ${jobStatus.compileDone} / ${jobStatus.compileTotal} card definitions across ${jobStatus.workerCount} parallel WASM threads (cached in RAM for future runs!).`
                        : `Running across ${jobStatus.workerCount} parallel threads · Elapsed ${formatDuration(jobStatus.elapsedMs)}${
                            jobStatus.etaMs != null ? ` · Est. remaining ${formatDuration(jobStatus.etaMs)}` : ''
                          }`}
                    </div>
                  </div>
                </div>
                {jobStatus.completedGames > 0 && (
                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wider text-[#cbb58a]">
                      Live Win Rate
                    </div>
                    <div className="font-arena text-lg font-bold text-[#f5d87e]">
                      {jobStatus.summary.effectiveWinRate.toFixed(1)}%{' '}
                      <span className="text-xs font-normal text-[#d4bc8c]">
                        ({jobStatus.summary.wins}W-{jobStatus.summary.losses}L
                        {jobStatus.summary.draws > 0 ? `-${jobStatus.summary.draws}D` : ''})
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="h-2.5 w-full rounded-full bg-[#1a1006] border border-[#6e5224] overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    jobStatus.phase === 'compiling'
                      ? 'bg-gradient-to-r from-[#b8862d] to-[#f3cf75]'
                      : 'bg-gradient-to-r from-[#1f8a4c] to-[#5ee394]'
                  }`}
                  style={{
                    width: `${Math.max(4, jobStatus.phase === 'compiling' ? compilePct : simPct)}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Empty Intro State */}
          {!activeSummary && !isRunning && (
            <div className="rounded-[4px] border border-[#cbb07b] bg-[#fbf5e3] p-6 text-center space-y-4">
              <div className="mx-auto w-14 h-14 rounded-full bg-[#efe0b8] border-2 border-[#a8823c] flex items-center justify-center">
                <Swords className="w-7 h-7 text-[#6e4910]" />
              </div>
              <div className="max-w-2xl mx-auto space-y-1.5">
                <h3 className="font-arena text-base font-bold text-[#2a1606]">
                  Test {deck.name} Against Every Major Commander Strategy
                </h3>
                <p className="text-xs sm:text-sm text-[#5a4325] leading-relaxed">
                  Runs real headless rules-accurate games in the Ironsmith WebAssembly engine with
                  zero GUI delay against <strong>20 standardized Commander archetypes</strong>{' '}
                  (Voltron, Dragons, Go-Wide Tokens, Burn, Landfall, +1/+1 Counters, Blink,
                  Enchantress, Artifacts, Spellslinger, Superfriends, Big Mana/Eldrazi, Aristocrats,
                  Reanimator, Mill, Zombies, Control, Stax, Lifegain, and Combo) to measure your
                  deck&apos;s true statistical power level, win rate, speed, and matchup spreads.
                </p>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 max-w-4xl mx-auto pt-1 text-left">
                {categories.map((cat) => (
                  <div
                    key={cat.id}
                    className="rounded-[3px] border border-[#d6c096] bg-[#f4e8ca] p-2.5"
                  >
                    <div className="font-arena text-[11px] font-bold text-[#3f2509] uppercase">
                      {cat.name}
                    </div>
                    <div className="text-[10px] text-[#6b502c] mt-0.5 leading-snug">
                      {archetypes
                        .filter((a) => a.category === cat.id)
                        .map((a) => a.name.split(' & ')[0])
                        .join(' · ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Full Statistical Report */}
          {activeSummary && activeSummary.completedGames > 0 && (
            <div className="space-y-4">
              {/* Hero Power Score & Win Rate Banner */}
              <div
                className={`rounded-[4px] border-2 ${heroStyle.border} bg-gradient-to-br ${heroStyle.bg} ${heroStyle.text} p-4 sm:p-5 shadow-lg`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                  {/* Power Score Circle */}
                  <div className="lg:col-span-4 flex items-center gap-4">
                    <div className="w-24 h-24 rounded-full border-4 border-white/25 bg-black/30 flex flex-col items-center justify-center shrink-0 shadow-inner">
                      <span className="text-[10px] uppercase tracking-widest opacity-80">Power</span>
                      <span className="font-arena text-4xl font-extrabold leading-none">
                        {activeSummary.powerScore}
                      </span>
                      <span className="text-[10px] opacity-75">/ 100</span>
                    </div>
                    <div className="min-w-0">
                      <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white/15 border border-white/20 text-[11px] font-bold uppercase tracking-wider">
                        <Award className="w-3.5 h-3.5" />
                        {activeSummary.estimatedTier}
                      </div>
                      <h3 className="font-arena text-lg font-bold mt-1 truncate">
                        {activeSummary.deckName}
                      </h3>
                      <div className={`text-xs ${heroStyle.accent} truncate`}>
                        Commander: {activeSummary.commanderName}
                      </div>
                      {activeSummary.completedAt && !isRunning && (
                        <div className="text-[10px] opacity-70 mt-0.5">
                          Completed {new Date(activeSummary.completedAt).toLocaleString()} ·{' '}
                          {formatDuration(activeSummary.elapsedMs)}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Primary Win Rate & 95% CI */}
                  <div className="lg:col-span-4 rounded-[3px] bg-black/25 border border-white/15 p-3.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[11px] uppercase tracking-wider opacity-80">
                        Gauntlet Win Rate
                      </span>
                      <span className="text-xs opacity-80">
                        {activeSummary.completedGames} / {activeSummary.totalGames} Battles
                      </span>
                    </div>
                    <div className="mt-1 flex items-baseline gap-2.5">
                      <span className="font-arena text-3xl font-extrabold">
                        {activeSummary.effectiveWinRate.toFixed(1)}%
                      </span>
                      <span className="text-sm font-semibold opacity-90">
                        {activeSummary.wins}W – {activeSummary.losses}L
                        {activeSummary.draws > 0 ? ` – ${activeSummary.draws}D` : ''}
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full bg-white/85 transition-all"
                        style={{ width: `${Math.min(100, activeSummary.effectiveWinRate)}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] opacity-80">
                      <span>
                        95% Confidence Interval:{' '}
                        <strong>
                          {activeSummary.ciLow.toFixed(1)}% – {activeSummary.ciHigh.toFixed(1)}%
                        </strong>
                      </span>
                      {activeSummary.turnCapDraws > 0 && (
                        <span>{activeSummary.turnCapDraws} turn-cap draws</span>
                      )}
                    </div>
                  </div>

                  {/* Quick Speed & Dominance Metrics */}
                  <div className="lg:col-span-4 grid grid-cols-2 gap-2">
                    <div className="rounded-[3px] bg-black/25 border border-white/15 p-2.5">
                      <div className="text-[10px] uppercase tracking-wider opacity-75 flex items-center gap-1">
                        <Flame className="w-3 h-3" /> Avg Win Turn
                      </div>
                      <div className="font-arena text-xl font-bold mt-0.5">
                        {activeSummary.avgWinTurn != null ? `T${activeSummary.avgWinTurn}` : '—'}
                      </div>
                      <div className="text-[10px] opacity-75">
                        Fastest:{' '}
                        {activeSummary.fastestWinTurn != null
                          ? `Turn ${activeSummary.fastestWinTurn}`
                          : '—'}
                      </div>
                    </div>

                    <div className="rounded-[3px] bg-black/25 border border-white/15 p-2.5">
                      <div className="text-[10px] uppercase tracking-wider opacity-75 flex items-center gap-1">
                        <Activity className="w-3 h-3" /> Play vs Draw
                      </div>
                      <div className="font-arena text-base font-bold mt-0.5">
                        {activeSummary.playWinRate != null
                          ? `${activeSummary.playWinRate.toFixed(0)}%`
                          : '—'}{' '}
                        <span className="opacity-60 font-normal">/</span>{' '}
                        {activeSummary.drawWinRate != null
                          ? `${activeSummary.drawWinRate.toFixed(0)}%`
                          : '—'}
                      </div>
                      <div className="text-[10px] opacity-75">
                        Play ({activeSummary.playGames}) · Draw ({activeSummary.drawGames})
                      </div>
                    </div>

                    <div className="rounded-[3px] bg-black/25 border border-white/15 p-2.5">
                      <div className="text-[10px] uppercase tracking-wider opacity-75 flex items-center gap-1">
                        <Trophy className="w-3 h-3" /> Avg Win Life
                      </div>
                      <div className="font-arena text-xl font-bold mt-0.5">
                        {activeSummary.avgLifeOnWin != null ? `${activeSummary.avgLifeOnWin}` : '—'}
                      </div>
                      <div className="text-[10px] opacity-75">
                        {activeSummary.commanderDamageWins} cmdr dmg wins
                      </div>
                    </div>

                    <div className="rounded-[3px] bg-black/25 border border-white/15 p-2.5">
                      <div className="text-[10px] uppercase tracking-wider opacity-75 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> Pace &amp; Mulls
                      </div>
                      <div className="font-arena text-base font-bold mt-0.5">
                        T{activeSummary.avgTurn}{' '}
                        <span className="text-xs font-normal opacity-80">avg</span>
                      </div>
                      <div className="text-[10px] opacity-75">
                        {activeSummary.avgUserMulligans.toFixed(2)} mulls/game
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Uncompiled Deck Cards Warning (if any) */}
              {activeSummary.failedDeckCards.length > 0 && (
                <div className="rounded-[3px] border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                  <div>
                    <span className="font-bold">
                      {activeSummary.failedDeckCards.length} card
                      {activeSummary.failedDeckCards.length === 1 ? '' : 's'} skipped by Ironsmith
                      WASM:
                    </span>{' '}
                    {activeSummary.failedDeckCards.join(', ')}. The remaining deck was simulated
                    normally.
                  </div>
                </div>
              )}

              {/* Macro-Strategy Breakdown + Strengths & Weaknesses */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* 5 Macro-Strategy Pillars */}
                <div className="lg:col-span-7 rounded-[4px] border border-[#c5aa78] bg-[#fbf5e3] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                      <Target className="w-4 h-4 text-[#8a5d10]" />
                      Performance by Macro-Strategy
                    </h4>
                    <span className="text-[11px] text-[#6d5432]">5 Pillars · 20 Archetypes</span>
                  </div>
                  <div className="space-y-2.5">
                    {activeSummary.categories.map((cat) => (
                      <div key={cat.id} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[#2a1606]">{cat.name}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-[#6d5432]">
                              {cat.wins}W-{cat.losses}L{cat.draws > 0 ? `-${cat.draws}D` : ''}
                            </span>
                            <span className={`font-arena font-bold w-12 text-right ${winRateColor(cat.winRate)}`}>
                              {cat.gamesCompleted > 0 ? `${cat.winRate.toFixed(0)}%` : '—'}
                            </span>
                          </div>
                        </div>
                        <div className="h-2.5 w-full rounded-full bg-[#e6d5ad] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${winRateBarColor(cat.winRate)}`}
                            style={{ width: `${cat.gamesCompleted > 0 ? Math.max(3, cat.winRate) : 0}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Strengths & Weaknesses */}
                <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
                  <div className="rounded-[4px] border border-emerald-300 bg-emerald-50/70 p-3.5 space-y-2">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-emerald-900 flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-emerald-700" />
                      Strongest Matchups
                    </div>
                    <div className="space-y-1.5">
                      {activeSummary.strengths.map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between text-xs bg-white/75 rounded px-2.5 py-1.5 border border-emerald-200/80"
                        >
                          <span className="font-semibold text-emerald-950 truncate pr-2">
                            {s.name}
                          </span>
                          <span className="font-arena font-bold text-emerald-800 shrink-0">
                            {s.winRate.toFixed(0)}% ({s.wins}-{s.losses}
                            {s.draws > 0 ? `-${s.draws}` : ''})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-red-300 bg-red-50/70 p-3.5 space-y-2">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-red-900 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-red-700" />
                      Toughest Matchups
                    </div>
                    <div className="space-y-1.5">
                      {activeSummary.weaknesses.map((w) => (
                        <div
                          key={w.id}
                          className="flex items-center justify-between text-xs bg-white/75 rounded px-2.5 py-1.5 border border-red-200/80"
                        >
                          <span className="font-semibold text-red-950 truncate pr-2">
                            {w.name}
                          </span>
                          <span className="font-arena font-bold text-red-800 shrink-0">
                            {w.winRate.toFixed(0)}% ({w.wins}-{w.losses}
                            {w.draws > 0 ? `-${w.draws}` : ''})
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Full 20-Archetype Matchup Matrix */}
              <div className="rounded-[4px] border border-[#c5aa78] bg-[#fbf5e3] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#d7c195] bg-[#f2e4c2] flex flex-wrap items-center justify-between gap-2">
                  <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#3f2509] flex items-center gap-1.5">
                    <Swords className="w-4 h-4 text-[#8a5d10]" />
                    Full Archetype Matchup Breakdown ({filteredArchetypes.length})
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value as GauntletCategoryId | 'all')}
                      className="text-xs rounded-[3px] border border-[#bda06a] bg-[#fbf5e3] px-2 py-1 text-[#2a1606]"
                    >
                      <option value="all">All Categories</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as SortMode)}
                      className="text-xs rounded-[3px] border border-[#bda06a] bg-[#fbf5e3] px-2 py-1 text-[#2a1606]"
                    >
                      <option value="best">Sort: Best Matchup</option>
                      <option value="worst">Sort: Toughest Matchup</option>
                      <option value="category">Sort: Category Order</option>
                      <option value="fastest">Sort: Fastest Games</option>
                    </select>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-[#f6ebcf] text-[10px] font-arena uppercase tracking-wider text-[#5c3e14] border-b border-[#d7c195]">
                        <th className="py-2 px-3">Archetype Strategy</th>
                        <th className="py-2 px-3">Standard Commander</th>
                        <th className="py-2 px-3 text-center">Record</th>
                        <th className="py-2 px-3 min-w-[140px]">Win Rate</th>
                        <th className="py-2 px-3 text-center">Avg Turn</th>
                        <th className="py-2 px-3 text-center">Win / Loss Turn</th>
                        <th className="py-2 px-3 text-center">Play / Draw</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e3d2ab]">
                      {filteredArchetypes.map((arch) => {
                        const pending = arch.gamesCompleted === 0;
                        const inProgress =
                          arch.gamesCompleted > 0 && arch.gamesCompleted < arch.gamesTotal;
                        return (
                          <tr
                            key={arch.id}
                            className="hover:bg-[#f3e6c6]/70 transition-colors"
                            title={arch.description}
                          >
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-[#2a1606] flex items-center gap-1.5">
                                {arch.name}
                                {inProgress && (
                                  <Loader2 className="w-3 h-3 animate-spin text-[#8a5d10]" />
                                )}
                                {!pending && !inProgress && (
                                  <Check className="w-3 h-3 text-emerald-700 shrink-0" />
                                )}
                              </div>
                              <div className="text-[10px] text-[#7a603b] line-clamp-1">
                                {arch.description}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-1.5">
                                <ColorIdentityPips colors={arch.colorIdentity} size="xs" />
                                <span className="text-[#3f2810] font-medium truncate max-w-[175px]">
                                  {arch.commander}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono font-semibold text-[#2a1606] whitespace-nowrap">
                              {pending ? (
                                <span className="text-[#947d56]">0/{arch.gamesTotal}</span>
                              ) : (
                                <>
                                  <span className="text-emerald-800">{arch.wins}</span>-
                                  <span className="text-red-800">{arch.losses}</span>
                                  {arch.draws > 0 && (
                                    <>
                                      -<span className="text-amber-800">{arch.draws}</span>
                                    </>
                                  )}
                                </>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              {pending ? (
                                <span className="text-[11px] text-[#947d56] italic">Queued...</span>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <div className="flex-1 h-2 rounded-full bg-[#e4d2a8] overflow-hidden">
                                    <div
                                      className={`h-full ${winRateBarColor(arch.winRate)}`}
                                      style={{ width: `${Math.max(4, arch.winRate)}%` }}
                                    />
                                  </div>
                                  <span
                                    className={`font-arena font-bold w-11 text-right ${winRateColor(arch.winRate)}`}
                                  >
                                    {arch.winRate.toFixed(0)}%
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-center text-[#4a3214] whitespace-nowrap">
                              {pending ? '—' : `T${arch.avgTurn}`}
                            </td>
                            <td className="py-2.5 px-3 text-center text-[#4a3214] whitespace-nowrap">
                              {pending ? (
                                '—'
                              ) : (
                                <span>
                                  <span className="text-emerald-800 font-semibold">
                                    {arch.avgWinTurn != null ? `T${arch.avgWinTurn}` : '—'}
                                  </span>
                                  <span className="text-[#947d56] mx-1">/</span>
                                  <span className="text-red-800">
                                    {arch.avgLossTurn != null ? `T${arch.avgLossTurn}` : '—'}
                                  </span>
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-center text-[11px] text-[#5a4325] whitespace-nowrap">
                              {pending ? (
                                '—'
                              ) : (
                                <>
                                  {arch.playWins}/{arch.playGames} · {arch.drawWins}/{arch.drawGames}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Methodology Footnote */}
              <div className="text-[11px] text-[#6d5432] bg-[#f4e9cc] border border-[#d6c096] rounded-[3px] px-3.5 py-2.5 flex items-start gap-2">
                <TrendingDown className="w-4 h-4 shrink-0 mt-0.5 text-[#8a5d10] rotate-180" />
                <div>
                  <strong>How Power Rating Works:</strong> Your deck battles 20 balanced Bracket 3
                  Commander archetypes in 1v1 headless Ironsmith rules simulation with alternating
                  Play/Draw order (40 starting life, full London mulligans, commander damage, poison
                  &amp; mill rules). A 50% win rate benchmarks near <strong>Power 58–62 (Bracket 3)</strong>;
                  faster average win turns and higher remaining life boost the rating toward{' '}
                  <strong>Bracket 4–5</strong>. Note: 1v1 AI simulation naturally rewards proactive
                  pressure, ramp, and efficient removal slightly more than multiplayer politics.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

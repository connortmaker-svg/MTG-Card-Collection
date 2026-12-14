import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  Crown,
  Search,
  FlaskConical,
  Layers,
  AlertTriangle,
  Check,
  Loader2,
  RotateCcw,
  Wand2,
  Eye,
  Shuffle,
  Trophy,
  Ban,
  Flame,
  SlidersHorizontal,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  Plus,
} from 'lucide-react';
import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../../types';
import { ColorIdentityPips, ManaCost } from '../common/ManaCost';
import { formatUsd, getDeckKind } from '../../utils/mtg';
import { api } from '../../api';
import {
  buildOwnedCardPool,
  buildSynergisticWhatIfDeck,
  findStrongestPossibleDeck,
  normalizeCardNameKey,
  rankOwnedCommanders,
  SYNERGY_THEMES,
  type BracketTarget,
  type BuilderCardPoolMode,
  type BuilderOptimizationConfig,
  type BuiltDeckCard,
  type ColorConstraintMode,
  type PowerFocus,
  type SaltPreference,
  type StrongestDeckSearchResult,
} from '../../utils/synergyBuilder';

interface CollectionDeckBuilderModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  cardMeta?: Record<string, ArchidektCardMeta>;
  onClose: () => void;
  onSaveWhatIfDeck: (payload: {
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => Promise<void>;
  onInspectCard: (card: CardData) => void;
}

const GROUP_ORDER: BuiltDeckCard['group'][] = [
  'Commander',
  'Core Synergy',
  'Ramp',
  'Card Draw',
  'Removal & Wipes',
  'Protection',
  'Lands',
];

const MANA_PIPS: { code: 'W' | 'U' | 'B' | 'R' | 'G'; label: string; bg: string; text: string }[] = [
  { code: 'W', label: 'White', bg: 'bg-[#f8f3d8] border-[#b79c56]', text: 'text-[#3d2e08]' },
  { code: 'U', label: 'Blue', bg: 'bg-[#2a629a] border-[#173b61]', text: 'text-white' },
  { code: 'B', label: 'Black', bg: 'bg-[#2b252c] border-[#120e13]', text: 'text-[#ece4f0]' },
  { code: 'R', label: 'Red', bg: 'bg-[#b53726] border-[#781f13]', text: 'text-white' },
  { code: 'G', label: 'Green', bg: 'bg-[#2b6b3a] border-[#184422]', text: 'text-white' },
];

const POWER_FOCUS_LABELS: Record<PowerFocus, string> = {
  strongest: 'Strongest Possible',
  synergy: 'Max Synergy',
  'fast-curve': 'Fast / Low Curve',
  battlecruiser: 'Battlecruiser / Big Spells',
  budget: 'Budget Friendly',
  'high-value': 'High Value / Bling',
};

const COLOR_MODE_LABELS: Record<ColorConstraintMode, string> = {
  any: 'Any Colors',
  mono: 'Mono-Color',
  'two-color': '2-Color',
  'three-color': '3-Color',
  'four-plus': '4–5 Color',
  colorless: 'Colorless',
};

const SALT_LABELS: Record<SaltPreference, string> = {
  any: 'Any Salt',
  low: 'Low (Friendly)',
  medium: 'Balanced',
  high: 'High Salt / Spicy',
};

function parseBulkCardLines(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((line) =>
      line
        .trim()
        .replace(/^\d+\s*x?\s+/i, '')
        .replace(/\s*\([A-Z0-9]{2,6}\)\s*\d*.*$/i, '')
        .trim()
    )
    .filter(Boolean);
}

export const CollectionDeckBuilderModal: React.FC<CollectionDeckBuilderModalProps> = ({
  open,
  collection,
  decks,
  cardMeta,
  onClose,
  onSaveWhatIfDeck,
  onInspectCard,
}) => {
  // Pool & deck exclusion state
  const [poolMode, setPoolMode] = useState<BuilderCardPoolMode>('all-owned');
  const [excludedPhysicalDeckIds, setExcludedPhysicalDeckIds] = useState<Set<string>>(() => new Set());
  const [physicalFilterInitialized, setPhysicalFilterInitialized] = useState(false);
  const [showDeckSubtractDrawer, setShowDeckSubtractDrawer] = useState(false);

  // Global Off-Limits Cards ("X cards are off limits")
  const [offLimitNames, setOffLimitNames] = useState<Set<string>>(() => new Set());
  const [offLimitDisplayMap, setOffLimitDisplayMap] = useState<Record<string, string>>({});
  const [showOffLimitsPanel, setShowOffLimitsPanel] = useState(false);
  const [offLimitSearch, setOffLimitSearch] = useState('');
  const [offLimitBulkInput, setOffLimitBulkInput] = useState('');
  const [showBulkPaste, setShowBulkPaste] = useState(false);

  // Optimization constraints
  const [powerFocus, setPowerFocus] = useState<PowerFocus>('strongest');
  const [colorConstraint, setColorConstraint] = useState<ColorConstraintMode>('any');
  const [requiredColors, setRequiredColors] = useState<('W' | 'U' | 'B' | 'R' | 'G')[]>([]);
  const [bracketTarget, setBracketTarget] = useState<BracketTarget>('any');
  const [saltPreference, setSaltPreference] = useState<SaltPreference>('any');

  // Commander & per-deck builder state
  const [commanderSearch, setCommanderSearch] = useState('');
  const [selectedCommanderId, setSelectedCommanderId] = useState<string | null>(null);
  const [focusThemeId, setFocusThemeId] = useState<string>('');
  const [targetLands, setTargetLands] = useState<number>(36);
  const [padBasicLands, setPadBasicLands] = useState<boolean>(true);
  const [excludedCardIds, setExcludedCardIds] = useState<Set<string>>(() => new Set());
  const [activeGroupTab, setActiveGroupTab] = useState<'all' | BuiltDeckCard['group']>('all');
  const [deckNameInput, setDeckNameInput] = useState('');
  const [customNameEdited, setCustomNameEdited] = useState(false);
  const [saving, setSaving] = useState(false);

  // Strongest-Possible-Deck search result banner
  const [strongestResult, setStrongestResult] = useState<StrongestDeckSearchResult | null>(null);
  const [searchingStrongest, setSearchingStrongest] = useState(false);

  // Live EDHREC/Archidekt salt + bracket metadata fetched for loose collection cards not yet in decks
  const [fetchedCollectionMeta, setFetchedCollectionMeta] = useState<Record<string, ArchidektCardMeta>>({});
  const [syncingMeta, setSyncingMeta] = useState(false);

  const effectiveCardMeta = useMemo(
    () => ({ ...(cardMeta || {}), ...fetchedCollectionMeta }),
    [cardMeta, fetchedCollectionMeta]
  );

  // Fetch exact EDHREC/Archidekt salt + bracket metadata for owned collection cards on open (server-cached)
  useEffect(() => {
    if (!open) return;
    const missingUids: string[] = [];
    for (const entry of Object.values(collection)) {
      const qty = (entry.quantity || 0) + (entry.foilQuantity || 0);
      const uid = entry.card?.id;
      if (qty > 0 && uid && !cardMeta?.[uid] && !fetchedCollectionMeta[uid]) {
        missingUids.push(uid);
      }
    }
    if (missingUids.length === 0) return;

    let cancelled = false;
    setSyncingMeta(true);
    api
      .getArchidektCardMeta(missingUids)
      .then((res) => {
        if (!cancelled && res.meta && Object.keys(res.meta).length > 0) {
          setFetchedCollectionMeta((prev) => ({ ...prev, ...res.meta }));
        }
      })
      .catch(() => {
        // Offline fallback gracefully uses local estimates
      })
      .finally(() => {
        if (!cancelled) setSyncingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, collection, cardMeta]);

  // Track all Physical Decks so user can choose which ones to subtract in "Collection − Physical Decks"
  const physicalDecks = useMemo(
    () => decks.filter((d) => getDeckKind(d) === 'collection'),
    [decks]
  );

  // Default to subtracting ALL physical decks when first opened
  useEffect(() => {
    if (!open || physicalFilterInitialized) return;
    setExcludedPhysicalDeckIds(new Set(physicalDecks.map((d) => d.id)));
    setPhysicalFilterInitialized(true);
  }, [open, physicalFilterInitialized, physicalDecks]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Unique owned card catalog for fast Off-Limits autocomplete
  const ownedCardCatalog = useMemo(() => {
    if (!open) return [];
    const byKey = new Map<string, { key: string; card: CardData; totalQty: number }>();
    for (const entry of Object.values(collection)) {
      const qty = entry.quantity + entry.foilQuantity;
      if (qty <= 0) continue;
      const key = normalizeCardNameKey(entry.card.name);
      const existing = byKey.get(key);
      if (existing) {
        existing.totalQty += qty;
      } else {
        byKey.set(key, { key, card: entry.card, totalQty: qty });
      }
    }
    return [...byKey.values()].sort((a, b) => a.card.name.localeCompare(b.card.name));
  }, [open, collection]);

  const offLimitSearchMatches = useMemo(() => {
    const q = offLimitSearch.trim().toLowerCase();
    if (!q) return [];
    return ownedCardCatalog
      .filter(
        (item) =>
          !offLimitNames.has(item.key) &&
          (item.card.name.toLowerCase().includes(q) ||
            (item.card.typeLine || '').toLowerCase().includes(q))
      )
      .slice(0, 10);
  }, [ownedCardCatalog, offLimitSearch, offLimitNames]);

  const addOffLimitCard = (cardName: string) => {
    const key = normalizeCardNameKey(cardName);
    if (!key) return;
    setOffLimitNames((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setOffLimitDisplayMap((prev) => (prev[key] ? prev : { ...prev, [key]: cardName.trim() }));
    setStrongestResult(null);
  };

  const removeOffLimitCard = (key: string) => {
    setOffLimitNames((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setStrongestResult(null);
  };

  const handleBulkAddOffLimits = () => {
    const names = parseBulkCardLines(offLimitBulkInput);
    if (names.length === 0) return;
    setOffLimitNames((prev) => {
      const next = new Set(prev);
      for (const n of names) next.add(normalizeCardNameKey(n));
      return next;
    });
    setOffLimitDisplayMap((prev) => {
      const next = { ...prev };
      for (const n of names) {
        const k = normalizeCardNameKey(n);
        if (!next[k]) next[k] = n;
      }
      return next;
    });
    setOffLimitBulkInput('');
    setShowBulkPaste(false);
    setStrongestResult(null);
  };

  // Optimization config object shared across rankOwnedCommanders, buildSynergisticWhatIfDeck & findStrongestPossibleDeck
  const optConfig = useMemo<BuilderOptimizationConfig>(
    () => ({
      colorConstraint,
      requiredColors,
      bracketTarget,
      saltPreference,
      powerFocus,
      offLimitNames,
      cardMeta: effectiveCardMeta,
    }),
    [colorConstraint, requiredColors, bracketTarget, saltPreference, powerFocus, offLimitNames, effectiveCardMeta]
  );

  const hasNonDefaultOpt =
    powerFocus !== 'strongest' ||
    colorConstraint !== 'any' ||
    requiredColors.length > 0 ||
    bracketTarget !== 'any' ||
    saltPreference !== 'any';

  const resetOptimizationFilters = () => {
    setPowerFocus('strongest');
    setColorConstraint('any');
    setRequiredColors([]);
    setBracketTarget('any');
    setSaltPreference('any');
    setStrongestResult(null);
  };

  // 1. Build physical card pool according to chosen poolMode, physical deck exclusions & off-limits cards
  const ownedPool = useMemo(() => {
    if (!open) return [];
    return buildOwnedCardPool(collection, decks, poolMode, {
      offLimitNames,
      excludedPhysicalDeckIds: poolMode === 'unused-only' ? excludedPhysicalDeckIds : undefined,
    });
  }, [open, collection, decks, poolMode, offLimitNames, excludedPhysicalDeckIds]);

  const poolTotalCopies = useMemo(
    () => ownedPool.reduce((s, item) => s + item.availableQty, 0),
    [ownedPool]
  );

  // 2. Rank every owned legal Commander matching constraints
  const rankedCommanders = useMemo(
    () => (open ? rankOwnedCommanders(ownedPool, optConfig) : []),
    [open, ownedPool, optConfig]
  );

  // Auto-select top commander when opening or when current selection is filtered out
  useEffect(() => {
    if (!open) return;
    if (rankedCommanders.length === 0) {
      setSelectedCommanderId(null);
      return;
    }
    const stillValid = rankedCommanders.some((r) => r.card.id === selectedCommanderId);
    if (!stillValid) {
      setSelectedCommanderId(rankedCommanders[0].card.id);
      setExcludedCardIds(new Set());
      setFocusThemeId('');
      setCustomNameEdited(false);
    }
  }, [open, rankedCommanders, selectedCommanderId]);

  // Clear strongest-contenders banner if major pool/constraints change
  useEffect(() => {
    setStrongestResult(null);
  }, [poolMode, colorConstraint, requiredColors, bracketTarget, saltPreference, powerFocus, targetLands, excludedPhysicalDeckIds]);

  const selectedRec = useMemo(
    () => rankedCommanders.find((r) => r.card.id === selectedCommanderId) || rankedCommanders[0] || null,
    [rankedCommanders, selectedCommanderId]
  );

  // 3. Generate the complete optimized What-If deck live whenever options change!
  const builtDeck = useMemo(() => {
    if (!open || !selectedRec) return null;
    return buildSynergisticWhatIfDeck(selectedRec.card, ownedPool, {
      targetLands,
      focusThemeId: focusThemeId || null,
      padBasicLands,
      excludedCardIds,
      opt: optConfig,
    });
  }, [open, selectedRec, ownedPool, targetLands, focusThemeId, padBasicLands, excludedCardIds, optConfig]);

  // 1-Click: Find Strongest Possible Deck across the active pool + all constraints
  const handleFindStrongestDeck = () => {
    if (ownedPool.length === 0 || searchingStrongest) return;
    setSearchingStrongest(true);
    // Defer one tick so the spinner paints immediately for large collections
    window.setTimeout(() => {
      try {
        const res = findStrongestPossibleDeck(ownedPool, {
          targetLands,
          focusThemeId: focusThemeId || null,
          padBasicLands,
          excludedCardIds: new Set(),
          opt: optConfig,
        });
        setStrongestResult(res);
        if (res) {
          setSelectedCommanderId(res.best.commander.id);
          setExcludedCardIds(new Set());
          setCustomNameEdited(false);
        }
      } finally {
        setSearchingStrongest(false);
      }
    }, 15);
  };

  // Keep auto-suggested deck name fresh until user manually edits it
  useEffect(() => {
    if (!builtDeck || customNameEdited) return;
    const primaryTheme = builtDeck.detectedThemes[0] || builtDeck.secondaryThemes[0];
    const shortCmdr = builtDeck.commander.name.split(',')[0].trim();
    const tags: string[] = [];
    if (colorConstraint === 'mono') tags.push('Mono');
    if (bracketTarget !== 'any') tags.push(`B${bracketTarget}`);
    if (saltPreference === 'high') tags.push('High Salt');
    else if (saltPreference === 'low') tags.push('Friendly');
    if (strongestResult?.best.commander.id === builtDeck.commander.id) tags.push('Strongest');

    const suffix = tags.length > 0 ? tags.join(' • ') : primaryTheme;
    setDeckNameInput(suffix ? `What-If: ${shortCmdr} (${suffix})` : `What-If: ${shortCmdr}`);
  }, [
    builtDeck?.commander.id,
    builtDeck?.detectedThemes[0],
    focusThemeId,
    colorConstraint,
    bracketTarget,
    saltPreference,
    strongestResult?.best.commander.id,
    customNameEdited,
  ]);

  const filteredCommanders = useMemo(() => {
    const q = commanderSearch.trim().toLowerCase();
    if (!q) return rankedCommanders;
    return rankedCommanders.filter(
      (r) =>
        r.card.name.toLowerCase().includes(q) ||
        r.card.typeLine.toLowerCase().includes(q) ||
        r.detectedThemes.some((t) => t.toLowerCase().includes(q)) ||
        r.colorIdentity.join('').toLowerCase().includes(q)
    );
  }, [rankedCommanders, commanderSearch]);

  const groupedCards = useMemo(() => {
    if (!builtDeck) return [];
    return GROUP_ORDER.map((group) => ({
      group,
      items: builtDeck.detailedCards.filter((d) => d.group === group),
    })).filter((g) => g.items.length > 0);
  }, [builtDeck]);

  const visibleGroups = useMemo(() => {
    if (activeGroupTab === 'all') return groupedCards;
    return groupedCards.filter((g) => g.group === activeGroupTab);
  }, [groupedCards, activeGroupTab]);

  const toggleRequiredColor = (c: 'W' | 'U' | 'B' | 'R' | 'G') => {
    setRequiredColors((prev) =>
      prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]
    );
    if (colorConstraint === 'colorless') setColorConstraint('any');
  };

  const toggleExcludedPhysicalDeck = (deckId: string) => {
    setExcludedPhysicalDeckIds((prev) => {
      const next = new Set(prev);
      if (next.has(deckId)) next.delete(deckId);
      else next.add(deckId);
      return next;
    });
  };

  const handleSave = async () => {
    if (!builtDeck || saving) return;
    setSaving(true);
    try {
      const poolDesc =
        poolMode === 'all-owned'
          ? 'entire owned collection'
          : poolMode === 'unused-only'
            ? `collection minus ${excludedPhysicalDeckIds.size} physical deck${excludedPhysicalDeckIds.size === 1 ? '' : 's'}`
            : 'cards pooled from physical Commander decks';
      const themesStr = [...builtDeck.detectedThemes, ...builtDeck.secondaryThemes]
        .slice(0, 3)
        .join(', ');
      const optBits: string[] = [
        `Focus: ${POWER_FOCUS_LABELS[powerFocus]}`,
        `Power ${builtDeck.powerScore}/100`,
        `Synergy ${builtDeck.synergyScore}/100`,
        `Est. Bracket ${builtDeck.estimatedBracket} (${builtDeck.estimatedBracketName})`,
        `Salt ${builtDeck.saltScore.toFixed(1)} (${builtDeck.saltRating})`,
      ];
      if (colorConstraint !== 'any') optBits.push(COLOR_MODE_LABELS[colorConstraint]);
      if (offLimitNames.size > 0) optBits.push(`${offLimitNames.size} off-limits`);

      const finalName = deckNameInput.trim() || `What-If: ${builtDeck.commander.name}`;
      await onSaveWhatIfDeck({
        name: finalName,
        description: `Auto-built What-If deck from ${poolDesc}${themesStr ? ` — Themes: ${themesStr}` : ''} [${optBits.join(' • ')}].`,
        coverArt: builtDeck.commander.artCrop || builtDeck.commander.imageNormal || '',
        cards: builtDeck.cards,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const offLimitEntries = [...offLimitNames].map((key) => ({
    key,
    label: offLimitDisplayMap[key] || key,
  }));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-black/82 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-6xl h-[100dvh] sm:h-auto sm:max-h-[94dvh] flex flex-col rounded-none sm:rounded-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 wood-bar pt-safe flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Wand2 className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                WHAT-IF DECK OPTIMIZER &amp; BUILDER
              </h2>
              <p className="text-[11px] text-[#e6d5ad] truncate">
                Build the strongest possible deck from your collection, exclude physical decks &amp; off-limits cards, and optimize by color, salt &amp; bracket
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={searchingStrongest || rankedCommanders.length === 0}
              onClick={handleFindStrongestDeck}
              title="Simulate full 100-card builds across your top matching Commanders and automatically pick the strongest deck under your active pool & constraints"
              className="px-3 py-1.5 rounded-[3px] bg-gradient-to-b from-[#f3dc8f] to-[#c99d3b] hover:from-[#fae7a7] hover:to-[#d8ad4b] text-[#2a1606] border border-[#fff2c2] font-arena text-[11px] font-black tracking-wide flex items-center gap-1.5 shadow cursor-pointer disabled:opacity-50"
            >
              {searchingStrongest ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trophy className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">
                {searchingStrongest ? 'EVALUATING...' : 'FIND STRONGEST DECK'}
              </span>
              <span className="sm:hidden">{searchingStrongest ? '...' : 'STRONGEST'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Row 1: Card Pool + Off-Limits + Basic Controls */}
        <div className="px-4 sm:px-5 py-2 bg-[#e6d5ad] border-b border-[#a9874f] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] mr-0.5">
              CARD POOL:
            </span>
            {(
              [
                {
                  id: 'all-owned',
                  label: 'Entire Collection',
                  tip: 'Use all physical cards in your Collection',
                },
                {
                  id: 'unused-only',
                  label: 'Collection − Physical Decks',
                  tip: 'Start with everything in your Collection minus cards currently inside your Physical Decks',
                },
                {
                  id: 'physical-decks',
                  label: 'Physical Decks Pool',
                  tip: 'Remix & combine only cards currently inside your Physical Commander decks',
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.tip}
                onClick={() => {
                  setPoolMode(opt.id);
                  setExcludedCardIds(new Set());
                  if (opt.id !== 'unused-only') setShowDeckSubtractDrawer(false);
                }}
                className={`px-2.5 py-1 rounded-[3px] text-[11px] font-arena font-bold border cursor-pointer transition-colors ${
                  poolMode === opt.id
                    ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                    : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                }`}
              >
                {opt.label}
              </button>
            ))}

            {poolMode === 'unused-only' && physicalDecks.length > 0 && (
              <button
                type="button"
                onClick={() => setShowDeckSubtractDrawer((v) => !v)}
                className="px-2 py-1 rounded-[3px] text-[10px] font-arena font-bold border border-[#8a682a] bg-[#f3e5c0] hover:bg-[#fbf3dc] text-[#4a2c0c] flex items-center gap-1 cursor-pointer"
                title="Choose which Physical Decks to subtract from your collection"
              >
                <span>
                  Subtracting {excludedPhysicalDeckIds.size}/{physicalDecks.length} Decks
                </span>
                {showDeckSubtractDrawer ? (
                  <ChevronUp className="w-3 h-3" />
                ) : (
                  <ChevronDown className="w-3 h-3" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowOffLimitsPanel((v) => !v)}
              className={`px-2.5 py-1 rounded-[3px] text-[11px] font-arena font-bold border flex items-center gap-1 cursor-pointer transition-colors ${
                offLimitNames.size > 0 || showOffLimitsPanel
                  ? 'bg-[#8f2920] text-white border-[#611912]'
                  : 'bg-[#fbf3dc] text-[#5a2218] border-[#b07d6b] hover:bg-[#fff2ed]'
              }`}
              title="Mark specific cards as off-limits so they cannot be chosen as commander or in the 99"
            >
              <Ban className="w-3 h-3" />
              <span>Off-Limits{offLimitNames.size > 0 ? ` (${offLimitNames.size})` : ''}</span>
            </button>

            <span className="text-[11px] font-mono-num font-bold text-[#5a4325] ml-0.5">
              ({poolTotalCopies.toLocaleString()} cards)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
              <span className="font-arena uppercase text-[10px]">Lands:</span>
              <select
                value={targetLands}
                onChange={(e) => setTargetLands(Number(e.target.value))}
                className="parch-input px-1.5 py-0.5 text-xs font-mono-num font-bold"
              >
                <option value={32}>32</option>
                <option value={34}>34</option>
                <option value={36}>36</option>
                <option value={37}>37</option>
                <option value={38}>38</option>
                <option value={40}>40</option>
              </select>
            </label>

            <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
              <span className="font-arena uppercase text-[10px]">Theme:</span>
              <select
                value={focusThemeId}
                onChange={(e) => setFocusThemeId(e.target.value)}
                className="parch-input px-2 py-0.5 text-xs max-w-[155px]"
              >
                <option value="">Auto (Commander)</option>
                {SYNERGY_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>

            <label
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c] cursor-pointer select-none"
              title="If you haven't scanned enough basic land copies yet, pad extra copies of your owned basic land printing so the What-If list reaches 100 cards"
            >
              <input
                type="checkbox"
                checked={padBasicLands}
                onChange={(e) => setPadBasicLands(e.target.checked)}
                className="accent-[#2b5276]"
              />
              <span>Pad Basics</span>
            </label>
          </div>
        </div>

        {/* Optional Drawer: Select which Physical Decks are subtracted */}
        {poolMode === 'unused-only' && showDeckSubtractDrawer && physicalDecks.length > 0 && (
          <div className="px-4 sm:px-5 py-2 bg-[#f3e5c0] border-b border-[#a9874f] space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                PHYSICAL DECKS SUBTRACTED FROM COLLECTION (UNCHECK TO ALLOW BORROWING CARDS FROM THAT DECK):
              </span>
              <div className="flex items-center gap-2 text-[10px] font-arena font-bold">
                <button
                  type="button"
                  onClick={() => setExcludedPhysicalDeckIds(new Set(physicalDecks.map((d) => d.id)))}
                  className="text-[#2b5276] hover:underline cursor-pointer"
                >
                  Subtract All
                </button>
                <button
                  type="button"
                  onClick={() => setExcludedPhysicalDeckIds(new Set())}
                  className="text-[#8f2920] hover:underline cursor-pointer"
                >
                  Subtract None
                </button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {physicalDecks.map((d) => {
                const checked = excludedPhysicalDeckIds.has(d.id);
                return (
                  <label
                    key={d.id}
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] border text-[11px] font-semibold cursor-pointer select-none ${
                      checked
                        ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                        : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleExcludedPhysicalDeck(d.id)}
                      className="accent-[#f3dc8f]"
                    />
                    <span className="max-w-[180px] truncate">{d.name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Optional Panel: Off-Limits Cards ("X cards are off limits") */}
        {showOffLimitsPanel && (
          <div className="px-4 sm:px-5 py-2.5 bg-[#f7e5dc] border-b border-[#b06d58] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[#611912]">
                <Ban className="w-4 h-4 shrink-0" />
                <span className="font-arena text-[11px] font-bold uppercase tracking-wider">
                  OFF-LIMITS CARDS ({offLimitNames.size}) — EXCLUDED FROM COMMANDERS &amp; THE 99
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBulkPaste((v) => !v)}
                  className="px-2 py-0.5 rounded-[2px] border border-[#b06d58] bg-[#fff5f0] hover:bg-white text-[10px] font-arena font-bold text-[#611912] cursor-pointer"
                >
                  {showBulkPaste ? 'Hide Bulk Paste' : 'Paste Card List'}
                </button>
                {offLimitNames.size > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOffLimitNames(new Set());
                      setOffLimitDisplayMap({});
                    }}
                    className="text-[10px] font-arena font-bold text-[#8f2920] hover:underline cursor-pointer"
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#8f2920] absolute left-2.5 top-2 pointer-events-none" />
                <input
                  type="text"
                  value={offLimitSearch}
                  onChange={(e) => setOffLimitSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && offLimitSearch.trim()) {
                      e.preventDefault();
                      if (offLimitSearchMatches.length > 0) {
                        addOffLimitCard(offLimitSearchMatches[0].card.name);
                      } else {
                        addOffLimitCard(offLimitSearch.trim());
                      }
                      setOffLimitSearch('');
                    }
                  }}
                  placeholder="Search your collection to ban a card (press Enter to add)..."
                  className="parch-input w-full pl-8 pr-2.5 py-1 text-xs bg-white"
                />
                {offLimitSearchMatches.length > 0 && (
                  <div className="mt-1 max-h-40 overflow-y-auto rounded border border-[#b06d58] bg-white shadow-md divide-y divide-[#f0e4c6]">
                    {offLimitSearchMatches.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => {
                          addOffLimitCard(item.card.name);
                          setOffLimitSearch('');
                        }}
                        className="w-full px-2.5 py-1 text-left text-xs hover:bg-[#fff2ed] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {item.card.imageSmall && (
                            <img
                              src={item.card.imageSmall}
                              alt={item.card.name}
                              className="w-5 h-7 rounded object-cover shrink-0"
                            />
                          )}
                          <span className="font-bold text-[#2a1606] truncate">{item.card.name}</span>
                          <span className="text-[10px] text-[#7a5428] shrink-0">
                            (×{item.totalQty})
                          </span>
                        </div>
                        <span className="text-[10px] font-arena font-bold text-[#8f2920] flex items-center gap-0.5 shrink-0">
                          <Plus className="w-3 h-3" /> Ban
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {showBulkPaste ? (
                <div className="flex gap-1.5">
                  <textarea
                    rows={2}
                    value={offLimitBulkInput}
                    onChange={(e) => setOffLimitBulkInput(e.target.value)}
                    placeholder="Paste card names (one per line or comma-separated, e.g. Sol Ring, Rhystic Study)..."
                    className="parch-input flex-1 px-2 py-1 text-xs bg-white resize-none"
                  />
                  <button
                    type="button"
                    onClick={handleBulkAddOffLimits}
                    className="px-2.5 py-1 rounded-[3px] bg-[#8f2920] hover:bg-[#751f18] text-white font-arena text-[10px] font-bold cursor-pointer self-stretch"
                  >
                    ADD LIST
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1 content-start">
                  {offLimitEntries.length === 0 ? (
                    <span className="text-[11px] text-[#7a4033] italic">
                      No off-limits cards set yet. Search above, paste a list, or click the Ban icon on any card in the preview.
                    </span>
                  ) : (
                    offLimitEntries.map(({ key, label }) => (
                      <span
                        key={key}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[3px] bg-[#8f2920] text-white text-[11px] font-semibold"
                      >
                        <span className="max-w-[160px] truncate">{label}</span>
                        <button
                          type="button"
                          onClick={() => removeOffLimitCard(key)}
                          className="hover:text-[#f3dc8f] cursor-pointer"
                          title="Allow this card again"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
              )}
            </div>

            {showBulkPaste && offLimitEntries.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {offLimitEntries.map(({ key, label }) => (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[3px] bg-[#8f2920] text-white text-[11px] font-semibold"
                  >
                    <span className="max-w-[160px] truncate">{label}</span>
                    <button
                      type="button"
                      onClick={() => removeOffLimitCard(key)}
                      className="hover:text-[#f3dc8f] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Row 2: Optimization Constraints Bar (Focus, Colors, Bracket, Salt) */}
        <div className="px-4 sm:px-5 py-2 bg-[#efe2be] border-b border-[#8a682a] flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
          <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#8a6518]" />
            OPTIMIZE:
          </span>

          {/* Power / Strategy Focus */}
          <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
            <span className="font-arena uppercase text-[10px]">Goal:</span>
            <select
              value={powerFocus}
              onChange={(e) => setPowerFocus(e.target.value as PowerFocus)}
              className="parch-input px-2 py-0.5 text-xs font-bold"
            >
              {(Object.keys(POWER_FOCUS_LABELS) as PowerFocus[]).map((k) => (
                <option key={k} value={k}>
                  {POWER_FOCUS_LABELS[k]}
                </option>
              ))}
            </select>
          </label>

          {/* Color Identity Constraint + WUBRG Pips */}
          <div className="flex items-center gap-1">
            <span className="font-arena uppercase text-[10px] font-bold text-[#4a2c0c]">Colors:</span>
            <select
              value={colorConstraint}
              onChange={(e) => {
                const next = e.target.value as ColorConstraintMode;
                setColorConstraint(next);
                if (next === 'colorless') setRequiredColors([]);
              }}
              className="parch-input px-2 py-0.5 text-xs font-bold"
            >
              {(Object.keys(COLOR_MODE_LABELS) as ColorConstraintMode[]).map((k) => (
                <option key={k} value={k}>
                  {COLOR_MODE_LABELS[k]}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-0.5 ml-0.5">
              {MANA_PIPS.map((pip) => {
                const active = requiredColors.includes(pip.code);
                return (
                  <button
                    key={pip.code}
                    type="button"
                    onClick={() => toggleRequiredColor(pip.code)}
                    title={`Require ${pip.label} (${pip.code})`}
                    className={`w-5 h-5 rounded-full border text-[10px] font-arena font-black flex items-center justify-center cursor-pointer transition-all ${
                      active
                        ? `${pip.bg} ${pip.text} ring-2 ring-[#2a1606] scale-105`
                        : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] opacity-70 hover:opacity-100'
                    }`}
                  >
                    {pip.code}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Target Commander Bracket */}
          <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
            <span className="font-arena uppercase text-[10px]">Bracket:</span>
            <select
              value={String(bracketTarget)}
              onChange={(e) => {
                const v = e.target.value;
                setBracketTarget(v === 'any' ? 'any' : (Number(v) as 1 | 2 | 3 | 4 | 5));
              }}
              className="parch-input px-2 py-0.5 text-xs font-bold"
            >
              <option value="any">Any Bracket</option>
              <option value="1">B1 — Exhibition (0 GC / Low Disruption)</option>
              <option value="2">B2 — Core (0 GC / No ET or MLD)</option>
              <option value="3">B3 — Clash (≤3 GC / 0 Fast Mana GC / No MLD)</option>
              <option value="4">B4 — High-Power (≤6 GC / ≤3 Fast Mana GC / No MLD)</option>
              <option value="5">B5 — Unlimited / cEDH</option>
            </select>
          </label>

          {/* Salt Target */}
          <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
            <Flame className="w-3 h-3 text-[#b53726]" />
            <span className="font-arena uppercase text-[10px]">Salt:</span>
            <select
              value={saltPreference}
              onChange={(e) => setSaltPreference(e.target.value as SaltPreference)}
              className="parch-input px-2 py-0.5 text-xs font-bold"
            >
              {(Object.keys(SALT_LABELS) as SaltPreference[]).map((k) => (
                <option key={k} value={k}>
                  {SALT_LABELS[k]}
                </option>
              ))}
            </select>
          </label>

          {hasNonDefaultOpt && (
            <button
              type="button"
              onClick={resetOptimizationFilters}
              className="ml-auto text-[10px] font-arena font-bold text-[#8f2920] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Constraints
            </button>
          )}
        </div>

        {/* Main Body */}
        {rankedCommanders.length === 0 ? (
          <div className="flex-1 p-8 flex flex-col items-center justify-center text-center space-y-3">
            <Crown className="w-10 h-10 text-[#8a6518]" />
            <div className="font-arena text-lg font-bold text-[#2a1606]">
              No Matching Commanders Found
            </div>
            <p className="text-sm text-[#5a4325] max-w-md">
              {hasNonDefaultOpt || offLimitNames.size > 0
                ? 'No owned Commanders in this pool match your current Color, Bracket, or Off-Limits filters. Relax a constraint above or switch your card pool.'
                : poolMode === 'unused-only'
                  ? 'All of your Legendary Creatures are currently assigned to the subtracted Physical Decks. Switch the card pool or uncheck a Physical Deck above.'
                  : poolMode === 'physical-decks'
                    ? 'You have no Physical Commander Decks yet. Switch to "Entire Collection" or import/create a Physical Deck first.'
                    : 'Add at least one Legendary Creature to your Collection first so the builder can assemble a deck around it.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {hasNonDefaultOpt && (
                <button
                  type="button"
                  onClick={resetOptimizationFilters}
                  className="arena-btn-primary px-4 py-2 text-xs cursor-pointer"
                >
                  RESET OPTIMIZATION CONSTRAINTS
                </button>
              )}
              {poolMode !== 'all-owned' && (
                <button
                  type="button"
                  onClick={() => setPoolMode('all-owned')}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  SWITCH TO ENTIRE COLLECTION
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-0">
            {/* LEFT COLUMN: Ranked Owned Commanders */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#8a682a] bg-[#ead9b1]/60 flex flex-col lg:min-h-0">
              <div className="p-3 border-b border-[#a9874f]/70 space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                    <Crown className="w-4 h-4 text-[#8a6518]" />
                    COMMANDERS ({rankedCommanders.length})
                  </span>
                  {rankedCommanders.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const topPool = rankedCommanders.slice(0, Math.min(8, rankedCommanders.length));
                        const curIdx = topPool.findIndex((r) => r.card.id === selectedRec?.card.id);
                        const next = topPool[(curIdx + 1) % topPool.length];
                        if (next) {
                          setSelectedCommanderId(next.card.id);
                          setExcludedCardIds(new Set());
                          setCustomNameEdited(false);
                        }
                      }}
                      title="Cycle through the top ranked commanders matching your constraints"
                      className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] hover:bg-[#fff7df] border border-[#a9874f] text-[10px] font-arena font-bold text-[#4a2c0c] flex items-center gap-1 cursor-pointer"
                    >
                      <Shuffle className="w-3 h-3" />
                      Next Best
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#7a5428] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={commanderSearch}
                    onChange={(e) => setCommanderSearch(e.target.value)}
                    placeholder="Filter commanders or themes..."
                    className="parch-input w-full pl-8 pr-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="p-2.5 space-y-1.5 max-h-60 lg:max-h-none lg:flex-1 overflow-y-auto">
                {filteredCommanders.slice(0, 80).map((rec, idx) => {
                  const isSel = selectedRec?.card.id === rec.card.id;
                  const isStrongestWinner = strongestResult?.best.commander.id === rec.card.id;
                  return (
                    <button
                      key={rec.card.id}
                      type="button"
                      onClick={() => {
                        setSelectedCommanderId(rec.card.id);
                        setExcludedCardIds(new Set());
                        setFocusThemeId('');
                        setCustomNameEdited(false);
                      }}
                      className={`w-full text-left p-2 rounded-[4px] border transition-all flex items-center gap-2.5 cursor-pointer ${
                        isSel
                          ? 'bg-[#2a1c0d] border-[#f3dc8f] text-[#f0e4c6] ring-1 ring-[#f3dc8f]'
                          : 'bg-[#fbf3dc] border-[#a9874f]/80 hover:border-[#6e5018] text-[#2a1606]'
                      }`}
                    >
                      <div className="w-10 h-14 rounded overflow-hidden border border-[#6e5018] bg-[#140c06] shrink-0">
                        {rec.card.imageSmall && (
                          <img
                            src={rec.card.imageSmall}
                            alt={rec.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold truncate">
                            {isStrongestWinner ? '🏆 ' : idx === 0 && !commanderSearch ? '★ ' : ''}
                            {rec.card.name}
                          </span>
                          <span
                            className={`px-1.5 py-0.2 rounded-[2px] text-[10px] font-mono-num font-bold shrink-0 ${
                              rec.recommendationScore >= 75
                                ? 'bg-[#2f6e3a] text-white'
                                : rec.recommendationScore >= 55
                                  ? 'bg-[#c9a24a] text-[#2a1c0d]'
                                  : 'bg-[#8a682a]/60 text-white'
                            }`}
                          >
                            {rec.recommendationScore}%
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <ColorIdentityPips colors={rec.colorIdentity} size="sm" />
                          <span
                            className={`text-[10px] font-mono-num ${
                              isSel ? 'text-[#e6d5ad]' : 'text-[#5a4325]'
                            }`}
                          >
                            Pwr {rec.powerEstimate} • {rec.synergyCardCount} syn
                          </span>
                        </div>
                        {rec.detectedThemes.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {rec.detectedThemes.slice(0, 2).map((t) => (
                              <span
                                key={t}
                                className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-semibold truncate max-w-[130px] ${
                                  isSel
                                    ? 'bg-[#3d2914] text-[#f3dc8f] border border-[#c9a24a]/50'
                                    : 'bg-[#e6d5ad] text-[#4a2c0c]'
                                }`}
                              >
                                {t}
                              </span>
                            ))}
                            {saltPreference === 'high' && rec.saltEstimate >= 15 && (
                              <span className="px-1 py-0.2 rounded-[2px] text-[9px] font-mono-num font-bold bg-[#b53726] text-white">
                                Salt {rec.saltEstimate.toFixed(0)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* RIGHT COLUMN: Live Generated What-If Deck Preview */}
            {builtDeck && (
              <div className="lg:col-span-8 flex flex-col lg:min-h-0">
                {/* Summary & Save Bar */}
                <div className="p-3.5 sm:p-4 border-b border-[#a9874f] bg-[#fbf3dc] space-y-2.5 shrink-0">
                  {/* Strongest Possible Deck Contenders Banner */}
                  {strongestResult && (
                    <div className="rounded-[4px] bg-[#2a1c0d] border border-[#c9a24a] p-2.5 text-[#f0e4c6] space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-arena font-bold text-[#f3dc8f]">
                          <Trophy className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            TOP STRONGEST DECKS FOUND (EVALUATED {strongestResult.evaluatedCount} FULL BUILDS)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setStrongestResult(null)}
                          className="text-[#c9b793] hover:text-white cursor-pointer"
                          title="Dismiss contenders banner"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {strongestResult.contenders.map((c, idx) => {
                          const active = builtDeck.commander.id === c.commander.id;
                          return (
                            <button
                              key={c.commander.id}
                              type="button"
                              onClick={() => {
                                setSelectedCommanderId(c.commander.id);
                                setExcludedCardIds(new Set());
                                setCustomNameEdited(false);
                              }}
                              className={`px-2 py-1 rounded-[3px] border text-left text-[10px] transition-colors cursor-pointer flex items-center gap-1.5 ${
                                active
                                  ? 'bg-[#f3dc8f] text-[#2a1606] border-white font-bold'
                                  : 'bg-[#3d2914] text-[#f0e4c6] border-[#7a5b28] hover:border-[#f3dc8f]'
                              }`}
                            >
                              <span className="font-mono-num font-black">#{idx + 1}</span>
                              <span className="max-w-[130px] truncate font-bold">
                                {c.commander.name.split(',')[0]}
                              </span>
                              <span className="font-mono-num opacity-85">
                                P{c.powerScore} • B{c.estimatedBracket} • S{c.saltScore.toFixed(0)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <div className="flex-1 min-w-0">
                      <label className="block font-arena text-[9px] font-bold uppercase tracking-wider text-[#5a4325] mb-0.5">
                        WHAT-IF DECK NAME
                      </label>
                      <input
                        type="text"
                        value={deckNameInput}
                        onChange={(e) => {
                          setDeckNameInput(e.target.value);
                          setCustomNameEdited(true);
                        }}
                        className="parch-input w-full px-2.5 py-1.5 text-sm font-bold"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSave}
                      className="arena-btn-primary px-4 py-2.5 text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0 sm:mt-4 disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FlaskConical className="w-4 h-4" />
                      )}
                      {saving ? 'SAVING WHAT-IF...' : 'SAVE AS WHAT-IF DECK'}
                    </button>
                  </div>

                  {/* Key Metrics Strip (6 Tiles) */}
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-center font-mono-num">
                    <div className="rounded-[3px] bg-[#f0e4c6] border border-[#a9874f] px-1.5 py-1">
                      <div className="text-[9px] font-arena uppercase text-[#5a4325]">Cards</div>
                      <div
                        className={`text-xs sm:text-sm font-black ${
                          builtDeck.totalCards === 100 ? 'text-[#2f6e3a]' : 'text-[#8a5a14]'
                        }`}
                      >
                        {builtDeck.totalCards}/100
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#e5ecfa] border border-[#2b5276] px-1.5 py-1">
                      <div className="text-[9px] font-arena uppercase text-[#1d3c5c]">Power</div>
                      <div className="text-xs sm:text-sm font-black text-[#1d3c5c]">
                        {builtDeck.powerScore}/100
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#dff2e1] border border-[#2f6e3a] px-1.5 py-1">
                      <div className="text-[9px] font-arena uppercase text-[#1d4a25]">Synergy</div>
                      <div className="text-xs sm:text-sm font-black text-[#1d4a25]">
                        {builtDeck.synergyScore}/100
                      </div>
                    </div>
                    <div
                      className="rounded-[3px] bg-[#f4ebd4] border border-[#8a6518] px-1.5 py-1"
                      title={`${builtDeck.bracketExplanation} (Same bracket rules as Decks tab; 2-card combos are checked after saving)`}
                    >
                      <div className="text-[9px] font-arena uppercase text-[#5a3b08]">Est. Bracket</div>
                      <div className="text-xs sm:text-sm font-black text-[#4a2c0c] truncate">
                        B{builtDeck.estimatedBracket} · {builtDeck.gameChangersCount} GC
                      </div>
                    </div>
                    <div
                      className={`rounded-[3px] border px-1.5 py-1 ${
                        builtDeck.saltScore >= 30
                          ? 'bg-[#fae3dc] border-[#b53726]'
                          : 'bg-[#f0e4c6] border-[#a9874f]'
                      }`}
                      title={`EDHREC/Archidekt Salt Sum: ${builtDeck.saltScore.toFixed(2)} (${builtDeck.saltRating})${syncingMeta ? ' — syncing live collection metadata...' : ''}`}
                    >
                      <div className="text-[9px] font-arena uppercase text-[#6e2418]">
                        Salt {syncingMeta ? '⟳' : `(${builtDeck.saltRating})`}
                      </div>
                      <div className="text-xs sm:text-sm font-black text-[#8f2920] truncate">
                        {builtDeck.saltScore.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#f0e4c6] border border-[#a9874f] px-1.5 py-1">
                      <div className="text-[9px] font-arena uppercase text-[#5a4325]">Curve / Val</div>
                      <div className="text-xs sm:text-sm font-black text-[#2b5276] truncate">
                        {builtDeck.avgCmc.toFixed(2)} · {formatUsd(builtDeck.estimatedValue)}
                      </div>
                    </div>
                  </div>

                  {/* Detected Themes + Role Breakdown */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#8a6518]" />
                      {builtDeck.detectedThemes.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded-[2px] bg-[#1d3c5c] text-[#e8f4ff] border border-[#9cc7ea] font-arena text-[10px] font-bold"
                        >
                          {t}
                        </span>
                      ))}
                      {builtDeck.secondaryThemes.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded-[2px] bg-[#e6d5ad] text-[#4a2c0c] border border-[#a9874f] font-arena text-[10px] font-bold"
                          title="Strong secondary synergy cluster detected inside your physical card pool"
                        >
                          + {t}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono-num text-[10px] font-bold text-[#4a2c0c]">
                      <span>Syn: {builtDeck.roleCounts.synergyPieces}</span>
                      <span>Ramp: {builtDeck.roleCounts.ramp}</span>
                      <span>Draw: {builtDeck.roleCounts.draw}</span>
                      <span>Rem: {builtDeck.roleCounts.removal}</span>
                      <span>Wipes: {builtDeck.roleCounts.wipes}</span>
                      <span>Tutors: {builtDeck.tutorsCount}</span>
                      <span>Lands: {builtDeck.roleCounts.lands}</span>
                    </div>
                  </div>

                  {builtDeck.warnings.length > 0 && (
                    <div className="space-y-1">
                      {builtDeck.warnings.map((w, i) => (
                        <div
                          key={i}
                          className="rounded-[2px] bg-[#f8e6c8] border border-[#b07d2b] px-2.5 py-1.5 text-[11px] font-semibold text-[#5a3208] flex items-start gap-1.5"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9e2a1e]" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Group Filter Pills + Excluded Swaps Reset */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setActiveGroupTab('all')}
                        className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold border cursor-pointer ${
                          activeGroupTab === 'all'
                            ? 'bg-[#2a1c0d] text-[#f3dc8f] border-[#2a1c0d]'
                            : 'bg-[#f0e4c6] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        All ({builtDeck.totalCards})
                      </button>
                      {groupedCards.map((g) => {
                        const qty = g.items.reduce((s, x) => s + x.entry.quantity, 0);
                        return (
                          <button
                            key={g.group}
                            type="button"
                            onClick={() => setActiveGroupTab(g.group)}
                            className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold border cursor-pointer ${
                              activeGroupTab === g.group
                                ? 'bg-[#2a1c0d] text-[#f3dc8f] border-[#2a1c0d]'
                                : 'bg-[#f0e4c6] text-[#4a2c0c] border-[#a9874f]'
                            }`}
                          >
                            {g.group} ({qty})
                          </button>
                        );
                      })}
                    </div>

                    {excludedCardIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setExcludedCardIds(new Set())}
                        className="text-[11px] font-bold text-[#9e2a1e] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset {excludedCardIds.size} swap{excludedCardIds.size === 1 ? '' : 's'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Scrollable Deck Preview Cards */}
                <div className="p-3.5 sm:p-4 space-y-4 lg:flex-1 lg:overflow-y-auto bg-[#f0e4c6]/60">
                  {visibleGroups.map(({ group, items }) => {
                    const count = items.reduce((s, x) => s + x.entry.quantity, 0);
                    return (
                      <div key={group} className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
                            {group === 'Commander' ? (
                              <Crown className="w-3.5 h-3.5 text-[#8a6518]" />
                            ) : (
                              <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                            )}
                            {group} ({count})
                          </span>
                          <div className="flex-1 h-px bg-[#a9874f]/60" />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {items.map((item) => {
                            const c = item.entry.card;
                            const canSwap = group !== 'Commander' && group !== 'Lands';
                            return (
                              <div
                                key={`${c.id}-${group}`}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[3px] bg-[#fbf3dc] border border-[#a9874f]/75 hover:border-[#6e5018] transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(c)}
                                  className="flex items-center gap-2 min-w-0 text-left cursor-pointer flex-1"
                                >
                                  {c.imageSmall && (
                                    <img
                                      src={c.imageSmall}
                                      alt={c.name}
                                      loading="lazy"
                                      className="w-8 h-11 rounded object-cover border border-[#5c4318] shrink-0"
                                    />
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      {item.entry.quantity > 1 && (
                                        <span className="font-mono-num text-[11px] font-black text-[#2b5276] shrink-0">
                                          ×{item.entry.quantity}
                                        </span>
                                      )}
                                      <span className="text-xs font-bold text-[#2a1606] truncate">
                                        {c.name}
                                      </span>
                                      {item.isGameChanger && (
                                        <span
                                          title="Commander Game Changer"
                                          className="px-1 py-0 rounded-[2px] bg-[#7a2021] text-[#f3dc8f] text-[9px] font-arena font-black shrink-0 flex items-center gap-0.5"
                                        >
                                          <ShieldAlert className="w-2.5 h-2.5" />
                                          GC
                                        </span>
                                      )}
                                      {(item.salt || 0) >= 1.2 && (
                                        <span
                                          title={`Estimated Salt: ${(item.salt || 0).toFixed(1)}`}
                                          className="px-1 py-0 rounded-[2px] bg-[#f8d7ce] text-[#8f2920] text-[9px] font-mono-num font-bold shrink-0"
                                        >
                                          🔥{(item.salt || 0).toFixed(1)}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                      {c.manaCost && <ManaCost cost={c.manaCost} size="sm" />}
                                      {item.reasons.slice(0, 2).map((r) => (
                                        <span
                                          key={r}
                                          className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-semibold ${
                                            item.isPaddedBasic
                                              ? 'bg-[#f8e6c8] text-[#7a4508]'
                                              : item.synergyScore >= 16
                                                ? 'bg-[#dff2e1] text-[#1d4a25]'
                                                : 'bg-[#e6d5ad] text-[#4a2c0c]'
                                          }`}
                                        >
                                          {r}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                </button>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => onInspectCard(c)}
                                    title="Inspect card"
                                    className="p-1 rounded-[2px] text-[#5a4325] hover:bg-[#e6d5ad] cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => addOffLimitCard(c.name)}
                                    title="Mark this card Off-Limits across all What-If builds"
                                    className="p-1 rounded-[2px] text-[#8f2920] hover:bg-[#f7e5dc] cursor-pointer"
                                  >
                                    <Ban className="w-3.5 h-3.5" />
                                  </button>
                                  {canSwap && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExcludedCardIds((prev) => new Set(prev).add(c.id))
                                      }
                                      title="Swap out this card for this deck only"
                                      className="px-1.5 py-0.5 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-[10px] font-arena font-bold text-[#4a2c0c] cursor-pointer"
                                    >
                                      Swap
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Footer Action Bar */}
                <div className="px-4 py-2.5 wood-bar pb-safe flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="text-xs text-[#f0e4c6] flex items-center gap-1.5">
                    <Check className="w-4 h-4 text-[#9fe0a8] shrink-0" />
                    <span>
                      Saves as a <strong className="text-[#f3dc8f]">What-If Deck</strong> — your physical decks &amp; collection stay untouched!
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSave}
                      className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FlaskConical className="w-3.5 h-3.5" />
                      )}
                      {saving ? 'SAVING...' : 'SAVE AS WHAT-IF DECK'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  RotateCw,
  Plus,
  Minus,
  Sparkles,
  Heart,
  Layers,
  ExternalLink,
  Check,
  Swords,
  Filter,
  Loader2,
  Repeat,
  FlaskConical,
  Trash2,
  Lock,
  ChevronDown,
  Flame,
  Shield,
  Crown,
  Gauge,
  TrendingUp,
  Scale,
  BookOpen,
  Compass,
  Coins,
  Users,
  GitBranch,
  Image as ImageIcon,
  Upload,
  Palette,
} from 'lucide-react';
import { api } from '../../api';
import type {
  ArchidektCardMeta,
  CardData,
  CardLiveStats,
  CollectionEntry,
  CommanderDeck,
} from '../../types';
import { ManaCost, OracleText } from '../common/ManaCost';
import { PaidCostDialog } from '../common/PaidCostDialog';
import { computeCardStats } from '../../utils/cardStats';
import {
  allowsMultipleCopies,
  buildProxyCardData,
  formatUsd,
  getCardSpecialTag,
  getDeckKind,
  getEntryCopyPrices,
  getEntryTotalPaid,
  getExactOwnedCount,
  getOwnershipSummary,
  getProxyArtMode,
  isProxyCard,
  MANA_COLORS,
  RARITY_COLORS,
} from '../../utils/mtg';
import { uploadCustomCardArtFile } from '../../utils/customArt';

const liveStatsClientCache = new Map<string, CardLiveStats>();

const FORMAT_LEGALITY_LIST: { key: string; label: string }[] = [
  { key: 'commander', label: 'Commander' },
  { key: 'standard', label: 'Standard' },
  { key: 'pioneer', label: 'Pioneer' },
  { key: 'modern', label: 'Modern' },
  { key: 'legacy', label: 'Legacy' },
  { key: 'vintage', label: 'Vintage' },
  { key: 'pauper', label: 'Pauper' },
  { key: 'brawl', label: 'Brawl' },
  { key: 'oathbreaker', label: 'Oathbreaker' },
  { key: 'paupercommander', label: 'Pauper EDH' },
  { key: 'duel', label: 'Duel' },
];

const MANA_COLOR_MAP = new Map<string, (typeof MANA_COLORS)[number]>(
  MANA_COLORS.map((m) => [m.code, m])
);

const ManaPipChip: React.FC<{ code: string }> = ({ code }) => {
  const info = MANA_COLOR_MAP.get(code.toUpperCase()) || MANA_COLOR_MAP.get('C')!;
  return (
    <span
      title={info.name}
      className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-arena font-bold shadow-sm border"
      style={{
        backgroundColor: info.bg,
        borderColor: info.border,
        color: info.text,
      }}
    >
      {info.code}
    </span>
  );
};

interface CardModalProps {
  card: CardData | null;
  initialTab?: 'details' | 'printings';
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  cardMeta?: Record<string, ArchidektCardMeta>;
  onMergeCardMeta?: (cardId: string, meta: ArchidektCardMeta) => void;
  activeDeckId?: string | null;
  activeDeck?: CommanderDeck | null;
  onClose: () => void;
  onUpdateCollection: (
    card: CardData,
    quantity: number,
    foilQuantity: number,
    options?: {
      purchasePriceUsd?: number | null;
      copyPrices?: (number | null)[];
      addedCopyPriceUsd?: number | null;
    }
  ) => Promise<void>;
  onSwapCollectionPrinting: (fromCardId: string | null, toCard: CardData) => Promise<void>;
  onAddToWantList: (card: CardData, preferFoil?: boolean) => Promise<void>;
  onAddSingletonToDeck: (deckId: string, card: CardData) => Promise<void>;
  onRemoveCardFromDeck: (deckId: string, card: CardData) => Promise<void>;
  onSetDeckPrintingQty: (deckId: string, card: CardData, exactQty: number) => Promise<void>;
  onApplyOwnedPrintingsToDeck: (
    deckId: string,
    cardRef: CardData,
    mode: 'put_all' | 'fill_existing'
  ) => Promise<void>;
  onSwapPrintingInDeck?: (newCard: CardData) => void;
  onOpenInProxyStudio?: (card: CardData) => void;
}

export const CardModal: React.FC<CardModalProps> = ({
  card,
  initialTab = 'details',
  collection,
  decks,
  cardMeta,
  onMergeCardMeta,
  activeDeckId,
  activeDeck = null,
  onClose,
  onUpdateCollection,
  onSwapCollectionPrinting,
  onAddToWantList,
  onAddSingletonToDeck,
  onRemoveCardFromDeck,
  onSetDeckPrintingQty,
  onApplyOwnedPrintingsToDeck,
  onSwapPrintingInDeck,
  onOpenInProxyStudio,
}) => {
  const [selectedCard, setSelectedCard] = useState<CardData | null>(card);
  const [tab, setTab] = useState<'details' | 'printings'>(initialTab);
  const [flipped, setFlipped] = useState(false);
  const [previewFoil, setPreviewFoil] = useState(false);
  const [prints, setPrints] = useState<CardData[]>([]);
  const [loadingPrints, setLoadingPrints] = useState(false);
  const [liveStats, setLiveStats] = useState<CardLiveStats | null>(null);
  const [loadingLiveStats, setLoadingLiveStats] = useState(false);
  const [rulingsOpen, setRulingsOpen] = useState(false);
  const [printsFilter, setPrintsFilter] = useState('');
  const [onlyOwnedPrints, setOnlyOwnedPrints] = useState(false);
  const [onlyInDeckPrints, setOnlyInDeckPrints] = useState(false);
  const [selectedDeckId, setSelectedDeckId] = useState<string>(activeDeckId || decks[0]?.id || '');
  const [justAddedWant, setJustAddedWant] = useState(false);
  const [sourceOwnedId, setSourceOwnedId] = useState<string | null>(null);
  const [swapNotice, setSwapNotice] = useState<string | null>(null);
  const [paidInput, setPaidInput] = useState('');
  const [copyPaidInputs, setCopyPaidInputs] = useState<string[]>([]);
  const [paidSaved, setPaidSaved] = useState(false);
  const [paidEditorOpen, setPaidEditorOpen] = useState(false);
  const [paidRequiredError, setPaidRequiredError] = useState<string | null>(null);
  const [pendingAddCost, setPendingAddCost] = useState<{
    card: CardData;
    deltaNonFoil: number;
    deltaFoil: number;
    initialProxyMode?: boolean;
  } | null>(null);
  const [replacingCustomArt, setReplacingCustomArt] = useState(false);
  const replaceArtInputRef = React.useRef<HTMLInputElement>(null);

  const selectedEntry = selectedCard ? collection[selectedCard.id] : undefined;
  const selectedCopyPricesKey = selectedEntry
    ? `${selectedEntry.quantity}:${selectedEntry.foilQuantity}:${JSON.stringify(selectedEntry.copyPrices ?? selectedEntry.purchasePriceUsd ?? null)}`
    : 'none';

  useEffect(() => {
    const prices = getEntryCopyPrices(selectedEntry);
    setCopyPaidInputs(prices.map((p) => (p !== null ? String(p) : '')));
    // For single-copy or unowned printing, keep paidInput scoped strictly to THIS printing
    if (prices.length === 1) {
      setPaidInput(prices[0] !== null ? String(prices[0]) : '');
    } else {
      setPaidInput('');
    }
    setPaidSaved(false);
    setPaidRequiredError(null);
  }, [selectedCard?.id, selectedCopyPricesKey]);

  useEffect(() => {
    setSelectedCard(card);
    setTab(initialTab);
    setFlipped(false);
    setPreviewFoil(false);
    setPrintsFilter('');
    setOnlyInDeckPrints(false);
    setSelectedDeckId(activeDeckId || decks[0]?.id || '');
    setSwapNotice(null);

    if (card) {
      const own = getOwnershipSummary(card, collection);
      const isRealDeckBasicLand =
        Boolean(activeDeck && getDeckKind(activeDeck) === 'collection' && allowsMultipleCopies(card));
      // Default to Owned Only when picking Basic Land printings for a real Collection deck (if you own any)
      setOnlyOwnedPrints(isRealDeckBasicLand && own.ownedPrintings.length > 0);

      if (collection[card.id] && collection[card.id].quantity + collection[card.id].foilQuantity > 0) {
        setSourceOwnedId(card.id);
      } else if (own.ownedPrintings.length > 0) {
        setSourceOwnedId(own.ownedPrintings[0].card.id);
      } else {
        setSourceOwnedId(null);
      }
    } else {
      setOnlyOwnedPrints(false);
      setSourceOwnedId(null);
    }
  }, [card, initialTab, activeDeckId, activeDeck?.id]);

  useEffect(() => {
    if (!card?.oracleId) return;
    let cancelled = false;
    setLoadingPrints(true);
    setPrints([]);
    api
      .getCardPrints(card.oracleId)
      .then((res) => {
        if (!cancelled) setPrints(res.data || []);
      })
      .catch(() => {
        if (!cancelled) setPrints([card]);
      })
      .finally(() => {
        if (!cancelled) setLoadingPrints(false);
      });
    return () => {
      cancelled = true;
    };
  }, [card?.oracleId]);

  useEffect(() => {
    const id = selectedCard?.proxySourceCardId || selectedCard?.id;
    setRulingsOpen(false);
    if (!id) {
      setLiveStats(null);
      setLoadingLiveStats(false);
      return;
    }
    const cached = liveStatsClientCache.get(id);
    if (cached) {
      setLiveStats(cached);
      setLoadingLiveStats(false);
      return;
    }
    let cancelled = false;
    setLiveStats(null);
    setLoadingLiveStats(true);
    api
      .getCardStats(id)
      .then((res) => {
        if (cancelled) return;
        liveStatsClientCache.set(id, res);
        setLiveStats(res);
        if (res.archidektMeta && onMergeCardMeta) {
          onMergeCardMeta(id, res.archidektMeta);
        }
      })
      .catch(() => {
        if (!cancelled) setLiveStats(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingLiveStats(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCard?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const targetDeck = useMemo(
    () => activeDeck || decks.find((d) => d.id === selectedDeckId) || null,
    [activeDeck, decks, selectedDeckId]
  );

  const deckQtyByPrintingId = useMemo(() => {
    const map = new Map<string, number>();
    if (!targetDeck) return map;
    for (const c of targetDeck.cards) {
      if (c.isMaybeboard) continue;
      map.set(c.card.id, (map.get(c.card.id) || 0) + c.quantity);
    }
    return map;
  }, [targetDeck]);

  const deckEntriesForCard = useMemo(() => {
    if (!targetDeck || !card) return [];
    const targetName = card.name.toLowerCase();
    return targetDeck.cards.filter(
      (c) =>
        !c.isMaybeboard &&
        ((card.oracleId && c.card.oracleId === card.oracleId) ||
          c.card.name.toLowerCase() === targetName)
    );
  }, [targetDeck, card]);

  const deckTotalForCard = useMemo(
    () => deckEntriesForCard.reduce((sum, e) => sum + e.quantity, 0),
    [deckEntriesForCard]
  );

  const filteredPrints = useMemo(() => {
    return prints.filter((p) => {
      if (onlyOwnedPrints && getExactOwnedCount(p.id, collection) <= 0) return false;
      if (onlyInDeckPrints && (deckQtyByPrintingId.get(p.id) || 0) <= 0) return false;
      if (!printsFilter.trim()) return true;
      const q = printsFilter.toLowerCase();
      return (
        (p.setName || '').toLowerCase().includes(q) ||
        (p.setCode || '').toLowerCase().includes(q) ||
        (p.collectorNumber || '').toLowerCase().includes(q) ||
        (p.releasedAt || '').includes(q) ||
        (p.artist || '').toLowerCase().includes(q) ||
        (getCardSpecialTag(p) || '').toLowerCase().includes(q)
      );
    });
  }, [prints, printsFilter, onlyOwnedPrints, onlyInDeckPrints, collection, deckQtyByPrintingId]);

  const cardStats = useMemo(() => {
    if (!selectedCard) return null;
    return computeCardStats(selectedCard, {
      cardMeta,
      liveStats,
      collection,
      decks,
      activeDeck: targetDeck,
    });
  }, [selectedCard, cardMeta, liveStats, collection, decks, targetDeck]);

  if (!card || !selectedCard || !cardStats) return null;

  const ownership = getOwnershipSummary(selectedCard, collection);
  const isMultiCopy = allowsMultipleCopies(selectedCard);
  const targetDeckKind = targetDeck ? getDeckKind(targetDeck) : 'collection';
  const targetIsWhatIf = targetDeckKind === 'whatif';
  const targetIsSandbox = targetDeckKind === 'sandbox';
  const targetIsFriend = targetDeckKind === 'friend';
  const targetIsFreeBuild = targetIsWhatIf || targetIsSandbox || targetIsFriend;
  const targetIsCollectionDeck = Boolean(targetDeck && !targetIsFreeBuild);

  const selectedDeckQty = deckQtyByPrintingId.get(selectedCard.id) || 0;
  const singletonDeckEntry = !isMultiCopy ? deckEntriesForCard[0] || null : null;

  const rarityInfo = RARITY_COLORS[selectedCard.rarity] || RARITY_COLORS.common;
  const hasBackFace = Boolean(selectedCard.backImageNormal);
  const activeImage =
    flipped && hasBackFace
      ? selectedCard.backImageLarge || selectedCard.backImageNormal
      : selectedCard.imageLarge || selectedCard.imageNormal;
  const activeFace =
    selectedCard.faces && selectedCard.faces.length > 1
      ? selectedCard.faces[flipped ? 1 : 0]
      : null;

  const activeSourceOwned =
    (sourceOwnedId && getExactOwnedCount(sourceOwnedId, collection) > 0
      ? collection[sourceOwnedId]
      : ownership.ownedPrintings[0]) || null;

  const formatEntryQty = (entry: CollectionEntry) => {
    const parts: string[] = [];
    if (entry.quantity > 0) parts.push(`×${entry.quantity}`);
    if (entry.foilQuantity > 0) parts.push(`★${entry.foilQuantity}`);
    return parts.join(' ');
  };

  const adjustCollection = async (
    deltaNonFoil: number,
    deltaFoil: number,
    target: CardData = selectedCard
  ) => {
    const existing = collection[target.id];
    const currentTotal = (existing?.quantity || 0) + (existing?.foilQuantity || 0);
    const nextQty = Math.max(0, (existing?.quantity || 0) + deltaNonFoil);
    const nextFoil = Math.max(0, (existing?.foilQuantity || 0) + deltaFoil);
    const isAdding = nextQty + nextFoil > currentTotal;

    // When adding a copy of the currently selected unowned printing via the left-column +1, use its inline input
    if (
      isAdding &&
      target.id === selectedCard.id &&
      currentTotal === 0
    ) {
      const cleaned = paidInput.replace(/[$,\s]/g, '').trim();
      if (!cleaned) {
        setPaidRequiredError('Enter what you paid for this card first (or click $0 Pull / Market).');
        return;
      }
      const parsed = Number(cleaned);
      if (!Number.isFinite(parsed) || parsed < 0) {
        setPaidRequiredError('Enter a valid non-negative dollar amount.');
        return;
      }
      setPaidRequiredError(null);
      await onUpdateCollection(target, nextQty, nextFoil, {
        addedCopyPriceUsd: Math.round(parsed * 100) / 100,
      });
      setSourceOwnedId(target.id);
      return;
    }

    // When adding another copy (of an already-owned printing or from the All Printings tab),
    // ask for that specific card's paid price so each copy is tracked individually!
    if (isAdding) {
      setPendingAddCost({ card: target, deltaNonFoil, deltaFoil });
      return;
    }

    await onUpdateCollection(target, nextQty, nextFoil);
    if (nextQty + nextFoil > 0) {
      setSourceOwnedId(target.id);
    }
  };

  const confirmPendingAddCost = async (paidPerCopy: number, resolvedCard: CardData) => {
    if (!pendingAddCost) return;
    const { deltaNonFoil, deltaFoil } = pendingAddCost;
    const existing = collection[resolvedCard.id];
    const nextQty = Math.max(0, (existing?.quantity || 0) + deltaNonFoil);
    const nextFoil = Math.max(0, (existing?.foilQuantity || 0) + deltaFoil);
    setPendingAddCost(null);
    await onUpdateCollection(resolvedCard, nextQty, nextFoil, {
      addedCopyPriceUsd: paidPerCopy,
    });
    if (nextQty + nextFoil > 0) {
      setSourceOwnedId(resolvedCard.id);
      if (resolvedCard.id !== selectedCard.id) {
        setSelectedCard(resolvedCard);
        setFlipped(false);
      }
    }
  };

  const handleReplaceProxyCustomArt = async (file: File) => {
    if (!selectedCard || !isProxyCard(selectedCard)) return;
    setReplacingCustomArt(true);
    try {
      const url = await uploadCustomCardArtFile(file);
      const updatedCard = buildProxyCardData(selectedCard, {
        proxyKind: 'custom-art',
        customImageUrl: url,
        customArtName: selectedCard.customArtName,
        existingProxyId: selectedCard.id,
      });
      const existing = collection[selectedCard.id];
      if (existing) {
        await onUpdateCollection(updatedCard, existing.quantity, existing.foilQuantity, {
          copyPrices: existing.copyPrices,
        });
      }
      setSelectedCard(updatedCard);
      setSwapNotice('Updated custom artwork!');
      window.setTimeout(() => setSwapNotice(null), 2500);
    } catch (err: unknown) {
      setSwapNotice(err instanceof Error ? err.message : 'Failed to upload custom artwork.');
    } finally {
      setReplacingCustomArt(false);
    }
  };

  const saveSingleCopyPaidPrice = async (rawValue: string | null) => {
    const existing = collection[selectedCard.id];
    if (!existing || existing.quantity + existing.foilQuantity <= 0) return;
    let nextPaid: number | null = null;
    if (rawValue !== null && rawValue.trim() !== '') {
      const cleaned = rawValue.replace(/[$,\s]/g, '');
      const parsed = Number(cleaned);
      if (!Number.isFinite(parsed) || parsed < 0) return;
      nextPaid = Math.round(parsed * 100) / 100;
    }
    const total = existing.quantity + existing.foilQuantity;
    const nextCopyPrices = Array.from({ length: total }, () => nextPaid);
    await onUpdateCollection(selectedCard, existing.quantity, existing.foilQuantity, {
      copyPrices: nextCopyPrices,
    });
    setPaidInput(nextPaid !== null ? String(nextPaid) : '');
    setPaidSaved(true);
    window.setTimeout(() => setPaidSaved(false), 1600);
  };

  const saveCopyPaidPriceAt = async (copyIndex: number, rawValue: string | null) => {
    const existing = collection[selectedCard.id];
    if (!existing || existing.quantity + existing.foilQuantity <= 0) return;
    const currentPrices = getEntryCopyPrices(existing);
    if (copyIndex < 0 || copyIndex >= currentPrices.length) return;
    let nextVal: number | null = null;
    if (rawValue !== null && rawValue.trim() !== '') {
      const cleaned = rawValue.replace(/[$,\s]/g, '');
      const parsed = Number(cleaned);
      if (!Number.isFinite(parsed) || parsed < 0) return;
      nextVal = Math.round(parsed * 100) / 100;
    }
    const nextCopyPrices = [...currentPrices];
    nextCopyPrices[copyIndex] = nextVal;
    await onUpdateCollection(selectedCard, existing.quantity, existing.foilQuantity, {
      copyPrices: nextCopyPrices,
    });
    setPaidSaved(true);
    window.setTimeout(() => setPaidSaved(false), 1400);
  };

  const handleSwitchOwnedPrinting = async (target: CardData) => {
    const fromId =
      activeSourceOwned && activeSourceOwned.card.id !== target.id
        ? activeSourceOwned.card.id
        : null;
    await onSwapCollectionPrinting(fromId, target);
    setSelectedCard(target);
    setSourceOwnedId(target.id);
    setSwapNotice(`Switched collection printing to ${target.setCode} #${target.collectorNumber}`);
    window.setTimeout(() => setSwapNotice(null), 2200);
  };

  const setDeckLandQty = async (target: CardData, nextQty: number) => {
    if (!targetDeck) return;
    const maxAllowed = targetIsCollectionDeck ? getExactOwnedCount(target.id, collection) : 99;
    const clamped = Math.max(0, Math.min(maxAllowed, nextQty));
    await onSetDeckPrintingQty(targetDeck.id, target, clamped);
  };

  const handleAddWant = async () => {
    await onAddToWantList(selectedCard, previewFoil);
    setJustAddedWant(true);
    window.setTimeout(() => setJustAddedWant(false), 1500);
  };

  const collectionDecks = decks.filter((d) => getDeckKind(d) === 'collection');
  const whatIfDecks = decks.filter((d) => getDeckKind(d) === 'whatif');
  const sandboxDecks = decks.filter((d) => getDeckKind(d) === 'sandbox');
  const friendDecks = decks.filter((d) => getDeckKind(d) === 'friend');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold relative w-full max-w-6xl max-h-[92dvh] flex flex-col overflow-hidden rounded-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="px-3 sm:px-5 py-2.5 sm:py-3.5 wood-bar flex flex-wrap items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <h2 className="font-arena text-base sm:text-xl font-bold text-[#f3dc8f] truncate">
              {selectedCard.name}
            </h2>
            <span className="plaque-gilt px-1.5 sm:px-2 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider shrink-0">
              {selectedCard.setCode} #{selectedCard.collectorNumber}
            </span>
            {getCardSpecialTag(selectedCard) && (
              <span className="hidden sm:inline-block px-2 py-0.5 text-[11px] font-semibold rounded-[2px] bg-[#1d3c5c] border border-[#9cc7ea] text-[#e8f4ff] shrink-0">
                {getCardSpecialTag(selectedCard)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 ml-auto">
            <div className="flex rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5">
              <button
                onClick={() => setTab('details')}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-arena font-bold tracking-wider rounded-[2px] transition-colors cursor-pointer ${
                  tab === 'details'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                STATS &amp; DETAILS
              </button>
              <button
                onClick={() => setTab('printings')}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-arena font-bold tracking-wider rounded-[2px] transition-colors flex items-center gap-1.5 cursor-pointer ${
                  tab === 'printings'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                <span>
                  <span className="hidden sm:inline">ALL </span>PRINTINGS
                </span>
                <span className={`px-1.5 py-0.2 text-[10px] font-mono-num rounded-[2px] ${
                  tab === 'printings' ? 'bg-[#2a1c0d] text-[#f3dc8f]' : 'bg-[#3b2413] text-[#f3dc8f]'
                }`}>
                  {loadingPrints ? '…' : prints.length}
                </span>
              </button>
            </div>

            <button
              onClick={onClose}
              className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6">
          {/* LEFT COLUMN: Card Image + Simple Collection Box + Clean Deck Box */}
          <div className="lg:col-span-4 flex flex-col items-center gap-3.5">
            <div className="relative w-full max-w-[300px]">
              <div
                className={`rounded-[14px] overflow-hidden border-2 border-[#5c4318] shadow-[0_6px_18px_rgba(0,0,0,.55)] ${
                  previewFoil ? 'foil-shimmer' : ''
                }`}
              >
                {activeImage ? (
                  <img
                    src={activeImage}
                    alt={selectedCard.name}
                    className="w-full h-auto block select-none"
                  />
                ) : (
                  <div className="aspect-[488/680] bg-[#1a1008] flex items-center justify-center text-[#f0e4c6] text-sm p-4 text-center">
                    {selectedCard.name}
                  </div>
                )}
              </div>

              <div className="mt-2.5 flex items-center justify-center gap-2">
                {hasBackFace && (
                  <button
                    onClick={() => setFlipped((f) => !f)}
                    className="arena-btn-cyan px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Flip
                  </button>
                )}
                <button
                  onClick={() => setPreviewFoil((f) => !f)}
                  className={`px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer ${
                    previewFoil ? 'arena-btn-primary' : 'arena-btn-secondary'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {previewFoil ? 'Foil On' : 'Preview Foil'}
                </button>
              </div>
            </div>

            {/* BOX 1: MY COLLECTION (Any total quantity across any printings) */}
            <div className="w-full max-w-[330px] parch-inset p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#a9874f]/60 pb-1.5">
                <span className="font-arena text-xs font-bold tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                  MY COLLECTION
                </span>
                <span className="text-xs text-[#5a4325]">
                  Total owned: <strong className="text-[#2a1c0d] font-mono-num">{ownership.anyPrintingTotal}</strong>
                </span>
              </div>

              {/* Required Paid Cost Input before adding first copy */}
              {ownership.exactTotal === 0 && (
                <div className="bg-[#fbf3dc] border border-[#c9a24a] rounded-[2px] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                      WHAT I PAID (REQUIRED TO ADD) *
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                        $
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={paidInput}
                        onChange={(e) => {
                          setPaidInput(e.target.value);
                          setPaidRequiredError(null);
                        }}
                        placeholder="0.00"
                        className={`parch-input w-full pl-5 pr-2 py-1 text-xs font-mono-num font-bold ${
                          paidRequiredError ? 'ring-2 ring-[#9e2a1e]' : ''
                        }`}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPaidInput('0');
                        setPaidRequiredError(null);
                      }}
                      className="px-2 py-1 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-[10px] font-bold text-[#2a1c0d] cursor-pointer shrink-0"
                    >
                      $0 Pull
                    </button>
                    {(selectedCard.priceUsd ?? selectedCard.priceUsdFoil) !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          setPaidInput(
                            String(selectedCard.priceUsd ?? selectedCard.priceUsdFoil ?? 0)
                          );
                          setPaidRequiredError(null);
                        }}
                        className="px-2 py-1 rounded-[2px] border border-[#2b5276] bg-[#dce8f5] hover:bg-[#c8ddf2] text-[10px] font-bold text-[#1d3c5c] cursor-pointer shrink-0"
                      >
                        Market
                      </button>
                    )}
                  </div>
                  {paidRequiredError && (
                    <div className="text-[11px] font-semibold text-[#9e2a1e]">
                      {paidRequiredError}
                    </div>
                  )}
                </div>
              )}

              {/* Non-Foil */}
              <div className="flex items-center justify-between bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-3 py-1.5">
                <div>
                  <div className="text-sm font-semibold text-[#2a1c0d]">Non-Foil</div>
                  <div className="text-[11px] font-mono-num text-[#5a4325]">{formatUsd(selectedCard.priceUsd)}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => adjustCollection(-1, 0)}
                    disabled={ownership.exactNonFoil <= 0}
                    className="w-7 h-7 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-35 text-[#2a1c0d] flex items-center justify-center border border-[#a9874f] cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-7 text-center font-mono-num font-bold text-sm text-[#2a1c0d]">
                    {ownership.exactNonFoil}
                  </span>
                  <button
                    onClick={() => adjustCollection(1, 0)}
                    className="w-7 h-7 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] border border-[#1d4a25] text-white flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Foil */}
              <div className="flex items-center justify-between bg-[#fbf3dc] border border-[#c9a24a] rounded-[2px] px-3 py-1.5">
                <div>
                  <div className="text-sm font-semibold text-[#7a5414] flex items-center gap-1">
                    <Sparkles className="w-3 h-3" /> Foil
                  </div>
                  <div className="text-[11px] font-mono-num text-[#5a4325]">{formatUsd(selectedCard.priceUsdFoil)}</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => adjustCollection(0, -1)}
                    disabled={ownership.exactFoil <= 0}
                    className="w-7 h-7 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-35 text-[#2a1c0d] flex items-center justify-center border border-[#a9874f] cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-7 text-center font-mono-num font-bold text-sm text-[#7a5414]">
                    {ownership.exactFoil}
                  </span>
                  <button
                    onClick={() => adjustCollection(0, 1)}
                    className="w-7 h-7 rounded-[2px] bg-[#c9a24a] hover:bg-[#d8b45c] border border-[#6b4c14] text-[#2a1c0d] flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Proxy Status Banner + Replace Custom Art OR Add as Proxy button */}
              {isProxyCard(selectedCard) ? (
                <div className="rounded-[3px] border-2 border-[#6b3fa0] bg-[#f4ebff] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-arena text-[10px] font-black uppercase tracking-wider text-[#3b1560] flex items-center gap-1">
                      <ImageIcon className="w-3.5 h-3.5 text-[#6b3fa0]" />
                      {getProxyArtMode(selectedCard) === 'custom-art'
                        ? 'Custom Artwork Proxy'
                        : 'Official-Art Proxy'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded-[2px] bg-[#5a2d82] text-[#f7f0ff] text-[9px] font-arena font-bold uppercase">
                      Proxy $ Pool
                    </span>
                  </div>
                  {selectedCard.customArtName && (
                    <div className="text-[11px] font-semibold text-[#52396e]">
                      Art: {selectedCard.customArtName}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={replacingCustomArt}
                    onClick={() => replaceArtInputRef.current?.click()}
                    className="w-full py-1.5 px-2.5 rounded-[2px] bg-[#6e124e] hover:bg-[#8a1a63] text-white border border-[#e39ac9]/60 text-[11px] font-arena font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {replacingCustomArt ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    {getProxyArtMode(selectedCard) === 'custom-art'
                      ? 'Replace Custom Artwork'
                      : 'Upload Custom Artwork'}
                  </button>
                  {onOpenInProxyStudio && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenInProxyStudio(selectedCard);
                        onClose();
                      }}
                      className="w-full py-1.5 px-2.5 rounded-[2px] bg-[#3b250e] hover:bg-[#523415] text-[#f6e3b3] border border-[#c9a24a] text-[11px] font-arena font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#f3dc8f]" />
                      Edit Art &amp; Frame in Proxy Studio
                    </button>
                  )}
                  <input
                    ref={replaceArtInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleReplaceProxyCustomArt(f);
                      e.target.value = '';
                    }}
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAddCost({
                        card: selectedCard,
                        deltaNonFoil: 1,
                        deltaFoil: 0,
                        initialProxyMode: true,
                      })
                    }
                    className="w-full py-1.5 px-2.5 rounded-[2px] bg-[#efe3ff] hover:bg-[#e1caff] text-[#3b1560] border border-[#8a52c4] text-[11px] font-arena font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#5a2d82]" />
                    Add as Proxy / Custom Artwork
                  </button>
                  {onOpenInProxyStudio && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenInProxyStudio(selectedCard);
                        onClose();
                      }}
                      className="w-full py-1.5 px-2.5 rounded-[2px] bg-[#f7edd2] hover:bg-[#ecdcb2] text-[#3f2509] border border-[#b5965e] text-[11px] font-arena font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#8a5d10]" />
                      Design Custom Proxy in Proxy Studio
                    </button>
                  )}
                </div>
              )}

              {/* What I Actually Paid vs Market Price (strictly per-card / per-copy for THIS printing) */}
              {ownership.exactTotal > 0 && (() => {
                const copyPrices = getEntryCopyPrices(selectedEntry);
                const selectedIsProxy = isProxyCard(selectedCard);
                const marketTotal =
                  ownership.exactNonFoil * (selectedCard.priceUsd || 0) +
                  ownership.exactFoil * (selectedCard.priceUsdFoil ?? selectedCard.priceUsd ?? 0);
                const marketUnit =
                  ownership.exactNonFoil === 0 && ownership.exactFoil > 0
                    ? selectedCard.priceUsdFoil ?? selectedCard.priceUsd
                    : selectedCard.priceUsd ?? selectedCard.priceUsdFoil;
                const paidTotal = getEntryTotalPaid(selectedEntry);
                const diff = !selectedIsProxy && paidTotal !== null ? marketTotal - paidTotal : null;
                const pct =
                  diff !== null && paidTotal !== null && paidTotal > 0
                    ? (diff / paidTotal) * 100
                    : null;

                return (
                  <div className="pt-2 border-t border-[#a9874f]/60 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-arena text-[10px] font-bold uppercase tracking-wider ${
                          selectedIsProxy ? 'text-[#431c66]' : 'text-[#4a2c0c]'
                        }`}
                      >
                        {selectedIsProxy
                          ? 'PROXY COST PAID (SEPARATE POOL)'
                          : `WHAT I PAID (${selectedCard.setCode} #${selectedCard.collectorNumber})`}
                      </span>
                      <div className="flex items-center gap-2">
                        {paidSaved && (
                          <span className="text-[10px] font-bold text-[#2f6e3a]">Saved ✓</span>
                        )}
                        <button
                          type="button"
                          onClick={() => setPaidEditorOpen((v) => !v)}
                          aria-expanded={paidEditorOpen}
                          className="text-[10px] font-arena font-bold text-[#2b5276] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <span>
                            {paidEditorOpen
                              ? 'Hide'
                              : copyPrices.length > 1
                                ? `Edit (${copyPrices.length})`
                                : 'Edit'}
                          </span>
                          <ChevronDown
                            className={`w-3 h-3 transition-transform ${paidEditorOpen ? 'rotate-180' : ''}`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Market vs Paid Summary (always visible, compact) */}
                    <div className="grid grid-cols-3 gap-1.5 text-center bg-[#fbf3dc] border border-[#a9874f]/80 rounded-[2px] px-2 py-1.5">
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">Market</div>
                        <div className="text-xs font-mono-num font-bold text-[#2a1c0d]">
                          {formatUsd(marketTotal)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">Paid</div>
                        <div className="text-xs font-mono-num font-bold text-[#2b5276]">
                          {paidTotal !== null ? formatUsd(paidTotal) : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">Gain/Loss</div>
                        <div
                          className={`text-xs font-mono-num font-bold ${
                            diff === null
                              ? 'text-[#7c623d]'
                              : diff >= 0
                                ? 'text-[#2f6e3a]'
                                : 'text-[#9e2a1e]'
                          }`}
                        >
                          {diff === null
                            ? '—'
                            : `${diff >= 0 ? '+' : '-'}${formatUsd(Math.abs(diff))}`}
                        </div>
                        {pct !== null && (
                          <div
                            className={`text-[9px] font-mono-num font-semibold ${
                              diff! >= 0 ? 'text-[#2f6e3a]' : 'text-[#9e2a1e]'
                            }`}
                          >
                            ({diff! >= 0 ? '+' : ''}
                            {pct.toFixed(0)}%)
                          </div>
                        )}
                      </div>
                    </div>

                    {paidEditorOpen && (
                      copyPrices.length === 1 ? (
                      <>
                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                              $
                            </span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={paidInput}
                              onChange={(e) => setPaidInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveSingleCopyPaidPrice(paidInput);
                              }}
                              placeholder="0.00 (this card)"
                              className="parch-input w-full pl-6 pr-2 py-1 text-xs font-mono-num"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => saveSingleCopyPaidPrice(paidInput)}
                            className="arena-btn-primary px-2.5 py-1 text-[11px] cursor-pointer shrink-0"
                          >
                            SAVE
                          </button>
                          {copyPrices[0] !== null && (
                            <button
                              type="button"
                              onClick={() => saveSingleCopyPaidPrice(null)}
                              title="Clear paid price for this card"
                              className="px-1.5 py-1 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-[10px] font-bold text-[#5a4325] cursor-pointer shrink-0"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        {marketUnit !== null && marketUnit !== undefined && (
                          <button
                            type="button"
                            onClick={() => saveSingleCopyPaidPrice(String(marketUnit))}
                            className="text-[10px] font-semibold text-[#2b5276] hover:underline cursor-pointer"
                          >
                            Use Market ({formatUsd(marketUnit)})
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="text-[10px] text-[#5a4325]">
                          Tracked per copy (only affects this printing):
                        </div>
                        <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
                          {copyPrices.map((_, idx) => {
                            const isFoilCopy = idx >= ownership.exactNonFoil;
                            const valStr = copyPaidInputs[idx] ?? '';
                            return (
                              <div key={idx} className="flex items-center gap-1.5">
                                <span
                                  className={`text-[10px] font-mono-num font-bold w-16 shrink-0 ${
                                    isFoilCopy ? 'text-[#7a5414]' : 'text-[#4a2c0c]'
                                  }`}
                                >
                                  #{idx + 1} {isFoilCopy ? '★Foil' : 'Reg'}
                                </span>
                                <div className="relative flex-1">
                                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] font-mono-num font-bold text-[#5a4325]">
                                    $
                                  </span>
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={valStr}
                                    onChange={(e) => {
                                      const next = [...copyPaidInputs];
                                      next[idx] = e.target.value;
                                      setCopyPaidInputs(next);
                                    }}
                                    onBlur={() => saveCopyPaidPriceAt(idx, copyPaidInputs[idx] ?? '')}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        saveCopyPaidPriceAt(idx, copyPaidInputs[idx] ?? '');
                                      }
                                    }}
                                    placeholder="0.00"
                                    className="parch-input w-full pl-5 pr-1.5 py-0.5 text-[11px] font-mono-num"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => saveCopyPaidPriceAt(idx, copyPaidInputs[idx] ?? '')}
                                  className="px-1.5 py-0.5 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-[10px] font-bold text-[#2a1c0d] cursor-pointer shrink-0"
                                >
                                  Save
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )
                    )}
                  </div>
                );
              })()}

              {/* For singleton cards only: quick replace printing if you own a different printing */}
              {!isMultiCopy && activeSourceOwned && activeSourceOwned.card.id !== selectedCard.id && (
                <button
                  onClick={() => handleSwitchOwnedPrinting(selectedCard)}
                  className="w-full arena-btn-primary py-1.5 px-2 text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Repeat className="w-3 h-3" />
                  Switch Owned ({activeSourceOwned.card.setCode} #{activeSourceOwned.card.collectorNumber} → {selectedCard.setCode} #{selectedCard.collectorNumber})
                </button>
              )}

              {swapNotice && (
                <div className="text-xs text-center text-[#2f6e3a] font-semibold">{swapNotice}</div>
              )}

              {/* Owned printings summary for Basic Lands */}
              {isMultiCopy && ownership.ownedPrintings.length > 0 && (
                <div className="pt-1.5 border-t border-[#a9874f]/50 flex flex-wrap gap-1">
                  {ownership.ownedPrintings.map((op) => (
                    <button
                      key={op.card.id}
                      onClick={() => {
                        setSelectedCard(op.card);
                        setFlipped(false);
                      }}
                      className={`px-1.5 py-0.5 rounded-[2px] text-[11px] font-mono-num font-bold border cursor-pointer ${
                        op.card.id === selectedCard.id
                          ? 'bg-[#c9a24a] border-[#5a4012] text-[#2a1c0d]'
                          : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:border-[#6e5018]'
                      }`}
                    >
                      {op.card.setCode} #{op.card.collectorNumber} {formatEntryQty(op)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* BOX 2: DECK ACTIONS */}
            {decks.length > 0 && (
              <div
                className={`w-full max-w-[330px] rounded-[3px] p-3.5 space-y-2.5 border ${
                  targetIsFriend
                    ? 'bg-[#f1e7ff] border-[#5a2d82]'
                    : targetIsWhatIf
                      ? 'bg-[#e3edf7] border-[#2b5276]'
                      : targetIsSandbox
                        ? 'bg-[#e0f5ef] border-[#1b6355]'
                        : 'bg-[#f6e8c8] border-[#6e5018]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-arena text-xs font-bold tracking-wider flex items-center gap-1.5 truncate ${
                      targetIsFriend
                        ? 'text-[#431c66]'
                        : targetIsWhatIf
                          ? 'text-[#1d3c5c]'
                          : targetIsSandbox
                            ? 'text-[#12453b]'
                            : 'text-[#4a2c0c]'
                    }`}
                  >
                    {targetIsFriend ? (
                      <Users className="w-3.5 h-3.5 shrink-0" />
                    ) : targetIsWhatIf ? (
                      <GitBranch className="w-3.5 h-3.5 shrink-0" />
                    ) : targetIsSandbox ? (
                      <FlaskConical className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Swords className="w-3.5 h-3.5 shrink-0" />
                    )}
                    {activeDeck ? activeDeck.name.toUpperCase() : 'DECK'}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-[2px] text-[9px] font-arena font-bold uppercase shrink-0 border ${
                      targetIsFriend
                        ? 'bg-[#5a2d82] text-[#f7f0ff] border-[#3a1959]'
                        : targetIsWhatIf
                          ? 'bg-[#2b5276] text-[#f3f7fc] border-[#1d3c5c]'
                          : targetIsSandbox
                            ? 'bg-[#1b6355] text-[#ecfffb] border-[#104238]'
                            : 'bg-[#c9a24a] text-[#2a1c0d] border-[#6b4c14]'
                    }`}
                  >
                    {targetIsFriend
                      ? targetDeck?.ownerName
                        ? `Friend · ${targetDeck.ownerName}`
                        : "Friend's Deck"
                      : targetIsWhatIf
                        ? 'What-If Deck'
                        : targetIsSandbox
                          ? 'Sandbox Deck'
                          : 'Physical Deck'}
                  </span>
                </div>

                {/* Deck selector when opened outside a deck */}
                {!activeDeck && (
                  <select
                    value={selectedDeckId}
                    onChange={(e) => setSelectedDeckId(e.target.value)}
                    className="parch-input w-full px-2.5 py-1.5 text-sm"
                  >
                    {collectionDecks.length > 0 && (
                      <optgroup label="Physical Decks (Owned Only)">
                        {collectionDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {whatIfDecks.length > 0 && (
                      <optgroup label="What-If Decks (From Physical)">
                        {whatIfDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {sandboxDecks.length > 0 && (
                      <optgroup label="Sandbox Decks (Free Play)">
                        {sandboxDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {friendDecks.length > 0 && (
                      <optgroup label="Friends' Decks">
                        {friendDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.ownerName ? `${d.name} (${d.ownerName})` : d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                )}

                {targetDeck && isMultiCopy ? (
                  /* BASIC LANDS / MULTI-COPY IN DECK */
                  <div className="space-y-2">
                    {targetIsCollectionDeck && ownership.exactTotal === 0 ? (
                      <div className="rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] p-2.5 text-xs text-[#5a4325] flex items-center gap-2">
                        <Lock className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                        <span>Add copies of this printing to your Collection above to use it in this deck.</span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] px-2.5 py-1.5">
                        <div>
                          <div className="text-sm font-semibold text-[#2a1c0d]">In Deck (This Art)</div>
                          <div className="text-[11px] text-[#5a4325]">
                            {targetIsCollectionDeck
                              ? `Max ${ownership.exactTotal} owned`
                              : `${deckTotalForCard} total in brew`}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setDeckLandQty(selectedCard, selectedDeckQty - 1)}
                            disabled={selectedDeckQty <= 0}
                            className="w-7 h-7 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-35 text-[#2a1c0d] border border-[#a9874f] flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-7 text-center font-mono-num font-bold text-sm text-[#2b5276]">
                            {selectedDeckQty}
                          </span>
                          <button
                            onClick={() => setDeckLandQty(selectedCard, selectedDeckQty + 1)}
                            disabled={targetIsCollectionDeck && selectedDeckQty >= ownership.exactTotal}
                            className="w-7 h-7 rounded-[2px] bg-[#2b5276] hover:bg-[#3b6a96] disabled:opacity-35 border border-[#1d3c5c] text-white flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {ownership.ownedPrintings.length > 0 && (
                      <button
                        onClick={() => onApplyOwnedPrintingsToDeck(targetDeck.id, selectedCard, 'put_all')}
                        className="w-full arena-btn-primary py-1.5 text-[11px] cursor-pointer"
                      >
                        PUT ALL OWNED PRINTINGS IN DECK (×{ownership.anyPrintingTotal})
                      </button>
                    )}
                  </div>
                ) : targetDeck ? (
                  /* NON-LAND / NON-BASIC SINGLETON (STRICT 1-OF) */
                  <div className="space-y-2">
                    {singletonDeckEntry ? (
                      singletonDeckEntry.card.id === selectedCard.id ? (
                        <div className="flex items-center gap-2">
                          <div className="flex-1 py-1.5 px-2.5 rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a] text-[#1e4d26] text-xs font-bold flex items-center justify-center gap-1.5">
                            <Check className="w-3.5 h-3.5" />
                            In Deck (1 / 1)
                          </div>
                          <button
                            onClick={() => onRemoveCardFromDeck(targetDeck.id, selectedCard)}
                            title="Remove from Deck"
                            className="arena-btn-pink px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove
                          </button>
                        </div>
                      ) : targetIsCollectionDeck && ownership.exactTotal === 0 ? (
                        <div className="rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] p-2 text-xs text-[#5a4325] flex items-center gap-2">
                          <Lock className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                          <span>
                            Already in deck as <strong>{singletonDeckEntry.card.setCode} #{singletonDeckEntry.card.collectorNumber}</strong>. Own this printing first to switch to it.
                          </span>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            if (onSwapPrintingInDeck && activeDeck?.id === targetDeck.id) {
                              onSwapPrintingInDeck(selectedCard);
                            } else {
                              onAddSingletonToDeck(targetDeck.id, selectedCard);
                            }
                          }}
                          className="w-full arena-btn-cyan py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Repeat className="w-3.5 h-3.5" />
                          SWITCH DECK ART TO {selectedCard.setCode} #{selectedCard.collectorNumber}
                        </button>
                      )
                    ) : targetIsCollectionDeck && ownership.exactTotal === 0 ? (
                      <div className="rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] p-2.5 text-xs text-[#5a4325] flex items-center gap-2">
                        <Lock className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                        <span>Not in your Collection yet. Add it above (or use a What-If Deck) to put it in a deck.</span>
                      </div>
                    ) : (
                      <button
                        onClick={() => onAddSingletonToDeck(targetDeck.id, selectedCard)}
                        className="w-full arena-btn-primary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        ADD TO {targetIsFriend ? "FRIEND'S DECK" : targetIsWhatIf ? 'WHAT-IF' : targetIsSandbox ? 'SANDBOX' : 'DECK'} (1)
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            )}

            {/* BOX 3: WANT LIST */}
            <button
              onClick={handleAddWant}
              className="w-full max-w-[330px] arena-btn-secondary py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {justAddedWant ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#a3f0ae]" />
                  ADDED TO WANT LIST
                </>
              ) : (
                <>
                  <Heart className="w-3.5 h-3.5 text-[#f3dc8f]" />
                  ADD TO WANT LIST
                </>
              )}
            </button>
          </div>

          {/* RIGHT COLUMN: Details OR Clean All Printings Gallery */}
          <div className="lg:col-span-8 flex flex-col min-w-0">
            {tab === 'details' ? (
              <div className="space-y-4">
                {/* 1. Oracle Text & Core Card Header */}
                <div className="parch-inset p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-arena text-xl font-bold text-[#2a1606]">
                        {activeFace ? activeFace.name : selectedCard.name}
                      </div>
                      <div className="text-[15px] italic text-[#5a4325]">
                        {activeFace ? activeFace.typeLine : selectedCard.typeLine}
                      </div>
                    </div>
                    <ManaCost cost={activeFace ? activeFace.manaCost : selectedCard.manaCost} size="md" />
                  </div>

                  <div className="arena-divider" />

                  <OracleText text={activeFace ? activeFace.oracleText : selectedCard.oracleText} />

                  {(activeFace?.flavorText || selectedCard.flavorText) && (
                    <p className="text-[15px] italic text-[#5a4325] border-l-2 border-[#c9a24a] pl-3 pt-1">
                      {activeFace?.flavorText || selectedCard.flavorText}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {(activeFace?.power ?? selectedCard.power) !== undefined && (
                      <span className="plaque-gilt px-2.5 py-0.5 text-xs font-bold">
                        P/T: {activeFace?.power ?? selectedCard.power} / {activeFace?.toughness ?? selectedCard.toughness}
                      </span>
                    )}
                    {(activeFace?.loyalty ?? selectedCard.loyalty) !== undefined && (
                      <span className="px-2.5 py-0.5 rounded-[2px] bg-[#2b5276] border border-[#1d3c5c] text-xs font-arena font-bold text-white">
                        Loyalty: {activeFace?.loyalty ?? selectedCard.loyalty}
                      </span>
                    )}
                    {cardStats.defense && (
                      <span className="px-2.5 py-0.5 rounded-[2px] bg-[#6e3b20] border border-[#3d1f0e] text-xs font-arena font-bold text-white">
                        Defense: {cardStats.defense}
                      </span>
                    )}
                    {cardStats.canBeCommander && (
                      <span className="px-2 py-0.5 rounded-[2px] bg-[#c9a24a]/30 border border-[#8a6518] text-[11px] font-arena font-bold text-[#4a2c0c] inline-flex items-center gap-1">
                        <Crown className="w-3 h-3 text-[#8a6518]" />
                        Can Be Commander
                      </span>
                    )}
                    {cardStats.isGameChanger && (
                      <span className="px-2 py-0.5 rounded-[2px] bg-[#752718] border border-[#d9957d] text-[11px] font-arena font-bold text-[#ffece6] inline-flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        Game Changer
                      </span>
                    )}
                    {liveStats?.reserved && (
                      <span className="px-2 py-0.5 rounded-[2px] bg-[#2a1c0d] border border-[#c9a24a] text-[11px] font-arena font-bold text-[#f3dc8f]">
                        Reserved List
                      </span>
                    )}
                    {liveStats?.storySpotlight && (
                      <span className="px-2 py-0.5 rounded-[2px] bg-[#1d3c5c] border border-[#9cc7ea] text-[11px] font-arena font-bold text-[#e8f4ff]">
                        Story Spotlight
                      </span>
                    )}
                  </div>
                </div>

                {/* 2. Commander Ratings & Power KPI Row */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {/* Card Power / Impact */}
                  <div className="parch-inset p-3 space-y-1">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1">
                      <Gauge className="w-3 h-3 text-[#2b5276]" />
                      Power Impact
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-lg font-mono-num font-extrabold text-[#1d3c5c]">
                        {cardStats.powerScore}
                      </span>
                      <span className="text-[11px] font-mono-num text-[#5a4325]">/ 100</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#dec792] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${cardStats.powerScore}%`,
                          backgroundColor:
                            cardStats.powerScore >= 85
                              ? '#8a2b1d'
                              : cardStats.powerScore >= 70
                                ? '#2b5276'
                                : cardStats.powerScore >= 55
                                  ? '#2f6e3a'
                                  : '#8a6518',
                        }}
                      />
                    </div>
                    <div className="text-[11px] font-semibold text-[#4a2c0c]">
                      {cardStats.powerTier}
                    </div>
                  </div>

                  {/* Salt Score */}
                  <div className="parch-inset p-3 space-y-1">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1">
                      <Flame className="w-3 h-3 text-[#9e2a1e]" />
                      Salt Score
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-lg font-mono-num font-extrabold text-[#2a1c0d]">
                        {cardStats.salt.toFixed(2)}
                      </span>
                      <span
                        className={`px-1.5 py-0.2 rounded-[2px] text-[10px] font-arena font-bold uppercase ${
                          cardStats.saltRating === 'Extra Salty'
                            ? 'bg-[#752718] text-white'
                            : cardStats.saltRating === 'Salty'
                              ? 'bg-[#c9602a] text-white'
                              : cardStats.saltRating === 'Spicy'
                                ? 'bg-[#c9a24a] text-[#2a1c0d]'
                                : 'bg-[#dcecd8] text-[#1e4d26]'
                        }`}
                      >
                        {cardStats.saltRating}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#5a4325]">
                      {loadingLiveStats && cardStats.saltSource === 'Estimated'
                        ? 'Syncing EDHREC…'
                        : cardStats.saltSource}
                    </div>
                  </div>

                  {/* EDHREC Rank */}
                  <div className="parch-inset p-3 space-y-1">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1">
                      <TrendingUp className="w-3 h-3 text-[#2f6e3a]" />
                      EDHREC Rank
                    </div>
                    {loadingLiveStats && cardStats.edhrecRank === null ? (
                      <div className="flex items-center gap-1.5 pt-1 text-xs text-[#5a4325]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#8a6518]" />
                        Loading…
                      </div>
                    ) : cardStats.edhrecRank !== null ? (
                      <>
                        <div className="text-lg font-mono-num font-extrabold text-[#2a1c0d]">
                          #{cardStats.edhrecRank.toLocaleString()}
                        </div>
                        <div className="text-[11px] font-semibold text-[#2f6e3a] truncate">
                          {cardStats.edhrecTier}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-base font-mono-num font-bold text-[#7c623d]">—</div>
                        <div className="text-[11px] text-[#5a4325]">Unranked</div>
                      </>
                    )}
                  </div>

                  {/* Bracket Impact */}
                  <div className="parch-inset p-3 space-y-1">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1">
                      <Shield className="w-3 h-3 text-[#8a6518]" />
                      Bracket Floor
                    </div>
                    <div className="text-base font-arena font-extrabold text-[#2a1c0d]">
                      {cardStats.minBracket === 1
                        ? 'Bracket 1–2'
                        : cardStats.minBracket === 5
                          ? 'Bracket 5'
                          : `Bracket ${cardStats.minBracket}+`}
                    </div>
                    <div className="text-[11px] text-[#5a4325] leading-snug">
                      {cardStats.minBracketLabel}
                    </div>
                  </div>
                </div>

                {/* 3. Roles, Synergy Archetypes, Bracket Flags & Keywords */}
                <div className="parch-inset p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-[#a9874f]/50 pb-1.5">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-[#7a5428]" />
                      ROLES, SYNERGY &amp; COMMANDER FLAGS
                    </span>
                    {cardStats.twoCardComboCount > 0 && (
                      <span className="px-2 py-0.5 rounded-[2px] bg-[#4e266d] text-[#f5e8ff] text-[10px] font-arena font-bold">
                        {cardStats.twoCardComboCount} Known 2-Card Combo{cardStats.twoCardComboCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>

                  {/* Active Deck Synergy Callout */}
                  {cardStats.activeDeckSynergy && (
                    <div
                      className={`rounded-[2px] px-3 py-2 border text-xs flex flex-wrap items-center justify-between gap-2 ${
                        !cardStats.activeDeckSynergy.fitsColorIdentity
                          ? 'bg-[#f8e1dd] border-[#9e2a1e]/60 text-[#6e1c13]'
                          : 'bg-[#e3edf7] border-[#2b5276]/60 text-[#1d3c5c]'
                      }`}
                    >
                      <div>
                        <span className="font-arena font-bold uppercase text-[10px] tracking-wider mr-1.5">
                          WITH {cardStats.activeDeckSynergy.commanderName}:
                        </span>
                        <span className="font-semibold">
                          {cardStats.activeDeckSynergy.synergyLabel}
                        </span>
                      </div>
                      {cardStats.activeDeckSynergy.matchedThemes.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {cardStats.activeDeckSynergy.matchedThemes.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded-[2px] bg-[#2b5276] text-white text-[10px] font-semibold"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Bracket & Special Rule Flags */}
                  {(cardStats.isGameChanger ||
                    cardStats.isExtraTurn ||
                    cardStats.isMassLandDenial ||
                    cardStats.isTutor ||
                    cardStats.isFastManaOrFree) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-arena font-bold uppercase text-[#5a4325] mr-1">
                        Flags:
                      </span>
                      {cardStats.isGameChanger && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#752718] text-white text-[11px] font-bold">
                          Game Changer
                        </span>
                      )}
                      {cardStats.isFastManaGameChanger && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#9c3d0c] text-[#fff6e5] text-[11px] font-bold">
                          Permanent Fast Mana GC (B4+)
                        </span>
                      )}
                      {cardStats.isMassLandDenial && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#9e2a1e] text-white text-[11px] font-bold">
                          Mass Land Denial
                        </span>
                      )}
                      {cardStats.isExtraTurn && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#2b5276] text-white text-[11px] font-bold">
                          Extra Turn
                        </span>
                      )}
                      {cardStats.isTutor && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#4e266d] text-white text-[11px] font-bold">
                          Non-Land Tutor
                        </span>
                      )}
                      {cardStats.isFastManaOrFree && (
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#8a6518] text-[#fff8e0] text-[11px] font-bold">
                          Fast Mana / Free Interaction
                        </span>
                      )}
                    </div>
                  )}

                  {/* Detected Roles */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-arena font-bold uppercase text-[#5a4325] mr-1">
                      Roles:
                    </span>
                    {cardStats.roles.length > 0 ? (
                      cardStats.roles.map((role) => {
                        const cls =
                          role.tone === 'gold'
                            ? 'bg-[#f4e0a6] border-[#a9874f] text-[#4a2c0c]'
                            : role.tone === 'green'
                              ? 'bg-[#dcecd8] border-[#2f6e3a]/60 text-[#1e4d26]'
                              : role.tone === 'blue'
                                ? 'bg-[#dce8f5] border-[#2b5276]/60 text-[#1d3c5c]'
                                : role.tone === 'red'
                                  ? 'bg-[#f8e1dd] border-[#9e2a1e]/60 text-[#752718]'
                                  : role.tone === 'purple'
                                    ? 'bg-[#eee1f8] border-[#66368a]/60 text-[#451d63]'
                                    : 'bg-[#ead9b1] border-[#a9874f] text-[#4a2c0c]';
                        return (
                          <span
                            key={role.id}
                            className={`px-2 py-0.5 rounded-[2px] border text-[11px] font-semibold ${cls}`}
                          >
                            {role.label}
                          </span>
                        );
                      })
                    ) : (
                      <span className="text-xs italic text-[#7c623d]">General / Theme Slot</span>
                    )}
                  </div>

                  {/* Synergy Archetypes */}
                  {cardStats.synergyThemes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-arena font-bold uppercase text-[#5a4325] mr-1">
                        Synergy Themes:
                      </span>
                      {cardStats.synergyThemes.map((t) => (
                        <span
                          key={t.id}
                          title={t.isPayoff ? 'Primary Payoff / Engine' : 'Theme Support'}
                          className={`px-2 py-0.5 rounded-[2px] border text-[11px] font-semibold ${
                            t.isPayoff
                              ? 'bg-[#1d3c5c] border-[#9cc7ea] text-[#eef6ff]'
                              : 'bg-[#fbf3dc] border-[#a9874f] text-[#4a2c0c]'
                          }`}
                        >
                          {t.isPayoff ? '★ ' : ''}
                          {t.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Official Scryfall Keywords */}
                  {liveStats && liveStats.keywords.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-arena font-bold uppercase text-[#5a4325] mr-1">
                        Keywords:
                      </span>
                      {liveStats.keywords.map((kw) => (
                        <span
                          key={kw}
                          className="px-2 py-0.5 rounded-[2px] bg-[#ead9b1] border border-[#a9874f]/80 text-[11px] font-medium text-[#2a1c0d]"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* 4. Mana, Combat & Print Specs Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="parch-inset p-3">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      Mana Value &amp; Pips
                    </div>
                    <div className="text-sm font-mono-num font-bold text-[#2a1c0d] mt-1">
                      CMC {cardStats.cmc}
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-0.5">
                      {cardStats.primaryType === 'Lands'
                        ? 'Land (0 Mana)'
                        : `${cardStats.pips.coloredPips} colored${cardStats.pips.generic > 0 ? ` • ${cardStats.pips.generic} generic` : ''}${cardStats.pips.xCount > 0 ? ` • ${cardStats.pips.xCount}X` : ''}`}
                    </div>
                  </div>

                  <div className="parch-inset p-3">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      Color Identity
                    </div>
                    <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                      {cardStats.colorIdentity.length > 0 ? (
                        cardStats.colorIdentity.map((c) => <ManaPipChip key={c} code={c} />)
                      ) : (
                        <ManaPipChip code="C" />
                      )}
                    </div>
                    {cardStats.producedMana.length > 0 && (
                      <div className="flex items-center gap-1 mt-1.5 text-[10px] text-[#5a4325]">
                        <span className="font-semibold">Taps:</span>
                        {cardStats.producedMana.map((c) => (
                          <ManaPipChip key={`p-${c}`} code={c} />
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="parch-inset p-3">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      {cardStats.totalPT !== null
                        ? 'Combat Efficiency'
                        : cardStats.loyalty
                          ? 'Planeswalker'
                          : 'Card Category'}
                    </div>
                    {cardStats.totalPT !== null ? (
                      <>
                        <div className="text-sm font-mono-num font-bold text-[#2a1c0d] mt-1">
                          {cardStats.powerNum}/{cardStats.toughnessNum} (Total {cardStats.totalPT})
                        </div>
                        <div className="text-[11px] font-mono-num text-[#2f6e3a] font-semibold mt-0.5">
                          {cardStats.statsPerMana !== null
                            ? `${cardStats.statsPerMana.toFixed(2)} stats / mana`
                            : '0-cost body'}
                        </div>
                      </>
                    ) : cardStats.loyalty ? (
                      <>
                        <div className="text-sm font-mono-num font-bold text-[#1d3c5c] mt-1">
                          Starting Loyalty {cardStats.loyalty}
                        </div>
                        <div className="text-[11px] text-[#5a4325] mt-0.5">
                          {cardStats.cmc > 0 && Number.isFinite(Number(cardStats.loyalty))
                            ? `${(Number(cardStats.loyalty) / cardStats.cmc).toFixed(2)} loyalty / mana`
                            : 'Planeswalker'}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-semibold text-[#2a1c0d] mt-1">
                          {cardStats.primaryType}
                        </div>
                        <div className="text-[11px] text-[#5a4325] mt-0.5 truncate">
                          {cardStats.subtypes.length > 0
                            ? cardStats.subtypes.join(' • ')
                            : selectedCard.layout.replace('_', ' ')}
                        </div>
                      </>
                    )}
                  </div>

                  <div className="parch-inset p-3">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      Rarity &amp; Print
                    </div>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      <span
                        className="inline-block px-2 py-0.5 rounded-[2px] text-[11px] font-arena font-bold capitalize"
                        style={{
                          color: rarityInfo.color,
                          backgroundColor: '#2a1c0d',
                          border: `1px solid ${rarityInfo.border}`,
                        }}
                      >
                        {rarityInfo.label}
                      </span>
                      {liveStats && (
                        <span className="text-[10px] font-semibold text-[#5a4325]">
                          {liveStats.reprint ? 'Reprint' : '1st Print'}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#5a4325] mt-1 truncate" title={selectedCard.setName}>
                      {selectedCard.setCode} #{selectedCard.collectorNumber} • {selectedCard.releasedAt || '—'}
                    </div>
                  </div>
                </div>

                {/* 5. Multi-Market Pricing + Collection & Deck Footprint */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Market Prices */}
                  <div className="parch-inset p-3.5 space-y-2">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center justify-between border-b border-[#a9874f]/50 pb-1">
                      <span className="flex items-center gap-1.5">
                        <Coins className="w-3.5 h-3.5 text-[#8a6518]" />
                        MARKET PRICES ({selectedCard.setCode} #{selectedCard.collectorNumber})
                      </span>
                      <span className="text-[10px] font-normal text-[#5a4325] capitalize">
                        {selectedCard.finishes.join(', ')}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-xs">
                      <div className="bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2.5 py-1.5">
                        <div className="text-[10px] font-arena font-bold uppercase text-[#5a4325]">
                          Card Kingdom
                        </div>
                        <div className="font-mono-num text-[#2a1c0d] mt-0.5">
                          Reg: <strong className="text-[#2f6e3a]">{formatUsd(liveStats?.prices.ck ?? selectedCard.priceUsd)}</strong>
                        </div>
                        <div className="font-mono-num text-[#7a5414]">
                          Foil: <strong>{formatUsd(liveStats?.prices.ckFoil ?? selectedCard.priceUsdFoil)}</strong>
                        </div>
                      </div>

                      <div className="bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2.5 py-1.5">
                        <div className="text-[10px] font-arena font-bold uppercase text-[#5a4325]">
                          TCGplayer / Scryfall
                        </div>
                        <div className="font-mono-num text-[#2a1c0d] mt-0.5">
                          Reg: <strong className="text-[#2f6e3a]">{formatUsd(liveStats?.prices.tcg ?? liveStats?.prices.usd ?? selectedCard.priceUsd)}</strong>
                        </div>
                        <div className="font-mono-num text-[#7a5414]">
                          Foil: <strong>{formatUsd(liveStats?.prices.tcgFoil ?? liveStats?.prices.usdFoil ?? selectedCard.priceUsdFoil)}</strong>
                        </div>
                      </div>
                    </div>

                    {liveStats &&
                      (liveStats.prices.usdEtched !== null ||
                        liveStats.prices.eur !== null ||
                        liveStats.prices.tix !== null) && (
                        <div className="flex flex-wrap gap-3 text-[11px] font-mono-num text-[#5a4325] pt-0.5">
                          {liveStats.prices.usdEtched !== null && (
                            <span>
                              Etched: <strong className="text-[#2a1c0d]">{formatUsd(liveStats.prices.usdEtched)}</strong>
                            </span>
                          )}
                          {liveStats.prices.eur !== null && (
                            <span>
                              Cardmarket: <strong className="text-[#2a1c0d]">€{liveStats.prices.eur.toFixed(2)}</strong>
                            </span>
                          )}
                          {liveStats.prices.tix !== null && (
                            <span>
                              MTGO: <strong className="text-[#2a1c0d]">{liveStats.prices.tix.toFixed(2)} tix</strong>
                            </span>
                          )}
                        </div>
                      )}

                    <div className="text-[11px] text-[#5a4325] pt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>
                        Set: <strong className="text-[#2a1c0d]">{selectedCard.setName}</strong>
                      </span>
                      {selectedCard.borderColor && (
                        <span className="capitalize">Border: {selectedCard.borderColor}</span>
                      )}
                    </div>
                  </div>

                  {/* Your Collection & Deck Usage */}
                  <div className="parch-inset p-3.5 space-y-2">
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center justify-between border-b border-[#a9874f]/50 pb-1">
                      <span className="flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                        YOUR COLLECTION &amp; DECK USAGE
                      </span>
                      <span className="font-mono-num text-[11px] text-[#2a1c0d]">
                        {cardStats.anyPrintingOwned} owned ({cardStats.ownedPrintingsCount} art{cardStats.ownedPrintingsCount === 1 ? '' : 's'})
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-center bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2 py-1.5">
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">All-Art Val</div>
                        <div className="text-xs font-mono-num font-bold text-[#2f6e3a]">
                          {formatUsd(cardStats.allPrintingsMarketValue)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">In Phys Decks</div>
                        <div className="text-xs font-mono-num font-bold text-[#2b5276]">
                          {cardStats.physicalDeckCopiesUsed}
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] font-arena uppercase text-[#5a4325]">Loose Free</div>
                        <div className="text-xs font-mono-num font-bold text-[#4a2c0c]">
                          {cardStats.unassignedOwnedCopies}
                        </div>
                      </div>
                    </div>

                    {cardStats.allPrintingsTotalPaid !== null && cardStats.allPrintingsProfit !== null && (
                      <div className="flex items-center justify-between text-[11px] font-mono-num text-[#5a4325]">
                        <span>
                          Total Paid (all arts): <strong className="text-[#2b5276]">{formatUsd(cardStats.allPrintingsTotalPaid)}</strong>
                        </span>
                        <span
                          className={`font-bold ${
                            cardStats.allPrintingsProfit >= 0 ? 'text-[#2f6e3a]' : 'text-[#9e2a1e]'
                          }`}
                        >
                          {cardStats.allPrintingsProfit >= 0 ? '+' : '-'}
                          {formatUsd(Math.abs(cardStats.allPrintingsProfit))}
                        </span>
                      </div>
                    )}

                    {cardStats.usedInDecks.length > 0 ? (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {cardStats.usedInDecks.map((u) => (
                          <span
                            key={u.deckId}
                            className={`px-2 py-0.5 rounded-[2px] text-[10px] font-semibold border inline-flex items-center gap-1 ${
                              u.deckKind === 'friend'
                                ? 'bg-[#efe3ff] border-[#5a2d82]/60 text-[#431c66]'
                                : u.deckKind === 'whatif'
                                  ? 'bg-[#e3edf7] border-[#2b5276]/60 text-[#1d3c5c]'
                                  : u.deckKind === 'sandbox'
                                    ? 'bg-[#d8f5ee] border-[#1b6355]/60 text-[#12453b]'
                                    : 'bg-[#f4e0a6] border-[#8a6518]/70 text-[#3b240c]'
                            }`}
                          >
                            {u.isCommander && <Crown className="w-2.5 h-2.5 text-[#8a6518]" />}
                            <span className="truncate max-w-[140px]">{u.deckName}</span>
                            <span className="font-mono-num font-bold">×{u.quantity}</span>
                            {u.isMaybeboard && <span className="opacity-75">(Maybe)</span>}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-xs italic text-[#7c623d]">
                        Not currently in any Physical, What-If, Sandbox, or Friend&apos;s deck.
                      </div>
                    )}
                  </div>
                </div>

                {/* 6. Format Legalities Grid */}
                <div className="parch-inset p-3.5 space-y-2">
                  <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center justify-between border-b border-[#a9874f]/50 pb-1">
                    <span className="flex items-center gap-1.5">
                      <Scale className="w-3.5 h-3.5 text-[#7a5428]" />
                      FORMAT LEGALITIES
                    </span>
                    {loadingLiveStats && !liveStats && (
                      <span className="text-[10px] font-normal text-[#5a4325] flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" /> Loading all formats…
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-1.5">
                    {FORMAT_LEGALITY_LIST.map(({ key, label }) => {
                      const rawStatus =
                        liveStats?.legalities?.[key] ??
                        (key === 'commander' ? selectedCard.commanderLegal : undefined);
                      const status = rawStatus || 'unknown';
                      const badgeCls =
                        status === 'legal'
                          ? 'bg-[#2f6e3a] text-white'
                          : status === 'banned'
                            ? 'bg-[#9e2a1e] text-white'
                            : status === 'restricted'
                              ? 'bg-[#c9a24a] text-[#2a1c0d]'
                              : 'bg-[#d8c7a3] text-[#5a4325]';
                      const badgeLabel =
                        status === 'legal'
                          ? 'Legal'
                          : status === 'banned'
                            ? 'Banned'
                            : status === 'restricted'
                              ? 'Restr.'
                              : status === 'not_legal'
                                ? 'Not Legal'
                                : '…';

                      return (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-1 bg-[#fbf3dc] border border-[#a9874f]/60 rounded-[2px] px-2 py-1"
                        >
                          <span className="text-[11px] font-semibold text-[#2a1c0d] truncate">
                            {label}
                          </span>
                          <span
                            className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-arena font-bold uppercase shrink-0 ${badgeCls}`}
                          >
                            {badgeLabel}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 7. Official Rulings (Collapsible) */}
                {liveStats && liveStats.rulings.length > 0 && (
                  <div className="parch-inset p-3.5 space-y-2">
                    <button
                      type="button"
                      onClick={() => setRulingsOpen((v) => !v)}
                      aria-expanded={rulingsOpen}
                      className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-[#7a5428]" />
                        OFFICIAL RULINGS ({liveStats.rulings.length})
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-[#5a4325] transition-transform ${
                          rulingsOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {rulingsOpen && (
                      <div className="space-y-2 pt-2 border-t border-[#a9874f]/50 max-h-60 overflow-y-auto pr-1">
                        {liveStats.rulings.map((r, idx) => (
                          <div
                            key={`${r.publishedAt}-${idx}`}
                            className="bg-[#fbf3dc] border border-[#a9874f]/60 rounded-[2px] p-2.5 text-xs text-[#2a1c0d] space-y-1"
                          >
                            <div className="text-[10px] font-mono-num font-bold text-[#7a5414]">
                              {r.publishedAt} • {r.source.toUpperCase()}
                            </div>
                            <div className="leading-relaxed">{r.comment}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Quick Jump + External Resources */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <button
                    onClick={() => setTab('printings')}
                    className="arena-btn-primary px-4 py-2 text-xs cursor-pointer"
                  >
                    BROWSE ALL {loadingPrints ? '…' : prints.length} PRINTINGS
                  </button>

                  <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm text-[#5a4325]">
                    {selectedCard.artist && <span className="italic">Art by {selectedCard.artist}</span>}
                    {(liveStats?.links.scryfall || selectedCard.scryfallUri) && (
                      <a
                        href={liveStats?.links.scryfall || selectedCard.scryfallUri}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#2b5276] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        Scryfall <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {liveStats?.links.edhrec && (
                      <a
                        href={liveStats.links.edhrec}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#2b5276] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        EDHREC <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {liveStats?.links.tcgplayer && (
                      <a
                        href={liveStats.links.tcgplayer}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#2b5276] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        TCGplayer <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {liveStats?.links.cardkingdom && (
                      <a
                        href={liveStats.links.cardkingdom}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#2b5276] font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        Card Kingdom <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* ALL PRINTINGS GALLERY */
              <div className="flex flex-col h-full space-y-3">
                {/* Clean Deck Summary Banner for Basic Lands */}
                {isMultiCopy && targetDeck && (
                  <div className="rounded-[3px] bg-[#e3edf7] border border-[#2b5276] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-arena text-xs font-bold tracking-wider text-[#1d3c5c] flex items-center gap-1.5">
                        <Swords className="w-3.5 h-3.5" />
                        {targetDeck.name.toUpperCase()} — {deckTotalForCard} {card.name.toUpperCase()} IN DECK
                      </div>
                      <div className="text-xs text-[#2b4259]">
                        {targetIsCollectionDeck
                          ? 'Real decks can only use land printings you own in your Collection.'
                          : targetIsFriend
                            ? "Friend's Deck — mix any basic land printings freely."
                            : targetIsWhatIf
                              ? 'What-If Deck — mix any basic land printings freely.'
                              : 'Sandbox Deck — mix any basic land printings freely.'}
                      </div>
                    </div>
                    {ownership.ownedPrintings.length > 0 && (
                      <button
                        onClick={() => onApplyOwnedPrintingsToDeck(targetDeck.id, selectedCard, 'put_all')}
                        className="arena-btn-primary px-3 py-1.5 text-[11px] cursor-pointer shrink-0"
                      >
                        PUT ALL OWNED (×{ownership.anyPrintingTotal}) IN DECK
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[200px]">
                    <Filter className="w-3.5 h-3.5 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={printsFilter}
                      onChange={(e) => setPrintsFilter(e.target.value)}
                      placeholder="Filter printings by set, collector #, year, artist, showcase..."
                      className="parch-input w-full pl-9 pr-3 py-1.5 text-sm"
                    />
                  </div>
                  <button
                    onClick={() => setOnlyOwnedPrints((v) => !v)}
                    className={`px-3 py-1.5 text-xs cursor-pointer ${
                      onlyOwnedPrints ? 'arena-btn-primary' : 'arena-btn-secondary'
                    }`}
                  >
                    Owned Only ({ownership.ownedPrintings.length})
                  </button>
                  {isMultiCopy && targetDeck && (
                    <button
                      onClick={() => setOnlyInDeckPrints((v) => !v)}
                      className={`px-3 py-1.5 text-xs cursor-pointer ${
                        onlyInDeckPrints ? 'arena-btn-cyan' : 'arena-btn-secondary'
                      }`}
                    >
                      In Deck ({deckEntriesForCard.length})
                    </button>
                  )}
                </div>

                {loadingPrints ? (
                  <div className="flex-1 flex flex-col items-center justify-center py-16 text-[#5a4325] gap-2">
                    <Loader2 className="w-7 h-7 animate-spin text-[#8a6518]" />
                    <span className="text-xs font-arena font-bold tracking-wider">LOADING ALL PRINTINGS...</span>
                  </div>
                ) : filteredPrints.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center py-16 text-sm text-[#5a4325] gap-2">
                    <span>No printings match your filter.</span>
                    {onlyOwnedPrints && (
                      <button
                        onClick={() => setOnlyOwnedPrints(false)}
                        className="text-xs text-[#2b5276] font-semibold hover:underline cursor-pointer"
                      >
                        Show all {prints.length} printings to add to your Collection
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="felt-table p-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {filteredPrints.map((p) => {
                      const entry = collection[p.id];
                      const nonFoil = entry?.quantity || 0;
                      const foil = entry?.foilQuantity || 0;
                      const ownedTotal = nonFoil + foil;
                      const inDeckQty = deckQtyByPrintingId.get(p.id) || 0;
                      const isSelected = p.id === selectedCard.id;
                      const specialTag = getCardSpecialTag(p);

                      return (
                        <div
                          key={p.id}
                          onClick={() => {
                            setSelectedCard(p);
                            setFlipped(false);
                          }}
                          className={`group rounded-[3px] p-2 flex flex-col gap-1.5 border transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-[#3b2413] border-[#f3dc8f] ring-1 ring-[#f3dc8f]'
                              : 'bg-[#1f130a]/85 border-[#6e5018] hover:border-[#c9a24a]'
                          }`}
                        >
                          <div className="relative rounded overflow-hidden aspect-[488/680] bg-[#120b06]">
                            {p.imageNormal && (
                              <img
                                src={p.imageNormal}
                                alt={`${p.name} (${p.setCode})`}
                                loading="lazy"
                                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                              />
                            )}
                            {specialTag && (
                              <span className="absolute top-1 left-1 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded-[2px] bg-[#1d3c5c]/95 text-[#e8f4ff] border border-[#9cc7ea]">
                                {specialTag}
                              </span>
                            )}
                            {ownedTotal > 0 && (
                              <div className="absolute top-1 right-1 flex flex-col gap-0.5 items-end">
                                {nonFoil > 0 && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#2f6e3a] text-white border border-[#9fe0a8]">
                                    ×{nonFoil}
                                  </span>
                                )}
                                {foil > 0 && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#c9a24a] text-[#2a1c0d] border border-[#5a4012]">
                                    ★{foil}
                                  </span>
                                )}
                              </div>
                            )}
                            {inDeckQty > 0 && (
                              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#2b5276] text-white border border-[#9cc7ea] shadow">
                                Deck ×{inDeckQty}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center justify-between text-[11px] font-mono-num font-bold">
                              <span className="text-[#f3dc8f] truncate">
                                {p.setCode} #{p.collectorNumber}
                              </span>
                              <span className="text-[#a3f0ae] shrink-0">
                                {formatUsd(p.priceUsd ?? p.priceUsdFoil)}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#e0cba0] truncate" title={p.setName}>
                              {p.setName} ({p.releasedAt?.slice(0, 4)})
                            </div>
                          </div>

                          {/* CLEAN CONTROLS */}
                          <div className="space-y-1 pt-0.5" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-1">
                              <span className="font-arena text-[9px] font-bold uppercase text-[#a3f0ae] w-7 shrink-0">
                                Own
                              </span>
                              <button
                                onClick={() => adjustCollection(nonFoil > 0 ? -1 : 0, nonFoil > 0 ? 0 : -1, p)}
                                disabled={ownedTotal <= 0}
                                title="Remove 1 from Collection"
                                className="w-5 h-5 rounded-[2px] bg-[#4a2e18] hover:bg-[#752718] disabled:opacity-30 text-[#f6e6bb] flex items-center justify-center cursor-pointer"
                              >
                                <Minus className="w-2.5 h-2.5" />
                              </button>
                              <span className="min-w-[18px] text-center text-[11px] font-mono-num font-bold text-[#f0e4c6]">
                                {ownedTotal}
                              </span>
                              <button
                                onClick={() => adjustCollection(1, 0, p)}
                                title="Add 1 Non-Foil to Collection"
                                className="flex-1 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white border border-[#9fe0a8]/50 cursor-pointer"
                              >
                                +1
                              </button>
                              <button
                                onClick={() => adjustCollection(0, 1, p)}
                                title="Add 1 Foil to Collection"
                                className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] border border-[#5a4012] cursor-pointer"
                              >
                                +★
                              </button>
                            </div>

                            {isMultiCopy && targetDeck && (
                              targetIsCollectionDeck && ownedTotal === 0 ? (
                                <div className="text-[10px] text-center py-0.5 rounded-[2px] bg-[#140c06] text-[#c4b08b] border border-[#6e5018]/40">
                                  Own copies above to add
                                </div>
                              ) : (
                                <div className="flex items-center gap-1 bg-[#142538] border border-[#5b9be0]/50 rounded-[2px] p-0.5">
                                  <span className="font-arena text-[9px] font-bold uppercase text-[#b8daf8] pl-1 w-8 shrink-0">
                                    Deck
                                  </span>
                                  <button
                                    onClick={() => setDeckLandQty(p, inDeckQty - 1)}
                                    disabled={inDeckQty <= 0}
                                    className="w-5 h-5 rounded-[2px] bg-[#233d59] hover:bg-[#32577e] disabled:opacity-30 text-white flex items-center justify-center cursor-pointer"
                                  >
                                    <Minus className="w-2.5 h-2.5" />
                                  </button>
                                  <span className="flex-1 text-center text-[10px] font-mono-num font-bold text-[#e2f1ff]">
                                    {targetIsCollectionDeck ? `${inDeckQty}/${ownedTotal}` : inDeckQty}
                                  </span>
                                  <button
                                    onClick={() => setDeckLandQty(p, inDeckQty + 1)}
                                    disabled={targetIsCollectionDeck && inDeckQty >= ownedTotal}
                                    className="w-5 h-5 rounded-[2px] bg-[#2b5276] hover:bg-[#3f6f9c] disabled:opacity-30 text-white border border-[#9cc7ea]/50 flex items-center justify-center cursor-pointer"
                                  >
                                    <Plus className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {pendingAddCost && (
        <PaidCostDialog
          card={pendingAddCost.card}
          isFoil={pendingAddCost.deltaFoil > 0}
          quantity={Math.max(1, pendingAddCost.deltaNonFoil + pendingAddCost.deltaFoil)}
          initialProxyMode={Boolean(pendingAddCost.initialProxyMode)}
          confirmLabel="ADD COPY TO COLLECTION"
          onConfirm={confirmPendingAddCost}
          onCancel={() => setPendingAddCost(null)}
        />
      )}
    </div>
  );
};

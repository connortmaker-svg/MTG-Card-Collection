import React, { Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  Plus,
  Minus,
  Sparkles,
  Upload,
  LayoutGrid,
  List,
  Search,
  Loader2,
  X,
  Download,
  Eye,
  Trash2,
  Camera,
  DollarSign,
  CheckSquare,
  Check,
  Package,
  FolderInput,
  ChevronDown,
  Link2,
  FileText,
  Gift,
} from 'lucide-react';
import { api } from '../api';
import type { CardData, CollectionEntry, CommanderDeck } from '../types';
import { ArenaFilterBar, type FilterState } from '../components/common/ArenaFilterBar';
import { ManaCost } from '../components/common/ManaCost';
import { PaidCostDialog } from '../components/common/PaidCostDialog';
import {
  computeLooseCollectionItems,
  formatUsd,
  getCardSpecialTag,
  getEntryAvgPaid,
  getEntryTotalPaid,
  getProxyArtMode,
  hasVariedCopyPrices,
  isProxyCard,
} from '../utils/mtg';

const SellListModal = lazy(() =>
  import('../components/collection/SellListModal').then((m) => ({ default: m.SellListModal }))
);
const PreconCostModal = lazy(() =>
  import('../components/collection/PreconCostModal').then((m) => ({ default: m.PreconCostModal }))
);
const BulkFindModal = lazy(() =>
  import('../components/collection/BulkFindModal').then((m) => ({ default: m.BulkFindModal }))
);
const LooseCardsModal = lazy(() =>
  import('../components/collection/LooseCardsModal').then((m) => ({ default: m.LooseCardsModal }))
);

interface CollectionViewProps {
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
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
  onCollectionReplaced: (nextCollection: Record<string, CollectionEntry>) => void;
  onBulkAddText: (lines: string) => Promise<{ addedCount: number; notFound: string[] }>;
  onOpenCameraScanner: () => void;
  onOpenCollectionValidator?: () => void;
  onOpenArchidektImport: () => void;
  onOpenBulkInsertDeck?: () => void;
  onExportBackup: () => void;
  onImportBackupFile: (file: File) => void;
}

interface CollectionGridTileProps {
  entry: CollectionEntry;
  sellSelectMode: boolean;
  isSelectedToSell: boolean;
  onToggleSellSelect: (cardId: string) => void;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onAdjustEntry: (card: CardData, deltaNonFoil: number, deltaFoil: number) => void;
  onRequestCardByCardAdd: (card: CardData, isFoil: boolean) => void;
}

const CollectionGridTile = memo<CollectionGridTileProps>(
  ({
    entry,
    sellSelectMode,
    isSelectedToSell,
    onToggleSellSelect,
    onInspectCard,
    onAdjustEntry,
    onRequestCardByCardAdd,
  }) => {
    const c = entry.card;
    const isProxy = isProxyCard(c);
    const proxyMode = getProxyArtMode(c);
    const hasFoilOnly = entry.quantity === 0 && entry.foilQuantity > 0;
    const special = getCardSpecialTag(c);
    const avgPaid = getEntryAvgPaid(entry);
    const totalPaid = getEntryTotalPaid(entry);
    const showPaid = avgPaid !== null && totalPaid !== null;
    const diffTotal = !isProxy && showPaid
      ? entry.quantity * (c.priceUsd || 0) +
        entry.foilQuantity * (c.priceUsdFoil ?? c.priceUsd ?? 0) -
        totalPaid
      : 0;
    const varied = showPaid ? hasVariedCopyPrices(entry) : false;

    return (
      <div className="flex flex-col gap-1.5 group card-tile-opt">
        <div
          onClick={() => {
            if (sellSelectMode) {
              onToggleSellSelect(c.id);
            } else {
              onInspectCard(c, 'details');
            }
          }}
          className={`mtg-card-frame relative rounded-[11px] overflow-hidden aspect-[488/680] bg-[#140c06] border cursor-pointer shadow-md ${
            isSelectedToSell
              ? 'border-[#f3dc8f] ring-2 ring-[#f3dc8f]'
              : isProxy
                ? proxyMode === 'custom-art'
                  ? 'border-[#d457a7] ring-1 ring-[#d457a7]/70'
                  : 'border-[#9e6de0] ring-1 ring-[#9e6de0]/70'
                : hasFoilOnly
                  ? 'border-[#f3dc8f] foil-shimmer'
                  : 'border-[#6e5018]'
          }`}
        >
          {(c.imageNormal || c.imageSmall) && (
            <img
              src={c.imageNormal || c.imageSmall}
              alt={c.name}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
          )}

          {isSelectedToSell && (
            <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 text-[10px] font-arena font-bold uppercase rounded-[2px] bg-[#c9a24a] text-[#2a1c0d] border border-[#5a4012] shadow flex items-center gap-1">
              <Check className="w-3 h-3" /> SELL
            </span>
          )}

          {isProxy ? (
            <span
              className={`absolute top-1.5 left-1.5 px-1.5 py-0.5 text-[9px] font-arena font-bold uppercase rounded-[2px] border shadow ${
                proxyMode === 'custom-art'
                  ? 'bg-[#6e124e]/95 text-[#ffe6f6] border-[#f0a8d8]'
                  : 'bg-[#5a2d82]/95 text-[#f7f0ff] border-[#cfa8ff]'
              }`}
            >
              {proxyMode === 'custom-art' ? 'Custom Art' : 'Proxy'}
            </span>
          ) : special ? (
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded-[2px] bg-[#1d3c5c]/95 text-[#e8f4ff] border border-[#9cc7ea]">
              {special}
            </span>
          ) : null}

          <div className="absolute top-1.5 right-1.5 flex flex-col gap-1 items-end">
            {entry.quantity > 0 && (
              <span className="px-2 py-0.5 text-[11px] font-mono-num font-bold rounded-[2px] bg-[#1f130a]/95 text-[#f0e4c6] border border-[#c9a24a] shadow">
                ×{entry.quantity}
              </span>
            )}
            {entry.foilQuantity > 0 && (
              <span className="px-2 py-0.5 text-[11px] font-mono-num font-bold rounded-[2px] bg-[#c9a24a] text-[#2a1c0d] border border-[#5a4012] shadow flex items-center gap-0.5">
                <Sparkles className="w-2.5 h-2.5" />
                {entry.foilQuantity}
              </span>
            )}
          </div>
        </div>

        {/* Card info + inline +/- */}
        <div className="rounded-[3px] bg-[#1f130a]/92 border border-[#6e5018] p-2 space-y-1.5 shadow">
          <div className="flex items-center justify-between gap-1 text-[11px] font-mono-num">
            <span className="font-bold text-[#f3dc8f] truncate">
              {isProxy && c.customArtName ? c.customArtName : `${c.setCode} #${c.collectorNumber}`}
            </span>
            {isProxy ? (
              <span className="text-[#d5b4ff] font-semibold shrink-0" title="Proxy cost paid (separate proxy pool)">
                {showPaid ? formatUsd(totalPaid) : 'Proxy'}
              </span>
            ) : (
              <span className="text-[#a3f0ae] font-semibold shrink-0" title="Market price (each)">
                {formatUsd(hasFoilOnly ? c.priceUsdFoil ?? c.priceUsd : c.priceUsd)}
              </span>
            )}
          </div>

          {showPaid && !isProxy && (
            <div className="flex items-center justify-between gap-1 text-[10px] font-mono-num border-t border-[#6e5018]/45 pt-1">
              <span className="text-[#e0cba0]">
                {varied ? 'Avg ' : 'Paid '}
                {formatUsd(avgPaid)}
              </span>
              <span
                className={`font-bold ${
                  diffTotal >= 0 ? 'text-[#8ee69c]' : 'text-[#f2998e]'
                }`}
              >
                {diffTotal >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(diffTotal))}
              </span>
            </div>
          )}
          {isProxy && (
            <div className="flex items-center justify-between gap-1 text-[10px] font-mono-num border-t border-[#6e5018]/45 pt-1">
              <span className="text-[#e2c9ff]">
                {proxyMode === 'custom-art' ? 'Custom Art' : 'Official Art'}
              </span>
              <span className="text-[#cfa8ff] font-semibold">
                {showPaid ? `Pool ${formatUsd(avgPaid)}/ea` : 'Proxy Pool'}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between gap-1 text-[10px]">
            <div className="flex items-center gap-1">
              <button
                onClick={() => onAdjustEntry(c, -1, 0)}
                disabled={entry.quantity <= 0}
                className="w-5 h-5 rounded-[2px] bg-[#3b2413] hover:bg-[#5c3a1c] disabled:opacity-30 text-[#f0e4c6] flex items-center justify-center cursor-pointer"
                title="Remove 1 Non-Foil"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="min-w-[18px] text-center font-mono-num font-bold text-[#f0e4c6]">
                {entry.quantity}
              </span>
              <button
                onClick={() => onRequestCardByCardAdd(c, false)}
                className="w-5 h-5 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white flex items-center justify-center cursor-pointer"
                title="Add 1 Non-Foil (set paid price for this copy)"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={() => onAdjustEntry(c, 0, -1)}
                disabled={entry.foilQuantity <= 0}
                className="w-5 h-5 rounded-[2px] bg-[#3b2413] hover:bg-[#5c3a1c] disabled:opacity-30 text-[#f0e4c6] flex items-center justify-center cursor-pointer"
                title="Remove 1 Foil"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="min-w-[20px] text-center font-mono-num font-bold text-[#f3dc8f]">
                ★{entry.foilQuantity}
              </span>
              <button
                onClick={() => onRequestCardByCardAdd(c, true)}
                className="w-5 h-5 rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] flex items-center justify-center cursor-pointer"
                title="Add 1 Foil (set paid price for this copy)"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);

export const CollectionView: React.FC<CollectionViewProps> = ({
  collection,
  decks,
  onInspectCard,
  onUpdateCollection,
  onCollectionReplaced,
  onBulkAddText,
  onOpenCameraScanner,
  onOpenCollectionValidator,
  onOpenArchidektImport,
  onOpenBulkInsertDeck,
  onExportBackup,
  onImportBackupFile,
}) => {
  const [filters, setFilters] = useState<FilterState>({
    search: '',
    colors: [],
    cmc: '',
    type: '',
    rarity: '',
    sort: 'recent',
  });
  const [foilOnly, setFoilOnly] = useState(false);
  const [notInDecksOnly, setNotInDecksOnly] = useState(false);
  const [proxyFilter, setProxyFilter] = useState<'all' | 'real' | 'proxies' | 'custom-art'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  // Sell / Buylist selection & modal state
  const [sellSelectMode, setSellSelectMode] = useState(false);
  const [sellSelectedIds, setSellSelectedIds] = useState<Set<string>>(() => new Set());
  const [sellModalOpen, setSellModalOpen] = useState(false);
  const [sellModalSource, setSellModalSource] = useState<'unused' | 'selected'>('unused');
  // Inline "Paid" quick-editor state in Table View
  const [editingPaidId, setEditingPaidId] = useState<string | null>(null);
  const [editingPaidVal, setEditingPaidVal] = useState('');
  // Precon Cost Splitter modal
  const [preconOpen, setPreconOpen] = useState(false);
  const [preconToast, setPreconToast] = useState<string | null>(null);
  // Per-card PaidCostDialog state (card-by-card basis — never applied across printings)
  const [pendingPaidAdd, setPendingPaidAdd] = useState<{
    card: CardData;
    isFoil: boolean;
    initialProxyMode?: boolean;
  } | null>(null);
  // Unified Add Cards & Tools dropdowns
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const importMenuRef = useRef<HTMLDivElement>(null);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!importMenuOpen && !toolsMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setImportMenuOpen(false);
      }
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setImportMenuOpen(false);
        setToolsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [importMenuOpen, toolsMenuOpen]);

  const { looseByCardId } = useMemo(
    () => computeLooseCollectionItems(collection, decks, false),
    [collection, decks]
  );

  const getSpareCount = (entry: CollectionEntry) => looseByCardId.get(entry.card.id) || 0;

  const toggleSellSelect = useCallback((cardId: string) => {
    setSellSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);

  // Dynamic Quick-Add Drawer
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');
  const [quickAllPrints, setQuickAllPrints] = useState(false);
  const [quickResults, setQuickResults] = useState<CardData[]>([]);
  const [quickLoading, setQuickLoading] = useState(false);
  const quickTimer = useRef<number | null>(null);

  // Bulk Paste Import Modal
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<{ added: number; notFound: string[] } | null>(null);

  // Bulk Find Modal & optional active grid filter
  const [bulkFindOpen, setBulkFindOpen] = useState(false);
  const [bulkFindText, setBulkFindText] = useState('');
  const [bulkFindIds, setBulkFindIds] = useState<Set<string> | null>(null);
  // Loose (Not-in-Deck) Cards List Modal
  const [looseListOpen, setLooseListOpen] = useState(false);

  useEffect(() => {
    if (!quickAddOpen) return;
    const q = quickQuery.trim();
    if (quickTimer.current) window.clearTimeout(quickTimer.current);
    if (q.length < 2) {
      setQuickResults([]);
      return;
    }
    quickTimer.current = window.setTimeout(async () => {
      setQuickLoading(true);
      try {
        const res = await api.searchCards({
          q,
          unique: quickAllPrints ? 'prints' : 'cards',
          order: quickAllPrints ? 'released' : 'edhrec',
        });
        setQuickResults(res.data.slice(0, 24));
      } catch {
        setQuickResults([]);
      } finally {
        setQuickLoading(false);
      }
    }, 320);
    return () => {
      if (quickTimer.current) window.clearTimeout(quickTimer.current);
    };
  }, [quickQuery, quickAllPrints, quickAddOpen]);

  const entries = useMemo(() => Object.values(collection), [collection]);
  const deferredFilters = useDeferredValue(filters);
  const PAGE_STEP = 48;
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  // Precompute lowercased search haystacks once per collection update instead of allocating per keystroke
  const searchableEntries = useMemo(
    () =>
      entries.map((entry) => {
        const c = entry.card;
        return {
          entry,
          haystack: `${c.name} ${c.typeLine} ${c.oracleText} ${c.setName} ${c.setCode} ${c.collectorNumber} ${c.customArtName || ''} ${isProxyCard(c) ? 'proxy' : ''}`.toLowerCase(),
          typeLower: (c.typeLine || '').toLowerCase(),
        };
      }),
    [entries]
  );

  // Reset pagination window whenever filters or view mode change
  useEffect(() => {
    setVisibleCount(PAGE_STEP);
  }, [deferredFilters, foilOnly, notInDecksOnly, proxyFilter, bulkFindIds, viewMode]);

  const stats = useMemo(() => {
    let totalCopies = 0;
    let foilCopies = 0;
    let totalValue = 0;
    let totalPaid = 0;
    let trackedMarketValue = 0;
    let trackedPrintings = 0;
    let proxyCopies = 0;
    let proxyCustomArtCopies = 0;
    let proxyTotalPaid = 0;
    let proxyRefMarketValue = 0;
    const uniqueOracles = new Set<string>();
    for (const e of entries) {
      const copies = (e.quantity || 0) + (e.foilQuantity || 0);
      const entryPaid = getEntryTotalPaid(e);
      const refMarket =
        (e.quantity || 0) * (e.card.priceUsd || 0) +
        (e.foilQuantity || 0) * (e.card.priceUsdFoil ?? e.card.priceUsd ?? 0);
      uniqueOracles.add(e.card.oracleId || e.card.name);

      if (isProxyCard(e.card)) {
        proxyCopies += copies;
        if (getProxyArtMode(e.card) === 'custom-art') proxyCustomArtCopies += copies;
        if (entryPaid !== null) proxyTotalPaid += entryPaid;
        proxyRefMarketValue += refMarket;
        continue;
      }

      totalCopies += copies;
      foilCopies += e.foilQuantity || 0;
      totalValue += refMarket;
      if (entryPaid !== null) {
        totalPaid += entryPaid;
        trackedMarketValue += refMarket;
        trackedPrintings++;
      }
    }
    return {
      totalCopies,
      uniquePrintings: entries.length,
      uniqueCards: uniqueOracles.size,
      foilCopies,
      totalValue,
      totalPaid,
      trackedMarketValue,
      trackedPrintings,
      trackedNetDiff: trackedMarketValue - totalPaid,
      proxyCopies,
      proxyCustomArtCopies,
      proxyTotalPaid,
      proxyRefMarketValue,
    };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = deferredFilters.search.trim().toLowerCase();
    const typeParts = deferredFilters.type ? deferredFilters.type.split(' ') : [];
    const hasColors = deferredFilters.colors.length > 0;
    const hasC = hasColors && deferredFilters.colors.includes('C');
    const wubrg = hasColors ? deferredFilters.colors.filter((x) => x !== 'C') : [];
    const cmcTarget =
      deferredFilters.cmc && deferredFilters.cmc !== '7+'
        ? parseInt(deferredFilters.cmc, 10)
        : null;

    const matched: CollectionEntry[] = [];
    for (let i = 0; i < searchableEntries.length; i++) {
      const { entry: e, haystack, typeLower } = searchableEntries[i];
      const c = e.card;
      if (bulkFindIds && !bulkFindIds.has(c.id)) continue;
      if (proxyFilter === 'real' && isProxyCard(c)) continue;
      if (proxyFilter === 'proxies' && !isProxyCard(c)) continue;
      if (proxyFilter === 'custom-art' && getProxyArtMode(c) !== 'custom-art') continue;
      if (foilOnly && (e.foilQuantity || 0) <= 0) continue;
      if (notInDecksOnly && getSpareCount(e) <= 0) continue;
      if (q && !haystack.includes(q)) continue;
      if (hasColors) {
        const id = c.colorIdentity || [];
        if (hasC && wubrg.length === 0) {
          if (id.length > 0) continue;
        } else if (!wubrg.every((col) => id.includes(col))) {
          continue;
        }
      }
      if (deferredFilters.cmc) {
        if (deferredFilters.cmc === '7+') {
          if ((c.cmc || 0) < 7) continue;
        } else if (Math.floor(c.cmc || 0) !== cmcTarget) {
          continue;
        }
      }
      if (typeParts.length > 0 && !typeParts.every((part) => typeLower.includes(part))) {
        continue;
      }
      if (deferredFilters.rarity && c.rarity !== deferredFilters.rarity) continue;
      matched.push(e);
    }

    return matched.sort((a, b) => {
      switch (deferredFilters.sort) {
        case 'name':
          return (a.card.name || '').localeCompare(b.card.name || '');
        case 'price': {
          const pa = a.card.priceUsd ?? a.card.priceUsdFoil ?? 0;
          const pb = b.card.priceUsd ?? b.card.priceUsdFoil ?? 0;
          return pb - pa;
        }
        case 'cmc':
          return (
            (a.card.cmc || 0) - (b.card.cmc || 0) ||
            (a.card.name || '').localeCompare(b.card.name || '')
          );
        case 'qty':
          return b.quantity + b.foilQuantity - (a.quantity + a.foilQuantity);
        case 'set':
          return (
            (a.card.setCode || '').localeCompare(b.card.setCode || '') ||
            (a.card.name || '').localeCompare(b.card.name || '')
          );
        case 'recent':
        default:
          return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      }
    });
  }, [searchableEntries, deferredFilters, foilOnly, notInDecksOnly, bulkFindIds, looseByCardId]);

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleCount),
    [filteredEntries, visibleCount]
  );
  const hasMoreEntries = visibleCount < filteredEntries.length;

  // Auto-load next slice as the user scrolls near the bottom of large collections
  useEffect(() => {
    if (!hasMoreEntries) return;
    const node = loadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (obsEntries) => {
        if (obsEntries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(filteredEntries.length, prev + PAGE_STEP));
        }
      },
      { rootMargin: '600px' }
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [hasMoreEntries, filteredEntries.length]);

  const collectionRef = useRef(collection);
  collectionRef.current = collection;
  const onUpdateCollectionRef = useRef(onUpdateCollection);
  onUpdateCollectionRef.current = onUpdateCollection;

  const adjustEntry = useCallback(
    async (
      card: CardData,
      deltaNonFoil: number,
      deltaFoil: number,
      addedPaidUsd?: number | null
    ) => {
      const existing = collectionRef.current[card.id];
      const nextQ = Math.max(0, (existing?.quantity || 0) + deltaNonFoil);
      const nextF = Math.max(0, (existing?.foilQuantity || 0) + deltaFoil);
      await onUpdateCollectionRef.current(
        card,
        nextQ,
        nextF,
        addedPaidUsd !== undefined ? { addedCopyPriceUsd: addedPaidUsd } : undefined
      );
    },
    []
  );

  const requestCardByCardAdd = useCallback(
    (card: CardData, isFoil: boolean, initialProxyMode = false) => {
      setPendingPaidAdd({ card, isFoil, initialProxyMode });
    },
    []
  );

  const handleBulkSubmit = async () => {
    if (!bulkText.trim()) return;
    setBulkBusy(true);
    setBulkFeedback(null);
    try {
      const res = await onBulkAddText(bulkText);
      setBulkFeedback({ added: res.addedCount, notFound: res.notFound });
      if (res.notFound.length === 0) {
        setBulkText('');
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const saveInlinePaid = async (entry: CollectionEntry, raw: string) => {
    const trimmed = raw.trim();
    let nextPaid: number | null = null;
    if (trimmed !== '') {
      const parsed = Number(trimmed.replace(/[$,\s]/g, ''));
      if (!Number.isFinite(parsed) || parsed < 0) {
        setEditingPaidId(null);
        return;
      }
      nextPaid = Math.round(parsed * 100) / 100;
    }
    await onUpdateCollection(entry.card, entry.quantity, entry.foilQuantity, {
      purchasePriceUsd: nextPaid,
    });
    setEditingPaidId(null);
  };

  const exportCsv = () => {
    const rows = [
      [
        'Quantity',
        'Foil Quantity',
        'Name',
        'Set Code',
        'Set Name',
        'Collector Number',
        'Rarity',
        'Market USD',
        'Market Foil USD',
        'Paid USD (Each)',
        'Gain/Loss USD',
      ],
      ...entries.map((e) => {
        const marketTotal =
          (e.quantity || 0) * (e.card.priceUsd || 0) +
          (e.foilQuantity || 0) * (e.card.priceUsdFoil ?? e.card.priceUsd ?? 0);
        const paidTotal = getEntryTotalPaid(e);
        const avgPaid = getEntryAvgPaid(e);
        const gainLoss = paidTotal !== null ? (marketTotal - paidTotal).toFixed(2) : '';
        return [
          e.quantity,
          e.foilQuantity,
          `"${e.card.name.replace(/"/g, '""')}"`,
          e.card.setCode,
          `"${e.card.setName.replace(/"/g, '""')}"`,
          e.card.collectorNumber,
          e.card.rarity,
          e.card.priceUsd ?? '',
          e.card.priceUsdFoil ?? '',
          avgPaid !== null ? avgPaid.toFixed(2) : '',
          gainLoss,
        ];
      }),
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-mtg-collection.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Header & Clean Action Bar */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Layers className="w-6 h-6 text-[#c9a24a]" />
            MY COLLECTION
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            All of your owned Magic cards, printings, foils, and values.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Primary Action: Add Cards Dropdown */}
          <div ref={importMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setToolsMenuOpen(false);
                setImportMenuOpen((v) => !v);
              }}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              aria-expanded={importMenuOpen}
              aria-haspopup="menu"
            >
              <Plus className="w-4 h-4" />
              <span>Add Cards</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${importMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {importMenuOpen && (
              <>
                <div
                  className="sm:hidden fixed inset-0 bg-black/55 z-40"
                  onClick={() => setImportMenuOpen(false)}
                />
                <div
                  role="menu"
                  className="arena-panel-gold fixed inset-x-3 bottom-20 max-h-[70dvh] overflow-y-auto sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-72 sm:max-h-none p-2 sm:p-1.5 z-50 space-y-1 shadow-2xl"
                >
                  <div className="sm:hidden flex items-center justify-between px-2 pb-1.5 mb-1 border-b border-[#a9874f]/60">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                      Add Cards
                    </span>
                    <button
                      type="button"
                      onClick={() => setImportMenuOpen(false)}
                      className="p-1 text-[#5a4325] hover:text-[#2a1606] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      setQuickAddOpen((v) => !v);
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        {quickAddOpen ? 'Close Search & Add' : 'Search & Quick Add'}
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Type a card name or bottom set code
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      setQuickAddOpen(true);
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#efe3ff] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4 text-[#5a2d82] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#431c66]">
                        Add Proxy / Custom Artwork
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Search any card &amp; add official-art or custom-art proxy
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      onOpenCameraScanner();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Scan With Camera / Photo
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Auto-crop live camera or upload a photo
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      setBulkOpen(true);
                      setBulkFeedback(null);
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Paste Card List
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Add many cards at once from text
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      (onOpenBulkInsertDeck || onOpenArchidektImport)();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dff2e1] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Gift className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#1d4a25]">
                        Bulk Insert a Gifted / Full Deck
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Add all ~100 cards from a list, Precon, or link at once
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setImportMenuOpen(false);
                      onOpenArchidektImport();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Link2 className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Import a Deck
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        From an Archidekt link or pasted list
                      </div>
                    </div>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Everyday 1-Click Camera Scan */}
          <button
            type="button"
            onClick={onOpenCameraScanner}
            className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Camera className="w-4 h-4 text-[#f3dc8f]" />
            Scan
          </button>

          {/* Contextual Active-Mode Shortcuts (only visible while active) */}
          {sellSelectMode && (
            <button
              type="button"
              onClick={() => {
                setSellModalSource(sellSelectedIds.size > 0 ? 'selected' : 'unused');
                setSellModalOpen(true);
              }}
              className="arena-btn-pink px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <DollarSign className="w-3.5 h-3.5" />
              Sell Selected ({sellSelectedIds.size})
            </button>
          )}
          {sellSelectMode && (
            <button
              type="button"
              onClick={() => setSellSelectMode(false)}
              className="arena-btn-secondary px-3 py-2 text-xs cursor-pointer"
            >
              Done
            </button>
          )}
          {bulkFindIds && (
            <button
              type="button"
              onClick={() => setBulkFindOpen(true)}
              className="arena-btn-cyan px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              Bulk Find ({bulkFindIds.size})
            </button>
          )}

          {/* Clean Consolidated Tools Dropdown */}
          <div ref={toolsMenuRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setImportMenuOpen(false);
                setToolsMenuOpen((v) => !v);
              }}
              className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              aria-expanded={toolsMenuOpen}
              aria-haspopup="menu"
            >
              <FolderInput className="w-3.5 h-3.5 text-[#f3dc8f]" />
              <span>Tools</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#f3dc8f] transition-transform ${toolsMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {toolsMenuOpen && (
              <>
                <div
                  className="sm:hidden fixed inset-0 bg-black/55 z-40"
                  onClick={() => setToolsMenuOpen(false)}
                />
                <div
                  role="menu"
                  className="arena-panel-gold fixed inset-x-3 bottom-20 max-h-[70dvh] overflow-y-auto sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-72 sm:max-h-none p-2 sm:p-1.5 z-50 space-y-1 shadow-2xl"
                >
                  <div className="sm:hidden flex items-center justify-between px-2 pb-1.5 mb-1 border-b border-[#a9874f]/60">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                      Collection Tools
                    </span>
                    <button
                      type="button"
                      onClick={() => setToolsMenuOpen(false)}
                      className="p-1 text-[#5a4325] hover:text-[#2a1606] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {entries.length > 0 && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          setBulkFindOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Search className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Bulk Find Cards
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Paste a list to check what you own &amp; where it is
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          setLooseListOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <FileText className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Not-in-Decks Card List
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            View, copy, or export all loose spare cards
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          setSellSelectMode((v) => !v);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <CheckSquare className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            {sellSelectMode ? 'Exit Sell Selection Mode' : 'Select Cards to Sell'}
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Pick specific cards for a sell or trade list
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          setSellModalSource(sellSelectedIds.size > 0 ? 'selected' : 'unused');
                          setSellModalOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <DollarSign className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Sell / Buylist Generator
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Price loose or selected cards across sellers
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          setPreconOpen(true);
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Package className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Log Precon Box Cost
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Split a Commander precon price across its cards
                          </div>
                        </div>
                      </button>

                      {onOpenCollectionValidator && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setToolsMenuOpen(false);
                            onOpenCollectionValidator();
                          }}
                          className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#dff2e1] transition-colors flex items-start gap-2.5 cursor-pointer"
                        >
                          <CheckSquare className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                          <div>
                            <div className="font-arena text-xs font-bold text-[#1d4a25]">
                              Audit Collection With Camera
                            </div>
                            <div className="text-[11px] text-[#5a4325]">
                              Verify physical cards against your saved list
                            </div>
                          </div>
                        </button>
                      )}

                      <div className="arena-divider my-1" />

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setToolsMenuOpen(false);
                          exportCsv();
                        }}
                        className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                      >
                        <Download className="w-4 h-4 text-[#2b5276] mt-0.5 shrink-0" />
                        <div>
                          <div className="font-arena text-xs font-bold text-[#2a1606]">
                            Export Collection CSV
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            Spreadsheet with quantities, market &amp; paid prices
                          </div>
                        </div>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      onExportBackup();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-[#5a4325] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Save Vault Backup
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Download full JSON backup of cards &amp; decks
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setToolsMenuOpen(false);
                      backupFileInputRef.current?.click();
                    }}
                    className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                    <div>
                      <div className="font-arena text-xs font-bold text-[#2a1606]">
                        Restore Vault Backup
                      </div>
                      <div className="text-[11px] text-[#5a4325]">
                        Load a saved JSON backup file
                      </div>
                    </div>
                  </button>
                </div>
              </>
            )}

            <input
              ref={backupFileInputRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportBackupFile(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      </div>

      {/* Parchment KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="arena-panel px-4 py-3">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">Real Cards Owned</div>
          <div className="text-2xl font-mono-num font-bold text-[#2a1606] mt-0.5">{stats.totalCopies.toLocaleString()}</div>
        </div>
        <div className="arena-panel px-4 py-3">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">Unique Printings</div>
          <div className="text-2xl font-mono-num font-bold text-[#2b5276] mt-0.5">
            {stats.uniquePrintings.toLocaleString()}
            <span className="text-xs font-normal text-[#5a4325] ml-1.5">
              ({stats.uniqueCards} cards)
            </span>
          </div>
        </div>
        <div className="arena-panel px-4 py-3">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">Foil Copies</div>
          <div className="text-2xl font-mono-num font-bold text-[#7a5414] mt-0.5 flex items-center gap-1.5">
            <Sparkles className="w-5 h-5" />
            {stats.foilCopies.toLocaleString()}
          </div>
        </div>
        <div className="arena-panel px-4 py-3">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">Real Market Value</div>
          <div className="text-2xl font-mono-num font-bold text-[#2f6e3a] mt-0.5">{formatUsd(stats.totalValue)}</div>
        </div>
        <div className="arena-panel px-4 py-3">
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#5a4325]">
            Real Paid ({stats.trackedPrintings})
          </div>
          {stats.trackedPrintings > 0 ? (
            <>
              <div className="text-2xl font-mono-num font-bold text-[#2b5276] mt-0.5">
                {formatUsd(stats.totalPaid)}
              </div>
              <div
                className={`text-[11px] font-mono-num font-bold mt-0.5 ${
                  stats.trackedNetDiff >= 0 ? 'text-[#2f6e3a]' : 'text-[#9e2a1e]'
                }`}
              >
                {stats.trackedNetDiff >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(stats.trackedNetDiff))} vs market
              </div>
            </>
          ) : (
            <div className="text-xs text-[#7c623d] mt-1.5 leading-snug">
              Click a card to log what you paid
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setProxyFilter((prev) => (prev === 'proxies' ? 'all' : 'proxies'))}
          title="Separate $ pool for Proxy & Custom Art cards — click to filter"
          className={`arena-panel px-4 py-3 text-left transition-all cursor-pointer ${
            proxyFilter === 'proxies' || proxyFilter === 'custom-art'
              ? 'ring-2 ring-[#8a52c4]'
              : 'hover:brightness-[1.03]'
          }`}
        >
          <div className="text-[10px] font-arena font-bold uppercase tracking-widest text-[#431c66]">
            Proxy $ Pool ({stats.proxyCopies})
          </div>
          <div className="text-2xl font-mono-num font-bold text-[#5a2d82] mt-0.5">
            {formatUsd(stats.proxyTotalPaid)}
          </div>
          <div className="text-[11px] font-mono-num text-[#5a4325] mt-0.5">
            {stats.proxyCopies > 0
              ? stats.proxyCustomArtCopies > 0
                ? `${stats.proxyCustomArtCopies} custom art • ref ${formatUsd(stats.proxyRefMarketValue)}`
                : `Real ref: ${formatUsd(stats.proxyRefMarketValue)}`
              : 'Separate from real $'}
          </div>
        </button>
      </div>

      {/* Dynamic Quick-Add Panel */}
      {quickAddOpen && (
        <div className="arena-panel-gold p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-arena text-sm font-bold text-[#4a2c0c] tracking-wider flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#8a6518]" />
              DYNAMIC CARD INPUT — TYPE TO SEARCH &amp; ADD INSTANTLY
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-sm text-[#2a1c0d] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={quickAllPrints}
                  onChange={(e) => setQuickAllPrints(e.target.checked)}
                  className="accent-[#7a5428]"
                />
                Show all printings directly
              </label>
              <button
                onClick={() => setQuickAddOpen(false)}
                className="text-[#5a4325] hover:text-[#2a1c0d] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              placeholder='Type card name (e.g. "Sol Ring") OR bottom-left card code (e.g. "EOE M 0255") — paid price is set per card...'
              className="parch-input w-full pl-9 pr-4 py-2 text-[15px]"
            />
            {quickLoading && (
              <Loader2 className="w-4 h-4 animate-spin text-[#8a6518] absolute right-3 top-1/2 -translate-y-1/2" />
            )}
          </div>

          {quickResults.length > 0 && (
            <div className="felt-table p-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 max-h-[620px] overflow-y-auto pb-4">
              {quickResults.map((c) => {
                const entry = collection[c.id];
                const nonFoil = entry?.quantity || 0;
                const foil = entry?.foilQuantity || 0;
                return (
                  <div
                    key={c.id}
                    className="rounded-[3px] bg-[#1f130a]/90 border border-[#6e5018] hover:border-[#f3dc8f] p-2.5 flex flex-col gap-2"
                  >
                    <div
                      onClick={() => onInspectCard(c, 'details')}
                      className="relative rounded-md overflow-hidden aspect-[488/680] cursor-pointer group shrink-0"
                    >
                      {c.imageNormal && (
                        <img
                          src={c.imageNormal}
                          alt={c.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                        />
                      )}
                      {(nonFoil > 0 || foil > 0) && (
                        <div className="absolute top-1.5 right-1.5 flex flex-col gap-0.5 items-end">
                          {nonFoil > 0 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#2f6e3a] text-white border border-[#9fe0a8] shadow">
                              ×{nonFoil}
                            </span>
                          )}
                          {foil > 0 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#c9a24a] text-[#2a1c0d] border border-[#5a4012] shadow">
                              ★{foil}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#f0e4c6] truncate" title={c.name}>
                        {c.name}
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono-num mt-0.5">
                        <span className="text-[#f3dc8f] font-medium">
                          {c.setCode} #{c.collectorNumber}
                        </span>
                        <span className="text-[#a3f0ae] font-semibold">
                          {formatUsd(c.priceUsd ?? c.priceUsdFoil)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      <button
                        onClick={() => requestCardByCardAdd(c, false)}
                        title="Add 1 Non-Foil to Collection (set paid price for this card)"
                        className="flex-1 py-1.5 text-xs font-mono-num font-bold rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] text-white border border-[#9fe0a8]/50 cursor-pointer"
                      >
                        +1
                      </button>
                      <button
                        onClick={() => requestCardByCardAdd(c, true)}
                        title="Add 1 Foil to Collection (set paid price for this card)"
                        className="flex-1 py-1.5 text-xs font-mono-num font-bold rounded-[2px] bg-[#c9a24a] hover:bg-[#dfb960] text-[#2a1c0d] border border-[#5a4012] cursor-pointer"
                      >
                        +1 ★
                      </button>
                      <button
                        onClick={() => requestCardByCardAdd(c, false, true)}
                        title="Add as Official-Art Proxy or Custom Artwork Proxy (separate $ pool)"
                        className="px-2 py-1.5 text-[10px] font-arena font-bold rounded-[2px] bg-[#5a2d82] hover:bg-[#703ba0] text-[#f7f0ff] border border-[#cfa8ff]/60 cursor-pointer"
                      >
                        Proxy
                      </button>
                      {(nonFoil > 0 || foil > 0) && (
                        <button
                          onClick={() =>
                            adjustEntry(c, nonFoil > 0 ? -1 : 0, nonFoil > 0 ? 0 : -1)
                          }
                          title="Remove 1 from Collection"
                          className="px-2 py-1.5 text-xs font-mono-num font-bold rounded-[2px] bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 cursor-pointer"
                        >
                          -1
                        </button>
                      )}
                      <button
                        onClick={() => onInspectCard(c, 'printings')}
                        title="Browse All Printings"
                        className="px-2 py-1.5 text-xs rounded-[2px] bg-[#2b5276] hover:bg-[#3c6f9c] text-white border border-[#9cc7ea]/50 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <ArenaFilterBar
        filters={filters}
        onChange={setFilters}
        placeholder="Filter your owned cards by name, set, type, or rules text..."
        sortOptions={[
          { value: 'recent', label: 'Recently Updated' },
          { value: 'name', label: 'Name (A-Z)' },
          { value: 'price', label: 'Highest Value' },
          { value: 'cmc', label: 'Mana Value' },
          { value: 'qty', label: 'Quantity Owned' },
          { value: 'set', label: 'Set Code' },
        ]}
        extraRight={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={proxyFilter}
              onChange={(e) =>
                setProxyFilter(e.target.value as 'all' | 'real' | 'proxies' | 'custom-art')
              }
              title="Filter by Real Cards vs Proxies / Custom Art"
              className="parch-input px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              <option value="all">All Cards</option>
              <option value="real">Real Cards Only</option>
              <option value="proxies">Proxies Only ({stats.proxyCopies})</option>
              <option value="custom-art">Custom Art Only ({stats.proxyCustomArtCopies})</option>
            </select>
            <button
              onClick={() => setNotInDecksOnly((v) => !v)}
              className={`px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer ${
                notInDecksOnly ? 'arena-btn-primary' : 'arena-btn-secondary'
              }`}
              title="Show only cards with spare copies not used in any real deck"
            >
              <DollarSign className="w-3.5 h-3.5" />
              Not in Decks
            </button>
            {notInDecksOnly && (
              <button
                type="button"
                onClick={() => setLooseListOpen(true)}
                className="arena-btn-cyan px-2.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
                title="Open copyable & exportable list of your loose cards"
              >
                <FileText className="w-3.5 h-3.5" />
                Get List
              </button>
            )}
            <button
              onClick={() => setFoilOnly((v) => !v)}
              className={`px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer ${
                foilOnly ? 'arena-btn-primary' : 'arena-btn-secondary'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Foils
            </button>
            <div className="flex rounded-[3px] bg-[#e6d5ad] border border-[#a9874f] p-0.5">
              <button
                onClick={() => setViewMode('grid')}
                className={`p-1.5 rounded-[2px] cursor-pointer ${
                  viewMode === 'grid' ? 'bg-[#7a5428] text-[#f3dc8f]' : 'text-[#5a4325]'
                }`}
                title="Graphical Card Grid"
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`p-1.5 rounded-[2px] cursor-pointer ${
                  viewMode === 'list' ? 'bg-[#7a5428] text-[#f3dc8f]' : 'text-[#5a4325]'
                }`}
                title="Compact Table View"
              >
                <List className="w-4 h-4" />
              </button>
            </div>
          </div>
        }
      />

      {/* Active Bulk Find Grid Filter Banner */}
      {bulkFindIds && (
        <div className="arena-panel-gold p-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-sm text-[#2a1c0d] flex items-center gap-2">
            <Search className="w-4 h-4 text-[#2b5276]" />
            <span>
              <strong>Bulk Find Filter Active:</strong> Showing{' '}
              <strong className="font-mono-num text-[#2f6e3a]">
                {filteredEntries.length}
              </strong>{' '}
              matched printing{filteredEntries.length === 1 ? '' : 's'} from your pasted list.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBulkFindOpen(true)}
              className="arena-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              EDIT BULK FIND LIST
            </button>
            <button
              type="button"
              onClick={() => setBulkFindIds(null)}
              className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              CLEAR FILTER
            </button>
          </div>
        </div>
      )}

      {/* Sell Selection Action Banner */}
      {sellSelectMode && (
        <div className="arena-panel-gold p-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-sm text-[#2a1c0d] flex items-center gap-2">
            <CheckSquare className="w-4 h-4 text-[#7a5414]" />
            <span>
              <strong>Sell Selection Mode:</strong> Click any card below to mark it for selling.{' '}
              <strong className="font-mono-num text-[#2f6e3a]">({sellSelectedIds.size} selected)</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const spareIds = entries.filter((e) => getSpareCount(e) > 0).map((e) => e.card.id);
                setSellSelectedIds(new Set(spareIds));
              }}
              className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
            >
              Select All Not in Decks
            </button>
            {sellSelectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSellSelectedIds(new Set())}
                className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSellModalSource(sellSelectedIds.size > 0 ? 'selected' : 'unused');
                setSellModalOpen(true);
              }}
              className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <DollarSign className="w-3.5 h-3.5" />
              BUILD SELL LIST
            </button>
          </div>
        </div>
      )}

      {/* Empty State */}
      {entries.length === 0 ? (
        <div className="arena-panel py-16 px-6 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-full bg-[#e6d5ad] border border-[#8a682a] flex items-center justify-center">
            <Layers className="w-7 h-7 text-[#7a5428]" />
          </div>
          <div className="space-y-1">
            <h2 className="font-arena text-xl font-bold text-[#2a1606]">Your Collection Vault is Empty</h2>
            <p className="text-[15px] text-[#5a4325] max-w-md mx-auto">
              Use <strong className="text-[#2a1c0d]">Dynamic Quick Add</strong> to search and add exact printings on the fly, paste a card list via <strong className="text-[#2a1c0d]">Bulk Paste</strong>, or use the <strong className="text-[#2a1c0d]">Import</strong> menu to bring in decks.
            </p>
          </div>
          <div className="flex justify-center gap-3 pt-2">
            <button
              onClick={() => setQuickAddOpen(true)}
              className="arena-btn-primary px-5 py-2.5 text-xs cursor-pointer"
            >
              OPEN DYNAMIC QUICK ADD
            </button>
            <button
              onClick={() => setBulkOpen(true)}
              className="arena-btn-secondary px-5 py-2.5 text-xs cursor-pointer"
            >
              BULK PASTE LIST
            </button>
          </div>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="arena-panel py-14 text-center text-sm italic text-[#5a4325]">
          No cards in your collection match the current filters.
        </div>
      ) : viewMode === 'grid' ? (
        /* GRAPHICAL BINDER GRID ON WOVEN FELT */
        <div className="felt-table p-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {visibleEntries.map((entry) => (
            <CollectionGridTile
              key={entry.card.id}
              entry={entry}
              sellSelectMode={sellSelectMode}
              isSelectedToSell={sellSelectedIds.has(entry.card.id)}
              onToggleSellSelect={toggleSellSelect}
              onInspectCard={onInspectCard}
              onAdjustEntry={adjustEntry}
              onRequestCardByCardAdd={requestCardByCardAdd}
            />
          ))}
        </div>
      ) : (
        /* PARCHMENT LEDGER TABLE VIEW */
        <div className="arena-panel overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#6e5018] bg-[#e0cba0] text-[#4a2c0c] font-arena font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-4">Card</th>
                  <th className="py-3 px-3">Mana</th>
                  <th className="py-3 px-3">Set / Printing</th>
                  <th className="py-3 px-3 text-center">Non-Foil</th>
                  <th className="py-3 px-3 text-center">Foil</th>
                  <th className="py-3 px-3 text-right">Paid (Each)</th>
                  <th className="py-3 px-3 text-right">Market Value</th>
                  <th className="py-3 px-3 text-right">Gain / Loss</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#a9874f]/45">
                {visibleEntries.map((entry) => {
                  const c = entry.card;
                  const isProxy = isProxyCard(c);
                  const proxyMode = getProxyArtMode(c);
                  const isSelectedToSell = sellSelectedIds.has(c.id);
                  const rowVal = isProxy
                    ? 0
                    : entry.quantity * (c.priceUsd || 0) +
                      entry.foilQuantity * (c.priceUsdFoil ?? c.priceUsd ?? 0);
                  const avgPaid = getEntryAvgPaid(entry);
                  const rowPaidTotal = getEntryTotalPaid(entry);
                  const hasPaid = avgPaid !== null && rowPaidTotal !== null;
                  const rowDiff = !isProxy && rowPaidTotal !== null ? rowVal - rowPaidTotal : null;
                  return (
                    <tr
                      key={c.id}
                      className={`transition-colors ${
                        isSelectedToSell ? 'bg-[#f6e3b0]/80' : 'hover:bg-[#fbf3dc]/70'
                      }`}
                    >
                      <td className="py-2.5 px-4">
                        <button
                          onClick={() => {
                            if (sellSelectMode) {
                              toggleSellSelect(c.id);
                            } else {
                              onInspectCard(c, 'details');
                            }
                          }}
                          className="flex items-center gap-3 text-left group cursor-pointer"
                        >
                          {sellSelectMode && (
                            <span
                              className={`w-4 h-4 rounded-[2px] border flex items-center justify-center shrink-0 ${
                                isSelectedToSell
                                  ? 'bg-[#c9a24a] border-[#5a4012] text-[#2a1c0d]'
                                  : 'bg-[#fbf3dc] border-[#a9874f]'
                              }`}
                            >
                              {isSelectedToSell && <Check className="w-3 h-3" />}
                            </span>
                          )}
                          <img
                            src={c.imageSmall || c.imageNormal}
                            alt={c.name}
                            loading="lazy"
                            decoding="async"
                            className="w-8 h-11 rounded object-cover border border-[#5c4318] shrink-0"
                          />
                          <div>
                            <div className="font-semibold text-[#2a1606] group-hover:text-[#7a5414] flex items-center gap-1.5 flex-wrap">
                              <span>{c.name}</span>
                              {isProxy && (
                                <span
                                  className={`px-1.5 py-0.5 rounded-[2px] text-[9px] font-arena font-bold uppercase border ${
                                    proxyMode === 'custom-art'
                                      ? 'bg-[#6e124e] text-[#ffe6f6] border-[#f0a8d8]'
                                      : 'bg-[#5a2d82] text-[#f7f0ff] border-[#cfa8ff]'
                                  }`}
                                >
                                  {proxyMode === 'custom-art' ? 'Custom Art' : 'Proxy'}
                                </span>
                              )}
                            </div>
                            <div className="text-xs italic text-[#5a4325]">{c.typeLine}</div>
                          </div>
                        </button>
                      </td>
                      <td className="py-2.5 px-3">
                        <ManaCost cost={c.manaCost} size="xs" />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono-num text-xs font-bold text-[#2b5276]">
                          {c.setCode} #{c.collectorNumber}
                        </div>
                        <div className="text-xs text-[#5a4325]">{c.setName}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => adjustEntry(c, -1, 0)}
                            disabled={entry.quantity <= 0}
                            className="w-6 h-6 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-30 text-[#2a1c0d] border border-[#a9874f] flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-6 text-center font-mono-num font-bold text-[#2a1c0d]">{entry.quantity}</span>
                          <button
                            onClick={() => adjustEntry(c, 1, 0)}
                            className="w-6 h-6 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => adjustEntry(c, 0, -1)}
                            disabled={entry.foilQuantity <= 0}
                            className="w-6 h-6 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-30 text-[#2a1c0d] border border-[#a9874f] flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-6 text-center font-mono-num font-bold text-[#7a5414]">{entry.foilQuantity}</span>
                          <button
                            onClick={() => adjustEntry(c, 0, 1)}
                            className="w-6 h-6 rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] border border-[#5a4012] flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">
                        {editingPaidId === c.id ? (
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            autoFocus
                            value={editingPaidVal}
                            onChange={(e) => setEditingPaidVal(e.target.value)}
                            onBlur={() => saveInlinePaid(entry, editingPaidVal)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveInlinePaid(entry, editingPaidVal);
                              if (e.key === 'Escape') setEditingPaidId(null);
                            }}
                            className="parch-input w-20 px-1.5 py-0.5 text-xs text-right font-mono-num"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPaidId(c.id);
                              setEditingPaidVal(hasPaid ? String(entry.purchasePriceUsd) : '');
                            }}
                            title="Click to enter what you paid per copy"
                            className={`px-2 py-0.5 rounded-[2px] border text-xs cursor-pointer transition-colors ${
                              hasPaid
                                ? 'bg-[#fbf3dc] border-[#a9874f] font-bold text-[#2b5276] hover:border-[#5a4012]'
                                : 'bg-transparent border-dashed border-[#a9874f]/70 text-[#7c623d] hover:bg-[#fbf3dc] hover:text-[#2a1c0d]'
                            }`}
                          >
                            {hasPaid ? formatUsd(entry.purchasePriceUsd) : '+ Paid'}
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#2f6e3a]">
                        {formatUsd(rowVal)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-xs font-bold">
                        {rowDiff === null ? (
                          <span className="text-[#7c623d]">—</span>
                        ) : (
                          <span className={rowDiff >= 0 ? 'text-[#2f6e3a]' : 'text-[#9e2a1e]'}>
                            {rowDiff >= 0 ? '+' : '-'}
                            {formatUsd(Math.abs(rowDiff))}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          onClick={() => onUpdateCollection(c, 0, 0)}
                          title="Remove from Collection"
                          className="p-1.5 rounded text-[#5a4325] hover:text-[#9e2a1e] hover:bg-[#f8d7d0] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Progressive Pagination Footer (auto-loads on scroll + manual controls) */}
      {hasMoreEntries && (
        <div
          ref={loadMoreRef}
          className="arena-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <span className="text-xs font-mono-num text-[#5a4325]">
            Showing <strong className="text-[#2a1606]">{visibleEntries.length}</strong> of{' '}
            <strong className="text-[#2a1606]">{filteredEntries.length}</strong> matching printings
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setVisibleCount((prev) => Math.min(filteredEntries.length, prev + PAGE_STEP))
              }
              className="arena-btn-primary px-3.5 py-1.5 text-xs cursor-pointer"
            >
              LOAD {Math.min(PAGE_STEP, filteredEntries.length - visibleEntries.length)} MORE
            </button>
            <button
              type="button"
              onClick={() => setVisibleCount(filteredEntries.length)}
              className="arena-btn-secondary px-3.5 py-1.5 text-xs cursor-pointer"
            >
              SHOW ALL ({filteredEntries.length})
            </button>
          </div>
        </div>
      )}

      {/* Bulk Paste Import Modal */}
      {bulkOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={() => setBulkOpen(false)}
        >
          <div
            className="arena-panel-gold w-full max-w-xl rounded-[3px] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 wood-bar flex items-center justify-between">
              <h3 className="font-arena text-base font-bold text-[#f3dc8f] tracking-wider">
                BULK ADD CARDS TO COLLECTION
              </h3>
              <button
                onClick={() => setBulkOpen(false)}
                className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-[#5a4325]">
                Paste one card per line. Supports quantities, set codes, collector numbers, and{' '}
                <code className="font-mono-num text-[#7a5414] font-bold">*F*</code> for foil:
              </p>
              <textarea
                rows={8}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`EOE M 0255\n3 UNF L 0236\n1 Sol Ring (CMM) 410\n1 Arcane Signet *F*\n2 Command Tower`}
                className="parch-input w-full p-3 text-xs font-mono-num"
              />

              {bulkFeedback && (
                <div className="parch-inset p-3 text-xs space-y-1">
                  <div className="text-[#2f6e3a] font-bold">
                    Added {bulkFeedback.added} card(s) to your collection!
                  </div>
                  {bulkFeedback.notFound.length > 0 && (
                    <div className="text-[#9e2a1e] font-semibold">
                      Could not match: {bulkFeedback.notFound.join(', ')}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setBulkOpen(false)}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  CLOSE
                </button>
                <button
                  onClick={handleBulkSubmit}
                  disabled={bulkBusy || !bulkText.trim()}
                  className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-2 cursor-pointer"
                >
                  {bulkBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  IMPORT CARDS
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Precon Cost Splitter Modal */}
      {preconOpen && (
        <Suspense fallback={null}>
          <PreconCostModal
            open={preconOpen}
            onClose={() => setPreconOpen(false)}
            onApplied={(nextCol, msg) => {
              onCollectionReplaced(nextCol);
              setPreconToast(msg);
              window.setTimeout(() => setPreconToast(null), 4000);
            }}
          />
        </Suspense>
      )}

      {preconToast && (
        <div className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 max-w-md z-50 arena-panel-gold px-4 py-2.5 text-xs font-semibold text-[#2a1c0d] shadow-2xl">
          {preconToast}
        </div>
      )}

      {/* Sticky Sell Picker Summary Bar (stays visible while scrolling through your collection) */}
      {(sellSelectMode || sellSelectedIds.size > 0) && !sellModalOpen && (() => {
        let selectedMarket = 0;
        let selectedCopies = 0;
        for (const id of sellSelectedIds) {
          const ent = collection[id];
          if (!ent) continue;
          selectedCopies += (ent.quantity || 0) + (ent.foilQuantity || 0);
          selectedMarket +=
            (ent.quantity || 0) * (ent.card.priceUsd || 0) +
            (ent.foilQuantity || 0) * (ent.card.priceUsdFoil ?? ent.card.priceUsd ?? 0);
        }
        return (
          <div className="fixed bottom-16 md:bottom-4 left-3 right-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-40 w-auto sm:w-[92vw] max-w-2xl arena-panel-gold px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs text-[#2a1c0d] min-w-0">
              <CheckSquare className="w-4 h-4 text-[#9e2a1e] shrink-0" />
              <div className="truncate">
                <strong className="font-arena uppercase">Sell Picker:</strong>{' '}
                <strong className="font-mono-num">{sellSelectedIds.size}</strong> printing
                {sellSelectedIds.size === 1 ? '' : 's'}
                {selectedCopies > 0 && (
                  <span className="font-mono-num text-[#2f6e3a] font-bold">
                    {' '}• {formatUsd(selectedMarket)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 ml-auto">
              {sellSelectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSellSelectedIds(new Set())}
                  className="text-xs font-bold text-[#9e2a1e] hover:underline cursor-pointer px-1.5"
                >
                  Clear
                </button>
              )}
              {sellSelectMode && (
                <button
                  type="button"
                  onClick={() => setSellSelectMode(false)}
                  className="arena-btn-secondary px-2.5 py-1.5 text-[11px] cursor-pointer"
                >
                  Done
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSellModalSource(sellSelectedIds.size > 0 ? 'selected' : 'unused');
                  setSellModalOpen(true);
                }}
                className="arena-btn-primary px-3 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer"
              >
                <DollarSign className="w-3.5 h-3.5" />
                Open Sell List
              </button>
            </div>
          </div>
        );
      })()}

      {/* Loose (Not-in-Deck) Cards List Modal */}
      {looseListOpen && (
        <Suspense fallback={null}>
          <LooseCardsModal
            open={looseListOpen}
            collection={collection}
            decks={decks}
            onClose={() => setLooseListOpen(false)}
            onInspectCard={(card) => onInspectCard(card, 'details')}
          />
        </Suspense>
      )}

      {/* Bulk Find Modal */}
      {bulkFindOpen && (
        <Suspense fallback={null}>
          <BulkFindModal
            collection={collection}
            decks={decks}
            text={bulkFindText}
            onChangeText={setBulkFindText}
            onClose={() => setBulkFindOpen(false)}
            onInspectCard={(card, tab = 'details') => onInspectCard(card, tab)}
            onApplyToGrid={(matchedIds, rawText) => {
              setBulkFindText(rawText);
              setBulkFindIds(matchedIds.size > 0 ? matchedIds : null);
              setBulkFindOpen(false);
            }}
          />
        </Suspense>
      )}

      {/* Sell / Buylist Builder Modal */}
      {sellModalOpen && (
        <Suspense fallback={null}>
          <SellListModal
            open={sellModalOpen}
            collection={collection}
            decks={decks}
            selectedIds={sellSelectedIds}
            initialSource={sellModalSource}
            onClose={() => setSellModalOpen(false)}
            onClearSelection={() => setSellSelectedIds(new Set())}
          />
        </Suspense>
      )}

      {/* Per-Card Paid Cost Dialog */}
      {pendingPaidAdd && (
        <PaidCostDialog
          card={pendingPaidAdd.card}
          isFoil={pendingPaidAdd.isFoil}
          initialProxyMode={Boolean(pendingPaidAdd.initialProxyMode)}
          confirmLabel="ADD TO COLLECTION"
          onConfirm={async (paidUsd, resolvedCard) => {
            const target = pendingPaidAdd;
            setPendingPaidAdd(null);
            await adjustEntry(
              resolvedCard,
              target.isFoil ? 0 : 1,
              target.isFoil ? 1 : 0,
              paidUsd
            );
          }}
          onCancel={() => setPendingPaidAdd(null)}
        />
      )}
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  Plus,
  Heart,
  Layers,
  Loader2,
  Eye,
  Compass,
  Grid2x2,
} from 'lucide-react';
import { api } from '../api';
import type { CardData, CollectionEntry } from '../types';
import { ArenaFilterBar, type FilterState } from '../components/common/ArenaFilterBar';
import { PaidCostDialog } from '../components/common/PaidCostDialog';
import { buildCollectionIndex, formatUsd, getCardSpecialTag, getIndexedOwnershipSummary } from '../utils/mtg';

interface ExplorerViewProps {
  collection: Record<string, CollectionEntry>;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onQuickAddCollection: (card: CardData, isFoil: boolean, purchasePriceUsd?: number | null) => Promise<void>;
  onAddToWantList: (card: CardData) => Promise<void>;
}

const QUICK_SEARCHES = [
  { label: 'Popular Commanders', query: 'is:commander f:commander' },
  { label: 'Mana Rocks & Ramp', query: 'o:"add {" t:artifact f:commander' },
  { label: 'Dual & Fetch Lands', query: 't:land (is:fetchland or is:shockland or is:dual)' },
  { label: 'Sol Ring Printings', query: '!"Sol Ring"', showAllPrints: true },
  { label: 'Borderless Mythics', query: 'border:borderless r:mythic' },
  { label: 'Simic Commanders', query: 'is:commander id=ug' },
];

export const ExplorerView: React.FC<ExplorerViewProps> = ({
  collection,
  onInspectCard,
  onQuickAddCollection,
  onAddToWantList,
}) => {
  const [filters, setFilters] = useState<FilterState>({
    search: '',
    colors: [],
    cmc: '',
    type: '',
    rarity: '',
    sort: 'edhrec',
  });
  const [showAllPrintingsMode, setShowAllPrintingsMode] = useState(false);
  const [results, setResults] = useState<CardData[]>([]);
  const [totalCards, setTotalCards] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [pendingAdd, setPendingAdd] = useState<{ card: CardData; isFoil: boolean } | null>(null);
  const searchTimer = useRef<number | null>(null);
  const acTimer = useRef<number | null>(null);
  const searchSeqRef = useRef(0);
  const collectionIndex = useMemo(() => buildCollectionIndex(collection), [collection]);

  const buildScryfallQuery = useCallback((f: FilterState) => {
    const parts: string[] = [];
    if (f.search.trim()) parts.push(f.search.trim());
    if (f.colors.length > 0) {
      const hasColorless = f.colors.includes('C');
      const wubrg = f.colors.filter((c) => c !== 'C');
      if (hasColorless && wubrg.length === 0) {
        parts.push('c:c');
      } else if (wubrg.length > 0) {
        parts.push(`id<=${wubrg.join('').toLowerCase()} c>=${wubrg.join('').toLowerCase()}`);
      }
    }
    if (f.cmc) {
      if (f.cmc === '7+') parts.push('mv>=7');
      else parts.push(`mv=${f.cmc}`);
    }
    if (f.type) {
      for (const t of f.type.split(' ')) {
        parts.push(`t:${t}`);
      }
    }
    if (f.rarity) parts.push(`r:${f.rarity}`);

    if (parts.length === 0) {
      return 'f:commander is:commander';
    }
    return parts.join(' ');
  }, []);

  const runSearch = useCallback(
    async (f: FilterState, allPrints: boolean, pageNum = 1, append = false) => {
      const seq = ++searchSeqRef.current;
      const q = buildScryfallQuery(f);
      setLoading(true);
      setError(null);
      try {
        const res = await api.searchCards({
          q,
          page: pageNum,
          unique: allPrints ? 'prints' : 'cards',
          order: f.sort || 'edhrec',
        });
        if (seq !== searchSeqRef.current) return;
        setResults((prev) => (append ? [...prev, ...res.data] : res.data));
        setTotalCards(res.totalCards);
        setHasMore(res.hasMore);
        setPage(pageNum);
      } catch (err: unknown) {
        if (seq !== searchSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Search failed');
        if (!append) setResults([]);
      } finally {
        if (seq === searchSeqRef.current) setLoading(false);
      }
    },
    [buildScryfallQuery]
  );

  // Debounced search on filter changes
  useEffect(() => {
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      runSearch(filters, showAllPrintingsMode, 1, false);
    }, 380);
    return () => {
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    };
  }, [filters, showAllPrintingsMode, runSearch]);

  // Autocomplete when typing plain card name
  useEffect(() => {
    const q = filters.search.trim();
    if (acTimer.current) window.clearTimeout(acTimer.current);
    if (q.length < 2 || q.includes(':') || q.includes('"')) {
      setSuggestions([]);
      return;
    }
    acTimer.current = window.setTimeout(() => {
      api
        .autocomplete(q)
        .then((r) => setSuggestions(r.data || []))
        .catch(() => setSuggestions([]));
    }, 200);
    return () => {
      if (acTimer.current) window.clearTimeout(acTimer.current);
    };
  }, [filters.search]);

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Compass className="w-6 h-6 text-[#c9a24a]" />
            CARD EXPLORER &amp; PRINTINGS ARCHIVE
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            Search the complete Magic: The Gathering database via Scryfall. Click any card to inspect rules text &amp; browse every single printing, showcase, and foil version.
          </p>
        </div>

        {/* Toggle Unique Cards vs Show Every Printing Directly */}
        <button
          onClick={() => setShowAllPrintingsMode((v) => !v)}
          className={`px-3.5 py-2 text-xs flex items-center gap-2 cursor-pointer ${
            showAllPrintingsMode ? 'arena-btn-primary' : 'arena-btn-secondary'
          }`}
        >
          <Grid2x2 className="w-4 h-4" />
          {showAllPrintingsMode ? 'SHOWING ALL PRINTINGS' : 'SHOW ALL PRINTINGS IN GRID'}
        </button>
      </div>

      {/* Filter Bar */}
      <ArenaFilterBar
        filters={filters}
        onChange={setFilters}
        placeholder='Search card name (e.g. "Sol Ring"), bottom code (e.g. "EOE M 0255"), or Scryfall syntax...'
        suggestions={suggestions}
        onSelectSuggestion={(name) => {
          setSuggestions([]);
          setFilters((prev) => ({ ...prev, search: `!"${name}"` }));
          setShowAllPrintingsMode(true);
        }}
        onSubmitSearch={() => {
          setSuggestions([]);
          runSearch(filters, showAllPrintingsMode, 1, false);
        }}
        sortOptions={[
          { value: 'edhrec', label: 'EDHREC Popularity' },
          { value: 'name', label: 'Name (A-Z)' },
          { value: 'released', label: 'Newest Release' },
          { value: 'usd', label: 'Price (USD)' },
          { value: 'cmc', label: 'Mana Value' },
        ]}
      />

      {/* Quick Discovery Chips */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[11px] font-arena font-bold uppercase tracking-widest text-[#f3dc8f]">
          QUICK QUERIES:
        </span>
        {QUICK_SEARCHES.map((qs) => (
          <button
            key={qs.label}
            onClick={() => {
              setSuggestions([]);
              setShowAllPrintingsMode(Boolean(qs.showAllPrints));
              setFilters((prev) => ({
                ...prev,
                search: qs.query,
                colors: [],
                cmc: '',
                type: '',
                rarity: '',
              }));
            }}
            className="px-2.5 py-1 rounded-[2px] text-xs font-semibold bg-[#3b2413] border border-[#6e5018] text-[#f0e4c6] hover:border-[#f3dc8f] hover:text-[#f3dc8f] hover:bg-[#4f3119] transition-colors cursor-pointer"
          >
            {qs.label}
          </button>
        ))}
      </div>

      {/* Status Bar */}
      <div className="flex items-center justify-between text-xs text-[#e0cba0]">
        <div>
          {loading && results.length === 0 ? (
            <span className="text-[#f3dc8f] font-semibold">Searching Multiverse...</span>
          ) : (
            <span>
              Showing <strong className="text-[#f3dc8f] font-mono-num">{results.length}</strong> of{' '}
              <strong className="text-[#f3dc8f] font-mono-num">{totalCards.toLocaleString()}</strong>{' '}
              {showAllPrintingsMode ? 'printings' : 'unique cards'}
            </span>
          )}
        </div>
        <span className="text-xs italic">Tip: Click any card to view ALL of its printings &amp; add specific ones to your collection.</span>
      </div>

      {error && (
        <div className="arena-panel p-4 text-sm text-[#9e2a1e] font-semibold">
          {error}
        </div>
      )}

      {/* Results Visual Card Grid on Woven Felt */}
      {loading && results.length === 0 ? (
        <div className="py-20 flex flex-col items-center justify-center gap-3 text-[#f3dc8f]">
          <Loader2 className="w-8 h-8 animate-spin text-[#f3dc8f]" />
          <span className="font-arena text-sm tracking-widest">SCRYING ARCHIVES...</span>
        </div>
      ) : results.length === 0 ? (
        <div className="arena-panel py-16 text-center space-y-2">
          <div className="font-arena text-lg font-bold text-[#4a2c0c]">No Cards Found</div>
          <p className="text-sm text-[#5a4325]">
            Try broadening your search or clearing color/mana filters.
          </p>
        </div>
      ) : (
        <>
          <div className="felt-table p-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {results.map((card) => {
              const own = getIndexedOwnershipSummary(card, collectionIndex);
              const special = getCardSpecialTag(card);
              return (
                <div
                  key={card.id}
                  className="group flex flex-col gap-1.5 card-tile-opt"
                >
                  {/* Card Image Frame */}
                  <div
                    onClick={() => onInspectCard(card, 'details')}
                    className="mtg-card-frame relative rounded-[11px] overflow-hidden aspect-[488/680] bg-[#140c06] border border-[#6e5018] cursor-pointer shadow-lg"
                  >
                    {card.imageNormal ? (
                      <img
                        src={card.imageNormal}
                        alt={card.name}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center p-3 text-center text-xs text-[#f0e4c6]">
                        {card.name}
                      </div>
                    )}

                    {/* Top badges */}
                    {special && (
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded-[2px] bg-[#1d3c5c]/95 text-[#e8f4ff] border border-[#9cc7ea]">
                        {special}
                      </span>
                    )}

                    {own.anyPrintingTotal > 0 && (
                      <span
                        title={`You own ${own.exactTotal} of this exact printing, ${own.anyPrintingTotal} across all printings`}
                        className="absolute top-1.5 right-1.5 px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded-[2px] bg-[#2f6e3a] text-white border border-[#9fe0a8] shadow flex items-center gap-1"
                      >
                        <Layers className="w-2.5 h-2.5" />
                        {showAllPrintingsMode ? own.exactTotal : own.anyPrintingTotal}
                      </span>
                    )}

                    {/* Hover Overlay Quick Actions */}
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-[#140c06] via-[#140c06]/85 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col gap-1.5"
                    >
                      <button
                        onClick={() => onInspectCard(card, 'printings')}
                        className="w-full arena-btn-secondary py-1.5 text-[10px] flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3 h-3 text-[#f3dc8f]" />
                        ALL PRINTINGS
                      </button>
                      <div className="flex gap-1">
                        <button
                          onClick={() => setPendingAdd({ card, isFoil: false })}
                          title="Add 1 Non-Foil to Collection"
                          className="flex-1 py-1 rounded-[2px] text-[10px] font-bold bg-[#2f6e3a] hover:bg-[#3f8b4c] text-white border border-[#9fe0a8]/50 flex items-center justify-center gap-0.5 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" /> Own
                        </button>
                        <button
                          onClick={() => setPendingAdd({ card, isFoil: true })}
                          title="Add 1 Foil to Collection"
                          className="flex-1 py-1 rounded-[2px] text-[10px] font-bold bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1c0d] border border-[#5a4012] flex items-center justify-center gap-0.5 cursor-pointer"
                        >
                          <Sparkles className="w-2.5 h-2.5" /> Foil
                        </button>
                        <button
                          onClick={() => onAddToWantList(card)}
                          title="Add to Want List"
                          className="px-2 py-1 rounded-[2px] text-[10px] font-bold bg-[#752718] hover:bg-[#993522] text-white border border-[#d9957d]/50 flex items-center justify-center cursor-pointer"
                        >
                          <Heart className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Card Footer Info */}
                  <div className="px-0.5 flex items-center justify-between gap-1 text-[11px] font-mono-num">
                    <span className="text-[#f0e4c6] font-medium truncate" title={card.name}>
                      {card.setCode} #{card.collectorNumber}
                    </span>
                    <span className="text-[#a3f0ae] font-semibold shrink-0">
                      {formatUsd(card.priceUsd ?? card.priceUsdFoil)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-4">
              <button
                onClick={() => runSearch(filters, showAllPrintingsMode, page + 1, true)}
                disabled={loading}
                className="arena-btn-secondary px-6 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                LOAD MORE CARDS
              </button>
            </div>
          )}
        </>
      )}

      {pendingAdd && (
        <PaidCostDialog
          card={pendingAdd.card}
          isFoil={pendingAdd.isFoil}
          onCancel={() => setPendingAdd(null)}
          onConfirm={async (paidUsd) => {
            const target = pendingAdd;
            setPendingAdd(null);
            await onQuickAddCollection(target.card, target.isFoil, paidUsd);
          }}
        />
      )}
    </div>
  );
};

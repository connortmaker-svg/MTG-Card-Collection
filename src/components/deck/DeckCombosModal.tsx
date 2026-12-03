import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Zap,
  Sparkles,
  ExternalLink,
  Plus,
  Heart,
  Check,
  Loader2,
  Search,
  ChevronDown,
  ChevronUp,
  Layers,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck, DeckComboAnalysis, DeckComboInfo } from '../../types';
import { formatUsd, getDeckKind, getOwnershipSummary } from '../../utils/mtg';

interface DeckCombosModalProps {
  open: boolean;
  deck: CommanderDeck;
  collection: Record<string, CollectionEntry>;
  comboAnalysis: DeckComboAnalysis;
  loading: boolean;
  onClose: () => void;
  onAddCardToDeck: (card: CardData) => Promise<void>;
  onAddToWantList: (card: CardData) => Promise<void>;
  onInspectCard: (card: CardData) => void;
}

const PRODUCE_FILTERS = [
  { id: 'all', label: 'All Outcomes' },
  { id: 'mana', label: 'Infinite Mana', re: /mana/i },
  { id: 'win', label: 'Win / Damage', re: /win the game|damage|life loss|mill|combat/i },
  { id: 'draw', label: 'Card Draw', re: /draw|tutor|cast/i },
  { id: 'tokens', label: 'Tokens / ETB', re: /token|etb|enter|death|sacrifice|untap/i },
] as const;

export const DeckCombosModal: React.FC<DeckCombosModalProps> = ({
  open,
  deck,
  collection,
  comboAnalysis,
  loading,
  onClose,
  onAddCardToDeck,
  onAddToWantList,
  onInspectCard,
}) => {
  const isSandbox = getDeckKind(deck) === 'sandbox';
  const [tab, setTab] = useState<'included' | 'available'>(() =>
    comboAnalysis.allIncluded.length > 0 ? 'included' : 'available'
  );
  const [search, setSearch] = useState('');
  const [produceFilter, setProduceFilter] = useState<string>('all');
  const [onlyOwnedMissing, setOnlyOwnedMissing] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [wantedIds, setWantedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!open) return;
    setTab(comboAnalysis.allIncluded.length > 0 ? 'included' : 'available');
    setSearch('');
    setProduceFilter('all');
    setOnlyOwnedMissing(false);
  }, [open, deck.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const deckCardByName = useMemo(() => {
    const map = new Map<string, CardData>();
    for (const entry of deck.cards) {
      if (entry.isMaybeboard) continue;
      const low = entry.card.name.toLowerCase();
      map.set(low, entry.card);
      map.set(low.split(' // ')[0].trim(), entry.card);
    }
    return map;
  }, [deck.cards]);

  const filterList = (list: DeckComboInfo[]) => {
    const q = search.trim().toLowerCase();
    const pf = PRODUCE_FILTERS.find((f) => f.id === produceFilter);
    return list.filter((combo) => {
      if (pf && pf.id !== 'all' && 're' in pf) {
        const joined = combo.produces.join(' ');
        if (!pf.re.test(joined)) return false;
      }
      if (onlyOwnedMissing && tab === 'available') {
        const missing = combo.missingCardData || [];
        if (
          missing.length === 0 ||
          !missing.every((c) => getOwnershipSummary(c, collection).anyPrintingTotal > 0)
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        combo.cards.some((c) => c.toLowerCase().includes(q)) ||
        combo.produces.some((p) => p.toLowerCase().includes(q)) ||
        (combo.description || '').toLowerCase().includes(q)
      );
    });
  };

  const includedFiltered = useMemo(
    () => filterList(comboAnalysis.allIncluded),
    [comboAnalysis.allIncluded, search, produceFilter]
  );

  const availableFiltered = useMemo(
    () => filterList(comboAnalysis.almostIncluded),
    [comboAnalysis.almostIncluded, search, produceFilter, onlyOwnedMissing, collection, tab]
  );

  if (!open) return null;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const activeList = tab === 'included' ? includedFiltered : availableFiltered;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 wood-bar flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Zap className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                DECK COMBOS — {deck.name.toUpperCase()}
              </h2>
              <p className="text-[11px] text-[#e6d5ad] truncate">
                Powered by Commander Spellbook • Shows assembled combos &amp; 1-card-away combos
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs + Filters */}
        <div className="px-4 sm:px-5 py-3 bg-[#f3e5c3] border-b border-[#a9874f] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5 gap-0.5">
              <button
                type="button"
                onClick={() => setTab('included')}
                className={`px-3 py-1.5 text-xs font-arena font-bold tracking-wider rounded-[2px] flex items-center gap-1.5 cursor-pointer ${
                  tab === 'included'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
                IN THIS DECK ({comboAnalysis.allIncluded.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('available')}
                className={`px-3 py-1.5 text-xs font-arena font-bold tracking-wider rounded-[2px] flex items-center gap-1.5 cursor-pointer ${
                  tab === 'available'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                1 CARD AWAY ({comboAnalysis.almostIncluded.length})
              </button>
            </div>

            {tab === 'available' && (
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#2a1c0d] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyOwnedMissing}
                  onChange={(e) => setOnlyOwnedMissing(e.target.checked)}
                  className="accent-[#2f6e3a]"
                />
                Missing Piece In My Collection
              </label>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter combos by card name or effect (e.g. Infinite Mana, Sol Ring)..."
                className="parch-input w-full pl-8 pr-3 py-1.5 text-xs sm:text-sm"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {PRODUCE_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setProduceFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-[2px] text-[11px] font-arena font-bold whitespace-nowrap cursor-pointer border ${
                    produceFilter === f.id
                      ? 'bg-[#2a1c0d] text-[#f3dc8f] border-[#c9a24a]'
                      : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:border-[#6e5018]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-[#5a4325]">
              <Loader2 className="w-7 h-7 animate-spin text-[#8a6518]" />
              <span className="font-arena text-xs font-bold tracking-wider uppercase">
                Scanning Commander Spellbook for Combos...
              </span>
            </div>
          ) : activeList.length === 0 ? (
            <div className="parch-inset p-8 text-center space-y-2 text-[#5a4325]">
              <Zap className="w-8 h-8 mx-auto text-[#8a6518]/60" />
              <div className="font-arena text-sm font-bold text-[#2a1606]">
                {tab === 'included'
                  ? 'No complete combos detected in this deck yet.'
                  : 'No 1-card-away combos match these filters.'}
              </div>
              {tab === 'included' && comboAnalysis.almostIncluded.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTab('available')}
                  className="arena-btn-primary px-4 py-1.5 text-xs cursor-pointer mt-2"
                >
                  VIEW {comboAnalysis.almostIncluded.length} COMBOS 1 CARD AWAY →
                </button>
              )}
            </div>
          ) : (
            activeList.map((combo) => {
              const isExpanded = expandedIds.has(combo.id);
              const missingCards = combo.missingCardData || [];
              const inDeckList = combo.inDeckCards || combo.cards;

              return (
                <div
                  key={combo.id}
                  className="parch-inset p-3.5 space-y-2.5 border border-[#a9874f]"
                >
                  {/* Top row: Card count badge + Produces tags + Spellbook link */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold uppercase border ${
                          combo.cards.length === 2
                            ? 'bg-[#752718] text-[#fff2eb] border-[#d9957d]'
                            : 'bg-[#2b5276] text-white border-[#9cc7ea]'
                        }`}
                      >
                        {combo.cards.length}-Card Combo
                      </span>
                      {combo.produces.slice(0, 4).map((prod) => (
                        <span
                          key={prod}
                          className="px-2 py-0.5 rounded-[2px] text-[11px] font-semibold bg-[#dff2e1] border border-[#2f6e3a] text-[#1d4a25]"
                        >
                          {prod}
                        </span>
                      ))}
                      {combo.produces.length > 4 && (
                        <span className="text-[11px] font-semibold text-[#5a4325]">
                          +{combo.produces.length - 4} more
                        </span>
                      )}
                    </div>

                    <a
                      href={combo.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      Spellbook <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Pieces Row */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
                    {/* Cards already in deck */}
                    <div className={tab === 'available' ? 'md:col-span-7 space-y-1' : 'md:col-span-12 space-y-1'}>
                      <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                        {tab === 'included' ? 'COMBO PIECES IN DECK' : 'ALREADY IN YOUR DECK'}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {inDeckList.map((name) => {
                          const deckCard =
                            deckCardByName.get(name.toLowerCase()) ||
                            deckCardByName.get(name.split(' // ')[0].trim().toLowerCase());
                          return (
                            <button
                              key={name}
                              type="button"
                              onClick={() => deckCard && onInspectCard(deckCard)}
                              className="flex items-center gap-2 px-2 py-1 rounded-[3px] bg-[#fbf3dc] border border-[#a9874f] hover:border-[#6e5018] text-left cursor-pointer"
                            >
                              {deckCard?.imageSmall && (
                                <img
                                  src={deckCard.imageSmall}
                                  alt={name}
                                  className="w-7 h-10 rounded object-cover shrink-0 border border-[#5c4318]"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-[#2a1606] leading-tight">
                                  {name}
                                </div>
                                {deckCard && (
                                  <div className="text-[10px] font-mono-num text-[#5a4325]">
                                    {deckCard.setCode} • {formatUsd(deckCard.priceUsd)}
                                  </div>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Missing Piece to Complete Combo (for 1-Card-Away tab) */}
                    {tab === 'available' && (
                      <div className="md:col-span-5 space-y-1 md:border-l md:border-[#a9874f]/60 md:pl-3">
                        <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#9e2a1e]">
                          ADD 1 CARD TO UNLOCK COMBO
                        </div>
                        {missingCards.length > 0 ? (
                          missingCards.map((mc) => {
                            const own = getOwnershipSummary(mc, collection);
                            const isOwned = own.anyPrintingTotal > 0;
                            const wasAdded = addedIds.has(mc.id);
                            const wasWanted = wantedIds.has(mc.id);

                            return (
                              <div
                                key={mc.id}
                                className="flex items-center justify-between gap-2 p-2 rounded-[3px] bg-[#fff8e7] border border-[#c9a24a]"
                              >
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(mc)}
                                  className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                                >
                                  {mc.imageSmall && (
                                    <img
                                      src={mc.imageSmall}
                                      alt={mc.name}
                                      className="w-8 h-11 rounded object-cover shrink-0 border border-[#5c4318]"
                                    />
                                  )}
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold text-[#2a1606] truncate">
                                      {mc.name}
                                    </div>
                                    <div className="text-[10px] font-mono-num text-[#5a4325] flex items-center gap-1.5 flex-wrap">
                                      <span className="font-bold text-[#2f6e3a]">
                                        {formatUsd(mc.priceUsd ?? mc.priceUsdFoil)}
                                      </span>
                                      {isOwned && (
                                        <span className="px-1 py-0.2 rounded bg-[#2f6e3a] text-white font-bold text-[9px] flex items-center gap-0.5">
                                          <Layers className="w-2.5 h-2.5" />
                                          Owned ×{own.anyPrintingTotal}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </button>

                                <div className="flex flex-col gap-1 shrink-0">
                                  {(isSandbox || isOwned) && (
                                    <button
                                      type="button"
                                      disabled={wasAdded}
                                      onClick={async () => {
                                        const cardToAdd =
                                          !isSandbox && own.ownedPrintings[0]
                                            ? own.ownedPrintings[0].card
                                            : mc;
                                        await onAddCardToDeck(cardToAdd);
                                        setAddedIds((prev) => new Set(prev).add(mc.id));
                                      }}
                                      className="arena-btn-primary px-2.5 py-1 text-[10px] flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                    >
                                      {wasAdded ? (
                                        <Check className="w-3 h-3" />
                                      ) : (
                                        <Plus className="w-3 h-3" />
                                      )}
                                      {wasAdded ? 'Added' : isSandbox ? 'Add' : 'Add Owned'}
                                    </button>
                                  )}
                                  {!isOwned && (
                                    <button
                                      type="button"
                                      disabled={wasWanted}
                                      onClick={async () => {
                                        await onAddToWantList(mc);
                                        setWantedIds((prev) => new Set(prev).add(mc.id));
                                      }}
                                      className="arena-btn-pink px-2.5 py-1 text-[10px] flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                    >
                                      {wasWanted ? (
                                        <Check className="w-3 h-3" />
                                      ) : (
                                        <Heart className="w-3 h-3" />
                                      )}
                                      {wasWanted ? 'Wanted' : 'Want'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        ) : (
                          <div className="text-xs font-bold text-[#2a1606]">
                            {(combo.missingCards || []).join(', ')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Expandable Steps & Prerequisites */}
                  {combo.description && (
                    <div className="pt-1 border-t border-[#a9874f]/45">
                      <button
                        type="button"
                        onClick={() => toggleExpand(combo.id)}
                        className="text-[11px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] hover:text-[#2b5276] flex items-center gap-1 cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        {isExpanded ? 'Hide Combo Steps' : 'How This Combo Works'}
                        {combo.manaNeeded && (
                          <span className="ml-1 font-mono-num text-[#5a4325] normal-case">
                            (Mana: {combo.manaNeeded})
                          </span>
                        )}
                      </button>

                      {isExpanded && (
                        <div className="mt-2 p-2.5 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f]/70 text-xs text-[#2a1c0d] space-y-1.5 whitespace-pre-line leading-relaxed">
                          {combo.prerequisites && (
                            <div className="text-[11px] font-semibold text-[#5a4325]">
                              <strong>Prerequisites:</strong> {combo.prerequisites}
                            </div>
                          )}
                          <div>{combo.description}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

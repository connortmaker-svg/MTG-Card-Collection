import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  GitBranch,
  Layers,
  Plus,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../../types';
import { ColorIdentityPips, ManaCost } from '../common/ManaCost';
import { computeCollectionUpgrades, type CollectionUpgradeSuggestion } from '../../utils/collectionUpgrades';

interface CollectionUpgradesModalProps {
  open: boolean;
  deck: CommanderDeck;
  allDecks: CommanderDeck[];
  collection: Record<string, CollectionEntry>;
  cardMeta: Record<string, ArchidektCardMeta>;
  onClose: () => void;
  onInspectCard: (card: CardData) => void;
  onApplySwap: (addCard: CardData, cutEntry: DeckCardEntry | null) => Promise<void>;
  onTestInWhatIf: (swaps: { addCard: CardData; cutEntry: DeckCardEntry | null }[]) => Promise<void>;
}

type CategoryFilter = 'all' | 'synergy' | 'ramp' | 'draw' | 'interaction' | 'land' | 'staple';

const CATEGORY_TABS: { id: CategoryFilter; label: string }[] = [
  { id: 'all', label: 'Top Upgrades' },
  { id: 'synergy', label: 'Synergy' },
  { id: 'ramp', label: 'Ramp' },
  { id: 'draw', label: 'Card Draw' },
  { id: 'interaction', label: 'Removal & Wipes' },
  { id: 'land', label: 'Lands' },
  { id: 'staple', label: 'Staples' },
];

export const CollectionUpgradesModal: React.FC<CollectionUpgradesModalProps> = ({
  open,
  deck,
  allDecks,
  collection,
  cardMeta,
  onClose,
  onInspectCard,
  onApplySwap,
  onTestInWhatIf,
}) => {
  const [looseOnly, setLooseOnly] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [customCutByAddId, setCustomCutByAddId] = useState<Record<string, string>>({});
  const [appliedIds, setAppliedIds] = useState<Set<string>>(() => new Set());
  const [queuedIds, setQueuedIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creatingWhatIf, setCreatingWhatIf] = useState(false);

  const report = useMemo(() => {
    if (!open) return null;
    return computeCollectionUpgrades(deck, collection, allDecks, cardMeta, { looseOnly });
  }, [open, deck, collection, allDecks, cardMeta, looseOnly]);

  const cuttableEntries = useMemo(() => {
    return deck.cards
      .filter((e) => !e.isMaybeboard && !e.isCommander)
      .sort((a, b) => a.card.name.localeCompare(b.card.name));
  }, [deck.cards]);

  const filteredSuggestions = useMemo(() => {
    if (!report) return [];
    return report.suggestions.filter((s) => {
      if (categoryFilter === 'all') return true;
      if (categoryFilter === 'interaction') {
        return s.category === 'removal' || s.category === 'wipe' || s.category === 'protection';
      }
      return s.category === categoryFilter;
    });
  }, [report, categoryFilter]);

  if (!open || !report) return null;

  const resolveCutEntry = (s: CollectionUpgradeSuggestion): DeckCardEntry | null => {
    const customId = customCutByAddId[s.id];
    if (customId === '__none__') return null;
    if (customId) {
      return cuttableEntries.find((e) => e.card.id === customId) || null;
    }
    return s.recommendedCut?.entry || null;
  };

  const handleSwapNow = async (s: CollectionUpgradeSuggestion) => {
    setBusyId(s.id);
    try {
      const cutEntry = resolveCutEntry(s);
      await onApplySwap(s.candidate.card, cutEntry);
      setAppliedIds((prev) => new Set(prev).add(s.id));
      setQueuedIds((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleTestQueuedInWhatIf = async () => {
    if (queuedIds.size === 0) return;
    setCreatingWhatIf(true);
    try {
      const swaps = report.suggestions
        .filter((s) => queuedIds.has(s.id))
        .map((s) => ({
          addCard: s.candidate.card,
          cutEntry: resolveCutEntry(s),
        }));
      await onTestInWhatIf(swaps);
      onClose();
    } finally {
      setCreatingWhatIf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-b from-[#3b2413] to-[#231409] px-5 py-3.5 border-b border-[#8a682a] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <TrendingUp className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-arena text-base sm:text-lg font-black text-[#f3dc8f] tracking-wider truncate">
                  UPGRADES FROM YOUR COLLECTION
                </h2>
                {report.hasCommander && (
                  <ColorIdentityPips colors={report.colorIdentity} size="xs" />
                )}
              </div>
              <div className="text-xs text-[#e0cba0] truncate">
                Owned cards ready to slot into <strong>{deck.name}</strong>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#f0e4c6] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!report.hasCommander ? (
            <div className="parch-inset p-8 text-center space-y-2">
              <Sparkles className="w-8 h-8 mx-auto text-[#8a6518]" />
              <div className="font-arena text-base font-bold text-[#2a1606]">
                Assign a Commander First
              </div>
              <p className="text-sm text-[#5a4325] max-w-md mx-auto">
                Click the Crown icon on your Commander in this deck so we know its color identity and mechanics before scanning your Collection for upgrades.
              </p>
            </div>
          ) : (
            <>
              {/* Deck Role Health Summary */}
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {report.roleHealth.map((r) => (
                  <div
                    key={r.id}
                    className={`rounded-[3px] px-2.5 py-2 border text-center ${
                      r.status === 'low'
                        ? 'bg-[#f8d7d0] border-[#9e2a1e] text-[#7a1b12]'
                        : r.status === 'high'
                          ? 'bg-[#f6e3b0] border-[#8a6518] text-[#5c3a08]'
                          : 'bg-[#e5f3e2] border-[#2f6e3a] text-[#1e4d26]'
                    }`}
                  >
                    <div className="text-[10px] font-arena font-bold uppercase tracking-wider">
                      {r.label}
                    </div>
                    <div className="text-lg font-mono-num font-bold leading-tight mt-0.5">
                      {r.count}
                    </div>
                    <div className="text-[10px] opacity-80">
                      Goal {r.targetMin}–{r.targetMax}
                    </div>
                  </div>
                ))}
              </div>

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-1 border-b border-[#a9874f]/60">
                <div className="flex flex-wrap items-center gap-1.5">
                  {CATEGORY_TABS.map((tab) => {
                    const active = categoryFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setCategoryFilter(tab.id)}
                        className={`px-2.5 py-1 rounded-[2px] text-xs font-semibold border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                            : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#f0dba8]'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <label className="flex items-center gap-2 text-xs font-semibold text-[#2a1606] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={looseOnly}
                    onChange={(e) => setLooseOnly(e.target.checked)}
                    className="accent-[#2f6e3a] w-4 h-4"
                  />
                  <span>Spare cards only (not in other Physical Decks)</span>
                </label>
              </div>

              {/* Suggestions List */}
              {filteredSuggestions.length === 0 ? (
                <div className="parch-inset p-10 text-center space-y-2">
                  <Layers className="w-8 h-8 mx-auto text-[#8a6518]" />
                  <div className="font-arena text-base font-bold text-[#2a1606]">
                    No Matching Upgrades Found in This Filter
                  </div>
                  <p className="text-xs text-[#5a4325] max-w-md mx-auto">
                    {looseOnly
                      ? 'Try unchecking "Spare cards only" to also see cards currently sitting in your other Physical Decks, or switch category tabs.'
                      : 'Your deck is already making great use of the cards you own in these colors!'}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredSuggestions.map((s) => {
                    const card = s.candidate.card;
                    const resolvedCut = resolveCutEntry(s);
                    const isApplied = appliedIds.has(s.id);
                    const isQueued = queuedIds.has(s.id);
                    const isBusy = busyId === s.id;
                    const selectValue =
                      customCutByAddId[s.id] !== undefined
                        ? customCutByAddId[s.id]
                        : resolvedCut?.card.id || '__none__';

                    return (
                      <div
                        key={s.id}
                        className={`rounded-[3px] p-3 border transition-colors flex flex-col lg:flex-row lg:items-center gap-3 ${
                          isApplied
                            ? 'bg-[#e5f3e2] border-[#2f6e3a]'
                            : isQueued
                              ? 'bg-[#dce8f5] border-[#2b5276]'
                              : 'bg-[#fbf3dc] border-[#a9874f]'
                        }`}
                      >
                        {/* ADD Card Info */}
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <img
                            src={card.imageSmall || card.imageNormal}
                            alt={card.name}
                            loading="lazy"
                            onClick={() => onInspectCard(card)}
                            className="w-12 h-[67px] rounded-[4px] object-cover border border-[#6e5018] cursor-pointer shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a] text-white font-arena text-[9px] font-bold uppercase">
                                ADD
                              </span>
                              <button
                                type="button"
                                onClick={() => onInspectCard(card)}
                                className="font-arena text-sm font-bold text-[#2a1606] hover:text-[#7a5414] cursor-pointer truncate"
                              >
                                {card.name}
                              </button>
                              <ManaCost cost={card.manaCost} size="xs" />
                            </div>
                            <div className="text-[11px] text-[#5a4325] truncate">
                              {card.typeLine} •{' '}
                              {s.candidate.looseQty > 0 ? (
                                <strong className="text-[#2f6e3a]">
                                  {s.candidate.looseQty} spare in Collection
                                </strong>
                              ) : (
                                <span className="text-[#8a5a10]">
                                  In: {s.candidate.usedInPhysicalDecks.join(', ')}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {s.reasons.map((reason) => (
                                <span
                                  key={reason}
                                  className="px-2 py-0.5 rounded-[2px] text-[10px] font-semibold bg-[#f6e3b0] border border-[#b8861d]/70 text-[#4a2c0c]"
                                >
                                  {reason}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Suggested Cut Selector */}
                        <div className="lg:w-64 shrink-0 space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                            <span>Suggested Cut</span>
                            {resolvedCut && (
                              <button
                                type="button"
                                onClick={() => onInspectCard(resolvedCut.card)}
                                className="text-[#2b5276] hover:underline cursor-pointer normal-case font-sans font-semibold"
                              >
                                Inspect
                              </button>
                            )}
                          </div>
                          <select
                            value={selectValue}
                            disabled={isApplied}
                            onChange={(e) =>
                              setCustomCutByAddId((prev) => ({
                                ...prev,
                                [s.id]: e.target.value,
                              }))
                            }
                            className="parch-input w-full px-2 py-1 text-xs"
                          >
                            <option value="__none__">No cut (add card only)</option>
                            {cuttableEntries.map((ce) => (
                              <option key={ce.card.id} value={ce.card.id}>
                                Cut: {ce.card.name}
                              </option>
                            ))}
                          </select>
                          {s.recommendedCut &&
                            selectValue === s.recommendedCut.entry.card.id && (
                              <div className="text-[10px] text-[#7a4b14] leading-tight">
                                {s.recommendedCut.reason}
                              </div>
                            )}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isApplied ? (
                            <span className="px-3 py-1.5 rounded-[2px] bg-[#2f6e3a] text-white font-arena text-xs font-bold flex items-center gap-1">
                              <Check className="w-3.5 h-3.5" />
                              Swapped
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setQueuedIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(s.id)) next.delete(s.id);
                                    else next.add(s.id);
                                    return next;
                                  })
                                }
                                title="Queue this swap to test together in a What-If copy"
                                className={`px-2.5 py-1.5 rounded-[2px] text-xs font-arena font-bold border cursor-pointer ${
                                  isQueued
                                    ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                                    : 'bg-[#f0e4c6] text-[#2a1606] border-[#8a682a] hover:bg-[#e5d2a4]'
                                }`}
                              >
                                {isQueued ? 'Queued ✓' : 'Queue'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSwapNow(s)}
                                className="arena-btn-primary px-3 py-1.5 text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                {resolvedCut ? (
                                  <>
                                    <ArrowRightLeft className="w-3.5 h-3.5" />
                                    Swap Now
                                  </>
                                ) : (
                                  <>
                                    <Plus className="w-3.5 h-3.5" />
                                    Add Now
                                  </>
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="bg-[#e8d5a7] border-t border-[#8a682a] px-5 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-[#4a2c0c]">
            {queuedIds.size > 0 ? (
              <span>
                <strong>{queuedIds.size}</strong> upgrade{queuedIds.size === 1 ? '' : 's'} queued — test them safely in a What-If copy without changing your paper deck yet.
              </span>
            ) : (
              <span>
                Click <strong>Swap Now</strong> to update your Physical Deck, or <strong>Queue</strong> multiple upgrades to test in a What-If Copy.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {queuedIds.size > 0 && (
              <button
                type="button"
                disabled={creatingWhatIf}
                onClick={handleTestQueuedInWhatIf}
                className="arena-btn-cyan px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <GitBranch className="w-3.5 h-3.5" />
                {creatingWhatIf
                  ? 'Creating What-If...'
                  : `Test ${queuedIds.size} Upgrade${queuedIds.size === 1 ? '' : 's'} in What-If Copy`}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

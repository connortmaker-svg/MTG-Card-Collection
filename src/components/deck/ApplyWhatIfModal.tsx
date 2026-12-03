import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  GitBranch,
  ArrowRight,
  Plus,
  Minus,
  Check,
  Lock,
  Loader2,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck, DeckCardEntry } from '../../types';
import {
  allowsMultipleCopies,
  buildCollectionIndex,
  computeUsedInRealDecks,
  getDeckKind,
  getIndexedOwnershipSummary,
  getPrimaryCardType,
} from '../../utils/mtg';
import { ManaCost } from '../common/ManaCost';

interface ApplyWhatIfModalProps {
  open: boolean;
  whatIfDeck: CommanderDeck;
  physicalDecks: CommanderDeck[];
  defaultTargetDeckId?: string | null;
  collection: Record<string, CollectionEntry>;
  allDecks: CommanderDeck[];
  onClose: () => void;
  onApplyToPhysical: (
    targetDeck: CommanderDeck,
    nextCards: DeckCardEntry[],
    summary: { addedCount: number; removedCount: number; openPhysical: boolean }
  ) => Promise<void>;
}

interface OwnedPrintingOption {
  entry: CollectionEntry;
  ownedQty: number;
  alreadyInTarget: number;
  usedInOtherDecks: number;
  availQty: number;
}

interface DiffAddItem {
  key: string;
  name: string;
  whatIfEntry: DeckCardEntry;
  isMultiCopy: boolean;
  diffQty: number;
  ownedTotal: number;
  alreadyInTarget: number;
  maxAddable: number;
  ownedPrintings: OwnedPrintingOption[];
  usedInOtherPhysical: number;
}

interface PhysicalPrintingOption {
  entry: DeckCardEntry;
  inTargetQty: number;
}

interface DiffCutItem {
  key: string;
  name: string;
  physicalEntry: DeckCardEntry;
  physicalPrintings: PhysicalPrintingOption[];
  diffQty: number;
}

function cardMatchKey(card: Pick<CardData, 'oracleId' | 'name'>): string {
  return card.oracleId || card.name.toLowerCase();
}

/** Distribute `totalNeeded` copies across owned printings respecting each printing's `availQty`. */
function distributeAddAcrossPrintings(
  printings: OwnedPrintingOption[],
  totalNeeded: number,
  preferredCardId?: string
): Record<string, number> {
  const result: Record<string, number> = {};
  let rem = totalNeeded;
  // Try preferred printing first if it has available copies, then remaining printings
  const ordered = [...printings].sort((a, b) => {
    if (preferredCardId && a.entry.card.id === preferredCardId) return -1;
    if (preferredCardId && b.entry.card.id === preferredCardId) return 1;
    return b.availQty - a.availQty;
  });
  for (const p of ordered) {
    if (rem <= 0) break;
    if (p.availQty <= 0) continue;
    const take = Math.min(rem, p.availQty);
    result[p.entry.card.id] = take;
    rem -= take;
  }
  return result;
}

/** Distribute `totalToCut` copies across physical deck printings respecting each printing's `inTargetQty`. */
function distributeCutAcrossPrintings(
  printings: PhysicalPrintingOption[],
  totalToCut: number
): Record<string, number> {
  const result: Record<string, number> = {};
  let rem = totalToCut;
  for (const p of printings) {
    if (rem <= 0) break;
    if (p.inTargetQty <= 0) continue;
    const take = Math.min(rem, p.inTargetQty);
    result[p.entry.card.id] = take;
    rem -= take;
  }
  return result;
}

function sumValues(rec?: Record<string, number>): number {
  if (!rec) return 0;
  let total = 0;
  for (const v of Object.values(rec)) total += v || 0;
  return total;
}

export const ApplyWhatIfModal: React.FC<ApplyWhatIfModalProps> = ({
  open,
  whatIfDeck,
  physicalDecks,
  defaultTargetDeckId,
  collection,
  allDecks,
  onClose,
  onApplyToPhysical,
}) => {
  const [targetDeckId, setTargetDeckId] = useState<string>('');
  // Per-printing allocations: itemKey -> { [printingCardId]: qty }
  const [selectedAddByPrint, setSelectedAddByPrint] = useState<
    Record<string, Record<string, number>>
  >({});
  // Preferred single printing when selecting a 1-of card that has multiple owned arts
  const [preferredSinglePrint, setPreferredSinglePrint] = useState<Record<string, string>>({});
  const [selectedCutByPrint, setSelectedCutByPrint] = useState<
    Record<string, Record<string, number>>
  >({});
  const [openPhysicalAfter, setOpenPhysicalAfter] = useState(false);
  const [applying, setApplying] = useState(false);

  // Pick initial target physical deck when opening
  useEffect(() => {
    if (!open) return;
    const preferred =
      (defaultTargetDeckId && physicalDecks.find((d) => d.id === defaultTargetDeckId)?.id) ||
      (whatIfDeck.derivedFromDeckId &&
        physicalDecks.find((d) => d.id === whatIfDeck.derivedFromDeckId)?.id) ||
      physicalDecks[0]?.id ||
      '';
    setTargetDeckId(preferred);
  }, [open, defaultTargetDeckId, whatIfDeck.derivedFromDeckId, physicalDecks]);

  const targetDeck = useMemo(
    () => physicalDecks.find((d) => d.id === targetDeckId) || null,
    [physicalDecks, targetDeckId]
  );

  const collectionIndex = useMemo(() => buildCollectionIndex(collection), [collection]);

  const usedInOtherDecks = useMemo(() => {
    const others = allDecks.filter(
      (d) => getDeckKind(d) === 'collection' && d.id !== targetDeckId
    );
    return computeUsedInRealDecks(others);
  }, [allDecks, targetDeckId]);

  // Compute detailed diff between whatIfDeck and targetDeck
  const { addItems, cutItems, targetTotalCards } = useMemo(() => {
    if (!targetDeck) {
      return { addItems: [] as DiffAddItem[], cutItems: [] as DiffCutItem[], targetTotalCards: 0 };
    }

    const groupActive = (cards: DeckCardEntry[]) => {
      const map = new Map<
        string,
        { count: number; sample: DeckCardEntry; byPrinting: Map<string, { entry: DeckCardEntry; qty: number }> }
      >();
      let total = 0;
      for (const e of cards) {
        if (e.isMaybeboard) continue;
        total += e.quantity;
        const k = cardMatchKey(e.card);
        let bucket = map.get(k);
        if (!bucket) {
          bucket = { count: 0, sample: e, byPrinting: new Map() };
          map.set(k, bucket);
        }
        bucket.count += e.quantity;
        const pPrev = bucket.byPrinting.get(e.card.id);
        if (pPrev) {
          pPrev.qty += e.quantity;
        } else {
          bucket.byPrinting.set(e.card.id, { entry: e, qty: e.quantity });
        }
      }
      return { map, total };
    };

    const base = groupActive(targetDeck.cards);
    const curr = groupActive(whatIfDeck.cards);

    const adds: DiffAddItem[] = [];
    const cuts: DiffCutItem[] = [];

    for (const [k, { count: currQty, sample }] of curr.map.entries()) {
      const baseBucket = base.map.get(k);
      const baseQty = baseBucket?.count || 0;
      if (currQty > baseQty) {
        const diffQty = currQty - baseQty;
        const own = getIndexedOwnershipSummary(sample.card, collectionIndex);
        const ownedPrintings: OwnedPrintingOption[] = own.ownedPrintings
          .map((p) => {
            const ownedQty = (p.quantity || 0) + (p.foilQuantity || 0);
            const inTargetForPrint = baseBucket?.byPrinting.get(p.card.id)?.qty || 0;
            const usedInOtherForPrint = usedInOtherDecks.byPrintingId.get(p.card.id) || 0;
            const availQty = Math.max(0, ownedQty - inTargetForPrint - usedInOtherForPrint);
            return {
              entry: p,
              ownedQty,
              alreadyInTarget: inTargetForPrint,
              usedInOtherDecks: usedInOtherForPrint,
              availQty,
            };
          })
          .sort((a, b) => {
            if (b.availQty !== a.availQty) return b.availQty - a.availQty;
            return (a.entry.card.setCode || '').localeCompare(b.entry.card.setCode || '');
          });

        const totalAvailAcrossPrints = ownedPrintings.reduce((s, p) => s + p.availQty, 0);
        const maxAddable = Math.max(0, Math.min(diffQty, totalAvailAcrossPrints));
        const usedOther =
          (sample.card.oracleId
            ? usedInOtherDecks.byOracleId.get(sample.card.oracleId)
            : undefined) ||
          usedInOtherDecks.byNameLower.get(sample.card.name.toLowerCase()) ||
          0;
        adds.push({
          key: k,
          name: sample.card.name,
          whatIfEntry: sample,
          isMultiCopy: allowsMultipleCopies(sample.card),
          diffQty,
          ownedTotal: own.anyPrintingTotal,
          alreadyInTarget: baseQty,
          maxAddable,
          ownedPrintings,
          usedInOtherPhysical: usedOther,
        });
      }
    }

    for (const [k, { count: baseQty, sample, byPrinting }] of base.map.entries()) {
      const currQty = curr.map.get(k)?.count || 0;
      if (baseQty > currQty) {
        const physicalPrintings: PhysicalPrintingOption[] = [...byPrinting.values()]
          .map(({ entry, qty }) => ({ entry, inTargetQty: qty }))
          .sort((a, b) => (a.entry.card.setCode || '').localeCompare(b.entry.card.setCode || ''));
        cuts.push({
          key: k,
          name: sample.card.name,
          physicalEntry: sample,
          physicalPrintings,
          diffQty: baseQty - currQty,
        });
      }
    }

    // Sort adds: owned/selectable first, then alphabetically; cuts alphabetically
    adds.sort((a, b) => {
      const aCan = a.maxAddable > 0 ? 0 : 1;
      const bCan = b.maxAddable > 0 ? 0 : 1;
      if (aCan !== bCan) return aCan - bCan;
      return a.name.localeCompare(b.name);
    });
    cuts.sort((a, b) => a.name.localeCompare(b.name));

    return { addItems: adds, cutItems: cuts, targetTotalCards: base.total };
  }, [targetDeck, whatIfDeck.cards, collectionIndex, usedInOtherDecks]);

  // Reset selections when target deck or modal open changes
  useEffect(() => {
    if (!open) return;
    const initAdds: Record<string, Record<string, number>> = {};
    const initPrefs: Record<string, string> = {};
    for (const item of addItems) {
      initAdds[item.key] = {};
      const exactAvail = item.ownedPrintings.find(
        (p) => p.entry.card.id === item.whatIfEntry.card.id && p.availQty > 0
      );
      const firstAvail = item.ownedPrintings.find((p) => p.availQty > 0);
      if (exactAvail) {
        initPrefs[item.key] = exactAvail.entry.card.id;
      } else if (firstAvail) {
        initPrefs[item.key] = firstAvail.entry.card.id;
      }
    }
    const initCuts: Record<string, Record<string, number>> = {};
    for (const item of cutItems) {
      initCuts[item.key] = {};
    }
    setSelectedAddByPrint(initAdds);
    setPreferredSinglePrint(initPrefs);
    setSelectedCutByPrint(initCuts);
  }, [open, targetDeckId, addItems, cutItems]);

  if (!open) return null;

  const ownedAddItems = addItems.filter((a) => a.maxAddable > 0);
  const lockedAddItems = addItems.filter((a) => a.maxAddable <= 0);

  const totalTakingIn = addItems.reduce((sum, a) => sum + sumValues(selectedAddByPrint[a.key]), 0);
  const totalTakingOut = cutItems.reduce((sum, c) => sum + sumValues(selectedCutByPrint[c.key]), 0);
  const projectedTotal = targetTotalCards + totalTakingIn - totalTakingOut;

  const toggleAddItem = (item: DiffAddItem) => {
    if (item.maxAddable <= 0) return;
    const currentTotal = sumValues(selectedAddByPrint[item.key]);
    setSelectedAddByPrint((prev) => ({
      ...prev,
      [item.key]:
        currentTotal > 0
          ? {}
          : distributeAddAcrossPrintings(
              item.ownedPrintings,
              item.maxAddable,
              preferredSinglePrint[item.key]
            ),
    }));
  };

  const setAddPrintQty = (item: DiffAddItem, printCardId: string, nextQty: number) => {
    const opt = item.ownedPrintings.find((p) => p.entry.card.id === printCardId);
    if (!opt) return;
    setSelectedAddByPrint((prev) => {
      const currentMap = { ...(prev[item.key] || {}) };
      const otherPrintsTotal = sumValues(currentMap) - (currentMap[printCardId] || 0);
      const maxForThisPrint = Math.min(opt.availQty, Math.max(0, item.maxAddable - otherPrintsTotal));
      const clamped = Math.max(0, Math.min(maxForThisPrint, Math.floor(nextQty || 0)));
      if (clamped <= 0) delete currentMap[printCardId];
      else currentMap[printCardId] = clamped;
      return { ...prev, [item.key]: currentMap };
    });
  };

  const handleSelectSinglePrinting = (item: DiffAddItem, newPrintCardId: string) => {
    setPreferredSinglePrint((prev) => ({ ...prev, [item.key]: newPrintCardId }));
    // If already checked, move the selected 1 copy to the newly chosen printing
    const currentTotal = sumValues(selectedAddByPrint[item.key]);
    if (currentTotal > 0) {
      setSelectedAddByPrint((prev) => ({
        ...prev,
        [item.key]: distributeAddAcrossPrintings(item.ownedPrintings, currentTotal, newPrintCardId),
      }));
    }
  };

  const toggleCutItem = (item: DiffCutItem) => {
    const currentTotal = sumValues(selectedCutByPrint[item.key]);
    setSelectedCutByPrint((prev) => ({
      ...prev,
      [item.key]:
        currentTotal > 0 ? {} : distributeCutAcrossPrintings(item.physicalPrintings, item.diffQty),
    }));
  };

  const setCutPrintQty = (item: DiffCutItem, printCardId: string, nextQty: number) => {
    const opt = item.physicalPrintings.find((p) => p.entry.card.id === printCardId);
    if (!opt) return;
    setSelectedCutByPrint((prev) => {
      const currentMap = { ...(prev[item.key] || {}) };
      const otherPrintsTotal = sumValues(currentMap) - (currentMap[printCardId] || 0);
      const maxForThisPrint = Math.min(
        opt.inTargetQty,
        Math.max(0, item.diffQty - otherPrintsTotal)
      );
      const clamped = Math.max(0, Math.min(maxForThisPrint, Math.floor(nextQty || 0)));
      if (clamped <= 0) delete currentMap[printCardId];
      else currentMap[printCardId] = clamped;
      return { ...prev, [item.key]: currentMap };
    });
  };

  const handleSelectAllOwnedAdds = () => {
    const next: Record<string, Record<string, number>> = {};
    for (const item of addItems) {
      next[item.key] =
        item.maxAddable > 0
          ? distributeAddAcrossPrintings(
              item.ownedPrintings,
              item.maxAddable,
              preferredSinglePrint[item.key]
            )
          : {};
    }
    setSelectedAddByPrint(next);
  };

  const handleClearAdds = () => {
    const next: Record<string, Record<string, number>> = {};
    for (const item of addItems) next[item.key] = {};
    setSelectedAddByPrint(next);
  };

  const handleSelectAllCuts = () => {
    const next: Record<string, Record<string, number>> = {};
    for (const item of cutItems) {
      next[item.key] = distributeCutAcrossPrintings(item.physicalPrintings, item.diffQty);
    }
    setSelectedCutByPrint(next);
  };

  const handleClearCuts = () => {
    const next: Record<string, Record<string, number>> = {};
    for (const item of cutItems) next[item.key] = {};
    setSelectedCutByPrint(next);
  };

  const handleApply = async () => {
    if (!targetDeck || (totalTakingIn === 0 && totalTakingOut === 0)) return;
    setApplying(true);
    try {
      // Clone current target physical deck cards
      let nextCards: DeckCardEntry[] = targetDeck.cards.map((e) => ({
        ...e,
        card: { ...e.card },
      }));

      // 1. Apply selected removals per exact printing
      for (const cut of cutItems) {
        const printCutMap = selectedCutByPrint[cut.key] || {};
        for (const [printCardId, qtyToCut] of Object.entries(printCutMap)) {
          let rem = qtyToCut || 0;
          if (rem <= 0) continue;
          const updated: DeckCardEntry[] = [];
          for (const entry of nextCards) {
            if (rem > 0 && !entry.isMaybeboard && entry.card.id === printCardId) {
              if (entry.quantity <= rem) {
                rem -= entry.quantity;
                continue;
              } else {
                updated.push({ ...entry, quantity: entry.quantity - rem });
                rem = 0;
                continue;
              }
            }
            updated.push(entry);
          }
          nextCards = updated;
        }
      }

      // 2. Apply selected additions per exact owned printing from collection!
      for (const add of addItems) {
        if (add.maxAddable <= 0) continue;
        const printAddMap = selectedAddByPrint[add.key] || {};
        for (const [printCardId, qtyToAdd] of Object.entries(printAddMap)) {
          if (!qtyToAdd || qtyToAdd <= 0) continue;
          const ownedOpt = add.ownedPrintings.find((p) => p.entry.card.id === printCardId);
          if (!ownedOpt || ownedOpt.availQty <= 0) continue; // strict collection safeguard
          const safeQty = Math.min(qtyToAdd, ownedOpt.availQty);
          const ownedCard: CardData = { ...ownedOpt.entry.card };
          const preferFoil = ownedOpt.entry.quantity === 0 && ownedOpt.entry.foilQuantity > 0;

          const existingIdx = nextCards.findIndex(
            (e) => !e.isMaybeboard && e.card.id === ownedCard.id
          );
          if (existingIdx !== -1) {
            nextCards[existingIdx] = {
              ...nextCards[existingIdx],
              quantity: nextCards[existingIdx].quantity + safeQty,
            };
          } else {
            nextCards.push({
              card: ownedCard,
              quantity: safeQty,
              isFoil: preferFoil,
              category: add.whatIfEntry.category || getPrimaryCardType(ownedCard.typeLine),
              isCommander: false,
              isMaybeboard: false,
            });
          }
        }
      }

      await onApplyToPhysical(targetDeck, nextCards, {
        addedCount: totalTakingIn,
        removedCount: totalTakingOut,
        openPhysical: openPhysicalAfter,
      });
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="wood-bar px-4 py-3 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <GitBranch className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h3 className="font-arena text-sm sm:text-base font-bold text-[#f6e6bb] truncate">
                APPLY WHAT-IF EDITS TO PHYSICAL DECK
              </h3>
              <p className="text-[11px] text-[#d9c496] truncate">
                Choose exactly which cards to take in (owned in your collection only) and take out of
                your physical deck.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#f0e4c6] hover:text-white p-1 rounded cursor-pointer shrink-0"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Target Deck Bar */}
        <div className="px-4 py-2.5 bg-[#e6d5ad] border-b border-[#a9874f] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#2a1606]">
            <span className="font-arena font-bold uppercase text-[#5a4325]">From What-If:</span>
            <span className="px-2 py-0.5 rounded-[2px] bg-[#dce8f5] border border-[#2b5276] font-bold text-[#1d3c5c]">
              {whatIfDeck.name}
            </span>
            <ArrowRight className="w-4 h-4 text-[#6e5018]" />
            <label
              htmlFor="apply-whatif-target"
              className="font-arena font-bold uppercase text-[#5a4325]"
            >
              Target Physical Deck:
            </label>
            <select
              id="apply-whatif-target"
              value={targetDeckId}
              onChange={(e) => setTargetDeckId(e.target.value)}
              className="parch-input px-2.5 py-1 text-xs font-bold cursor-pointer"
            >
              {physicalDecks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.id === whatIfDeck.derivedFromDeckId ? ' (Source)' : ''}
                </option>
              ))}
            </select>
          </div>

          {targetDeck && (
            <div className="text-[11px] font-mono-num text-[#4a2c0c]">
              Diff:{' '}
              <strong className="text-[#2f6e3a]">
                +{addItems.reduce((s, a) => s + a.diffQty, 0)}
              </strong>{' '}
              ({ownedAddItems.length} in collection) /{' '}
              <strong className="text-[#9e2a1e]">
                -{cutItems.reduce((s, c) => s + c.diffQty, 0)}
              </strong>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {!targetDeck ? (
            <div className="parch-inset p-8 text-center text-sm text-[#5a4325]">
              No Physical Commander Decks found. Create or promote a physical deck first.
            </div>
          ) : addItems.length === 0 && cutItems.length === 0 ? (
            <div className="parch-inset p-8 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-[#2f6e3a] mx-auto" />
              <div className="font-arena text-sm font-bold text-[#2a1606]">
                Already In Sync!
              </div>
              <p className="text-xs text-[#5a4325]">
                <strong>{whatIfDeck.name}</strong> and <strong>{targetDeck.name}</strong> currently
                have the exact same cards.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* LEFT COLUMN: TAKE IN (ADD TO PHYSICAL — COLLECTION ONLY) */}
              <div className="parch-inset p-3 flex flex-col gap-2.5 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-2">
                  <div>
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#1e4d26]">
                      TAKE IN — ADD TO PHYSICAL ({totalTakingIn} selected)
                    </div>
                    <div className="text-[11px] text-[#5a4325]">
                      Only cards found in your Collection can be selected.
                    </div>
                  </div>
                  {ownedAddItems.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={handleSelectAllOwnedAdds}
                        className="px-2 py-0.5 rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a] font-bold text-[#1e4d26] hover:brightness-95 cursor-pointer"
                      >
                        Select Owned ({ownedAddItems.length})
                      </button>
                      {totalTakingIn > 0 && (
                        <button
                          type="button"
                          onClick={handleClearAdds}
                          className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] font-semibold text-[#5a4325] hover:bg-[#e6d5ad] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {addItems.length === 0 ? (
                  <div className="text-xs italic text-[#5a4325] py-6 text-center">
                    No new cards added in this What-If deck.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                    {addItems.map((item) => {
                      const canSelect = item.maxAddable > 0;
                      const printMap = selectedAddByPrint[item.key] || {};
                      const chosenQty = sumValues(printMap);
                      const isChecked = chosenQty > 0;
                      const availPrintings = item.ownedPrintings.filter((p) => p.availQty > 0);
                      const showMultiPrintingPicker =
                        canSelect && (item.isMultiCopy || item.maxAddable > 1) && availPrintings.length > 1;
                      const preferredId = preferredSinglePrint[item.key] || availPrintings[0]?.entry.card.id;
                      const activeCard =
                        availPrintings.find((p) => p.entry.card.id === preferredId)?.entry.card ||
                        item.ownedPrintings[0]?.entry.card ||
                        item.whatIfEntry.card;

                      return (
                        <div
                          key={item.key}
                          className={`rounded-[3px] border p-2 space-y-2 transition-all ${
                            !canSelect
                              ? 'bg-[#efe4c8]/55 border-[#c4a872]/60 opacity-65'
                              : isChecked
                                ? 'bg-[#dcecd8]/85 border-[#2f6e3a] ring-1 ring-[#2f6e3a]/40'
                                : 'bg-[#fbf3dc] border-[#a9874f] hover:border-[#6e5018]'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            {/* Checkbox or Lock */}
                            <button
                              type="button"
                              disabled={!canSelect}
                              onClick={() => toggleAddItem(item)}
                              className={`mt-1 w-5 h-5 rounded-[3px] border flex items-center justify-center shrink-0 ${
                                !canSelect
                                  ? 'bg-[#e6d5ad] border-[#a9874f] text-[#7c623d] cursor-not-allowed'
                                  : isChecked
                                    ? 'bg-[#2f6e3a] border-[#1e4d26] text-white cursor-pointer'
                                    : 'bg-[#fbf3dc] border-[#8a682a] hover:bg-[#e6d5ad] cursor-pointer'
                              }`}
                              title={
                                canSelect
                                  ? `Toggle adding ${item.name}`
                                  : 'Not available in your Collection'
                              }
                            >
                              {!canSelect ? (
                                <Lock className="w-3 h-3" />
                              ) : isChecked ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : null}
                            </button>

                            {/* Thumbnail */}
                            <div className="w-10 aspect-[488/680] rounded-[3px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shrink-0">
                              {activeCard.imageSmall || activeCard.imageNormal ? (
                                <img
                                  src={activeCard.imageSmall || activeCard.imageNormal}
                                  alt={item.name}
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                              ) : null}
                            </div>

                            {/* Card Info + Printing / Qty */}
                            <div className="flex-1 min-w-0 space-y-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span
                                  onClick={() => canSelect && toggleAddItem(item)}
                                  className={`font-arena text-xs font-bold truncate ${
                                    canSelect
                                      ? 'text-[#2a1606] cursor-pointer'
                                      : 'text-[#5a4325]'
                                  }`}
                                  title={item.name}
                                >
                                  +{item.diffQty} {item.name}
                                </span>
                                <ManaCost cost={activeCard.manaCost} size="xs" />
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                {canSelect ? (
                                  <span className="px-1.5 py-0.5 rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a]/60 font-semibold text-[#1e4d26]">
                                    In Collection: {item.ownedTotal}
                                    {availPrintings.length > 1
                                      ? ` (${availPrintings.length} printings)`
                                      : ''}
                                    {item.maxAddable < item.diffQty
                                      ? ` • up to +${item.maxAddable}`
                                      : ''}
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e]/50 font-semibold text-[#7a1d14]">
                                    {item.ownedTotal === 0
                                      ? 'Not in Collection'
                                      : item.usedInOtherPhysical > 0
                                        ? `All ${item.ownedTotal} owned in physical decks`
                                        : `All ${item.ownedTotal} owned already in this deck`}
                                  </span>
                                )}

                                {canSelect && item.usedInOtherPhysical > 0 && (
                                  <span className="text-[#8a5a10] font-semibold">
                                    • {item.usedInOtherPhysical} in other deck
                                    {item.usedInOtherPhysical === 1 ? '' : 's'}
                                  </span>
                                )}
                              </div>

                              {/* Single-printing or 1-of selector row */}
                              {canSelect && !showMultiPrintingPicker && (
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                  {availPrintings.length > 1 ? (
                                    <select
                                      value={preferredId || ''}
                                      onChange={(e) =>
                                        handleSelectSinglePrinting(item, e.target.value)
                                      }
                                      className="parch-input text-[10px] px-1.5 py-0.5 font-mono-num max-w-[185px] cursor-pointer"
                                      title="Choose which owned printing from your collection to put in the deck"
                                    >
                                      {availPrintings.map((p) => (
                                        <option key={p.entry.card.id} value={p.entry.card.id}>
                                          {p.entry.card.setCode} #{p.entry.card.collectorNumber} (
                                          {p.availQty} avail)
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className="text-[10px] font-mono-num text-[#5a4325]">
                                      {activeCard.setCode} #{activeCard.collectorNumber}
                                    </span>
                                  )}

                                  {item.maxAddable > 1 && availPrintings[0] && (
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setAddPrintQty(
                                            item,
                                            availPrintings[0].entry.card.id,
                                            chosenQty - 1
                                          )
                                        }
                                        disabled={chosenQty <= 0}
                                        className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                      >
                                        <Minus className="w-3 h-3" />
                                      </button>
                                      <span className="w-7 text-center font-mono-num text-xs font-bold text-[#2a1c0d]">
                                        {chosenQty}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setAddPrintQty(
                                            item,
                                            availPrintings[0].entry.card.id,
                                            chosenQty + 1
                                          )
                                        }
                                        disabled={chosenQty >= item.maxAddable}
                                        className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                      >
                                        <Plus className="w-3 h-3" />
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Multi-Printing Allocator (for Basic Lands / multi-copy cards with different owned printings) */}
                          {showMultiPrintingPicker && (
                            <div className="pl-7 pt-1.5 border-t border-[#a9874f]/40 space-y-1">
                              <div className="flex items-center justify-between text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                                <span>Choose printings from your collection:</span>
                                <span className="font-mono-num text-[#1e4d26]">
                                  {chosenQty} / {item.maxAddable} selected
                                </span>
                              </div>
                              <div className="space-y-1">
                                {availPrintings.map((p) => {
                                  const pId = p.entry.card.id;
                                  const pQty = printMap[pId] || 0;
                                  const remainingAllowed = Math.min(
                                    p.availQty - pQty,
                                    item.maxAddable - chosenQty
                                  );
                                  return (
                                    <div
                                      key={pId}
                                      className={`flex items-center justify-between gap-2 rounded-[2px] border px-2 py-1 text-[11px] ${
                                        pQty > 0
                                          ? 'bg-[#fbf3dc] border-[#2f6e3a]/70'
                                          : 'bg-[#f4e8ca]/75 border-[#a9874f]/60'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <div className="w-6 aspect-[488/680] rounded-[2px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shrink-0">
                                          {(p.entry.card.imageSmall || p.entry.card.imageNormal) && (
                                            <img
                                              src={p.entry.card.imageSmall || p.entry.card.imageNormal}
                                              alt={`${p.entry.card.name} ${p.entry.card.setCode}`}
                                              loading="lazy"
                                              className="w-full h-full object-cover"
                                            />
                                          )}
                                        </div>
                                        <div className="min-w-0">
                                          <div className="font-mono-num font-bold text-[#2a1606] truncate">
                                            {p.entry.card.setCode} #{p.entry.card.collectorNumber}
                                          </div>
                                          <div className="text-[10px] text-[#5a4325] truncate">
                                            {p.availQty} free ({p.ownedQty} owned
                                            {p.alreadyInTarget > 0
                                              ? `, ${p.alreadyInTarget} here`
                                              : ''}
                                            {p.usedInOtherDecks > 0
                                              ? `, ${p.usedInOtherDecks} in other decks`
                                              : ''}
                                            )
                                          </div>
                                        </div>
                                      </div>

                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => setAddPrintQty(item, pId, pQty - 1)}
                                          disabled={pQty <= 0}
                                          className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                        >
                                          <Minus className="w-3 h-3" />
                                        </button>
                                        <span className="w-6 text-center font-mono-num text-xs font-bold text-[#2a1c0d]">
                                          {pQty}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setAddPrintQty(item, pId, pQty + 1)}
                                          disabled={remainingAllowed <= 0}
                                          className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                        >
                                          <Plus className="w-3 h-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {lockedAddItems.length > 0 && ownedAddItems.length === 0 && (
                      <div className="text-[11px] italic text-[#7a1d14] text-center pt-1">
                        None of the added What-If cards are in your Collection yet.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* RIGHT COLUMN: TAKE OUT (CUT FROM PHYSICAL) */}
              <div className="parch-inset p-3 flex flex-col gap-2.5 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-2">
                  <div>
                    <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#7a1d14]">
                      TAKE OUT — CUT FROM PHYSICAL ({totalTakingOut} selected)
                    </div>
                    <div className="text-[11px] text-[#5a4325]">
                      Choose which removed cards to officially take out of {targetDeck.name}.
                    </div>
                  </div>
                  {cutItems.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={handleSelectAllCuts}
                        className="px-2 py-0.5 rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e] font-bold text-[#7a1d14] hover:brightness-95 cursor-pointer"
                      >
                        Select All ({cutItems.length})
                      </button>
                      {totalTakingOut > 0 && (
                        <button
                          type="button"
                          onClick={handleClearCuts}
                          className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] font-semibold text-[#5a4325] hover:bg-[#e6d5ad] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {cutItems.length === 0 ? (
                  <div className="text-xs italic text-[#5a4325] py-6 text-center">
                    No cards cut from the physical deck in this What-If copy.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                    {cutItems.map((item) => {
                      const printMap = selectedCutByPrint[item.key] || {};
                      const chosenQty = sumValues(printMap);
                      const isChecked = chosenQty > 0;
                      const c = item.physicalEntry.card;
                      const showMultiCutPicker = item.physicalPrintings.length > 1;

                      return (
                        <div
                          key={item.key}
                          className={`rounded-[3px] border p-2 space-y-2 transition-all ${
                            isChecked
                              ? 'bg-[#f8d7d0]/85 border-[#9e2a1e] ring-1 ring-[#9e2a1e]/40'
                              : 'bg-[#fbf3dc] border-[#a9874f] hover:border-[#6e5018]'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => toggleCutItem(item)}
                              className={`mt-1 w-5 h-5 rounded-[3px] border flex items-center justify-center shrink-0 cursor-pointer ${
                                isChecked
                                  ? 'bg-[#9e2a1e] border-[#7a1d14] text-white'
                                  : 'bg-[#fbf3dc] border-[#8a682a] hover:bg-[#e6d5ad]'
                              }`}
                              title={`Toggle removing ${item.name}`}
                            >
                              {isChecked ? <Check className="w-3.5 h-3.5" /> : null}
                            </button>

                            <div className="w-10 aspect-[488/680] rounded-[3px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shrink-0">
                              {c.imageSmall || c.imageNormal ? (
                                <img
                                  src={c.imageSmall || c.imageNormal}
                                  alt={item.name}
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                              ) : null}
                            </div>

                            <div className="flex-1 min-w-0 space-y-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span
                                  onClick={() => toggleCutItem(item)}
                                  className={`font-arena text-xs font-bold truncate cursor-pointer ${
                                    isChecked ? 'text-[#7a1d14] line-through' : 'text-[#2a1606]'
                                  }`}
                                  title={item.name}
                                >
                                  -{item.diffQty} {item.name}
                                </span>
                                <ManaCost cost={c.manaCost} size="xs" />
                              </div>

                              <div className="flex items-center justify-between gap-2 text-[10px] text-[#5a4325]">
                                <span className="font-mono-num">
                                  {showMultiCutPicker
                                    ? `${item.physicalPrintings.length} printings in deck`
                                    : `${c.setCode} #${c.collectorNumber}`} •{' '}
                                  {getPrimaryCardType(c.typeLine)}
                                </span>

                                {!showMultiCutPicker && item.diffQty > 1 && item.physicalPrintings[0] && (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCutPrintQty(
                                          item,
                                          item.physicalPrintings[0].entry.card.id,
                                          chosenQty - 1
                                        )
                                      }
                                      disabled={chosenQty <= 0}
                                      className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <span className="w-7 text-center font-mono-num text-xs font-bold text-[#2a1c0d]">
                                      {chosenQty}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCutPrintQty(
                                          item,
                                          item.physicalPrintings[0].entry.card.id,
                                          chosenQty + 1
                                        )
                                      }
                                      disabled={chosenQty >= item.diffQty}
                                      className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Multi-Printing Cut Allocator */}
                          {showMultiCutPicker && (
                            <div className="pl-7 pt-1.5 border-t border-[#a9874f]/40 space-y-1">
                              <div className="flex items-center justify-between text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                                <span>Choose printings to take out:</span>
                                <span className="font-mono-num text-[#7a1d14]">
                                  {chosenQty} / {item.diffQty} selected
                                </span>
                              </div>
                              <div className="space-y-1">
                                {item.physicalPrintings.map((p) => {
                                  const pId = p.entry.card.id;
                                  const pQty = printMap[pId] || 0;
                                  const remainingAllowed = Math.min(
                                    p.inTargetQty - pQty,
                                    item.diffQty - chosenQty
                                  );
                                  return (
                                    <div
                                      key={pId}
                                      className={`flex items-center justify-between gap-2 rounded-[2px] border px-2 py-1 text-[11px] ${
                                        pQty > 0
                                          ? 'bg-[#fbf3dc] border-[#9e2a1e]/70'
                                          : 'bg-[#f4e8ca]/75 border-[#a9874f]/60'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <div className="w-6 aspect-[488/680] rounded-[2px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shrink-0">
                                          {(p.entry.card.imageSmall || p.entry.card.imageNormal) && (
                                            <img
                                              src={p.entry.card.imageSmall || p.entry.card.imageNormal}
                                              alt={`${p.entry.card.name} ${p.entry.card.setCode}`}
                                              loading="lazy"
                                              className="w-full h-full object-cover"
                                            />
                                          )}
                                        </div>
                                        <div className="min-w-0">
                                          <div className="font-mono-num font-bold text-[#2a1606] truncate">
                                            {p.entry.card.setCode} #{p.entry.card.collectorNumber}
                                          </div>
                                          <div className="text-[10px] text-[#5a4325]">
                                            {p.inTargetQty} in physical deck
                                          </div>
                                        </div>
                                      </div>

                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => setCutPrintQty(item, pId, pQty - 1)}
                                          disabled={pQty <= 0}
                                          className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                        >
                                          <Minus className="w-3 h-3" />
                                        </button>
                                        <span className="w-6 text-center font-mono-num text-xs font-bold text-[#2a1c0d]">
                                          {pQty}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setCutPrintQty(item, pId, pQty + 1)}
                                          disabled={remainingAllowed <= 0}
                                          className="w-5 h-5 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center cursor-pointer"
                                        >
                                          <Plus className="w-3 h-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#e6d5ad] border-t border-[#a9874f] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="font-mono-num font-bold text-[#1e4d26]">+{totalTakingIn} In</span>
            <span className="font-mono-num font-bold text-[#7a1d14]">-{totalTakingOut} Out</span>
            {targetDeck && (
              <span
                className={`inline-flex items-center gap-1 font-mono-num font-bold ${
                  projectedTotal === 100 ? 'text-[#1e4d26]' : 'text-[#8a5a10]'
                }`}
              >
                {projectedTotal !== 100 && <AlertTriangle className="w-3.5 h-3.5" />}
                Physical Deck: {targetTotalCards} → {projectedTotal} / 100
              </span>
            )}
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#4a2c0c] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={openPhysicalAfter}
                onChange={(e) => setOpenPhysicalAfter(e.target.checked)}
                className="accent-[#6e5018] cursor-pointer"
              />
              Open Physical Deck after applying
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-[3px] border border-[#8a682a] bg-[#fbf3dc] hover:bg-[#f0e4c6] font-arena text-xs font-bold text-[#2a1c0d] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!targetDeck || applying || (totalTakingIn === 0 && totalTakingOut === 0)}
              onClick={() => void handleApply()}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {applying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              Apply Selected Changes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

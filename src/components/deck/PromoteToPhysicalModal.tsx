import React, { useMemo, useState } from 'react';
import {
  X,
  Swords,
  CheckCircle2,
  AlertTriangle,
  Crown,
  Heart,
  Layers,
  Loader2,
  Lock,
} from 'lucide-react';
import type { CollectionEntry, CommanderDeck } from '../../types';
import {
  planPromoteToPhysicalDeck,
  type PromoteToPhysicalPlan,
} from '../../utils/mtg';

interface PromoteToPhysicalModalProps {
  open: boolean;
  deck: CommanderDeck;
  collection: Record<string, CollectionEntry>;
  allDecks: CommanderDeck[];
  onClose: () => void;
  onConfirmPromote: (
    plan: PromoteToPhysicalPlan,
    options: { addNotOwnedToWantList: boolean }
  ) => Promise<void>;
}

export const PromoteToPhysicalModal: React.FC<PromoteToPhysicalModalProps> = ({
  open,
  deck,
  collection,
  allDecks,
  onClose,
  onConfirmPromote,
}) => {
  const plan = useMemo(
    () => (open ? planPromoteToPhysicalDeck(deck, collection, allDecks) : null),
    [open, deck, collection, allDecks]
  );

  const [addToWantList, setAddToWantList] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  if (!open || !plan) return null;

  const notOwnedTotal = plan.notOwnedItems.reduce((s, x) => s + x.quantity, 0);
  const inOtherDeckTotal = plan.inOtherDeckItems.reduce((s, x) => s + x.quantity, 0);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onConfirmPromote(plan, {
        addNotOwnedToWantList: addToWantList && plan.notOwnedItems.length > 0,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="arena-panel-gold w-full max-w-2xl max-h-[90vh] flex flex-col rounded-[4px] overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Swords className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-base font-black text-[#f3dc8f] tracking-wider truncate">
                PROMOTE TO PHYSICAL DECK
              </h2>
              <div className="text-xs text-[#e0cba0] truncate">
                Sign out owned cards for <strong>{deck.name}</strong> &amp; park missing cards in Maybeboard
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Summary KPI Tiles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="parch-inset p-3 border border-[#2f6e3a]/60 bg-[#e5f3e2]">
              <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#1e4d26] flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#2f6e3a]" />
                Signing Out (Mainboard)
              </div>
              <div className="text-2xl font-mono-num font-black text-[#1e4d26] mt-0.5">
                {plan.signedOutCount}
              </div>
              <div className="text-[11px] text-[#2f6e3a]">
                {plan.swappedPrintingCount > 0
                  ? `${plan.swappedPrintingCount} auto-matched to owned art`
                  : 'Reserved from your Collection'}
              </div>
            </div>

            <div className="parch-inset p-3 border border-[#8a6518]/60 bg-[#fbf3dc]">
              <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-[#8a6518]" />
                Maybeboard (Not Owned)
              </div>
              <div className="text-2xl font-mono-num font-black text-[#8a5a10] mt-0.5">
                {notOwnedTotal}
              </div>
              <div className="text-[11px] text-[#5a4325]">
                Waiting until acquired
              </div>
            </div>

            <div className="parch-inset p-3 border border-[#9e2a1e]/50 bg-[#f8e7e2]">
              <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#7a1d14] flex items-center gap-1">
                <Lock className="w-3.5 h-3.5 text-[#9e2a1e]" />
                Maybeboard (In Other Decks)
              </div>
              <div className="text-2xl font-mono-num font-black text-[#7a1d14] mt-0.5">
                {inOtherDeckTotal}
              </div>
              <div className="text-[11px] text-[#6b2a22]">
                All owned copies signed out
              </div>
            </div>
          </div>

          <div className="rounded-[3px] bg-[#e3edf7] border border-[#2b5276]/60 px-3.5 py-2.5 text-xs text-[#1d3c5c] leading-relaxed">
            <strong>How sign-out works:</strong> All <strong>{plan.signedOutCount}</strong> owned card(s) staying
            in the Mainboard will immediately count as used in this Physical Deck so you won&apos;t accidentally
            pull them into another deck. Any cards moved to the <strong>Maybeboard</strong> stay tracked here — once
            you acquire or free them up, open this deck&apos;s Maybeboard and click{' '}
            <strong>&ldquo;Move Owned to Mainboard&rdquo;</strong>.
          </div>

          {/* Cards Moving to Maybeboard */}
          {plan.movedToMaybeboardCount > 0 ? (
            <div className="space-y-3">
              {plan.inOtherDeckItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#7a1d14] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Owned, But Signed Out in Other Physical Decks ({inOtherDeckTotal})
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded-[3px] border border-[#a9874f] bg-[#fbf3dc] divide-y divide-[#d4be8e]/60">
                    {plan.inOtherDeckItems.map((item) => (
                      <div
                        key={`other-${item.card.id}`}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {item.isCommander && (
                            <Crown className="w-3 h-3 text-[#8a6518] shrink-0" />
                          )}
                          <span className="font-mono-num font-bold text-[#4a2c0c]">
                            {item.quantity}×
                          </span>
                          <span className="font-semibold text-[#2a1606] truncate">
                            {item.card.name}
                          </span>
                        </div>
                        <span className="text-[11px] text-[#7a1d14] font-semibold shrink-0 truncate max-w-[200px]">
                          In: {item.otherDecks.join(', ') || 'Other Physical Deck'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {plan.notOwnedItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[#8a6518]" />
                    Not in Collection — Moving to Maybeboard ({notOwnedTotal})
                  </div>
                  <div className="max-h-44 overflow-y-auto rounded-[3px] border border-[#a9874f] bg-[#fbf3dc] divide-y divide-[#d4be8e]/60">
                    {plan.notOwnedItems.map((item) => (
                      <div
                        key={`missing-${item.card.id}`}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {item.isCommander && (
                            <Crown className="w-3 h-3 text-[#8a6518] shrink-0" />
                          )}
                          <span className="font-mono-num font-bold text-[#4a2c0c]">
                            {item.quantity}×
                          </span>
                          <span className="font-semibold text-[#2a1606] truncate">
                            {item.card.name}
                          </span>
                        </div>
                        <span className="text-[10px] font-arena uppercase font-bold px-1.5 py-0.5 rounded-[2px] bg-[#ead9b1] text-[#5a4325] shrink-0">
                          Maybeboard
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a]/70 px-3.5 py-3 text-xs text-[#1e4d26] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#2f6e3a] shrink-0" />
              <span>
                You already have free owned copies of every card in this deck! All{' '}
                <strong>{plan.signedOutCount}</strong> cards will stay in the Mainboard and be signed out.
              </span>
            </div>
          )}

          {plan.notOwnedItems.length > 0 && (
            <label className="flex items-center gap-2.5 parch-inset px-3 py-2.5 cursor-pointer select-none text-xs text-[#2a1c0d]">
              <input
                type="checkbox"
                checked={addToWantList}
                onChange={(e) => setAddToWantList(e.target.checked)}
                className="accent-[#9e2a1e] w-4 h-4"
              />
              <Heart className="w-4 h-4 text-[#9e2a1e] shrink-0" />
              <span>
                Also add the <strong>{notOwnedTotal} unowned card(s)</strong> to{' '}
                <strong>Cards I Want</strong> (assigned to <strong>{deck.name}</strong>)
              </span>
            </label>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#a9874f]/70 bg-[#ebd9ae] flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleConfirm}
            className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Promoting...
              </>
            ) : (
              <>
                <Swords className="w-4 h-4" />
                Promote &amp; Sign Out ({plan.signedOutCount} Owned)
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

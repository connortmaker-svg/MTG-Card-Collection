import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Gift, Loader2, ShieldAlert, X } from 'lucide-react';
import type { CommanderDeck } from '../../types';
import { formatUsd } from '../../utils/mtg';
import { formatGiveawayDecklistText } from '../../utils/preconDeconstruct';

interface GiveAwayDeckModalProps {
  open: boolean;
  deck: CommanderDeck | null;
  estimatedValue: number;
  onClose: () => void;
  onConfirmGiveAway: (deck: CommanderDeck) => Promise<void>;
}

export const GiveAwayDeckModal: React.FC<GiveAwayDeckModalProps> = ({
  open,
  deck,
  estimatedValue,
  onClose,
  onConfirmGiveAway,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep(1);
      setBusy(false);
      setCopied(false);
      setError(null);
    }
  }, [open, deck?.id]);

  const activeCardsCount = useMemo(() => {
    if (!deck) return 0;
    return deck.cards
      .filter((c) => !c.isMaybeboard)
      .reduce((sum, c) => sum + (c.quantity || 0), 0);
  }, [deck]);

  if (!open || !deck) return null;

  const handleCopyDecklist = async () => {
    try {
      await navigator.clipboard.writeText(formatGiveawayDecklistText(deck.name, deck.cards));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setError('Could not access clipboard.');
    }
  };

  const handleFinalConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirmGiveAway(deck);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to give away deck.');
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="arena-panel-gold w-full max-w-lg overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-b from-[#5b2116] to-[#3a120b] px-5 py-3.5 border-b border-[#8a3a26] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Gift className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-base font-black text-[#f3dc8f] tracking-wider truncate">
                {step === 1 ? 'GIVE AWAY DECK? (CONFIRM 1 OF 2)' : 'ARE YOU REALLY SURE? (CONFIRM 2 OF 2)'}
              </h2>
              <div className="text-[11px] text-[#f2ccb8] truncate">{deck.name}</div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1 text-[#f0e4c6] hover:text-white cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {step === 1 ? (
            <>
              <div className="rounded-[3px] bg-[#fdf1d4] border border-[#a9874f] p-3.5 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-[#9e2a1e] shrink-0 mt-0.5" />
                <div className="text-sm text-[#2a1606] space-y-1.5">
                  <p className="font-semibold">
                    Giving away <strong>{deck.name}</strong> will do two things:
                  </p>
                  <ul className="list-disc pl-4 text-xs text-[#4a2c0c] space-y-1">
                    <li>
                      <strong>Delete this Physical Deck</strong> from your Commander Decks.
                    </li>
                    <li>
                      <strong>Remove all {activeCardsCount} cards</strong> in this deck from your Collection counts.
                    </li>
                  </ul>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="parch-inset p-3">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    Cards to Deduct
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#9e2a1e] mt-0.5">
                    {activeCardsCount}
                  </div>
                </div>
                <div className="parch-inset p-3">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    Est. Market Value
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                    {formatUsd(estimatedValue)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopyDecklist}
                  className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#9fe0a8]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Decklist Copied!' : 'Copy List for Recipient'}
                </button>
                <span className="text-[11px] text-[#5a4325]">
                  Optional: save the list before giving it away
                </span>
              </div>
            </>
          ) : (
            <div className="rounded-[3px] bg-[#f8d7d0] border-2 border-[#9e2a1e] p-4 space-y-3">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-6 h-6 text-[#9e2a1e] shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 className="font-arena text-sm font-black text-[#7a1b12] uppercase tracking-wider">
                    Final Confirmation Required
                  </h3>
                  <p className="text-sm text-[#3d140e] leading-snug">
                    Are you completely sure you want to give away <strong>{deck.name}</strong>?
                  </p>
                  <p className="text-xs text-[#611c14] leading-relaxed">
                    This permanently deletes the deck and subtracts <strong>{activeCardsCount} cards</strong>{' '}
                    ({formatUsd(estimatedValue)}) from your Collection. You cannot undo this action unless you
                    restore a saved Vault backup.
                  </p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e] px-3 py-2 text-xs font-semibold text-[#7a1b12]">
              {error}
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#a9874f]/60">
            {step === 1 ? (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-2 rounded-[2px] bg-[#9e2a1e] hover:bg-[#b53325] text-white border border-[#5e150e] font-arena text-xs font-bold tracking-wider cursor-pointer"
                >
                  Yes, Continue →
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setStep(1)}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer disabled:opacity-40"
                >
                  ← Go Back
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleFinalConfirm}
                  className="px-4 py-2 rounded-[2px] bg-[#8f1d14] hover:bg-[#a82419] text-white border border-[#4a0e09] font-arena text-xs font-bold tracking-wider flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      GIVING AWAY...
                    </>
                  ) : (
                    <>
                      <Gift className="w-3.5 h-3.5" />
                      I&apos;M SURE — GIVE AWAY DECK
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

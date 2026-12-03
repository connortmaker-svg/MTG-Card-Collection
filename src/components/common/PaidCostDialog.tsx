import React, { useEffect, useState } from 'react';
import { X, DollarSign, Check } from 'lucide-react';
import type { CardData } from '../../types';
import { formatUsd } from '../../utils/mtg';

interface PaidCostDialogProps {
  card: CardData;
  isFoil: boolean;
  quantity?: number;
  confirmLabel?: string;
  onConfirm: (paidPerCopy: number) => void;
  onCancel: () => void;
}

export const PaidCostDialog: React.FC<PaidCostDialogProps> = ({
  card,
  isFoil,
  quantity = 1,
  confirmLabel = 'ADD TO COLLECTION',
  onConfirm,
  onCancel,
}) => {
  const marketUnit = isFoil
    ? card.priceUsdFoil ?? card.priceUsd ?? null
    : card.priceUsd ?? card.priceUsdFoil ?? null;

  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submitValue = (raw: string) => {
    const cleaned = raw.replace(/[$,\s]/g, '').trim();
    if (!cleaned) {
      setError('Enter what you paid per copy (or click $0 Pull / Use Market).');
      return;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError('Enter a valid non-negative dollar amount.');
      return;
    }
    onConfirm(Math.round(parsed * 100) / 100);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        className="arena-panel-gold w-full max-w-md rounded-[3px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 wood-bar flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-arena text-sm font-bold text-[#f3dc8f] tracking-wider">
            <DollarSign className="w-4 h-4" />
            WHAT DID YOU PAY?
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <div className="flex items-center gap-3 parch-inset p-2.5">
            {card.imageSmall || card.imageNormal ? (
              <img
                src={card.imageSmall || card.imageNormal}
                alt={card.name}
                className="w-11 h-15 rounded object-cover border border-[#5c4318] shrink-0"
              />
            ) : null}
            <div className="min-w-0">
              <div className="font-semibold text-sm text-[#2a1606] truncate">
                {quantity > 1 ? `${quantity}× ` : ''}
                {card.name}
              </div>
              <div className="text-xs font-mono-num text-[#5a4325]">
                {card.setCode} #{card.collectorNumber} {isFoil ? '• ★ Foil' : '• Non-Foil'}
              </div>
              <div className="text-xs font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                Market: {formatUsd(marketUnit)} / copy
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-[11px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
              PRICE PAID PER COPY (USD) *
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono-num font-bold text-[#5a4325]">
                $
              </span>
              <input
                type="number"
                min="0"
                step="0.01"
                autoFocus
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitValue(input);
                }}
                placeholder="0.00"
                className="parch-input w-full pl-7 pr-3 py-2 text-sm font-mono-num font-bold"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => submitValue('0')}
                className="arena-btn-secondary px-2.5 py-1 text-[11px] cursor-pointer"
              >
                $0.00 (Pulled / Gift)
              </button>
              {marketUnit !== null && (
                <button
                  type="button"
                  onClick={() => submitValue(String(marketUnit))}
                  className="arena-btn-cyan px-2.5 py-1 text-[11px] cursor-pointer"
                >
                  Use Market ({formatUsd(marketUnit)})
                </button>
              )}
            </div>

            {error && <div className="text-xs font-semibold text-[#9e2a1e]">{error}</div>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="arena-btn-secondary px-3.5 py-1.5 text-xs cursor-pointer"
            >
              CANCEL
            </button>
            <button
              type="button"
              onClick={() => submitValue(input)}
              className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

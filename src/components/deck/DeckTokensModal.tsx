import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  Loader2,
  Plus,
  Minus,
  Check,
  RefreshCw,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { api } from '../../api';
import type { CardData, CommanderDeck, DeckTokenEntry, DiscoveredDeckToken } from '../../types';

interface DeckTokensModalProps {
  open: boolean;
  deck: CommanderDeck;
  onClose: () => void;
  onSaveTokens: (tokens: DeckTokenEntry[]) => Promise<void>;
  onInspectCard?: (card: CardData) => void;
}

function tokenKey(card: CardData): string {
  return card.oracleId && card.oracleId !== card.id
    ? card.oracleId
    : `${card.name}|${card.typeLine}|${card.power || ''}/${card.toughness || ''}|${(card.colors || []).join('')}`;
}

export const DeckTokensModal: React.FC<DeckTokensModalProps> = ({
  open,
  deck,
  onClose,
  onSaveTokens,
  onInspectCard,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredDeckToken[]>([]);
  const [scannedCount, setScannedCount] = useState(0);
  const [bulkQty, setBulkQty] = useState<number>(1);
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  // Merge existing saved deck tokens with newly discovered ones so user never loses manually kept tokens
  const existingByKey = useMemo(() => {
    const map = new Map<string, DeckTokenEntry>();
    for (const t of deck.tokens || []) {
      map.set(tokenKey(t.card), t);
    }
    return map;
  }, [deck.tokens]);

  const runScan = async () => {
    setLoading(true);
    setError(null);
    try {
      const activeCards = deck.cards
        .filter((e) => !e.isMaybeboard)
        .map((e) => ({ id: e.card.id, name: e.card.name }));
      const res = await api.scanDeckTokens(activeCards);
      setDiscovered(res.tokens || []);
      setScannedCount(res.scannedCards || activeCards.length);

      // Initialize quantities from existing saved tokens (or 0 if new)
      const initial: Record<string, number> = {};
      for (const dt of res.tokens || []) {
        const k = tokenKey(dt.card);
        const existing = existingByKey.get(k);
        initial[k] = existing ? existing.quantity : 0;
      }
      setQuantities(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to scan deck for tokens');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void runScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, deck.id]);

  if (!open) return null;

  const setQtyFor = (key: string, next: number) => {
    const clamped = Math.max(0, Math.min(99, Math.floor(Number.isFinite(next) ? next : 0)));
    setQuantities((prev) => ({ ...prev, [key]: clamped }));
  };

  const handleSetAllToX = () => {
    const x = Math.max(1, Math.min(99, Math.floor(bulkQty || 1)));
    const next: Record<string, number> = {};
    for (const dt of discovered) {
      next[tokenKey(dt.card)] = x;
    }
    setQuantities(next);
  };

  const handleAddXToAll = () => {
    const x = Math.max(1, Math.min(99, Math.floor(bulkQty || 1)));
    setQuantities((prev) => {
      const next = { ...prev };
      for (const dt of discovered) {
        const k = tokenKey(dt.card);
        next[k] = Math.min(99, (next[k] || 0) + x);
      }
      return next;
    });
  };

  const handleClearAll = () => {
    const next: Record<string, number> = {};
    for (const dt of discovered) {
      next[tokenKey(dt.card)] = 0;
    }
    setQuantities(next);
  };

  const selectedTypesCount = discovered.filter((dt) => (quantities[tokenKey(dt.card)] || 0) > 0).length;
  const totalTokenCount = discovered.reduce((sum, dt) => sum + (quantities[tokenKey(dt.card)] || 0), 0);

  const handleSave = async () => {
    setSaving(true);
    try {
      const nextTokens: DeckTokenEntry[] = [];
      for (const dt of discovered) {
        const k = tokenKey(dt.card);
        const qty = quantities[k] || 0;
        if (qty > 0) {
          nextTokens.push({
            card: dt.card,
            quantity: qty,
            createdBy: dt.createdBy,
          });
        }
      }
      await onSaveTokens(nextTokens);
      onClose();
    } finally {
      setSaving(false);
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
            <Sparkles className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h3 className="font-arena text-sm sm:text-base font-bold text-[#f6e6bb] truncate">
                DECK TOKENS — {deck.name}
              </h3>
              <p className="text-[11px] text-[#d9c496] truncate">
                Scans your deck on Scryfall to find every token &amp; emblem your cards can create.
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

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="parch-inset p-10 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="w-8 h-8 text-[#8a6518] animate-spin" />
              <div className="font-arena text-sm font-bold text-[#2a1606]">
                Scanning your deck for token producers...
              </div>
              <p className="text-xs text-[#5a4325] max-w-md">
                Checking every card in <strong>{deck.name}</strong> against Scryfall to discover all
                creature tokens, artifact tokens, emblems, and helper cards this deck can generate.
              </p>
            </div>
          ) : error ? (
            <div className="rounded-[3px] border border-[#9e2a1e] bg-[#f8d7d0] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-[#7a1d14]">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void runScan()}
                className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Scan
              </button>
            </div>
          ) : discovered.length === 0 ? (
            <div className="parch-inset p-8 text-center space-y-2">
              <Sparkles className="w-7 h-7 text-[#8a6518]/60 mx-auto" />
              <div className="font-arena text-sm font-bold text-[#2a1606]">
                No Token Producers Found
              </div>
              <p className="text-xs text-[#5a4325] max-w-md mx-auto">
                Scanned {scannedCount} card{scannedCount === 1 ? '' : 's'} in <strong>{deck.name}</strong>{' '}
                and none of them create tokens or emblems.
              </p>
            </div>
          ) : (
            <>
              {/* Bulk "Add X Tokens" Toolbar */}
              <div className="parch-inset p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#2a1606]">
                    Found {discovered.length} Token Type{discovered.length === 1 ? '' : 's'}
                  </div>
                  <div className="text-[11px] text-[#5a4325]">
                    Scanned {scannedCount} cards • Tokens are stored separately and won&apos;t affect
                    your 100-card Commander count.
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 bg-[#fbf3dc] border border-[#a9874f] rounded-[3px] px-2 py-1">
                    <span className="font-arena text-[10px] font-bold uppercase text-[#4a2c0c]">
                      X =
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={bulkQty}
                      onChange={(e) =>
                        setBulkQty(Math.max(1, Math.min(99, parseInt(e.target.value, 10) || 1)))
                      }
                      className="w-12 bg-transparent text-center font-mono-num text-sm font-bold text-[#2a1c0d] focus:outline-none"
                    />
                    <div className="hidden sm:flex items-center gap-0.5 border-l border-[#a9874f]/50 pl-1.5">
                      {[1, 2, 3, 5, 10].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setBulkQty(preset)}
                          className={`px-1.5 py-0.5 rounded-[2px] text-[10px] font-mono-num font-bold cursor-pointer ${
                            bulkQty === preset
                              ? 'bg-[#c9a24a] text-[#2a1c0d]'
                              : 'text-[#5a4325] hover:bg-[#e6d5ad]'
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleSetAllToX}
                    className="arena-btn-primary px-3 py-1.5 text-xs cursor-pointer"
                    title={`Set every discovered token type to ${bulkQty}`}
                  >
                    Set All to {bulkQty}x
                  </button>

                  <button
                    type="button"
                    onClick={handleAddXToAll}
                    className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
                    title={`Add ${bulkQty} to every discovered token type`}
                  >
                    +{bulkQty} to All
                  </button>

                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="px-2.5 py-1.5 rounded-[3px] border border-[#a9874f] bg-[#fbf3dc] hover:bg-[#f0e4c6] text-xs font-semibold text-[#7a1d14] flex items-center gap-1 cursor-pointer"
                    title="Reset all token quantities to 0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                </div>
              </div>

              {/* Discovered Token Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {discovered.map((dt) => {
                  const k = tokenKey(dt.card);
                  const qty = quantities[k] || 0;
                  const pt =
                    dt.card.power !== undefined && dt.card.toughness !== undefined
                      ? `${dt.card.power}/${dt.card.toughness}`
                      : null;

                  return (
                    <div
                      key={k}
                      className={`rounded-[3px] border p-2.5 flex gap-3 transition-all ${
                        qty > 0
                          ? 'bg-[#fbf3dc] border-[#8a6518] shadow-sm ring-1 ring-[#c9a24a]/60'
                          : 'bg-[#f4e8ca]/75 border-[#a9874f]/80'
                      }`}
                    >
                      {/* Token Image */}
                      <button
                        type="button"
                        onClick={() => onInspectCard?.(dt.card)}
                        className="w-20 shrink-0 aspect-[488/680] rounded-[5px] overflow-hidden bg-[#1a1008] border border-[#5c4318] shadow-sm cursor-pointer hover:border-[#c9a24a] transition-colors self-start"
                        title={`Inspect ${dt.card.name}`}
                      >
                        {dt.card.imageNormal || dt.card.imageSmall ? (
                          <img
                            src={dt.card.imageNormal || dt.card.imageSmall}
                            alt={dt.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center p-1.5 text-center text-[10px] text-[#f0e4c6]">
                            {dt.card.name}
                          </div>
                        )}
                      </button>

                      {/* Token Details + Stepper */}
                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-start justify-between gap-1.5">
                            <div
                              className="font-arena text-sm font-bold text-[#2a1606] leading-tight truncate"
                              title={dt.card.name}
                            >
                              {dt.card.name}
                            </div>
                            {pt && (
                              <span className="px-1.5 py-0.5 rounded-[2px] bg-[#e6d5ad] border border-[#a9874f] font-mono-num text-[10px] font-bold text-[#2a1c0d] shrink-0">
                                {pt}
                              </span>
                            )}
                          </div>
                          <div
                            className="text-[11px] text-[#5a4325] truncate"
                            title={dt.card.typeLine}
                          >
                            {dt.card.typeLine}
                          </div>
                          <div className="text-[11px] text-[#4a3518] leading-snug">
                            <span className="font-arena text-[9px] font-bold uppercase tracking-wider text-[#6e5018]">
                              Made by:{' '}
                            </span>
                            <span className="line-clamp-2" title={dt.createdBy.join(', ')}>
                              {dt.createdBy.join(', ')}
                            </span>
                          </div>
                        </div>

                        {/* Quantity Control */}
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#a9874f]/40">
                          <span className="text-[10px] font-mono-num uppercase text-[#5a4325]">
                            {dt.card.setCode} #{dt.card.collectorNumber}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setQtyFor(k, qty - 1)}
                              disabled={qty <= 0}
                              className="w-6 h-6 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] disabled:opacity-40 flex items-center justify-center text-[#2a1c0d] cursor-pointer"
                              title="Decrease quantity"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={99}
                              value={qty}
                              onChange={(e) => setQtyFor(k, parseInt(e.target.value, 10) || 0)}
                              className="w-10 h-6 rounded-[2px] border border-[#a9874f] bg-[#fbf3dc] text-center font-mono-num text-xs font-bold text-[#2a1c0d] focus:outline-none focus:border-[#6b4c14]"
                            />
                            <button
                              type="button"
                              onClick={() => setQtyFor(k, qty + 1)}
                              className="w-6 h-6 rounded-[2px] border border-[#8a682a] bg-[#e6d5ad] hover:bg-[#d8c49a] flex items-center justify-center text-[#2a1c0d] cursor-pointer"
                              title="Increase quantity"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#e6d5ad] border-t border-[#a9874f] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-[#4a2c0c] font-semibold">
            {totalTokenCount > 0 ? (
              <>
                Adding <strong className="font-mono-num text-[#2a1606]">{totalTokenCount}</strong>{' '}
                token{totalTokenCount === 1 ? '' : 's'} ({selectedTypesCount} type
                {selectedTypesCount === 1 ? '' : 's'}) to this deck
              </>
            ) : (
              <span className="text-[#5a4325]">No tokens selected (saving will clear deck tokens)</span>
            )}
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
              disabled={loading || saving}
              onClick={() => void handleSave()}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Save Tokens to Deck
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

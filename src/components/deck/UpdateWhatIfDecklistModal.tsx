import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  FileText,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '../../api';
import type {
  ArchidektPreview,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../../types';
import { getDeckKind, getOwnershipSummary } from '../../utils/mtg';
import { normalizeCardNameKey } from '../../utils/synergyBuilder';

interface UpdateWhatIfDecklistModalProps {
  open: boolean;
  deck: CommanderDeck;
  collection: Record<string, CollectionEntry>;
  onClose: () => void;
  onApplyCards: (
    nextCards: DeckCardEntry[],
    summary: { addedTotal: number; removedTotal: number; changedCount: number; mode: 'replace' | 'merge' }
  ) => Promise<void>;
}

function serializeDeckToEditableText(deck: CommanderDeck): string {
  const active = deck.cards.filter((c) => !c.isMaybeboard);
  const commanders = active.filter((c) => c.isCommander);
  const main = active
    .filter((c) => !c.isCommander)
    .sort((a, b) => a.card.name.localeCompare(b.card.name));

  const formatLine = (e: DeckCardEntry) => {
    const setPart = e.card.setCode
      ? ` (${e.card.setCode.toUpperCase()})${e.card.collectorNumber ? ` ${e.card.collectorNumber}` : ''}`
      : '';
    const foilPart = e.isFoil ? ' *F*' : '';
    return `${e.quantity} ${e.card.name}${setPart}${foilPart}`;
  };

  const lines: string[] = [];
  if (commanders.length > 0) {
    lines.push('// Commander');
    for (const c of commanders) lines.push(formatLine(c));
    lines.push('');
  }
  if (main.length > 0) {
    lines.push('// Deck');
    for (const c of main) lines.push(formatLine(c));
  }
  return lines.join('\n');
}

function mergeDeckCardEntries(
  existing: DeckCardEntry[],
  incoming: DeckCardEntry[],
  mode: 'replace' | 'merge'
): DeckCardEntry[] {
  if (mode === 'replace') {
    // Preserve existing maybeboard entries if any; replace active cards with pasted list
    const existingMaybeboard = existing.filter((e) => e.isMaybeboard);
    return [...incoming, ...existingMaybeboard];
  }

  // Merge mode: keep existing cards, add/increment pasted cards
  const next = existing.map((e) => ({ ...e }));
  for (const inc of incoming) {
    if (inc.isMaybeboard) continue;
    const incKey = normalizeCardNameKey(inc.card.name);
    const idx = next.findIndex(
      (e) => !e.isMaybeboard && normalizeCardNameKey(e.card.name) === incKey
    );
    if (idx !== -1) {
      next[idx] = {
        ...next[idx],
        card: inc.card,
        quantity: Math.max(next[idx].quantity, inc.quantity),
        isCommander: next[idx].isCommander || inc.isCommander,
      };
    } else {
      next.push(inc);
    }
  }
  return next;
}

export const UpdateWhatIfDecklistModal: React.FC<UpdateWhatIfDecklistModalProps> = ({
  open,
  deck,
  collection,
  onClose,
  onApplyCards,
}) => {
  const deckKind = getDeckKind(deck);
  const deckKindLabel =
    deckKind === 'friend'
      ? "Friend's"
      : deckKind === 'whatif'
        ? 'What-If'
        : 'Sandbox';
  const [decklistText, setDecklistText] = useState('');
  const [mode, setMode] = useState<'replace' | 'merge'>('replace');
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArchidektPreview | null>(null);

  useEffect(() => {
    if (open) {
      setDecklistText('');
      setMode('replace');
      setParsing(false);
      setApplying(false);
      setError(null);
      setPreview(null);
    }
  }, [open, deck.id]);

  // Preserve current commander flag if user pasted a plain list without a "Commander" header
  const preparedIncomingCards = useMemo(() => {
    if (!preview) return [];
    const hasCommander = preview.cards.some((c) => !c.isMaybeboard && c.isCommander);
    if (hasCommander) return preview.cards;

    const currentCommanderKeys = new Set(
      deck.cards
        .filter((c) => !c.isMaybeboard && c.isCommander)
        .map((c) => normalizeCardNameKey(c.card.name))
    );
    if (currentCommanderKeys.size === 0) return preview.cards;

    return preview.cards.map((c) =>
      !c.isMaybeboard && currentCommanderKeys.has(normalizeCardNameKey(c.card.name))
        ? { ...c, isCommander: true, category: 'Commander' }
        : c
    );
  }, [preview, deck.cards]);

  const resultingCards = useMemo(() => {
    if (!preview) return [];
    return mergeDeckCardEntries(deck.cards, preparedIncomingCards, mode);
  }, [preview, deck.cards, preparedIncomingCards, mode]);

  const diff = useMemo(() => {
    if (!preview) return null;
    const prevMap = new Map<string, { entry: DeckCardEntry; qty: number }>();
    for (const e of deck.cards) {
      if (e.isMaybeboard) continue;
      const key = normalizeCardNameKey(e.card.name);
      const prev = prevMap.get(key);
      if (prev) prev.qty += e.quantity;
      else prevMap.set(key, { entry: e, qty: e.quantity });
    }

    const nextMap = new Map<string, { entry: DeckCardEntry; qty: number }>();
    for (const e of resultingCards) {
      if (e.isMaybeboard) continue;
      const key = normalizeCardNameKey(e.card.name);
      const prev = nextMap.get(key);
      if (prev) prev.qty += e.quantity;
      else nextMap.set(key, { entry: e, qty: e.quantity });
    }

    const added: { entry: DeckCardEntry; delta: number }[] = [];
    const removed: { entry: DeckCardEntry; delta: number }[] = [];
    const changed: { entry: DeckCardEntry; fromQty: number; toQty: number }[] = [];

    for (const [key, nextItem] of nextMap.entries()) {
      const prevItem = prevMap.get(key);
      if (!prevItem) {
        added.push({ entry: nextItem.entry, delta: nextItem.qty });
      } else if (nextItem.qty !== prevItem.qty) {
        changed.push({ entry: nextItem.entry, fromQty: prevItem.qty, toQty: nextItem.qty });
      }
    }
    for (const [key, prevItem] of prevMap.entries()) {
      if (!nextMap.has(key)) {
        removed.push({ entry: prevItem.entry, delta: prevItem.qty });
      }
    }

    added.sort((a, b) => a.entry.card.name.localeCompare(b.entry.card.name));
    removed.sort((a, b) => a.entry.card.name.localeCompare(b.entry.card.name));
    changed.sort((a, b) => a.entry.card.name.localeCompare(b.entry.card.name));

    const nextTotal = [...nextMap.values()].reduce((s, x) => s + x.qty, 0);

    return {
      added,
      removed,
      changed,
      addedTotal: added.reduce((s, x) => s + x.delta, 0),
      removedTotal: removed.reduce((s, x) => s + x.delta, 0),
      nextTotal,
    };
  }, [preview, deck.cards, resultingCards]);

  if (!open) return null;

  const handleLoadCurrent = () => {
    setDecklistText(serializeDeckToEditableText(deck));
    setPreview(null);
    setError(null);
  };

  const handleParsePreview = async () => {
    if (!decklistText.trim()) return;
    setParsing(true);
    setError(null);
    try {
      const res = await api.previewDecklistText(decklistText, deck.name);
      if (!res.preview || res.preview.cards.length === 0) {
        setError('No valid Magic cards could be parsed from that decklist.');
        setPreview(null);
      } else {
        setPreview(res.preview);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse decklist.');
      setPreview(null);
    } finally {
      setParsing(false);
    }
  };

  const handleConfirmApply = async () => {
    if (!preview || !diff) return;
    setApplying(true);
    setError(null);
    try {
      await onApplyCards(resultingCards, {
        addedTotal: diff.addedTotal,
        removedTotal: diff.removedTotal,
        changedCount: diff.changed.length,
        mode,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not update ${deckKindLabel} deck.`);
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!applying) onClose();
      }}
    >
      <div
        className="arena-panel-gold w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-b from-[#2b5276] to-[#1a344d] px-5 py-3.5 border-b border-[#6e9cc4]/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-5 h-5 text-[#e8f4ff] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-base sm:text-lg font-black text-[#f3f7fc] tracking-wider truncate">
                UPDATE {deckKindLabel.toUpperCase()} DECK FROM DECKLIST
              </h2>
              <div className="text-xs text-[#c7dff5] truncate">
                Paste a decklist or edit <strong>{deck.name}</strong> directly as text
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="p-1 text-[#e8f4ff] hover:text-white cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {!preview ? (
            <>
              {/* Mode Switcher + Load Current Helper */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="inline-flex rounded-[3px] border border-[#6e5018] overflow-hidden bg-[#2a1606]">
                  <button
                    type="button"
                    onClick={() => setMode('replace')}
                    className={`px-3 py-1.5 font-arena text-xs font-bold tracking-wider cursor-pointer ${
                      mode === 'replace'
                        ? 'bg-[#c9a24a] text-[#2a1606]'
                        : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                    }`}
                  >
                    Replace Decklist
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('merge')}
                    className={`px-3 py-1.5 font-arena text-xs font-bold tracking-wider cursor-pointer ${
                      mode === 'merge'
                        ? 'bg-[#2b5276] text-[#eef6ff]'
                        : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                    }`}
                  >
                    Add / Merge Cards
                  </button>
                </div>

                {deck.cards.length > 0 && (
                  <button
                    type="button"
                    onClick={handleLoadCurrent}
                    className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5 text-[#f3dc8f]" />
                    Load Current Decklist to Edit
                  </button>
                )}
              </div>

              <p className="text-xs text-[#5a4325]">
                {mode === 'replace'
                  ? 'Paste a full Moxfield, Archidekt, EDHREC, Arena, or plain-text list. You will see a full Added / Removed diff before applying.'
                  : 'Paste any list of cards to add into this What-If deck without removing existing cards.'}
              </p>

              <textarea
                rows={12}
                value={decklistText}
                onChange={(e) => setDecklistText(e.target.value)}
                placeholder={
                  'Example:\n// Commander\n1 Atraxa, Praetors\' Voice\n\n// Deck\n1 Sol Ring\n1 Arcane Signet (CMM) 374\n1 Swords to Plowshares *F*\n10 Forest'
                }
                className="parch-input w-full p-3 text-xs font-mono-num leading-relaxed resize-y"
              />

              {error && (
                <div className="rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e] px-3 py-2 text-xs font-semibold text-[#7a1b12]">
                  {error}
                </div>
              )}
            </>
          ) : (
            diff && (
              <div className="space-y-4">
                {/* Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="parch-inset p-3 text-center">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                      New Total
                    </div>
                    <div className="text-xl font-mono-num font-bold text-[#2a1606] mt-0.5">
                      {diff.nextTotal}
                    </div>
                  </div>
                  <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a]/70 p-3 text-center">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#1e4d26]">
                      Added
                    </div>
                    <div className="text-xl font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                      +{diff.addedTotal}
                    </div>
                  </div>
                  <div className="rounded-[3px] bg-[#f8d7d0] border border-[#9e2a1e]/70 p-3 text-center">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#7a1b12]">
                      Removed
                    </div>
                    <div className="text-xl font-mono-num font-bold text-[#9e2a1e] mt-0.5">
                      −{diff.removedTotal}
                    </div>
                  </div>
                  <div className="rounded-[3px] bg-[#dce8f5] border border-[#2b5276]/70 p-3 text-center">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#1d3c5c]">
                      Qty Changed
                    </div>
                    <div className="text-xl font-mono-num font-bold text-[#2b5276] mt-0.5">
                      {diff.changed.length}
                    </div>
                  </div>
                </div>

                {/* Mode switcher right in preview too */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#4a2c0c]">
                    Mode:{' '}
                    <strong>
                      {mode === 'replace' ? 'Replace Decklist' : 'Add / Merge Into Deck'}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setMode((m) => (m === 'replace' ? 'merge' : 'replace'))}
                    className="text-[#2b5276] font-semibold hover:underline cursor-pointer"
                  >
                    Switch to {mode === 'replace' ? 'Add / Merge' : 'Replace'} mode
                  </button>
                </div>

                {preview.unresolved.length > 0 && (
                  <div className="rounded-[3px] bg-[#f6e3b0] border border-[#8a6518] p-3 text-xs text-[#4a2c0c] space-y-1">
                    <div className="font-arena font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#9e2a1e]" />
                      {preview.unresolved.length} line(s) could not be matched on Scryfall:
                    </div>
                    <div className="text-[11px] font-mono-num">
                      {preview.unresolved.slice(0, 8).join(', ')}
                      {preview.unresolved.length > 8
                        ? ` (+${preview.unresolved.length - 8} more)`
                        : ''}
                    </div>
                  </div>
                )}

                {diff.added.length === 0 &&
                diff.removed.length === 0 &&
                diff.changed.length === 0 ? (
                  <div className="parch-inset p-6 text-center text-sm text-[#5a4325]">
                    No card differences detected — this pasted list matches your current What-If deck.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {/* Added Column */}
                    <div className="parch-inset p-3 space-y-1.5 max-h-64 overflow-y-auto">
                      <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#2f6e3a] flex items-center gap-1">
                        <Plus className="w-3.5 h-3.5" />
                        Adding ({diff.addedTotal})
                      </div>
                      {diff.added.length === 0 ? (
                        <div className="text-xs italic text-[#7c623d]">None</div>
                      ) : (
                        diff.added.map(({ entry, delta }) => {
                          const own = getOwnershipSummary(entry.card, collection);
                          return (
                            <div
                              key={entry.card.id}
                              className="flex items-center justify-between gap-2 text-xs py-0.5 border-b border-[#d4be8e]/50 last:border-b-0"
                            >
                              <span className="truncate font-medium text-[#2a1606]">
                                +{delta} {entry.card.name}
                              </span>
                              <span
                                className={`text-[10px] font-bold shrink-0 ${
                                  own.anyPrintingTotal >= delta
                                    ? 'text-[#2f6e3a]'
                                    : 'text-[#8a5a10]'
                                }`}
                              >
                                {own.anyPrintingTotal >= delta ? 'Owned' : 'Unowned'}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {/* Removed & Qty Changed Column */}
                    <div className="parch-inset p-3 space-y-2 max-h-64 overflow-y-auto">
                      <div className="space-y-1">
                        <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#9e2a1e] flex items-center gap-1">
                          <Minus className="w-3.5 h-3.5" />
                          Removing ({diff.removedTotal})
                        </div>
                        {diff.removed.length === 0 ? (
                          <div className="text-xs italic text-[#7c623d]">None</div>
                        ) : (
                          diff.removed.map(({ entry, delta }) => (
                            <div
                              key={entry.card.id}
                              className="text-xs text-[#6b1f17] py-0.5 border-b border-[#d4be8e]/50 last:border-b-0 truncate"
                            >
                              −{delta} {entry.card.name}
                            </div>
                          ))
                        )}
                      </div>

                      {diff.changed.length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-[#a9874f]/60">
                          <div className="font-arena text-xs font-bold uppercase tracking-wider text-[#2b5276] flex items-center gap-1">
                            <RefreshCw className="w-3.5 h-3.5" />
                            Quantity Changes ({diff.changed.length})
                          </div>
                          {diff.changed.map(({ entry, fromQty, toQty }) => (
                            <div
                              key={entry.card.id}
                              className="text-xs text-[#1d3c5c] flex justify-between"
                            >
                              <span className="truncate">{entry.card.name}</span>
                              <span className="font-mono-num font-bold shrink-0">
                                {fromQty} → {toQty}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {error && (
                  <div className="rounded-[2px] bg-[#f8d7d0] border border-[#9e2a1e] px-3 py-2 text-xs font-semibold text-[#7a1b12]">
                    {error}
                  </div>
                )}
              </div>
            )
          )}
        </div>

        {/* Footer */}
        <div className="bg-[#e8d5a7] border-t border-[#8a682a] px-5 py-3 flex items-center justify-between gap-2 shrink-0">
          {preview ? (
            <button
              type="button"
              disabled={applying}
              onClick={() => setPreview(null)}
              className="arena-btn-secondary px-3.5 py-2 text-xs cursor-pointer disabled:opacity-40"
            >
              ← Edit Text
            </button>
          ) : (
            <span className="text-[11px] text-[#5a4325]">
              Supports Moxfield, Archidekt, Arena &amp; plain text
            </span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer disabled:opacity-40"
            >
              Cancel
            </button>

            {!preview ? (
              <button
                type="button"
                disabled={parsing || !decklistText.trim()}
                onClick={handleParsePreview}
                className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {parsing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Parsing Cards...
                  </>
                ) : (
                  <>
                    <FileText className="w-3.5 h-3.5" />
                    Preview Changes →
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={applying}
                onClick={handleConfirmApply}
                className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {applying ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Applying...
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Apply to {deckKindLabel} Deck
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Plus,
  Minus,
  Repeat,
  ExternalLink,
  Layers,
  Heart,
} from 'lucide-react';
import { api } from '../../api';
import type {
  ArchidektPreview,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../../types';
import { getOwnershipSummary } from '../../utils/mtg';

interface ArchidektSyncModalProps {
  open: boolean;
  deck: CommanderDeck;
  collection: Record<string, CollectionEntry>;
  onClose: () => void;
  onApplySync: (
    preview: ArchidektPreview,
    options: {
      updateName: boolean;
      addNewToCollection: boolean;
      sendMissingToWantList: boolean;
      addedEntries: DeckCardEntry[];
      removedCount: number;
      changedCount: number;
    }
  ) => Promise<void>;
}

function cardKey(entry: DeckCardEntry): string {
  return (entry.card.oracleId || entry.card.name.toLowerCase()) + (entry.isMaybeboard ? ':maybe' : ':main');
}

export const ArchidektSyncModal: React.FC<ArchidektSyncModalProps> = ({
  open,
  deck,
  collection,
  onClose,
  onApplySync,
}) => {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArchidektPreview | null>(null);
  const [updateName, setUpdateName] = useState(false);
  const [addNewToCollection, setAddNewToCollection] = useState(false);
  const [sendMissingToWantList, setSendMissingToWantList] = useState(false);

  const archidektTarget = deck.sourceUrl || deck.archidektId || '';

  const fetchLatest = async () => {
    if (!archidektTarget) {
      setError('This deck does not have an Archidekt link or ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.previewArchidekt(archidektTarget);
      setPreview(res.preview);
      setUpdateName(false);
      setAddNewToCollection(false);
      setSendMissingToWantList(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch latest deck from Archidekt');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    fetchLatest();
  }, [open, deck.id, archidektTarget]);

  const diff = useMemo(() => {
    if (!preview) return null;

    const groupEntries = (list: DeckCardEntry[]) => {
      const map = new Map<
        string,
        { qty: number; sample: DeckCardEntry; printSig: string; isCommander: boolean }
      >();
      for (const e of list) {
        const k = cardKey(e);
        const sig = `${e.card.id}:${e.isFoil ? 'f' : 'n'}:${e.isCommander ? 'c' : 'm'}`;
        const prev = map.get(k);
        if (!prev) {
          map.set(k, { qty: e.quantity, sample: e, printSig: sig, isCommander: e.isCommander });
        } else {
          prev.qty += e.quantity;
          prev.printSig += `|${sig}`;
          if (e.isCommander) prev.isCommander = true;
        }
      }
      return map;
    };

    const currentMap = groupEntries(deck.cards);
    const nextMap = groupEntries(preview.cards);

    const added: { entry: DeckCardEntry; delta: number; ownedTotal: number }[] = [];
    const removed: { entry: DeckCardEntry; delta: number }[] = [];
    const changed: { from: DeckCardEntry; to: DeckCardEntry }[] = [];

    for (const [k, nextItem] of nextMap.entries()) {
      const curItem = currentMap.get(k);
      if (!curItem) {
        const own = getOwnershipSummary(nextItem.sample.card, collection);
        added.push({
          entry: { ...nextItem.sample, quantity: nextItem.qty },
          delta: nextItem.qty,
          ownedTotal: own.anyPrintingTotal,
        });
      } else if (nextItem.qty > curItem.qty) {
        const delta = nextItem.qty - curItem.qty;
        const own = getOwnershipSummary(nextItem.sample.card, collection);
        added.push({
          entry: { ...nextItem.sample, quantity: delta },
          delta,
          ownedTotal: own.anyPrintingTotal,
        });
      } else if (nextItem.qty < curItem.qty) {
        removed.push({
          entry: curItem.sample,
          delta: curItem.qty - nextItem.qty,
        });
      } else if (nextItem.printSig !== curItem.printSig) {
        changed.push({ from: curItem.sample, to: nextItem.sample });
      }
    }

    for (const [k, curItem] of currentMap.entries()) {
      if (!nextMap.has(k)) {
        removed.push({ entry: curItem.sample, delta: curItem.qty });
      }
    }

    added.sort((a, b) => a.entry.card.name.localeCompare(b.entry.card.name));
    removed.sort((a, b) => a.entry.card.name.localeCompare(b.entry.card.name));
    changed.sort((a, b) => a.to.card.name.localeCompare(b.to.card.name));

    const addedTotal = added.reduce((s, a) => s + a.delta, 0);
    const removedTotal = removed.reduce((s, r) => s + r.delta, 0);
    const missingInUpdated = preview.cards
      .filter((c) => !c.isMaybeboard)
      .reduce((sum, c) => {
        const own = getOwnershipSummary(c.card, collection).anyPrintingTotal;
        return sum + Math.max(0, c.quantity - own);
      }, 0);

    const nameChanged = Boolean(preview.name && preview.name.trim() !== deck.name.trim());
    const hasChanges = addedTotal > 0 || removedTotal > 0 || changed.length > 0 || nameChanged;

    return {
      added,
      removed,
      changed,
      addedTotal,
      removedTotal,
      missingInUpdated,
      nameChanged,
      hasChanges,
    };
  }, [preview, deck.cards, deck.name, collection]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (!preview || !diff) return;
    setApplying(true);
    setError(null);
    try {
      await onApplySync(preview, {
        updateName,
        addNewToCollection,
        sendMissingToWantList,
        addedEntries: diff.added.map((a) => a.entry),
        removedCount: diff.removedTotal,
        changedCount: diff.changed.length,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to apply Archidekt update');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-[4px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 wood-bar flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <RefreshCw className={`w-5 h-5 text-[#f3dc8f] shrink-0 ${loading ? 'animate-spin' : ''}`} />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                SYNC DECK FROM ARCHIDEKT
              </h2>
              <div className="text-[11px] text-[#e0cba0] truncate flex items-center gap-1.5">
                <span>{deck.name}</span>
                {deck.sourceUrl && (
                  <a
                    href={deck.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#9cc7ea] hover:underline inline-flex items-center gap-0.5"
                  >
                    Open on Archidekt <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {error && (
            <div className="rounded-[3px] bg-[#f8d7d0] border border-[#9e2a1e] p-3 text-xs font-semibold text-[#6b160e] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#9e2a1e] shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="py-14 flex flex-col items-center justify-center gap-3 text-[#5a4325]">
              <Loader2 className="w-8 h-8 animate-spin text-[#8a6518]" />
              <div className="font-arena text-xs font-bold tracking-widest text-[#4a2c0c]">
                FETCHING LATEST DECKLIST FROM ARCHIDEKT...
              </div>
            </div>
          ) : preview && diff ? (
            <>
              {/* Diff Summary Strip */}
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="parch-inset p-2.5 bg-[#e5f3e2] border-[#2f6e3a]/60">
                  <div className="font-arena text-[10px] uppercase font-bold text-[#1e4d26]">Added</div>
                  <div className="text-lg font-mono-num font-extrabold text-[#1e4d26]">
                    +{diff.addedTotal}
                  </div>
                </div>
                <div className="parch-inset p-2.5 bg-[#f8e1dd] border-[#9e2a1e]/60">
                  <div className="font-arena text-[10px] uppercase font-bold text-[#752718]">Removed</div>
                  <div className="text-lg font-mono-num font-extrabold text-[#752718]">
                    −{diff.removedTotal}
                  </div>
                </div>
                <div className="parch-inset p-2.5">
                  <div className="font-arena text-[10px] uppercase font-bold text-[#5a4325]">Art / Flag Edits</div>
                  <div className="text-lg font-mono-num font-extrabold text-[#7a5414]">
                    {diff.changed.length}
                  </div>
                </div>
              </div>

              {!diff.hasChanges ? (
                <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a] p-5 text-center space-y-1.5">
                  <CheckCircle2 className="w-8 h-8 text-[#2f6e3a] mx-auto" />
                  <div className="font-arena text-sm font-bold text-[#1e4d26]">
                    DECK IS ALREADY UP TO DATE!
                  </div>
                  <div className="text-xs text-[#2f6e3a]">
                    Your local deck matches the live Archidekt list ({preview.cards.filter((c) => !c.isMaybeboard).reduce((s, c) => s + c.quantity, 0)} cards).
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Added */}
                  {diff.added.length > 0 && (
                    <div className="parch-inset p-3 space-y-1.5">
                      <div className="font-arena text-xs font-bold uppercase text-[#1e4d26] flex items-center gap-1.5">
                        <Plus className="w-3.5 h-3.5" />
                        Added on Archidekt ({diff.addedTotal})
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1 pr-1 text-xs">
                        {diff.added.map((a, i) => (
                          <div
                            key={`${a.entry.card.id}-${i}`}
                            className="flex items-center justify-between gap-2 bg-[#e5f3e2] border border-[#2f6e3a]/40 rounded-[2px] px-2 py-1"
                          >
                            <span className="font-semibold text-[#1e4d26] truncate">
                              +{a.delta} {a.entry.card.name}
                              {a.entry.isMaybeboard ? ' (Maybeboard)' : ''}
                            </span>
                            <span className="font-mono-num text-[10px] text-[#2f6e3a] shrink-0">
                              {a.entry.card.setCode} #{a.entry.card.collectorNumber} •{' '}
                              {a.ownedTotal > 0 ? `Own ×${a.ownedTotal}` : 'Not owned'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Removed */}
                  {diff.removed.length > 0 && (
                    <div className="parch-inset p-3 space-y-1.5">
                      <div className="font-arena text-xs font-bold uppercase text-[#752718] flex items-center gap-1.5">
                        <Minus className="w-3.5 h-3.5" />
                        Removed on Archidekt ({diff.removedTotal})
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1 pr-1 text-xs">
                        {diff.removed.map((r, i) => (
                          <div
                            key={`${r.entry.card.id}-${i}`}
                            className="flex items-center justify-between gap-2 bg-[#f8e1dd] border border-[#9e2a1e]/40 rounded-[2px] px-2 py-1"
                          >
                            <span className="font-semibold text-[#752718] truncate">
                              −{r.delta} {r.entry.card.name}
                              {r.entry.isMaybeboard ? ' (Maybeboard)' : ''}
                            </span>
                            <span className="font-mono-num text-[10px] text-[#752718] shrink-0">
                              {r.entry.card.setCode} #{r.entry.card.collectorNumber}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Art / Foil / Commander Changes */}
                  {diff.changed.length > 0 && (
                    <div className="parch-inset p-3 space-y-1.5">
                      <div className="font-arena text-xs font-bold uppercase text-[#7a5414] flex items-center gap-1.5">
                        <Repeat className="w-3.5 h-3.5" />
                        Printing / Foil / Commander Updates ({diff.changed.length})
                      </div>
                      <div className="max-h-32 overflow-y-auto space-y-1 pr-1 text-xs">
                        {diff.changed.map((c, i) => (
                          <div
                            key={`${c.to.card.id}-${i}`}
                            className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#c9a24a] rounded-[2px] px-2 py-1"
                          >
                            <span className="font-semibold text-[#2a1606] truncate">{c.to.card.name}</span>
                            <span className="font-mono-num text-[10px] text-[#7a5414] shrink-0">
                              {c.from.card.setCode} #{c.from.card.collectorNumber}
                              {c.from.isFoil ? ' ★' : ''} → {c.to.card.setCode} #{c.to.card.collectorNumber}
                              {c.to.isFoil ? ' ★' : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Optional Sync Checkboxes */}
                  <div className="parch-inset p-3 space-y-2 text-xs text-[#2a1c0d]">
                    {diff.nameChanged && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={updateName}
                          onChange={(e) => setUpdateName(e.target.checked)}
                        />
                        <span>
                          Also rename deck to <strong>{preview.name}</strong>
                        </span>
                      </label>
                    )}

                    {diff.addedTotal > 0 && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={addNewToCollection}
                          onChange={(e) => setAddNewToCollection(e.target.checked)}
                        />
                        <Layers className="w-3.5 h-3.5 text-[#2f6e3a]" />
                        <span>
                          Also add the <strong>{diff.addedTotal} newly added card{diff.addedTotal === 1 ? '' : 's'}</strong> to my Collection
                        </span>
                      </label>
                    )}

                    {diff.missingInUpdated > 0 && !addNewToCollection && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={sendMissingToWantList}
                          onChange={(e) => setSendMissingToWantList(e.target.checked)}
                        />
                        <Heart className="w-3.5 h-3.5 text-[#9e2a1e]" />
                        <span>
                          Auto-add the <strong>{diff.missingInUpdated} missing card{diff.missingInUpdated === 1 ? '' : 's'}</strong> to my Want List
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 wood-bar flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={fetchLatest}
            disabled={loading}
            className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            RE-CHECK
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="arena-btn-secondary px-4 py-1.5 text-xs cursor-pointer"
            >
              CLOSE
            </button>
            {preview && diff && diff.hasChanges && (
              <button
                type="button"
                onClick={handleConfirm}
                disabled={applying}
                className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {applying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                APPLY ARCHIDEKT UPDATE
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

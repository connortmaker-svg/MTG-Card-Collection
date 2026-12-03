import React, { useMemo, useState } from 'react';
import {
  X,
  Link2,
  Loader2,
  Crown,
  CheckCircle2,
  AlertCircle,
  Heart,
  Layers,
  Sparkles,
  Swords,
  FlaskConical,
} from 'lucide-react';
import { api } from '../../api';
import type { ArchidektPreview, CollectionEntry, DeckKind } from '../../types';
import { ColorIdentityPips } from '../common/ManaCost';
import { formatUsd, getOwnershipSummary } from '../../utils/mtg';

interface ArchidektImportModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  onClose: () => void;
  onConfirmImport: (
    preview: ArchidektPreview,
    options: {
      addMissingToWantList: boolean;
      addAllToCollection: boolean;
      deckName: string;
      kind: DeckKind;
    }
  ) => Promise<void>;
}

export const ArchidektImportModal: React.FC<ArchidektImportModalProps> = ({
  open,
  collection,
  onClose,
  onConfirmImport,
}) => {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArchidektPreview | null>(null);
  const [deckName, setDeckName] = useState('');
  const [deckKind, setDeckKind] = useState<DeckKind>('sandbox');
  const [addMissingToWantList, setAddMissingToWantList] = useState(false);
  const [addAllToCollection, setAddAllToCollection] = useState(false);

  const previewSummary = useMemo(() => {
    if (!preview) return null;
    const active = preview.cards.filter((c) => !c.isMaybeboard);
    const commanders = preview.cards.filter((c) => c.isCommander);
    let totalCards = 0;
    let ownedCount = 0;
    let missingCount = 0;
    let estValue = 0;
    const idSet = new Set<string>();

    for (const c of commanders.length > 0 ? commanders : active) {
      for (const col of c.card.colorIdentity || []) idSet.add(col);
    }

    for (const entry of active) {
      totalCards += entry.quantity;
      const own = getOwnershipSummary(entry.card, collection);
      ownedCount += Math.min(entry.quantity, own.anyPrintingTotal);
      missingCount += Math.max(0, entry.quantity - own.anyPrintingTotal);
      estValue += (entry.card.priceUsd ?? entry.card.priceUsdFoil ?? 0) * entry.quantity;
    }

    return {
      totalCards,
      commanders,
      ownedCount,
      missingCount,
      estValue,
      colorIdentity: ['W', 'U', 'B', 'R', 'G'].filter((c) => idSet.has(c)),
      maybeCount: preview.cards.filter((c) => c.isMaybeboard).reduce((s, x) => s + x.quantity, 0),
    };
  }, [preview, collection]);

  if (!open) return null;

  const handleFetch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!url.trim()) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.previewArchidekt(url.trim());
      setPreview(res.preview);
      setDeckName(res.preview.name);
      // Default to 'collection' only if all cards are already owned; otherwise 'sandbox' Brew
      const hasMissing = res.preview.cards
        .filter((c) => !c.isMaybeboard)
        .some((c) => getOwnershipSummary(c.card, collection).anyPrintingTotal < c.quantity);
      setDeckKind(hasMissing ? 'sandbox' : 'collection');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch Archidekt deck');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirm = async () => {
    if (!preview) return;
    setImporting(true);
    try {
      await onConfirmImport(preview, {
        addMissingToWantList,
        addAllToCollection,
        deckName: deckName.trim() || preview.name,
        kind: addAllToCollection ? 'collection' : deckKind,
      });
      setUrl('');
      setPreview(null);
      setError(null);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save imported deck');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-3xl max-h-[90vh] flex flex-col rounded-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 wood-bar flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-5 h-5 text-[#f3dc8f]" />
            <h2 className="font-arena text-lg font-bold text-[#f3dc8f] tracking-wider">
              IMPORT COMMANDER DECK FROM ARCHIDEKT
            </h2>
          </div>
          <button onClick={onClose} className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          <form onSubmit={handleFetch} className="space-y-2">
            <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
              Archidekt Deck URL or ID
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://archidekt.com/decks/28756186/blue_green_boi"
                className="parch-input flex-1 px-3.5 py-2 text-[15px]"
              />
              <button
                type="submit"
                disabled={loading || !url.trim()}
                className="arena-btn-primary px-5 py-2.5 text-xs flex items-center gap-2 shrink-0 cursor-pointer"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {loading ? 'FETCHING...' : 'LOAD DECK'}
              </button>
            </div>
            <div className="flex items-center justify-between text-xs text-[#5a4325]">
              <span>Preserves exact printings, Commander slot, foil flags, and Maybeboard!</span>
              <button
                type="button"
                onClick={() => setUrl('https://archidekt.com/decks/28756186/blue_green_boi')}
                className="text-[#2b5276] font-semibold hover:underline cursor-pointer"
              >
                Try example deck
              </button>
            </div>
          </form>

          {error && (
            <div className="rounded-[3px] bg-[#f8d7d0] border border-[#9e2a1e] p-3.5 text-sm text-[#6b160e] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-[#9e2a1e] shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {loading && (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-[#5a4325]">
              <Loader2 className="w-8 h-8 animate-spin text-[#8a6518]" />
              <div className="font-arena text-xs font-bold tracking-widest text-[#4a2c0c]">
                SYNCING ARCHIDEKT &amp; RESOLVING EXACT SCRYFALL PRINTINGS...
              </div>
            </div>
          )}

          {preview && previewSummary && (
            <div className="space-y-4">
              {/* Preview Banner */}
              <div className="rounded-[3px] overflow-hidden border border-[#6e5018] bg-[#fbf3dc]">
                <div className="relative h-36 bg-[#1d1209]">
                  {preview.coverArt && (
                    <img
                      src={preview.coverArt}
                      alt={preview.name}
                      className="w-full h-full object-cover object-top"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#1a1007] via-[#1a1007]/60 to-transparent" />
                  <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <ColorIdentityPips colors={previewSummary.colorIdentity} size="sm" />
                        {preview.owner && (
                          <span className="text-xs text-[#f0e4c6]">by {preview.owner}</span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={deckName}
                        onChange={(e) => setDeckName(e.target.value)}
                        className="bg-[#1f130a]/85 border border-[#c9a24a] rounded-[2px] px-2.5 py-1 font-arena text-lg font-bold text-[#f3dc8f] w-full max-w-md focus:outline-none focus:border-[#fff0b8]"
                      />
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-lg font-mono-num font-bold text-[#a3f0ae]">
                        {formatUsd(previewSummary.estValue)}
                      </div>
                      <div className="text-xs text-[#f0e4c6]">
                        {previewSummary.totalCards} Cards
                        {previewSummary.maybeCount > 0 ? ` (+${previewSummary.maybeCount} Maybe)` : ''}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Commander & Ownership Stats */}
                <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="parch-inset p-2.5">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325] flex items-center gap-1">
                      <Crown className="w-3 h-3 text-[#8a6518]" /> Commander
                    </div>
                    <div className="font-bold text-[#2a1c0d] text-sm mt-1 truncate">
                      {previewSummary.commanders.map((c) => c.card.name).join(' & ') || 'None specified'}
                    </div>
                  </div>
                  <div className="parch-inset p-2.5">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">Already in Collection</div>
                    <div className="font-mono-num font-bold text-[#2f6e3a] text-sm mt-1">
                      {previewSummary.ownedCount} / {previewSummary.totalCards} cards
                    </div>
                  </div>
                  <div className="parch-inset p-2.5">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">Missing from Collection</div>
                    <div className="font-mono-num font-bold text-[#9e2a1e] text-sm mt-1">
                      {previewSummary.missingCount} cards
                    </div>
                  </div>
                </div>
              </div>

              {/* Sample Card Fan Strip */}
              <div>
                <div className="text-[11px] font-arena font-bold uppercase tracking-widest text-[#5a4325] mb-2">
                  RESOLVED CARDS PREVIEW ({preview.cards.length} UNIQUE ENTRIES)
                </div>
                <div className="felt-table p-2.5 flex gap-2 overflow-x-auto">
                  {preview.cards.slice(0, 14).map((entry, idx) => (
                    <div
                      key={`${entry.card.id}-${idx}`}
                      className="w-20 shrink-0 rounded-md overflow-hidden aspect-[488/680] border border-[#c9a24a]/50 bg-[#1a1008]"
                    >
                      {entry.card.imageSmall || entry.card.imageNormal ? (
                        <img
                          src={entry.card.imageSmall || entry.card.imageNormal}
                          alt={entry.card.name}
                          className="w-full h-full object-cover"
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              {/* Destination Category: My Decks vs Brews/Sandbox */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDeckKind('sandbox')}
                  className={`p-3 rounded-[3px] border text-left transition-all cursor-pointer ${
                    deckKind === 'sandbox' && !addAllToCollection
                      ? 'bg-[#dce8f5] border-[#2b5276] text-[#172b3e] ring-1 ring-[#2b5276]'
                      : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#1d3c5c]">
                    <FlaskConical className="w-3.5 h-3.5 text-[#2b5276]" />
                    SAVE AS WHAT-IF DECK
                  </div>
                  <div className="text-xs text-[#4a3518] mt-0.5">
                    Keep in What-If Decks while experimenting or collecting cards
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setDeckKind('collection')}
                  className={`p-3 rounded-[3px] border text-left transition-all cursor-pointer ${
                    deckKind === 'collection' || addAllToCollection
                      ? 'bg-[#f8e7b8] border-[#6b4c14] text-[#2a1c0d] ring-1 ring-[#c9a24a]'
                      : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                  }`}
                >
                  <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#4a2c0c]">
                    <Swords className="w-3.5 h-3.5 text-[#8a6518]" />
                    SAVE AS PHYSICAL DECK
                  </div>
                  <div className="text-xs text-[#4a3518] mt-0.5">
                    Your real paper Commander deck (owned cards only)
                  </div>
                </button>
              </div>

              {/* Import Options */}
              <div className="space-y-2 parch-inset p-3.5 text-sm text-[#2a1c0d]">
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={addAllToCollection}
                    onChange={(e) => {
                      setAddAllToCollection(e.target.checked);
                      if (e.target.checked) {
                        setAddMissingToWantList(false);
                        setDeckKind('collection');
                      }
                    }}
                    className="accent-[#2f6e3a]"
                  />
                  <Layers className="w-4 h-4 text-[#2f6e3a]" />
                  <span>
                    <strong>I already own this deck in paper</strong> — also add all {previewSummary.totalCards} exact printings to my Collection
                  </span>
                </label>

                {previewSummary.missingCount > 0 && !addAllToCollection && (
                  <label className="flex items-center gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={addMissingToWantList}
                      onChange={(e) => setAddMissingToWantList(e.target.checked)}
                      className="accent-[#9e2a1e]"
                    />
                    <Heart className="w-4 h-4 text-[#9e2a1e]" />
                    <span>
                      Auto-add the <strong>{previewSummary.missingCount} missing cards</strong> to my &ldquo;Cards I Want&rdquo; list
                    </span>
                  </label>
                )}
              </div>

              {/* Confirm Buttons */}
              <div className="flex justify-end gap-2.5 pt-1">
                <button
                  onClick={onClose}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  CANCEL
                </button>
                <button
                  onClick={handleConfirm}
                  disabled={importing}
                  className="arena-btn-primary px-6 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
                >
                  {importing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  IMPORT COMMANDER DECK
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

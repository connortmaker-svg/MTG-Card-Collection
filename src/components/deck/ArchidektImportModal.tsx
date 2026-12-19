import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  FileText,
  Upload,
  AlertTriangle,
  Gift,
  Package,
  Search,
  Camera,
  Users,
  GitBranch,
} from 'lucide-react';
import { api } from '../../api';
import type { ArchidektPreview, CollectionEntry, DeckKind } from '../../types';
import { ColorIdentityPips } from '../common/ManaCost';
import { canBeCommander, formatUsd, getOwnershipSummary } from '../../utils/mtg';

export interface DeckImportConfirmOptions {
  addMissingToWantList: boolean;
  addAllToCollection: boolean;
  createDeck: boolean;
  totalPaidUsd?: number | null;
  deckName: string;
  kind: DeckKind;
  ownerName?: string;
}

export interface ScanDeckLaunchOptions {
  deckName: string;
  collectionSync: 'ensure' | 'add-all' | 'none';
  totalPaidUsd?: number | null;
}

interface ArchidektImportModalProps {
  open: boolean;
  initialPreset?: 'import' | 'receive';
  defaultDeckKind?: DeckKind;
  collection: Record<string, CollectionEntry>;
  onClose: () => void;
  onConfirmImport: (
    preview: ArchidektPreview,
    options: DeckImportConfirmOptions
  ) => Promise<void>;
  onLaunchScanDeck?: (options: ScanDeckLaunchOptions) => void;
}

interface PreconListItem {
  code: string;
  fileName: string;
  name: string;
  releaseDate: string;
  type: string;
}

export const ArchidektImportModal: React.FC<ArchidektImportModalProps> = ({
  open,
  initialPreset = 'import',
  defaultDeckKind,
  collection,
  onClose,
  onConfirmImport,
  onLaunchScanDeck,
}) => {
  const isReceivePreset = initialPreset === 'receive';
  const [importMode, setImportMode] = useState<'archidekt' | 'decklist' | 'precon' | 'scan'>(
    isReceivePreset ? 'decklist' : 'archidekt'
  );
  const [scanSyncMode, setScanSyncMode] = useState<'ensure' | 'add-all' | 'none'>(
    isReceivePreset ? 'add-all' : 'ensure'
  );
  const [url, setUrl] = useState('');
  const [decklistText, setDecklistText] = useState('');
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ArchidektPreview | null>(null);
  const [deckName, setDeckName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [deckKind, setDeckKind] = useState<DeckKind>(
    isReceivePreset ? 'collection' : defaultDeckKind || 'sandbox'
  );
  const [createDeck, setCreateDeck] = useState(true);
  const [addMissingToWantList, setAddMissingToWantList] = useState(false);
  const [addAllToCollection, setAddAllToCollection] = useState(isReceivePreset);
  const [paidMode, setPaidMode] = useState<'gift' | 'custom' | 'blank'>(
    isReceivePreset ? 'gift' : 'blank'
  );
  const [customPaidInput, setCustomPaidInput] = useState('');
  const txtFileInputRef = useRef<HTMLInputElement>(null);

  // Official Commander Precons browser state
  const [precons, setPrecons] = useState<PreconListItem[]>([]);
  const [preconsLoading, setPreconsLoading] = useState(false);
  const [preconSearch, setPreconSearch] = useState('');

  // Reset defaults cleanly whenever modal opens or preset switches
  useEffect(() => {
    if (!open) return;
    const receive = initialPreset === 'receive';
    setImportMode(receive ? 'decklist' : 'archidekt');
    setDeckKind(receive ? 'collection' : defaultDeckKind || 'sandbox');
    setOwnerName('');
    setCreateDeck(true);
    setAddAllToCollection(receive);
    setAddMissingToWantList(false);
    setPaidMode(receive ? 'gift' : 'blank');
    setScanSyncMode(receive ? 'add-all' : 'ensure');
    setCustomPaidInput('');
    setDeckName('');
    setError(null);
    setPreview(null);
  }, [open, initialPreset, defaultDeckKind]);

  // Lazy-fetch official Commander Precon catalog when Precon tab is opened
  useEffect(() => {
    if (!open || importMode !== 'precon' || precons.length > 0 || preconsLoading) return;
    setPreconsLoading(true);
    api
      .getPrecons()
      .then((res) => setPrecons(res.decks || []))
      .catch(() => setError('Could not load Commander Precon list.'))
      .finally(() => setPreconsLoading(false));
  }, [open, importMode, precons.length, preconsLoading]);

  const filteredPrecons = useMemo(() => {
    const q = preconSearch.trim().toLowerCase();
    if (!q) return precons.slice(0, 60);
    return precons
      .filter((p) => `${p.name} ${p.code} ${p.releaseDate}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [precons, preconSearch]);

  const previewSummary = useMemo(() => {
    if (!preview) return null;
    const active = preview.cards.filter((c) => !c.isMaybeboard);
    const commanders = preview.cards.filter((c) => c.isCommander);
    const eligibleCommanders = active.filter((c) => canBeCommander(c.card));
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
      eligibleCommanders,
      ownedCount,
      missingCount,
      estValue,
      colorIdentity: ['W', 'U', 'B', 'R', 'G'].filter((c) => idSet.has(c)),
      maybeCount: preview.cards.filter((c) => c.isMaybeboard).reduce((s, x) => s + x.quantity, 0),
    };
  }, [preview, collection]);

  if (!open) return null;

  const applyLoadedPreview = (loaded: ArchidektPreview) => {
    setPreview(loaded);
    setDeckName(loaded.name);
    if (isReceivePreset) {
      setDeckKind('collection');
      setAddAllToCollection(true);
      setAddMissingToWantList(false);
    } else {
      const hasMissing = loaded.cards
        .filter((c) => !c.isMaybeboard)
        .some((c) => getOwnershipSummary(c.card, collection).anyPrintingTotal < c.quantity);
      setDeckKind(hasMissing ? 'sandbox' : 'collection');
    }
  };

  const handleFetchArchidekt = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!url.trim()) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.previewArchidekt(url.trim());
      applyLoadedPreview(res.preview);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to fetch Archidekt deck');
    } finally {
      setLoading(false);
    }
  };

  const handleParseDecklist = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!decklistText.trim()) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.previewDecklistText(decklistText);
      applyLoadedPreview(res.preview);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to resolve decklist');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadPrecon = async (precon: PreconListItem) => {
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.getPreconCards(precon.fileName);
      applyLoadedPreview({
        name: res.name || precon.name,
        description: `Official Commander Precon (${res.code || precon.code}${res.releaseDate ? `, ${res.releaseDate}` : ''}).`,
        sourceUrl: '',
        archidektId: '',
        owner: 'Wizards of the Coast Precon',
        coverArt: res.coverArt || '',
        cards: res.cards || [],
        unresolved: res.unresolved || [],
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Commander Precon');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectCommander = (cardId: string) => {
    if (!preview) return;
    const target = preview.cards.find((c) => !c.isMaybeboard && c.card.id === cardId);
    const nextCards = preview.cards.map((entry) => {
      if (entry.isMaybeboard) return entry;
      const isCmdr = entry.card.id === cardId;
      return {
        ...entry,
        isCommander: isCmdr,
        category: isCmdr ? 'Commander' : entry.category === 'Commander' ? 'Mainboard' : entry.category,
      };
    });
    setPreview({
      ...preview,
      coverArt: target?.card.artCrop || target?.card.imageNormal || preview.coverArt,
      cards: nextCards,
    });
  };

  const resolveTotalPaidUsd = (): number | null | undefined => {
    if (!addAllToCollection) return undefined;
    if (paidMode === 'gift') return 0;
    if (paidMode === 'custom') {
      const n = Number(customPaidInput.replace(/[$,\s]/g, ''));
      if (Number.isFinite(n) && n >= 0) return Math.round(n * 100) / 100;
      return null;
    }
    return undefined;
  };

  const handleConfirm = async () => {
    if (!preview) return;
    if (!createDeck && !addAllToCollection) {
      setError('Select at least one destination: add cards to Collection or create a Deck.');
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const resolvedKind: DeckKind = addAllToCollection ? 'collection' : deckKind;
      await onConfirmImport(preview, {
        addMissingToWantList: createDeck && resolvedKind !== 'friend' ? addMissingToWantList : false,
        addAllToCollection,
        createDeck,
        totalPaidUsd: resolveTotalPaidUsd(),
        deckName: deckName.trim() || preview.name,
        kind: resolvedKind,
        ownerName: resolvedKind === 'friend' && ownerName.trim() ? ownerName.trim() : undefined,
      });
      setUrl('');
      setDecklistText('');
      setOwnerName('');
      setPreview(null);
      setError(null);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save deck');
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
        className="arena-panel-gold w-full max-w-3xl max-h-[92vh] flex flex-col rounded-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isReceivePreset ? (
              <Gift className="w-5 h-5 text-[#f3dc8f]" />
            ) : importMode === 'archidekt' ? (
              <Link2 className="w-5 h-5 text-[#f3dc8f]" />
            ) : importMode === 'precon' ? (
              <Package className="w-5 h-5 text-[#f3dc8f]" />
            ) : importMode === 'scan' ? (
              <Camera className="w-5 h-5 text-[#f3dc8f]" />
            ) : (
              <FileText className="w-5 h-5 text-[#f3dc8f]" />
            )}
            <h2 className="font-arena text-base sm:text-lg font-bold text-[#f3dc8f] tracking-wider">
              {isReceivePreset ? 'BULK INSERT / RECEIVE DECK' : 'IMPORT COMMANDER DECK'}
            </h2>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <div className="flex rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5 text-[11px] font-arena font-bold">
              <button
                type="button"
                onClick={() => {
                  setImportMode('decklist');
                  setError(null);
                }}
                className={`px-2.5 py-1 rounded-[2px] flex items-center gap-1 cursor-pointer transition-colors ${
                  importMode === 'decklist'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                DECKLIST
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportMode('precon');
                  setError(null);
                }}
                className={`px-2.5 py-1 rounded-[2px] flex items-center gap-1 cursor-pointer transition-colors ${
                  importMode === 'precon'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                }`}
              >
                <Package className="w-3.5 h-3.5" />
                PRECON
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportMode('archidekt');
                  setError(null);
                }}
                className={`px-2.5 py-1 rounded-[2px] flex items-center gap-1 cursor-pointer transition-colors ${
                  importMode === 'archidekt'
                    ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                ARCHIDEKT
              </button>
              {onLaunchScanDeck && (
                <button
                  type="button"
                  onClick={() => {
                    setImportMode('scan');
                    setPreview(null);
                    setError(null);
                  }}
                  className={`px-2.5 py-1 rounded-[2px] flex items-center gap-1 cursor-pointer transition-colors ${
                    importMode === 'scan'
                      ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                      : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  SCAN CARDS
                </button>
              )}
            </div>

            <button onClick={onClose} className="text-[#f0e4c6] hover:text-[#f3dc8f] cursor-pointer">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {isReceivePreset && !preview && (
            <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a]/70 px-3.5 py-2.5 text-xs text-[#1e4d26] flex items-start gap-2.5">
              <Gift className="w-4 h-4 text-[#2f6e3a] shrink-0 mt-0.5" />
              <div>
                <strong>Received or bought a full Commander deck?</strong> Paste its card list, pick an official
                Commander Precon, or paste an Archidekt link — this will bulk-insert all ~100 cards straight into
                your <strong>Collection</strong> and save it as a <strong>Physical Deck</strong> in one step.
              </div>
            </div>
          )}

          {importMode === 'scan' && onLaunchScanDeck ? (
            <div className="space-y-4">
              <div className="parch-inset p-4 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-[3px] bg-[#2b5276] border border-[#1d3c5c] flex items-center justify-center shrink-0">
                    <Camera className="w-5 h-5 text-[#e8f4ff]" />
                  </div>
                  <div className="space-y-1">
                    <div className="font-arena text-sm font-bold text-[#2a1606]">
                      Scan All Cards in This Deck With Your Camera
                    </div>
                    <p className="text-xs text-[#5a4325]">
                      Point your phone or webcam at each card (or tap <strong>Phone Cam</strong>) to queue all ~100 cards,
                      auto-tag the Commander, add every card to your Collection, and save the Physical Deck in one go.
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <label className="block text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                    Deck Name (Optional — can also auto-fill from Commander)
                  </label>
                  <input
                    type="text"
                    value={deckName}
                    onChange={(e) => setDeckName(e.target.value)}
                    placeholder='e.g. "Friend’s Vampire Deck" or leave blank'
                    className="parch-input w-full px-3 py-1.5 text-sm"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                    Collection Sync
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    {[
                      {
                        id: 'add-all' as const,
                        title: 'Add All to Collection',
                        desc: 'Best for a gifted or newly bought deck',
                      },
                      {
                        id: 'ensure' as const,
                        title: 'Ensure Owned',
                        desc: 'Only adds copies missing from Collection',
                      },
                      {
                        id: 'none' as const,
                        title: 'Deck Only',
                        desc: 'Cards are already counted in Collection',
                      },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setScanSyncMode(opt.id)}
                        className={`p-2.5 rounded-[3px] border text-left cursor-pointer ${
                          scanSyncMode === opt.id
                            ? 'bg-[#e5f3e2] border-[#2f6e3a] ring-1 ring-[#2f6e3a]'
                            : 'bg-[#fbf3dc] border-[#a9874f] hover:bg-[#f2e2b8]'
                        }`}
                      >
                        <div className="font-arena text-[11px] font-bold text-[#2a1606]">
                          {opt.title}
                        </div>
                        <div className="text-[10px] text-[#5a4325] mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {scanSyncMode !== 'none' && (
                  <div className="space-y-1.5 pt-1 border-t border-[#d4be8e]/70 text-xs">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      How Much Did You Pay For This Deck?
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { id: 'gift' as const, label: 'Gift ($0.00)' },
                        { id: 'custom' as const, label: 'Bought / Paid ($)' },
                        { id: 'blank' as const, label: 'Leave Blank' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPaidMode(opt.id)}
                          className={`px-2.5 py-1 rounded-[2px] font-semibold border cursor-pointer ${
                            paidMode === opt.id
                              ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                              : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                      {paidMode === 'custom' && (
                        <input
                          type="text"
                          value={customPaidInput}
                          onChange={(e) => setCustomPaidInput(e.target.value)}
                          placeholder="e.g. 45.00"
                          className="parch-input w-28 px-2 py-1 text-xs font-mono-num"
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    let totalPaidUsd: number | null | undefined = undefined;
                    if (scanSyncMode !== 'none') {
                      if (paidMode === 'gift') totalPaidUsd = 0;
                      else if (paidMode === 'custom') {
                        const n = Number(customPaidInput.replace(/[$,\s]/g, ''));
                        if (Number.isFinite(n) && n >= 0) totalPaidUsd = Math.round(n * 100) / 100;
                      }
                    }
                    onClose();
                    onLaunchScanDeck({
                      deckName: deckName.trim(),
                      collectionSync: scanSyncMode,
                      totalPaidUsd,
                    });
                  }}
                  className="arena-btn-primary px-5 py-2.5 text-xs flex items-center gap-2 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Start Scanning Deck Cards →
                </button>
              </div>
            </div>
          ) : importMode === 'archidekt' ? (
            <form onSubmit={handleFetchArchidekt} className="space-y-2">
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
                <span>Preserves exact printings, Commander slot, foil flags, and lets you re-sync later.</span>
                <button
                  type="button"
                  onClick={() => setUrl('https://archidekt.com/decks/28756186/blue_green_boi')}
                  className="text-[#2b5276] font-semibold hover:underline cursor-pointer shrink-0 ml-2"
                >
                  Try example
                </button>
              </div>
            </form>
          ) : importMode === 'precon' ? (
            <div className="space-y-2.5">
              <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                Pick an Official Commander Precon (Loads Exact 100-Card Printings)
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={preconSearch}
                  onChange={(e) => setPreconSearch(e.target.value)}
                  placeholder='Search precon name or set code (e.g. "Veloci-ramp-tor", "Explorers of the Deep", "BLC")...'
                  className="parch-input w-full pl-9 pr-4 py-2 text-sm"
                />
              </div>

              {preconsLoading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#5a4325]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading Commander Precon catalog...
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto rounded-[3px] border border-[#a9874f] bg-[#fbf3dc] divide-y divide-[#d4be8e]/70">
                  {filteredPrecons.length === 0 ? (
                    <div className="p-4 text-center text-xs italic text-[#7c623d]">
                      No precons matched &ldquo;{preconSearch}&rdquo;.
                    </div>
                  ) : (
                    filteredPrecons.map((p) => (
                      <button
                        key={p.fileName}
                        type="button"
                        disabled={loading}
                        onClick={() => handleLoadPrecon(p)}
                        className="w-full px-3 py-2 text-left hover:bg-[#f0dba8] transition-colors flex items-center justify-between gap-3 cursor-pointer disabled:opacity-50"
                      >
                        <div className="min-w-0">
                          <div className="font-arena text-xs font-bold text-[#2a1606] truncate">
                            {p.name}
                          </div>
                          <div className="text-[11px] text-[#5a4325]">
                            {p.code} • {p.releaseDate}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-[2px] bg-[#c9a24a] text-[#2a1606] font-arena text-[10px] font-bold shrink-0">
                          Load 100
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleParseDecklist} className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
                  Paste Decklist (Moxfield, Archidekt, EDHREC, Arena, MTGO, or Plain Text)
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => txtFileInputRef.current?.click()}
                    className="arena-btn-secondary px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    Load .txt File
                  </button>
                  <input
                    ref={txtFileInputRef}
                    type="file"
                    accept=".txt,.dec,.mwdeck,text/plain"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        const text = await file.text();
                        setDecklistText(text);
                      }
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              <textarea
                value={decklistText}
                onChange={(e) => setDecklistText(e.target.value)}
                rows={8}
                placeholder={`// Commander\n1 Atraxa, Praetors' Voice (2XM) 190\n\n// Mainboard\n1 Sol Ring (CMM) 388\n1 Arcane Signet\n1x Swords to Plowshares (LCC) 137 *F*\n...`}
                className="parch-input w-full p-3 font-mono-num text-xs leading-relaxed resize-y"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#5a4325]">
                  Supports <code className="font-mono-num">1 Card (SET) 123 *F*</code>,{' '}
                  <code className="font-mono-num">// Commander</code>, and <code className="font-mono-num">*CMDR*</code>.
                </span>
                <button
                  type="submit"
                  disabled={loading || !decklistText.trim()}
                  className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-45"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {loading ? 'RESOLVING...' : 'RESOLVE DECKLIST'}
                </button>
              </div>
            </form>
          )}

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
                {importMode === 'archidekt'
                  ? 'SYNCING ARCHIDEKT & RESOLVING EXACT SCRYFALL PRINTINGS...'
                  : importMode === 'precon'
                    ? 'LOADING OFFICIAL COMMANDER PRECON CARDS...'
                    : 'PARSING DECKLIST & RESOLVING CARDS ON SCRYFALL...'}
              </div>
            </div>
          )}

          {preview && previewSummary && (
            <div className="space-y-4">
              {/* Unresolved cards warning if any */}
              {preview.unresolved && preview.unresolved.length > 0 && (
                <div className="rounded-[3px] bg-[#fff3d6] border border-[#b8861d] p-3 text-xs text-[#5c3a08] space-y-1">
                  <div className="font-arena font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#b8861d]" />
                    {preview.unresolved.length} line{preview.unresolved.length === 1 ? '' : 's'} could not be matched on Scryfall:
                  </div>
                  <div className="font-mono-num text-[11px] break-words">
                    {preview.unresolved.join(', ')}
                  </div>
                </div>
              )}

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
                    {previewSummary.eligibleCommanders.length > 1 && importMode === 'decklist' ? (
                      <select
                        value={previewSummary.commanders[0]?.card.id || ''}
                        onChange={(e) => handleSelectCommander(e.target.value)}
                        className="parch-input w-full mt-1 px-2 py-1 text-xs font-bold"
                      >
                        <option value="">None specified</option>
                        {previewSummary.eligibleCommanders.map((c) => (
                          <option key={c.card.id} value={c.card.id}>
                            {c.card.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="font-bold text-[#2a1c0d] text-sm mt-1 truncate">
                        {previewSummary.commanders.map((c) => c.card.name).join(' & ') || 'None specified'}
                      </div>
                    )}
                  </div>
                  <div className="parch-inset p-2.5">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">Already in Collection</div>
                    <div className="font-mono-num font-bold text-[#2f6e3a] text-sm mt-1">
                      {previewSummary.ownedCount} / {previewSummary.totalCards} cards
                    </div>
                  </div>
                  <div className="parch-inset p-2.5">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">New to Collection</div>
                    <div className="font-mono-num font-bold text-[#2b5276] text-sm mt-1">
                      +{previewSummary.missingCount} new cards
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

              {/* Bulk Insert / Collection + Deck Destination Options */}
              <div className="space-y-3 parch-inset p-3.5 text-sm text-[#2a1c0d]">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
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
                    className="accent-[#2f6e3a] mt-0.5 w-4 h-4"
                  />
                  <Layers className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                  <div>
                    <strong>Bulk-insert all {previewSummary.totalCards} cards into my Collection</strong>
                    <div className="text-xs text-[#5a4325]">
                      Adds every card from this deck directly to your owned Collection quantities.
                    </div>
                  </div>
                </label>

                {/* Paid Cost Selector (when adding all cards to Collection) */}
                {addAllToCollection && (
                  <div className="ml-6 pl-3 border-l-2 border-[#c9a24a] space-y-2 text-xs">
                    <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                      How Much Did You Pay For This Deck?
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { id: 'gift' as const, label: 'Gift ($0.00)' },
                        { id: 'custom' as const, label: 'Bought / Paid ($)' },
                        { id: 'blank' as const, label: 'Leave Blank' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setPaidMode(opt.id)}
                          className={`px-2.5 py-1 rounded-[2px] font-semibold border cursor-pointer ${
                            paidMode === opt.id
                              ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                              : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}

                      {paidMode === 'custom' && (
                        <input
                          type="text"
                          value={customPaidInput}
                          onChange={(e) => setCustomPaidInput(e.target.value)}
                          placeholder="e.g. 45.00"
                          className="parch-input w-28 px-2 py-1 text-xs font-mono-num"
                        />
                      )}
                    </div>
                    {paidMode === 'gift' && (
                      <div className="text-[11px] text-[#2f6e3a]">
                        Logs $0.00 paid per card so your collection value gain tracks gifted decks accurately.
                      </div>
                    )}
                  </div>
                )}

                <label className="flex items-start gap-2.5 cursor-pointer select-none pt-1 border-t border-[#d4be8e]/70">
                  <input
                    type="checkbox"
                    checked={createDeck}
                    onChange={(e) => setCreateDeck(e.target.checked)}
                    className="accent-[#7a5428] mt-0.5 w-4 h-4"
                  />
                  <Swords className="w-4 h-4 text-[#8a6518] mt-0.5 shrink-0" />
                  <div>
                    <strong>Also save as a Commander Deck</strong>
                    <div className="text-xs text-[#5a4325]">
                      Uncheck if you only want to dump the {previewSummary.totalCards} cards straight into your Collection without creating a deck.
                    </div>
                  </div>
                </label>

                {createDeck && !addAllToCollection && (
                  <div className="space-y-2.5 pt-1 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      <button
                        type="button"
                        onClick={() => setDeckKind('sandbox')}
                        className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                          deckKind === 'sandbox'
                            ? 'bg-[#d8f5ee] border-[#1b6355] text-[#0e362e] ring-1 ring-[#1b6355]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                        }`}
                      >
                        <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#12453b]">
                          <FlaskConical className="w-3.5 h-3.5 text-[#1b6355] shrink-0" />
                          Sandbox Deck
                        </div>
                        <div className="text-[11px] text-[#4a3518] mt-0.5">
                          Screw around freely with any card
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeckKind('whatif')}
                        className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                          deckKind === 'whatif'
                            ? 'bg-[#dce8f5] border-[#2b5276] text-[#172b3e] ring-1 ring-[#2b5276]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                        }`}
                      >
                        <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#1d3c5c]">
                          <GitBranch className="w-3.5 h-3.5 text-[#2b5276] shrink-0" />
                          What-If Deck
                        </div>
                        <div className="text-[11px] text-[#4a3518] mt-0.5">
                          Upgrade test from a physical deck
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeckKind('friend');
                          setAddMissingToWantList(false);
                        }}
                        className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                          deckKind === 'friend'
                            ? 'bg-[#efe3ff] border-[#5a2d82] text-[#2c1245] ring-1 ring-[#5a2d82]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                        }`}
                      >
                        <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#431c66]">
                          <Users className="w-3.5 h-3.5 text-[#5a2d82] shrink-0" />
                          Friend&apos;s Deck
                        </div>
                        <div className="text-[11px] text-[#4a3518] mt-0.5">
                          Track a friend&apos;s list &amp; Arena
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeckKind('collection')}
                        className={`p-2.5 rounded-[3px] border text-left transition-all cursor-pointer ${
                          deckKind === 'collection'
                            ? 'bg-[#f8e7b8] border-[#6b4c14] text-[#2a1c0d] ring-1 ring-[#c9a24a]'
                            : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325] hover:bg-[#f2e4bf]'
                        }`}
                      >
                        <div className="font-arena text-xs font-bold flex items-center gap-1.5 text-[#4a2c0c]">
                          <Swords className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                          Physical Deck
                        </div>
                        <div className="text-[11px] text-[#4a3518] mt-0.5">
                          Real paper deck (cards owned)
                        </div>
                      </button>
                    </div>

                    {deckKind === 'friend' && (
                      <div className="flex flex-wrap items-center gap-2 pl-2 border-l-2 border-[#5a2d82]">
                        <label className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#431c66] shrink-0">
                          Friend&apos;s Name (Optional):
                        </label>
                        <input
                          type="text"
                          value={ownerName}
                          onChange={(e) => setOwnerName(e.target.value)}
                          placeholder="e.g., Alex, Sam..."
                          className="parch-input px-2.5 py-1 text-xs flex-1 min-w-[160px]"
                        />
                      </div>
                    )}
                  </div>
                )}

                {createDeck && previewSummary.missingCount > 0 && !addAllToCollection && deckKind !== 'friend' && (
                  <label className="flex items-center gap-2.5 cursor-pointer select-none pt-1">
                    <input
                      type="checkbox"
                      checked={addMissingToWantList}
                      onChange={(e) => setAddMissingToWantList(e.target.checked)}
                      className="accent-[#9e2a1e] w-4 h-4"
                    />
                    <Heart className="w-4 h-4 text-[#9e2a1e]" />
                    <span className="text-xs">
                      Auto-add the <strong>{previewSummary.missingCount} missing cards</strong> to my Want List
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
                  Cancel
                </button>
                <button
                  onClick={handleConfirm}
                  disabled={importing || (!createDeck && !addAllToCollection)}
                  className="arena-btn-primary px-6 py-2.5 text-xs flex items-center gap-2 cursor-pointer disabled:opacity-45"
                >
                  {importing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  {addAllToCollection && !createDeck
                    ? `Add ${previewSummary.totalCards} Cards to Collection`
                    : addAllToCollection
                      ? `Bulk Insert Deck + ${previewSummary.totalCards} Cards`
                      : 'Import Commander Deck'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

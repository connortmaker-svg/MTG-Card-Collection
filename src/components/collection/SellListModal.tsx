import React, { useMemo, useState } from 'react';
import {
  X,
  DollarSign,
  Copy,
  Check,
  Download,
  ExternalLink,
  Layers,
  CheckSquare,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck } from '../../types';
import { computeUsedInRealDecks, formatUsd, isBasicLand } from '../../utils/mtg';

export type BuylistFormat = 'format1' | 'format2' | 'format3' | 'csv';

interface SellListModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  selectedIds: Set<string>;
  initialSource: 'unused' | 'selected';
  onClose: () => void;
  onClearSelection: () => void;
}

interface SellCandidate {
  id: string;
  card: CardData;
  sellQty: number;
  sellNonFoil: number;
  sellFoil: number;
  ownedTotal: number;
  inDecksQty: number;
  unitPrice: number;
  paidUnit: number | null;
}

function cleanFrontName(name: string): string {
  return (name || '').split(' // ')[0].trim();
}

export const SellListModal: React.FC<SellListModalProps> = ({
  open,
  collection,
  decks,
  selectedIds,
  initialSource,
  onClose,
  onClearSelection,
}) => {
  const [source, setSource] = useState<'unused' | 'selected'>(initialSource);
  const [format, setFormat] = useState<BuylistFormat>('format2');
  const [excludeBasics, setExcludeBasics] = useState(true);
  const [minPrice, setMinPrice] = useState<number>(0);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set());
  const [copied, setCopied] = useState(false);
  const [openedNotice, setOpenedNotice] = useState(false);

  const usedInDecks = useMemo(() => computeUsedInRealDecks(decks), [decks]);

  const candidates = useMemo<SellCandidate[]>(() => {
    const out: SellCandidate[] = [];
    for (const entry of Object.values(collection)) {
      const ownedTotal = (entry.quantity || 0) + (entry.foilQuantity || 0);
      if (ownedTotal <= 0) continue;

      const c = entry.card;
      const usedExact = usedInDecks.byPrintingId.get(c.id) || 0;
      const usedByName =
        (c.oracleId ? usedInDecks.byOracleId.get(c.oracleId) : undefined) ??
        usedInDecks.byNameLower.get((c.name || '').toLowerCase()) ??
        0;
      const inDecksQty = Math.max(usedExact, usedByName);
      const spareQty = Math.max(0, ownedTotal - inDecksQty);

      if (source === 'selected') {
        if (!selectedIds.has(c.id)) continue;
      } else {
        if (spareQty <= 0) continue;
      }

      if (excludeBasics && isBasicLand(c)) continue;

      const unitPrice =
        entry.quantity === 0 && entry.foilQuantity > 0
          ? c.priceUsdFoil ?? c.priceUsd ?? 0
          : c.priceUsd ?? c.priceUsdFoil ?? 0;

      if (minPrice > 0 && unitPrice < minPrice) continue;

      const sellQty = source === 'selected' ? (spareQty > 0 ? spareQty : ownedTotal) : spareQty;
      // Split spare quantity across non-foil first, then foil (for exact CSV export)
      const sellNonFoil = Math.min(entry.quantity || 0, sellQty);
      const sellFoil = Math.min(entry.foilQuantity || 0, Math.max(0, sellQty - sellNonFoil));

      out.push({
        id: c.id,
        card: c,
        sellQty,
        sellNonFoil,
        sellFoil,
        ownedTotal,
        inDecksQty,
        unitPrice,
        paidUnit:
          entry.purchasePriceUsd !== undefined && entry.purchasePriceUsd !== null
            ? entry.purchasePriceUsd
            : null,
      });
    }

    return out.sort(
      (a, b) =>
        b.unitPrice * b.sellQty - a.unitPrice * a.sellQty ||
        (a.card.name || '').localeCompare(b.card.name || '')
    );
  }, [collection, usedInDecks, source, selectedIds, excludeBasics, minPrice]);

  const activeCandidates = useMemo(
    () => candidates.filter((c) => !excludedIds.has(c.id)),
    [candidates, excludedIds]
  );

  // Merge quantities by clean card name for text formats, or emit exact Title,Edition,Foil,Quantity rows for CSV
  const mergedLines = useMemo(() => {
    if (format === 'csv') {
      const esc = (s: string) => `"${(s || '').replace(/"/g, '""')}"`;
      const rows = ['Title,Edition,Foil,Quantity'];
      for (const item of activeCandidates) {
        const title = esc(cleanFrontName(item.card.name));
        const edition = esc(item.card.setName || item.card.setCode);
        if (item.sellNonFoil > 0) {
          rows.push(`${title},${edition},false,${item.sellNonFoil}`);
        }
        if (item.sellFoil > 0) {
          rows.push(`${title},${edition},true,${item.sellFoil}`);
        }
        if (item.sellNonFoil === 0 && item.sellFoil === 0 && item.sellQty > 0) {
          rows.push(`${title},${edition},false,${item.sellQty}`);
        }
      }
      return rows;
    }

    const byName = new Map<string, number>();
    for (const item of activeCandidates) {
      const name = cleanFrontName(item.card.name);
      byName.set(name, (byName.get(name) || 0) + item.sellQty);
    }
    return [...byName.entries()].map(([name, qty]) => {
      if (format === 'format1') return name;
      if (format === 'format3') return `${qty}x ${name}`;
      return `${qty} ${name}`;
    });
  }, [activeCandidates, format]);

  const listText = useMemo(() => mergedLines.join('\n'), [mergedLines]);

  const totals = useMemo(() => {
    let copies = 0;
    let value = 0;
    for (const item of activeCandidates) {
      copies += item.sellQty;
      value += item.unitPrice * item.sellQty;
    }
    return { copies, unique: activeCandidates.length, value };
  }, [activeCandidates]);

  if (!open) return null;

  const copyText = async (txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  const handleCopy = async () => {
    if (!listText) return;
    await copyText(listText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadFile = () => {
    if (!listText) return;
    const isCsv = format === 'csv';
    const blob = new Blob([listText], {
      type: isCsv ? 'text/csv;charset=utf-8;' : 'text/plain;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const baseName = source === 'unused' ? 'sell-list-not-in-decks' : 'sell-list-selected';
    a.download = `${baseName}.${isCsv ? 'csv' : 'txt'}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenCardKingdomBuylist = async () => {
    if (!listText) return;
    await copyText(listText);
    setOpenedNotice(true);
    window.setTimeout(() => setOpenedNotice(false), 4500);
    window.open('https://www.cardkingdom.com/purchasing/buylist_builder', '_blank', 'noopener,noreferrer');
  };

  const toggleInclude = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[92vh] flex flex-col rounded-[3px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <DollarSign className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <h2 className="font-arena text-base sm:text-lg font-bold text-[#f3dc8f] tracking-wider truncate">
              SELL / BUYLIST BUILDER
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Row 1: Source Switcher + Filters + Summary */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSource('unused');
                  setExcludedIds(new Set());
                }}
                className={`px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer ${
                  source === 'unused' ? 'arena-btn-primary' : 'arena-btn-secondary'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                NOT IN ANY DECK
              </button>
              <button
                type="button"
                onClick={() => {
                  setSource('selected');
                  setExcludedIds(new Set());
                }}
                className={`px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer ${
                  source === 'selected' ? 'arena-btn-primary' : 'arena-btn-secondary'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                SELECTED CARDS ({selectedIds.size})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-[#2a1c0d]">
              <label className="flex items-center gap-1.5 cursor-pointer select-none font-semibold">
                <input
                  type="checkbox"
                  checked={excludeBasics}
                  onChange={(e) => setExcludeBasics(e.target.checked)}
                  className="accent-[#7a5428]"
                />
                Exclude Basic Lands
              </label>

              <select
                value={minPrice}
                onChange={(e) => setMinPrice(Number(e.target.value))}
                className="parch-input px-2.5 py-1.5 text-xs"
              >
                <option value={0}>Any Value</option>
                <option value={0.5}>$0.50+ Only</option>
                <option value={1}>$1.00+ Only</option>
                <option value={2}>$2.00+ Only</option>
                <option value={5}>$5.00+ Only</option>
              </select>

              <div className="parch-inset px-3 py-1.5 font-mono-num">
                <strong>{totals.copies}</strong> cards •{' '}
                <strong className="text-[#2f6e3a]">{formatUsd(totals.value)}</strong> est.
              </div>
            </div>
          </div>

          {/* Row 2: Format Picker (Buylist Format 1 / Format 2 / Format 3 / CSV) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {(
              [
                { id: 'format1', title: 'Format 1 (Name Only)', example: 'Sol Ring\nBirds of Paradise' },
                { id: 'format2', title: 'Format 2 (Qty + Name)', example: '2 Sol Ring\n1 Birds of Paradise' },
                { id: 'format3', title: 'Format 3 (Qtyx + Name)', example: '2x Sol Ring\n1x Birds of Paradise' },
                { id: 'csv', title: 'Buylist CSV (Exact Set + Foil)', example: '"Sol Ring","CMM",false,2\n"Sol Ring","CMM",true,1' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFormat(opt.id)}
                className={`p-3 rounded-[3px] border text-left transition-all cursor-pointer ${
                  format === opt.id
                    ? 'bg-[#fff7df] border-[#5a4012] ring-2 ring-[#c9a24a]'
                    : 'bg-[#fbf3dc]/75 border-[#a9874f] hover:bg-[#fff7df]'
                }`}
              >
                <div className="font-arena text-xs font-bold text-[#2a1606]">{opt.title}</div>
                <pre className="mt-1 text-[11px] font-mono-num text-[#5a4325] leading-snug whitespace-pre-wrap">
                  {opt.example}
                </pre>
              </button>
            ))}
          </div>

          {/* Row 3: Two-Column Split (Checkable Cards List | Copy-Ready Buylist Text) */}
          {candidates.length === 0 ? (
            <div className="parch-inset py-12 px-4 text-center space-y-2">
              <div className="font-arena text-base font-bold text-[#2a1606]">
                {source === 'selected'
                  ? 'No Cards Selected Yet'
                  : 'No Spare Cards Match These Filters'}
              </div>
              <p className="text-sm text-[#5a4325] max-w-md mx-auto">
                {source === 'selected'
                  ? 'Turn on "Select to Sell" in your Collection tab and click any cards you want to include, or switch to "Not in Any Deck" above.'
                  : 'All matching owned cards are currently used in your real decks (or filtered out by Basic Lands / Minimum Value).'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left: Checkable Card List */}
              <div className="lg:col-span-6 parch-inset p-3 flex flex-col gap-2 max-h-[380px]">
                <div className="flex items-center justify-between text-[11px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] border-b border-[#a9874f]/60 pb-1.5">
                  <span>
                    CARDS INCLUDED ({activeCandidates.length} / {candidates.length})
                  </span>
                  {excludedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setExcludedIds(new Set())}
                      className="text-[#2b5276] hover:underline cursor-pointer"
                    >
                      Check All
                    </button>
                  )}
                </div>
                <div className="overflow-y-auto space-y-1 pr-1 flex-1">
                  {candidates.map((item) => {
                    const checked = !excludedIds.has(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-[2px] border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#fbf3dc] border-[#a9874f] text-[#2a1c0d]'
                            : 'bg-[#e6d5ad]/40 border-transparent text-[#7c623d] line-through opacity-65'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleInclude(item.id)}
                            className="accent-[#7a5428] shrink-0"
                          />
                          <span className="font-mono-num font-bold text-[#7a5414] shrink-0">
                            {item.sellQty}×
                          </span>
                          <span className="font-semibold truncate">{item.card.name}</span>
                          <span className="font-mono-num text-[10px] text-[#5a4325] shrink-0">
                            ({item.card.setCode})
                          </span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0 font-mono-num">
                          {item.paidUnit !== null && (
                            <span className="text-[10px] text-[#2b5276] font-semibold">
                              Paid {formatUsd(item.paidUnit * item.sellQty)}
                            </span>
                          )}
                          <span className="font-bold text-[#2f6e3a]">
                            {formatUsd(item.unitPrice * item.sellQty)}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Right: Ready-to-Paste Buylist Text */}
              <div className="lg:col-span-6 flex flex-col gap-2.5">
                <textarea
                  readOnly
                  rows={13}
                  value={listText}
                  onFocus={(e) => e.currentTarget.select()}
                  className="parch-input w-full flex-1 p-3 text-xs font-mono-num leading-relaxed"
                />

                {openedNotice && (
                  <div className="rounded-[2px] bg-[#dcecd8] border border-[#2f6e3a] px-3 py-1.5 text-xs font-semibold text-[#1e4d26]">
                    Copied {totals.copies} card(s) to clipboard &amp; opened Card Kingdom Buylist — press{' '}
                    {/Mac|iPhone|iPad/i.test(navigator.userAgent) ? '⌘V' : 'Ctrl+V'}!
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopy}
                      disabled={!listText}
                      className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'COPIED!' : 'COPY LIST'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadFile}
                      disabled={!listText}
                      className="arena-btn-secondary px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {format === 'csv' ? 'DOWNLOAD .CSV' : 'DOWNLOAD .TXT'}
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenCardKingdomBuylist}
                      disabled={!listText}
                      className="arena-btn-cyan px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      CARD KINGDOM BUYLIST
                    </button>
                  </div>

                  {source === 'selected' && selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={onClearSelection}
                      className="text-xs font-semibold text-[#9e2a1e] hover:underline cursor-pointer"
                    >
                      Clear Selection
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

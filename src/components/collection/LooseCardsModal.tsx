import React, { useMemo, useState } from 'react';
import {
  X,
  Copy,
  Check,
  Download,
  FileText,
  Search,
  Layers,
  Table,
  Sparkles,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck } from '../../types';
import {
  computeLooseCollectionItems,
  formatUsd,
  getPrimaryCardType,
  isBasicLand,
  type LooseCardItem,
} from '../../utils/mtg';
import { normalizeCardNameKey } from '../../utils/synergyBuilder';

interface LooseCardsModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  onClose: () => void;
  onInspectCard: (card: CardData) => void;
}

type OutputMode = 'table' | 'plain' | 'detailed' | 'csv';

export const LooseCardsModal: React.FC<LooseCardsModalProps> = ({
  open,
  collection,
  decks,
  onClose,
  onInspectCard,
}) => {
  const [includeWhatIfDecks, setIncludeWhatIfDecks] = useState(false);
  const [excludeBasics, setExcludeBasics] = useState(false);
  const [mergePrintings, setMergePrintings] = useState(false);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [minPrice, setMinPrice] = useState<string>('0');
  const [sortBy, setSortBy] = useState<'name' | 'price' | 'qty' | 'set' | 'cmc'>('name');
  const [outputMode, setOutputMode] = useState<OutputMode>('table');
  const [copied, setCopied] = useState(false);

  const { items: rawLooseItems } = useMemo(
    () => computeLooseCollectionItems(collection, decks, includeWhatIfDecks),
    [collection, decks, includeWhatIfDecks]
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const minP = Number(minPrice) || 0;

    let list = rawLooseItems.filter((item) => {
      if (excludeBasics && isBasicLand(item.card)) return false;
      if (minP > 0 && item.unitPrice < minP) return false;
      if (typeFilter !== 'all') {
        const pt = getPrimaryCardType(item.card.typeLine);
        if (pt.toLowerCase() !== typeFilter) return false;
      }
      if (!q) return true;
      return (
        item.card.name.toLowerCase().includes(q) ||
        (item.card.setCode || '').toLowerCase().includes(q) ||
        (item.card.setName || '').toLowerCase().includes(q) ||
        (item.card.typeLine || '').toLowerCase().includes(q)
      );
    });

    if (mergePrintings) {
      const merged = new Map<string, LooseCardItem>();
      for (const item of list) {
        const key = item.card.oracleId || normalizeCardNameKey(item.card.name);
        const prev = merged.get(key);
        if (!prev) {
          merged.set(key, { ...item });
        } else {
          prev.ownedNormal += item.ownedNormal;
          prev.ownedFoil += item.ownedFoil;
          prev.ownedTotal += item.ownedTotal;
          prev.usedInDecks += item.usedInDecks;
          prev.looseNormal += item.looseNormal;
          prev.looseFoil += item.looseFoil;
          prev.looseTotal += item.looseTotal;
          prev.looseValue = Math.round((prev.looseValue + item.looseValue) * 100) / 100;
          prev.unitPrice = Math.max(prev.unitPrice, item.unitPrice);
        }
      }
      list = [...merged.values()];
    }

    return [...list].sort((a, b) => {
      if (sortBy === 'price') return b.looseValue - a.looseValue || b.unitPrice - a.unitPrice;
      if (sortBy === 'qty') return b.looseTotal - a.looseTotal || a.card.name.localeCompare(b.card.name);
      if (sortBy === 'set') {
        return (
          (a.card.setCode || '').localeCompare(b.card.setCode || '') ||
          a.card.name.localeCompare(b.card.name)
        );
      }
      if (sortBy === 'cmc') {
        return (a.card.cmc || 0) - (b.card.cmc || 0) || a.card.name.localeCompare(b.card.name);
      }
      return a.card.name.localeCompare(b.card.name);
    });
  }, [rawLooseItems, excludeBasics, minPrice, typeFilter, search, mergePrintings, sortBy]);

  const summary = useMemo(() => {
    let totalLooseCopies = 0;
    let totalLooseValue = 0;
    const uniqueNames = new Set<string>();
    for (const item of filteredItems) {
      totalLooseCopies += item.looseTotal;
      totalLooseValue += item.looseValue;
      uniqueNames.add(normalizeCardNameKey(item.card.name));
    }
    return {
      totalLooseCopies,
      rowCount: filteredItems.length,
      uniqueCardCount: uniqueNames.size,
      totalLooseValue: Math.round(totalLooseValue * 100) / 100,
    };
  }, [filteredItems]);

  const plainText = useMemo(() => {
    return filteredItems.map((item) => `${item.looseTotal} ${item.card.name}`).join('\n');
  }, [filteredItems]);

  const detailedText = useMemo(() => {
    const lines: string[] = [];
    for (const item of filteredItems) {
      const setTag = !mergePrintings && item.card.setCode
        ? ` (${item.card.setCode}) ${item.card.collectorNumber || ''}`.trimEnd()
        : '';
      if (!mergePrintings && item.looseNormal > 0 && item.looseFoil > 0) {
        lines.push(`${item.looseNormal} ${item.card.name}${setTag}`);
        lines.push(`${item.looseFoil} ${item.card.name}${setTag} *F*`);
      } else if (!mergePrintings && item.looseFoil > 0) {
        lines.push(`${item.looseFoil} ${item.card.name}${setTag} *F*`);
      } else {
        lines.push(`${item.looseTotal} ${item.card.name}${setTag}`);
      }
    }
    return lines.join('\n');
  }, [filteredItems, mergePrintings]);

  const csvText = useMemo(() => {
    const header = [
      'Loose Quantity',
      'Loose Non-Foil',
      'Loose Foil',
      'Total Owned',
      'Used In Decks',
      'Name',
      'Set Code',
      'Collector Number',
      'Rarity',
      'Type',
      'CMC',
      'Unit Price USD',
      'Loose Value USD',
    ];
    const rows = filteredItems.map((item) => [
      item.looseTotal,
      item.looseNormal,
      item.looseFoil,
      item.ownedTotal,
      item.usedInDecks,
      `"${item.card.name.replace(/"/g, '""')}"`,
      mergePrintings ? '' : item.card.setCode,
      mergePrintings ? '' : item.card.collectorNumber,
      item.card.rarity,
      `"${(item.card.typeLine || '').replace(/"/g, '""')}"`,
      item.card.cmc || 0,
      item.unitPrice.toFixed(2),
      item.looseValue.toFixed(2),
    ]);
    return [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }, [filteredItems, mergePrintings]);

  const activeExportText =
    outputMode === 'plain'
      ? plainText
      : outputMode === 'csv'
        ? csvText
        : detailedText;

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeExportText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownload = (format: 'txt' | 'csv') => {
    const content = format === 'csv' ? csvText : outputMode === 'plain' ? plainText : detailedText;
    const mime = format === 'csv' ? 'text/csv;charset=utf-8;' : 'text/plain;charset=utf-8;';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      format === 'csv'
        ? 'collection-not-in-decks.csv'
        : 'collection-not-in-decks.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-6xl max-h-[92dvh] flex flex-col rounded-[4px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 wood-bar flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                COLLECTION NOT IN DECKS (LOOSE CARDS LIST)
              </h2>
              <p className="text-[11px] text-[#e0cba0] truncate">
                Every spare copy in your collection not currently allocated to a deck — ready to browse, copy, or export
              </p>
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

        {/* Summary KPI Strip */}
        <div className="px-4 py-2.5 bg-[#f3e3bd] border-b border-[#a9874f] grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="parch-inset px-3 py-2">
            <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">Loose Copies</div>
            <div className="text-lg font-mono-num font-extrabold text-[#2a1606]">
              {summary.totalLooseCopies.toLocaleString()}
            </div>
          </div>
          <div className="parch-inset px-3 py-2">
            <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
              {mergePrintings ? 'Unique Cards' : 'Unique Printings'}
            </div>
            <div className="text-lg font-mono-num font-extrabold text-[#2b5276]">
              {summary.rowCount.toLocaleString()}
              {!mergePrintings && (
                <span className="text-[11px] font-normal text-[#5a4325] ml-1">
                  ({summary.uniqueCardCount} cards)
                </span>
              )}
            </div>
          </div>
          <div className="parch-inset px-3 py-2">
            <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">Loose Market Value</div>
            <div className="text-lg font-mono-num font-extrabold text-[#2f6e3a]">
              {formatUsd(summary.totalLooseValue)}
            </div>
          </div>
          <div className="parch-inset px-3 py-2 flex flex-col justify-center gap-1">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[#2a1606] cursor-pointer">
              <input
                type="checkbox"
                checked={includeWhatIfDecks}
                onChange={(e) => setIncludeWhatIfDecks(e.target.checked)}
              />
              Also exclude What-If decks
            </label>
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[#2a1606] cursor-pointer">
              <input
                type="checkbox"
                checked={excludeBasics}
                onChange={(e) => setExcludeBasics(e.target.checked)}
              />
              Hide Basic Lands
            </label>
          </div>
        </div>

        {/* Filter & Format Controls */}
        <div className="px-4 py-2.5 bg-[#ead9b1] border-b border-[#a9874f] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6e5018] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search loose cards..."
                className="parch-input pl-8 pr-2.5 py-1 text-xs w-44"
              />
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="parch-input px-2 py-1 text-xs"
            >
              <option value="all">All Types</option>
              <option value="creatures">Creatures</option>
              <option value="instants">Instants</option>
              <option value="sorceries">Sorceries</option>
              <option value="artifacts">Artifacts</option>
              <option value="enchantments">Enchantments</option>
              <option value="planeswalkers">Planeswalkers</option>
              <option value="lands">Lands</option>
            </select>

            <select
              value={minPrice}
              onChange={(e) => setMinPrice(e.target.value)}
              className="parch-input px-2 py-1 text-xs"
            >
              <option value="0">Any Price</option>
              <option value="0.5">≥ $0.50</option>
              <option value="1">≥ $1.00</option>
              <option value="2">≥ $2.00</option>
              <option value="5">≥ $5.00</option>
              <option value="10">≥ $10.00</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="parch-input px-2 py-1 text-xs"
            >
              <option value="name">Sort: Name (A–Z)</option>
              <option value="price">Sort: Value ↓</option>
              <option value="qty">Sort: Loose Qty ↓</option>
              <option value="cmc">Sort: Mana Value</option>
              <option value="set">Sort: Set Code</option>
            </select>

            <label className="flex items-center gap-1.5 text-xs font-semibold text-[#4a2c0c] cursor-pointer ml-1">
              <input
                type="checkbox"
                checked={mergePrintings}
                onChange={(e) => setMergePrintings(e.target.checked)}
              />
              Combine printings by name
            </label>
          </div>

          {/* View / Format Switcher */}
          <div className="flex rounded-[3px] bg-[#1f130a] border border-[#6e5018] p-0.5 text-[11px] font-arena font-bold">
            {(
              [
                { id: 'table' as OutputMode, label: 'Table', icon: <Table className="w-3 h-3" /> },
                { id: 'plain' as OutputMode, label: 'Plain List', icon: <FileText className="w-3 h-3" /> },
                { id: 'detailed' as OutputMode, label: 'Set + #', icon: <FileText className="w-3 h-3" /> },
                { id: 'csv' as OutputMode, label: 'CSV', icon: <FileText className="w-3 h-3" /> },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setOutputMode(m.id)}
                className={`px-2.5 py-1 rounded-[2px] flex items-center gap-1 cursor-pointer transition-colors ${
                  outputMode === m.id
                    ? 'bg-[#c9a24a] text-[#2a1c0d]'
                    : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                }`}
              >
                {m.icon}
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {filteredItems.length === 0 ? (
            <div className="parch-inset py-16 text-center text-sm italic text-[#5a4325]">
              No loose (not-in-deck) cards match your current filters.
            </div>
          ) : outputMode === 'table' ? (
            <div className="parch-inset overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#a9874f] bg-[#e6d5ad] font-arena text-[10px] uppercase tracking-wider text-[#4a2c0c]">
                    <th className="py-2 px-3">Card</th>
                    {!mergePrintings && <th className="py-2 px-2">Set</th>}
                    <th className="py-2 px-2">Type</th>
                    <th className="py-2 px-2 text-center">Loose</th>
                    <th className="py-2 px-2 text-center">In Decks</th>
                    <th className="py-2 px-2 text-center">Owned</th>
                    <th className="py-2 px-3 text-right">Loose Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#a9874f]/40">
                  {filteredItems.map((item) => (
                    <tr
                      key={`${item.card.id}-${mergePrintings ? 'm' : 'p'}`}
                      className="hover:bg-[#fff6dc] transition-colors"
                    >
                      <td className="py-1.5 px-3">
                        <button
                          type="button"
                          onClick={() => onInspectCard(item.card)}
                          className="flex items-center gap-2 text-left cursor-pointer group"
                        >
                          {(item.card.imageSmall || item.card.imageNormal) && (
                            <img
                              src={item.card.imageSmall || item.card.imageNormal}
                              alt={item.card.name}
                              loading="lazy"
                              className="w-7 h-10 rounded-[2px] object-cover border border-[#5c4318] shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold text-[#2a1606] group-hover:text-[#7a5414] group-hover:underline truncate">
                              {item.card.name}
                            </div>
                            {item.looseFoil > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-[#8a6518]">
                                <Sparkles className="w-2.5 h-2.5" />
                                {item.looseFoil} foil loose
                              </span>
                            )}
                          </div>
                        </button>
                      </td>
                      {!mergePrintings && (
                        <td className="py-1.5 px-2 font-mono-num text-[#7a5414] whitespace-nowrap">
                          {item.card.setCode} #{item.card.collectorNumber}
                        </td>
                      )}
                      <td className="py-1.5 px-2 text-[#5a4325] max-w-[200px] truncate">
                        {item.card.typeLine}
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono-num font-extrabold text-[#2f6e3a]">
                        ×{item.looseTotal}
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono-num text-[#5a4325]">
                        {item.usedInDecks > 0 ? `×${item.usedInDecks}` : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono-num text-[#2b5276] font-semibold">
                        ×{item.ownedTotal}
                      </td>
                      <td className="py-1.5 px-3 text-right font-mono-num font-bold text-[#2f6e3a] whitespace-nowrap">
                        {formatUsd(item.looseValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-xs text-[#5a4325]">
                {outputMode === 'plain'
                  ? 'Plain list format (1 Card Name) — great for Archidekt, Moxfield, EDHREC, or sharing.'
                  : outputMode === 'detailed'
                    ? 'Detailed format with exact Set Code, Collector #, and *F* foil tags.'
                    : 'CSV spreadsheet format with Loose Qty, Used In Decks, Owned, and Market Values.'}
              </div>
              <textarea
                readOnly
                value={activeExportText}
                rows={18}
                onFocus={(e) => e.currentTarget.select()}
                className="parch-input w-full p-3 font-mono-num text-xs leading-relaxed resize-y"
              />
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 py-3 wood-bar flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[#e0cba0]">
            Showing <strong className="text-[#f3dc8f]">{summary.totalLooseCopies.toLocaleString()}</strong> loose cards ({formatUsd(summary.totalLooseValue)})
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              disabled={filteredItems.length === 0}
              className="arena-btn-primary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'COPIED TO CLIPBOARD ✓' : `COPY ${outputMode === 'csv' ? 'CSV' : 'LIST'}`}
            </button>
            <button
              type="button"
              onClick={() => handleDownload('txt')}
              disabled={filteredItems.length === 0}
              className="arena-btn-cyan px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <Download className="w-3.5 h-3.5" />
              .TXT
            </button>
            <button
              type="button"
              onClick={() => handleDownload('csv')}
              disabled={filteredItems.length === 0}
              className="arena-btn-secondary px-3 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <Download className="w-3.5 h-3.5" />
              .CSV
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

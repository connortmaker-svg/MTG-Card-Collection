import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Search,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Copy,
  Check,
  Sparkles,
  Swords,
  Filter,
  Trash2,
  Layers,
  Eye,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck } from '../../types';
import { formatUsd, getDeckKind } from '../../utils/mtg';

interface BulkFindModalProps {
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  text: string;
  onChangeText: (next: string) => void;
  onClose: () => void;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onApplyToGrid: (matchedCardIds: Set<string>, rawText: string) => void;
}

interface ParsedQueryItem {
  key: string;
  rawLine: string;
  requestedQty: number;
  name: string;
  setCode?: string;
  collectorNumber?: string;
  isCodeLookup?: boolean;
}

type MatchStatus = 'owned' | 'partial' | 'missing';
type ResultFilter = 'all' | 'owned' | 'partial' | 'missing' | 'spare' | 'in_decks';

interface DeckUsage {
  deckId: string;
  deckName: string;
  qty: number;
}

interface BulkFindResult {
  query: ParsedQueryItem;
  status: MatchStatus;
  matchedEntries: CollectionEntry[];
  exactPrintingHit: boolean;
  ownedNonFoil: number;
  ownedFoil: number;
  ownedTotal: number;
  usedInPhysicalDecks: number;
  spareCount: number;
  deckUsages: DeckUsage[];
  missingQty: number;
  bestUnitPrice: number | null;
}

const SECTION_HEADER_RE =
  /^(?:commander|commanders|deck|main|maindeck|main deck|mainboard|sideboard|side|maybeboard|maybe|considering|companion|about|name)s?:?$/i;

const RARITY_TOKENS = new Set(['C', 'U', 'R', 'M', 'L', 'T', 'S', 'B', 'P']);
const LANG_TOKENS = new Set(['EN', 'JP', 'JA', 'DE', 'FR', 'IT', 'ES', 'PT', 'RU', 'KO', 'ZHS', 'ZHT', 'PH']);

function normalizeNameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`",.!?:]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCollectorCodeLine(line: string): { setCode: string; collectorNumber: string } | null {
  const cleaned = line
    .replace(/[\[\]\(\)•·|,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^([A-Za-z0-9]{3,5})[-/](0*\d+[a-z★†]?)$/i, '$1 $2');
  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length < 2 || tokens.length > 5) return null;

  let setCode: string | null = null;
  let collectorNum: string | null = null;
  let extra = 0;

  for (const tok of tokens) {
    const upper = tok.toUpperCase();
    const cnMatch = tok.match(/^#?0*(\d+)([a-z★†])?(?:\/\d+)?$/i);
    if (cnMatch && !collectorNum) {
      collectorNum = `${parseInt(cnMatch[1], 10)}${(cnMatch[2] || '').toLowerCase()}`;
      continue;
    }
    if (RARITY_TOKENS.has(upper) || LANG_TOKENS.has(upper)) continue;
    if (!setCode && /^[A-Z0-9]{3,5}$/.test(upper) && /[A-Z]/.test(upper)) {
      setCode = upper;
      continue;
    }
    extra++;
  }

  if (!setCode || !collectorNum || extra > 0) return null;
  return { setCode, collectorNumber: collectorNum };
}

function parseBulkFindLines(rawText: string): ParsedQueryItem[] {
  const merged = new Map<string, ParsedQueryItem>();

  for (const rawLine of rawText.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;
    if (SECTION_HEADER_RE.test(line)) continue;

    // Strip Archidekt / Moxfield category brackets, color tags, and foil markers
    line = line
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\^[^^]*\^/g, ' ')
      .replace(/\*[A-Za-z]+\*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!line) continue;

    let requestedQty = 1;
    const qtyMatch = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    if (qtyMatch) {
      requestedQty = Math.max(1, parseInt(qtyMatch[1], 10) || 1);
      line = qtyMatch[2].trim();
    }

    // Check if the remaining line is a pure bottom collector code (e.g. "EOE M 0255" or "CMR 472")
    const codeOnly = parseCollectorCodeLine(line);
    if (codeOnly) {
      const key = `code:${codeOnly.setCode}:${codeOnly.collectorNumber}`;
      const existing = merged.get(key);
      if (existing) {
        existing.requestedQty += requestedQty;
      } else {
        merged.set(key, {
          key,
          rawLine: rawLine.trim(),
          requestedQty,
          name: `${codeOnly.setCode} #${codeOnly.collectorNumber}`,
          setCode: codeOnly.setCode,
          collectorNumber: codeOnly.collectorNumber,
          isCodeLookup: true,
        });
      }
      continue;
    }

    // Parse optional trailing "(SET) 123" or "(SET)" printing hint
    let setCode: string | undefined;
    let collectorNumber: string | undefined;
    const printMatch = line.match(/^(.*?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+#?0*([A-Za-z0-9★†-]+))?\s*$/);
    if (printMatch && printMatch[1].trim()) {
      line = printMatch[1].trim();
      setCode = printMatch[2].toUpperCase();
      if (printMatch[3]) {
        const cn = printMatch[3].replace(/^0+(\d)/, '$1').toLowerCase();
        collectorNumber = cn;
      }
    }

    // Strip trailing "(F)" / "- Foil" hints
    line = line.replace(/\s*(?:\(foil\)|\(f\)|-\s*foil)\s*$/i, '').trim();
    if (!line) continue;

    const normKey = normalizeNameKey(line);
    const key = setCode
      ? `name:${normKey}|${setCode}|${collectorNumber || ''}`
      : `name:${normKey}`;

    const existing = merged.get(key);
    if (existing) {
      existing.requestedQty += requestedQty;
    } else {
      merged.set(key, {
        key,
        rawLine: rawLine.trim(),
        requestedQty,
        name: line,
        setCode,
        collectorNumber,
      });
    }
  }

  return [...merged.values()];
}

export const BulkFindModal: React.FC<BulkFindModalProps> = ({
  collection,
  decks,
  text: inputText,
  onChangeText: setInputText,
  onClose,
  onInspectCard,
  onApplyToGrid,
}) => {
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all');
  const [copiedKey, setCopiedKey] = useState<'owned' | 'missing' | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Build fast O(1) lookup indexes over the collection + physical deck usage map
  const lookupIndex = useMemo(() => {
    const byNormName = new Map<string, CollectionEntry[]>();
    const byFrontName = new Map<string, CollectionEntry[]>();
    const bySetCollector = new Map<string, CollectionEntry[]>();

    for (const entry of Object.values(collection)) {
      const total = (entry.quantity || 0) + (entry.foilQuantity || 0);
      if (total <= 0) continue;
      const c = entry.card;

      const fullKey = normalizeNameKey(c.name || '');
      if (fullKey) {
        if (!byNormName.has(fullKey)) byNormName.set(fullKey, []);
        byNormName.get(fullKey)!.push(entry);
      }

      if (c.name.includes(' // ')) {
        const frontKey = normalizeNameKey(c.name.split(' // ')[0]);
        if (frontKey) {
          if (!byFrontName.has(frontKey)) byFrontName.set(frontKey, []);
          byFrontName.get(frontKey)!.push(entry);
        }
      }

      if (c.setCode && c.collectorNumber) {
        const cn = String(c.collectorNumber).replace(/^0+(\d)/, '$1').toLowerCase();
        const scKey = `${c.setCode.toUpperCase()}:${cn}`;
        if (!bySetCollector.has(scKey)) bySetCollector.set(scKey, []);
        bySetCollector.get(scKey)!.push(entry);
      }
    }

    // Map each card name / oracleId to which Physical Decks currently contain it
    const physicalDecks = decks.filter((d) => getDeckKind(d) === 'collection');
    const deckUsageByOracle = new Map<string, Map<string, DeckUsage>>();
    const deckUsageByName = new Map<string, Map<string, DeckUsage>>();

    for (const deck of physicalDecks) {
      for (const dEntry of deck.cards || []) {
        if (dEntry.isMaybeboard) continue;
        const qty = dEntry.quantity || 1;
        const oId = dEntry.card.oracleId;
        if (oId) {
          if (!deckUsageByOracle.has(oId)) deckUsageByOracle.set(oId, new Map());
          const m = deckUsageByOracle.get(oId)!;
          const prev = m.get(deck.id);
          m.set(deck.id, { deckId: deck.id, deckName: deck.name, qty: (prev?.qty || 0) + qty });
        }
        const nKey = normalizeNameKey(dEntry.card.name || '');
        if (nKey) {
          if (!deckUsageByName.has(nKey)) deckUsageByName.set(nKey, new Map());
          const m = deckUsageByName.get(nKey)!;
          const prev = m.get(deck.id);
          m.set(deck.id, { deckId: deck.id, deckName: deck.name, qty: (prev?.qty || 0) + qty });
        }
      }
    }

    return { byNormName, byFrontName, bySetCollector, deckUsageByOracle, deckUsageByName };
  }, [collection, decks]);

  const parsedQueries = useMemo(() => parseBulkFindLines(inputText), [inputText]);

  const results: BulkFindResult[] = useMemo(() => {
    return parsedQueries.map((q) => {
      let matchedEntries: CollectionEntry[] = [];
      let exactPrintingHit = false;

      if (q.isCodeLookup && q.setCode && q.collectorNumber) {
        matchedEntries =
          lookupIndex.bySetCollector.get(`${q.setCode}:${q.collectorNumber}`) || [];
        exactPrintingHit = matchedEntries.length > 0;
      } else {
        const normKey = normalizeNameKey(q.name);
        const frontKey = q.name.includes(' // ')
          ? normalizeNameKey(q.name.split(' // ')[0])
          : normKey;

        const byExact = lookupIndex.byNormName.get(normKey) || [];
        const byFront = lookupIndex.byFrontName.get(frontKey) || [];
        const combinedMap = new Map<string, CollectionEntry>();
        for (const e of [...byExact, ...byFront]) {
          combinedMap.set(e.card.id, e);
        }
        matchedEntries = [...combinedMap.values()];

        if (q.setCode && matchedEntries.length > 0) {
          const targetSet = q.setCode.toUpperCase();
          const targetCn = q.collectorNumber;
          exactPrintingHit = matchedEntries.some((e) => {
            if (e.card.setCode.toUpperCase() !== targetSet) return false;
            if (!targetCn) return true;
            const eCn = String(e.card.collectorNumber || '').replace(/^0+(\d)/, '$1').toLowerCase();
            return eCn === targetCn;
          });
          // Sort exact printing matches first
          matchedEntries.sort((a, b) => {
            const aExact =
              a.card.setCode.toUpperCase() === targetSet &&
              (!targetCn ||
                String(a.card.collectorNumber || '').replace(/^0+(\d)/, '$1').toLowerCase() ===
                  targetCn);
            const bExact =
              b.card.setCode.toUpperCase() === targetSet &&
              (!targetCn ||
                String(b.card.collectorNumber || '').replace(/^0+(\d)/, '$1').toLowerCase() ===
                  targetCn);
            if (aExact !== bExact) return aExact ? -1 : 1;
            return b.quantity + b.foilQuantity - (a.quantity + a.foilQuantity);
          });
        }
      }

      let ownedNonFoil = 0;
      let ownedFoil = 0;
      let bestUnitPrice: number | null = null;
      const deckUsageMap = new Map<string, DeckUsage>();

      for (const e of matchedEntries) {
        ownedNonFoil += e.quantity || 0;
        ownedFoil += e.foilQuantity || 0;
        const unit =
          e.quantity > 0
            ? e.card.priceUsd ?? e.card.priceUsdFoil
            : e.card.priceUsdFoil ?? e.card.priceUsd;
        if (unit !== null && (bestUnitPrice === null || unit > bestUnitPrice)) {
          bestUnitPrice = unit;
        }
        const byOracle = e.card.oracleId
          ? lookupIndex.deckUsageByOracle.get(e.card.oracleId)
          : undefined;
        const byName = lookupIndex.deckUsageByName.get(normalizeNameKey(e.card.name));
        const src = byOracle || byName;
        if (src) {
          for (const [dId, usage] of src.entries()) {
            deckUsageMap.set(dId, usage);
          }
        }
      }

      const ownedTotal = ownedNonFoil + ownedFoil;
      const deckUsages = [...deckUsageMap.values()];
      const usedInPhysicalDecks = deckUsages.reduce((s, d) => s + d.qty, 0);
      const spareCount = Math.max(0, ownedTotal - usedInPhysicalDecks);
      const missingQty = Math.max(0, q.requestedQty - ownedTotal);

      const status: MatchStatus =
        ownedTotal >= q.requestedQty ? 'owned' : ownedTotal > 0 ? 'partial' : 'missing';

      return {
        query: q,
        status,
        matchedEntries,
        exactPrintingHit,
        ownedNonFoil,
        ownedFoil,
        ownedTotal,
        usedInPhysicalDecks,
        spareCount,
        deckUsages,
        missingQty,
        bestUnitPrice,
      };
    });
  }, [parsedQueries, lookupIndex]);

  const counts = useMemo(() => {
    let owned = 0;
    let partial = 0;
    let missing = 0;
    let spare = 0;
    let inDecks = 0;
    let totalRequestedCopies = 0;
    let totalFoundCopies = 0;
    let matchedMarketValue = 0;
    const matchedCardIds = new Set<string>();

    for (const r of results) {
      totalRequestedCopies += r.query.requestedQty;
      totalFoundCopies += Math.min(r.query.requestedQty, r.ownedTotal);
      if (r.status === 'owned') owned++;
      else if (r.status === 'partial') partial++;
      else missing++;
      if (r.spareCount > 0) spare++;
      if (r.usedInPhysicalDecks > 0) inDecks++;
      if (r.bestUnitPrice !== null && r.ownedTotal > 0) {
        matchedMarketValue += r.bestUnitPrice * Math.min(r.query.requestedQty, r.ownedTotal);
      }
      for (const e of r.matchedEntries) matchedCardIds.add(e.card.id);
    }

    return {
      total: results.length,
      owned,
      partial,
      missing,
      spare,
      inDecks,
      totalRequestedCopies,
      totalFoundCopies,
      matchedMarketValue,
      matchedCardIds,
      pct:
        totalRequestedCopies > 0
          ? Math.round((totalFoundCopies / totalRequestedCopies) * 100)
          : 0,
    };
  }, [results]);

  const displayedResults = useMemo(() => {
    switch (resultFilter) {
      case 'owned':
        return results.filter((r) => r.status === 'owned');
      case 'partial':
        return results.filter((r) => r.status === 'partial');
      case 'missing':
        return results.filter((r) => r.status === 'missing');
      case 'spare':
        return results.filter((r) => r.spareCount > 0);
      case 'in_decks':
        return results.filter((r) => r.usedInPhysicalDecks > 0);
      case 'all':
      default:
        return results;
    }
  }, [results, resultFilter]);

  const copyList = async (kind: 'owned' | 'missing') => {
    const lines: string[] = [];
    if (kind === 'owned') {
      for (const r of results) {
        if (r.ownedTotal <= 0) continue;
        const primary = r.matchedEntries[0]?.card;
        if (primary) {
          lines.push(
            `${Math.min(r.query.requestedQty, r.ownedTotal)} ${primary.name} (${primary.setCode}) ${primary.collectorNumber}`
          );
        }
      }
    } else {
      for (const r of results) {
        if (r.missingQty <= 0) continue;
        lines.push(`${r.missingQty} ${r.query.name}`);
      }
    }
    if (lines.length === 0) return;
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedKey(kind);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-5xl max-h-[92dvh] rounded-[4px] overflow-hidden flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Search className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                BULK FIND IN COLLECTION
              </h2>
              <p className="text-[11px] text-[#e0cba0] truncate">
                Paste any card list, decklist, or bottom codes to instantly check ownership, exact printings, spare copies &amp; Physical Deck locations.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#e0cba0] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
            aria-label="Close Bulk Find"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Input Section */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                Paste Card List (One per line — deck exports, quantities, or set codes supported)
              </label>
              {inputText.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setInputText('');
                    setResultFilter('all');
                  }}
                  className="text-xs text-[#752718] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear List
                </button>
              )}
            </div>
            <textarea
              rows={5}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={`1 Sol Ring\n1 Rhystic Study\n1x Arcane Signet (CMR) 297\n4 Lightning Bolt\nEOE M 0255`}
              className="parch-input w-full p-3 text-xs font-mono leading-relaxed"
              autoFocus
            />
          </div>

          {/* Summary KPI Strip + Action Bar */}
          {counts.total > 0 && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="parch-inset p-3 border border-[#a9874f]">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    Collection Match
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                    {counts.totalFoundCopies} / {counts.totalRequestedCopies}{' '}
                    <span className="text-xs font-semibold">({counts.pct}%)</span>
                  </div>
                  <div className="text-[11px] text-[#5a4325]">
                    {counts.owned} full • {counts.partial} partial • {counts.missing} missing
                  </div>
                </div>

                <div className="parch-inset p-3 border border-[#a9874f]">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    Spare in Binder
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#2b5276] mt-0.5">
                    {counts.spare}
                  </div>
                  <div className="text-[11px] text-[#5a4325]">
                    Card{counts.spare === 1 ? '' : 's'} free outside Physical Decks
                  </div>
                </div>

                <div className="parch-inset p-3 border border-[#a9874f]">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    In Physical Decks
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#7a5414] mt-0.5">
                    {counts.inDecks}
                  </div>
                  <div className="text-[11px] text-[#5a4325]">
                    Card{counts.inDecks === 1 ? '' : 's'} currently sleeved in decks
                  </div>
                </div>

                <div className="parch-inset p-3 border border-[#a9874f]">
                  <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                    Owned Value
                  </div>
                  <div className="text-xl font-mono-num font-bold text-[#2f6e3a] mt-0.5">
                    {formatUsd(counts.matchedMarketValue)}
                  </div>
                  <div className="text-[11px] text-[#5a4325]">
                    {counts.matchedCardIds.size} unique printing
                    {counts.matchedCardIds.size === 1 ? '' : 's'} matched
                  </div>
                </div>
              </div>

              {/* Filter Chips + Export/Grid Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', `All (${counts.total})`],
                      ['owned', `Owned (${counts.owned})`],
                      ...(counts.partial > 0 ? [['partial', `Partial (${counts.partial})`]] : []),
                      ['missing', `Missing (${counts.missing})`],
                      ['spare', `Spare (${counts.spare})`],
                      ['in_decks', `In Decks (${counts.inDecks})`],
                    ] as [ResultFilter, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setResultFilter(key)}
                      className={`px-2.5 py-1 rounded-[2px] text-xs font-arena font-bold cursor-pointer border transition-colors ${
                        resultFilter === key
                          ? 'bg-[#7a5428] text-[#f3dc8f] border-[#4a2c0c] shadow'
                          : 'bg-[#efe1be] text-[#4a2c0c] border-[#a9874f] hover:bg-[#e5d2a4]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {counts.matchedCardIds.size > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => copyList('owned')}
                        className="arena-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        {copiedKey === 'owned' ? (
                          <Check className="w-3.5 h-3.5 text-[#8ee69c]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedKey === 'owned' ? 'COPIED OWNED' : 'COPY OWNED'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onApplyToGrid(counts.matchedCardIds, inputText)}
                        className="arena-btn-primary px-3 py-1.5 text-[11px] flex items-center gap-1.5 cursor-pointer"
                        title="Filter your main Collection grid to show only these matched printings"
                      >
                        <Filter className="w-3.5 h-3.5" />
                        VIEW IN COLLECTION ({counts.matchedCardIds.size})
                      </button>
                    </>
                  )}
                  {counts.missing + counts.partial > 0 && (
                    <button
                      type="button"
                      onClick={() => copyList('missing')}
                      className="arena-btn-secondary px-2.5 py-1.5 text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === 'missing' ? (
                        <Check className="w-3.5 h-3.5 text-[#8ee69c]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'missing' ? 'COPIED MISSING' : 'COPY MISSING'}
                    </button>
                  )}
                </div>
              </div>

              {/* Results Table */}
              <div className="rounded-[3px] border border-[#8a682a] bg-[#fbf3dc] overflow-hidden">
                {displayedResults.length === 0 ? (
                  <div className="py-10 text-center text-sm italic text-[#5a4325]">
                    No cards in this filter bucket.
                  </div>
                ) : (
                  <div className="divide-y divide-[#c9b282]/70 max-h-[42dvh] overflow-y-auto">
                    {displayedResults.map((r) => {
                      const primary = r.matchedEntries[0]?.card;
                      return (
                        <div
                          key={r.query.key}
                          className={`p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors ${
                            r.status === 'owned'
                              ? 'bg-[#eef7ef]/60 hover:bg-[#e5f3e7]'
                              : r.status === 'partial'
                                ? 'bg-[#fdf5df]/80 hover:bg-[#faecc8]'
                                : 'bg-[#fbf3dc] hover:bg-[#f5e7c6]/70'
                          }`}
                        >
                          {/* Left: Status + Thumbnail + Name + Requested */}
                          <div className="flex items-start sm:items-center gap-3 min-w-0">
                            <div className="shrink-0 mt-0.5 sm:mt-0">
                              {r.status === 'owned' ? (
                                <CheckCircle2 className="w-5 h-5 text-[#2f6e3a]" />
                              ) : r.status === 'partial' ? (
                                <AlertCircle className="w-5 h-5 text-[#b8861d]" />
                              ) : (
                                <XCircle className="w-5 h-5 text-[#9e2a1e]" />
                              )}
                            </div>

                            {primary ? (
                              <button
                                type="button"
                                onClick={() => onInspectCard(primary, 'details')}
                                className="shrink-0 cursor-pointer group"
                                title="Inspect card stats & printings"
                              >
                                <img
                                  src={primary.imageSmall || primary.imageNormal}
                                  alt={primary.name}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-9 h-12 rounded-[3px] object-cover border border-[#6e5018] group-hover:scale-105 transition-transform"
                                />
                              </button>
                            ) : (
                              <div className="w-9 h-12 rounded-[3px] bg-[#e6d5ad] border border-dashed border-[#a9874f] flex items-center justify-center shrink-0">
                                <Layers className="w-4 h-4 text-[#8a682a]/60" />
                              </div>
                            )}

                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {primary ? (
                                  <button
                                    type="button"
                                    onClick={() => onInspectCard(primary, 'details')}
                                    className="font-semibold text-sm text-[#2a1606] hover:text-[#7a5414] hover:underline text-left cursor-pointer truncate"
                                  >
                                    {primary.name}
                                  </button>
                                ) : (
                                  <span className="font-semibold text-sm text-[#5a4325] truncate">
                                    {r.query.name}
                                  </span>
                                )}
                                <span className="text-[11px] font-mono-num px-1.5 py-0.5 rounded bg-[#e6d5ad] text-[#4a2c0c] border border-[#a9874f]">
                                  Need ×{r.query.requestedQty}
                                </span>
                                {r.query.setCode && (
                                  <span
                                    className={`text-[10px] font-mono-num px-1.5 py-0.5 rounded border ${
                                      r.exactPrintingHit
                                        ? 'bg-[#dff2e1] text-[#1d4a25] border-[#4f9a5d]'
                                        : 'bg-[#f6e3b0] text-[#5c3a08] border-[#b8861d]'
                                    }`}
                                  >
                                    {r.query.setCode}
                                    {r.query.collectorNumber ? ` #${r.query.collectorNumber}` : ''}
                                    {r.ownedTotal > 0 && !r.exactPrintingHit ? ' (alt print)' : ''}
                                  </span>
                                )}
                              </div>

                              {/* Owned Printings Chips */}
                              {r.matchedEntries.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {r.matchedEntries.map((me) => (
                                    <button
                                      key={me.card.id}
                                      type="button"
                                      onClick={() => onInspectCard(me.card, 'details')}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] bg-[#1f130a] text-[#f3dc8f] border border-[#6e5018] hover:border-[#f3dc8f] text-[10px] font-mono-num cursor-pointer"
                                      title={`Inspect ${me.card.name} (${me.card.setName})`}
                                    >
                                      <span>
                                        {me.card.setCode} #{me.card.collectorNumber}
                                      </span>
                                      {me.quantity > 0 && (
                                        <span className="text-[#a3f0ae] font-bold">
                                          ×{me.quantity}
                                        </span>
                                      )}
                                      {me.foilQuantity > 0 && (
                                        <span className="text-[#f3dc8f] font-bold inline-flex items-center">
                                          <Sparkles className="w-2.5 h-2.5 mr-0.5" />
                                          {me.foilQuantity}
                                        </span>
                                      )}
                                      <Eye className="w-2.5 h-2.5 opacity-70" />
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Physical Deck Locations */}
                              {r.deckUsages.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1 text-[11px] text-[#5a4325]">
                                  <Swords className="w-3 h-3 text-[#7a5414] shrink-0" />
                                  <span>In Physical Decks:</span>
                                  {r.deckUsages.map((du) => (
                                    <span
                                      key={du.deckId}
                                      className="px-1.5 py-0.5 rounded-[2px] bg-[#e6d5ad] text-[#2a1606] font-semibold text-[10px] border border-[#a9874f]"
                                    >
                                      {du.deckName} (×{du.qty})
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Right: Owned / Spare / Missing Summary */}
                          <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-1 shrink-0 pl-8 sm:pl-0">
                            {r.ownedTotal > 0 ? (
                              <>
                                <div className="flex items-center gap-1.5 font-mono-num text-xs">
                                  <span className="font-bold text-[#2f6e3a]">
                                    Own {r.ownedTotal}
                                  </span>
                                  {r.missingQty > 0 && (
                                    <span className="font-bold text-[#9e2a1e]">
                                      (Short {r.missingQty})
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 text-[11px] font-mono-num">
                                  <span
                                    className={
                                      r.spareCount > 0
                                        ? 'text-[#2b5276] font-bold'
                                        : 'text-[#7c623d]'
                                    }
                                  >
                                    {r.spareCount > 0
                                      ? `${r.spareCount} spare in binder`
                                      : 'All in decks'}
                                  </span>
                                  {r.bestUnitPrice !== null && (
                                    <span className="text-[#2f6e3a] font-semibold">
                                      {formatUsd(r.bestUnitPrice)}
                                    </span>
                                  )}
                                </div>
                              </>
                            ) : (
                              <span className="px-2 py-0.5 rounded-[2px] bg-[#f8d7d0] text-[#7a1d14] border border-[#9e2a1e]/60 font-arena text-[10px] font-bold uppercase">
                                Not Owned
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

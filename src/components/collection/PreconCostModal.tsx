import React, { useEffect, useMemo, useState } from 'react';
import { X, Package, Search, Loader2, Check, AlertCircle } from 'lucide-react';
import { api } from '../../api';
import type { CollectionEntry } from '../../types';
import { formatUsd } from '../../utils/mtg';

interface PreconCostModalProps {
  open: boolean;
  onClose: () => void;
  onApplied: (nextCollection: Record<string, CollectionEntry>, summaryText: string) => void;
}

interface PreconSummary {
  code: string;
  fileName: string;
  name: string;
  releaseDate: string;
  type: string;
}

interface MatchedCard {
  cardId: string;
  name: string;
  setCode: string;
  collectorNumber: string;
  preconCount: number;
  ownedCount: number;
  existingPaid: number | null;
  isBasicLand: boolean;
  matchType: string;
}

interface MatchResult {
  deckName: string;
  code: string;
  releaseDate: string;
  totalPreconCards: number;
  matched: MatchedCard[];
  unmatched: { name: string; count: number; setCode: string }[];
}

export const PreconCostModal: React.FC<PreconCostModalProps> = ({ open, onClose, onApplied }) => {
  const [precons, setPrecons] = useState<PreconSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const [selectedPrecon, setSelectedPrecon] = useState<PreconSummary | null>(null);
  const [matching, setMatching] = useState(false);
  const [matchResult, setMatchResult] = useState<MatchResult | null>(null);
  const [matchError, setMatchError] = useState<string | null>(null);

  const [totalCostInput, setTotalCostInput] = useState('');
  const [skipAlreadyPriced, setSkipAlreadyPriced] = useState(true);
  const [excludeBasics, setExcludeBasics] = useState(false);
  const [applying, setApplying] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingList(true);
    setListError(null);
    api
      .getPrecons()
      .then((res) => {
        if (!cancelled) setPrecons(res.decks || []);
      })
      .catch((err) => {
        if (!cancelled) setListError(err.message || 'Could not load Commander precons');
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const filteredPrecons = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return precons.slice(0, 80);
    return precons
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          (p.releaseDate || '').includes(q)
      )
      .slice(0, 80);
  }, [precons, search]);

  const eligibleCards = useMemo(() => {
    if (!matchResult) return [];
    return matchResult.matched.filter((m) => {
      if (skipAlreadyPriced && m.existingPaid !== null) return false;
      if (excludeBasics && m.isBasicLand) return false;
      return true;
    });
  }, [matchResult, skipAlreadyPriced, excludeBasics]);

  const eligibleCopies = useMemo(
    () => eligibleCards.reduce((sum, m) => sum + m.preconCount, 0),
    [eligibleCards]
  );

  const parsedTotalCost = useMemo(() => {
    const cleaned = totalCostInput.replace(/[$,\s]/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }, [totalCostInput]);

  const perCardCost = useMemo(() => {
    if (parsedTotalCost === null || eligibleCopies <= 0) return null;
    return Math.round((parsedTotalCost / eligibleCopies) * 100) / 100;
  }, [parsedTotalCost, eligibleCopies]);

  if (!open) return null;

  const handleSelectPrecon = async (precon: PreconSummary) => {
    setSelectedPrecon(precon);
    setMatching(true);
    setMatchError(null);
    setMatchResult(null);
    setShowUnmatched(false);
    try {
      const res = await api.matchPrecon(precon.fileName);
      setMatchResult({
        deckName: res.deckName,
        code: res.code,
        releaseDate: res.releaseDate,
        totalPreconCards: res.totalPreconCards,
        matched: res.matched,
        unmatched: res.unmatched,
      });
    } catch (err: unknown) {
      setMatchError(err instanceof Error ? err.message : 'Failed to match precon');
    } finally {
      setMatching(false);
    }
  };

  const handleApply = async () => {
    if (parsedTotalCost === null || eligibleCards.length === 0) return;
    setApplying(true);
    setMatchError(null);
    try {
      const res = await api.applyPreconCost(
        eligibleCards.map((c) => ({ cardId: c.cardId, preconCount: c.preconCount })),
        parsedTotalCost
      );
      onApplied(
        res.collection,
        `Applied ${formatUsd(parsedTotalCost)} across ${res.totalCopies} cards (${formatUsd(res.perCardCost)}/card) from ${matchResult?.deckName || 'Precon'}`
      );
      onClose();
    } catch (err: unknown) {
      setMatchError(err instanceof Error ? err.message : 'Could not apply precon cost');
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
        className="arena-panel-gold w-full max-w-5xl max-h-[92vh] flex flex-col rounded-[3px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 wood-bar flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Package className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <h2 className="font-arena text-base sm:text-lg font-bold text-[#f3dc8f] tracking-wider truncate">
              LOG PRECON COST — SPLIT EVENLY ACROSS COLLECTION
            </h2>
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
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Search & Pick Precon */}
          <div className="lg:col-span-5 flex flex-col gap-3 min-h-[300px]">
            <div className="text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
              1. CHOOSE A COMMANDER PRECON
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search precon name, set code, or year..."
                className="parch-input w-full pl-9 pr-3 py-2 text-sm"
              />
            </div>

            {loadingList ? (
              <div className="parch-inset flex-1 flex items-center justify-center gap-2 py-12 text-xs text-[#5a4325]">
                <Loader2 className="w-4 h-4 animate-spin" />
                Loading official Commander precons...
              </div>
            ) : listError ? (
              <div className="parch-inset p-4 text-xs text-[#9e2a1e] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {listError}
              </div>
            ) : (
              <div className="parch-inset p-2 flex-1 max-h-[420px] overflow-y-auto space-y-1">
                {filteredPrecons.length === 0 ? (
                  <div className="py-10 text-center text-xs italic text-[#5a4325]">
                    No Commander precons match "{search}".
                  </div>
                ) : (
                  filteredPrecons.map((p) => {
                    const active = selectedPrecon?.fileName === p.fileName;
                    return (
                      <button
                        key={p.fileName}
                        type="button"
                        onClick={() => handleSelectPrecon(p)}
                        className={`w-full text-left px-3 py-2 rounded-[2px] border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#fff7df] border-[#5a4012] ring-1 ring-[#c9a24a]'
                            : 'bg-[#fbf3dc]/70 border-[#a9874f]/60 hover:bg-[#fff7df]'
                        }`}
                      >
                        <div className="font-semibold text-sm text-[#2a1606] leading-tight">
                          {p.name}
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono-num text-[#5a4325] mt-0.5">
                          <span>{p.code}</span>
                          <span>{p.releaseDate}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Right: Match Preview & Cost Splitter */}
          <div className="lg:col-span-7 flex flex-col gap-3">
            <div className="text-xs font-arena font-bold uppercase tracking-wider text-[#4a2c0c]">
              2. MATCHED CARDS &amp; EVEN COST SPLIT
            </div>

            {!selectedPrecon ? (
              <div className="parch-inset flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
                <Package className="w-9 h-9 text-[#8a6518]" />
                <div className="font-arena text-sm font-bold text-[#2a1606]">
                  Select a Precon on the Left
                </div>
                <p className="text-xs text-[#5a4325] max-w-sm">
                  We'll match its full 100-card list against your current collection and split what you paid for the box evenly across every matched card.
                </p>
              </div>
            ) : matching ? (
              <div className="parch-inset flex-1 flex items-center justify-center gap-2 py-16 text-sm text-[#5a4325]">
                <Loader2 className="w-5 h-5 animate-spin text-[#7a5414]" />
                Matching {selectedPrecon.name} against your collection...
              </div>
            ) : matchError ? (
              <div className="parch-inset p-4 text-xs text-[#9e2a1e] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {matchError}
              </div>
            ) : matchResult ? (
              <div className="space-y-3">
                {/* Summary header */}
                <div className="parch-inset p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-arena text-base font-bold text-[#2a1606]">
                        {matchResult.deckName}
                      </div>
                      <div className="text-xs text-[#5a4325] font-mono-num">
                        Matched{' '}
                        <strong className="text-[#2f6e3a]">
                          {matchResult.matched.reduce((s, m) => s + m.preconCount, 0)}
                        </strong>{' '}
                        / {matchResult.totalPreconCards} cards in your collection (
                        {matchResult.matched.length} unique printings)
                      </div>
                    </div>

                    {matchResult.unmatched.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowUnmatched((v) => !v)}
                        className="text-xs font-semibold text-[#9e2a1e] hover:underline cursor-pointer"
                      >
                        {showUnmatched
                          ? 'Hide Unmatched'
                          : `${matchResult.unmatched.length} Not in Collection`}
                      </button>
                    )}
                  </div>

                  {/* Cost input + Toggles */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#a9874f]/60">
                    <div>
                      <label className="block text-[10px] font-arena font-bold uppercase tracking-wider text-[#4a2c0c] mb-1">
                        TOTAL PAID FOR PRECON (USD)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono-num font-bold text-[#5a4325]">
                          $
                        </span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={totalCostInput}
                          onChange={(e) => setTotalCostInput(e.target.value)}
                          placeholder="e.g. 44.99"
                          className="parch-input w-full pl-7 pr-3 py-2 text-sm font-mono-num font-bold"
                        />
                      </div>
                    </div>

                    <div className="flex flex-col justify-center gap-1.5 text-xs text-[#2a1c0d]">
                      <label className="flex items-center gap-2 cursor-pointer select-none font-semibold">
                        <input
                          type="checkbox"
                          checked={skipAlreadyPriced}
                          onChange={(e) => setSkipAlreadyPriced(e.target.checked)}
                          className="accent-[#7a5428]"
                        />
                        Keep singles that already have a paid price
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer select-none font-semibold">
                        <input
                          type="checkbox"
                          checked={excludeBasics}
                          onChange={(e) => setExcludeBasics(e.target.checked)}
                          className="accent-[#7a5428]"
                        />
                        Exclude Basic Lands from split
                      </label>
                    </div>
                  </div>

                  {/* Live Split Formula */}
                  <div className="rounded-[2px] bg-[#fbf3dc] border border-[#6e5018] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
                    <span className="text-[#5a4325]">
                      Will update <strong className="text-[#2a1606]">{eligibleCopies}</strong> card
                      {eligibleCopies === 1 ? '' : 's'} ({eligibleCards.length} printings)
                    </span>
                    <span className="font-bold text-[#2f6e3a] text-sm">
                      {perCardCost !== null
                        ? `${formatUsd(parsedTotalCost)} ÷ ${eligibleCopies} = ${formatUsd(perCardCost)} / card`
                        : 'Enter precon cost to preview split'}
                    </span>
                  </div>
                </div>

                {/* Optional Unmatched List */}
                {showUnmatched && matchResult.unmatched.length > 0 && (
                  <div className="rounded-[2px] bg-[#f8d7d0]/60 border border-[#9e2a1e]/50 p-3 max-h-36 overflow-y-auto text-xs space-y-1">
                    <div className="font-arena text-[10px] font-bold uppercase text-[#7a1d14]">
                      CARDS FROM THIS PRECON NOT FOUND IN YOUR COLLECTION:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {matchResult.unmatched.map((u, idx) => (
                        <span
                          key={`${u.name}-${idx}`}
                          className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#9e2a1e]/40 text-[#5a160e] text-[11px]"
                        >
                          {u.count}× {u.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Matched cards preview list */}
                <div className="parch-inset p-2.5 max-h-[210px] overflow-y-auto space-y-1">
                  {matchResult.matched.length === 0 ? (
                    <div className="py-8 text-center text-xs italic text-[#5a4325]">
                      None of the cards in this precon were found in your collection.
                    </div>
                  ) : (
                    matchResult.matched.map((m) => {
                      const skipped =
                        (skipAlreadyPriced && m.existingPaid !== null) ||
                        (excludeBasics && m.isBasicLand);
                      return (
                        <div
                          key={m.cardId}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1 rounded-[2px] border text-xs ${
                            skipped
                              ? 'bg-[#e6d5ad]/40 border-transparent text-[#7c623d] opacity-65'
                              : 'bg-[#fbf3dc] border-[#a9874f]/70 text-[#2a1c0d]'
                          }`}
                        >
                          <span className="truncate font-semibold">
                            <span className="font-mono-num text-[#7a5414] mr-1.5">
                              {m.preconCount}×
                            </span>
                            {m.name}{' '}
                            <span className="font-mono-num text-[10px] text-[#5a4325]">
                              ({m.setCode})
                            </span>
                          </span>
                          <span className="font-mono-num text-[11px] shrink-0">
                            {skipped ? (
                              m.existingPaid !== null ? (
                                `Kept ${formatUsd(m.existingPaid)}`
                              ) : (
                                'Basic skipped'
                              )
                            ) : perCardCost !== null ? (
                              <strong className="text-[#2f6e3a]">→ {formatUsd(perCardCost)}</strong>
                            ) : (
                              'Ready'
                            )}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
                  >
                    CANCEL
                  </button>
                  <button
                    type="button"
                    onClick={handleApply}
                    disabled={applying || parsedTotalCost === null || eligibleCards.length === 0}
                    className="arena-btn-primary px-5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {applying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    APPLY PRECON COST ({eligibleCopies} CARDS)
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};

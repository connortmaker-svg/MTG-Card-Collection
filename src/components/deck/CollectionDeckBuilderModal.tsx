import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  Crown,
  Search,
  FlaskConical,
  Layers,
  AlertTriangle,
  Check,
  Loader2,
  RotateCcw,
  Wand2,
  Eye,
  Shuffle,
} from 'lucide-react';
import type { CardData, CollectionEntry, CommanderDeck, DeckCardEntry } from '../../types';
import { ColorIdentityPips, ManaCost } from '../common/ManaCost';
import { formatUsd } from '../../utils/mtg';
import {
  buildOwnedCardPool,
  buildSynergisticWhatIfDeck,
  rankOwnedCommanders,
  SYNERGY_THEMES,
  type BuilderCardPoolMode,
  type BuiltDeckCard,
} from '../../utils/synergyBuilder';

interface CollectionDeckBuilderModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  onClose: () => void;
  onSaveWhatIfDeck: (payload: {
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => Promise<void>;
  onInspectCard: (card: CardData) => void;
}

const GROUP_ORDER: BuiltDeckCard['group'][] = [
  'Commander',
  'Core Synergy',
  'Ramp',
  'Card Draw',
  'Removal & Wipes',
  'Protection',
  'Lands',
];

export const CollectionDeckBuilderModal: React.FC<CollectionDeckBuilderModalProps> = ({
  open,
  collection,
  decks,
  onClose,
  onSaveWhatIfDeck,
  onInspectCard,
}) => {
  const [poolMode, setPoolMode] = useState<BuilderCardPoolMode>('all-owned');
  const [commanderSearch, setCommanderSearch] = useState('');
  const [selectedCommanderId, setSelectedCommanderId] = useState<string | null>(null);
  const [focusThemeId, setFocusThemeId] = useState<string>('');
  const [targetLands, setTargetLands] = useState<number>(36);
  const [padBasicLands, setPadBasicLands] = useState<boolean>(true);
  const [excludedCardIds, setExcludedCardIds] = useState<Set<string>>(() => new Set());
  const [activeGroupTab, setActiveGroupTab] = useState<'all' | BuiltDeckCard['group']>('all');
  const [deckNameInput, setDeckNameInput] = useState('');
  const [customNameEdited, setCustomNameEdited] = useState(false);
  const [saving, setSaving] = useState(false);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // 1. Build physical card pool according to chosen poolMode
  const ownedPool = useMemo(
    () => (open ? buildOwnedCardPool(collection, decks, poolMode) : []),
    [open, collection, decks, poolMode]
  );

  const poolTotalCopies = useMemo(
    () => ownedPool.reduce((s, item) => s + item.availableQty, 0),
    [ownedPool]
  );

  // 2. Rank every owned legal Commander by synergy with the chosen physical card pool
  const rankedCommanders = useMemo(
    () => (open ? rankOwnedCommanders(ownedPool) : []),
    [open, ownedPool]
  );

  // Auto-select top synergistic commander when opening or switching pool mode
  useEffect(() => {
    if (!open) return;
    if (rankedCommanders.length === 0) {
      setSelectedCommanderId(null);
      return;
    }
    const stillValid = rankedCommanders.some((r) => r.card.id === selectedCommanderId);
    if (!stillValid) {
      setSelectedCommanderId(rankedCommanders[0].card.id);
      setExcludedCardIds(new Set());
      setFocusThemeId('');
      setCustomNameEdited(false);
    }
  }, [open, rankedCommanders, selectedCommanderId]);

  const selectedRec = useMemo(
    () => rankedCommanders.find((r) => r.card.id === selectedCommanderId) || rankedCommanders[0] || null,
    [rankedCommanders, selectedCommanderId]
  );

  // 3. Generate the complete synergistic What-If deck live whenever options change!
  const builtDeck = useMemo(() => {
    if (!open || !selectedRec) return null;
    return buildSynergisticWhatIfDeck(selectedRec.card, ownedPool, {
      targetLands,
      focusThemeId: focusThemeId || null,
      padBasicLands,
      excludedCardIds,
    });
  }, [open, selectedRec, ownedPool, targetLands, focusThemeId, padBasicLands, excludedCardIds]);

  // Keep auto-suggested deck name fresh until the user manually edits it
  useEffect(() => {
    if (!builtDeck || customNameEdited) return;
    const primaryTheme = builtDeck.detectedThemes[0] || builtDeck.secondaryThemes[0];
    const shortCmdr = builtDeck.commander.name.split(',')[0].trim();
    setDeckNameInput(
      primaryTheme ? `What-If: ${shortCmdr} (${primaryTheme})` : `What-If: ${shortCmdr}`
    );
  }, [builtDeck?.commander.id, builtDeck?.detectedThemes[0], focusThemeId, customNameEdited]);

  const filteredCommanders = useMemo(() => {
    const q = commanderSearch.trim().toLowerCase();
    if (!q) return rankedCommanders;
    return rankedCommanders.filter(
      (r) =>
        r.card.name.toLowerCase().includes(q) ||
        r.card.typeLine.toLowerCase().includes(q) ||
        r.detectedThemes.some((t) => t.toLowerCase().includes(q)) ||
        r.colorIdentity.join('').toLowerCase().includes(q)
    );
  }, [rankedCommanders, commanderSearch]);

  const groupedCards = useMemo(() => {
    if (!builtDeck) return [];
    return GROUP_ORDER.map((group) => ({
      group,
      items: builtDeck.detailedCards.filter((d) => d.group === group),
    })).filter((g) => g.items.length > 0);
  }, [builtDeck]);

  const visibleGroups = useMemo(() => {
    if (activeGroupTab === 'all') return groupedCards;
    return groupedCards.filter((g) => g.group === activeGroupTab);
  }, [groupedCards, activeGroupTab]);

  const handleSave = async () => {
    if (!builtDeck || saving) return;
    setSaving(true);
    try {
      const poolDesc =
        poolMode === 'all-owned'
          ? 'all owned physical cards'
          : poolMode === 'unused-only'
            ? 'unused physical binder cards'
            : 'cards pooled from your physical Commander decks';
      const themesStr = [...builtDeck.detectedThemes, ...builtDeck.secondaryThemes]
        .slice(0, 3)
        .join(', ');
      const finalName = deckNameInput.trim() || `What-If: ${builtDeck.commander.name}`;
      await onSaveWhatIfDeck({
        name: finalName,
        description: `Auto-built synergistic What-If deck from ${poolDesc}${themesStr ? ` — Themes: ${themesStr}` : ''} (Synergy ${builtDeck.synergyScore}/100).`,
        coverArt: builtDeck.commander.artCrop || builtDeck.commander.imageNormal || '',
        cards: builtDeck.cards,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-black/82 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-6xl h-[100dvh] sm:h-auto sm:max-h-[94dvh] flex flex-col rounded-none sm:rounded-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 wood-bar pt-safe flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Wand2 className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                BUILD SYNERGISTIC WHAT-IF DECK FROM PHYSICAL CARDS
              </h2>
              <p className="text-[11px] text-[#e6d5ad] truncate">
                Analyzes your owned cards, ranks your best Commanders by theme &amp; tribal synergy, and builds a balanced 100-card What-If deck
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Pool & Builder Controls Bar */}
        <div className="px-4 sm:px-5 py-2.5 bg-[#e6d5ad] border-b border-[#8a682a] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#4a2c0c] mr-0.5">
              CARD POOL:
            </span>
            {(
              [
                { id: 'all-owned', label: 'All Owned Cards', tip: 'Use all physical cards in your Collection' },
                {
                  id: 'unused-only',
                  label: 'Unused Binder Only',
                  tip: 'Only use owned copies not currently in any Physical Deck',
                },
                {
                  id: 'physical-decks',
                  label: 'Physical Decks Pool',
                  tip: 'Remix & combine only cards currently inside your Physical Commander decks',
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.tip}
                onClick={() => {
                  setPoolMode(opt.id);
                  setExcludedCardIds(new Set());
                }}
                className={`px-2.5 py-1 rounded-[3px] text-[11px] font-arena font-bold border cursor-pointer transition-colors ${
                  poolMode === opt.id
                    ? 'bg-[#2b5276] text-white border-[#1d3c5c]'
                    : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#fff7df]'
                }`}
              >
                {opt.label}
              </button>
            ))}
            <span className="text-[11px] font-mono-num font-bold text-[#5a4325] ml-1">
              ({poolTotalCopies.toLocaleString()} cards)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
              <span className="font-arena uppercase text-[10px]">Lands:</span>
              <select
                value={targetLands}
                onChange={(e) => setTargetLands(Number(e.target.value))}
                className="parch-input px-1.5 py-0.5 text-xs font-mono-num font-bold"
              >
                <option value={34}>34</option>
                <option value={36}>36</option>
                <option value={37}>37</option>
                <option value={38}>38</option>
              </select>
            </label>

            <label className="flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c]">
              <span className="font-arena uppercase text-[10px]">Focus:</span>
              <select
                value={focusThemeId}
                onChange={(e) => setFocusThemeId(e.target.value)}
                className="parch-input px-2 py-0.5 text-xs max-w-[175px]"
              >
                <option value="">Auto (Commander Themes)</option>
                {SYNERGY_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>

            <label
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#4a2c0c] cursor-pointer select-none"
              title="If you haven't scanned enough basic land copies yet, pad extra copies of your owned basic land printing so the What-If list reaches 100 cards"
            >
              <input
                type="checkbox"
                checked={padBasicLands}
                onChange={(e) => setPadBasicLands(e.target.checked)}
                className="accent-[#2b5276]"
              />
              <span>Pad Basics</span>
            </label>
          </div>
        </div>

        {/* Main Body */}
        {rankedCommanders.length === 0 ? (
          <div className="flex-1 p-8 flex flex-col items-center justify-center text-center space-y-3">
            <Crown className="w-10 h-10 text-[#8a6518]" />
            <div className="font-arena text-lg font-bold text-[#2a1606]">
              No Legal Commanders Found in This Pool
            </div>
            <p className="text-sm text-[#5a4325] max-w-md">
              {poolMode === 'unused-only'
                ? 'All of your Legendary Creatures are currently assigned to Physical Decks. Switch the card pool above to "All Owned Cards" or "Physical Decks Pool" to theorycraft with them!'
                : poolMode === 'physical-decks'
                  ? 'You have no Physical Commander Decks yet. Switch to "All Owned Cards" or import/create a Physical Deck first.'
                  : 'Add at least one Legendary Creature to your Collection first so the builder can assemble a synergistic deck around it.'}
            </p>
            {poolMode !== 'all-owned' && (
              <button
                type="button"
                onClick={() => setPoolMode('all-owned')}
                className="arena-btn-primary px-4 py-2 text-xs cursor-pointer"
              >
                SWITCH TO ALL OWNED CARDS
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-0">
            {/* LEFT COLUMN: Ranked Owned Commanders */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#8a682a] bg-[#ead9b1]/60 flex flex-col lg:min-h-0">
              <div className="p-3 border-b border-[#a9874f]/70 space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                    <Crown className="w-4 h-4 text-[#8a6518]" />
                    OWNED COMMANDERS ({rankedCommanders.length})
                  </span>
                  {rankedCommanders.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const topPool = rankedCommanders.slice(0, Math.min(8, rankedCommanders.length));
                        const next =
                          topPool.find((r) => r.card.id !== selectedRec?.card.id) || topPool[0];
                        if (next) {
                          setSelectedCommanderId(next.card.id);
                          setExcludedCardIds(new Set());
                          setCustomNameEdited(false);
                        }
                      }}
                      title="Try another top synergistic commander from your collection"
                      className="px-2 py-0.5 rounded-[2px] bg-[#fbf3dc] hover:bg-[#fff7df] border border-[#a9874f] text-[10px] font-arena font-bold text-[#4a2c0c] flex items-center gap-1 cursor-pointer"
                    >
                      <Shuffle className="w-3 h-3" />
                      Next Best
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#7a5428] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={commanderSearch}
                    onChange={(e) => setCommanderSearch(e.target.value)}
                    placeholder="Filter commanders or themes..."
                    className="parch-input w-full pl-8 pr-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="p-2.5 space-y-1.5 max-h-60 lg:max-h-none lg:flex-1 overflow-y-auto">
                {filteredCommanders.slice(0, 80).map((rec, idx) => {
                  const isSel = selectedRec?.card.id === rec.card.id;
                  return (
                    <button
                      key={rec.card.id}
                      type="button"
                      onClick={() => {
                        setSelectedCommanderId(rec.card.id);
                        setExcludedCardIds(new Set());
                        setFocusThemeId('');
                        setCustomNameEdited(false);
                      }}
                      className={`w-full text-left p-2 rounded-[4px] border transition-all flex items-center gap-2.5 cursor-pointer ${
                        isSel
                          ? 'bg-[#2a1c0d] border-[#f3dc8f] text-[#f0e4c6] ring-1 ring-[#f3dc8f]'
                          : 'bg-[#fbf3dc] border-[#a9874f]/80 hover:border-[#6e5018] text-[#2a1606]'
                      }`}
                    >
                      <div className="w-10 h-14 rounded overflow-hidden border border-[#6e5018] bg-[#140c06] shrink-0">
                        {rec.card.imageSmall && (
                          <img
                            src={rec.card.imageSmall}
                            alt={rec.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold truncate">
                            {idx === 0 && !commanderSearch ? '★ ' : ''}
                            {rec.card.name}
                          </span>
                          <span
                            className={`px-1.5 py-0.2 rounded-[2px] text-[10px] font-mono-num font-bold shrink-0 ${
                              rec.recommendationScore >= 75
                                ? 'bg-[#2f6e3a] text-white'
                                : rec.recommendationScore >= 55
                                  ? 'bg-[#c9a24a] text-[#2a1c0d]'
                                  : 'bg-[#8a682a]/60 text-white'
                            }`}
                          >
                            {rec.recommendationScore}%
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <ColorIdentityPips colors={rec.colorIdentity} size="sm" />
                          <span
                            className={`text-[10px] font-mono-num ${
                              isSel ? 'text-[#e6d5ad]' : 'text-[#5a4325]'
                            }`}
                          >
                            {rec.synergyCardCount} syn • {rec.eligibleNonLandCount} pool
                          </span>
                        </div>
                        {rec.detectedThemes.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {rec.detectedThemes.slice(0, 2).map((t) => (
                              <span
                                key={t}
                                className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-semibold truncate max-w-[140px] ${
                                  isSel
                                    ? 'bg-[#3d2914] text-[#f3dc8f] border border-[#c9a24a]/50'
                                    : 'bg-[#e6d5ad] text-[#4a2c0c]'
                                }`}
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* RIGHT COLUMN: Live Generated Synergistic What-If Deck Preview */}
            {builtDeck && (
              <div className="lg:col-span-8 flex flex-col lg:min-h-0">
                {/* Summary & Save Bar */}
                <div className="p-3.5 sm:p-4 border-b border-[#a9874f] bg-[#fbf3dc] space-y-3 shrink-0">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <div className="flex-1 min-w-0">
                      <label className="block font-arena text-[9px] font-bold uppercase tracking-wider text-[#5a4325] mb-0.5">
                        WHAT-IF DECK NAME
                      </label>
                      <input
                        type="text"
                        value={deckNameInput}
                        onChange={(e) => {
                          setDeckNameInput(e.target.value);
                          setCustomNameEdited(true);
                        }}
                        className="parch-input w-full px-2.5 py-1.5 text-sm font-bold"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSave}
                      className="arena-btn-primary px-4 py-2.5 text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0 sm:mt-4 disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FlaskConical className="w-4 h-4" />
                      )}
                      {saving ? 'SAVING WHAT-IF...' : 'SAVE AS WHAT-IF DECK'}
                    </button>
                  </div>

                  {/* Key Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-mono-num">
                    <div className="rounded-[3px] bg-[#f0e4c6] border border-[#a9874f] px-2 py-1.5">
                      <div className="text-[9px] font-arena uppercase text-[#5a4325]">Cards</div>
                      <div
                        className={`text-sm font-black ${
                          builtDeck.totalCards === 100 ? 'text-[#2f6e3a]' : 'text-[#8a5a14]'
                        }`}
                      >
                        {builtDeck.totalCards} / 100
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#dff2e1] border border-[#2f6e3a] px-2 py-1.5">
                      <div className="text-[9px] font-arena uppercase text-[#1d4a25]">Synergy Score</div>
                      <div className="text-sm font-black text-[#1d4a25]">
                        {builtDeck.synergyScore} / 100
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#f0e4c6] border border-[#a9874f] px-2 py-1.5">
                      <div className="text-[9px] font-arena uppercase text-[#5a4325]">Avg Mana Value</div>
                      <div className="text-sm font-black text-[#2b5276]">
                        {builtDeck.avgCmc.toFixed(2)} MV
                      </div>
                    </div>
                    <div className="rounded-[3px] bg-[#f0e4c6] border border-[#a9874f] px-2 py-1.5">
                      <div className="text-[9px] font-arena uppercase text-[#5a4325]">Owned Value</div>
                      <div className="text-sm font-black text-[#2f6e3a]">
                        {formatUsd(builtDeck.estimatedValue)}
                      </div>
                    </div>
                  </div>

                  {/* Detected Themes + Role Breakdown */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#8a6518]" />
                      {builtDeck.detectedThemes.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded-[2px] bg-[#1d3c5c] text-[#e8f4ff] border border-[#9cc7ea] font-arena text-[10px] font-bold"
                        >
                          {t}
                        </span>
                      ))}
                      {builtDeck.secondaryThemes.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 rounded-[2px] bg-[#e6d5ad] text-[#4a2c0c] border border-[#a9874f] font-arena text-[10px] font-bold"
                          title="Strong secondary synergy cluster detected inside your physical card pool"
                        >
                          + {t}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono-num text-[10px] font-bold text-[#4a2c0c]">
                      <span>Synergy: {builtDeck.roleCounts.synergyPieces}</span>
                      <span>Ramp: {builtDeck.roleCounts.ramp}</span>
                      <span>Draw: {builtDeck.roleCounts.draw}</span>
                      <span>Removal: {builtDeck.roleCounts.removal}</span>
                      <span>Wipes: {builtDeck.roleCounts.wipes}</span>
                      <span>Lands: {builtDeck.roleCounts.lands}</span>
                    </div>
                  </div>

                  {builtDeck.warnings.length > 0 && (
                    <div className="space-y-1">
                      {builtDeck.warnings.map((w, i) => (
                        <div
                          key={i}
                          className="rounded-[2px] bg-[#f8e6c8] border border-[#b07d2b] px-2.5 py-1.5 text-[11px] font-semibold text-[#5a3208] flex items-start gap-1.5"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#9e2a1e]" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Group Filter Pills + Excluded Swaps Reset */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setActiveGroupTab('all')}
                        className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold border cursor-pointer ${
                          activeGroupTab === 'all'
                            ? 'bg-[#2a1c0d] text-[#f3dc8f] border-[#2a1c0d]'
                            : 'bg-[#f0e4c6] text-[#4a2c0c] border-[#a9874f]'
                        }`}
                      >
                        All ({builtDeck.totalCards})
                      </button>
                      {groupedCards.map((g) => {
                        const qty = g.items.reduce((s, x) => s + x.entry.quantity, 0);
                        return (
                          <button
                            key={g.group}
                            type="button"
                            onClick={() => setActiveGroupTab(g.group)}
                            className={`px-2 py-0.5 rounded-[2px] text-[10px] font-arena font-bold border cursor-pointer ${
                              activeGroupTab === g.group
                                ? 'bg-[#2a1c0d] text-[#f3dc8f] border-[#2a1c0d]'
                                : 'bg-[#f0e4c6] text-[#4a2c0c] border-[#a9874f]'
                            }`}
                          >
                            {g.group} ({qty})
                          </button>
                        );
                      })}
                    </div>

                    {excludedCardIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setExcludedCardIds(new Set())}
                        className="text-[11px] font-bold text-[#9e2a1e] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset {excludedCardIds.size} swap{excludedCardIds.size === 1 ? '' : 's'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Scrollable Deck Preview Cards */}
                <div className="p-3.5 sm:p-4 space-y-4 lg:flex-1 lg:overflow-y-auto bg-[#f0e4c6]/60">
                  {visibleGroups.map(({ group, items }) => {
                    const count = items.reduce((s, x) => s + x.entry.quantity, 0);
                    return (
                      <div key={group} className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
                            {group === 'Commander' ? (
                              <Crown className="w-3.5 h-3.5 text-[#8a6518]" />
                            ) : (
                              <Layers className="w-3.5 h-3.5 text-[#7a5428]" />
                            )}
                            {group} ({count})
                          </span>
                          <div className="flex-1 h-px bg-[#a9874f]/60" />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {items.map((item) => {
                            const c = item.entry.card;
                            const canSwap = group !== 'Commander' && group !== 'Lands';
                            return (
                              <div
                                key={`${c.id}-${group}`}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[3px] bg-[#fbf3dc] border border-[#a9874f]/75 hover:border-[#6e5018] transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(c)}
                                  className="flex items-center gap-2 min-w-0 text-left cursor-pointer flex-1"
                                >
                                  {c.imageSmall && (
                                    <img
                                      src={c.imageSmall}
                                      alt={c.name}
                                      loading="lazy"
                                      className="w-8 h-11 rounded object-cover border border-[#5c4318] shrink-0"
                                    />
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      {item.entry.quantity > 1 && (
                                        <span className="font-mono-num text-[11px] font-black text-[#2b5276] shrink-0">
                                          ×{item.entry.quantity}
                                        </span>
                                      )}
                                      <span className="text-xs font-bold text-[#2a1606] truncate">
                                        {c.name}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                      {c.manaCost && <ManaCost cost={c.manaCost} size="sm" />}
                                      {item.reasons.slice(0, 2).map((r) => (
                                        <span
                                          key={r}
                                          className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-semibold ${
                                            item.isPaddedBasic
                                              ? 'bg-[#f8e6c8] text-[#7a4508]'
                                              : item.synergyScore >= 14
                                                ? 'bg-[#dff2e1] text-[#1d4a25]'
                                                : 'bg-[#e6d5ad] text-[#4a2c0c]'
                                          }`}
                                        >
                                          {r}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                </button>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => onInspectCard(c)}
                                    title="Inspect card"
                                    className="p-1 rounded-[2px] text-[#5a4325] hover:bg-[#e6d5ad] cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                  {canSwap && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExcludedCardIds((prev) => new Set(prev).add(c.id))
                                      }
                                      title="Swap out this card and auto-fill with the next best synergistic card you own"
                                      className="px-1.5 py-0.5 rounded-[2px] border border-[#a9874f] bg-[#ead9b1] hover:bg-[#dec792] text-[10px] font-arena font-bold text-[#4a2c0c] cursor-pointer"
                                    >
                                      Swap
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Footer Action Bar */}
                <div className="px-4 py-2.5 wood-bar pb-safe flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="text-xs text-[#f0e4c6] flex items-center gap-1.5">
                    <Check className="w-4 h-4 text-[#9fe0a8] shrink-0" />
                    <span>
                      Saves as a <strong className="text-[#f3dc8f]">What-If Deck</strong> — your physical decks &amp; collection stay untouched!
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="arena-btn-secondary px-3 py-1.5 text-xs cursor-pointer"
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSave}
                      className="arena-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FlaskConical className="w-3.5 h-3.5" />
                      )}
                      {saving ? 'SAVING...' : 'SAVE AS WHAT-IF DECK'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

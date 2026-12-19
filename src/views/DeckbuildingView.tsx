import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Crown,
  FlaskConical,
  Gift,
  Hammer,
  Layers,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
  DeckKind,
  PreconDeconstructPlan,
  VaultData,
} from '../types';
import { ColorIdentityPips, ManaCost } from '../components/common/ManaCost';
import {
  allowsMultipleCopies,
  canBeCommander,
  formatUsd,
  getOwnershipSummary,
  getPrimaryCardType,
  isBasicLand,
  MANA_COLORS,
} from '../utils/mtg';
import {
  buildOwnedCardPool,
  classifyBuilderCardRoles,
  normalizeCardNameKey,
  rankOwnedCommanders,
  type CardRole,
} from '../utils/synergyBuilder';
import {
  autoFillCommanderDeck,
  extractCommanderSignals,
  scanCollectionForCommander,
  type ScannedCollectionMatch,
} from '../utils/commanderDeckbuilder';

const CollectionDeckBuilderModal = lazy(() =>
  import('../components/deck/CollectionDeckBuilderModal').then((m) => ({
    default: m.CollectionDeckBuilderModal,
  }))
);
const PreconDeconstructModal = lazy(() =>
  import('../components/deck/PreconDeconstructModal').then((m) => ({
    default: m.PreconDeconstructModal,
  }))
);

interface DeckbuildingViewProps {
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  cardMeta: Record<string, ArchidektCardMeta>;
  onInspectCard: (card: CardData, tab?: 'details' | 'printings') => void;
  onSaveBuiltDeck: (payload: {
    name: string;
    kind: DeckKind;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => Promise<CommanderDeck>;
  onSavePreconDeconstructDeck: (payload: {
    existingDeckId?: string | null;
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
    preconDeconstruct: PreconDeconstructPlan;
  }) => Promise<CommanderDeck>;
  onFinalizedPreconVault: (
    nextVault: VaultData,
    summaryText: string,
    deletedDeckId?: string | null
  ) => void;
}

type RoleFilter = 'all' | 'synergy' | 'ramp' | 'draw' | 'removal' | 'wipe' | 'protection' | 'land';

const ROLE_FILTER_CHIPS: { id: RoleFilter; label: string }[] = [
  { id: 'all', label: 'All Cards' },
  { id: 'synergy', label: 'Synergy Matches' },
  { id: 'ramp', label: 'Ramp' },
  { id: 'draw', label: 'Card Draw' },
  { id: 'removal', label: 'Removal' },
  { id: 'wipe', label: 'Board Wipes' },
  { id: 'protection', label: 'Protection' },
  { id: 'land', label: 'Lands' },
];

export const DeckbuildingView: React.FC<DeckbuildingViewProps> = ({
  collection,
  decks,
  cardMeta,
  onInspectCard,
  onSaveBuiltDeck,
  onSavePreconDeconstructDeck,
  onFinalizedPreconVault,
}) => {
  // Selected Commander & Active Draft Deck
  const [selectedCommander, setSelectedCommander] = useState<CardData | null>(null);
  const [deckName, setDeckName] = useState('');
  const [draftCards, setDraftCards] = useState<DeckCardEntry[]>([]);
  const [savingKind, setSavingKind] = useState<DeckKind | null>(null);
  const [builderNotice, setBuilderNotice] = useState<string | null>(null);

  // Step 1: Commander Picker State
  const [cmdSource, setCmdSource] = useState<'owned' | 'scryfall'>('owned');
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdColorFilter, setCmdColorFilter] = useState<string[]>([]);
  const [scryfallCmds, setScryfallCmds] = useState<CardData[]>([]);
  const [scryfallCmdLoading, setScryfallCmdLoading] = useState(false);
  const cmdTimerRef = useRef<number | null>(null);

  // Step 2: Workbench Pool Filters
  const [poolSource, setPoolSource] = useState<'collection' | 'scryfall'>('collection');
  const [poolSearch, setPoolSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const [looseOnly, setLooseOnly] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(80);

  // Scryfall Theorycraft Search inside Workbench
  const [sfQuery, setSfQuery] = useState('');
  const [sfResults, setSfResults] = useState<CardData[]>([]);
  const [sfLoading, setSfLoading] = useState(false);
  const sfTimerRef = useRef<number | null>(null);

  // Extra Power Tools (cleanly tucked into a single dropdown)
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const [autoBuilderOpen, setAutoBuilderOpen] = useState(false);
  const [preconDeconstructOpen, setPreconDeconstructOpen] = useState(false);

  useEffect(() => {
    if (!toolsOpen) return;
    const onClick = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setToolsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [toolsOpen]);

  // Rank owned commanders once per collection update
  const ownedCommanders = useMemo(() => {
    const pool = buildOwnedCardPool(collection, decks, 'all-owned');
    return rankOwnedCommanders(pool, { cardMeta });
  }, [collection, decks, cardMeta]);

  const filteredOwnedCommanders = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    return ownedCommanders.filter((rec) => {
      if (q) {
        const hay = `${rec.card.name} ${rec.card.typeLine} ${rec.card.oracleText} ${rec.detectedThemes.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (cmdColorFilter.length > 0) {
        const hasC = cmdColorFilter.includes('C');
        const wubrg = cmdColorFilter.filter((c) => c !== 'C');
        if (hasC && wubrg.length === 0) {
          if (rec.colorIdentity.length > 0) return false;
        } else if (!wubrg.every((col) => rec.colorIdentity.includes(col))) {
          return false;
        }
      }
      return true;
    });
  }, [ownedCommanders, cmdQuery, cmdColorFilter]);

  // Scryfall commander search when user switches to "Search Any Commander"
  useEffect(() => {
    if (selectedCommander || cmdSource !== 'scryfall') return;
    if (cmdTimerRef.current) window.clearTimeout(cmdTimerRef.current);
    cmdTimerRef.current = window.setTimeout(async () => {
      setScryfallCmdLoading(true);
      try {
        const parts: string[] = ['is:commander', 'f:commander'];
        if (cmdQuery.trim()) parts.push(cmdQuery.trim());
        if (cmdColorFilter.length > 0) {
          const hasC = cmdColorFilter.includes('C');
          const wubrg = cmdColorFilter.filter((c) => c !== 'C');
          if (hasC && wubrg.length === 0) parts.push('id:c');
          else if (wubrg.length > 0) parts.push(`id=${wubrg.join('').toLowerCase()}`);
        }
        const res = await api.searchCards({
          q: parts.join(' '),
          unique: 'cards',
          order: 'edhrec',
        });
        setScryfallCmds(res.data.filter((c) => canBeCommander(c)).slice(0, 36));
      } catch {
        setScryfallCmds([]);
      } finally {
        setScryfallCmdLoading(false);
      }
    }, 320);
    return () => {
      if (cmdTimerRef.current) window.clearTimeout(cmdTimerRef.current);
    };
  }, [selectedCommander, cmdSource, cmdQuery, cmdColorFilter]);

  // Scan the entire user's Collection whenever a Commander is chosen
  const scan = useMemo(() => {
    if (!selectedCommander) return null;
    return scanCollectionForCommander(selectedCommander, collection, decks, cardMeta);
  }, [selectedCommander, collection, decks, cardMeta]);

  // Scryfall color-identity search inside the Workbench for theorycrafting missing cards
  useEffect(() => {
    if (!selectedCommander || !scan || poolSource !== 'scryfall') return;
    if (sfTimerRef.current) window.clearTimeout(sfTimerRef.current);
    sfTimerRef.current = window.setTimeout(async () => {
      setSfLoading(true);
      try {
        const idClause =
          scan.signals.colorIdentity.length > 0
            ? `id<=${scan.signals.colorIdentity.join('').toLowerCase()}`
            : 'id:c';
        const parts = ['f:commander', idClause, '-is:digital'];
        if (sfQuery.trim()) {
          parts.push(sfQuery.trim());
        } else if (activeTagId) {
          const tag = scan.signals.tags.find((t) => t.id === activeTagId);
          if (tag) {
            const firstWord = tag.label.split(/[\s/&]+/)[0];
            if (firstWord && firstWord.length >= 3) parts.push(`o:"${firstWord}"`);
          }
        } else if (roleFilter === 'ramp') {
          parts.push('(o:"add {" OR o:"search your library for a" o:"land") mv<=3 -t:land');
        } else if (roleFilter === 'draw') {
          parts.push('o:"draw" mv<=4 -t:land');
        } else if (roleFilter === 'removal') {
          parts.push('(o:"destroy target" OR o:"exile target") mv<=3 -t:land');
        } else if (roleFilter === 'wipe') {
          parts.push('(o:"destroy all" OR o:"exile all") -t:land');
        } else if (roleFilter === 'land') {
          parts.push('t:land');
        }
        const res = await api.searchCards({
          q: parts.join(' '),
          unique: 'cards',
          order: 'edhrec',
        });
        setSfResults(res.data.slice(0, 48));
      } catch {
        setSfResults([]);
      } finally {
        setSfLoading(false);
      }
    }, 320);
    return () => {
      if (sfTimerRef.current) window.clearTimeout(sfTimerRef.current);
    };
  }, [selectedCommander, scan, poolSource, sfQuery, roleFilter, activeTagId]);

  const handleSelectCommander = (commander: CardData) => {
    const signals = extractCommanderSignals(commander);
    const primaryLabel = signals.tags[0]?.label;
    setSelectedCommander(commander);
    setDeckName(primaryLabel ? `${commander.name} (${primaryLabel})` : `${commander.name} Deck`);
    setDraftCards([
      {
        card: commander,
        quantity: 1,
        category: 'Commander',
        isCommander: true,
      },
    ]);
    setPoolSource('collection');
    setPoolSearch('');
    setRoleFilter('all');
    setActiveTagId(null);
    setVisibleLimit(80);
    setBuilderNotice(null);
  };

  // Live Draft Deck stats
  const draftSummary = useMemo(() => {
    let total = 0;
    let totalValue = 0;
    let unownedCount = 0;
    const inDeckNameQty = new Map<string, number>();
    const roleCounts: Record<CardRole, number> = {
      land: 0,
      ramp: 0,
      draw: 0,
      removal: 0,
      wipe: 0,
      protection: 0,
      tutor: 0,
      finisher: 0,
    };

    for (const entry of draftCards) {
      if (entry.isMaybeboard) continue;
      total += entry.quantity;
      totalValue += (entry.card.priceUsd || 0) * entry.quantity;
      const key = normalizeCardNameKey(entry.card.name);
      inDeckNameQty.set(key, (inDeckNameQty.get(key) || 0) + entry.quantity);
      const roles = classifyBuilderCardRoles(entry.card);
      for (const r of roles) roleCounts[r] += entry.quantity;

      const own = getOwnershipSummary(entry.card, collection);
      if (own.anyPrintingTotal < entry.quantity) {
        unownedCount += entry.quantity - own.anyPrintingTotal;
      }
    }

    return {
      total,
      remaining: Math.max(0, 100 - total),
      totalValue,
      unownedCount,
      inDeckNameQty,
      roleCounts,
    };
  }, [draftCards, collection]);

  // Filtered Collection Cards in the Workbench
  const filteredMatches = useMemo(() => {
    if (!scan) return [];
    const q = poolSearch.trim().toLowerCase();
    const sourceList: ScannedCollectionMatch[] =
      roleFilter === 'land' ? [...scan.matches.filter((m) => m.roles.includes('land')), ...scan.basicLands] : scan.matches;

    return sourceList.filter((m) => {
      if (looseOnly && m.looseQty <= 0) return false;
      if (activeTagId && !m.matchedTagIds.includes(activeTagId)) return false;
      if (roleFilter === 'synergy' && m.synergyScore < 16) return false;
      if (
        roleFilter !== 'all' &&
        roleFilter !== 'synergy' &&
        roleFilter !== 'land' &&
        !m.roles.includes(roleFilter)
      ) {
        return false;
      }
      if (q) {
        const hay = `${m.card.name} ${m.card.typeLine} ${m.card.oracleText} ${m.matchedLabels.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scan, poolSearch, roleFilter, activeTagId, looseOnly]);

  const addCardToDraft = (card: CardData) => {
    const key = normalizeCardNameKey(card.name);
    const multi = allowsMultipleCopies(card);
    setDraftCards((prev) => {
      const idx = prev.findIndex((e) => !e.isMaybeboard && normalizeCardNameKey(e.card.name) === key);
      if (idx !== -1) {
        if (!multi) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [
        ...prev,
        {
          card,
          quantity: 1,
          category: getPrimaryCardType(card.typeLine),
          isCommander: false,
        },
      ];
    });
  };

  const removeCardFromDraft = (card: CardData, removeAll = false) => {
    const key = normalizeCardNameKey(card.name);
    setDraftCards((prev) => {
      const out: DeckCardEntry[] = [];
      for (const e of prev) {
        if (e.isCommander) {
          out.push(e);
          continue;
        }
        if (normalizeCardNameKey(e.card.name) === key) {
          if (!removeAll && e.quantity > 1) {
            out.push({ ...e, quantity: e.quantity - 1 });
          }
          continue;
        }
        out.push(e);
      }
      return out;
    });
  };

  const handleAutoFill = () => {
    if (!scan) return;
    const res = autoFillCommanderDeck(draftCards, scan, {
      looseOnly,
      targetLands: 36,
      allowPadBasics: true,
    });
    setDraftCards(res.nextCards);
    if (res.addedCount > 0) {
      const extraNote = res.notes.length > 0 ? ` ${res.notes[0]}` : '';
      setBuilderNotice(
        `Added ${res.addedNonLands} spells & ${res.addedLands} lands to help complete your 100-card deck.${extraNote}`
      );
    } else if (res.notes.length > 0) {
      setBuilderNotice(res.notes[0]);
    }
  };

  const handleSave = async (kind: DeckKind) => {
    if (!selectedCommander || draftCards.length === 0) return;
    setSavingKind(kind);
    try {
      const tagText = scan?.signals.tags
        .slice(0, 4)
        .map((t) => t.label)
        .join(', ');
      await onSaveBuiltDeck({
        name: deckName.trim() || `${selectedCommander.name} Commander`,
        kind,
        description: tagText
          ? `Built in Commander Deckbuilder around ${selectedCommander.name} (${tagText}).`
          : `Built in Commander Deckbuilder around ${selectedCommander.name}.`,
        coverArt: selectedCommander.artCrop || selectedCommander.imageNormal || '',
        cards: draftCards,
      });
    } finally {
      setSavingKind(null);
    }
  };

  // Group current draft deck cleanly for the right-hand sidebar
  const groupedDraft = useMemo(() => {
    const groups: { label: string; entries: DeckCardEntry[] }[] = [
      { label: 'Commander', entries: [] },
      { label: 'Ramp', entries: [] },
      { label: 'Card Draw', entries: [] },
      { label: 'Removal & Wipes', entries: [] },
      { label: 'Creatures & Spells', entries: [] },
      { label: 'Lands', entries: [] },
    ];
    for (const e of draftCards) {
      if (e.isCommander) {
        groups[0].entries.push(e);
        continue;
      }
      const roles = classifyBuilderCardRoles(e.card);
      if (roles.has('land')) groups[5].entries.push(e);
      else if (roles.has('ramp')) groups[1].entries.push(e);
      else if (roles.has('draw')) groups[2].entries.push(e);
      else if (roles.has('removal') || roles.has('wipe')) groups[3].entries.push(e);
      else groups[4].entries.push(e);
    }
    return groups.filter((g) => g.entries.length > 0);
  }, [draftCards]);

  return (
    <div className="space-y-5">
      {/* Top Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-arena text-2xl font-black text-[#f3dc8f] flex items-center gap-2.5 tracking-wider drop-shadow-[0_1px_0_#000]">
            <Hammer className="w-6 h-6 text-[#c9a24a]" />
            COMMANDER DECKBUILDER
          </h1>
          <p className="text-sm text-[#e0cba0] mt-1">
            Pick any Commander to automatically scan your Collection for matching keywords, mechanics, and color-legal cards — then build or auto-fill to 100.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {selectedCommander && (
            <button
              type="button"
              onClick={() => {
                setSelectedCommander(null);
                setDraftCards([]);
                setBuilderNotice(null);
              }}
              className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Crown className="w-3.5 h-3.5 text-[#f3dc8f]" />
              Change Commander
            </button>
          )}

          {/* Extra Power Builders Dropdown */}
          <div className="relative" ref={toolsRef}>
            <button
              type="button"
              onClick={() => setToolsOpen((v) => !v)}
              className="arena-btn-secondary px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Wand2 className="w-3.5 h-3.5 text-[#f3dc8f]" />
              Quick Tools
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${toolsOpen ? 'rotate-180' : ''}`} />
            </button>
            {toolsOpen && (
              <div className="arena-panel-gold absolute right-0 top-full mt-2 w-72 p-1.5 z-50 space-y-1 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    setAutoBuilderOpen(true);
                  }}
                  className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-[#7a5414] mt-0.5 shrink-0" />
                  <div>
                    <div className="font-arena text-xs font-bold text-[#2a1606]">
                      Auto-Build Strongest Deck
                    </div>
                    <div className="text-[11px] text-[#5a4325]">
                      Let the optimizer build a 100-card deck by bracket &amp; salt
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    setPreconDeconstructOpen(true);
                  }}
                  className="w-full text-left px-3 py-2 rounded-[2px] hover:bg-[#e3c575] transition-colors flex items-start gap-2.5 cursor-pointer"
                >
                  <Gift className="w-4 h-4 text-[#2f6e3a] mt-0.5 shrink-0" />
                  <div>
                    <div className="font-arena text-xs font-bold text-[#2a1606]">
                      Precon Deconstruct &amp; Giveaway
                    </div>
                    <div className="text-[11px] text-[#5a4325]">
                      Keep cards from a precon and rebuild the rest to gift
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ================================================================= */}
      {/* STEP 1: CHOOSE A COMMANDER                                        */}
      {/* ================================================================= */}
      {!selectedCommander ? (
        <div className="space-y-4">
          <div className="arena-panel-gold p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-[3px] border border-[#6e5018] overflow-hidden bg-[#2a1606]">
                <button
                  type="button"
                  onClick={() => setCmdSource('owned')}
                  className={`px-3.5 py-2 font-arena text-xs font-bold tracking-wider cursor-pointer transition-colors ${
                    cmdSource === 'owned'
                      ? 'bg-[#c9a24a] text-[#2a1606]'
                      : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                  }`}
                >
                  My Commanders ({ownedCommanders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCmdSource('scryfall')}
                  className={`px-3.5 py-2 font-arena text-xs font-bold tracking-wider cursor-pointer transition-colors ${
                    cmdSource === 'scryfall'
                      ? 'bg-[#c9a24a] text-[#2a1606]'
                      : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                  }`}
                >
                  Search Any Commander
                </button>
              </div>

              {/* Color Identity Quick Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-arena font-bold text-[#5a4325] mr-1">COLORS:</span>
                {MANA_COLORS.map((c) => {
                  const active = cmdColorFilter.includes(c.code);
                  return (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() =>
                        setCmdColorFilter((prev) =>
                          prev.includes(c.code)
                            ? prev.filter((x) => x !== c.code)
                            : [...prev, c.code]
                        )
                      }
                      title={c.name}
                      className={`w-7 h-7 rounded-full font-arena text-xs font-black border-2 transition-all cursor-pointer ${
                        active
                          ? 'ring-2 ring-[#2a1606] scale-105'
                          : 'opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.bg, color: c.text, borderColor: c.border }}
                    >
                      {c.code}
                    </button>
                  );
                })}
                {cmdColorFilter.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCmdColorFilter([])}
                    className="text-xs text-[#7a5414] hover:underline ml-1 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={cmdQuery}
                onChange={(e) => setCmdQuery(e.target.value)}
                placeholder={
                  cmdSource === 'owned'
                    ? 'Filter your owned Commanders by name, keyword, or theme (e.g. "tokens", "proliferate", "dragon")...'
                    : 'Search any Commander-legal Legendary on Scryfall...'
                }
                className="parch-input w-full pl-9 pr-4 py-2 text-sm"
              />
            </div>
          </div>

          {/* Commander Grid */}
          {cmdSource === 'owned' ? (
            filteredOwnedCommanders.length === 0 ? (
              <div className="arena-panel py-14 px-6 text-center space-y-3">
                <Crown className="w-10 h-10 mx-auto text-[#8a6518]" />
                <div className="font-arena text-lg font-bold text-[#2a1606]">
                  No Matching Owned Commanders Found
                </div>
                <p className="text-sm text-[#5a4325] max-w-md mx-auto">
                  Switch to <strong>Search Any Commander</strong> to theorycraft around any Legendary creature, Vehicle, or Spacecraft using your current Collection!
                </p>
                <button
                  type="button"
                  onClick={() => setCmdSource('scryfall')}
                  className="arena-btn-primary px-4 py-2 text-xs cursor-pointer"
                >
                  Search Any Commander on Scryfall
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredOwnedCommanders.map((rec) => {
                  const sigs = extractCommanderSignals(rec.card);
                  return (
                    <div
                      key={rec.card.id}
                      onClick={() => handleSelectCommander(rec.card)}
                      className="rounded-[3px] overflow-hidden border-2 border-[#6e5018] hover:border-[#f3dc8f] bg-[#f0e4c6] shadow-lg cursor-pointer group flex flex-col transition-transform hover:-translate-y-0.5"
                    >
                      <div className="relative h-36 bg-[#1a1007] overflow-hidden">
                        {(rec.card.artCrop || rec.card.imageNormal) && (
                          <img
                            src={rec.card.artCrop || rec.card.imageNormal}
                            alt={rec.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                          />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-[#1a1007] via-[#1a1007]/45 to-transparent" />
                        <div className="absolute top-2 left-2 bg-[#1f130a]/90 px-2 py-0.5 rounded-[2px] border border-[#6e5018]">
                          <ColorIdentityPips colors={rec.colorIdentity} size="xs" />
                        </div>
                        <div className="absolute top-2 right-2 px-2 py-0.5 rounded-[2px] bg-[#2f6e3a]/95 text-white border border-[#9fe0a8] text-[10px] font-mono-num font-bold">
                          {rec.synergyCardCount} matches
                        </div>
                        <div className="absolute bottom-2 left-3 right-3">
                          <div className="font-arena text-sm font-bold text-[#f3dc8f] truncate drop-shadow">
                            {rec.card.name}
                          </div>
                          <div className="text-[11px] text-[#e0cba0] truncate">{rec.card.typeLine}</div>
                        </div>
                      </div>

                      <div className="p-3 flex-1 flex flex-col justify-between gap-2 bg-gradient-to-b from-[#f0e4c6] to-[#e0cba0]">
                        <div className="flex flex-wrap gap-1">
                          {sigs.tags.slice(0, 4).map((t) => (
                            <span
                              key={t.id}
                              className="px-1.5 py-0.5 rounded-[2px] text-[10px] font-semibold bg-[#fbf3dc] border border-[#a9874f] text-[#4a2c0c]"
                            >
                              {t.label}
                            </span>
                          ))}
                          {sigs.tags.length === 0 && (
                            <span className="text-[11px] italic text-[#5a4325]">
                              Open-ended Commander
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-[#a9874f]/50 text-[#5a4325]">
                          <span>
                            <strong className="text-[#2a1606]">{rec.eligibleNonLandCount}</strong> color-legal spells owned
                          </span>
                          <span className="font-arena font-bold text-[#7a5414] group-hover:underline">
                            Build →
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : scryfallCmdLoading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-[#f3dc8f]">
              <Loader2 className="w-7 h-7 animate-spin" />
              <span className="text-xs font-arena tracking-wider">SEARCHING COMMANDERS...</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
              {scryfallCmds.map((cmd) => {
                const sigs = extractCommanderSignals(cmd);
                const own = getOwnershipSummary(cmd, collection);
                return (
                  <div
                    key={cmd.id}
                    onClick={() => handleSelectCommander(cmd)}
                    className="rounded-[3px] overflow-hidden border border-[#6e5018] hover:border-[#f3dc8f] bg-[#f0e4c6] cursor-pointer group flex flex-col shadow-md"
                  >
                    <div className="relative aspect-[488/680] bg-[#140c06] overflow-hidden">
                      {cmd.imageNormal && (
                        <img
                          src={cmd.imageNormal}
                          alt={cmd.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                        />
                      )}
                      {own.anyPrintingTotal > 0 && (
                        <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-[2px] bg-[#2f6e3a]/95 text-white text-[9px] font-bold uppercase">
                          Owned
                        </span>
                      )}
                    </div>
                    <div className="p-2 space-y-1 bg-[#f0e4c6]">
                      <div className="font-arena text-xs font-bold text-[#2a1606] truncate">
                        {cmd.name}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {sigs.tags.slice(0, 2).map((t) => (
                          <span
                            key={t.id}
                            className="px-1 py-0.5 rounded-[2px] text-[9px] bg-[#fbf3dc] border border-[#a9874f] text-[#5a4325] truncate max-w-full"
                          >
                            {t.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* ================================================================= */
        /* STEP 2: COMMANDER WORKBENCH (COLLECTION SCAN + LIVE 100-CARD LIST)*/
        /* ================================================================= */
        scan && (
          <div className="space-y-4">
            {/* Selected Commander + Detected Keywords / Themes Strip */}
            <div className="arena-panel-gold p-4 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <img
                  src={selectedCommander.imageSmall || selectedCommander.imageNormal}
                  alt={selectedCommander.name}
                  onClick={() => onInspectCard(selectedCommander, 'details')}
                  className="w-16 sm:w-20 rounded-[5px] border border-[#6e5018] shadow cursor-pointer shrink-0"
                />
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <ColorIdentityPips colors={scan.signals.colorIdentity} size="md" />
                    <h2
                      onClick={() => onInspectCard(selectedCommander, 'details')}
                      className="font-arena text-lg sm:text-xl font-black text-[#2a1606] cursor-pointer hover:text-[#7a5414]"
                    >
                      {selectedCommander.name}
                    </h2>
                    <span className="text-xs font-mono-num px-2 py-0.5 rounded-[2px] bg-[#e5f3e2] border border-[#2f6e3a]/60 text-[#1e4d26] font-bold">
                      {scan.stats.totalLegalUnique} color-legal cards owned ({scan.stats.synergyMatchCount} synergy matches)
                    </span>
                  </div>

                  {/* Clickable Detected Keywords / Mechanics / Themes */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-arena font-bold text-[#5a4325] uppercase tracking-wider">
                      Detected Mechanics:
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTagId(null)}
                      className={`px-2 py-0.5 rounded-[2px] text-[11px] font-semibold border cursor-pointer transition-colors ${
                        activeTagId === null
                          ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                          : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#f0dba8]'
                      }`}
                    >
                      All
                    </button>
                    {scan.signals.tags.map((tag) => {
                      const active = activeTagId === tag.id;
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => setActiveTagId(active ? null : tag.id)}
                          className={`px-2 py-0.5 rounded-[2px] text-[11px] font-semibold border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#2f6e3a] text-white border-[#1e4d26]'
                              : tag.kind === 'theme'
                                ? 'bg-[#f6e3b0] text-[#4a2c0c] border-[#8a6518] hover:bg-[#edd28a]'
                                : tag.kind === 'tribe'
                                  ? 'bg-[#dce8f5] text-[#1d3c5c] border-[#2b5276] hover:bg-[#c8ddf2]'
                                  : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#f0dba8]'
                          }`}
                        >
                          {tag.label}
                        </button>
                      );
                    })}
                    {scan.signals.tags.length === 0 && (
                      <span className="text-xs italic text-[#5a4325]">
                        No specific keywords detected — showing all color-legal cards ranked by Commander staples &amp; roles.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {builderNotice && (
              <div className="rounded-[3px] bg-[#e5f3e2] border border-[#2f6e3a] px-4 py-2.5 text-xs text-[#1e4d26] flex items-center justify-between gap-3">
                <span className="font-semibold">{builderNotice}</span>
                <button
                  type="button"
                  onClick={() => setBuilderNotice(null)}
                  className="text-[#1e4d26] hover:text-black cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Main 2-Column Workbench */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* LEFT: Available Color-Legal Collection / Scryfall Pool */}
              <div className="lg:col-span-8 space-y-3">
                <div className="arena-panel p-3.5 space-y-3">
                  {/* Source Tabs + Loose Toggle */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="inline-flex rounded-[3px] border border-[#6e5018] overflow-hidden bg-[#2a1606]">
                      <button
                        type="button"
                        onClick={() => setPoolSource('collection')}
                        className={`px-3 py-1.5 font-arena text-xs font-bold tracking-wider cursor-pointer ${
                          poolSource === 'collection'
                            ? 'bg-[#c9a24a] text-[#2a1606]'
                            : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                        }`}
                      >
                        My Collection ({scan.stats.totalLegalUnique})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPoolSource('scryfall')}
                        className={`px-3 py-1.5 font-arena text-xs font-bold tracking-wider cursor-pointer ${
                          poolSource === 'scryfall'
                            ? 'bg-[#2b5276] text-[#eef6ff]'
                            : 'text-[#f0e4c6] hover:text-[#f3dc8f]'
                        }`}
                      >
                        Search Scryfall (Theorycraft)
                      </button>
                    </div>

                    {poolSource === 'collection' && (
                      <label className="flex items-center gap-2 text-xs font-semibold text-[#2a1606] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={looseOnly}
                          onChange={(e) => setLooseOnly(e.target.checked)}
                          className="accent-[#2f6e3a] w-4 h-4"
                        />
                        <span>Loose cards only ({scan.stats.looseLegalUnique} not in Physical Decks)</span>
                      </label>
                    )}
                  </div>

                  {/* Search + Role Filter Pills */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={poolSource === 'collection' ? poolSearch : sfQuery}
                      onChange={(e) =>
                        poolSource === 'collection'
                          ? setPoolSearch(e.target.value)
                          : setSfQuery(e.target.value)
                      }
                      placeholder={
                        poolSource === 'collection'
                          ? 'Filter matching cards in your Collection by name, type, or keyword...'
                          : 'Search Scryfall (automatically filtered to this Commander’s color identity)...'
                      }
                      className="parch-input w-full pl-9 pr-4 py-1.5 text-sm"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {ROLE_FILTER_CHIPS.map((chip) => {
                      const active = roleFilter === chip.id;
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => {
                            setRoleFilter(chip.id);
                            setVisibleLimit(80);
                          }}
                          className={`px-2.5 py-1 rounded-[2px] text-xs font-semibold border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#2a1606] text-[#f3dc8f] border-[#6e5018]'
                              : 'bg-[#fbf3dc] text-[#4a2c0c] border-[#a9874f] hover:bg-[#f0dba8]'
                          }`}
                        >
                          {chip.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Card Results List */}
                {poolSource === 'collection' ? (
                  filteredMatches.length === 0 ? (
                    <div className="arena-panel py-12 px-6 text-center space-y-2">
                      <Layers className="w-8 h-8 mx-auto text-[#8a6518]" />
                      <div className="font-arena text-base font-bold text-[#2a1606]">
                        No Owned Cards Match These Filters
                      </div>
                      <p className="text-xs text-[#5a4325]">
                        Try clearing a keyword or role filter, turning off &ldquo;Loose cards only&rdquo;, or switching to <strong>Search Scryfall</strong>.
                      </p>
                    </div>
                  ) : (
                    <div className="felt-table p-3 sm:p-4 space-y-2">
                      <div className="flex items-center justify-between text-xs text-[#e0cba0] px-1">
                        <span>
                          Showing{' '}
                          <strong className="text-[#f3dc8f]">
                            {Math.min(visibleLimit, filteredMatches.length)}
                          </strong>{' '}
                          of <strong className="text-[#f3dc8f]">{filteredMatches.length}</strong>{' '}
                          color-legal cards sorted by synergy
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {filteredMatches.slice(0, visibleLimit).map((m) => {
                          const key = normalizeCardNameKey(m.card.name);
                          const inDeckQty = draftSummary.inDeckNameQty.get(key) || 0;
                          const multi = allowsMultipleCopies(m.card);
                          return (
                            <div
                              key={m.card.id}
                              className={`rounded-[3px] p-2.5 border flex items-start gap-2.5 transition-colors ${
                                inDeckQty > 0
                                  ? 'bg-[#e5f3e2] border-[#2f6e3a]'
                                  : 'bg-[#fbf3dc] border-[#8a682a] hover:bg-[#fff8e6]'
                              }`}
                            >
                              <img
                                src={m.card.imageSmall || m.card.imageNormal}
                                alt={m.card.name}
                                loading="lazy"
                                onClick={() => onInspectCard(m.card, 'details')}
                                className="w-12 h-[67px] rounded-[4px] object-cover border border-[#6e5018] cursor-pointer shrink-0"
                              />
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-start justify-between gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onInspectCard(m.card, 'details')}
                                    className="font-arena text-xs font-bold text-[#2a1606] hover:text-[#7a5414] truncate text-left cursor-pointer"
                                  >
                                    {m.card.name}
                                  </button>
                                  <ManaCost cost={m.card.manaCost} size="xs" />
                                </div>

                                <div className="text-[11px] text-[#5a4325] truncate">
                                  {m.card.typeLine}
                                </div>

                                {/* Matched Keywords / Themes / Roles */}
                                <div className="flex flex-wrap gap-1">
                                  {m.matchedLabels.slice(0, 3).map((lbl) => (
                                    <span
                                      key={lbl}
                                      className="px-1.5 py-0.2 rounded-[2px] text-[10px] font-bold bg-[#f6e3b0] border border-[#b8861d] text-[#4a2c0c]"
                                    >
                                      {lbl}
                                    </span>
                                  ))}
                                  {m.roles
                                    .filter((r) => r !== 'land')
                                    .slice(0, 2)
                                    .map((r) => (
                                      <span
                                        key={r}
                                        className="px-1.5 py-0.2 rounded-[2px] text-[10px] font-semibold bg-[#dce8f5] border border-[#2b5276]/50 text-[#1d3c5c] capitalize"
                                      >
                                        {r}
                                      </span>
                                    ))}
                                </div>

                                {/* Availability + Action */}
                                <div className="flex items-center justify-between gap-2 pt-1">
                                  <span className="text-[10px] font-semibold truncate">
                                    {m.looseQty > 0 ? (
                                      <span className="text-[#2f6e3a]">
                                        Loose ×{m.looseQty}
                                      </span>
                                    ) : m.usedInPhysicalDecks.length > 0 ? (
                                      <span className="text-[#8a5a10]" title={m.usedInPhysicalDecks.join(', ')}>
                                        In: {m.usedInPhysicalDecks[0]}
                                        {m.usedInPhysicalDecks.length > 1 ? ` +${m.usedInPhysicalDecks.length - 1}` : ''}
                                      </span>
                                    ) : (
                                      <span className="text-[#5a4325]">Owned ×{m.ownedQty}</span>
                                    )}
                                  </span>

                                  {inDeckQty > 0 && !multi ? (
                                    <button
                                      type="button"
                                      onClick={() => removeCardFromDraft(m.card, true)}
                                      className="px-2 py-0.5 rounded-[2px] bg-[#2f6e3a] hover:bg-[#9e2a1e] text-white text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer shrink-0"
                                      title="Click to remove from deck"
                                    >
                                      <Check className="w-3 h-3" />
                                      In Deck
                                    </button>
                                  ) : (
                                    <div className="flex items-center gap-1 shrink-0">
                                      {inDeckQty > 0 && multi && (
                                        <span className="text-[10px] font-mono-num font-bold text-[#2f6e3a] mr-0.5">
                                          ×{inDeckQty}
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => addCardToDraft(m.card)}
                                        className="px-2.5 py-0.5 rounded-[2px] bg-[#c9a24a] hover:bg-[#dfba62] text-[#2a1606] border border-[#6e5018] text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                                      >
                                        <Plus className="w-3 h-3" />
                                        Add
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {filteredMatches.length > visibleLimit && (
                        <div className="pt-2 text-center">
                          <button
                            type="button"
                            onClick={() => setVisibleLimit((v) => v + 80)}
                            className="arena-btn-secondary px-4 py-1.5 text-xs cursor-pointer"
                          >
                            Show More ({filteredMatches.length - visibleLimit} remaining)
                          </button>
                        </div>
                      )}
                    </div>
                  )
                ) : sfLoading ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2 text-[#f3dc8f]">
                    <Loader2 className="w-6 h-6 animate-spin" />
                    <span className="text-xs font-arena">SEARCHING SCRYFALL...</span>
                  </div>
                ) : (
                  <div className="felt-table p-3 sm:p-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {sfResults.map((card) => {
                        const key = normalizeCardNameKey(card.name);
                        const inDeckQty = draftSummary.inDeckNameQty.get(key) || 0;
                        const own = getOwnershipSummary(card, collection);
                        const multi = allowsMultipleCopies(card);
                        return (
                          <div
                            key={card.id}
                            className={`rounded-[3px] p-2.5 border flex items-start gap-2.5 ${
                              inDeckQty > 0
                                ? 'bg-[#e5f3e2] border-[#2f6e3a]'
                                : 'bg-[#fbf3dc] border-[#8a682a]'
                            }`}
                          >
                            <img
                              src={card.imageSmall || card.imageNormal}
                              alt={card.name}
                              loading="lazy"
                              onClick={() => onInspectCard(card, 'details')}
                              className="w-12 h-[67px] rounded-[4px] object-cover border border-[#6e5018] cursor-pointer shrink-0"
                            />
                            <div className="flex-1 min-w-0 space-y-1">
                              <div className="flex items-start justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(card, 'details')}
                                  className="font-arena text-xs font-bold text-[#2a1606] hover:text-[#7a5414] truncate text-left cursor-pointer"
                                >
                                  {card.name}
                                </button>
                                <ManaCost cost={card.manaCost} size="xs" />
                              </div>
                              <div className="text-[11px] text-[#5a4325] truncate">{card.typeLine}</div>
                              <div className="flex items-center justify-between gap-2 pt-1">
                                <span className="text-[10px] font-semibold">
                                  {own.anyPrintingTotal > 0 ? (
                                    <span className="text-[#2f6e3a]">Owned ×{own.anyPrintingTotal}</span>
                                  ) : (
                                    <span className="text-[#7a5414]">
                                      Not owned • {formatUsd(card.priceUsd || 0)}
                                    </span>
                                  )}
                                </span>
                                {inDeckQty > 0 && !multi ? (
                                  <button
                                    type="button"
                                    onClick={() => removeCardFromDraft(card, true)}
                                    className="px-2 py-0.5 rounded-[2px] bg-[#2f6e3a] hover:bg-[#9e2a1e] text-white text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    In Deck
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => addCardToDraft(card)}
                                    className="px-2.5 py-0.5 rounded-[2px] bg-[#2b5276] hover:bg-[#3a6b98] text-white text-[10px] font-arena font-bold flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    Add
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* RIGHT: Sticky Live 100-Card Commander Decklist */}
              <div className="lg:col-span-4 lg:sticky lg:top-[4.25rem]">
                <div className="arena-panel-gold p-4 space-y-3.5">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-arena font-bold uppercase tracking-wider text-[#5a4325]">
                      Deck Name
                    </label>
                    <input
                      type="text"
                      value={deckName}
                      onChange={(e) => setDeckName(e.target.value)}
                      className="parch-input w-full px-2.5 py-1.5 text-sm font-bold"
                    />
                  </div>

                  {/* Progress to 100 */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-mono-num">
                      <span
                        className={
                          draftSummary.total === 100
                            ? 'text-[#2f6e3a] font-bold'
                            : draftSummary.total > 100
                              ? 'text-[#9e2a1e] font-bold'
                              : 'text-[#2a1606] font-bold'
                        }
                      >
                        {draftSummary.total} / 100 Cards
                      </span>
                      <span className="text-[#2f6e3a] font-bold">
                        {formatUsd(draftSummary.totalValue)}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#d4be8e] border border-[#8a682a]/60 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          draftSummary.total === 100
                            ? 'bg-[#2f6e3a]'
                            : draftSummary.total > 100
                              ? 'bg-[#9e2a1e]'
                              : 'bg-[#c9a24a]'
                        }`}
                        style={{ width: `${Math.min(100, draftSummary.total)}%` }}
                      />
                    </div>

                    {/* Compact Role Checklist */}
                    <div className="grid grid-cols-5 gap-1 pt-1 text-center text-[10px] font-mono-num">
                      {[
                        { label: 'Lands', val: draftSummary.roleCounts.land, min: 34 },
                        { label: 'Ramp', val: draftSummary.roleCounts.ramp, min: 9 },
                        { label: 'Draw', val: draftSummary.roleCounts.draw, min: 9 },
                        { label: 'Rem', val: draftSummary.roleCounts.removal, min: 7 },
                        { label: 'Wipe', val: draftSummary.roleCounts.wipe, min: 2 },
                      ].map((r) => (
                        <div
                          key={r.label}
                          className={`rounded-[2px] py-1 border ${
                            r.val >= r.min
                              ? 'bg-[#e5f3e2] border-[#2f6e3a]/60 text-[#1e4d26]'
                              : 'bg-[#fbf3dc] border-[#a9874f] text-[#5a4325]'
                          }`}
                        >
                          <div className="font-bold">{r.val}</div>
                          <div className="text-[9px] uppercase">{r.label}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Auto-Fill Remaining Slots */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={draftSummary.remaining === 0}
                      onClick={handleAutoFill}
                      className="arena-btn-primary flex-1 py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      {draftSummary.remaining > 0
                        ? `Auto-Fill ${draftSummary.remaining} Remaining`
                        : 'Deck Full (100/100)'}
                    </button>
                    {draftCards.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftCards((prev) => prev.filter((c) => c.isCommander));
                          setBuilderNotice(null);
                        }}
                        title="Clear all cards except Commander"
                        className="arena-btn-secondary px-2.5 py-2 text-xs cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Scrollable Draft List */}
                  <div className="max-h-[42vh] overflow-y-auto space-y-2.5 pr-1 border-t border-b border-[#a9874f]/60 py-2.5">
                    {groupedDraft.map((g) => (
                      <div key={g.label} className="space-y-1">
                        <div className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325] flex items-center justify-between">
                          <span>{g.label}</span>
                          <span>{g.entries.reduce((s, e) => s + e.quantity, 0)}</span>
                        </div>
                        {g.entries.map((e) => {
                          const multi = isBasicLand(e.card) || allowsMultipleCopies(e.card);
                          const own = getOwnershipSummary(e.card, collection);
                          const isMissing = own.anyPrintingTotal < e.quantity;
                          return (
                            <div
                              key={`${e.card.id}-${e.isCommander ? 'cmd' : 'm'}`}
                              className="flex items-center justify-between gap-2 px-2 py-1 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f]/50 text-xs"
                            >
                              <button
                                type="button"
                                onClick={() => onInspectCard(e.card, 'details')}
                                className="truncate text-left font-medium text-[#2a1606] hover:text-[#7a5414] cursor-pointer flex items-center gap-1.5 min-w-0"
                              >
                                {e.isCommander && <Crown className="w-3 h-3 text-[#b8861d] shrink-0" />}
                                {e.quantity > 1 && (
                                  <span className="font-mono-num font-bold text-[#7a5414]">
                                    {e.quantity}×
                                  </span>
                                )}
                                <span className="truncate">{e.card.name}</span>
                                {isMissing && (
                                  <span className="text-[9px] font-bold text-[#9e2a1e] shrink-0">
                                    (unowned)
                                  </span>
                                )}
                              </button>

                              {!e.isCommander && (
                                <div className="flex items-center gap-1 shrink-0">
                                  {multi && (
                                    <button
                                      type="button"
                                      onClick={() => addCardToDraft(e.card)}
                                      className="p-0.5 text-[#2f6e3a] hover:bg-[#e5f3e2] rounded cursor-pointer"
                                      title="Add 1 copy"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => removeCardFromDraft(e.card, false)}
                                    className="p-0.5 text-[#9e2a1e] hover:bg-[#f8d7d0] rounded cursor-pointer"
                                    title={multi ? 'Remove 1 copy' : 'Remove card'}
                                  >
                                    {multi ? <Minus className="w-3 h-3" /> : <Trash2 className="w-3 h-3" />}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>

                  {/* Save Buttons */}
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={savingKind !== null}
                      onClick={() => handleSave('sandbox')}
                      className="arena-btn-cyan w-full py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {savingKind === 'sandbox' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FlaskConical className="w-3.5 h-3.5" />
                      )}
                      Save as Sandbox Deck
                    </button>
                    <button
                      type="button"
                      disabled={savingKind !== null || draftSummary.unownedCount > 0}
                      onClick={() => handleSave('collection')}
                      title={
                        draftSummary.unownedCount > 0
                          ? `Deck has ${draftSummary.unownedCount} unowned card(s) — save as Sandbox Deck (then Promote to Physical to park unowned cards in Maybeboard) or swap to owned cards`
                          : 'Save directly as a Physical Deck built from your Collection'
                      }
                      className="arena-btn-primary w-full py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      {savingKind === 'collection' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      {draftSummary.unownedCount > 0
                        ? `Physical Deck (${draftSummary.unownedCount} unowned)`
                        : 'Save as Physical Deck'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {/* Lazy Power Tool Modals */}
      {autoBuilderOpen && (
        <Suspense fallback={null}>
          <CollectionDeckBuilderModal
            open={autoBuilderOpen}
            collection={collection}
            decks={decks}
            cardMeta={cardMeta}
            onClose={() => setAutoBuilderOpen(false)}
            onInspectCard={(card) => onInspectCard(card, 'details')}
            onSaveWhatIfDeck={async (payload) => {
              await onSaveBuiltDeck({ ...payload, kind: 'sandbox' });
            }}
          />
        </Suspense>
      )}

      {preconDeconstructOpen && (
        <Suspense fallback={null}>
          <PreconDeconstructModal
            open={preconDeconstructOpen}
            collection={collection}
            decks={decks}
            cardMeta={cardMeta}
            initialWhatIfDeck={null}
            onClose={() => setPreconDeconstructOpen(false)}
            onInspectCard={(card) => onInspectCard(card, 'details')}
            onSaveWhatIfDeck={async (payload) => {
              await onSavePreconDeconstructDeck(payload);
            }}
            onFinalizedVault={onFinalizedPreconVault}
          />
        </Suspense>
      )}
    </div>
  );
};

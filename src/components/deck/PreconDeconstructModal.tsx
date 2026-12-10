import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Package,
  Search,
  Loader2,
  Check,
  Gift,
  Sparkles,
  Crown,
  Eye,
  Wand2,
  FlaskConical,
  Copy,
  ArrowRight,
  ArrowLeft,
  Trash2,
  Plus,
  Minus,
  AlertTriangle,
  CheckCircle2,
  Layers,
  DollarSign,
} from 'lucide-react';
import { api } from '../../api';
import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
  PreconDeconstructPlan,
  VaultData,
} from '../../types';
import { ColorIdentityPips, ManaCost } from '../common/ManaCost';
import {
  allowsMultipleCopies,
  buildCollectionIndex,
  canBeCommander,
  computeDeckStats,
  formatUsd,
  getIndexedOwnershipSummary,
  getPrimaryCardType,
  isCardWithinColorIdentity,
  isGameChangerCard,
} from '../../utils/mtg';
import {
  buildOwnedCardPool,
  normalizeCardNameKey,
} from '../../utils/synergyBuilder';
import {
  autoFillPreconGiveawaySlots,
  formatGiveawayDecklistText,
  getDeckColorIdentityFromCards,
  getPreconCardUnitPrice,
  type PreconReplacementEntry,
} from '../../utils/preconDeconstruct';

interface PreconSummary {
  code: string;
  fileName: string;
  name: string;
  releaseDate: string;
  type: string;
}

interface LoadedPrecon {
  fileName: string;
  name: string;
  code: string;
  releaseDate: string;
  coverArt: string;
  cards: DeckCardEntry[];
  cardMeta: Record<string, ArchidektCardMeta>;
  unresolved: string[];
}

interface PreconDeconstructModalProps {
  open: boolean;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  cardMeta: Record<string, ArchidektCardMeta>;
  initialWhatIfDeck?: CommanderDeck | null;
  onClose: () => void;
  onInspectCard: (card: CardData) => void;
  onSaveWhatIfDeck: (payload: {
    existingDeckId?: string | null;
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
    preconDeconstruct: PreconDeconstructPlan;
  }) => Promise<void>;
  onFinalizedVault: (
    nextVault: VaultData,
    summaryText: string,
    deletedDeckId?: string | null
  ) => void;
}

type Step = 1 | 2 | 3;
type CostSplitMode = 'even' | 'proportional' | 'zero' | 'market';

function getPreconRowKey(entry: DeckCardEntry): string {
  return `${entry.card.id}:${entry.isCommander ? 'cmdr' : 'main'}:${entry.isFoil ? 'foil' : 'reg'}`;
}

export const PreconDeconstructModal: React.FC<PreconDeconstructModalProps> = ({
  open,
  collection,
  decks,
  cardMeta,
  initialWhatIfDeck = null,
  onClose,
  onInspectCard,
  onSaveWhatIfDeck,
  onFinalizedVault,
}) => {
  const [step, setStep] = useState<Step>(1);

  // Step 1: Precon picker
  const [precons, setPrecons] = useState<PreconSummary[]>([]);
  const [loadingPrecons, setLoadingPrecons] = useState(false);
  const [preconSearch, setPreconSearch] = useState('');
  const [loadingPreconDeck, setLoadingPreconDeck] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Loaded precon + deconstruction selections
  const [loadedPrecon, setLoadedPrecon] = useState<LoadedPrecon | null>(null);
  const [preconPaidInput, setPreconPaidInput] = useState<string>('');
  /** Map from getPreconRowKey(entry) -> quantity kept for personal collection */
  const [keptQtyByRowKey, setKeptQtyByRowKey] = useState<Record<string, number>>({});

  // Step 2 filters
  const [step2Search, setStep2Search] = useState('');
  const [step2TypeFilter, setStep2TypeFilter] = useState<string>('all');
  const [step2StatusFilter, setStep2StatusFilter] = useState<'all' | 'keeping' | 'gift' | 'unowned'>('all');
  const [step2Sort, setStep2Sort] = useState<'price' | 'name' | 'cmc' | 'type'>('price');

  // Step 3: Giveaway deck rebuild & finalize
  const [deckName, setDeckName] = useState('');
  const [overrideCommanderCard, setOverrideCommanderCard] = useState<CardData | null>(null);
  const [replacements, setReplacements] = useState<PreconReplacementEntry[]>([]);
  const [poolMode, setPoolMode] = useState<'unused-only' | 'all-owned'>('unused-only');
  const [maxPriceUsd, setMaxPriceUsd] = useState<number | null>(2);
  const [padBasicLands, setPadBasicLands] = useState(true);
  const [pickerSource, setPickerSource] = useState<'collection' | 'scryfall'>('collection');
  const [pickerQuery, setPickerQuery] = useState('');
  const [scryfallResults, setScryfallResults] = useState<CardData[]>([]);
  const [searchingScryfall, setSearchingScryfall] = useState(false);
  const [reviewTab, setReviewTab] = useState<'replacements' | 'keeping' | 'full'>('replacements');

  // Finalize drawer
  const [finalizeOpen, setFinalizeOpen] = useState(false);
  const [costSplitMode, setCostSplitMode] = useState<CostSplitMode>('even');
  const [keepRecordDeck, setKeepRecordDeck] = useState(false);
  const [savingWhatIf, setSavingWhatIf] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [copiedList, setCopiedList] = useState(false);

  const collectionIndex = useMemo(() => buildCollectionIndex(collection), [collection]);

  // Load precon list when modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingPrecons(true);
    setError(null);
    api
      .getPrecons()
      .then((res) => {
        if (!cancelled) setPrecons(res.decks || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Could not load Commander precon list');
      })
      .finally(() => {
        if (!cancelled) setLoadingPrecons(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // If reopened from an existing Precon Deconstruct What-If deck, hydrate state automatically!
  useEffect(() => {
    if (!open) return;
    if (!initialWhatIfDeck?.preconDeconstruct) {
      setStep(1);
      setLoadedPrecon(null);
      setKeptQtyByRowKey({});
      setReplacements([]);
      setOverrideCommanderCard(null);
      setDeckName('');
      setPreconPaidInput('');
      setFinalizeOpen(false);
      return;
    }

    const plan = initialWhatIfDeck.preconDeconstruct;
    let cancelled = false;
    setLoadingPreconDeck(true);
    setError(null);
    setDeckName(initialWhatIfDeck.name);
    setPreconPaidInput(
      plan.preconPaidUsd !== undefined && plan.preconPaidUsd !== null
        ? String(plan.preconPaidUsd)
        : ''
    );

    api
      .getPreconCards(plan.preconFileName)
      .then((res) => {
        if (cancelled) return;
        const loaded: LoadedPrecon = {
          fileName: res.fileName,
          name: res.name,
          code: res.code,
          releaseDate: res.releaseDate,
          coverArt: res.coverArt,
          cards: res.cards,
          cardMeta: res.cardMeta || {},
          unresolved: res.unresolved || [],
        };
        setLoadedPrecon(loaded);

        // Reconstruct keptQtyByRowKey from saved plan.keptCards
        const nextKept: Record<string, number> = {};
        const remainingKeptById = new Map<string, number>();
        for (const k of plan.keptCards || []) {
          remainingKeptById.set(k.card.id, (remainingKeptById.get(k.card.id) || 0) + k.quantity);
        }
        for (const row of loaded.cards) {
          const want = remainingKeptById.get(row.card.id) || 0;
          if (want > 0) {
            const take = Math.min(row.quantity, want);
            nextKept[getPreconRowKey(row)] = take;
            remainingKeptById.set(row.card.id, want - take);
          }
        }
        setKeptQtyByRowKey(nextKept);

        // Reconstruct replacements from saved deck vs remaining shell
        const repById = new Set((plan.collectionReplacements || []).map((r) => r.cardId));
        const shellCountById = new Map<string, number>();
        for (const row of loaded.cards) {
          const kQty = nextKept[getPreconRowKey(row)] || 0;
          const rem = Math.max(0, row.quantity - kQty);
          if (rem > 0) {
            shellCountById.set(row.card.id, (shellCountById.get(row.card.id) || 0) + rem);
          }
        }

        const nextReps: PreconReplacementEntry[] = [];
        for (const entry of initialWhatIfDeck.cards) {
          if (entry.isMaybeboard) continue;
          const inShell = shellCountById.get(entry.card.id) || 0;
          const extra = Math.max(0, entry.quantity - inShell);
          if (extra > 0) {
            const isPad = entry.card.id.startsWith('precon-pad-basic-');
            const fromCol = !isPad && (repById.has(entry.card.id) || Boolean(collection[entry.card.id]));
            nextReps.push({
              card: entry.card,
              quantity: extra,
              isFoil: entry.isFoil,
              source: isPad ? 'basic-pad' : fromCol ? 'collection' : 'scryfall',
              reason: isPad ? 'Basic Land Pad' : fromCol ? 'Collection Fill' : 'Theorycraft Pick',
            });
          }
          if (inShell > 0) {
            shellCountById.set(entry.card.id, Math.max(0, inShell - entry.quantity));
          }
        }
        setReplacements(nextReps);

        // Check if commander changed from precon default
        const savedCmdr = initialWhatIfDeck.cards.find((e) => e.isCommander && !e.isMaybeboard)?.card || null;
        const defaultCmdr = loaded.cards.find((e) => e.isCommander)?.card || null;
        if (savedCmdr && (!defaultCmdr || savedCmdr.id !== defaultCmdr.id)) {
          setOverrideCommanderCard(savedCmdr);
        } else {
          setOverrideCommanderCard(null);
        }

        setStep(3);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Could not reload precon');
      })
      .finally(() => {
        if (!cancelled) setLoadingPreconDeck(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialWhatIfDeck?.id]);

  const mergedCardMeta = useMemo(() => {
    if (!loadedPrecon) return cardMeta;
    return { ...cardMeta, ...loadedPrecon.cardMeta };
  }, [cardMeta, loadedPrecon]);

  const parsedPreconPaid = useMemo(() => {
    const cleaned = preconPaidInput.replace(/[$,\s]/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }, [preconPaidInput]);

  const filteredPrecons = useMemo(() => {
    const q = preconSearch.trim().toLowerCase();
    if (!q) return precons.slice(0, 90);
    return precons
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.code.toLowerCase().includes(q) ||
          (p.releaseDate || '').includes(q)
      )
      .slice(0, 90);
  }, [precons, preconSearch]);

  // Split loaded precon into Kept entries vs Remaining Shell entries
  const { keptEntries, shellEntries, keptCount, shellCount, preconTotalValue, keptValue, shellValue } =
    useMemo(() => {
      if (!loadedPrecon) {
        return {
          keptEntries: [] as DeckCardEntry[],
          shellEntries: [] as DeckCardEntry[],
          keptCount: 0,
          shellCount: 0,
          preconTotalValue: 0,
          keptValue: 0,
          shellValue: 0,
        };
      }
      const kept: DeckCardEntry[] = [];
      const shell: DeckCardEntry[] = [];
      let kCount = 0;
      let sCount = 0;
      let totalVal = 0;
      let kVal = 0;
      let sVal = 0;

      for (const row of loadedPrecon.cards) {
        const key = getPreconRowKey(row);
        const kQty = Math.max(0, Math.min(row.quantity, keptQtyByRowKey[key] || 0));
        const sQty = row.quantity - kQty;
        const unit = getPreconCardUnitPrice(row.card, row.isFoil);
        totalVal += unit * row.quantity;

        if (kQty > 0) {
          kept.push({ ...row, quantity: kQty, isCommander: false });
          kCount += kQty;
          kVal += unit * kQty;
        }
        if (sQty > 0) {
          shell.push({ ...row, quantity: sQty });
          sCount += sQty;
          sVal += unit * sQty;
        }
      }

      return {
        keptEntries: kept,
        shellEntries: shell,
        keptCount: kCount,
        shellCount: sCount,
        preconTotalValue: Math.round(totalVal * 100) / 100,
        keptValue: Math.round(kVal * 100) / 100,
        shellValue: Math.round(sVal * 100) / 100,
      };
    }, [loadedPrecon, keptQtyByRowKey]);

  // Determine effective shell entries with active commander applied
  const effectiveShellEntries = useMemo(() => {
    if (!shellEntries.length) return [];
    const hasNativeCommander = shellEntries.some((e) => e.isCommander);
    if (overrideCommanderCard) {
      let placed = false;
      const mapped = shellEntries.map((e) => {
        if (!placed && e.card.id === overrideCommanderCard.id) {
          placed = true;
          return { ...e, isCommander: true, category: 'Commander' };
        }
        return { ...e, isCommander: false };
      });
      if (!placed) {
        // Override commander came from outside the shell (e.g. collection) — it will be marked in replacements or prepended
        return mapped;
      }
      return mapped;
    }
    if (hasNativeCommander) return shellEntries;

    // Face commander was kept! Auto-promote the highest-value/best remaining legal legendary in the shell if available
    const backupIdx = shellEntries.findIndex((e) => canBeCommander(e.card));
    if (backupIdx === -1) return shellEntries;
    return shellEntries.map((e, i) =>
      i === backupIdx ? { ...e, isCommander: true, category: 'Commander' } : e
    );
  }, [shellEntries, overrideCommanderCard]);

  // Final combined giveaway deck entries (shell + replacements)
  const finalGiftDeckCards = useMemo<DeckCardEntry[]>(() => {
    const combined: DeckCardEntry[] = effectiveShellEntries.map((e) => ({ ...e }));
    const hasShellCmdr = combined.some((e) => e.isCommander);

    for (const rep of replacements) {
      const isOverrideCmdr =
        !hasShellCmdr && overrideCommanderCard && rep.card.id === overrideCommanderCard.id;
      const existingIdx = combined.findIndex(
        (e) => e.card.id === rep.card.id && Boolean(e.isFoil) === Boolean(rep.isFoil) && !e.isCommander && !isOverrideCmdr
      );
      if (existingIdx !== -1 && allowsMultipleCopies(rep.card)) {
        combined[existingIdx] = {
          ...combined[existingIdx],
          quantity: combined[existingIdx].quantity + rep.quantity,
        };
      } else {
        combined.push({
          card: rep.card,
          quantity: rep.quantity,
          isFoil: rep.isFoil,
          category: isOverrideCmdr ? 'Commander' : getPrimaryCardType(rep.card.typeLine),
          isCommander: Boolean(isOverrideCmdr),
          isMaybeboard: false,
        });
      }
    }
    return combined;
  }, [effectiveShellEntries, replacements, overrideCommanderCard]);

  const activeCommanderEntry = useMemo(
    () => finalGiftDeckCards.find((e) => e.isCommander) || null,
    [finalGiftDeckCards]
  );

  const deckColorIdentity = useMemo(
    () => getDeckColorIdentityFromCards(finalGiftDeckCards),
    [finalGiftDeckCards]
  );

  const giftDeckTotalCards = useMemo(
    () => finalGiftDeckCards.reduce((s, e) => s + e.quantity, 0),
    [finalGiftDeckCards]
  );

  const openSlotsCount = Math.max(0, 100 - giftDeckTotalCards);

  const replacementsCount = useMemo(
    () => replacements.reduce((s, r) => s + r.quantity, 0),
    [replacements]
  );

  const replacementsValue = useMemo(
    () =>
      Math.round(
        replacements.reduce((s, r) => s + getPreconCardUnitPrice(r.card, r.isFoil) * r.quantity, 0) * 100
      ) / 100,
    [replacements]
  );

  const collectionReplacementsOnly = useMemo(
    () => replacements.filter((r) => r.source === 'collection'),
    [replacements]
  );

  const collectionReplacementsCount = useMemo(
    () => collectionReplacementsOnly.reduce((s, r) => s + r.quantity, 0),
    [collectionReplacementsOnly]
  );

  // Compute real-time deck stats for the rebuilt giveaway deck
  const giftDeckStats = useMemo(() => {
    if (!loadedPrecon || finalGiftDeckCards.length === 0) return null;
    const syntheticDeck: CommanderDeck = {
      id: 'precon-deconstruct-preview',
      name: deckName || `Giveaway: ${loadedPrecon.name}`,
      kind: 'sandbox',
      cards: finalGiftDeckCards,
      createdAt: '',
      updatedAt: '',
    };
    return computeDeckStats(syntheticDeck, collection, mergedCardMeta);
  }, [loadedPrecon, finalGiftDeckCards, deckName, collection, mergedCardMeta]);

  // Step 2 filtered & sorted precon rows
  const step2Rows = useMemo(() => {
    if (!loadedPrecon) return [];
    const q = step2Search.trim().toLowerCase();
    const list = loadedPrecon.cards.filter((row) => {
      const key = getPreconRowKey(row);
      const keptQty = keptQtyByRowKey[key] || 0;
      const own = getIndexedOwnershipSummary(row.card, collectionIndex);

      if (step2StatusFilter === 'keeping' && keptQty <= 0) return false;
      if (step2StatusFilter === 'gift' && keptQty >= row.quantity) return false;
      if (step2StatusFilter === 'unowned' && own.anyPrintingTotal > 0) return false;

      if (step2TypeFilter !== 'all') {
        const pt = getPrimaryCardType(row.card.typeLine);
        if (step2TypeFilter === 'commander' && !row.isCommander && !canBeCommander(row.card)) return false;
        if (step2TypeFilter === 'creatures' && pt !== 'Creatures') return false;
        if (step2TypeFilter === 'spells' && pt !== 'Instants' && pt !== 'Sorceries') return false;
        if (step2TypeFilter === 'permanents' && pt !== 'Artifacts' && pt !== 'Enchantments' && pt !== 'Planeswalkers') return false;
        if (step2TypeFilter === 'lands' && pt !== 'Lands') return false;
      }

      if (!q) return true;
      return (
        row.card.name.toLowerCase().includes(q) ||
        (row.card.typeLine || '').toLowerCase().includes(q) ||
        (row.card.oracleText || '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (step2Sort === 'price') {
        const pa = getPreconCardUnitPrice(a.card, a.isFoil);
        const pb = getPreconCardUnitPrice(b.card, b.isFoil);
        return pb - pa || a.card.name.localeCompare(b.card.name);
      }
      if (step2Sort === 'cmc') {
        return (a.card.cmc || 0) - (b.card.cmc || 0) || a.card.name.localeCompare(b.card.name);
      }
      if (step2Sort === 'type') {
        return (
          getPrimaryCardType(a.card.typeLine).localeCompare(getPrimaryCardType(b.card.typeLine)) ||
          a.card.name.localeCompare(b.card.name)
        );
      }
      return a.card.name.localeCompare(b.card.name);
    });
  }, [loadedPrecon, step2Search, step2TypeFilter, step2StatusFilter, step2Sort, keptQtyByRowKey, collectionIndex]);

  // Eligible commanders in the remaining precon shell (for backup commander switcher)
  const shellEligibleCommanders = useMemo(
    () => shellEntries.filter((e) => canBeCommander(e.card)),
    [shellEntries]
  );

  // Available loose collection cards for Step 3 manual picker
  const manualCollectionCandidates = useMemo(() => {
    if (!loadedPrecon || step !== 3 || pickerSource !== 'collection') return [];
    const usedNames = new Set<string>();
    const usedPrintQty = new Map<string, number>();
    for (const e of effectiveShellEntries) {
      if (!allowsMultipleCopies(e.card)) usedNames.add(normalizeCardNameKey(e.card.name));
    }
    for (const r of replacements) {
      if (!allowsMultipleCopies(r.card)) usedNames.add(normalizeCardNameKey(r.card.name));
      if (r.source === 'collection') {
        usedPrintQty.set(r.card.id, (usedPrintQty.get(r.card.id) || 0) + r.quantity);
      }
    }

    const pool = buildOwnedCardPool(collection, decks, poolMode);
    const q = pickerQuery.trim().toLowerCase();
    const out: { card: CardData; availableQty: number; isFoil: boolean; price: number }[] = [];

    for (const item of pool) {
      const rem = item.availableQty - (usedPrintQty.get(item.card.id) || 0);
      if (rem <= 0) continue;
      const c = item.card;
      if (c.commanderLegal !== 'legal') continue;
      if (!isCardWithinColorIdentity(c, deckColorIdentity)) continue;
      if (!allowsMultipleCopies(c) && usedNames.has(normalizeCardNameKey(c.name))) continue;

      const colEntry = collection[c.id];
      const isFoil = Boolean(colEntry && (colEntry.quantity || 0) === 0 && (colEntry.foilQuantity || 0) > 0);
      const price = getPreconCardUnitPrice(c, isFoil);
      if (maxPriceUsd !== null && price > maxPriceUsd && !allowsMultipleCopies(c)) continue;

      if (q) {
        const hit =
          c.name.toLowerCase().includes(q) ||
          (c.typeLine || '').toLowerCase().includes(q) ||
          (c.oracleText || '').toLowerCase().includes(q);
        if (!hit) continue;
      }
      out.push({ card: c, availableQty: rem, isFoil, price });
    }

    return out
      .sort((a, b) => a.price - b.price || a.card.name.localeCompare(b.card.name))
      .slice(0, 60);
  }, [
    loadedPrecon,
    step,
    pickerSource,
    effectiveShellEntries,
    replacements,
    collection,
    decks,
    poolMode,
    deckColorIdentity,
    maxPriceUsd,
    pickerQuery,
  ]);

  // Scryfall search in Step 3 when pickerSource === 'scryfall'
  useEffect(() => {
    if (step !== 3 || pickerSource !== 'scryfall') return;
    const q = pickerQuery.trim();
    if (q.length < 2) {
      setScryfallResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearchingScryfall(true);
      const idQuery = deckColorIdentity.length > 0 ? ` id<=${deckColorIdentity.join('').toLowerCase()}` : ' id=c';
      api
        .searchCards({ q: `${q} f:commander${idQuery}`, unique: 'cards', order: 'edhrec' })
        .then((res) => {
          if (!cancelled) setScryfallResults((res.data || []).slice(0, 24));
        })
        .catch(() => {
          if (!cancelled) setScryfallResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingScryfall(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [step, pickerSource, pickerQuery, deckColorIdentity]);

  if (!open) return null;

  const handleSelectPrecon = async (precon: PreconSummary) => {
    setLoadingPreconDeck(true);
    setError(null);
    try {
      const res = await api.getPreconCards(precon.fileName);
      setLoadedPrecon({
        fileName: res.fileName,
        name: res.name,
        code: res.code,
        releaseDate: res.releaseDate,
        coverArt: res.coverArt,
        cards: res.cards,
        cardMeta: res.cardMeta || {},
        unresolved: res.unresolved || [],
      });
      setKeptQtyByRowKey({});
      setReplacements([]);
      setOverrideCommanderCard(null);
      setDeckName(`Giveaway: ${res.name}`);
      setFinalizeOpen(false);
      setStep(2);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load precon decklist');
    } finally {
      setLoadingPreconDeck(false);
    }
  };

  const setRowKeepQty = (row: DeckCardEntry, nextQty: number) => {
    const key = getPreconRowKey(row);
    const clamped = Math.max(0, Math.min(row.quantity, nextQty));
    setKeptQtyByRowKey((prev) => {
      const next = { ...prev };
      if (clamped <= 0) delete next[key];
      else next[key] = clamped;
      return next;
    });
  };

  const toggleRowKeep = (row: DeckCardEntry) => {
    const key = getPreconRowKey(row);
    const cur = keptQtyByRowKey[key] || 0;
    setRowKeepQty(row, cur > 0 ? 0 : row.quantity);
  };

  const applyQuickKeep = (mode: 'gte5' | 'gte2' | 'unowned1' | 'gc' | 'clear') => {
    if (!loadedPrecon) return;
    if (mode === 'clear') {
      setKeptQtyByRowKey({});
      return;
    }
    const next: Record<string, number> = { ...keptQtyByRowKey };
    for (const row of loadedPrecon.cards) {
      if (allowsMultipleCopies(row.card)) continue;
      const price = getPreconCardUnitPrice(row.card, row.isFoil);
      const owned = getIndexedOwnershipSummary(row.card, collectionIndex).anyPrintingTotal;
      const isGC = isGameChangerCard(row.card, mergedCardMeta);

      let shouldKeep = false;
      if (mode === 'gte5' && price >= 5) shouldKeep = true;
      if (mode === 'gte2' && price >= 2) shouldKeep = true;
      if (mode === 'unowned1' && owned === 0 && price >= 1) shouldKeep = true;
      if (mode === 'gc' && (isGC || price >= 8)) shouldKeep = true;

      if (shouldKeep) {
        next[getPreconRowKey(row)] = row.quantity;
      }
    }
    setKeptQtyByRowKey(next);
  };

  const handleAutoFill = () => {
    if (!loadedPrecon) return;
    const filled = autoFillPreconGiveawaySlots(
      effectiveShellEntries,
      keptEntries,
      replacements,
      collection,
      decks,
      {
        poolMode,
        maxPriceUsd,
        padBasicLands,
        cardMeta: mergedCardMeta,
      }
    );
    setReplacements(filled);
    setReviewTab('replacements');
  };

  const handleAddManualReplacement = (
    card: CardData,
    source: 'collection' | 'scryfall',
    isFoil = false,
    asCommander = false
  ) => {
    if (asCommander) {
      setOverrideCommanderCard(card);
    }
    setReplacements((prev) => {
      const idx = prev.findIndex(
        (r) => r.card.id === card.id && r.source === source && Boolean(r.isFoil) === isFoil
      );
      if (idx !== -1) {
        if (!allowsMultipleCopies(card)) return prev;
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          card,
          quantity: 1,
          isFoil,
          source,
          reason: asCommander
            ? 'Giveaway Commander'
            : source === 'collection'
              ? 'Manual Collection Pick'
              : 'Scryfall Theorycraft',
        },
      ];
    });
  };

  const handleRemoveReplacement = (idx: number) => {
    setReplacements((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      if (overrideCommanderCard && target.card.id === overrideCommanderCard.id) {
        setOverrideCommanderCard(null);
      }
      if (target.quantity > 1) {
        const copy = [...prev];
        copy[idx] = { ...target, quantity: target.quantity - 1 };
        return copy;
      }
      return prev.filter((_, i) => i !== idx);
    });
  };

  const buildPlanPayload = (): PreconDeconstructPlan => ({
    preconFileName: loadedPrecon!.fileName,
    preconName: loadedPrecon!.name,
    preconCode: loadedPrecon!.code,
    preconReleaseDate: loadedPrecon!.releaseDate,
    preconPaidUsd: parsedPreconPaid,
    keptCards: keptEntries.map((k) => ({
      card: k.card,
      quantity: k.quantity,
      isFoil: k.isFoil,
    })),
    collectionReplacements: collectionReplacementsOnly.map((r) => ({
      cardId: r.card.id,
      name: r.card.name,
      quantity: r.quantity,
      isFoil: r.isFoil,
    })),
  });

  const handleSaveAsWhatIf = async () => {
    if (!loadedPrecon || finalGiftDeckCards.length === 0) return;
    setSavingWhatIf(true);
    setError(null);
    try {
      const plan = buildPlanPayload();
      const cmdrArt =
        activeCommanderEntry?.card.artCrop ||
        activeCommanderEntry?.card.imageNormal ||
        loadedPrecon.coverArt;
      await onSaveWhatIfDeck({
        existingDeckId: initialWhatIfDeck?.id || null,
        name: deckName.trim() || `Giveaway: ${loadedPrecon.name}`,
        description: `Precon Deconstruct of "${loadedPrecon.name}" (${loadedPrecon.code}) — keeping ${keptCount} card${keptCount === 1 ? '' : 's'} (${formatUsd(keptValue)}) and filling ${replacementsCount} slot${replacementsCount === 1 ? '' : 's'} for a giveaway Commander deck.`,
        coverArt: cmdrArt,
        cards: finalGiftDeckCards,
        preconDeconstruct: plan,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save What-If deck');
    } finally {
      setSavingWhatIf(false);
    }
  };

  const computeKeptUnitPaid = (entry: DeckCardEntry): number | null => {
    if (costSplitMode === 'zero') return 0;
    const mkt = getPreconCardUnitPrice(entry.card, entry.isFoil);
    if (costSplitMode === 'market') return Math.round(mkt * 100) / 100;
    if (parsedPreconPaid === null) return null;
    if (costSplitMode === 'even') {
      return keptCount > 0 ? Math.round((parsedPreconPaid / keptCount) * 100) / 100 : 0;
    }
    // proportional by market value across kept cards
    if (keptValue <= 0) {
      return keptCount > 0 ? Math.round((parsedPreconPaid / keptCount) * 100) / 100 : 0;
    }
    return Math.round(((mkt / keptValue) * parsedPreconPaid) * 100) / 100;
  };

  const handleFinalizeGiveaway = async () => {
    if (!loadedPrecon) return;
    setFinalizing(true);
    setError(null);
    try {
      const keptItems = keptEntries.map((k) => ({
        card: k.card,
        quantity: k.isFoil ? 0 : k.quantity,
        foilQuantity: k.isFoil ? k.quantity : 0,
        purchasePriceUsd: computeKeptUnitPaid(k),
      }));

      const removedCollectionItems = collectionReplacementsOnly.map((r) => ({
        cardId: r.card.id,
        quantity: r.isFoil ? 0 : r.quantity,
        foilQuantity: r.isFoil ? r.quantity : 0,
      }));

      const cmdrArt =
        activeCommanderEntry?.card.artCrop ||
        activeCommanderEntry?.card.imageNormal ||
        loadedPrecon.coverArt;

      const res = await api.finalizePreconDeconstruct({
        keptItems,
        removedCollectionItems,
        whatIfDeckId: initialWhatIfDeck?.id || null,
        deleteWhatIfDeck: Boolean(initialWhatIfDeck && !keepRecordDeck),
        archiveDeckPayload:
          !initialWhatIfDeck && keepRecordDeck
            ? {
                name: deckName.trim() || `Giveaway: ${loadedPrecon.name}`,
                description: `Finalized Precon Deconstruct & Giveaway of "${loadedPrecon.name}". Kept ${keptCount} cards, donated ${collectionReplacementsCount} collection replacements.`,
                coverArt: cmdrArt,
                cards: finalGiftDeckCards,
                preconDeconstruct: buildPlanPayload(),
              }
            : null,
      });

      const summary = `Finalized "${loadedPrecon.name}": +${res.addedKeptCount} kept card${res.addedKeptCount === 1 ? '' : 's'} added to Collection${res.deductedReplacementCount > 0 ? `, −${res.deductedReplacementCount} replacement${res.deductedReplacementCount === 1 ? '' : 's'} deducted for giveaway` : ''}!`;
      onFinalizedVault(
        res.vault,
        summary,
        initialWhatIfDeck && !keepRecordDeck ? initialWhatIfDeck.id : null
      );
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to finalize giveaway');
    } finally {
      setFinalizing(false);
    }
  };

  const handleCopyDecklist = async () => {
    if (!loadedPrecon) return;
    const text = formatGiveawayDecklistText(
      deckName.trim() || `Giveaway: ${loadedPrecon.name}`,
      finalGiftDeckCards
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopiedList(true);
      window.setTimeout(() => setCopiedList(false), 1800);
    } catch {
      // clipboard fallback ignored
    }
  };

  const keptMinusPaid =
    parsedPreconPaid !== null ? Math.round((keptValue - parsedPreconPaid) * 100) / 100 : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="arena-panel-gold w-full max-w-[1360px] max-h-[94dvh] flex flex-col rounded-[4px] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Wood Header + Stepper */}
        <div className="px-4 sm:px-5 py-3 wood-bar flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Gift className="w-5 h-5 text-[#f3dc8f] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-arena text-sm sm:text-base font-bold text-[#f3dc8f] tracking-wider truncate">
                PRECON DECONSTRUCT &amp; GIVEAWAY WHAT-IF
              </h2>
              <p className="text-[11px] text-[#e0cba0] truncate">
                Pick a precon, pull cards to keep for your collection, rebuild the rest into a 100-card gift deck
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {/* Stepper */}
            <div className="hidden md:flex items-center gap-1 bg-[#1f130a] border border-[#6e5018] rounded-[3px] p-1 text-[11px] font-arena font-bold">
              {(
                [
                  { id: 1 as Step, label: '1. PICK PRECON' },
                  { id: 2 as Step, label: '2. KEEP vs GIFT' },
                  { id: 3 as Step, label: '3. REBUILD & GIVE AWAY' },
                ] as const
              ).map((s) => {
                const disabled = s.id > 1 && !loadedPrecon;
                const active = step === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => !disabled && setStep(s.id)}
                    className={`px-2.5 py-1 rounded-[2px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-gradient-to-b from-[#fff0b8] to-[#c9a24a] text-[#2a1c0d]'
                        : 'text-[#e0cba0] hover:text-[#f3dc8f]'
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-[#f0e4c6] hover:text-[#f3dc8f] hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Mobile Stepper */}
        <div className="md:hidden grid grid-cols-3 gap-1 px-3 py-1.5 bg-[#2a1c0d] border-b border-[#6e5018] text-[10px] font-arena font-bold">
          {(
            [
              { id: 1 as Step, label: '1. Precon' },
              { id: 2 as Step, label: '2. Keep' },
              { id: 3 as Step, label: '3. Giveaway' },
            ] as const
          ).map((s) => {
            const disabled = s.id > 1 && !loadedPrecon;
            return (
              <button
                key={s.id}
                type="button"
                disabled={disabled}
                onClick={() => !disabled && setStep(s.id)}
                className={`py-1 rounded-[2px] text-center cursor-pointer disabled:opacity-40 ${
                  step === s.id
                    ? 'bg-[#c9a24a] text-[#2a1c0d]'
                    : 'bg-[#1f130a] text-[#e0cba0]'
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-[3px] bg-[#f8e1dd] border border-[#9e2a1e] text-xs font-semibold text-[#752718] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Loading Overlay for Precon Card Resolution */}
        {loadingPreconDeck ? (
          <div className="flex-1 flex flex-col items-center justify-center py-20 gap-3 text-[#4a2c0c]">
            <Loader2 className="w-9 h-9 animate-spin text-[#8a6518]" />
            <div className="font-arena text-sm font-bold tracking-wider">
              LOADING PRECON DECKLIST &amp; MARKET PRICES...
            </div>
            <div className="text-xs text-[#5a4325]">
              Resolving all 100 cards with Scryfall art and live pricing
            </div>
          </div>
        ) : step === 1 ? (
          /* ================================================================
             STEP 1: PICK A COMMANDER PRECON
             ================================================================ */
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            <div className="parch-inset p-3.5 flex flex-wrap items-end justify-between gap-3">
              <div className="flex-1 min-w-[240px] space-y-1">
                <label className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c]">
                  Search Official Commander Precons ({precons.length})
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#6e5018] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={preconSearch}
                    onChange={(e) => setPreconSearch(e.target.value)}
                    placeholder="Search precon name, set code (EOC, BLC, MH3, FDN...), or year..."
                    className="parch-input w-full pl-9 pr-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="w-full sm:w-48 space-y-1">
                <label className="font-arena text-[11px] font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1">
                  <DollarSign className="w-3 h-3 text-[#2f6e3a]" />
                  Precon Price (Optional)
                </label>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                    $
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={preconPaidInput}
                    onChange={(e) => setPreconPaidInput(e.target.value)}
                    placeholder="45.00"
                    className="parch-input w-full pl-6 pr-2 py-2 text-sm font-mono-num"
                  />
                </div>
              </div>
            </div>

            {loadingPrecons ? (
              <div className="py-16 flex flex-col items-center justify-center gap-2 text-[#5a4325]">
                <Loader2 className="w-7 h-7 animate-spin text-[#8a6518]" />
                <span className="text-xs font-arena font-bold tracking-wider">
                  LOADING COMMANDER PRECON CATALOG...
                </span>
              </div>
            ) : filteredPrecons.length === 0 ? (
              <div className="parch-inset py-14 text-center text-sm italic text-[#5a4325]">
                No Commander precons match &ldquo;{preconSearch}&rdquo;.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {filteredPrecons.map((p) => {
                  const isCurrent = loadedPrecon?.fileName === p.fileName;
                  return (
                    <button
                      key={p.fileName}
                      type="button"
                      onClick={() => handleSelectPrecon(p)}
                      className={`p-3 rounded-[3px] text-left border transition-all flex items-center justify-between gap-2 cursor-pointer ${
                        isCurrent
                          ? 'bg-[#f4e0a6] border-[#6e5018] ring-2 ring-[#c9a24a]'
                          : 'bg-[#fbf3dc] border-[#a9874f] hover:bg-[#fff6dc] hover:border-[#6e5018]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-arena text-sm font-bold text-[#2a1606] truncate" title={p.name}>
                          {p.name}
                        </div>
                        <div className="text-xs font-mono-num text-[#7a5414] mt-0.5">
                          {p.code.toUpperCase()} • {p.releaseDate || 'Commander'}
                        </div>
                      </div>
                      <span className="px-2 py-1 rounded-[2px] bg-[#2b5276] text-[#eef6ff] text-[10px] font-arena font-bold shrink-0 flex items-center gap-1">
                        <Package className="w-3 h-3" />
                        OPEN
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : step === 2 && loadedPrecon ? (
          /* ================================================================
             STEP 2: DECONSTRUCT PRECON — PICK WHAT TO KEEP vs GIFT SHELL
             ================================================================ */
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            {/* Value & Deal Summary Bar */}
            <div className="px-4 py-3 bg-[#f3e3bd] border-b border-[#a9874f] grid grid-cols-2 lg:grid-cols-5 gap-2.5 items-center">
              <div className="parch-inset px-3 py-2">
                <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                  Precon ({loadedPrecon.code})
                </div>
                <div className="text-sm font-bold text-[#2a1606] truncate" title={loadedPrecon.name}>
                  {loadedPrecon.name}
                </div>
                <div className="text-[11px] font-mono-num text-[#7a5414]">
                  Total Value: <strong>{formatUsd(preconTotalValue)}</strong>
                </div>
              </div>

              <div className="parch-inset px-3 py-2 bg-[#e5f3e2] border-[#2f6e3a]/60">
                <div className="font-arena text-[10px] font-bold uppercase text-[#1e4d26]">
                  Keeping For Collection
                </div>
                <div className="text-base font-mono-num font-extrabold text-[#1e4d26]">
                  {keptCount} cards • {formatUsd(keptValue)}
                </div>
                <div className="text-[10px] text-[#2f6e3a]">
                  Leaves {keptCount} open slot{keptCount === 1 ? '' : 's'} to refill
                </div>
              </div>

              <div className="parch-inset px-3 py-2 bg-[#e3edf7] border-[#2b5276]/60">
                <div className="font-arena text-[10px] font-bold uppercase text-[#1d3c5c]">
                  Staying In Gift Shell
                </div>
                <div className="text-base font-mono-num font-extrabold text-[#1d3c5c]">
                  {shellCount} cards • {formatUsd(shellValue)}
                </div>
                <div className="text-[10px] text-[#2b5276]">
                  Goes straight into giveaway deck
                </div>
              </div>

              <div className="parch-inset px-3 py-2">
                <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                  Precon Paid ($)
                </div>
                <div className="relative mt-0.5">
                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-mono-num font-bold text-[#5a4325]">
                    $
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={preconPaidInput}
                    onChange={(e) => setPreconPaidInput(e.target.value)}
                    placeholder="45.00"
                    className="parch-input w-full pl-5 pr-2 py-0.5 text-xs font-mono-num font-bold"
                  />
                </div>
              </div>

              <div className="parch-inset px-3 py-2 col-span-2 lg:col-span-1">
                <div className="font-arena text-[10px] font-bold uppercase text-[#5a4325]">
                  Kept Value vs Paid
                </div>
                {keptMinusPaid !== null ? (
                  <>
                    <div
                      className={`text-sm font-mono-num font-extrabold ${
                        keptMinusPaid >= 0 ? 'text-[#2f6e3a]' : 'text-[#7a5414]'
                      }`}
                    >
                      {keptMinusPaid >= 0
                        ? `+${formatUsd(keptMinusPaid)} ahead!`
                        : `${formatUsd(Math.abs(keptMinusPaid))} net cost`}
                    </div>
                    <div className="text-[10px] font-mono-num text-[#5a4325]">
                      {keptCount > 0 && parsedPreconPaid !== null
                        ? `${formatUsd(parsedPreconPaid / keptCount)} / kept card`
                        : 'Select cards to keep'}
                    </div>
                  </>
                ) : (
                  <div className="text-xs italic text-[#7c623d] mt-1">
                    Enter precon cost to compare
                  </div>
                )}
              </div>
            </div>

            {/* Quick-Keep & Filter Bar */}
            <div className="px-4 py-2.5 bg-[#ead9b1] border-b border-[#a9874f] flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-arena text-[10px] font-bold uppercase text-[#4a2c0c] mr-1">
                  Quick Keep:
                </span>
                <button
                  type="button"
                  onClick={() => applyQuickKeep('gte5')}
                  className="px-2 py-1 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] text-white text-[11px] font-bold cursor-pointer"
                >
                  ≥ $5
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickKeep('gte2')}
                  className="px-2 py-1 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] text-white text-[11px] font-bold cursor-pointer"
                >
                  ≥ $2
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickKeep('unowned1')}
                  className="px-2 py-1 rounded-[2px] bg-[#2b5276] hover:bg-[#3a6b98] text-white text-[11px] font-bold cursor-pointer"
                >
                  Unowned ≥ $1
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickKeep('gc')}
                  className="px-2 py-1 rounded-[2px] bg-[#8a6518] hover:bg-[#a67a20] text-white text-[11px] font-bold cursor-pointer"
                >
                  Game Changers &amp; ≥ $8
                </button>
                {keptCount > 0 && (
                  <button
                    type="button"
                    onClick={() => applyQuickKeep('clear')}
                    className="px-2 py-1 rounded-[2px] bg-[#fbf3dc] hover:bg-[#f4e0a6] border border-[#a9874f] text-[#752718] text-[11px] font-bold cursor-pointer"
                  >
                    Clear Keeps
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#6e5018] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={step2Search}
                    onChange={(e) => setStep2Search(e.target.value)}
                    placeholder="Filter cards..."
                    className="parch-input pl-8 pr-2.5 py-1 text-xs w-40"
                  />
                </div>
                <select
                  value={step2TypeFilter}
                  onChange={(e) => setStep2TypeFilter(e.target.value)}
                  className="parch-input px-2 py-1 text-xs"
                >
                  <option value="all">All Types</option>
                  <option value="commander">Commanders</option>
                  <option value="creatures">Creatures</option>
                  <option value="spells">Instants &amp; Sorceries</option>
                  <option value="permanents">Artifacts / Ench / PW</option>
                  <option value="lands">Lands</option>
                </select>
                <select
                  value={step2StatusFilter}
                  onChange={(e) => setStep2StatusFilter(e.target.value as typeof step2StatusFilter)}
                  className="parch-input px-2 py-1 text-xs"
                >
                  <option value="all">All Status</option>
                  <option value="keeping">Keeping ({keptCount})</option>
                  <option value="gift">In Gift Shell ({shellCount})</option>
                  <option value="unowned">Not Owned Yet</option>
                </select>
                <select
                  value={step2Sort}
                  onChange={(e) => setStep2Sort(e.target.value as typeof step2Sort)}
                  className="parch-input px-2 py-1 text-xs"
                >
                  <option value="price">Sort: Price ↓</option>
                  <option value="name">Sort: Name</option>
                  <option value="cmc">Sort: Mana Value</option>
                  <option value="type">Sort: Type</option>
                </select>
              </div>
            </div>

            {/* Precon Cards List */}
            <div className="flex-1 overflow-y-auto p-3 sm:p-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {step2Rows.map((row) => {
                  const key = getPreconRowKey(row);
                  const keptQty = keptQtyByRowKey[key] || 0;
                  const isKeepingAll = keptQty >= row.quantity;
                  const isPartial = keptQty > 0 && keptQty < row.quantity;
                  const unitPrice = getPreconCardUnitPrice(row.card, row.isFoil);
                  const own = getIndexedOwnershipSummary(row.card, collectionIndex);
                  const isGC = isGameChangerCard(row.card, mergedCardMeta);

                  return (
                    <div
                      key={key}
                      className={`rounded-[3px] p-2.5 border flex items-center gap-3 transition-colors ${
                        isKeepingAll
                          ? 'bg-[#e3f3df] border-[#2f6e3a] ring-1 ring-[#2f6e3a]/50'
                          : isPartial
                            ? 'bg-[#f8f1d4] border-[#c9a24a]'
                            : 'bg-[#fbf3dc] border-[#a9874f]/80 hover:border-[#6e5018]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onInspectCard(row.card)}
                        className="relative w-11 h-15 rounded overflow-hidden border border-[#5c4318] shrink-0 cursor-pointer group"
                        title="Inspect full card stats"
                      >
                        {row.card.imageSmall || row.card.imageNormal ? (
                          <img
                            src={row.card.imageSmall || row.card.imageNormal}
                            alt={row.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                        ) : (
                          <div className="w-full h-full bg-[#2a1c0d]" />
                        )}
                      </button>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {row.isCommander && (
                            <Crown className="w-3.5 h-3.5 text-[#8a6518] shrink-0" />
                          )}
                          <button
                            type="button"
                            onClick={() => onInspectCard(row.card)}
                            className="font-semibold text-sm text-[#2a1606] hover:text-[#7a5414] hover:underline truncate text-left cursor-pointer"
                          >
                            {row.card.name}
                          </button>
                          {row.quantity > 1 && (
                            <span className="px-1.5 py-0.2 rounded-[2px] bg-[#ead9b1] border border-[#a9874f] text-[10px] font-mono-num font-bold text-[#4a2c0c]">
                              ×{row.quantity}
                            </span>
                          )}
                          {row.isFoil && (
                            <span className="text-[10px] font-bold text-[#8a6518]">★ Foil</span>
                          )}
                          {isGC && (
                            <span className="px-1.5 py-0.2 rounded-[2px] bg-[#752718] text-white text-[9px] font-arena font-bold uppercase">
                              GC
                            </span>
                          )}
                          {own.anyPrintingTotal > 0 && (
                            <span className="px-1.5 py-0.2 rounded-[2px] bg-[#dce8f5] border border-[#2b5276]/50 text-[#1d3c5c] text-[10px] font-mono-num font-bold">
                              Own ×{own.anyPrintingTotal}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 mt-0.5 text-xs text-[#5a4325]">
                          <span className="truncate">{row.card.typeLine}</span>
                          <ManaCost cost={row.card.manaCost} size="sm" />
                        </div>
                      </div>

                      <div className="text-right shrink-0 space-y-1">
                        <div className="font-mono-num text-xs font-bold text-[#2f6e3a]">
                          {formatUsd(unitPrice)}
                          {row.quantity > 1 && (
                            <span className="text-[10px] text-[#5a4325] font-normal"> ea</span>
                          )}
                        </div>

                        {row.quantity > 1 ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setRowKeepQty(row, keptQty - 1)}
                              disabled={keptQty <= 0}
                              className="w-6 h-6 rounded-[2px] bg-[#ead9b1] hover:bg-[#dec792] disabled:opacity-35 border border-[#a9874f] flex items-center justify-center cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="min-w-[44px] text-center text-[10px] font-mono-num font-bold text-[#1e4d26]">
                              Keep {keptQty}
                            </span>
                            <button
                              type="button"
                              onClick={() => setRowKeepQty(row, keptQty + 1)}
                              disabled={keptQty >= row.quantity}
                              className="w-6 h-6 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] disabled:opacity-35 text-white flex items-center justify-center cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => toggleRowKeep(row)}
                            className={`px-2.5 py-1 rounded-[2px] text-[11px] font-arena font-bold tracking-wider border cursor-pointer transition-colors ${
                              isKeepingAll
                                ? 'bg-[#2f6e3a] hover:bg-[#24592d] border-[#1d4a25] text-white'
                                : 'bg-[#e3edf7] hover:bg-[#cfe2f5] border-[#2b5276]/60 text-[#1d3c5c]'
                            }`}
                          >
                            {isKeepingAll ? '✓ KEEPING' : 'IN GIFT'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Step 2 Footer */}
            <div className="px-4 py-3 wood-bar flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                CHANGE PRECON
              </button>

              <div className="text-xs text-[#f0e4c6]">
                Keeping <strong className="text-[#a3f0ae]">{keptCount}</strong> ({formatUsd(keptValue)}) •{' '}
                Gift shell has <strong className="text-[#9cc7ea]">{shellCount}</strong> cards
              </div>

              <button
                type="button"
                onClick={() => setStep(3)}
                className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                NEXT: REBUILD GIVEAWAY DECK
                {openSlotsCount > 0 ? ` (${openSlotsCount} OPEN)` : ' (100/100)'}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : loadedPrecon ? (
          /* ================================================================
             STEP 3: REBUILD GIVEAWAY DECK TO 100 CARDS & FINALIZE
             ================================================================ */
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="flex-1 overflow-y-auto p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* LEFT COLUMN: Commander, Auto-Fill & Manual Replacement Picker */}
              <div className="lg:col-span-5 space-y-3">
                {/* Giveaway Commander Card */}
                <div className="parch-inset p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                      <Crown className="w-3.5 h-3.5 text-[#8a6518]" />
                      GIVEAWAY COMMANDER
                    </span>
                    <ColorIdentityPips colors={deckColorIdentity} size="sm" />
                  </div>

                  {activeCommanderEntry ? (
                    <div className="flex items-center gap-2.5 bg-[#fbf3dc] border border-[#c9a24a] rounded-[2px] p-2">
                      {activeCommanderEntry.card.imageSmall && (
                        <img
                          src={activeCommanderEntry.card.imageSmall}
                          alt={activeCommanderEntry.card.name}
                          className="w-9 h-12 rounded object-cover border border-[#5c4318]"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-[#2a1606] truncate">
                          {activeCommanderEntry.card.name}
                        </div>
                        <div className="text-[11px] text-[#5a4325] truncate">
                          {activeCommanderEntry.card.typeLine}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onInspectCard(activeCommanderEntry.card)}
                        className="p-1.5 rounded bg-[#ead9b1] hover:bg-[#dec792] text-[#4a2c0c] cursor-pointer"
                        title="Inspect Commander"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-[2px] bg-[#f8e1dd] border border-[#9e2a1e] p-2 text-xs text-[#752718]">
                      You kept the precon&apos;s commander! Pick a backup commander below or add a legendary from your collection.
                    </div>
                  )}

                  {shellEligibleCommanders.length > 1 && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[#5a4325] shrink-0">Switch:</span>
                      <select
                        value={activeCommanderEntry?.card.id || ''}
                        onChange={(e) => {
                          const found = shellEligibleCommanders.find((c) => c.card.id === e.target.value);
                          setOverrideCommanderCard(found ? found.card : null);
                        }}
                        className="parch-input flex-1 px-2 py-1 text-xs"
                      >
                        {shellEligibleCommanders.map((c) => (
                          <option key={c.card.id} value={c.card.id}>
                            {c.card.name} ({formatUsd(getPreconCardUnitPrice(c.card, c.isFoil))})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Auto-Fill Open Slots Box */}
                <div className="parch-inset p-3 space-y-2.5 bg-[#f6e8c8]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c] flex items-center gap-1.5">
                      <Wand2 className="w-3.5 h-3.5 text-[#8a6518]" />
                      AUTO-FILL OPEN SLOTS
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-[2px] text-[10px] font-mono-num font-bold ${
                        openSlotsCount === 0
                          ? 'bg-[#2f6e3a] text-white'
                          : 'bg-[#2b5276] text-white'
                      }`}
                    >
                      {openSlotsCount === 0 ? '100 / 100 Ready' : `${openSlotsCount} slots open`}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[10px] font-arena font-bold uppercase text-[#5a4325]">
                        Card Pool
                      </label>
                      <select
                        value={poolMode}
                        onChange={(e) => setPoolMode(e.target.value as 'unused-only' | 'all-owned')}
                        className="parch-input w-full px-2 py-1 text-xs"
                      >
                        <option value="unused-only">Loose Collection (Excl. Physical Decks)</option>
                        <option value="all-owned">Entire Collection</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-arena font-bold uppercase text-[#5a4325]">
                        Max Replacement Price
                      </label>
                      <select
                        value={maxPriceUsd === null ? 'any' : String(maxPriceUsd)}
                        onChange={(e) =>
                          setMaxPriceUsd(e.target.value === 'any' ? null : Number(e.target.value))
                        }
                        className="parch-input w-full px-2 py-1 text-xs"
                      >
                        <option value="0.5">≤ $0.50 (Bulk)</option>
                        <option value="1">≤ $1.00 (Budget)</option>
                        <option value="2">≤ $2.00 (Recommended)</option>
                        <option value="5">≤ $5.00</option>
                        <option value="10">≤ $10.00</option>
                        <option value="any">Any Price</option>
                      </select>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-[#4a2c0c] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={padBasicLands}
                      onChange={(e) => setPadBasicLands(e.target.checked)}
                    />
                    Pad remaining slots with Basic Lands if loose collection runs short
                  </label>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAutoFill}
                      disabled={openSlotsCount <= 0}
                      className="flex-1 arena-btn-pink py-2 px-3 text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {openSlotsCount > 0
                        ? `AUTO-FILL ${openSlotsCount} OPEN SLOT${openSlotsCount === 1 ? '' : 'S'}`
                        : 'DECK IS AT 100 CARDS'}
                    </button>
                    {replacements.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setReplacements([])}
                        className="arena-btn-secondary px-2.5 py-2 text-xs cursor-pointer"
                        title="Clear all added replacements"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Manual Card Picker */}
                <div className="parch-inset p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-arena text-xs font-bold uppercase tracking-wider text-[#4a2c0c]">
                      ADD REPLACEMENTS MANUALLY
                    </span>
                    <div className="flex rounded-[2px] bg-[#1f130a] p-0.5 text-[10px] font-arena font-bold">
                      <button
                        type="button"
                        onClick={() => setPickerSource('collection')}
                        className={`px-2 py-0.5 rounded-[2px] cursor-pointer ${
                          pickerSource === 'collection'
                            ? 'bg-[#c9a24a] text-[#2a1c0d]'
                            : 'text-[#e0cba0]'
                        }`}
                      >
                        My Collection
                      </button>
                      <button
                        type="button"
                        onClick={() => setPickerSource('scryfall')}
                        className={`px-2 py-0.5 rounded-[2px] cursor-pointer ${
                          pickerSource === 'scryfall'
                            ? 'bg-[#2b5276] text-white'
                            : 'text-[#e0cba0]'
                        }`}
                      >
                        Any Card
                      </button>
                    </div>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#6e5018] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={pickerQuery}
                      onChange={(e) => setPickerQuery(e.target.value)}
                      placeholder={
                        pickerSource === 'collection'
                          ? 'Search color-legal loose cards in your collection...'
                          : 'Search Scryfall for any color-legal card...'
                      }
                      className="parch-input w-full pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>

                  <div className="max-h-64 overflow-y-auto space-y-1 pr-0.5">
                    {pickerSource === 'collection' ? (
                      manualCollectionCandidates.length === 0 ? (
                        <div className="py-6 text-center text-xs italic text-[#7c623d]">
                          No matching loose collection cards under your price filter.
                        </div>
                      ) : (
                        manualCollectionCandidates.map((item) => {
                          const canCmdr = canBeCommander(item.card);
                          return (
                            <div
                              key={item.card.id}
                              className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2 py-1.5 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onInspectCard(item.card)}
                                    className="font-semibold text-[#2a1606] hover:underline truncate text-left cursor-pointer"
                                  >
                                    {item.card.name}
                                  </button>
                                  <span className="text-[10px] font-mono-num text-[#5a4325]">
                                    (×{item.availableQty})
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 text-[10px] text-[#5a4325]">
                                  <span className="font-mono-num text-[#2f6e3a] font-bold">
                                    {formatUsd(item.price)}
                                  </span>
                                  <span>•</span>
                                  <span className="truncate">{item.card.typeLine}</span>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {canCmdr && !activeCommanderEntry && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleAddManualReplacement(item.card, 'collection', item.isFoil, true)
                                    }
                                    className="px-1.5 py-1 rounded-[2px] bg-[#c9a24a] text-[#2a1c0d] text-[10px] font-bold cursor-pointer"
                                    title="Add as Giveaway Commander"
                                  >
                                    <Crown className="w-3 h-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAddManualReplacement(item.card, 'collection', item.isFoil, false)
                                  }
                                  className="px-2 py-1 rounded-[2px] bg-[#2f6e3a] hover:bg-[#3d884a] text-white text-[10px] font-bold cursor-pointer"
                                >
                                  + Add
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )
                    ) : searchingScryfall ? (
                      <div className="py-6 flex items-center justify-center gap-1.5 text-xs text-[#5a4325]">
                        <Loader2 className="w-4 h-4 animate-spin" /> Searching Scryfall...
                      </div>
                    ) : scryfallResults.length === 0 ? (
                      <div className="py-6 text-center text-xs italic text-[#7c623d]">
                        Type at least 2 characters to search any Commander-legal card.
                      </div>
                    ) : (
                      scryfallResults.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2 py-1.5 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => onInspectCard(c)}
                              className="font-semibold text-[#2a1606] hover:underline truncate block text-left cursor-pointer"
                            >
                              {c.name}
                            </button>
                            <div className="text-[10px] text-[#5a4325]">
                              <span className="font-mono-num text-[#2f6e3a] font-bold">
                                {formatUsd(c.priceUsd ?? c.priceUsdFoil)}
                              </span>{' '}
                              • {c.typeLine}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleAddManualReplacement(c, 'scryfall', false, false)}
                            className="px-2 py-1 rounded-[2px] bg-[#2b5276] hover:bg-[#3a6b98] text-white text-[10px] font-bold cursor-pointer shrink-0"
                          >
                            + Add
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* RIGHT COLUMN: Giveaway Deck Summary, Lists & Finalize Panel */}
              <div className="lg:col-span-7 space-y-3">
                {/* Deck Name + Stats KPI Strip */}
                <div className="parch-inset p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[200px]">
                      <label className="font-arena text-[10px] font-bold uppercase tracking-wider text-[#5a4325]">
                        Giveaway What-If Deck Name
                      </label>
                      <input
                        type="text"
                        value={deckName}
                        onChange={(e) => setDeckName(e.target.value)}
                        placeholder={`Giveaway: ${loadedPrecon.name}`}
                        className="parch-input w-full px-3 py-1.5 text-sm font-bold mt-0.5"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                    <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] p-2">
                      <div className="font-arena text-[9px] uppercase text-[#5a4325]">Deck Size</div>
                      <div
                        className={`text-sm font-mono-num font-extrabold ${
                          giftDeckTotalCards === 100
                            ? 'text-[#2f6e3a]'
                            : giftDeckTotalCards > 100
                              ? 'text-[#9e2a1e]'
                              : 'text-[#2b5276]'
                        }`}
                      >
                        {giftDeckTotalCards} / 100
                      </div>
                    </div>
                    <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] p-2">
                      <div className="font-arena text-[9px] uppercase text-[#5a4325]">Gift Value</div>
                      <div className="text-sm font-mono-num font-extrabold text-[#2a1c0d]">
                        {formatUsd(shellValue + replacementsValue)}
                      </div>
                    </div>
                    <div className="bg-[#e5f3e2] border border-[#2f6e3a]/50 rounded-[2px] p-2">
                      <div className="font-arena text-[9px] uppercase text-[#1e4d26]">You Keep</div>
                      <div className="text-sm font-mono-num font-extrabold text-[#1e4d26]">
                        {keptCount} ({formatUsd(keptValue)})
                      </div>
                    </div>
                    <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] p-2">
                      <div className="font-arena text-[9px] uppercase text-[#5a4325]">Bracket</div>
                      <div className="text-sm font-arena font-extrabold text-[#4a2c0c]">
                        {giftDeckStats ? `B${giftDeckStats.bracket.level}` : '—'}
                      </div>
                    </div>
                    <div className="bg-[#fbf3dc] border border-[#a9874f] rounded-[2px] p-2">
                      <div className="font-arena text-[9px] uppercase text-[#5a4325]">Avg CMC / Salt</div>
                      <div className="text-xs font-mono-num font-bold text-[#2a1c0d] mt-0.5">
                        {giftDeckStats
                          ? `${giftDeckStats.avgCmc.toFixed(2)} • ${giftDeckStats.saltScore.toFixed(1)}`
                          : '—'}
                      </div>
                    </div>
                  </div>

                  {giftDeckStats && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-num text-[#5a4325]">
                      <span>Lands: <strong className="text-[#2a1c0d]">{giftDeckStats.landCount}</strong></span>
                      <span>Ramp: <strong className="text-[#2a1c0d]">{giftDeckStats.roles.ramp}</strong></span>
                      <span>Draw: <strong className="text-[#2a1c0d]">{giftDeckStats.roles.draw}</strong></span>
                      <span>Removal: <strong className="text-[#2a1c0d]">{giftDeckStats.roles.removal}</strong></span>
                      <span>Wipes: <strong className="text-[#2a1c0d]">{giftDeckStats.roles.wipes}</strong></span>
                    </div>
                  )}
                </div>

                {/* Inline Finalize Buy & Giveaway Confirmation Panel */}
                {finalizeOpen && (
                  <div className="rounded-[3px] bg-[#fff5d8] border-2 border-[#8a6518] p-4 space-y-3 shadow-md">
                    <div className="flex items-center justify-between gap-2 border-b border-[#c9a24a] pb-2">
                      <div className="font-arena text-sm font-bold text-[#4a2c0c] flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-[#2f6e3a]" />
                        FINALIZE PRECON BUY &amp; GIVEAWAY
                      </div>
                      <button
                        type="button"
                        onClick={() => setFinalizeOpen(false)}
                        className="text-xs font-semibold text-[#5a4325] hover:underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-[2px] bg-[#e5f3e2] border border-[#2f6e3a]/60 p-2.5 space-y-1">
                        <div className="font-arena font-bold text-[#1e4d26] uppercase text-[10px]">
                          1. Added To Your Collection
                        </div>
                        <div className="font-mono-num font-bold text-sm text-[#1e4d26]">
                          +{keptCount} kept precon card{keptCount === 1 ? '' : 's'}
                        </div>
                        <div className="text-[11px] text-[#2f6e3a]">
                          Market value: {formatUsd(keptValue)}
                        </div>
                      </div>

                      <div className="rounded-[2px] bg-[#f8e1dd] border border-[#9e2a1e]/50 p-2.5 space-y-1">
                        <div className="font-arena font-bold text-[#752718] uppercase text-[10px]">
                          2. Deducted From Your Collection
                        </div>
                        <div className="font-mono-num font-bold text-sm text-[#752718]">
                          −{collectionReplacementsCount} replacement card{collectionReplacementsCount === 1 ? '' : 's'}
                        </div>
                        <div className="text-[11px] text-[#752718]">
                          Untouched precon shell ({shellCount} cards) goes straight to giveaway — untouched in your vault!
                        </div>
                      </div>
                    </div>

                    {keptCount > 0 && (
                      <div className="space-y-1">
                        <label className="font-arena text-[10px] font-bold uppercase text-[#4a2c0c]">
                          How should we log &ldquo;What I Paid&rdquo; for the {keptCount} kept cards?
                        </label>
                        <select
                          value={costSplitMode}
                          onChange={(e) => setCostSplitMode(e.target.value as CostSplitMode)}
                          className="parch-input w-full px-2.5 py-1.5 text-xs"
                        >
                          <option value="even">
                            Split precon cost evenly ({parsedPreconPaid !== null ? `${formatUsd(parsedPreconPaid / keptCount)} / kept card` : 'enter precon price in Step 2 or leave blank'})
                          </option>
                          <option value="proportional">
                            Split precon cost proportionally by market value
                          </option>
                          <option value="zero">Log as $0.00 each (Pull / Gift)</option>
                          <option value="market">Log at current Market Price</option>
                        </select>
                      </div>
                    )}

                    <label className="flex items-center gap-2 text-xs text-[#4a2c0c] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={keepRecordDeck}
                        onChange={(e) => setKeepRecordDeck(e.target.checked)}
                      />
                      Keep a copy of the 100-card Giveaway decklist in What-If Decks as a record
                    </label>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleCopyDecklist}
                        className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedList ? 'COPIED DECKLIST ✓' : 'COPY GIFT DECKLIST'}
                      </button>
                      <button
                        type="button"
                        onClick={handleFinalizeGiveaway}
                        disabled={finalizing}
                        className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {finalizing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Gift className="w-3.5 h-3.5" />
                        )}
                        CONFIRM BUY &amp; GIVEAWAY
                      </button>
                    </div>
                  </div>
                )}

                {/* Sub-tabs: Replacements / Keeping / Full Gift Deck */}
                <div className="parch-inset p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#a9874f]/60 pb-2">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setReviewTab('replacements')}
                        className={`px-2.5 py-1 rounded-[2px] text-xs font-arena font-bold cursor-pointer ${
                          reviewTab === 'replacements'
                            ? 'bg-[#2b5276] text-white'
                            : 'bg-[#ead9b1] text-[#4a2c0c] hover:bg-[#dec792]'
                        }`}
                      >
                        Replacements ({replacementsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setReviewTab('keeping')}
                        className={`px-2.5 py-1 rounded-[2px] text-xs font-arena font-bold cursor-pointer ${
                          reviewTab === 'keeping'
                            ? 'bg-[#2f6e3a] text-white'
                            : 'bg-[#ead9b1] text-[#4a2c0c] hover:bg-[#dec792]'
                        }`}
                      >
                        Keeping ({keptCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setReviewTab('full')}
                        className={`px-2.5 py-1 rounded-[2px] text-xs font-arena font-bold cursor-pointer ${
                          reviewTab === 'full'
                            ? 'bg-[#8a6518] text-white'
                            : 'bg-[#ead9b1] text-[#4a2c0c] hover:bg-[#dec792]'
                        }`}
                      >
                        Full Gift Deck ({giftDeckTotalCards})
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleCopyDecklist}
                      className="text-xs font-semibold text-[#2b5276] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedList ? <Check className="w-3.5 h-3.5 text-[#2f6e3a]" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedList ? 'Copied!' : 'Copy List'}
                    </button>
                  </div>

                  {reviewTab === 'replacements' ? (
                    replacements.length === 0 ? (
                      <div className="py-10 text-center text-xs italic text-[#5a4325] space-y-1">
                        <div>No replacement cards added yet.</div>
                        {openSlotsCount > 0 && (
                          <div>
                            Click <strong>AUTO-FILL {openSlotsCount} OPEN SLOTS</strong> on the left or pick cards manually!
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="max-h-80 overflow-y-auto space-y-1.5 pr-0.5">
                        {replacements.map((rep, idx) => (
                          <div
                            key={`${rep.card.id}-${rep.source}-${idx}`}
                            className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f]/70 rounded-[2px] px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => onInspectCard(rep.card)}
                                  className="font-semibold text-[#2a1606] hover:underline truncate text-left cursor-pointer"
                                >
                                  {rep.quantity > 1 ? `${rep.quantity}× ` : ''}
                                  {rep.card.name}
                                </button>
                                <span
                                  className={`px-1.5 py-0.2 rounded-[2px] text-[9px] font-arena font-bold uppercase ${
                                    rep.source === 'collection'
                                      ? 'bg-[#dcecd8] text-[#1e4d26]'
                                      : rep.source === 'basic-pad'
                                        ? 'bg-[#ead9b1] text-[#5a4325]'
                                        : 'bg-[#dce8f5] text-[#1d3c5c]'
                                  }`}
                                >
                                  {rep.source === 'collection'
                                    ? 'From Collection'
                                    : rep.source === 'basic-pad'
                                      ? 'Basic Pad'
                                      : 'Theorycraft'}
                                </span>
                                <span className="text-[10px] text-[#7a5414]">{rep.reason}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono-num text-[#2f6e3a] font-bold">
                                {formatUsd(getPreconCardUnitPrice(rep.card, rep.isFoil) * rep.quantity)}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleRemoveReplacement(idx)}
                                className="p-1 rounded hover:bg-[#f8e1dd] text-[#9e2a1e] cursor-pointer"
                                title="Remove replacement"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : reviewTab === 'keeping' ? (
                    keptEntries.length === 0 ? (
                      <div className="py-10 text-center text-xs italic text-[#5a4325]">
                        No cards marked to keep yet. Go back to Step 2 to pull cards from the precon!
                      </div>
                    ) : (
                      <div className="max-h-80 overflow-y-auto space-y-1.5 pr-0.5">
                        {keptEntries.map((k) => (
                          <div
                            key={getPreconRowKey(k)}
                            className="flex items-center justify-between gap-2 bg-[#e5f3e2] border border-[#2f6e3a]/50 rounded-[2px] px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <button
                                type="button"
                                onClick={() => onInspectCard(k.card)}
                                className="font-semibold text-[#1e4d26] hover:underline truncate text-left cursor-pointer"
                              >
                                {k.quantity > 1 ? `${k.quantity}× ` : ''}
                                {k.card.name}
                              </button>
                              <span className="ml-2 text-[10px] text-[#2f6e3a]">
                                {k.card.setCode} #{k.card.collectorNumber}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono-num font-bold text-[#1e4d26]">
                                {formatUsd(getPreconCardUnitPrice(k.card, k.isFoil) * k.quantity)}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  const match = loadedPrecon.cards.find((r) => r.card.id === k.card.id);
                                  if (match) setRowKeepQty(match, 0);
                                }}
                                className="px-1.5 py-0.5 rounded-[2px] bg-[#fbf3dc] border border-[#a9874f] text-[10px] font-semibold text-[#4a2c0c] cursor-pointer"
                              >
                                Return
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="max-h-80 overflow-y-auto space-y-1 pr-0.5">
                      {[...finalGiftDeckCards]
                        .sort((a, b) => {
                          if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
                          return a.card.name.localeCompare(b.card.name);
                        })
                        .map((entry, idx) => (
                          <div
                            key={`${entry.card.id}-${idx}`}
                            className="flex items-center justify-between gap-2 bg-[#fbf3dc] border border-[#a9874f]/60 rounded-[2px] px-2.5 py-1 text-xs"
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {entry.isCommander && (
                                <Crown className="w-3 h-3 text-[#8a6518] shrink-0" />
                              )}
                              <span className="font-mono-num font-bold text-[#5a4325] w-6 shrink-0">
                                {entry.quantity}×
                              </span>
                              <button
                                type="button"
                                onClick={() => onInspectCard(entry.card)}
                                className="font-medium text-[#2a1606] hover:underline truncate text-left cursor-pointer"
                              >
                                {entry.card.name}
                              </button>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <ManaCost cost={entry.card.manaCost} size="sm" />
                              <span className="font-mono-num text-[11px] text-[#2f6e3a] w-12 text-right">
                                {formatUsd(getPreconCardUnitPrice(entry.card, entry.isFoil) * entry.quantity)}
                              </span>
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Step 3 Footer */}
            <div className="px-4 py-3 wood-bar flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="arena-btn-secondary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                BACK TO KEEP PICKER
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveAsWhatIf}
                  disabled={savingWhatIf || finalGiftDeckCards.length === 0}
                  className="arena-btn-cyan px-3.5 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {savingWhatIf ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FlaskConical className="w-3.5 h-3.5" />
                  )}
                  {initialWhatIfDeck ? 'UPDATE WHAT-IF DECK' : 'SAVE AS WHAT-IF DECK'}
                </button>

                <button
                  type="button"
                  onClick={() => setFinalizeOpen((v) => !v)}
                  disabled={finalGiftDeckCards.length === 0}
                  className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Layers className="w-3.5 h-3.5" />
                  FINALIZE BUY &amp; GIVEAWAY
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};

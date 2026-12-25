import React, { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import { api } from './api';
import type {
  ActiveTab,
  ArchidektCardMeta,
  ArchidektPreview,
  CardData,
  CommanderDeck,
  DeckCardEntry,
  DeckKind,
  PreconDeconstructPlan,
  VaultData,
  WantListItem,
} from './types';
import { TopNav } from './components/common/TopNav';
import { HomeView } from './views/HomeView';
import {
  buildProxyCardData,
  getDeckKind,
  getExactOwnedCount,
  getOwnershipSummary,
  getPrimaryCardType,
  isProxyCard,
} from './utils/mtg';
import type { ProxySavePayload } from './views/ProxyStudioView';

// Code-split heavy views and modals (keeps tesseract.js & modals out of the initial startup bundle)
const CollectionView = lazy(() =>
  import('./views/CollectionView').then((m) => ({ default: m.CollectionView }))
);
const DecksView = lazy(() =>
  import('./views/DecksView').then((m) => ({ default: m.DecksView }))
);
const DeckbuildingView = lazy(() =>
  import('./views/DeckbuildingView').then((m) => ({ default: m.DeckbuildingView }))
);
const ProxyStudioView = lazy(() =>
  import('./views/ProxyStudioView').then((m) => ({ default: m.ProxyStudioView }))
);
const ArenaView = lazy(() =>
  import('./views/ArenaView').then((m) => ({ default: m.ArenaView }))
);
const ExplorerView = lazy(() =>
  import('./views/ExplorerView').then((m) => ({ default: m.ExplorerView }))
);
const WantListView = lazy(() =>
  import('./views/WantListView').then((m) => ({ default: m.WantListView }))
);
const CardModal = lazy(() =>
  import('./components/collection/CardModal').then((m) => ({ default: m.CardModal }))
);
const ArchidektImportModal = lazy(() =>
  import('./components/deck/ArchidektImportModal').then((m) => ({ default: m.ArchidektImportModal }))
);
const CameraScannerModal = lazy(() =>
  import('./components/scanner/CameraScannerModal').then((m) => ({ default: m.CameraScannerModal }))
);

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<
  { children: React.ReactNode; onReset?: () => void },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    const msg = error?.message || '';
    const isStaleChunk =
      /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk/i.test(
        msg
      );
    if (isStaleChunk) {
      const key = 'mtg_chunk_reload_once';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
        return;
      }
      sessionStorage.removeItem(key);
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="arena-panel p-6 max-w-lg mx-auto my-12 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-[#9e2a1e] mx-auto" />
          <h2 className="font-arena text-lg text-[#4a2c0c] font-bold">Something Went Wrong</h2>
          <p className="text-sm text-[#5a4325] break-words">
            {this.state.error.message || 'An unexpected display error occurred.'}
          </p>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onReset?.();
              }}
              className="arena-btn-secondary px-4 py-2 text-xs cursor-pointer"
            >
              TRY AGAIN
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="arena-btn-primary px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              RELOAD APP
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [vault, setVault] = useState<VaultData>({
    version: 1,
    collection: {},
    decks: [],
    wantList: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [archidektOpen, setArchidektOpen] = useState(false);
  const [importPreset, setImportPreset] = useState<'import' | 'receive'>('import');
  const [importDefaultKind, setImportDefaultKind] = useState<DeckKind | undefined>(undefined);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [validateDeckTarget, setValidateDeckTarget] = useState<CommanderDeck | null>(null);
  const [validateCollectionMode, setValidateCollectionMode] = useState(false);
  const [buildPhysicalDeckMode, setBuildPhysicalDeckMode] = useState(false);
  const [buildPhysicalDeckTarget, setBuildPhysicalDeckTarget] = useState<CommanderDeck | null>(null);
  const [buildDeckPreset, setBuildDeckPreset] = useState<{
    name?: string;
    collectionSync?: 'ensure' | 'add-all' | 'none';
    totalPaidUsd?: number | null;
  } | null>(null);
  const [arenaInitialDeck, setArenaInitialDeck] = useState<CommanderDeck | null>(null);
  const [proxyStudioInitialCard, setProxyStudioInitialCard] = useState<CardData | null>(null);
  const [cardMeta, setCardMeta] = useState<Record<string, ArchidektCardMeta>>({});

  // Global Card Inspector / Printings Modal State
  const [inspected, setInspected] = useState<{
    card: CardData;
    tab: 'details' | 'printings';
    onSwapPrinting?: (newCard: CardData) => void;
  } | null>(null);

  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const attemptedMetaUidsRef = useRef<Set<string>>(new Set());

  const handleInspectCard = useCallback(
    (card: CardData, tab: 'details' | 'printings' = 'details') => {
      setInspected({ card, tab });
    },
    []
  );

  const flashToast = (msg: string) => {
    setGlobalToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setGlobalToast(null);
      toastTimerRef.current = null;
    }, 2600);
  };

  useEffect(() => {
    let priceSyncTimer: number | null = null;
    api
      .getVault()
      .then((data) => {
        setVault(data);
        // Defer background market price sync so initial load & first clicks stay 100% responsive
        priceSyncTimer = window.setTimeout(() => {
          api
            .syncArchidektPrices(false)
            .then((res) => {
              if (res.ok && res.updatedCards > 0 && res.vault) {
                setVault(res.vault);
              }
            })
            .catch(() => {
              // graceful fallback if offline
            });
        }, 3000);
      })
      .catch((err) => setLoadError(err.message || 'Could not reach local Vault server'))
      .finally(() => setLoading(false));
    return () => {
      if (priceSyncTimer !== null) window.clearTimeout(priceSyncTimer);
    };
  }, []);

  // Fetch & cache exact EDHREC/Archidekt salt + bracket metadata for all cards in decks
  useEffect(() => {
    const missingUids = new Set<string>();
    for (const deck of vault.decks) {
      for (const entry of deck.cards) {
        const uid = entry.card.id;
        if (uid && !cardMeta[uid] && !attemptedMetaUidsRef.current.has(uid)) {
          missingUids.add(uid);
        }
      }
    }
    if (missingUids.size === 0) return;
    for (const uid of missingUids) attemptedMetaUidsRef.current.add(uid);
    let cancelled = false;
    api
      .getArchidektCardMeta([...missingUids])
      .then((res) => {
        if (!cancelled && res.meta && Object.keys(res.meta).length > 0) {
          setCardMeta((prev) => ({ ...prev, ...res.meta }));
        }
      })
      .catch(() => {
        // Allow retry if offline error occurred
        for (const uid of missingUids) attemptedMetaUidsRef.current.delete(uid);
      });
    return () => {
      cancelled = true;
    };
  }, [vault.decks]);

  const totalOwnedCount = useMemo(
    () =>
      Object.values(vault.collection).reduce(
        (sum, e) => sum + (e.quantity || 0) + (e.foilQuantity || 0),
        0
      ),
    [vault.collection]
  );

  const replaceSingleDeck = (list: CommanderDeck[], deck: CommanderDeck): CommanderDeck[] => {
    const idx = list.findIndex((d) => d.id === deck.id);
    if (idx === -1) return [deck, ...list];
    const next = [...list];
    next[idx] = deck;
    return next;
  };

  // Collection handlers (optimistic 0ms UI + tiny ~1.5 KB delta response!)
  const handleUpdateCollection = async (
    card: CardData,
    quantity: number,
    foilQuantity: number,
    options?: {
      purchasePriceUsd?: number | null;
      copyPrices?: (number | null)[];
      addedCopyPriceUsd?: number | null;
    }
  ) => {
    const prevEntry = vault.collection[card.id];
    const now = new Date().toISOString();
    setVault((prev) => {
      const nextCol = { ...prev.collection };
      if (quantity <= 0 && foilQuantity <= 0) {
        delete nextCol[card.id];
      } else {
        const cur = prev.collection[card.id];
        nextCol[card.id] = {
          card: card || cur?.card,
          quantity: Math.max(0, quantity),
          foilQuantity: Math.max(0, foilQuantity),
          purchasePriceUsd:
            options?.purchasePriceUsd !== undefined
              ? options.purchasePriceUsd
              : cur?.purchasePriceUsd ?? null,
          copyPrices: options?.copyPrices ?? cur?.copyPrices,
          notes: cur?.notes || '',
          addedAt: cur?.addedAt || now,
          updatedAt: now,
        };
      }
      return { ...prev, collection: nextCol };
    });

    try {
      const res = await api.updateCollection(card.id, {
        card,
        quantity,
        foilQuantity,
        ...(options?.purchasePriceUsd !== undefined
          ? { purchasePriceUsd: options.purchasePriceUsd }
          : {}),
        ...(options?.copyPrices !== undefined ? { copyPrices: options.copyPrices } : {}),
        ...(options?.addedCopyPriceUsd !== undefined
          ? { addedCopyPriceUsd: options.addedCopyPriceUsd }
          : {}),
      });
      setVault((prev) => {
        if (res.collection) return { ...prev, collection: res.collection };
        const nextCol = { ...prev.collection };
        if (res.entry) nextCol[card.id] = res.entry;
        else delete nextCol[card.id];
        return { ...prev, collection: nextCol };
      });
    } catch (err) {
      // Rollback on failure
      setVault((prev) => {
        const nextCol = { ...prev.collection };
        if (prevEntry) nextCol[card.id] = prevEntry;
        else delete nextCol[card.id];
        return { ...prev, collection: nextCol };
      });
      throw err;
    }
  };

  const handleSwapCollectionPrinting = async (fromCardId: string | null, toCard: CardData) => {
    const res = await api.swapCollectionPrinting(fromCardId, toCard);
    setVault((prev) => {
      if (res.collection) return { ...prev, collection: res.collection };
      const nextCol = { ...prev.collection };
      if (fromCardId && fromCardId !== toCard.id) delete nextCol[fromCardId];
      if (res.entry) nextCol[toCard.id] = res.entry;
      return { ...prev, collection: nextCol };
    });
    flashToast(
      fromCardId
        ? `Collection printing switched to ${toCard.setCode} #${toCard.collectorNumber}`
        : `Added ${toCard.name} (${toCard.setCode} #${toCard.collectorNumber}) to Collection`
    );
  };

  const handleQuickAddCollection = async (
    card: CardData,
    isFoil: boolean,
    purchasePriceUsd?: number | null
  ) => {
    const existing = vault.collection[card.id];
    const nextQty = (existing?.quantity || 0) + (isFoil ? 0 : 1);
    const nextFoil = (existing?.foilQuantity || 0) + (isFoil ? 1 : 0);
    await handleUpdateCollection(
      card,
      nextQty,
      nextFoil,
      purchasePriceUsd !== undefined ? { addedCopyPriceUsd: purchasePriceUsd } : undefined
    );
    flashToast(`Added ${card.name} (${card.setCode}${isFoil ? ' Foil' : ''}) to Collection`);
  };

  const handleBulkAddScannedItems = async (
    items: { card: CardData; quantity: number; foilQuantity: number; purchasePriceUsd?: number | null }[],
    totalBulkCost?: number | null
  ) => {
    const res = await api.bulkAddCollectionItems(items, totalBulkCost);
    setVault((prev) => ({ ...prev, collection: res.collection }));
    if (totalBulkCost !== undefined && totalBulkCost !== null && res.addedCount > 0) {
      const perCard = totalBulkCost / res.addedCount;
      flashToast(
        `Added ${res.addedCount} scanned cards ($${totalBulkCost.toFixed(2)} ÷ ${res.addedCount} = $${perCard.toFixed(2)}/card)`
      );
    } else {
      flashToast(`Added ${res.addedCount} scanned cards to Collection`);
    }
    return { addedCount: res.addedCount, perCardCost: res.perCardCost ?? null };
  };

  const handleBulkAddText = async (lines: string) => {
    const res = await api.bulkAddCollectionText(lines);
    setVault((prev) => ({ ...prev, collection: res.collection }));
    return { addedCount: res.addedCount, notFound: res.notFound };
  };

  // Deck handlers
  const handleCreateDeck = async (
    name: string,
    kind: DeckKind = 'collection',
    ownerName?: string
  ) => {
    const res = await api.createDeck({
      name,
      kind,
      ownerName: ownerName?.trim() || undefined,
      cards: [],
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    return res.deck;
  };

  const handleCreateWhatIfDeck = async (sourceDeck: CommanderDeck) => {
    const existingCount = vault.decks.filter(
      (d) => getDeckKind(d) === 'whatif' && d.derivedFromDeckId === sourceDeck.id
    ).length;
    const baseName = `${sourceDeck.name} — What If`;
    const name = existingCount > 0 ? `${baseName} #${existingCount + 1}` : baseName;
    const clonedCards = sourceDeck.cards.map((entry) => ({
      ...entry,
      card: { ...entry.card },
    }));
    const clonedTokens = (sourceDeck.tokens || []).map((t) => ({
      ...t,
      card: { ...t.card },
      createdBy: [...t.createdBy],
    }));
    const res = await api.createDeck({
      name,
      kind: 'whatif',
      derivedFromDeckId: sourceDeck.id,
      derivedFromDeckName: sourceDeck.name,
      description: `What-If copy derived from "${sourceDeck.name}".`,
      coverArt: sourceDeck.coverArt,
      cards: clonedCards,
      tokens: clonedTokens.length > 0 ? clonedTokens : undefined,
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    setSelectedDeckId(res.deck.id);
    flashToast(`Created What-If copy "${res.deck.name}"`);
    return res.deck;
  };

  const handleSaveBuiltWhatIfDeck = async (payload: {
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => {
    const res = await api.createDeck({
      name: payload.name,
      kind: 'sandbox',
      description: payload.description,
      coverArt: payload.coverArt,
      cards: payload.cards,
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    setSelectedDeckId(res.deck.id);
    setActiveTab('decks');
    flashToast(`Created synergistic What-If deck "${res.deck.name}"!`);
    return res.deck;
  };

  const handleSaveBuiltDeckFromBuilder = async (payload: {
    name: string;
    kind: DeckKind;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
  }) => {
    const res = await api.createDeck({
      name: payload.name,
      kind: payload.kind,
      description: payload.description,
      coverArt: payload.coverArt,
      cards: payload.cards,
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    setSelectedDeckId(res.deck.id);
    setActiveTab('decks');
    const kindText =
      payload.kind === 'whatif'
        ? 'What-If'
        : payload.kind === 'sandbox'
          ? 'Sandbox'
          : payload.kind === 'friend'
            ? "Friend's"
            : 'Physical';
    flashToast(`Saved ${kindText} deck "${res.deck.name}"!`);
    return res.deck;
  };

  const handleGiveAwayDeck = async (deck: CommanderDeck) => {
    const res = await api.giveAwayDeck(deck.id, { deductFromCollection: true });
    setVault(res.vault);
    if (selectedDeckId === deck.id) setSelectedDeckId(null);
    flashToast(
      `Gave away "${res.deckName}" and removed ${res.deductedCount} card(s) from your Collection.`
    );
  };

  const handleCreateWhatIfWithSwaps = async (
    sourceDeck: CommanderDeck,
    swaps: { addCard: CardData; cutEntry: DeckCardEntry | null }[]
  ) => {
    let nextCards: DeckCardEntry[] = sourceDeck.cards.map((entry) => ({
      ...entry,
      card: { ...entry.card },
    }));

    for (const swap of swaps) {
      if (swap.cutEntry) {
        const cut = swap.cutEntry;
        const cutIdx = nextCards.findIndex(
          (c) =>
            c.card.id === cut.card.id &&
            Boolean(c.isMaybeboard) === Boolean(cut.isMaybeboard)
        );
        if (cutIdx !== -1) {
          if (nextCards[cutIdx].quantity > 1) {
            nextCards[cutIdx] = {
              ...nextCards[cutIdx],
              quantity: nextCards[cutIdx].quantity - 1,
            };
          } else {
            nextCards.splice(cutIdx, 1);
          }
        }
      }
      const alreadyIdx = nextCards.findIndex(
        (c) => !c.isMaybeboard && c.card.name.toLowerCase() === swap.addCard.name.toLowerCase()
      );
      if (alreadyIdx === -1) {
        nextCards.push({
          card: swap.addCard,
          quantity: 1,
          category: getPrimaryCardType(swap.addCard.typeLine),
          isCommander: false,
        });
      }
    }

    const existingCount = vault.decks.filter(
      (d) => getDeckKind(d) === 'whatif' && d.derivedFromDeckId === sourceDeck.id
    ).length;
    const baseName = `${sourceDeck.name} — Upgrades`;
    const name = existingCount > 0 ? `${baseName} #${existingCount + 1}` : baseName;
    const res = await api.createDeck({
      name,
      kind: 'whatif',
      derivedFromDeckId: sourceDeck.id,
      derivedFromDeckName: sourceDeck.name,
      description: `What-If upgrade test for "${sourceDeck.name}" with ${swaps.length} owned card swap(s).`,
      coverArt: sourceDeck.coverArt,
      cards: nextCards,
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    setSelectedDeckId(res.deck.id);
    flashToast(`Created What-If copy "${res.deck.name}" with ${swaps.length} upgrade(s)!`);
    return res.deck;
  };

  const handleSavePreconDeconstructDeck = async (payload: {
    existingDeckId?: string | null;
    name: string;
    description: string;
    coverArt: string;
    cards: DeckCardEntry[];
    preconDeconstruct: PreconDeconstructPlan;
  }) => {
    if (payload.existingDeckId) {
      const res = await api.updateDeck(payload.existingDeckId, {
        name: payload.name,
        description: payload.description,
        coverArt: payload.coverArt,
        cards: payload.cards,
        preconDeconstruct: payload.preconDeconstruct,
      });
      setVault((prev) => ({
        ...prev,
        decks: res.decks || replaceSingleDeck(prev.decks, res.deck),
      }));
      setSelectedDeckId(res.deck.id);
      setActiveTab('decks');
      flashToast(`Updated Precon Giveaway What-If deck "${res.deck.name}"!`);
      return res.deck;
    }
    const res = await api.createDeck({
      name: payload.name,
      kind: 'sandbox',
      description: payload.description,
      coverArt: payload.coverArt,
      cards: payload.cards,
      preconDeconstruct: payload.preconDeconstruct,
    });
    setVault((prev) => ({ ...prev, decks: res.decks }));
    setSelectedDeckId(res.deck.id);
    setActiveTab('decks');
    flashToast(`Saved Precon Giveaway What-If deck "${res.deck.name}"!`);
    return res.deck;
  };

  const handleFinalizedPreconVault = (
    nextVault: VaultData,
    summaryText: string,
    deletedDeckId?: string | null
  ) => {
    setVault(nextVault);
    if (deletedDeckId && selectedDeckId === deletedDeckId) {
      setSelectedDeckId(null);
    }
    flashToast(summaryText);
  };

  const handleSaveScannedPhysicalDeck = async (payload: {
    targetDeckId?: string | null;
    name: string;
    coverArt: string;
    cards: DeckCardEntry[];
    collectionSync: 'ensure' | 'add-all' | 'none';
    totalPaidUsd?: number | null;
  }) => {
    const existingDeck = payload.targetDeckId
      ? vault.decks.find((d) => d.id === payload.targetDeckId) || null
      : null;

    // 1. Merge scanned cards with existing deck cards (if appending) or start fresh
    const mergedCards: DeckCardEntry[] = existingDeck
      ? existingDeck.cards.map((e) => ({ ...e }))
      : [];

    for (const incoming of payload.cards) {
      const idx = mergedCards.findIndex(
        (e) =>
          !e.isMaybeboard &&
          e.card.id === incoming.card.id &&
          Boolean(e.isFoil) === Boolean(incoming.isFoil)
      );
      if (idx !== -1) {
        const prev = mergedCards[idx];
        const nextIsCmdr = prev.isCommander || incoming.isCommander;
        mergedCards[idx] = {
          ...prev,
          quantity: nextIsCmdr ? 1 : prev.quantity + incoming.quantity,
          isCommander: nextIsCmdr,
          category: nextIsCmdr ? 'Commander' : prev.category,
        };
      } else {
        mergedCards.push({ ...incoming });
      }
    }

    // 2. Sync scanned cards into the user's Collection according to chosen sync mode
    let syncedAddedCount = 0;
    if (payload.collectionSync === 'add-all') {
      const byId = new Map<string, { card: CardData; quantity: number; foilQuantity: number }>();
      for (const entry of payload.cards) {
        const cur = byId.get(entry.card.id) || { card: entry.card, quantity: 0, foilQuantity: 0 };
        if (entry.isFoil) cur.foilQuantity += entry.quantity;
        else cur.quantity += entry.quantity;
        byId.set(entry.card.id, cur);
      }
      const items = [...byId.values()].filter((i) => i.quantity + i.foilQuantity > 0);
      if (items.length > 0) {
        const colRes = await api.bulkAddCollectionItems(items, payload.totalPaidUsd ?? null);
        setVault((prev) => ({ ...prev, collection: colRes.collection }));
        syncedAddedCount = colRes.addedCount;
      }
    } else if (payload.collectionSync === 'ensure') {
      // Ensure Collection owns at least the printing quantities needed by this physical deck (no double-counting!)
      const neededById = new Map<string, { card: CardData; normal: number; foil: number }>();
      for (const entry of mergedCards) {
        if (entry.isMaybeboard) continue;
        const cur = neededById.get(entry.card.id) || { card: entry.card, normal: 0, foil: 0 };
        if (entry.isFoil) cur.foil += entry.quantity;
        else cur.normal += entry.quantity;
        neededById.set(entry.card.id, cur);
      }
      const deltaItems: { card: CardData; quantity: number; foilQuantity: number }[] = [];
      for (const [cardId, need] of neededById.entries()) {
        const owned = vault.collection[cardId];
        const addNormal = Math.max(0, need.normal - (owned?.quantity || 0));
        const addFoil = Math.max(0, need.foil - (owned?.foilQuantity || 0));
        if (addNormal > 0 || addFoil > 0) {
          deltaItems.push({ card: need.card, quantity: addNormal, foilQuantity: addFoil });
        }
      }
      if (deltaItems.length > 0) {
        const colRes = await api.bulkAddCollectionItems(deltaItems, payload.totalPaidUsd ?? null);
        setVault((prev) => ({ ...prev, collection: colRes.collection }));
        syncedAddedCount = colRes.addedCount;
      }
    }

    // 3. Create or update the Physical Deck
    const scannedTotal = payload.cards.reduce((s, e) => s + e.quantity, 0);
    if (existingDeck) {
      const patch: Partial<CommanderDeck> = { cards: mergedCards };
      if (!existingDeck.coverArt && payload.coverArt) {
        patch.coverArt = payload.coverArt;
      }
      const res = await api.updateDeck(existingDeck.id, patch);
      setVault((prev) => ({
        ...prev,
        decks: res.decks || replaceSingleDeck(prev.decks, res.deck),
      }));
      setSelectedDeckId(existingDeck.id);
      setActiveTab('decks');
      const syncSuffix =
        syncedAddedCount > 0 ? ` (+${syncedAddedCount} synced to Collection)` : '';
      flashToast(`Added ${scannedTotal} scanned cards to "${existingDeck.name}"${syncSuffix}!`);
    } else {
      const res = await api.createDeck({
        name: payload.name,
        kind: 'collection',
        description: `Built by scanning ${scannedTotal} physical cards with the Camera Scanner.`,
        coverArt: payload.coverArt,
        cards: mergedCards,
      });
      setVault((prev) => ({ ...prev, decks: res.decks }));
      setSelectedDeckId(res.deck.id);
      setActiveTab('decks');
      const syncSuffix =
        syncedAddedCount > 0 ? ` & synced ${syncedAddedCount} new cards to Collection` : '';
      flashToast(`Created Physical Deck "${res.deck.name}" (${scannedTotal} cards)${syncSuffix}!`);
    }
  };

  const handleUpdateDeck = async (deckId: string, patch: Partial<CommanderDeck>) => {
    const prevDeck = vault.decks.find((d) => d.id === deckId);
    if (prevDeck) {
      const optimistic: CommanderDeck = {
        ...prevDeck,
        ...patch,
        id: prevDeck.id,
        updatedAt: new Date().toISOString(),
      };
      setVault((prev) => ({ ...prev, decks: replaceSingleDeck(prev.decks, optimistic) }));
    }
    try {
      const res = await api.updateDeck(deckId, patch);
      setVault((prev) => ({
        ...prev,
        decks: res.decks || replaceSingleDeck(prev.decks, res.deck),
      }));
    } catch (err) {
      if (prevDeck) {
        setVault((prev) => ({ ...prev, decks: replaceSingleDeck(prev.decks, prevDeck) }));
      }
      throw err;
    }
  };

  const handleDeleteDeck = async (deckId: string) => {
    const res = await api.deleteDeck(deckId);
    setVault((prev) => ({ ...prev, decks: res.decks }));
    if (selectedDeckId === deckId) setSelectedDeckId(null);
  };

  // Strict 1-of singleton add (replaces printing if same card name already in deck; enforces collection-only for real decks)
  const handleAddSingletonToDeck = async (deckId: string, card: CardData) => {
    const deck = vault.decks.find((d) => d.id === deckId);
    if (!deck) return;
    const isRealDeck = getDeckKind(deck) === 'collection';
    if (isRealDeck && getExactOwnedCount(card.id, vault.collection) <= 0) {
      flashToast(`Add ${card.name} (${card.setCode} #${card.collectorNumber}) to your Collection first.`);
      return;
    }

    const nameLower = card.name.toLowerCase();
    const existingIdx = deck.cards.findIndex(
      (c) =>
        !c.isMaybeboard &&
        ((card.oracleId && c.card.oracleId === card.oracleId) ||
          c.card.name.toLowerCase() === nameLower)
    );
    const nextCards = [...deck.cards];
    if (existingIdx !== -1) {
      nextCards[existingIdx] = { ...nextCards[existingIdx], card, quantity: 1 };
      await handleUpdateDeck(deckId, { cards: nextCards });
      flashToast(`Switched ${card.name} in ${deck.name} to ${card.setCode} #${card.collectorNumber}`);
    } else {
      nextCards.push({
        card,
        quantity: 1,
        category: getPrimaryCardType(card.typeLine),
        isCommander: false,
        isMaybeboard: false,
      });
      await handleUpdateDeck(deckId, { cards: nextCards });
      flashToast(`Added ${card.name} to ${deck.name}`);
    }
  };

  const handleRemoveCardFromDeck = async (deckId: string, card: CardData) => {
    const deck = vault.decks.find((d) => d.id === deckId);
    if (!deck) return;
    const nameLower = card.name.toLowerCase();
    const nextCards = deck.cards.filter(
      (c) =>
        c.isMaybeboard ||
        !(
          c.card.id === card.id ||
          (card.oracleId && c.card.oracleId === card.oracleId) ||
          c.card.name.toLowerCase() === nameLower
        )
    );
    await handleUpdateDeck(deckId, { cards: nextCards });
    flashToast(`Removed ${card.name} from ${deck.name}`);
  };

  const handleSetDeckPrintingQty = async (deckId: string, card: CardData, exactQty: number) => {
    const deck = vault.decks.find((d) => d.id === deckId);
    if (!deck) return;
    const targetQty = Math.max(0, Math.floor(exactQty));
    const nextCards = [...deck.cards];
    const idx = nextCards.findIndex((c) => c.card.id === card.id && !c.isMaybeboard);
    if (idx !== -1) {
      if (targetQty <= 0) {
        nextCards.splice(idx, 1);
      } else {
        nextCards[idx] = { ...nextCards[idx], quantity: targetQty };
      }
    } else if (targetQty > 0) {
      nextCards.push({
        card,
        quantity: targetQty,
        category: getPrimaryCardType(card.typeLine),
        isCommander: false,
        isMaybeboard: false,
      });
    }
    await handleUpdateDeck(deckId, { cards: nextCards });
  };

  const handleApplyOwnedPrintingsToDeck = async (
    deckId: string,
    cardRef: CardData,
    mode: 'put_all' | 'fill_existing'
  ) => {
    const deck = vault.decks.find((d) => d.id === deckId);
    if (!deck) return;
    const own = getOwnershipSummary(cardRef, vault.collection);
    if (own.ownedPrintings.length === 0) return;

    const targetName = cardRef.name.toLowerCase();
    const isSameCard = (c: CardData) =>
      (cardRef.oracleId && c.oracleId === cardRef.oracleId) ||
      c.name.toLowerCase() === targetName;

    const existingSameCards = deck.cards.filter((e) => !e.isMaybeboard && isSameCard(e.card));
    const existingTotal = existingSameCards.reduce((s, e) => s + e.quantity, 0);
    const otherCards = deck.cards.filter((e) => e.isMaybeboard || !isSameCard(e.card));

    const newLandEntries: DeckCardEntry[] = [];
    if (mode === 'put_all' || existingTotal === 0) {
      for (const oe of own.ownedPrintings) {
        const qty = (oe.quantity || 0) + (oe.foilQuantity || 0);
        if (qty <= 0) continue;
        newLandEntries.push({
          card: oe.card,
          quantity: qty,
          isFoil: oe.quantity === 0 && oe.foilQuantity > 0,
          category: getPrimaryCardType(oe.card.typeLine),
          isCommander: false,
          isMaybeboard: false,
        });
      }
      await handleUpdateDeck(deckId, { cards: [...otherCards, ...newLandEntries] });
      flashToast(
        `Put all ${own.anyPrintingTotal} owned ${cardRef.name} (${own.ownedPrintings.length} printing${own.ownedPrintings.length === 1 ? '' : 's'}) into ${deck.name}`
      );
      return;
    }

    // mode === 'fill_existing': keep the deck's exact total count of this basic land,
    // filling with all owned printings first and keeping leftover placeholder copies if needed
    let remainingSlots = existingTotal;
    for (const oe of own.ownedPrintings) {
      if (remainingSlots <= 0) break;
      const ownedQty = (oe.quantity || 0) + (oe.foilQuantity || 0);
      const take = Math.min(ownedQty, remainingSlots);
      if (take <= 0) continue;
      newLandEntries.push({
        card: oe.card,
        quantity: take,
        isFoil: oe.quantity === 0 && oe.foilQuantity > 0,
        category: getPrimaryCardType(oe.card.typeLine),
        isCommander: false,
        isMaybeboard: false,
      });
      remainingSlots -= take;
    }

    if (remainingSlots > 0) {
      const placeholder =
        existingSameCards.find((e) => !newLandEntries.some((n) => n.card.id === e.card.id)) ||
        existingSameCards[0];
      if (placeholder) {
        const existingNewIdx = newLandEntries.findIndex((n) => n.card.id === placeholder.card.id);
        if (existingNewIdx !== -1) {
          newLandEntries[existingNewIdx] = {
            ...newLandEntries[existingNewIdx],
            quantity: newLandEntries[existingNewIdx].quantity + remainingSlots,
          };
        } else {
          newLandEntries.push({
            ...placeholder,
            quantity: remainingSlots,
          });
        }
      }
    }

    await handleUpdateDeck(deckId, { cards: [...otherCards, ...newLandEntries] });
    flashToast(`Filled ${cardRef.name} slots in ${deck.name} using your owned printings`);
  };

  const handleAddDeckToCollection = async (deck: CommanderDeck) => {
    const items = deck.cards
      .filter((c) => !c.isMaybeboard)
      .map((entry) => ({
        card: entry.card,
        quantity: entry.isFoil ? 0 : entry.quantity,
        foilQuantity: entry.isFoil ? entry.quantity : 0,
      }));
    const res = await api.bulkAddCollectionItems(items);
    setVault((prev) => ({ ...prev, collection: res.collection }));
    return res.addedCount;
  };

  // Want list handlers
  const handleAddWantItem = async (payload: {
    card: CardData;
    quantity?: number;
    preferFoil?: boolean;
    anyPrinting?: boolean;
    priority?: 'high' | 'medium' | 'low';
    targetDeckId?: string;
    targetDeckName?: string;
  }) => {
    const res = await api.addToWantList(payload);
    setVault((prev) => ({ ...prev, wantList: res.wantList }));
    flashToast(`Added ${payload.card.name} to Cards I Want`);
  };

  const handleUpdateWantItem = async (itemId: string, patch: Partial<WantListItem>) => {
    const prevList = vault.wantList;
    setVault((prev) => ({
      ...prev,
      wantList: prev.wantList.map((w) => {
        if (w.id !== itemId) return w;
        const next = { ...w, ...patch };
        if (next.targetDeckId === '') {
          delete next.targetDeckId;
          delete next.targetDeckName;
        }
        return next;
      }),
    }));
    try {
      const res = await api.updateWantListItem(itemId, patch);
      setVault((prev) => ({ ...prev, wantList: res.wantList }));
    } catch (err) {
      setVault((prev) => ({ ...prev, wantList: prevList }));
      throw err;
    }
  };

  const handleDeleteWantItem = async (itemId: string) => {
    const prevList = vault.wantList;
    setVault((prev) => ({
      ...prev,
      wantList: prev.wantList.filter((w) => w.id !== itemId),
    }));
    try {
      const res = await api.deleteWantListItem(itemId);
      setVault((prev) => ({ ...prev, wantList: res.wantList }));
    } catch (err) {
      setVault((prev) => ({ ...prev, wantList: prevList }));
      throw err;
    }
  };

  const handleAcquireWantItem = async (
    itemId: string,
    purchasePriceUsd?: number | null,
    resolvedCard?: CardData
  ) => {
    const target = vault.wantList.find((w) => w.id === itemId);
    const res = await api.acquireWantListItem(itemId, purchasePriceUsd, resolvedCard);
    setVault((prev) => ({ ...prev, collection: res.collection, wantList: res.wantList }));
    if (target) {
      flashToast(
        resolvedCard?.isProxy
          ? `Added ${resolvedCard.name} proxy into your Collection!`
          : `Moved ${target.card.name} into your Collection!`
      );
    }
  };

  const handleSendMissingToWantList = async (
    deck: CommanderDeck,
    missing: { entry: DeckCardEntry; needed: number }[]
  ) => {
    const res = await api.bulkAddToWantList(
      missing.map((m) => ({
        card: m.entry.card,
        quantity: m.needed,
        preferFoil: Boolean(m.entry.isFoil),
        anyPrinting: true,
        priority: 'medium',
        targetDeckId: deck.id,
        targetDeckName: deck.name,
      }))
    );
    setVault((prev) => ({ ...prev, wantList: res.wantList }));
    return res.added;
  };

  // Archidekt / Decklist / Precon / Bulk Insert import confirm
  const handleConfirmArchidektImport = async (
    preview: ArchidektPreview,
    options: {
      addMissingToWantList: boolean;
      addAllToCollection: boolean;
      createDeck: boolean;
      totalPaidUsd?: number | null;
      deckName: string;
      kind: DeckKind;
      ownerName?: string;
    }
  ) => {
    let nextDecks = vault.decks;
    let newDeck: CommanderDeck | null = null;
    let nextCollection = vault.collection;
    let nextWantList = vault.wantList;
    let addedColCount = 0;

    if (options.addAllToCollection) {
      const items = preview.cards
        .filter((c) => !c.isMaybeboard)
        .map((c) => ({
          card: c.card,
          quantity: c.isFoil ? 0 : c.quantity,
          foilQuantity: c.isFoil ? c.quantity : 0,
        }));
      const colRes = await api.bulkAddCollectionItems(items, options.totalPaidUsd);
      nextCollection = colRes.collection;
      addedColCount = colRes.addedCount;
    }

    if (options.createDeck) {
      const createdRes = await api.createDeck({
        name: options.deckName,
        kind: options.kind,
        ownerName: options.ownerName?.trim() || undefined,
        description: preview.description,
        sourceUrl: preview.sourceUrl,
        archidektId: preview.archidektId,
        coverArt: preview.coverArt,
        cards: preview.cards,
      });
      newDeck = createdRes.deck;
      nextDecks = createdRes.decks;

      if (!options.addAllToCollection && options.addMissingToWantList) {
        const missingItems: {
          card: CardData;
          quantity: number;
          preferFoil: boolean;
          anyPrinting: boolean;
          priority: 'medium';
          targetDeckId: string;
          targetDeckName: string;
        }[] = [];
        for (const entry of preview.cards.filter((c) => !c.isMaybeboard)) {
          const own = getOwnershipSummary(entry.card, nextCollection);
          const need = Math.max(0, entry.quantity - own.anyPrintingTotal);
          if (need > 0) {
            missingItems.push({
              card: entry.card,
              quantity: need,
              preferFoil: Boolean(entry.isFoil),
              anyPrinting: true,
              priority: 'medium',
              targetDeckId: newDeck.id,
              targetDeckName: newDeck.name,
            });
          }
        }
        if (missingItems.length > 0) {
          const wRes = await api.bulkAddToWantList(missingItems);
          nextWantList = wRes.wantList;
        }
      }
    }

    setVault((prev) => ({
      ...prev,
      decks: nextDecks,
      collection: nextCollection,
      wantList: nextWantList,
    }));

    if (newDeck) {
      setSelectedDeckId(newDeck.id);
      setActiveTab('decks');
      flashToast(
        options.addAllToCollection
          ? `Bulk inserted "${newDeck.name}" & added ${addedColCount} cards to your Collection!`
          : preview.sourceUrl
            ? `Imported "${newDeck.name}" from Archidekt!`
            : `Imported "${newDeck.name}"!`
      );
    } else {
      setActiveTab('collection');
      flashToast(`Bulk inserted ${addedColCount} cards from "${options.deckName}" into your Collection!`);
    }
  };

  // Backup export/import
  const handleExportBackup = () => {
    window.location.href = '/api/vault/backup/export';
  };

  const handleImportBackupFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as VaultData;
      if (!window.confirm('Restore this Vault backup? This will replace your current local collection, decks, and want list.')) {
        return;
      }
      const res = await api.importBackup(parsed);
      setVault(res.vault);
      setSelectedDeckId(null);
      flashToast('Vault backup restored!');
    } catch {
      alert('Invalid JSON backup file.');
    }
  };

  // Distinct proxy count across Collection & Decks (shown on Proxies nav tab)
  const proxiesCount = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of Object.values(vault.collection)) {
      if (isProxyCard(entry.card) && (entry.quantity || 0) + (entry.foilQuantity || 0) > 0) {
        ids.add(entry.card.id);
      }
    }
    for (const deck of vault.decks) {
      for (const entry of deck.cards) {
        if (isProxyCard(entry.card) && entry.quantity > 0) {
          ids.add(entry.card.id);
        }
      }
    }
    return ids.size;
  }, [vault.collection, vault.decks]);

  // Save rendered Proxy Studio artwork to Vault (updates existing proxy everywhere OR creates a new custom proxy)
  const handleSaveProxyToVault = async (payload: ProxySavePayload): Promise<CardData> => {
    const uploaded = await api.uploadCustomArt(payload.renderedDataUrl);
    const artUrl = uploaded.url;

    let proxyCard: CardData;
    if (payload.baseCard) {
      proxyCard = buildProxyCardData(payload.baseCard, {
        proxyKind: 'custom-art',
        customImageUrl: artUrl,
        customArtName: payload.customArtName,
        existingProxyId: payload.updateExistingProxyId || undefined,
      });
    } else {
      const rand = Math.random().toString(36).slice(2, 8);
      const customId = payload.updateExistingProxyId || `proxy:custom:blank:${Date.now().toString(36)}-${rand}`;
      const mc = payload.config.manaCost || '';
      const cols: string[] = [];
      if (/W/i.test(mc)) cols.push('W');
      if (/U/i.test(mc)) cols.push('U');
      if (/B/i.test(mc)) cols.push('B');
      if (/R/i.test(mc)) cols.push('R');
      if (/G/i.test(mc)) cols.push('G');
      proxyCard = {
        id: customId,
        oracleId: customId,
        name: payload.config.name.trim() || payload.config.nickname.trim() || 'Custom Proxy',
        manaCost: mc,
        cmc: 0,
        typeLine: payload.config.typeLine.trim() || 'Creature',
        oracleText: payload.config.oracleText || '',
        flavorText: payload.config.flavorText || undefined,
        colors: cols,
        colorIdentity: cols,
        rarity: payload.config.rarity || 'rare',
        setCode: (payload.config.setCode || 'PRX').toUpperCase(),
        setName: 'Custom Proxy Studio',
        collectorNumber: payload.config.collectorNumber || '001',
        releasedAt: new Date().toISOString().slice(0, 10),
        artist: payload.customArtName || 'Custom Artwork',
        layout: 'normal',
        power: payload.config.power || undefined,
        toughness: payload.config.toughness || undefined,
        loyalty: payload.config.loyalty || undefined,
        imageNormal: artUrl,
        imageLarge: artUrl,
        imageSmall: artUrl,
        artCrop: artUrl,
        priceUsd: null,
        priceUsdFoil: null,
        finishes: ['nonfoil'],
        commanderLegal: 'legal',
        isProxy: true,
        proxyKind: 'custom-art',
        customArtName: payload.customArtName || 'Custom Proxy Art',
      };
    }

    if (payload.updateExistingProxyId) {
      const targetId = payload.updateExistingProxyId;
      const existingEntry = vault.collection[targetId];
      if (existingEntry) {
        await handleUpdateCollection(
          proxyCard,
          existingEntry.quantity,
          existingEntry.foilQuantity,
          { copyPrices: existingEntry.copyPrices }
        );
      }
      // Propagate the new digital artwork to every deck containing this proxy card
      const affectedDecks = vault.decks.filter((d) =>
        d.cards.some((e) => e.card.id === targetId)
      );
      for (const d of affectedDecks) {
        const nextCards = d.cards.map((e) =>
          e.card.id === targetId ? { ...e, card: proxyCard } : e
        );
        const upd = await api.updateDeck(d.id, { cards: nextCards });
        setVault((prev) => ({
          ...prev,
          decks: upd.decks || replaceSingleDeck(prev.decks, upd.deck),
        }));
      }
      flashToast(`Updated digital proxy art for "${proxyCard.name}"!`);
      return proxyCard;
    }

    // Saving a new custom-art proxy printing into Collection
    const qty = Math.max(1, payload.addQuantity || 1);
    await handleUpdateCollection(proxyCard, qty, 0);

    // Optionally swap into the deck the user picked the card from
    if (payload.swapIntoDeck) {
      const targetDeck = vault.decks.find((d) => d.id === payload.swapIntoDeck?.deckId);
      if (targetDeck) {
        const nextCards = targetDeck.cards.map((e) =>
          e.card.id === payload.swapIntoDeck?.replaceCardId
            ? { ...e, card: proxyCard, isFoil: false }
            : e
        );
        const deckRes = await api.updateDeck(targetDeck.id, { cards: nextCards });
        setVault((prev) => ({
          ...prev,
          decks: deckRes.decks || replaceSingleDeck(prev.decks, deckRes.deck),
        }));
      }
    }

    flashToast(`Saved custom-art proxy "${proxyCard.name}" to your Collection!`);
    return proxyCard;
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TopNav
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab !== 'decks') setSelectedDeckId(null);
        }}
        collectionCount={totalOwnedCount}
        decksCount={vault.decks.length}
        proxiesCount={proxiesCount}
        wantListCount={vault.wantList.length}
      />

      <main className="flex-1 max-w-[1680px] w-full mx-auto px-3 sm:px-4 lg:px-6 py-4 sm:py-6 pb-24 md:pb-8">
        {loading ? (
          <div className="py-28 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-10 h-10 animate-spin text-[#f3dc8f]" />
            <div className="font-arena text-sm tracking-widest text-[#f3dc8f]">
              OPENING MY MTG COLLECTION...
            </div>
          </div>
        ) : loadError ? (
          <div className="arena-panel p-6 max-w-lg mx-auto mt-12 text-center space-y-3">
            <AlertCircle className="w-8 h-8 text-[#9e2a1e] mx-auto" />
            <h2 className="font-arena text-lg text-[#4a2c0c] font-bold">Vault Server Unavailable</h2>
            <p className="text-sm text-[#5a4325]">{loadError}</p>
          </div>
        ) : (
          <AppErrorBoundary
            onReset={() => {
              setInspected(null);
              setArchidektOpen(false);
              setScannerOpen(false);
            }}
          >
            <Suspense
              fallback={
                <div className="py-20 flex flex-col items-center justify-center gap-2 text-[#f3dc8f]">
                  <Loader2 className="w-7 h-7 animate-spin" />
                </div>
              }
            >
              {activeTab === 'home' ? (
              <HomeView
                collection={vault.collection}
                decks={vault.decks}
                wantList={vault.wantList}
                onNavigate={(tab) => setActiveTab(tab)}
                onOpenDeck={(deckId) => {
                  setSelectedDeckId(deckId);
                  setActiveTab('decks');
                }}
                onOpenArchidektImport={() => setArchidektOpen(true)}
                onInspectCard={(card, tab = 'details') => setInspected({ card, tab })}
              />
            ) : activeTab === 'collection' ? (
              <CollectionView
                collection={vault.collection}
                decks={vault.decks}
                onInspectCard={handleInspectCard}
                onUpdateCollection={handleUpdateCollection}
                onCollectionReplaced={(nextCol) =>
                  setVault((prev) => ({ ...prev, collection: nextCol }))
                }
                onBulkAddText={handleBulkAddText}
                onOpenCameraScanner={() => {
                  setValidateDeckTarget(null);
                  setValidateCollectionMode(false);
                  setBuildPhysicalDeckMode(false);
                  setBuildPhysicalDeckTarget(null);
                  setScannerOpen(true);
                }}
                onOpenCollectionValidator={() => {
                  setValidateDeckTarget(null);
                  setValidateCollectionMode(true);
                  setBuildPhysicalDeckMode(false);
                  setBuildPhysicalDeckTarget(null);
                  setScannerOpen(true);
                }}
                onOpenArchidektImport={() => {
                  setImportPreset('import');
                  setImportDefaultKind(undefined);
                  setArchidektOpen(true);
                }}
                onOpenBulkInsertDeck={() => {
                  setImportPreset('receive');
                  setImportDefaultKind('collection');
                  setArchidektOpen(true);
                }}
                onExportBackup={handleExportBackup}
                onImportBackupFile={handleImportBackupFile}
              />
            ) : activeTab === 'decks' ? (
              <DecksView
                decks={vault.decks}
                collection={vault.collection}
                cardMeta={cardMeta}
                selectedDeckId={selectedDeckId}
                onSelectDeck={setSelectedDeckId}
                onCreateDeck={handleCreateDeck}
                onCreateWhatIfDeck={handleCreateWhatIfDeck}
                onSaveBuiltWhatIfDeck={handleSaveBuiltWhatIfDeck}
                onSavePreconDeconstructDeck={handleSavePreconDeconstructDeck}
                onFinalizedPreconVault={handleFinalizedPreconVault}
                onUpdateDeck={handleUpdateDeck}
                onDeleteDeck={handleDeleteDeck}
                onGiveAwayDeck={handleGiveAwayDeck}
                onCreateWhatIfWithSwaps={handleCreateWhatIfWithSwaps}
                onOpenDeckbuilder={() => setActiveTab('deckbuilding')}
                onOpenArchidektImport={(defaultKind) => {
                  setImportPreset('import');
                  setImportDefaultKind(defaultKind);
                  setArchidektOpen(true);
                }}
                onOpenBulkInsertDeck={() => {
                  setImportPreset('receive');
                  setImportDefaultKind('collection');
                  setArchidektOpen(true);
                }}
                onInspectCard={(card, tab = 'details') => setInspected({ card, tab })}
                onInspectDeckCard={(card, tab, onSwap) =>
                  setInspected({ card, tab, onSwapPrinting: onSwap })
                }
                onSendMissingToWantList={handleSendMissingToWantList}
                onAddDeckToCollection={handleAddDeckToCollection}
                onOpenDeckValidator={(deck) => {
                  setValidateCollectionMode(false);
                  setBuildPhysicalDeckMode(false);
                  setBuildPhysicalDeckTarget(null);
                  setValidateDeckTarget(deck);
                  setScannerOpen(true);
                }}
                onOpenScanPhysicalDeck={(targetDeck) => {
                  setValidateDeckTarget(null);
                  setValidateCollectionMode(false);
                  setBuildPhysicalDeckMode(true);
                  setBuildPhysicalDeckTarget(targetDeck || null);
                  setBuildDeckPreset(null);
                  setScannerOpen(true);
                }}
                onOpenBattleArena={(deck) => {
                  setArenaInitialDeck(deck || null);
                  setActiveTab('arena');
                }}
              />
            ) : activeTab === 'deckbuilding' ? (
              <DeckbuildingView
                collection={vault.collection}
                decks={vault.decks}
                cardMeta={cardMeta}
                onInspectCard={(card, tab = 'details') => setInspected({ card, tab })}
                onSaveBuiltDeck={handleSaveBuiltDeckFromBuilder}
                onSavePreconDeconstructDeck={handleSavePreconDeconstructDeck}
                onFinalizedPreconVault={handleFinalizedPreconVault}
              />
            ) : activeTab === 'proxies' ? (
              <ProxyStudioView
                collection={vault.collection}
                decks={vault.decks}
                initialCard={proxyStudioInitialCard}
                onClearInitialCard={() => setProxyStudioInitialCard(null)}
                onSaveProxyToVault={handleSaveProxyToVault}
              />
            ) : activeTab === 'arena' ? (
              <ArenaView
                decks={vault.decks}
                initialDeck={arenaInitialDeck}
                onClearInitialDeck={() => setArenaInitialDeck(null)}
              />
            ) : activeTab === 'explorer' ? (
              <ExplorerView
                collection={vault.collection}
                onInspectCard={(card, tab = 'details') => setInspected({ card, tab })}
                onQuickAddCollection={handleQuickAddCollection}
                onAddToWantList={(card) => handleAddWantItem({ card })}
              />
            ) : (
              <WantListView
                wantList={vault.wantList}
                decks={vault.decks}
                onInspectCard={(card, tab = 'details') => setInspected({ card, tab })}
                onAddWantItem={handleAddWantItem}
                onUpdateWantItem={handleUpdateWantItem}
                onDeleteWantItem={handleDeleteWantItem}
                onAcquireWantItem={handleAcquireWantItem}
              />
            )}
            </Suspense>
          </AppErrorBoundary>
        )}
      </main>

      {/* Global Toast */}
      {globalToast && (
        <div className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 max-w-md z-50 arena-panel-gold px-4 py-2.5 text-sm font-semibold text-[#2a1c0d] shadow-2xl">
          {globalToast}
        </div>
      )}

      {/* Lazy-Mounted Modals (only downloaded & mounted when opened) */}
      <AppErrorBoundary
        onReset={() => {
          setInspected(null);
          setArchidektOpen(false);
          setScannerOpen(false);
        }}
      >
        <Suspense fallback={null}>
          {inspected && (
          <CardModal
            card={inspected.card}
            initialTab={inspected.tab}
            collection={vault.collection}
            decks={vault.decks}
            cardMeta={cardMeta}
            onMergeCardMeta={(id, meta) =>
              setCardMeta((prev) => (prev[id] ? prev : { ...prev, [id]: meta }))
            }
            activeDeckId={selectedDeckId}
            activeDeck={vault.decks.find((d) => d.id === selectedDeckId) || null}
            onClose={() => setInspected(null)}
            onUpdateCollection={handleUpdateCollection}
            onSwapCollectionPrinting={handleSwapCollectionPrinting}
            onAddToWantList={(card, preferFoil) => handleAddWantItem({ card, preferFoil })}
            onAddSingletonToDeck={handleAddSingletonToDeck}
            onRemoveCardFromDeck={handleRemoveCardFromDeck}
            onSetDeckPrintingQty={handleSetDeckPrintingQty}
            onApplyOwnedPrintingsToDeck={handleApplyOwnedPrintingsToDeck}
            onSwapPrintingInDeck={inspected.onSwapPrinting}
            onOpenInProxyStudio={(targetCard) => {
              setProxyStudioInitialCard(targetCard);
              setActiveTab('proxies');
            }}
          />
        )}

        {archidektOpen && (
          <ArchidektImportModal
            open={archidektOpen}
            initialPreset={importPreset}
            defaultDeckKind={importDefaultKind}
            collection={vault.collection}
            onClose={() => setArchidektOpen(false)}
            onConfirmImport={handleConfirmArchidektImport}
            onLaunchScanDeck={(opts) => {
              setValidateDeckTarget(null);
              setValidateCollectionMode(false);
              setBuildPhysicalDeckMode(true);
              setBuildPhysicalDeckTarget(null);
              setBuildDeckPreset({
                name: opts.deckName,
                collectionSync: opts.collectionSync,
                totalPaidUsd: opts.totalPaidUsd,
              });
              setScannerOpen(true);
            }}
          />
        )}

        {scannerOpen && (
          <CameraScannerModal
            open={scannerOpen}
            collection={vault.collection}
            validateDeck={validateDeckTarget}
            validateCollection={validateCollectionMode}
            buildPhysicalDeckMode={buildPhysicalDeckMode}
            buildPhysicalDeckTarget={buildPhysicalDeckTarget}
            buildDeckPreset={buildDeckPreset}
            onClose={() => {
              setScannerOpen(false);
              setValidateDeckTarget(null);
              setValidateCollectionMode(false);
              setBuildPhysicalDeckMode(false);
              setBuildPhysicalDeckTarget(null);
              setBuildDeckPreset(null);
            }}
            onAddCollection={handleQuickAddCollection}
            onBulkAddCollection={handleBulkAddScannedItems}
            onSaveScannedPhysicalDeck={handleSaveScannedPhysicalDeck}
            onInspectCard={(card, tab = 'printings') => setInspected({ card, tab })}
          />
        )}
        </Suspense>
      </AppErrorBoundary>
    </div>
  );
}

export default App;

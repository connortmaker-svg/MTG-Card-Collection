import type {
  ArchidektCardMeta,
  ArchidektPreview,
  CardData,
  CardLiveStats,
  CollectionEntry,
  CommanderDeck,
  DeckComboAnalysis,
  DiscoveredDeckToken,
  OptimizationSuggestionBucket,
  VaultData,
  WantListItem,
} from './types';

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  // Vault
  getVault: () => apiJson<VaultData>('/api/vault'),

  updateCollection: (
    cardId: string,
    payload: {
      card?: CardData;
      quantity: number;
      foilQuantity: number;
      purchasePriceUsd?: number | null;
      copyPrices?: (number | null)[];
      addedCopyPriceUsd?: number | null;
      notes?: string;
    }
  ) =>
    apiJson<{
      ok: boolean;
      cardId?: string;
      entry: CollectionEntry | null;
      collection?: Record<string, CollectionEntry>;
    }>(`/api/vault/collection/${encodeURIComponent(cardId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  swapCollectionPrinting: (fromCardId: string | null, toCard: CardData) =>
    apiJson<{
      ok: boolean;
      fromCardId?: string | null;
      entry: CollectionEntry;
      collection?: Record<string, CollectionEntry>;
    }>('/api/vault/collection/swap-printing', {
      method: 'POST',
      body: JSON.stringify({ fromCardId, toCard }),
    }),

  uploadCustomArt: (dataUrl: string) =>
    apiJson<{ ok: boolean; url: string; filename: string }>('/api/vault/custom-art', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),

  bulkAddCollectionText: (lines: string) =>
    apiJson<{
      ok: boolean;
      addedCount: number;
      notFound: string[];
      collection: Record<string, CollectionEntry>;
    }>('/api/vault/collection/bulk-add', {
      method: 'POST',
      body: JSON.stringify({ lines }),
    }),

  bulkAddCollectionItems: (
    items: {
      card: CardData;
      quantity: number;
      foilQuantity: number;
      purchasePriceUsd?: number | null;
    }[],
    totalBulkCost?: number | null
  ) =>
    apiJson<{
      ok: boolean;
      addedCount: number;
      perCardCost?: number | null;
      collection: Record<string, CollectionEntry>;
    }>('/api/vault/collection/bulk-add', {
      method: 'POST',
      body: JSON.stringify({
        items,
        ...(totalBulkCost !== undefined ? { totalBulkCost } : {}),
      }),
    }),

  // Decks
  createDeck: (payload: Partial<CommanderDeck>) =>
    apiJson<{ ok: boolean; deck: CommanderDeck; decks: CommanderDeck[] }>('/api/vault/decks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDeck: (deckId: string, payload: Partial<CommanderDeck>) =>
    apiJson<{ ok: boolean; deck: CommanderDeck; decks?: CommanderDeck[] }>(
      `/api/vault/decks/${encodeURIComponent(deckId)}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),

  deleteDeck: (deckId: string) =>
    apiJson<{ ok: boolean; decks: CommanderDeck[] }>(`/api/vault/decks/${encodeURIComponent(deckId)}`, {
      method: 'DELETE',
    }),

  giveAwayDeck: (deckId: string, options?: { deductFromCollection?: boolean }) =>
    apiJson<{ ok: boolean; deckName: string; deductedCount: number; vault: VaultData }>(
      `/api/vault/decks/${encodeURIComponent(deckId)}/give-away`,
      {
        method: 'POST',
        body: JSON.stringify({ deductFromCollection: options?.deductFromCollection ?? true }),
      }
    ),

  // Want list
  addToWantList: (payload: {
    card: CardData;
    quantity?: number;
    preferFoil?: boolean;
    anyPrinting?: boolean;
    priority?: 'high' | 'medium' | 'low';
    targetDeckId?: string;
    targetDeckName?: string;
    notes?: string;
  }) =>
    apiJson<{ ok: boolean; wantList: WantListItem[] }>('/api/vault/wantlist', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  bulkAddToWantList: (
    items: {
      card: CardData;
      quantity?: number;
      preferFoil?: boolean;
      anyPrinting?: boolean;
      priority?: 'high' | 'medium' | 'low';
      targetDeckId?: string;
      targetDeckName?: string;
      notes?: string;
    }[]
  ) =>
    apiJson<{ ok: boolean; added: number; wantList: WantListItem[] }>('/api/vault/wantlist/bulk', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  updateWantListItem: (itemId: string, payload: Partial<WantListItem>) =>
    apiJson<{ ok: boolean; wantList: WantListItem[] }>(
      `/api/vault/wantlist/${encodeURIComponent(itemId)}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),

  deleteWantListItem: (itemId: string) =>
    apiJson<{ ok: boolean; wantList: WantListItem[] }>(
      `/api/vault/wantlist/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' }
    ),

  acquireWantListItem: (
    itemId: string,
    purchasePriceUsd?: number | null,
    card?: CardData
  ) =>
    apiJson<{ ok: boolean; collection: Record<string, CollectionEntry>; wantList: WantListItem[] }>(
      `/api/vault/wantlist/${encodeURIComponent(itemId)}/acquire`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(purchasePriceUsd !== undefined ? { purchasePriceUsd } : {}),
          ...(card ? { card } : {}),
        }),
      }
    ),

  importBackup: (vault: VaultData) =>
    apiJson<{ ok: boolean; vault: VaultData }>('/api/vault/backup/import', {
      method: 'POST',
      body: JSON.stringify(vault),
    }),

  // Scryfall
  searchCards: (params: { q: string; page?: number; unique?: string; order?: string; dir?: string }) => {
    const sp = new URLSearchParams();
    sp.set('q', params.q);
    if (params.page) sp.set('page', String(params.page));
    if (params.unique) sp.set('unique', params.unique);
    if (params.order) sp.set('order', params.order);
    if (params.dir) sp.set('dir', params.dir);
    return apiJson<{ data: CardData[]; totalCards: number; hasMore: boolean }>(
      `/api/scryfall/search?${sp.toString()}`
    );
  },

  autocomplete: (q: string) =>
    apiJson<{ data: string[] }>(`/api/scryfall/autocomplete?q=${encodeURIComponent(q)}`),

  getCardPrints: (oracleId: string) =>
    apiJson<{ data: CardData[]; totalPrints: number }>(
      `/api/scryfall/prints/${encodeURIComponent(oracleId)}`
    ),

  getCardStats: (cardId: string) =>
    apiJson<CardLiveStats>(
      `/api/scryfall/card-stats/${encodeURIComponent(cardId)}`
    ),

  getSetCards: (setCode: string) =>
    apiJson<{ ok: boolean; setCode: string; totalCards: number; data: CardData[] }>(
      `/api/scryfall/set-cards/${encodeURIComponent(setCode)}`
    ),

  recognizeCard: (payload: {
    titleText: string;
    bottomText: string;
    preferredSet?: string;
    borderColor?: 'white' | 'black' | 'borderless';
    splitTitles?: string[];
  }) =>
    apiJson<{
      ok: boolean;
      bestMatch: CardData | null;
      bestReason: string | null;
      candidates: { card: CardData; reason: string }[];
      cleanedTitle: string;
      isBasicLand?: boolean;
      hasMultiplePrintings?: boolean;
      detectedSignals?: {
        setCode: string | null;
        collectorNumber: string | null;
        year: string | null;
        artist: string | null;
      };
      exactPrintingMatched?: boolean;
    }>('/api/scryfall/recognize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanDeckTokens: (cards: { id?: string; name: string }[]) =>
    apiJson<{
      ok: boolean;
      tokens: DiscoveredDeckToken[];
      scannedCards: number;
    }>('/api/scryfall/deck-tokens', {
      method: 'POST',
      body: JSON.stringify({ cards }),
    }),

  // Archidekt & Decklist Import
  previewArchidekt: (url: string) =>
    apiJson<{ ok: boolean; preview: ArchidektPreview }>('/api/import/archidekt', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  previewDecklistText: (text: string, name?: string) =>
    apiJson<{ ok: boolean; preview: ArchidektPreview }>('/api/import/decklist', {
      method: 'POST',
      body: JSON.stringify({ text, name }),
    }),

  getArchidektCardMeta: (uids: string[]) =>
    apiJson<{ ok: boolean; meta: Record<string, ArchidektCardMeta> }>('/api/archidekt/card-meta', {
      method: 'POST',
      body: JSON.stringify({ uids }),
    }),

  findDeckCombos: (payload: {
    main: { card: string; quantity: number }[];
    commanders: { card: string; quantity: number }[];
  }) =>
    apiJson<{ ok: boolean } & DeckComboAnalysis>('/api/spellbook/combos', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDeckOptimizationSuggestions: (payload: {
    colorIdentity: string[];
    commanderNames: string[];
    commanderOracleText: string;
    existingNames: string[];
    neededRoles: { id: string; title: string; reason: string; priority: 'high' | 'medium' | 'synergy' }[];
  }) =>
    apiJson<{
      ok: boolean;
      buckets: OptimizationSuggestionBucket[];
      detectedThemes: string[];
    }>('/api/decks/optimize-suggestions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncArchidektPrices: (force = false) =>
    apiJson<{ ok: boolean; updatedCards: number; fetchedCount: number; vault: VaultData }>(
      '/api/archidekt/sync-prices',
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    ),

  // Precon Cost Splitter
  getPrecons: () =>
    apiJson<{
      ok: boolean;
      decks: { code: string; fileName: string; name: string; releaseDate: string; type: string }[];
    }>('/api/precons'),

  getPreconCards: (fileName: string) =>
    apiJson<{
      ok: boolean;
      fileName: string;
      name: string;
      code: string;
      releaseDate: string;
      coverArt: string;
      cards: import('./types').DeckCardEntry[];
      cardMeta: Record<string, ArchidektCardMeta>;
      unresolved: string[];
    }>(`/api/precons/${encodeURIComponent(fileName)}/cards`),

  finalizePreconDeconstruct: (payload: {
    keptItems: {
      card: CardData;
      quantity: number;
      foilQuantity: number;
      purchasePriceUsd?: number | null;
    }[];
    removedCollectionItems: {
      cardId: string;
      quantity: number;
      foilQuantity: number;
    }[];
    whatIfDeckId?: string | null;
    deleteWhatIfDeck?: boolean;
    archiveDeckPayload?: Partial<CommanderDeck> | null;
  }) =>
    apiJson<{
      ok: boolean;
      addedKeptCount: number;
      deductedReplacementCount: number;
      vault: VaultData;
    }>('/api/vault/precon-deconstruct/finalize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  matchPrecon: (fileName: string) =>
    apiJson<{
      ok: boolean;
      deckName: string;
      code: string;
      releaseDate: string;
      totalPreconCards: number;
      matched: {
        cardId: string;
        name: string;
        setCode: string;
        collectorNumber: string;
        preconCount: number;
        ownedCount: number;
        existingPaid: number | null;
        isBasicLand: boolean;
        matchType: string;
      }[];
      unmatched: { name: string; count: number; setCode: string }[];
    }>(`/api/precons/${encodeURIComponent(fileName)}/match`),

  applyPreconCost: (items: { cardId: string; preconCount: number }[], totalCost: number) =>
    apiJson<{
      ok: boolean;
      updatedPrintings: number;
      totalCopies: number;
      perCardCost: number;
      collection: Record<string, CollectionEntry>;
    }>('/api/vault/collection/apply-precon-cost', {
      method: 'POST',
      body: JSON.stringify({ items, totalCost }),
    }),

  // Battle Arena (Server-side Ironsmith worker engine)
  getArenaStatus: () =>
    apiJson<{
      ok: boolean;
      ready: boolean;
      engine: string;
      mode?: string;
      workerWarm?: boolean;
      version: string;
      arenaUrl: string;
    }>('/api/arena/status?warm=1'),

  // Headless Commander Gauntlet Simulator
  getGauntletArchetypes: () =>
    apiJson<{
      ok: boolean;
      ready: boolean;
      wasmReady?: boolean;
      workerCount: number;
      categories: import('./types').GauntletCategoryInfo[];
      archetypes: import('./types').GauntletArchetypeInfo[];
    }>('/api/arena/gauntlet/archetypes'),

  startGauntlet: (payload: {
    deckId?: string;
    deckName: string;
    cards: {
      name: string;
      quantity: number;
      isCommander?: boolean;
      isMaybeboard?: boolean;
    }[];
    gamesPerArchetype?: number;
    archetypeIds?: string[];
    engineMode?: 'fast' | 'wasm';
  }) =>
    apiJson<{
      ok: boolean;
      jobId: string;
      engineMode?: 'fast' | 'wasm';
      totalGames: number;
      workerCount: number;
      status: import('./types').GauntletJobStatus;
    }>('/api/arena/gauntlet/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getGauntletStatus: (jobId: string) =>
    apiJson<import('./types').GauntletJobStatus>(
      `/api/arena/gauntlet/status/${encodeURIComponent(jobId)}`
    ),

  cancelGauntlet: (jobId: string) =>
    apiJson<{ ok: boolean; cancelled: boolean }>(
      `/api/arena/gauntlet/cancel/${encodeURIComponent(jobId)}`,
      { method: 'POST' }
    ),
};

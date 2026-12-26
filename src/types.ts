export interface CardFaceData {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  flavorText?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  imageNormal: string;
  imageLarge: string;
  artCrop: string;
}

export type ProxyArtMode = 'official-art' | 'custom-art';

export interface CardData {
  id: string;
  oracleId: string;
  name: string;
  manaCost: string;
  cmc: number;
  typeLine: string;
  oracleText: string;
  flavorText?: string;
  colors: string[];
  colorIdentity: string[];
  rarity: 'common' | 'uncommon' | 'rare' | 'mythic' | 'special' | 'bonus' | string;
  setCode: string;
  setName: string;
  collectorNumber: string;
  releasedAt: string;
  artist?: string;
  layout: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  imageNormal: string;
  imageLarge: string;
  imageSmall: string;
  artCrop: string;
  backImageNormal?: string;
  backImageLarge?: string;
  faces?: CardFaceData[];
  priceUsd: number | null;
  priceUsdFoil: number | null;
  finishes: string[];
  frameEffects?: string[];
  promoTypes?: string[];
  borderColor?: string;
  fullArt?: boolean;
  commanderLegal: string;
  scryfallUri?: string;
  printsSearchUri?: string;
  /** True when this card entry represents a proxy rather than an authentic Magic card */
  isProxy?: boolean;
  /** 'official-art' = proxy using the actual Magic card artwork; 'custom-art' = user-supplied custom artwork */
  proxyKind?: ProxyArtMode;
  /** Original Scryfall printing ID this proxy was created from */
  proxySourceCardId?: string;
  /** Optional custom artwork title or artist credit */
  customArtName?: string;
}

export interface CollectionEntry {
  card: CardData;
  quantity: number;
  foilQuantity: number;
  /** Average / legacy per-copy purchase price in USD (derived from copyPrices when present) */
  purchasePriceUsd?: number | null;
  /** Individual per-copy purchase prices in USD (length = quantity + foilQuantity; non-foil copies first, then foil copies) */
  copyPrices?: (number | null)[];
  notes?: string;
  addedAt: string;
  updatedAt: string;
}

export interface DeckCardEntry {
  card: CardData;
  quantity: number;
  isFoil?: boolean;
  category: string;
  isCommander: boolean;
  isMaybeboard?: boolean;
}

export interface DeckTokenEntry {
  card: CardData;
  quantity: number;
  createdBy: string[];
}

export interface DiscoveredDeckToken {
  card: CardData;
  createdBy: string[];
}

export type DeckKind = 'collection' | 'whatif' | 'sandbox' | 'friend';

export interface PreconDeconstructPlan {
  preconFileName: string;
  preconName: string;
  preconCode: string;
  preconReleaseDate?: string;
  preconPaidUsd?: number | null;
  keptCards: {
    card: CardData;
    quantity: number;
    isFoil?: boolean;
  }[];
  collectionReplacements: {
    cardId: string;
    name: string;
    quantity: number;
    isFoil?: boolean;
  }[];
  finalizedAt?: string;
}

export interface CommanderDeck {
  id: string;
  name: string;
  kind?: DeckKind; // 'collection' = physical deck; 'whatif' = What-If copy from physical; 'sandbox' = free sandbox deck; 'friend' = Friend's deck
  ownerName?: string; // Optional friend's name for 'friend' decks
  derivedFromDeckId?: string;
  derivedFromDeckName?: string;
  preconDeconstruct?: PreconDeconstructPlan;
  description?: string;
  sourceUrl?: string;
  archidektId?: string;
  coverArt?: string;
  cards: DeckCardEntry[];
  tokens?: DeckTokenEntry[];
  gauntletReport?: GauntletSummary | null;
  createdAt: string;
  updatedAt: string;
}

export type GauntletCategoryId =
  | 'aggro'
  | 'midrange'
  | 'engines'
  | 'graveyard'
  | 'control_combo';

export interface GauntletCategoryInfo {
  id: GauntletCategoryId;
  name: string;
  description: string;
}

export interface GauntletArchetypeInfo {
  id: string;
  name: string;
  category: GauntletCategoryId;
  commander: string;
  colorIdentity: string[];
  targetBracket: number;
  description: string;
}

export interface GauntletArchetypeResult {
  id: string;
  name: string;
  category: GauntletCategoryId;
  commander: string;
  colorIdentity: string[];
  description: string;
  gamesTotal: number;
  gamesCompleted: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  avgTurn: number;
  avgWinTurn: number | null;
  avgLossTurn: number | null;
  avgLifeOnWin: number | null;
  playWins: number;
  playGames: number;
  drawWins: number;
  drawGames: number;
  commanderDamageWins: number;
  millLosses: number;
  turnCapDraws: number;
}

export interface GauntletCategoryResult {
  id: GauntletCategoryId;
  name: string;
  description: string;
  wins: number;
  losses: number;
  draws: number;
  gamesCompleted: number;
  winRate: number;
}

export interface GauntletSummary {
  engineMode?: 'fast' | 'wasm';
  deckName: string;
  commanderName: string;
  gamesPerArchetype: number;
  totalGames: number;
  completedGames: number;
  wins: number;
  losses: number;
  draws: number;
  turnCapDraws: number;
  winRate: number;
  effectiveWinRate: number;
  ciLow: number;
  ciHigh: number;
  powerScore: number;
  estimatedTier: string;
  estimatedBracket: number;
  avgTurn: number;
  avgWinTurn: number | null;
  avgLossTurn: number | null;
  fastestWinTurn: number | null;
  avgLifeOnWin: number | null;
  avgUserMulligans: number;
  playWinRate: number | null;
  playGames: number;
  drawWinRate: number | null;
  drawGames: number;
  commanderDamageWins: number;
  failedDeckCards: string[];
  categories: GauntletCategoryResult[];
  archetypes: GauntletArchetypeResult[];
  strengths: {
    id: string;
    name: string;
    winRate: number;
    wins: number;
    losses: number;
    draws: number;
  }[];
  weaknesses: {
    id: string;
    name: string;
    winRate: number;
    wins: number;
    losses: number;
    draws: number;
  }[];
  completedAt?: string;
  deckCardSignature?: string;
  elapsedMs: number;
}

export interface GauntletJobStatus {
  ok: boolean;
  jobId: string;
  engineMode?: 'fast' | 'wasm';
  phase: 'queued' | 'compiling' | 'simulating' | 'done' | 'cancelled' | 'error';
  workerCount: number;
  compileDone: number;
  compileTotal: number;
  completedGames: number;
  totalGames: number;
  elapsedMs: number;
  etaMs: number | null;
  error?: string | null;
  summary: GauntletSummary;
}

export interface WantListItem {
  id: string;
  card: CardData;
  quantity: number;
  preferFoil: boolean;
  anyPrinting: boolean;
  priority: 'high' | 'medium' | 'low';
  targetDeckId?: string;
  targetDeckName?: string;
  notes?: string;
  addedAt: string;
}

export interface VaultData {
  version: number;
  collection: Record<string, CollectionEntry>;
  decks: CommanderDeck[];
  wantList: WantListItem[];
}

export type ActiveTab =
  | 'home'
  | 'collection'
  | 'decks'
  | 'deckbuilding'
  | 'proxies'
  | 'arena'
  | 'explorer'
  | 'wantlist';

export interface ArchidektCardMeta {
  salt: number;
  gameChanger: boolean;
  extraTurns: boolean;
  tutor: boolean;
  massLandDenial: boolean;
  twoCardComboIds: string[];
}

export interface CardLiveStats {
  ok: boolean;
  cardId: string;
  edhrecRank: number | null;
  pennyRank: number | null;
  legalities: Record<string, string>;
  keywords: string[];
  producedMana: string[];
  reserved: boolean;
  gameChanger: boolean;
  reprint: boolean;
  storySpotlight: boolean;
  games: string[];
  defense: string | null;
  prices: {
    usd: number | null;
    usdFoil: number | null;
    usdEtched: number | null;
    eur: number | null;
    eurFoil: number | null;
    tix: number | null;
    ck: number | null;
    ckFoil: number | null;
    tcg: number | null;
    tcgFoil: number | null;
  };
  archidektMeta: ArchidektCardMeta | null;
  rulings: {
    source: string;
    publishedAt: string;
    comment: string;
  }[];
  links: {
    scryfall: string | null;
    edhrec: string | null;
    gatherer: string | null;
    tcgplayer: string | null;
    cardkingdom: string | null;
  };
}

export interface DeckComboInfo {
  id: string;
  cards: string[];
  missingCards?: string[];
  missingCardData?: CardData[];
  inDeckCards?: string[];
  bracketTag: string;
  produces: string[];
  prerequisites?: string;
  manaNeeded?: string;
  description: string;
  url: string;
  popularity?: number;
}

export interface DeckComboAnalysis {
  combos: DeckComboInfo[]; // 2-card self-contained combos (used by bracket calculator)
  allIncluded: DeckComboInfo[]; // All complete combos in this deck (2-card, 3-card, 4+ card)
  almostIncluded: DeckComboInfo[]; // Color-legal combos 1 card away from being complete!
}

export interface OptimizationSuggestionBucket {
  id: string;
  title: string;
  reason: string;
  priority: 'high' | 'medium' | 'synergy';
  cards: CardData[];
}

export interface ArchidektPreview {
  name: string;
  description: string;
  sourceUrl: string;
  archidektId: string;
  owner: string;
  coverArt: string;
  cards: DeckCardEntry[];
  unresolved: string[];
}

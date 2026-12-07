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

export type DeckKind = 'collection' | 'sandbox';

export interface CommanderDeck {
  id: string;
  name: string;
  kind?: DeckKind; // 'collection' = physical Commander deck from owned collection; 'sandbox' = Playground / What-If deck
  derivedFromDeckId?: string;
  derivedFromDeckName?: string;
  description?: string;
  sourceUrl?: string;
  archidektId?: string;
  coverArt?: string;
  cards: DeckCardEntry[];
  tokens?: DeckTokenEntry[];
  createdAt: string;
  updatedAt: string;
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

export type ActiveTab = 'home' | 'collection' | 'decks' | 'arena' | 'explorer' | 'wantlist';

export interface ArchidektCardMeta {
  salt: number;
  gameChanger: boolean;
  extraTurns: boolean;
  tutor: boolean;
  massLandDenial: boolean;
  twoCardComboIds: string[];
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

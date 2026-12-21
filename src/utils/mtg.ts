import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
  DeckComboInfo,
  DeckKind,
  ProxyArtMode,
} from '../types';

export const MANA_COLORS = [
  { code: 'W', name: 'White', bg: '#f8f3dc', border: '#e6d8a2', text: '#2a2417', glow: 'rgba(248, 243, 220, 0.55)' },
  { code: 'U', name: 'Blue', bg: '#1b6dc1', border: '#54a9ff', text: '#f0f8ff', glow: 'rgba(56, 169, 255, 0.55)' },
  { code: 'B', name: 'Black', bg: '#2c2233', border: '#8a6ba3', text: '#e5d4f5', glow: 'rgba(155, 114, 194, 0.55)' },
  { code: 'R', name: 'Red', bg: '#c43b2b', border: '#ff7059', text: '#fff2ee', glow: 'rgba(255, 99, 71, 0.55)' },
  { code: 'G', name: 'Green', bg: '#1d7a47', border: '#4bd487', text: '#ebfff3', glow: 'rgba(75, 212, 135, 0.55)' },
  { code: 'C', name: 'Colorless', bg: '#69727d', border: '#b3bdc9', text: '#f3f6fa', glow: 'rgba(179, 189, 201, 0.45)' },
] as const;

export const RARITY_COLORS: Record<string, { label: string; color: string; bg: string; border: string }> = {
  common: { label: 'Common', color: '#cfd6df', bg: 'rgba(160, 174, 192, 0.16)', border: 'rgba(160, 174, 192, 0.45)' },
  uncommon: { label: 'Uncommon', color: '#9cc8df', bg: 'rgba(116, 179, 206, 0.18)', border: 'rgba(130, 196, 224, 0.55)' },
  rare: { label: 'Rare', color: '#e5be67', bg: 'rgba(212, 168, 75, 0.18)', border: 'rgba(229, 190, 103, 0.6)' },
  mythic: { label: 'Mythic', color: '#f27435', bg: 'rgba(242, 116, 53, 0.2)', border: 'rgba(242, 116, 53, 0.65)' },
  special: { label: 'Special', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.2)', border: 'rgba(192, 132, 252, 0.6)' },
  bonus: { label: 'Bonus', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.2)', border: 'rgba(192, 132, 252, 0.6)' },
};

export function getPrimaryCardType(typeLine: string): string {
  // Check the front face first so MDFCs and Artifact Lands classify accurately
  const front = (typeLine || '').split(' // ')[0].toLowerCase();
  // Always classify Lands first (Artifact Lands, Enchantment Lands, Land Creatures -> Lands)
  if (front.includes('land')) return 'Lands';
  if (front.includes('creature')) return 'Creatures';
  if (front.includes('planeswalker')) return 'Planeswalkers';
  if (front.includes('instant')) return 'Instants';
  if (front.includes('sorcery')) return 'Sorceries';
  if (front.includes('artifact')) return 'Artifacts';
  if (front.includes('enchantment')) return 'Enchantments';
  if (front.includes('battle')) return 'Battles';
  return 'Other';
}

export function isBasicLand(card: CardData): boolean {
  const t = (card.typeLine || '').toLowerCase();
  return t.includes('basic') && t.includes('land');
}

export function allowsMultipleCopies(card: CardData): boolean {
  if (isBasicLand(card)) return true;
  const text = (card.oracleText || '').toLowerCase();
  return (
    text.includes('a deck can have any number of cards named') ||
    text.includes('a deck can have up to')
  );
}

export function getDeckKind(
  deck: Pick<CommanderDeck, 'kind' | 'derivedFromDeckId'>
): DeckKind {
  if (deck.kind === 'whatif') return 'whatif';
  if (deck.kind === 'friend') return 'friend';
  if (deck.kind === 'sandbox') {
    return deck.derivedFromDeckId ? 'whatif' : 'sandbox';
  }
  return 'collection';
}

export function isFreeBuildDeck(
  deckOrKind: Pick<CommanderDeck, 'kind' | 'derivedFromDeckId'> | DeckKind
): boolean {
  const kind = typeof deckOrKind === 'string' ? deckOrKind : getDeckKind(deckOrKind);
  return kind === 'whatif' || kind === 'sandbox' || kind === 'friend';
}

export function isProxyCard(card?: Pick<CardData, 'id' | 'isProxy'> | null): boolean {
  return Boolean(card && (card.isProxy || String(card.id || '').startsWith('proxy:')));
}

export function getProxyArtMode(card?: Pick<CardData, 'id' | 'isProxy' | 'proxyKind'> | null): ProxyArtMode | null {
  if (!isProxyCard(card)) return null;
  if (card?.proxyKind === 'custom-art' || String(card?.id || '').startsWith('proxy:custom:')) {
    return 'custom-art';
  }
  return 'official-art';
}

/**
 * Creates a distinct proxy CardData entry backed by the real card's rules/oracle data,
 * using either the official Scryfall artwork or user-uploaded/linked custom artwork.
 */
export function buildProxyCardData(
  baseCard: CardData,
  opts: {
    proxyKind: ProxyArtMode;
    customImageUrl?: string;
    customBackImageUrl?: string;
    customArtName?: string;
    existingProxyId?: string;
  }
): CardData {
  const sourceId = baseCard.proxySourceCardId || baseCard.id;
  const randSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);

  const proxyId =
    opts.existingProxyId ||
    (opts.proxyKind === 'custom-art'
      ? `proxy:custom:${sourceId}:${randSuffix}`
      : `proxy:official:${sourceId}`);

  if (opts.proxyKind === 'custom-art' && opts.customImageUrl) {
    const cleanArtUrl = opts.customImageUrl.trim();
    const cleanBackUrl = opts.customBackImageUrl?.trim() || undefined;
    const customLabel = opts.customArtName?.trim() || undefined;
    return {
      ...baseCard,
      id: proxyId,
      isProxy: true,
      proxyKind: 'custom-art',
      proxySourceCardId: sourceId,
      customArtName: customLabel,
      imageNormal: cleanArtUrl,
      imageLarge: cleanArtUrl,
      imageSmall: cleanArtUrl,
      artCrop: cleanArtUrl,
      ...(cleanBackUrl
        ? { backImageNormal: cleanBackUrl, backImageLarge: cleanBackUrl }
        : {}),
      setCode: customLabel ? 'CUSTOM' : baseCard.setCode,
      setName: customLabel ? `Custom Art (${baseCard.setName})` : `Custom Art Proxy — ${baseCard.setName}`,
    };
  }

  return {
    ...baseCard,
    id: proxyId,
    isProxy: true,
    proxyKind: 'official-art',
    proxySourceCardId: sourceId,
    customArtName: undefined,
  };
}

export function getExactOwnedCount(
  cardId: string,
  collection: Record<string, CollectionEntry>
): number {
  const e = collection[cardId];
  return e ? (e.quantity || 0) + (e.foilQuantity || 0) : 0;
}

export function canBeCommander(card: CardData): boolean {
  const t = (card.typeLine || '').toLowerCase();
  const text = (card.oracleText || '').toLowerCase();
  const hasPrintedPT =
    card.power !== undefined &&
    card.power !== null &&
    String(card.power).trim() !== '' &&
    card.toughness !== undefined &&
    card.toughness !== null &&
    String(card.toughness).trim() !== '';
  return (
    (t.includes('legendary') &&
      (t.includes('creature') ||
        ((t.includes('vehicle') || t.includes('spacecraft')) && hasPrintedPT))) ||
    text.includes('can be your commander') ||
    t.includes('background')
  );
}

export function isCardWithinColorIdentity(
  card: Pick<CardData, 'colorIdentity'>,
  deckColorIdentity: string[]
): boolean {
  const allowed = new Set(deckColorIdentity.map((c) => c.toUpperCase()));
  const cardColors = card.colorIdentity || [];
  return cardColors.every((c) => allowed.has(c.toUpperCase()));
}

export function formatUsd(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `$${val.toFixed(2)}`;
}

/**
 * Returns an array of per-copy paid prices (length = quantity + foilQuantity; non-foil copies first, then foil).
 * Backward-compatible with legacy entries that only stored a single `purchasePriceUsd`.
 */
export function getEntryCopyPrices(entry: CollectionEntry | undefined | null): (number | null)[] {
  if (!entry) return [];
  const total = Math.max(0, (entry.quantity || 0) + (entry.foilQuantity || 0));
  if (total === 0) return [];
  const fallback =
    entry.purchasePriceUsd !== undefined &&
    entry.purchasePriceUsd !== null &&
    Number.isFinite(entry.purchasePriceUsd)
      ? entry.purchasePriceUsd
      : null;

  if (Array.isArray(entry.copyPrices) && entry.copyPrices.length > 0) {
    const out: (number | null)[] = [];
    for (let i = 0; i < total; i++) {
      const raw = i < entry.copyPrices.length ? entry.copyPrices[i] : fallback;
      out.push(typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null);
    }
    return out;
  }

  return Array.from({ length: total }, () => fallback);
}

/** Total paid across all copies of this printing that have a recorded paid cost, or null if none tracked. */
export function getEntryTotalPaid(entry: CollectionEntry | undefined | null): number | null {
  const prices = getEntryCopyPrices(entry);
  let sum = 0;
  let tracked = 0;
  for (const p of prices) {
    if (p !== null) {
      sum += p;
      tracked++;
    }
  }
  return tracked > 0 ? sum : null;
}

/** Average paid per tracked copy of this printing, or null if none tracked. */
export function getEntryAvgPaid(entry: CollectionEntry | undefined | null): number | null {
  const prices = getEntryCopyPrices(entry);
  let sum = 0;
  let tracked = 0;
  for (const p of prices) {
    if (p !== null) {
      sum += p;
      tracked++;
    }
  }
  return tracked > 0 ? sum / tracked : null;
}

/** Whether copies of this printing have different individual paid prices. */
export function hasVariedCopyPrices(entry: CollectionEntry | undefined | null): boolean {
  const prices = getEntryCopyPrices(entry);
  if (prices.length <= 1) return false;
  const first = prices[0];
  return prices.some((p) => p !== first);
}

function getCardUnitPrice(card: CardData, isFoil?: boolean): number {
  if (isFoil && card.priceUsdFoil !== null) return card.priceUsdFoil;
  return card.priceUsd ?? card.priceUsdFoil ?? 0;
}

export interface OwnershipSummary {
  exactNonFoil: number;
  exactFoil: number;
  exactTotal: number;
  anyPrintingTotal: number;
  ownedPrintings: CollectionEntry[];
}

export interface CollectionIndex {
  collection: Record<string, CollectionEntry>;
  byOracleId: Map<string, { total: number; entries: CollectionEntry[] }>;
  byNameLower: Map<string, { total: number; entries: CollectionEntry[] }>;
}

/** O(N) once, then O(1) ownership lookups for every card in large grids/decks. */
export function buildCollectionIndex(collection: Record<string, CollectionEntry>): CollectionIndex {
  const byOracleId = new Map<string, { total: number; entries: CollectionEntry[] }>();
  const byNameLower = new Map<string, { total: number; entries: CollectionEntry[] }>();

  for (const entry of Object.values(collection)) {
    const qty = (entry.quantity || 0) + (entry.foilQuantity || 0);
    if (qty <= 0) continue;
    const oId = entry.card.oracleId;
    if (oId) {
      let bucket = byOracleId.get(oId);
      if (!bucket) {
        bucket = { total: 0, entries: [] };
        byOracleId.set(oId, bucket);
      }
      bucket.total += qty;
      bucket.entries.push(entry);
    }
    const nameKey = entry.card.name.toLowerCase();
    let nBucket = byNameLower.get(nameKey);
    if (!nBucket) {
      nBucket = { total: 0, entries: [] };
      byNameLower.set(nameKey, nBucket);
    }
    nBucket.total += qty;
    nBucket.entries.push(entry);
  }

  return { collection, byOracleId, byNameLower };
}

export function getIndexedOwnershipSummary(
  card: Pick<CardData, 'id' | 'oracleId' | 'name'>,
  index: CollectionIndex
): OwnershipSummary {
  const exact = index.collection[card.id];
  const exactNonFoil = exact?.quantity || 0;
  const exactFoil = exact?.foilQuantity || 0;
  const exactTotal = exactNonFoil + exactFoil;

  const bucket =
    (card.oracleId ? index.byOracleId.get(card.oracleId) : undefined) ||
    index.byNameLower.get(card.name.toLowerCase());

  return {
    exactNonFoil,
    exactFoil,
    exactTotal,
    anyPrintingTotal: bucket?.total || 0,
    ownedPrintings: bucket?.entries || [],
  };
}

export function getOwnershipSummary(
  card: Pick<CardData, 'id' | 'oracleId' | 'name'>,
  collection: Record<string, CollectionEntry>
): OwnershipSummary {
  const exact = collection[card.id];
  const exactNonFoil = exact?.quantity || 0;
  const exactFoil = exact?.foilQuantity || 0;
  const exactTotal = exactNonFoil + exactFoil;

  const ownedPrintings: CollectionEntry[] = [];
  let anyPrintingTotal = 0;

  const targetNameLower = card.name.toLowerCase();
  for (const entry of Object.values(collection)) {
    const qty = (entry.quantity || 0) + (entry.foilQuantity || 0);
    if (qty <= 0) continue;
    if (
      (card.oracleId && entry.card.oracleId === card.oracleId) ||
      entry.card.name.toLowerCase() === targetNameLower
    ) {
      ownedPrintings.push(entry);
      anyPrintingTotal += qty;
    }
  }

  return {
    exactNonFoil,
    exactFoil,
    exactTotal,
    anyPrintingTotal,
    ownedPrintings,
  };
}

// Official WotC Commander Bracket Game Changers list (59 cards — updated Dec 14, 2026 CFP announcement)
// Added Dec 14, 2026: Griselbrand, Sylvan Primordial, Entomb, Demonic Consultation, Tainted Pact,
//                     Displacer Kitten, Mana Drain, Mox Opal, Mox Amber, Gemstone Caverns
// Removed Dec 14, 2026: Biorhythm, Coalition Victory, Consecrated Sphinx, Panoptic Mirror
const GAME_CHANGERS = new Set<string>([
  'ad nauseam',
  'ancient tomb',
  'aura shards',
  'bolas\'s citadel',
  'braids, cabal minion',
  'chrome mox',
  'crop rotation',
  'cyclonic rift',
  'demonic consultation',
  'demonic tutor',
  'displacer kitten',
  'drannith magistrate',
  'enlightened tutor',
  'entomb',
  'farewell',
  'field of the dead',
  'fierce guardianship',
  'force of will',
  'gaea\'s cradle',
  'gamble',
  'gemstone caverns',
  'gifts ungiven',
  'glacial chasm',
  'grand arbiter augustin iv',
  'grim monolith',
  'griselbrand',
  'humility',
  'imperial seal',
  'intuition',
  'jeska\'s will',
  'lion\'s eye diamond',
  'mana drain',
  'mana vault',
  'mishra\'s workshop',
  'mox amber',
  'mox diamond',
  'mox opal',
  'mystical tutor',
  'narset, parter of veils',
  'natural order',
  'necropotence',
  'notion thief',
  'opposition agent',
  'orcish bowmasters',
  'rhystic study',
  'seedborn muse',
  'serra\'s sanctum',
  'smothering tithe',
  'survival of the fittest',
  'sylvan primordial',
  'tainted pact',
  'teferi\'s protection',
  'tergrid, god of fright',
  'thassa\'s oracle',
  'the one ring',
  'the tabernacle at pendrell vale',
  'underworld breach',
  'vampiric tutor',
  'worldly tutor',
]);

// Official Dec 14, 2026 "Permanent Fast Mana" Game Changers sub-category (12 cards):
// Banned in Bracket 3 (Clash), max 3 in Bracket 4 (High-Power), unlimited in Bracket 5 (Unlimited / cEDH).
export const FAST_MANA_GAME_CHANGERS = new Set<string>([
  'ancient tomb',
  'chrome mox',
  'gaea\'s cradle',
  'gemstone caverns',
  'grim monolith',
  'lion\'s eye diamond',
  'mana vault',
  'mishra\'s workshop',
  'mox amber',
  'mox diamond',
  'mox opal',
  'serra\'s sanctum',
]);

// Authoritative Dec 14, 2026 overrides so stale 7-day Archidekt/Scryfall caches reflect today's update immediately
const ADDED_GAME_CHANGERS_DEC2026 = new Set<string>([
  'griselbrand',
  'sylvan primordial',
  'entomb',
  'demonic consultation',
  'tainted pact',
  'displacer kitten',
  'mana drain',
  'mox opal',
  'mox amber',
  'gemstone caverns',
]);

const REMOVED_GAME_CHANGERS_DEC2026 = new Set<string>([
  'biorhythm',
  'coalition victory',
  'consecrated sphinx',
  'panoptic mirror',
]);

const UNBANNED_COMMANDER_DEC2026 = new Set<string>([
  'griselbrand',
  'sylvan primordial',
]);

// Curated EDHREC-style per-card salt values (0.0 to 4.0)
const KNOWN_SALT_SCORES: Record<string, number> = {
  'stasis': 3.2,
  'winter orb': 3.1,
  'armageddon': 3.1,
  'static orb': 3.0,
  'tergrid, god of fright': 3.0,
  'vorinclex, voice of hunger': 2.9,
  'expropriate': 2.9,
  'drannith magistrate': 2.8,
  'grand arbiter augustin iv': 2.7,
  'opposition agent': 2.7,
  'jin-gitaxias, core augur': 2.7,
  'rhystic study': 2.6,
  'cyclonic rift': 2.6,
  'mindslaver': 2.6,
  'smokestack': 2.6,
  'humility': 2.6,
  'thassa\'s oracle': 2.5,
  'smothering tithe': 2.4,
  'narset, parter of veils': 2.3,
  'farewell': 2.3,
  'mana drain': 2.3,
  'fierce guardianship': 2.2,
  'the one ring': 2.2,
  'force of will': 2.1,
  'deflecting swat': 2.0,
  'demonic tutor': 1.9,
  'vampiric tutor': 1.9,
  'teferi\'s protection': 1.9,
  'orcish bowmasters': 1.9,
  'aura shards': 1.9,
  'seedborn muse': 1.8,
  'consecrated sphinx': 1.8,
  'craterhoof behemoth': 1.7,
  'magistrate\'s scepter': 1.6,
  'vandalblast': 1.4,
  'glacial chasm': 1.7,
  'notion thief': 1.9,
  'teferi, time raveler': 1.9,
  'bolas\'s citadel': 1.6,
  'underworld breach': 1.7,
  'jeska\'s will': 1.5,
  'ancient tomb': 1.5,
  'gaea\'s cradle': 1.8,
  'chrome mox': 1.5,
  'mox diamond': 1.5,
  'mana vault': 1.5,
  'grim monolith': 1.5,
  'confounding conundrum': 1.1,
  'swan song': 1.0,
  'an offer you can\'t refuse': 1.0,
  'counterspell': 0.9,
  'metallic rebuke': 0.6,
  'sol ring': 0.7,
  'swords to plowshares': 0.6,
  'chaos warp': 0.6,
  'curse of the swine': 0.6,
  'entrancing melody': 0.7,
  'beast within': 0.5,
  'darksteel reactor': 0.7,
  'rapid hybridization': 0.4,
  'perplexing test': 0.5,
  'organic extinction': 0.6,
  'oversimplify': 0.6,
  'decisive denial': 0.4,
  'cyberdrive awakener': 0.6,
  'kappa cannoneer': 0.6,
  'tekuthal, inquiry dominus': 0.5,
};

export function isGameChangerCard(
  card: Pick<CardData, 'id' | 'name'>,
  cardMeta?: Record<string, ArchidektCardMeta>
): boolean {
  const fullName = (card.name || '').trim().toLowerCase();
  const frontName = fullName.split(' // ')[0].trim();
  if (ADDED_GAME_CHANGERS_DEC2026.has(fullName) || ADDED_GAME_CHANGERS_DEC2026.has(frontName)) {
    return true;
  }
  if (REMOVED_GAME_CHANGERS_DEC2026.has(fullName) || REMOVED_GAME_CHANGERS_DEC2026.has(frontName)) {
    return false;
  }
  const live = cardMeta?.[card.id];
  if (live !== undefined) return Boolean(live.gameChanger);
  return GAME_CHANGERS.has(fullName) || GAME_CHANGERS.has(frontName);
}

export function isFastManaGameChanger(card: Pick<CardData, 'name'>): boolean {
  const fullName = (card.name || '').trim().toLowerCase();
  const frontName = fullName.split(' // ')[0].trim();
  return FAST_MANA_GAME_CHANGERS.has(fullName) || FAST_MANA_GAME_CHANGERS.has(frontName);
}

export function isMassLandDenial(textLower: string): boolean {
  return (
    /destroy all lands|exile all lands|each player sacrifices all lands|lands don't untap during their controllers' untap steps|nonbasic lands are mountains/.test(
      textLower
    )
  );
}

export function isExtraTurnCard(textLower: string): boolean {
  return /take an extra turn after this one|takes an extra turn after this one/.test(textLower);
}

export function estimateCardSalt(
  card: CardData,
  cardMeta?: Record<string, ArchidektCardMeta>
): number {
  const live = cardMeta?.[card.id];
  if (live !== undefined) {
    return Math.max(0, Math.round((Number(live.salt) || 0) * 100) / 100);
  }
  const frontName = (card.name || '').split(' // ')[0].trim().toLowerCase();
  const fullName = (card.name || '').trim().toLowerCase();
  if (KNOWN_SALT_SCORES[fullName] !== undefined) return KNOWN_SALT_SCORES[fullName];
  if (KNOWN_SALT_SCORES[frontName] !== undefined) return KNOWN_SALT_SCORES[frontName];

  const text = (card.oracleText || '').toLowerCase();
  if (getPrimaryCardType(card.typeLine) === 'Lands') {
    if (isMassLandDenial(text)) return 2.2;
    return 0;
  }

  let salt = 0;
  if (GAME_CHANGERS.has(fullName) || GAME_CHANGERS.has(frontName)) salt += 1.6;
  if (isMassLandDenial(text)) salt += 2.2;
  if (isExtraTurnCard(text)) salt += 1.4;
  if (/opponents can't (?:cast|draw|play|search|gain)/.test(text)) salt += 1.1;
  if (/control target (?:player|opponent) during/.test(text)) salt += 2.0;
  if (/gain control of target /.test(text)) salt += 0.6;
  if (/exile all (?:artifacts|creatures|enchantments|nonland permanents|permanents)/.test(text)) salt += 0.7;
  else if (/destroy all (?:creatures|artifacts|enchantments|nonland permanents)/.test(text)) salt += 0.4;
  if (/counter target (?:spell|noncreature|creature|instant|sorcery)/.test(text)) salt += 0.45;
  if (/each opponent discards/.test(text)) salt += 0.55;
  return Math.min(3.5, Math.round(salt * 10) / 10);
}

export interface DeckLegality {
  isLegal: boolean;
  issues: string[];
  bannedCards: DeckCardEntry[];
}

export interface DeckBracketEstimate {
  level: 1 | 2 | 3 | 4 | 5;
  name: string;
  gameChangers: string[];
  fastManaGameChangers?: string[];
  extraTurnsCount: number;
  extraTurnCards: string[];
  mldCount: number;
  mldCards: string[];
  tutorsCount: number;
  tutorCards: string[];
  twoCardCombosCount: number;
  earlyGameCombosCount: number;
  twoCardCombos: DeckComboInfo[];
  summaryExplanation: string;
  reasons: string[];
}

export type ManaCode = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';

export interface ManaCurveBucket {
  cmc: string;
  count: number;
}

export interface DeckStats {
  totalCards: number;
  mainboardCount: number;
  commanderCount: number;
  maybeboardCount: number;
  landCount: number;
  nonLandCount: number;
  avgCmc: number;
  avgCmcWithLands: number;
  totalManaValue: number;
  highestCmc: number;
  colorIdentity: string[];
  manaCurve: ManaCurveBucket[];
  manaCurveByColor: Record<ManaCode, ManaCurveBucket[]>;
  manaCurveByType: Record<string, ManaCurveBucket[]>;
  manaPips: Record<ManaCode, number>;
  manaPipCards: Record<ManaCode, number>;
  manaSources: Record<ManaCode, number>;
  manaSourceCards: Record<ManaCode, number>;
  roles: {
    ramp: number;
    draw: number;
    removal: number;
    wipes: number;
    counterspells: number;
    tutors: number;
  };
  typeCounts: Record<string, number>;
  estimatedValue: number;
  missingValue: number;
  ownedCardsCount: number;
  missingCardsCount: number;
  proxyCardsCount: number;
  missingEntries: { entry: DeckCardEntry; needed: number }[];
  offColorCards: DeckCardEntry[];
  duplicateViolations: DeckCardEntry[];
  legality: DeckLegality;
  saltScore: number;
  saltRating: 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty';
  topSaltyCards: { name: string; score: number }[];
  bracket: DeckBracketEstimate;
}

export interface DeckOwnershipPools {
  exactBase: Map<string, number>;
  oracleBase: Map<string, number>;
}

/** Precompute ownership pools once so computing stats across many decks is O(collection + decks) instead of O(decks * collection). */
export function buildDeckOwnershipPools(
  collection: Record<string, CollectionEntry>
): DeckOwnershipPools {
  const exactBase = new Map<string, number>();
  const oracleBase = new Map<string, number>();
  for (const colEntry of Object.values(collection)) {
    const qty = (colEntry.quantity || 0) + (colEntry.foilQuantity || 0);
    if (qty <= 0) continue;
    exactBase.set(colEntry.card.id, (exactBase.get(colEntry.card.id) || 0) + qty);
    const oKey = colEntry.card.oracleId || colEntry.card.name.toLowerCase();
    oracleBase.set(oKey, (oracleBase.get(oKey) || 0) + qty);
  }
  return { exactBase, oracleBase };
}

export function computeDeckStats(
  deck: CommanderDeck,
  collection: Record<string, CollectionEntry>,
  cardMeta?: Record<string, ArchidektCardMeta>,
  deckCombos: DeckComboInfo[] = [],
  ownershipPools?: DeckOwnershipPools
): DeckStats {
  const commanders = deck.cards.filter((c) => c.isCommander);
  const activeCards = deck.cards.filter((c) => !c.isMaybeboard);
  const maybeCards = deck.cards.filter((c) => c.isMaybeboard);

  // Color identity from commanders (or all cards if no commander set yet)
  const idSet = new Set<string>();
  const sourceForIdentity = commanders.length > 0 ? commanders : activeCards;
  for (const c of sourceForIdentity) {
    for (const col of c.card.colorIdentity || []) idSet.add(col);
  }
  const colorOrder = ['W', 'U', 'B', 'R', 'G'];
  const colorIdentity = colorOrder.filter((c) => idSet.has(c));

  let totalCards = 0;
  let commanderCount = 0;
  let mainboardCount = 0;
  let maybeboardCount = 0;
  let landCount = 0;
  let nonLandCount = 0;
  let cmcSum = 0;
  let highestCmc = 0;
  let estimatedValue = 0;
  let missingValue = 0;
  let ownedCardsCount = 0;
  let missingCardsCount = 0;
  let proxyCardsCount = 0;

  const CURVE_LABELS = ['0', '1', '2', '3', '4', '5', '6', '7', '8+'] as const;
  const curveBuckets = [0, 0, 0, 0, 0, 0, 0, 0, 0]; // 0,1,2,3,4,5,6,7,8+
  const curveByColorBuckets: Record<ManaCode, number[]> = {
    W: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    U: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    B: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    R: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    G: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    C: [0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
  const SPELL_TYPES = ['Creatures', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Planeswalkers'] as const;
  const curveByTypeBuckets: Record<string, number[]> = {};
  for (const st of SPELL_TYPES) {
    curveByTypeBuckets[st] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  const manaPips: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const manaPipCards: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const manaSources: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const manaSourceCards: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const roles = { ramp: 0, draw: 0, removal: 0, wipes: 0, counterspells: 0, tutors: 0 };
  const typeCounts: Record<string, number> = {};
  const missingEntries: { entry: DeckCardEntry; needed: number }[] = [];
  const offColorCards: DeckCardEntry[] = [];
  const bannedCards: DeckCardEntry[] = [];
  const gameChangersFound: string[] = [];
  const fastManaGameChangersFound: string[] = [];
  const extraTurnCardsFound: string[] = [];
  const mldCardsFound: string[] = [];
  const tutorCardsFound: string[] = [];
  const fallbackTutorCardsFound: string[] = [];
  const saltyCardsList: { name: string; score: number }[] = [];
  let saltScore = 0;
  let extraTurnsCount = 0;
  let mldCount = 0;
  let metaTutorsCount = 0;
  let hasLiveMeta = false;
  const nameCounts = new Map<string, { count: number; entry: DeckCardEntry }>();

  // Build mutable ownership pools so multiple printings of Basic Lands share owned copies accurately
  const basePools = ownershipPools ?? buildDeckOwnershipPools(collection);
  const exactPool = new Map<string, number>(basePools.exactBase);
  const oraclePool = new Map<string, number>(basePools.oracleBase);

  for (const m of maybeCards) maybeboardCount += m.quantity;

  // First pass: allocate exact-printing copies for every active deck entry
  const exactAllocated = new Map<string, number>();
  for (const entry of activeCards) {
    const availExact = exactPool.get(entry.card.id) || 0;
    const takeExact = Math.min(entry.quantity, availExact);
    if (takeExact > 0) {
      exactAllocated.set(entry.card.id, (exactAllocated.get(entry.card.id) || 0) + takeExact);
      exactPool.set(entry.card.id, availExact - takeExact);
      const oKey = entry.card.oracleId || entry.card.name.toLowerCase();
      oraclePool.set(oKey, Math.max(0, (oraclePool.get(oKey) || 0) - takeExact));
    }
  }

  for (const entry of activeCards) {
    totalCards += entry.quantity;
    if (entry.isCommander) commanderCount += entry.quantity;
    else mainboardCount += entry.quantity;

    const pType = getPrimaryCardType(entry.card.typeLine);
    typeCounts[pType] = (typeCounts[pType] || 0) + entry.quantity;

    const isLand = pType === 'Lands';
    const textLower = (entry.card.oracleText || '').toLowerCase();
    const typeLower = (entry.card.typeLine || '').toLowerCase();

    if (isLand) {
      landCount += entry.quantity;
    } else {
      nonLandCount += entry.quantity;
      const cmc = entry.card.cmc || 0;
      cmcSum += cmc * entry.quantity;
      if (cmc > highestCmc) highestCmc = cmc;
      const bucket = Math.min(8, Math.max(0, Math.floor(cmc)));
      curveBuckets[bucket] += entry.quantity;

      // Mana curve by spell color (multicolor spells appear in each of their colors; colorless spells in 'C')
      const spellColors = (entry.card.colors || []).filter((c): c is ManaCode =>
        c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G'
      );
      if (spellColors.length > 0) {
        for (const col of spellColors) {
          curveByColorBuckets[col][bucket] += entry.quantity;
        }
      } else {
        curveByColorBuckets.C[bucket] += entry.quantity;
      }

      // Mana curve by primary spell type
      if (curveByTypeBuckets[pType]) {
        curveByTypeBuckets[pType][bucket] += entry.quantity;
      }

      // Count mana pips in spell cost + distinct cards with each pip color
      const syms = (entry.card.manaCost || '').match(/\{[^}]+\}/g) || [];
      const cardPipColors = new Set<ManaCode>();
      for (const s of syms) {
        const inner = s.replace(/[{}]/g, '').toUpperCase();
        for (const ch of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
          if (inner === ch || inner.split('/').includes(ch)) {
            manaPips[ch] += entry.quantity;
            cardPipColors.add(ch);
          }
        }
      }
      for (const ch of cardPipColors) {
        manaPipCards[ch] += entry.quantity;
      }

      // Commander Deck Role classification
      if (
        /add\s+\{|search your library for (?:a|up to \w+) (?:basic )?(?:land|plains|island|swamp|mountain|forest)|put a land card from your hand onto the battlefield|additional land on each of your turns/.test(
          textLower
        )
      ) {
        roles.ramp += entry.quantity;
      }
      if (/draw (?:a|two|three|four|x|\d+) card|draws? a card|investigate/.test(textLower)) {
        roles.draw += entry.quantity;
      }
      if (/counter target (?:spell|noncreature|creature|instant|sorcery|activated|triggered)/.test(textLower)) {
        roles.counterspells += entry.quantity;
      }
      if (
        /destroy all |exile all |all creatures get -|deals? \d+ damage to each creature|return all (?:creatures|nonland permanents) to/.test(
          textLower
        )
      ) {
        roles.wipes += entry.quantity;
      } else if (
        /destroy target |exile target |return target .* to its owner's hand|deals? \d+ damage to (?:any target|target creature)|target creature gets -/.test(
          textLower
        )
      ) {
        roles.removal += entry.quantity;
      }
      if (
        /search your library for a/.test(textLower) &&
        !/search your library for (?:a|up to \w+) (?:basic )?(?:land|plains|island|swamp|mountain|forest)/.test(
          textLower
        )
      ) {
        roles.tutors += entry.quantity;
        if (!fallbackTutorCardsFound.includes(entry.card.name)) {
          fallbackTutorCardsFound.push(entry.card.name);
        }
      }
    }

    // Count mana sources (lands + mana rocks/dorks), tracking both total mana produced and card count
    if (isLand || /\{t\}[^.\n]*add /.test(textLower)) {
      const producedMax: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

      // Basic land subtypes implicitly tap for 1 of their color
      if (typeLower.includes('plains')) producedMax.W = Math.max(producedMax.W, 1);
      if (typeLower.includes('island')) producedMax.U = Math.max(producedMax.U, 1);
      if (typeLower.includes('swamp')) producedMax.B = Math.max(producedMax.B, 1);
      if (typeLower.includes('mountain')) producedMax.R = Math.max(producedMax.R, 1);
      if (typeLower.includes('forest')) producedMax.G = Math.max(producedMax.G, 1);

      const addsAny =
        /add (?:one|two|three|[a-z]+) mana of any|commander's color identity/.test(textLower);
      if (addsAny) {
        const anyAmt = /add three mana of any/.test(textLower)
          ? 3
          : /add two mana of any/.test(textLower)
            ? 2
            : 1;
        const targetColors: ManaCode[] =
          colorIdentity.length > 0
            ? (colorIdentity as ManaCode[])
            : (['W', 'U', 'B', 'R', 'G'] as ManaCode[]);
        for (const col of targetColors) {
          producedMax[col] = Math.max(producedMax[col], anyAmt);
        }
      }

      // Parse explicit "add {x}..." clauses (supports multi-mana like Sol Ring "Add {C}{C}")
      const addClauses = textLower.match(/add [^\n.]+/g) || [];
      for (const clause of addClauses) {
        const options = clause.split(/\bor\b/);
        for (const opt of options) {
          const syms = opt.match(/\{[wubrgc]\}/g) || [];
          const counts: Record<ManaCode, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
          for (const sym of syms) {
            const ch = sym[1].toUpperCase() as ManaCode;
            counts[ch] += 1;
          }
          for (const ch of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
            if (counts[ch] > producedMax[ch]) producedMax[ch] = counts[ch];
          }
        }
      }

      for (const ch of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
        if (producedMax[ch] > 0) {
          manaSources[ch] += producedMax[ch] * entry.quantity;
          manaSourceCards[ch] += entry.quantity;
        }
      }
    }

    const isEntryProxy = isProxyCard(entry.card);
    if (isEntryProxy) {
      proxyCardsCount += entry.quantity;
    }
    const unitPrice = isEntryProxy ? 0 : getCardUnitPrice(entry.card, entry.isFoil);
    estimatedValue += unitPrice * entry.quantity;

    // Ownership check: exact printing first, then remaining unallocated copies of any printing
    const exactHave = Math.min(entry.quantity, exactAllocated.get(entry.card.id) || 0);
    if (exactHave > 0) {
      exactAllocated.set(entry.card.id, (exactAllocated.get(entry.card.id) || 0) - exactHave);
    }
    const remainingNeed = entry.quantity - exactHave;
    const oKey = entry.card.oracleId || entry.card.name.toLowerCase();
    const availAlt = oraclePool.get(oKey) || 0;
    const altHave = Math.min(remainingNeed, availAlt);
    if (altHave > 0) {
      oraclePool.set(oKey, availAlt - altHave);
    }
    const have = exactHave + altHave;
    const need = Math.max(0, entry.quantity - have);
    ownedCardsCount += have;
    missingCardsCount += need;
    if (need > 0) {
      missingValue += unitPrice * need;
      missingEntries.push({ entry, needed: need });
    }

    // Commander legality per-card check (honors Dec 14, 2026 Griselbrand & Sylvan Primordial unbans immediately!)
    const cardFullLow = (entry.card.name || '').trim().toLowerCase();
    const cardFrontLow = cardFullLow.split(' // ')[0].trim();
    const isUnbannedDec2026 =
      UNBANNED_COMMANDER_DEC2026.has(cardFullLow) || UNBANNED_COMMANDER_DEC2026.has(cardFrontLow);
    if (entry.card.commanderLegal && entry.card.commanderLegal !== 'legal' && !isUnbannedDec2026) {
      bannedCards.push(entry);
    }

    // Salt Score + Game Changers + Fast Mana GC + Bracket signals
    const isGC = isGameChangerCard(entry.card, cardMeta);
    if (isGC && !gameChangersFound.includes(entry.card.name)) {
      gameChangersFound.push(entry.card.name);
    }
    if (isFastManaGameChanger(entry.card) && !fastManaGameChangersFound.includes(entry.card.name)) {
      fastManaGameChangersFound.push(entry.card.name);
    }

    const live = cardMeta?.[entry.card.proxySourceCardId || entry.card.id];
    if (live) {
      hasLiveMeta = true;
      if (live.extraTurns) {
        extraTurnsCount += entry.quantity;
        if (!extraTurnCardsFound.includes(entry.card.name)) {
          extraTurnCardsFound.push(entry.card.name);
        }
      }
      if (live.massLandDenial) {
        mldCount += entry.quantity;
        if (!mldCardsFound.includes(entry.card.name)) {
          mldCardsFound.push(entry.card.name);
        }
      }
      if (live.tutor) {
        metaTutorsCount += entry.quantity;
        if (!tutorCardsFound.includes(entry.card.name)) {
          tutorCardsFound.push(entry.card.name);
        }
      }
      const liveSalt = Number(live.salt) || 0;
      if (liveSalt > 0) {
        saltScore += liveSalt * entry.quantity;
        saltyCardsList.push({ name: entry.card.name, score: Math.round(liveSalt * 100) / 100 });
      }
    } else {
      if (isExtraTurnCard(textLower)) {
        extraTurnsCount += entry.quantity;
        if (!extraTurnCardsFound.includes(entry.card.name)) {
          extraTurnCardsFound.push(entry.card.name);
        }
      }
      if (isMassLandDenial(textLower)) {
        mldCount += entry.quantity;
        if (!mldCardsFound.includes(entry.card.name)) {
          mldCardsFound.push(entry.card.name);
        }
      }

      const cardSalt = estimateCardSalt(entry.card);
      if (cardSalt > 0) {
        saltScore += cardSalt * entry.quantity;
        saltyCardsList.push({ name: entry.card.name, score: cardSalt });
      }
    }

    // Commander color identity check
    if (commanders.length > 0 && !entry.isCommander) {
      const cardIds = entry.card.colorIdentity || [];
      if (cardIds.some((col) => !idSet.has(col))) {
        offColorCards.push(entry);
      }
    }

    // Singleton check (ignoring basic lands and relentless-style cards)
    if (!allowsMultipleCopies(entry.card)) {
      const key = entry.card.name.toLowerCase();
      const prev = nameCounts.get(key);
      nameCounts.set(key, { count: (prev?.count || 0) + entry.quantity, entry });
    }
  }

  const duplicateViolations: DeckCardEntry[] = [];
  for (const { count, entry } of nameCounts.values()) {
    if (count > 1) duplicateViolations.push(entry);
  }

  // Commander Legality summary
  const legalityIssues: string[] = [];
  if (commanderCount === 0) {
    legalityIssues.push('No Commander assigned');
  } else if (commanderCount > 2) {
    legalityIssues.push(`Too many Commanders (${commanderCount})`);
  } else if (commanderCount === 2) {
    const canPair = commanders.every((c) => {
      const txt = (c.card.oracleText || '').toLowerCase();
      const tl = (c.card.typeLine || '').toLowerCase();
      return (
        txt.includes('partner') ||
        txt.includes('choose a background') ||
        txt.includes('friends forever') ||
        txt.includes("doctor's companion") ||
        tl.includes('background')
      );
    });
    if (!canPair) {
      legalityIssues.push('Two Commanders require Partner / Background');
    }
  }
  if (totalCards !== 100) {
    legalityIssues.push(`Must be exactly 100 cards (currently ${totalCards})`);
  }
  if (offColorCards.length > 0) {
    legalityIssues.push(`${offColorCards.length} off-color card(s)`);
  }
  if (duplicateViolations.length > 0) {
    legalityIssues.push(`${duplicateViolations.length} singleton duplicate(s)`);
  }
  if (bannedCards.length > 0) {
    legalityIssues.push(
      `${bannedCards.length} not Commander-legal (${bannedCards
        .slice(0, 2)
        .map((b) => b.card.name)
        .join(', ')})`
    );
  }

  const legality: DeckLegality = {
    isLegal: legalityIssues.length === 0,
    issues: legalityIssues,
    bannedCards,
  };

  // Salt Score rating (2 decimal places, matching EDHREC/Archidekt Salt Sum)
  const roundedSalt = Math.round(saltScore * 100) / 100;
  const saltRating: 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty' =
    roundedSalt >= 45
      ? 'Extra Salty'
      : roundedSalt >= 30
        ? 'Salty'
        : roundedSalt >= 18
          ? 'Spicy'
          : 'Mild';

  // Dedupe top salty cards by name so basic lands don't repeat
  const topSaltMap = new Map<string, number>();
  for (const sc of saltyCardsList) {
    if (!topSaltMap.has(sc.name) || sc.score > (topSaltMap.get(sc.name) || 0)) {
      topSaltMap.set(sc.name, sc.score);
    }
  }
  const topSaltyCards = [...topSaltMap.entries()]
    .map(([name, score]) => ({ name, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  // Verified self-contained 2-card combos from Commander Spellbook
  // Bracket tags: 'R' = Ruthless / Early-Game (B4+), 'S' = Spicy / Late-Game (B3+), others = casual/precon
  const earlyGameCombos = deckCombos.filter((c) => c.bracketTag === 'R' || c.bracketTag === 'E');
  const lateGameCombos = deckCombos.filter((c) => c.bracketTag === 'S');
  const bracketCombosCount = earlyGameCombos.length + lateGameCombos.length;
  const earlyGameCombosCount = earlyGameCombos.length;

  // Estimated Commander Bracket (Official WotC Dec 14, 2026 Commander Brackets 1–5)
  // B1 Exhibition: 0 GC, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-Card Combos, low disruption
  // B2 Core:       0 GC, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-Card Combos
  // B3 Clash:      1–3 GC, 0 Fast Mana GC, 0 2-Card Combos, 0 MLD, <=2 non-chaining Extra Turns
  // B4 High-Power: 4–6 GC, max 3 Fast Mana GC, 2-Card Combos allowed, 0 MLD
  // B5 Unlimited:  7+ GC, 4+ Fast Mana GC, MLD, or cEDH lean tutor/interaction density
  const gcCount = gameChangersFound.length;
  const fastManaGcCount = fastManaGameChangersFound.length;
  const effectiveTutors = hasLiveMeta ? metaTutorsCount : roles.tutors;
  const effectiveTutorCards = hasLiveMeta ? tutorCardsFound : fallbackTutorCardsFound;
  const avgCmcVal = nonLandCount > 0 ? cmcSum / nonLandCount : 0;
  let bracketLevel: 1 | 2 | 3 | 4 | 5 = 2;
  let bracketName = 'Core';
  let summaryExplanation = '';
  const bracketReasons: string[] = [];

  if (gcCount > 0) {
    bracketReasons.push(`${gcCount} Game Changer${gcCount === 1 ? '' : 's'} (${gameChangersFound.slice(0, 3).join(', ')})`);
  }
  if (fastManaGcCount > 0) {
    bracketReasons.push(`${fastManaGcCount} Fast Mana GC (${fastManaGameChangersFound.slice(0, 3).join(', ')})`);
  }
  if (mldCount > 0) {
    bracketReasons.push(`${mldCount} Mass Land Denial`);
  }
  if (extraTurnsCount > 0) {
    bracketReasons.push(`${extraTurnsCount} Extra Turn effect${extraTurnsCount === 1 ? '' : 's'}`);
  }
  if (earlyGameCombosCount > 0) {
    bracketReasons.push(`${earlyGameCombosCount} Early-Game 2-Card Combo${earlyGameCombosCount === 1 ? '' : 's'}`);
  } else if (lateGameCombos.length > 0) {
    bracketReasons.push(`${lateGameCombos.length} 2-Card Combo${lateGameCombos.length === 1 ? '' : 's'}`);
  }

  if (
    gcCount >= 7 ||
    fastManaGcCount >= 4 ||
    mldCount > 0 ||
    (gcCount >= 5 && avgCmcVal > 0 && avgCmcVal <= 2.35 && effectiveTutors >= 3 && roles.counterspells >= 4)
  ) {
    bracketLevel = 5;
    bracketName = 'Unlimited';
    const triggers: string[] = [];
    if (gcCount >= 7) triggers.push(`${gcCount} Game Changers (7+ exceeds Bracket 4 cap of 6)`);
    if (fastManaGcCount >= 4) triggers.push(`${fastManaGcCount} Permanent Fast Mana Game Changers (4+ exceeds Bracket 4 cap of 3)`);
    if (mldCount > 0) triggers.push(`${mldCount} Mass Land Denial effect(s) (restricted to Bracket 5)`);
    if (triggers.length === 0) {
      triggers.push(`cEDH-density package (${gcCount} GC, ${effectiveTutors} tutors, ${avgCmcVal.toFixed(2)} avg MV)`);
    }
    summaryExplanation = `Placed in Bracket 5 (Unlimited / cEDH) because it exceeds Bracket 4 limits: ${triggers.join('; ')}.`;
  } else if (
    gcCount >= 4 ||
    fastManaGcCount >= 1 ||
    bracketCombosCount >= 1 ||
    extraTurnsCount >= 3
  ) {
    bracketLevel = 4;
    bracketName = 'High-Power';
    const triggers: string[] = [];
    if (gcCount >= 4) triggers.push(`${gcCount} Game Changers (4–6 allowed in Bracket 4)`);
    if (fastManaGcCount >= 1) triggers.push(`${fastManaGcCount} Permanent Fast Mana GC (prohibited in Bracket 3; max 3 in Bracket 4)`);
    if (bracketCombosCount >= 1) triggers.push(`${bracketCombosCount} two-card infinite combo(s) (prohibited in Bracket 3)`);
    if (extraTurnsCount >= 3) triggers.push(`${extraTurnsCount} Extra Turn spells (chaining / 3+ triggers Bracket 4)`);
    summaryExplanation = `Placed in Bracket 4 (High-Power) because it exceeds Bracket 3 (Clash) limits: ${triggers.join('; ')}.`;
  } else if (gcCount >= 1 || extraTurnsCount >= 1) {
    bracketLevel = 3;
    bracketName = 'Clash';
    const triggers: string[] = [];
    if (gcCount >= 1) triggers.push(`${gcCount} Game Changer${gcCount === 1 ? '' : 's'} (up to 3 non-fast-mana allowed in Bracket 3)`);
    if (extraTurnsCount >= 1) triggers.push(`${extraTurnsCount} Extra Turn effect${extraTurnsCount === 1 ? '' : 's'}`);
    summaryExplanation = `Placed in Bracket 3 (Clash) because it includes ${triggers.join(', ')}, with 0 Permanent Fast Mana Game Changers, 0 two-card infinite combos, and 0 Mass Land Denial.`;
  } else if (roundedSalt < 15 && roles.wipes <= 1 && roles.counterspells <= 1) {
    bracketLevel = 1;
    bracketName = 'Exhibition';
    bracketReasons.push('0 Game Changers, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-Card Combos, minimal disruption');
    summaryExplanation = `Placed in Bracket 1 (Exhibition) because it has 0 Game Changers, 0 MLD, 0 Extra Turns, 0 two-card infinite combos, low salt (${roundedSalt.toFixed(2)}), and minimal board wipes/counterspells.`;
  } else {
    bracketLevel = 2;
    bracketName = 'Core';
    if (bracketReasons.length === 0) {
      bracketReasons.push('0 Game Changers, 0 Fast Mana GC, 0 MLD, 0 Extra Turns, 0 2-Card Combos');
    }
    summaryExplanation = `Placed in Bracket 2 (Core) because it has 0 Game Changers, 0 Mass Land Denial, 0 Extra Turns, and 0 two-card infinite combos, with standard casual interaction (${roles.wipes} wipes, ${roles.counterspells} counters, ${roundedSalt.toFixed(2)} salt).`;
  }

  const bracket: DeckBracketEstimate = {
    level: bracketLevel,
    name: bracketName,
    gameChangers: gameChangersFound,
    fastManaGameChangers: fastManaGameChangersFound,
    extraTurnsCount,
    extraTurnCards: extraTurnCardsFound,
    mldCount,
    mldCards: mldCardsFound,
    tutorsCount: effectiveTutors,
    tutorCards: effectiveTutorCards,
    twoCardCombosCount: bracketCombosCount,
    earlyGameCombosCount,
    twoCardCombos: deckCombos,
    summaryExplanation,
    reasons: bracketReasons,
  };

  const toCurve = (buckets: number[]): ManaCurveBucket[] =>
    CURVE_LABELS.map((cmc, idx) => ({ cmc, count: buckets[idx] }));

  const manaCurve = toCurve(curveBuckets);
  const manaCurveByColor: Record<ManaCode, ManaCurveBucket[]> = {
    W: toCurve(curveByColorBuckets.W),
    U: toCurve(curveByColorBuckets.U),
    B: toCurve(curveByColorBuckets.B),
    R: toCurve(curveByColorBuckets.R),
    G: toCurve(curveByColorBuckets.G),
    C: toCurve(curveByColorBuckets.C),
  };
  const manaCurveByType: Record<string, ManaCurveBucket[]> = {};
  for (const st of SPELL_TYPES) {
    manaCurveByType[st] = toCurve(curveByTypeBuckets[st]);
  }

  return {
    totalCards,
    mainboardCount,
    commanderCount,
    maybeboardCount,
    landCount,
    nonLandCount,
    avgCmc: avgCmcVal,
    avgCmcWithLands: totalCards > 0 ? cmcSum / totalCards : 0,
    totalManaValue: cmcSum,
    highestCmc,
    colorIdentity,
    manaCurve,
    manaCurveByColor,
    manaCurveByType,
    manaPips,
    manaPipCards,
    manaSources,
    manaSourceCards,
    roles,
    typeCounts,
    estimatedValue,
    missingValue,
    ownedCardsCount,
    missingCardsCount,
    proxyCardsCount,
    missingEntries,
    offColorCards,
    duplicateViolations,
    legality,
    saltScore: roundedSalt,
    saltRating,
    topSaltyCards,
    bracket,
  };
}

/** Computes how many copies of each printing (and oracleId/name) are used in real Collection decks. */
export function computeUsedInRealDecks(decks: CommanderDeck[]) {
  const realDecks = decks.filter((d) => getDeckKind(d) === 'collection');
  const byPrintingId = new Map<string, number>();
  const byOracleId = new Map<string, number>();
  const byNameLower = new Map<string, number>();

  for (const deck of realDecks) {
    for (const entry of deck.cards) {
      if (entry.isMaybeboard) continue;
      byPrintingId.set(entry.card.id, (byPrintingId.get(entry.card.id) || 0) + entry.quantity);
      if (entry.card.oracleId) {
        byOracleId.set(entry.card.oracleId, (byOracleId.get(entry.card.oracleId) || 0) + entry.quantity);
      }
      const key = (entry.card.name || '').toLowerCase();
      byNameLower.set(key, (byNameLower.get(key) || 0) + entry.quantity);
    }
  }
  return { byPrintingId, byOracleId, byNameLower };
}

export interface LooseCardItem {
  card: CardData;
  ownedNormal: number;
  ownedFoil: number;
  ownedTotal: number;
  usedInDecks: number;
  looseNormal: number;
  looseFoil: number;
  looseTotal: number;
  unitPrice: number;
  looseValue: number;
}

/**
 * Computes exact spare (not-in-deck) copies for every collection printing using two-pass deduction:
 * 1) Deduct exact printing matches first (so specific art in a deck doesn't unfairly deduct other arts).
 * 2) Deduct any remaining oracle/name-level usage once across remaining printings.
 */
export function computeLooseCollectionItems(
  collection: Record<string, CollectionEntry>,
  decks: CommanderDeck[],
  includeWhatIfDecks = false
): {
  items: LooseCardItem[];
  looseByCardId: Map<string, number>;
  usedByCardId: Map<string, number>;
} {
  const targetDecks = includeWhatIfDecks
    ? decks
        .filter((d) => getDeckKind(d) !== 'friend')
        .map((d) => ({ ...d, kind: 'collection' as const }))
    : decks.filter((d) => getDeckKind(d) === 'collection');
  const used = computeUsedInRealDecks(targetDecks);

  interface PendingRow {
    entry: CollectionEntry;
    ownedNormal: number;
    ownedFoil: number;
    ownedTotal: number;
    deducted: number;
    oracleKey: string;
  }

  const pending: PendingRow[] = [];
  const exactDeductedByKey = new Map<string, number>();

  for (const entry of Object.values(collection)) {
    const ownedNormal = Math.max(0, entry.quantity || 0);
    const ownedFoil = Math.max(0, entry.foilQuantity || 0);
    const ownedTotal = ownedNormal + ownedFoil;
    if (ownedTotal <= 0 || !entry.card?.id) continue;

    const oracleKey = entry.card.oracleId || (entry.card.name || '').split(' // ')[0].trim().toLowerCase();
    const exactUsed = used.byPrintingId.get(entry.card.id) || 0;
    const deductedExact = Math.min(ownedTotal, exactUsed);
    if (deductedExact > 0) {
      exactDeductedByKey.set(oracleKey, (exactDeductedByKey.get(oracleKey) || 0) + deductedExact);
    }

    pending.push({
      entry,
      ownedNormal,
      ownedFoil,
      ownedTotal,
      deducted: deductedExact,
      oracleKey,
    });
  }

  const remainingOracleDebt = new Map<string, number>();
  for (const row of pending) {
    if (remainingOracleDebt.has(row.oracleKey)) continue;
    const totalOracleUsed =
      (row.entry.card.oracleId ? used.byOracleId.get(row.entry.card.oracleId) : undefined) ??
      used.byNameLower.get((row.entry.card.name || '').toLowerCase()) ??
      0;
    const already = exactDeductedByKey.get(row.oracleKey) || 0;
    remainingOracleDebt.set(row.oracleKey, Math.max(0, totalOracleUsed - already));
  }

  const items: LooseCardItem[] = [];
  const looseByCardId = new Map<string, number>();
  const usedByCardId = new Map<string, number>();

  for (const row of pending) {
    let totalDeducted = row.deducted;
    const availAfterExact = row.ownedTotal - totalDeducted;
    if (availAfterExact > 0) {
      const debt = remainingOracleDebt.get(row.oracleKey) || 0;
      if (debt > 0) {
        const take = Math.min(availAfterExact, debt);
        totalDeducted += take;
        remainingOracleDebt.set(row.oracleKey, debt - take);
      }
    }

    const looseTotal = Math.max(0, row.ownedTotal - totalDeducted);
    looseByCardId.set(row.entry.card.id, looseTotal);
    usedByCardId.set(row.entry.card.id, totalDeducted);

    if (looseTotal <= 0) continue;

    const usedFromNormal = Math.min(row.ownedNormal, totalDeducted);
    const usedFromFoil = Math.min(row.ownedFoil, Math.max(0, totalDeducted - usedFromNormal));
    const looseNormal = Math.max(0, row.ownedNormal - usedFromNormal);
    const looseFoil = Math.max(0, row.ownedFoil - usedFromFoil);

    const isRowProxy = isProxyCard(row.entry.card);
    const regPrice = isRowProxy ? 0 : row.entry.card.priceUsd ?? row.entry.card.priceUsdFoil ?? 0;
    const foilPrice = isRowProxy ? 0 : row.entry.card.priceUsdFoil ?? row.entry.card.priceUsd ?? 0;
    const looseValue = Math.round((looseNormal * regPrice + looseFoil * foilPrice) * 100) / 100;
    const unitPrice = looseNormal === 0 && looseFoil > 0 ? foilPrice : regPrice;

    items.push({
      card: row.entry.card,
      ownedNormal: row.ownedNormal,
      ownedFoil: row.ownedFoil,
      ownedTotal: row.ownedTotal,
      usedInDecks: totalDeducted,
      looseNormal,
      looseFoil,
      looseTotal,
      unitPrice,
      looseValue,
    });
  }

  return { items, looseByCardId, usedByCardId };
}

export interface PromoteToPhysicalMissingItem {
  card: CardData;
  quantity: number;
  isCommander?: boolean;
}

export interface PromoteToPhysicalConflictItem {
  card: CardData;
  quantity: number;
  otherDecks: string[];
  isCommander?: boolean;
}

export interface PromoteToPhysicalPlan {
  nextCards: DeckCardEntry[];
  signedOutCount: number;
  swappedPrintingCount: number;
  movedToMaybeboardCount: number;
  notOwnedItems: PromoteToPhysicalMissingItem[];
  inOtherDeckItems: PromoteToPhysicalConflictItem[];
}

function mergeDeckCardEntries(entries: DeckCardEntry[]): DeckCardEntry[] {
  const map = new Map<string, DeckCardEntry>();
  for (const e of entries) {
    if (!e.card?.id || (e.quantity || 0) <= 0) continue;
    const key = `${e.card.id}::${e.isMaybeboard ? 'mb' : 'main'}`;
    const prev = map.get(key);
    if (prev) {
      map.set(key, {
        ...prev,
        quantity: prev.quantity + e.quantity,
        isCommander: Boolean(prev.isCommander || e.isCommander),
        isFoil: Boolean(prev.isFoil || e.isFoil),
      });
    } else {
      map.set(key, { ...e });
    }
  }
  return Array.from(map.values());
}

/**
 * Builds an exact promotion plan when turning a Sandbox / What-If / Friend deck into a Physical Deck:
 * - Every active card with free (un-signed-out) owned copies stays in the Mainboard (snapping to your
 *   free owned printing if the deck had a different art), effectively signing those copies out.
 * - Any card copies NOT in your Collection (or whose owned copies are already signed out in other
 *   Physical Decks) are moved to the Maybeboard until you acquire/free them.
 */
export function planPromoteToPhysicalDeck(
  deck: CommanderDeck,
  collection: Record<string, CollectionEntry>,
  allDecks: CommanderDeck[]
): PromoteToPhysicalPlan {
  const otherPhysical = allDecks.filter(
    (d) => getDeckKind(d) === 'collection' && d.id !== deck.id
  );
  const { looseByCardId } = computeLooseCollectionItems(collection, otherPhysical, false);

  // Track which other physical decks hold each oracle/card name for clear conflict labels
  const otherDeckNamesByKey = new Map<string, string[]>();
  const addDeckNameKey = (key: string, deckName: string) => {
    if (!key) return;
    const arr = otherDeckNamesByKey.get(key) || [];
    if (!arr.includes(deckName)) arr.push(deckName);
    otherDeckNamesByKey.set(key, arr);
  };
  for (const d of otherPhysical) {
    for (const e of d.cards || []) {
      if (e.isMaybeboard) continue;
      if (e.card.oracleId) addDeckNameKey(`o:${e.card.oracleId}`, d.name);
      addDeckNameKey(`n:${(e.card.name || '').toLowerCase()}`, d.name);
    }
  }

  // Mutable remaining free-copy pool per exact printing ID + oracle/name indices
  const remainingById = new Map<string, number>();
  const printingsByOracle = new Map<string, CollectionEntry[]>();
  const printingsByName = new Map<string, CollectionEntry[]>();
  for (const entry of Object.values(collection)) {
    const free = looseByCardId.get(entry.card.id) || 0;
    if (free <= 0) continue;
    remainingById.set(entry.card.id, free);
    if (entry.card.oracleId) {
      const list = printingsByOracle.get(entry.card.oracleId) || [];
      list.push(entry);
      printingsByOracle.set(entry.card.oracleId, list);
    }
    const nk = (entry.card.name || '').toLowerCase();
    if (nk) {
      const list = printingsByName.get(nk) || [];
      list.push(entry);
      printingsByName.set(nk, list);
    }
  }

  const nextEntries: DeckCardEntry[] = [];
  const notOwnedItems: PromoteToPhysicalMissingItem[] = [];
  const inOtherDeckItems: PromoteToPhysicalConflictItem[] = [];
  let signedOutCount = 0;
  let swappedPrintingCount = 0;
  let movedToMaybeboardCount = 0;

  for (const entry of deck.cards || []) {
    if (entry.isMaybeboard) {
      nextEntries.push({ ...entry });
      continue;
    }

    let remainingNeeded = Math.max(1, entry.quantity || 1);

    // 1. Prefer exact printing match first
    const exactFree = remainingById.get(entry.card.id) || 0;
    if (exactFree > 0) {
      const take = Math.min(remainingNeeded, exactFree);
      remainingById.set(entry.card.id, exactFree - take);
      nextEntries.push({ ...entry, quantity: take, isMaybeboard: false });
      signedOutCount += take;
      remainingNeeded -= take;
    }

    // 2. Snap remaining copies to any other free owned printing of the same card
    if (remainingNeeded > 0) {
      const candidates = [
        ...(entry.card.oracleId ? printingsByOracle.get(entry.card.oracleId) || [] : []),
        ...(printingsByName.get((entry.card.name || '').toLowerCase()) || []),
      ];
      const seen = new Set<string>([entry.card.id]);
      for (const cand of candidates) {
        if (remainingNeeded <= 0) break;
        if (seen.has(cand.card.id)) continue;
        seen.add(cand.card.id);
        const avail = remainingById.get(cand.card.id) || 0;
        if (avail <= 0) continue;
        const take = Math.min(remainingNeeded, avail);
        remainingById.set(cand.card.id, avail - take);
        const foilOnly = (cand.quantity || 0) <= 0 && (cand.foilQuantity || 0) > 0;
        nextEntries.push({
          ...entry,
          card: cand.card,
          quantity: take,
          isFoil: foilOnly ? true : entry.isFoil,
          isMaybeboard: false,
        });
        signedOutCount += take;
        swappedPrintingCount += take;
        remainingNeeded -= take;
      }
    }

    // 3. Move any unowned / already-signed-out copies to Maybeboard
    if (remainingNeeded > 0) {
      movedToMaybeboardCount += remainingNeeded;
      nextEntries.push({
        ...entry,
        quantity: remainingNeeded,
        isMaybeboard: true,
      });

      const ownSummary = getOwnershipSummary(entry.card, collection);
      if (ownSummary.anyPrintingTotal > 0) {
        const deckNames = [
          ...(entry.card.oracleId
            ? otherDeckNamesByKey.get(`o:${entry.card.oracleId}`) || []
            : []),
          ...(otherDeckNamesByKey.get(`n:${(entry.card.name || '').toLowerCase()}`) || []),
        ];
        const uniqueDeckNames = [...new Set(deckNames)];
        inOtherDeckItems.push({
          card: entry.card,
          quantity: remainingNeeded,
          otherDecks: uniqueDeckNames,
          isCommander: entry.isCommander,
        });
      } else {
        notOwnedItems.push({
          card: entry.card,
          quantity: remainingNeeded,
          isCommander: entry.isCommander,
        });
      }
    }
  }

  return {
    nextCards: mergeDeckCardEntries(nextEntries),
    signedOutCount,
    swappedPrintingCount,
    movedToMaybeboardCount,
    notOwnedItems,
    inOtherDeckItems,
  };
}

/**
 * Checks a Physical Deck's Maybeboard against currently free (un-signed-out) owned copies
 * and produces an updated card list that moves all newly-available copies into the Mainboard.
 * Pass `onlyEntry` to move just a single Maybeboard entry, or omit it to pull all ready cards.
 */
export function planPullOwnedFromMaybeboard(
  deck: CommanderDeck,
  collection: Record<string, CollectionEntry>,
  allDecks: CommanderDeck[],
  onlyEntry?: DeckCardEntry | null
): {
  nextCards: DeckCardEntry[];
  movedCount: number;
  movedNames: string[];
  stillWaitingCount: number;
} {
  // Include ALL physical decks (including this deck's own active mainboard!) when computing free copies
  const { looseByCardId } = computeLooseCollectionItems(collection, allDecks, false);
  const remainingById = new Map<string, number>();
  const printingsByOracle = new Map<string, CollectionEntry[]>();
  const printingsByName = new Map<string, CollectionEntry[]>();

  for (const entry of Object.values(collection)) {
    const free = looseByCardId.get(entry.card.id) || 0;
    if (free <= 0) continue;
    remainingById.set(entry.card.id, free);
    if (entry.card.oracleId) {
      const list = printingsByOracle.get(entry.card.oracleId) || [];
      list.push(entry);
      printingsByOracle.set(entry.card.oracleId, list);
    }
    const nk = (entry.card.name || '').toLowerCase();
    if (nk) {
      const list = printingsByName.get(nk) || [];
      list.push(entry);
      printingsByName.set(nk, list);
    }
  }

  const activeNames = new Set<string>(
    (deck.cards || [])
      .filter((e) => !e.isMaybeboard)
      .map((e) => (e.card.name || '').toLowerCase())
  );

  const nextEntries: DeckCardEntry[] = [];
  const movedNames: string[] = [];
  let movedCount = 0;
  let stillWaitingCount = 0;

  for (const entry of deck.cards || []) {
    if (!entry.isMaybeboard) {
      nextEntries.push({ ...entry });
      continue;
    }

    const isTarget =
      !onlyEntry ||
      (entry.card.id === onlyEntry.card.id && Boolean(entry.isMaybeboard) === Boolean(onlyEntry.isMaybeboard));
    if (!isTarget) {
      nextEntries.push({ ...entry });
      stillWaitingCount += entry.quantity || 1;
      continue;
    }

    const isMulti = allowsMultipleCopies(entry.card);
    const nameLow = (entry.card.name || '').toLowerCase();
    if (!isMulti && activeNames.has(nameLow)) {
      // Singleton already present in mainboard — leave in maybeboard
      nextEntries.push({ ...entry });
      stillWaitingCount += entry.quantity || 1;
      continue;
    }

    let remainingNeeded = Math.max(1, entry.quantity || 1);
    let movedHere = 0;

    // 1. Exact printing first
    const exactFree = remainingById.get(entry.card.id) || 0;
    if (exactFree > 0) {
      const take = Math.min(remainingNeeded, exactFree);
      remainingById.set(entry.card.id, exactFree - take);
      nextEntries.push({ ...entry, quantity: take, isMaybeboard: false });
      movedHere += take;
      remainingNeeded -= take;
    }

    // 2. Alternate owned printings
    if (remainingNeeded > 0) {
      const candidates = [
        ...(entry.card.oracleId ? printingsByOracle.get(entry.card.oracleId) || [] : []),
        ...(printingsByName.get(nameLow) || []),
      ];
      const seen = new Set<string>([entry.card.id]);
      for (const cand of candidates) {
        if (remainingNeeded <= 0) break;
        if (seen.has(cand.card.id)) continue;
        seen.add(cand.card.id);
        const avail = remainingById.get(cand.card.id) || 0;
        if (avail <= 0) continue;
        const take = Math.min(remainingNeeded, avail);
        remainingById.set(cand.card.id, avail - take);
        const foilOnly = (cand.quantity || 0) <= 0 && (cand.foilQuantity || 0) > 0;
        nextEntries.push({
          ...entry,
          card: cand.card,
          quantity: take,
          isFoil: foilOnly ? true : entry.isFoil,
          isMaybeboard: false,
        });
        movedHere += take;
        remainingNeeded -= take;
      }
    }

    if (movedHere > 0) {
      movedCount += movedHere;
      if (!movedNames.includes(entry.card.name)) movedNames.push(entry.card.name);
      if (!isMulti) activeNames.add(nameLow);
    }

    if (remainingNeeded > 0) {
      nextEntries.push({ ...entry, quantity: remainingNeeded, isMaybeboard: true });
      stillWaitingCount += remainingNeeded;
    }
  }

  return {
    nextCards: mergeDeckCardEntries(nextEntries),
    movedCount,
    movedNames,
    stillWaitingCount,
  };
}

export function getCardSpecialTag(card: CardData): string | null {
  const effects = card.frameEffects || [];
  const promos = card.promoTypes || [];
  if (card.borderColor === 'borderless') return 'Borderless';
  if (effects.includes('showcase')) return 'Showcase';
  if (effects.includes('extendedart')) return 'Extended Art';
  if (effects.includes('shatteredglass')) return 'Shattered Glass';
  if (effects.includes('etched')) return 'Etched Foil';
  if (effects.includes('inverted')) return 'Retro / Inverted';
  if (promos.includes('serialized')) return 'Serialized';
  if (promos.includes('textured')) return 'Textured Foil';
  if (promos.includes('surgefoil')) return 'Surge Foil';
  if (promos.includes('stepandcompleat')) return 'Compleat Foil';
  if (promos.includes('prerelease')) return 'Prerelease';
  if (promos.includes('buyabox')) return 'Buy-a-Box';
  if (card.fullArt) return 'Full Art';
  return null;
}

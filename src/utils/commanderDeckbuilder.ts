import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../types';
import {
  computeLooseCollectionItems,
  estimateCardSalt,
  getDeckKind,
  getPrimaryCardType,
  isBasicLand,
  isCardWithinColorIdentity,
  isGameChangerCard,
} from './mtg';
import {
  analyzeCommanderProfile,
  classifyBuilderCardRoles,
  COMMANDER_STAPLES,
  HIGH_POWER_CATALYSTS,
  matchesThemeOnCard,
  normalizeCardNameKey,
  SYNERGY_THEMES,
  type CardRole,
  type SynergyThemeDef,
} from './synergyBuilder';

export interface KeywordMechanicDef {
  id: string;
  label: string;
  /** Matches commander oracle/type text to detect whether commander cares about this mechanic */
  commanderRe: RegExp;
  /** Matches cards in the 99 that synergize with / carry this mechanic */
  cardRe: RegExp;
  weight?: number;
}

/**
 * Comprehensive Commander keyword, mechanic, token, zone, and trigger matchers.
 * Used to scan a commander's full text and automatically surface every matching
 * card in the user's Collection filtered strictly by color identity.
 */
export const COMMANDER_KEYWORD_MECHANICS: KeywordMechanicDef[] = [
  // Combat & Evergreen Keywords
  { id: 'kw_flying', label: 'Flying', commanderRe: /\bflying\b/i, cardRe: /\bflying\b/i, weight: 14 },
  { id: 'kw_deathtouch', label: 'Deathtouch', commanderRe: /\bdeathtouch\b/i, cardRe: /\bdeathtouch\b/i, weight: 18 },
  { id: 'kw_lifelink', label: 'Lifelink', commanderRe: /\blifelink\b/i, cardRe: /\blifelink\b|whenever you gain life/i, weight: 16 },
  { id: 'kw_trample', label: 'Trample', commanderRe: /\btrample\b/i, cardRe: /\btrample\b/i, weight: 14 },
  { id: 'kw_menace', label: 'Menace', commanderRe: /\bmenace\b/i, cardRe: /\bmenace\b/i, weight: 16 },
  { id: 'kw_haste', label: 'Haste', commanderRe: /\bhaste\b/i, cardRe: /\bhaste\b/i, weight: 12 },
  { id: 'kw_vigilance', label: 'Vigilance', commanderRe: /\bvigilance\b/i, cardRe: /\bvigilance\b/i, weight: 14 },
  { id: 'kw_first_strike', label: 'First / Double Strike', commanderRe: /\b(?:first|double) strike\b/i, cardRe: /\b(?:first|double) strike\b/i, weight: 16 },
  { id: 'kw_reach', label: 'Reach', commanderRe: /\breach\b/i, cardRe: /\breach\b/i, weight: 14 },
  { id: 'kw_defender', label: 'Defender / Toughness', commanderRe: /\bdefender\b|assigns combat damage equal to its toughness/i, cardRe: /\bdefender\b|toughness rather than its power|gets \+0\/\+[2-9]/i, weight: 26 },
  { id: 'kw_flash', label: 'Flash', commanderRe: /\bflash\b|during each opponent's turn|as though it had flash/i, cardRe: /\bflash\b|during an opponent's turn/i, weight: 20 },
  { id: 'kw_hexproof', label: 'Hexproof / Ward', commanderRe: /\b(?:hexproof|ward)\b/i, cardRe: /\b(?:hexproof|ward|shroud)\b/i, weight: 14 },
  { id: 'kw_indestructible', label: 'Indestructible', commanderRe: /\bindestructible\b/i, cardRe: /\bindestructible\b/i, weight: 15 },

  // Counter & Resource Mechanics
  { id: 'kw_p1p1', label: '+1/+1 Counters', commanderRe: /\+1\/\+1 counter/i, cardRe: /\+1\/\+1 counter|proliferate/i, weight: 24 },
  { id: 'kw_m1m1', label: '-1/-1 Counters', commanderRe: /-1\/-1 counter|\bwither\b|\binfect\b/i, cardRe: /-1\/-1 counter|\bwither\b|\binfect\b|proliferate/i, weight: 26 },
  { id: 'kw_proliferate', label: 'Proliferate', commanderRe: /\bproliferate\b/i, cardRe: /\bproliferate\b|counter on/i, weight: 24 },
  { id: 'kw_poison', label: 'Poison / Toxic', commanderRe: /\b(?:poison|toxic|infect|corrupted)\b/i, cardRe: /\b(?:poison|toxic|infect|corrupted|proliferate)\b/i, weight: 28 },
  { id: 'kw_energy', label: 'Energy', commanderRe: /\{e\}|energy counter/i, cardRe: /\{e\}|energy counter|proliferate/i, weight: 28 },
  { id: 'kw_charge', label: 'Charge / Oil / Stun Counters', commanderRe: /\b(?:charge|oil|stun|lore|experience|rad|time|shield|finality) counter/i, cardRe: /\b(?:charge|oil|stun|lore|experience|rad|time|shield|finality) counter|proliferate/i, weight: 22 },

  // Artifact / Token Subtypes
  { id: 'kw_treasure', label: 'Treasures', commanderRe: /\btreasure\b/i, cardRe: /\btreasure\b/i, weight: 24 },
  { id: 'kw_clue', label: 'Clues / Investigate', commanderRe: /\b(?:clue|investigate)\b/i, cardRe: /\b(?:clue|investigate)\b/i, weight: 24 },
  { id: 'kw_food', label: 'Food', commanderRe: /\bfood\b/i, cardRe: /\bfood\b/i, weight: 24 },
  { id: 'kw_blood', label: 'Blood', commanderRe: /\bblood token/i, cardRe: /\bblood token/i, weight: 24 },
  { id: 'kw_map', label: 'Maps / Explore', commanderRe: /\b(?:map token|explore)\b/i, cardRe: /\b(?:map token|explore)\b/i, weight: 22 },
  { id: 'kw_powerstone', label: 'Powerstones', commanderRe: /\bpowerstone\b/i, cardRe: /\bpowerstone\b/i, weight: 22 },

  // Card Types & Subtypes
  { id: 'kw_vehicle', label: 'Vehicles / Crew', commanderRe: /\b(?:vehicle|crew|saddle|mount|spacecraft|station)\b/i, cardRe: /\b(?:vehicle|crew|saddle|mount|spacecraft|station|pilot)\b/i, weight: 26 },
  { id: 'kw_equipment', label: 'Equipment', commanderRe: /\bequipment\b|\bequip\b/i, cardRe: /\bequipment\b|\bequip\b/i, weight: 24 },
  { id: 'kw_aura', label: 'Auras', commanderRe: /\baura\b|enchanted creature/i, cardRe: /\baura\b|enchanted creature|constellation/i, weight: 24 },
  { id: 'kw_saga', label: 'Sagas', commanderRe: /\bsaga\b/i, cardRe: /\bsaga\b|lore counter|proliferate|read ahead/i, weight: 26 },
  { id: 'kw_planeswalker', label: 'Planeswalkers', commanderRe: /\bplaneswalker\b|\bloyalty\b/i, cardRe: /\bplaneswalker\b|\bloyalty\b|proliferate/i, weight: 24 },
  { id: 'kw_shrine_gate', label: 'Shrines / Gates / Deserts', commanderRe: /\b(?:shrine|gate|desert|cave|snow)\b/i, cardRe: /\b(?:shrine|gate|desert|cave|snow)\b/i, weight: 24 },
  { id: 'kw_historic', label: 'Historic / Legendary', commanderRe: /\b(?:historic|legendary)\b (?:spell|card|permanent|creature)/i, cardRe: /\b(?:historic|legendary)\b/i, weight: 20 },

  // Spell & Cast Mechanics
  { id: 'kw_cascade', label: 'Cascade / Discover', commanderRe: /\b(?:cascade|discover)\b/i, cardRe: /\b(?:cascade|discover|from exile)\b/i, weight: 24 },
  { id: 'kw_storm', label: 'Storm / Spell Copy', commanderRe: /\b(?:storm|magecraft)\b|copy target (?:instant|sorcery)/i, cardRe: /\b(?:storm|magecraft|prowess)\b|copy (?:target|that) (?:instant|sorcery|spell)/i, weight: 24 },
  { id: 'kw_prowess', label: 'Prowess / Noncreature', commanderRe: /\bprowess\b|whenever you cast a noncreature/i, cardRe: /\bprowess\b|noncreature spell|instant or sorcery/i, weight: 20 },
  { id: 'kw_convoke', label: 'Convoke / Improvise', commanderRe: /\b(?:convoke|improvise|affinity)\b/i, cardRe: /\b(?:convoke|improvise|affinity)\b/i, weight: 20 },
  { id: 'kw_exile_cast', label: 'Cast From Exile', commanderRe: /from exile|foretell|plot|suspend|adventure|impulse/i, cardRe: /from exile|foretell|plot|suspend|adventure|exile the top .* you may (?:play|cast)/i, weight: 24 },
  { id: 'kw_face_down', label: 'Morph / Manifest / Disguise', commanderRe: /\b(?:morph|manifest|cloak|disguise|face-down)\b/i, cardRe: /\b(?:morph|manifest|cloak|disguise|face-down)\b/i, weight: 26 },
  { id: 'kw_mutate', label: 'Mutate', commanderRe: /\bmutate\b/i, cardRe: /\bmutate\b/i, weight: 26 },

  // Graveyard / Library Manipulation
  { id: 'kw_mill', label: 'Mill', commanderRe: /\bmill\b/i, cardRe: /\bmill\b|from your graveyard/i, weight: 22 },
  { id: 'kw_surveil', label: 'Surveil', commanderRe: /\bsurveil\b/i, cardRe: /\bsurveil\b|from your graveyard/i, weight: 20 },
  { id: 'kw_scry', label: 'Scry / Top-Deck', commanderRe: /\bscry\b|top card of your library/i, cardRe: /\bscry\b|top card of your library|look at the top/i, weight: 20 },
  { id: 'kw_cycling', label: 'Cycling / Discard', commanderRe: /\b(?:cycling|madness|connive)\b|whenever you discard/i, cardRe: /\b(?:cycling|madness|connive)\b|discard/i, weight: 22 },
  { id: 'kw_flashback', label: 'Flashback / Graveyard Cast', commanderRe: /\b(?:flashback|unearth|escape|delve|dredge|encore|disturb)\b/i, cardRe: /\b(?:flashback|unearth|escape|delve|dredge|encore|disturb)\b|from your graveyard/i, weight: 22 },

  // Multiplayer / Table Mechanics
  { id: 'kw_goad', label: 'Goad', commanderRe: /\bgoad\b/i, cardRe: /\bgoad\b/i, weight: 24 },
  { id: 'kw_monarch', label: 'Monarch', commanderRe: /\bmonarch\b/i, cardRe: /\bmonarch\b/i, weight: 22 },
  { id: 'kw_dungeon', label: 'Dungeon / Initiative', commanderRe: /\b(?:dungeon|initiative|venture)\b/i, cardRe: /\b(?:dungeon|initiative|venture)\b/i, weight: 26 },
  { id: 'kw_crime', label: 'Commit a Crime / Outlaws', commanderRe: /\b(?:commit a crime|outlaw)\b/i, cardRe: /\b(?:commit a crime|outlaw|assassin|mercenary|pirate|rogue|warlock)\b/i, weight: 24 },
  { id: 'kw_ring', label: 'The Ring Tempts You', commanderRe: /ring tempts/i, cardRe: /ring tempts|ring-bearer/i, weight: 24 },
  { id: 'kw_blink', label: 'Blink / ETB Triggers', commanderRe: /exile [^.\n]* return [^.\n]* to the battlefield|enters,?\s|enters the battlefield/i, cardRe: /exile [^.\n]* return [^.\n]* to the battlefield|triggers an additional time|whenever another creature you control enters/i, weight: 18 },
  { id: 'kw_sacrifice', label: 'Sacrifice / Death Triggers', commanderRe: /\bsacrifice\b|whenever [^.\n]* dies/i, cardRe: /\bsacrifice\b|whenever [^.\n]* dies/i, weight: 20 },
  { id: 'kw_draw2', label: 'Draw 2nd Card / Extra Draw', commanderRe: /draw your second card|whenever you draw/i, cardRe: /draw (?:two|three|a) cards?|cycling|whenever you draw/i, weight: 22 },
  { id: 'kw_lifegain', label: 'Gain Life', commanderRe: /whenever you gain life|you gain .* life/i, cardRe: /whenever you gain life|you gain .* life|\blifelink\b/i, weight: 20 },
  { id: 'kw_untap', label: 'Tap / Untap', commanderRe: /\buntap\b|becomes tapped/i, cardRe: /\buntap\b|becomes tapped/i, weight: 18 },
  { id: 'kw_combat_dmg', label: 'Combat Damage Triggers', commanderRe: /deals combat damage to a player/i, cardRe: /deals combat damage to a player|can't be blocked|\bdouble strike\b|\bflying\b/i, weight: 18 },
  { id: 'kw_activated', label: 'Activated Abilities', commanderRe: /activated abilities/i, cardRe: /activated abilities|\{[0-9wubrgct]+\}:/i, weight: 18 },
];

export interface CommanderSignalTag {
  id: string;
  label: string;
  kind: 'theme' | 'tribe' | 'keyword';
}

export interface CommanderSignalProfile {
  commander: CardData;
  colorIdentity: string[];
  themes: SynergyThemeDef[];
  explicitTribes: string[];
  ownTribes: string[];
  keywords: KeywordMechanicDef[];
  tags: CommanderSignalTag[];
}

export function extractCommanderSignals(commander: CardData): CommanderSignalProfile {
  const base = analyzeCommanderProfile(commander);
  const oracle = (commander.oracleText || '').toLowerCase();
  const typeLow = (commander.typeLine || '').toLowerCase();
  const combined = `${typeLow}\n${oracle}`;

  // Capture ALL matching themes (not truncated to 2) so deckbuilder surfaces every synergy angle
  const allThemes = SYNERGY_THEMES.filter((t) => t.commanderRe.test(oracle))
    .map((t) => ({
      theme: t,
      strength: t.payoffRe && t.payoffRe.test(oracle) ? 2 : 1,
    }))
    .sort((a, b) => b.strength - a.strength)
    .map((x) => x.theme);

  const matchedKeywords = COMMANDER_KEYWORD_MECHANICS.filter((kw) => kw.commanderRe.test(combined));

  const tags: CommanderSignalTag[] = [];
  const seenLabels = new Set<string>();

  for (const t of allThemes) {
    const key = t.label.toLowerCase();
    if (!seenLabels.has(key)) {
      seenLabels.add(key);
      tags.push({ id: `theme:${t.id}`, label: t.label, kind: 'theme' });
    }
  }
  for (const tr of base.explicitTribes) {
    const label = `${tr[0].toUpperCase()}${tr.slice(1)} Tribal`;
    const key = label.toLowerCase();
    if (!seenLabels.has(key)) {
      seenLabels.add(key);
      tags.push({ id: `tribe:${tr}`, label, kind: 'tribe' });
    }
  }
  for (const kw of matchedKeywords) {
    const key = kw.label.toLowerCase();
    if (!seenLabels.has(key)) {
      seenLabels.add(key);
      tags.push({ id: `kw:${kw.id}`, label: kw.label, kind: 'keyword' });
    }
  }

  return {
    commander,
    colorIdentity: base.colorIdentity,
    themes: allThemes,
    explicitTribes: base.explicitTribes,
    ownTribes: base.ownTribes,
    keywords: matchedKeywords,
    tags,
  };
}

export interface ScannedCollectionMatch {
  card: CardData;
  ownedQty: number;
  looseQty: number;
  usedInPhysicalDecks: string[];
  roles: CardRole[];
  matchedTagIds: string[];
  matchedLabels: string[];
  synergyScore: number;
  overallScore: number;
  tier: 'core' | 'strong' | 'staple' | 'legal';
  isBasic: boolean;
  isStaple: boolean;
  isGameChanger: boolean;
  salt: number;
}

export interface CollectionCommanderScan {
  signals: CommanderSignalProfile;
  matches: ScannedCollectionMatch[];
  basicLands: ScannedCollectionMatch[];
  stats: {
    totalLegalUnique: number;
    looseLegalUnique: number;
    synergyMatchCount: number;
    roleCounts: Record<CardRole, number>;
  };
}

function buildPhysicalDeckUsageMap(decks: CommanderDeck[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const deck of decks) {
    if (getDeckKind(deck) !== 'collection') continue;
    for (const entry of deck.cards) {
      if (entry.isMaybeboard || !entry.card) continue;
      const key = entry.card.oracleId || normalizeCardNameKey(entry.card.name);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(deck.name);
    }
  }
  return map;
}

/**
 * Scan the user's entire Collection for a chosen Commander:
 * - Strictly filters to the Commander's Color Identity and Commander legality
 * - Scores every owned card against ALL commander themes, tribes, and keywords
 * - Tracks loose copies vs copies currently sitting in Physical Decks
 */
export function scanCollectionForCommander(
  commander: CardData,
  collection: Record<string, CollectionEntry>,
  decks: CommanderDeck[],
  cardMeta?: Record<string, ArchidektCardMeta>
): CollectionCommanderScan {
  const signals = extractCommanderSignals(commander);
  const { looseByCardId } = computeLooseCollectionItems(collection, decks, false);
  const deckUsageMap = buildPhysicalDeckUsageMap(decks);
  const cmdNameLow = normalizeCardNameKey(commander.name);

  // Deduplicate by oracleId/name (keeping best display printing while summing total & loose copies)
  const dedup = new Map<
    string,
    {
      card: CardData;
      ownedQty: number;
      looseQty: number;
      isBasic: boolean;
    }
  >();

  for (const entry of Object.values(collection)) {
    const owned = (entry.quantity || 0) + (entry.foilQuantity || 0);
    if (owned <= 0 || !entry.card?.id) continue;
    const c = entry.card;
    if (c.commanderLegal !== 'legal') continue;
    if (!isCardWithinColorIdentity(c, signals.colorIdentity)) continue;
    if (c.id === commander.id || normalizeCardNameKey(c.name) === cmdNameLow) continue;

    const loose = looseByCardId.get(c.id) || 0;
    const isBasic = isBasicLand(c);
    const key = isBasic ? `basic:${c.name.toLowerCase()}` : c.oracleId || normalizeCardNameKey(c.name);
    const prev = dedup.get(key);
    if (!prev) {
      dedup.set(key, { card: c, ownedQty: owned, looseQty: loose, isBasic });
    } else {
      prev.ownedQty += owned;
      prev.looseQty += loose;
      const prevPref = (prev.card.fullArt ? 2 : 0) + (prev.card.priceUsd || 0) * 0.01;
      const nextPref = (c.fullArt ? 2 : 0) + (c.priceUsd || 0) * 0.01;
      if (nextPref > prevPref) {
        prev.card = c;
      }
    }
  }

  const matches: ScannedCollectionMatch[] = [];
  const basicLands: ScannedCollectionMatch[] = [];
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

  for (const item of dedup.values()) {
    const c = item.card;
    const oracleLow = (c.oracleText || '').toLowerCase();
    const typeLow = (c.typeLine || '').toLowerCase();
    const combined = `${typeLow}\n${oracleLow}`;
    const nameKey = normalizeCardNameKey(c.name);
    const rolesSet = classifyBuilderCardRoles(c);
    const roles = [...rolesSet];
    const isStaple = COMMANDER_STAPLES.has(nameKey) || HIGH_POWER_CATALYSTS.has(nameKey);
    const isGC = isGameChangerCard(c, cardMeta);
    const salt = estimateCardSalt(c, cardMeta);
    const usageKey = c.oracleId || nameKey;
    const usedInPhysicalDecks = [...(deckUsageMap.get(usageKey) || [])];

    const matchedTagIds: string[] = [];
    const matchedLabels: string[] = [];
    const seenMatched = new Set<string>();
    const addMatch = (tagId: string, label: string) => {
      if (seenMatched.has(label.toLowerCase())) return;
      seenMatched.add(label.toLowerCase());
      matchedTagIds.push(tagId);
      matchedLabels.push(label);
    };

    let synergyScore = 0;

    // 1. Themes
    for (const theme of signals.themes) {
      const m = matchesThemeOnCard(theme, oracleLow);
      if (m.matched) {
        synergyScore += m.isPayoff ? 30 : 18;
        addMatch(`theme:${theme.id}`, theme.label);
      }
    }

    // 2. Tribes
    const isChangeling = oracleLow.includes('changeling');
    for (const tribe of signals.explicitTribes) {
      const tribeRe = new RegExp(`\\b${tribe}s?\\b`, 'i');
      if (isChangeling || typeLow.includes(tribe) || tribeRe.test(oracleLow)) {
        const isPayoff = tribeRe.test(oracleLow);
        synergyScore += isPayoff ? 32 : 22;
        addMatch(`tribe:${tribe}`, `${tribe[0].toUpperCase()}${tribe.slice(1)} Tribal`);
      }
    }
    if (signals.explicitTribes.length === 0 && signals.ownTribes.length > 0) {
      for (const tribe of signals.ownTribes) {
        if (new RegExp(`(?:other )?${tribe}s? (?:creatures )?you control`, 'i').test(oracleLow)) {
          synergyScore += 20;
          addMatch(`tribe:${tribe}`, `${tribe[0].toUpperCase()}${tribe.slice(1)} Lord`);
        }
      }
    }

    // 3. Keywords / Mechanics
    for (const kw of signals.keywords) {
      if (kw.cardRe.test(combined)) {
        synergyScore += kw.weight || 16;
        addMatch(`kw:${kw.id}`, kw.label);
      }
    }

    // Overall score blends commander synergy, staple quality, role value, and mana efficiency
    let overallScore = 15 + Math.min(72, synergyScore);
    if (isStaple) overallScore += 18;
    if (HIGH_POWER_CATALYSTS.has(nameKey)) overallScore += 10;
    if (isGC) overallScore += 8;
    if (rolesSet.has('ramp') || rolesSet.has('draw')) overallScore += 9;
    if (rolesSet.has('removal') || rolesSet.has('wipe') || rolesSet.has('protection')) overallScore += 7;
    if (!rolesSet.has('land')) {
      const mv = c.cmc || 0;
      if (mv <= 2) overallScore += 6;
      else if (mv <= 3) overallScore += 3;
      else if (mv >= 7 && synergyScore < 20) overallScore -= 5;
    } else if (!item.isBasic) {
      const entersTapped = /(?:enters|enters the battlefield) tapped/i.test(oracleLow) && !/unless|pay 2 life|if you control|two or more/i.test(oracleLow);
      if (!entersTapped) overallScore += 10;
      if (signals.colorIdentity.length >= 2 && /add one mana of any color|add \{[wubrg]\} or \{[wubrg]\}/i.test(oracleLow)) {
        overallScore += 10;
      }
    }

    const tier: ScannedCollectionMatch['tier'] =
      synergyScore >= 34
        ? 'core'
        : synergyScore >= 16
          ? 'strong'
          : isStaple || rolesSet.has('ramp') || rolesSet.has('draw') || rolesSet.has('removal') || rolesSet.has('wipe')
            ? 'staple'
            : 'legal';

    const result: ScannedCollectionMatch = {
      card: c,
      ownedQty: item.ownedQty,
      looseQty: item.looseQty,
      usedInPhysicalDecks,
      roles,
      matchedTagIds,
      matchedLabels,
      synergyScore,
      overallScore: Math.min(99, Math.round(overallScore)),
      tier,
      isBasic: item.isBasic,
      isStaple,
      isGameChanger: isGC,
      salt,
    };

    if (item.isBasic) {
      basicLands.push(result);
    } else {
      matches.push(result);
      for (const r of roles) roleCounts[r]++;
    }
  }

  matches.sort(
    (a, b) =>
      b.synergyScore - a.synergyScore ||
      b.overallScore - a.overallScore ||
      (a.card.cmc || 0) - (b.card.cmc || 0) ||
      a.card.name.localeCompare(b.card.name)
  );

  basicLands.sort((a, b) => b.looseQty - a.looseQty || b.ownedQty - a.ownedQty);

  return {
    signals,
    matches,
    basicLands,
    stats: {
      totalLegalUnique: matches.length,
      looseLegalUnique: matches.filter((m) => m.looseQty > 0).length,
      synergyMatchCount: matches.filter((m) => m.synergyScore >= 16).length,
      roleCounts,
    },
  };
}

export interface AutoFillDeckResult {
  nextCards: DeckCardEntry[];
  addedCount: number;
  addedNonLands: number;
  addedLands: number;
  shortfallCount: number;
  notes: string[];
}

const BASIC_FALLBACK_CARDS: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', CardData> = {
  W: {
    id: 'virtual-basic-plains',
    oracleId: 'bc71ebf6-2056-41f7-be35-b2e5c34afa99',
    name: 'Plains',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Plains',
    oracleText: '({T}: Add {W}.)',
    colors: [],
    colorIdentity: ['W'],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Foundations',
    collectorNumber: '272',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/4/e/4e3a764c-0f2f-4e65-a64f-e3866c31b30b.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/4/e/4e3a764c-0f2f-4e65-a64f-e3866c31b30b.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/4/e/4e3a764c-0f2f-4e65-a64f-e3866c31b30b.jpg',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
  U: {
    id: 'virtual-basic-island',
    oracleId: 'b2c6aa39-2d2a-459c-a555-fb48ba993373',
    name: 'Island',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Island',
    oracleText: '({T}: Add {U}.)',
    colors: [],
    colorIdentity: ['U'],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Foundations',
    collectorNumber: '274',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/1/7/17e2b637-72b1-4457-aaba-66d51107be4c.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/1/7/17e2b637-72b1-4457-aaba-66d51107be4c.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/1/7/17e2b637-72b1-4457-aaba-66d51107be4c.jpg',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
  B: {
    id: 'virtual-basic-swamp',
    oracleId: '56719f6a-1a6c-4c0a-8d21-18f7d7350b68',
    name: 'Swamp',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Swamp',
    oracleText: '({T}: Add {B}.)',
    colors: [],
    colorIdentity: ['B'],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Foundations',
    collectorNumber: '276',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/3/1/319bc1f0-ee42-44e5-b08b-735613ded2ba.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/3/1/319bc1f0-ee42-44e5-b08b-735613ded2ba.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/3/1/319bc1f0-ee42-44e5-b08b-735613ded2ba.jpg',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
  R: {
    id: 'virtual-basic-mountain',
    oracleId: 'a3fb7228-e76b-4e96-a40e-20b5fed75685',
    name: 'Mountain',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Mountain',
    oracleText: '({T}: Add {R}.)',
    colors: [],
    colorIdentity: ['R'],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Foundations',
    collectorNumber: '278',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/2/7/279df7e2-2a3b-464a-a7df-e91da28e3a8c.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/2/7/279df7e2-2a3b-464a-a7df-e91da28e3a8c.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/2/7/279df7e2-2a3b-464a-a7df-e91da28e3a8c.jpg',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
  G: {
    id: 'virtual-basic-forest',
    oracleId: 'b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6',
    name: 'Forest',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colors: [],
    colorIdentity: ['G'],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Foundations',
    collectorNumber: '280',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/b/6/b69adddd-3626-45ad-9313-267f0481068d.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/b/6/b69adddd-3626-45ad-9313-267f0481068d.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/b/6/b69adddd-3626-45ad-9313-267f0481068d.jpg',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
  C: {
    id: 'virtual-basic-wastes',
    oracleId: '05d24b0c-904a-46b6-b42a-96a4d91a0dd4',
    name: 'Wastes',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land',
    oracleText: '({T}: Add {C}.)',
    colors: [],
    colorIdentity: [],
    rarity: 'common',
    setCode: 'OGW',
    setName: 'Oath of the Gatewatch',
    collectorNumber: '183',
    releasedAt: '2016-01-22',
    layout: 'normal',
    imageNormal: 'https://cards.scryfall.io/normal/front/9/c/9cc070d3-4b83-4684-9caf-063e5c473a77.jpg',
    imageLarge: 'https://cards.scryfall.io/large/front/9/c/9cc070d3-4b83-4684-9caf-063e5c473a77.jpg',
    imageSmall: 'https://cards.scryfall.io/small/front/9/c/9cc070d3-4b83-4684-9caf-063e5c473a77.jpg',
    artCrop: '',
    priceUsd: 0.25,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  },
};

function basicColorForName(name: string): 'W' | 'U' | 'B' | 'R' | 'G' | 'C' {
  const low = name.toLowerCase();
  if (low.includes('plains')) return 'W';
  if (low.includes('island')) return 'U';
  if (low.includes('swamp')) return 'B';
  if (low.includes('mountain')) return 'R';
  if (low.includes('forest')) return 'G';
  return 'C';
}

/**
 * Intelligently completes a partially built Commander deck up to 100 cards
 * using the scanned color-legal Collection pool:
 * 1. Keeps EVERY card the user already picked
 * 2. Fills missing Commander role targets (Ramp, Draw, Removal, Wipes, Protection)
 * 3. Fills remaining non-land slots with top synergy/keyword matches
 * 4. Fills Lands to target (~36) with owned non-basics + pip-balanced Basics
 */
export function autoFillCommanderDeck(
  currentCards: DeckCardEntry[],
  scan: CollectionCommanderScan,
  options?: {
    looseOnly?: boolean;
    targetLands?: number;
    allowPadBasics?: boolean;
  }
): AutoFillDeckResult {
  const looseOnly = options?.looseOnly ?? false;
  const targetLands = Math.max(30, Math.min(42, options?.targetLands ?? 36));
  const allowPadBasics = options?.allowPadBasics ?? true;
  const targetTotal = 100;

  const nextCards: DeckCardEntry[] = currentCards.map((c) => ({ ...c }));
  const usedNames = new Set<string>();
  let currentTotal = 0;
  let currentLands = 0;
  const roleHave: Record<CardRole, number> = {
    land: 0,
    ramp: 0,
    draw: 0,
    removal: 0,
    wipe: 0,
    protection: 0,
    tutor: 0,
    finisher: 0,
  };

  for (const entry of nextCards) {
    if (entry.isMaybeboard) continue;
    currentTotal += entry.quantity;
    usedNames.add(normalizeCardNameKey(entry.card.name));
    const roles = classifyBuilderCardRoles(entry.card);
    if (roles.has('land')) currentLands += entry.quantity;
    for (const r of roles) roleHave[r] += entry.quantity;
  }

  if (currentTotal >= targetTotal) {
    return {
      nextCards,
      addedCount: 0,
      addedNonLands: 0,
      addedLands: 0,
      shortfallCount: 0,
      notes: ['Deck is already at 100 cards!'],
    };
  }

  const eligiblePool = scan.matches.filter((m) => {
    if (usedNames.has(normalizeCardNameKey(m.card.name))) return false;
    if (looseOnly && m.looseQty <= 0) return false;
    return true;
  });

  const nonLandPool = eligiblePool.filter((m) => !m.roles.includes('land'));
  const nonBasicLandPool = eligiblePool
    .filter((m) => m.roles.includes('land'))
    .sort((a, b) => b.overallScore - a.overallScore);

  const slotsRemaining = targetTotal - currentTotal;
  const landsNeeded = Math.max(0, Math.min(slotsRemaining, targetLands - currentLands));
  const nonLandsNeeded = Math.max(0, slotsRemaining - landsNeeded);

  const pickedNames = new Set<string>();
  let addedNonLands = 0;
  let addedLands = 0;
  const notes: string[] = [];

  const addSingleton = (card: CardData) => {
    const key = normalizeCardNameKey(card.name);
    if (usedNames.has(key) || pickedNames.has(key)) return false;
    usedNames.add(key);
    pickedNames.add(key);
    nextCards.push({
      card,
      quantity: 1,
      category: getPrimaryCardType(card.typeLine),
      isCommander: false,
    });
    const r = classifyBuilderCardRoles(card);
    for (const role of r) roleHave[role] += 1;
    return true;
  };

  // Phase 1: Fill critical Commander role minimums first (preferring cards that also match commander synergy!)
  const roleQuotas: { role: CardRole; min: number }[] = [
    { role: 'ramp', min: 10 },
    { role: 'draw', min: 10 },
    { role: 'removal', min: 8 },
    { role: 'wipe', min: 2 },
    { role: 'protection', min: 3 },
  ];

  for (const q of roleQuotas) {
    if (addedNonLands >= nonLandsNeeded) break;
    const need = Math.max(0, q.min - roleHave[q.role]);
    if (need <= 0) continue;
    const roleCands = nonLandPool
      .filter((m) => m.roles.includes(q.role) && !usedNames.has(normalizeCardNameKey(m.card.name)))
      .sort((a, b) => b.overallScore + b.synergyScore * 0.5 - (a.overallScore + a.synergyScore * 0.5));
    let taken = 0;
    for (const cand of roleCands) {
      if (taken >= need || addedNonLands >= nonLandsNeeded) break;
      if (addSingleton(cand.card)) {
        taken++;
        addedNonLands++;
      }
    }
  }

  // Phase 2: Fill remaining non-land slots by highest synergy + overall score
  const remainingNonLandCands = nonLandPool
    .filter((m) => !usedNames.has(normalizeCardNameKey(m.card.name)))
    .sort((a, b) => b.synergyScore * 1.15 + b.overallScore - (a.synergyScore * 1.15 + a.overallScore));

  for (const cand of remainingNonLandCands) {
    if (addedNonLands >= nonLandsNeeded) break;
    if (addSingleton(cand.card)) {
      addedNonLands++;
    }
  }

  // Phase 3: Fill Lands — owned non-basic lands first (capped so we leave room for basics), then pip-balanced basics
  const currentTotalAfterSpells = currentTotal + addedNonLands;
  const totalLandsToFill = Math.max(0, Math.min(targetTotal - currentTotalAfterSpells, targetLands - currentLands));

  // Keep at least 12 basics in 1-2 color decks, 8 in 3+ color decks
  const minBasicsReserve =
    scan.signals.colorIdentity.length <= 1
      ? 22
      : scan.signals.colorIdentity.length === 2
        ? 14
        : 9;
  const maxNonBasicsToAdd = Math.max(0, totalLandsToFill - Math.min(minBasicsReserve, totalLandsToFill));

  for (const land of nonBasicLandPool) {
    if (addedLands >= maxNonBasicsToAdd) break;
    if (addSingleton(land.card)) {
      addedLands++;
    }
  }

  // Compute color pip weights across all non-lands in the deck to ratio Basics cleanly
  const pipCounts: Record<'W' | 'U' | 'B' | 'R' | 'G', number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const entry of nextCards) {
    if (entry.isMaybeboard) continue;
    const mc = entry.card.manaCost || '';
    for (const col of ['W', 'U', 'B', 'R', 'G'] as const) {
      const m = mc.match(new RegExp(`\\{[^}]*${col}[^}]*\\}`, 'g'));
      if (m) pipCounts[col] += m.length * entry.quantity;
    }
  }

  const idColors = (
    scan.signals.colorIdentity.length > 0
      ? scan.signals.colorIdentity.filter((c): c is 'W' | 'U' | 'B' | 'R' | 'G' =>
          ['W', 'U', 'B', 'R', 'G'].includes(c)
        )
      : (['C'] as const)
  ) as ('W' | 'U' | 'B' | 'R' | 'G' | 'C')[];

  const basicsStillNeeded = Math.max(0, totalLandsToFill - addedLands);
  if (basicsStillNeeded > 0) {
    // Choose owned basic printing per color if available, else fallback basic card
    const ownedBasicByColor = new Map<'W' | 'U' | 'B' | 'R' | 'G' | 'C', ScannedCollectionMatch>();
    for (const b of scan.basicLands) {
      const col = basicColorForName(b.card.name);
      if (!ownedBasicByColor.has(col)) ownedBasicByColor.set(col, b);
    }

    const totalPips = idColors.reduce((s, c) => s + (c === 'C' ? 1 : Math.max(1, pipCounts[c])), 0);
    const alloc = new Map<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>();
    let assigned = 0;

    for (const col of idColors) {
      const weight = col === 'C' ? 1 : Math.max(1, pipCounts[col]);
      const share = Math.floor((basicsStillNeeded * weight) / Math.max(1, totalPips));
      alloc.set(col, share);
      assigned += share;
    }
    let idx = 0;
    while (assigned < basicsStillNeeded) {
      const col = idColors[idx % idColors.length];
      alloc.set(col, (alloc.get(col) || 0) + 1);
      assigned++;
      idx++;
    }

    let paddedBasics = 0;
    for (const [col, qty] of alloc.entries()) {
      if (qty <= 0) continue;
      const ownedMatch = ownedBasicByColor.get(col);
      const maxAvail = ownedMatch ? (looseOnly ? ownedMatch.looseQty : ownedMatch.ownedQty) : 0;
      const actualQty = allowPadBasics ? qty : Math.min(qty, maxAvail);
      if (actualQty <= 0) continue;
      if (actualQty > maxAvail) paddedBasics += actualQty - maxAvail;

      const card = ownedMatch ? ownedMatch.card : BASIC_FALLBACK_CARDS[col];
      const existingIdx = nextCards.findIndex(
        (e) => !e.isMaybeboard && e.card.name.toLowerCase() === card.name.toLowerCase()
      );
      if (existingIdx !== -1) {
        nextCards[existingIdx] = {
          ...nextCards[existingIdx],
          quantity: nextCards[existingIdx].quantity + actualQty,
        };
      } else {
        nextCards.push({
          card,
          quantity: actualQty,
          category: 'Lands',
          isCommander: false,
        });
      }
      addedLands += actualQty;
    }

    if (paddedBasics > 0) {
      notes.push(`Added ${paddedBasics} extra basic land(s) beyond current stock to complete the mana base.`);
    }
  }

  const finalTotal = nextCards
    .filter((c) => !c.isMaybeboard)
    .reduce((s, c) => s + c.quantity, 0);
  const shortfallCount = Math.max(0, targetTotal - finalTotal);
  if (shortfallCount > 0) {
    notes.push(
      `Your ${looseOnly ? 'loose ' : ''}collection had ${shortfallCount} fewer color-legal cards than needed to hit 100 — switch to "Search Scryfall" to finish the remaining ${shortfallCount} slot(s).`
    );
  }

  return {
    nextCards,
    addedCount: addedNonLands + addedLands,
    addedNonLands,
    addedLands,
    shortfallCount,
    notes,
  };
}

import type {
  ArchidektCardMeta,
  CardData,
  CardLiveStats,
  CollectionEntry,
  CommanderDeck,
  DeckKind,
} from '../types';
import {
  canBeCommander,
  estimateCardSalt,
  getDeckKind,
  getEntryTotalPaid,
  getOwnershipSummary,
  getPrimaryCardType,
  isBasicLand,
  isCardWithinColorIdentity,
  isExtraTurnCard,
  isFastManaGameChanger,
  isGameChangerCard,
  isMassLandDenial,
  isProxyCard,
} from './mtg';
import {
  analyzeCommanderProfile,
  classifyBuilderCardRoles,
  COMMANDER_STAPLES,
  HIGH_POWER_CATALYSTS,
  matchesThemeOnCard,
  SYNERGY_THEMES,
} from './synergyBuilder';

export interface CardDeckUsage {
  deckId: string;
  deckName: string;
  deckKind: DeckKind;
  quantity: number;
  isCommander: boolean;
  isMaybeboard: boolean;
  samePrinting: boolean;
}

export interface CardManaPipBreakdown {
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number;
  generic: number;
  xCount: number;
  coloredPips: number;
  totalPips: number;
}

export interface ComputedCardStats {
  // Ratings
  salt: number;
  saltSource: 'EDHREC / Archidekt' | 'Estimated';
  saltRating: 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty';
  powerScore: number;
  powerTier: 'cEDH / Staple' | 'High Power' | 'Strong' | 'Solid Playable' | 'Casual / Niche';
  edhrecRank: number | null;
  edhrecTier: string | null;

  // Commander Bracket & Rule Flags
  isGameChanger: boolean;
  isFastManaGameChanger: boolean;
  isExtraTurn: boolean;
  isMassLandDenial: boolean;
  isTutor: boolean;
  isFastManaOrFree: boolean;
  isStaple: boolean;
  twoCardComboCount: number;
  canBeCommander: boolean;
  minBracket: 1 | 2 | 3 | 4 | 5;
  minBracketLabel: string;

  // Roles & Themes
  roles: { id: string; label: string; tone: 'gold' | 'blue' | 'green' | 'red' | 'purple' | 'neutral' }[];
  synergyThemes: { id: string; label: string; isPayoff: boolean }[];
  subtypes: string[];
  activeDeckSynergy: {
    commanderName: string;
    fitsColorIdentity: boolean;
    matchedThemes: string[];
    synergyLabel: string;
  } | null;

  // Mana & Combat Stats
  primaryType: string;
  cmc: number;
  colors: string[];
  colorIdentity: string[];
  pips: CardManaPipBreakdown;
  producedMana: string[];
  powerNum: number | null;
  toughnessNum: number | null;
  totalPT: number | null;
  statsPerMana: number | null;
  loyalty: string | null;
  defense: string | null;

  // Collection & Deck Footprint
  exactOwned: number;
  anyPrintingOwned: number;
  ownedPrintingsCount: number;
  allPrintingsMarketValue: number;
  allPrintingsTotalPaid: number | null;
  allPrintingsProfit: number | null;
  usedInDecks: CardDeckUsage[];
  physicalDeckCopiesUsed: number;
  unassignedOwnedCopies: number;
}

function parseManaPips(manaCost: string): CardManaPipBreakdown {
  const out: CardManaPipBreakdown = {
    W: 0,
    U: 0,
    B: 0,
    R: 0,
    G: 0,
    C: 0,
    generic: 0,
    xCount: 0,
    coloredPips: 0,
    totalPips: 0,
  };
  const symbols = (manaCost || '').match(/\{[^}]+\}/g) || [];
  for (const sym of symbols) {
    const inner = sym.replace(/[{}]/g, '').toUpperCase();
    if (/^\d+$/.test(inner)) {
      out.generic += Number(inner);
      continue;
    }
    if (inner === 'X' || inner === 'Y' || inner === 'Z') {
      out.xCount += 1;
      continue;
    }
    const parts = inner.split('/');
    let countedColor = false;
    for (const p of parts) {
      if (p === 'W' || p === 'U' || p === 'B' || p === 'R' || p === 'G') {
        out[p] += 1;
        countedColor = true;
      } else if (p === 'C') {
        out.C += 1;
      }
    }
    if (countedColor) out.coloredPips += 1;
    out.totalPips += 1;
  }
  return out;
}

function inferProducedMana(card: CardData, liveProduced?: string[]): string[] {
  if (liveProduced && liveProduced.length > 0) {
    const order = ['W', 'U', 'B', 'R', 'G', 'C'];
    return order.filter((c) => liveProduced.includes(c));
  }
  const typeLow = (card.typeLine || '').toLowerCase();
  const textLow = (card.oracleText || '').toLowerCase();
  const found = new Set<string>();

  if (typeLow.includes('plains')) found.add('W');
  if (typeLow.includes('island')) found.add('U');
  if (typeLow.includes('swamp')) found.add('B');
  if (typeLow.includes('mountain')) found.add('R');
  if (typeLow.includes('forest')) found.add('G');

  if (/add (?:one|two|three|[a-z]+) mana of any|commander's color identity/.test(textLow)) {
    for (const c of ['W', 'U', 'B', 'R', 'G']) found.add(c);
  }
  const addClauses = textLow.match(/add [^\n.]+/g) || [];
  for (const clause of addClauses) {
    const syms = clause.match(/\{[wubrgc]\}/g) || [];
    for (const sym of syms) {
      found.add(sym[1].toUpperCase());
    }
  }
  return ['W', 'U', 'B', 'R', 'G', 'C'].filter((c) => found.has(c));
}

function parseSubtypes(typeLine: string): string[] {
  const faces = (typeLine || '').split(' // ');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const face of faces) {
    const dashIdx = face.indexOf('—');
    const sepIdx = dashIdx !== -1 ? dashIdx : face.indexOf(' - ');
    if (sepIdx === -1) continue;
    const raw = face.slice(sepIdx + 1).trim();
    for (const tok of raw.split(/\s+/)) {
      const clean = tok.trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

function getEdhrecTier(rank: number | null): string | null {
  if (rank === null || rank <= 0) return null;
  if (rank <= 100) return 'Top 100 Staple';
  if (rank <= 500) return 'Top 500 Format Pillar';
  if (rank <= 1500) return 'Top 1,500 Popular';
  if (rank <= 4000) return 'Top 4,000 Widely Played';
  if (rank <= 10000) return 'Solid Roleplayer';
  return 'Deep Cut / Niche';
}

export function computeCardStats(
  card: CardData,
  opts: {
    cardMeta?: Record<string, ArchidektCardMeta>;
    liveStats?: CardLiveStats | null;
    collection: Record<string, CollectionEntry>;
    decks: CommanderDeck[];
    activeDeck?: CommanderDeck | null;
  }
): ComputedCardStats {
  const { cardMeta, liveStats, collection, decks, activeDeck } = opts;

  const mergedMeta: Record<string, ArchidektCardMeta> | undefined =
    liveStats?.archidektMeta
      ? { ...(cardMeta || {}), [card.id]: liveStats.archidektMeta }
      : cardMeta;

  const liveArch = mergedMeta?.[card.id];
  const fullName = (card.name || '').trim().toLowerCase();
  const frontName = fullName.split(' // ')[0].trim();
  const oracleLow = (card.oracleText || '').toLowerCase();
  const primaryType = getPrimaryCardType(card.typeLine);
  const isLand = primaryType === 'Lands';

  // Salt
  const salt = estimateCardSalt(card, mergedMeta);
  const saltSource: 'EDHREC / Archidekt' | 'Estimated' = liveArch ? 'EDHREC / Archidekt' : 'Estimated';
  const saltRating: ComputedCardStats['saltRating'] =
    salt >= 2.2 ? 'Extra Salty' : salt >= 1.3 ? 'Salty' : salt >= 0.5 ? 'Spicy' : 'Mild';

  // Flags (honors authoritative Dec 14, 2026 WotC Game Changers & Fast Mana GC rules)
  const metaWithLiveGc: Record<string, ArchidektCardMeta> | undefined =
    liveStats?.gameChanger
      ? {
          ...(mergedMeta || {}),
          [card.id]: {
            salt: liveArch?.salt ?? 0,
            gameChanger: true,
            extraTurns: liveArch?.extraTurns ?? false,
            tutor: liveArch?.tutor ?? false,
            massLandDenial: liveArch?.massLandDenial ?? false,
            twoCardComboIds: liveArch?.twoCardComboIds ?? [],
          },
        }
      : mergedMeta;
  const isGameChanger = isGameChangerCard(card, metaWithLiveGc);
  const isFastManaGC = isFastManaGameChanger(card);
  const isExtraTurn =
    liveArch?.extraTurns !== undefined ? Boolean(liveArch.extraTurns) : isExtraTurnCard(oracleLow);
  const isMld =
    liveArch?.massLandDenial !== undefined
      ? Boolean(liveArch.massLandDenial)
      : isMassLandDenial(oracleLow);

  const builderRoles = classifyBuilderCardRoles(card);
  const isTutor =
    liveArch?.tutor !== undefined ? Boolean(liveArch.tutor) : builderRoles.has('tutor');
  const twoCardComboCount = Array.isArray(liveArch?.twoCardComboIds)
    ? liveArch.twoCardComboIds.length
    : 0;
  const isFastManaOrFree =
    isFastManaGC || HIGH_POWER_CATALYSTS.has(fullName) || HIGH_POWER_CATALYSTS.has(frontName);
  const isStaple = COMMANDER_STAPLES.has(fullName) || COMMANDER_STAPLES.has(frontName);
  const commanderEligible = canBeCommander(card);

  // Bracket Floor (Dec 14, 2026 WotC Commander Brackets 1–5 rules)
  let minBracket: 1 | 2 | 3 | 4 | 5 = 1;
  let minBracketLabel = 'Bracket 1–2 Friendly';
  if (isMld) {
    minBracket = 5;
    minBracketLabel = 'Bracket 5 (Mass Land Denial)';
  } else if (isFastManaGC) {
    minBracket = 4;
    minBracketLabel = 'Bracket 4+ (Permanent Fast Mana GC)';
  } else if (twoCardComboCount > 0) {
    minBracket = 4;
    minBracketLabel = `Bracket 4+ (${twoCardComboCount} Known 2-Card Combo${twoCardComboCount === 1 ? '' : 's'})`;
  } else if (isGameChanger) {
    minBracket = 3;
    minBracketLabel = 'Bracket 3+ (Game Changer)';
  } else if (isExtraTurn) {
    minBracket = 3;
    minBracketLabel = 'Bracket 3+ (Extra Turn)';
  }

  // Roles
  const roles: ComputedCardStats['roles'] = [];
  const pushRole = (
    id: string,
    label: string,
    tone: ComputedCardStats['roles'][number]['tone']
  ) => {
    if (!roles.some((r) => r.id === id)) roles.push({ id, label, tone });
  };

  if (isLand) pushRole('land', isBasicLand(card) ? 'Basic Land' : 'Utility / Mana Land', 'neutral');
  if (isFastManaOrFree) pushRole('catalyst', 'Fast Mana / Free Spell', 'gold');
  if (builderRoles.has('ramp')) pushRole('ramp', 'Ramp', 'green');
  if (builderRoles.has('draw')) pushRole('draw', 'Card Draw', 'blue');
  if (/counter target (?:spell|noncreature|creature|instant|sorcery|activated|triggered)/.test(oracleLow)) {
    pushRole('counterspell', 'Counterspell', 'blue');
  }
  if (builderRoles.has('wipe')) pushRole('wipe', 'Board Wipe', 'red');
  if (builderRoles.has('removal')) pushRole('removal', 'Removal', 'red');
  if (builderRoles.has('protection')) pushRole('protection', 'Protection', 'blue');
  if (isTutor) pushRole('tutor', 'Tutor', 'purple');
  if (builderRoles.has('finisher')) pushRole('finisher', 'Finisher / Wincon', 'gold');
  if (/opponents can't |players can't |costs? \{\d+\} more to cast|enter(?:s)? the battlefield tapped/.test(oracleLow) && !isLand) {
    pushRole('stax', 'Stax / Disruption', 'purple');
  }
  if (twoCardComboCount > 0) pushRole('combo', 'Combo Piece', 'gold');
  if (isStaple && !isFastManaOrFree) pushRole('staple', 'Commander Staple', 'gold');

  // Synergy Themes
  const synergyThemes: ComputedCardStats['synergyThemes'] = [];
  for (const theme of SYNERGY_THEMES) {
    const m = matchesThemeOnCard(theme, oracleLow);
    if (m.matched) {
      synergyThemes.push({ id: theme.id, label: theme.label, isPayoff: m.isPayoff });
    }
  }
  synergyThemes.sort((a, b) => Number(b.isPayoff) - Number(a.isPayoff));

  // Subtypes
  const subtypes = parseSubtypes(card.typeLine || '');

  // Active Deck Commander Synergy (when opened while inside a deck with a commander)
  let activeDeckSynergy: ComputedCardStats['activeDeckSynergy'] = null;
  if (activeDeck) {
    const commanders = activeDeck.cards.filter((e) => e.isCommander && !e.isMaybeboard);
    if (commanders.length > 0) {
      const deckColorId = [...new Set(commanders.flatMap((c) => c.card.colorIdentity || []))];
      const fitsColorIdentity = isCardWithinColorIdentity(card, deckColorId);
      const primaryCmdr = commanders[0].card;
      const profile = analyzeCommanderProfile(primaryCmdr);
      const matchedThemes: string[] = [];

      for (const t of profile.themes) {
        if (matchesThemeOnCard(t, oracleLow).matched) {
          matchedThemes.push(t.label);
        }
      }
      const lowerSubtypes = subtypes.map((s) => s.toLowerCase());
      for (const tr of profile.explicitTribes) {
        if (lowerSubtypes.includes(tr) || oracleLow.includes(tr) || oracleLow.includes('changeling')) {
          matchedThemes.push(`${tr[0].toUpperCase()}${tr.slice(1)} Tribal`);
        }
      }
      const kwOverlap = profile.keywords.filter((kw) => oracleLow.includes(kw));
      if (matchedThemes.length === 0 && kwOverlap.length > 0) {
        matchedThemes.push(`Shared Mechanic (${kwOverlap[0]})`);
      }

      const isSameAsCmdr = commanders.some((c) => c.card.name.toLowerCase() === fullName);
      let synergyLabel = 'Utility / Support';
      if (!fitsColorIdentity) synergyLabel = 'Outside Color Identity';
      else if (isSameAsCmdr) synergyLabel = 'Deck Commander';
      else if (matchedThemes.length >= 2) synergyLabel = 'High Commander Synergy';
      else if (matchedThemes.length === 1) synergyLabel = 'Direct Theme Match';
      else if (isStaple || isFastManaOrFree || builderRoles.has('ramp') || builderRoles.has('draw')) {
        synergyLabel = 'Core Staple / Engine';
      }

      activeDeckSynergy = {
        commanderName: commanders.map((c) => c.card.name).join(' + '),
        fitsColorIdentity,
        matchedThemes,
        synergyLabel,
      };
    }
  }

  // Individual Card Commander Power / Impact Score (0 - 100)
  const edhrecRank = liveStats?.edhrecRank ?? null;
  const edhrecTier = getEdhrecTier(edhrecRank);
  let powerScore = 44;

  if (isBasicLand(card)) {
    powerScore = 52;
  } else {
    // EDHREC popularity signal (strongest real-world Commander playability signal)
    if (edhrecRank !== null && edhrecRank > 0) {
      if (edhrecRank <= 50) powerScore += 28;
      else if (edhrecRank <= 200) powerScore += 23;
      else if (edhrecRank <= 600) powerScore += 18;
      else if (edhrecRank <= 1500) powerScore += 13;
      else if (edhrecRank <= 4000) powerScore += 8;
      else if (edhrecRank <= 9000) powerScore += 3;
      else if (edhrecRank >= 18000) powerScore -= 6;
    } else {
      // Fallback before live EDHREC rank arrives
      if (isStaple) powerScore += 16;
      if (card.rarity === 'mythic') powerScore += 5;
      else if (card.rarity === 'rare') powerScore += 3;
    }

    if (isGameChanger) powerScore += 20;
    if (isFastManaOrFree) powerScore += 14;
    if (isStaple && edhrecRank !== null) powerScore += 5;
    if (isTutor) powerScore += 9;
    if (isExtraTurn) powerScore += 8;
    if (isMld) powerScore += 6;
    if (twoCardComboCount > 0) powerScore += Math.min(12, 5 + Math.floor(Math.log2(twoCardComboCount + 1) * 3));

    // Role & versatility bonus
    const roleBonus = Math.min(12, builderRoles.size * 4);
    powerScore += roleBonus;

    // Mana efficiency
    const cmc = card.cmc || 0;
    if (!isLand) {
      if (cmc <= 1 && !isBasicLand(card)) powerScore += 5;
      else if (cmc === 2) powerScore += 4;
      else if (cmc === 3) powerScore += 2;
      else if (cmc >= 7 && !builderRoles.has('finisher') && !isExtraTurn) powerScore -= 4;
    } else {
      // Untapped / conditional lands vs unconditional taplands
      const entersTapped = /(?:enters|enters the battlefield) tapped/i.test(oracleLow);
      const conditionalUntap = /unless|pay 2 life|if you control|two or more opponents|two or fewer|reveal a/i.test(oracleLow);
      if (!entersTapped) powerScore += 7;
      else if (conditionalUntap) powerScore += 4;
      else powerScore -= 4;
    }

    // Payoff theme bonus
    if (synergyThemes.some((t) => t.isPayoff)) powerScore += 4;
  }

  powerScore = Math.max(15, Math.min(99, Math.round(powerScore)));
  const powerTier: ComputedCardStats['powerTier'] =
    powerScore >= 86
      ? 'cEDH / Staple'
      : powerScore >= 73
        ? 'High Power'
        : powerScore >= 58
          ? 'Strong'
          : powerScore >= 42
            ? 'Solid Playable'
            : 'Casual / Niche';

  // Mana & Combat Stats
  const pips = parseManaPips(card.manaCost || '');
  const producedMana = inferProducedMana(card, liveStats?.producedMana);
  const rawPower = card.power ?? card.faces?.[0]?.power;
  const rawToughness = card.toughness ?? card.faces?.[0]?.toughness;
  const powerNum = rawPower !== undefined && /^-?\d+$/.test(String(rawPower)) ? Number(rawPower) : null;
  const toughnessNum =
    rawToughness !== undefined && /^-?\d+$/.test(String(rawToughness)) ? Number(rawToughness) : null;
  const totalPT = powerNum !== null && toughnessNum !== null ? powerNum + toughnessNum : null;
  const statsPerMana =
    totalPT !== null && (card.cmc || 0) > 0
      ? Math.round((totalPT / (card.cmc || 1)) * 100) / 100
      : null;

  // Collection & Deck Footprint
  const ownership = getOwnershipSummary(card, collection);
  let allPrintingsMarketValue = 0;
  let allPrintingsTotalPaidSum = 0;
  let hasAnyPaid = false;
  for (const op of ownership.ownedPrintings) {
    if (isProxyCard(op.card)) continue;
    const mkt =
      (op.quantity || 0) * (op.card.priceUsd || 0) +
      (op.foilQuantity || 0) * (op.card.priceUsdFoil ?? op.card.priceUsd ?? 0);
    allPrintingsMarketValue += mkt;
    const paid = getEntryTotalPaid(op);
    if (paid !== null) {
      allPrintingsTotalPaidSum += paid;
      hasAnyPaid = true;
    }
  }
  const allPrintingsTotalPaid = hasAnyPaid ? Math.round(allPrintingsTotalPaidSum * 100) / 100 : null;
  const allPrintingsProfit =
    allPrintingsTotalPaid !== null
      ? Math.round((allPrintingsMarketValue - allPrintingsTotalPaid) * 100) / 100
      : null;

  const usedInDecks: CardDeckUsage[] = [];
  let physicalDeckCopiesUsed = 0;
  for (const deck of decks) {
    let qty = 0;
    let isCommander = false;
    let isMaybeboard = true;
    let samePrinting = false;
    for (const entry of deck.cards) {
      const matches =
        entry.card.id === card.id ||
        (card.oracleId && entry.card.oracleId === card.oracleId) ||
        entry.card.name.toLowerCase() === fullName;
      if (!matches) continue;
      qty += entry.quantity;
      if (entry.isCommander) isCommander = true;
      if (!entry.isMaybeboard) isMaybeboard = false;
      if (entry.card.id === card.id) samePrinting = true;
    }
    if (qty > 0) {
      const kind = getDeckKind(deck);
      usedInDecks.push({
        deckId: deck.id,
        deckName: deck.name,
        deckKind: kind,
        quantity: qty,
        isCommander,
        isMaybeboard,
        samePrinting,
      });
      if (kind === 'collection' && !isMaybeboard) {
        physicalDeckCopiesUsed += qty;
      }
    }
  }
  usedInDecks.sort((a, b) => {
    if (a.deckKind !== b.deckKind) return a.deckKind === 'collection' ? -1 : 1;
    if (a.isCommander !== b.isCommander) return a.isCommander ? -1 : 1;
    return a.deckName.localeCompare(b.deckName);
  });

  return {
    salt,
    saltSource,
    saltRating,
    powerScore,
    powerTier,
    edhrecRank,
    edhrecTier,
    isGameChanger,
    isFastManaGameChanger: isFastManaGC,
    isExtraTurn,
    isMassLandDenial: isMld,
    isTutor,
    isFastManaOrFree,
    isStaple,
    twoCardComboCount,
    canBeCommander: commanderEligible,
    minBracket,
    minBracketLabel,
    roles,
    synergyThemes,
    subtypes,
    activeDeckSynergy,
    primaryType,
    cmc: card.cmc || 0,
    colors: card.colors || [],
    colorIdentity: card.colorIdentity || [],
    pips,
    producedMana,
    powerNum,
    toughnessNum,
    totalPT,
    statsPerMana,
    loyalty: card.loyalty ?? card.faces?.[0]?.loyalty ?? null,
    defense: liveStats?.defense ?? null,
    exactOwned: ownership.exactTotal,
    anyPrintingOwned: ownership.anyPrintingTotal,
    ownedPrintingsCount: ownership.ownedPrintings.length,
    allPrintingsMarketValue: Math.round(allPrintingsMarketValue * 100) / 100,
    allPrintingsTotalPaid,
    allPrintingsProfit,
    usedInDecks,
    physicalDeckCopiesUsed,
    unassignedOwnedCopies: Math.max(0, ownership.anyPrintingTotal - physicalDeckCopiesUsed),
  };
}

import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../types';
import {
  allowsMultipleCopies,
  canBeCommander,
  getPrimaryCardType,
  isBasicLand,
  isCardWithinColorIdentity,
} from './mtg';
import {
  analyzeCommanderProfile,
  buildOwnedCardPool,
  classifyBuilderCardRoles,
  matchesThemeOnCard,
  normalizeCardNameKey,
  SYNERGY_THEMES,
} from './synergyBuilder';

export type ReplacementSource = 'collection' | 'scryfall' | 'basic-pad';

export interface PreconReplacementEntry {
  card: CardData;
  quantity: number;
  isFoil?: boolean;
  source: ReplacementSource;
  reason: string;
}

export function getPreconCardUnitPrice(card: CardData, isFoil?: boolean): number {
  if (isFoil && card.priceUsdFoil !== null && card.priceUsdFoil !== undefined) {
    return card.priceUsdFoil;
  }
  return card.priceUsd ?? card.priceUsdFoil ?? 0;
}

const BASIC_LAND_BY_COLOR: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', { name: string; typeLine: string; oracleText: string }> = {
  W: { name: 'Plains', typeLine: 'Basic Land — Plains', oracleText: '({T}: Add {W}.)' },
  U: { name: 'Island', typeLine: 'Basic Land — Island', oracleText: '({T}: Add {U}.)' },
  B: { name: 'Swamp', typeLine: 'Basic Land — Swamp', oracleText: '({T}: Add {B}.)' },
  R: { name: 'Mountain', typeLine: 'Basic Land — Mountain', oracleText: '({T}: Add {R}.)' },
  G: { name: 'Forest', typeLine: 'Basic Land — Forest', oracleText: '({T}: Add {G}.)' },
  C: { name: 'Wastes', typeLine: 'Basic Land', oracleText: '{T}: Add {C}.' },
};

function makePlaceholderBasicLand(color: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'): CardData {
  const info = BASIC_LAND_BY_COLOR[color];
  return {
    id: `precon-pad-basic-${color.toLowerCase()}`,
    oracleId: `precon-pad-basic-${color.toLowerCase()}`,
    name: info.name,
    manaCost: '',
    cmc: 0,
    typeLine: info.typeLine,
    oracleText: info.oracleText,
    colors: [],
    colorIdentity: color === 'C' ? [] : [color],
    rarity: 'common',
    setCode: 'FDN',
    setName: 'Basic Land (Pad)',
    collectorNumber: '0',
    releasedAt: '2024-11-15',
    layout: 'normal',
    imageNormal: '',
    imageLarge: '',
    imageSmall: '',
    artCrop: '',
    priceUsd: 0.1,
    priceUsdFoil: null,
    finishes: ['nonfoil'],
    commanderLegal: 'legal',
  };
}

function getBasicLandColor(card: CardData): 'W' | 'U' | 'B' | 'R' | 'G' | 'C' | null {
  if (!isBasicLand(card)) return null;
  const n = (card.name || '').toLowerCase();
  if (n.includes('plains')) return 'W';
  if (n.includes('island')) return 'U';
  if (n.includes('swamp')) return 'B';
  if (n.includes('mountain')) return 'R';
  if (n.includes('forest')) return 'G';
  if (n.includes('wastes')) return 'C';
  return null;
}

export function getDeckColorIdentityFromCards(cards: DeckCardEntry[]): string[] {
  const commanders = cards.filter((e) => e.isCommander && !e.isMaybeboard);
  const src = commanders.length > 0 ? commanders : cards.filter((e) => !e.isMaybeboard);
  const set = new Set<string>();
  for (const e of src) {
    for (const c of e.card.colorIdentity || []) {
      const up = c.toUpperCase();
      if (['W', 'U', 'B', 'R', 'G'].includes(up)) set.add(up);
    }
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => set.has(c));
}

export function getEligiblePreconCommanders(shellEntries: DeckCardEntry[]): DeckCardEntry[] {
  return shellEntries.filter((e) => !e.isMaybeboard && canBeCommander(e.card));
}

export interface AutoFillOptions {
  poolMode: 'unused-only' | 'all-owned';
  maxPriceUsd: number | null;
  padBasicLands: boolean;
  offLimitNames?: Set<string>;
  cardMeta?: Record<string, ArchidektCardMeta>;
}

export function autoFillPreconGiveawaySlots(
  shellEntries: DeckCardEntry[],
  keptEntries: DeckCardEntry[],
  existingReplacements: PreconReplacementEntry[],
  collection: Record<string, CollectionEntry>,
  decks: CommanderDeck[],
  options: AutoFillOptions
): PreconReplacementEntry[] {
  const activeShell = shellEntries.filter((e) => !e.isMaybeboard);
  const shellCount = activeShell.reduce((s, e) => s + e.quantity, 0);
  const existingRepCount = existingReplacements.reduce((s, e) => s + e.quantity, 0);
  const slotsNeeded = Math.max(0, 100 - shellCount - existingRepCount);
  if (slotsNeeded <= 0) return existingReplacements;

  const commanders = activeShell.filter((e) => e.isCommander);
  const colorIdentity = getDeckColorIdentityFromCards(activeShell);
  const primaryCommander = commanders[0]?.card || null;
  const profile = primaryCommander ? analyzeCommanderProfile(primaryCommander) : null;

  // Detect secondary themes from the precon shell itself so replacements fit even if commander is generic
  const themeCounts = new Map<string, number>();
  for (const e of activeShell) {
    const oLow = (e.card.oracleText || '').toLowerCase();
    for (const t of SYNERGY_THEMES) {
      if (matchesThemeOnCard(t, oLow).matched) {
        themeCounts.set(t.id, (themeCounts.get(t.id) || 0) + 1);
      }
    }
  }
  const activeThemes =
    profile && profile.themes.length > 0
      ? profile.themes
      : SYNERGY_THEMES.filter((t) => (themeCounts.get(t.id) || 0) >= 6)
          .sort((a, b) => (themeCounts.get(b.id) || 0) - (themeCounts.get(a.id) || 0))
          .slice(0, 2);

  // Measure which functional roles were pulled out when the user kept cards from the precon
  const deficit = {
    land: 0,
    ramp: 0,
    draw: 0,
    removal: 0,
    wipe: 0,
    protection: 0,
  };
  for (const kept of keptEntries) {
    const roles = classifyBuilderCardRoles(kept.card);
    if (roles.has('land')) {
      deficit.land += kept.quantity;
    } else {
      if (roles.has('ramp')) deficit.ramp += kept.quantity;
      if (roles.has('draw')) deficit.draw += kept.quantity;
      if (roles.has('wipe')) deficit.wipe += kept.quantity;
      else if (roles.has('removal')) deficit.removal += kept.quantity;
      if (roles.has('protection')) deficit.protection += kept.quantity;
    }
  }

  // Track already-used names/oracleIds for singleton legality
  const usedOracle = new Set<string>();
  const usedNames = new Set<string>();
  const usedPrintingQty = new Map<string, number>();

  for (const e of activeShell) {
    if (!allowsMultipleCopies(e.card)) {
      if (e.card.oracleId) usedOracle.add(e.card.oracleId);
      usedNames.add(normalizeCardNameKey(e.card.name));
    }
  }
  for (const r of existingReplacements) {
    if (!allowsMultipleCopies(r.card)) {
      if (r.card.oracleId) usedOracle.add(r.card.oracleId);
      usedNames.add(normalizeCardNameKey(r.card.name));
    }
    if (r.source === 'collection') {
      usedPrintingQty.set(r.card.id, (usedPrintingQty.get(r.card.id) || 0) + r.quantity);
    }
  }

  // Build available collection pool
  const pool = buildOwnedCardPool(collection, decks, options.poolMode, {
    offLimitNames: options.offLimitNames,
  });

  // Separate non-basic candidates (deduped by oracle/name, preferring cheaper / non-foil printing for a giveaway!)
  const nonBasicByKey = new Map<string, { card: CardData; availableQty: number; isFoil: boolean }>();
  const ownedBasicsByColor: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', { card: CardData; availableQty: number; isFoil: boolean }[]> = {
    W: [],
    U: [],
    B: [],
    R: [],
    G: [],
    C: [],
  };

  for (const item of pool) {
    const remainingForPrinting = item.availableQty - (usedPrintingQty.get(item.card.id) || 0);
    if (remainingForPrinting <= 0) continue;

    const c = item.card;
    if (c.commanderLegal !== 'legal') continue;
    if (!isCardWithinColorIdentity(c, colorIdentity)) continue;

    const colEntry = collection[c.id];
    const isFoilOnly = Boolean(colEntry && (colEntry.quantity || 0) === 0 && (colEntry.foilQuantity || 0) > 0);
    const price = getPreconCardUnitPrice(c, isFoilOnly);

    const basicCol = getBasicLandColor(c);
    if (basicCol) {
      ownedBasicsByColor[basicCol].push({
        card: c,
        availableQty: remainingForPrinting,
        isFoil: isFoilOnly,
      });
      continue;
    }

    if (options.maxPriceUsd !== null && price > options.maxPriceUsd) continue;

    const nKey = normalizeCardNameKey(c.name);
    if (usedNames.has(nKey) || (c.oracleId && usedOracle.has(c.oracleId))) continue;

    const dedupKey = c.oracleId || nKey;
    const prev = nonBasicByKey.get(dedupKey);
    if (!prev) {
      nonBasicByKey.set(dedupKey, { card: c, availableQty: remainingForPrinting, isFoil: isFoilOnly });
    } else {
      // For a giveaway deck, prefer the cheaper / non-foil printing to give away!
      const prevPrice = getPreconCardUnitPrice(prev.card, prev.isFoil);
      if ((!isFoilOnly && prev.isFoil) || (isFoilOnly === prev.isFoil && price < prevPrice)) {
        nonBasicByKey.set(dedupKey, { card: c, availableQty: remainingForPrinting, isFoil: isFoilOnly });
      }
    }
  }

  // Score every non-basic candidate
  interface Candidate {
    card: CardData;
    isFoil: boolean;
    isLand: boolean;
    roles: Set<string>;
    baseScore: number;
    synergyLabel: string | null;
  }

  const candidates: Candidate[] = [];
  for (const item of nonBasicByKey.values()) {
    const c = item.card;
    const roles = classifyBuilderCardRoles(c);
    const isLand = roles.has('land') || getPrimaryCardType(c.typeLine) === 'Lands';
    const oLow = (c.oracleText || '').toLowerCase();
    const cmc = c.cmc || 0;
    let baseScore = 14;
    let synergyLabel: string | null = null;

    for (const theme of activeThemes) {
      const m = matchesThemeOnCard(theme, oLow);
      if (m.matched) {
        baseScore += m.isPayoff ? 24 : 15;
        if (!synergyLabel) synergyLabel = theme.label;
      }
    }

    if (profile && profile.explicitTribes.length > 0) {
      const tLow = (c.typeLine || '').toLowerCase();
      for (const tr of profile.explicitTribes) {
        if (tLow.includes(tr) || oLow.includes(tr) || oLow.includes('changeling')) {
          baseScore += 22;
          if (!synergyLabel) synergyLabel = `${tr[0].toUpperCase()}${tr.slice(1)} Tribal`;
          break;
        }
      }
    }

    if (!isLand) {
      if (cmc >= 1 && cmc <= 3) baseScore += 8;
      else if (cmc === 4) baseScore += 4;
      else if (cmc >= 7) baseScore -= 6;
    } else {
      const entersTapped = /(?:enters|enters the battlefield) tapped/i.test(oLow);
      const conditional = /unless|pay 2 life|if you control|two or more/i.test(oLow);
      baseScore += !entersTapped ? 10 : conditional ? 6 : 2;
    }

    // Prefer keeping giveaway budget efficient if multiple comparable options exist
    const price = getPreconCardUnitPrice(c, item.isFoil);
    if (price <= 0.5) baseScore += 3;
    else if (price <= 1.5) baseScore += 1.5;

    candidates.push({
      card: c,
      isFoil: item.isFoil,
      isLand,
      roles,
      baseScore,
      synergyLabel,
    });
  }

  const result: PreconReplacementEntry[] = [...existingReplacements];
  const remainingDeficit = { ...deficit };
  let remainingSlots = slotsNeeded;

  // Greedily pick best non-basic replacements matching remaining role deficits first
  const pickedIndexes = new Set<number>();

  while (remainingSlots > 0) {
    let bestIdx = -1;
    let bestTotal = -Infinity;
    let bestReason = 'Collection Fill';

    for (let i = 0; i < candidates.length; i++) {
      if (pickedIndexes.has(i)) continue;
      const cand = candidates[i];

      // Don't flood with non-basic lands if we didn't pull lands
      if (cand.isLand && remainingDeficit.land <= 0) continue;

      let total = cand.baseScore;
      let reason = cand.synergyLabel || 'Collection Fill';

      if (cand.isLand && remainingDeficit.land > 0) {
        total += 42;
        reason = 'Land Replacement';
      } else {
        if (cand.roles.has('ramp') && remainingDeficit.ramp > 0) {
          total += 30;
          reason = 'Ramp Replacement';
        } else if (cand.roles.has('draw') && remainingDeficit.draw > 0) {
          total += 28;
          reason = 'Draw Replacement';
        } else if (cand.roles.has('wipe') && remainingDeficit.wipe > 0) {
          total += 28;
          reason = 'Board Wipe Replacement';
        } else if (cand.roles.has('removal') && remainingDeficit.removal > 0) {
          total += 26;
          reason = 'Removal Replacement';
        } else if (cand.roles.has('protection') && remainingDeficit.protection > 0) {
          total += 22;
          reason = 'Protection Replacement';
        }
      }

      if (total > bestTotal) {
        bestTotal = total;
        bestIdx = i;
        bestReason = reason;
      }
    }

    if (bestIdx === -1) break;
    pickedIndexes.add(bestIdx);
    const chosen = candidates[bestIdx];

    result.push({
      card: chosen.card,
      quantity: 1,
      isFoil: chosen.isFoil,
      source: 'collection',
      reason: bestReason,
    });
    remainingSlots -= 1;

    if (chosen.isLand && remainingDeficit.land > 0) remainingDeficit.land -= 1;
    if (chosen.roles.has('ramp') && remainingDeficit.ramp > 0) remainingDeficit.ramp -= 1;
    if (chosen.roles.has('draw') && remainingDeficit.draw > 0) remainingDeficit.draw -= 1;
    if (chosen.roles.has('wipe') && remainingDeficit.wipe > 0) remainingDeficit.wipe -= 1;
    if (chosen.roles.has('removal') && remainingDeficit.removal > 0) remainingDeficit.removal -= 1;
    if (chosen.roles.has('protection') && remainingDeficit.protection > 0) remainingDeficit.protection -= 1;
  }

  // Fill any still-open slots with owned basic lands matching deck color identity (and optional basic pad)
  if (remainingSlots > 0) {
    const allowedBasicColors: ('W' | 'U' | 'B' | 'R' | 'G' | 'C')[] =
      colorIdentity.length > 0
        ? (colorIdentity as ('W' | 'U' | 'B' | 'R' | 'G')[])
        : ['C'];

    // Weight colors by mana pip counts in shell
    const pipWeights: Record<string, number> = {};
    for (const col of allowedBasicColors) pipWeights[col] = 1;
    for (const e of activeShell) {
      const syms = (e.card.manaCost || '').match(/\{[^}]+\}/g) || [];
      for (const s of syms) {
        const up = s.replace(/[{}]/g, '').toUpperCase();
        for (const col of allowedBasicColors) {
          if (up === col || up.split('/').includes(col)) {
            pipWeights[col] = (pipWeights[col] || 1) + e.quantity;
          }
        }
      }
    }

    const colorCycle = [...allowedBasicColors].sort((a, b) => (pipWeights[b] || 1) - (pipWeights[a] || 1));

    // Find a template basic land card from the shell if available
    const shellBasicTemplate = new Map<string, CardData>();
    for (const e of activeShell) {
      const bc = getBasicLandColor(e.card);
      if (bc && !shellBasicTemplate.has(bc)) shellBasicTemplate.set(bc, e.card);
    }

    // First use owned basic lands from collection
    let cursor = 0;
    let guard = 0;
    while (remainingSlots > 0 && guard < 200) {
      guard++;
      const col = colorCycle[cursor % colorCycle.length];
      cursor++;
      const bucket = ownedBasicsByColor[col];
      const avail = bucket.find((b) => b.availableQty > 0);
      if (!avail) {
        // Check if ANY allowed color has owned basics left
        const anyLeft = colorCycle.some((c) => ownedBasicsByColor[c].some((b) => b.availableQty > 0));
        if (!anyLeft) break;
        continue;
      }
      avail.availableQty -= 1;
      const existingIdx = result.findIndex(
        (r) => r.card.id === avail.card.id && r.source === 'collection' && Boolean(r.isFoil) === avail.isFoil
      );
      if (existingIdx !== -1) {
        result[existingIdx] = { ...result[existingIdx], quantity: result[existingIdx].quantity + 1 };
      } else {
        result.push({
          card: avail.card,
          quantity: 1,
          isFoil: avail.isFoil,
          source: 'collection',
          reason: 'Owned Basic Land',
        });
      }
      remainingSlots -= 1;
    }

    // Optional basic land pad if user's loose collection still didn't cover every slot
    if (remainingSlots > 0 && options.padBasicLands) {
      let padCursor = 0;
      while (remainingSlots > 0) {
        const col = colorCycle[padCursor % colorCycle.length];
        padCursor++;
        const template = shellBasicTemplate.get(col) || makePlaceholderBasicLand(col);
        const existingIdx = result.findIndex(
          (r) => r.card.id === template.id && r.source === 'basic-pad'
        );
        if (existingIdx !== -1) {
          result[existingIdx] = { ...result[existingIdx], quantity: result[existingIdx].quantity + 1 };
        } else {
          result.push({
            card: template,
            quantity: 1,
            isFoil: false,
            source: 'basic-pad',
            reason: 'Basic Land Pad (Extra)',
          });
        }
        remainingSlots -= 1;
      }
    }
  }

  return result;
}

export function formatGiveawayDecklistText(
  deckName: string,
  cards: DeckCardEntry[]
): string {
  const active = cards.filter((e) => !e.isMaybeboard && e.quantity > 0);
  const commanders = active.filter((e) => e.isCommander);
  const main = active
    .filter((e) => !e.isCommander)
    .sort((a, b) => a.card.name.localeCompare(b.card.name));

  const lines: string[] = [`// ${deckName}`, ''];
  if (commanders.length > 0) {
    lines.push('// Commander');
    for (const c of commanders) {
      const setPart = c.card.setCode ? ` (${c.card.setCode}) ${c.card.collectorNumber || ''}`.trimEnd() : '';
      lines.push(`${c.quantity} ${c.card.name}${setPart}`);
    }
    lines.push('');
  }
  lines.push('// Mainboard');
  for (const c of main) {
    const setPart = c.card.setCode ? ` (${c.card.setCode}) ${c.card.collectorNumber || ''}`.trimEnd() : '';
    lines.push(`${c.quantity} ${c.card.name}${setPart}`);
  }
  return lines.join('\n');
}

import type {
  ArchidektCardMeta,
  CardData,
  CollectionEntry,
  CommanderDeck,
  DeckCardEntry,
} from '../types';
import {
  isBasicLand,
  isGameChangerCard,
} from './mtg';
import {
  classifyBuilderCardRoles,
  COMMANDER_STAPLES,
  HIGH_POWER_CATALYSTS,
  normalizeCardNameKey,
  type CardRole,
} from './synergyBuilder';
import {
  scanCollectionForCommander,
  type ScannedCollectionMatch,
} from './commanderDeckbuilder';

export interface DeckRoleHealth {
  id: 'land' | 'ramp' | 'draw' | 'removal' | 'wipe' | 'protection';
  label: string;
  count: number;
  targetMin: number;
  targetMax: number;
  status: 'low' | 'ok' | 'high';
}

export interface SuggestedCutCandidate {
  entry: DeckCardEntry;
  score: number;
  reason: string;
  isLand: boolean;
}

export interface CollectionUpgradeSuggestion {
  id: string;
  candidate: ScannedCollectionMatch;
  upgradeScore: number;
  category: 'synergy' | 'ramp' | 'draw' | 'removal' | 'wipe' | 'protection' | 'land' | 'staple';
  reasons: string[];
  recommendedCut: SuggestedCutCandidate | null;
}

export interface CollectionUpgradeReport {
  hasCommander: boolean;
  commanderName: string;
  colorIdentity: string[];
  detectedSignals: string[];
  deckCardCount: number;
  roleHealth: DeckRoleHealth[];
  weakestCuts: SuggestedCutCandidate[];
  suggestions: CollectionUpgradeSuggestion[];
}

function isSlowTapland(card: CardData): boolean {
  const text = (card.oracleText || '').toLowerCase();
  if (!/(?:enters|enters the battlefield) tapped/i.test(text)) return false;
  if (/unless|pay 2 life|if you control|two or more opponents|two or fewer|reveal a/i.test(text)) {
    return false;
  }
  return true;
}

/**
 * Analyze a Physical Commander Deck against the user's current Collection and produce
 * clear, actionable upgrade suggestions using cards they ALREADY own!
 */
export function computeCollectionUpgrades(
  deck: CommanderDeck,
  collection: Record<string, CollectionEntry>,
  allDecks: CommanderDeck[],
  cardMeta?: Record<string, ArchidektCardMeta>,
  options?: { looseOnly?: boolean }
): CollectionUpgradeReport {
  const looseOnly = options?.looseOnly ?? true;
  const activeEntries = deck.cards.filter((e) => !e.isMaybeboard);
  const commanders = activeEntries.filter((e) => e.isCommander);
  const deckCardCount = activeEntries.reduce((s, e) => s + e.quantity, 0);

  if (commanders.length === 0) {
    return {
      hasCommander: false,
      commanderName: '',
      colorIdentity: [],
      detectedSignals: [],
      deckCardCount,
      roleHealth: [],
      weakestCuts: [],
      suggestions: [],
    };
  }

  // Merge partner commanders' color identities and oracle texts into a composite commander card for scanning
  const primaryCmd = commanders[0].card;
  const mergedColorId = [
    ...new Set(commanders.flatMap((c) => (c.card.colorIdentity || []).map((x) => x.toUpperCase()))),
  ];
  const compositeCommander: CardData =
    commanders.length > 1
      ? {
          ...primaryCmd,
          name: commanders.map((c) => c.card.name).join(' & '),
          typeLine: commanders.map((c) => c.card.typeLine).join(' // '),
          oracleText: commanders.map((c) => c.card.oracleText).join('\n'),
          colorIdentity: mergedColorId,
        }
      : primaryCmd;

  const scan = scanCollectionForCommander(compositeCommander, collection, allDecks, cardMeta);

  // Measure current deck role health & score every non-commander card in the deck to find weakest cuts
  const counts: Record<DeckRoleHealth['id'], number> = {
    land: 0,
    ramp: 0,
    draw: 0,
    removal: 0,
    wipe: 0,
    protection: 0,
  };

  const inDeckNames = new Set<string>();
  const cutPool: SuggestedCutCandidate[] = [];

  for (const entry of activeEntries) {
    const key = normalizeCardNameKey(entry.card.name);
    inDeckNames.add(key);
    const roles = classifyBuilderCardRoles(entry.card);
    for (const r of roles) {
      if (r in counts) counts[r as DeckRoleHealth['id']] += entry.quantity;
    }

    if (entry.isCommander) continue;

    // Score existing card in deck so weaker / off-theme / slow cards float to the top of cut candidates
    const c = entry.card;
    const oracleLow = (c.oracleText || '').toLowerCase();
    const typeLow = (c.typeLine || '').toLowerCase();
    const combined = `${typeLow}\n${oracleLow}`;
    const isLand = roles.has('land');
    const isBasic = isBasicLand(c);
    const isStaple = COMMANDER_STAPLES.has(key) || HIGH_POWER_CATALYSTS.has(key);
    const isGC = isGameChangerCard(c, cardMeta);

    let keepScore = 30;
    const cutReasons: string[] = [];

    if (isStaple) keepScore += 32;
    if (isGC) keepScore += 25;

    let synHits = 0;
    for (const kw of scan.signals.keywords) {
      if (kw.cardRe.test(combined)) synHits++;
    }
    for (const t of scan.signals.themes) {
      if (t.cardRe.test(oracleLow)) synHits += 2;
    }
    for (const tr of scan.signals.explicitTribes) {
      if (typeLow.includes(tr) || oracleLow.includes(tr)) synHits += 2;
    }
    keepScore += Math.min(36, synHits * 12);

    if (isLand) {
      if (isBasic) {
        keepScore = 45;
        cutReasons.push('Basic land (safe to swap for a better dual/utility land)');
      } else if (isSlowTapland(c)) {
        keepScore = 24;
        cutReasons.push('Always enters tapped (slows down early turns)');
      } else {
        keepScore += 22;
      }
    } else {
      if (roles.has('ramp') || roles.has('draw')) keepScore += 14;
      if (roles.has('removal') || roles.has('wipe') || roles.has('protection')) keepScore += 12;

      const mv = c.cmc || 0;
      if (mv >= 6 && synHits === 0) {
        keepScore -= 16;
        cutReasons.push(`High mana cost (${mv} MV) with low commander synergy`);
      } else if (mv >= 5 && synHits === 0) {
        keepScore -= 10;
        cutReasons.push(`Expensive (${mv} MV) & off-theme`);
      } else if (synHits === 0 && !isStaple && roles.size === 0) {
        keepScore -= 12;
        cutReasons.push('Low synergy with your commander & no core utility role');
      } else if (synHits === 0) {
        cutReasons.push('Does not directly advance your commander’s main theme');
      }
    }

    if (!isStaple && !isGC) {
      cutPool.push({
        entry,
        score: keepScore,
        reason: cutReasons[0] || 'Lower impact slot compared to your owned upgrade',
        isLand,
      });
    }
  }

  cutPool.sort((a, b) => a.score - b.score || (b.entry.card.cmc || 0) - (a.entry.card.cmc || 0));

  const roleHealth: DeckRoleHealth[] = [
    {
      id: 'land',
      label: 'Lands',
      count: counts.land,
      targetMin: 35,
      targetMax: 38,
      status: counts.land < 34 ? 'low' : counts.land > 40 ? 'high' : 'ok',
    },
    {
      id: 'ramp',
      label: 'Ramp',
      count: counts.ramp,
      targetMin: 10,
      targetMax: 13,
      status: counts.ramp < 9 ? 'low' : 'ok',
    },
    {
      id: 'draw',
      label: 'Card Draw',
      count: counts.draw,
      targetMin: 10,
      targetMax: 13,
      status: counts.draw < 9 ? 'low' : 'ok',
    },
    {
      id: 'removal',
      label: 'Removal',
      count: counts.removal,
      targetMin: 8,
      targetMax: 11,
      status: counts.removal < 7 ? 'low' : 'ok',
    },
    {
      id: 'wipe',
      label: 'Wipes',
      count: counts.wipe,
      targetMin: 2,
      targetMax: 4,
      status: counts.wipe < 2 ? 'low' : counts.wipe > 6 ? 'high' : 'ok',
    },
    {
      id: 'protection',
      label: 'Protection',
      count: counts.protection,
      targetMin: 3,
      targetMax: 6,
      status: counts.protection < 3 ? 'low' : 'ok',
    },
  ];

  const lowRoles = new Set<CardRole>(
    roleHealth.filter((r) => r.status === 'low').map((r) => r.id)
  );

  // Score owned color-legal cards NOT already in this deck
  const nonLandCuts = cutPool.filter((c) => !c.isLand);
  const landCuts = cutPool.filter((c) => c.isLand);
  const weakestNonLandFloor = nonLandCuts[0]?.score ?? 35;

  const rawSuggestions: CollectionUpgradeSuggestion[] = [];

  for (const m of scan.matches) {
    const key = normalizeCardNameKey(m.card.name);
    if (inDeckNames.has(key)) continue;
    if (looseOnly && m.looseQty <= 0) continue;

    const isLand = m.roles.includes('land');
    const reasons: string[] = [];
    let upgradeScore = m.overallScore;

    // Role-gap boost
    const filledLowRoles = m.roles.filter((r) => lowRoles.has(r));
    if (filledLowRoles.length > 0) {
      upgradeScore += 18;
      const roleLabels = filledLowRoles.map((r) => {
        const rh = roleHealth.find((x) => x.id === r);
        return rh ? `${rh.label} (${rh.count}/${rh.targetMin})` : r;
      });
      reasons.push(`Fills deck gap: ${roleLabels.join(', ')}`);
    }

    // Commander synergy match
    if (m.matchedLabels.length > 0) {
      upgradeScore += Math.min(20, m.synergyScore * 0.35);
      reasons.push(`Matches ${m.matchedLabels.slice(0, 2).join(' & ')}`);
    }

    // Commander staple / high-power upgrade
    if (m.isGameChanger) {
      upgradeScore += 14;
      reasons.push('Commander Game Changer staple');
    } else if (m.isStaple) {
      upgradeScore += 10;
      reasons.push('Proven Commander staple');
    }

    // Untapped dual / fixing land check
    if (isLand) {
      if (isSlowTapland(m.card)) {
        // Don't suggest slow taplands unless deck is desperate for lands
        if (!lowRoles.has('land')) continue;
        upgradeScore -= 18;
      } else if (mergedColorId.length >= 2) {
        const oracleLow = (m.card.oracleText || '').toLowerCase();
        if (/any color|add \{[wubrg]\} or \{[wubrg]\}/i.test(oracleLow)) {
          upgradeScore += 10;
          reasons.push('Untapped color fixing for your mana base');
        }
      }
    }

    // Must actually be a meaningful upgrade (either synergy, fills a gap, staple, or beats weakest cards)
    if (reasons.length === 0 && upgradeScore < Math.max(42, weakestNonLandFloor + 10)) {
      continue;
    }
    if (reasons.length === 0) {
      reasons.push('Higher overall efficiency than current deck slots');
    }

    let category: CollectionUpgradeSuggestion['category'] = 'staple';
    if (isLand) category = 'land';
    else if (filledLowRoles.includes('ramp')) category = 'ramp';
    else if (filledLowRoles.includes('draw')) category = 'draw';
    else if (filledLowRoles.includes('wipe')) category = 'wipe';
    else if (filledLowRoles.includes('removal')) category = 'removal';
    else if (filledLowRoles.includes('protection')) category = 'protection';
    else if (m.synergyScore >= 20) category = 'synergy';
    else if (m.roles.includes('ramp')) category = 'ramp';
    else if (m.roles.includes('draw')) category = 'draw';
    else if (m.roles.includes('removal')) category = 'removal';

    rawSuggestions.push({
      id: m.card.id,
      candidate: m,
      upgradeScore: Math.round(upgradeScore),
      category,
      reasons,
      recommendedCut: null,
    });
  }

  rawSuggestions.sort(
    (a, b) =>
      b.upgradeScore - a.upgradeScore ||
      b.candidate.synergyScore - a.candidate.synergyScore ||
      a.candidate.card.name.localeCompare(b.candidate.card.name)
  );

  // Pair top suggestions with sensible non-repeating cut suggestions (land-for-land, spell-for-spell)
  const topSuggestions = rawSuggestions.slice(0, 32);
  let nonLandCutIdx = 0;
  let landCutIdx = 0;

  for (const s of topSuggestions) {
    if (deckCardCount < 100) {
      s.recommendedCut = null;
      continue;
    }
    if (s.category === 'land') {
      if (landCuts.length > 0) {
        s.recommendedCut = landCuts[landCutIdx % landCuts.length];
        landCutIdx++;
      }
    } else if (nonLandCuts.length > 0) {
      s.recommendedCut = nonLandCuts[nonLandCutIdx % nonLandCuts.length];
      nonLandCutIdx++;
    }
  }

  return {
    hasCommander: true,
    commanderName: compositeCommander.name,
    colorIdentity: mergedColorId,
    detectedSignals: scan.signals.tags.map((t) => t.label),
    deckCardCount,
    roleHealth,
    weakestCuts: cutPool.slice(0, 24),
    suggestions: topSuggestions,
  };
}

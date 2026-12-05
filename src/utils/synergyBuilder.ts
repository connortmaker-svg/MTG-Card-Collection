import type { CardData, CollectionEntry, CommanderDeck, DeckCardEntry } from '../types';
import {
  allowsMultipleCopies,
  canBeCommander,
  computeUsedInRealDecks,
  getDeckKind,
  getPrimaryCardType,
  isBasicLand,
  isCardWithinColorIdentity,
} from './mtg';

export type BuilderCardPoolMode = 'all-owned' | 'unused-only' | 'physical-decks';

export type CardRole =
  | 'land'
  | 'ramp'
  | 'draw'
  | 'removal'
  | 'wipe'
  | 'protection'
  | 'tutor'
  | 'finisher';

export interface SynergyThemeDef {
  id: string;
  label: string;
  commanderRe: RegExp;
  cardRe: RegExp;
  /** Stronger payoff/enabler match inside the 99 */
  payoffRe?: RegExp;
}

export const SYNERGY_THEMES: SynergyThemeDef[] = [
  {
    id: 'counters',
    label: '+1/+1 Counters',
    commanderRe: /\+1\/\+1 counter|proliferate|modular|adapt|evolve|bolster|graft|scavenge|backup|modified/i,
    cardRe: /\+1\/\+1 counter|proliferate|modular|adapt|evolve|bolster|graft|scavenge|backup|modified|counter on/i,
    payoffRe: /put (?:a|two|three|x|\d+) \+1\/\+1 counters?|double the number of|proliferate|whenever .* \+1\/\+1 counter/i,
  },
  {
    id: 'tokens',
    label: 'Tokens & Go-Wide',
    commanderRe: /create (?:a|an|two|three|four|x|\d+|that many).*token|populate|convoke|myriad|offspring|mobilize|creature tokens? you control/i,
    cardRe: /create (?:a|an|two|three|four|x|\d+|that many).*token|populate|convoke|myriad|offspring|mobilize|token|creatures you control get \+/i,
    payoffRe: /twice that many.*tokens|creatures you control get \+[1-9]\/\+[0-9]|for each creature you control|whenever one or more .* tokens? enter/i,
  },
  {
    id: 'aristocrats',
    label: 'Sacrifice & Aristocrats',
    commanderRe: /sacrifice (?:a|another|an|two|x)|whenever .* dies|when .* dies|death trigger|exploit|decayed/i,
    cardRe: /sacrifice (?:a|another|an)|whenever .* dies|when .* dies|each opponent loses \d+ life|blood artist|exploit|afterlife/i,
    payoffRe: /whenever (?:another )?creature (?:you control )?dies|sacrifice (?:a|another) creature:|each opponent loses \d+ life and you gain/i,
  },
  {
    id: 'graveyard',
    label: 'Graveyard & Reanimator',
    commanderRe: /from (?:your|a) graveyard|mill|reanimate|flashback|unearth|delve|dredge|escape|surveil|descend|delirium|undergrowth|threshold/i,
    cardRe: /graveyard|mill|flashback|unearth|delve|dredge|escape|surveil|descend|delirium|undergrowth|return target .* from your graveyard/i,
    payoffRe: /return target .* card from your graveyard to the battlefield|you may cast .* from your graveyard|mill (?:two|three|four|five|\d+)/i,
  },
  {
    id: 'artifacts',
    label: 'Artifacts & Treasures',
    commanderRe: /\bartifact\b|treasure|clue|food|blood token|powerstone|affinity|improvise|metalcraft|modular|fabricate|craft/i,
    cardRe: /\bartifact\b|treasure|clue|food|powerstone|affinity|improvise|metalcraft|modular|fabricate/i,
    payoffRe: /whenever an artifact enters|artifacts? you control|for each artifact you control|create (?:a|two|three|x) .*treasure/i,
  },
  {
    id: 'enchantments',
    label: 'Enchantress & Auras',
    commanderRe: /\benchantment\b|\baura\b|constellation|eerie|bestow|saga|enchanted/i,
    cardRe: /\benchantment\b|\baura\b|constellation|eerie|bestow|saga|enchanted/i,
    payoffRe: /whenever an enchantment enters|whenever you cast an enchantment|for each enchantment you control/i,
  },
  {
    id: 'spellslinger',
    label: 'Spellslinger & Prowess',
    commanderRe: /instant or sorcery|noncreature spell|magecraft|prowess|storm|copy target (?:instant|sorcery)|cascade|flashback/i,
    cardRe: /instant or sorcery|noncreature spell|magecraft|prowess|storm|copy target|cascade|flashback|rebound|overload/i,
    payoffRe: /whenever you cast an instant or sorcery|whenever you cast a noncreature spell|copy target instant or sorcery/i,
  },
  {
    id: 'landfall',
    label: 'Lands & Landfall',
    commanderRe: /landfall|whenever a land (?:you control )?enters|play an additional land|lands? you control|land card from your graveyard|search your library for .* land/i,
    cardRe: /landfall|whenever a land (?:you control )?enters|play an additional land|search your library for (?:a|up to|any).*land|land card from your graveyard/i,
    payoffRe: /landfall|whenever a land .* enters|play an additional land|put .* land cards? .* onto the battlefield/i,
  },
  {
    id: 'lifegain',
    label: 'Lifegain & Drain',
    commanderRe: /whenever you gain life|lifelink|you gain .* life|life total|extort/i,
    cardRe: /whenever you gain life|lifelink|you gain .* life|extort|each opponent loses .* life and you gain/i,
    payoffRe: /whenever you gain life|if you would gain life, you gain twice/i,
  },
  {
    id: 'voltron',
    label: 'Equipment & Voltron',
    commanderRe: /\bequip\b|equipped creature|enchanted creature|commander damage|double strike|exalted|aura|modified/i,
    cardRe: /\bequip\b|equipped creature|enchanted creature|double strike|hexproof|ward|unblockable|can't be blocked|exalted|aura/i,
    payoffRe: /equipped creature|enchanted creature|attach .* equipment|search your library for an (?:equipment|aura)/i,
  },
  {
    id: 'blink',
    label: 'Blink & ETB Value',
    commanderRe: /exile target .* return (?:it|that card) to the battlefield|enters the battlefield|whenever .* enters|flicker|warp|evoke|conjure/i,
    cardRe: /exile (?:target|up to) .* return .* to the battlefield|when .* enters|whenever .* enters|evoke|flicker|blink/i,
    payoffRe: /exile .* return .* to the battlefield|triggers an additional time|when ~ enters|when .* enters, draw|when .* enters, create/i,
  },
  {
    id: 'stompy',
    label: 'Big Mana & Stompy',
    commanderRe: /power \d+ or greater|mana value \d+ or greater|ferocious|trample|haste|fight|mana pool|add \{[wubrgc]\}\{[wubrgc]\}/i,
    cardRe: /power [4-9] or greater|mana value [4-9] or greater|trample|haste|fight|double|add \{[wubrgc]\}\{[wubrgc]\}|creatures you control have trample/i,
    payoffRe: /whenever a creature (?:you control )?with power 4 or greater|creatures you control have trample and haste|power equal to/i,
  },
  {
    id: 'discard',
    label: 'Discard, Wheels & Madness',
    commanderRe: /whenever (?:you|a player|an opponent) discards?|madness|cycling|connive|wheel|discard your hand/i,
    cardRe: /discard|madness|cycling|connive|draw .* then discard|each player discards/i,
    payoffRe: /whenever (?:you|a player|an opponent) discards?|each player discards their hand and draws/i,
  },
  {
    id: 'combat',
    label: 'Combat & Aggro',
    commanderRe: /whenever (?:one or more )?creatures? (?:you control )?attacks?|additional combat phase|attacking creature|goad|raid|battle cry|menace|first strike|double strike|exert|myriad/i,
    cardRe: /whenever .* attacks|additional combat phase|attacking creature|goad|raid|battle cry|menace|double strike|haste|can't block/i,
    payoffRe: /additional combat phase|whenever one or more creatures you control deal combat damage|attacking creatures you control get \+/i,
  },
  {
    id: 'exile',
    label: 'Cast From Exile / Impulse',
    commanderRe: /cast .* from exile|from anywhere other than your hand|cascade|discover|foretell|plot|suspend|adventure|impulse/i,
    cardRe: /exile the top .* you may (?:play|cast)|from exile|cascade|discover|foretell|plot|suspend|adventure|from anywhere other than your hand/i,
    payoffRe: /whenever you cast a spell from exile|from anywhere other than your hand|cascade|discover/i,
  },
  {
    id: 'control',
    label: 'Control, Flash & Tempo',
    commanderRe: /counter target|during each opponent's turn|flash|opponents can't|tap target|stun counter|return target .* to its owner's hand/i,
    cardRe: /counter target|flash|opponents can't|stun counter|tap target|return target .* to its owner's hand|draw .* on an opponent's turn/i,
    payoffRe: /whenever you cast a spell during an opponent's turn|counter target|spells you cast have flash/i,
  },
  {
    id: 'legendary',
    label: 'Legends & Historic',
    commanderRe: /\blegendary\b.*\b(?:spell|creature|permanent)\b|historic|ring tempts/i,
    cardRe: /\blegendary\b|historic|saga|ring tempts/i,
    payoffRe: /whenever you cast a (?:legendary|historic) spell|legendary creatures you control/i,
  },
  {
    id: 'energy-poison',
    label: 'Counters, Energy & Poison',
    commanderRe: /\{e\}|energy counter|poison counter|toxic|infect|proliferate|oil counter|experience counter|charge counter|rad counter/i,
    cardRe: /\{e\}|energy counter|poison counter|toxic|infect|proliferate|oil counter|charge counter|rad counter/i,
    payoffRe: /proliferate|poison counter|\{e\}\{e\}|toxic \d/i,
  },
];

// Common MTG creature tribes (lowercased) for automatic Kindred / Tribal detection
const KNOWN_TRIBES = new Set<string>([
  'advisor', 'ally', 'angel', 'ape', 'artificer', 'assassin', 'avatar', 'bat', 'bear', 'beast',
  'berserker', 'bird', 'boar', 'cat', 'centaur', 'cleric', 'construct', 'crab', 'demon', 'devil',
  'dinosaur', 'dog', 'dragon', 'drake', 'druid', 'dwarf', 'eldrazi', 'elemental', 'elephant',
  'elf', 'faerie', 'fox', 'frog', 'fungus', 'giant', 'gnoll', 'gnome', 'goblin', 'god', 'golem',
  'gorgon', 'griffin', 'halfling', 'horror', 'horse', 'human', 'hydra', 'illusion', 'imp',
  'insect', 'kavu', 'kithkin', 'knight', 'kobold', 'kor', 'kraken', 'leviathan', 'lizard',
  'merfolk', 'minotaur', 'monk', 'mouse', 'mutant', 'myr', 'naga', 'necromancer', 'nightmare',
  'ninja', 'noble', 'octopus', 'ogre', 'ooze', 'orc', 'otter', 'pegasus', 'phoenix', 'phyrexian',
  'pirate', 'plant', 'praetor', 'rabbit', 'raccoon', 'rat', 'rebel', 'rhino', 'rogue', 'samurai',
  'saproling', 'satyr', 'scarecrow', 'scout', 'serpent', 'shade', 'shaman', 'shapeshifter',
  'shark', 'skeleton', 'sliver', 'snake', 'soldier', 'sorcerer', 'sphinx', 'spider', 'spirit',
  'squirrel', 'thopter', 'tiefling', 'treefolk', 'troll', 'turtle', 'tyranid', 'unicorn',
  'vampire', 'vedalken', 'viashino', 'wall', 'warlock', 'warrior', 'werewolf', 'whale', 'wizard',
  'wolf', 'wurm', 'zombie',
]);

// Singular/plural regex map for matching tribal mentions in oracle text
function pluralizeTribe(tribe: string): string {
  if (tribe === 'elf') return 'el(?:f|ves)';
  if (tribe === 'wolf') return 'wol(?:f|ves)';
  if (tribe === 'werewolf') return 'werewol(?:f|ves)';
  if (tribe === 'dwarf') return 'dwar(?:f|ves)';
  if (tribe === 'fungus') return 'fung(?:us|i)';
  if (tribe === 'mouse') return '(?:mouse|mice)';
  if (tribe === 'ally') return 'all(?:y|ies)';
  if (tribe === 'faerie') return 'faeries?';
  if (tribe === 'sphinx') return 'sphinx(?:es)?';
  if (tribe === 'fox') return 'fox(?:es)?';
  if (tribe === 'octopus') return 'octopus(?:es)?';
  if (tribe === 'eldrazi' || tribe === 'samurai' || tribe === 'ninja' || tribe === 'kor' || tribe === 'myr') {
    return tribe;
  }
  return `${tribe}s?`;
}

// High-impact Commander staples that lift deck consistency in any matching colors
const COMMANDER_STAPLES = new Set<string>([
  'sol ring', 'arcane signet', 'command tower', 'exotic orchard', 'fabled passage',
  'swords to plowshares', 'path to exile', 'generous gift', 'teferi\'s protection', 'smothering tithe',
  'rhystic study', 'mystic remora', 'cyclonic rift', 'counterspell', 'swan song', 'arcane denial', 'pongify', 'rapid hybridization', 'fierce guardianship', 'an offer you can\'t refuse',
  'demonic tutor', 'vampiric tutor', 'dark ritual', 'feed the swarm', 'toxic deluge', 'deadly rollick', 'black market connections', 'phyrexian arena', 'reanimate', 'animate dead',
  'chaos warp', 'blasphemous act', 'jeska\'s will', 'deflecting swat', 'vandalblast', 'faithless looting', 'dockside extortionist', 'gamble', 'abrade',
  'cultivate', 'kodama\'s reach', 'rampant growth', 'farseek', 'nature\'s lore', 'three visits', 'birds of paradise', 'llanowar elves', 'elvish mystic', 'beast within', 'heroic intervention', 'eternal witness', 'sylvan library', 'worldy tutor', 'worldly tutor', 'crop rotation', 'craterhoof behemoth',
  'swiftfoot boots', 'lightning greaves', 'skullclamp', 'thought vessel', 'fellwar stone', 'mind stone', 'chromatic lantern', 'wayfarer\'s bauble', 'relinquary tower', 'reliquary tower', 'bojuka bog', 'rogue\'s passage', 'ancient tomb', 'the one ring',
  'farewell', 'wrath of god', 'damnation', 'austere command', 'vandalblast', 'assassin\'s trophy', 'anguished unmaking', 'despark', 'dovin\'s veto', 'growth spiral', 'expressive iteration', 'boros charm', 'rakdos charm', 'golgari charm',
]);

// Tapped-land penalty detector (so basics/untapped duals are preferred over too many slow taplands)
function isSlowTappedLand(card: CardData): boolean {
  const text = (card.oracleText || '').toLowerCase();
  if (!/(?:enters|enters the battlefield) tapped/i.test(text)) return false;
  // Conditional untapped lands (shocks, checks, fast, slow, crowd/bond, reveal, verge) are MUCH better!
  if (/unless|pay 2 life|if you control|two or more opponents|two or fewer|reveal a/i.test(text)) {
    return false;
  }
  return true;
}

export function classifyBuilderCardRoles(card: CardData): Set<CardRole> {
  const roles = new Set<CardRole>();
  const type = (card.typeLine || '').toLowerCase();
  const text = (card.oracleText || '').toLowerCase();
  const frontType = type.split(' // ')[0];

  if (frontType.includes('land')) {
    roles.add('land');
    return roles;
  }

  // Ramp
  if (
    /search your library for (?:a|an|up to|any)[^.]*(?:land|forest|plains|island|swamp|mountain)/i.test(text) ||
    /you may play an additional land/i.test(text) ||
    (/\{t\}: add \{/i.test(text) && (card.cmc || 0) <= 4) ||
    /create (?:a|an|two|three|x|\d+) tapped? treasure/i.test(text) ||
    /spells you cast cost \{\d+\} less/i.test(text) ||
    /add \{[wubrgc]\}\{[wubrgc]\}/i.test(text)
  ) {
    roles.add('ramp');
  }

  // Card Draw / Card Advantage
  if (
    /draw (?:a|two|three|four|five|x|that many|\d+) cards?/i.test(text) ||
    /draw cards equal to/i.test(text) ||
    /exile the top .* you may (?:play|cast)/i.test(text) ||
    /reveal the top .* put .* into your hand/i.test(text) ||
    /look at the top .* put .* into your hand/i.test(text) ||
    /investigate/i.test(text)
  ) {
    roles.add('draw');
  }

  // Board Wipes
  if (
    /(?:destroy|exile) all (?:creatures|artifacts|enchantments|nonland permanents|permanents)/i.test(text) ||
    /all creatures get -[3-9]\/-[3-9]|all creatures get -x\/-x/i.test(text) ||
    /return all (?:creatures|nonland permanents) to their owners' hands/i.test(text) ||
    /each player sacrifices (?:all|two|three|half)/i.test(text) ||
    /deals? (?:[4-9]|1[0-9]|x) damage to each creature/i.test(text)
  ) {
    roles.add('wipe');
  }

  // Targeted Removal
  if (
    /(?:destroy|exile) target (?:creature|artifact|enchantment|permanent|nonland permanent|planeswalker)/i.test(text) ||
    /target creature gets -\d+\/-\d+|deals? \d+ damage to target|fight target creature|return target (?:nonland |creature |artifact |enchantment )?permanent to its owner's hand/i.test(text) ||
    /target opponent sacrifices a creature/i.test(text)
  ) {
    roles.add('removal');
  }

  // Protection / Counterspells
  if (
    /counter target (?:spell|noncreature|instant|sorcery|creature|activated)/i.test(text) ||
    /(?:gains?|have) (?:hexproof|indestructible|shroud|protection from)/i.test(text) ||
    /phases? out/i.test(text) ||
    /prevent all (?:combat )?damage/i.test(text) ||
    /exile target creature you control, then return it/i.test(text)
  ) {
    roles.add('protection');
  }

  // Tutors (non-land)
  if (
    /search your library for a (?:card|creature|artifact|enchantment|instant|sorcery|equipment|aura)/i.test(text) &&
    !/search your library for (?:a|an|up to|any)[^.]*(?:basic )?land/i.test(text)
  ) {
    roles.add('tutor');
  }

  // Finishers / Wincons
  if (
    /creatures you control get \+[2-9]\/\+[2-9]|creatures you control get \+x\/\+x/i.test(text) ||
    /you win the game/i.test(text) ||
    /additional combat phase|take an extra turn/i.test(text) ||
    /double (?:the damage|combat damage)/i.test(text) ||
    ((card.cmc || 0) >= 6 && frontType.includes('creature'))
  ) {
    roles.add('finisher');
  }

  return roles;
}

function extractSubtypes(typeLine: string): string[] {
  const parts = (typeLine || '').split(' // ');
  const out = new Set<string>();
  for (const face of parts) {
    const dashIdx = face.indexOf('—');
    const sepIdx = dashIdx !== -1 ? dashIdx : face.indexOf(' - ');
    if (sepIdx === -1) continue;
    const sub = face.slice(sepIdx + 1).toLowerCase();
    for (const token of sub.split(/[^a-z]+/)) {
      if (token && KNOWN_TRIBES.has(token)) {
        out.add(token);
      }
    }
  }
  return [...out];
}

export interface CommanderProfile {
  card: CardData;
  colorIdentity: string[];
  themes: SynergyThemeDef[];
  explicitTribes: string[]; // Tribes explicitly referenced in commander's oracle text!
  ownTribes: string[]; // Commander's own creature subtypes
  keywords: string[];
}

const KEYWORD_SYNERGY_HINTS = [
  'flying', 'deathtouch', 'lifelink', 'menace', 'trample', 'haste', 'vigilance',
  'first strike', 'double strike', 'flash', 'hexproof', 'ward', 'indestructible',
  'mill', 'scry', 'surveil', 'proliferate', 'treasure', 'food', 'clue', 'blood',
  'goad', 'monarch', 'dungeon', 'initiative', 'crime', 'outlaw', 'historic',
  'mutate', 'morph', 'manifest', 'vehicles', 'planeswalker', 'saga', 'snow',
  'draw your second card', 'top of your library', 'activated abilities', 'tap', 'untap',
];

export function analyzeCommanderProfile(card: CardData): CommanderProfile {
  const text = `${card.name}\n${card.typeLine}\n${card.oracleText || ''}`;
  const oracle = (card.oracleText || '').toLowerCase();

  const themes = SYNERGY_THEMES.filter((t) => t.commanderRe.test(text));
  const ownTribes = extractSubtypes(card.typeLine || '');
  const explicitTribes: string[] = [];

  for (const tribe of KNOWN_TRIBES) {
    const re = new RegExp(`\\b${pluralizeTribe(tribe)}\\b`, 'i');
    if (re.test(oracle)) {
      explicitTribes.push(tribe);
    }
  }

  const keywords = KEYWORD_SYNERGY_HINTS.filter((kw) => oracle.includes(kw));

  return {
    card,
    colorIdentity: (card.colorIdentity || []).map((c) => c.toUpperCase()),
    themes,
    explicitTribes,
    ownTribes,
    keywords,
  };
}

export interface OwnedPoolItem {
  card: CardData;
  availableQty: number;
  ownedQty: number;
}

/**
 * Extract the physical card pool according to the chosen pool mode:
 * - 'all-owned': Every owned physical card in your collection
 * - 'unused-only': Owned physical cards NOT currently slotted into any Physical Commander deck
 * - 'physical-decks': All physical cards currently placed in your Physical Commander decks
 */
export function buildOwnedCardPool(
  collection: Record<string, CollectionEntry>,
  decks: CommanderDeck[],
  poolMode: BuilderCardPoolMode
): OwnedPoolItem[] {
  const byPrintingId = new Map<string, OwnedPoolItem>();

  if (poolMode === 'physical-decks') {
    const physicalDecks = decks.filter((d) => getDeckKind(d) === 'collection');
    for (const deck of physicalDecks) {
      for (const entry of deck.cards) {
        if (entry.isMaybeboard || !entry.card?.id) continue;
        const prev = byPrintingId.get(entry.card.id);
        const colEntry = collection[entry.card.id];
        const colQty = colEntry ? (colEntry.quantity || 0) + (colEntry.foilQuantity || 0) : entry.quantity;
        if (prev) {
          prev.availableQty += entry.quantity;
          prev.ownedQty = Math.max(prev.ownedQty, colQty);
        } else {
          byPrintingId.set(entry.card.id, {
            card: entry.card,
            availableQty: entry.quantity,
            ownedQty: Math.max(entry.quantity, colQty),
          });
        }
      }
    }
    return [...byPrintingId.values()];
  }

  const used = poolMode === 'unused-only' ? computeUsedInRealDecks(decks) : null;

  for (const entry of Object.values(collection)) {
    const owned = (entry.quantity || 0) + (entry.foilQuantity || 0);
    if (owned <= 0 || !entry.card?.id) continue;
    const usedQty = used ? used.byPrintingId.get(entry.card.id) || 0 : 0;
    const available = Math.max(0, owned - usedQty);
    if (available <= 0) continue;
    byPrintingId.set(entry.card.id, {
      card: entry.card,
      availableQty: available,
      ownedQty: owned,
    });
  }

  return [...byPrintingId.values()];
}

/** Deduplicate non-basic owned cards by oracleId/name, preferring highest available qty / best printing. */
function deduplicateOwnedPool(pool: OwnedPoolItem[]): {
  uniqueNonBasics: OwnedPoolItem[];
  basicLandsByColor: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', OwnedPoolItem[]>;
} {
  const byCanonical = new Map<string, OwnedPoolItem>();
  const basicLandsByColor: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', OwnedPoolItem[]> = {
    W: [],
    U: [],
    B: [],
    R: [],
    G: [],
    C: [],
  };

  for (const item of pool) {
    const c = item.card;
    if (c.commanderLegal !== 'legal') continue;

    if (isBasicLand(c)) {
      const nameLow = c.name.toLowerCase();
      if (nameLow.includes('plains')) basicLandsByColor.W.push(item);
      else if (nameLow.includes('island')) basicLandsByColor.U.push(item);
      else if (nameLow.includes('swamp')) basicLandsByColor.B.push(item);
      else if (nameLow.includes('mountain')) basicLandsByColor.R.push(item);
      else if (nameLow.includes('forest')) basicLandsByColor.G.push(item);
      else basicLandsByColor.C.push(item);
      continue;
    }

    const key = c.oracleId || c.name.toLowerCase();
    const existing = byCanonical.get(key);
    if (!existing) {
      byCanonical.set(key, { ...item });
    } else {
      existing.availableQty += item.availableQty;
      existing.ownedQty += item.ownedQty;
      // Prefer full-art / higher-priced / newer printing as display printing
      const existingScore = (existing.card.fullArt ? 2 : 0) + (existing.card.priceUsd || 0) * 0.01;
      const newScore = (c.fullArt ? 2 : 0) + (c.priceUsd || 0) * 0.01;
      if (newScore > existingScore) {
        existing.card = c;
      }
    }
  }

  // Sort basic land printings by available quantity desc (preferring full-art ties)
  for (const code of ['W', 'U', 'B', 'R', 'G', 'C'] as const) {
    basicLandsByColor[code].sort(
      (a, b) =>
        b.availableQty - a.availableQty ||
        (b.card.fullArt ? 1 : 0) - (a.card.fullArt ? 1 : 0)
    );
  }

  return { uniqueNonBasics: [...byCanonical.values()], basicLandsByColor };
}

export interface ScoredCandidate {
  card: CardData;
  availableQty: number;
  roles: Set<CardRole>;
  score: number;
  synergyScore: number;
  reasons: string[];
  matchedThemeIds: string[];
}

function scoreCardForCommander(
  item: OwnedPoolItem,
  profile: CommanderProfile,
  activeThemes: SynergyThemeDef[],
  poolSecondaryThemeIds: Set<string>,
  focusThemeId?: string | null
): ScoredCandidate {
  const card = item.card;
  const roles = classifyBuilderCardRoles(card);
  const nameLow = card.name.toLowerCase();
  const typeLow = (card.typeLine || '').toLowerCase();
  const oracleLow = (card.oracleText || '').toLowerCase();
  const fullText = `${card.name}\n${card.typeLine}\n${card.oracleText || ''}`;

  let score = 10; // baseline playable score
  let synergyScore = 0;
  const reasons: string[] = [];
  const matchedThemeIds: string[] = [];

  // 1. Direct Commander Theme / Archetype Synergy
  for (const theme of activeThemes) {
    const isFocus = focusThemeId && theme.id === focusThemeId;
    const mult = isFocus ? 1.45 : 1.0;
    if (theme.payoffRe && theme.payoffRe.test(fullText)) {
      const pts = Math.round(28 * mult);
      score += pts;
      synergyScore += pts;
      matchedThemeIds.push(theme.id);
      reasons.push(theme.label);
    } else if (theme.cardRe.test(fullText)) {
      const pts = Math.round(17 * mult);
      score += pts;
      synergyScore += pts;
      matchedThemeIds.push(theme.id);
      reasons.push(theme.label);
    }
  }

  // 2. Tribal / Kindred Synergy
  const cardSubtypes = extractSubtypes(card.typeLine || '');
  const isChangeling = oracleLow.includes('changeling');

  if (profile.explicitTribes.length > 0) {
    const hitTribe = profile.explicitTribes.find(
      (tr) => isChangeling || cardSubtypes.includes(tr) || new RegExp(`\\b${pluralizeTribe(tr)}\\b`, 'i').test(oracleLow)
    );
    if (hitTribe) {
      const isTribalPayoff = new RegExp(`\\b${pluralizeTribe(hitTribe)}\\b`, 'i').test(oracleLow);
      const pts = isTribalPayoff ? 34 : 24;
      score += pts;
      synergyScore += pts;
      reasons.push(`${hitTribe[0].toUpperCase()}${hitTribe.slice(1)} Tribal`);
    }
  } else if (profile.ownTribes.length > 0) {
    // Soft tribal bonus if card is a tribal lord/payoff matching commander's own creature type
    const lordTribe = profile.ownTribes.find((tr) =>
      new RegExp(`(?:other )?${pluralizeTribe(tr)} (?:creatures )?you control`, 'i').test(oracleLow)
    );
    if (lordTribe) {
      score += 20;
      synergyScore += 20;
      reasons.push(`${lordTribe[0].toUpperCase()}${lordTribe.slice(1)} Synergy`);
    }
  }

  // 3. Direct Keyword / Mechanic Overlap
  let kwHits = 0;
  for (const kw of profile.keywords) {
    if (oracleLow.includes(kw)) {
      kwHits++;
      if (kwHits <= 2) {
        score += 7;
        synergyScore += 7;
      }
    }
  }
  if (kwHits > 0 && reasons.length === 0) {
    reasons.push('Commander Mechanic');
  }

  // 4. Cross-Deck Pool Cohesion Bonus (rewards cards that synergize with the strongest secondary cluster in your pool)
  for (const secId of poolSecondaryThemeIds) {
    if (matchedThemeIds.includes(secId)) continue;
    const secTheme = SYNERGY_THEMES.find((t) => t.id === secId);
    if (secTheme && secTheme.cardRe.test(fullText)) {
      const pts = secTheme.payoffRe && secTheme.payoffRe.test(fullText) ? 14 : 8;
      score += pts;
      synergyScore += pts;
      matchedThemeIds.push(secTheme.id);
      if (reasons.length < 2) reasons.push(secTheme.label);
    }
  }

  // 5. Proven Commander Staples & Multi-Role Efficiency
  if (COMMANDER_STAPLES.has(nameLow)) {
    score += 16;
    if (reasons.length < 2) reasons.push('Commander Staple');
  }

  if (roles.has('ramp')) score += 7;
  if (roles.has('draw')) score += 7;
  if (roles.has('removal')) score += 6;
  if (roles.has('wipe')) score += 7;
  if (roles.has('protection')) score += 5;
  if (roles.has('tutor')) score += 11;

  // 6. Mana Curve & Card Quality Heuristics
  const mv = card.cmc || 0;
  if (!roles.has('land')) {
    if (mv >= 1 && mv <= 3) score += 6;
    else if (mv === 4) score += 3;
    else if (mv >= 7) score -= 5;

    // Subtle quality tie-breaker (prefers impactful Rares/Mythics over bulk vanilla draft chaff)
    if (card.rarity === 'mythic') score += 5;
    else if (card.rarity === 'rare') score += 3.5;
    else if (card.rarity === 'uncommon') score += 1;

    if ((card.priceUsd || 0) >= 10) score += 5;
    else if ((card.priceUsd || 0) >= 3) score += 3;
    else if ((card.priceUsd || 0) >= 1) score += 1.5;

    // Penalize pure vanilla creatures with no oracle text & no tribal match
    if (typeLow.includes('creature') && oracleLow.trim().length === 0 && synergyScore === 0) {
      score -= 14;
    }
  } else {
    // Non-basic land scoring: love multi-color fixing & utility lands!
    const producesMulti =
      /add one mana of any color/i.test(oracleLow) ||
      (oracleLow.match(/\{[wubrg]\}/g) || []).length >= 2 ||
      /search your library for a .* (?:plains|island|swamp|mountain|forest|basic land)/i.test(oracleLow);

    if (nameLow === 'command tower' || nameLow === 'exotic orchard') {
      score += 36;
      reasons.unshift('Premium Fixing');
    } else if (producesMulti) {
      score += isSlowTappedLand(card) ? 14 : 28;
      reasons.unshift(isSlowTappedLand(card) ? 'Color Fixing (Tapped)' : 'Untapped Fixing');
    } else if (synergyScore > 0) {
      score += 18;
    } else {
      score += isSlowTappedLand(card) ? 2 : 10;
      if (reasons.length === 0) reasons.push('Utility Land');
    }
  }

  return {
    card,
    availableQty: item.availableQty,
    roles,
    score: Math.round(score * 10) / 10,
    synergyScore: Math.round(synergyScore * 10) / 10,
    reasons: reasons.slice(0, 3),
    matchedThemeIds,
  };
}

export interface CommanderRecommendation {
  card: CardData;
  colorIdentity: string[];
  detectedThemes: string[];
  explicitTribes: string[];
  eligibleNonLandCount: number;
  eligibleLandCount: number;
  synergyCardCount: number;
  recommendationScore: number; // 0..100 display rating
  canFill100: boolean;
}

/**
 * Scan the user's owned card pool, find all legal Commanders they own, and rank them
 * by how strongly the rest of their owned physical cards synergize with each Commander!
 */
export function rankOwnedCommanders(
  pool: OwnedPoolItem[]
): CommanderRecommendation[] {
  const { uniqueNonBasics, basicLandsByColor } = deduplicateOwnedPool(pool);

  const commanderCandidates = uniqueNonBasics.filter((item) => {
    const c = item.card;
    const t = (c.typeLine || '').toLowerCase();
    // Exclude solo Backgrounds (they require a "Choose a Background" commander)
    if (t.includes('background') && !t.includes('creature')) return false;
    return canBeCommander(c);
  });

  const recs: CommanderRecommendation[] = [];

  for (const cmdItem of commanderCandidates) {
    const cmd = cmdItem.card;
    const profile = analyzeCommanderProfile(cmd);
    const id = profile.colorIdentity;
    const cmdNameLow = cmd.name.toLowerCase();

    const legalNonLands: OwnedPoolItem[] = [];
    let legalNonBasicLands = 0;

    for (const item of uniqueNonBasics) {
      if (item.card.id === cmd.id || item.card.name.toLowerCase() === cmdNameLow) continue;
      if (!isCardWithinColorIdentity(item.card, id)) continue;
      if (getPrimaryCardType(item.card.typeLine) === 'Lands') {
        legalNonBasicLands++;
      } else {
        legalNonLands.push(item);
      }
    }

    // Count owned basic lands matching color identity
    const colorKeys = (id.length > 0 ? id : ['C']).filter((k): k is 'W' | 'U' | 'B' | 'R' | 'G' | 'C' =>
      ['W', 'U', 'B', 'R', 'G', 'C'].includes(k)
    );
    const ownedBasicCount = colorKeys.reduce(
      (sum, ck) => sum + basicLandsByColor[ck].reduce((s, b) => s + b.availableQty, 0),
      0
    );

    const activeThemes = profile.themes.length > 0 ? profile.themes : [];
    const emptySec = new Set<string>();
    let synergyHits = 0;
    let totalSynergyPts = 0;
    let roleCoverage = 0;
    const seenRoles = new Set<CardRole>();

    for (const item of legalNonLands) {
      const sc = scoreCardForCommander(item, profile, activeThemes, emptySec);
      if (sc.synergyScore >= 14) {
        synergyHits++;
        totalSynergyPts += Math.min(35, sc.synergyScore);
      }
      for (const r of sc.roles) seenRoles.add(r);
    }
    roleCoverage = seenRoles.size;

    // Pool depth: can we fill 63 non-land slots?
    const depthRatio = Math.min(1, legalNonLands.length / 63);
    const synergyDensity = Math.min(1, synergyHits / 32);
    const avgSynergyQuality = synergyHits > 0 ? Math.min(1, totalSynergyPts / (synergyHits * 26)) : 0;
    const roleRatio = Math.min(1, roleCoverage / 5);

    const rawScore =
      depthRatio * 42 +
      synergyDensity * 36 +
      avgSynergyQuality * 14 +
      roleRatio * 8;

    const detectedThemes = [
      ...profile.explicitTribes.map((tr) => `${tr[0].toUpperCase()}${tr.slice(1)} Tribal`),
      ...profile.themes.map((t) => t.label),
    ].slice(0, 3);

    recs.push({
      card: cmd,
      colorIdentity: id,
      detectedThemes,
      explicitTribes: profile.explicitTribes,
      eligibleNonLandCount: legalNonLands.length,
      eligibleLandCount: legalNonBasicLands + ownedBasicCount,
      synergyCardCount: synergyHits,
      recommendationScore: Math.max(1, Math.min(99, Math.round(rawScore))),
      canFill100: legalNonLands.length >= 60,
    });
  }

  return recs.sort(
    (a, b) =>
      b.recommendationScore - a.recommendationScore ||
      b.synergyCardCount - a.synergyCardCount ||
      b.eligibleNonLandCount - a.eligibleNonLandCount
  );
}

export interface BuiltDeckCard {
  entry: DeckCardEntry;
  group:
    | 'Commander'
    | 'Core Synergy'
    | 'Ramp'
    | 'Card Draw'
    | 'Removal & Wipes'
    | 'Protection'
    | 'Lands';
  synergyScore: number;
  reasons: string[];
  isPaddedBasic?: boolean;
}

export interface BuiltWhatIfDeckResult {
  commander: CardData;
  colorIdentity: string[];
  cards: DeckCardEntry[];
  detailedCards: BuiltDeckCard[];
  detectedThemes: string[];
  secondaryThemes: string[];
  totalCards: number;
  nonLandCount: number;
  landCount: number;
  synergyScore: number; // 0..100 overall deck cohesion score
  avgCmc: number;
  estimatedValue: number;
  roleCounts: {
    lands: number;
    ramp: number;
    draw: number;
    removal: number;
    wipes: number;
    protection: number;
    synergyPieces: number;
  };
  paddedBasicCount: number;
  warnings: string[];
}

export interface BuildWhatIfOptions {
  targetLands?: number; // default 36
  focusThemeId?: string | null;
  padBasicLands?: boolean; // default true (pads using owned basic printings if short on basic copies)
  excludedCardIds?: Set<string>;
}

/**
 * Construct a complete, balanced, synergistic 100-card What-If Commander deck
 * directly from the user's owned physical card pool!
 */
export function buildSynergisticWhatIfDeck(
  commander: CardData,
  pool: OwnedPoolItem[],
  options: BuildWhatIfOptions = {}
): BuiltWhatIfDeckResult {
  const targetLands = Math.max(30, Math.min(42, options.targetLands ?? 36));
  const targetNonLands = 99 - targetLands;
  const padBasicLands = options.padBasicLands ?? true;
  const excludedIds = options.excludedCardIds ?? new Set<string>();

  const profile = analyzeCommanderProfile(commander);
  const colorId = profile.colorIdentity;
  const cmdNameLow = commander.name.toLowerCase();
  const { uniqueNonBasics, basicLandsByColor } = deduplicateOwnedPool(pool);

  // Build active theme list (commander's detected themes + optional user override focus theme)
  const activeThemeMap = new Map<string, SynergyThemeDef>();
  for (const t of profile.themes) activeThemeMap.set(t.id, t);
  if (options.focusThemeId) {
    const forced = SYNERGY_THEMES.find((t) => t.id === options.focusThemeId);
    if (forced) activeThemeMap.set(forced.id, forced);
  }
  const activeThemes = [...activeThemeMap.values()];

  // Filter legal owned pool for this commander's color identity
  const legalNonLandItems: OwnedPoolItem[] = [];
  const legalNonBasicLandItems: OwnedPoolItem[] = [];

  for (const item of uniqueNonBasics) {
    const c = item.card;
    if (c.id === commander.id || c.name.toLowerCase() === cmdNameLow) continue;
    if (excludedIds.has(c.id)) continue;
    if (!isCardWithinColorIdentity(c, colorId)) continue;
    if (getPrimaryCardType(c.typeLine) === 'Lands') {
      legalNonBasicLandItems.push(item);
    } else {
      legalNonLandItems.push(item);
    }
  }

  // Pass 1: Detect the densest secondary synergy clusters in the user's ACTUAL owned pool!
  // (Crucial when a commander is a flexible value engine or multi-color goodstuff commander)
  const themeDensity = new Map<string, number>();
  for (const item of legalNonLandItems) {
    const txt = `${item.card.name}\n${item.card.typeLine}\n${item.card.oracleText || ''}`;
    for (const theme of SYNERGY_THEMES) {
      if (activeThemeMap.has(theme.id)) continue;
      if (theme.payoffRe && theme.payoffRe.test(txt)) {
        themeDensity.set(theme.id, (themeDensity.get(theme.id) || 0) + 2);
      } else if (theme.cardRe.test(txt)) {
        themeDensity.set(theme.id, (themeDensity.get(theme.id) || 0) + 1);
      }
    }
  }
  const topSecondaryIds = [...themeDensity.entries()]
    .filter(([, count]) => count >= 8)
    .sort((a, b) => b[1] - a[1])
    .slice(0, activeThemes.length === 0 ? 2 : 1)
    .map(([id]) => id);
  const secondarySet = new Set(topSecondaryIds);

  // Pass 2: Score every legal owned non-land & non-basic land!
  const scoredNonLands = legalNonLandItems
    .map((item) =>
      scoreCardForCommander(item, profile, activeThemes, secondarySet, options.focusThemeId)
    )
    .sort((a, b) => b.score - a.score || (a.card.cmc || 0) - (b.card.cmc || 0));

  const scoredNonBasicLands = legalNonBasicLandItems
    .map((item) =>
      scoreCardForCommander(item, profile, activeThemes, secondarySet, options.focusThemeId)
    )
    .sort((a, b) => b.score - a.score);

  // Step A: Fill Commander Role Skeleton (Ramp, Draw, Removal, Wipes, Protection) using highest-synergy cards!
  const chosenIds = new Set<string>();
  const chosenNonLands: { cand: ScoredCandidate; group: BuiltDeckCard['group'] }[] = [];

  const roleQuotas: {
    role: CardRole;
    target: number;
    group: BuiltDeckCard['group'];
    maxMv?: number;
  }[] = [
    { role: 'ramp', target: 10, group: 'Ramp', maxMv: 4 },
    { role: 'draw', target: 10, group: 'Card Draw', maxMv: 5 },
    { role: 'wipe', target: 3, group: 'Removal & Wipes' },
    { role: 'removal', target: 8, group: 'Removal & Wipes', maxMv: 5 },
    { role: 'protection', target: 4, group: 'Protection', maxMv: 4 },
  ];

  const countChosenWithRole = (role: CardRole) =>
    chosenNonLands.filter((x) => x.cand.roles.has(role)).length;

  for (const q of roleQuotas) {
    const candidates = scoredNonLands.filter(
      (c) =>
        !chosenIds.has(c.card.id) &&
        c.roles.has(q.role) &&
        (q.maxMv === undefined || (c.card.cmc || 0) <= q.maxMv)
    );
    for (const cand of candidates) {
      if (chosenNonLands.length >= targetNonLands) break;
      if (countChosenWithRole(q.role) >= q.target) break;
      chosenIds.add(cand.card.id);
      chosenNonLands.push({ cand, group: q.group });
    }
  }

  // Step B: Fill remaining non-land slots with top Synergy Engine & Curve-Balanced cards!
  let highMvCount = chosenNonLands.filter((x) => (x.cand.card.cmc || 0) >= 5).length;
  const MAX_HIGH_MV = 12;

  const pickRemaining = (enforceCurveCap: boolean) => {
    for (const cand of scoredNonLands) {
      if (chosenNonLands.length >= targetNonLands) break;
      if (chosenIds.has(cand.card.id)) continue;
      const mv = cand.card.cmc || 0;
      if (enforceCurveCap && mv >= 5 && highMvCount >= MAX_HIGH_MV) continue;

      chosenIds.add(cand.card.id);
      if (mv >= 5) highMvCount++;

      let group: BuiltDeckCard['group'] = 'Core Synergy';
      if (cand.synergyScore < 14) {
        if (cand.roles.has('ramp')) group = 'Ramp';
        else if (cand.roles.has('draw')) group = 'Card Draw';
        else if (cand.roles.has('wipe') || cand.roles.has('removal')) group = 'Removal & Wipes';
        else if (cand.roles.has('protection')) group = 'Protection';
      }
      chosenNonLands.push({ cand, group });
    }
  };

  pickRemaining(true);
  // If curve cap left open slots and we have more owned cards, fill the rest cleanly
  if (chosenNonLands.length < targetNonLands) {
    pickRemaining(false);
  }

  // Step C: Build Color-Proportional Mana Base (Owned Non-Basics + Owned Basic Lands!)
  const chosenLandDetails: BuiltDeckCard[] = [];
  let landSlotsUsed = 0;

  // Cap slow enters-tapped lands at 10 so the mana base stays snappy and responsive
  const maxNonBasics = Math.min(Math.round(targetLands * 0.58), 22);
  let tappedLandsUsed = 0;

  for (const landCand of scoredNonBasicLands) {
    if (landSlotsUsed >= targetLands || chosenLandDetails.length >= maxNonBasics) break;
    const slowTapped = isSlowTappedLand(landCand.card);
    if (slowTapped && tappedLandsUsed >= 10) continue;
    if (slowTapped) tappedLandsUsed++;

    chosenLandDetails.push({
      entry: {
        card: landCand.card,
        quantity: 1,
        category: 'Lands',
        isCommander: false,
        isMaybeboard: false,
      },
      group: 'Lands',
      synergyScore: landCand.synergyScore,
      reasons: landCand.reasons.length > 0 ? landCand.reasons : ['Owned Non-Basic Land'],
    });
    landSlotsUsed++;
  }

  // Calculate colored mana pip share across commander + chosen non-land spells
  const pipCounts: Record<'W' | 'U' | 'B' | 'R' | 'G', number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const allSpells = [commander, ...chosenNonLands.map((x) => x.cand.card)];
  for (const c of allSpells) {
    const cost = c.manaCost || '';
    const matches = cost.match(/\{([^}]+)\}/g) || [];
    for (const token of matches) {
      const inner = token.slice(1, -1).toUpperCase();
      for (const ch of ['W', 'U', 'B', 'R', 'G'] as const) {
        if (inner.includes(ch)) pipCounts[ch]++;
      }
    }
  }

  const remainingLandSlots = Math.max(0, targetLands - landSlotsUsed);
  const deckColors = colorId.filter((c): c is 'W' | 'U' | 'B' | 'R' | 'G' =>
    ['W', 'U', 'B', 'R', 'G'].includes(c)
  );
  const basicColorTargets: { color: 'W' | 'U' | 'B' | 'R' | 'G' | 'C'; count: number }[] = [];

  if (remainingLandSlots > 0) {
    if (deckColors.length === 0) {
      basicColorTargets.push({ color: 'C', count: remainingLandSlots });
    } else {
      const totalPips = deckColors.reduce((s, c) => s + Math.max(1, pipCounts[c]), 0);
      let allocated = 0;
      const raw = deckColors.map((c) => {
        const exact = (Math.max(1, pipCounts[c]) / totalPips) * remainingLandSlots;
        const floor = Math.max(1, Math.floor(exact));
        allocated += floor;
        return { color: c, count: floor, frac: exact - floor };
      });
      // Adjust rounding drift
      while (allocated < remainingLandSlots) {
        raw.sort((a, b) => b.frac - a.frac);
        raw[0].count++;
        raw[0].frac = 0;
        allocated++;
      }
      while (allocated > remainingLandSlots) {
        raw.sort((a, b) => b.count - a.count);
        if (raw[0].count <= 1) break;
        raw[0].count--;
        allocated--;
      }
      for (const r of raw) basicColorTargets.push({ color: r.color, count: r.count });
    }
  }

  let paddedBasicCount = 0;
  const warnings: string[] = [];
  const basicColorNames: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', string> = {
    W: 'Plains',
    U: 'Island',
    B: 'Swamp',
    R: 'Mountain',
    G: 'Forest',
    C: 'Wastes',
  };

  for (const target of basicColorTargets) {
    let needed = target.count;
    const ownedPrintings = basicLandsByColor[target.color] || [];

    // 1. Use actual owned copies across your basic land printings first!
    for (const p of ownedPrintings) {
      if (needed <= 0) break;
      const take = Math.min(needed, p.availableQty);
      if (take <= 0) continue;
      chosenLandDetails.push({
        entry: {
          card: p.card,
          quantity: take,
          category: 'Lands',
          isCommander: false,
          isMaybeboard: false,
        },
        group: 'Lands',
        synergyScore: 0,
        reasons: [`Owned ${basicColorNames[target.color]} (${p.card.setCode})`],
      });
      needed -= take;
      landSlotsUsed += take;
    }

    // 2. If short on scanned basic copies and padBasicLands is ON, top up using an owned printing (if any)
    if (needed > 0 && padBasicLands && ownedPrintings.length > 0) {
      const firstEntry = chosenLandDetails.find(
        (d) => d.entry.card.id === ownedPrintings[0].card.id
      );
      if (firstEntry) {
        firstEntry.entry.quantity += needed;
        firstEntry.isPaddedBasic = true;
        firstEntry.reasons = [
          `+${needed} What-If basic${needed === 1 ? '' : 's'} padded to hit ${targetLands} lands`,
        ];
      } else {
        chosenLandDetails.push({
          entry: {
            card: ownedPrintings[0].card,
            quantity: needed,
            category: 'Lands',
            isCommander: false,
            isMaybeboard: false,
          },
          group: 'Lands',
          synergyScore: 0,
          reasons: [`What-If Basic (${basicColorNames[target.color]})`],
          isPaddedBasic: true,
        });
      }
      paddedBasicCount += needed;
      landSlotsUsed += needed;
      needed = 0;
    }

    if (needed > 0) {
      warnings.push(
        `Missing ${needed} ${basicColorNames[target.color]} in this card pool — add ${basicColorNames[target.color]} to your Collection or inside the What-If deck.`
      );
    }
  }

  // If we still had remaining land slots AND leftover unused non-basic lands, use them as fallback
  if (landSlotsUsed < targetLands) {
    const usedLandIds = new Set(chosenLandDetails.map((d) => d.entry.card.id));
    for (const landCand of scoredNonBasicLands) {
      if (landSlotsUsed >= targetLands) break;
      if (usedLandIds.has(landCand.card.id)) continue;
      usedLandIds.add(landCand.card.id);
      chosenLandDetails.push({
        entry: {
          card: landCand.card,
          quantity: 1,
          category: 'Lands',
          isCommander: false,
          isMaybeboard: false,
        },
        group: 'Lands',
        synergyScore: landCand.synergyScore,
        reasons: ['Additional Owned Land'],
      });
      landSlotsUsed++;
    }
  }

  if (chosenNonLands.length < targetNonLands) {
    warnings.push(
      `Your selected pool has ${chosenNonLands.length} eligible non-land cards in these colors (target ${targetNonLands}). You can top off the remaining ${targetNonLands - chosenNonLands.length} slots inside the What-If deck!`
    );
  }
  if (paddedBasicCount > 0) {
    warnings.push(
      `Padded ${paddedBasicCount} extra basic land copy(ies) using your owned basic printing so the What-If list reaches ${targetLands} lands.`
    );
  }

  // Assemble final DeckCardEntry[] & BuiltDeckCard[]
  const commanderEntry: DeckCardEntry = {
    card: commander,
    quantity: 1,
    category: 'Commander',
    isCommander: true,
    isMaybeboard: false,
  };

  const detailedCards: BuiltDeckCard[] = [
    {
      entry: commanderEntry,
      group: 'Commander',
      synergyScore: 100,
      reasons:
        activeThemes.length > 0
          ? activeThemes.map((t) => t.label).slice(0, 3)
          : profile.explicitTribes.length > 0
            ? profile.explicitTribes.map((tr) => `${tr[0].toUpperCase()}${tr.slice(1)} Tribal`)
            : ['Commander'],
    },
    ...chosenNonLands.map(({ cand, group }) => ({
      entry: {
        card: cand.card,
        quantity: 1,
        category: getPrimaryCardType(cand.card.typeLine),
        isCommander: false,
        isMaybeboard: false,
      },
      group,
      synergyScore: cand.synergyScore,
      reasons: cand.reasons.length > 0 ? cand.reasons : [group],
    })),
    ...chosenLandDetails,
  ];

  const finalCards: DeckCardEntry[] = detailedCards.map((d) => d.entry);
  const totalCards = finalCards.reduce((s, e) => s + e.quantity, 0);
  const nonLandCount = chosenNonLands.length;

  // Compute summary metrics
  let cmcSum = 0;
  let estVal = (commander.priceUsd ?? commander.priceUsdFoil ?? 0);
  let synergyPieces = 0;
  let totalSynPts = 0;
  for (const { cand } of chosenNonLands) {
    cmcSum += cand.card.cmc || 0;
    estVal += cand.card.priceUsd ?? cand.card.priceUsdFoil ?? 0;
    if (cand.synergyScore >= 14) {
      synergyPieces++;
      totalSynPts += Math.min(35, cand.synergyScore);
    }
  }
  for (const l of chosenLandDetails) {
    estVal += (l.entry.card.priceUsd ?? l.entry.card.priceUsdFoil ?? 0) * l.entry.quantity;
  }

  const avgCmc = nonLandCount > 0 ? cmcSum / nonLandCount : 0;
  const roleCounts = {
    lands: landSlotsUsed,
    ramp: countChosenWithRole('ramp'),
    draw: countChosenWithRole('draw'),
    removal: countChosenWithRole('removal'),
    wipes: countChosenWithRole('wipe'),
    protection: countChosenWithRole('protection'),
    synergyPieces,
  };

  // Overall Deck Synergy Score (0..100)
  const synergyFraction = nonLandCount > 0 ? Math.min(1, synergyPieces / Math.min(36, nonLandCount)) : 0;
  const avgSynQuality = synergyPieces > 0 ? Math.min(1, totalSynPts / (synergyPieces * 24)) : 0;
  const roleBalance =
    (Math.min(1, roleCounts.ramp / 8) +
      Math.min(1, roleCounts.draw / 8) +
      Math.min(1, roleCounts.removal / 6) +
      Math.min(1, roleCounts.lands / 34)) /
    4;
  const curveScore = avgCmc <= 3.35 ? 1 : avgCmc <= 3.85 ? 0.8 : 0.6;
  const overallSynergy = Math.max(
    15,
    Math.min(
      99,
      Math.round(synergyFraction * 45 + avgSynQuality * 20 + roleBalance * 25 + curveScore * 10)
    )
  );

  const detectedThemes = [
    ...profile.explicitTribes.map((tr) => `${tr[0].toUpperCase()}${tr.slice(1)} Tribal`),
    ...activeThemes.map((t) => t.label),
  ];
  const secondaryThemes = topSecondaryIds
    .map((id) => SYNERGY_THEMES.find((t) => t.id === id)?.label)
    .filter((x): x is string => Boolean(x));

  return {
    commander,
    colorIdentity: colorId,
    cards: finalCards,
    detailedCards,
    detectedThemes: [...new Set(detectedThemes)].slice(0, 4),
    secondaryThemes,
    totalCards,
    nonLandCount,
    landCount: landSlotsUsed,
    synergyScore: overallSynergy,
    avgCmc,
    estimatedValue: estVal,
    roleCounts,
    paddedBasicCount,
    warnings,
  };
}

/** Convenience: check whether a card can be added via `allowsMultipleCopies` (re-export check) */
export function isMultiCopyCard(card: CardData): boolean {
  return allowsMultipleCopies(card);
}

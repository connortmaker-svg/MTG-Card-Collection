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
  computeDeckStats,
  computeUsedInRealDecks,
  estimateCardSalt,
  getDeckKind,
  getPrimaryCardType,
  isBasicLand,
  isCardWithinColorIdentity,
  isExtraTurnCard,
  isFastManaGameChanger,
  isGameChangerCard,
  isMassLandDenial,
} from './mtg';

export type BuilderCardPoolMode = 'all-owned' | 'unused-only' | 'physical-decks';

export type ColorConstraintMode =
  | 'any'
  | 'mono'
  | 'two-color'
  | 'three-color'
  | 'four-plus'
  | 'colorless';

export type SaltPreference = 'any' | 'low' | 'medium' | 'high';
export type BracketTarget = 'any' | 1 | 2 | 3 | 4 | 5;
export type PowerFocus =
  | 'strongest'
  | 'synergy'
  | 'fast-curve'
  | 'battlecruiser'
  | 'budget'
  | 'high-value';

export interface BuilderOptimizationConfig {
  colorConstraint?: ColorConstraintMode;
  requiredColors?: ('W' | 'U' | 'B' | 'R' | 'G')[];
  bracketTarget?: BracketTarget;
  saltPreference?: SaltPreference;
  powerFocus?: PowerFocus;
  offLimitNames?: Set<string>;
  cardMeta?: Record<string, ArchidektCardMeta>;
}

export function normalizeCardNameKey(name: string): string {
  return (name || '')
    .split(' // ')[0]
    .trim()
    .toLowerCase();
}

export function matchesColorConstraint(
  colorIdentity: string[],
  mode: ColorConstraintMode = 'any',
  requiredColors: ('W' | 'U' | 'B' | 'R' | 'G')[] = []
): boolean {
  const norm = colorIdentity.map((c) => c.toUpperCase()).filter((c) => ['W', 'U', 'B', 'R', 'G'].includes(c));
  const count = norm.length;

  switch (mode) {
    case 'colorless':
      if (count !== 0) return false;
      break;
    case 'mono':
      if (count !== 1) return false;
      break;
    case 'two-color':
      if (count !== 2) return false;
      break;
    case 'three-color':
      if (count !== 3) return false;
      break;
    case 'four-plus':
      if (count < 4) return false;
      break;
    case 'any':
    default:
      break;
  }

  if (requiredColors.length > 0 && mode !== 'colorless') {
    const idSet = new Set(norm);
    // In mono-color mode, if user selected multiple color pips (e.g. W or B), match ANY selected mono color;
    // otherwise require commander to include all selected colors
    if (mode === 'mono' && requiredColors.length > 1) {
      if (!requiredColors.some((rc) => idSet.has(rc))) return false;
    } else {
      if (!requiredColors.every((rc) => idSet.has(rc))) return false;
    }
  }

  return true;
}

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
    cardRe: /\+1\/\+1 counter|proliferate|modular|adapt|evolve|bolster|graft|scavenge|backup|modified/i,
    payoffRe: /put (?:a|two|three|x|\d+) \+1\/\+1 counters?|double the number of [^.\n]* counters?|proliferate|whenever [^.\n]* \+1\/\+1 counter|creatures you control with \+1\/\+1 counters?/i,
  },
  {
    id: 'tokens',
    label: 'Tokens & Go-Wide',
    commanderRe: /\bcreate (?:a|an|two|three|four|x|\d+|that many)[^.\n]*creature token|populate|convoke|myriad|offspring|mobilize|creature tokens? you control/i,
    cardRe: /\bcreate (?:a|an|two|three|four|x|\d+|that many)[^.\n]*creature token|populate|convoke|myriad|offspring|mobilize|creature tokens? you control|creatures you control get \+[1-9]\/|for each creature you control/i,
    payoffRe: /twice that many[^.\n]*tokens?|creatures you control get \+[1-9]\/\+[0-9]|for each creature you control|whenever one or more [^.\n]*tokens? enter|creature tokens? you control/i,
  },
  {
    id: 'aristocrats',
    label: 'Sacrifice & Aristocrats',
    commanderRe: /sacrifice (?:a|another|an|two|x) (?:creature|permanent)|whenever (?:a|another) creature (?:you control )?dies|death trigger|exploit|decayed/i,
    cardRe: /sacrifice (?:a|another|an) (?:creature|permanent)|whenever (?:a|another) creature (?:you control )?dies|each opponent loses \d+ life and you gain|blood artist|exploit|afterlife/i,
    payoffRe: /whenever (?:another )?creature (?:you control )?dies|sacrifice (?:a|another) creature:|each opponent loses \d+ life and you gain/i,
  },
  {
    id: 'graveyard',
    label: 'Graveyard & Reanimator',
    commanderRe: /from (?:your|a) graveyard|mill|reanimate|flashback|unearth|delve|dredge|escape|surveil|descend|delirium|undergrowth|threshold/i,
    cardRe: /from (?:your|a) graveyard|mill (?:a|two|three|four|five|x|\d+)|flashback|unearth|delve|dredge|escape|surveil|descend|delirium|undergrowth|creature cards? in your graveyard|put [^.\n]* into your graveyard from your library/i,
    payoffRe: /return target [^.\n]* card from your graveyard to the battlefield|you may cast [^.\n]* from your graveyard|mill (?:two|three|four|five|\d+)|for each creature card in your graveyard/i,
  },
  {
    id: 'artifacts',
    label: 'Artifacts & Treasures',
    commanderRe: /\bartifacts?\b (?:you control|enter|spell|card|creature)|treasure token|clue token|food token|blood token|powerstone|affinity|improvise|metalcraft|modular|fabricate|craft/i,
    cardRe: /\bartifacts?\b (?:you control|enter|spell|card|creature|cost)|create (?:a|an|two|three|x|\d+)[^.\n]*(?:treasure|clue|food|blood|powerstone|thopter|servo|construct|myr)[^.\n]*token|affinity for artifacts|improvise|metalcraft|modular|fabricate|charge counter/i,
    payoffRe: /whenever an artifact enters|artifacts? you control|for each artifact you control|whenever you cast an artifact spell|artifact spells you cast cost/i,
  },
  {
    id: 'enchantments',
    label: 'Enchantress & Auras',
    commanderRe: /\benchantments?\b (?:you control|enter|spell|card)|\bauras?\b|constellation|eerie|bestow|saga|enchanted creature/i,
    cardRe: /\benchantments?\b (?:you control|enter|spell|card)|constellation|eerie|bestow|enchanted creature|whenever you cast an enchantment|aura card/i,
    payoffRe: /whenever an enchantment enters|whenever you cast an enchantment|for each enchantment you control|constellation|eerie/i,
  },
  {
    id: 'spellslinger',
    label: 'Spellslinger & Prowess',
    commanderRe: /instant or sorcery|noncreature spell|magecraft|prowess|storm|copy target (?:instant|sorcery)|cascade|flashback/i,
    cardRe: /instant or sorcery|noncreature spell|magecraft|prowess|storm|copy target (?:instant|sorcery)|cascade|flashback|rebound|overload/i,
    payoffRe: /whenever you cast an instant or sorcery|whenever you cast a noncreature spell|copy target instant or sorcery|instant and sorcery spells you cast cost/i,
  },
  {
    id: 'landfall',
    label: 'Lands & Landfall',
    commanderRe: /landfall|whenever a land (?:you control )?enters|play an additional land|lands? you control|land card from your graveyard|search your library for [^.\n]* land/i,
    cardRe: /landfall|whenever a land (?:you control )?enters|play an additional land|land card from your graveyard|put [^.\n]* land cards? [^.\n]* onto the battlefield/i,
    payoffRe: /landfall|whenever a land [^.\n]* enters|play an additional land|put [^.\n]* land cards? [^.\n]* onto the battlefield/i,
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
    commanderRe: /\bequip\b|equipped creature|enchanted creature|commander damage|double strike|exalted|modified/i,
    cardRe: /\bequip\b|equipped creature|enchanted creature|double strike|exalted|equipment you control|attach [^.\n]* equipment/i,
    payoffRe: /equipped creature|enchanted creature|attach [^.\n]* equipment|search your library for an (?:equipment|aura)|equip abilities you activate cost/i,
  },
  {
    id: 'blink',
    label: 'Blink & ETB Value',
    commanderRe: /exile target [^.\n]* return (?:it|that card) to the battlefield|flicker|warp|evoke|triggers an additional time/i,
    cardRe: /exile (?:target|up to|another) [^.\n]* return [^.\n]* to the battlefield|evoke|flicker|triggers an additional time|whenever another creature you control enters/i,
    payoffRe: /exile [^.\n]* return [^.\n]* to the battlefield|triggers an additional time|whenever another creature you control enters/i,
  },
  {
    id: 'stompy',
    label: 'Big Mana & Stompy',
    commanderRe: /power \d+ or greater|mana value \d+ or greater|ferocious|creatures you control have trample|fight target/i,
    cardRe: /power [4-9] or greater|mana value [4-9] or greater|ferocious|creatures you control have trample|double [^.\n]* power/i,
    payoffRe: /whenever a creature (?:you control )?with power 4 or greater|creatures you control have trample and haste|power equal to/i,
  },
  {
    id: 'discard',
    label: 'Discard, Wheels & Madness',
    commanderRe: /whenever (?:you|a player|an opponent) discards?|madness|cycling|connive|discard your hand/i,
    cardRe: /whenever (?:you|a player|an opponent) discards?|madness|cycling|connive|each player discards|discard your hand/i,
    payoffRe: /whenever (?:you|a player|an opponent) discards?|each player discards their hand and draws/i,
  },
  {
    id: 'combat',
    label: 'Combat & Aggro',
    commanderRe: /whenever (?:one or more )?creatures? (?:you control )?attacks?|additional combat phase|attacking creature|goad|raid|battle cry|exert|myriad/i,
    cardRe: /whenever (?:one or more )?creatures? (?:you control )?attacks?|additional combat phase|attacking creatures? you control|goad|raid|battle cry|myriad/i,
    payoffRe: /additional combat phase|whenever one or more creatures you control deal combat damage|attacking creatures you control get \+/i,
  },
  {
    id: 'exile',
    label: 'Cast From Exile / Impulse',
    commanderRe: /cast [^.\n]* from exile|from anywhere other than your hand|cascade|discover|foretell|plot|suspend|adventure/i,
    cardRe: /exile the top [^.\n]* you may (?:play|cast)|from exile|cascade|discover|foretell|plot|suspend|from anywhere other than your hand/i,
    payoffRe: /whenever you cast a spell from exile|from anywhere other than your hand|cascade|discover/i,
  },
  {
    id: 'control',
    label: 'Control, Flash & Tempo',
    commanderRe: /counter target|during each opponent's turn|opponents can't|stun counter|return target [^.\n]* to its owner's hand/i,
    cardRe: /during each opponent's turn|spells you cast have flash|opponents can't|stun counter|draw [^.\n]* on an opponent's turn|whenever you counter a spell/i,
    payoffRe: /whenever you cast a spell during an opponent's turn|spells you cast have flash|whenever you counter a spell/i,
  },
  {
    id: 'legendary',
    label: 'Legends & Historic',
    commanderRe: /\blegendary\b (?:spell|creature|permanent)|historic|ring tempts/i,
    cardRe: /\blegendary\b (?:spell|creature|permanent)|historic|ring tempts/i,
    payoffRe: /whenever you cast a (?:legendary|historic) spell|legendary creatures you control|other legendary creatures/i,
  },
  {
    id: 'energy-poison',
    label: 'Counters, Energy & Poison',
    commanderRe: /\{e\}|energy counter|poison counter|toxic|infect|proliferate|oil counter|experience counter|charge counter|rad counter/i,
    cardRe: /\{e\}|energy counter|poison counter|toxic|infect|proliferate|oil counter|charge counter|rad counter/i,
    payoffRe: /proliferate|poison counter|\{e\}\{e\}|toxic \d|charge counter/i,
  },
];

// Fast mana & free/premier competitive interaction (distinguishes Bracket 4–5 from Bracket 2–3)
export const HIGH_POWER_CATALYSTS = new Set<string>([
  'sol ring', 'mana vault', 'mana crypt', 'chrome mox', 'mox diamond', 'mox opal', 'mox amber',
  'lotus petal', 'jeweled lotus', 'lion\'s eye diamond', 'grim monolith', 'ancient tomb', 'gaea\'s cradle',
  'serra\'s sanctum', 'cabal coffers', 'nykthos, shrine to nyx',
  'force of will', 'force of negation', 'fierce guardianship', 'deflecting swat', 'deadly rollick',
  'flawless maneuver', 'pact of negation', 'mental misstep', 'mindbreak trap', 'flare of denial',
  'rhystic study', 'mystic remora', 'smothering tithe', 'the one ring', 'esper sentinel',
  'cyclonic rift', 'necropotence', 'ad nauseam', 'underworld breach', 'thassa\'s oracle',
  'demonic consultation', 'tainted pact', 'demonic tutor', 'vampiric tutor', 'imperial seal',
  'mystical tutor', 'enlightened tutor', 'worldly tutor', 'gamble', 'intuition', 'survival of the fittest',
  'bolas\'s citadel', 'drannith magistrate', 'grand abolisher', 'silence', 'ragavan, nimble pilferer',
  'orcish bowmasters', 'dockside extortionist', 'jeska\'s will', 'dark ritual', 'cabal ritual',
  'culling the weak', 'carpet of flowers', 'birds of paradise', 'delighted halfling', 'bloom tender',
]);

export function matchesThemeOnCard(theme: SynergyThemeDef, oracleLow: string): { matched: boolean; isPayoff: boolean } {
  // Prevent removal/counter spells that give the opponent/target's controller a compensation token
  // (e.g., Swan Song, Pongify, Rapid Hybridization, Beast Within, Generous Gift) from matching Tokens!
  if (
    theme.id === 'tokens' &&
    /(?:its controller|that (?:creature's|permanent's) controller|target opponent|defending player) creates? /.test(oracleLow) &&
    !/you create /.test(oracleLow)
  ) {
    return { matched: false, isPayoff: false };
  }
  if (theme.payoffRe && theme.payoffRe.test(oracleLow)) {
    return { matched: true, isPayoff: true };
  }
  if (theme.cardRe.test(oracleLow)) {
    return { matched: true, isPayoff: false };
  }
  return { matched: false, isPayoff: false };
}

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
export const COMMANDER_STAPLES = new Set<string>([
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
  const oracle = (card.oracleText || '').toLowerCase();

  // Score themes strictly against the commander's oracle text (not type line) and keep top 2 primary themes
  const matchedThemes = SYNERGY_THEMES.filter((t) => t.commanderRe.test(oracle))
    .map((t) => ({
      theme: t,
      strength: (t.payoffRe && t.payoffRe.test(oracle) ? 2 : 1),
    }))
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 2)
    .map((x) => x.theme);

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
    themes: matchedThemes,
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

export interface BuildPoolOptions {
  /** Card names (normalized lowercase) completely off-limits — excluded from both commanders and the 99. */
  offLimitNames?: Set<string>;
  /** When poolMode === 'unused-only', optionally restrict subtraction to specific Physical Deck IDs (default: ALL physical decks). */
  excludedPhysicalDeckIds?: Set<string> | null;
}

/**
 * Extract the physical card pool according to the chosen pool mode:
 * - 'all-owned': Every owned physical card in your collection
 * - 'unused-only': Owned physical cards minus copies used in Physical Commander decks
 * - 'physical-decks': All physical cards currently placed in your Physical Commander decks
 */
export function buildOwnedCardPool(
  collection: Record<string, CollectionEntry>,
  decks: CommanderDeck[],
  poolMode: BuilderCardPoolMode,
  options: BuildPoolOptions = {}
): OwnedPoolItem[] {
  const offLimits = options.offLimitNames;
  const isOffLimit = (card: CardData) => {
    if (!offLimits || offLimits.size === 0) return false;
    const full = (card.name || '').trim().toLowerCase();
    const front = normalizeCardNameKey(card.name || '');
    return offLimits.has(full) || offLimits.has(front);
  };

  const byPrintingId = new Map<string, OwnedPoolItem>();

  if (poolMode === 'physical-decks') {
    const physicalDecks = decks.filter((d) => getDeckKind(d) === 'collection');
    for (const deck of physicalDecks) {
      for (const entry of deck.cards) {
        if (entry.isMaybeboard || !entry.card?.id) continue;
        if (isOffLimit(entry.card)) continue;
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

  let used: ReturnType<typeof computeUsedInRealDecks> | null = null;
  if (poolMode === 'unused-only') {
    const targetDecks =
      options.excludedPhysicalDeckIds != null
        ? decks.filter((d) => options.excludedPhysicalDeckIds!.has(d.id))
        : decks;
    used = computeUsedInRealDecks(targetDecks);
  }

  // First pass: collect eligible owned entries and subtract exact printing matches first
  const pending: { entry: CollectionEntry; owned: number; remaining: number; oracleKey: string }[] = [];
  const exactSubtractedByKey = new Map<string, number>();

  for (const entry of Object.values(collection)) {
    const owned = (entry.quantity || 0) + (entry.foilQuantity || 0);
    if (owned <= 0 || !entry.card?.id) continue;
    if (isOffLimit(entry.card)) continue;
    const oracleKey = entry.card.oracleId || normalizeCardNameKey(entry.card.name);
    const exactUsed = used ? used.byPrintingId.get(entry.card.id) || 0 : 0;
    const deductedExact = Math.min(owned, exactUsed);
    if (deductedExact > 0) {
      exactSubtractedByKey.set(oracleKey, (exactSubtractedByKey.get(oracleKey) || 0) + deductedExact);
    }
    pending.push({
      entry,
      owned,
      remaining: owned - deductedExact,
      oracleKey,
    });
  }

  // Second pass: subtract any remaining oracle/name-level usage (e.g., deck uses a different printing)
  const remainingOracleDebt = new Map<string, number>();
  if (used) {
    for (const item of pending) {
      if (remainingOracleDebt.has(item.oracleKey)) continue;
      const totalOracleUsed =
        (item.entry.card.oracleId ? used.byOracleId.get(item.entry.card.oracleId) : undefined) ??
        used.byNameLower.get((item.entry.card.name || '').toLowerCase()) ??
        0;
      const alreadyDeducted = exactSubtractedByKey.get(item.oracleKey) || 0;
      remainingOracleDebt.set(item.oracleKey, Math.max(0, totalOracleUsed - alreadyDeducted));
    }
  }

  for (const item of pending) {
    let available = item.remaining;
    if (available > 0 && used) {
      const debt = remainingOracleDebt.get(item.oracleKey) || 0;
      if (debt > 0) {
        const take = Math.min(available, debt);
        available -= take;
        remainingOracleDebt.set(item.oracleKey, debt - take);
      }
    }
    if (available <= 0) continue;
    byPrintingId.set(item.entry.card.id, {
      card: item.entry.card,
      availableQty: available,
      ownedQty: item.owned,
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
  powerPoints: number;
  salt: number;
  isGameChanger: boolean;
  isFastManaGameChanger: boolean;
  isExtraTurn: boolean;
  isMld: boolean;
  reasons: string[];
  matchedThemeIds: string[];
}

function scoreCardForCommander(
  item: OwnedPoolItem,
  profile: CommanderProfile,
  activeThemes: SynergyThemeDef[],
  poolSecondaryThemeIds: Set<string>,
  focusThemeId?: string | null,
  opt?: BuilderOptimizationConfig
): ScoredCandidate {
  const card = item.card;
  const roles = classifyBuilderCardRoles(card);
  const nameLow = card.name.toLowerCase();
  const typeLow = (card.typeLine || '').toLowerCase();
  const oracleLow = (card.oracleText || '').toLowerCase();

  const cardMeta = opt?.cardMeta;
  const bracketTarget = opt?.bracketTarget ?? 'any';
  const saltPref = opt?.saltPreference ?? 'any';
  const powerFocus = opt?.powerFocus ?? 'strongest';

  const liveMeta = cardMeta?.[card.id];
  const isGC = isGameChangerCard(card, cardMeta);
  const isFastManaGC = isFastManaGameChanger(card);
  const isET = liveMeta?.extraTurns !== undefined ? Boolean(liveMeta.extraTurns) : isExtraTurnCard(oracleLow);
  const isMld = liveMeta?.massLandDenial !== undefined ? Boolean(liveMeta.massLandDenial) : isMassLandDenial(oracleLow);
  const isTutor = liveMeta?.tutor !== undefined ? Boolean(liveMeta.tutor) : roles.has('tutor');
  if (isTutor) roles.add('tutor');
  else if (liveMeta?.tutor === false) roles.delete('tutor');
  const salt = estimateCardSalt(card, cardMeta);

  let score = 10; // baseline playable score
  let synergyScore = 0;
  let powerPoints = 8;
  const reasons: string[] = [];
  const matchedThemeIds: string[] = [];

  const synBoost = powerFocus === 'synergy' ? 1.35 : 1.0;

  // 1. Direct Commander Theme / Archetype Synergy (evaluated against oracle text, with diminishing returns for overlapping themes)
  let primaryThemeHits = 0;
  for (const theme of activeThemes) {
    const isFocus = focusThemeId && theme.id === focusThemeId;
    const mult = (isFocus ? 1.45 : 1.0) * synBoost;
    const m = matchesThemeOnCard(theme, oracleLow);
    if (m.matched) {
      const overlapDecay = primaryThemeHits === 0 ? 1.0 : 0.4;
      primaryThemeHits++;
      const basePts = m.isPayoff ? 28 : 17;
      const pts = Math.round(basePts * mult * overlapDecay);
      score += pts;
      synergyScore += pts;
      powerPoints += m.isPayoff ? 3 : 1.5;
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
      const pts = Math.round((isTribalPayoff ? 34 : 24) * synBoost);
      score += pts;
      synergyScore += pts;
      powerPoints += isTribalPayoff ? 5 : 2;
      reasons.push(`${hitTribe[0].toUpperCase()}${hitTribe.slice(1)} Tribal`);
    }
  } else if (profile.ownTribes.length > 0) {
    // Soft tribal bonus if card is a tribal lord/payoff matching commander's own creature type
    const lordTribe = profile.ownTribes.find((tr) =>
      new RegExp(`(?:other )?${pluralizeTribe(tr)} (?:creatures )?you control`, 'i').test(oracleLow)
    );
    if (lordTribe) {
      const pts = Math.round(20 * synBoost);
      score += pts;
      synergyScore += pts;
      powerPoints += 3;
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
    if (secTheme) {
      const m = matchesThemeOnCard(secTheme, oracleLow);
      if (m.matched) {
        const pts = m.isPayoff ? 14 : 8;
        score += pts;
        synergyScore += pts;
        powerPoints += 2;
        matchedThemeIds.push(secTheme.id);
        if (reasons.length < 2) reasons.push(secTheme.label);
      }
    }
  }

  // 5. Proven Commander Staples, Game Changers & Multi-Role Efficiency
  const isPowerMode = powerFocus === 'strongest' || bracketTarget === 4 || bracketTarget === 5;
  const frontNameLow = normalizeCardNameKey(card.name);
  if (HIGH_POWER_CATALYSTS.has(nameLow) || HIGH_POWER_CATALYSTS.has(frontNameLow)) {
    score += isPowerMode ? 24 : 14;
    powerPoints += 18;
  }
  if (COMMANDER_STAPLES.has(nameLow) || COMMANDER_STAPLES.has(frontNameLow)) {
    score += isPowerMode ? 20 : 14;
    powerPoints += 12;
    if (reasons.length < 2) reasons.push('Commander Staple');
  }
  if (isGC) {
    powerPoints += 22;
    if (bracketTarget === 4 || bracketTarget === 5 || (bracketTarget === 'any' && powerFocus === 'strongest')) {
      score += 24;
      if (reasons.length < 3) reasons.push('Game Changer');
    } else if (bracketTarget === 3) {
      score += 12;
      if (reasons.length < 3) reasons.push('Game Changer');
    }
  }

  if (roles.has('ramp')) {
    score += isPowerMode ? 11 : 7;
    powerPoints += 9;
  }
  if (roles.has('draw')) {
    score += isPowerMode ? 11 : 7;
    powerPoints += 9;
  }
  if (roles.has('removal')) {
    score += isPowerMode ? 9 : 6;
    powerPoints += 8;
  }
  if (roles.has('wipe')) {
    score += 7;
    powerPoints += 7;
  }
  if (roles.has('protection')) {
    score += isPowerMode ? 8 : 5;
    powerPoints += 7;
  }
  if (roles.has('tutor')) {
    powerPoints += 18;
    if (bracketTarget === 1) score -= 25;
    else if (bracketTarget === 2) score -= 4;
    else if (bracketTarget === 4 || bracketTarget === 5 || powerFocus === 'strongest') {
      score += 20;
      if (reasons.length < 3) reasons.push('Tutor');
    } else {
      score += 11;
    }
  }

  // 6. Salt Preference Weighting
  if (saltPref === 'high') {
    if (salt > 0) {
      score += salt * 20;
      if (salt >= 1.2 && reasons.length < 3) reasons.push(`High Salt (${salt.toFixed(1)})`);
    }
    if (isMld && (bracketTarget === 'any' || bracketTarget === 5)) {
      score += 22;
    }
    if (/opponents can't|each opponent discards|gain control of target|counter target/i.test(oracleLow)) {
      score += 10;
    }
  } else if (saltPref === 'low') {
    if (salt >= 2.0) score -= 45;
    else if (salt >= 1.2) score -= 24;
    else if (salt >= 0.6) score -= 10;
  } else if (saltPref === 'medium') {
    if (salt >= 2.5) score -= 18;
    else if (salt >= 0.4 && salt <= 1.8) score += 5;
  }

  // 7. Mana Curve, Power Focus & Card Quality Heuristics
  const mv = card.cmc || 0;
  const price = card.priceUsd ?? card.priceUsdFoil ?? 0;

  if (!roles.has('land')) {
    if (powerFocus === 'fast-curve' || bracketTarget === 5) {
      if (mv <= 2) {
        score += 14;
        powerPoints += 10;
      } else if (mv === 3) {
        score += 7;
        powerPoints += 4;
      } else if (mv >= 5) {
        score -= 12;
      }
    } else if (powerFocus === 'battlecruiser') {
      if (mv >= 5 && mv <= 8) {
        score += 12;
        if (reasons.length < 3) reasons.push('Big Threat');
      } else if (roles.has('ramp')) {
        score += 8;
      }
    } else {
      if (mv >= 1 && mv <= 3) {
        score += isPowerMode ? 9 : 6;
        powerPoints += 6;
      } else if (mv === 4) {
        score += 3;
        powerPoints += 2;
      } else if (mv >= 7) {
        score -= 5;
      }
    }

    // Quality / Budget / High-Value preference
    if (powerFocus === 'budget') {
      if (price > 0 && price <= 1.5) score += 12;
      else if (price <= 4) score += 5;
      else if (price >= 20) score -= 22;
      else if (price >= 10) score -= 12;
    } else if (powerFocus === 'high-value') {
      if (price >= 25) score += 22;
      else if (price >= 10) score += 14;
      else if (price >= 4) score += 7;
      if (card.rarity === 'mythic') score += 8;
      else if (card.rarity === 'rare') score += 5;
    } else {
      if (card.rarity === 'mythic') {
        score += 5;
        powerPoints += 6;
      } else if (card.rarity === 'rare') {
        score += 3.5;
        powerPoints += 4;
      } else if (card.rarity === 'uncommon') {
        score += 1;
        powerPoints += 1.5;
      }

      if (price >= 15) {
        score += isPowerMode ? 11 : 6;
        powerPoints += 12;
      } else if (price >= 5) {
        score += isPowerMode ? 7 : 4;
        powerPoints += 7;
      } else if (price >= 1.5) {
        score += 2;
        powerPoints += 3;
      }
    }

    // Penalize pure vanilla creatures with no oracle text & no tribal match
    if (typeLow.includes('creature') && oracleLow.trim().length === 0 && synergyScore === 0) {
      score -= 14;
      powerPoints -= 8;
    }
  } else {
    // Non-basic land scoring: love multi-color fixing & utility lands!
    const producesMulti =
      /add one mana of any color/i.test(oracleLow) ||
      (oracleLow.match(/\{[wubrg]\}/g) || []).length >= 2 ||
      /search your library for a .* (?:plains|island|swamp|mountain|forest|basic land)/i.test(oracleLow);

    if (nameLow === 'command tower' || nameLow === 'exotic orchard' || nameLow === 'ancient tomb' || nameLow === 'gaea\'s cradle') {
      score += 38;
      powerPoints += 18;
      reasons.unshift('Premium Land');
    } else if (producesMulti) {
      const slow = isSlowTappedLand(card);
      score += slow ? 14 : 28;
      powerPoints += slow ? 4 : 12;
      reasons.unshift(slow ? 'Color Fixing (Tapped)' : 'Untapped Fixing');
    } else if (synergyScore > 0) {
      score += 18;
      powerPoints += 8;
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
    powerPoints: Math.max(0, Math.round(powerPoints * 10) / 10),
    salt,
    isGameChanger: isGC,
    isFastManaGameChanger: isFastManaGC,
    isExtraTurn: isET,
    isMld,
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
  powerEstimate: number; // 0..100 estimated power ceiling
  saltEstimate: number; // estimated total salt across top spells
  canFill100: boolean;
}

interface BracketLimits {
  maxGameChangers: number;
  maxFastManaGameChangers: number;
  maxExtraTurns: number;
  maxMld: number;
  maxTutors: number;
  maxWipes: number;
  maxCounterspells: number;
  maxSalt: number;
}

function getBracketLimits(bracketTarget: BracketTarget = 'any'): BracketLimits {
  switch (bracketTarget) {
    case 1:
      // Dec 14, 2026 WotC Commander Bracket 1 (Exhibition): 0 GC, 0 Fast Mana GC, 0 ET, 0 MLD, <=1 wipe, <=1 counter, <15 salt
      return {
        maxGameChangers: 0,
        maxFastManaGameChangers: 0,
        maxExtraTurns: 0,
        maxMld: 0,
        maxTutors: 999,
        maxWipes: 1,
        maxCounterspells: 1,
        maxSalt: 14.9,
      };
    case 2:
      // Dec 14, 2026 WotC Commander Bracket 2 (Core): 0 GC, 0 Fast Mana GC, 0 ET, 0 MLD
      return {
        maxGameChangers: 0,
        maxFastManaGameChangers: 0,
        maxExtraTurns: 0,
        maxMld: 0,
        maxTutors: 999,
        maxWipes: 999,
        maxCounterspells: 999,
        maxSalt: 999,
      };
    case 3:
      // Dec 14, 2026 WotC Commander Bracket 3 (Clash): <=3 GC, 0 Permanent Fast Mana GC, <=2 non-chaining ET, 0 MLD
      return {
        maxGameChangers: 3,
        maxFastManaGameChangers: 0,
        maxExtraTurns: 2,
        maxMld: 0,
        maxTutors: 999,
        maxWipes: 999,
        maxCounterspells: 999,
        maxSalt: 999,
      };
    case 4:
      // Dec 14, 2026 WotC Commander Bracket 4 (High-Power): <=6 GC, <=3 Permanent Fast Mana GC, 0 MLD
      return {
        maxGameChangers: 6,
        maxFastManaGameChangers: 3,
        maxExtraTurns: 999,
        maxMld: 0,
        maxTutors: 999,
        maxWipes: 999,
        maxCounterspells: 999,
        maxSalt: 999,
      };
    case 5:
    case 'any':
    default:
      // Dec 14, 2026 WotC Commander Bracket 5 (Unlimited / cEDH): unrestricted
      return {
        maxGameChangers: 999,
        maxFastManaGameChangers: 999,
        maxExtraTurns: 999,
        maxMld: 999,
        maxTutors: 999,
        maxWipes: 999,
        maxCounterspells: 999,
        maxSalt: 999,
      };
  }
}

export function classifySaltRating(saltScore: number): 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty' {
  // Exact same thresholds as computeDeckStats in src/utils/mtg.ts
  if (saltScore >= 45) return 'Extra Salty';
  if (saltScore >= 30) return 'Salty';
  if (saltScore >= 18) return 'Spicy';
  return 'Mild';
}

/**
 * Scan the user's owned card pool, find all legal Commanders they own, and rank them
 * by how strongly the rest of their owned physical cards match the Commander and
 * active optimization constraints (color identity, bracket, salt, power focus).
 */
export function rankOwnedCommanders(
  pool: OwnedPoolItem[],
  opt?: BuilderOptimizationConfig
): CommanderRecommendation[] {
  const { uniqueNonBasics, basicLandsByColor } = deduplicateOwnedPool(pool);
  const colorConstraint = opt?.colorConstraint ?? 'any';
  const requiredColors = opt?.requiredColors ?? [];
  const bracketTarget = opt?.bracketTarget ?? 'any';
  const saltPref = opt?.saltPreference ?? 'any';
  const powerFocus = opt?.powerFocus ?? 'strongest';
  const offLimitNames = opt?.offLimitNames;
  const cardMeta = opt?.cardMeta;
  const limits = getBracketLimits(bracketTarget);

  const commanderCandidates = uniqueNonBasics.filter((item) => {
    const c = item.card;
    const t = (c.typeLine || '').toLowerCase();
    // Exclude solo Backgrounds (they require a "Choose a Background" commander)
    if (t.includes('background') && !t.includes('creature')) return false;
    if (!canBeCommander(c)) return false;
    if (offLimitNames && offLimitNames.size > 0 && offLimitNames.has(normalizeCardNameKey(c.name))) {
      return false;
    }
    const id = (c.colorIdentity || []).map((ch) => ch.toUpperCase());
    if (!matchesColorConstraint(id, colorConstraint, requiredColors)) return false;

    // Respect hard bracket caps on the commander itself
    if (limits.maxGameChangers === 0 && isGameChangerCard(c, cardMeta)) return false;
    if (limits.maxFastManaGameChangers === 0 && isFastManaGameChanger(c)) return false;
    const oracleLow = (c.oracleText || '').toLowerCase();
    if (limits.maxMld === 0 && isMassLandDenial(oracleLow)) return false;
    if (limits.maxExtraTurns === 0 && isExtraTurnCard(oracleLow)) return false;
    return true;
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
      if (offLimitNames && offLimitNames.size > 0 && offLimitNames.has(normalizeCardNameKey(item.card.name))) {
        continue;
      }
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
    const scoredAll: ScoredCandidate[] = [];
    let synergyHits = 0;
    let totalSynergyPts = 0;
    const seenRoles = new Set<CardRole>();

    for (const item of legalNonLands) {
      const sc = scoreCardForCommander(item, profile, activeThemes, emptySec, null, opt);
      scoredAll.push(sc);
      if (sc.synergyScore >= 16) {
        synergyHits++;
        totalSynergyPts += Math.min(36, sc.synergyScore);
      }
      for (const r of sc.roles) seenRoles.add(r);
    }
    const roleCoverage = seenRoles.size;

    // Inspect top 63 scored non-lands for realistic power, synergy & salt estimation
    scoredAll.sort((a, b) => b.score - a.score);
    const top63 = scoredAll.slice(0, 63);
    const topSaltSum =
      estimateCardSalt(cmd, cardMeta) + top63.reduce((s, c) => s + c.salt, 0);
    const topGcCount =
      (isGameChangerCard(cmd, cardMeta) ? 1 : 0) +
      top63.filter((c) => c.isGameChanger).length;
    const topTutorCount = top63.filter((c) => c.roles.has('tutor')).length;
    const topCatalystCount = top63.filter((c) => {
      const nl = c.card.name.toLowerCase();
      return HIGH_POWER_CATALYSTS.has(nl) || HIGH_POWER_CATALYSTS.has(normalizeCardNameKey(c.card.name));
    }).length;
    const topStapleCount = top63.filter((c) => {
      const nl = c.card.name.toLowerCase();
      return COMMANDER_STAPLES.has(nl) || COMMANDER_STAPLES.has(normalizeCardNameKey(c.card.name));
    }).length;
    const topAvgCmc =
      top63.length > 0
        ? top63.reduce((s, c) => s + (c.card.cmc || 0), 0) / top63.length
        : 4.0;
    const topSynPieces = top63.filter((c) => c.synergyScore >= 16).length;

    // Pool depth: can we fill 63 non-land slots?
    const depthRatio = Math.min(1, legalNonLands.length / 63);
    const synergyDensity = Math.min(1, topSynPieces / 40);
    const avgSynergyQuality = synergyHits > 0 ? Math.min(1, totalSynergyPts / (synergyHits * 32)) : 0;
    const roleRatio = Math.min(1, roleCoverage / 5);

    const speedPts =
      topAvgCmc <= 2.2
        ? 18
        : topAvgCmc <= 2.6
          ? 14
          : topAvgCmc <= 3.0
            ? 10.5
            : topAvgCmc <= 3.4
              ? 7.5
              : 4.5;
    const highPowerPts =
      Math.min(16, topGcCount * 3.2) +
      Math.min(10, topTutorCount * 2.2) +
      Math.min(8, topCatalystCount * 1.3 + topStapleCount * 0.5);
    const cmdBonus =
      (isGameChangerCard(cmd, cardMeta) ? 4 : 0) +
      ((cmd.cmc || 0) <= 3 ? 3 : (cmd.cmc || 0) <= 4 ? 1.5 : 0);

    const powerEstimate = Math.max(
      12,
      Math.min(
        96,
        Math.round(
          (highPowerPts + speedPts + roleRatio * 18 + synergyDensity * 16 + 10 + cmdBonus) *
            depthRatio
        )
      )
    );

    const synEst = Math.round(
      (synergyDensity * 58 + avgSynergyQuality * 22 + roleRatio * 20) * depthRatio
    );

    let rawScore: number;
    if (powerFocus === 'strongest' || bracketTarget === 4 || bracketTarget === 5) {
      rawScore = powerEstimate * 0.62 + synEst * 0.38;
    } else {
      rawScore = synEst * 0.68 + powerEstimate * 0.32;
    }

    // Salt preference nudge on commander rankings
    if (saltPref === 'high') {
      rawScore += Math.min(14, topSaltSum * 0.25);
    } else if (saltPref === 'low') {
      rawScore -= Math.min(18, Math.max(0, topSaltSum - 10) * 0.45);
    }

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
      synergyCardCount: topSynPieces,
      recommendationScore: Math.max(1, Math.min(99, Math.round(rawScore))),
      powerEstimate,
      saltEstimate: Math.round(topSaltSum * 100) / 100,
      canFill100: legalNonLands.length >= 60,
    });
  }

  return recs.sort(
    (a, b) =>
      b.recommendationScore - a.recommendationScore ||
      b.powerEstimate - a.powerEstimate ||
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
  salt?: number;
  isGameChanger?: boolean;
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
  powerScore: number; // 0..100 overall deck power score
  saltScore: number;
  saltRating: 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty';
  estimatedBracket: 1 | 2 | 3 | 4 | 5;
  estimatedBracketName: string;
  bracketReasons: string[];
  bracketExplanation: string;
  gameChangersCount: number;
  tutorsCount: number;
  extraTurnsCount: number;
  mldCount: number;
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
  opt?: BuilderOptimizationConfig;
}

/**
 * Construct a complete, balanced, synergistic 100-card What-If Commander deck
 * directly from the user's owned physical card pool, honoring Bracket, Salt,
 * Power Focus, and Off-Limits constraints!
 */
export function buildSynergisticWhatIfDeck(
  commander: CardData,
  pool: OwnedPoolItem[],
  options: BuildWhatIfOptions = {}
): BuiltWhatIfDeckResult {
  const opt = options.opt;
  const bracketTarget = opt?.bracketTarget ?? 'any';
  const powerFocus = opt?.powerFocus ?? 'strongest';
  const cardMeta = opt?.cardMeta;
  const offLimitNames = opt?.offLimitNames;
  const limits = getBracketLimits(bracketTarget);

  const defaultLands =
    powerFocus === 'fast-curve' || bracketTarget === 5
      ? 33
      : powerFocus === 'battlecruiser'
        ? 38
        : 36;
  const targetLands = Math.max(28, Math.min(42, options.targetLands ?? defaultLands));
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
    if (offLimitNames && offLimitNames.size > 0 && offLimitNames.has(normalizeCardNameKey(c.name))) {
      continue;
    }
    if (!isCardWithinColorIdentity(c, colorId)) continue;
    if (getPrimaryCardType(c.typeLine) === 'Lands') {
      legalNonBasicLandItems.push(item);
    } else {
      legalNonLandItems.push(item);
    }
  }

  // Pass 1: Detect the densest secondary synergy clusters in the user's ACTUAL owned pool!
  const themeDensity = new Map<string, number>();
  for (const item of legalNonLandItems) {
    const oracleLow = (item.card.oracleText || '').toLowerCase();
    for (const theme of SYNERGY_THEMES) {
      if (activeThemeMap.has(theme.id)) continue;
      const m = matchesThemeOnCard(theme, oracleLow);
      if (m.matched) {
        themeDensity.set(theme.id, (themeDensity.get(theme.id) || 0) + (m.isPayoff ? 2 : 1));
      }
    }
  }
  const topSecondaryIds = [...themeDensity.entries()]
    .filter(([, count]) => count >= 10)
    .sort((a, b) => b[1] - a[1])
    .slice(0, activeThemes.length === 0 ? 2 : 1)
    .map(([id]) => id);
  const secondarySet = new Set(topSecondaryIds);

  // Pass 2: Score every legal owned non-land & non-basic land using full optimization config!
  const scoredNonLands = legalNonLandItems
    .map((item) =>
      scoreCardForCommander(item, profile, activeThemes, secondarySet, options.focusThemeId, opt)
    )
    .sort((a, b) => b.score - a.score || (a.card.cmc || 0) - (b.card.cmc || 0));

  const scoredNonBasicLands = legalNonBasicLandItems
    .map((item) =>
      scoreCardForCommander(item, profile, activeThemes, secondarySet, options.focusThemeId, opt)
    )
    .sort((a, b) => b.score - a.score);

  // Track hard Bracket limits (aligned with computeDeckStats in src/utils/mtg.ts)
  const cmdOracleLow = (commander.oracleText || '').toLowerCase();
  const cmdRoles = classifyBuilderCardRoles(commander);
  const cmdLiveMeta = cardMeta?.[commander.id];
  const isCounterSpellText = (t: string) => /counter target (?:spell|creature|noncreature|instant|sorcery|artifact|enchantment|activated|triggered)/.test(t);

  let gcCount = isGameChangerCard(commander, cardMeta) ? 1 : 0;
  let fastManaGcCount = isFastManaGameChanger(commander) ? 1 : 0;
  let etCount = (cmdLiveMeta?.extraTurns !== undefined ? Boolean(cmdLiveMeta.extraTurns) : isExtraTurnCard(cmdOracleLow)) ? 1 : 0;
  let mldCount = (cmdLiveMeta?.massLandDenial !== undefined ? Boolean(cmdLiveMeta.massLandDenial) : isMassLandDenial(cmdOracleLow)) ? 1 : 0;
  let tutorCount = (cmdLiveMeta?.tutor !== undefined ? Boolean(cmdLiveMeta.tutor) : cmdRoles.has('tutor')) ? 1 : 0;
  let wipeCount = cmdRoles.has('wipe') ? 1 : 0;
  let counterCount = isCounterSpellText(cmdOracleLow) ? 1 : 0;
  let runningSalt = estimateCardSalt(commander, cardMeta);

  const canPickUnderBracket = (cand: ScoredCandidate): boolean => {
    const nextGc = gcCount + (cand.isGameChanger ? 1 : 0);
    const nextFastManaGc = fastManaGcCount + (cand.isFastManaGameChanger ? 1 : 0);
    const nextEt = etCount + (cand.isExtraTurn ? 1 : 0);
    const nextMld = mldCount + (cand.isMld ? 1 : 0);
    const nextTutor = tutorCount + (cand.roles.has('tutor') ? 1 : 0);
    const isCounter = isCounterSpellText((cand.card.oracleText || '').toLowerCase());
    const nextWipe = wipeCount + (cand.roles.has('wipe') ? 1 : 0);
    const nextCounter = counterCount + (isCounter ? 1 : 0);
    const nextSalt = runningSalt + cand.salt;

    if (nextGc > limits.maxGameChangers) return false;
    if (nextFastManaGc > limits.maxFastManaGameChangers) return false;
    if (nextEt > limits.maxExtraTurns) return false;
    if (nextMld > limits.maxMld) return false;
    if (nextTutor > limits.maxTutors) return false;
    if (nextWipe > limits.maxWipes) return false;
    if (nextCounter > limits.maxCounterspells) return false;
    if (nextSalt > limits.maxSalt) return false;
    return true;
  };

  const recordBracketFlags = (cand: ScoredCandidate) => {
    if (cand.isGameChanger) gcCount++;
    if (cand.isFastManaGameChanger) fastManaGcCount++;
    if (cand.isExtraTurn) etCount++;
    if (cand.isMld) mldCount++;
    if (cand.roles.has('tutor')) tutorCount++;
    if (cand.roles.has('wipe')) wipeCount++;
    if (isCounterSpellText((cand.card.oracleText || '').toLowerCase())) counterCount++;
    runningSalt += cand.salt;
  };

  // Step A: Fill Commander Role Skeleton adapted to powerFocus & bracketTarget
  const chosenIds = new Set<string>();
  const chosenNonLands: { cand: ScoredCandidate; group: BuiltDeckCard['group'] }[] = [];

  const roleQuotas: {
    role: CardRole;
    target: number;
    group: BuiltDeckCard['group'];
    maxMv?: number;
  }[] =
    powerFocus === 'fast-curve' || bracketTarget === 5
      ? [
          { role: 'ramp', target: 11, group: 'Ramp', maxMv: 3 },
          { role: 'draw', target: 10, group: 'Card Draw', maxMv: 4 },
          { role: 'wipe', target: 2, group: 'Removal & Wipes', maxMv: 5 },
          { role: 'removal', target: 9, group: 'Removal & Wipes', maxMv: 3 },
          { role: 'protection', target: 5, group: 'Protection', maxMv: 3 },
        ]
      : powerFocus === 'battlecruiser'
        ? [
            { role: 'ramp', target: 12, group: 'Ramp', maxMv: 4 },
            { role: 'draw', target: 10, group: 'Card Draw', maxMv: 6 },
            { role: 'wipe', target: 4, group: 'Removal & Wipes' },
            { role: 'removal', target: 7, group: 'Removal & Wipes', maxMv: 6 },
            { role: 'protection', target: 4, group: 'Protection', maxMv: 4 },
          ]
        : powerFocus === 'strongest' || bracketTarget === 4
          ? [
              { role: 'ramp', target: 11, group: 'Ramp', maxMv: 4 },
              { role: 'draw', target: 11, group: 'Card Draw', maxMv: 5 },
              { role: 'wipe', target: 3, group: 'Removal & Wipes' },
              { role: 'removal', target: 9, group: 'Removal & Wipes', maxMv: 4 },
              { role: 'protection', target: 5, group: 'Protection', maxMv: 4 },
            ]
          : [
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
      if (!canPickUnderBracket(cand)) continue;
      chosenIds.add(cand.card.id);
      recordBracketFlags(cand);
      chosenNonLands.push({ cand, group: q.group });
    }
  }

  // Step B: Fill remaining non-land slots with top Synergy/Power Engine & Curve-Balanced cards!
  let highMvCount = chosenNonLands.filter((x) => (x.cand.card.cmc || 0) >= 5).length;
  const MAX_HIGH_MV =
    powerFocus === 'fast-curve' || bracketTarget === 5
      ? 6
      : powerFocus === 'battlecruiser'
        ? 20
        : powerFocus === 'strongest' || bracketTarget === 4
          ? 9
          : 12;

  const pickRemaining = (enforceCurveCap: boolean) => {
    for (const cand of scoredNonLands) {
      if (chosenNonLands.length >= targetNonLands) break;
      if (chosenIds.has(cand.card.id)) continue;
      if (!canPickUnderBracket(cand)) continue;
      const mv = cand.card.cmc || 0;
      if (enforceCurveCap && mv >= 5 && highMvCount >= MAX_HIGH_MV) continue;

      chosenIds.add(cand.card.id);
      recordBracketFlags(cand);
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
  if (chosenNonLands.length < targetNonLands) {
    pickRemaining(false);
  }

  // Step C: Build Color-Proportional Mana Base (Owned Non-Basics + Owned Basic Lands!)
  const chosenLandDetails: BuiltDeckCard[] = [];
  const chosenNonBasicCands: ScoredCandidate[] = [];
  let landSlotsUsed = 0;

  const maxNonBasics = Math.min(Math.round(targetLands * 0.62), 24);
  const maxSlowTapped = powerFocus === 'strongest' || powerFocus === 'fast-curve' || bracketTarget === 5 ? 6 : 10;
  let tappedLandsUsed = 0;

  for (const landCand of scoredNonBasicLands) {
    if (landSlotsUsed >= targetLands || chosenLandDetails.length >= maxNonBasics) break;
    if (!canPickUnderBracket(landCand)) continue;
    const slowTapped = isSlowTappedLand(landCand.card);
    if (slowTapped && tappedLandsUsed >= maxSlowTapped) continue;
    if (slowTapped) tappedLandsUsed++;

    recordBracketFlags(landCand);
    chosenNonBasicCands.push(landCand);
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
      salt: landCand.salt,
      isGameChanger: landCand.isGameChanger,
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

  // Fallback unused non-basic lands if still short on lands
  if (landSlotsUsed < targetLands) {
    const usedLandIds = new Set(chosenLandDetails.map((d) => d.entry.card.id));
    for (const landCand of scoredNonBasicLands) {
      if (landSlotsUsed >= targetLands) break;
      if (usedLandIds.has(landCand.card.id)) continue;
      if (!canPickUnderBracket(landCand)) continue;
      usedLandIds.add(landCand.card.id);
      recordBracketFlags(landCand);
      chosenNonBasicCands.push(landCand);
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
        salt: landCand.salt,
        isGameChanger: landCand.isGameChanger,
      });
      landSlotsUsed++;
    }
  }

  if (chosenNonLands.length < targetNonLands) {
    warnings.push(
      `Your selected pool & constraints yielded ${chosenNonLands.length} eligible non-land cards (target ${targetNonLands}). Relax a constraint or top off the remaining ${targetNonLands - chosenNonLands.length} slots inside the What-If deck.`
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

  const cmdSalt = estimateCardSalt(commander, cardMeta);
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
      salt: cmdSalt,
      isGameChanger: isGameChangerCard(commander, cardMeta),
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
      salt: cand.salt,
      isGameChanger: cand.isGameChanger,
    })),
    ...chosenLandDetails,
  ];

  const finalCards: DeckCardEntry[] = detailedCards.map((d) => d.entry);
  const totalCards = finalCards.reduce((s, e) => s + e.quantity, 0);
  const nonLandCount = chosenNonLands.length;

  // Evaluate Salt, Bracket, Tutors, Game Changers, Extra Turns, MLD, Avg MV & Value
  // through the EXACT same computeDeckStats engine used by the Decks tab for 100% parity!
  const syntheticDeck: CommanderDeck = {
    id: '__what_if_preview__',
    name: commander.name,
    description: '',
    kind: 'sandbox',
    cards: finalCards,
    createdAt: '',
    updatedAt: '',
  };
  const deckStats = computeDeckStats(syntheticDeck, {}, cardMeta);

  // Compute Synergy & Power indicators from the assembled 100-card list
  let synergyPieces = 0;
  let strongPayoffPieces = 0;
  let totalSynPts = 0;
  let stapleCount = 0;
  let catalystCount = 0;

  const cmdNameCheck = commander.name.toLowerCase();
  if (HIGH_POWER_CATALYSTS.has(cmdNameCheck) || HIGH_POWER_CATALYSTS.has(normalizeCardNameKey(commander.name))) {
    catalystCount++;
  }
  if (COMMANDER_STAPLES.has(cmdNameCheck) || COMMANDER_STAPLES.has(normalizeCardNameKey(commander.name))) {
    stapleCount++;
  }

  for (const { cand } of chosenNonLands) {
    const nl = cand.card.name.toLowerCase();
    const fk = normalizeCardNameKey(cand.card.name);
    if (HIGH_POWER_CATALYSTS.has(nl) || HIGH_POWER_CATALYSTS.has(fk)) catalystCount++;
    if (COMMANDER_STAPLES.has(nl) || COMMANDER_STAPLES.has(fk)) stapleCount++;
    if (cand.synergyScore >= 16) {
      synergyPieces++;
      totalSynPts += Math.min(38, cand.synergyScore);
      if (cand.synergyScore >= 26) strongPayoffPieces++;
    }
  }
  for (const lc of chosenNonBasicCands) {
    const nl = lc.card.name.toLowerCase();
    const fk = normalizeCardNameKey(lc.card.name);
    if (HIGH_POWER_CATALYSTS.has(nl) || HIGH_POWER_CATALYSTS.has(fk)) catalystCount++;
    if (COMMANDER_STAPLES.has(nl) || COMMANDER_STAPLES.has(fk)) stapleCount++;
  }

  const avgCmc = deckStats.avgCmc;
  const estVal = deckStats.estimatedValue;
  const saltScore = deckStats.saltScore;
  const saltRating = deckStats.saltRating;
  const exactGcCount = deckStats.bracket.gameChangers.length;
  const exactTutorsCount = deckStats.bracket.tutorsCount;
  const exactEtCount = deckStats.bracket.extraTurnsCount;
  const exactMldCount = deckStats.bracket.mldCount;

  const roleCounts = {
    lands: landSlotsUsed,
    ramp: countChosenWithRole('ramp'),
    draw: countChosenWithRole('draw'),
    removal: countChosenWithRole('removal'),
    wipes: countChosenWithRole('wipe'),
    protection: countChosenWithRole('protection'),
    synergyPieces,
  };

  const completenessMult = Math.min(1, totalCards / 100);

  // Calibrated Deck Synergy Score (0..100) with smooth non-saturating headroom:
  // - 30-50: loose goodstuff / partial support
  // - 52-72: solid themed Commander deck
  // - 74-88: highly cohesive dedicated theme/tribal engine
  // - 89-96: near-total 50+ payoff synergy lock
  const synergyRatio = nonLandCount > 0 ? Math.min(1, synergyPieces / 56) : 0;
  const payoffRatio = nonLandCount > 0 ? Math.min(1, strongPayoffPieces / 34) : 0;
  const avgSynQuality = synergyPieces > 0 ? Math.min(1, totalSynPts / (synergyPieces * 36)) : 0;
  const roleBalance =
    (Math.min(1, roleCounts.ramp / 10) +
      Math.min(1, roleCounts.draw / 10) +
      Math.min(1, (roleCounts.removal + roleCounts.protection) / 11) +
      Math.min(1, roleCounts.lands / 35)) /
    4;
  const curveFit = avgCmc <= 2.9 ? 1 : avgCmc <= 3.35 ? 0.85 : avgCmc <= 3.85 ? 0.65 : 0.45;
  const overallSynergy = Math.max(
    10,
    Math.min(
      96,
      Math.round(
        (synergyRatio * 46 +
          payoffRatio * 24 +
          avgSynQuality * 14 +
          roleBalance * 10 +
          curveFit * 6) *
          completenessMult
      )
    )
  );

  // Calibrated Deck Power Score (0..100) anchored to real Commander Brackets 1–5:
  // - B1 Exhibition: ~30–48 | B2 Core/Precon: ~45–58 | B3 Clash: ~58–71
  // - B4 High-Power: ~72–85 | B5 Unlimited / cEDH: ~86–98
  const gcPts = Math.min(18, exactGcCount * 3.5);
  const tutorPts = Math.min(12, exactTutorsCount * 2.5);
  const catalystPts = Math.min(10, catalystCount * 1.4 + stapleCount * 0.45);
  const highPowerPts = gcPts + tutorPts + catalystPts; // 0..40

  const interactionPts = Math.min(
    10,
    (roleCounts.removal +
      roleCounts.wipes * 1.5 +
      deckStats.roles.counterspells * 1.3 +
      roleCounts.protection * 0.8) *
      0.55
  ); // 0..10

  const speedPts =
    avgCmc <= 2.15
      ? 16
      : avgCmc <= 2.45
        ? 13
        : avgCmc <= 2.75
          ? 10.5
          : avgCmc <= 3.05
            ? 8.5
            : avgCmc <= 3.4
              ? 6
              : avgCmc <= 3.8
                ? 4
                : 2; // 2..16

  const untappedNonBasics = Math.max(0, chosenNonBasicCands.length - tappedLandsUsed);
  const manaQualityPts =
    colorId.length <= 1
      ? Math.max(3, Math.min(12, 8.5 + Math.min(3.5, untappedNonBasics * 0.7) - tappedLandsUsed * 0.8))
      : Math.max(
          2,
          Math.min(
            12,
            4 + Math.min(8, untappedNonBasics * 0.65) - tappedLandsUsed * 0.75
          )
        ); // 2..12

  const coreSkeletonBalance =
    (Math.min(1, roleCounts.ramp / 10) +
      Math.min(1, roleCounts.draw / 10) +
      Math.min(1, roleCounts.lands / 35)) /
    3;
  const fundamentalsPts = coreSkeletonBalance * 12; // 0..12
  const synergyContribPts = (overallSynergy / 100) * 10; // 0..10

  const rawPower =
    (highPowerPts +
      interactionPts +
      speedPts +
      manaQualityPts +
      fundamentalsPts +
      synergyContribPts) *
    completenessMult;
  const powerScore = Math.max(10, Math.min(98, Math.round(rawPower)));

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
    powerScore,
    saltScore,
    saltRating,
    estimatedBracket: deckStats.bracket.level,
    estimatedBracketName: deckStats.bracket.name,
    bracketReasons: deckStats.bracket.reasons,
    bracketExplanation: deckStats.bracket.summaryExplanation,
    gameChangersCount: exactGcCount,
    tutorsCount: exactTutorsCount,
    extraTurnsCount: exactEtCount,
    mldCount: exactMldCount,
    avgCmc,
    estimatedValue: estVal,
    roleCounts,
    paddedBasicCount,
    warnings,
  };
}

export interface StrongestContenderSummary {
  commander: CardData;
  colorIdentity: string[];
  powerScore: number;
  synergyScore: number;
  saltScore: number;
  saltRating: 'Mild' | 'Spicy' | 'Salty' | 'Extra Salty';
  estimatedBracket: 1 | 2 | 3 | 4 | 5;
  estimatedBracketName: string;
  avgCmc: number;
  estimatedValue: number;
  totalCards: number;
  objectiveScore: number;
}

export interface StrongestDeckSearchResult {
  best: BuiltWhatIfDeckResult;
  contenders: StrongestContenderSummary[];
  evaluatedCount: number;
}

function computeDeckObjectiveScore(
  deck: BuiltWhatIfDeckResult,
  opt?: BuilderOptimizationConfig
): number {
  const powerFocus = opt?.powerFocus ?? 'strongest';
  const saltPref = opt?.saltPreference ?? 'any';
  const bracketTarget = opt?.bracketTarget ?? 'any';

  let score: number;
  switch (powerFocus) {
    case 'synergy':
      score = deck.synergyScore * 0.65 + deck.powerScore * 0.35;
      break;
    case 'fast-curve':
      score =
        deck.powerScore * 0.45 +
        Math.max(0, 100 - deck.avgCmc * 22) * 0.35 +
        deck.synergyScore * 0.2;
      break;
    case 'battlecruiser':
      score =
        deck.synergyScore * 0.45 +
        deck.powerScore * 0.35 +
        Math.min(20, deck.avgCmc * 4.5);
      break;
    case 'budget':
      score =
        deck.powerScore * 0.42 +
        deck.synergyScore * 0.38 +
        Math.max(0, 20 - deck.estimatedValue / 25);
      break;
    case 'high-value':
      score =
        deck.powerScore * 0.48 +
        deck.synergyScore * 0.27 +
        Math.min(25, Math.log10(Math.max(10, deck.estimatedValue)) * 7.5);
      break;
    case 'strongest':
    default:
      score =
        deck.powerScore * 0.62 +
        deck.synergyScore * 0.28 +
        Math.max(0, 100 - deck.avgCmc * 18) * 0.1;
      break;
  }

  if (saltPref === 'high') {
    score += Math.min(24, deck.saltScore * 0.42);
  } else if (saltPref === 'low') {
    score -= Math.min(28, deck.saltScore * 0.75);
  } else if (saltPref === 'medium') {
    score -= Math.abs(deck.saltScore - 26) * 0.35;
  }

  if (bracketTarget !== 'any') {
    const diff = deck.estimatedBracket - bracketTarget;
    if (diff > 0) {
      score -= diff * 22;
    } else if (diff < 0) {
      score -= Math.abs(diff) * 7;
    }
  }

  // Strongly prefer complete 100-card decks over partial decks
  if (deck.totalCards < 100) {
    const frac = deck.totalCards / 100;
    score *= frac * frac;
  }

  return Math.round(score * 10) / 10;
}

/**
 * Evaluate the top owned Commanders matching all active constraints (pool mode,
 * off-limits cards, color constraint, bracket, salt, power focus) by actually building
 * full 100-card candidate decks and returning the strongest overall deck + top contenders!
 */
export function findStrongestPossibleDeck(
  pool: OwnedPoolItem[],
  options: BuildWhatIfOptions = {},
  maxCandidates = 18
): StrongestDeckSearchResult | null {
  const ranked = rankOwnedCommanders(pool, options.opt);
  if (ranked.length === 0) return null;

  const fullPoolRecs = ranked.filter((r) => r.canFill100);
  const sourceRecs = fullPoolRecs.length > 0 ? fullPoolRecs : ranked;

  // Combine top overall ranked + top raw powerEstimate commanders so goodstuff powerhouses aren't missed
  const byPower = [...sourceRecs].sort((a, b) => b.powerEstimate - a.powerEstimate);
  const candidateMap = new Map<string, CommanderRecommendation>();
  for (const r of sourceRecs.slice(0, Math.ceil(maxCandidates * 0.72))) {
    candidateMap.set(r.card.id, r);
  }
  for (const r of byPower) {
    if (candidateMap.size >= maxCandidates) break;
    if (!candidateMap.has(r.card.id)) candidateMap.set(r.card.id, r);
  }

  const evaluated: { deck: BuiltWhatIfDeckResult; objectiveScore: number }[] = [];
  for (const rec of candidateMap.values()) {
    const deck = buildSynergisticWhatIfDeck(rec.card, pool, options);
    const objectiveScore = computeDeckObjectiveScore(deck, options.opt);
    evaluated.push({ deck, objectiveScore });
  }

  if (evaluated.length === 0) return null;

  evaluated.sort(
    (a, b) =>
      b.objectiveScore - a.objectiveScore ||
      b.deck.powerScore - a.deck.powerScore ||
      b.deck.synergyScore - a.deck.synergyScore
  );

  return {
    best: evaluated[0].deck,
    contenders: evaluated.slice(0, 6).map(({ deck, objectiveScore }) => ({
      commander: deck.commander,
      colorIdentity: deck.colorIdentity,
      powerScore: deck.powerScore,
      synergyScore: deck.synergyScore,
      saltScore: deck.saltScore,
      saltRating: deck.saltRating,
      estimatedBracket: deck.estimatedBracket,
      estimatedBracketName: deck.estimatedBracketName,
      avgCmc: deck.avgCmc,
      estimatedValue: deck.estimatedValue,
      totalCards: deck.totalCards,
      objectiveScore,
    })),
    evaluatedCount: evaluated.length,
  };
}

/** Convenience: check whether a card can be added via `allowsMultipleCopies` (re-export check) */
export function isMultiCopyCard(card: CardData): boolean {
  return allowsMultipleCopies(card);
}

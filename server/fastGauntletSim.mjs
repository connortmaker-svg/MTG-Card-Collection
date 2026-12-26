// Ultra-Fast Card-Aware Headless Commander Battle Simulator.
// Simulates full 1v1 Commander games (100-card shuffled libraries, London mulligans, land drops,
// color/mana tracking, ramp, card draw, counterspells, spot removal, board wipes, protection,
// equipment/auras, commander damage, tokens, landfall, +1/+1 counters, blink, enchantress,
// artifacts/spacecraft/charge counters, spellslinger, planeswalkers, aristocrats, reanimator,
// mill, zombies, stax taxes, lifegain/drain, tutors, and 2-card infinite/instant combos)
// directly from real Scryfall card definitions at ~50–150 battles/second!

import { buildGauntletEngineDeck } from './gauntletDecks.mjs';

// Deterministic Mulberry32 PRNG for reproducible seeded battles
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rand) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Known iconic 2-card / 1-card combo roles so combo decks (and user decks with combos!) actually assemble & win with them
const COMBO_PAIRS = [
  ['thassa\'s oracle', 'demonic consultation'],
  ['thassa\'s oracle', 'tainted pact'],
  ['niv-mizzet, parun', 'curiosity'],
  ['niv-mizzet, parun', 'ophidian eye'],
  ['niv-mizzet, parun', 'tandem lookout'],
  ['niv-mizzet, the firemind', 'curiosity'],
  ['niv-mizzet, the firemind', 'ophidian eye'],
  ['sanguine bond', 'exquisite blood'],
  ['vito, thorn of the dusk rose', 'exquisite blood'],
  ['marauding blight-priest', 'exquisite blood'],
  ['heliod, sun-crowned', 'walking ballista'],
  ['isochron scepter', 'dramatic reversal'],
  ['kiki-jiki, mirror breaker', 'zealous conscripts'],
  ['kiki-jiki, mirror breaker', 'pestermite'],
  ['kiki-jiki, mirror breaker', 'deceiver exarch'],
  ['splinter twin', 'pestermite'],
  ['splinter twin', 'deceiver exarch'],
  ['mikaeus, the unhallowed', 'walking ballista'],
  ['mikaeus, the unhallowed', 'triskelion'],
  ['underworld breach', 'brain freeze'],
  ['underworld breach', 'lion\'s eye diamond'],
  ['bolas\'s citadel', 'sensei\'s divining top'],
  ['painter\'s servant', 'grindstone'],
  ['mindcrank', 'bloodchief ascension'],
  ['mindcrank', 'duskmantle guildmage'],
  ['krenko, mob boss', 'thornbite staff'],
  ['krenko, mob boss', 'umbral mantle'],
  ['basalt monolith', 'rings of brighthearth'],
  ['basalt monolith', 'kinnan, bonder prodigy'],
  ['peregrine drake', 'deadeye navigator'],
  ['food chain', 'squee, the immortal'],
  ['food chain', 'eternal scourge'],
  ['scurry oak', 'heliod, sun-crowned'],
  ['scurry oak', 'ivy lane denizen'],
  ['herd baloth', 'ivy lane denizen'],
  ['gravecrawler', 'phyrexian altar'],
  ['devoted druid', 'vizier of remedies'],
  ['time sieve', 'thopter assembly'],
  ['rooftop storm', 'acererak the archlich'],
  ['brago, king eternal', 'strionic resonator'],
  ['aetherflux reservoir', 'bolas\'s citadel'],
];

const FAST_MANA_NAMES = new Set([
  'sol ring', 'mana crypt', 'mana vault', 'chrome mox', 'mox diamond', 'mox opal',
  'mox amber', 'jeweled lotus', 'lotus petal', 'ancient tomb', 'grim monolith',
  'dark ritual', 'cabal ritual', 'jeska\'s will', 'dockside extortionist', 'gaea\'s cradle',
  'serra\'s sanctum', 'tolarian academy', 'ragavan, nimble pilferer', 'lions eye diamond',
  'lion\'s eye diamond', 'simian spirit guide', 'elvish spirit guide', 'seething song',
  'rite of flame', 'culling the weak', 'smothering tithe',
]);

const cardAnalysisCache = new Map();

export function analyzeCard(sc) {
  const name = String(sc?.name || 'Unknown');
  const lower = name.toLowerCase();
  if (cardAnalysisCache.has(lower)) return cardAnalysisCache.get(lower);

  const typeLine = String(sc?.type_line || sc?.typeLine || '');
  const typeLow = typeLine.toLowerCase();
  const oracle = String(sc?.oracle_text || sc?.oracleText || '');
  const oracleLow = oracle.toLowerCase();
  const manaCost = String(sc?.mana_cost || sc?.manaCost || '');
  const cmc = Number.isFinite(Number(sc?.cmc)) ? Number(sc.cmc) : parseManaValue(manaCost);
  const kwArr = Array.isArray(sc?.keywords) ? sc.keywords.map((k) => String(k).toLowerCase()) : [];
  const kwSet = new Set(kwArr);

  const isLand = /\bland\b/.test(typeLow) && !/\bcreature\b/.test(typeLow);
  const isCreature = /\bcreature\b/.test(typeLow);
  const isInstant = /\binstant\b/.test(typeLow);
  const isSorcery = /\bsorcery\b/.test(typeLow);
  const isArtifact = /\bartifact\b/.test(typeLow);
  const isEnchantment = /\benchantment\b/.test(typeLow);
  const isPlaneswalker = /\bplaneswalker\b/.test(typeLow);
  const isEquipment = /\bequipment\b/.test(typeLow);
  const isAura = /\baura\b/.test(typeLow);
  const isSpacecraft = /\bspacecraft\b|\bvehicle\b/.test(typeLow);
  const isLegendary = /\blegendary\b/.test(typeLow);

  const powerRaw = parseInt(String(sc?.power ?? ''), 10);
  const toughRaw = parseInt(String(sc?.toughness ?? ''), 10);
  const power = Number.isFinite(powerRaw) ? Math.max(0, powerRaw) : isCreature ? Math.max(1, Math.round(cmc * 0.85)) : 0;
  const toughness = Number.isFinite(toughRaw) ? Math.max(1, toughRaw) : isCreature ? Math.max(1, Math.round(cmc * 0.9)) : 0;
  const loyalty = parseInt(String(sc?.loyalty ?? ''), 10) || (isPlaneswalker ? 4 : 0);

  // Keywords from both keywords array and oracle text
  const hasKw = (k) => kwSet.has(k) || new RegExp(`\\b${k}\\b`, 'i').test(oracleLow);
  const flying = hasKw('flying');
  const reach = hasKw('reach');
  const trample = hasKw('trample');
  const haste = hasKw('haste');
  const vigilance = hasKw('vigilance');
  const lifelink = hasKw('lifelink');
  const deathtouch = hasKw('deathtouch');
  const firstStrike = hasKw('first strike') || hasKw('double strike');
  const doubleStrike = hasKw('double strike');
  const menace = hasKw('menace');
  const hexproof = hasKw('hexproof') || hasKw('shroud') || hasKw('ward');
  const indestructible = hasKw('indestructible');
  const unblockable = /can't be blocked/i.test(oracleLow);
  const infect = hasKw('infect') || hasKw('toxic');
  const flash = hasKw('flash');
  const defender = hasKw('defender');

  // Mana & Ramp detection
  const entersTapped = isLand && /enters (the battlefield )?tapped/i.test(oracleLow) && !/unless|pay 2 life/i.test(oracleLow);
  const isFetchLand = isLand && /search your library for a .*land/i.test(oracleLow);
  const isFastMana = FAST_MANA_NAMES.has(lower);
  const isBigManaLand = isLand && (/add \{c\}\{c\}|for each (swamp|creature|enchantment)|devotion to/i.test(oracleLow));

  let manaProd = 0;
  if (isLand) {
    manaProd = isBigManaLand ? 2 : 1;
  } else if (!isInstant && !isSorcery && (/\{t\}[^.\n]*add /i.test(oracleLow) || /add \{[wubrgc]\}/i.test(oracleLow))) {
    if (/add \{[wubrgc]\}\{[wubrgc]\}\{[wubrgc]\}/i.test(oracleLow) || /three mana/i.test(oracleLow)) manaProd = 3;
    else if (/add \{[wubrgc]\}\{[wubrgc]\}/i.test(oracleLow) || /two mana/i.test(oracleLow) || lower === 'sol ring' || lower === 'mana crypt' || lower === 'mana vault') manaProd = 2;
    else manaProd = 1;
  }
  const isRitual = (isInstant || isSorcery) && /add \{[wubrgc]\}\{[wubrgc]\}\{[wubrgc]\}|add an amount of mana|add \{r\} for each/i.test(oracleLow);
  const isLandRampSpell = !isLand && /search your library for (up to )?(a|one|two|three|any number of|x) .*land.*put (it|them) onto the battlefield/i.test(oracleLow);
  const landRampCount = isLandRampSpell
    ? (/two|three|any number|x/i.test(oracleLow) ? 2 : 1)
    : 0;
  const isExtraLandDrop = /play an additional land|play two additional lands/i.test(oracleLow);
  const isCostReducer = /spells? you cast cost .* less/i.test(oracleLow);

  // Interaction & Disruption
  const isCounterspell = (isInstant || flash) && /counter target (spell|noncreature|creature|activated|instant|sorcery)/i.test(oracleLow);
  const isFreeCounter = isCounterspell && /without paying|exile a blue card|if you control a commander/i.test(oracleLow);
  const isBoardWipe =
    /destroy all (creatures|nonland|artifacts|enchantments|permanents)|exile all (creatures|nonland|permanents)|all creatures get -\d+\/-\d+|all creatures get -x\/-x|return each nonland permanent you don't control|deals 13 damage to each creature|deals \d+ damage to each creature/i.test(oracleLow) &&
    !isLand;
  const isSpotRemoval =
    !isBoardWipe &&
    !isLand &&
    /(destroy|exile) target (creature|permanent|nonland|artifact|enchantment|planeswalker|artifact or enchantment)|target creature gets -\d+\/-\d+|return target (nonland|creature) .* to its owner's hand|deals? (\d+|x) damage to (target creature|any target)/i.test(oracleLow);
  const isProtection =
    !isLand &&
    (/(hexproof|indestructible|shroud|protection from|phase out)/i.test(oracleLow) &&
      (/target creature you control|creatures you control|equipped creature|enchanted creature|until end of turn/i.test(oracleLow)));

  // Card Draw & Tutors
  const isRepeatableDraw =
    !isInstant && !isSorcery && !isLand &&
    /(whenever|at the beginning of)[^.\n]*draw (a|two|that many) card/i.test(oracleLow);
  const isBurstDraw =
    (isInstant || isSorcery) &&
    /draw (two|three|four|five|seven|x|cards equal)|look at the top (three|four|five|seven).*put .* into your hand/i.test(oracleLow);
  const isCantrip = (isInstant || isSorcery) && cmc <= 2 && /draw a card/i.test(oracleLow);
  const isTutor =
    !isLandRampSpell &&
    !isLand &&
    /search your library for a (card|creature|artifact|enchantment|instant|sorcery|equipment|aura|planeswalker)/i.test(oracleLow);

  // Strategy Engines
  const isTokenMaker = /create (a|one|two|three|four|x|that many) .*creature tokens?/i.test(oracleLow);
  const isRepeatableTokenMaker =
    !isInstant && !isSorcery && isTokenMaker && /(whenever|at the beginning of|\{t\}:)/i.test(oracleLow);
  const isAnthem =
    !isInstant && !isSorcery &&
    /(other )?(creatures|goblins|zombies|dragons|elves|artifacts|tokens) you control get \+\d+\/\+\d+/i.test(oracleLow);
  const isOverrun =
    (isInstant || isSorcery || /enters.*creatures you control get \+/i.test(oracleLow)) &&
    /creatures you control get \+(\d+|x)\/\+(\d+|x)/i.test(oracleLow);

  // Voltron / Buffs
  let buffPower = 0;
  let buffTough = 0;
  if (isEquipment || isAura) {
    const bm = /gets? \+(\d+)\/\+(\d+)/i.exec(oracleLow);
    if (bm) {
      buffPower = parseInt(bm[1], 10) || 0;
      buffTough = parseInt(bm[2], 10) || 0;
    } else if (/\+x\/\+x|for each (artifact|enchantment|land)/i.test(oracleLow)) {
      buffPower = 4;
      buffTough = 4;
    } else if (/double strike/i.test(oracleLow)) {
      buffPower = 3;
      buffTough = 0;
    } else {
      buffPower = 1;
      buffTough = 1;
    }
  }

  // Burn & Drain
  const burnMatch = /deals? (\d+) damage to (any target|each opponent|target player|each player)/i.exec(oracleLow);
  const directBurnDmg = burnMatch ? parseInt(burnMatch[1], 10) : /deals? x damage to (any target|each opponent|target player)/i.test(oracleLow) ? 5 : 0;
  const isBurnEngine =
    !isInstant && !isSorcery &&
    /(whenever|at the beginning of)[^.\n]*deals? \d+ damage to (each opponent|any target|target opponent|each player|that player)/i.test(oracleLow);
  const isDamageAmplifier = /would deal damage.*deals? (that much plus|double|triple)/i.test(oracleLow);

  // Landfall / Counters / Blink / Enchantress / Artifacts / Spellslinger
  const isLandfall = /landfall|whenever a land (you control )?enters/i.test(oracleLow);
  const isCounterSynergy = /\+1\/\+1 counter|proliferate|charge counter|station/i.test(oracleLow);
  const isCounterDoubler = /twice that many.*counter|plus one \+1\/\+1 counter/i.test(oracleLow);
  const isBlink = /exile (up to|any number of|another|target)[^.\n]*return (it|them|those cards) to the battlefield/i.test(oracleLow);
  const isEtbValue =
    isCreature &&
    /when [^\n]* enters(,| the battlefield)[^.\n]*(draw|destroy|exile|create|search|return|gain)/i.test(oracleLow);
  const isEnchantress = /whenever you cast an enchantment|whenever an enchantment.*enters/i.test(oracleLow);
  const isArtifactSynergy = /whenever you cast an artifact|affinity for artifacts|for each artifact you control|artifact creatures you control/i.test(oracleLow);
  const isSpellslinger = /whenever you cast an instant or sorcery|whenever you cast a noncreature|prowess|magecraft/i.test(oracleLow);

  // Graveyard / Aristocrats / Reanimator / Mill
  const isSacOutlet = /sacrifice a(nother)? creature:/i.test(oracleLow);
  const isDeathDrain = /whenever (a|another) creature (you control )?dies[^.\n]*(loses? \d+ life|draw a card|create)/i.test(oracleLow);
  const isDeathDoubler = /creature dying causes a triggered ability.*triggers an additional time/i.test(oracleLow);
  const isReanimate = /return target creature card from (your|a) graveyard to the battlefield|put target creature card from a graveyard onto the battlefield/i.test(oracleLow);
  const isSelfMill = /mill (two|three|four|five)|search your library for (a|up to three) .*put (it|them) into your graveyard/i.test(oracleLow);
  const isMillOpp =
    /target (player|opponent) mills?|each opponent mills?|mills? cards equal to|reveal cards from the top of their library until/i.test(oracleLow);
  const millAmount = (() => {
    if (!isMillOpp) return 0;
    if (/half (their|that player's) library/i.test(oracleLow)) return 30;
    if (/mills? ten|mills? eight|mills? twelve/i.test(oracleLow)) return 10;
    if (/mills? four|mills? three|mills? two/i.test(oracleLow)) return 4;
    if (/toughness|power|equal to/i.test(oracleLow)) return 8;
    return 6;
  })();
  const isMillDoubler = /mills? twice that many/i.test(oracleLow);

  // Lifegain & Drain & Stax
  const isLifegain = lifelink || /you gain \d+ life|whenever.*gain \d+ life/i.test(oracleLow);
  const isLifeDrainPayoff = /whenever you gain life, (each|target) opponent loses|pay 50 life.*deals 50 damage|you have 40 or more life, you win/i.test(oracleLow);
  const isStaxTax =
    /spells? (your opponents cast|cost) \{\d+\} more|can't cast more than one spell|creatures can't attack you unless|permanents your opponents control enter tapped|don't untap/i.test(oracleLow);
  const isPillowfort = /creatures can't attack you unless their controller pays/i.test(oracleLow);
  const isAltWin = /you win the game/i.test(oracleLow);

  // Threat rating (helps AI decide what to play, counter, remove, and attack with)
  let threatScore = cmc * 1.1;
  if (isCreature) threatScore += power * 1.1 + toughness * 0.4;
  if (flying || unblockable || trample || doubleStrike) threatScore += 2.2;
  if (isRepeatableDraw || isRepeatableTokenMaker || isLandfall || isEnchantress || isSpellslinger || isDeathDrain || isBurnEngine) threatScore += 4.5;
  if (isPlaneswalker) threatScore += 4.5;
  if (isStaxTax || isDamageAmplifier || isCounterDoubler || isLifeDrainPayoff) threatScore += 4;
  if (isFastMana) threatScore += 3.5;

  const info = {
    name,
    lower,
    cmc: Math.max(0, cmc),
    isLand,
    isCreature,
    isInstant,
    isSorcery,
    isArtifact,
    isEnchantment,
    isPlaneswalker,
    isEquipment,
    isAura,
    isSpacecraft,
    isLegendary,
    power,
    toughness,
    loyalty,
    flying,
    reach,
    trample,
    haste,
    vigilance,
    lifelink,
    deathtouch,
    firstStrike,
    doubleStrike,
    menace,
    hexproof,
    indestructible,
    unblockable,
    infect,
    flash,
    defender,
    entersTapped,
    isFetchLand,
    isFastMana,
    isBigManaLand,
    manaProd,
    isRitual,
    isLandRampSpell,
    landRampCount,
    isExtraLandDrop,
    isCostReducer,
    isCounterspell,
    isFreeCounter,
    isBoardWipe,
    isSpotRemoval,
    isProtection,
    isRepeatableDraw,
    isBurstDraw,
    isCantrip,
    isTutor,
    isTokenMaker,
    isRepeatableTokenMaker,
    isAnthem,
    isOverrun,
    buffPower,
    buffTough,
    directBurnDmg,
    isBurnEngine,
    isDamageAmplifier,
    isLandfall,
    isCounterSynergy,
    isCounterDoubler,
    isBlink,
    isEtbValue,
    isEnchantress,
    isArtifactSynergy,
    isSpellslinger,
    isSacOutlet,
    isDeathDrain,
    isDeathDoubler,
    isReanimate,
    isSelfMill,
    isMillOpp,
    millAmount,
    isMillDoubler,
    isLifegain,
    isLifeDrainPayoff,
    isStaxTax,
    isPillowfort,
    isAltWin,
    threatScore,
  };

  cardAnalysisCache.set(lower, info);
  return info;
}

function parseManaValue(manaCost) {
  if (!manaCost) return 0;
  let total = 0;
  for (const m of String(manaCost).matchAll(/\{([^}]+)\}/g)) {
    const tok = m[1].toUpperCase();
    if (/^\d+$/.test(tok)) total += parseInt(tok, 10);
    else if (tok === 'X') continue;
    else total += 1;
  }
  return total;
}

function detectDeckCombos(cards) {
  const names = new Set(cards.map((c) => c.lower));
  const found = [];
  for (const [a, b] of COMBO_PAIRS) {
    if (names.has(a) && names.has(b)) {
      found.push([a, b]);
    }
  }
  return found;
}

function makePlayerState(deckObj, rand) {
  const cmdCards = (deckObj.commandersData || []).map(analyzeCard);
  const mainCards = (deckObj.main || []).map(analyzeCard);
  const allCards = [...cmdCards, ...mainCards];
  const combos = detectDeckCombos(allCards);

  // London Mulligan (free first mulligan in Commander, up to 2 mulligans looking for 2–5 lands)
  let library = shuffle(mainCards, rand);
  let hand = library.splice(0, 7);
  let mulligans = 0;

  for (let m = 0; m < 2; m++) {
    const landCount = hand.filter((c) => c.isLand).length;
    const earlyRamp = hand.filter((c) => !c.isLand && c.cmc <= 2 && (c.manaProd > 0 || c.isFastMana)).length;
    const keepable = (landCount >= 2 && landCount <= 5) || (landCount === 1 && earlyRamp >= 2);
    if (keepable) break;
    mulligans++;
    library = shuffle(mainCards, rand);
    hand = library.splice(0, 7);
  }
  if (mulligans >= 2 && hand.length > 6) {
    // Put back 1 highest-CMC non-land on 2nd mulligan (1st is free in Commander)
    hand.sort((a, b) => (a.isLand ? -1 : a.cmc) - (b.isLand ? -1 : b.cmc));
    const back = hand.pop();
    if (back) library.push(back);
  }

  return {
    name: deckObj.name || 'Deck',
    life: 40,
    poison: 0,
    commanderDamageTaken: 0,
    mulligans,
    library,
    hand,
    graveyard: [],
    commandZone: cmdCards.map((c) => ({ card: c, tax: 0 })),
    battlefield: [], // [{ card, power, toughness, loyalty, counters, tapped, sick, isCommander, isToken, attachedPower, attachedTough, grantedFlying, grantedTrample, grantedDoubleStrike, grantedHexproof, grantedIndestructible, grantedUnblockable }]
    lands: 0,
    tappedLandsThisTurn: 0,
    bonusMana: 0, // mana rocks/dorks
    combos,
    approachCastOnce: false,
    lost: false,
    lossReason: null,
  };
}

function makePermanent(card, isCommander = false, isToken = false) {
  return {
    card,
    power: card.power,
    toughness: card.toughness,
    loyalty: card.loyalty,
    counters: 0,
    tapped: false,
    sick: card.isCreature && !card.haste,
    isCommander,
    isToken,
    attachedPower: 0,
    attachedTough: 0,
    grantedFlying: false,
    grantedTrample: false,
    grantedDoubleStrike: false,
    grantedHexproof: false,
    grantedIndestructible: false,
    grantedUnblockable: false,
  };
}

function getEffPower(perm, player) {
  let p = perm.power + perm.counters + perm.attachedPower;
  const anthems = player.battlefield.filter((b) => b !== perm && b.card.isAnthem).length;
  p += anthems;
  return Math.max(0, p);
}

function getEffTough(perm, player) {
  let t = perm.toughness + perm.counters + perm.attachedTough;
  const anthems = player.battlefield.filter((b) => b !== perm && b.card.isAnthem).length;
  t += anthems;
  return Math.max(1, t);
}

function drawCards(p, count) {
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    if (p.library.length === 0) {
      p.lost = true;
      p.lossReason = 'mill';
      return drawn;
    }
    p.hand.push(p.library.shift());
    drawn++;
  }
  return drawn;
}

function millCards(target, count, sourcePlayer) {
  const mult = sourcePlayer.battlefield.some((b) => b.card.isMillDoubler) ? 2 : 1;
  const n = Math.max(0, Math.round(count * mult));
  for (let i = 0; i < n; i++) {
    if (target.library.length === 0) break;
    target.graveyard.push(target.library.shift());
  }
}

function dealNonCombatDamage(source, target, rawAmt) {
  if (rawAmt <= 0) return;
  let dmg = rawAmt;
  for (const b of source.battlefield) {
    if (b.card.isDamageAmplifier) {
      dmg = /double|twice/i.test(b.card.name + ' ' + b.card.lower) ? dmg * 2 : dmg + 2;
    }
  }
  target.life -= dmg;
  if (target.life <= 0) {
    target.lost = true;
    target.lossReason = 'life';
  }
}

function gainLife(p, opp, amt) {
  if (amt <= 0) return;
  p.life += amt;
  const drainPayoffs = p.battlefield.filter((b) => b.card.isLifeDrainPayoff).length;
  if (drainPayoffs > 0) {
    opp.life -= amt * drainPayoffs;
    if (opp.life <= 0) {
      opp.lost = true;
      opp.lossReason = 'life';
    }
  }
}

function sendToGraveyardOrCommand(owner, perm, opp) {
  const idx = owner.battlefield.indexOf(perm);
  if (idx !== -1) owner.battlefield.splice(idx, 1);
  if (perm.isCommander) {
    const existing = owner.commandZone.find((c) => c.card.lower === perm.card.lower);
    if (!existing) {
      owner.commandZone.push({ card: perm.card, tax: 2 });
    }
  } else if (!perm.isToken) {
    owner.graveyard.push(perm.card);
  }
  // Trigger aristocrats death drain!
  if (perm.card.isCreature || perm.isToken) {
    const doubler = owner.battlefield.some((b) => b.card.isDeathDoubler) ? 2 : 1;
    const drainers = owner.battlefield.filter((b) => b.card.isDeathDrain).length;
    if (drainers > 0) {
      opp.life -= drainers * doubler;
      owner.life += Math.min(drainers * doubler, 2);
      if (opp.life <= 0) {
        opp.lost = true;
        opp.lossReason = 'life';
      }
    }
  }
}

function countOpenMana(p) {
  const landMana = Math.max(0, p.lands - p.tappedLandsThisTurn);
  let rockMana = 0;
  for (const b of p.battlefield) {
    if (!b.tapped && b.card.manaProd > 0 && !b.card.isLand && !(b.card.isCreature && b.sick)) {
      rockMana += b.card.manaProd;
    }
  }
  return landMana + rockMana;
}

function getSpellTaxAgainst(caster, opp) {
  let tax = 0;
  for (const b of opp.battlefield) {
    if (b.card.isStaxTax) tax += 1;
  }
  return Math.min(3, tax);
}

function getCostReduction(caster, card) {
  let red = 0;
  for (const b of caster.battlefield) {
    if (b.card.isCostReducer) red += 1;
  }
  if (card.isArtifact) {
    const reducers = caster.battlefield.filter((b) => b.card.isArtifactSynergy && b.card.isCostReducer).length;
    red += reducers;
  }
  return Math.min(Math.max(0, card.cmc - 1), red);
}

function checkOpponentCounter(opp, spellCard, oppOpenMana) {
  if (spellCard.isLand) return { countered: false, manaSpent: 0 };
  // Only counter meaningful threats (CMC >= 3, commanders, board wipes, combo pieces, engines)
  const important = spellCard.cmc >= 3 || spellCard.isBoardWipe || spellCard.isTutor || spellCard.threatScore >= 5;
  if (!important) return { countered: false, manaSpent: 0 };

  const cIdx = opp.hand.findIndex(
    (c) => c.isCounterspell && (c.isFreeCounter || c.cmc <= oppOpenMana)
  );
  if (cIdx === -1) return { countered: false, manaSpent: 0 };
  const counter = opp.hand.splice(cIdx, 1)[0];
  opp.graveyard.push(counter);
  const spent = counter.isFreeCounter ? 0 : counter.cmc;
  return { countered: true, manaSpent: spent };
}

function triggerOnSpellCast(p, opp, card) {
  // Enchantress draw & Angel/Pegasus token engines (Sigil of the Empty Throne, Archon of Sun's Grace, Hallowed Haunting)
  if (card.isEnchantment) {
    const enchEngines = p.battlefield.filter((b) => b.card.isEnchantress).length;
    if (enchEngines > 0) drawCards(p, Math.min(3, enchEngines));
    const enchTokenMakers = p.battlefield.filter(
      (b) => b.card.isEnchantress && b.card.isTokenMaker
    ).length;
    if (enchTokenMakers > 0 && p.battlefield.length < 28) {
      p.battlefield.push(
        makePermanent(
          analyzeCard({ name: 'Angel Token', type_line: 'Creature — Angel', power: '4', toughness: '4', keywords: ['Flying'] }),
          false,
          true
        )
      );
    }
  }
  // Artifact synergy (Sai Thopters, Urza, Jhoira)
  if (card.isArtifact) {
    const artEngines = p.battlefield.filter((b) => b.card.isArtifactSynergy).length;
    if (artEngines > 0) {
      if (p.battlefield.length < 28) {
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'Thopter Token', type_line: 'Artifact Creature — Thopter', power: '1', toughness: '1', keywords: ['Flying'] }),
            false,
            true
          )
        );
      }
      if (artEngines >= 2) drawCards(p, 1);
    }
  }
  // Spellslinger (Talrand Drakes, Guttersnipe burn, Niv-Mizzet, Archmage Emeritus)
  if (card.isInstant || card.isSorcery) {
    const slingers = p.battlefield.filter((b) => b.card.isSpellslinger);
    for (const sl of slingers) {
      if (sl.card.isTokenMaker && p.battlefield.length < 28) {
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'Drake Token', type_line: 'Creature — Drake', power: '2', toughness: '2', keywords: ['Flying'] }),
            false,
            true
          )
        );
      }
      if (sl.card.isBurnEngine) dealNonCombatDamage(p, opp, 2);
      if (sl.card.isRepeatableDraw) drawCards(p, 1);
    }
  }
  // Opponent tax / Rhystic Study / Liesa lifedrain
  for (const b of opp.battlefield) {
    if (b.card.lower === 'rhystic study' || b.card.lower === 'mystic remora') {
      drawCards(opp, 1);
    }
    if (b.card.lower === 'liesa, shroud of dusk' || b.card.lower === 'kambal, consul of allocation') {
      p.life -= 2;
      if (p.life <= 0) {
        p.lost = true;
        p.lossReason = 'life';
      }
    }
  }
}

function triggerLandfall(p, opp, count = 1) {
  // Landfall triggers (Tatyova, Scute Swarm, Rampaging Baloths, Avenger, Ruin Crab)
  for (let i = 0; i < count; i++) {
    for (const b of p.battlefield) {
      if (!b.card.isLandfall) continue;
      if (b.card.isRepeatableDraw) {
        drawCards(p, 1);
        gainLife(p, opp, 1);
      }
      if (b.card.lower === 'scute swarm' && p.battlefield.length < 26) {
        const make = p.lands >= 6 ? Math.min(4, Math.max(1, p.battlefield.filter((x) => x.card.lower === 'scute swarm' || x.card.name === 'Scute Token').length)) : 1;
        for (let k = 0; k < make && p.battlefield.length < 28; k++) {
          p.battlefield.push(
            makePermanent(
              analyzeCard({ name: 'Scute Token', type_line: 'Creature — Insect', power: '1', toughness: '1' }),
              false,
              true
            )
          );
        }
      } else if (b.card.isTokenMaker && p.battlefield.length < 28) {
        const pow = b.card.lower.includes('baloth') ? '4' : b.card.lower.includes('roil') ? '2' : '1';
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'Landfall Token', type_line: 'Creature — Elemental', power: pow, toughness: pow }),
            false,
            true
          )
        );
      }
      if (b.card.lower === 'avenger of zendikar') {
        for (const x of p.battlefield) {
          if (x.isToken) x.counters += 1;
        }
      }
      if (b.card.isMillOpp) {
        millCards(opp, 3, p);
      }
    }
  }
}

function resolveSpell(p, opp, card, isCommander, rand) {
  triggerOnSpellCast(p, opp, card);
  if (p.lost || opp.lost) return;

  // Approach of the Second Sun alt win
  if (card.lower === 'approach of the second sun') {
    if (p.approachCastOnce) {
      opp.lost = true;
      opp.lossReason = 'special';
      return;
    }
    p.approachCastOnce = true;
    gainLife(p, opp, 7);
    const pos = Math.min(6, p.library.length);
    p.library.splice(pos, 0, card);
    return;
  }

  // Board Wipes
  if (card.isBoardWipe) {
    const victimsOpp = opp.battlefield.filter((b) => b.card.isCreature && !b.card.indestructible && !b.grantedIndestructible);
    for (const v of [...victimsOpp]) sendToGraveyardOrCommand(opp, v, p);
    if (!/you don't control|each creature an opponent/i.test(card.lower)) {
      const victimsSelf = p.battlefield.filter((b) => b.card.isCreature && !b.card.indestructible && !b.grantedIndestructible);
      for (const v of [...victimsSelf]) sendToGraveyardOrCommand(p, v, opp);
    }
    p.graveyard.push(card);
    return;
  }

  // Spot Removal
  if (card.isSpotRemoval && (card.isInstant || card.isSorcery)) {
    const targets = opp.battlefield
      .filter((b) => !b.card.isLand && !b.card.hexproof && !b.grantedHexproof)
      .sort((a, b) => b.card.threatScore + getEffPower(b, opp) - (a.card.threatScore + getEffPower(a, opp)));
    if (targets.length > 0) {
      sendToGraveyardOrCommand(opp, targets[0], p);
    } else if (card.directBurnDmg > 0) {
      dealNonCombatDamage(p, opp, card.directBurnDmg);
    }
    p.graveyard.push(card);
    return;
  }

  // Direct Burn Spells
  if ((card.isInstant || card.isSorcery) && card.directBurnDmg > 0) {
    dealNonCombatDamage(p, opp, card.directBurnDmg);
  }

  // Mill Spells
  if ((card.isInstant || card.isSorcery) && card.isMillOpp) {
    millCards(opp, card.millAmount, p);
  }

  // Land Ramp Spells
  if (card.isLandRampSpell) {
    let ramped = 0;
    for (let k = 0; k < card.landRampCount; k++) {
      const lIdx = p.library.findIndex((c) => c.isLand);
      if (lIdx !== -1) {
        p.library.splice(lIdx, 1);
        p.lands++;
        ramped++;
      }
    }
    if (ramped > 0) triggerLandfall(p, opp, ramped);
  }

  // Tutors: fetch missing combo piece first, else biggest impact card!
  if (card.isTutor) {
    let fetchedIdx = -1;
    // Check if we own one half of a combo and can tutor the other half!
    const have = new Set([
      ...p.hand.map((c) => c.lower),
      ...p.battlefield.map((b) => b.card.lower),
      ...p.commandZone.map((c) => c.card.lower),
    ]);
    for (const [a, b] of p.combos) {
      const want = have.has(a) && !have.has(b) ? b : have.has(b) && !have.has(a) ? a : null;
      if (want) {
        fetchedIdx = p.library.findIndex((c) => c.lower === want);
        if (fetchedIdx !== -1) break;
      }
    }
    if (fetchedIdx === -1 && p.library.length > 0) {
      // Grab highest threat/synergy non-land card
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < p.library.length; i++) {
        const c = p.library[i];
        if (c.isLand) continue;
        const sc = c.threatScore + (c.isBoardWipe ? 3 : 0) + (c.isRepeatableDraw ? 4 : 0);
        if (sc > bestScore) {
          bestScore = sc;
          bestIdx = i;
        }
      }
      fetchedIdx = bestIdx;
    }
    if (fetchedIdx !== -1) {
      const found = p.library.splice(fetchedIdx, 1)[0];
      p.hand.push(found);
    }
  }

  // Reanimation Spells
  if (card.isReanimate) {
    const gyCreatures = p.graveyard
      .map((c, idx) => ({ c, idx }))
      .filter((x) => x.c.isCreature)
      .sort((a, b) => b.c.cmc + b.c.power - (a.c.cmc + a.c.power));
    if (gyCreatures.length > 0) {
      const picked = p.graveyard.splice(gyCreatures[0].idx, 1)[0];
      p.battlefield.push(makePermanent(picked, false, false));
    }
  }

  // Self-Mill / Graveyard Fillers
  if (card.isSelfMill) {
    for (let i = 0; i < 3 && p.library.length > 0; i++) {
      p.graveyard.push(p.library.shift());
    }
  }

  // Burst Draw / Cantrips
  if (card.isBurstDraw) {
    drawCards(p, card.cmc >= 4 ? 3 : 2);
  } else if (card.isCantrip) {
    drawCards(p, 1);
  }

  // Token Sorceries/Instants
  if ((card.isInstant || card.isSorcery) && card.isTokenMaker) {
    const count = Math.min(4, Math.max(2, Math.round(card.cmc * 0.8)));
    for (let i = 0; i < count && p.battlefield.length < 28; i++) {
      p.battlefield.push(
        makePermanent(
          analyzeCard({ name: 'Token', type_line: 'Creature — Soldier', power: '1', toughness: '1' }),
          false,
          true
        )
      );
    }
  }

  // Overrun Finishers (Craterhoof, Overwhelming Stampede, etc.)
  if (card.isOverrun) {
    const myCreatures = p.battlefield.filter((b) => b.card.isCreature);
    const boost = Math.max(3, Math.min(8, myCreatures.length));
    for (const cr of myCreatures) {
      cr.attachedPower += boost;
      cr.grantedTrample = true;
    }
  }

  // Permanents enter the battlefield!
  if (!card.isInstant && !card.isSorcery) {
    const perm = makePermanent(card, isCommander, false);
    // Spacecraft/Vehicles crew or station into active threats once enough artifacts/creatures exist
    if (card.isSpacecraft && !card.isCreature) {
      perm.power = Math.max(3, card.cmc);
      perm.toughness = Math.max(4, card.cmc + 1);
    }
    p.battlefield.push(perm);

    // ETB creature effects (Mulldrifter, Ravenous Chupacabra, Craterhoof, Avenger, Gray Merchant)
    if (card.lower === 'avenger of zendikar') {
      const plants = Math.min(7, Math.max(3, p.lands));
      for (let i = 0; i < plants && p.battlefield.length < 28; i++) {
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'Plant Token', type_line: 'Creature — Plant', power: '1', toughness: '2' }),
            false,
            true
          )
        );
      }
    } else if (card.isEtbValue) {
      if (/draw/i.test(card.name.toLowerCase()) || card.isRepeatableDraw) drawCards(p, 1);
      if (card.isSpotRemoval) {
        const oppCr = opp.battlefield.filter((b) => b.card.isCreature && !b.card.hexproof);
        if (oppCr.length > 0) sendToGraveyardOrCommand(opp, oppCr[0], p);
      }
      if (card.isTokenMaker) {
        for (let i = 0; i < 2 && p.battlefield.length < 28; i++) {
          p.battlefield.push(
            makePermanent(
              analyzeCard({ name: 'ETB Token', type_line: 'Creature — Token', power: '1', toughness: '1' }),
              false,
              true
            )
          );
        }
      }
    }
    if (card.lower === 'gray merchant of asphodel') {
      const dev = Math.min(12, 2 + p.battlefield.filter((b) => !b.card.isLand).length);
      dealNonCombatDamage(p, opp, dev);
      gainLife(p, opp, dev);
    }

    // Impact Tremors / Purphoros / Terror of the Peaks ETB creature burn
    if (card.isCreature) {
      const etbBurners = p.battlefield.filter((b) => b !== perm && b.card.isBurnEngine).length;
      if (etbBurners > 0) {
        dealNonCombatDamage(p, opp, etbBurners * (card.power >= 4 ? 3 : 1));
      }
      // Soul Warden lifegain triggers
      const soulWardens = p.battlefield.filter((b) => b.card.isLifegain && b.card.cmc <= 2).length;
      if (soulWardens > 0) gainLife(p, opp, soulWardens);
    }

    // Equipment & Auras immediately attach to Commander (or strongest creature) for Voltron!
    if (card.isEquipment || card.isAura) {
      const host =
        p.battlefield.find((b) => b.isCommander) ||
        p.battlefield
          .filter((b) => b.card.isCreature)
          .sort((a, b) => getEffPower(b, p) - getEffPower(a, p))[0];
      if (host) {
        host.attachedPower += card.buffPower;
        host.attachedTough += card.buffTough;
        if (card.flying) host.grantedFlying = true;
        if (card.trample) host.grantedTrample = true;
        if (card.doubleStrike) host.grantedDoubleStrike = true;
        if (card.hexproof || card.isProtection) host.grantedHexproof = true;
        if (card.indestructible) host.grantedIndestructible = true;
        if (card.unblockable) host.grantedUnblockable = true;
        if (card.haste) host.sick = false;
      }
    }
  } else {
    p.graveyard.push(card);
  }
  void rand;
}

function checkComboVictory(p, opp, oppOpenMana) {
  if (p.combos.length === 0) return false;
  const onBoardOrHand = new Set([
    ...p.battlefield.map((b) => b.card.lower),
    ...p.hand.map((c) => c.lower),
  ]);
  for (const [a, b] of p.combos) {
    if (!onBoardOrHand.has(a) || !onBoardOrHand.has(b)) continue;
    // Need enough mana to cast whichever piece(s) are still in hand
    const cardA = p.hand.find((c) => c.lower === a);
    const cardB = p.hand.find((c) => c.lower === b);
    const needed = (cardA ? cardA.cmc : 0) + (cardB ? cardB.cmc : 0);
    if (countOpenMana(p) >= needed) {
      // Check if opponent holds up a counterspell!
      const c = checkOpponentCounter(opp, cardA || cardB || { cmc: 4, isLand: false, threatScore: 10 }, oppOpenMana);
      if (c.countered) {
        if (cardA) p.hand.splice(p.hand.indexOf(cardA), 1);
        else if (cardB) p.hand.splice(p.hand.indexOf(cardB), 1);
        return false;
      }
      opp.lost = true;
      opp.lossReason = 'combo';
      return true;
    }
  }
  return false;
}

function runCombat(att, def) {
  const attackers = att.battlefield.filter(
    (b) => (b.card.isCreature || b.card.isSpacecraft) && !b.tapped && !b.sick && !b.card.defender && getEffPower(b, att) > 0
  );
  if (attackers.length === 0) return;

  // Pillowfort tax (Ghostly Prison / Sphere of Safety) limits number of attackers!
  const pillowforts = def.battlefield.filter((b) => b.card.isPillowfort).length;
  let eligible = [...attackers].sort((a, b) => getEffPower(b, att) - getEffPower(a, att));
  if (pillowforts > 0) {
    const maxAffordable = Math.max(1, Math.floor(countOpenMana(att) / (pillowforts * 2)) + 1);
    eligible = eligible.slice(0, maxAffordable);
  }

  const blockers = def.battlefield.filter((b) => b.card.isCreature && !b.tapped);
  const flyBlockers = blockers.filter((b) => b.card.flying || b.card.reach || b.grantedFlying);

  // Check lethal alpha-strike or favorable attacks
  const flyingAtt = eligible.filter((a) => a.card.flying || a.grantedFlying || a.card.unblockable || a.grantedUnblockable);
  const groundAtt = eligible.filter((a) => !flyingAtt.includes(a));
  const estFlyDmg = flyingAtt.slice(flyBlockers.length).reduce((s, a) => s + getEffPower(a, att) * (a.card.doubleStrike || a.grantedDoubleStrike ? 2 : 1), 0);
  const remGroundBlk = Math.max(0, blockers.length - Math.min(flyBlockers.length, flyingAtt.length));
  const estGroundDmg = groundAtt.slice(remGroundBlk).reduce((s, a) => s + getEffPower(a, att) * (a.card.doubleStrike || a.grantedDoubleStrike ? 2 : 1), 0);
  const isAlphaLethal = estFlyDmg + estGroundDmg >= def.life;
  const isSwarmAdvantage = eligible.length >= blockers.length + 2;

  const chosen = [];
  for (const a of eligible) {
    if (isAlphaLethal || isSwarmAdvantage) {
      chosen.push(a);
      continue;
    }
    const pw = getEffPower(a, att);
    const tg = getEffTough(a, att);
    const isUnblk = a.card.unblockable || a.grantedUnblockable;
    const isFly = a.card.flying || a.grantedFlying;
    const isInd = a.card.indestructible || a.grantedIndestructible;
    const isFS = a.card.firstStrike || a.card.doubleStrike || a.grantedDoubleStrike;
    const relBlockers = isUnblk ? [] : isFly ? flyBlockers : blockers;
    const killers = relBlockers.filter((b) => {
      if (isInd) return false;
      if (isFS && !b.card.firstStrike && pw >= getEffTough(b, def)) return false;
      return getEffPower(b, def) >= tg || b.card.deathtouch;
    });
    if (relBlockers.length === 0 || killers.length === 0 || a.card.deathtouch || a.card.trample || a.card.vigilance) {
      chosen.push(a);
    }
  }

  if (chosen.length === 0) return;

  // Tap non-vigilance attackers & fire attack triggers (e.g. Kaalia cheating Angel/Demon/Dragon!)
  for (const a of [...chosen]) {
    if (!a.card.vigilance) a.tapped = true;
    if (a.card.lower.includes('kaalia of the vast')) {
      const bigIdx = att.hand.findIndex(
        (c) => c.isCreature && /angel|demon|dragon/i.test(c.name + ' ' + c.lower) || (c.isCreature && c.flying && c.cmc >= 5)
      );
      if (bigIdx !== -1) {
        const cheated = att.hand.splice(bigIdx, 1)[0];
        const cheatedPerm = makePermanent(cheated, false, false);
        cheatedPerm.tapped = true;
        cheatedPerm.sick = false;
        att.battlefield.push(cheatedPerm);
        chosen.push(cheatedPerm);
      }
    }
  }

  // Defender assigns optimal blockers
  const freeBlockers = [...blockers];
  const orderedAtt = [...chosen].sort((a, b) => getEffPower(b, att) - getEffPower(a, att));
  const deadAtt = [];
  const deadDef = [];

  for (const a of orderedAtt) {
    const pw = getEffPower(a, att);
    const tg = getEffTough(a, att);
    const hits = a.card.doubleStrike || a.grantedDoubleStrike ? 2 : 1;
    const isUnblk = a.card.unblockable || a.grantedUnblockable;
    const isFly = a.card.flying || a.grantedFlying;
    const isTrample = a.card.trample || a.grantedTrample;

    let blocker = null;
    if (!isUnblk) {
      const valid = freeBlockers.filter((b) => !isFly || b.card.flying || b.card.reach || b.grantedFlying);
      if (valid.length > 0 && (!a.card.menace || valid.length >= 2)) {
        // Prefer profitable block (kills attacker & survives), else trade vs big attacker, else chump if dying
        blocker =
          valid.find((b) => getEffPower(b, def) >= tg && getEffTough(b, def) > pw) ||
          valid.find((b) => (getEffPower(b, def) >= tg || b.card.deathtouch) && pw >= 4) ||
          (def.life <= pw * hits + 6 ? valid.sort((x, y) => getEffPower(x, def) - getEffPower(y, def))[0] : null);
      }
    }

    if (blocker) {
      freeBlockers.splice(freeBlockers.indexOf(blocker), 1);
      const bPow = getEffPower(blocker, def);
      const bTgh = getEffTough(blocker, def);
      const aKillsB = (pw * hits >= bTgh || a.card.deathtouch) && !blocker.card.indestructible && !blocker.grantedIndestructible;
      const aFS = a.card.firstStrike || a.card.doubleStrike || a.grantedDoubleStrike;
      const bDealsBack = !(aFS && !blocker.card.firstStrike && aKillsB);
      const bKillsA = bDealsBack && (bPow >= tg || blocker.card.deathtouch) && !a.card.indestructible && !a.grantedIndestructible;

      if (aKillsB) deadDef.push(blocker);
      if (bKillsA) deadAtt.push(a);

      // Trample excess damage
      if (isTrample && pw * hits > bTgh) {
        const excess = pw * hits - bTgh;
        def.life -= excess;
        if (a.isCommander) def.commanderDamageTaken += excess;
        if (a.card.lifelink) gainLife(att, def, excess);
      }
      if (a.card.lifelink && !isTrample) gainLife(att, def, Math.min(pw * hits, bTgh));
    } else {
      // Unblocked! Attack Planeswalker if defender controls a high-threat one & not lethal to player
      const pwTarget = def.battlefield.find((b) => b.card.isPlaneswalker && b.loyalty > 0);
      const totalDmg = pw * hits;
      if (pwTarget && totalDmg < def.life && !a.isCommander) {
        pwTarget.loyalty -= totalDmg;
        if (pwTarget.loyalty <= 0) deadDef.push(pwTarget);
      } else {
        def.life -= totalDmg;
        if (a.isCommander) def.commanderDamageTaken += totalDmg;
        if (a.card.infect) def.poison += totalDmg;
        if (a.card.lifelink) gainLife(att, def, totalDmg);
      }
      // Combat damage triggers (Brago blink, Wyleth/Toski draw, Ancient Copper Dragon treasure, etc.)
      if (a.card.isBlink) {
        const etbs = att.battlefield.filter((b) => b.card.isEtbValue).length;
        drawCards(att, Math.max(1, Math.min(3, etbs)));
      }
      if (a.isCommander && a.card.lower.includes('wyleth')) {
        drawCards(att, Math.min(4, 1 + Math.floor(a.attachedPower / 2)));
      }
    }
  }

  for (const d of deadDef) sendToGraveyardOrCommand(def, d, att);
  for (const d of deadAtt) sendToGraveyardOrCommand(att, d, def);

  if (def.life <= 0) {
    def.lost = true;
    def.lossReason = 'life';
  } else if (def.commanderDamageTaken >= 21) {
    def.lost = true;
    def.lossReason = 'commander_damage';
  } else if (def.poison >= 10) {
    def.lost = true;
    def.lossReason = 'poison';
  }
}

function runTurn(p, opp, round, isVeryFirstTurn, rand) {
  // 1. Untap & clear summoning sickness
  p.tappedLandsThisTurn = 0;
  for (const b of p.battlefield) {
    b.tapped = false;
    b.sick = false;
  }

  // 2. Upkeep / Engine Triggers (Phyrexian Arena, Planeswalkers, +1/+1 counters, Krenko, Phenax, Meren, Aetherflux)
  for (const b of [...p.battlefield]) {
    if (b.card.isPlaneswalker) {
      b.loyalty += 1;
      drawCards(p, 1);
      if (b.card.isTokenMaker && p.battlefield.length < 28) {
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'PW Token', type_line: 'Creature — Beast', power: '2', toughness: '2' }),
            false,
            true
          )
        );
      }
    }
    if (b.card.isRepeatableDraw && !b.card.isLandfall && !b.card.isEnchantress && !b.card.isSpellslinger) {
      if (round % 2 === 0 || b.card.lower.includes('arena') || b.card.lower.includes('sylvan library')) {
        drawCards(p, 1);
      }
    }
    if (b.card.isRepeatableTokenMaker && !b.card.isLandfall && !b.card.isSpellslinger && p.battlefield.length < 26) {
      const makeN = b.card.lower.includes('krenko')
        ? Math.min(6, Math.max(1, p.battlefield.filter((x) => x.card.isCreature).length))
        : 1;
      for (let t = 0; t < makeN && p.battlefield.length < 28; t++) {
        p.battlefield.push(
          makePermanent(
            analyzeCard({ name: 'Engine Token', type_line: 'Creature — Goblin', power: '1', toughness: '1' }),
            false,
            true
          )
        );
      }
    }
    if (b.card.isCounterSynergy && b.card.isCreature) {
      const mult = p.battlefield.some((x) => x.card.isCounterDoubler) ? 2 : 1;
      b.counters += mult;
    }
    if (b.card.isMillOpp && (b.card.isCreature || b.card.isArtifact || b.card.isEnchantment)) {
      // Phenax / Mesmeric Orb / Consuming Aberration / Psychic Corrosion mill ticks
      const amt = b.card.isCreature ? Math.max(4, getEffTough(b, p)) : Math.max(3, Math.round(b.card.millAmount * 0.6));
      millCards(opp, amt, p);
    }
    if (b.card.lower.includes('phenax, god of deception')) {
      // Phenax lets all other creatures tap to mill equal to their toughness!
      const extraMill = p.battlefield
        .filter((x) => x !== b && x.card.isCreature)
        .reduce((s, x) => s + getEffTough(x, p), 0);
      if (extraMill > 0) millCards(opp, Math.min(20, extraMill), p);
    }
    if (b.card.isBurnEngine && !b.card.isSpellslinger) {
      // Group slug & pingers (Sulfuric Vortex, Manabarbs, Pyrohemia, Thermo-Alchemist, Spear Spewer)
      const baseBurn = b.card.cmc >= 3 ? 2 : 1;
      dealNonCombatDamage(p, opp, baseBurn);
    }
    if (b.card.lower === 'aetherflux reservoir' && p.life >= 52) {
      p.life -= 50;
      dealNonCombatDamage(p, opp, 50);
    }
    if (b.card.lower === 'felidar sovereign' && p.life >= 40) {
      opp.lost = true;
      opp.lossReason = 'special';
    }
    if (b.card.lower.includes('meren') && p.graveyard.some((c) => c.isCreature)) {
      const idx = p.graveyard.findIndex((c) => c.isCreature && c.cmc <= round);
      if (idx !== -1) {
        const rev = p.graveyard.splice(idx, 1)[0];
        p.battlefield.push(makePermanent(rev, false, false));
      }
    }
  }
  if (p.lost || opp.lost) return;

  // 3. Draw step (first player still draws in multiplayer Commander; in 1v1 skip T1 draw for Seat 0)
  if (!isVeryFirstTurn) {
    drawCards(p, 1);
    if (p.lost) return;
  }

  // 4. Land drop(s)
  const extraDrops = p.battlefield.filter((b) => b.card.isExtraLandDrop).length;
  const maxDrops = 1 + Math.min(2, extraDrops);
  for (let d = 0; d < maxDrops; d++) {
    const landIdx = p.hand.findIndex((c) => c.isLand);
    if (landIdx === -1) break;
    const land = p.hand.splice(landIdx, 1)[0];
    p.lands += land.isBigManaLand && p.lands >= 4 ? 2 : 1;
    if (land.entersTapped) p.tappedLandsThisTurn++;
    triggerLandfall(p, opp, land.isFetchLand ? 2 : 1);
  }

  // 5. Main Phase 1: Check for Combo Win, then cast best curve spells + Commander!
  let oppOpenMana = countOpenMana(opp);
  if (checkComboVictory(p, opp, oppOpenMana)) return;

  let availableMana = countOpenMana(p);
  // Cast Rituals for temporary burst mana
  const ritualIdx = p.hand.findIndex((c) => c.isRitual && c.cmc <= availableMana);
  if (ritualIdx !== -1) {
    const rit = p.hand.splice(ritualIdx, 1)[0];
    availableMana = availableMana - rit.cmc + Math.max(rit.cmc + 2, 3);
    p.graveyard.push(rit);
    triggerOnSpellCast(p, opp, rit);
  }

  // Hold back 2 mana if we have a counterspell and opponent has threats
  const hasCounter = p.hand.some((c) => c.isCounterspell && !c.isFreeCounter);
  const spellTax = getSpellTaxAgainst(p, opp);
  const oppRuleOfLaw = opp.battlefield.some((b) => /rule of law|deafening silence|archon of emeria/i.test(b.card.lower));
  const maxCasts = oppRuleOfLaw ? 1 : 4;

  for (let castNum = 0; castNum < maxCasts; castNum++) {
    if (p.lost || opp.lost) return;
    const myBoardPow = p.battlefield.filter((b) => b.card.isCreature).reduce((s, b) => s + getEffPower(b, p), 0);
    const oppBoardPow = opp.battlefield.filter((b) => b.card.isCreature).reduce((s, b) => s + getEffPower(b, opp), 0);

    // Build candidate list: hand spells + command zone commander(s)
    const candidates = [];
    p.hand.forEach((c, idx) => {
      if (c.isLand || c.isCounterspell || c.isRitual) return;
      const effCost = Math.max(0, c.cmc - getCostReduction(p, c) + spellTax);
      if (effCost > availableMana) return;
      // Don't waste a board wipe when ahead on board!
      if (c.isBoardWipe && myBoardPow >= oppBoardPow + 4) return;
      // Don't waste spot removal on an empty opponent board (unless burn)
      if (c.isSpotRemoval && !c.directBurnDmg && opp.battlefield.filter((b) => !b.card.isLand).length === 0) return;

      let priority = c.threatScore + effCost * 0.8;
      if (round <= 4 && (c.manaProd > 0 || c.isLandRampSpell || c.isFastMana)) priority += 9;
      if (c.isBoardWipe && oppBoardPow >= myBoardPow + 6) priority += 12;
      if (c.isSpotRemoval && oppBoardPow >= 6) priority += 6;
      if (c.isTutor && p.combos.length > 0) priority += 9;
      if (c.isOverrun && p.battlefield.filter((b) => b.card.isCreature).length >= 3) priority += 11;
      candidates.push({ source: 'hand', idx, card: c, cost: effCost, priority });
    });

    p.commandZone.forEach((cz, idx) => {
      const effCost = Math.max(0, cz.card.cmc + cz.tax - getCostReduction(p, cz.card) + spellTax);
      if (effCost > availableMana) return;
      candidates.push({
        source: 'command',
        idx,
        card: cz.card,
        cost: effCost,
        priority: cz.card.threatScore + 7.5, // Decks love casting their Commander!
      });
    });

    if (candidates.length === 0) break;
    candidates.sort((a, b) => b.priority - a.priority);
    const pick = candidates[0];

    // If holding counterspell mana and pick is low-impact late game, pass
    if (hasCounter && castNum > 0 && availableMana - pick.cost < 2 && pick.priority < 7) break;

    availableMana -= pick.cost;
    if (pick.source === 'hand') {
      p.hand.splice(pick.idx, 1);
    } else {
      p.commandZone.splice(pick.idx, 1);
    }

    const counterRes = checkOpponentCounter(opp, pick.card, oppOpenMana);
    if (counterRes.countered) {
      oppOpenMana = Math.max(0, oppOpenMana - counterRes.manaSpent);
      if (pick.source === 'command') {
        p.commandZone.push({ card: pick.card, tax: (p.commandZone.find((c) => c.card === pick.card)?.tax || 0) + 2 });
      } else {
        p.graveyard.push(pick.card);
      }
      continue;
    }

    resolveSpell(p, opp, pick.card, pick.source === 'command', rand);
    // Mana rocks played this turn can immediately add to mana pool if non-creature!
    if (!pick.card.isCreature && pick.card.manaProd > 0 && !pick.card.isLand) {
      availableMana += pick.card.manaProd;
    }
  }

  if (p.lost || opp.lost) return;

  // 6. Combat Phase
  runCombat(p, opp);
  if (p.lost || opp.lost) return;

  // 7. End step: discard down to 7
  while (p.hand.length > 7) {
    p.hand.sort((a, b) => (a.isLand ? 0 : a.cmc) - (b.isLand ? 0 : b.cmc));
    const disc = p.hand.pop();
    if (disc) p.graveyard.push(disc);
  }
}

export function runFastCommanderBattle(userDeck, oppDeck, { seed, userFirst, maxRounds = 18 }) {
  const startMs = Date.now();
  const rand = makeRng(seed);

  const p0 = makePlayerState(userFirst ? userDeck : oppDeck, rand);
  const p1 = makePlayerState(userFirst ? oppDeck : userDeck, rand);

  const userP = userFirst ? p0 : p1;
  const oppP = userFirst ? p1 : p0;

  let round = 1;
  for (round = 1; round <= maxRounds; round++) {
    runTurn(p0, p1, round, round === 1, rand);
    if (p0.lost || p1.lost) break;
    runTurn(p1, p0, round, false, rand);
    if (p0.lost || p1.lost) break;
  }

  let outcome = 'draw';
  let winMethod = 'turn_cap';

  if (oppP.lost && !userP.lost) {
    outcome = 'win';
    winMethod = oppP.lossReason || 'life';
  } else if (userP.lost && !oppP.lost) {
    outcome = 'loss';
    winMethod = userP.lossReason || 'life';
  } else if (userP.lost && oppP.lost) {
    outcome = 'draw';
    winMethod = 'draw';
  } else {
    // Round cap adjudication only for commanding lead
    const score = (pl) =>
      pl.life +
      pl.battlefield.filter((b) => b.card.isCreature).reduce((s, b) => s + getEffPower(b, pl) * 1.6, 0) +
      pl.hand.length * 1.2;
    const diff = score(userP) - score(oppP);
    if (diff >= 15) {
      outcome = 'win';
      winMethod = 'adjudicated_win';
    } else if (diff <= -15) {
      outcome = 'loss';
      winMethod = 'adjudicated_loss';
    } else {
      outcome = 'draw';
      winMethod = 'turn_cap';
    }
  }

  return {
    cancelled: false,
    outcome,
    winMethod,
    turns: Math.min(round, maxRounds),
    userLife: userP.life,
    oppLife: oppP.life,
    userMulligans: userP.mulligans,
    userFirst,
    steps: round * 4,
    durationMs: Date.now() - startMs,
  };
}

export function buildFastGauntletDeck(archetypeId) {
  return buildGauntletEngineDeck(archetypeId);
}

// The built-in AI: plays a seat by answering the same decisions an agent gets, with simple rules of thumb. It plays
// a land each turn, casts the biggest spells it can afford in its main phases, counters and removes threats now and
// then, attacks when the attack looks safe or lethal, and blocks to trade up or to survive.

import { strList } from "./decision.js";

const manaValue = (cost) => {
  if (!cost) return 0;
  let n = 0;
  for (const m of String(cost).matchAll(/\{([^}]+)\}/g)) { const s = m[1]; if (/^\d+$/.test(s)) n += +s; else if (s !== "X") n += 1; }
  return n;
};

/** Minimum mana needed to cast a cost (discounting Phyrexian {X/P} pips when life is healthy). */
const minManaNeeded = (cost, canPayLife) => {
  if (!cost) return 0;
  let n = 0;
  for (const m of String(cost).matchAll(/\{([^}]+)\}/g)) {
    const s = m[1].toUpperCase();
    if (/^\d+$/.test(s)) n += +s;
    else if (s === "X") continue;
    else if (canPayLife && /\/P$/.test(s)) continue;
    else n += 1;
  }
  return n;
};

/** Estimate maximum mana a player can produce right now so the bot skips obviously unpayable budget-overflow offers. */
function maxAvailableMana(state, m) {
  let total = Object.values(m?.mana_pool || {}).reduce((a, b) => a + (b || 0), 0);
  let hasReducer = false;
  for (const c of m?.battlefield || []) {
    const txt = c.text || "";
    if (/spells? you cast cost .* less/i.test(txt)) hasReducer = true;
    if (c.tapped) continue;
    const isLand = /\bLand\b/.test(c.type || "");
    const tapsForMana = /\{T\}[^.\n]*Add /i.test(txt);
    if (!isLand && !tapsForMana) continue;
    // Summoning-sick creatures can't tap for mana unless they have haste
    if (!isLand && /\bCreature\b/.test(c.type || "") && c.summoning_sick && !/haste/i.test(c.keywords || "")) continue;
    if (/Add \{[WUBRGC]\}\{[WUBRGC]\}\{[WUBRGC]\}|three mana/i.test(txt)) total += 3;
    else if (/Add \{[WUBRGC]\}\{[WUBRGC]\}|two mana/i.test(txt)) total += 2;
    else total += 1;
  }
  return { total, hasReducer };
}

const HAS_COST_REDUCTION = /affinity|convoke|delve|improvise|emerge|undergrowth|less to cast|without paying|alternative cost|evoke|dash|blitz|plot|foretell|prototype|ninjutsu|freerunning|overload|flashback|escape|disturb|warp|cascade|discover|suspend/i;

function me(state) { return state?.players.find((p) => p.is_you) || null; }
function opponents(state) { return (state?.players || []).filter((p) => !p.is_you && !p.has_lost); }
const creatures = (p) => (p?.battlefield || []).filter((c) => c.power != null && /Creature/.test(c.type || ""));
const num = (x) => (typeof x === "number" ? x : parseInt(x, 10) || 0);

function cardById(state, id) {
  for (const p of state?.players || []) for (const z of ["battlefield", "hand", "graveyard", "command_zone"]) for (const c of p[z] || []) if (c.id === id) return { c, p, z };
  return null;
}

/** How a spell's text sounds: hurts someone, or helps its caster. */
function hostileText(t) {
  t = t || "";
  if (/(gets|get) \+\d+\/\+\d+|gains? (flying|hexproof|indestructible|lifelink|trample|haste|vigilance)|untap target|put .* \+1\/\+1 counter|return target .* card from your graveyard/i.test(t)
      && !/-\d+\/-\d+/.test(t)) return false;
  return /deals? (\d+|X) damage|destroy|exile target|counter target|-\d+\/-\d+|tap target|return target .* to its owner's hand|sacrifice|fights?|can't attack|can't block|doesn't untap|loses all abilities|gain control|discards?/i.test(t);
}
function damageOf(t) { const m = /deals? (\d+) damage/i.exec(t || ""); return m ? +m[1] : 0; }

const mem = new WeakMap();
function memory(seat, turn) {
  let m = mem.get(seat);
  if (!m || m.turn !== turn) { m = { turn, used: new Map() }; mem.set(seat, m); }
  return m;
}

export function botAnswer(d, state, seat) {
  const p = d.payload;
  const opts = d.options;
  const ids = (os) => os.map((o) => o.id);
  switch (d.type) {
    case "priority": return priority(d, state, seat);
    case "declare_attackers": return { attacks: attacks(p, state) };
    case "declare_blockers": return { blocks: blocks(p, state) };
    case "assign_amounts": return { auto: true };
    case "number": {
      const lo = p.min ?? 0, hi = p.max;
      if (/\bX\b/.test(p.prompt) && p.untapped_mana_sources != null) {
        const want = Math.max(lo, p.untapped_mana_sources - 1);
        return { number: hi == null ? want : Math.min(hi, want) };
      }
      return { number: lo };
    }
    case "order": return d.defaultAnswer;
    case "text": return d.defaultAnswer;
    case "choose": break;
    default: return d.defaultAnswer;
  }
  // choose
  const buttons = opts.filter((o) => o.id === "ok" || o.id === "cancel" || o.id === "pool");
  const text = (o) => (o.text || "").toLowerCase();
  if (buttons.some((o) => /'keep'/.test(text(o)))) return { choices: [keepOrMulligan(state, p.prompt) ? "ok" : "cancel"] };
  if (buttons.some((o) => /'play'/.test(text(o)))) return { choices: ["ok"] };
  // a cost automatic payment couldn't pay: pay Phyrexian life if safe, else back out of the spell
  if (/pay mana cost/i.test(p.prompt)) {
    const lifeOpt = opts.find((o) => o.id === "life");
    if (lifeOpt && (me(state)?.life ?? 0) > 4) return { choices: ["life"] };
    return { choices: [p.error && /couldn't pay/.test(p.error) ? "cancel" : "ok"] };
  }
  const ents = opts.filter((o) => !buttons.includes(o));
  const min = p.min ?? 0, max = p.max ?? ents.length;
  if (/bottom of your library/i.test(p.prompt) && /mulligan/i.test(p.prompt)) return { choices: ids(putBack(ents, state, min)) };
  if (/choose the cards to put on the BOTTOM/i.test(p.prompt)) return { choices: ids(scryBottom(ents, state)) };
  if (/graveyard/i.test(p.prompt) && /choose the cards to put/i.test(p.prompt)) return { choices: ids(scryBottom(ents, state)) };
  if (ents.length && (p.intent || /target/i.test(p.prompt))) {
    const picked = targets(ents, state, p, Math.max(1, min), max);
    if (picked.length >= min && picked.length) return { choices: ids(picked) };
  }
  if (min === 0 && buttons.find((o) => o.id === "ok")) return { choices: ["ok"] };
  if (ents.length) return { choices: ids(ents.slice(0, Math.max(min, 1)).slice(0, max)) };
  return d.defaultAnswer;
}

function keepOrMulligan(state, prompt) {
  const hand = me(state)?.hand;
  const mulls = parseInt((/mulligans so far: (\d+)/.exec(prompt || "") || [])[1] || "0", 10);
  if (mulls >= 2) return true;
  let lands;
  if (hand && hand.length) lands = hand.filter((c) => /\bLand\b/.test(c.type || "")).length;
  else {
    const list = (/Your hand: (.*)$/.exec(prompt || "") || [])[1];
    if (!list) return true;
    lands = list.split(", ").filter((n) => /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$|Land/i.test(n)).length;
  }
  return lands >= 2 && lands <= 5;
}

function putBack(ents, state, n) {
  const hand = me(state)?.hand || [];
  const info = (o) => hand.find((c) => c.id === o.id) || {};
  const lands = ents.filter((o) => /\bLand\b/.test(info(o).type || ""));
  const ranked = [...ents].sort((a, b) => {
    // extra lands first when there are many, else the most expensive spells
    const la = lands.includes(a), lb = lands.includes(b);
    if (lands.length > 4 && la !== lb) return la ? -1 : 1;
    if (lands.length <= 4 && la !== lb) return la ? 1 : -1;
    return manaValue(info(b).mana_cost) - manaValue(info(a).mana_cost);
  });
  return ranked.slice(0, n);
}

function scryBottom(ents, state) {
  const m = me(state);
  const myLands = (m?.battlefield || []).filter((c) => /\bLand\b/.test(c.type || "")).length;
  return ents.filter((o) => {
    const isLand = /\b(Plains|Island|Swamp|Mountain|Forest|Wastes)\b|Land/.test(o.text || "");
    return myLands >= 6 ? isLand : false;
  });
}

function targets(ents, state, p, min, max) {
  const hostile = p.hostile || ["damage", "destroy", "exile", "bounce", "counter", "tap", "debuff", "sacrifice", "discard", "mill", "loseLife", "gainControl", "fight", "hostile"].includes(p.intent) || hostileText(p.prompt) || hostileText(p.source_card?.text);
  const mine = (o) => {
    if (o.player) return o.player === state?.you;
    const f = cardById(state, o.card || o.id);
    return f ? f.p.is_you : /\(you\)/.test(o.text || "");
  };
  const value = (o) => {
    const f = cardById(state, o.card || o.id);
    if (o.player || /^p\d+$/.test(o.id)) return 5;
    if (!f) return 1;
    return num(f.c.power) * 2 + num(f.c.toughness) + manaValue(f.c.mana_cost);
  };
  const dmg = damageOf(p.source_card?.text || p.prompt);
  let pool = ents.filter((o) => (hostile ? !mine(o) : mine(o)));
  if (!pool.length) pool = ents.filter((o) => !hostile || !mine(o));
  if (!pool.length) pool = ents;
  pool = [...pool].sort((a, b) => {
    if (hostile && dmg) {
      // creatures the damage kills first, then the opposing player
      const ka = killable(state, a, dmg), kb = killable(state, b, dmg);
      if (ka !== kb) return ka ? -1 : 1;
    }
    return value(b) - value(a);
  });
  return pool.slice(0, Math.max(min, 1)).slice(0, max);
}

function killable(state, o, dmg) {
  const f = cardById(state, o.card || o.id);
  return !!f && f.c.toughness != null && num(f.c.toughness) - num(f.c.damage) <= dmg;
}

function priority(d, state, seat) {
  const m = me(state);
  const turn = state?.turn ?? 0;
  const mem = memory(seat, turn);
  const myTurn = state && m && state.active_player === m.id;
  const main = /^main/.test(state?.phase || "");
  const stack = state?.stack || [];
  const usable = d.options.filter((o) => {
    if (o.id === "pass" || o.extra.disabled) return false;
    const limit = o.extra.kind === "activate_ability" ? 2 : 1;
    return (mem.used.get(o.id) || 0) < limit;
  });
  const pick = (o) => { mem.used.set(o.id, (mem.used.get(o.id) || 0) + 1); return { choice: o.id }; };
  const card = (o) => cardById(state, o.ref)?.c || {};
  if (stack.length) {
    const top = stack[0];
    if (top.controller !== m?.id) {
      // answer an opposing spell with a counterspell, sometimes
      const counter = usable.find((o) => o.extra.kind === "cast_spell" && /counter target spell/i.test(o.extra.effect || card(o).text || ""));
      if (counter && Math.random() < 0.7) return pick(counter);
    }
    return { choice: "pass" };
  }
  if (myTurn && main) {
    const lands = usable.filter((o) => o.extra.kind === "play_land");
    if (lands.length && (m?.lands_played_this_turn || 0) === 0) return pick(bestLand(lands, state, card));
    const { total: availMana, hasReducer } = maxAvailableMana(state, m);
    const canPayLife = (m?.life ?? 0) > 4;
    const spells = usable.filter((o) => {
      if (o.extra.kind !== "cast_spell" || /counter target/i.test(o.extra.effect || "")) return false;
      const c = card(o);
      const t = o.extra.effect || c.text || "";
      // Skip spells whose printed cost clearly exceeds our untapped mana (unless cost-reduction/alt-cost applies),
      // avoiding expensive payManaCost -> cancel loops when Ironsmith's payment search hits its budget.
      if (!hasReducer && c.mana_cost && !HAS_COST_REDUCTION.test(t) && o.extra.from_zone === "hand") {
        if (minManaNeeded(c.mana_cost, canPayLife) > availMana) return false;
      }
      return true;
    });
    const useful = spells.filter((o) => {
      const t = o.extra.effect || card(o).text || "";
      if (/Instant/.test(card(o).type || "") && hostileText(t) && !opponents(state).some((op) => creatures(op).length)) return /deals? \d+ damage to (any target|target player|each opponent)/i.test(t);
      return true;
    });
    useful.sort((a, b) => {
      const ca = /Creature/.test(card(a).type || "") ? 1 : 0, cb = /Creature/.test(card(b).type || "") ? 1 : 0;
      return manaValue(card(b).mana_cost) - manaValue(card(a).mana_cost) || cb - ca;
    });
    if (useful.length) return pick(useful[0]);
    const abilities = usable.filter((o) => o.extra.kind === "activate_ability" && !/: Add \{|mana/i.test(o.text) && (mem.used.get(o.id) || 0) < 1);
    if (abilities.length && Math.random() < 0.5) return pick(abilities[0]);
  }
  if (!myTurn && /end_step|declare_blockers/.test(state?.phase || "")) {
    // removal at instant speed on an opposing creature
    const instant = usable.find((o) => o.extra.kind === "cast_spell" && hostileText(o.extra.effect || card(o).text) && !/counter target/i.test(o.extra.effect || "") && opponents(state).some((op) => creatures(op).length));
    if (instant && Math.random() < 0.6) return pick(instant);
  }
  return { choice: "pass" };
}

const BASIC_COLOUR = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };
/** The colours a land makes, from its basic types and its "Add {X}" text. */
function landColours(c) {
  const out = new Set();
  for (const [b, col] of Object.entries(BASIC_COLOUR)) if (new RegExp("\\b" + b + "\\b").test((c.type || "") + " " + (c.name || ""))) out.add(col);
  for (const m of String(c.text || "").matchAll(/Add ([^.]*)/g)) for (const x of m[1].matchAll(/\{([WUBRG])\}/g)) out.add(x[1]);
  if (/any colou?r/i.test(c.text || "")) "WUBRG".split("").forEach((x) => out.add(x));
  return out;
}

/** The land that gives the colours the hand still lacks (an untapped one first, when it matters). */
function bestLand(options, state, card) {
  const m = me(state);
  const have = new Set();
  for (const c of m?.battlefield || []) if (/\bLand\b/.test(c.type || "")) landColours(c).forEach((x) => have.add(x));
  const need = new Map();
  for (const c of m?.hand || []) for (const x of String(c.mana_cost || "").matchAll(/\{([WUBRG])\}/g)) need.set(x[1], (need.get(x[1]) || 0) + 1);
  const score = (o) => {
    const c = card(o);
    let v = 0;
    for (const col of landColours(c)) if (!have.has(col)) v += 3 + (need.get(col) || 0); else v += need.get(col) ? 1 : 0;
    if (/enters (the battlefield )?tapped/i.test(c.text || "")) v -= 1;
    return v;
  };
  return [...options].sort((a, b) => score(b) - score(a))[0];
}

function attacks(p, state) {
  const out = [];
  const myLife = me(state)?.life ?? 20;
  const defsLife = new Map(opponents(state).map((o) => [o.id, o.life]));
  for (const a of p.attackers || []) {
    if (a.must_attack) { out.push({ attacker: a.id, defender: a.can_attack[0] }); continue; }
    const pw = num(a.power), tg = num(a.toughness);
    if (pw <= 0) continue;
    // attack the player with the lowest life it can reach
    const players = a.can_attack.filter((t) => /^p\d+$/.test(t)).sort((x, y) => (defsLife.get(x) ?? 99) - (defsLife.get(y) ?? 99));
    const target = players[0] || a.can_attack[0];
    if (!target) continue;
    const def = state?.players.find((x) => x.id === target);
    const blockers = creatures(def).filter((c) => !c.tapped);
    const killers = blockers.filter((b) => num(b.power) >= tg);
    const totalPower = (p.attackers || []).reduce((s, x) => s + Math.max(0, num(x.power)), 0);
    const lethal = def && totalPower >= def.life + blockers.reduce((s, b) => s + 0 * num(b.toughness), 0) && blockers.length === 0;
    const safe = killers.length === 0 || /flying/.test(a.keywords || "") && !blockers.some((b) => /flying|reach/.test(b.keywords || ""));
    const keepHome = myLife <= 6 && opponents(state).some((o) => creatures(o).reduce((s, c) => s + num(c.power), 0) >= myLife);
    if (lethal || (safe && !keepHome)) out.push({ attacker: a.id, defender: target });
  }
  return out;
}

function blocks(p, state) {
  const out = [];
  const life = me(state)?.life ?? 20;
  const free = new Map((p.blockers || []).map((b) => [b.id, b]));
  const incoming = (p.attackers || []).reduce((s, a) => s + Math.max(0, num(a.power)), 0);
  const attackers = [...(p.attackers || [])].sort((a, b) => num(b.power) - num(a.power));
  let taken = incoming;
  for (const a of attackers) {
    const can = [...free.values()].filter((b) => b.can_block.includes(a.id));
    // a block that kills the attacker and lives
    const good = can.find((b) => num(b.power) >= num(a.toughness) && num(b.toughness) > num(a.power));
    const trade = can.find((b) => num(b.power) >= num(a.toughness));
    let pick = good;
    if (!pick && trade && num(a.power) >= 3) pick = trade;
    if (!pick && taken >= life && can.length) pick = can.sort((x, y) => num(x.power) + num(x.toughness) - num(y.power) - num(y.toughness))[0];
    const need = a.min_blockers || 1;
    if (pick && need > 1) {
      // menace and the like: enough blockers, or none
      const more = can.filter((b) => b !== pick).slice(0, need - 1);
      if (more.length < need - 1) pick = null;
      else for (const b of more) { out.push({ blocker: b.id, attacker: a.id }); free.delete(b.id); }
    }
    if (pick) {
      out.push({ blocker: pick.id, attacker: a.id });
      free.delete(pick.id);
      if (!/trample/.test(a.keywords || "")) taken -= Math.max(0, num(a.power));
    }
  }
  return out;
}

export { strList };

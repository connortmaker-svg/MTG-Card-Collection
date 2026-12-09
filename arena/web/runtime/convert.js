// Turns each prompt of the engine into the decision a player sees (priority, choose, number, declare_attackers,
// declare_blockers, assign_amounts, order, text) and the player's answer back into the engine's output. This is
// the job Forge's "GUI" adapter used to do: every rules interaction the engine asks about reaches the player.
//
// A handler is async (ctx, seat, prompt, view, ask) → engine output, where ask(decision) gets the seat's answer
// (from an agent, a human or the built-in AI). Handlers may ask several decisions for one prompt (scry: which cards
// go to the bottom, then their order) or none (priority passed at a step without a stop, mana paid automatically).

import { Decision, str, strList, int, bool, norm, truncate, stripLines } from "./decision.js";
import { phaseName, typeLine, keywords, STEP_OF } from "./state.js";

const COLOR_NAMES = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", C: "Colorless" };

// ------------------------------------------------------------------------------------------------ view helpers

export function viewIndex(view) {
  const gv = view.state.gameView;
  const cards = new Map();
  for (const z of gv.zones || []) for (const c of z.cards || []) if (c.visibility !== "hidden") cards.set(c.id, { ...c, zone: z.zone });
  return { gv, cards, player: (pid) => gv.players.find((p) => p.id === pid) };
}

const cardName = (vi, id) => vi.cards.get(id)?.identity?.name || id;

export function cardBrief(ctx, c) {
  const m = { id: ctx.ids.card(c.id), name: c.identity?.name };
  if ((c.types || []).includes("Creature")) { m.power = numOr(c.power); m.toughness = numOr(c.toughness); }
  if (c.tapped) m.tapped = true;
  const kw = keywords(c);
  if (kw) m.keywords = kw;
  return m;
}
const numOr = (s) => { const n = parseInt(s, 10); return Number.isNaN(n) ? s : n; };

/** "Llanowar Elves 1/1 (c12, in graveyard, Bob)" */
export function cardLabel(ctx, vi, c, viewerPid) {
  if (!c) return "a card";
  if (c.visibility === "hidden") return `a hidden card (${ctx.ids.any(c.id)})`;
  let s = c.identity?.name || "Face-down card";
  if ((c.types || []).includes("Creature") && c.power != null) s += ` ${c.power}/${c.toughness}`;
  s += ` (${ctx.ids.any(c.id)}`;
  if (c.zone && c.zone !== "battlefield") s += `, in ${c.zone}`;
  const ctl = vi.player(c.controllerId);
  if (ctl) s += ", " + ctl.name;
  return s + ")";
}

function playerLabel(ctx, vi, pid, me) {
  const p = vi.player(pid);
  return `${p ? p.name : pid}${pid === me ? " (you)" : ""} (${ctx.ids.player(pid)})`;
}

function targetLabel(ctx, vi, t, me) {
  if (t.kind === "player") return playerLabel(ctx, vi, t.id, me);
  if (t.kind === "spell") {
    const s = (vi.gv.stack || []).find((x) => x.sourceId === t.id || x.id === t.id);
    return `Stack item: ${s ? (s.identity?.name ? s.identity.name + " — " : "") + (s.text || "") : cardName(vi, t.id)} (${targetId(ctx, vi, t)})`;
  }
  return cardLabel(ctx, vi, vi.cards.get(t.id) || { id: t.id, identity: { name: t.oracle || t.id } }, me);
}

function targetId(ctx, vi, t) {
  if (t.kind === "spell") {
    const s = (vi.gv.stack || []).find((x) => x.sourceId === t.id || x.id === t.id);
    return s ? ctx.ids.stack(s.id) : ctx.ids.any(t.id);
  }
  return ctx.ids.any(t.id);
}

function presentationText(p, fallback) {
  if (!p) return fallback || "";
  const parts = [p.title, p.description, p.text].filter((x) => x && String(x).trim());
  return stripLines(parts.join(" | ")) || fallback || "";
}

function untappedManaSources(vi, me) {
  let n = 0;
  for (const c of vi.cards.values()) {
    if (c.zone !== "battlefield" || c.controllerId !== me || c.tapped) continue;
    if ((c.types || []).includes("Land") || /\{T\}[^.]*Add /i.test(c.text || "")) n++;
  }
  return n;
}

function manaInPool(vi, me) {
  const p = vi.player(me);
  return Object.values(p?.manaPool || {}).reduce((a, b) => a + (b || 0), 0);
}

// ------------------------------------------------------------------------------------------------ generic choose

/** A choose decision over a list of things. items: [{id, text, value, ref}] (ids may be card ids or o1, o2…). */
function chooseDecision(prompt, items, min, max) {
  const d = new Decision("choose", prompt);
  for (const it of items) d.addOption(it.id, it.text, it.value, it.ref ?? null);
  const fmax = max < 0 ? items.length : Math.min(max, items.length);
  const fmin = Math.max(0, Math.min(min, fmax));
  d.payload.min = fmin;
  d.payload.max = fmax;
  d.payload.answer_format = `{"decision_id": "${d.id}", "choices": ["<option id>", ...]}` + (fmin === 0 ? "  (an empty list chooses nothing)" : "");
  d.validator = (a) => d.resolveAll(a, fmin, fmax)[0];
  d.defaultAnswer = { choices: d.options.slice(0, fmin).map((o) => o.id) };
  return d;
}

async function runChoose(d, ask) {
  const a = await ask(d);
  if (a.concede) return null;
  let [err, picked] = d.resolveAll(a, d.payload.min, d.payload.max);
  if (err) [, picked] = d.resolveAll(d.defaultAnswer, 0, -1);
  d.answerSummary = summarizePicked(picked);
  return picked;
}

const summarizePicked = (picked) => (picked && picked.length ? picked.map((o) => o.text).join("; ") : "(nothing)");

function orderDecision(prompt, items) {
  const d = new Decision("order", prompt);
  items.forEach((it, i) => d.addOption("o" + (i + 1), it.text, it.value, it.ref ?? null));
  d.payload.note = "List every option id exactly once. The first id you list takes the position the prompt names first (e.g. 'Resolve first' = resolves first, 'top' = top card).";
  d.payload.answer_format = `{"decision_id": "${d.id}", "order": ["o2", "o1", ...]}`;
  d.validator = (a) => {
    const raw = strList(a, "order") || strList(a, "choices");
    if (raw == null) return 'Answer must contain "order": [all option ids in order].';
    const [err] = d.resolveAll({ choices: raw }, d.options.length, d.options.length);
    return err ? err + " (every option must appear exactly once)" : null;
  };
  d.defaultAnswer = { order: d.options.map((o) => o.id) };
  return d;
}

async function runOrder(d, ask) {
  const a = await ask(d);
  if (a.concede) return null;
  const raw = strList(a, "order") || strList(a, "choices") || [];
  const seen = [];
  for (const r of raw) { const o = d.resolve(r); if (o && !seen.includes(o)) seen.push(o); }
  const out = seen.length === d.options.length ? seen : d.options;
  d.answerSummary = summarizePicked(out);
  return out.map((o) => o.value);
}

function buttonText(label, ok, hasEntities) {
  const l = !label || !String(label).trim() ? (ok ? "OK" : "Cancel") : label;
  if (ok && hasEntities && /^ok$/i.test(l)) return "Press OK (confirm / done)";
  if (!ok && /^cancel$/i.test(l)) return "Press Cancel (back out)";
  return `Press '${l}'`;
}

// ------------------------------------------------------------------------------------------------ priority

function actionBase(kind, cardWire) { return (kind === "play_land" ? "play-" : kind === "cast_spell" ? "cast-" : "activate-") + cardWire; }

function describeAction(ctx, vi, a) {
  const c = vi.cards.get(a.cardId);
  const name = c?.identity?.name || cardName(vi, a.cardId);
  const wire = ctx.ids.card(a.cardId);
  if (a.type === "cast") {
    const isLand = (c?.types || []).includes("Land") && /^Play /.test(a.label || "") && !/^Play .* (as|for) /.test(a.label || "");
    if (isLand || (a.mode?.type === "backFaceLand")) return { kind: "play_land", text: `Play land ${name} (${wire})` };
    const cost = c?.effectiveManaCost || c?.manaCost || "";
    let s = `Cast ${name} (${wire})` + (cost ? ` for ${cost}` : "");
    if (/X/.test(cost)) s += " (you choose X after picking this)";
    const mode = a.mode?.type;
    const how = mode && mode !== "normal" ? (a.label || mode) : (c && c.zone !== "hand" ? a.label : "");
    if (how && how.trim() && how !== name && !/^Cast \S+$/.test(how)) s += ` [${truncate(how, 110)}]`;
    return { kind: "cast_spell", text: s, effect: c?.text };
  }
  const desc = (a.description || "").replace(/\n/g, " ").trim();
  const cost = a.cost ? a.cost.replace(/\n/g, " ").trim() : "";
  return { kind: "activate_ability", text: `Activate ${name} (${wire}): ${truncate((cost && !desc.startsWith(cost) ? cost + ": " : "") + desc, 240)}` };
}

/** A signature of the public board: if it is the same after an action, the action did nothing. */
export function boardSig(view) {
  const gv = view.state.gameView;
  return JSON.stringify([gv.turn, gv.step, (gv.stack || []).map((s) => s.id), (gv.zones || []).map((z) => [z.zone, z.ownerId, z.count, z.zone === "battlefield" ? z.cards.map((c) => c.id + (c.tapped ? "t" : "")) : 0]), gv.players.map((p) => [p.life, p.manaPool])]);
}

async function priority(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const gv = vi.gv;
  const me = "player-" + seat.engineIndex;
  const myTurn = gv.activePlayerId === me;
  const phase = phaseName(gv.step);
  const stack = gv.stack || [];
  const stackEmpty = stack.length === 0;
  const top = stack[stack.length - 1];
  const oppOnStack = !!top && top.controllerId !== me;
  const oppTrigger = oppOnStack && ctx.isTrigger(top);
  let failed = null;
  const curSig = boardSig(view);
  if (!seat.failedOnBoard || seat.failedOnBoard.sig !== curSig) {
    seat.failedOnBoard = { sig: curSig, ids: new Set() };
  }
  if (seat.lastTry) {
    if (seat.lastTry.sig === curSig) {
      failed = seat.lastTry.option;
      seat.failedOnBoard.ids.add(failed);
      seat.pendingErrors.push(`“${seat.lastTry.text}” didn't happen: it was cancelled, or its cost or targets couldn't be paid or chosen right now.`);
    }
    seat.lastTry = null;
  }
  if (seat.passUntilMyTurn && myTurn && gv.turn > seat.passUntilTurnStarted) seat.passUntilMyTurn = false;
  let wanted, why;
  if (seat.passUntilMyTurn) { wanted = false; why = "pass_until my_turn"; }
  else if (oppOnStack && oppTrigger && !seat.respondToOpponentTriggers) { wanted = false; why = "opponent's triggered ability on stack (respond_to_opponent_triggers is off)"; }
  else if (oppOnStack) { wanted = true; why = "opponent's object on stack"; }
  else if (!stackEmpty) { wanted = seat.respondToOwnStack; why = "your own object on stack"; }
  else { wanted = (myTurn ? seat.ownStops : seat.oppStops).has(phase); why = "no stop at " + phase; }
  if (wanted && seat.passUntilTurn === gv.turn && !oppOnStack) { wanted = false; why = "pass_until end_of_turn"; }
  const pass = { type: "chooseAction", output: { type: "pass" } };
  // a pass the player didn't choose goes on to this seat's next stop at once: the engine then skips the priority
  // rounds in between (it still stops for anything new on the stack and for every choice)
  const autoPassOutput = () => {
    if (!stackEmpty) return { type: "chooseAction", output: { type: "pass", exhaustStack: true } };
    const until = nextStop(seat, gv, me);
    return until ? { type: "chooseAction", output: { type: "pass", until } } : pass;
  };
  if (!wanted) { ctx.autoPass(seat, why); return autoPassOutput(); }

  const actions = (prompt.input.actions || []).filter((a) => a.type !== "undoMana" && !(a.type === "activateAbility" && a.isManaAbility));
  if (!actions.length && ctx.autoPassWhenNoActions) { ctx.autoPass(seat, "no playable actions"); return autoPassOutput(); }

  const turnOf = vi.player(gv.activePlayerId)?.name || "?";
  const d = new Decision("priority", `You have priority. Turn ${gv.turn} (${myTurn ? "your turn" : turnOf + "'s turn"}), ${phase}. `
    + (stackEmpty ? "The stack is empty." : `The stack has ${stack.length} item(s); the top one will resolve if everyone passes.`));
  d.addOption("pass", stackEmpty ? "Pass priority (move to the next step)" : "Pass priority (let the top of the stack resolve)", null, null);
  const described = actions.map((a) => ({ a, ...describeAction(ctx, vi, a) }));
  const baseCount = new Map();
  for (const x of described) { const b = actionBase(x.kind, ctx.ids.card(x.a.cardId)); baseCount.set(b, (baseCount.get(b) || 0) + 1); }
  const used = new Map();
  for (const x of described) {
    const b = actionBase(x.kind, ctx.ids.card(x.a.cardId));
    let oid = b;
    if (baseCount.get(b) > 1) { const k = (used.get(b) || 0) + 1; used.set(b, k); oid = `${b}-${k}`; }
    const o = d.addOption(oid, x.text, x.a, ctx.ids.card(x.a.cardId));
    if (oid === failed || seat.failedOnBoard.ids.has(oid)) o.extra.disabled = true;
    if (x.kind === "cast_spell" && x.effect) o.extra.effect = truncate(x.effect.replace(/\n/g, " "), 300);
    o.extra.kind = x.kind;
    o.extra.from_zone = vi.cards.get(x.a.cardId)?.zone || null;
  }
  d.payload.answer_format = `{"decision_id": "${d.id}", "choice": "<option id>"} — when passing you may add "pass_until": "end_of_turn" or "my_turn".`;
  d.payload.untapped_mana_sources = untappedManaSources(vi, me);
  const pool = manaInPool(vi, me);
  if (pool > 0) d.payload.mana_in_pool = pool;
  d.validator = (a) => {
    let c = str(a, "choice");
    if (c == null) { const cs = strList(a, "choices"); if (cs && cs.length === 1) c = cs[0]; }
    if (c == null) return `Answer with "choice": "pass" or one of the option ids (${d.optionIds()}).`;
    if (!d.resolve(c)) return `Unknown option '${c}'. Valid: ${d.optionIds()}`;
    const pu = str(a, "pass_until");
    if (pu != null && !["end_of_turn", "my_turn", "none"].includes(pu)) return 'pass_until may only be "end_of_turn" or "my_turn".';
    return null;
  };
  d.defaultAnswer = { choice: "pass" };
  const a = await ask(d);
  if (a.concede) return null;
  let c = str(a, "choice");
  if (c == null) { const cs = strList(a, "choices"); c = cs && cs.length ? cs[0] : "pass"; }
  const o = d.resolve(c);
  if (!o || o.value == null) {
    const pu = str(a, "pass_until");
    if (pu === "end_of_turn") seat.passUntilTurn = gv.turn;
    if (pu === "my_turn") { seat.passUntilMyTurn = true; seat.passUntilTurnStarted = gv.turn; }
    d.answerSummary = "pass" + (pu === "end_of_turn" ? " (until end of turn)" : "");
    // Yield straight to next stop on empty stack so the engine skips empty intermediate steps in Rust
    if (stackEmpty && (seat.kind === "builtin_ai" || pu === "end_of_turn")) return autoPassOutput();
    return pass;
  }
  d.answerSummary = o.text;
  seat.lastTry = { option: o.id, text: o.text.replace(/\s*\(c\d+\)/g, ""), sig: curSig };
  if (o.extra.kind === "activate_ability") ctx.noteActivation(seat, o.value);
  return { type: "chooseAction", output: { type: "act", actionId: o.value.id } };
}

/** The next (player, step) at which this seat stops: {playerId, phase} for the engine's "pass until", or null. */
const STOP_STEPS = ["upkeep", "draw", "main1", "beginning_of_combat", "declare_attackers", "declare_blockers", "combat_damage", "end_of_combat", "main2", "end_step"];
function nextStop(seat, gv, me) {
  if (seat.passUntilMyTurn) return null;
  const n = gv.players.length;
  const act = parseInt(String(gv.activePlayerId).split("-")[1], 10);
  const cur = phaseName(gv.step);
  let i = STOP_STEPS.indexOf(cur === "first_strike_damage" ? "declare_blockers" : cur);
  if (i < 0) i = cur === "untap" ? -1 : STOP_STEPS.length;
  const stopsOf = (p) => ("player-" + p === me ? seat.ownStops : seat.oppStops);
  // (stops later this turn; with "pass until end of turn" none this turn)
  if (seat.passUntilTurn !== gv.turn) for (let k = i + 1; k < STOP_STEPS.length; k++) if (stopsOf(act).has(STOP_STEPS[k])) return { playerId: gv.activePlayerId, phase: STEP_OF[STOP_STEPS[k]] };
  for (let t = 1; t <= n; t++) {
    const p = (act + t) % n;
    if (gv.players[p]?.status && gv.players[p].status !== "playing") continue;
    for (const st of STOP_STEPS) if (stopsOf(p).has(st)) return { playerId: "player-" + p, phase: STEP_OF[st] };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ combat

async function attackers(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const me = "player-" + seat.engineIndex;
  const inp = prompt.input;
  const d = new Decision("declare_attackers", `Declare attackers (${vi.player(me)?.name}'s turn, declare attackers step). `
    + "List each attacking creature with the player, planeswalker or battle it attacks; an empty list means no attack.");
  const atkMap = new Map(), defMap = new Map();
  const defs = (inp.attackTargets || []).map((t) => {
    const id = ctx.ids.any(t.id);
    defMap.set(id, t.id);
    let text = t.kind === "player" ? playerLabel(ctx, vi, t.id, me) : `${t.label} (${id}, controlled by ${vi.player(vi.cards.get(t.id)?.controllerId)?.name || "?"})`;
    return { id, text };
  });
  const atk = (inp.attackers || []).map((o) => {
    const c = vi.cards.get(o.attackerId) || { id: o.attackerId, identity: { name: o.attackerId } };
    const m = cardBrief(ctx, c);
    atkMap.set(m.id, o);
    m.can_attack = o.validTargetIds.map((t) => ctx.ids.any(t));
    if (o.mustAttack) m.must_attack = true;
    return m;
  });
  d.payload.attackers = atk;
  d.payload.defenders = defs;
  d.payload.answer_format = `{"decision_id": "${d.id}", "attacks": [{"attacker": "c12", "defender": "p1"}]}  (use [] to not attack)`;
  const parse = (a, out) => {
    if (!Array.isArray(a.attacks)) return 'Answer must contain "attacks": [{"attacker": "c..", "defender": "p.."}] (empty list for no attack).';
    const usedA = new Set();
    for (const e of a.attacks) {
      if (!e || typeof e !== "object") return 'Each entry of "attacks" must be an object {"attacker", "defender"}.';
      let at = norm(str(e, "attacker"));
      if (at && /^\d+$/.test(at)) at = "c" + at;
      const o = atkMap.get(at);
      if (!o) return `'${str(e, "attacker")}' is not a creature that can attack. Possible attackers: ${[...atkMap.keys()].join(", ")}`;
      if (usedA.has(at)) return `Creature ${at} is listed twice.`;
      usedA.add(at);
      let df = norm(str(e, "defender"));
      if (df == null && defMap.size === 1) df = [...defMap.keys()][0];
      const target = defMap.get(df);
      if (!target) return `'${str(e, "defender")}' is not a valid defender. Defenders: ${[...defMap.keys()].join(", ")}`;
      if (!o.validTargetIds.includes(target)) return `${cardName(vi, o.attackerId)} (${at}) cannot attack ${defs.find((x) => x.id === df)?.text || df}.`;
      out?.push({ attackerId: o.attackerId, targetId: target });
    }
    const must = [...atkMap.entries()].filter(([id, o]) => o.mustAttack && !usedA.has(id));
    if (must.length) return `${must.map(([id, o]) => `${cardName(vi, o.attackerId)} (${id})`).join(", ")} must attack this combat if able.`;
    return null;
  };
  d.validator = (a) => parse(a, null);
  // the default attacks only with what must attack
  d.defaultAnswer = { attacks: [...atkMap.entries()].filter(([, o]) => o.mustAttack).map(([id, o]) => ({ attacker: id, defender: ctx.ids.any(o.validTargetIds[0]) })) };
  const a = await ask(d);
  if (a.concede) return null;
  let out = [];
  if (parse(a, out)) { out = []; parse(d.defaultAnswer, out); }
  d.answerSummary = out.length ? out.map((x) => `${cardName(vi, x.attackerId)} → ${defs.find((t) => defMap.get(t.id) === x.targetId)?.text || x.targetId}`).join(", ") : "no attack";
  return { type: "chooseAttackers", output: { type: "declareAttackers", assignments: out } };
}

async function blockers(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const inp = prompt.input;
  const d = new Decision("declare_blockers", "Declare blockers. Attackers are listed with what they attack; each of your untapped creatures shows which attackers it can block. "
    + "A creature may block one attacker (unless it says otherwise); several creatures may block the same attacker. An empty list means no blocks.");
  if (inp.error) seat.pendingErrors.push(inp.error);
  const atkMap = new Map(), blkMap = new Map();
  const canBlock = new Map();
  const atk = (inp.attackers || []).map((o) => {
    const c = vi.cards.get(o.attackerId) || { id: o.attackerId, identity: { name: o.attackerId } };
    const m = cardBrief(ctx, c);
    m.attacking = ctx.ids.any(c.attackTargetId || c.attackingPlayerId);
    if (o.minBlockers > 1) m.min_blockers = o.minBlockers;
    if (o.maxBlockers != null) m.max_blockers = o.maxBlockers;
    if (o.mustBeBlocked) m.must_be_blocked = true;
    atkMap.set(m.id, o);
    for (const b of o.validBlockerIds) (canBlock.get(b) || canBlock.set(b, []).get(b)).push(m.id);
    return m;
  });
  const blk = (inp.availableBlockerIds || []).map((bid) => {
    const c = vi.cards.get(bid) || { id: bid, identity: { name: bid } };
    const m = cardBrief(ctx, c);
    m.can_block = canBlock.get(bid) || [];
    blkMap.set(m.id, bid);
    return m;
  });
  d.payload.attackers = atk;
  d.payload.blockers = blk;
  d.payload.answer_format = `{"decision_id": "${d.id}", "blocks": [{"blocker": "c20", "attacker": "c12"}]}  (use [] to not block)`;
  const parse = (a, out) => {
    if (!Array.isArray(a.blocks)) return 'Answer must contain "blocks": [{"blocker": "c..", "attacker": "c.."}] (empty list for no blocks).';
    const pairs = new Set();
    for (const e of a.blocks) {
      if (!e || typeof e !== "object") return 'Each entry of "blocks" must be an object {"blocker", "attacker"}.';
      let bl = norm(str(e, "blocker")), at = norm(str(e, "attacker"));
      if (bl && /^\d+$/.test(bl)) bl = "c" + bl;
      if (at && /^\d+$/.test(at)) at = "c" + at;
      const b = blkMap.get(bl), o = atkMap.get(at);
      if (!b) return `'${str(e, "blocker")}' is not one of your creatures that can block. Possible blockers: ${[...blkMap.keys()].join(", ")}`;
      if (!o) return `'${str(e, "attacker")}' is not an attacking creature. Attackers: ${[...atkMap.keys()].join(", ")}`;
      if (pairs.has(bl + ">" + at)) return `Block ${bl} -> ${at} is listed twice.`;
      pairs.add(bl + ">" + at);
      if (!o.validBlockerIds.includes(b)) return `${cardName(vi, b)} (${bl}) cannot block ${cardName(vi, o.attackerId)} (${at}).`;
      out?.push({ blockerId: b, attackerId: o.attackerId });
    }
    // how many may block each attacker (menace: at least two; some creatures can't be blocked by more than one)
    const count = new Map();
    for (const e of a.blocks) { let at = norm(str(e, "attacker")); if (at && /^\d+$/.test(at)) at = "c" + at; count.set(at, (count.get(at) || 0) + 1); }
    for (const [at, o] of atkMap) {
      const n = count.get(at) || 0;
      if (n > 0 && n < (o.minBlockers || 1)) return `${cardName(vi, o.attackerId)} (${at}) can only be blocked by ${o.minBlockers} or more creatures; you gave ${n}.`;
      if (o.maxBlockers != null && n > o.maxBlockers) return `${cardName(vi, o.attackerId)} (${at}) can't be blocked by more than ${o.maxBlockers} creature(s); you gave ${n}.`;
      if (o.mustBeBlocked && n === 0 && [...blkMap.values()].some((b) => o.validBlockerIds.includes(b))) return `${cardName(vi, o.attackerId)} (${at}) must be blocked if able.`;
    }
    return null;
  };
  d.validator = (a) => parse(a, null);
  d.defaultAnswer = { blocks: [] };
  const a = await ask(d);
  if (a.concede) return null;
  let out = [];
  if (parse(a, out)) out = [];
  d.answerSummary = out.length ? out.map((x) => `${cardName(vi, x.blockerId)} blocks ${cardName(vi, x.attackerId)}`).join(", ") : "no blocks";
  return { type: "chooseBlockers", output: { type: "declareBlockers", assignments: out } };
}

function lethal(c, deathtouch) {
  const t = parseInt(c?.toughness, 10);
  const left = Number.isNaN(t) ? 1 : Math.max(0, t - (c.damage || 0));
  return deathtouch ? Math.min(1, left) : left;
}

async function combatDamage(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const inp = prompt.input;
  const me = "player-" + seat.engineIndex;
  const att = vi.cards.get(inp.attackerId);
  const targets = new Map();
  const ts = [];
  for (const b of inp.blockerIds) {
    const c = vi.cards.get(b) || { id: b, identity: { name: b } };
    const m = cardBrief(ctx, c);
    m.lethal_damage = lethal(c, inp.attackerHasDeathtouch);
    targets.set(m.id, b);
    ts.push(m);
  }
  const defender = inp.defenderId;
  if (defender) { targets.set("defender", defender); ts.push({ id: "defender", text: defender.startsWith("player-") ? playerLabel(ctx, vi, defender, me) : cardLabel(ctx, vi, vi.cards.get(defender), me) }); }
  const total = inp.totalDamage;
  const d = new Decision("assign_amounts", `Assign ${total} combat damage from ${cardName(vi, inp.attackerId)} (${ctx.ids.card(inp.attackerId)})`
    + (defender ? `. It has trample (or similar): damage beyond lethal to all blockers may go to ${ts[ts.length - 1].text} (id "defender").` : ""));
  d.payload.targets = ts;
  d.payload.total = total;
  d.payload.answer_format = `{"decision_id": "${d.id}", "amounts": {"<target id>": n, ...}}  (must add up to ${total}), or {"auto": true}`;
  d.validator = amountsValidator(targets, total, false);
  d.defaultAnswer = { auto: true };
  const a = await ask(d);
  if (a.concede) return null;
  let assignments;
  if (bool(a, "auto", false) || !a.amounts || d.validator(a)) {
    let left = total;
    assignments = [];
    inp.blockerIds.forEach((b, i) => {
      const last = i === inp.blockerIds.length - 1 && !defender;
      const give = last ? left : Math.min(left, lethal(vi.cards.get(b), inp.attackerHasDeathtouch));
      assignments.push({ assigneeId: b, damage: give });
      left -= give;
    });
    if (left > 0) { if (defender) assignments.push({ assigneeId: defender, damage: left }); else if (assignments.length) assignments[0].damage += left; }
    d.answerSummary = "auto";
  } else {
    assignments = Object.entries(a.amounts).map(([k, v]) => ({ assigneeId: targets.get(norm(k)), damage: Number(v) }));
    d.answerSummary = Object.entries(a.amounts).map(([k, v]) => `${k}=${v}`).join(" ");
  }
  return { type: "chooseCombatDamageAssignment", output: { type: "combatDamageAssignmentDecision", assignments } };
}

function amountsValidator(targets, total, atLeastOne) {
  return (a) => {
    if (bool(a, "auto", false)) return null;
    if (!a.amounts || typeof a.amounts !== "object" || Array.isArray(a.amounts)) return 'Answer must contain "amounts": {"<target id>": n} or "auto": true.';
    let sum = 0;
    const given = new Set();
    for (const [k, v] of Object.entries(a.amounts)) {
      const key = norm(k);
      if (!targets.has(key)) return `Unknown target '${k}'. Targets: ${[...targets.keys()].join(", ")}`;
      const n = Number(v);
      if (!Number.isInteger(n)) return `Amount for ${k} must be an integer.`;
      if (n < 0 || (atLeastOne && n < 1)) return `Each amount must be at least ${atLeastOne ? 1 : 0}.`;
      if (n > 0) given.add(key);
      sum += n;
    }
    if (atLeastOne && given.size < targets.size) return "Every target must get at least 1.";
    if (sum !== total) return `Amounts add up to ${sum} but must add up to exactly ${total}.`;
    return null;
  };
}

// ------------------------------------------------------------------------------------------------ the rest

async function targets(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const inp = prompt.input;
  const me = "player-" + seat.engineIndex;
  const d = new Decision("choose", presentationText(inp.presentation, "Choose targets"));
  if (prompt.sourceCard) { d.payload.source_card = cardBrief(ctx, prompt.sourceCard); if (prompt.sourceCard.text) d.payload.source_card.text = prompt.sourceCard.text; }
  if (inp.intent) d.payload.intent = inp.intent;
  if (inp.hostile) d.payload.hostile = true;
  const cands = inp.candidates || [];
  const seen = new Set();
  for (const t of cands) {
    let id = targetId(ctx, vi, t);
    if (seen.has(id)) id = id + "-" + seen.size;
    seen.add(id);
    d.addOption(id, targetLabel(ctx, vi, t, me), t, id);
  }
  const min = Math.max(0, inp.minTargets ?? 1), max = inp.maxTargets < 0 ? cands.length : Math.min(inp.maxTargets ?? 1, cands.length);
  const hasEntities = cands.length > 0;
  if (min === 0 || !hasEntities) d.addOption("ok", buttonText("OK", true, hasEntities), "#ok", null);
  if (inp.cancellable) d.addOption("cancel", buttonText("Cancel", false, hasEntities), "#cancel", null);
  d.payload.min = hasEntities ? min : 1;
  d.payload.max = hasEntities ? max : 1;
  if (hasEntities) d.payload.note = "Pick the card/player options you want (between min and max of them); they are confirmed automatically. "
    + "The button options (ok/cancel) are separate: choose exactly one button alone instead of cards if you want to press it.";
  d.payload.answer_format = `{"decision_id": "${d.id}", "choices": ["<option id>", ...]}`;
  d.validator = (a) => buttonsOrEntities(d, a, min, max);
  d.defaultAnswer = min === 0 ? { choices: ["ok"] } : inp.cancellable ? { choices: ["cancel"] } : { choices: d.options.filter((o) => typeof o.value === "object").slice(0, Math.max(1, min)).map((o) => o.id) };
  const a = await ask(d);
  if (a.concede) return null;
  let [err, picked] = d.resolveAll(a, 0, -1);
  if (err || buttonsOrEntities(d, a, min, max)) [, picked] = d.resolveAll(d.defaultAnswer, 0, -1);
  d.answerSummary = summarizePicked(picked);
  if (picked.some((o) => o.value === "#cancel")) return { type: "chooseBoardTargets", output: { type: "cancel" } };
  const chosen = picked.filter((o) => o.value && typeof o.value === "object").map((o) => o.value);
  return { type: "chooseBoardTargets", output: { type: "boardTargets", chosen } };
}

function buttonsOrEntities(d, a, min, max) {
  const [err, picked] = d.resolveAll(a, 1, -1);
  if (err) return err;
  const buttons = picked.filter((o) => typeof o.value === "string" && o.value.startsWith("#")).length;
  if (buttons > 1) return "Choose at most one button (ok or cancel).";
  if (buttons === 1 && picked.length > 1) return "Choose either a button or card/player options, not both.";
  if (buttons === 0) {
    if (picked.length < min) return `Choose at least ${min} option(s).`;
    if (max >= 0 && picked.length > max) return `Choose at most ${max} option(s).`;
  }
  return null;
}

async function payMana(ctx, seat, prompt, view, ask) {
  const vi = viewIndex(view);
  const inp = prompt.input;
  const me = "player-" + seat.engineIndex;
  // pay automatically, once per cost: if the same cost comes back, automatic payment couldn't pay it and the player
  // chooses (tap sources by hand, or back out)
  const payKey = String(inp.cardId); // the same spell or ability being paid for (its cost may shrink as sources tap)
  const again = seat.lastAutoPay === payKey;
  seat.lastAutoPay = null;
  if (seat.autoPayMana && !seat.manualPayOnce && !again) {
    seat.lastAutoPay = payKey;
    ctx.expectAutoPay(seat, inp, vi);
    return { type: "payManaCost", output: { type: "pay", auto: true } };
  }
  if (again) {
    // For built-in AI: if auto-pay failed and there is no Phyrexian payLife option, cancel immediately without
    // building a full stateFor() snapshot or extra decision round-trip!
    const payLifeAct = (inp.actions || []).find((a) => a.type === "payLife");
    if (seat.kind === "builtin_ai") {
      const myLife = vi.player(me)?.life ?? 0;
      if (payLifeAct && myLife > (payLifeAct.amount || 2) + 2) {
        return { type: "payManaCost", output: { type: "act", actionId: payLifeAct.id } };
      }
      return { type: "payManaCost", output: { type: "cancel" } };
    }
    seat.pendingErrors.push("Automatic payment couldn't pay this cost with your untapped mana sources: tap sources yourself, or press Cancel to back out.");
  }
  // the mana already in the pool covers the cost (e.g. after tapping lands by hand): the payment is done
  if (inp.canConfirmFromPool) return { type: "payManaCost", output: { type: "pay", auto: false } };
  const what = `${inp.cardName} (${ctx.ids.card(inp.cardId)})`;
  const d = new Decision("choose", `${presentationText(inp.presentation, "Pay mana for " + what)} | Pay Mana Cost: ${inp.manaCost}`);
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  const seen = new Map();
  for (const act of inp.actions || []) {
    let id, text, ref = null;
    if (act.type === "activateManaAbility") {
      const c = vi.cards.get(act.cardId);
      ref = ctx.ids.card(act.cardId);
      id = ref;
      text = `${cardLabel(ctx, vi, c || { id: act.cardId, identity: { name: act.description } }, me)}${act.description && act.description !== c?.identity?.name ? ": " + act.description : ""}`;
    } else if (act.type === "payLife") { id = "life"; text = `Pay ${act.amount} life`; }
    else if (act.type === "undoMana") { id = "undo-" + ctx.ids.card(act.cardId); text = `Undo the mana from ${cardName(vi, act.cardId)} (${ctx.ids.card(act.cardId)})`; }
    else { ref = ctx.ids.card(act.cardId); id = act.type + "-" + ref; text = `${act.type === "useResource" ? "Use" : "Release"} ${cardName(vi, act.cardId)} (${ref}) for ${act.resource}`; }
    const k = (seen.get(id) || 0) + 1; seen.set(id, k);
    if (k > 1) id = `${id}-${k}`;
    d.addOption(id, text, act, ref);
  }
  d.addOption("ok", "Press 'Auto' (pay automatically)", "#auto", null);
  if (inp.canConfirmFromPool) d.addOption("pool", "Press 'Pay' (pay with the mana in your pool)", "#pool", null);
  d.addOption("cancel", "Press Cancel (back out)", "#cancel", null);
  d.payload.min = 0; d.payload.max = 1;
  d.payload.note_mana = "Pick one mana source to tap (you will be asked again until the cost is paid), or press a button.";
  d.payload.answer_format = `{"decision_id": "${d.id}", "choices": ["<option id>"]}`;
  d.validator = (a) => d.resolveAll(a, 1, 1)[0];
  d.defaultAnswer = { choices: ["ok"] };
  const a = await ask(d);
  if (a.concede) return null;
  let [err, picked] = d.resolveAll(a, 1, 1);
  if (err) [, picked] = d.resolveAll(d.defaultAnswer, 1, 1);
  const o = picked[0];
  d.answerSummary = o.text;
  if (o.value === "#auto") { seat.lastAutoPay = payKey; ctx.expectAutoPay(seat, inp, vi); return { type: "payManaCost", output: { type: "pay", auto: true } }; }
  if (o.value === "#pool") return { type: "payManaCost", output: { type: "pay", auto: false } };
  if (o.value === "#cancel") return { type: "payManaCost", output: { type: "cancel" } };
  return { type: "payManaCost", output: { type: "act", actionId: o.value.id } };
}

async function mulligan(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const hand = inp.handCardIds.map((id) => vi.cards.get(id)?.identity?.name || id);
  const d = new Decision("choose", `Keep this opening hand or take a mulligan?${inp.mulliganCount ? ` (mulligans so far: ${inp.mulliganCount}; under the London rule you then put that many cards from the hand on the bottom of your library)` : ""} | Your hand: ${hand.join(", ")}`);
  d.addOption("ok", "Press 'Keep'", "#keep", null);
  d.addOption("cancel", "Press 'Mulligan'", "#mulligan", null);
  d.payload.min = 1; d.payload.max = 1;
  d.payload.answer_format = `{"decision_id": "${d.id}", "choices": ["ok"]}  (ok = keep, cancel = mulligan)`;
  d.validator = (a) => d.resolveAll(a, 1, 1)[0];
  d.defaultAnswer = { choices: ["ok"] };
  const a = await ask(d);
  if (a.concede) return null;
  let [err, picked] = d.resolveAll(a, 1, 1);
  if (err) [, picked] = d.resolveAll(d.defaultAnswer, 1, 1);
  d.answerSummary = picked[0].text;
  ctx.noteMulligan(seat, picked[0].value === "#keep", hand.length, inp.mulliganCount);
  return { type: "mulligan", output: { type: "mulliganDecision", keep: picked[0].value === "#keep" } };
}

async function mulliganPutBack(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const items = inp.handCardIds.map((id) => {
    const c = vi.cards.get(id) || (inp.cards || []).find((x) => x.id === id) || { id, identity: { name: id } };
    const wid = ctx.ids.any(id) || id;
    return { id: wid, text: cardLabel(ctx, vi, { ...c, zone: "hand" }, null).replace(/, in hand/, ""), value: id, ref: wid };
  });
  const d = chooseDecision(`Mulligan (London rule): you keep this hand, but must first choose exactly ${inp.count} card(s) from it to put on the bottom of your library. Your current hand is listed in the options (and in state).`, items, inp.count, inp.count);
  const picked = await runChoose(d, ask);
  if (picked == null) return null;
  return { type: "mulliganPutBack", output: { type: "mulliganPutBackDecision", cardIds: picked.map((o) => o.value) } };
}

async function boolean(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const items = [{ id: "o1", text: inp.confirmLabel || "Yes", value: true }, { id: "o2", text: inp.denyLabel || "No", value: false }];
  const d = chooseDecision(presentationText(inp.presentation, "Yes or no?"), items, 1, 1);
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  const picked = await runChoose(d, ask);
  if (picked == null) return null;
  return { type: "chooseBoolean", output: { type: "decision", value: picked[0].value } };
}

async function cards(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const items = (inp.cards || []).map((c) => { const w = ctx.ids.any(c.id); return { id: w, text: cardLabel(ctx, vi, { ...(vi.cards.get(c.id) || {}), ...c }, null), value: c.id, ref: w }; });
  const d = chooseDecision(presentationText(inp.presentation, "Choose cards"), items, inp.min, inp.max);
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  if (inp.min >= items.length && inp.max >= items.length) return { type: "chooseCards", output: { type: "chooseCardsDecision", chosenCardIds: items.map((i) => i.value) } };
  const picked = await runChoose(d, ask);
  if (picked == null) return null;
  return { type: "chooseCards", output: { type: "chooseCardsDecision", chosenCardIds: picked.map((o) => o.value) } };
}

async function number(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const me = "player-" + seat.engineIndex;
  let text = presentationText(inp.presentation, "Choose a number");
  const min = inp.min ?? 0, max = inp.max ?? null;
  if (max != null && max <= min) return { type: "chooseNumber", output: { type: "numberDecision", chosenNumber: min } };
  const d = new Decision("number", text);
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  const times = /(multikicker|replicate|times|how many times)/i.exec(text);
  const costM = /\{[^}]+\}(?:\{[^}]+\})*/.exec(text);
  if (times && costM) {
    d.payload.times_cost = costM[0];
    d.payload.note = `This is a count of times, not an amount of mana: answering 2 adds ${costM[0]} twice.`;
  } else if (/\bX\b/.test(text)) {
    d.payload.note = "untapped_mana_sources counts your untapped permanents that can make mana (most make 1); remember the rest of the spell's cost when choosing X.";
  }
  if (times || /\bX\b/.test(text)) {
    d.payload.untapped_mana_sources = untappedManaSources(vi, me);
    const pool = manaInPool(vi, me);
    if (pool > 0) d.payload.mana_in_pool = pool;
  }
  d.payload.min = min;
  d.payload.max = max == null || max >= 2147483647 ? null : max;
  d.payload.answer_format = `{"decision_id": "${d.id}", "number": <integer>}`;
  const hi = d.payload.max;
  d.validator = (a) => {
    let n = int(a, "number");
    if (n == null) n = int(a, "choice");
    if (n == null) return `Answer must contain "number": <integer between ${min} and ${hi ?? "∞"}>.`;
    if (n < min || (hi != null && n > hi)) return `Number must be between ${min} and ${hi ?? "∞"}.`;
    return null;
  };
  d.defaultAnswer = { number: min };
  const a = await ask(d);
  if (a.concede) return null;
  let n = int(a, "number");
  if (n == null) n = int(a, "choice");
  if (n == null || n < min || (hi != null && n > hi)) n = min;
  d.answerSummary = String(n);
  return { type: "chooseNumber", output: { type: "numberDecision", chosenNumber: n } };
}

async function color(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const cols = inp.validColors || [];
  const amount = inp.amount || 1;
  if (amount > 1 && inp.repeatAllowed) {
    const targets = new Map(cols.map((c) => ["color-" + c.toLowerCase(), c]));
    const d = new Decision("assign_amounts", `${presentationText(inp.presentation, "Choose colours")} (divide ${amount} among these colours)`);
    d.payload.targets = cols.map((c) => ({ id: "color-" + c.toLowerCase(), text: COLOR_NAMES[c] || c }));
    d.payload.total = amount;
    d.payload.answer_format = `{"decision_id": "${d.id}", "amounts": {"<target id>": n, ...}}  (must add up to ${amount}), or {"auto": true}`;
    d.validator = amountsValidator(targets, amount, false);
    d.defaultAnswer = { auto: true };
    const a = await ask(d);
    if (a.concede) return null;
    const chosen = {};
    if (bool(a, "auto", false) || d.validator(a)) chosen[cols[0]] = amount;
    else for (const [k, v] of Object.entries(a.amounts)) if (Number(v) > 0) chosen[targets.get(norm(k))] = Number(v);
    d.answerSummary = Object.entries(chosen).map(([c, n]) => `${n} ${COLOR_NAMES[c] || c}`).join(", ");
    return { type: "chooseColor", output: { type: "colorDecision", chosenColors: chosen } };
  }
  const items = cols.map((c, i) => ({ id: "o" + (i + 1), text: COLOR_NAMES[c] || c, value: c }));
  const d = chooseDecision(presentationText(inp.presentation, "Choose a colour"), items, Math.min(amount, items.length), Math.min(amount, items.length));
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  const picked = await runChoose(d, ask);
  if (picked == null) return null;
  const chosen = {};
  for (const o of picked) chosen[o.value] = (chosen[o.value] || 0) + 1;
  return { type: "chooseColor", output: { type: "colorDecision", chosenColors: chosen } };
}

async function selection(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const items = (inp.options || []).map((o, i) => ({ id: "o" + (i + 1), text: o.label, value: i }));
  const d = chooseDecision(presentationText(inp.presentation, "Choose"), items, inp.minTotal ?? 1, inp.maxTotal ?? 1);
  if (prompt.sourceCard) d.payload.source_card = cardBrief(ctx, prompt.sourceCard);
  const picked = await runChoose(d, ask);
  if (picked == null) return null;
  return { type: "chooseFromSelection", output: { type: "selectionDecision", chosenIndices: picked.map((o) => o.value) } };
}

async function reorder(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const items = (inp.items || []).map((it) => {
    const w = ctx.ids.any(it.card?.id);
    const name = it.card?.identity?.name || "an ability";
    return { text: `${name}${w ? " (" + w + ")" : ""}${it.oracle ? ": " + truncate(stripLines(it.oracle), 200) : ""}`, value: it.id, ref: w };
  });
  if (items.length <= 1) return { type: "reorder", output: { type: "reorderDecision", orderedIds: items.map((i) => i.value) } };
  const d = orderDecision(presentationText(inp.presentation, "Put these in order (first = resolves first)"), items);
  void vi;
  const order = await runOrder(d, ask);
  if (order == null) return null;
  return { type: "reorder", output: { type: "reorderDecision", orderedIds: order } };
}

async function damageOrder(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const items = inp.blockerIds.map((b) => ({ text: cardLabel(ctx, vi, vi.cards.get(b) || (inp.blockerCards || []).find((c) => c.id === b), null), value: b, ref: ctx.ids.card(b) }));
  const d = orderDecision(`Order the creatures blocking ${cardName(vi, inp.attackerId)} (${ctx.ids.card(inp.attackerId)}): damage is assigned to the first one first`, items);
  const order = await runOrder(d, ask);
  if (order == null) return null;
  return { type: "chooseDamageAssignmentOrder", output: { type: "damageAssignmentOrderDecision", orderedBlockerIds: order } };
}

const ZONE_WORDS = { libraryTop: "on TOP of your library", libraryBottom: "on the BOTTOM of your library", graveyard: "into your graveyard", exile: "into exile", hand: "into your hand" };

async function scry(ctx, seat, prompt, view, ask) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const zones = inp.zones || ["libraryTop", "libraryBottom"];
  const title = presentationText(inp.presentation, "Arrange these cards");
  let left = (inp.cards || []).map((c) => ({ text: cardLabel(ctx, vi, { ...c, zone: "library" }, null).replace(/, in library/, ""), value: c.id, ref: ctx.ids.any(c.id) }));
  const result = zones.map(() => []);
  // each zone but the first: which cards go there (the rest stay for the first zone)
  for (let z = zones.length - 1; z >= 1 && left.length; z--) {
    const items = left.map((x) => ({ ...x, id: x.ref }));
    const d = chooseDecision(`${title} — choose the cards to put ${ZONE_WORDS[zones[z]] || zones[z]} (the rest ${zones.length > 2 && z > 1 ? "are placed next" : "go " + (ZONE_WORDS[zones[0]] || zones[0])})`, items, 0, items.length);
    const picked = await runChoose(d, ask);
    if (picked == null) return null;
    result[z] = picked.map((o) => o.value);
    left = left.filter((x) => !result[z].includes(x.value));
  }
  result[0] = left.map((x) => x.value);
  // the order of the cards going on top of / to the bottom of the library
  for (let z = 0; z < zones.length; z++) {
    if (!/^library/.test(zones[z]) || result[z].length < 2) continue;
    const items = result[z].map((id) => { const c = (inp.cards || []).find((x) => x.id === id); return { text: cardLabel(ctx, vi, { ...c, zone: "library" }, null).replace(/, in library/, ""), value: id, ref: ctx.ids.any(id) }; });
    const d = orderDecision(zones[z] === "libraryTop" ? "Order the cards you keep on TOP of your library (first = top card)" : "Order the cards going to the BOTTOM of your library (first = highest of them)", items);
    const order = await runOrder(d, ask);
    if (order == null) return null;
    result[z] = order;
  }
  return { type: "scry", output: { type: "scryDecision", zoneCardIds: result } };
}

async function reveal(ctx, seat, prompt, view) {
  const inp = prompt.input;
  const vi = viewIndex(view);
  const what = (inp.cards || []).map((c) => `${c.identity?.name || "a card"} (${ctx.ids.any(c.id)})`);
  const owner = vi.player(inp.ownerPlayerId)?.name;
  ctx.note(seat, `${presentationText(inp.presentation, "Revealed")}${owner ? " (" + owner + "'s " + (inp.zone || "cards") + ")" : ""}: ${what.length > 15 ? what.length + " cards" : what.join(", ") || "nothing"}`);
  return { type: "revealCards", output: { type: "revealCardsAcknowledged" } };
}

async function dice(ctx, seat, prompt) {
  const inp = prompt.input;
  const rolls = (inp.rolls || []).map((r) => `${r.label || "roll"}: ${(r.finalResults || []).join(", ")}`);
  ctx.note(seat, `${presentationText(inp.presentation, "Dice rolled")} (d${inp.sides}): ${rolls.join("; ")}`);
  return { type: "diceRolled", output: { type: "diceRolledAcknowledged" } };
}

export const HANDLERS = {
  chooseAction: priority,
  chooseAttackers: attackers,
  chooseBlockers: blockers,
  chooseCombatDamageAssignment: combatDamage,
  chooseBoardTargets: targets,
  payManaCost: payMana,
  mulligan,
  mulliganPutBack,
  chooseBoolean: boolean,
  chooseCards: cards,
  chooseNumber: number,
  chooseColor: color,
  chooseFromSelection: selection,
  reorder,
  chooseDamageAssignmentOrder: damageOrder,
  scry,
  revealCards: reveal,
  diceRolled: dice,
};

export { typeLine };

// The public game log, rounds and each player's numbers over the game. Worked out by comparing the engine's public
// view (what every player may see) before and after each step: a new turn, a land played, spells and abilities put on
// the stack and resolving, cards moving between public zones, life changing, attacks and blocks, players losing.
// Log lines read the way the viewer's narration expects ("Alice cast Lightning Bolt (c5) targeting Bob (p1)").

const ZONE_WORD = { battlefield: "the battlefield", graveyard: "graveyard", exile: "exile", hand: "hand", library: "library", command: "the command zone", stack: "the stack" };

function index(gv) {
  const cards = new Map();
  for (const z of gv.zones || []) for (const c of z.cards || []) cards.set(c.id, { zone: z.zone, owner: z.ownerId, c });
  return cards;
}

export class Chronicle {
  /** ids: IdMap; names: engine player index → display name; isTrigger(stackObj) */
  constructor(ids, nPlayers, opts = {}) {
    this.ids = ids;
    this.n = nPlayers;
    this.opts = opts;
    this.entries = [];
    this.prev = null;
    this.activated = new Set();    // stack objects known to be activated abilities
    this.spells = new Set();
    this.expect = new Set();
    this.round = 0; this.lastSeat = -1; this.roundOfTurn = new Map();
    this.firstSeat = opts.firstSeat ?? 0;
    this.stats = Array.from({ length: nPlayers }, () => ({ damage_dealt: 0, combat_damage_dealt: 0, damage_taken: 0, spells_cast: 0, lands_played: 0, attackers_sent: 0, turns_taken: 0, highest_life: null }));
    this.knockedOut = 0;
    this.out = Array(nPlayers).fill(null);
    this.resolvingController = null;
    if (opts.startRound) { this.round = opts.startRound; this.resumeRound = true; }
  }

  add(type, text, extra) {
    const e = { i: this.entries.length, type, text, ...(extra || {}) };
    this.entries.push(e);
    return e;
  }

  roundOf(turn) {
    if (!turn || turn <= 0) return 0;
    const r = this.roundOfTurn.get(turn);
    if (r != null) return r;
    return Math.max(1, this.round || Math.ceil(turn / Math.max(1, this.n)));
  }

  name(gv, pid) { return gv.players.find((p) => p.id === pid)?.name || pid; }
  cref(c) { return `${c.identity?.name || "a card"} (${this.ids.any(c.id)})`; }

  /** A player chose to activate an ability of this card: the next stack object from it is an activated ability. */
  expectActivation(pid, sourceId) { this.expect.add(pid + ">" + sourceId); }

  /** Whether a stack object is a triggered ability (not a spell, not an activated ability). */
  isTrigger(s) { return !this.spells.has(s.id) && !this.activated.has(s.id) && !s.isCasting && !s.isPermanentSpell; }

  /** Records what changed between the last public view and this one. */
  step(gv) {
    const prev = this.prev;
    this.prev = gv;
    for (let i = 0; i < this.n; i++) {
      const p = gv.players[i];
      if (p && p.status === "playing") this.stats[i].highest_life = Math.max(this.stats[i].highest_life ?? p.life, p.life);
    }
    if (!prev) {
      if (gv.turn > 0) this.turnBegan(gv);
      return;
    }
    if (gv.turn !== prev.turn && gv.turn > 0) this.turnBegan(gv);
    const a = index(prev), b = index(gv);
    const prevStack = new Map((prev.stack || []).map((s) => [s.id, s]));
    const nextStack = new Map((gv.stack || []).map((s) => [s.id, s]));
    // spells and abilities put on the stack
    for (const s of gv.stack || []) {
      if (prevStack.has(s.id)) continue;
      const who = this.name(gv, s.controllerId);
      const src = s.identity?.name || b.get(s.sourceId)?.c.identity?.name || a.get(s.sourceId)?.c.identity?.name || "an ability";
      const srcRef = `${src} (${this.ids.card(s.sourceId) || this.ids.stack(s.id)})`;
      const tg = (s.targets || []).map((t) => this.targetName(gv, b, t)).filter(Boolean);
      const targeting = tg.length ? " targeting " + tg.join(", ") : "";
      const onField = b.get(s.sourceId) && b.get(s.sourceId).zone !== "stack";
      const isSpell = !onField || s.isPermanentSpell || s.isCasting;
      const pi = this.playerIndex(s.controllerId);
      const key = s.controllerId + ">" + s.sourceId;
      if (this.expect.has(key) && onField) { this.expect.delete(key); this.activated.add(s.id); }
      if (isSpell && !this.activated.has(s.id)) {
        this.spells.add(s.id);
        if (pi >= 0) this.stats[pi].spells_cast++;
        this.add("stack_add", `${who} cast ${srcRef}${targeting}`);
      } else if (this.activated.has(s.id)) {
        this.add("stack_add", `${who} activated ${srcRef}${s.text ? ": " + s.text.replace(/\n/g, " ") : ""}${targeting}`);
      } else {
        this.add("stack_add", `${who} triggered ${srcRef}${s.text ? ": " + s.text.replace(/\n/g, " ") : ""}${targeting}`);
      }
    }
    // what resolved (or otherwise left the stack)
    this.resolvingController = null;
    for (const s of prev.stack || []) {
      if (nextStack.has(s.id)) continue;
      const src = s.identity?.name || a.get(s.sourceId)?.c.identity?.name || "an ability";
      this.resolvingController = s.controllerId;
      this.add("stack_resolve", `${src} (${this.ids.card(s.sourceId) || this.ids.stack(s.id)}) - ${(s.text || src).replace(/\n/g, " ")}`);
    }
    // (at the end of the game the engine clears the table: that isn't told)
    if (!gv.gameOver) {
    // cards moving between zones; a card that comes out of a hidden zone (hand, library) was not in the last public
    // view, so where it came from is told by which of its owner's hidden zones shrank
    const count = (g, zone, pid) => (g.zones || []).find((z) => z.zone === zone && z.ownerId === pid)?.count ?? 0;
    const shrink = new Map();
    for (const p of gv.players) for (const z of ["hand", "library"]) shrink.set(z + p.id, Math.max(0, count(prev, z, p.id) - count(gv, z, p.id)));
    const fromHidden = (owner) => {
      for (const z of ["hand", "library"]) { const k = z + owner; if (shrink.get(k) > 0) { shrink.set(k, shrink.get(k) - 1); return z; } }
      return null;
    };
    for (const [id, now0] of b) {
      let was = a.get(id);
      const now = now0;
      const vis = now.c.visibility !== "hidden";
      if (!was) {
        if (!vis) continue;
        if (now.zone === "battlefield" && now.c.identity?.isToken) { this.add("zone_change", `${this.name(gv, now.c.controllerId)} created ${this.cref(now.c)}`); continue; }
        if (prevStack.size && [...prevStack.values()].some((s) => s.sourceId === id)) continue; // a spell that resolved
        const z = fromHidden(now.c.ownerId || now.owner);
        if (!z) continue;
        was = { zone: z, owner: now.c.ownerId || now.owner, c: { visibility: "hidden" } };
      }
      if (was.zone === now.zone) continue;
      const c = vis ? now.c : was.c.visibility !== "hidden" ? was.c : null;
      if (!c) continue; // hidden to hidden (a draw)
      const owner = this.name(gv, now.owner || was.owner);
      if (now.zone === "battlefield" && was.zone === "hand" && (c.types || []).includes("Land")) {
        const pi = this.playerIndex(c.controllerId || now.owner);
        if (pi >= 0) this.stats[pi].lands_played++;
        this.add("land", `${this.name(gv, c.controllerId || now.owner)} played ${this.cref(c)}`);
        continue;
      }
      if (was.zone === "stack" || now.zone === "stack") continue; // told by the stack lines
      let text;
      if (now.zone === "graveyard" && was.zone === "battlefield") text = `${this.cref(c)} was put into ${owner}'s graveyard from the battlefield`;
      else if (now.zone === "graveyard" && was.zone === "hand") text = `${owner} discarded ${this.cref(c)}`;
      else if (now.zone === "graveyard" && was.zone === "library") text = `${this.cref(c)} was put into ${owner}'s graveyard from the library`;
      else if (now.zone === "exile") text = `${this.cref(c)} was exiled from ${ZONE_WORD[was.zone] || was.zone}`;
      else if (now.zone === "hand" && was.zone === "battlefield") text = `${this.cref(c)} was returned to ${owner}'s hand`;
      else if (now.zone === "battlefield") text = `${this.cref(c)} entered the battlefield from ${ZONE_WORD[was.zone] || was.zone}`;
      else if (now.zone === "library") text = `${this.cref(c)} was put into ${owner}'s library`;
      else if (now.zone === "command") text = `${this.cref(c)} was put into the command zone`;
      else if (now.zone === "hand" && vis) text = `${this.cref(c)} was put into ${owner}'s hand from ${ZONE_WORD[was.zone] || was.zone}`;
      if (text) this.add("zone_change", text);
    }
    // public cards that went into a hidden zone (bounced to a hand, shuffled into a library)
    const grow = new Map();
    for (const p of gv.players) for (const z of ["hand", "library"]) grow.set(z + p.id, Math.max(0, count(gv, z, p.id) - count(prev, z, p.id)));
    for (const [id, was] of a) {
      if (b.has(id) || was.c.visibility === "hidden" || was.zone === "stack") continue;
      if ([...nextStack.values()].some((s) => s.sourceId === id)) continue; // cast from a public zone: told above
      if (was.c.identity?.isToken) { if (was.zone === "battlefield") this.add("zone_change", `${this.cref(was.c)} left the battlefield`); continue; }
      const owner = was.c.ownerId || was.owner;
      const to = grow.get("hand" + owner) > 0 ? "hand" : grow.get("library" + owner) > 0 ? "library" : null;
      if (!to) continue;
      grow.set(to + owner, grow.get(to + owner) - 1);
      this.add("zone_change", to === "hand" ? `${this.cref(was.c)} was returned to ${this.name(gv, owner)}'s hand` : `${this.cref(was.c)} was put into ${this.name(gv, owner)}'s library`);
    }
    }
    // damage marked on creatures
    for (const [id, now] of b) {
      const was = a.get(id);
      if (now.zone !== "battlefield" || !was || was.zone !== "battlefield") continue;
      const d = (now.c.damage || 0) - (was.c.damage || 0);
      if (d > 0) this.add("damage", `${this.cref(now.c)} was dealt ${d} damage`);
    }
    // attacks and blocks
    const newAttackers = [];
    for (const [id, now] of b) {
      if (now.zone !== "battlefield" || !now.c.isAttacking) continue;
      if (!a.get(id)?.c.isAttacking) newAttackers.push(now.c);
    }
    if (newAttackers.length) {
      const byTarget = new Map();
      for (const c of newAttackers) {
        const t = c.attackTargetId || c.attackingPlayerId;
        (byTarget.get(t) || byTarget.set(t, []).get(t)).push(c);
      }
      const who = this.name(gv, newAttackers[0].controllerId);
      const pi = this.playerIndex(newAttackers[0].controllerId);
      if (pi >= 0) this.stats[pi].attackers_sent += newAttackers.length;
      for (const [t, cs] of byTarget) this.add("combat", `${who} assigned ${cs.map((c) => this.cref(c)).join(", ")} to attack ${t?.startsWith("player-") ? this.name(gv, t) : this.cref(b.get(t)?.c || { id: t })}.`);
    }
    const prevBlocks = new Set((prev.combatAssignments || []).map((x) => x.blockerId + ">" + x.attackerId));
    for (const x of gv.combatAssignments || []) {
      if (prevBlocks.has(x.blockerId + ">" + x.attackerId)) continue;
      const bl = b.get(x.blockerId)?.c, at = b.get(x.attackerId)?.c;
      if (bl && at) this.add("combat", `${this.name(gv, bl.controllerId)} blocked ${this.cref(at)} with ${this.cref(bl)}.`);
    }
    // life
    const combatStep = /combat(FirstStrike)?Damage/i.test(gv.step) || /combat(FirstStrike)?Damage/i.test(prev.step);
    gv.players.forEach((p, i) => {
      const q = prev.players[i];
      if (!q) return;
      const d = p.life - q.life;
      if (d < 0) {
        this.add("life", `${p.name} lost ${-d} life`);
        this.stats[i].damage_taken += -d;
        const src = combatStep ? this.playerIndex(gv.activePlayerId) : this.playerIndex(this.resolvingController);
        if (src >= 0 && src !== i) { this.stats[src].damage_dealt += -d; if (combatStep) this.stats[src].combat_damage_dealt += -d; }
      } else if (d > 0) this.add("life", `${p.name} gained ${d} life`);
      for (const [k, v] of Object.entries(p.counters || {})) {
        const was = q.counters?.[k] || 0;
        if (v > was) this.add("life", `${p.name} got ${v - was} ${k.toLowerCase()} counter${v - was > 1 ? "s" : ""}`);
      }
    });
    // players knocked out, the end of the game
    gv.players.forEach((p, i) => {
      const q = prev.players[i];
      if (q && q.status === "playing" && p.status !== "playing") this.knockout(gv, i, p);
    });
    if (gv.gameOver && !prev.gameOver) {
      const w = gv.players.find((p) => p.id === gv.winnerId);
      this.add("game_outcome", w ? `${w.name} has won!` : "The game is a draw.");
    }
  }

  knockout(gv, i, p) {
    if (this.out[i]) return;
    this.knockedOut++;
    const reason = p.status === "conceded" ? "conceded"
      : p.life <= 0 ? "life total reached 0"
      : (p.counters?.poison || 0) >= 10 ? "got 10 poison counters"
      : Object.values(p.commanderDamage || {}).some((v) => v >= 21) ? "took 21 damage from one commander"
      : "lost the game";
    this.out[i] = { place: this.n - this.knockedOut + 1, round: this.roundOf(gv.turn), reason };
    this.add("game_outcome", `${p.name} ${p.status === "conceded" ? "has conceded" : "has lost the game"} (${reason}).`);
  }

  playerIndex(pid) { const m = /^player-(\d+)$/.exec(pid || ""); return m ? +m[1] : -1; }

  targetName(gv, b, t) {
    if (t.kind === "player") return `${this.name(gv, t.id)} (${this.ids.player(t.id)})`;
    const c = b.get(t.id)?.c;
    return c && c.visibility !== "hidden" ? this.cref(c) : null;
  }

  turnBegan(gv) {
    const seat = this.playerIndex(gv.activePlayerId);
    const rel = ((seat - this.firstSeat) % this.n + this.n) % this.n;
    if (this.round === 0) this.round = 1;
    else if (this.resumeRound) this.resumeRound = false;
    else if (rel <= this.lastSeat) this.round++;
    this.lastSeat = rel;
    this.roundOfTurn.set(gv.turn, this.round);
    if (seat >= 0) this.stats[seat].turns_taken++;
    this.add("turn", `Turn ${gv.turn} (${this.name(gv, gv.activePlayerId)})`, { round: this.round });
  }

  /** {"out_in_round", "out_reason"} for a player who is out. */
  knockoutOf(i) {
    const o = this.out[i];
    return o ? { out_in_round: o.round, out_reason: o.reason } : {};
  }

  /** Every player's numbers, by wire player id. */
  statsJson(gv) {
    const out = {};
    for (let i = 0; i < this.n; i++) {
      const s = this.stats[i];
      const m = { ...s };
      if (m.highest_life == null) delete m.highest_life;
      const o = this.out[i];
      if (o) { m.place = o.place; m.out_in_round = o.round; m.out_reason = o.reason; }
      else if (gv?.gameOver) { m.place = 1; if (gv.winnerId === "player-" + i) m.result = "won"; }
      out["p" + i] = m;
    }
    return out;
  }
}

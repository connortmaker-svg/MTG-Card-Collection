// The game as one viewer sees it, in the JSON shape agents and the viewer have always received (see AGENT_API.md,
// section 4): built from the engine's per-player views. viewer null = the all-seeing spectator view (every hand).

export const PHASES = {
  untap: "untap", upkeep: "upkeep", draw: "draw", main1: "main1", combatBegin: "beginning_of_combat",
  combatDeclareAttackers: "declare_attackers", combatDeclareBlockers: "declare_blockers",
  combatFirstStrikeDamage: "first_strike_damage", combatDamage: "combat_damage", combatEnd: "end_of_combat",
  main2: "main2", endOfTurn: "end_step", cleanup: "cleanup",
};
export const phaseName = (step) => PHASES[step] || String(step || "none");
export const STEP_OF = Object.fromEntries(Object.entries(PHASES).map(([k, v]) => [v, k]));

const KEYWORDS = ["flying", "reach", "trample", "deathtouch", "first strike", "double strike", "lifelink", "vigilance", "haste",
  "menace", "hexproof", "shroud", "indestructible", "defender", "infect", "ward", "flash"];

export function keywords(c) {
  const have = new Set([...(c.keywords || []), ...(c.grantedKeywords || [])].map((k) => String(k).toLowerCase().replace(/[_-]/g, " ")));
  // "Ward {2}" and the like count as ward
  for (const k of [...have]) { const b = k.split(/\s|\{/)[0]; if (b === "ward") have.add("ward"); }
  return KEYWORDS.filter((k) => have.has(k)).join(", ");
}

export function typeLine(c) {
  const left = [...(c.supertypes || []), ...(c.types || [])].join(" ");
  return (c.subtypes || []).length ? `${left} — ${c.subtypes.join(" ")}` : left;
}

const isCreature = (c) => (c.types || []).includes("Creature");
const num = (s) => { const n = parseInt(s, 10); return Number.isNaN(n) ? s : n; };

/**
 * Builds wire states. ctx: {ids: IdMap, seats: [{name, deck, commanders: [names], label}], images: name → url,
 * round(turn), stats(), knockout(pid)}.
 */
export class StateBuilder {
  constructor(ctx) { this.ctx = ctx; }

  /** The views to combine: the public view plus each player's own (their hand), or one player's view. */
  build(engine, viewer, opts = {}) {
    const views = [];
    if (viewer == null) {
      const n = engine.players;
      for (let p = 0; p < n; p++) views.push(engine.view(p));
    } else views.push(engine.view(viewer));
    return this.fromViews(views, viewer, opts);
  }

  /** views: one per player (all-seeing) or the viewer's own. */
  fromViews(views, viewer, { compact = false, textSeen = null } = {}) {
    const ids = this.ctx.ids;
    const gv = views[viewer == null ? 0 : 0].state.gameView;
    const own = (p) => (viewer == null ? views[p]?.state.gameView : gv);
    const withText = !compact;
    const blockers = new Map();
    for (const a of gv.combatAssignments || []) blockers.set(a.blockerId, a.attackerId);
    const blockedBy = new Map();
    for (const a of gv.combatAssignments || []) (blockedBy.get(a.attackerId) || blockedBy.set(a.attackerId, []).get(a.attackerId)).push(a.blockerId);
    const zone = (g, kind, pid) => (g?.zones || []).find((z) => z.zone === kind && z.ownerId === pid);

    const card = (c, zoneKind, full = true, text = withText) => {
      const id = ids.card(c.id) || ids.any(c.id);
      if (c.visibility === "hidden") return { id, hidden: true };
      const m = { id };
      let name = c.identity?.name || "";
      if (c.isFaceDown) {
        m.face_down = true;
        if (viewer == null || c.controllerId === "player-" + viewer) {
          const real = c.cosmetics?.realName || c.realName;
          if (real) m.real_name = real;
        }
        if (!name) name = "Face-down card";
      }
      m.name = name;
      if (!full) return m;
      if (c.manaCost) m.mana_cost = c.manaCost;
      m.type = typeLine(c);
      if (isCreature(c) && c.power != null) { m.power = num(c.power); m.toughness = num(c.toughness); }
      const loyalty = c.counters?.Loyalty ?? c.counters?.LOYALTY;
      if ((c.types || []).includes("Planeswalker") && loyalty != null) m.loyalty = loyalty;
      const defense = c.counters?.Defense ?? c.counters?.DEFENSE;
      if ((c.types || []).includes("Battle") && defense != null) m.defense = defense;
      let t = text;
      if (t && textSeen) { if (textSeen.has(name)) t = false; else textSeen.add(name); }
      if (t && c.text) m.text = c.text;
      const kw = keywords(c);
      if (kw) m.keywords = kw;
      if (zoneKind === "battlefield") {
        m.tapped = !!c.tapped;
        if (isCreature(c) && c.summoningSick) m.summoning_sick = true;
        if (c.damage > 0) m.damage = c.damage;
        if (c.isAttacking) m.attacking = true;
        if (blockers.has(c.id)) m.blocking = true;
        if (c.phasedOut) m.phased_out = true;
        if (c.attachedTo) m.attached_to = ids.any(c.attachedTo);
      }
      const ctr = {};
      for (const [k, v] of Object.entries(c.counters || {})) if (v > 0) ctr[k] = v;
      if (Object.keys(ctr).length) m.counters = ctr;
      if (c.identity?.isToken) m.token = true;
      const owner = /^player-(\d+)$/.exec(c.ownerId || "");
      if (owner && (this.ctx.seats[+owner[1]]?.commanders || []).includes(name) && !c.identity?.isToken) m.commander = true;
      if (["battlefield", "stack", "exile"].includes(zoneKind) && c.controllerId) m.controller = ids.player(c.controllerId);
      if (c.ownerId && c.controllerId && c.ownerId !== c.controllerId) m.owner = ids.player(c.ownerId);
      const img = this.ctx.images?.(m.real_name || name, c);
      if (img && (!m.face_down || m.real_name)) m.img = img;
      return m;
    };
    const names = (z) => (z?.cards || []).map((c) => (c.visibility === "hidden" ? { id: ids.any(c.id), hidden: true } : { id: ids.any(c.id), name: c.identity?.name || "Face-down card" }));

    const out = {
      turn: gv.turn,
      round: this.ctx.round ? this.ctx.round(gv.turn) : gv.turn,
      phase: phaseName(gv.step),
      active_player: ids.player(gv.activePlayerId),
      priority_player: ids.player(gv.priorityPlayerId),
    };
    if (viewer != null) out.you = "p" + viewer;
    out.game_over = !!gv.gameOver;
    const players = [];
    gv.players.forEach((p, i) => {
      const pid = p.id;
      const g = own(i);
      const pm = { id: ids.player(pid), name: p.name };
      if (viewer != null && i === viewer) pm.is_you = true;
      pm.life = p.life;
      const ctr = {};
      for (const [k, v] of Object.entries(p.counters || {})) if (v > 0) ctr[k.toLowerCase()] = v;
      if (Object.keys(ctr).length) pm.counters = ctr;
      if (p.status && p.status !== "playing") { pm.has_lost = true; Object.assign(pm, this.ctx.knockout?.(pm.id) || {}); }
      const pool = {};
      for (const [k, v] of Object.entries(p.manaPool || {})) if (v > 0) pool[k] = v;
      if (Object.keys(pool).length) pm.mana_pool = pool;
      const hand = zone(g, "hand", pid) || zone(gv, "hand", pid);
      const pubHand = zone(gv, "hand", pid);
      pm.hand_count = (pubHand || hand)?.count ?? 0;
      pm.library_count = zone(gv, "library", pid)?.count ?? 0;
      pm.lands_played_this_turn = p.landsPlayedThisTurn || 0;
      const seeHand = viewer == null || i === viewer;
      if (seeHand) pm.hand = (hand?.cards || []).map((c) => card(c, "hand"));
      else {
        const known = (pubHand?.cards || []).filter((c) => c.visibility === "visible").map((c) => card(c, "hand"));
        if (known.length) pm.known_hand_cards = known;
      }
      // battlefield: the engine buckets permanents by controller
      pm.battlefield = (zone(gv, "battlefield", pid)?.cards || []).map((c) => card(c, "battlefield"));
      const gy = zone(gv, "graveyard", pid);
      pm.graveyard = compact ? names(gy) : (gy?.cards || []).map((c) => card(c, "graveyard", true, false));
      pm.exile = names(zone(gv, "exile", pid));
      const cmdz = (zone(gv, "command", pid)?.cards || []).map((c) => card(c, "command"));
      if (cmdz.length) pm.command_zone = cmdz;
      const cmdrs = this.ctx.commanders?.(i) || [];
      if (cmdrs.length) pm.commanders = cmdrs;
      const cd = {};
      for (const [k, v] of Object.entries(p.commanderDamage || {})) {
        if (!(v > 0)) continue;
        const ref = this.ctx.cardRef?.(k) || { name: k, id: ids.any(k) };
        cd[`${ref.name} (${ref.id})`] = v;
      }
      if (Object.keys(cd).length) pm.commander_damage_taken = cd;
      const seat = this.ctx.seats[i];
      if (seat?.label) pm.seat_name = seat.label;
      if (this.ctx.withDecks && seat?.deck) pm.deck = seat.deck;
      players.push(pm);
    });
    out.players = players;

    // the stack, top first (the engine lists it bottom first)
    const stackBySource = new Map();
    for (const s of gv.stack || []) stackBySource.set(s.sourceId, s);
    out.stack = [...(gv.stack || [])].reverse().map((s) => {
      const sm = { id: ids.stack(s.id), text: s.text || s.sourceAbilityText || s.identity?.name || "" };
      const srcName = s.identity?.name || s.sourceCard?.identity?.name;
      if (s.sourceId) sm.source = { id: ids.card(s.sourceId), name: srcName };
      sm.controller = ids.player(s.controllerId);
      const tg = (s.targets || []).map((t) => (t.kind === "spell" && stackBySource.has(t.id) ? ids.stack(stackBySource.get(t.id).id) : ids.any(t.id)));
      if (tg.length) sm.targets = tg;
      return sm;
    });

    const attackers = [];
    for (const z of gv.zones || []) {
      if (z.zone !== "battlefield") continue;
      for (const c of z.cards) {
        if (c.visibility !== "visible" || !c.isAttacking) continue;
        attackers.push({ attacker: ids.card(c.id), name: c.identity?.name, defender: ids.any(c.attackTargetId || c.attackingPlayerId), blocked_by: (blockedBy.get(c.id) || []).map((b) => ids.card(b)) });
      }
    }
    if (attackers.length) out.combat = { attackers };
    if (gv.gameOver) {
      const w = gv.players.find((p) => p.id === gv.winnerId);
      out.winner = w ? w.name : null;
      if (this.ctx.stats) out.stats = this.ctx.stats();
    }
    return out;
  }
}

// The HTTP+JSON API of the arena, answered inside the host's browser: the viewer's calls arrive from the page (or
// from other browsers over WebRTC), agents' calls through their bridge. Same routes, answers and errors as the old
// Java server, so the viewer and every agent work unchanged.

import { Session, KIND, kindOf } from "./session.js";
import { loadDeck, resolveDeck, resolveDirectDeck, deckList, deckSummary, isRandom, isPrecon, DeckError } from "./decks.js";
import { namedCard, imageOf } from "./cards.js";
import { GameRecord } from "./record.js";
import { text as promptText, BRIDGE_PORT } from "./prompts.js";
import { str, strList, int, bool, norm, resetDecisionIds } from "./decision.js";
import { LiveStore } from "./persist.js";
import { store } from "./store.js";
import { STEP_OF, phaseName } from "./state.js";

const PHASE_NAMES = ["untap", "upkeep", "draw", "main1", "beginning_of_combat", "declare_attackers", "declare_blockers", "first_strike_damage", "combat_damage", "end_of_combat", "main2", "end_step", "cleanup"];

class ApiError extends Error { constructor(code, msg, body) { super(msg); this.code = code; this.body = body; } }

export class Arena {
  /**
   * env: {siteUrl(): the page address others can open, peerId(): this host's peer id, docs(): AGENT_API.md text,
   *       openapi(): openapi.json text, downloads(): where the bridge can be downloaded}
   */
  constructor(env) {
    this.env = env;
    this.games = new Map();
    this.counter = null;
    this.newHand = new Map();
  }

  async nextId() {
    if (this.counter == null) this.counter = await GameRecord.recordedGames();
    this.counter++;
    await GameRecord.setCounter(this.counter);
    return `g${this.counter}${(Date.now() % 100000).toString(36)}`;
  }

  /** Brings back the games this browser hosted before the page was reloaded (see persist.js). */
  async restore() {
    if (this.restored) return;
    this.restored = true;
    const seq = await store.get("meta", "decisionSeq");
    if (typeof seq === "number") resetDecisionIds(seq + 100);
    for (const saved of await LiveStore.loadAll()) {
      if (this.games.has(saved.meta.id)) continue;
      try {
        const g = Session.fromSaved(saved);
        const rec = await store.get("games", g.id);
        g.record.chunk = rec?.chunks || 0; g.record.counted = true;
        this.attach(g);
        if (g.resume) { const at = g.startedAt; g.start(); g.startedAt = at || g.startedAt; }
      } catch (e) { console.warn("could not bring back game " + saved.meta.id, e); }
    }
  }

  /** Removes a game and recycles its warm WasmGame registry so future matches start instantly. */
  discard(g, immediate = false) {
    this.games.delete(g.id);
    const release = () => {
      try {
        if (g.engine?.recycle) g.engine.recycle();
        else g.engine?.free();
      } catch { /* freed */ }
      g.engine = null;
    };
    if (immediate) release();
    else setTimeout(release, 120);
  }

  bridgeBase() { return `http://localhost:${BRIDGE_PORT}`; }
  link() { return { connect: this.env.peerId?.() || "(the host is offline)", downloads: (this.env.siteUrl?.() || "") + "/bridge/" }; }
  viewerUrl(g) { return `${this.env.siteUrl?.() || ""}/#game=${g.id}&key=${g.hostKey}${this.peerPart()}`; }
  peerPart() { const p = this.env.peerId?.(); return p ? `&peer=${encodeURIComponent(p)}` : ""; }

  attach(g) {
    g.prompts = { text: (game, seat) => promptText(game, seat, this.bridgeBase(), this.link()) };
    this.games.set(g.id, g);
  }

  /** req: {method, path, query: {}, headers: {lowercase: value}, body}. Returns {status, body, type?, headers?}. */
  async handle(req) {
    try {
      const res = await this.route(req);
      if (res && res.__raw) return res.__raw;
      return { status: 200, body: res };
    } catch (e) {
      if (e instanceof ApiError) return { status: e.code, body: e.body || { error: e.message } };
      if (e instanceof DeckError) return { status: 400, body: { error: e.message } };
      console.error("API", req.method, req.path, e);
      return { status: 500, body: { error: "Internal error: " + (e?.message || e) } };
    }
  }

  async route(req) {
    const method = (req.method || "GET").toUpperCase();
    const q = req.query || {};
    const p = req.path.split("/").filter(Boolean);
    if (p[0] !== "api") throw new ApiError(404, "Not found");
    if (p.length === 2 && p[1] === "health") return { ok: true, games: this.games.size };
    if (p.length === 2 && p[1] === "docs") return { __raw: { status: 200, type: "text/markdown; charset=utf-8", body: await this.env.docs() } };
    if (p.length === 2 && p[1] === "openapi.json") return { __raw: { status: 200, type: "application/json", body: await this.env.openapi() } };
    if (p.length === 3 && p[1] === "decks" && p[2] === "preview" && method === "POST") return this.previewDeck(req.body || {});
    if (p.length === 2 && p[1] === "decks" && method === "GET") return deckList();
    if (p.length === 2 && p[1] === "cardimage") return this.cardImage(q);

    if (p.length >= 2 && p[1] === "games") {
      if (p.length === 2 && method === "GET") return this.listGames();
      if (p.length === 2 && method === "POST") return this.createGame(req.body || {});
      const g = this.games.get(p[2]);
      if (!g) {
        if (p.length === 4 && p[3] === "record") return this.recordOf(p[2]);
        throw new ApiError(404, `No game with id '${p[2]}'.`);
      }
      const host = this.isHost(req, g);
      if (p.length === 3 && method === "GET") return g.lobbyJson(host, this.bridgeBase(), (s) => this.inviteUrl(g, s));
      if (p.length === 4 && p[3] === "join" && method === "POST") return this.join(g, req);
      if (p.length === 4 && p[3] === "start" && method === "POST") { this.requireHost(req, g); g.start(); return g.lobbyJson(true, this.bridgeBase(), (s) => this.inviteUrl(g, s)); }
      if (p.length === 4 && p[3] === "view" && method === "GET") return this.spectatorView(g, q, this.viewerSeat(req, g));
      if (p.length === 4 && p[3] === "timeline" && method === "GET") { this.viewerSeat(req, g); return { status: g.status, snapshots: g.timeline.index() }; }
      if (p.length === 5 && p[3] === "timeline" && method === "GET") {
        const player = this.viewerSeat(req, g);
        const i = parseInt(p[4], 10);
        if (Number.isNaN(i)) throw new ApiError(400, "Snapshot index must be a number.");
        const snap = await g.timeline.get(i);
        if (!snap) throw new ApiError(404, "No snapshots recorded yet.");
        if (player) maskSnapshot(snap, player);
        return snap;
      }
      if (p.length === 4 && p[3] === "rematch" && method === "POST") { this.requireHost(req, g); return this.rematch(g); }
      if (p.length === 4 && p[3] === "branch" && method === "POST") { this.requireHost(req, g); return this.branch(g, req.body || {}); }
      if (p.length === 4 && p[3] === "close" && method === "POST") { this.requireHost(req, g); g.end(); g.live.drop(); this.discard(g); return { ok: true, closed: g.id }; }
      if (p.length === 4 && p[3] === "pace" && method === "POST") {
        this.requireHost(req, g);
        const delay = int(req.body, "ai_delay_ms") ?? int(req.body, "forge_ai_delay_ms");
        if (delay == null) throw new ApiError(400, 'Give "ai_delay_ms".');
        g.setAiDelay(delay);
        g.live.saveMeta();
        return { ok: true, ai_delay_ms: g.aiDelayMs, forge_ai_delay_ms: g.aiDelayMs };
      }
      if (p.length === 4 && p[3] === "concede" && method === "POST") {
        this.requireHost(req, g);
        const si = int(req.body, "seat");
        if (si == null || si < 0 || si >= g.seats.length) throw new ApiError(400, 'Give "seat".');
        g.seats[si].requestConcede();
        return { ok: true };
      }
      if (p.length === 4 && p[3] === "record" && method === "GET") { this.requireHost(req, g); g.record.flush(); return this.recordOf(g.id); }
    }

    if (p.length >= 3 && p[1] === "agent") {
      const s = this.agentSeat(req);
      s.lastSeen = Date.now();
      const textMode = q.text || "all";
      const compact = q.compact === "1" || q.compact === "true" || textMode === "none";
      const textSeen = textMode === "new" ? s.textSent : null;
      switch (p[2]) {
        case "next": await s.awaitDecision(waitMs(q)); return this.observation(s, compact, false, textSeen);
        case "state": return this.observation(s, compact, true, textSeen);
        case "act": {
          if (method !== "POST") throw new ApiError(405, "Use POST.");
          const body = req.body && typeof req.body === "object" ? req.body : {};
          const err = s.submit(body);
          if (err) {
            const o = this.observation(s, true, false, textSeen);
            o.accepted = false; o.error = err; delete o.state;
            throw new ApiError(400, err, o);
          }
          // let the game move on to this seat's next decision (or until the wait runs out)
          await new Promise((r) => setTimeout(r, 0));
          await s.awaitDecision(waitMs(q));
          const o = this.observation(s, compact, false, textSeen);
          o.accepted = true;
          return o;
        }
        case "card": {
          if (p.length < 4) throw new ApiError(400, "Use /api/agent/card/<card id>.");
          return this.cardInfo(s, p[3]);
        }
        case "settings":
          if (method === "POST" || method === "PUT") { this.applySettings(s, req.body || {}); s.session.live.saveMeta(); }
          return settingsJson(s);
        case "concede":
          s.requestConcede();
          return { ok: true, message: "You will concede at your next decision (immediately if one is open)." };
        default: throw new ApiError(404, `Unknown agent endpoint '${p[2]}'.`);
      }
    }
    throw new ApiError(404, `Unknown endpoint ${method} ${req.path}. See GET /api/docs.`);
  }

  // -------------------------------------------------------------------------------------------- lobby

  async previewDeck(b) {
    const url = str(b, "url");
    if (!url) throw new ApiError(400, 'Give "url": an Archidekt deck URL.');
    let r;
    try { r = await resolveDeck(await loadDeck(url)); } catch (e) { if (e instanceof DeckError) throw new ApiError(400, e.message); throw new ApiError(502, "Could not load the deck: " + e.message); }
    const m = deckSummary(r);
    const counts = new Map();
    for (const c of r.main) counts.set(c.name, (counts.get(c.name) || 0) + 1);
    m.cards = [...counts.entries()].map(([name, count]) => ({ name, count }));
    return m;
  }

  async cardImage(q) {
    const name = q.name;
    if (!name) throw new ApiError(400, "name required");
    const c = await namedCard(name, q.set);
    const url = imageOf(c, q.back === "1");
    if (!url) throw new ApiError(404, "no image");
    return { __raw: { status: 302, headers: { Location: url, "Cache-Control": "public, max-age=86400" }, body: "" } };
  }

  listGames() {
    const gs = [...this.games.values()].sort((a, b) => b.createdAt - a.createdAt);
    return {
      games: gs.map((g) => ({
        game_id: g.id, status: g.status, format: g.format,
        seats: g.seats.map((s) => ({ seat: s.index, name: s.name, deck: s.deck.name, controller: s.kind, joined: s.joined })),
        winner: g.winner, created_at: g.createdAt,
      })),
    };
  }

  async createGame(b) {
    if (!b || !Array.isArray(b.seats)) throw new ApiError(400, 'Give "seats": [{"deck"|"deck_url": ..., "controller": "human"|"builtin_ai", "name": ...}, ...].');
    if (b.seats.length < 2) throw new ApiError(400, "A game needs at least 2 seats.");
    if (b.seats.length > 8) throw new ApiError(400, "At most 8 seats.");
    for (const s of b.seats) {
      if (!s || (!s.deck && !str(s, "deck_url")?.trim())) {
        throw new ApiError(400, 'Every seat needs a "deck" or "deck_url" (a Vault deck, Archidekt link, pasted list, or precon).');
      }
      if (kindOf(str(s, "controller")) === KIND.AGENT) {
        throw new ApiError(403, 'External AI agent seats are disabled; choose "human" or "builtin_ai".');
      }
    }
    const format = (str(b, "format") || "auto").toLowerCase();
    // fixed decks first: a random deck is a commander deck in a commander game
    const results = await Promise.all(b.seats.map(async (s, i) => {
      if (s.deck && typeof s.deck === "object") {
        try { return await resolveDirectDeck(s.deck); }
        catch (e) { throw new ApiError(400, `Seat ${i}: could not load Vault deck: ${e.message}`); }
      }
      const url = str(s, "deck_url");
      if (isRandom(url)) return null;
      try { return await resolveDeck(await loadDeck(url)); }
      catch (e) { throw new ApiError(400, `Seat ${i}: could not load deck: ${e.message}`); }
    }));
    const fixed = results.filter(Boolean);
    const randomCommander = format === "commander" || (format === "auto" && fixed.length > 0 && fixed.every((r) => r.hasCommander));
    for (let i = 0; i < results.length; i++) {
      if (results[i]) continue;
      const url = str(b.seats[i], "deck_url").trim().toLowerCase();
      const cmd = url.endsWith(":commander") || (!url.endsWith(":constructed") && randomCommander);
      try { results[i] = await resolveDeck(await loadDeck("random", { commander: cmd })); }
      catch (e) { throw new ApiError(400, `Seat ${i}: could not generate a random deck: ${e.message}`); }
    }
    const allCommander = results.every((r) => r.hasCommander);
    let type;
    if (format === "commander") { if (!allCommander) throw new ApiError(400, 'format "commander" needs a commander in every deck.'); type = "commander"; }
    else if (format === "constructed") type = "constructed";
    else type = allCommander ? "commander" : "constructed";
    results.forEach((r, i) => { if (r.mainCount === 0 && !r.main.length) throw new ApiError(400, `Seat ${i}: deck has no playable cards.`); });
    if (type === "constructed") for (const r of results) { if (r.commandersData.length) { r.main = r.main.concat(r.commandersData); r.mainCount += r.commandersData.length; r.commandersData = []; } }
    const id = await this.nextId();
    const timeout = int(b, "decision_timeout_s");
    const g = new Session({ id, format: type, timeout: timeout == null ? 0 : Math.max(0, timeout), startingLife: int(b, "starting_life") || null });
    g.autoPassWhenNoActions = bool(b, "auto_pass_when_no_actions", true);
    const cat = int(b, "concede_after_timeouts");
    if (cat != null) g.concedeAfterTimeouts = Math.max(0, cat);
    const delay = int(b, "ai_delay_ms") ?? int(b, "forge_ai_delay_ms");
    if (delay != null) g.setAiDelay(delay);
    const agentsChoose = bool(b, "agents_choose_names", true);
    b.seats.forEach((so, i) => {
      const kind = kindOf(str(so, "controller"));
      let name = str(so, "name");
      const given = !!(name && name.trim());
      if (!given) name = kind === KIND.BOT ? (b.seats.filter((x) => kindOf(str(x, "controller")) === KIND.BOT).length > 1 ? `Built-in AI ${i + 1}` : "Built-in AI") : kind === KIND.HUMAN ? `Human ${i + 1}` : `Agent ${i + 1}`;
      const seat = g.addSeat(kind, results[i], name.trim());
      seat.nameFixed = given || kind === KIND.BOT || (kind === KIND.AGENT && !agentsChoose);
    });
    this.attach(g);
    g.record.writeSummary();
    await g.live.created();
    if (g.seats.every((s) => s.joined)) g.start();
    const m = g.lobbyJson(true, this.bridgeBase(), (s) => this.inviteUrl(g, s));
    m.host_key = g.hostKey;
    m.viewer_url = this.viewerUrl(g);
    return m;
  }

  inviteUrl(g, s) { return `${this.env.siteUrl?.() || ""}/#game=${g.id}&p=${s.index}&invite=${s.token}${this.peerPart()}`; }

  /** A new game like this one: the same format, settings, decks and seats (with carryTokens, the same tokens). */
  async gameLike(old, carryTokens) {
    const g = new Session({ id: await this.nextId(), format: old.format, timeout: old.decisionTimeoutSeconds, startingLife: old.startingLife });
    g.autoPassWhenNoActions = old.autoPassWhenNoActions;
    g.concedeAfterTimeouts = old.concedeAfterTimeouts;
    g.aiDelayMs = old.aiDelayMs;
    g.parentId = old.id;
    for (const s of old.seats) {
      const n = g.addSeat(s.kind, s.deck, s.name, carryTokens ? s.token : null);
      n.nameFixed = s.nameFixed || carryTokens;
      if (carryTokens && s.joined) { n.joined = true; n.lastSeen = Date.now(); }
      n.autoPayMana = s.autoPayMana; n.ownStops = new Set(s.ownStops); n.oppStops = new Set(s.oppStops);
    }
    return g;
  }

  async created(g) {
    this.attach(g);
    g.record.writeSummary();
    await g.live.created();
    if (g.seats.every((s) => s.joined)) g.start();
    const m = g.lobbyJson(true, this.bridgeBase(), (s) => this.inviteUrl(g, s));
    m.host_key = g.hostKey;
    m.viewer_url = this.viewerUrl(g);
    return m;
  }

  async rematch(old) {
    const over = old.isOver();
    const g = await this.gameLike(old, over);
    g.origin = "Rematch of " + old.id;
    // Recycle finished engine synchronously BEFORE created(g) calls Engine.create() -> 0ms recompile on rematch!
    if (over) this.discard(old, true);
    const m = await this.created(g);
    m.closed = over ? old.id : null;
    m.tokens_carried = over;
    return m;
  }

  async branch(old, b) {
    const at = int(b, "at");
    if (at == null) throw new ApiError(400, 'Give "at": the timeline moment (its "i") to branch from.');
    const bp = old.timeline.branchPoint(at);
    const hist = old.engine?.history || old.finalHistory;
    if (!bp || !hist) throw new ApiError(400, "That moment can't be branched from (it is before the first turn). Pick another moment.");
    const g = await this.gameLike(old, false);
    g.seed = old.seed;
    g.branch = { history: hist.slice(0, bp.hist), first: old.firstSeat, round: bp.round };
    g.origin = `Branch of ${old.id} at round ${bp.round} (${bp.active}'s turn, ${String(bp.phase).replace("main1", "first main phase").replace("main2", "second main phase").replace(/_/g, " ")})`;
    const m = await this.created(g);
    m.stack_dropped = false;
    return m;
  }

  join(g, req) {
    const tok = bearer(req);
    const b = req.body || {};
    try {
      if (tok) {
        const s = g.seatByToken(tok);
        if (s && s.joined) return this.joinResponse(g, s, true);
        // an invite link: the seat's token (only the host could hand it out) claims that seat, human seats included
        if (s) return this.joinResponse(g, g.join(str(b, "name"), s.index, true), false);
      }
      return this.joinResponse(g, g.join(str(b, "name"), int(b, "seat"), this.isHost(req, g)), false);
    } catch (e) {
      if (e.code === 409) throw new ApiError(409, e.message);
      throw e;
    }
  }

  joinResponse(g, s, reconnect) {
    return {
      token: s.token, seat: s.index, name: s.name, game_id: g.id, reconnected: reconnect, deck: deckSummary(s.deck), game_status: g.status,
      next: `Send 'Authorization: Bearer ${s.token}' and call GET ${this.bridgeBase()}/api/agent/next?wait=60`,
      settings: settingsJson(s),
    };
  }

  async recordOf(id) {
    const r = await GameRecord.load(id);
    if (!r) throw new ApiError(404, `No record of a game '${id}'.`);
    return r;
  }

  // -------------------------------------------------------------------------------------------- agents

  agentSeat(req) {
    const tok = bearer(req);
    if (!tok) throw new ApiError(401, "Missing token. Send the header 'Authorization: Bearer <token>' (the token comes from POST /api/games/<id>/join).");
    for (const g of this.games.values()) { const s = g.seatByToken(tok); if (s) return s; }
    throw new ApiError(401, "Unknown token.");
  }

  observation(s, compact, forceState, textSeen) {
    const g = s.session;
    const m = {};
    const d = s.current && !s.current.done ? s.current : null;
    const status = g.status === "lobby" ? "not_started" : g.status === "error" ? "error" : g.status === "finished" ? "game_over" : d ? "decision" : "waiting";
    m.status = status; m.game_id = g.id; m.seat = s.index; m.you = s.playerId; m.answers_accepted = s.answered;
    if (g.status === "lobby") {
      const free = g.seats.filter((x) => !x.joined).length;
      m.message = `Waiting for ${free} more player(s) to join. Call GET /api/agent/next?wait=60 again.`;
      return m;
    }
    if (g.status === "error") m.error = g.error;
    if (g.engine && g.stateBuilder) {
      if (status !== "waiting" || forceState) {
        try {
          g.stateBuilder.ctx.withDecks = true;
          const st = g.stateFor(s, compact, textSeen);
          g.stateBuilder.ctx.withDecks = false;
          if (st) { m.state = st; this.reportNewHandCards(s, st); }
        } catch (e) { m.state_error = "State temporarily unavailable: " + e; }
      }
      const recent = {};
      const gv = g.lastPublic;
      if (gv) {
        const point = `turn ${gv.turn} (${phaseName(gv.step)})`;
        if (s.lastSeenPoint && s.lastSeenPoint !== point) recent.progress = `Since your previous observation (${s.lastSeenPoint}) the game moved on to ${point}.`;
        s.lastSeenPoint = point;
      }
      recent.log = g.newLogFor(s);
      const auto = g.drainAuto(s);
      if (auto.length) recent.auto_actions = auto;
      const notes = s.drainNotes();
      if (notes.length) recent.notes = notes;
      const fresh = this.newHand.get(s);
      this.newHand.delete(s);
      if (fresh) recent.new_cards_in_hand = fresh;
      m.recent = recent;
    } else if (d) {
      const notes = s.drainNotes();
      m.recent = { log: [], ...(notes.length ? { notes } : {}) };
    }
    if (status === "decision") {
      const dj = d.toJSON();
      if (textSeen || compact) for (const o of dj.options || []) delete o.effect;
      m.decision = dj;
    }
    if (status === "waiting") {
      m.message = "Another player is deciding (or the engine is resolving). Call GET /api/agent/next?wait=60 again.";
      for (const o of g.seats) if (o !== s && o.current && !o.current.done) m.waiting_on = { seat: o.index, name: o.name, decision_type: o.current.type, seconds: Math.floor((Date.now() - o.current.createdAt) / 1000) };
      if (g.decisionTimeoutSeconds > 0) m.decision_timeout_s = g.decisionTimeoutSeconds;
    }
    if (g.status === "finished") m.result = { winner: g.winner, you_won: g.winner === s.name };
    return m;
  }

  reportNewHandCards(s, st) {
    const me = st.players.find((p) => p.is_you);
    if (!me || !Array.isArray(me.hand)) return;
    const now = new Set(me.hand.map((c) => c.id));
    const fresh = s.lastHand ? me.hand.filter((c) => !s.lastHand.has(c.id)).map((c) => `${c.name} (${c.id})`) : [];
    s.lastHand = now;
    if (fresh.length) this.newHand.set(s, fresh);
  }

  cardInfo(s, rawId) {
    const g = s.session;
    if (!g.engine) throw new ApiError(404, `No card '${rawId}'.`);
    let id = norm(rawId);
    if (/^\d+$/.test(id)) id = "c" + id;
    const st = g.stateFor(s, false);
    for (const p of st?.players || []) {
      for (const z of ["battlefield", "hand", "graveyard", "exile", "command_zone", "known_hand_cards"]) {
        for (const c of p[z] || []) {
          if (c.id !== id) continue;
          if (c.hidden) throw new ApiError(403, `You cannot see card ${rawId}.`);
          const full = z === "exile" || z === "graveyard" ? this.fullCard(g, s, id) || c : c;
          return { ...full, zone: z === "command_zone" ? "command" : z === "known_hand_cards" ? "hand" : z, oracle_text: full.text || "" };
        }
      }
    }
    for (const si of st?.stack || []) if (si.source?.id === id) return { id, name: si.source.name, zone: "stack", text: si.text, oracle_text: si.text };
    throw new ApiError(404, `No card '${rawId}' (it may have left the game, e.g. a token).`);
  }

  fullCard(g, s, id) {
    const mid = g.ids.back(id);
    const v = g.engine.view(s.engineIndex).state.gameView;
    for (const z of v.zones) for (const c of z.cards) if (c.id === mid && c.visibility !== "hidden") return { id, name: c.identity?.name, mana_cost: c.manaCost, type: [...(c.supertypes || []), ...(c.types || [])].join(" ") + ((c.subtypes || []).length ? " — " + c.subtypes.join(" ") : ""), text: c.text };
    return null;
  }

  applySettings(s, b) {
    if (b.stops && typeof b.stops === "object") {
      if (b.stops.own_turn) s.ownStops = stopSet(strList(b.stops, "own_turn"));
      if (b.stops.opponent_turn) s.oppStops = stopSet(strList(b.stops, "opponent_turn"));
    }
    if (b.respond_to_own_stack != null) s.respondToOwnStack = bool(b, "respond_to_own_stack", false);
    if (b.auto_pay_mana != null) s.autoPayMana = bool(b, "auto_pay_mana", true);
    if (b.respond_to_opponent_triggers != null) s.respondToOpponentTriggers = bool(b, "respond_to_opponent_triggers", false);
  }

  // -------------------------------------------------------------------------------------------- spectators

  /** The host (any perspective) or a player with a seat token; returns the player's seat, or null for the host. */
  viewerSeat(req, g) {
    if (this.isHost(req, g)) return null;
    const tok = bearer(req);
    const s = tok ? g.seatByToken(tok) : null;
    if (!s) throw new ApiError(403, "Watching needs the game's host key (?key=...) or a player's seat token.");
    if (g.isOver()) return null; // once the game is over, nothing is hidden any more
    return s;
  }

  spectatorView(g, q, player) {
    const persp = player ? String(player.index) : q.perspective || "all";
    let vs = null;
    if (persp !== "all") {
      vs = g.seats.find((s) => persp === String(s.index) || persp === "seat" + s.index || persp.toLowerCase() === s.playerId);
      if (!vs) throw new ApiError(400, `Unknown perspective '${persp}'. Use all or a seat number.`);
    }
    const m = { lobby: g.lobbyJson(!player, this.bridgeBase(), (s) => this.inviteUrl(g, s)), perspective: vs ? vs.index : "all", viewer: player ? "player" : "host" };
    if (g.engine && g.stateBuilder) {
      try { const st = g.stateFor(vs); if (st) m.state = st; } catch (e) { m.state_error = String(e); }
      let since = parseInt(q.log_since ?? "-1", 10);
      if (Number.isNaN(since)) since = -1;
      const size = g.logSize();
      m.log_entries = g.logEntries(since < 0 ? 0 : since, size, 150);
      m.log_next = size;
      m.timeline_size = g.timeline.size();
    }
    let sinceSeq = parseInt(q.since ?? "0", 10);
    if (Number.isNaN(sinceSeq)) sinceSeq = 0;
    let act = g.activitySince(sinceSeq, 400);
    if (vs) act = act.filter((a) => a.seat === -1 || a.seat === vs.index);
    m.activity = act;
    m.pending_decisions = g.seats.filter((s) => (!vs || s === vs) && s.current && !s.current.done).map((s) => ({ seat: s.index, name: s.name, decision: s.current.toJSON(), waiting_ms: Date.now() - s.current.createdAt }));
    return m;
  }

  isHost(req, g) { return (req.query?.key || req.headers?.["x-host-key"]) === g.hostKey; }
  requireHost(req, g) { if (!this.isHost(req, g)) throw new ApiError(403, "This endpoint needs the game's host key (?key=... or X-Host-Key header)."); }
}

function stopSet(names) {
  const out = new Set();
  for (const x of names || []) {
    const n = String(x).trim().toLowerCase();
    if (!PHASE_NAMES.includes(n)) throw new ApiError(400, `Unknown step '${x}'. Steps: ${PHASE_NAMES.join(", ")}.`);
    out.add(n);
  }
  return out;
}

function settingsJson(s) {
  return { stops: { own_turn: [...s.ownStops], opponent_turn: [...s.oppStops] }, respond_to_own_stack: s.respondToOwnStack, respond_to_opponent_triggers: s.respondToOpponentTriggers, auto_pay_mana: s.autoPayMana };
}

function waitMs(q) {
  let w = parseInt(q.wait ?? "30", 10);
  if (Number.isNaN(w)) w = 30;
  return Math.max(0, Math.min(w, 120)) * 1000;
}

function bearer(req) {
  const h = req.headers?.authorization;
  if (h && /^bearer /i.test(h)) return h.slice(7).trim();
  if (h && h.trim().startsWith("seat-")) return h.trim();
  if (req.headers?.["x-agent-token"]) return String(req.headers["x-agent-token"]).trim();
  return req.query?.token || null;
}

/** Hides from a timeline snapshot (recorded all-seeing) what this player could not have seen. */
function maskSnapshot(snap, seat) {
  const me = seat.playerId;
  const st = snap.state;
  if (st) {
    st.you = me;
    for (const pm of st.players || []) {
      if (pm.id === me) { pm.is_you = true; continue; }
      delete pm.hand; delete pm.library_top;
      for (const z of ["battlefield", "exile"]) for (const c of pm[z] || []) if (c.face_down) delete c.real_name;
    }
  }
  if (Array.isArray(snap.activity)) snap.activity = snap.activity.filter((a) => a.seat === -1 || a.seat === seat.index);
}

export { STEP_OF };

// The ironsmith rules engine (Rust compiled to WebAssembly), behind a small interface: register card data, start a
// match, read each player's view and pending prompt, answer prompts. Ironsmith speaks the "Manabrew" prompt protocol:
// every question the rules ask a player is a typed prompt (chooseAction, chooseAttackers, payManaCost…) answered with
// a typed output. The session layer (session.js) turns those prompts into the decisions agents and humans see.

let modPromise = null;
let source = null;

/**
 * Where the engine comes from: {module: <ES module URL or path>, wasm: <URL | bytes>}. In the browser the defaults
 * point at web/vendor/ironsmith/; Node tests pass a path and the bytes.
 */
export function setEngineSource(s) { source = s; modPromise = null; }

export async function loadIronsmith() {
  if (!modPromise) {
    modPromise = (async () => {
      const s = source || {
        module: new URL("../vendor/ironsmith/ironsmith.js", import.meta.url).href,
        wasm: new URL("../vendor/ironsmith/engine_bg.wasm", import.meta.url).href,
      };
      const mod = await import(/* @vite-ignore */ s.module);
      let engineInput = s.wasm;
      if (typeof s.wasm === "string") {
        // Explicit same-origin fetch guarantees HTTP Basic Auth credentials & works regardless of proxy MIME headers
        const res = await fetch(s.wasm, { credentials: "same-origin" });
        if (!res.ok) {
          throw new Error(`Failed to load Ironsmith WebAssembly engine (HTTP ${res.status}). Run "npm run arena:setup" on the server.`);
        }
        engineInput = await res.arrayBuffer();
      }
      await mod.default({ engine: engineInput, verifier: false });
      return mod;
    })().catch((err) => {
      modPromise = null;
      throw err;
    });
  }
  return modPromise;
}

/** Manabrew ids ("card-33", "player-1", "stack-33-0") ↔ the wire ids agents use ("c33", "p1", "s4"). */
export class IdMap {
  constructor() { this.stackIds = new Map(); this.stackBack = new Map(); this.nextStack = 1; }
  card(mid) {
    if (mid == null) return null;
    let m = /^card-(\d+)$/.exec(mid);
    if (m) return "c" + m[1];
    m = /^card-object-(\d+)$/.exec(mid);
    if (m) return "co" + m[1];
    return null;
  }
  player(mid) { const m = /^player-(\d+)$/.exec(mid || ""); return m ? "p" + m[1] : null; }
  stack(mid) {
    if (mid == null) return null;
    let s = this.stackIds.get(mid);
    if (!s) { s = "s" + this.nextStack++; this.stackIds.set(mid, s); this.stackBack.set(s, mid); }
    return s;
  }
  /** Any manabrew id to its wire id. */
  any(mid) {
    if (mid == null) return null;
    if (mid.startsWith("card-")) return this.card(mid);
    if (mid.startsWith("player-")) return this.player(mid);
    if (mid.startsWith("stack-")) return this.stack(mid);
    return mid;
  }
  /** A wire id back to the manabrew id. */
  back(wire) {
    if (wire == null) return null;
    const w = String(wire).trim().toLowerCase();
    let m = /^c(\d+)$/.exec(w);
    if (m) return "card-" + m[1];
    m = /^co(\d+)$/.exec(w);
    if (m) return "card-object-" + m[1];
    m = /^p(\d+)$/.exec(w);
    if (m) return "player-" + m[1];
    if (this.stackBack.has(w)) return this.stackBack.get(w);
    return null;
  }
}

/** A Scryfall card object as the engine's deck card ("Manabrew" deck card with Scryfall-shaped faces). */
export function deckCard(sc) {
  const c = {
    identity: { name: sc.name, setCode: sc.set || "", cardNumber: sc.collector_number || "" },
    name: sc.name,
    mana_cost: sc.mana_cost ?? (sc.card_faces ? sc.card_faces.map((f) => f.mana_cost || "").filter(Boolean).join(" // ") : ""),
    type_line: sc.type_line || (sc.card_faces ? sc.card_faces[0].type_line : ""),
    oracle_text: sc.oracle_text ?? (sc.card_faces ? sc.card_faces[0].oracle_text : "") ?? "",
    layout: sc.layout,
  };
  for (const k of ["power", "toughness", "loyalty", "defense"]) if (sc[k] != null) c[k] = sc[k];
  if (sc.keywords) c.keywords = sc.keywords;
  if (sc.card_faces && sc.card_faces.length >= 2) {
    c.card_faces = sc.card_faces.map((f) => {
      const o = { name: f.name, mana_cost: f.mana_cost || "", type_line: f.type_line || "", oracle_text: f.oracle_text || "" };
      for (const k of ["power", "toughness", "loyalty", "defense"]) if (f[k] != null) o[k] = f[k];
      return o;
    });
  }
  return c;
}

/** The engine's error text for a deck the format won't take (we can still play it, without the format's checks). */
export function isDeckLegalityError(msg) {
  return /must have at least|may contain no more than|may have no more than|outside the commander's color identity|must have exactly|is illegal unless|cannot be included in a deck|basic land type outside|commander/i.test(String(msg || ""))
    && !/unknown card|not registered|failed to load/i.test(String(msg || ""));
}

/** A seeded random number generator (mulberry32), for the shuffles the engine doesn't do itself. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * One running game in the engine.
 *
 * start() takes {names, life, seed, commander, decks: [{main: [deckCard], commanders: [deckCard]}]}. When the format
 * refuses a deck (fewer than 60 cards, a fifth copy, a card outside a commander's colours…), the match is started
 * from a laid-out board instead ("puzzle" setup), after a pregame run here: shuffle, opening hands and mulligans are
 * asked through prompts of the same shape the engine uses (see pregame below). That way any deck can be played, as
 * it could before.
 */
// Pool of warm WasmGame instances that retain their compiled card registry across matches (0 ms re-registration!)
const warmPool = [];
const MAX_WARM_POOL = 2;

export class Engine {
  constructor(mod, existingGame = null, registeredNames = null) {
    this.mod = mod;
    this.g = existingGame || new mod.WasmGame();
    this.fromWarmPool = Boolean(existingGame);
    this.registeredNames = registeredNames || new Set();
    this.ids = new IdMap();
    this.players = 0;
    this.pregame = null;
    this.mode = null;
    /** Every answer given, in order ({p, promptId, output}), so the game can be replayed exactly (branching). */
    this.history = [];
    this.views = new Map();
    this.viewMs = 0; this.viewCalls = 0; this.respondMs = 0;
  }

  static async create() {
    const mod = await loadIronsmith();
    if (warmPool.length > 0) {
      const reused = warmPool.pop();
      return new Engine(mod, reused.g, reused.registeredNames);
    }
    return new Engine(mod);
  }

  /** Return this WasmGame to the warm pool so future matches skip recompiling already-known cards. */
  recycle() {
    if (!this.g) return;
    if (warmPool.length < MAX_WARM_POOL && this.registeredNames.size > 0) {
      try {
        this.g.resetEmpty(["P1", "P2"], 40, 1);
        warmPool.push({ g: this.g, registeredNames: this.registeredNames });
        this.g = null;
        return;
      } catch {
        // fall back to freeing if resetEmpty fails
      }
    }
    this.free();
  }

  register(decks) {
    const seen = new Set(), fresh = [];
    for (const d of decks) {
      for (const c of [...d.commanders, ...d.main]) {
        if (!seen.has(c.name) && !this.registeredNames.has(c.name)) {
          seen.add(c.name);
          fresh.push(c);
        }
      }
    }
    if (fresh.length === 0) return { loaded: 0, failed: [] };
    const res = this.g.registerManabrewDeckSources([{ name: "cards", cards: fresh }]);
    const failedSet = new Set((res?.failed || []).map((f) => f?.name));
    for (const c of fresh) {
      if (!failedSet.has(c.name) && !(c.card_faces && c.card_faces.length >= 2)) {
        this.registeredNames.add(c.name);
      }
    }
    return res || { loaded: fresh.length, failed: [] };
  }

  /** register(), a few unique uncompiled cards at a time, awaiting pause() between them. */
  async registerInChunks(decks, pause, size = 10, onProgress = null) {
    const seen = new Set(), cards = [];
    for (const d of decks) {
      for (const c of [...d.commanders, ...d.main]) {
        if (!seen.has(c.name) && !this.registeredNames.has(c.name)) {
          seen.add(c.name);
          cards.push(c);
        }
      }
    }
    const failed = [];
    if (cards.length === 0) {
      if (onProgress) onProgress(1, 1);
      return { loaded: 0, failed: [] };
    }
    if (onProgress) onProgress(0, cards.length);
    for (let k = 0; k < cards.length; k += size) {
      const batch = cards.slice(k, k + size);
      const r = this.g.registerManabrewDeckSources([{ name: "cards", cards: batch }]);
      const batchFailed = new Set((r?.failed || []).map((f) => f?.name));
      if (r?.failed?.length) failed.push(...r.failed);
      for (const c of batch) {
        if (!batchFailed.has(c.name) && !(c.card_faces && c.card_faces.length >= 2)) {
          this.registeredNames.add(c.name);
        }
      }
      if (onProgress) onProgress(Math.min(cards.length, k + size), cards.length);
      await pause();
    }
    return { loaded: cards.length - failed.length, failed };
  }

  start(cfg) {
    this.changed();
    this.history = [];
    this.pregame = null;
    this.cfg = cfg;
    this.players = cfg.names.length;
    const decks = cfg.decks.map((d, i) => ({ name: d.name || "deck " + i, cards: d.main, commanders: d.commanders?.length ? d.commanders : undefined }));
    const conf = {
      playerNames: cfg.names, startingLife: cfg.life, seed: cfg.seed, gameId: cfg.gameId || "g",
      // every seat is offered only what the engine proved payable: "only affordable, legal actions are listed"
      // (AGENT_API.md), for agents, people and the built-in AI alike, as the old server did
      humanPlayers: cfg.names.map(() => false), decks,
      format: cfg.commander ? "commander" : "normal",
      commanderNames: cfg.decks.map((d) => (d.commanders?.length ? d.commanders[0].name : null)),
    };
    try {
      this.g.startManabrewMatch(conf);
      this.mode = "match";
      return { mode: "match" };
    } catch (e) {
      let msg = String(e?.message || e);
      // If a recycled warm-pool WasmGame hits a stale split/prepare face lookup, retry cleanly on a fresh instance
      if (this.fromWarmPool && /unknown card name/i.test(msg)) {
        try { this.g.free(); } catch { /* ignore */ }
        this.g = new this.mod.WasmGame();
        this.fromWarmPool = false;
        this.registeredNames.clear();
        try {
          this.g.startManabrewMatch(conf);
          this.mode = "match";
          return { mode: "match" };
        } catch (e2) {
          msg = String(e2?.message || e2);
        }
      }
      if (!isDeckLegalityError(msg)) throw new Error(msg);
      this.startPuzzle(cfg);
      this.mode = "puzzle";
      return { mode: "puzzle", reason: msg };
    }
  }

  /** The board-layout start for decks the format refuses: libraries shuffled here, then the pregame prompts. */
  startPuzzle(cfg) {
    const rand = rng(cfg.seed ^ 0x5eed);
    this.g.resetEmpty(cfg.names, cfg.life, cfg.seed);
    const n = cfg.names.length;
    const deck = cfg.decks.map((d) => d.main.map((c) => c.name));
    const libs = deck.map((l) => shuffle(l, rand));
    this.pregame = {
      rand, deck, libs, first: 0, promptId: 900000, // the session already put the first player at index 0
      mull: Array(n).fill(0), kept: Array(n).fill(false), putBack: Array(n).fill(0),
      hands: libs.map((l) => l.slice(0, 7)), rest: libs.map((l) => l.slice(7)),
    };
  }

  /** The pregame prompt for the puzzle start (London mulligan), in the engine's own prompt shapes. */
  pregamePrompt() {
    const pg = this.pregame;
    if (!pg) return null;
    const n = this.players;
    const ask = (p, input) => ({ p, prompt: { promptId: pg.promptId + 1, decidingPlayerId: "player-" + p, input } });
    const handIds = (p) => pg.hands[p].map((_, j) => `pregame-${p}-${j}`);
    for (let k = 0; k < n; k++) {
      const p = (pg.first + k) % n;
      if (!pg.kept[p]) return ask(p, { type: "mulligan", handCardIds: handIds(p), mulliganCount: pg.mull[p] });
    }
    for (let k = 0; k < n; k++) {
      const p = (pg.first + k) % n;
      if (pg.putBack[p] > 0) return ask(p, { type: "mulliganPutBack", handCardIds: handIds(p), count: pg.putBack[p], cards: pg.hands[p].map((nm, j) => ({ id: `pregame-${p}-${j}`, identity: { name: nm } })) });
    }
    return null;
  }

  pregameRespond(p, output) {
    const pg = this.pregame;
    pg.promptId++;
    const o = output.output || {};
    if (output.type === "mulligan") {
      if (o.keep || pg.mull[p] >= 6) { pg.kept[p] = true; pg.putBack[p] = Math.min(pg.mull[p], pg.hands[p].length); }
      else {
        pg.mull[p]++;
        const lib = shuffle(pg.deck[p], pg.rand);
        pg.hands[p] = lib.slice(0, 7); pg.rest[p] = lib.slice(7);
      }
    } else if (output.type === "mulliganPutBack") {
      const idx = new Set((o.cardIds || []).map((id) => parseInt(String(id).split("-").pop(), 10)));
      const back = pg.hands[p].filter((_, j) => idx.has(j));
      pg.hands[p] = pg.hands[p].filter((_, j) => !idx.has(j));
      pg.rest[p] = pg.rest[p].concat(back);
      pg.putBack[p] = 0;
    }
    if (pg.kept.every(Boolean) && pg.putBack.every((x) => x === 0)) this.finishPregame();
    return {};
  }

  /** Lays out libraries, hands and commanders and starts the first turn. */
  finishPregame() {
    const pg = this.pregame, cfg = this.cfg;
    const batch = [];
    cfg.decks.forEach((d, i) => {
      // staged top first? the engine puts staged library cards in the order given (first = top)
      for (const nm of pg.rest[i]) batch.push({ cardName: nm, playerIndex: i, zoneName: "library", skipTriggers: true });
      for (const nm of pg.hands[i]) batch.push({ cardName: nm, playerIndex: i, zoneName: "hand", skipTriggers: true });
      for (const c of d.commanders || []) batch.push({ cardName: c.name, playerIndex: i, zoneName: "command", skipTriggers: true });
    });
    this.g.stagePuzzleCardsToZones(batch);
    const order = [];
    for (let k = 0; k < this.players; k++) order.push((pg.first + k) % this.players);
    try { this.g.setPuzzleTurnOrder(order); } catch { /* seat 0 starts */ }
    this.g.finishPuzzleSetup();
    this.g.manabrewAttach(cfg.gameId || "g", new Uint8Array([]), false); // (no seat gets unproven offers)
    this.pregame = null;
  }

  /**
   * One player's view ({state: {gameView}, prompt?}); viewer null = public information only. Views are kept until the
   * game changes (an answer, a concession): building one can take a while on a big board.
   */
  view(p) {
    if (this.pregame) return this.pregameView(p);
    const k = p == null ? "pub" : p;
    let v = this.views.get(k);
    if (!v) {
      const t = Date.now();
      v = p == null ? this.g.manabrewView() : this.g.manabrewView(p);
      this.viewMs += Date.now() - t; this.viewCalls++;
      this.views.set(k, v);
    }
    return v;
  }

  changed() { this.views.clear(); }

  pregameView(p) {
    const gv = { turn: 0, step: "untap", players: this.cfg.names.map((n, i) => ({ id: "player-" + i, name: n, status: "playing", life: this.cfg.life, counters: {}, manaPool: {}, commanderDamage: {} })), zones: [], stack: [], combatAssignments: [], activePlayerId: "player-" + this.pregame.first, priorityPlayerId: "", gameOver: false };
    for (let i = 0; i < this.players; i++) {
      const hand = this.pregame.hands[i];
      gv.zones.push({ zone: "hand", ownerId: "player-" + i, count: hand.length, cards: hand.map((nm, j) => (p === i ? { visibility: "visible", id: `pregame-${i}-${j}`, identity: { name: nm }, types: [], subtypes: [], supertypes: [], text: "", counters: {}, keywords: [] } : { visibility: "hidden", id: `pregame-${i}-${j}` })) });
      gv.zones.push({ zone: "library", ownerId: "player-" + i, count: this.pregame.rest[i].length, cards: [] });
    }
    const pp = this.pregamePrompt();
    return { state: { gameView: gv }, prompt: pp && pp.p === p ? pp.prompt : undefined };
  }

  /** Who has to decide now, and the prompt: {p, prompt, view} or null. */
  pending() {
    if (this.pregame) {
      const pp = this.pregamePrompt();
      return pp ? { p: pp.p, prompt: pp.prompt, view: this.pregameView(pp.p) } : null;
    }
    const pub = this.view(null);
    const gv = pub.state.gameView;
    if (gv.gameOver) return null;
    // the priority holder first (it is nearly always the one deciding), then everyone else
    const order = [];
    const pr = /^player-(\d+)$/.exec(gv.priorityPlayerId || "");
    if (pr) order.push(+pr[1]);
    for (let i = 0; i < this.players; i++) if (!order.includes(i)) order.push(i);
    for (const p of order) {
      const v = this.view(p);
      if (v.prompt) return { p, prompt: v.prompt, view: v };
    }
    return null;
  }

  /** Answers a prompt. Returns {error} when the engine refused the answer. */
  respond(p, promptId, output) {
    this.changed();
    if (this.pregame) { this.record({ p, promptId, output }); return this.pregameRespond(p, output); }
    const t = Date.now();
    const r = this.g.manabrewRespond(p, promptId, output);
    this.respondMs += Date.now() - t;
    if (r && r.error) return { error: r.error.message || r.error.code || "refused" };
    this.record({ p, promptId, output });
    return {};
  }

  /** Keeps an answer in the history (and tells onAnswer, which saves it for a reload). */
  record(h) { this.history.push(h); this.onAnswer?.(h); }

  /** Plays the given answers again (a branch: the engine is deterministic, so the game ends up exactly where it was). */
  replay(history) {
    let errors = 0;
    for (const h of history) {
      if (h.directive === "concede") { this.concede(h.p); continue; }
      this.pending(); // the engine opens a prompt when it is looked at
      if (this.respond(h.p, h.promptId, h.output).error) errors++;
    }
    return errors;
  }

  concede(p) {
    this.changed();
    if (this.pregame) {
      // a concession before the first turn: lay the board out first, so the engine knows the player
      this.pregame.kept.fill(true); this.pregame.putBack.fill(0);
      this.finishPregame();
    }
    try { this.g.manabrewApplyDirective(p, { type: "concede" }); } catch { try { this.g.forfeitPlayer(p); } catch { /* already out */ } }
    this.record({ p, directive: "concede" });
  }

  uiState() { try { return this.g.uiState(); } catch { return null; } }

  free() { try { this.g.free(); } catch { /* freed already */ } }
}

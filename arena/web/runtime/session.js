// One game: its seats, the engine once started, the decision loop, and the activity feed shown to spectators.
//
// The loop asks the engine who has to decide, turns the engine's prompt into a decision (convert.js), gets the
// answer from that seat — an outside agent (over the API), a human in a browser, or the built-in AI — and gives it
// to the engine. After every step the public log, the rounds, the numbers for the closing table and the replay
// timeline are brought up to date.

import { Engine, IdMap, deckCard, rng } from "./engine.js";
import { Decision, truncate, bool, str } from "./decision.js";
import { HANDLERS, viewIndex, boardSig } from "./convert.js";
import { StateBuilder, phaseName } from "./state.js";
import { Chronicle } from "./chronicle.js";
import { Timeline } from "./timeline.js";
import { GameRecord } from "./record.js";
import { botAnswer } from "./bot.js";
import { imageOf, tokenImage } from "./cards.js";
import { deckSummary } from "./decks.js";
import { LiveStore } from "./persist.js";

const rand = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; };
const b64 = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const tick = () => new Promise((r) => (typeof setImmediate === "function" ? setImmediate(r) : setTimeout(r, 0)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_AI_DELAY_MS = 30, MAX_AI_DELAY_MS = 30000;
export const KIND = { AGENT: "agent", HUMAN: "human", BOT: "builtin_ai" };
export const kindOf = (s) => {
  const c = String(s || "agent").toLowerCase();
  return c.startsWith("forge") || c === "ai" || c.startsWith("builtin") || c === "bot" ? KIND.BOT : c.startsWith("human") ? KIND.HUMAN : KIND.AGENT;
};

export class Seat {
  constructor(session, index, kind, deck, name, token) {
    this.session = session; this.index = index; this.kind = kind; this.deck = deck; this.name = name;
    this.token = token || "seat-" + b64(rand(18));
    this.nameFixed = false; this.joined = kind === KIND.BOT; this.lastSeen = 0;
    this.engineIndex = index;
    this.ownStops = new Set(["main1", "main2"]);
    this.oppStops = new Set(kind === KIND.BOT ? ["declare_blockers", "end_step"] : ["declare_attackers", "declare_blockers", "end_step"]);
    this.respondToOwnStack = false; this.autoPayMana = true; this.respondToOpponentTriggers = false;
    this.passUntilTurn = -1; this.passUntilMyTurn = false; this.passUntilTurnStarted = -1;
    this.concedeRequested = false; this.conceded = false;
    this.lastHand = null; this.textSent = new Set(); this.lastSeenPoint = null; this.answered = 0;
    this.consecutiveTimeouts = 0; this.decisionCount = 0;
    this.current = null; this.resolveCurrent = null;
    this.notes = []; this.logCursor = 0; this.pendingErrors = []; this.lastTry = null; this.waiters = [];
  }

  get playerId() { return this.session.engine || this.session.finalAllState ? "p" + this.engineIndex : null; }

  note(s) {
    if (!s) return;
    this.notes.push(s);
    if (this.notes.length > 200) this.notes.shift();
    this.wake();
  }
  drainNotes() { const o = this.notes; this.notes = []; return o; }

  wake() { const w = this.waiters; this.waiters = []; for (const f of w) f(); }

  /** Publishes the decision and waits for the answer (or a timeout, a concession, the end of the game). */
  ask(d) {
    const s = this.session;
    this.current = d; this.decisionCount++;
    s.onDecisionOpened(this, d);
    this.wake();
    return new Promise((resolve) => {
      let timer = null;
      const finish = (a) => {
        if (d.done) return;
        d.done = true;
        clearTimeout(timer);
        if (this.current === d) { this.current = null; this.resolveCurrent = null; }
        s.onDecisionClosed(this, d, a);
        this.wake();
        resolve(a);
      };
      this.resolveCurrent = finish;
      if (s.isOver() || s.ended) return finish(d.defaultAnswer);
      if (this.concedeRequested) return finish({ concede: true });
      const t = s.decisionTimeoutSeconds;
      if (t > 0) {
        timer = setTimeout(() => {
          this.consecutiveTimeouts++;
          const limit = s.concedeAfterTimeouts;
          if (this.kind !== KIND.HUMAN && limit > 0 && this.consecutiveTimeouts >= limit) {
            s.event(`${this.name} did not answer ${this.consecutiveTimeouts} decisions in a row and is conceded automatically.`);
            d.answerSummary = `(timed out ${this.consecutiveTimeouts}x in a row: conceded)`;
            this.concedeRequested = true;
            return finish({ concede: true });
          }
          this.note(`Decision ${d.id} timed out after ${t}s; the default answer was used.`);
          d.answerSummary = "(timed out, default used)";
          finish(d.defaultAnswer);
        }, t * 1000);
      }
    });
  }

  /** An answer from the API. Returns null if accepted, else the error. */
  submit(answer) {
    const d = this.current;
    if (!d || d.done) return "There is no open decision for you right now. Call GET /api/agent/next to wait for one.";
    const did = str(answer, "decision_id") ?? str(answer, "id");
    if (did != null && did.toLowerCase() !== d.id) return `decision_id '${did}' is not the open decision; the open decision is '${d.id}'. Answer that one (fetch it with GET /api/agent/next).`;
    if (bool(answer, "concede", false)) { this.concedeRequested = true; this.resolveCurrent?.(answer); return null; }
    let err;
    try { err = d.validator(answer); } catch (e) { err = "Could not read your answer: " + e.message; }
    if (err) return err;
    const why = str(answer, "reasoning");
    if (why && why.trim()) d.reasoning = why.length > 400 ? why.slice(0, 399) + "…" : why.trim();
    this.consecutiveTimeouts = 0;
    this.answered++;
    this.resolveCurrent?.(answer);
    return null;
  }

  /** Waits until there is an open decision for this seat, the game is over, or the time runs out. */
  awaitDecision(ms) {
    const ready = () => (this.current && !this.current.done) || this.session.isOver();
    if (ready() || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(t); resolve(); };
      const t = setTimeout(finish, ms);
      const check = () => { if (done) return; if (ready()) finish(); else this.waiters.push(check); };
      this.waiters.push(check);
    });
  }

  requestConcede() {
    this.concedeRequested = true;
    if (this.current && !this.current.done) this.resolveCurrent?.({ concede: true });
    this.session.wakeLoop();
  }
}

export class Session {
  constructor({ id, format, timeout = 0, startingLife = null }) {
    this.id = id;
    this.hostKey = "host-" + b64(rand(12));
    this.format = format; // "commander" | "constructed"
    this.createdAt = Date.now();
    this.decisionTimeoutSeconds = timeout;
    this.autoPassWhenNoActions = true;
    this.concedeAfterTimeouts = 3;
    this.startingLife = startingLife;
    this.aiDelayMs = DEFAULT_AI_DELAY_MS;
    this.status = "lobby";
    this.error = null; this.winner = null; this.startedAt = 0; this.finishedAt = 0; this.ended = false;
    this.seats = [];
    this.activity = []; this.activitySeq = 0;
    this.pendingAuto = new Map(); this.pendingAutoPass = new Map();
    this.engine = null; this.ids = new IdMap(); this.chronicle = null;
    this.timeline = new Timeline(this);
    this.record = new GameRecord(this);
    this.origin = null; this.parentId = null; this.branch = null;
    this.seed = (rand(4).reduce((a, b) => a * 256 + b, 0) >>> 0) || 1;
    this.loopWake = null;
    this.images = new Map();
    this.seatPrintings = new Map();
    this.seatPrintingCursors = new Map();
    this.instanceImages = new Map();
    this.lastTimelineSig = null;
    this.live = new LiveStore(this);
  }

  /** A game saved before the page was reloaded (see persist.js), set up again; a running one is resumed. */
  static fromSaved({ meta, decks, history, activity }) {
    const g = new Session({ id: meta.id, format: meta.format, timeout: meta.timeout, startingLife: meta.startingLife });
    Object.assign(g, {
      hostKey: meta.hostKey, createdAt: meta.createdAt, startedAt: meta.startedAt, autoPassWhenNoActions: meta.autoPass,
      concedeAfterTimeouts: meta.concedeAfter, aiDelayMs: meta.aiDelay, seed: meta.seed, origin: meta.origin, parentId: meta.parentId,
    });
    g.live.histChunks = meta.histChunks || 0; g.live.actChunks = meta.actChunks || 0;
    meta.seats.forEach((m, i) => {
      const s = g.addSeat(m.kind, decks[i], m.name, m.token);
      Object.assign(s, { nameFixed: m.nameFixed, joined: m.joined, conceded: !!m.conceded, concedeRequested: !!m.conceded, autoPayMana: m.autoPayMana, respondToOwnStack: m.respondToOwnStack, respondToOpponentTriggers: m.respondToOpponentTriggers });
      s.ownStops = new Set(m.ownStops); s.oppStops = new Set(m.oppStops);
    });
    g.activity = activity.slice(-5000);
    g.activitySeq = Math.max(meta.activitySeq || 0, ...activity.map((a) => a.seq || 0), 0);
    if (meta.status === "running" && meta.firstSeat != null) g.resume = { history, first: meta.firstSeat, round: meta.branchRound || 0 };
    return g;
  }

  addSeat(kind, deck, name, token) {
    const s = new Seat(this, this.seats.length, kind, deck, name, token);
    this.seats.push(s);
    return s;
  }

  setAiDelay(ms) { this.aiDelayMs = Math.max(0, Math.min(ms | 0, MAX_AI_DELAY_MS)); }
  isOver() { return this.status === "finished" || this.status === "error"; }
  seatByToken(t) { return this.seats.find((s) => s.token === t) || null; }
  wakeLoop() { const w = this.loopWake; this.loopWake = null; w?.(); }

  /** Ends a running game now, as a draw (players waiting on a decision are released). */
  end() {
    if (this.isOver()) return;
    this.ended = true;
    this.recordActivity(-1, "info", "The host ended the game.");
    if (!this.engine || this.status === "lobby") { this.status = "finished"; this.finishedAt = Date.now(); this.winner = "draw"; this.record.finish(); this.live.drop(); }
    for (const s of this.seats) { if (s.current && !s.current.done) s.resolveCurrent?.(s.current.defaultAnswer); s.wake(); }
    this.wakeLoop();
  }

  join(name, seatIndex, host) {
    if (this.status !== "lobby") throw Object.assign(new Error("The game has already started; no seats are free."), { code: 409 });
    let chosen = null;
    if (seatIndex != null) {
      if (seatIndex < 0 || seatIndex >= this.seats.length) throw Object.assign(new Error(`No seat ${seatIndex}; seats are 0..${this.seats.length - 1}.`), { code: 409 });
      chosen = this.seats[seatIndex];
      if (chosen.kind === KIND.BOT) throw Object.assign(new Error(`Seat ${seatIndex} is played by the built-in AI.`), { code: 409 });
      if (chosen.kind === KIND.HUMAN && !host) throw Object.assign(new Error(`Seat ${seatIndex} is reserved for a human player in the browser. Join without a "seat" to get a free agent seat.`), { code: 409 });
      if (chosen.joined) throw Object.assign(new Error(`Seat ${seatIndex} is already taken by ${chosen.name}.`), { code: 409 });
    } else {
      chosen = this.seats.find((s) => s.kind === KIND.AGENT && !s.joined);
      if (!chosen) throw Object.assign(new Error("All agent seats are taken."), { code: 409 });
    }
    chosen.joined = true;
    if (!chosen.nameFixed && name && name.trim()) chosen.name = name.trim().slice(0, 40);
    chosen.lastSeen = Date.now();
    this.recordActivity(chosen.index, "join", `${chosen.name} reserved seat ${chosen.index} (${chosen.deck.name})`);
    if (this.seats.every((s) => s.joined)) this.start();
    this.live.saveMeta();
    return chosen;
  }

  uniqueName(s) {
    const base = s.name && s.name.trim() ? s.name : "Player " + (s.index + 1);
    for (const o of this.seats) if (o !== s && o.index < s.index && base.toLowerCase() === String(o.name).toLowerCase()) return base + " #" + (s.index + 1);
    return base;
  }

  start() {
    if (this.status !== "lobby") return;
    if (this.seats.some((s) => !s.joined)) throw new Error("Not every seat has a player yet.");
    this.status = "running";
    this.startedAt = Date.now();
    this.run().catch((e) => {
      console.error("game " + this.id + " crashed", e);
      this.error = String(e?.message || e);
      this.compileProgress = { phase: "error", done: 0, total: 0, message: this.error };
      this.status = "error";
      this.finishedAt = Date.now();
      this.recordActivity(-1, "info", "The game stopped with an error: " + this.error);
      this.record.finish();
      for (const s of this.seats) s.wake();
    });
  }

  // ---------------------------------------------------------------------------------------------- the game

  ctxFor() {
    const self = this;
    return {
      ids: this.ids,
      autoPassWhenNoActions: this.autoPassWhenNoActions,
      isTrigger: (s) => self.chronicle.isTrigger(s),
      autoPass: (seat, why) => self.autoPass(seat, why),
      noteActivation: (seat, action) => { self.chronicle.expectActivation("player-" + seat.engineIndex, action.cardId); self.activating = action.cardId; },
      expectAutoPay: (seat, inp, vi) => { self.autoPayFor = { seat, untapped: [...vi.cards.values()].filter((c) => c.zone === "battlefield" && c.controllerId === "player-" + seat.engineIndex && !c.tapped).map((c) => c.id), what: `${inp.cardName} (${self.ids.card(inp.cardId)})` }; },
      note: (seat, text) => seat.note(text),
      noteMulligan: (seat, keep, n, count) => self.chronicle.add("mulligan", keep ? `${self.engineName(seat)} has kept a hand of ${n - (count || 0)} cards` : `${self.engineName(seat)} has mulliganed${count ? " again" : ""}`),
    };
  }

  engineName(seat) { return this.engineNames?.[seat.engineIndex] || seat.name; }
  seatOfEngine(p) { return this.seats.find((s) => s.engineIndex === p); }

  /** The pregame coin toss and play/draw choice, then the engine. */
  async run() {
    const n = this.seats.length;
    let first;
    if (this.resume) first = this.resume.first;
    else if (this.branch) first = this.branch.first;
    else {
      this.compileProgress = { phase: "coin_toss", done: 0, total: 0, message: "Flipping coin for play/draw..." };
      const winner = this.seats[Math.floor((this.seed % 1000) / 1000 * n)];
      this.recordActivity(-1, "info", `${winner.name} won the coin toss.`);
      first = await this.askPlayOrDraw(winner);
      if (this.ended) return this.finish();
    }
    this.firstSeat = first;
    this.live.saveMeta();
    for (const s of this.seats) s.engineIndex = (s.index - first + n) % n;
    const order = [...this.seats].sort((a, b) => a.engineIndex - b.engineIndex);
    this.engineNames = order.map((s) => this.uniqueName(s));
    this.compileProgress = { phase: "wasm", done: 0, total: 0, message: "Loading Ironsmith WebAssembly engine..." };
    this.engine = await Engine.create();
    // compiling the cards takes a while (about 0.1-0.2 s a card): a few at a time, so the viewer keeps being answered
    await this.engine.registerInChunks(
      order.map((s) => ({ name: s.deck.name, main: s.deck.main.map(deckCard), commanders: s.deck.commandersData.map(deckCard) })),
      tick,
      20,
      (done, total) => {
        this.compileProgress = {
          phase: "compiling",
          done,
          total,
          message: `Compiling card rules in WebAssembly: ${done} / ${total}`,
        };
      }
    );
    this.compileProgress = { phase: "starting", done: 1, total: 1, message: "Dealing opening hands..." };
    // Preserve exact per-seat, per-copy printing art so each deck & basic land keeps its exact Vault artwork!
    this.seatPrintings.clear();
    this.seatPrintingCursors.clear();
    this.instanceImages.clear();
    for (const s of order) {
      const byName = new Map();
      const allCards = [...s.deck.commandersData, ...s.deck.main, ...s.deck.sideboard];
      for (const c of allCards) {
        const url = imageOf(c);
        if (!url) continue;
        const key = String(c.name || "").trim().toLowerCase();
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(url);
        if (!this.images.has(key)) this.images.set(key, url);
      }
      this.seatPrintings.set(s.engineIndex, byName);
      this.seatPrintingCursors.set(s.engineIndex, new Map());
    }
    const cfg = {
      names: this.engineNames, life: this.startingLife ?? (this.format === "commander" ? 40 : 20), seed: this.seed, gameId: this.id,
      commander: this.format === "commander",
      bots: order.filter((s) => s.kind === KIND.BOT).map((s) => s.engineIndex),
      // Skip Ironsmith's slow combinatorial per-priority mana-payability prover (~2.6x faster turns & AI moves!)
      humanPlayers: order.map(() => true),
      decks: order.map((s) => ({ name: s.deck.name, main: s.deck.main.map(deckCard), commanders: this.format === "commander" ? s.deck.commandersData.map(deckCard) : [] })),
    };
    const started = this.engine.start(cfg);
    this.compileProgress = { phase: "ready", done: 1, total: 1, message: "Ready" };
    if (started.mode === "puzzle") this.recordActivity(-1, "info", "The decks were started without the format's deck checks (" + truncate(started.reason, 160) + ").");
    this.chronicle = new Chronicle(this.ids, n, { firstSeat: 0, startRound: this.branch?.round || this.resume?.round || 0 });
    this.stateBuilder = new StateBuilder({
      ids: this.ids,
      seats: order.map((s) => ({ label: s.name + (s.kind === KIND.BOT ? " [built-in AI]" : s.kind === KIND.HUMAN ? " [human]" : ""), deck: s.deck.name, commanders: s.deck.commanders })),
      images: (name, c) => this.imageFor(name, c),
      round: (t) => this.chronicle.roundOf(t),
      knockout: (pid) => this.chronicle.knockoutOf(parseInt(pid.slice(1), 10)),
      stats: () => this.chronicle.statsJson(this.engine.view(null).state.gameView),
      commanders: (i) => this.commandersOf(i),
      cardRef: (mid) => this.cardRef(mid),
    });
    this.record.writeSummary();
    if (this.resume) {
      // the page was reloaded: play the saved answers again, telling the log and the timeline as it goes
      this.loopState = "restoring the game after a reload";
      this.recordActivity(-1, "info", `The host's page was reloaded: the game is brought back (${this.resume.history.length} moves).`);
      this.chronicle.step(this.engine.view(null).state.gameView);
      let k = 0;
      for (const h of this.resume.history) {
        if (h.directive === "concede") { this.engine.concede(h.p); const st = this.seatOfEngine(h.p); if (st) st.conceded = true; }
        else {
          this.engine.pending();
          if (h.act) this.chronicle.expectActivation("player-" + h.p, h.act);
          this.engine.respond(h.p, h.promptId, h.output);
        }
        this.lastPublic = this.engine.view(null).state.gameView;
        this.chronicle.step(this.lastPublic);
        this.timeline.capture();
        if (++k % 20 === 0) await tick();
      }
      this.resume = null;
    } else if (this.branch) {
      // replay the parent game up to the chosen moment (the engine is deterministic: same seed, same answers)
      const errors = this.engine.replay(this.branch.history);
      if (errors) console.warn(`branch ${this.id}: ${errors} answers could not be replayed`);
      this.recordActivity(-1, "info", `Branched game: play resumes from ${this.origin.replace(/^Branch of \S+ at /, "")}.`);
    } else this.recordActivity(-1, "info", `Game started: ${this.format === "commander" ? "Commander" : "Constructed"}, ${n} players.`);
    this.chronicle.step(this.engine.view(null).state.gameView);
    this.timeline.capture();
    // from here on every answer is saved, so a reload can bring the game back
    this.engine.onAnswer = (h) => this.live.answer(h);
    this.live.flush();
    const ctx = this.ctxFor();
    let lastTurn = -1;
    let botPayCancels = 0;
    let botCancelTurn = -1;
    while (!this.ended) {
      for (const s of this.seats) if (s.concedeRequested && !s.conceded) this.doConcede(s);
      this.loopState = "engine: who decides";
      const pend = this.engine.pending();
      if (!pend) {
        if (!this.engine.view(null).state.gameView.gameOver) this.error = this.error || "The rules engine stopped without asking anyone anything.";
        break;
      }
      const seat = this.seatOfEngine(pend.p);
      const handler = HANDLERS[pend.prompt.input.type];
      if (globalThis.ARENA_DEBUG) console.log("[arena]", this.id, "turn", pend.view.state.gameView.turn, pend.view.state.gameView.step, "seat", seat.index, pend.prompt.input.type, Date.now() - (this._t || (this._t = Date.now())));
      if (!handler) throw new Error("Unknown prompt from the engine: " + pend.prompt.input.type);
      const before = this.engine.view(null);
      const curTurn = before?.state?.gameView?.turn ?? 0;
      // a prompt that keeps coming back while nothing changes (a cost nobody can pay…) is backed out of
      const sig = pend.p + "|" + pend.prompt.input.type + "|" + boardSig(before);
      this.repeats = sig === this.lastSig ? (this.repeats || 0) + 1 : 0;
      this.lastSig = sig;
      if (this.repeats >= 8 && seat.kind !== KIND.HUMAN) {
        const out = this.fallbackOutput(pend.prompt);
        if (out) { this.engine.respond(pend.p, pend.prompt.promptId, out); this.repeats = 0; await this.afterStep(); await tick(); continue; }
      }
      // a payment that keeps coming back for the same seat (each try taps a little and leaves the rest) is ended
      const type = pend.prompt.input.type;
      if (type !== "payManaCost") seat.lastAutoPay = null;
      this.payRun = type === "payManaCost" && this.lastPaySeat === seat ? (this.payRun || 0) + 1 : 0;
      this.lastPaySeat = type === "payManaCost" ? seat : null;
      if (this.payRun >= 12 && seat.kind !== KIND.HUMAN) {
        this.engine.respond(pend.p, pend.prompt.promptId, { type: "payManaCost", output: { type: "cancel" } });
        seat.pendingErrors.push("That cost couldn't be paid, so the spell or ability was taken back.");
        if (curTurn === botCancelTurn) botPayCancels++;
        else { botCancelTurn = curTurn; botPayCancels = 1; }
        this.payRun = 0; await this.afterStep(); await tick(); continue;
      }
      if (type === "chooseAction" && seat.kind === KIND.BOT && curTurn === botCancelTurn && botPayCancels >= 3) {
        this.engine.respond(pend.p, pend.prompt.promptId, { type: "chooseAction", output: { type: "pass" } });
        botPayCancels = 0; await this.afterStep(); await tick(); continue;
      }
      this.loopState = `asking seat ${seat.index}: ${pend.prompt.input.type}`;
      const output = await handler(ctx, seat, pend.prompt, pend.view, (d) => this.askSeat(seat, d, pend));
      this.loopState = `engine: answer to ${pend.prompt.input.type}`;
      if (this.ended) break;
      if (output == null) { this.doConcede(seat); await this.afterStep(); continue; }
      const act = this.activating; this.activating = null;
      let r = this.engine.respond(pend.p, pend.prompt.promptId, output);
      if (r.error && output.type === "chooseAction" && (output.output.until || output.output.exhaustStack)) {
        // the engine wouldn't skip ahead from here: a plain pass
        r = this.engine.respond(pend.p, pend.prompt.promptId, { type: "chooseAction", output: { type: "pass" } });
      }
      if (act && !r.error) { const h = this.engine.history[this.engine.history.length - 1]; if (h) h.act = act; }
      if (globalThis.ARENA_DEBUG && this.repeats > 3 && this.repeats < 8) console.log("[arena] repeat", this.repeats, JSON.stringify(output), JSON.stringify(r), JSON.stringify(pend.prompt.input).slice(0, 400));
      if (r.error) {
        seat.pendingErrors.push("That action was not allowed: " + r.error);
        if (output.type === "payManaCost") seat.manualPayOnce = true;
        this.record.event("refused", { seat: seat.index, output, error: r.error });
      } else seat.manualPayOnce = false;
      this.noteAutoPay(before);
      const boardChanged = await this.afterStep();
      const gv = this.lastPublic;
      if (gv.turn !== lastTurn) {
        lastTurn = gv.turn;
        const active = this.seatOfEngine(parseInt(String(gv.activePlayerId).split("-")[1], 10));
        if (active?.kind === KIND.BOT && gv.turn > 0 && this.aiDelayMs > 0) await this.pace();
      }
      if (seat.kind === KIND.BOT && boardChanged && this.paceAfter(output) && this.aiDelayMs > 0) await this.pace();
      await tick();
    }
    this.finish();
  }

  /** A way out of a prompt that keeps repeating: cancel it, or pass. */
  fallbackOutput(prompt) {
    const t = prompt.input.type;
    if (t === "payManaCost") return { type: "payManaCost", output: { type: "cancel" } };
    if (t === "chooseBoardTargets" && prompt.input.cancellable) return { type: "chooseBoardTargets", output: { type: "cancel" } };
    if (t === "chooseAction") return { type: "chooseAction", output: { type: "pass" } };
    if (t === "chooseBlockers") return { type: "chooseBlockers", output: { type: "declareBlockers", assignments: [] } };
    if (t === "chooseAttackers") return { type: "chooseAttackers", output: { type: "declareAttackers", assignments: (prompt.input.attackers || []).filter((a) => a.mustAttack).map((a) => ({ attackerId: a.attackerId, targetId: a.validTargetIds[0] })) } };
    if (t === "chooseFromSelection") {
      const min = Number(prompt.input.minChoices ?? prompt.input.min ?? 0);
      const items = prompt.input.options || prompt.input.choices || [];
      const indices = [];
      for (let i = 0; i < Math.min(min, items.length); i++) indices.push(i);
      return { type: "chooseFromSelection", output: { type: "selectionDecision", chosenIndices: indices } };
    }
    if (t === "chooseCards") {
      const min = Number(prompt.input.min ?? 0);
      const ids = (prompt.input.cards || prompt.input.validCardIds || []).slice(0, min).map((c) => (typeof c === "string" ? c : c.id));
      return { type: "chooseCards", output: { type: "chooseCardsDecision", chosenCardIds: ids } };
    }
    if (t === "chooseNumber") {
      return { type: "chooseNumber", output: { type: "numberDecision", chosenNumber: Number(prompt.input.min ?? 0) } };
    }
    return null;
  }

  /** The toss winner chooses to play or draw; returns the seat that takes the first turn. */
  async askPlayOrDraw(seat) {
    const n = this.seats.length;
    const d = new Decision("choose", "You won the coin toss. Do you want to take the first turn (Play) or let the next player start (Draw)?");
    d.addOption("ok", "Press 'Play'", "#play", null);
    d.addOption("cancel", "Press 'Draw'", "#draw", null);
    d.payload.min = 1; d.payload.max = 1;
    d.payload.answer_format = `{"decision_id": "${d.id}", "choices": ["ok"]}  (ok = play first, cancel = draw first)`;
    d.validator = (a) => d.resolveAll(a, 1, 1)[0];
    d.defaultAnswer = { choices: ["ok"] };
    const a = await this.askSeat(seat, d, null);
    const [err, picked] = d.resolveAll(a, 1, 1);
    const play = err || a.concede ? true : picked[0].value === "#play";
    d.answerSummary = play ? "Press 'Play'" : "Press 'Draw'";
    // (an agent's or human's answer is told by the feed already; the built-in AI's choice is told here)
    if (seat.kind === KIND.BOT) this.recordActivity(-1, "info", `${seat.name} chose to ${play ? "play" : "draw"} first.`);
    return play ? seat.index : (seat.index + 1) % n;
  }

  async askSeat(seat, d, pend) {
    if (seat.pendingErrors.length) { d.payload.error = [...new Set(seat.pendingErrors)].join(" "); seat.pendingErrors = []; }
    if (seat.concedeRequested) return { concede: true };
    if (seat.kind === KIND.BOT) {
      const st = this.engine ? this.stateFor(seat, true) : null;
      let a;
      try { a = botAnswer(d, st, seat, this); } catch (e) { console.warn("built-in AI", e); a = d.defaultAnswer; }
      if (d.validator(a)) a = d.defaultAnswer;
      d.answerSummary = d.answerSummary || d.summarize(a);
      this.record.event("bot", { seat: seat.index, decision: d.toJSON(), answer: a });
      return a;
    }
    void pend;
    const a = await seat.ask(d);
    if (a && a.concede) seat.concedeRequested = true;
    return a || d.defaultAnswer;
  }

  paceAfter(output) {
    if (output.type === "chooseAction") return output.output.type === "act";
    if (output.type === "chooseAttackers") return output.output.assignments.length > 0;
    if (output.type === "chooseBlockers") return output.output.assignments.length > 0;
    return false;
  }

  /** The built-in AI's pause after a visible move, so people can follow it (the host can change the length). */
  async pace() {
    this.loopState = "pausing after the built-in AI's move";
    const start = Date.now();
    while (!this.ended && !this.isOver() && Date.now() - start < this.aiDelayMs) await sleep(Math.min(50, this.aiDelayMs));
  }

  doConcede(seat) {
    if (seat.conceded) return;
    seat.conceded = true;
    seat.concedeRequested = true;
    this.event(seat.name + " conceded.");
    if (this.engine) this.engine.concede(seat.engineIndex);
  }

  noteAutoPay(before) {
    const ap = this.autoPayFor;
    this.autoPayFor = null;
    if (!ap) return;
    const after = viewIndex(this.engine.view(ap.seat.engineIndex));
    const tapped = ap.untapped.filter((id) => after.cards.get(id)?.tapped).map((id) => `${after.cards.get(id).identity?.name} (${this.ids.card(id)})`);
    const text = tapped.length ? `auto-tapped ${tapped.join(", ")} to pay mana` : `Paid mana automatically for: ${ap.what}`;
    if (ap.seat.kind === KIND.HUMAN) this.auto(ap.seat, text); else if (ap.seat.kind === KIND.AGENT) this.autoQuiet(ap.seat, text);
    void before;
  }

  /** Compact signature of visible board state so priority-only passes skip expensive full-player timeline captures. */
  publicBoardSig(gv) {
    if (!gv) return "";
    const ps = (gv.players || []).map((p) => `${p.life}:${p.status}:${p.counters?.poison || 0}`).join(",");
    const zs = (gv.zones || [])
      .filter((z) => z.zone !== "library")
      .map((z) => `${z.ownerId}:${z.zone}:${z.count ?? z.cards?.length ?? 0}:${(z.cards || []).filter((c) => c.tapped).length}:${(z.cards || []).filter((c) => c.isAttacking).length}`)
      .join("|");
    return `${gv.turn}|${gv.step}|${gv.activePlayerId}|${(gv.stack || []).length}|${(gv.combatAssignments || []).length}|${ps}|${zs}`;
  }

  async afterStep() {
    const pub = this.engine.view(null).state.gameView;
    if (this.format === "commander") this.noteCommanderDamage(this.lastPublic, pub);
    this.lastPublic = pub;
    this.chronicle.step(pub);
    const sig = this.publicBoardSig(pub);
    const boardChanged = sig !== this.lastTimelineSig;
    if (boardChanged || pub.gameOver) {
      this.lastTimelineSig = sig;
      // Only snapshot all-player preOver views when close to lethal/combat or first turn (avoids 4x WASM view cost on every land/tap!)
      if (!pub.gameOver) {
        const nearFinish =
          !this.preOver ||
          /combat/i.test(String(pub.step || "")) ||
          (pub.players || []).some((p) => (p.life ?? 40) <= 18);
        if (nearFinish) {
          this.preOver = {
            pub: this.engine.view(null),
            players: Array.from({ length: this.seats.length }, (_, p) => this.engine.view(p)),
          };
        }
      }
      this.timeline.capture(false, sig);
    }
    if (pub.gameOver) this.wakeAll();
    return boardChanged;
  }

  wakeAll() { for (const s of this.seats) s.wake(); }

  finish() {
    if (this.status === "finished" && this.finishedAt) return;
    this.finishedAt = Date.now();
    const gv = this.engine?.view(null).state.gameView;
    if (this.ended) this.winner = "draw";
    else if (gv?.gameOver) { const w = gv.players.find((p) => p.id === gv.winnerId); this.winner = w ? this.seatOfEngine(+w.id.split("-")[1])?.name || w.name : "draw"; }
    this.status = this.error ? "error" : "finished";
    // (a moment later: viewers first get the last moves of the game, then its end)
    const over = "Game over. " + (this.winner == null ? "" : this.winner === "draw" ? "It's a draw." : this.winner + " won.");
    setTimeout(() => this.recordActivity(-1, "info", over), this.ended ? 0 : 1500);
    try { this.timeline.capture(true); } catch { /* the engine may be gone */ }
    // Snapshot final states & history so the warm WasmGame can be recycled immediately for instant next matches/rematches!
    if (this.engine) {
      this.finalHistory = Array.isArray(this.engine.history) ? [...this.engine.history] : [];
      try {
        this.finalAllState = this.stateFor(null);
      } catch { /* ignore */ }
      try {
        if (this.engine.recycle) this.engine.recycle();
        else this.engine.free();
      } catch { /* ignore */ }
      this.engine = null;
    }
    this.record.finish();
    this.live.drop();
    for (const s of this.seats) { if (s.current && !s.current.done) s.resolveCurrent?.(s.current.defaultAnswer); s.wake(); }
  }

  commandersOf(i) {
    const seat = this.seatOfEngine(i);
    if (!seat || !seat.deck.commanders.length || this.format !== "commander") return [];
    const gv = this.engine.view(null).state.gameView;
    const out = [];
    for (const z of gv.zones) for (const c of z.cards) if (c.visibility !== "hidden" && c.ownerId === "player-" + i && seat.deck.commanders.includes(c.identity?.name)) out.push({ id: this.ids.card(c.id), name: c.identity.name, zone: z.zone });
    if (!out.length) for (const nm of seat.deck.commanders) out.push({ id: null, name: nm, zone: null });
    return out;
  }

  /** A card's picture: exact per-card-instance printing from the owner's deck, falling back to tokens/name lookup. */
  imageFor(name, c) {
    const cid = c?.id ? String(c.id) : "";
    if (cid && this.instanceImages.has(cid)) return this.instanceImages.get(cid);
    const key = String(name || "").trim().toLowerCase();
    const ownerMatch = /^player-(\d+)$/.exec(String(c?.ownerId || ""));
    if (ownerMatch && key && !c?.identity?.isToken) {
      const ownerIdx = parseInt(ownerMatch[1], 10);
      const list = this.seatPrintings.get(ownerIdx)?.get(key);
      if (list && list.length > 0) {
        let url;
        if (list.length === 1 || !cid) {
          url = list[0];
        } else {
          const cursors = this.seatPrintingCursors.get(ownerIdx);
          const idx = cursors.get(key) || 0;
          url = list[idx % list.length];
          cursors.set(key, idx + 1);
        }
        if (cid) this.instanceImages.set(cid, url);
        return url;
      }
    }
    if (key && this.images.has(key)) return this.images.get(key);
    if (c?.identity?.isToken && name) {
      this.images.set(key, null);
      tokenImage(name).then((url) => { if (url) this.images.set(key, url); });
    }
    return null;
  }

  /**
   * A card's name and wire id from any engine id. Commander damage is kept by the engine's object id, which changes
   * when the commander changes zones: it is named when it first appears (the commander attacking then), else looked up.
   */
  cardRef(mid) {
    if (this.cmdRefs?.has(mid)) return this.cmdRefs.get(mid);
    const m = /^card-object-(\d+)$/.exec(mid || "");
    if (m) {
      try {
        const d = this.engine.g.objectDetails(BigInt(m[1]));
        if (d?.name) return { name: d.name, id: d.stable_id != null ? "c" + d.stable_id : this.ids.any(mid) };
      } catch { /* the object is gone */ }
    }
    const name = this.cardNameById(mid);
    if (name) return { name, id: this.ids.any(mid) };
    return null;
  }

  /** Names new commander damage by the commander that was attacking (see cardRef). */
  noteCommanderDamage(prev, gv) {
    this.cmdRefs = this.cmdRefs || new Map();
    for (const p of gv.players) {
      for (const k of Object.keys(p.commanderDamage || {})) {
        if (this.cmdRefs.has(k)) continue;
        let ref = null;
        const m = /^card-object-(\d+)$/.exec(k);
        if (m) { try { const d = this.engine.g.objectDetails(BigInt(m[1])); if (d?.name) ref = { name: d.name, id: d.stable_id != null ? "c" + d.stable_id : k }; } catch { /* gone */ } }
        if (!ref) {
          // the commanders that were attacking this player
          const cands = [];
          for (const g of [prev, gv]) for (const z of g?.zones || []) if (z.zone === "battlefield") for (const c of z.cards) {
            if (c.visibility === "hidden" || !c.isAttacking || c.ownerId === p.id) continue;
            const owner = this.seatOfEngine(parseInt(String(c.ownerId).split("-")[1], 10));
            if (owner?.deck.commanders.includes(c.identity?.name) && !cands.some((x) => x.name === c.identity.name)) cands.push({ name: c.identity.name, id: this.ids.card(c.id) });
          }
          if (cands.length === 1) ref = cands[0];
        }
        if (!ref) {
          const others = this.seats.filter((st) => st.engineIndex !== parseInt(p.id.split("-")[1], 10)).flatMap((st) => st.deck.commanders);
          if (others.length === 1) ref = { name: others[0], id: k.replace(/^card-object-/, "co") };
        }
        if (ref) this.cmdRefs.set(k, ref);
      }
    }
  }

  cardNameById(mid) {
    const gv = this.lastPublic || this.engine?.view(null).state.gameView;
    for (const z of gv?.zones || []) for (const c of z.cards) if (c.id === mid) return c.identity?.name;
    return null;
  }

  /** The state a seat sees (null seat: everything). */
  stateFor(seat, compact = false, textSeen = null) {
    if (!this.engine) {
      if (this.finalAllState) return this.finalAllState;
      return null;
    }
    if (this.engine.pregame) return null;
    const viewer = seat ? seat.engineIndex : null;
    const fin = this.engine.view(null).state.gameView;
    if (fin.gameOver && this.preOver) {
      const over = (v) => ({ ...v, prompt: undefined, state: { gameView: { ...v.state.gameView, players: fin.players, gameOver: true, winnerId: fin.winnerId, stack: [], combatAssignments: [] } } });
      const views = viewer == null ? this.preOver.players.map(over) : [over(this.preOver.players[viewer])];
      return this.stateBuilder.fromViews(views, viewer, { compact, textSeen });
    }
    return this.stateBuilder.build(this.engine, viewer, { compact, textSeen });
  }

  // ---------------------------------------------------------------------------------------------- activity feed

  recordActivity(seat, kind, text, extra) {
    const a = { seq: ++this.activitySeq, time: Date.now(), seat, kind, text, ...(extra || {}) };
    this.activity.push(a);
    this.live.activity(a);
    if (this.activity.length > 5000) this.activity.shift();
    this.record.event("activity", { seat, type: kind, text, reasoning: extra?.reasoning });
    return a;
  }

  activitySince(seq, limit) { const out = this.activity.filter((a) => a.seq > seq); return out.length > limit ? out.slice(out.length - limit) : out; }
  activityBetween(from, to) { return this.activity.filter((a) => a.seq > from && a.seq <= to); }

  onDecisionOpened(seat, d) {
    const ev = { seat: seat.index, decision: d.toJSON() };
    if (Object.keys(d.debug).length) ev.debug = d.debug;
    try { ev.state = this.stateFor(seat); } catch { /* not yet */ }
    this.record.event("decision", ev);
    this.recordActivity(seat.index, "decision", `[${d.type}] ${truncate(String(d.payload.prompt), 200)}`);
  }

  onDecisionClosed(seat, d, a) {
    this.record.event("answer", { seat: seat.index, decision_id: d.id, answer: a, summary: d.answerSummary });
    let txt = d.answerSummary;
    if (txt == null && a) { try { txt = truncate(d.summarize(a), 300); } catch { /* ignore */ } }
    if (txt == null) return;
    this.recordActivity(seat.index, "answer", txt, { reasoning: d.reasoning || undefined, decision_type: d.type, prompt: truncate(String(d.payload.prompt), 200) });
  }

  autoPass(s, why) {
    const m = this.pendingAutoPass.get(s.index) || new Map();
    m.set(why, (m.get(why) || 0) + 1);
    this.pendingAutoPass.set(s.index, m);
  }
  auto(s, text) { (this.pendingAuto.get(s.index) || this.pendingAuto.set(s.index, []).get(s.index)).push(text); this.recordActivity(s.index, "auto", text); }
  autoQuiet(s, text) { const l = this.pendingAuto.get(s.index) || this.pendingAuto.set(s.index, []).get(s.index); l.push(text); if (l.length > 30) l.shift(); }
  event(text) { this.recordActivity(-1, "info", text); }

  drainAuto(s) {
    const out = [];
    const passes = this.pendingAutoPass.get(s.index);
    this.pendingAutoPass.delete(s.index);
    if (passes && passes.size) {
      const total = [...passes.values()].reduce((a, b) => a + b, 0);
      const why = [], steps = [];
      for (const k of passes.keys()) { if (k.startsWith("no stop at ")) steps.push(k.slice(11)); else why.push(k); }
      if (steps.length) why.unshift("steps without a stop: " + steps.join(", "));
      out.push(`Passed priority automatically ${total}x (${why.join("; ")})`);
    }
    const a = this.pendingAuto.get(s.index);
    this.pendingAuto.delete(s.index);
    if (a) out.push(...a);
    return out;
  }

  /** Public game-log lines this seat has not seen yet. */
  newLogFor(s) {
    const all = this.chronicle ? this.chronicle.entries : [];
    let out = all.slice(Math.min(s.logCursor, all.length)).filter((e) => e.type !== "mana").map((e) => e.text);
    s.logCursor = all.length;
    if (out.length > 80) { const skipped = out.length - 80; out = [`(${skipped} older log lines omitted)`, ...out.slice(skipped)]; }
    return out;
  }

  logSize() { return this.chronicle ? this.chronicle.entries.length : 0; }

  logEntries(from, to, max) {
    const all = this.chronicle ? this.chronicle.entries : [];
    to = Math.min(to, all.length);
    from = Math.max(0, from, to - max * 3);
    let out = all.slice(from, to);
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  lobbyJson(host, baseUrl, inviteUrl) {
    const m = { game_id: this.id, status: this.status, format: this.format, decision_timeout_s: this.decisionTimeoutSeconds, forge_ai_delay_ms: this.aiDelayMs, ai_delay_ms: this.aiDelayMs, created_at: this.createdAt };
    if (this.error) m.error = this.error;
    if (this.compileProgress) m.compile_progress = this.compileProgress;
    if (this.winner) m.winner = this.winner;
    if (this.origin) m.origin = this.origin;
    if (this.parentId) m.parent_id = this.parentId;
    m.seats = this.seats.map((s) => {
      const sm = { seat: s.index, controller: s.kind, name: s.name, joined: s.joined, name_fixed: s.nameFixed, player_id: s.playerId, deck: deckSummary(s.deck) };
      if (host && s.kind === KIND.AGENT) sm.join_prompt = this.prompts?.text(this, s, baseUrl);
      if (host && s.kind === KIND.HUMAN && !s.joined && inviteUrl) sm.invite_url = inviteUrl(s);
      const d = s.current;
      if (d && !d.done) sm.waiting_on_decision = { id: d.id, type: d.type, since_ms: Date.now() - d.createdAt };
      sm.decisions_asked = s.decisionCount;
      if (s.kind === KIND.AGENT && s.joined) sm.last_seen_ms_ago = Date.now() - s.lastSeen;
      return sm;
    });
    if (host && this.seats.some((s) => s.kind === KIND.AGENT)) m.universal_prompt = this.prompts?.text(this, null, baseUrl);
    return m;
  }
}

export { phaseName, boardSig };

// Every game's history, kept in the host browser's storage (IndexedDB) so it survives reloads: a summary like the old
// game.json (seats, decks, settings, result), the event log like events.jsonl (every decision with the options offered,
// the board as that player saw it, and every answer), and the final board. GET /api/games/{id}/record downloads it.

import { store } from "./store.js";

const FLUSH_MS = 3000;

export class GameRecord {
  constructor(session) { this.session = session; this.buf = []; this.chunk = 0; this.timer = null; this.logCursor = 0; }

  key() { return this.session.id; }

  summary() {
    const s = this.session;
    const m = s.lobbyJson(false, "");
    m.started_at = s.startedAt || null;
    m.finished_at = s.finishedAt || null;
    const gv = s.lastPublic;
    if (gv) m.turn = gv.turn;
    m.origin = s.origin || null;
    m.decks = s.seats.map((seat) => {
      const list = {};
      const add = (k, cards) => {
        const counts = new Map();
        for (const c of cards) counts.set(c.name, (counts.get(c.name) || 0) + 1);
        if (counts.size) list[k] = [...counts.entries()].map(([n, c]) => `${c} ${n}`);
      };
      add("commander", seat.deck.commandersData || []);
      add("main", seat.deck.main || []);
      add("sideboard", seat.deck.sideboard || []);
      return { seat: seat.index, name: seat.deck.name, url: seat.deck.url, list };
    });
    return m;
  }

  writeSummary() { store.put("games", this.key(), { summary: this.summary(), chunks: this.chunk, when: this.session.createdAt }); }

  event(kind, fields) {
    const s = this.session;
    // game-log lines written since the last event go first, so everything stays in order
    const log = s.chronicle ? s.chronicle.entries : [];
    for (; this.logCursor < log.length; this.logCursor++) this.buf.push({ t: Date.now(), kind: "log", type: log[this.logCursor].type, text: log[this.logCursor].text });
    const m = { t: Date.now(), kind };
    const gv = s.lastPublic;
    if (gv) { m.turn = gv.turn; m.phase = gv.step; }
    this.buf.push(Object.assign(m, fields));
    if (!this.timer) this.timer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  async flush() {
    clearTimeout(this.timer); this.timer = null;
    if (!this.buf.length) return;
    if (!this.counted) {
      // a game brought back after a reload carries on its record
      this.counted = true;
      const g = await store.get("games", this.key());
      if (g?.chunks > this.chunk) this.chunk = g.chunks;
      if (!this.buf.length) return;
    }
    let lines;
    try { lines = this.buf.map((e) => JSON.stringify(e)).join("\n") + "\n"; } catch { lines = ""; }
    this.buf = [];
    store.put("events", `${this.key()}:${this.chunk++}`, lines);
    this.writeSummary();
  }

  finish() {
    this.event("finished", { winner: this.session.winner, error: this.session.error });
    this.flush();
    try { store.put("games", this.key() + ":final", this.session.stateFor(null)); } catch { /* no board */ }
  }

  /** The whole record of a game kept in storage: {summary, events (jsonl text), final_state}. */
  static async load(id) {
    const g = await store.get("games", id);
    if (!g) return null;
    const chunks = await store.getMany("events", Array.from({ length: g.chunks || 0 }, (_, i) => `${id}:${i}`));
    return { summary: g.summary, events: chunks.filter(Boolean).join(""), final_state: (await store.get("games", id + ":final")) || null };
  }

  /** How many games were recorded before, so new ids carry on counting. */
  static async recordedGames() {
    const n = await store.get("meta", "gameCounter");
    return typeof n === "number" ? n : 0;
  }
  static async setCounter(n) { await store.put("meta", "gameCounter", n); }
}

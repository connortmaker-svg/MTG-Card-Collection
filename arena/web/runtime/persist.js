// Keeps the games this browser hosts alive across a reload (or a closed tab): each game's setup (seats, tokens, decks,
// settings, the engine's seed) and every answer given to the engine are saved in IndexedDB as the game goes on. When
// the page opens again, the engine is deterministic, so replaying the answers brings each unfinished game back exactly
// where it was, its log and replay timeline included; players and agents simply carry on.

import { store } from "./store.js";
import { decisionSeq } from "./decision.js";

const FLUSH_MS = 1000;

export class LiveStore {
  constructor(session) {
    this.s = session;
    this.hist = []; this.histChunks = 0;
    this.acts = []; this.actChunks = 0;
    this.timer = null; this.dropped = false;
  }

  key(part) { return `live:${this.s.id}:${part}`; }

  meta() {
    const s = this.s;
    return {
      id: s.id, hostKey: s.hostKey, format: s.format, createdAt: s.createdAt, startedAt: s.startedAt,
      status: s.status, timeout: s.decisionTimeoutSeconds, autoPass: s.autoPassWhenNoActions,
      concedeAfter: s.concedeAfterTimeouts, startingLife: s.startingLife, aiDelay: s.aiDelayMs, seed: s.seed,
      firstSeat: s.firstSeat ?? null, origin: s.origin, parentId: s.parentId,
      branchRound: s.branch?.round || 0, activitySeq: s.activitySeq,
      histChunks: this.histChunks, actChunks: this.actChunks,
      seats: s.seats.map((x) => ({
        kind: x.kind, name: x.name, token: x.token, nameFixed: x.nameFixed, joined: x.joined, conceded: x.conceded,
        ownStops: [...x.ownStops], oppStops: [...x.oppStops], autoPayMana: x.autoPayMana,
        respondToOwnStack: x.respondToOwnStack, respondToOpponentTriggers: x.respondToOpponentTriggers,
      })),
    };
  }

  /** The decks once (they don't change), then the setup. */
  async created() {
    if (this.dropped) return;
    await store.put("games", this.key("decks"), this.s.seats.map((x) => x.deck));
    await this.saveMeta();
  }

  async saveMeta() { if (!this.dropped) await store.put("games", this.key("meta"), this.meta()); }

  answer(h) { this.hist.push(h); this.soon(); }
  activity(a) { this.acts.push(a); this.soon(); }

  soon() { if (!this.timer && !this.dropped) this.timer = setTimeout(() => this.flush(), FLUSH_MS); }

  async flush() {
    clearTimeout(this.timer); this.timer = null;
    if (this.dropped) return;
    const writes = [];
    if (this.hist.length) { writes.push(store.put("games", this.key("h" + this.histChunks++), this.hist)); this.hist = []; }
    if (this.acts.length) { writes.push(store.put("games", this.key("a" + this.actChunks++), this.acts)); this.acts = []; }
    writes.push(store.put("meta", "decisionSeq", decisionSeq()));
    await Promise.all(writes);
    await this.saveMeta();
  }

  /** The game is over or closed: nothing to bring back. */
  async drop() {
    this.dropped = true;
    clearTimeout(this.timer);
    const m = await store.get("games", this.key("meta"));
    const keys = [this.key("meta"), this.key("decks")];
    for (let i = 0; i < (m?.histChunks || this.histChunks); i++) keys.push(this.key("h" + i));
    for (let i = 0; i < (m?.actChunks || this.actChunks); i++) keys.push(this.key("a" + i));
    await Promise.all(keys.map((k) => store.del("games", k)));
  }

  /** Every saved unfinished game: [{meta, decks, history, activity}]. */
  static async loadAll() {
    const all = await store.all("games");
    const out = [];
    for (const { key, value } of all) {
      const m = /^live:([^:]+):meta$/.exec(key);
      if (!m || !value) continue;
      const id = m[1];
      const decks = await store.get("games", `live:${id}:decks`);
      if (!decks) continue;
      const hist = await store.getMany("games", Array.from({ length: value.histChunks || 0 }, (_, i) => `live:${id}:h${i}`));
      const acts = await store.getMany("games", Array.from({ length: value.actChunks || 0 }, (_, i) => `live:${id}:a${i}`));
      out.push({ meta: value, decks, history: hist.flat().filter(Boolean), activity: acts.flat().filter(Boolean) });
    }
    return out.sort((a, b) => a.meta.createdAt - b.meta.createdAt);
  }
}

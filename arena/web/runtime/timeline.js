// Board snapshots for the viewer's replay timeline: the all-seeing state after every step that changed it. Each
// snapshot also remembers how many answers the engine had been given by then, so a new game can be branched from
// that exact moment by replaying the same answers (the engine is deterministic).

const MAX_SNAPSHOTS = 8000;

async function gzip(s) {
  if (typeof CompressionStream === "undefined") return s;
  const cs = new Blob([s]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(cs).arrayBuffer());
}
async function gunzip(b) {
  if (typeof b === "string") return b;
  const ds = new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(ds).text();
}

export class Timeline {
  constructor(session) { this.session = session; this.snaps = []; this.lastJson = null; this.lastBoard = null; this.next = 0; }

  /** Records the board if it changed. */
  capture(force = false, fastBoardSig = null) {
    const s = this.session;
    let state;
    try { state = s.stateFor(null); } catch { return; }
    if (!state) return;
    const json = JSON.stringify(state);
    if (!force && json === this.lastJson) return;
    this.lastJson = json;
    const boardKey = fastBoardSig || (() => {
      const { priority_player, ...board } = state;
      void priority_player;
      return JSON.stringify(board);
    })();
    const last = this.snaps[this.snaps.length - 1];
    if (!force && boardKey === this.lastBoard && last) {
      // only priority moved on: keep the moment, but at the latest point (a branch starts from there)
      last.hist = s.engine ? s.engine.history.length : last.hist;
      last.data = json; last.gz = null;
      return;
    }
    this.lastBoard = boardKey;
    const active = state.players.find((p) => p.id === state.active_player)?.name || null;
    if (this.snaps.length >= MAX_SNAPSHOTS) this.thin();
    const snap = {
      index: this.next++, time: Date.now(), turn: state.turn, round: state.round, phase: state.phase, active,
      activitySeq: s.activitySeq, logSize: s.logSize(), hist: s.engine ? s.engine.history.length : (s.finalHistory?.length || 0), stackBusy: state.stack.length > 0,
      data: json, gz: null,
    };
    this.snaps.push(snap);
    // Defer gzip compression until snapshot count grows large (zero compression CPU during normal matches!)
    if (this.snaps.length >= 250 && last && last.data && !last.gz) {
      const l = last;
      gzip(l.data).then((z) => { if (l.data && typeof z !== "string") { l.gz = z; l.data = null; } });
    }
  }

  /** Drops every other snapshot from the older half, so a very long game keeps its shape within the cap. */
  thin() {
    const half = Math.floor(this.snaps.length / 2);
    this.snaps = this.snaps.filter((_, i) => i >= half || i % 2 === 0);
  }

  meta(s) {
    return { i: s.index, time: s.time, turn: s.turn, round: s.round, phase: s.phase, active: s.active, branchable: s.turn > 0, stack_busy: false };
  }

  index() { return this.snaps.map((s) => this.meta(s)); }
  size() { return this.snaps.length; }

  find(index) {
    let k = this.snaps.findIndex((s) => s.index >= index);
    if (k < 0) k = this.snaps.length - 1;
    return k;
  }

  /** A snapshot with the activity and log entries since the one before (what a replay narrates on arriving there). */
  async get(index) {
    if (!this.snaps.length) return null;
    const k = this.find(index);
    const s = this.snaps[k], prev = k > 0 ? this.snaps[k - 1] : null;
    const m = this.meta(s);
    m.state = JSON.parse(s.data ?? (await gunzip(s.gz)));
    m.activity = this.session.activityBetween(prev ? prev.activitySeq : 0, s.activitySeq);
    m.log_entries = this.session.logEntries(prev ? prev.logSize : 0, s.logSize, 60);
    return m;
  }

  /** What a branch from this moment replays: the number of answers, and where it is. */
  branchPoint(index) {
    const k = this.snaps.findIndex((s) => s.index === index);
    if (k < 0) return null;
    const s = this.snaps[k];
    if (s.turn <= 0) return null;
    return { hist: s.hist, turn: s.turn, round: s.round, phase: s.phase, active: s.active };
  }
}

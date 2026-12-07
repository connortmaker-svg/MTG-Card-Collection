"use strict";
// MTG Agent Arena web viewer: lobby, join prompts, a live tabletop with animated moves and announcements,
// a replay timeline, and the decision panel for human seats.
//
// The board is drawn with persistent DOM elements keyed by card id. Each update moves the existing elements to
// their new places and then animates them from where they were (FLIP), so cards visibly travel from hand to stack
// to battlefield to graveyard and no image is ever re-created (which is what used to make the board flash).

const EXAMPLES = [
  "",
  "",
];
const $ = (s, root) => (root || document).querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setText = (node, t) => { t = String(t ?? ""); if (node && node.textContent !== t) node.textContent = t; };
const setHTML = (node, h) => { if (node && node.dataset.h !== h) { node.dataset.h = h; node.innerHTML = h; } };

function store(k, fallback) { try { return JSON.parse(localStorage.getItem(k) || "null") ?? fallback; } catch { return fallback; } }
function put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function tokens() { return store("mtgai-tokens", {}); }
function saveToken(g, seat, t) { const m = tokens(); (m[g] = m[g] || {})[seat] = t; put("mtgai-tokens", m); }
function myToken(g, seat) { return (tokens()[g] || {})[seat]; }
function keys() { return store("mtgai-keys", {}); }
function saveKey(g, k) { const m = keys(); m[g] = k; put("mtgai-keys", m); }

async function api(method, path, body, headers) {
  const r = await fetch(path, { method, headers: { "Content-Type": "application/json", ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
  return j;
}

function parseHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  return { game: h.get("game"), key: h.get("key"), p: h.get("p") || "all", at: h.get("at") };
}

// ================================================================ lobby

/**
 * The deck list: Archidekt decks played here before and every precon that comes with the arena, picked by typing part of
 * a name (the browser's own suggestions). Labels map back to the ids the server takes as a seat's deck_url.
 */
const deckLib = { byLabel: new Map(), byId: new Map(), loaded: false };
const deckLabel = (d) => `${d.name} · ${d.group === "Played here before" ? "played here before" : d.group === "Commander precons" ? "Commander precon" : "precon"}`;
async function loadDeckList() {
  try {
    const j = await api("GET", "/api/decks");
    const dl = $("#decklib") || document.body.appendChild(Object.assign(el("datalist"), { id: "decklib" }));
    deckLib.byLabel.clear(); deckLib.byId.clear();
    dl.replaceChildren(...j.decks.map((d) => { const o = el("option"); o.value = deckLabel(d); deckLib.byLabel.set(o.value, d.id); deckLib.byId.set(d.id, d); return o; }));
    deckLib.loaded = true;
    document.querySelectorAll(".seatrow .s-pick").forEach((i) => i.dispatchEvent(new Event("input")));
  } catch {}
}
/** A seat's deck as the server takes it: an Archidekt link, a deck id from the list, or "random". */
function seatDeck(r) {
  const src = r.querySelector(".s-src").value;
  if (src === "random") return "random";
  if (src === "list") {
    const t = r.querySelector(".s-pick").value.trim();
    return deckLib.byLabel.get(t) || (/archidekt\.com|^precon:/i.test(t) ? t : null);
  }
  const u = r.querySelector(".s-url");
  return u.dataset.list ? "list:" + u.dataset.list : u.value.trim();
}

function seatRow(i, url, ctl, name) {
  const r = el("div", "seatrow");
  const rnd = /^random/i.test(url || "");
  const listed = /^precon:/i.test(url || "");
  r.innerHTML = `<span>Seat ${i}</span>
    <span class="s-deck"><select class="s-src" title="Where this seat's deck comes from"><option value="url">Archidekt link</option><option value="list">From the deck list</option><option value="random">Random deck</option></select>
    <input type="text" class="s-url" placeholder="https://archidekt.com/decks/... (or paste a deck list)" title="An Archidekt deck link, or a whole deck list pasted here (one card per line, like &quot;4 Lightning Bolt&quot;)" value="${esc(rnd || listed ? "" : url)}">
    <input type="text" class="s-pick" list="decklib" placeholder="Type to search: decks played here, Commander precons, precons…" title="Decks played here before, and every preconstructed deck that comes with the arena (Commander precons and others). Type part of a name, a set code or a year.">
    <span class="s-rnd dim">Dealt when the game is created: a random 1–3 colour deck, or a random commander deck in a Commander game.</span></span>
    <select class="s-ctl"><option value="human">Human (you, in the browser)</option><option value="builtin_ai">Built-in AI</option></select>
    <input type="text" class="s-name" placeholder="name (optional)" title="Optional seat display name" value="${esc(name || "")}">
    <button class="del" title="remove">×</button>`;
  r.querySelector(".s-ctl").value = ctl === "human" ? "human" : "builtin_ai";
  const src = r.querySelector(".s-src");
  src.value = rnd ? "random" : listed ? "list" : "url";
  if (listed) { const d = deckLib.byId.get(url); r.querySelector(".s-pick").value = d ? deckLabel(d) : url; }
  const showSrc = () => { r.classList.toggle("random", src.value === "random"); r.classList.toggle("listed", src.value === "list"); };
  src.onchange = showSrc; showSrc();
  // a name typed that isn't in the list is marked, so a typo shows before the game is created
  const pick = r.querySelector(".s-pick");
  pick.oninput = () => pick.classList.toggle("bad", deckLib.loaded && !!pick.value.trim() && !seatDeckOk(pick.value.trim()));
  r.querySelector(".del").onclick = () => { r.remove(); renumber(); };
  // a deck list pasted into the link field (Archidekt's export, MTGO/Arena text…) is kept whole, lines and all
  const urlIn = r.querySelector(".s-url");
  urlIn.addEventListener("paste", (e) => {
    const t = e.clipboardData?.getData("text") || "";
    if (!/\n/.test(t.trim())) return;
    e.preventDefault();
    urlIn.dataset.list = t;
    const n = (t.match(/^\s*\d+/gm) || []).reduce((a, x) => a + parseInt(x, 10), 0);
    urlIn.value = `Pasted deck list (${n} cards)`;
  });
  urlIn.addEventListener("input", () => { delete urlIn.dataset.list; });
  return r;
}
const seatDeckOk = (t) => deckLib.byLabel.has(t) || /archidekt\.com|^precon:/i.test(t);
function renumber() { [...document.querySelectorAll(".seatrow")].forEach((r, i) => (r.firstElementChild.textContent = "Seat " + i)); }

function initLobby() {
  const seats = $("#seats");
  seats.append(seatRow(0, EXAMPLES[0], "human"), seatRow(1, EXAMPLES[1], "builtin_ai"));
  loadDeckList();
  $("#add-seat").onclick = () => { seats.append(seatRow(seats.children.length, EXAMPLES[seats.children.length % 2], "builtin_ai")); };
  $("#create").onclick = async () => {
    const msg = $("#create-msg");
    const rows = [...document.querySelectorAll(".seatrow")];
    const unpicked = rows.findIndex((r) => !seatDeck(r));
    if (unpicked >= 0) { msg.className = "msg err"; msg.textContent = `Seat ${unpicked}: pick a deck from the list (start typing its name) or paste an Archidekt link.`; return; }
    const body = {
      seats: rows.map((r) => ({ deck_url: seatDeck(r), controller: r.querySelector(".s-ctl").value, name: r.querySelector(".s-name").value.trim() || undefined })),
      format: $("#format").value,
      decision_timeout_s: parseInt($("#timeout").value || "0", 10),
      agents_choose_names: $("#agent-names").checked,
    };
    // the built-in AI speed last picked in a game carries over to new ones
    const delay = store("mtgai-forge-delay", null);
    if (delay != null) body.forge_ai_delay_ms = delay;
    const life = parseInt($("#life").value, 10);
    if (life > 0) body.starting_life = life;
    msg.className = "msg"; msg.textContent = "Loading the decks…";
    $("#create").disabled = true;
    try {
      const g = await api("POST", "/api/games", body);
      saveKey(g.game_id, g.host_key);
      const missing = g.seats.flatMap((s) => s.deck.missing_cards.map((c) => `seat ${s.seat}: ${c}`));
      msg.textContent = missing.length ? "Created. Cards the rules engine doesn't know (left out): " + missing.join(", ") : "Created.";
      location.hash = `game=${g.game_id}&key=${g.host_key}`;
      loadDeckList(); // (decks fetched from Archidekt now count as played here)
    } catch (e) {
      msg.className = "msg err"; msg.textContent = e.message;
    } finally { $("#create").disabled = false; }
  };
}

async function refreshGames() {
  if (!$("#lobby").classList.contains("hidden")) {
    try {
      const j = await api("GET", "/api/games");
      const k = keys();
      const t = el("table", "gamelist");
      t.innerHTML = "<tr><th>Game</th><th>Status</th><th>Players</th><th></th></tr>";
      for (const g of j.games) {
        const tr = el("tr");
        const seats = g.seats.map((s) => `${esc(s.name)} <span class="pseat">(${esc(s.deck)}${s.controller === "builtin_ai" ? ", Built-in AI" : s.joined ? "" : ", seat open"})</span>`).join("<br>");
        const st = g.status + (g.winner ? ` — ${esc(g.winner)} won` : "");
        tr.innerHTML = `<td>${g.game_id}<div class="pseat">${g.format}</div></td><td>${st}</td><td>${seats}</td><td><div class="gacts"></div></td>`;
        const acts = tr.querySelector(".gacts");
        const seat = playingSeat(g.game_id);
        const open = (replay) => {
          let key = k[g.game_id];
          if (!key && seat != null) { if (replay) S.pendingReplay = true; location.hash = `game=${g.game_id}&p=${seat}`; return; }
          if (!key) key = prompt("Host key for " + g.game_id + " (shown when the game was created):");
          if (key) { saveKey(g.game_id, key); if (replay) S.pendingReplay = true; location.hash = `game=${g.game_id}&key=${key}`; }
        };
        const b = el("button", "btn small", seat != null ? "Play" : k[g.game_id] ? "Watch" : "Watch (needs key)");
        b.onclick = () => open(false);
        acts.append(b);
        if (g.status !== "lobby") {
          const r = el("button", "btn small", "Replay from the start");
          r.onclick = () => open(true);
          acts.append(r);
        }
        t.append(tr);
      }
      $("#games").replaceChildren(j.games.length ? t : el("p", "hint", "No games yet."));
    } catch (e) { $("#games").textContent = e.message; }
  }
  setTimeout(refreshGames, 3000);
}

function copyText(t, b) {
  const done = () => { const o = b.textContent; b.textContent = "Copied"; setTimeout(() => (b.textContent = o), 1200); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, () => fallbackCopy(t, done));
  else fallbackCopy(t, done);
}
function fallbackCopy(t, done) {
  const ta = el("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.append(ta); ta.select();
  try { document.execCommand("copy"); done(); } catch {} ta.remove();
}

async function takeSeat(seat) {
  // a name typed when the game was created is used as is; otherwise ask once
  const s = S.seats[seat];
  let name = s?.name;
  if (!s?.name_fixed) {
    name = prompt("Your name for this game:", "Human");
    if (name == null) return;
    name = name.trim() || "Human";
  }
  try {
    const j = await api("POST", `/api/games/${S.game}/join`, { name, seat }, { "X-Host-Key": S.key });
    saveToken(S.game, seat, j.token);
    location.hash = `game=${S.game}${S.key ? "&key=" + S.key : ""}&p=${seat}`;
  } catch (e) { alert(e.message); }
}

/** Opening a host's invite link: claim the seat with its token, then watch as that player. */
async function acceptInvite(game, seat, tok) {
  if (myToken(game, seat) !== tok) {
    const name = prompt("Your name:", "Human") || "Human";
    try {
      const j = await api("POST", `/api/games/${game}/join`, { name }, { Authorization: "Bearer " + tok });
      saveToken(game, j.seat, j.token);
    } catch (e) { alert("Could not join: " + e.message); }
  }
  location.replace(`#game=${game}&p=${seat}`);
}

// ================================================================ viewer state

const S = {
  game: null, key: null, p: "all", since: 0, logSince: -1, timer: null,
  lobby: null, seats: [], liveState: null, shown: null, pending: [],
  status: null, timelineSize: 0, pendingReplay: false,
};
const PACE = { calm: 1.5, normal: 1, quick: 0.55, off: 0 };
const settings = store("mtgai-view", { pace: "quick", ann: "side", size: "1", images: true, side: true, helpSeen: false });
const saveSettings = () => put("mtgai-view", settings);

/** Every card we have seen this game, by id (ids are stable across zones). */
const known = new Map();
const noArt = new Set();

function showRoute() {
  const r = parseHash();
  clearTimeout(S.timer);
  if (!r.game) {
    document.body.classList.remove("ingame");
    $("#lobby").classList.remove("hidden"); $("#game").classList.add("hidden"); $("#gamebar").classList.add("hidden");
    return;
  }
  if (r.key) saveKey(r.game, r.key);
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (invite && r.p !== "all") { acceptInvite(r.game, parseInt(r.p, 10), invite); return; }
  const t = new URLSearchParams(location.hash.slice(1)).get("t");
  if (t && r.p !== "all") saveToken(r.game, parseInt(r.p, 10), t);
  const key = r.key || keys()[r.game];
  // a browser that plays a seat in this game watches through that player's eyes only
  const playing = playingSeat(r.game);
  if (playing != null && r.p !== String(playing) && !S.unlocked?.[r.game]) {
    location.replace(`#game=${r.game}${key ? "&key=" + key : ""}&p=${playing}`);
    return;
  }
  const changed = r.game !== S.game || r.p !== S.p;
  Object.assign(S, { game: r.game, key, p: r.p });
  if (changed) resetGameView();
  if (r.at != null && r.at !== "") S.pendingReplay = { at: parseInt(r.at, 10) || 0, play: new URLSearchParams(location.hash.slice(1)).get("play") === "1" };
  document.body.classList.add("ingame");
  $("#lobby").classList.add("hidden"); $("#game").classList.remove("hidden"); $("#gamebar").classList.remove("hidden");
  if (!settings.helpSeen && window.parent === window) { $("#help").classList.remove("hidden"); settings.helpSeen = true; saveSettings(); }
  poll();
}

function resetGameView() {
  S.since = 0; S.logSince = -1; S.liveState = null; S.shown = null; S.autoPay = null; S.gameoverFolded = false;
  replay.metas = []; replay.metaAt = 0; $("#tl-turns").replaceChildren(); $("#tl-turns").dataset.sig = ""; timelineUI.segs = [];
  stopReplay(true);
  announcer.clear();
  for (const e of els.values()) e.remove();
  els.clear(); faceSig.clear(); seatEls.clear();
  $("#seats-top").replaceChildren(); $("#seats-bottom").replaceChildren();
  $("#chron").replaceChildren(); $("#log").replaceChildren();
  chron.lastTurn = null;
  $("#gameover").classList.add("hidden");
}

/** The seat this browser plays in a game (it holds that seat's token), or null. */
function playingSeat(g) {
  const t = tokens()[g] || {};
  const seats = Object.keys(t).map(Number).filter((n) => !isNaN(n));
  return seats.length ? seats[0] : null;
}

/** While this browser plays a seat of an unfinished game, it is locked to that player's view. */
function isLocked() {
  const seat = playingSeat(S.game);
  if (seat == null || S.unlocked?.[S.game]) return false;
  const st = S.lobby?.status;
  return st !== "finished" && st !== "error";
}

/** How this browser proves it may watch: the host key, or (for a player) the seat token. */
function authQS() {
  const seat = playingSeat(S.game);
  const tok = seat != null ? myToken(S.game, seat) : null;
  const useToken = tok && (!S.key || (isLocked() && S.lobby && S.lobby.status !== "lobby"));
  return useToken ? `token=${encodeURIComponent(tok)}` : `key=${encodeURIComponent(S.key || "")}`;
}

async function poll() {
  clearTimeout(S.timer);
  try {
    const j = await api("GET", `/api/games/${S.game}/view?${authQS()}&perspective=${S.p}&since=${S.since}&log_since=${S.logSince}`);
    onLive(j);
  } catch (e) {
    $("#turnmark").textContent = "Cannot load game: " + e.message;
  }
  S.timer = setTimeout(poll, 220);
}

const seatOf = (i) => S.seats[i];
const seatByPid = (pid) => S.seats.find((s) => s.player_id === pid);
const seatName = (i) => (i < 0 ? "The game" : (S.seats[i]?.name || "Seat " + i));
const seatColor = (i) => `var(--s${((i % 6) + 6) % 6})`;
const pidColor = (pid) => { const s = seatByPid(pid); return s ? seatColor(s.seat) : "var(--gilt)"; };
const playerName = (pid) => S.shown?.players.find((p) => p.id === pid)?.name || seatByPid(pid)?.name || pid;
const kindLabel = (k) => (k === "builtin_ai" ? "Built-in AI" : k === "human" ? "Human" : "AI agent");

function onLive(j) {
  const lobby = j.lobby;
  S.lobby = lobby; S.seats = lobby.seats; S.pending = j.pending_decisions || [];
  S.timelineSize = j.timeline_size || 0;
  renderTopbar(lobby);
  renderJoin(lobby);
  if (j.state) {
    learn(j.state);
    S.liveState = j.state;
  }
  // feeds first (so names are known), then the board
  const acts = j.activity || [];
  for (const a of acts) S.since = Math.max(S.since, a.seq);
  const logs = j.log_entries || [];
  if (j.log_next != null) S.logSince = j.log_next;
  for (const e of logs) appendLog(e);
  const events = narrate(acts, logs);
  // the first load of a game in progress fills the chronicle quietly; only what happens from now on is announced
  const first = !S.shown;
  for (const ev of events) chron.add(ev, first);
  if (!replay.on) {
    if (j.state) {
      const prev = S.shown;
      renderBoard(j.state, { animate: !!prev });
      if (prev) diffEffects(prev, j.state, true);
    }
    if (!first) for (const ev of events) if (ev.banner) announcer.push(ev);
    if (!first) for (const ev of events) for (const id of ev.flash || []) { const e = els.get(id); if (e) { e.classList.remove("flash"); void e.offsetWidth; e.classList.add("flash"); setTimeout(() => e.classList.remove("flash"), 1300); } }
  }
  renderWaiting(S.pending);
  renderMine(j);
  timelineUI.liveTick();
  const hasMyDecision = S.pending.some((d) => d.seat === playingSeat(S.game));
  if (!j.state) {
    if (lobby.status === "error" && lobby.error) {
      setText($("#turnmark"), "Error: " + lobby.error);
    } else if (lobby.compile_progress?.message && !hasMyDecision) {
      setText($("#turnmark"), lobby.compile_progress.message);
    }
  }
  if (window.parent && window.parent !== window) {
    try {
      window.parent.postMessage({
        type: "mtg-arena:live-status",
        gameId: lobby.game_id,
        status: lobby.status,
        error: lobby.error || null,
        hasState: Boolean(j.state),
        hasDecision: hasMyDecision,
        compileProgress: lobby.compile_progress || null,
      }, location.origin);
    } catch {}
  }
  if (S.pendingReplay && S.timelineSize > 0) {
    const pr = S.pendingReplay; S.pendingReplay = false;
    if (pr === true) startReplay(0, true); else startReplay(pr.at, !!pr.play);
  }
}

function learn(state) {
  for (const p of state.players) {
    for (const z of ["battlefield", "hand", "graveyard", "command_zone", "known_hand_cards"]) {
      for (const c of p[z] || []) if (!c.hidden) known.set(c.id, { ...(known.get(c.id) || {}), ...c });
    }
    for (const c of p.exile || []) if (!c.hidden && !known.has(c.id)) known.set(c.id, c);
  }
}

// ================================================================ top bar, join prompts

function renderTopbar(lobby) {
  setText($("#gb-id"), lobby.game_id + " · " + lobby.format + (lobby.origin ? " · " + lobby.origin.replace(/ \(.*\)$/, "") : ""));
  $("#gb-id").title = lobby.origin || "";
  // only the host can start games from this one
  $("#btn-rematch").classList.toggle("hidden", !S.key || lobby.status === "lobby");
  $("#btn-rematch").classList.toggle("primary", lobby.status === "finished" || lobby.status === "error");
  $("#btn-close").classList.toggle("hidden", !S.key);
  $("#dl-record").classList.toggle("hidden", !S.key);
  // only the host sets the pace, and only where the built-in AI plays
  const fs = $("#forge-speed");
  $("#forge-ctl").classList.toggle("hidden", !S.key || lobby.status === "finished" || lobby.status === "error" || lobby.forge_ai_delay_ms == null || !lobby.seats.some((s) => s.controller === "builtin_ai"));
  if (document.activeElement !== fs && !S.settingPace) showForgeSpeed(lobby.forge_ai_delay_ms);
  const mySeat = playingSeat(S.game);
  // the seat this browser plays can concede while the game runs (and that player is still in it)
  const cb = $("#btn-concede");
  const lost = !!S.shown?.players?.find((p) => p.is_you)?.has_lost;
  const canConcede = mySeat != null && !!myToken(S.game, mySeat) && lobby.status === "running" && !lost;
  if (!canConcede || cb.dataset.game !== S.game) { cb.disabled = false; setText(cb, "⚐ Concede"); cb.dataset.game = S.game; }
  cb.classList.toggle("hidden", !canConcede);
  const st = $("#gb-status");
  setText(st, lobby.status + (lobby.winner ? " — " + lobby.winner + " won" : ""));
  st.className = "plaque " + lobby.status;
  const sel = $("#perspective");
  const locked = isLocked();
  const me = playingSeat(S.game);
  $("#persp-ctl").classList.toggle("hidden", locked);
  const pl = $("#gb-playing");
  pl.classList.toggle("hidden", !locked);
  if (locked) setText(pl, `Playing as ${lobby.seats[me]?.name || "seat " + me}`);
  pl.title = "You are playing this seat, so you only see what that player can see. The other hands are revealed when the game ends.";
  const canAll = !!S.key || lobby.status === "finished" || lobby.status === "error";
  const opts = [...(canAll ? [["all", "Everything (all hands)"]] : []), ...lobby.seats.map((s) => [String(s.seat), s.seat === me ? `${s.name}'s eyes (you)` : `${s.name}'s eyes`])];
  const sig = opts.map((o) => o.join(":")).join("|");
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(...opts.map(([v, t]) => { const o = el("option"); o.value = v; o.textContent = t; return o; }));
    sel.onchange = () => { (S.unlocked = S.unlocked || {})[S.game] = true; location.hash = `game=${S.game}${S.key ? "&key=" + S.key : ""}&p=${sel.value}`; };
  }
  sel.value = String(S.p);
}

function renderJoin(lobby) {
  const jp = $("#joinpanel");
  if (lobby.status !== "lobby") { jp.classList.add("hidden"); return; }
  jp.classList.remove("hidden");
  const uni = $("#universal");
  if (lobby.universal_prompt) {
    uni.classList.remove("hidden");
    if (uni.dataset.txt !== lobby.universal_prompt) {
      uni.dataset.txt = lobby.universal_prompt;
      uni.innerHTML = `<b>Universal prompt</b> — works for any agent; it takes the first free agent seat.<pre>${esc(lobby.universal_prompt)}</pre>`;
      const b = el("button", "btn primary", "Copy universal prompt");
      b.onclick = () => copyText(lobby.universal_prompt, b);
      uni.append(b);
    }
  } else uni.classList.add("hidden");
  const box = $("#prompts");
  const sig = lobby.seats.map((s) => s.joined + ":" + !!myToken(S.game, s.seat)).join();
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.replaceChildren(...lobby.seats.map((s) => {
    const c = el("div", "prompt-card");
    if (s.controller === "builtin_ai") { c.innerHTML = `<b>Seat ${s.seat}</b> — ${esc(s.deck.name)} — played by the built-in AI`; return c; }
    if (s.controller === "human") {
      c.innerHTML = `<b>Seat ${s.seat}</b> — ${esc(s.deck.name)} — human player ${s.joined ? `<span class="joined">✓ ${esc(s.name)}${myToken(S.game, s.seat) ? " (this browser)" : ""}</span>` : "<i>open</i>"}`;
      if (s.joined && myToken(S.game, s.seat)) {
        const link = window.arena ? window.arena.link(`game=${S.game}&p=${s.seat}&t=${myToken(S.game, s.seat)}`, S.game) : `${location.origin}/#game=${S.game}&p=${s.seat}&t=${myToken(S.game, s.seat)}`;
        const b = el("button", "btn small takeseat", "Copy player link (to play this seat from another browser)");
        b.onclick = () => copyText(link, b);
        c.append(el("div"), b);
      }
      if (!s.joined && S.key) {
        const b = el("button", "btn primary takeseat", "Play this seat here");
        b.onclick = () => takeSeat(s.seat);
        c.append(el("div", "", ""), b);
      }
      if (!s.joined && s.invite_url) {
        const b = el("button", "btn small takeseat", "Copy invite link (to play this seat from another computer)");
        b.onclick = () => copyText(s.invite_url, b);
        c.append(el("div"), b);
      }
      return c;
    }
    c.innerHTML = `<b>Seat ${s.seat}</b> — ${esc(s.deck.name)} ${s.joined ? `<span class="joined">✓ taken by ${esc(s.name)}</span>` : "<i>open</i>"}
      ${s.deck.missing_cards.length ? `<div class="msg err">Unknown cards left out: ${esc(s.deck.missing_cards.join(", "))}</div>` : ""}
      <pre>${esc(s.join_prompt)}</pre>`;
    const b = el("button", "btn small", "Copy prompt");
    b.onclick = () => copyText(s.join_prompt, b);
    c.append(b);
    return c;
  }));
}

// ================================================================ text: names instead of ids

const ID_RE = /(\s\d+\/\d+)?\s*\[?\s*\((c\d+)(?:,[^)]*)?\)\]?/g;

/** Plain text with card/player ids removed: "Cast Lightning Bolt (c55)" → "Cast Lightning Bolt". */
function plain(t) {
  return String(t ?? "").replace(ID_RE, "").replace(/\s*\((p|s)\d+\)/g, "").replace(/\[|\]/g, "").replace(/\s+([,.;:])/g, "$1").trim();
}

/** HTML with card names as hoverable references and player names in their colours. */
function rich(t) {
  t = String(t ?? "");
  let out = "", last = 0, m;
  ID_RE.lastIndex = 0;
  while ((m = ID_RE.exec(t))) {
    const id = m[2];
    let before = t.slice(last, m.index);
    const name = known.get(id)?.name;
    let chip;
    if (name && before.replace(/\[\s*$/, "").endsWith(name)) {
      before = before.replace(/\[\s*$/, "");
      before = before.slice(0, before.length - name.length);
      chip = `<span class="cref" data-ref="${id}">${esc(name)}</span>`;
    } else {
      chip = name ? ` <span class="cref" data-ref="${id}">(${esc(name)})</span>` : "";
    }
    out += players(esc(before.replace(/\[\s*$/, ""))) + chip;
    last = ID_RE.lastIndex;
  }
  out += players(esc(t.slice(last)));
  return out.replace(/\s*\((p|s)\d+\)/g, "").replace(/\]/g, "");
}

/** Reasoning written by an agent: turn any raw ids it used into names. */
function richReasoning(t) {
  let h = esc(String(t).replace(/\s*\(s\d+\)/g, ""));
  h = h.replace(/\b(c\d+)\b/g, (all, id) => { const n = known.get(id)?.name; return n ? `<span class="cref" data-ref="${id}">${esc(n)}</span>` : all; });
  h = h.replace(/\bp(\d+)\b/g, (all, n) => { const pl = S.shown?.players.find((p) => p.id === "p" + n); return pl ? esc(pl.name) : all; });
  return players(h);
}

function players(h) {
  for (const s of S.seats) {
    if (!s.name || s.name.length < 2) continue;
    const re = new RegExp(`(^|[^\\w>])(${s.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=$|[^\\w<])`, "g");
    h = h.replace(re, `$1<span class="pref" style="--sc:${seatColor(s.seat)}">$2</span>`);
  }
  return h;
}

function manaHTML(cost) {
  return esc(cost || "").replace(/\{([^}]+)\}/g, (a, s) => {
    const k = /^[WUBRGC]$/.test(s) ? s : "N";
    return `<span class="mana ${k}">${s.length > 2 ? s.slice(0, 2) : s}</span>`;
  });
}

// ================================================================ narration: what happened, in words

const DECISION_WORDS = {
  priority: "considering a play", choose: "making a choice", number: "choosing a number",
  declare_attackers: "planning an attack", declare_blockers: "choosing blockers",
  assign_amounts: "assigning damage", order: "putting things in order", text: "naming something",
};

/**
 * Seats whose own answers (with their reasoning) reach this viewer. Their moves are narrated from those answers;
 * everyone else's (the built-in AI, or other seats when watching through one player's eyes) from the game log.
 */
function answeredSeats() {
  const out = new Set();
  for (const s of S.seats) if (s.controller !== "builtin_ai" && (S.p === "all" || String(s.seat) === String(S.p))) out.add(s.seat);
  return out;
}

/** Turns new activity entries and game-log lines into narrated events for the chronicle and announcer. */
function narrate(acts, logs) {
  const covered = answeredSeats();
  const out = [];
  for (const a of acts) {
    if (a.kind === "decision") continue;
    if (a.kind === "answer") { const ev = narrateAnswer(a); if (ev) out.push(ev); continue; }
    if (a.kind === "auto") {
      if (/^Passed priority/.test(a.text)) continue;
      // "auto-tapped X, Y to pay mana": the tapped cards light up briefly on the table
      const tapped = /^auto-tapped/.test(a.text) ? [...a.text.matchAll(/\((c\d+)\)/g)].map((m) => m[1]) : [];
      out.push({ seat: a.seat, html: rich(a.text), minor: true, time: a.time, flash: tapped });
      continue;
    }
    out.push({ seat: a.seat, info: true, html: rich(a.text), time: a.time });
  }
  for (const e of logs) {
    const ev = narrateLog(e, covered);
    if (ev) out.push(ev);
  }
  return out;
}

function narrateAnswer(a) {
  const t = a.text || "", dt = a.decision_type, who = seatName(a.seat);
  const ev = { seat: a.seat, time: a.time, reasoning: a.reasoning, cards: [] };
  const ids = [...t.matchAll(/\((c\d+)/g)].map((m) => m[1]);
  let m;
  if (dt === "priority" || /^(Cast|Play land|Activate|Pass priority)/.test(t)) {
    if (/^Pass priority/.test(t)) {
      if (!a.reasoning) return null;
      return { ...ev, html: "passes", minor: true, banner: false };
    }
    if ((m = t.match(/^Play land (.+?) \((c\d+)\)/))) return { ...ev, title: `plays ${m[1]}`, html: `plays ${rich(m[1] + " (" + m[2] + ")")}`, cards: [m[2]], banner: true };
    if ((m = t.match(/^Cast (.+?) \((c\d+)\)(?: for (\S+))?(.*)$/))) {
      const how = (m[4] || "").match(/\[(.+)\]/);
      return { ...ev, title: `casts ${m[1]}`, sub: (m[3] ? "paying " + m[3] : "") + (how ? " · " + plain(how[1]) : ""), subHTML: (m[3] ? "paying " + manaHTML(m[3]) : "") + (how ? " · " + esc(plain(how[1])) : ""), html: `casts ${rich(m[1] + " (" + m[2] + ")")}`, cards: [m[2]], banner: true };
    }
    if ((m = t.match(/^Activate (.+?) \((c\d+)\):?\s*(.*)$/))) return { ...ev, title: `activates ${m[1]}`, sub: plain(m[3]), html: `activates ${rich(m[1] + " (" + m[2] + ")")}<span class="dim"> — ${esc(plain(m[3]))}</span>`, cards: [m[2]], banner: true };
  }
  if (dt === "declare_attackers" || /^attacks:|^no attack/.test(t)) {
    if (/^no attack/.test(t)) return { ...ev, title: "does not attack", html: "does not attack", banner: !!a.reasoning, minor: !a.reasoning };
    const pairs = t.replace(/^attacks:\s*/, "").split(/,\s*(?=[^,]*→)/).map((s) => s.split("→").map((x) => x.trim()));
    const attackers = pairs.map((p) => plain(p[0]));
    const targets = [...new Set(pairs.map((p) => plain(p[1] || "")))].filter(Boolean);
    return { ...ev, title: `attacks with ${listWords(attackers)}`, sub: targets.length ? "→ " + targets.join(", ") : "", html: `attacks: ${pairs.map((p) => rich(p[0]) + " → " + rich(p[1] || "")).join(", ")}`, cards: ids, banner: true };
  }
  if (dt === "declare_blockers" || / blocks /.test(t) || /^no blocks/.test(t)) {
    if (/^no blocks/.test(t)) return { ...ev, title: "does not block", html: "does not block", banner: !!a.reasoning, minor: !a.reasoning };
    const blocks = t.split(/,\s*(?=[^,]* blocks )/).map((s) => plain(s));
    return { ...ev, title: "blocks", sub: blocks.join("; "), html: "blocks: " + t.split(/,\s*(?=[^,]* blocks )/).map(rich).join("; "), cards: ids, banner: true };
  }
  if ((m = t.match(/^Press '(.+?)'/))) {
    const b = m[1].toLowerCase();
    const map = { keep: "keeps their opening hand", mulligan: "takes a mulligan", play: "chooses to play first", draw: "chooses to draw first" };
    if (map[b]) return { ...ev, title: map[b], html: map[b], banner: true };
    const ctx = promptContext(a.prompt);
    return { ...ev, title: `answers “${m[1]}”`, sub: ctx, html: `answers “${esc(m[1])}”${ctx ? `<span class="dim"> — ${rich(a.prompt.split("|")[0])}</span>` : ""}`, banner: !!a.reasoning, minor: !a.reasoning };
  }
  if (/^Press (OK|Cancel)/.test(t)) {
    if (!a.reasoning) return null;
    return { ...ev, html: plain(t).replace(/^Press /, "presses "), minor: true };
  }
  if (dt === "number" || /^chose \d+/.test(t)) {
    const ctx = promptContext(a.prompt);
    return { ...ev, title: t.replace(/^chose/, "chooses"), sub: ctx, html: `${esc(t.replace(/^chose/, "chooses"))}${ctx ? `<span class="dim"> — ${esc(ctx)}</span>` : ""}`, banner: !!a.reasoning || /X/.test(ctx), minor: !a.reasoning };
  }
  if (dt === "order" || dt === "assign_amounts") return { ...ev, html: (dt === "order" ? "orders: " : "assigns ") + rich(t), minor: true, banner: !!a.reasoning };
  // a choice: targets, modes, cards…
  const ctx = promptContext(a.prompt);
  const what = plain(t).replace(/^Stack item:\s*/, "");
  const verb = /discard/i.test(a.prompt || "") ? "discards" : /sacrifice/i.test(a.prompt || "") ? "sacrifices" : /target/i.test(a.prompt || "") ? "targets" : "chooses";
  return { ...ev, title: `${verb} ${shorten(what, 70)}`, sub: ctx, html: `${verb} ${rich(t.replace(/^Stack item:\s*/, ""))}${ctx ? `<span class="dim"> — ${esc(ctx)}</span>` : ""}`, cards: ids, banner: true };
}

function promptContext(p) {
  if (!p) return "";
  const parts = p.split("|").map((x) => x.trim()).filter(Boolean);
  let s = parts.length > 1 ? parts[0] + ": " + parts[1] : parts[0];
  s = plain(s).replace(/^You have priority\..*/, "");
  return shorten(s, 120);
}
const shorten = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
function listWords(a) { return a.length <= 1 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]; }

/** Which seat a log line is about, from the player name it starts with. */
function actorOf(text) {
  let best = null;
  for (const s of S.seats) if (s.name && text.startsWith(s.name + " ") && (!best || s.name.length > best.name.length)) best = s;
  return best;
}

/**
 * Following chains of effects: each log line remembers what most recently started something (a spell, an ability,
 * an attack, a resolution), so triggers are told as caused by it and the results of a resolving spell or ability
 * (damage, life, cards moving) are nested under it in the chronicle.
 */
const chain = { cause: null, resolving: null };

function narrateLog(e, covered) {
  const t = e.text || "";
  if (e.type === "mana") return null;
  if (e.type === "turn") {
    chain.cause = chain.resolving = null;
    // "Turn 7 (Name)" → "Round 2 · Name's turn": a round is every player taking a turn
    const who = (t.match(/\(([^()]*)\)\s*$/) || [])[1];
    return { turnHead: e.round && who ? `Round ${e.round} · ${who}'s turn` : plain(t), turnKey: t, time: Date.now() };
  }
  if (e.type === "land" && /^\S.* picked \{/.test(t)) return null; // a mana colour choice, logged as a land play
  const actor = actorOf(t);
  const forge = actor && !covered.has(actor.seat); // this seat's moves are told from the log
  const ids = [...t.matchAll(/\((c\d+)/g)].map((m) => m[1]);
  if (e.type === "stack_add" && actor && / triggered /.test(t)) {
    // a triggered ability: told for every player (nobody chose it), as caused by what came just before
    const body = t.slice(actor.name.length + 1).replace(/^triggered /, "");
    const because = chain.resolving || chain.cause;
    const ev = { seat: actor.seat, html: `⚡ triggers ${rich(body)}` + (because ? `<span class="because"> — because ${because.html}</span>` : ""), cards: ids, time: Date.now(), minor: true, chain: 1, title: "triggers " + shorten(plain(body), 70) };
    return ev;
  }
  if (e.type === "stack_resolve") {
    // "Source (c12) - effect" / "Spell name - Creature 2 / 2" / "trigger text [Card: Source (c12)]"
    // (a trigger's "[Card: …]" names what set it off, not its source: it is dropped)
    const what = t.replace(/\s*\[Card:[\s\S]*$/, "").trim();
    const html = rich(shorten(what, 160));
    const name = what.split(" - ")[0].replace(/:.*$/, "");
    chain.resolving = { html: `${rich(shorten(name, 70))} resolved` };
    return { seat: -1, html: `✓ resolves: ${html}`, minor: true, event: true, resolve: true, time: Date.now(), cards: ids };
  }
  if (e.type === "stack_add" || e.type === "land") {
    chain.resolving = null;
    chain.cause = { html: `${actor ? esc(actor.name) + " " : ""}${rich(shorten(t.slice(actor ? actor.name.length + 1 : 0).replace(/ targeting .*/, ""), 70))}` };
    if (!forge) return null; // already narrated from the player's own answer, with its reasoning
    const ids = [...t.matchAll(/\((c\d+)/g)].map((m) => m[1]);
    const body = t.slice(actor.name.length + 1);
    let title = plain(body).replace(/^cast /, "casts ").replace(/^played /, "plays ").replace(/^activated /, "activates ").replace(/^triggered /, "triggers ");
    const tg = title.match(/^(.*?) targeting (.*)$/);
    const ev = { seat: actor.seat, html: rich(body), cards: ids, time: Date.now(), banner: !/^triggers/.test(title) };
    if (tg) { ev.title = shorten(tg[1], 60); ev.sub = "targeting " + shorten(tg[2], 90); } else ev.title = shorten(title, 70);
    if (/^triggers/.test(title)) ev.minor = true;
    return ev;
  }
  if (e.type === "combat") {
    chain.resolving = null;
    if (/assigned .* to attack/.test(t)) chain.cause = { html: "of the attack" };
    if (forge && /assigned .* to attack/.test(t)) {
      const m = t.match(/assigned (.*) to attack (.*)\.?$/);
      return { seat: actor.seat, title: "attacks with " + shorten(plain(m ? m[1] : t), 60), sub: m ? "→ " + plain(m[2]).replace(/\.$/, "") : "", html: rich(t.slice(actor.name.length + 1)), cards: [...t.matchAll(/\((c\d+)/g)].map((x) => x[1]), banner: true, time: Date.now() };
    }
    if (forge && /blocked|didn't block/.test(t) && !/didn't block/.test(t)) {
      return { seat: actor.seat, html: rich(t.slice(actor.name.length + 1)), minor: true, time: Date.now() };
    }
    return null;
  }
  if (e.type === "damage" || e.type === "zone_change" || e.type === "life" || e.type === "game_outcome") {
    // results of a resolving spell or ability sit under it
    const nest = chain.resolving && e.type !== "game_outcome" ? 1 : 0;
    // a closing summary that counts turns its own way is left out; the closing table gives the rounds
    if (e.type === "game_outcome" && /^(Turn \d+|Match Duration\b.*)$/i.test(t.trim())) return null;
    if (/^Send countered spell/.test(t)) return { seat: -1, html: "A spell was countered.", minor: true, event: true, time: Date.now(), chain: nest };
    return { seat: actor ? actor.seat : -1, html: rich(t), minor: true, event: true, time: Date.now(), chain: nest };
  }
  return null;
}

// ================================================================ chronicle

const chron = {
  lastTurn: null,
  add(ev, quiet) {
    const box = $("#chron");
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
    if (ev.turnHead) {
      const key = ev.turnKey || ev.turnHead;
      if (this.lastTurn === key) return;
      this.lastTurn = key;
      // a turn in which nothing worth telling happened leaves no empty heading behind
      if (box.lastElementChild?.classList.contains("turnhead")) box.lastElementChild.remove();
      box.append(el("div", "turnhead", esc(ev.turnHead)));
    } else {
      const d = el("div", "ce" + (ev.minor ? " minor" : "") + (ev.info ? " info" : "") + (ev.chain ? " chained" : "") + (ev.resolve ? " resolve" : "") + (quiet ? "" : " newest"));
      if (ev.seat >= 0) d.style.setProperty("--sc", seatColor(ev.seat));
      const time = ev.time ? new Date(ev.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
      const who = ev.seat >= 0 && !ev.event ? `<span class="who">${esc(seatName(ev.seat))}</span>` : "";
      d.innerHTML = `<span class="when">${time}</span>${who}<span class="what">${ev.html || esc(ev.title || "")}</span>` +
        (ev.reasoning ? `<div class="why">${richReasoning(ev.reasoning)}</div>` : "");
      box.append(d);
      setTimeout(() => d.classList.remove("newest"), 1300);
    }
    while (box.children.length > 900) box.firstChild.remove();
    if (atBottom || quiet) box.scrollTop = box.scrollHeight;
  },
};

function appendLog(e) {
  const box = $("#log");
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  box.append(el("div", "logline t-" + e.type, rich(e.text)));
  while (box.children.length > 1500) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// pointing at a card name anywhere lights that card up on the table; clicking the name shows the card
document.addEventListener("mouseover", (e) => {
  const r = e.target.closest && e.target.closest(".cref");
  if (!r) return;
  const id = r.dataset.ref;
  els.get(id)?.classList.add("spot");
  r.addEventListener("mouseleave", () => els.get(id)?.classList.remove("spot"), { once: true });
});
document.addEventListener("click", (e) => {
  const r = e.target.closest && e.target.closest(".cref");
  const c = r && known.get(r.dataset.ref);
  if (c && !isBack(c)) showPreview(c, e, "", r);
});
// the card shown stays until a click elsewhere (or Escape)
document.addEventListener("mousedown", (e) => { if (!(e.target.closest && e.target.closest(".card, .cref, .fnote, #preview"))) hidePreview(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hidePreview(); });

// ================================================================ cards

/** All card elements on the board, by card id (or a synthetic key for abilities and hidden cards). */
const els = new Map();
const faceSig = new Map();
const seatEls = new Map();

function imgUrl(c) {
  // the host sends each card's picture (Scryfall); anything else is looked up on Scryfall by name
  if (c.img) return c.img;
  const name = c.real_name || c.name;
  return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}&format=image&version=normal${c.set ? "&set=" + encodeURIComponent(c.set) : ""}`;
}

function colorClass(c) {
  const t = c.type || "";
  if (/\bLand\b/.test(t)) return "fc-L";
  const cols = new Set((c.mana_cost || "").match(/[WUBRG]/g) || []);
  if (cols.size > 1) return "fc-M";
  if (cols.size === 1) return "fc-" + [...cols][0];
  if (/Artifact/.test(t)) return "fc-A";
  return "fc-C";
}
function typeGlyph(t) {
  t = t || "";
  if (/Planeswalker/.test(t)) return "✶";
  if (/Creature/.test(t)) return "⚔";
  if (/Land/.test(t)) return "⛰";
  if (/Instant/.test(t)) return "ϟ";
  if (/Sorcery/.test(t)) return "✺";
  if (/Enchantment/.test(t)) return "❂";
  if (/Artifact/.test(t)) return "⚙";
  if (/Battle/.test(t)) return "⚑";
  return "✦";
}

function frameHTML(c) {
  return `<div class="frame ${colorClass(c)}"><div class="fname"><span>${esc(c.real_name || c.name || "Card")}</span><span class="fcost">${esc(c.mana_cost || "")}</span></div>
    <div class="fart">${typeGlyph(c.type)}</div><div class="ftype">${esc(c.type || "")}</div><div class="ftext">${esc((c.text || "").slice(0, 220))}</div></div>`;
}

function isBack(c) { return !c || c.hidden || (c.face_down && !c.real_name); }

/** Fills a .face element with the card's picture (or a drawn frame when no art is available). */
function fillFace(face, c) {
  if (isBack(c)) { face.innerHTML = `<div class="cardback"></div>`; return; }
  const url = imgUrl(c);
  // the drawn frame sits underneath, so a card is readable while its art loads (or if it has none)
  face.innerHTML = frameHTML(c);
  if (settings.images && !noArt.has(url)) {
    const img = new Image();
    img.alt = c.name; img.decoding = "async"; img.draggable = false;
    img.className = "art";
    img.onerror = () => { noArt.add(url); img.remove(); };
    img.src = url;
    face.append(img);
  }
}

function counterLabel(k, v) {
  const n = k.replace("P1P1", "+1/+1").replace("M1M1", "-1/-1").replace(/_/g, " ");
  return `${v > 1 || /\//.test(n) ? v + "× " : ""}${n.toLowerCase()}`;
}

function badgesHTML(c) {
  if (isBack(c)) return "";
  let h = "";
  if (c.power != null && c.toughness != null) h += `<span class="b-pt">${c.power}/${c.toughness}</span>`;
  else if (c.loyalty != null) h += `<span class="b-loy">${c.loyalty}</span>`;
  else if (c.defense != null) h += `<span class="b-loy">${c.defense}</span>`;
  if (c.counters) {
    const items = Object.entries(c.counters).filter(([k]) => !(c.loyalty != null && /LOYALTY/i.test(k)));
    if (items.length) h += `<div class="b-ctr">${items.map(([k, v]) => `<span class="${/M1M1/.test(k) ? "neg" : ""}">${esc(counterLabel(k, v))}</span>`).join("")}</div>`;
  }
  if (c.damage) h += `<span class="b-dmg">−${c.damage}</span>`;
  if (c.token) h += `<span class="b-tok">TOKEN</span>`;
  if (c.commander) h += `<span class="b-cmd" title="Commander">♛</span>`;
  if (c.summoning_sick) h += `<span class="b-sick">Zz</span>`;
  return h;
}

function cardEl(key, c) {
  let d = els.get(key);
  if (!d) {
    d = el("div", "card");
    d.dataset.id = key;
    d.innerHTML = `<div class="face"></div><div class="badges"></div>`;
    // one click shows the card in full; a double click does what the card can do for the open decision
    d.onclick = (e) => { e.stopPropagation(); const cc = d._card; if (cc && !isBack(cc)) showPreview(cc, e, actionHint(d.dataset.stack && mine.refs.has(d.dataset.stack) ? d.dataset.stack : key), d); };
    d.ondblclick = (e) => { e.stopPropagation(); clickCard(d.dataset.stack && mine.refs.has(d.dataset.stack) ? d.dataset.stack : key, d); };
    els.set(key, d);
  }
  d._card = c;
  const fs = [c.name, c.real_name, c.face_down, c.hidden, settings.images, c.set, c.img].join("|");
  if (faceSig.get(key) !== fs) { faceSig.set(key, fs); fillFace(d.firstElementChild, c); }
  setHTML(d.children[1], badgesHTML(c));
  d.classList.toggle("tapped", !!c.tapped);
  d.classList.toggle("attacking", !!c.attacking);
  d.classList.toggle("blocking", !!c.blocking);
  d.classList.toggle("sick", !!c.summoning_sick);
  d.classList.toggle("phased", !!c.phased_out);
  return d;
}

// ================================================================ preview & popovers

let previewOwner = null;
function showPreview(c, e, hint, owner) {
  const p = $("#preview");
  previewOwner = owner || null;
  const name = c.real_name ? `${c.name} (really ${c.real_name})` : c.name;
  const pim = el("div", "pimg"); const f = el("div", "face"); f.style.cssText = "position:absolute;inset:0"; fillFace(f, c); pim.append(f);
  const extra = [];
  if (c.counters) extra.push("Counters: " + Object.entries(c.counters).map(([k, v]) => counterLabel(k, v)).join(", "));
  if (c.damage) extra.push(`Damage marked: ${c.damage}`);
  if (c.summoning_sick) extra.push("Zz Summoning sick: it came under its controller's control this turn, so it can't attack or use {T} abilities yet.");
  if (c.tapped) extra.push("Tapped (used this turn).");
  if (c.attacking) extra.push("Attacking.");
  if (c.blocking) extra.push("Blocking.");
  if (c.controller) extra.push("Controlled by " + playerName(c.controller) + (c.owner ? ", owned by " + playerName(c.owner) : ""));
  const txt = el("div", "ptext", `<b>${esc(name)}</b> ${manaHTML(c.mana_cost)}\n<i>${esc(c.type || "")}</i>${c.text ? "\n" + esc(c.text) : ""}${c.power != null ? `\n<b>${c.power}/${c.toughness}</b>` : ""}`);
  p.replaceChildren(pim, txt);
  if (extra.length) p.append(el("div", "pnote", esc(extra.join(" · "))));
  if (hint) p.append(el("div", "paction", esc(hint)));
  p.classList.remove("hidden"); movePreview(e);
}
function movePreview(e) {
  const p = $("#preview");
  if (p.classList.contains("hidden")) return;
  const w = p.offsetWidth || 310;
  const x = e.clientX + 24 + w > innerWidth ? e.clientX - w - 24 : e.clientX + 24;
  const y = Math.min(e.clientY - 60, innerHeight - p.offsetHeight - 8);
  p.style.left = Math.max(6, x) + "px"; p.style.top = Math.max(6, y) + "px";
}
function hidePreview() { $("#preview").classList.add("hidden"); previewOwner = null; }

/** Opens a pile (graveyard, exile, top of library) in a small window beside it; clicking the pile again closes it. */
function openPile(title, cards, anchor) {
  const pop = $("#popover");
  if (!pop.classList.contains("hidden") && pop._anchor === anchor) { pop.classList.add("hidden"); pop._anchor = null; return; }
  pop._anchor = anchor;
  pop.className = "popover parchment";
  const head = el("div", "phead", `<h3>${esc(title)} <span class="pcount">${cards.length} card${cards.length === 1 ? "" : "s"}</span></h3>`);
  const close = el("button", "btn small pclose", "Close");
  close.onclick = () => { pop.classList.add("hidden"); pop._anchor = null; };
  head.append(close);
  const grid = el("div", "pgrid");
  if (!cards.length) grid.append(el("div", "dim", "Empty."));
  [...cards].reverse().forEach((c0, i) => {
    const c = { ...(known.get(c0.id) || {}), ...c0 };
    const d = el("div", "card"); d.innerHTML = `<div class="face"></div><div class="badges"></div>`;
    fillFace(d.firstElementChild, c);
    if (!isBack(c)) d.onclick = (e) => showPreview(c, e, "", d);
    const cell = el("div", "pcell");
    cell.append(d, el("div", "pname-s", esc(i === 0 && cards.length > 1 ? "newest · " : "") + esc(isBack(c) ? "face down" : c.name || "")));
    grid.append(cell);
  });
  const cols = Math.max(2, Math.min(5, cards.length, Math.floor((innerWidth * 0.92 - 40) / 100)));
  grid.style.gridTemplateColumns = `repeat(${cols}, 92px)`;
  pop.replaceChildren(head, grid);
  // beside the pile: on whichever side has more room, level with it, kept inside the window
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight, m = 8;
  let left = r.left + r.width / 2 > innerWidth / 2 ? r.left - w - 10 : r.right + 10;
  left = Math.max(m, Math.min(left, innerWidth - w - m));
  const top = Math.max(m + 48, Math.min(r.top + r.height / 2 - h / 2, innerHeight - h - m));
  pop.style.left = left + "px"; pop.style.top = top + "px";
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#popover").classList.add("hidden"); });
document.addEventListener("mousedown", (e) => { const pop = $("#popover"); if (!pop.classList.contains("hidden") && !pop.contains(e.target) && !e.target.closest(".pile, .libcount")) pop.classList.add("hidden"); });

// ================================================================ the table

const PHASES = [
  ["untap", "Untap", "Untap step: the active player untaps their permanents.", 0, "Unt"],
  ["upkeep", "Upkeep", "Upkeep: abilities that happen \"at the beginning of your upkeep\" trigger.", 0, "Upk"],
  ["draw", "Draw", "Draw step: the active player draws a card.", 0, "Drw"],
  ["main1", "Main I", "First main phase: play a land, cast creatures and other spells.", 0, "M I"],
  ["beginning_of_combat", "Combat", "Beginning of combat: a last chance to act before attackers are chosen.", 1, "Cbt"],
  ["declare_attackers", "Attack", "Declare attackers: the active player sends creatures to attack.", 1, "Atk"],
  ["declare_blockers", "Block", "Declare blockers: the defending player chooses which creatures block.", 1, "Blk"],
  ["first_strike_damage", "First strike", "First-strike damage: creatures with first strike hit first.", 1, "1st"],
  ["combat_damage", "Damage", "Combat damage: unblocked attackers hit the player; blocked ones fight.", 1, "Dmg"],
  ["end_of_combat", "End combat", "End of combat.", 1, "EoC"],
  ["main2", "Main II", "Second main phase: play more spells after combat.", 0, "M II"],
  ["end_step", "End", "End step: abilities that happen \"at the beginning of the end step\" trigger.", 0, "End"],
  ["cleanup", "Cleanup", "Cleanup: discard down to seven cards; damage wears off.", 0, "Cln"],
];

function buildPhaseTrack() {
  const box = $("#phasetrack");
  box.replaceChildren(...PHASES.map(([id, label, tip, combat, short]) => {
    const d = el("span", "ph" + (combat ? " combat" : ""), `<span class="lng">${esc(label)}</span><span class="sht">${esc(short)}</span>`);
    d.dataset.ph = id; d.title = tip;
    return d;
  }));
}

function renderMidline(s) {
  const idx = PHASES.findIndex((p) => p[0] === s.phase);
  for (const d of $("#phasetrack").children) {
    const i = PHASES.findIndex((p) => p[0] === d.dataset.ph);
    d.classList.toggle("now", i === idx);
    d.classList.toggle("past", i < idx);
    if (d.dataset.ph === "first_strike_damage") d.classList.toggle("hidden", i !== idx);
  }
  fitMidline();
  const active = s.players.find((p) => p.id === s.active_player);
  const up = active && seatEls.get(active.id)?.pos === "top";
  if (!s.turn || !active) setHTML($("#turnmark"), `<span class="who">${s.game_over ? "Game over" : "The game is starting"}</span>`);
  else setHTML($("#turnmark"), `<span class="tn">ROUND</span>${s.round || s.turn}<span class="arrow" style="color:${pidColor(s.active_player)}">${up ? "▲" : "▼"}</span><span class="who">${esc(active.is_you ? "Your" : active.name + "'s")} turn</span>`);
  $("#turnmark").title = s.turn ? `Round ${s.round || s.turn}: one round is every player taking a turn (this is turn ${s.turn} of the game, counting each player's turn)` : "";
}

/** Players knocked out of a game still going: they leave the table and are listed on the strip across the middle. */
function renderOutList(gone) {
  const box = $("#outlist");
  box.classList.toggle("hidden", !gone.length);
  setHTML(box, gone.map((p) => `<span class="out" style="--sc:${pidColor(p.id)}">☠ ${esc(p.name)}</span>`).join(""));
  box.title = gone.map((p) => p.name + ": knocked out" + (p.out_in_round ? " in round " + p.out_in_round : "") + (p.out_reason ? " (" + p.out_reason + ")" : "")).join("\n");
}

/** Short step names when the full ones don't fit beside the turn marker (and the quick buttons). */
function fitMidline() {
  const track = $("#phasetrack");
  const mid = $("#midline");
  track.classList.remove("compact"); mid.classList.remove("tight");
  if (track.scrollWidth > track.clientWidth + 1) track.classList.add("compact");
  if (track.scrollWidth > track.clientWidth + 1) mid.classList.add("tight");
}

/**
 * Where each player sits: the watched player at the bottom, opponents across the table. Players knocked out leave
 * the table while the game goes on (they are listed on the strip across the middle), so the boards still playing
 * get the room; once the game is over everyone is back, as nameplates. The bottom row is the watched player's own
 * until more than three opponents are left: then the overflow sits beside them.
 */
function arrange(s) {
  let ps = [...s.players];
  let me = s.you;
  if (!me) {
    const mineSeat = S.seats.find((x) => myToken(S.game, x.seat));
    me = mineSeat?.player_id || ps[0]?.id;
  }
  const i = Math.max(0, ps.findIndex((p) => p.id === me));
  ps = [...ps.slice(i), ...ps.slice(0, i)]; // turn order starting with the watched player
  const over = !!s.game_over;
  const gone = over ? [] : ps.filter((p) => p.has_lost);
  const shown = over ? ps : ps.filter((p) => !p.has_lost);
  if (!shown.length) return { top: [], bottom: ps.slice(0, 1), gone: [] };
  // (a watched player who was knocked out: the next player still in takes the bottom)
  const others = shown.slice(1);
  const nTop = others.length <= 3 ? others.length : Math.ceil((others.length + 1) / 2);
  const nBesideMe = others.length - nTop;
  const bottom = [shown[0], ...others.slice(0, nBesideMe)];
  const top = others.slice(nBesideMe).reverse(); // across the table, the next player sits on your left
  return { top, bottom, gone };
}

function buildSeat(pid) {
  const d = el("div", "seat");
  d.dataset.pid = pid;
  d.innerHTML = `
    <div class="a-front rowc"><span class="zonetag">Creatures</span></div>
    <div class="a-mid rowc"><span class="zonetag">Other permanents</span></div>
    <div class="a-back rowc"><span class="zonetag">Lands</span></div>
    <div class="a-hand"><div class="hand-cards"></div><span class="handcount"></span><button class="btn small handbtn hidden" title="Read the whole hand: every card at once, large, with its full text">⤢</button></div>
    <div class="a-plate"><div class="plate"><div class="life">–</div><div class="pinfo"><div class="pname"></div><div class="pmeta"></div><div class="pstats"></div><div class="effects peffects"></div></div><div class="status hidden"></div><div class="speech"></div></div></div>
    <div class="a-gy"><div class="pile gy emptyp" title="Graveyard (click to look through it)"><span class="plabel"><small>Graveyard</small><b>0</b></span></div></div>
    <div class="a-cz"><div class="czslot"><div class="pile cz emptyp"><span class="czhint"></span><span class="plabel"><small>Commander</small></span></div><div class="libcount" title="Cards left in the library"><span class="minideck"></span><b>0</b> <small>in library</small></div></div></div>
    <div class="a-exile"><div class="pile ex emptyp" title="Exile (click to look through it)"><span class="plabel"><small>Exile</small><b>0</b></span></div></div>`;
  const rec = {
    root: d, pos: null,
    front: $(".a-front", d), others: $(".a-mid", d), lands: $(".a-back", d), hand: $(".hand-cards", d), handcount: $(".handcount", d),
    cmd: $(".pile.cz", d), czslot: $(".czslot", d), czhint: $(".czhint", d), libcount: $(".libcount", d), plate: $(".plate", d), life: $(".life", d), pname: $(".pname", d), pmeta: $(".pmeta", d),
    pstats: $(".pstats", d), status: $(".status", d), speech: $(".speech", d), gy: $(".pile.gy", d), lib: $(".czslot", d), ex: $(".pile.ex", d),
    handArea: $(".a-hand", d), handbtn: $(".handbtn", d),
  };
  rec.handbtn.onclick = (e) => { e.stopPropagation(); if (handView.pid === pid) closeHandView(); else openHandView(pid); };
  rec.gy.onclick = () => { const p = S.shown?.players.find((x) => x.id === pid); if (p) openPile(`${p.name}'s graveyard`, p.graveyard || [], rec.gy); };
  rec.ex.onclick = () => { const p = S.shown?.players.find((x) => x.id === pid); if (p) openPile(`${p.name}'s exile`, p.exile || [], rec.ex); };
  rec.libcount.onclick = () => { const p = S.shown?.players.find((x) => x.id === pid); if (p?.library_top) openPile(`Top of ${p.name}'s library`, [p.library_top], rec.libcount); };
  // a player can be picked (as a target, or the player to attack) by clicking their nameplate
  rec.plate.ondblclick = () => clickCard(pid, rec.plate);
  rec.plate.onmouseenter = (e) => { const h = actionHint(pid); if (h) { rec.plate.title = h; } else rec.plate.removeAttribute("title"); void e; };
  seatEls.set(pid, rec);
  return rec;
}

const isLand = (c) => /\bLand\b/.test(c.type || "") && !/Creature/.test(c.type || "");
const isFront = (c) => /Creature|Planeswalker|Battle/.test(c.type || "");
const isEffect = (c) => !c.commander && (/'s Effect$|Effect$|^Emblem/.test(c.name || "") || (c.type || "") === "" || /Effect|Emblem/.test(c.type || ""));
const idNum = (id) => parseInt(String(id).replace(/\D/g, ""), 10) || 0;
const groupKey = (c) => (c.counters || c.damage || c.attacking || c.blocking || c.attached_to ? null : [c.name, c.tapped, c.power, c.toughness, c.summoning_sick, c.face_down].join("|"));

/** Sizes the cards so both sides of the table fit the window. */
function fitSizes(layout, cap) {
  const table = $("#table");
  // defeated players only keep their nameplate, so they take no card room
  const top = layout.top.filter((p) => !p.has_lost), bottom = layout.bottom.filter((p) => !p.has_lost);
  const gone = (layout.top.length && !top.length ? 1 : 0) + (layout.bottom.length && !bottom.length ? 1 : 0);
  const rows = (top.length ? 1 : 0) + (bottom.length ? 1 : 0);
  const avail = table.clientHeight - 16 - (rows + gone > 1 ? 54 : 0) - gone * 90;
  const seatH = avail / Math.max(1, rows) - 14;
  // three rows of full cards (creatures, other permanents, lands), plus the hand row (smaller cards) and the nameplate
  let ch = Math.min((seatH - 16) / 3.66, (seatH - 80) / 3);
  // ...and narrow enough that a seat's battlefield holds about five cards side by side: several players sharing
  // a side of the table get narrower seats (compact: commander card + small piles; otherwise a 180px+ column + piles)
  const tableW = table.clientWidth - 20;
  for (const [list, all] of [[top, layout.top], [bottom, layout.bottom]]) {
    if (!list.length) continue;
    const seatW = (tableW - (all.length - list.length) * 250) / list.length - (list.length - 1) * 10 - 16;
    const maxCw = list.length > 1 ? (seatW - 40) / 6.2 : (seatW - 60) / 7.4;
    ch = Math.min(ch, maxCw * 1.396);
  }
  ch *= parseFloat(settings.size || "1");
  ch = Math.max(56, Math.min(ch, 190));
  // measured: the rows really are only this tall (a tall nameplate, a short window), so the cards fit them
  if (cap) ch = Math.max(34, Math.min(ch, cap));
  const cw = Math.round(ch / 1.396);
  ch = Math.round(cw * 1.396);
  table.style.setProperty("--cw", cw + "px");
  table.style.setProperty("--ch", ch + "px");
  table.style.setProperty("--cw0", cw + "px");
  table.style.setProperty("--ch0", ch + "px");
  table.style.setProperty("--lcol", Math.round(Math.max(180, Math.min(250, cw * 2.6))) + "px");
  table.style.setProperty("--rcol", Math.round(cw + 14) + "px");
  table.style.setProperty("--pcw", Math.round(cw * 0.6) + "px");
  table.style.setProperty("--pch", Math.round(cw * 0.6 * 1.396) + "px");
  return { cw, ch };
}

/** Overlaps a row's cards when they don't fit side by side, like a crowded real table. */
function squeeze(container, cards, avail, sz, maxOverlap = 0.62) {
  const gap = 6;
  const widths = cards.map((c) => (c._card?.tapped ? sz.ch : sz.cw));
  // battlefield rows across the table hold their cards in reverse order: the overlap between two neighbours is set
  // by whichever of them comes later in the row's own order (a grouped copy, or an attachment)
  const flipped = !!container.closest(".seat.top") && /\b(rowc|lands|others)\b/.test(container.className);
  const base = cards.map((c, i) => {
    if (i === 0) return 0;
    const j = flipped ? i - 1 : i, later = cards[j];
    if (later.classList.contains("attached")) return -Math.round(sz.cw * 0.78);
    if (later.classList.contains("grouped")) return -Math.round(widths[j] * (later._card?.tapped ? 0.8 : 0.74));
    return gap;
  });
  const total = widths.reduce((a, b) => a + b, 0) + base.reduce((a, b) => a + b, 0);
  const free = cards.filter((c, i) => i > 0 && base[i] === gap).length;
  let extra = 0;
  if (total > avail && free > 0) extra = Math.max(-(sz.cw * maxOverlap), (avail - total) / free);
  // rows of players across the table run right to left, so the spacing goes on the other side of each card
  cards.forEach((c, i) => { c.style.marginLeft = i === 0 ? "0px" : (base[i] === gap ? gap + extra : base[i]) + "px"; c.style.marginRight = ""; });
  // a still-too-long row of groups/attachments gets shrunk as a whole
  const after = total + extra * free;
  const scale = after > avail + 2 && avail > 0 ? Math.max(0.3, avail / after) : 1;
  container.style.transform = scale < 1 ? `scale(${scale})` : "";
  // inner rows (lands, other permanents, hand) take exactly the room their cards show, shrunk or not, and shrink
  // from their left edge; a whole battlefield row shrinks about its middle
  if (!container.classList.contains("rowc")) container.style.width = cards.length ? Math.max(0, Math.round(after * scale)) + "px" : "";
  container.style.transformOrigin = container.classList.contains("rowc") ? "center center" : "left center";
}

/** Fits a hand into its row, beside whatever shares the row (count, buttons). */
function squeezeHand(rec) {
  const hc = [...rec.hand.children];
  const hsz = { cw: parseFloat(rec.root.style.getPropertyValue("--hcw")), ch: parseFloat(rec.root.style.getPropertyValue("--hch")) };
  if (rec.hand.classList.contains("fanned")) { fan(rec.hand, hc, hsz); return; }
  const cs = getComputedStyle(rec.handArea);
  const beside = [...rec.handArea.children].filter((x) => x !== rec.hand && x.offsetWidth).reduce((a, x) => a + x.offsetWidth + 12, 0);
  squeeze(rec.hand, hc, rec.handArea.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - Math.max(90, beside), hsz);
}

/** Card backs of a hidden hand, each peeking out a little from under the one before. */
function fan(container, cards, sz) {
  const step = Math.max(3, Math.min(9, Math.round(70 / Math.max(1, cards.length))));
  cards.forEach((c, i) => { c.style.marginLeft = i === 0 ? "0px" : -(sz.cw - step) + "px"; c.style.marginRight = ""; });
  container.style.transform = "";
}

function placeRow(container, cards, ordered) {
  // move elements into order without detaching the ones already in place (keeps images and animations intact)
  let ref = container.firstElementChild;
  while (ref && !ref.classList.contains("card")) ref = ref.nextElementSibling;
  for (const c of ordered) {
    if (c === ref) { ref = ref.nextElementSibling; continue; }
    container.insertBefore(c, ref);
  }
  void cards;
}

const rectOf = (n) => (n && n.isConnected ? n.getBoundingClientRect() : null);

/**
 * Draws a state on the table. With {animate}, cards travel from where they were to where they are now, new cards
 * arrive from the library or their owner's hand, and cards that vanish drift off.
 */
function renderBoard(s, opts = {}) {
  const prev = S.shown;
  S.shown = s;
  if (!$("#phasetrack").children.length) buildPhaseTrack();
  const layout = arrange(s);
  // 1. remember where everything is right now
  const before = new Map();
  if (opts.animate) for (const [k, e] of els) { const r = rectOf(e); if (r && r.width) before.set(k, r); }
  const zoneRects = new Map();
  for (const [pid, rec] of seatEls) zoneRects.set(pid, { hand: rectOf(rec.handArea), lib: rectOf(rec.lib), gy: rectOf(rec.gy), ex: rectOf(rec.ex) });

  // 2. seats into their rows
  const topRow = $("#seats-top"), botRow = $("#seats-bottom");
  const want = new Set([...layout.top, ...layout.bottom].map((p) => p.id));
  for (const [pid, rec] of seatEls) if (!want.has(pid)) { rec.root.remove(); seatEls.delete(pid); }
  for (const [row, list, pos] of [[topRow, layout.top, "top"], [botRow, layout.bottom, "bottom"]]) {
    list.forEach((p, i) => {
      const rec = seatEls.get(p.id) || buildSeat(p.id);
      rec.pos = pos;
      // several players sharing a side of the table get a compact seat: small piles, commander card only;
      // a defeated player shrinks to their nameplate and leaves the room to those still playing
      const alive = list.filter((x) => !x.has_lost).length;
      rec.root.className = "seat " + pos + (alive > 1 ? " compact" : "") + (p.has_lost ? " lost" : "");
      if (row.children[i] !== rec.root) row.insertBefore(rec.root, row.children[i] || null);
    });
    row.classList.toggle("allgone", list.length > 0 && list.every((x) => x.has_lost));
  }
  const sz = fitSizes(layout);

  // 3. every card into its place
  const used = new Set();
  const onBattlefield = new Map();
  for (const p of s.players) for (const c of p.battlefield || []) onBattlefield.set(c.id, { c, p });
  const pend = new Map((S.seats || []).filter((x) => x.waiting_on_decision).map((x) => [x.player_id, x.waiting_on_decision]));

  renderOutList(layout.gone);
  for (const p of s.players) {
    const rec = seatEls.get(p.id);
    if (!rec) continue; // knocked out: not at the table
    const bf = (p.battlefield || []).filter((c) => !(c.attached_to && onBattlefield.has(c.attached_to)));
    const attachedTo = new Map();
    for (const c of p.battlefield || []) if (c.attached_to && onBattlefield.has(c.attached_to)) (attachedTo.get(c.attached_to) || attachedTo.set(c.attached_to, []).get(c.attached_to)).push(c);
    // attachments controlled by others still sit with their host
    for (const q of s.players) if (q !== p) for (const c of q.battlefield || []) if (c.attached_to && onBattlefield.get(c.attached_to)?.p === p) (attachedTo.get(c.attached_to) || attachedTo.set(c.attached_to, []).get(c.attached_to)).push(c);

    const rowOf = (list, sortFn) => {
      list.sort(sortFn);
      const out = [];
      let lastKey = null;
      for (const c of list) {
        const e = cardEl(c.id, c); used.add(c.id);
        const k = groupKey(c);
        e.classList.toggle("grouped", k != null && k === lastKey);
        e.classList.remove("attached");
        e.classList.toggle("hostc", attachedTo.has(c.id));
        lastKey = k;
        out.push(e);
        for (const a of attachedTo.get(c.id) || []) {
          const ae = cardEl(a.id, a); used.add(a.id);
          ae.classList.add("attached"); ae.classList.remove("grouped", "hostc");
          out.push(ae);
          lastKey = null;
        }
      }
      return out;
    };
    const byId = (a, b) => idNum(a.id) - idNum(b.id);
    const byName = (a, b) => (a.name || "").localeCompare(b.name || "") || (a.tapped - b.tapped) || byId(a, b);
    const front = rowOf(bf.filter(isFront), (a, b) => (a.token - b.token) || byName(a, b));
    const lands = rowOf(bf.filter((c) => !isFront(c) && isLand(c)), byName);
    const others = rowOf(bf.filter((c) => !isFront(c) && !isLand(c)), byName);
    const flip = rec.pos === "top"; // rows across the table run right to left
    placeRow(rec.front, null, flip ? [...front].reverse() : front);
    placeRow(rec.lands, null, flip ? [...lands].reverse() : lands);
    placeRow(rec.others, null, flip ? [...others].reverse() : others);

    // hand: real cards when we may see them, card backs otherwise
    let handCards;
    if (p.hand) handCards = p.hand.map((c) => { const e = cardEl(c.id, c); used.add(c.id); return e; });
    else {
      const knownH = p.known_hand_cards || [];
      handCards = knownH.map((c) => { const e = cardEl(c.id, c); used.add(c.id); return e; });
      for (let i = knownH.length; i < p.hand_count; i++) { const k = `back:${p.id}:${i}`; handCards.push(cardEl(k, { hidden: true, id: k })); used.add(k); }
    }
    handCards.forEach((e) => e.classList.remove("grouped", "attached", "hostc"));
    placeRow(rec.hand, null, handCards);
    const hidden = !p.hand;
    // a hand we can't see is just a fanned stack of card backs: it needs no more room than its count
    rec.hand.classList.toggle("fanned", hidden && !(p.known_hand_cards || []).length);
    rec.hs = hidden ? (rec.root.classList.contains("compact") ? 0.42 : 0.5) : (rec.pos === "bottom" ? 0.8 : 0.62);
    rec.root.style.setProperty("--hcw", Math.round(sz.cw * rec.hs) + "px");
    rec.root.style.setProperty("--hch", Math.round(sz.ch * rec.hs) + "px");
    setText(rec.handcount, p.hand_count ? `${p.hand_count} in hand` : "no cards in hand");
    // a hand we can see: its count is a button that lays the whole hand out to read
    const readable = !!(p.hand && p.hand.length);
    rec.handbtn.classList.toggle("hidden", !readable);
    rec.handcount.classList.toggle("hidden", readable);
    if (readable) setText(rec.handbtn, `${p.hand_count} in hand ⤢`);

    // command zone: the commander sits beside the graveyard (with the library's count under it);
    // effects and emblems are little tags on the nameplate
    const cz = p.command_zone || [];
    const cmdCards = cz.filter((c) => !isEffect(c)).map((c) => { const e = cardEl(c.id, c); used.add(c.id); e.classList.remove("grouped", "attached", "hostc", "tapped"); e.style.marginLeft = e.style.marginRight = ""; return e; });
    pileCards(rec.cmd, cmdCards);
    const cmdrs = p.commanders || [];
    rec.czslot.classList.toggle("nocmd", !cmdrs.length && !cmdCards.length);
    rec.cmd.classList.toggle("emptyp", !cmdCards.length);
    // a commander away from the command zone leaves a note of where it went
    setText(rec.czhint, cmdCards.length ? "" : cmdrs.length ? "♛ " + [...new Set(cmdrs.map((c) => whereIs(c.id, s, c.zone)))].join(" · ") : "");
    if (cmdrs.length) rec.cmd.title = "Command zone · " + cmdrs.map((c) => `${plain(c.name)}: ${whereIs(c.id, s, c.zone)}`).join(" · ");
    else rec.cmd.removeAttribute("title");
    const effects = cz.filter(isEffect);
    const effHTML = effects.map((c) => `<span class="effect" title="${esc(plain(c.name) + ": " + (c.text || ""))}">${esc(plain(c.name).replace(/'s Effect$/, ""))}</span>`).join("");
    setHTML($(".peffects", rec.plate), effHTML);

    // graveyard & exile: the top two cards are shown on the pile
    const gyTop = (p.graveyard || []).slice(-2);
    const gyEls = gyTop.map((c) => { const e = cardEl(c.id, { ...(known.get(c.id) || {}), ...c, tapped: false, attacking: false, blocking: false, summoning_sick: false, damage: 0, counters: null }); used.add(c.id); e.classList.remove("grouped", "attached", "hostc"); return e; });
    pileCards(rec.gy, gyEls);
    rec.gy.classList.toggle("emptyp", !gyEls.length);
    setText($(".plabel b", rec.gy), (p.graveyard || []).length);
    const exTop = (p.exile || []).slice(-2);
    const exEls = exTop.map((c) => { const e = cardEl(c.id, { ...(known.get(c.id) || {}), ...c, tapped: false, attacking: false, blocking: false, summoning_sick: false, damage: 0, counters: null }); used.add(c.id); e.classList.remove("grouped", "attached", "hostc"); return e; });
    pileCards(rec.ex, exEls);
    rec.ex.classList.toggle("emptyp", !exEls.length);
    setText($(".plabel b", rec.ex), (p.exile || []).length);
    setText($("b", rec.libcount), p.library_count);
    rec.libcount.classList.toggle("haslook", !!p.library_top);
    rec.libcount.title = "Cards left in the library" + (p.library_top ? " (click to see the top card)" : "");

    renderPlate(p, rec, s, pend.get(p.id));
  }

  // 4. the stack
  renderStack(s, used, onBattlefield, !!opts.animate);

  // 5. cards that left every visible zone drift away (and leave their rows before the rows are measured)
  const gone = [];
  for (const [k, e] of els) if (!used.has(k)) gone.push([k, e]);
  for (const [k, e] of gone) {
    const r = before.get(k);
    if (opts.animate && r && !String(k).startsWith("back:")) ghostAway(e, r, k, prev, s, zoneRects);
    if (previewOwner === e) hidePreview();
    e.remove(); els.delete(k); faceSig.delete(k);
  }

  // the battlefield rows must hold a card's full height; when a seat's rows came out shorter (its nameplate row is
  // taller than planned, the window is short), shrink the cards to the rows so nothing spills out of the seat
  let rowMin = Infinity;
  for (const rec of seatEls.values()) {
    if (rec.root.classList.contains("lost")) continue;
    rowMin = Math.min(rowMin, rec.front.clientHeight, rec.others.clientHeight, rec.lands.clientHeight);
  }
  if (rowMin < sz.ch - 1 && rowMin > 0) {
    // the hand row shrinks with the cards, which gives the rows a little back
    let cap = rowMin;
    for (let k = 0; k < 2; k++) {
      Object.assign(sz, fitSizes(layout, cap - 2));
      for (const rec of seatEls.values()) {
        rec.root.style.setProperty("--hcw", Math.round(sz.cw * (rec.hs || 0.6)) + "px");
        rec.root.style.setProperty("--hch", Math.round(sz.ch * (rec.hs || 0.6)) + "px");
      }
      let m = Infinity;
      for (const rec of seatEls.values()) if (!rec.root.classList.contains("lost")) m = Math.min(m, rec.front.clientHeight, rec.others.clientHeight, rec.lands.clientHeight);
      if (m >= sz.ch) break;
      cap = m;
    }
  }

  // squeeze crowded rows (lands are read less closely than other permanents, so they may overlap further)
  for (const rec of seatEls.values()) {
    for (const row of [rec.front, rec.others, rec.lands]) {
      const cards = [...row.children].filter((x) => x.classList.contains("card"));
      squeeze(row, cards, row.clientWidth - 8, sz, row === rec.lands ? 0.76 : 0.62);
    }
    squeezeHand(rec);
    // attacking creatures and attachments step forward only as far as the seat has room: they never poke out of it
    const slack = Math.max(0, (rec.front.clientHeight - sz.ch) / 2 + 4);
    rec.root.style.setProperty("--atklift", Math.round(Math.min(sz.ch * 0.16, slack)) + "px");
    rec.root.style.setProperty("--attlift", Math.round(Math.min(sz.ch * 0.13, slack)) + "px");
    // piles too narrow for their word show just the count (the word is in their tooltip)
    rec.root.classList.toggle("tinypiles", rec.gy.offsetWidth > 0 && rec.gy.offsetWidth < 50);
  }

  // 6. the rest travel from where they were
  if (opts.animate) flip(before, prev, s, zoneRects);
  renderMidline(s);
  updateGameOver();
  refreshSelectable();
  if (handView.pid) renderHandView();
  drawArrows(s);
  clearTimeout(renderBoard.t1); clearTimeout(renderBoard.t2);
  renderBoard.t1 = setTimeout(() => drawArrows(S.shown), 380);
  renderBoard.t2 = setTimeout(() => drawArrows(S.shown), 800);
}

/** Where a card is, in words, judged from the board itself. */
function whereIs(id, s, fallback) {
  for (const q of s.players) {
    if ((q.battlefield || []).some((c) => c.id === id)) return "on the battlefield";
    if ((q.command_zone || []).some((c) => c.id === id)) return "in the command zone";
    if ((q.graveyard || []).some((c) => c.id === id)) return "in the graveyard";
    if ((q.exile || []).some((c) => c.id === id)) return "in exile";
    if ((q.hand || []).some((c) => c.id === id)) return "in hand";
  }
  if (s.stack.some((si) => si.source?.id === id)) return "being cast";
  return fallback === "library" ? "in the library" : fallback === "command" ? "in the command zone" : "elsewhere";
}

/**
 * The closing plate, shown once the announcements have caught up: who won, and a table of every player's final life
 * and numbers over the game, best placed first. "Hide" folds it to one line so the final board can be seen.
 */
function updateGameOver() {
  const s = S.shown;
  const box = $("#gameover");
  const show = !!(s && s.game_over && announcer.idle());
  box.classList.toggle("hidden", !show);
  if (!show) return;
  const stats = s.stats || {};
  const sig = JSON.stringify([s.winner, stats, s.players.map((p) => [p.id, p.life, p.counters, p.commander_damage_taken]), !!S.key, !!S.gameoverFolded]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.classList.toggle("folded", !!S.gameoverFolded);
  const ord = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
  const rows = s.players.map((p) => ({ p, st: stats[p.id] || {} }))
    .sort((a, b) => (a.st.place || 99) - (b.st.place || 99) || b.p.life - a.p.life);
  const reason = (r) => esc(String(r || "").replace(/^(lost|won)\s+/i, (m) => m.toLowerCase()));
  const body = rows.map(({ p, st }) => {
    const seat = seatByPid(p.id);
    const won = s.winner && p.name === s.winner;
    const result = won ? "Winner" : p.has_lost ? `Out in round ${st.out_in_round ?? p.out_in_round ?? "?"}` : s.winner ? "—" : "Draw";
    const why = won ? reason(st.result) : reason(st.out_reason || p.out_reason);
    const extra = [];
    const poison = (p.counters || {}).poison;
    if (poison) extra.push(`${poison} poison`);
    for (const [k, v] of Object.entries(p.commander_damage_taken || {})) extra.push(`${v} from ${esc(plain(k))}`);
    return `<tr class="${won ? "won" : ""}" style="--sc:${pidColor(p.id)}">
      <td class="go-place">${st.place ? ord(st.place) : ""}</td>
      <td class="go-who"><b>${esc(p.name)}</b>${seat ? `<div class="dim">${esc(kindLabel(seat.controller))} · ${esc(seat.deck.name)}</div>` : ""}</td>
      <td class="go-life">${p.life}</td>
      <td class="go-res"><b>${esc(result)}</b>${why ? `<div class="dim">${why}</div>` : ""}${extra.length ? `<div class="dim">Took ${extra.join(", ")}</div>` : ""}</td>
      <td>${st.damage_dealt ?? "–"}${st.combat_damage_dealt ? `<div class="dim">${st.combat_damage_dealt} in combat</div>` : ""}</td>
      <td>${st.damage_taken ?? "–"}</td>
      <td>${st.spells_cast ?? "–"}</td>
      <td>${st.lands_played ?? "–"}</td>
      <td>${st.attackers_sent ?? "–"}</td>
      <td>${st.turns_taken ?? "–"}</td></tr>`;
  }).join("");
  const rounds = s.round || s.turn;
  box.innerHTML = `<div class="gohead"><div class="goline">${s.winner ? esc(s.winner) + " wins" : "A draw"}</div>
      <div class="gosub">The game is over${rounds ? ` after ${rounds} round${rounds === 1 ? "" : "s"}` : ""} · use the bar below to replay it</div></div>
    <div class="gotable-wrap"><table class="gotable">
      <thead><tr><th></th><th>Player</th><th title="Life at the end of the game">Life</th><th>Result</th><th title="Damage dealt to other players">Damage dealt</th><th title="Damage taken from every source">Damage taken</th><th>Spells cast</th><th>Lands played</th><th title="Creatures sent into attacks, counted each time">Attackers sent</th><th>Turns</th></tr></thead>
      <tbody>${body}</tbody></table></div>
    <div class="goacts"></div>`;
  const acts = $(".goacts", box);
  const fold = el("button", "btn small", S.gameoverFolded ? "Show the results" : "Hide (see the board)");
  fold.onclick = () => { S.gameoverFolded = !S.gameoverFolded; updateGameOver(); };
  acts.append(fold);
  if (S.key) { const b = el("button", "btn primary", "↻ New game, same decks"); b.onclick = () => spawnGame("rematch"); acts.append(b); }
}

function pileCards(pile, cards) {
  const cur = [...pile.querySelectorAll(":scope > .card")];
  for (const c of cur) if (!cards.includes(c)) c.remove();
  cards.forEach((c, i) => { if (pile.children[i] !== c) pile.insertBefore(c, pile.children[i] || null); c.style.marginLeft = "0px"; c.style.marginRight = ""; c.style.transform = i < cards.length - 1 ? "translate(-3px,-3px)" : ""; });
}

/** Where a card that just appeared came from. */
function originOf(k, s, prev, zoneRects) {
  const c = known.get(k);
  if (!c || !prev) return null;
  const owner = c.owner || c.controller;
  const find = (fn) => s.players.find(fn);
  const inHand = find((p) => (p.hand || []).some((x) => x.id === k));
  const prevP = (pid) => prev.players.find((x) => x.id === pid);
  if (inHand) return { rect: zoneRects.get(inHand.id)?.lib, from: "library" };
  const ctl = find((p) => p.id === owner) || find((p) => (p.battlefield || []).some((x) => x.id === k));
  if (!ctl) return null;
  const pp = prevP(ctl.id);
  if (c.token) return { materialize: true };
  if (pp && pp.hand_count > ctl.hand_count) return { rect: zoneRects.get(ctl.id)?.hand, from: "hand" };
  if (pp && pp.library_count > ctl.library_count) return { rect: zoneRects.get(ctl.id)?.lib, from: "library" };
  return { materialize: true };
}

function flip(before, prev, s, zoneRects) {
  for (const [k, e] of els) {
    if (!e.isConnected) continue;
    const now = e.getBoundingClientRect();
    if (!now.width) continue;
    let from = before.get(k);
    let fade = false, mat = false;
    if (!from) {
      if (String(k).startsWith("back:")) continue;
      const o = originOf(k, s, prev, zoneRects);
      if (!o) continue;
      if (o.materialize) mat = true; else { from = o.rect; fade = true; }
    }
    if (mat) {
      e.animate([{ transform: "scale(.2)", opacity: 0, filter: "brightness(3)" }, { transform: "scale(1.08)", opacity: 1, offset: .6 }, { transform: "none", opacity: 1, filter: "none" }], { duration: 650, easing: "cubic-bezier(.2,.7,.3,1)" });
      e.classList.add("flash"); setTimeout(() => e.classList.remove("flash"), 1300);
      continue;
    }
    if (!from) continue;
    const dx = from.left + from.width / 2 - (now.left + now.width / 2);
    const dy = from.top + from.height / 2 - (now.top + now.height / 2);
    const sc = from.height && now.height ? from.height / now.height : 1;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2 && Math.abs(sc - 1) < 0.02) continue;
    const dist = Math.hypot(dx, dy);
    const dur = Math.min(900, 380 + dist * 0.6);
    e.style.zIndex = dist > 120 ? 40 : 10; // above the stack (30), below announcements (50)
    const frames = [{ transform: `translate(${dx}px, ${dy}px) scale(${sc})`, opacity: fade ? 0.2 : 1 }];
    if (dist > 160) frames.push({ transform: `translate(${dx * 0.45}px, ${dy * 0.45}px) scale(${(sc + 1) / 2 * 1.12})`, opacity: 1, offset: 0.55 });
    frames.push({ transform: "none", opacity: 1 });
    const anim = e.animate(frames, { duration: dur, easing: "cubic-bezier(.25,.75,.3,1)" });
    anim.onfinish = anim.oncancel = () => { e.style.zIndex = ""; };
    if (dist > 160 && !e.parentElement?.closest(".pile")) { e.classList.add("flash"); setTimeout(() => e.classList.remove("flash"), 1300); }
  }
}

function ghostAway(e, r, k, prev, s, zoneRects) {
  const c = known.get(k) || e._card;
  let dest = null;
  const owner = c && (c.owner || c.controller);
  const pNow = s.players.find((p) => p.id === owner);
  const pPrev = prev && prev.players.find((p) => p.id === owner);
  if (pNow && pPrev) {
    if (pNow.hand_count > pPrev.hand_count) dest = rectOf(seatEls.get(owner)?.handArea);
    else if (pNow.library_count > pPrev.library_count) dest = rectOf(seatEls.get(owner)?.lib);
  }
  const g = e.cloneNode(true);
  g.className = e.className + " ghost";
  Object.assign(g.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", margin: 0, transform: "" });
  document.body.append(g);
  const dx = dest ? dest.left + dest.width / 2 - (r.left + r.width / 2) : 0;
  const dy = dest ? dest.top + dest.height / 2 - (r.top + r.height / 2) : -30;
  g.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(${dest ? 0.6 : 0.85})`, opacity: 0 }], { duration: 750, easing: "ease-in" }).onfinish = () => g.remove();
}

// ---------------------------------------------------------------- nameplates

function renderPlate(p, rec, s, waiting) {
  const seat = seatByPid(p.id);
  const sc = seat ? seatColor(seat.seat) : "var(--gilt)";
  rec.root.style.setProperty("--sc", sc);
  setText(rec.life, p.life);
  setText(rec.pname, p.name + (p.is_you ? " (you)" : ""));
  setText(rec.pmeta, seat ? `${kindLabel(seat.controller)} · ${seat.deck.name}` : "");
  const stats = [`Hand ${p.hand_count}`, `Library ${p.library_count}`];
  if (p.counters) for (const [k, v] of Object.entries(p.counters)) stats.push(`<span class="${k === "poison" ? "warn" : ""}">${esc(k[0].toUpperCase() + k.slice(1))} ${v}</span>`);
  if (p.commander_damage_taken) for (const [k, v] of Object.entries(p.commander_damage_taken)) stats.push(`<span class="${v >= 15 ? "warn" : ""}" title="Commander damage: 21 from one commander loses the game">${v} from ${esc(plain(k))}</span>`);
  if (p.mana_pool) stats.push(`<span class="pool">${Object.entries(p.mana_pool).map(([k, v]) => `<span class="mana ${k}" title="${v} ${k} mana floating">${v}</span>`).join("")}</span>`);
  setHTML(rec.pstats, stats.join(" "));
  rec.pstats.title = rec.pstats.textContent.replace(/\s+/g, " ").trim();
  rec.root.classList.toggle("active", p.id === s.active_player);
  rec.root.classList.toggle("lost", !!p.has_lost);
  rec.root.classList.toggle("thinking", !!waiting && !replay.on);
  let st = null, cls = "";
  if (p.has_lost) { st = "Defeated"; cls = "lostb"; }
  else if (waiting && !replay.on && p.is_you && myToken(S.game, seat?.seat)) { st = settings.side ? "Your decision · see the panel" : "Your decision"; cls = "think"; }
  else if (waiting && !replay.on) { st = `<span class="hourglass">⧗</span>Deliberating: ${esc(DECISION_WORDS[waiting.type] || waiting.type)} · ${Math.round(waiting.since_ms / 1000)}s`; cls = "think"; }
  else if (p.id === s.active_player) { st = p.is_you ? "Your turn" : "Their turn"; cls = "turn"; }
  else if (p.id === s.priority_player && s.stack.length) { st = "May respond"; cls = "prio"; }
  rec.status.classList.toggle("hidden", !st);
  if (st) { rec.status.className = "status " + cls; setHTML(rec.status, st); }
}

function say(pid, text, who) {
  const rec = seatEls.get(pid);
  if (!rec || !text) return;
  const sp = rec.speech;
  sp.innerHTML = `<span class="sp-who">${esc(who)}</span>${richReasoning(text)}`;
  sp.classList.remove("fade");
  sp.classList.add("show");
  clearTimeout(sp._t);
  const ms = 6000 + text.length * 45 * Math.max(PACE[settings.pace] || 1, 0.6);
  sp._t = setTimeout(() => sp.classList.remove("show"), ms);
}

// ---------------------------------------------------------------- stack

const stackWraps = new Map();

function renderStack(s, used, onBattlefield, animate) {
  const box = $("#stack");
  const zone = $("#stackzone");
  // a card stands for a stack item only while it is on the stack
  for (const e of els.values()) if (e.dataset.stack) delete e.dataset.stack;
  const inPlay = new Set(onBattlefield.keys());
  for (const p of s.players) for (const z of ["graveyard", "command_zone", "hand", "exile"]) for (const c of p[z] || []) inPlay.add(c.id);
  const items = s.stack.map((si, i) => {
    let wrap = stackWraps.get(si.id);
    if (!wrap) {
      wrap = el("div", "sitem", `<div class="sslot"></div><div class="sinfo"><span class="sorder"></span><div class="scap"></div><div class="swho"></div></div>`);
      stackWraps.set(si.id, wrap);
      // pointing at an item lights up where it came from and what it is aimed at
      wrap.onmouseenter = () => { for (const n of stackTrace(wrap._si)) n.classList.add("spot"); };
      wrap.onmouseleave = () => { for (const n of document.querySelectorAll(".card.spot, .plate.spot")) n.classList.remove("spot"); };
    }
    wrap._si = si;
    wrap.style.setProperty("--sc", pidColor(si.controller));
    const src = si.source;
    let cardNode;
    if (src && !inPlay.has(src.id)) {
      // a spell: the card itself is on the stack
      const c = { ...(known.get(src.id) || {}), id: src.id, name: src.name, tapped: false, attacking: false, blocking: false, summoning_sick: false };
      cardNode = cardEl(src.id, c); used.add(src.id);
    } else {
      const key = "ab:" + si.id;
      const c = { ...(src ? known.get(src.id) || { name: src.name } : { name: "Ability" }), id: key, tapped: false, attacking: false, blocking: false, summoning_sick: false, counters: null, damage: 0, token: false, commander: false };
      cardNode = cardEl(key, c); used.add(key);
      if (!$(".abil", cardNode)) cardNode.append(el("div", "abil", `<div class="abil-tag">ABILITY</div>`));
    }
    cardNode.classList.remove("grouped", "attached", "hostc", "tapped");
    cardNode.style.marginLeft = "0px"; cardNode.style.marginRight = "";
    cardNode.dataset.stack = si.id;
    const slot = $(".sslot", wrap);
    setText($(".sorder", wrap), i === 0 ? "Resolves next" : `${i + 1}${i === 1 ? "nd" : i === 2 ? "rd" : "th"} to resolve`);
    $(".sorder", wrap).classList.toggle("next", i === 0);
    if (cardNode.parentElement !== slot) slot.replaceChildren(cardNode);
    wrap._snap = cardNode;
    setHTML($(".scap", wrap), rich(si.text));
    $(".scap", wrap).title = plain(si.text);
    setHTML($(".swho", wrap), `<span style="color:${pidColor(si.controller)}">${esc(playerName(si.controller))}</span>`);
    return wrap;
  });
  const live = new Set(s.stack.map((si) => si.id));
  for (const k of [...stackWraps.keys()]) {
    if (live.has(k)) continue;
    const w = stackWraps.get(k);
    stackWraps.delete(k);
    // what just left the stack stays a moment, marked done, so a chain can be seen unwinding instead of vanishing
    if (animate && !replay.on) retireStackItem(w); else w.remove();
  }
  const done = [...box.querySelectorAll(".sitem.gone")];
  [...done, ...items].forEach((w, i) => { if (box.children[i] !== w) box.insertBefore(w, box.children[i] || null); });
  zone.classList.toggle("empty", (!s.stack.length && !done.length) || !!s.game_over);
  zone.classList.toggle("settling", !s.stack.length && done.length > 0);
}

function retireStackItem(w) {
  const slot = $(".sslot", w);
  const snap = w._snap ? w._snap.cloneNode(true) : null;
  if (snap) { snap.classList.remove("selectable", "chosen", "spot", "flash"); snap.removeAttribute("data-stack"); snap.style.cssText = ""; snap.onclick = null; slot.replaceChildren(snap); }
  else slot.replaceChildren();
  w.classList.add("gone");
  setText($(".sorder", w), "✓ Done");
  $(".sorder", w).classList.remove("next");
  const pace = PACE[settings.pace] || 1;
  setTimeout(() => {
    w.classList.add("leaving");
    setTimeout(() => {
      w.remove();
      const zone = $("#stackzone");
      if (!$("#stack .sitem")) { zone.classList.add("empty"); zone.classList.remove("settling"); }
    }, 400);
  }, Math.max(1800, 3600 * pace));
}

/** Where a stack item came from (its card on the table) and what it targets. */
function stackTrace(si) {
  if (!si) return [];
  const out = [];
  const src = si.source && els.get(si.source.id);
  if (src && !src.closest("#stack")) out.push(src);
  for (const t of si.targets || []) out.push(...refNodes(t));
  return out;
}

// ---------------------------------------------------------------- arrows

function anchorOf(id) {
  if (!id) return null;
  if (/^p\d+$/.test(id)) return seatEls.get(id)?.plate;
  return els.get(id) || null;
}

function drawArrows(s) {
  const svg = $("#arrows");
  // once the game is over the last combat and targets are gone from the table
  if (!s || s.game_over) { svg.replaceChildren(); svg.dataset.sig = ""; return; }
  const tr = $("#table").getBoundingClientRect();
  const pt = (n) => { const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2 - tr.left, y: r.top + r.height / 2 - tr.top, r }; };
  const paths = [];
  const add = (from, to, cls, key, plan) => {
    const a = anchorOf(from), b = anchorOf(to);
    if (!a || !b || !a.isConnected || !b.isConnected) return;
    const p = pt(a.querySelector(".face") || a), q = pt(b.querySelector(".face") || b);
    // stop at the edge of the target, not its centre
    const ang = Math.atan2(q.y - p.y, q.x - p.x);
    const shrink = Math.min(q.r.width, q.r.height) * 0.42;
    const qx = q.x - Math.cos(ang) * shrink, qy = q.y - Math.sin(ang) * shrink;
    const mx = (p.x + qx) / 2, my = (p.y + qy) / 2;
    const len = Math.hypot(qx - p.x, qy - p.y);
    const bend = Math.min(80, len * 0.22);
    const cx = mx - Math.sin(ang) * bend, cy = my + Math.cos(ang) * bend;
    paths.push({ d: `M${p.x.toFixed(1)},${p.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${qx.toFixed(1)},${qy.toFixed(1)}`, cls, key, plan });
  };
  if (s.combat) for (const a of s.combat.attackers) {
    if (a.blocked_by && a.blocked_by.length) for (const b of a.blocked_by) add(b, a.attacker, "blk", `b:${b}:${a.attacker}`);
    add(a.attacker, a.defender, "atk", `a:${a.attacker}:${a.defender}`);
  }
  // attacks and blocks being planned (dragged, or picked in the panel) but not declared yet
  if (!replay.on && mine.drag) for (const [id, d] of mine.drag.map) { const v = d.get(); if (v) add(id, v, mine.drag.atk ? "atk" : "blk", `plan:${id}:${v}`, true); }
  s.stack.slice(0, 4).forEach((si) => {
    const src = si.source && els.get(si.source.id)?.dataset.stack === si.id ? si.source.id : "ab:" + si.id;
    for (const t of si.targets || []) add(src, t, "tgt", `t:${si.id}:${t}`);
  });
  const sig = paths.map((p) => p.key + p.d).join("|");
  if (svg.dataset.sig === sig) return;
  svg.dataset.sig = sig;
  const old = new Set([...svg.querySelectorAll("path")].map((p) => p.dataset.key));
  svg.innerHTML = `<defs>
    <marker id="h-atk" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#e0402f"/></marker>
    <marker id="h-blk" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5b9be0"/></marker>
    <marker id="h-tgt" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#f0c75a"/></marker></defs>` +
    paths.map((p) => `<path data-key="${esc(p.key)}" class="${p.cls}${p.plan ? " plan" : ""}${old.has(p.key) || p.plan ? "" : " drawing"}" d="${p.d}"${old.has(p.key) || p.plan ? ` marker-end="url(#h-${p.cls})"` : ""}/>`).join("");
  // new arrows are drawn from their origin to their target along their curve; the head appears when the line arrives
  svg.querySelectorAll("path.drawing").forEach((path, i) => {
    const len = path.getTotalLength();
    const cls = path.classList.contains("atk") ? "atk" : path.classList.contains("blk") ? "blk" : "tgt";
    const done = () => { path.classList.remove("drawing"); path.style.strokeDasharray = ""; path.style.strokeDashoffset = ""; path.setAttribute("marker-end", `url(#h-${cls})`); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !len) { done(); return; }
    path.style.strokeDasharray = `${len} ${len}`;
    path.style.strokeDashoffset = String(len);
    const dur = Math.min(650, 260 + len * 0.45), delay = i * 70;
    const a = path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: dur, delay, easing: "cubic-bezier(.3,.6,.35,1)", fill: "forwards" });
    let finished = false;
    const finish = () => { if (finished) return; finished = true; a.cancel(); done(); };
    a.onfinish = finish;
    setTimeout(finish, dur + delay + 120); // a hidden tab may never fire onfinish
  });
}

// ---------------------------------------------------------------- what changed: life, damage, turns

function diffEffects(prev, s, queueTurn) {
  for (const p of s.players) {
    const q = prev.players.find((x) => x.id === p.id);
    const rec = seatEls.get(p.id);
    if (!q || !rec) continue;
    const d = p.life - q.life;
    if (d) {
      floater(rec.life, (d > 0 ? "+" : "−") + Math.abs(d), d > 0 ? "plus" : "minus");
      rec.life.classList.remove("hit", "heal"); void rec.life.offsetWidth;
      rec.life.classList.add(d > 0 ? "heal" : "hit");
    }
    const pz = (p.counters || {}).poison || 0, qz = (q.counters || {}).poison || 0;
    if (pz > qz) floater(rec.life, "+" + (pz - qz) + " poison", "poison");
    for (const c of p.battlefield || []) {
      const old = (q.battlefield || []).find((x) => x.id === c.id);
      if (old && (c.damage || 0) > (old.damage || 0)) { const e = els.get(c.id); if (e) { e.classList.remove("hurt"); void e.offsetWidth; e.classList.add("hurt"); } }
    }
  }
  if (queueTurn && s.turn !== prev.turn && !s.game_over) {
    const a = s.players.find((p) => p.id === s.active_player);
    if (a) announcer.push({ turn: true, seat: seatByPid(a.id)?.seat ?? -1, title: a.is_you ? "Your turn" : `${a.name}'s turn`, sub: `Round ${s.round || s.turn}` });
  }
  if (s.game_over && !prev.game_over) announcer.push({ turn: true, seat: -1, title: s.winner ? `${s.winner} wins!` : "A draw", sub: "The game is over" });
}

function floater(anchor, text, cls) {
  const r = anchor.getBoundingClientRect();
  const f = el("div", "floater " + cls, esc(text));
  f.style.left = r.left + r.width / 2 + "px"; f.style.top = r.top + "px";
  document.body.append(f);
  setTimeout(() => f.remove(), 2000);
}

// ================================================================ announcements

const announcer = {
  q: [], busy: false, cur: null,
  clear() { this.q = []; this.busy = false; $("#banner").classList.add("hidden"); $("#feed").replaceChildren(); clearTimeout(this.t); updateGameOver(); },
  push(ev) {
    if (settings.pace === "off") { if (ev.reasoning && ev.seat >= 0) say(S.seats[ev.seat]?.player_id, ev.reasoning, seatName(ev.seat)); return; }
    // falling behind: first drop minor notes, then old turn banners; real moves (the built-in AI's included, which carry no
    // reasoning) are kept and simply shown faster
    if (this.q.length > 6) this.q = this.q.filter((x) => !x.minor);
    if (this.q.length > 8) { const lastTurn = this.q.map((x) => !!x.turn).lastIndexOf(true); this.q = this.q.filter((x, i) => !x.turn || i === lastTurn); }
    if (this.q.length > 14) this.q.splice(0, this.q.length - 14);
    this.q.push(ev);
    if (!this.busy) this.next();
  },
  idle() { return !this.busy && !this.q.length; },
  next() {
    const ev = this.q.shift();
    const b = $("#banner");
    if (!ev) { this.busy = false; b.classList.add("out"); this.t = setTimeout(() => { if (!this.busy) { b.classList.add("hidden"); updateGameOver(); } }, 340); return; }
    this.busy = true;
    const pace = PACE[settings.pace] || 1;
    const hurry = this.q.length > 8 ? 0.4 : this.q.length > 3 ? 0.55 : this.q.length > 1 ? 0.8 : 1;
    const seat = ev.seat >= 0 ? S.seats[ev.seat] : null;
    const pid = seat?.player_id;
    if (annStyle() === "side") {
      // notes don't cover the table, so they can follow each other quickly; each stays a while to be read
      b.classList.add("hidden");
      feedNote(ev, pace);
      for (const id of ev.cards || []) { const e = els.get(id); if (e) { e.classList.add("spot"); setTimeout(() => e.classList.remove("spot"), 1800 * pace); } }
      if (ev.reasoning && pid) say(pid, ev.reasoning, seatName(ev.seat));
      this.t = setTimeout(() => this.next(), (ev.turn ? 700 : 1100) * pace * hurry);
      return;
    }
    const pos = pid ? seatEls.get(pid)?.pos : null;
    b.className = "banner" + (ev.turn ? " turn" : "") + " in-" + (pos || "mid");
    b.style.setProperty("--sc", ev.seat >= 0 ? seatColor(ev.seat) : "var(--gilt)");
    let html = "";
    const cid = (ev.cards || []).find((id) => known.has(id));
    if (cid && !ev.turn) html += `<div class="bimg"><div class="face" style="position:absolute;inset:0"></div></div>`;
    html += `<div class="btxt"><div class="bwho">${ev.turn ? esc(ev.sub || "") : esc(seatName(ev.seat))}</div><div class="btitle">${esc(ev.turn ? ev.title : capital(ev.title || plain(ev.html || "")))}</div>` +
      (!ev.turn && (ev.subHTML || ev.sub) ? `<div class="bsub">${ev.subHTML || esc(ev.sub)}</div>` : "") +
      (ev.reasoning ? `<div class="bwhy">${richReasoning(ev.reasoning)}</div>` : "") + `</div>` +
      (this.q.length ? `<div class="bqueue">${this.q.length} more…</div>` : "");
    b.innerHTML = html;
    if (cid) fillFace($(".bimg .face", b), known.get(cid));
    for (const id of ev.cards || []) { const e = els.get(id); if (e) { e.classList.add("spot"); setTimeout(() => e.classList.remove("spot"), 2200 * pace * hurry); } }
    if (ev.reasoning && pid) say(pid, ev.reasoning, seatName(ev.seat));
    const read = ev.turn ? 1500 : 2300 + Math.min(6000, (ev.reasoning || "").length * 38);
    this.t = setTimeout(() => { b.classList.add("out"); this.t = setTimeout(() => this.next(), 300); }, read * pace * hurry);
  },
};
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Where moves are announced: "center" (a banner over the table) or "side" (small notes that don't cover it). */
function annStyle() {
  const v = settings.ann || "auto";
  if (v !== "auto") return v;
  return playingSeat(S.game) != null && !replay.on ? "side" : "center";
}

/** A small note at the side of the table: who did what (and why), staying a while without covering the board. */
function feedNote(ev, pace) {
  const box = $("#feed");
  const n = el("div", "fnote" + (ev.turn ? " fturn" : ""));
  n.style.setProperty("--sc", ev.seat >= 0 ? seatColor(ev.seat) : "var(--gilt)");
  const cid = (ev.cards || []).find((id) => known.has(id));
  n.innerHTML = (cid && !ev.turn ? `<div class="fimg"><div class="face" style="position:absolute;inset:0"></div></div>` : "") +
    `<div class="ftxt"><div class="fwho">${ev.turn ? esc(ev.sub || "") : esc(seatName(ev.seat))}</div><div class="ftitle">${esc(ev.turn ? ev.title : capital(ev.title || plain(ev.html || "")))}</div>` +
    (!ev.turn && (ev.subHTML || ev.sub) ? `<div class="fsub">${ev.subHTML || esc(ev.sub)}</div>` : "") +
    (ev.reasoning ? `<div class="fwhy">${richReasoning(shorten(ev.reasoning, 220))}</div>` : "") + `</div>`;
  if (cid) { fillFace($(".fimg .face", n), known.get(cid)); n.dataset.card = cid; }
  // pointing at a note holds it and lights its card up on the table; clicking it shows the card in full
  n.onmouseenter = () => { if (cid) els.get(cid)?.classList.add("spot"); n.classList.add("hold"); };
  n.onmouseleave = () => { if (cid) els.get(cid)?.classList.remove("spot"); n.classList.remove("hold"); };
  n.onclick = (e) => { const c = cid && known.get(cid); if (c && !isBack(c)) showPreview(c, e, "", n); };
  box.prepend(n);
  while (box.children.length > 4) box.lastElementChild.remove();
  const life = (ev.turn ? 5000 : 9000 + Math.min(8000, (ev.reasoning || "").length * 40)) * Math.max(pace, 0.6);
  const fade = () => { if (n.classList.contains("hold")) { n._t = setTimeout(fade, 1500); return; } n.classList.add("out"); setTimeout(() => n.remove(), 500); };
  n._t = setTimeout(fade, life);
}

// ================================================================ waiting on / force concede

function renderWaiting(list) {
  const box = $("#waiting");
  // your own open decision is already in "Your move"
  if (!$("#mine").classList.contains("hidden")) list = list.filter((p) => String(p.seat) !== String(S.p));
  const sig = list.map((p) => p.decision.id).join(",");
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.replaceChildren(...list.map((p) => {
      const d = p.decision;
      const it = el("div", "wait-item");
      it.dataset.seat = p.seat;
      it.innerHTML = `<span class="hourglass">⧗</span><b>${esc(p.name)}</b> is ${esc(DECISION_WORDS[d.type] || d.type)} <span class="secs"></span><div class="wopts">${rich(d.prompt)}</div>`;
      return it;
    }));
  }
  for (const p of list) {
    const it = box.querySelector(`.wait-item[data-seat="${p.seat}"]`);
    if (!it) continue;
    setText($(".secs", it), `· ${Math.round(p.waiting_ms / 1000)}s`);
    if (p.waiting_ms > 60000 && !$(".btn", it)) {
      const b = el("button", "btn small danger", "Force concede for " + esc(p.name));
      b.style.marginTop = "6px";
      b.onclick = async () => {
        if (!confirm(`Concede the game for ${p.name}?`)) return;
        try { await api("POST", `/api/games/${S.game}/concede?key=${encodeURIComponent(S.key)}`, { seat: p.seat }); } catch (e) { alert(e.message); }
      };
      it.append(b);
    }
  }
}

// ================================================================ replay timeline

const replay = { on: false, idx: 0, playing: false, metas: [], metaAt: 0, seq: 0 };

/**
 * The timeline bar: one block per turn, in the colour of the player whose turn it was. Every turn gets room on the
 * bar however few moments it had, so each one can be seen and clicked; within a block, the position picks the moment.
 */
const timelineUI = {
  segs: [],
  init() {
    const track = $("#tl-track");
    let dragging = false;
    const go = (e) => {
      const i = this.indexAt(e.clientX);
      if (i == null) return;
      this.place(i);
      clearTimeout(this.t);
      this.t = setTimeout(() => startReplay(i, false), dragging ? 90 : 0);
    };
    track.onpointerdown = (e) => { if (!this.segs.length) return; dragging = true; track.setPointerCapture(e.pointerId); go(e); };
    track.onpointermove = (e) => { if (dragging) go(e); else this.hover(e); };
    track.onpointerup = track.onpointercancel = () => { dragging = false; };
    $("#tl-start").onclick = () => startReplay(0, false);
    $("#tl-prev").onclick = () => stepReplay(-1);
    $("#tl-next").onclick = () => stepReplay(1);
    $("#tl-play").onclick = () => togglePlay();
    $("#tl-live").onclick = () => stopReplay();
  },
  liveTick() {
    // the bar always shows every recorded moment: fetch the list again as soon as the game has recorded more
    if (S.timelineSize && S.timelineSize !== replay.metas.length && !replay.loading && Date.now() - replay.metaAt > 1500) loadMetas();
    this.label();
    this.build(); // (cheap when nothing changed; re-measures the bar when its width did)
    this.place();
  },
  /** Index (into replay.metas) of the moment shown now. */
  current() {
    const n = replay.metas.length;
    if (!n) return -1;
    if (!replay.on) return n - 1;
    const p = replay.metas.findIndex((m) => m.i === replay.idx);
    return p < 0 ? n - 1 : p;
  },
  label() {
    $("#tl-live").classList.toggle("on", !replay.on);
    // buttons that would do nothing right now are greyed
    const n = replay.metas.length || S.timelineSize;
    const pos = replay.on ? this.current() : n - 1;
    $("#tl-live").disabled = !replay.on;
    $("#tl-live").title = replay.on ? "Back to the live game (Esc)" : "You are watching the live game";
    $("#tl-start").disabled = $("#tl-prev").disabled = n < 2 || pos <= 0;
    $("#tl-next").disabled = !replay.on || pos >= n - 1;
    $("#tl-play").disabled = n < 2;
    $("#tl-play").textContent = replay.playing ? "❚❚" : "▶";
    // branching: the host, at a moment picked on the timeline
    const bb = $("#tl-branch");
    const cm = replay.on ? this.branchTarget() : null;
    bb.classList.toggle("hidden", !S.key || !replay.on);
    bb.disabled = !cm;
    const shown = replay.metas[this.current()];
    bb.title = !replay.on ? "" : !cm ? (shown && shown.turn > 0 ? "No moment of this turn could be saved for branching. Pick another turn." : "Pick a moment after the first turn has begun.")
      : "Start a new game from the board at this moment (round " + (cm.round || cm.turn) + ", " + (PHASES.find((p) => p[0] === cm.phase)?.[1] || cm.phase) + "), to try different decisions" + (cm.stack_busy ? ". Spells on the stack at this moment are not carried over." : ".");
    const lastM = replay.metas[replay.metas.length - 1];
    if (!replay.on) { setText($("#tl-label"), S.timelineSize ? `Live · round ${lastM ? lastM.round || lastM.turn : "–"} · ${S.timelineSize} moments` : "Live"); return; }
    const m = replay.metas[this.current()];
    setText($("#tl-label"), m ? `Round ${m.round || m.turn}${m.active ? " (" + m.active + ")" : ""} · ${PHASES.find((p) => p[0] === m.phase)?.[1] || m.phase} · ${new Date(m.time).toLocaleTimeString()}` : "");
  },
  /** Lays the turn blocks out across the bar. */
  build() {
    const box = $("#tl-turns");
    const metas = replay.metas;
    const W = box.clientWidth;
    const sig = metas.length + ":" + W + ":" + (metas[metas.length - 1]?.turn ?? "");
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    // consecutive moments of the same turn form one block
    const segs = [];
    metas.forEach((m, i) => {
      const last = segs[segs.length - 1];
      if (last && last.turn === m.turn) last.count++;
      else segs.push({ turn: m.turn, round: m.round || m.turn, start: i, count: 1, active: m.active, rstart: !last || (last.round !== (m.round || m.turn)) });
    });
    const gap = segs.length > 60 ? 0 : segs.length > 24 ? 1 : 2;
    const room = Math.max(0, W - gap * (segs.length - 1));
    // every turn gets a minimum width (enough for its number when it fits); the rest is shared by moments
    const minW = Math.min(24, room / Math.max(1, segs.length));
    const spare = room - minW * segs.length;
    let x = 0;
    for (const sg of segs) { sg.left = x; sg.width = minW + (spare * sg.count) / metas.length; x += sg.width + gap; }
    this.segs = segs;
    // a crowded bar writes its turn numbers smaller, so they still fit
    const tight = minW < 20;
    box.classList.toggle("tight", tight);
    box.replaceChildren(...segs.map((sg) => {
      const seat = S.seats.find((st) => st.name === sg.active);
      const d = el("div", "tl-turn");
      d.style.left = sg.left + "px"; d.style.width = Math.max(1, sg.width) + "px";
      d.style.setProperty("--sc", seat ? seatColor(seat.seat) : "var(--gilt-lo)");
      // each round's number is written on its first turn; a new round starts with a gilt edge
      d.classList.toggle("rstart", sg.rstart && sg.turn > 0);
      if (sg.width >= (tight ? 3 + String(sg.round).length * 5 : 6 + String(sg.round).length * 6)) d.textContent = sg.turn <= 0 ? "·" : sg.rstart ? sg.round : "";
      sg.el = d;
      return d;
    }));
    this.place();
  },
  /** The moment under a point of the bar. */
  indexAt(clientX) {
    if (!this.segs.length) return null;
    const x = clientX - $("#tl-turns").getBoundingClientRect().left;
    // (a point in the gap between two blocks belongs to the block on its right)
    const sg = this.segs.find((g) => x < g.left + g.width + 1) || this.segs[this.segs.length - 1];
    const f = Math.max(0, Math.min(0.9999, (x - sg.left) / Math.max(1, sg.width)));
    return sg.start + Math.floor(f * sg.count);
  },
  /** Moves the playhead to a moment (default: the one shown) and lights its turn. */
  place(i) {
    const head = $("#tl-head");
    if (i == null) i = this.current();
    const sg = this.segs.find((g) => i >= g.start && i < g.start + g.count);
    head.classList.toggle("hidden", !sg);
    for (const g of this.segs) g.el?.classList.toggle("now", g === sg);
    if (!sg) return;
    head.style.left = sg.left + ((i - sg.start + 0.5) / sg.count) * sg.width + "px";
    head.classList.toggle("live", !replay.on);
  },
  hover(e) {
    const i = this.indexAt(e.clientX);
    const m = i == null ? null : replay.metas[i];
    $("#tl-track").title = m ? `Round ${m.round || m.turn}${m.active ? " · " + m.active + "'s turn" : ""} · ${PHASES.find((p) => p[0] === m.phase)?.[1] || m.phase} — click to go there` : "";
  },
  /**
   * The moment a branch starts from: the one shown, or (when the board was changing as it was recorded, so it
   * couldn't be saved) the nearest saved moment of the same turn, earlier ones first.
   */
  branchTarget() {
    const i = this.current();
    const m = replay.metas[i];
    if (!m) return null;
    if (m.branchable) return m;
    for (let d = 1; d < 400; d++) {
      for (const j of [i - d, i + d]) {
        const x = replay.metas[j];
        if (x && x.turn === m.turn && x.branchable) return x;
      }
      if (!replay.metas[i - d] && !replay.metas[i + d]) break;
    }
    return null;
  },
  /** Jumps to the start of the previous or next turn. */
  jumpTurn(d) {
    if (!this.segs.length) return;
    const cur = this.current();
    let k = this.segs.findIndex((g) => cur >= g.start && cur < g.start + g.count);
    // going back from inside a turn first returns to that turn's start
    if (d < 0 && replay.on && cur > this.segs[k].start) k += 1;
    const t = this.segs[Math.max(0, Math.min(this.segs.length - 1, k + d))];
    startReplay(t.start, false);
  },
};

async function loadMetas() {
  replay.metaAt = Date.now();
  replay.loading = true;
  try {
    const j = await api("GET", `/api/games/${S.game}/timeline?${authQS()}`);
    replay.metas = j.snapshots || [];
    timelineUI.build();
    timelineUI.label();
  } catch {} finally { replay.loading = false; }
}

/** Hide what the watched player could not have seen, since snapshots record everything. */
function maskFor(state) {
  if (S.p === "all") return state;
  const seat = S.seats[parseInt(S.p, 10)];
  const me = seat?.player_id;
  const st = JSON.parse(JSON.stringify(state));
  st.you = me;
  for (const p of st.players) {
    if (p.id === me) { p.is_you = true; continue; }
    delete p.hand; delete p.library_top;
    for (const c of p.battlefield || []) if (c.face_down) delete c.real_name;
  }
  return st;
}

async function showSnapshot(i, animate) {
  const my = ++replay.seq;
  const snap = await api("GET", `/api/games/${S.game}/timeline/${i}?${authQS()}`);
  if (my !== replay.seq || !replay.on) return false;
  replay.idx = snap.i;
  timelineUI.place();
  const st = maskFor(snap.state);
  learn(snap.state);
  const prev = S.shown;
  renderBoard(st, { animate: animate && !!prev });
  let told = 0;
  if (animate && prev) {
    diffEffects(prev, st, true);
    const acts = (snap.activity || []).filter((a) => S.p === "all" || a.seat === -1 || String(a.seat) === String(S.p));
    for (const ev of narrate(acts, snap.log_entries || [])) if (ev.banner) { announcer.push(ev); told++; }
  }
  timelineUI.label();
  return told > 0 ? "told" : true;
}

async function startReplay(i, play) {
  // (fresh, so which moments can be branched from is up to date)
  if (!replay.metas.length || Date.now() - replay.metaAt > 1500) await loadMetas();
  if (!replay.metas.length) return;
  if (!replay.on) { replay.on = true; announcer.clear(); $("#table").classList.add("replaying"); $("#replaymark").classList.remove("hidden"); placeMine(); }
  i = Math.max(0, Math.min(i, replay.metas.length - 1));
  replay.playing = false;
  await showSnapshot(replay.metas[i].i, false);
  if (play) togglePlay(true);
}

async function stepReplay(d) {
  if (!replay.on) { await startReplay(Math.max(0, replay.metas.length - 1 + Math.min(0, d)), false); return; }
  const pos = replay.metas.findIndex((m) => m.i === replay.idx);
  const ni = Math.max(0, Math.min(replay.metas.length - 1, pos + d));
  if (ni === pos) return;
  await showSnapshot(replay.metas[ni].i, Math.abs(d) === 1);
}

async function togglePlay(force) {
  if (!replay.on) { await startReplay(0, true); return; }
  replay.playing = force === true ? true : !replay.playing;
  timelineUI.label();
  while (replay.playing && replay.on) {
    let pos = replay.metas.findIndex((m) => m.i === replay.idx);
    if (pos >= replay.metas.length - 1) {
      await loadMetas();
      pos = replay.metas.findIndex((m) => m.i === replay.idx);
      if (pos >= replay.metas.length - 1) {
        replay.playing = false;
        if (S.status !== "finished" && S.lobby?.status === "running") stopReplay();
        break;
      }
    }
    const ok = await showSnapshot(replay.metas[pos + 1].i, true).catch(() => false);
    if (!ok) break;
    const pace = PACE[settings.pace] || 1;
    // moments where something is announced get time to be seen; the small steps between them go by quickly
    await sleep(ok === "told" ? Math.max(250, 650 * (pace || 0.6)) : 160);
    while (replay.playing && !announcer.idle()) await sleep(120);
  }
  timelineUI.label();
}

function stopReplay(silent) {
  replay.playing = false;
  if (!replay.on) return;
  replay.on = false; replay.seq++;
  $("#table").classList.remove("replaying"); $("#replaymark").classList.add("hidden");
  announcer.clear();
  if (!silent && S.liveState) renderBoard(S.liveState, { animate: false });
  placeMine();
  timelineUI.liveTick();
}

document.addEventListener("keydown", (e) => {
  if (!S.game || $("#game").classList.contains("hidden")) return;
  const tag = document.activeElement?.tagName || "";
  if (/INPUT|SELECT|TEXTAREA/.test(tag) && document.activeElement.type !== "range") return;
  if (tag === "BUTTON" && (e.key === " " || e.key === "Enter")) return; // let the focused button do its own thing
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "ArrowLeft") { e.preventDefault(); stepReplay(-1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); if (replay.on) stepReplay(1); }
  else if (e.key === " ") { e.preventDefault(); togglePlay(); }
  else if (e.key === "Home") { e.preventDefault(); startReplay(0, false); }
  else if (e.key === "PageUp") { e.preventDefault(); timelineUI.jumpTurn(-1); }
  else if (e.key === "PageDown") { e.preventDefault(); timelineUI.jumpTurn(1); }
  else if (e.key === "Escape" && replay.on) stopReplay();
});

// ================================================================ playing a human seat

/**
 * The open decision of the seat this browser plays. refs: card id → the actions clicking that card can take
 * ([{label, run}]); chosen: picked option ids in a multi-choice.
 */
let mine = { id: null, refs: new Map(), chosen: new Set(), chosenRefs: new Set(), quick: [], last: null };
const freshMine = (id) => ({ id, refs: new Map(), chosen: new Set(), chosenRefs: new Set(), quick: [], last: mine.last });

const KIND_GROUPS = [
  ["play_land", "Play a land"],
  ["cast_spell", "Cast a spell"],
  ["activate_ability", "Activate an ability"],
];

/** The decision prompt as readable lines: "A | B | C" becomes three lines, raw step names become words. */
function promptHTML(t) {
  const phaseWord = (id) => PHASES.find((p) => p[0] === id)?.[1];
  return String(t || "").split("|").map((x) => x.trim()).filter(Boolean)
    .map((x) => `<span class="pline">${rich(x.replace(/\b(main1|main2|upkeep|draw|beginning_of_combat|declare_attackers|declare_blockers|combat_damage|end_of_combat|end_step|cleanup)\b/g, (m) => phaseWord(m) || m))}</span>`).join("");
}

/** What the player is being asked, in plain words, for the panel's heading line. */
function priorityHeadline(d) {
  const st = S.shown;
  const me = st?.players.find((p) => p.is_you);
  const myTurn = st && me && st.active_player === me.id;
  const step = PHASES.find((p) => p[0] === st?.phase)?.[1] || "";
  if (st && st.stack.length) {
    const top = st.stack[0];
    const mineTop = me && top.controller === me.id;
    return `<span class="pline"><b>${mineTop ? "Your spell or ability is on the stack." : "Your opponent put something on the stack."}</b></span>` +
      `<span class="pline">Respond with an instant or ability, or pass to let it resolve.</span>`;
  }
  return `<span class="pline"><b>${myTurn ? "Your turn" : "Opponent's turn"}${step ? " · " + esc(step) : ""}.</b></span>` +
    `<span class="pline">${myTurn && /Main/.test(step) ? "Play a land, cast a spell, or pass to move on." : "You may act now, or pass to move on."}</span>`;
}

function renderMine(j) {
  const panel = $("#mine"), body = $("#mine-body");
  const seat = S.p === "all" ? null : parseInt(S.p, 10);
  const token = seat == null ? null : myToken(S.game, seat);
  if (!token) { panel.classList.add("hidden"); mine = freshMine(null); updateJump(); return; }
  panel.classList.remove("hidden");
  const pend = (j.pending_decisions || []).find((p) => p.seat === seat);
  if (!pend) {
    panel.classList.add("idle");
    setText($("#mine-title"), "Waiting");
    const over = j.lobby.status === "finished";
    const msg = j.lobby.status === "lobby" ? "Waiting for the other players to join…"
      : over ? "The game is over." : "Nothing for you to decide right now. The other players or the rules engine are acting; your options appear here as soon as you can act. When you have nothing you could play, the game passes for you.";
    const sig = "none:" + msg + ":" + (mine.last || "");
    if (body.dataset.sig !== sig) {
      body.dataset.sig = sig;
      body.replaceChildren(el("div", "dim", esc(msg)));
      if (mine.last) body.append(el("div", "lastact", `Your last action: <b>${rich(mine.last)}</b>`));
    }
    if (mine.id !== "none") { mine = freshMine("none"); refreshSelectable(); }
    placeMine();
    updateJump();
    return;
  }
  panel.classList.remove("idle");
  setText($("#mine-title"), "Your move");
  const d = pend.decision;
  if (mine.id === d.id) return; // keep a half-filled form
  mine = freshMine(d.id);
  body.dataset.sig = d.id;
  body.replaceChildren(buildDecisionUI(d, token));
  body.scrollTop = 0;
  panel.classList.remove("urgent"); void panel.offsetWidth; panel.classList.add("urgent");
  refreshSelectable();
  placeMine();
  updateJump();
}

/**
 * With the side panel closed, a decision the table can't answer by itself (a number, a mode, an order, a yes/no
 * question, cards from a hidden zone…) opens its panel over the table, so the whole game can be played without
 * opening the side panel. Plays, passes, attacks and blocks stay on the table (glowing cards, dragging, the strip
 * across the middle); "All options" on that strip opens the panel for them too.
 */
function placeMine() {
  const panel = $("#mine"), float = $("#minefloat");
  const open = !panel.classList.contains("hidden") && !panel.classList.contains("idle") && !replay.on;
  const want = !settings.side && open && (mine.pop === true || (mine.pop !== false && !mine.tableOK));
  if (want && panel.parentElement !== float) {
    if (!float.firstElementChild) {
      const bar = el("div", "mf-bar");
      const side = el("button", "btn small", "Open the side panel");
      side.title = "Show the side panel (your move and the chronicle)";
      side.onclick = () => toggleSide(true);
      const hide = el("button", "btn small", "Hide ✕");
      hide.title = "Put this away; the main answers stay on the strip across the middle of the table";
      hide.onclick = () => { mine.pop = false; placeMine(); renderQuickbar(); updateJump(); };
      bar.append(side, hide);
      float.append(bar);
    }
    float.append(panel);
  } else if (!want && panel.parentElement !== $("#side")) $("#side").prepend(panel);
  float.classList.toggle("hidden", !want);
  $("#quickbar").dataset.sig = "x"; renderQuickbar();
}

/**
 * A "Your move" button when the decision panel can't be seen: the side panel is closed (it stays closed until the
 * player opens it), or on small screens the panel sits below the fold.
 */
function updateJump() {
  const panel = $("#mine"), btn = $("#jump-mine");
  const open = !panel.classList.contains("hidden") && !panel.classList.contains("idle");
  const r = panel.getBoundingClientRect();
  const closed = !settings.side;
  const floating = !$("#minefloat").classList.contains("hidden");
  setText(btn, closed ? "Your move · show options" : "Your move ↓");
  btn.title = closed ? "Show your options over the table (or double-click a glowing card)" : "Scroll down to your decision";
  // (with the panel closed, plays and passes are on the table and the strip across it: no reminder needed then)
  btn.classList.toggle("show", open && !floating && (closed ? !mine.tableOK : r.top > innerHeight - 40 || r.bottom < 60));
}
window.addEventListener("scroll", () => updateJump(), { passive: true });

/** The things on the table a decision's option stands for: a card, a player's nameplate, or a spell on the stack. */
function refNodes(ref) {
  if (!ref) return [];
  if (/^p\d+$/.test(ref)) { const r = seatEls.get(ref); return r ? [r.plate] : []; }
  if (/^s\d+$/.test(ref)) return [...els.values()].filter((e) => e.dataset.stack === ref);
  const e = els.get(ref);
  return e ? [e] : [];
}

/** Glows what can be clicked for the open decision, and marks what has been picked. */
function refreshSelectable() {
  const sel = new Set(), cho = new Set();
  if (!replay.on) for (const k of mine.refs.keys()) for (const n of refNodes(k)) sel.add(n);
  for (const k of mine.chosenRefs) for (const n of refNodes(k)) cho.add(n);
  for (const n of document.querySelectorAll(".card.selectable, .card.chosen, .plate.selectable, .plate.chosen")) {
    if (!sel.has(n)) n.classList.remove("selectable");
    if (!cho.has(n)) n.classList.remove("chosen");
  }
  for (const n of sel) n.classList.add("selectable");
  for (const n of cho) n.classList.add("chosen");
  renderQuickbar();
  if (handView.pid) renderHandView();
}

/** Clicking a highlighted card (or nameplate, or spell on the stack): do its one action, or offer a small menu of
 *  its actions right beside it when it has several. */
function clickCard(key, node) {
  if (replay.on) return;
  const acts = mine.refs.get(key);
  if (!acts || !acts.length) return;
  hidePreview();
  if (acts.length === 1) { closeCardMenu(); if (!acts[0].disabled) acts[0].run(); return; }
  openCardMenu(acts, node || refNodes(key)[0]);
}

// ---------------------------------------------------------------- dragging attackers and blockers

/**
 * While declaring attackers (or blockers), a creature can be dragged onto what it attacks: a player's nameplate or
 * side of the table, a planeswalker or battle (or, for a blocker, the attacker it blocks). A dashed arrow follows the
 * pointer and the places it may be dropped glow; dropping it anywhere else keeps the creature home. A plain click
 * still shows the card, and a double click still toggles it.
 */
const drag = { start: null, on: false, suppress: 0, lit: [] };

function dropTargetAt(x, y, d) {
  const n = document.elementFromPoint(x, y);
  if (!n || !n.closest) return null;
  const card = n.closest(".card");
  if (card && d.targets.has(card.dataset.id)) return card.dataset.id;
  // a player: their nameplate, or anywhere on their side of the table
  const seat = n.closest(".seat");
  if (seat && d.targets.has(seat.dataset.pid)) return seat.dataset.pid;
  return null;
}

function litDropTargets(d, on) {
  for (const n of drag.lit) n.classList.remove("droptarget", "dropnow");
  drag.lit = [];
  if (!on) return;
  for (const t of d.targets) for (const n of refNodes(t)) { n.classList.add("droptarget"); drag.lit.push(n); }
}

function drawDragLine(from, x, y, target) {
  const svg = $("#dragarrow");
  const tr = $("#table").getBoundingClientRect();
  const r = (from.querySelector(".face") || from).getBoundingClientRect();
  const px = r.left + r.width / 2 - tr.left, py = r.top + r.height / 2 - tr.top;
  let qx = x - tr.left, qy = y - tr.top;
  const cls = mine.drag?.atk ? "atk" : "blk";
  for (const n of drag.lit) n.classList.toggle("dropnow", !!target && (n.dataset.id === target || n.closest(".seat")?.dataset.pid === target && n.classList.contains("plate")));
  svg.innerHTML = `<defs><marker id="dh-${cls}" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${cls === "atk" ? "#e0402f" : "#5b9be0"}"/></marker></defs>` +
    `<path class="${cls} plan${target ? " ontarget" : ""}" d="M${px.toFixed(1)},${py.toFixed(1)} L${qx.toFixed(1)},${qy.toFixed(1)}" marker-end="url(#dh-${cls})"/>`;
}

document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || replay.on || !mine.drag || mine.sending) return;
  const card = e.target.closest && e.target.closest(".card");
  const d = card && mine.drag.map.get(card.dataset.id);
  if (!d) return;
  drag.start = { x: e.clientX, y: e.clientY, card, d };
  drag.on = false;
});
document.addEventListener("pointermove", (e) => {
  const st = drag.start;
  if (!st) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - st.x, e.clientY - st.y) < 8) return;
    drag.on = true;
    hidePreview(); closeCardMenu();
    document.body.classList.add("dragging");
    litDropTargets(st.d, true);
  }
  e.preventDefault();
  drawDragLine(st.card, e.clientX, e.clientY, dropTargetAt(e.clientX, e.clientY, st.d));
});
const endDrag = (e, cancel) => {
  const st = drag.start;
  drag.start = null;
  if (!st || !drag.on) return;
  drag.on = false;
  document.body.classList.remove("dragging");
  litDropTargets(st.d, false);
  $("#dragarrow").replaceChildren();
  if (!cancel) st.d.set(dropTargetAt(e.clientX, e.clientY, st.d) || "");
  drag.suppress = Date.now(); // the click that ends a drag doesn't also open the card
};
document.addEventListener("pointerup", (e) => endDrag(e, false));
document.addEventListener("pointercancel", (e) => endDrag(e, true));
document.addEventListener("click", (e) => { if (drag.suppress && Date.now() - drag.suppress < 350) { drag.suppress = 0; e.stopPropagation(); e.preventDefault(); } }, true);

/** A short menu of what a card can do, opened beside the card. */
function openCardMenu(acts, anchor) {
  const m = $("#cardmenu");
  m.replaceChildren(el("div", "cm-title", "Choose an action"));
  for (const a of acts) {
    const b = el("button", "optbtn", esc(shortAction(a.label)));
    b.disabled = !!a.disabled;
    if (a.disabled) b.title = "This didn't work a moment ago (cancelled, or its cost or targets couldn't be paid or chosen).";
    b.onclick = () => { closeCardMenu(); a.run(); };
    m.append(b);
  }
  const cancel = el("button", "btn small", "Cancel");
  cancel.onclick = closeCardMenu;
  m.append(cancel);
  m.classList.remove("hidden");
  const r = (anchor || document.body).getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight, pad = 8;
  let left = r.right + 8;
  if (left + w > innerWidth - pad) left = r.left - w - 8;
  left = Math.max(pad, Math.min(left, innerWidth - w - pad));
  const top = Math.max(pad, Math.min(r.top + r.height / 2 - h / 2, innerHeight - h - pad));
  m.style.left = left + "px"; m.style.top = top + "px";
}
function closeCardMenu() { $("#cardmenu")?.classList.add("hidden"); }
document.addEventListener("mousedown", (e) => { const m = $("#cardmenu"); if (m && !m.contains(e.target) && !e.target.closest(".card, .plate")) closeCardMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCardMenu(); });

/** "Activate Mind Stone (c12): {1}, {T}, Sacrifice: Draw a card." → "{1}, {T}, Sacrifice: Draw a card." (the card is known). */
function shortAction(label) {
  const t = plain(label);
  const m = t.match(/^Activate [^:]+:\s*(.+)$/);
  return m ? m[1] : t;
}

/** The line shown under a card's preview saying what clicking it does. */
function actionHint(key) {
  const acts = !replay.on && mine.refs.get(key);
  if (!acts || !acts.length) return "";
  if (acts.length === 1) return acts[0].disabled ? "Didn't work a moment ago: " + plain(acts[0].label) : "Double-click: " + plain(acts[0].label);
  return `Double-click to choose between ${acts.length} actions`;
}

/** Quick buttons on the strip across the middle of the table: the open decision's main answers (pass, confirm,
 *  declare…), so they are at hand without going to the side panel. */
function renderQuickbar() {
  const bar = $("#quickbar");
  const floating = !$("#minefloat").classList.contains("hidden");
  const more = !replay.on && !mine.sending && !settings.side && mine.id && mine.id !== "none" && !floating;
  const quick = [...mine.quick, ...(more ? [{ label: "All options…", run: () => { mine.pop = true; placeMine(); updateJump(); }, title: "Show every option of this decision over the table" }] : [])];
  const show = !replay.on && quick.length && !mine.sending;
  const sig = show ? mine.id + ":" + quick.map((q) => q.label + (q.enabled ? q.enabled() : true)).join("|") : "";
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;
  bar.replaceChildren(...(show ? quick : []).map((q) => {
    const b = el("button", "btn small" + (q.primary ? " primary" : ""), esc(q.label));
    if (q.title) b.title = q.title;
    b.disabled = q.enabled ? !q.enabled() : false;
    b.onclick = () => q.run();
    return b;
  }));
  if (S.shown) fitMidline();
}

// ---------------------------------------------------------------- reading a whole hand

const handView = { pid: null };
function openHandView(pid) { handView.pid = pid; renderHandView(); }
function closeHandView() { handView.pid = null; $("#handview").classList.add("hidden"); }

/** Every card of a visible hand, large and with its full text, so the whole hand can be read at once. */
function renderHandView() {
  const box = $("#handview");
  const p = handView.pid && S.shown?.players.find((x) => x.id === handView.pid);
  if (!p || !p.hand || !p.hand.length) { closeHandView(); return; }
  const sig = p.hand.map((c) => c.id + ":" + (mine.refs.has(c.id) ? 1 : 0)).join(",") + "|" + mine.id + "|" + settings.images;
  if (!box.classList.contains("hidden") && box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const head = el("div", "phead", `<h3>${esc(p.is_you ? "Your hand" : p.name + "'s hand")} <span class="pcount">${p.hand.length} card${p.hand.length === 1 ? "" : "s"}</span></h3>`);
  const close = el("button", "btn small", "Close");
  close.onclick = closeHandView;
  head.append(close);
  const grid = el("div", "hv-grid");
  for (const c0 of p.hand) {
    const c = { ...(known.get(c0.id) || {}), ...c0 };
    const cell = el("div", "hv-cell");
    const d = el("div", "card"); d.innerHTML = `<div class="face"></div><div class="badges"></div>`;
    fillFace(d.firstElementChild, c);
    const acts = !replay.on && mine.refs.get(c.id);
    const hint = acts && acts.length ? (acts.length === 1 ? (acts[0].disabled ? "" : "Double-click: " + plain(acts[0].label)) : `Double-click to choose between ${acts.length} actions`) : "";
    cell.append(d, el("div", "hv-text",
      `<div class="hv-name"><span>${esc(c.name || "")}</span><span>${manaHTML(c.mana_cost)}</span></div><div class="hv-type">${esc(c.type || "")}</div>` +
      `<div class="hv-body">${esc(c.text || "")}</div>${c.power != null ? `<div class="hv-pt">${c.power}/${c.toughness}</div>` : c.loyalty != null ? `<div class="hv-pt">Loyalty ${c.loyalty}</div>` : ""}` +
      (hint ? `<div class="hv-act">${esc(hint)}</div>` : "")));
    if (hint) { cell.classList.add("selectable"); cell.ondblclick = () => clickCard(c.id, cell); }
    grid.append(cell);
  }
  box.replaceChildren(head, grid);
  box.classList.remove("hidden");
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeHandView(); });
document.addEventListener("mousedown", (e) => { const b = $("#handview"); if (!b.classList.contains("hidden") && !b.contains(e.target) && !e.target.closest(".handbtn, #cardmenu")) closeHandView(); });

async function submitMine(token, answer, errBox, label) {
  if (mine.sending) return;
  mine.sending = true;
  const body = $("#mine-body");
  body.querySelectorAll("button, select, input").forEach((b) => (b.disabled = true));
  document.querySelectorAll("#quickbar button, #cardmenu button").forEach((b) => (b.disabled = true));
  const restore = () => { mine.sending = false; body.querySelectorAll("button, select, input").forEach((b) => (b.disabled = !!b.dataset.off)); if (mine.validate) mine.validate(); $("#quickbar").dataset.sig = "x"; renderQuickbar(); };
  try {
    const r = await fetch(`/api/agent/act?wait=0`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(answer) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { errBox.textContent = j.error || ("HTTP " + r.status); restore(); errBox.scrollIntoView({ block: "nearest" }); return; }
    mine = freshMine(null); mine.last = label || null; refreshSelectable();
    $("#mine-body").dataset.sig = "";
    $("#mine-body").replaceChildren(el("div", "dim", label ? `✓ ${rich(label)}` : "✓ Sent"));
    poll();
  } catch (e) { errBox.textContent = e.message; restore(); }
}

/** Lights up a card on the table while the pointer is on one of its buttons in the panel. */
function linkHover(node, cardId) {
  if (!cardId) return;
  node.addEventListener("mouseenter", () => els.get(cardId)?.classList.add("spot"));
  node.addEventListener("mouseleave", () => els.get(cardId)?.classList.remove("spot"));
}

async function manaToggle(token) {
  const lab = el("label", "manual", `<input type="checkbox"> Choose which lands to tap myself`);
  lab.title = "Off: the game taps your lands for you when you cast something (the chronicle says which). On: you pick each land.";
  const cb = $("input", lab);
  const call = (body) => fetch("/api/agent/settings", { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  if (S.autoPay == null) { try { S.autoPay = (await call()).auto_pay_mana !== false; } catch { S.autoPay = true; } }
  cb.checked = !S.autoPay;
  cb.onchange = async () => { S.autoPay = !cb.checked; try { await call({ auto_pay_mana: S.autoPay }); } catch {} };
  return lab;
}

const buttonLabel = (t) => plain(t).replace(/^Press /, "").replace(/^['"‘“]([^'"’”]*)['"’”]/, "$1");

function buildDecisionUI(d, token) {
  const box = el("div");
  const kind = d.type === "priority" ? "Your priority" : DECISION_WORDS[d.type] ? capital(DECISION_WORDS[d.type]) : d.type;
  box.append(el("div", "dprompt", `<span class="dtype">${esc(kind)}</span>${d.type === "priority" ? priorityHeadline(d) : promptHTML(d.prompt)}`));
  if (d.error) box.append(el("div", "err", esc(d.error)));
  if (d.source_card) {
    const src = el("div", "dim", "Source: " + `<span class="cref" data-ref="${esc(d.source_card.id || "")}">${esc(d.source_card.name)}</span>`);
    box.append(src);
  }
  const err = el("div", "err");
  const send = (a, label) => submitMine(token, { decision_id: d.id, ...a }, err, label);
  const opts = d.options || [];
  const scroll = el("div", "scroll");
  const addRef = (ref, label, run, btn, disabled) => { if (!ref) return; (mine.refs.get(ref) || mine.refs.set(ref, []).get(ref)).push({ label, run, btn, disabled }); };
  /** a button that can't do anything right now is greyed (and stays so until the answer is back) */
  const off = (b, why) => { b.disabled = true; b.dataset.off = "1"; if (why) b.title = why; };

  if (d.type === "priority") {
    mine.tableOK = true;
    const acts = opts.filter((o) => o.id !== "pass");
    if (acts.length) box.append(el("div", "dhelp", "Double-click a glowing card on the table, or press a button below."));
    else box.append(el("div", "dhelp", "Nothing you can play right now."));
    const groups = new Map(KIND_GROUPS.map(([k]) => [k, []]));
    for (const o of acts) (groups.get(o.kind) || groups.get("activate_ability")).push(o);
    for (const [k, title] of KIND_GROUPS) {
      const list = groups.get(k);
      if (!list.length) continue;
      scroll.append(el("div", "ogroup", esc(title)));
      for (const o of list) {
        const label = o.text.replace(/^Play land /, "Play ").replace(/ for (\{[^ ]+)/, " · $1");
        const name = (o.text.match(/^(?:Cast|Activate) (.+?) \(c\d+/) || [])[1];
        const eff = o.effect && k !== "play_land" && !(name && o.effect.startsWith(name + " -")) ? o.effect : "";
        const b = el("button", "optbtn", rich(label) + (eff ? `<span class="oeff">${rich(shorten(eff, 140))}</span>` : ""));
        if (o.from_zone && o.from_zone !== "hand" && o.from_zone !== "battlefield") b.insertAdjacentHTML("afterbegin", `<span class="okind">from ${esc(o.from_zone.replace(/_/g, " "))}</span>`);
        const run = () => send({ choice: o.id }, o.text);
        b.onclick = run;
        if (o.disabled) off(b, "This didn't work a moment ago: it was cancelled, or its cost or targets couldn't be paid or chosen.");
        linkHover(b, o.card);
        addRef(o.card, o.text, run, b, !!o.disabled);
        scroll.append(b);
      }
    }
    scroll.append(el("div", "ogroup", "Pass"));
    const pass = opts.find((o) => o.id === "pass");
    const pb = el("button", "optbtn pass", esc(pass ? plain(pass.text) : "Pass priority"));
    const passRun = () => send({ choice: "pass" }, "Passed");
    pb.onclick = passRun;
    const eot = el("button", "optbtn pass", "Pass until end of turn <span class=\"oeff\">Skip ahead; you'll still be asked when you must decide something.</span>");
    const eotRun = () => send({ choice: "pass", pass_until: "end_of_turn" }, "Passed until end of turn");
    eot.onclick = eotRun;
    mine.quick = [
      { label: S.shown?.stack.length ? "Pass · let it resolve" : "Pass", primary: true, run: passRun, title: pass ? plain(pass.text) : "Pass priority" },
      { label: "Pass to end of turn", run: eotRun, title: "Skip ahead; you'll still be asked when you must decide something." },
    ];
    scroll.append(pb, eot);
    box.append(scroll, err);
    manaToggle(token).then((t) => box.append(t));
    return box;
  } else if (d.type === "choose") {
    const buttons = opts.filter((o) => o.id === "ok" || o.id === "cancel" || /^Press /.test(o.text || ""));
    const ents = opts.filter((o) => !buttons.includes(o));
    const single = ents.length > 0 && d.max === 1;
    const count = el("span", "chosen-count");
    const showCount = () => setText(count, `${mine.chosen.size} chosen`);
    const paying = /Pay Mana Cost/i.test(d.prompt || "");
    if (paying) box.append(el("div", "dhelp", "Double-click a glowing land or mana source to tap it for mana, or press Auto to let the game pick."));
    else if (ents.length) box.append(el("div", "dhelp", single ? "Click one option (or double-click its glowing card)." : `Choose ${d.min === d.max ? d.min : d.min + " to " + d.max}: click options or double-click the glowing cards, then Confirm.`));
    // how many may be picked: Confirm stays grey until the count is allowed
    const lo = Math.max(0, d.min ?? 0), hi = d.max == null ? Infinity : d.max;
    let okBtn = null;
    const valid = () => mine.chosen.size >= lo && mine.chosen.size <= hi;
    mine.validate = () => { if (okBtn && !mine.sending) okBtn.disabled = !valid(); renderQuickbar(); };
    for (const o of ents) {
      const b = el("button", "optbtn", rich(o.text));
      // an option whose id is itself a card id stands for that card; so does an option naming exactly one card
      const named = [...new Set([...(o.text || "").matchAll(/\((c\d+)\)/g)].map((m) => m[1]))];
      const cardId = o.card || (/^c\d+$/.test(o.id) ? o.id : null) || (named.length === 1 ? named[0] : null);
      const ref = cardId || o.player || o.stack_item || null;
      const toggle = () => {
        if (single) { send({ choices: [o.id] }, o.text); return; }
        if (mine.chosen.has(o.id)) mine.chosen.delete(o.id);
        else { if (hi === 1) { mine.chosen.clear(); mine.chosenRefs.clear(); scroll.querySelectorAll(".optbtn.sel").forEach((x) => x.classList.remove("sel")); } mine.chosen.add(o.id); }
        b.classList.toggle("sel", mine.chosen.has(o.id));
        if (ref) { if (mine.chosen.has(o.id)) mine.chosenRefs.add(ref); else mine.chosenRefs.delete(ref); }
        showCount();
        refreshSelectable();
        mine.validate();
      };
      b.onclick = toggle;
      linkHover(b, cardId);
      addRef(ref, single ? (/^Pay Mana/i.test(d.prompt.split("|").pop().trim()) ? "Tap " + plain(o.text) + " for mana" : plain(o.text)) : "Pick " + plain(o.text), toggle, b);
      scroll.append(b);
    }
    const acts = el("div", "actions");
    const confirmRun = () => send({ choices: [...mine.chosen] }, `Chose ${[...mine.chosen].map((id) => plain(opts.find((o) => o.id === id)?.text || id)).join(", ") || "nothing"}`);
    if (ents.length && !single) {
      okBtn = el("button", "btn primary", "Confirm selection");
      okBtn.onclick = confirmRun;
      okBtn.title = lo === hi ? `Pick exactly ${lo}` : `Pick ${lo} to ${hi === Infinity ? "any number" : hi}`;
      acts.append(okBtn, count); showCount();
      mine.quick.push({ label: "Confirm", primary: true, run: confirmRun, enabled: valid, title: okBtn.title });
    }
    for (const o of buttons) {
      const primary = o.id === "ok" || buttons.length === 1;
      const b = el("button", primary ? "btn primary" : "btn", esc(buttonLabel(o.text)));
      const run = () => send({ choices: [o.id] }, buttonLabel(o.text));
      b.onclick = run;
      acts.append(b);
      mine.quick.push({ label: buttonLabel(o.text), primary: primary && !(ents.length && !single), run });
    }
    mine.validate();
    box.append(scroll, acts, err);
    return box;
  } else if (d.type === "number") {
    const inp = el("input"); inp.type = "number"; inp.min = d.min; if (d.max != null) inp.max = d.max; inp.value = d.min;
    const ok = el("button", "btn primary", "OK");
    ok.onclick = () => send({ number: parseInt(inp.value, 10) }, "Chose " + inp.value);
    inp.onkeydown = (e) => { if (e.key === "Enter" && !ok.disabled) ok.click(); };
    // OK is grey while the number is out of range
    const inRange = () => { const v = Number(inp.value); return inp.value !== "" && Number.isInteger(v) && v >= d.min && (d.max == null || v <= d.max); };
    mine.validate = () => { if (!mine.sending) ok.disabled = !inRange(); };
    inp.oninput = mine.validate;
    mine.validate();
    const acts = el("div", "actions"); acts.append(inp, ok);
    const range = el("div", "dim", `Between ${d.min} and ${d.max ?? "∞"}`);
    if (d.times_cost) {
      // keyword costs paid N times (Multikicker etc.): show what the count adds up to
      const generic = /^\{(\d+)\}$/.exec(d.times_cost);
      const show = () => {
        const v = Number(inp.value);
        const n = Number.isInteger(v) && v >= 0 ? v : 0;
        range.textContent = n === 0 ? "0 = pay nothing extra"
          : `${n} × ${d.times_cost} = ` + (generic ? `{${n * Number(generic[1])}}` : Array(n).fill(d.times_cost).join("")) + " extra";
      };
      inp.addEventListener("input", show);
      show();
    }
    box.append(range, acts, err);
    return box;
  } else if (d.type === "declare_attackers" || d.type === "declare_blockers") {
    const atk = d.type === "declare_attackers";
    box.append(el("div", "dhelp", atk ? "Drag each creature that should attack onto the player (or planeswalker) it attacks, or pick its target below (double-clicking it on the table works too), then declare." : "Drag each of your blockers onto the attacker it blocks, or pick below (double-clicking it on the table works too), then declare."));
    mine.drag = { atk, map: new Map() };
    mine.tableOK = true;
    const rows = el("div", "grid2");
    const sels = [];
    const list = atk ? d.attackers : d.blockers;
    for (const c of list) {
      const name = el("span", "", `<span class="cref" data-ref="${esc(c.id)}">${esc(c.name)}</span> ${c.power != null ? c.power + "/" + c.toughness : ""}`);
      rows.append(name);
      const sel = el("select");
      sel.append(new Option(atk ? "— don't attack —" : "— don't block —", ""));
      for (const t of (atk ? c.can_attack : c.can_block)) {
        const label = atk ? plain(d.defenders.find((x) => x.id === t)?.text || t) : (d.attackers.find((x) => x.id === t)?.name || t);
        sel.append(new Option(label, t));
      }
      const mark = () => { if (sel.value) mine.chosenRefs.add(c.id); else mine.chosenRefs.delete(c.id); refreshSelectable(); if (S.shown) drawArrows(S.shown); };
      sel.onchange = mark;
      rows.append(sel); sels.push([c.id, sel]);
      // dragging the creature on the table onto what it attacks (or blocks) picks the same thing here
      mine.drag.map.set(c.id, { targets: new Set(atk ? c.can_attack : c.can_block), get: () => sel.value, set: (v) => { sel.value = [...sel.options].some((o) => o.value === v) ? v : ""; mark(); } });
      addRef(c.id, atk ? "Toggle attacking" : "Toggle blocking", () => { sel.selectedIndex = sel.selectedIndex === 0 && sel.options.length > 1 ? 1 : 0; mark(); });
    }
    const acts = el("div", "actions");
    const ok = el("button", "btn primary", atk ? "Declare attackers" : "Declare blockers");
    ok.onclick = () => {
      const pairs = sels.filter(([, sel]) => sel.value).map(([id, sel]) => atk ? { attacker: id, defender: sel.value } : { blocker: id, attacker: sel.value });
      send(atk ? { attacks: pairs } : { blocks: pairs }, pairs.length ? `${atk ? "Attacked" : "Blocked"} with ${pairs.length} creature${pairs.length > 1 ? "s" : ""}` : (atk ? "No attack" : "No blocks"));
    };
    if (atk) {
      const all = el("button", "btn", "All attack");
      all.onclick = () => { sels.forEach(([id, sel]) => { if (sel.options.length > 1) sel.selectedIndex = 1; if (sel.value) mine.chosenRefs.add(id); }); refreshSelectable(); if (S.shown) drawArrows(S.shown); };
      acts.append(all);
    }
    const none = el("button", "btn", atk ? "No attack" : "No blocks");
    none.onclick = () => send(atk ? { attacks: [] } : { blocks: [] }, atk ? "No attack" : "No blocks");
    acts.append(ok, none);
    mine.quick = [
      { label: atk ? "Declare attackers" : "Declare blockers", primary: true, run: () => ok.onclick() },
      { label: atk ? "No attack" : "No blocks", run: () => none.onclick() },
    ];
    if (atk && d.attackers.length) box.append(el("div", "dim", "Defenders: " + d.defenders.map((x) => esc(plain(x.text))).join(", ")));
    box.append(rows, acts, err);
    return box;
  } else if (d.type === "assign_amounts") {
    const rows = el("div", "grid2");
    const inputs = [];
    const left = el("span", "chosen-count");
    const upd = () => setText(left, `${d.total - inputs.reduce((a, [, i]) => a + (parseInt(i.value || "0", 10) || 0), 0)} left to assign`);
    for (const t of d.targets) {
      rows.append(el("span", "", esc(plain(t.text || t.name)) + (t.lethal_damage != null ? ` <span class="dim">(lethal ${t.lethal_damage})</span>` : "")));
      const i = el("input"); i.type = "number"; i.min = 0; i.value = 0; i.style.width = "5em"; i.oninput = upd;
      rows.append(i); inputs.push([t.id, i]);
    }
    const acts = el("div", "actions");
    const ok = el("button", "btn primary", `Assign (total ${d.total})`);
    ok.onclick = () => send({ amounts: Object.fromEntries(inputs.map(([id, i]) => [id, parseInt(i.value || "0", 10)])) }, "Assigned amounts");
    const auto = el("button", "btn", "Auto");
    auto.onclick = () => send({ auto: true }, "Assigned automatically");
    acts.append(ok, auto, left); upd();
    box.append(rows, acts, err);
    return box;
  } else if (d.type === "order") {
    const order = opts.map((o) => o.id);
    const list = el("div");
    const draw = () => {
      list.replaceChildren(...order.map((id, k) => {
        const o = opts.find((x) => x.id === id);
        const r = el("div", "grid2");
        r.append(el("span", "", `${k + 1}. ${rich(o.text)}`));
        const ctl = el("span");
        const up = el("button", "btn small", "↑"); up.disabled = k === 0; up.title = "Move up";
        up.onclick = () => { [order[k - 1], order[k]] = [order[k], order[k - 1]]; draw(); };
        const dn = el("button", "btn small", "↓"); dn.disabled = k === order.length - 1; dn.title = "Move down";
        dn.onclick = () => { [order[k + 1], order[k]] = [order[k], order[k + 1]]; draw(); };
        ctl.append(up, dn); r.append(ctl);
        return r;
      }));
    };
    draw();
    const ok = el("button", "btn primary", "Confirm order");
    ok.onclick = () => send({ order }, "Confirmed the order");
    box.append(el("div", "dhelp", "Use the arrows to put them in order. The first entry is the one the prompt names first (for example the top card, or the one that resolves first)."), list, ok, err);
    return box;
  } else if (d.type === "text") {
    const inp = el("input"); inp.type = "text";
    const ok = el("button", "btn primary", "OK");
    ok.onclick = () => send({ text: inp.value }, "Answered “" + inp.value + "”");
    inp.onkeydown = (e) => { if (e.key === "Enter") ok.click(); };
    const acts = el("div", "actions"); acts.append(inp, ok);
    box.append(acts, err);
    return box;
  }
  box.append(scroll, err);
  return box;
}

// ================================================================ new games from this one: rematch, branch

/**
 * Starts a new game from this one: "rematch" (same decks and players; a finished game is closed and its players
 * carry straight on) or "branch" (from the board at the moment shown on the timeline). Then opens it, taking the
 * seat this browser plays.
 */
async function spawnGame(kind) {
  const lobby = S.lobby;
  if (!S.key || !lobby) return;
  let body = {};
  if (kind === "rematch") {
    const over = lobby.status === "finished" || lobby.status === "error";
    if (!over && !confirm("This game is still going. Start a new game with the same decks next to it? (This one keeps running; agents will need their new prompts.)")) return;
  } else {
    const m = timelineUI.branchTarget();
    if (!m) return;
    const words = `Start a new game from round ${m.round || m.turn}${m.active ? " (" + m.active + "'s turn" : ""}, ${PHASES.find((p) => p[0] === m.phase)?.[1] || m.phase}${m.active ? ")" : ""}?\n\n` +
      "The game is played again up to that moment, so everything is exactly as it was: every card in every zone (libraries in order), " +
      "life, counters, mana, spells and abilities on the stack, combat, effects that last until end of turn, and whose turn it is.\n\nThis game is left as it is.";
    if (!confirm(words)) return;
    body = { at: m.i };
  }
  const mySeat = playingSeat(S.game);
  const myTok = mySeat != null ? myToken(S.game, mySeat) : null;
  try {
    const g = await api("POST", `/api/games/${S.game}/${kind}?key=${encodeURIComponent(S.key)}`, body, { "X-Host-Key": S.key });
    saveKey(g.game_id, g.host_key);
    let seat = null;
    if (mySeat != null) {
      seat = mySeat;
      if (g.tokens_carried && myTok) saveToken(g.game_id, mySeat, myTok);
      else if (g.seats[mySeat]?.controller === "human") {
        // take the same seat again, under the same name
        const j = await api("POST", `/api/games/${g.game_id}/join`, { name: S.seats[mySeat]?.name || "Human", seat: mySeat }, { "X-Host-Key": g.host_key });
        saveToken(g.game_id, mySeat, j.token);
      } else seat = null;
    }
    stopReplay(true);
    location.hash = `game=${g.game_id}&key=${g.host_key}${seat != null ? "&p=" + seat : ""}`;
  } catch (e) { alert("Could not start the new game: " + e.message); }
}

/** Concedes the game for the seat this browser plays. */
async function concedeMine() {
  const seat = playingSeat(S.game), token = seat != null && myToken(S.game, seat);
  if (!token || !confirm("Concede this game? You lose, and the other players play on.")) return;
  const b = $("#btn-concede");
  b.disabled = true;
  try {
    const r = await fetch("/api/agent/concede", { method: "POST", headers: { Authorization: "Bearer " + token } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "HTTP " + r.status);
    setText(b, "⚐ Conceding…");
    poll();
  } catch (e) { b.disabled = false; alert("Could not concede: " + e.message); }
}

/** Ends this game (a running one as a draw), removes it from the list, and goes back to the lobby. */
async function closeGame() {
  if (!S.key) return;
  const running = S.lobby?.status === "running" || S.lobby?.status === "lobby";
  if (!confirm(running ? "End this game now (as a draw) and close it? It is removed from the list of games, replay included." : "Close this game? It is removed from the list of games, replay included.")) return;
  try {
    await api("POST", `/api/games/${S.game}/close?key=${encodeURIComponent(S.key)}`, {});
    stopReplay(true);
    location.hash = "";
    refreshGames();
  } catch (e) { alert("Could not close the game: " + e.message); }
}

/** Shows a game's built-in AI pause, adding an entry for a value (set through the API) that isn't in the list. */
function showForgeSpeed(ms) {
  const fs = $("#forge-speed"), v = String(ms);
  if (![...fs.options].some((o) => o.value === v)) { const o = el("option"); o.value = v; o.textContent = `${ms / 1000} s a move`; fs.append(o); }
  fs.value = v;
}

async function setForgeSpeed(ms) {
  if (!S.key) return;
  S.settingPace = true;
  try {
    await api("POST", `/api/games/${S.game}/pace?key=${encodeURIComponent(S.key)}`, { forge_ai_delay_ms: ms });
    put("mtgai-forge-delay", ms);
    if (S.lobby) S.lobby.forge_ai_delay_ms = ms;
  } catch (e) { alert("Could not change the speed: " + e.message); }
  finally { S.settingPace = false; $("#forge-speed").blur(); }
}

// ================================================================ controls

function toggleSide(force) {
  settings.side = force != null ? force : !settings.side;
  saveSettings();
  $("#game").classList.toggle("noside", !settings.side);
  $("#btn-chronicle").classList.toggle("primary", settings.side);
  placeMine();
  updateJump();
  requestAnimationFrame(() => { if (S.shown) renderBoard(S.shown, { animate: false }); updateJump(); });
}

function initControls() {
  $("#jump-mine").onclick = () => {
    if (!settings.side) { mine.pop = true; placeMine(); updateJump(); return; }
    requestAnimationFrame(() => window.scrollTo({ top: $("#mine").getBoundingClientRect().top + scrollY - 56, behavior: "smooth" }));
  };
  $("#pace").value = settings.pace;
  $("#annstyle").value = settings.ann || "auto";
  $("#annstyle").onchange = (e) => { settings.ann = e.target.value; saveSettings(); $("#banner").classList.add("hidden"); $("#feed").replaceChildren(); };
  $("#cardsize").value = settings.size;
  $("#opt-images").checked = settings.images;
  $("#pace").onchange = (e) => { settings.pace = e.target.value; saveSettings(); if (settings.pace === "off") announcer.clear(); };
  $("#cardsize").onchange = (e) => { settings.size = e.target.value; saveSettings(); if (S.shown) renderBoard(S.shown, { animate: false }); };
  $("#opt-images").onchange = (e) => { settings.images = e.target.checked; saveSettings(); faceSig.clear(); if (S.shown) renderBoard(S.shown, { animate: false }); };
  $("#btn-chronicle").onclick = () => toggleSide();
  $("#btn-rematch").onclick = () => spawnGame("rematch");
  $("#btn-concede").onclick = concedeMine;
  $("#forge-speed").onchange = (e) => setForgeSpeed(Number(e.target.value));
  $("#btn-close").onclick = closeGame;
  $("#tl-branch").onclick = () => spawnGame("branch");
  const vp = $("#viewpanel"), vb = $("#btn-view");
  vb.onclick = (e) => { e.stopPropagation(); vp.classList.toggle("hidden"); vb.setAttribute("aria-expanded", String(!vp.classList.contains("hidden"))); };
  document.addEventListener("mousedown", (e) => { if (!vp.contains(e.target) && e.target !== vb) { vp.classList.add("hidden"); vb.setAttribute("aria-expanded", "false"); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") vp.classList.add("hidden"); });
  $("#dl-record").onclick = async (e) => {
    e.preventDefault();
    try {
      const r = await api("GET", `/api/games/${S.game}/record?key=${encodeURIComponent(S.key || "")}`);
      const out = { ...r.summary, events: String(r.events || "").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return l; } }), final_state: r.final_state };
      const a = el("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
      a.download = `${S.game}-history.json`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err) { alert("Could not get the history: " + err.message); }
  };
  $("#btn-help").onclick = () => $("#help").classList.remove("hidden");
  $("#help-close").onclick = () => $("#help").classList.add("hidden");
  $("#help").onclick = (e) => { if (e.target.id === "help") $("#help").classList.add("hidden"); };
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
    $("#chron").classList.toggle("hidden", b.dataset.tab !== "chron");
    $("#log").classList.toggle("hidden", b.dataset.tab !== "log");
  }));
  $("#game").classList.toggle("noside", !settings.side);
  $("#btn-chronicle").classList.toggle("primary", settings.side);
  // re-fit the cards whenever the table changes size (window, side panel, browser zoom)
  let rt, lastSize = "";
  new ResizeObserver(() => {
    const t = $("#table"), sz = t.clientWidth + "x" + t.clientHeight;
    if (sz === lastSize) return;
    lastSize = sz;
    clearTimeout(rt); rt = setTimeout(() => { if (S.shown) renderBoard(S.shown, { animate: false }); timelineUI.build(); }, 80);
  }).observe($("#table"));
}

initControls();
timelineUI.init();
// arrows follow their cards when the layout settles (web fonts, images, scrolling panels)
setInterval(() => { if (S.shown && !document.hidden) drawArrows(S.shown); }, 1000);
document.fonts?.ready.then(() => { if (S.shown) renderBoard(S.shown, { animate: false }); });
initLobby();
refreshGames();
window.addEventListener("hashchange", showRoute);
showRoute();

// Same-origin postMessage bridge so My MTG Collection's Battle Arena tab can launch Vault deck matches directly
const handledStartRequests = new Set();
window.addEventListener("message", async (ev) => {
  if (ev.origin !== location.origin) return;
  const msg = ev.data;
  if (!msg || typeof msg !== "object") return;
  const reply = (payload) => {
    try { (ev.source || window.parent)?.postMessage(payload, location.origin); } catch {}
  };
  if (msg.type === "mtg-collection:ping") {
    reply({ type: "mtg-arena:ready" });
    return;
  }
  if (msg.type === "mtg-collection:close-active") {
    if (S.game && S.key) {
      try {
        await api("POST", `/api/games/${encodeURIComponent(S.game)}/close?key=${encodeURIComponent(S.key)}`, {});
      } catch {}
    }
    clearTimeout(S.timer);
    location.hash = "";
    reply({ type: "mtg-arena:closed" });
    return;
  }
  if (msg.type === "mtg-collection:start-match" && msg.payload) {
    if (msg.requestId) {
      if (handledStartRequests.has(msg.requestId)) return;
      handledStartRequests.add(msg.requestId);
    }
    try {
      const data = await api("POST", "/api/games", msg.payload);
      saveKey(data.game_id, data.host_key);
      // Auto-join the first Human seat (if any) so the player drops straight onto the tabletop
      const humanSeats = (data.seats || []).filter((s) => s.controller === "human");
      let initialPersp = "all";
      if (humanSeats.length === 1) {
        const hs = humanSeats[0];
        try {
          const joined = await api(
            "POST",
            `/api/games/${encodeURIComponent(data.game_id)}/join?key=${encodeURIComponent(data.host_key)}`,
            { seat: hs.seat, name: hs.name }
          );
          if (joined?.token) {
            saveToken(data.game_id, hs.seat, joined.token);
            initialPersp = String(hs.seat);
          }
        } catch {}
      }
      const missingCardsBySeat = (data.seats || [])
        .filter((st) => Array.isArray(st.deck?.missing_cards) && st.deck.missing_cards.length > 0)
        .map((st) => ({
          seat: st.seat,
          deckName: st.deck?.name || `Seat ${st.seat + 1}`,
          missing: st.deck.missing_cards,
        }));
      const nextHash = `#game=${encodeURIComponent(data.game_id)}&key=${encodeURIComponent(data.host_key)}${initialPersp !== "all" ? `&p=${encodeURIComponent(initialPersp)}` : ""}`;
      if (location.hash === nextHash) {
        showRoute();
      } else {
        location.hash = nextHash;
      }
      reply({
        type: "mtg-arena:match-started",
        requestId: msg.requestId,
        gameId: data.game_id,
        hostKey: data.host_key,
        format: data.format,
        viewerPath: `/arena/${nextHash}`,
        seats: data.seats || [],
        missingCardsBySeat,
      });
    } catch (err) {
      reply({
        type: "mtg-arena:match-error",
        requestId: msg.requestId,
        error: err?.message || "Failed to start Battle Arena match.",
      });
    }
  }
});
if (window.parent && window.parent !== window) {
  try { window.parent.postMessage({ type: "mtg-arena:ready" }, location.origin); } catch {}
}

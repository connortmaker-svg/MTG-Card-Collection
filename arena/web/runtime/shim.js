// Loaded before app.js. The viewer talks to "/api/..." as it always did; this answers those calls without a server:
// games this browser hosts are answered by the arena running in a Web Worker (runtime/worker.js), games hosted by
// another browser are reached peer-to-peer (runtime/p2p.js). This browser also lets other browsers and agent bridges
// reach the games it hosts.
"use strict";
(function () {
  const realFetch = window.fetch.bind(window);
  const here = new URL(".", document.currentScript ? document.currentScript.src : location.href);
  const siteBase = new URL("..", here); // web/
  const store = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

  // ------------------------------------------------------------------------------------------ this browser's peer id
  // one per browser, kept, so links handed out earlier still reach it; a second tab hosting at once gets its own
  let peerId = sessionStorage.getItem("mtgai-peer-id") || store("mtgai-peer-id", null);
  const newId = () => { const a = new Uint8Array(14); crypto.getRandomValues(a); return "mtgarena-" + [...a].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); };
  if (!peerId) { peerId = newId(); put("mtgai-peer-id", peerId); }
  sessionStorage.setItem("mtgai-peer-id", peerId);

  let config = {};
  const configP = realFetch(new URL("config.json", siteBase)).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((c) => { config = c || {}; return config; });
  /** The address other people open: config.json's public_url, else this page's own address. */
  const siteUrl = () => String(config.public_url || new URL(".", location.href).href).replace(/\/+$/, "");

  // ------------------------------------------------------------------------------------------ the local arena (lazy; skipped in server_mode!)
  let worker = null;
  const waiting = new Map();
  let seq = 0, readyResolve = null, workerFailed = null;
  let ready = null;
  const sendEnv = () => {
    if (worker) worker.postMessage({ kind: "env", env: { siteUrl: siteUrl(), peerId } });
  };
  function ensureLocalWorker() {
    if (worker) return ready;
    ready = new Promise((r) => (readyResolve = r));
    worker = new Worker(new URL("worker.js", here), { type: "module", credentials: "same-origin" });
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.kind === "ready") readyResolve();
      else if (m.kind === "res") { const w = waiting.get(m.id); waiting.delete(m.id); w?.(m.res); }
    };
    worker.onerror = (e) => {
      const msg = e?.message || "Battle Arena Web Worker failed to start.";
      console.error("arena worker", msg, e);
      workerFailed = msg;
      readyResolve();
      for (const [, w] of waiting) w({ status: 500, body: { error: msg } });
      waiting.clear();
    };
    sendEnv();
    return ready;
  }
  async function local(req) {
    await ensureLocalWorker();
    if (workerFailed) return { status: 500, body: { error: workerFailed } };
    const id = ++seq;
    return new Promise((resolve) => { waiting.set(id, resolve); worker.postMessage({ kind: "req", id, req }); });
  }

  // ------------------------------------------------------------------------------------------ peers
  let p2p = null;
  const p2pMod = () => (p2p = p2p || import(new URL("p2p.js", here).href));
  let host = null;
  /** Lets other browsers reach this browser's games only when explicitly enabled in config.json (disabled by default for privacy). */
  async function startHosting() {
    if (host || !config.enable_p2p) return;
    const { PeerHost } = await p2pMod();
    host = new PeerHost(peerId, (req) => local(req), (st) => {
      if (st === "id-taken") {
        // another tab of this browser has the id: this tab gets its own
        host = null; peerId = newId(); sessionStorage.setItem("mtgai-peer-id", peerId); sendEnv(); startHosting();
      }
    });
  }
  /** game id → the host peer's id, for games this browser joined through a link. */
  const remoteGames = () => store("mtgai-peers", {});
  function notePeerFromHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const g = h.get("game"), p = h.get("peer");
    if (g && p && p !== peerId) { const m = remoteGames(); if (m[g] !== p) { m[g] = p; put("mtgai-peers", m); } }
  }
  notePeerFromHash();
  window.addEventListener("hashchange", notePeerFromHash, true);
  const clients = new Map();
  function client(id) {
    let c = clients.get(id);
    if (!c) { c = p2pMod().then(({ PeerClient }) => new PeerClient(id)); clients.set(id, c); }
    return c;
  }
  async function remote(peer, req) {
    try { return await (await client(peer)).request(req); }
    catch (e) { return { status: 503, body: { error: `Cannot reach the host's browser (${e.message}). It may be closed, or offline.` } }; }
  }

  const homePeerId = () => store("mtgai-peer-id", null);

  /** Which host a request goes to: null = this browser. */
  function peerFor(path, headers) {
    const m = /^\/api\/games\/([^/]+)/.exec(path);
    const rg = remoteGames();
    if (m) return rg[decodeURIComponent(m[1])] || null;
    if (/^\/api\/agent\//.test(path)) {
      const auth = headers.authorization || "";
      const tok = auth.replace(/^bearer\s+/i, "").trim();
      const tokens = store("mtgai-tokens", {});
      for (const [g, seats] of Object.entries(tokens)) if (Object.values(seats).includes(tok)) return rg[g] || null;
    }
    return null;
  }

  async function handle(method, url, headers, body) {
    const req = { method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers, body };
    // the list of games: this browser's, and those of hosts it joined
    if (req.path === "/api/games" && method === "GET") {
      const mine = await local(req);
      const home = !primary && homePeerId() !== peerId ? homePeerId() : null; // this browser's host tab
      const peers = [...new Set([...Object.values(remoteGames()), ...(home ? [home] : [])])];
      const others = await Promise.all(peers.map((p) => Promise.race([remote(p, req), new Promise((r) => setTimeout(() => r(null), 2500))])));
      const known = remoteGames();
      const games = [...(mine.body.games || [])];
      others.forEach((o, i) => { for (const g of o?.body?.games || []) if ((known[g.game_id] || peers[i] === home) && !games.some((x) => x.game_id === g.game_id)) games.push(g); });
      return { status: 200, body: { games } };
    }
    const peer = peerFor(req.path, headers);
    let res = peer ? await remote(peer, req) : await local(req);
    if (!peer && !primary && homePeerId() && (res.status === 404 || (res.status === 401 && /Unknown token/.test(res.body?.error || ""))) && /^\/api\/(games\/[^/]+|agent\/)/.test(req.path)) {
      // a game this browser hosts in its other tab
      const other = await remote(homePeerId(), req);
      if (other.status !== 503) res = other;
    }
    if (!peer && method === "POST" && res.status === 200 && /^\/api\/games(\/[^/]+\/(rematch|branch))?$/.test(req.path)) startHosting();
    if (peer && res.status === 200 && res.body && res.body.game_id && /\/(rematch|branch)$/.test(req.path)) {
      // a new game started from a remote host's game lives on that host too
      const m = remoteGames(); m[res.body.game_id] = peer; put("mtgai-peers", m);
    }
    return res;
  }

  window.fetch = async function (input, init) {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
    // Avoid intercepting requests already aimed at our Vault/Server Arena endpoints
    if (url.pathname.startsWith("/api/arena/") || url.pathname.startsWith("/api/vault/") || url.pathname.startsWith("/api/scryfall/")) {
      return realFetch(input, init);
    }
    const cfg = await configP;
    if (cfg && cfg.server_mode && cfg.server_api_base) {
      const targetUrl = String(cfg.server_api_base).replace(/\/+$/, "") + url.pathname + url.search;
      const forwardInit = { ...(init || {}), credentials: "same-origin" };
      const forwardHeaders = new Headers(
        forwardInit.headers || (typeof input === "object" && input ? input.headers : undefined)
      );
      const authVal = forwardHeaders.get("authorization");
      if (authVal && (/^bearer\s+/i.test(authVal) || authVal.trim().startsWith("seat-"))) {
        // Carry the Arena seat token on X-Agent-Token instead of Authorization so we never
        // overwrite the browser's cached HTTP Basic Auth header for the password-protected Vault!
        const seatToken = authVal.replace(/^bearer\s+/i, "").trim();
        if (seatToken) forwardHeaders.set("X-Agent-Token", seatToken);
        forwardHeaders.delete("authorization");
      }
      forwardInit.headers = forwardHeaders;
      return realFetch(targetUrl, forwardInit);
    }
    init = init || {};
    const headers = {};
    const h = new Headers(init.headers || (typeof input === "object" ? input.headers : undefined));
    h.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    let body = null;
    if (init.body != null) { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    const res = await handle((init.method || "GET").toUpperCase(), url, headers, body);
    const out = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(res.status === 204 || res.status === 302 ? null : out, {
      status: res.status === 302 ? 200 : res.status,
      headers: { "Content-Type": res.type || "application/json; charset=utf-8", ...(res.headers || {}) },
    });
  };

  /** For the viewer: links to a game that other browsers can open (with the host's peer id). */
  window.arena = {
    peerId: () => peerId,
    siteUrl,
    hostOf: (game) => remoteGames()[game] || peerId,
    link: (hash, game) => `${siteUrl()}/#${hash}&peer=${encodeURIComponent(remoteGames()[game] || peerId)}`,
    startHosting,
  };
  // One tab of this browser is the host: it brings back the games of a reloaded page and answers other browsers and
  // agent bridges with this browser's peer id. Any other tab reaches those games through it, as another browser would.
  let primary = false;
  const homePeer = store("mtgai-peer-id", null);
  const becomeHost = () => {
    primary = true;
    peerId = homePeer || peerId;
    sessionStorage.setItem("mtgai-peer-id", peerId);
    configP.then((cfg) => {
      // In server_mode, games live on the Vault server — no browser Web Worker or IndexedDB restore needed!
      if (cfg && cfg.server_mode) return;
      ensureLocalWorker().then(() => worker.postMessage({ kind: "restore" }));
      if (Object.keys(store("mtgai-keys", {})).length) startHosting();
    });
  };
  if (navigator.locks?.request) {
    navigator.locks.request("mtg-arena-host", { ifAvailable: true }, (lock) => {
      if (!lock) {
        // another tab hosts: this one gets its own peer id for any game it creates itself
        if (peerId === homePeer) { peerId = newId(); sessionStorage.setItem("mtgai-peer-id", peerId); sendEnv(); }
        return null;
      }
      becomeHost();
      return new Promise(() => {}); // held while this tab is open
    });
  } else becomeHost();
  window.arena.isHostTab = () => primary;
  window.arena.homePeer = () => homePeer;
})();

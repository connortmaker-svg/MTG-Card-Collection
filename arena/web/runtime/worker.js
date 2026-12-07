// The arena's "server", running in a Web Worker of the host's page: games, seats, the engine and the API. The page
// (shim.js) forwards every /api request here: its own, and those other browsers and agent bridges send over WebRTC.

import { Arena } from "./api.js";

let env = { siteUrl: "", peerId: null };
const base = new URL("../", import.meta.url).href;
const text = async (p) => { const r = await fetch(base + p); return r.ok ? r.text() : ""; };

const arena = new Arena({
  siteUrl: () => env.siteUrl,
  peerId: () => env.peerId,
  docs: () => text("AGENT_API.md"),
  openapi: () => text("openapi.json"),
});

self.onmessage = async (e) => {
  const m = e.data || {};
  if (m.kind === "env") { env = { ...env, ...m.env }; return; }
  // only the tab that hosts brings back the games of a reloaded page (shim.js holds a lock for that)
  if (m.kind === "restore") { arena.restore(); return; }
  if (m.kind !== "req") return;
  let res;
  try { res = await arena.handle(m.req); }
  catch (err) { res = { status: 500, body: { error: String(err?.message || err) } }; }
  self.postMessage({ kind: "res", id: m.id, res });
};

self.postMessage({ kind: "ready" });

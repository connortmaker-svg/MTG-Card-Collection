// Decks: Archidekt links, pasted deck lists, the precons converted from Forge's deck files (web/data/precons), the
// Archidekt decks played here before, and random decks. Every source becomes the same deck object:
// {name, url, entries: [{name, count, set?, number?, section: "main"|"commander"|"sideboard"}]}; resolveDeck() then
// looks the cards up (Scryfall) and reports the ones nobody knows.

import { store } from "./store.js";
import { lookupCards } from "./cards.js";
import { randomDeck } from "./randomdeck.js";

let fetchImpl = (...a) => fetch(...a);
let dataBase = new URL("../data/", import.meta.url).href;
export function setDeckFetch(f, base) { fetchImpl = f; if (base) dataBase = base; }

export class DeckError extends Error {}

const ARCHIDEKT_ID = /archidekt\.com\/(?:api\/)?decks\/(\d+)/i;

export function isRandom(url) { return /^\s*random/i.test(url || ""); }
export function isPrecon(url) { return /^\s*precon:/i.test(url || ""); }
export function isPasted(url) { return /^\s*list:/i.test(url || "") || /\n/.test(url || ""); }

export function archidektId(url) {
  const m = ARCHIDEKT_ID.exec(url || "");
  if (m) return m[1];
  if (/^\s*\d+\s*$/.test(url || "")) return url.trim();
  throw new DeckError("Not an Archidekt deck URL: " + url);
}

/** Archidekt's public deck JSON (https://archidekt.com/api/decks/<id>/) as a deck. */
export function fromArchidektJson(d, url) {
  const name = d.name || "Archidekt deck";
  const excluded = new Set(["Maybeboard"]), premier = new Set();
  for (const c of d.categories || []) {
    if (c.includedInDeck === false) excluded.add(c.name);
    if (c.isPremier) premier.add(c.name);
  }
  const entries = [];
  for (const e of d.cards || []) {
    if (e.deletedAt) continue;
    const qty = e.quantity | 0;
    if (qty <= 0) continue;
    const cats = Array.isArray(e.categories) ? e.categories : [];
    const primary = cats[0] || "";
    if (excluded.has(primary)) continue;
    const section = cats.some((c) => premier.has(c)) ? "commander" : /^sideboard$/i.test(primary) ? "sideboard" : "main";
    const card = e.card || {};
    const cname = card.oracleCard?.name || card.name;
    if (!cname) continue;
    entries.push({ name: cname, count: qty, set: card.edition?.editioncode || undefined, number: card.collectorNumber || undefined, section });
  }
  return { name, url, entries };
}

export async function fromArchidekt(url) {
  const id = archidektId(url.trim());
  let body = null, err = null;
  try {
    // Prefer our own same-origin Express proxy so Archidekt links work on any host/domain (no CORS block)
    const proxyUrl = new URL(`/api/arena/archidekt?id=${encodeURIComponent(id)}`, self.location?.href || "http://localhost/").href;
    const pr = await fetchImpl(proxyUrl, { headers: { Accept: "application/json" }, credentials: "same-origin" });
    if (pr.ok) {
      body = await pr.json();
      await store.put("decks", "archidekt:" + id, { json: body, when: Date.now() });
    }
  } catch { /* fall through to direct Archidekt fetch */ }
  if (!body) {
    try {
      const r = await fetchImpl(`https://archidekt.com/api/decks/${id}/`, { headers: { Accept: "application/json" } });
      if (!r.ok) throw new DeckError(`Archidekt returned HTTP ${r.status} for deck ${id}`);
      body = await r.json();
      await store.put("decks", "archidekt:" + id, { json: body, when: Date.now() });
    } catch (e) {
      err = e;
      const cached = await store.get("decks", "archidekt:" + id);
      if (cached) body = cached.json;
    }
  }
  if (!body) {
    if (err instanceof DeckError) throw err;
    throw new DeckError("Could not load the deck from Archidekt. Paste the deck list (Archidekt: Export → copy) into the deck field instead.");
  }
  return fromArchidektJson(body, `https://archidekt.com/decks/${id}`);
}

/**
 * A pasted deck list: "4 Lightning Bolt", "1x Sol Ring (C21) 263", Archidekt's "1x Name (set) 123 [Category]" export,
 * MTGO/Arena style with "Commander"/"Sideboard"/"Deck" headers. Cards in a [Commander] category, or under a
 * Commander header, are the commanders; Maybeboard is left out.
 */
export function fromText(text, name) {
  const entries = [];
  let section = "main";
  for (let raw of String(text).replace(/^\s*list:/i, "").split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("#")) continue;
    const head = line.replace(/:$/, "").toLowerCase();
    if (/^(deck|main|maindeck|main deck|mainboard)$/.test(head)) { section = "main"; continue; }
    if (/^(commander|commanders)$/.test(head)) { section = "commander"; continue; }
    if (/^(sideboard|side)$/.test(head)) { section = "sideboard"; continue; }
    if (/^(maybeboard|maybe|considering)$/.test(head)) { section = "skip"; continue; }
    if (/^(companion|about|name)\b/.test(head) && !/^\d/.test(line)) { section = head.startsWith("companion") ? "sideboard" : section; continue; }
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line);
    if (!m) continue;
    let rest = m[2].trim(), sec = section;
    const cat = /\[([^\]]*)\]/.exec(rest);
    if (cat) {
      if (/commander/i.test(cat[1])) sec = "commander";
      else if (/maybe/i.test(cat[1])) sec = "skip";
      else if (/^sideboard/i.test(cat[1])) sec = "sideboard";
      rest = rest.replace(/\[[^\]]*\]/g, "").trim();
    }
    rest = rest.replace(/\^[^^]*\^/g, "").replace(/\*[A-Z]\*$/i, "").trim();
    let set, number;
    const pm = /^(.*?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★\-]+))?\s*$/.exec(rest);
    if (pm) { rest = pm[1].trim(); set = pm[2]; number = pm[3]; }
    if (sec === "skip") continue;
    entries.push({ name: rest, count: parseInt(m[1], 10), set, number, section: sec });
  }
  if (!entries.length) throw new DeckError("The pasted deck list has no cards (lines like \"4 Lightning Bolt\").");
  return { name: name || "Pasted deck", url: "list", entries };
}

let preconIndex = null;
async function precons() {
  if (!preconIndex) {
    try {
      const r = await fetchImpl(dataBase + "precons/index.json");
      preconIndex = r.ok ? await r.json() : [];
    } catch { preconIndex = []; }
  }
  return preconIndex;
}

/** A precon by its id ("precon:commander/Abzan Armor [TDC] [2025]"). */
export async function fromPrecon(id) {
  const spec = id.trim().slice("precon:".length);
  const slash = spec.indexOf("/");
  if (slash < 0) throw new DeckError("A precon is \"precon:commander/<name>\" or \"precon:constructed/<name>\".");
  const kind = spec.slice(0, slash).toLowerCase(), file = spec.slice(slash + 1).replace(/\.dck$/, "");
  if (kind !== "commander" && kind !== "constructed") throw new DeckError(`Unknown precon kind '${kind}'.`);
  if (/[\\/]|\.\./.test(file)) throw new DeckError("Bad precon name.");
  const r = await fetchImpl(dataBase + "precons/" + kind + "/" + encodeURIComponent(file) + ".json");
  if (!r.ok) throw new DeckError(`No precon named '${file}'.`);
  const d = await r.json();
  const entries = [
    ...d.commanders.map((c) => ({ ...c, section: "commander" })),
    ...d.main.map((c) => ({ ...c, section: "main" })),
    ...(d.sideboard || []).map((c) => ({ ...c, section: "sideboard" })),
  ];
  return { name: d.name, url: `precon:${kind}/${file}`, entries };
}

/** The deck list: Archidekt decks played here before (newest first), then every precon. */
export async function deckList() {
  const recent = (await store.all("decks")).filter((x) => x.key.startsWith("archidekt:") && x.value?.json)
    .sort((a, b) => (b.value.when || 0) - (a.value.when || 0))
    .map((x) => { const id = x.key.slice("archidekt:".length); return { id: "https://archidekt.com/decks/" + id, name: x.value.json.name || "Archidekt deck " + id, group: "Played here before" }; });
  return { decks: [...recent, ...(await precons())] };
}

/** Any deck_url a seat may give: an Archidekt link, a pasted list ("list:…"), a precon id, or "random[:commander]". */
export async function loadDeck(url, opts = {}) {
  const u = String(url || "").trim();
  if (isRandom(u)) return randomDeck(opts.commander);
  if (isPrecon(u)) return fromPrecon(u);
  if (isPasted(url)) return fromText(url);
  return fromArchidekt(u);
}

/**
 * Looks every card of a deck up and splits it into the engine's sections. Returns
 * {name, url, hasCommander, commanders: [names], mainCount, missing: [names], main: [scry], commandersData: [scry],
 *  sideboard: [scry]} with one entry per copy.
 */
export async function resolveDeck(deck) {
  const found = await lookupCards(deck.entries);
  const r = { name: deck.name, url: deck.url, hasCommander: false, commanders: [], mainCount: 0, missing: [], main: [], commandersData: [], sideboard: [] };
  deck.entries.forEach((e, i) => {
    const c = found.get(i);
    if (!c) { r.missing.push(e.name); return; }
    for (let k = 0; k < e.count; k++) {
      if (e.section === "commander") r.commandersData.push(c);
      else if (e.section === "sideboard") r.sideboard.push(c);
      else r.main.push(c);
    }
    if (e.section === "commander") { r.hasCommander = true; r.commanders.push(c.name); }
    if (e.section === "main") r.mainCount += e.count;
  });
  return r;
}

/** Convert a Vault CardData object directly into Ironsmith's slim Scryfall shape (avoids Scryfall lookups). */
function vaultCardToSlim(c) {
  if (!c || !c.name || !c.typeLine) return null;
  const img = (c.imageNormal || c.imageSmall)
    ? { normal: c.imageNormal || c.imageSmall, small: c.imageSmall || c.imageNormal }
    : undefined;
  const o = {
    name: c.name,
    layout: c.layout || "normal",
    mana_cost: c.manaCost || "",
    cmc: typeof c.cmc === "number" ? c.cmc : 0,
    type_line: c.typeLine || "",
    oracle_text: c.oracleText || "",
    power: c.power,
    toughness: c.toughness,
    loyalty: c.loyalty,
    colors: Array.isArray(c.colors) ? c.colors : [],
    color_identity: Array.isArray(c.colorIdentity) ? c.colorIdentity : [],
    set: c.setCode ? String(c.setCode).toLowerCase() : "",
    collector_number: c.collectorNumber || "",
    image_uris: img,
    legal_commander: c.commanderLegal || "legal",
    rarity: c.rarity || "common",
  };
  if (Array.isArray(c.faces) && c.faces.length >= 2) {
    o.card_faces = c.faces.map((f) => ({
      name: f.name || "",
      mana_cost: f.manaCost || "",
      type_line: f.typeLine || "",
      oracle_text: f.oracleText || "",
      power: f.power,
      toughness: f.toughness,
      loyalty: f.loyalty,
      image_uris: f.imageNormal ? { normal: f.imageNormal, small: f.imageNormal } : undefined,
    }));
  }
  return o;
}

/**
 * Resolve a deck object sent directly from My MTG Collection Vault:
 * { name, commanders: [{ name, quantity, ...cardFields }], main: [{ name, quantity, ...cardFields }] }
 * Uses inline card data immediately and only queries Scryfall for cards missing oracle/type info.
 */
export async function resolveDirectDeck(deckObj) {
  if (!deckObj || typeof deckObj !== "object") throw new DeckError("Invalid deck payload.");
  const name = String(deckObj.name || "Vault Deck").trim() || "Vault Deck";
  const rawItems = [
    ...(Array.isArray(deckObj.commanders) ? deckObj.commanders.map((c) => ({ ...c, section: "commander" })) : []),
    ...(Array.isArray(deckObj.main) ? deckObj.main.map((c) => ({ ...c, section: "main" })) : []),
  ];
  if (!rawItems.length) throw new DeckError(`Deck "${name}" has no cards.`);

  const preResolved = new Map();
  const needLookup = [];
  const needIdx = [];
  rawItems.forEach((item, i) => {
    const slim = vaultCardToSlim(item);
    if (slim) preResolved.set(i, slim);
    else {
      needIdx.push(i);
      needLookup.push({ name: item.name, set: item.setCode || item.set, number: item.collectorNumber || item.number });
    }
  });
  if (needLookup.length > 0) {
    const found = await lookupCards(needLookup);
    needIdx.forEach((origIdx, k) => {
      const hit = found.get(k);
      if (hit) preResolved.set(origIdx, hit);
    });
  }

  const r = { name, url: "vault:" + name, hasCommander: false, commanders: [], mainCount: 0, missing: [], main: [], commandersData: [], sideboard: [] };
  rawItems.forEach((item, i) => {
    const c = preResolved.get(i);
    const count = Math.max(1, parseInt(item.quantity ?? item.count ?? 1, 10) || 1);
    if (!c) { r.missing.push(item.name || "Unknown card"); return; }
    for (let k = 0; k < count; k++) {
      if (item.section === "commander") r.commandersData.push(c);
      else r.main.push(c);
    }
    if (item.section === "commander") { r.hasCommander = true; r.commanders.push(c.name); }
    else r.mainCount += count;
  });
  return r;
}

/** What the lobby shows about a deck. */
export function deckSummary(r) {
  return { name: r.name, url: r.url, commanders: r.commanders, main_count: r.mainCount, format: r.hasCommander ? "commander" : "constructed", missing_cards: r.missing };
}

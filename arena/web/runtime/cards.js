// Card data (Oracle text, types, costs, faces, image links) from Scryfall's public API, which browsers may call
// directly. Looked-up cards are kept in the host's storage, so a deck played before loads without the network.

import { store } from "./store.js";

const API = "https://api.scryfall.com";
const BATCH = 75;          // Scryfall's limit per /cards/collection request
const SPACING_MS = 110;    // Scryfall asks for 50–100 ms between requests

let fetchImpl = (...a) => fetch(...a);
export function setFetch(f) { fetchImpl = f; }

let lastCall = 0;
async function pace() {
  const wait = lastCall + SPACING_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

/** The fields of a Scryfall card this app uses (the full objects are large). */
function slim(c) {
  const img = (u) => (u ? { normal: u.normal, small: u.small } : undefined);
  const o = {
    name: c.name, layout: c.layout, mana_cost: c.mana_cost, cmc: c.cmc, type_line: c.type_line, oracle_text: c.oracle_text,
    power: c.power, toughness: c.toughness, loyalty: c.loyalty, defense: c.defense, keywords: c.keywords,
    colors: c.colors, color_identity: c.color_identity, set: c.set, collector_number: c.collector_number,
    image_uris: img(c.image_uris), legal_commander: c.legalities?.commander, rarity: c.rarity,
  };
  if (c.card_faces) o.card_faces = c.card_faces.map((f) => ({
    name: f.name, mana_cost: f.mana_cost, type_line: f.type_line, oracle_text: f.oracle_text, power: f.power,
    toughness: f.toughness, loyalty: f.loyalty, defense: f.defense, colors: f.colors, image_uris: img(f.image_uris),
  }));
  return o;
}

const norm = (n) => String(n || "").trim().toLowerCase();
const front = (n) => String(n || "").split(" // ")[0].trim();
const printKey = (set, num) => `print:${norm(set)}:${norm(num)}`;

async function collection(identifiers) {
  await pace();
  const r = await fetchImpl(API + "/cards/collection", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ identifiers }),
  });
  if (r.status === 429) { await new Promise((res) => setTimeout(res, 1000)); return collection(identifiers); }
  if (!r.ok) throw new Error("Scryfall returned HTTP " + r.status);
  return r.json();
}

/**
 * Looks up cards: entries [{name, set?, number?}] → Map(entry index → slim card) (missing ones are absent). The
 * printing (set + collector number) is used when Scryfall knows it, otherwise the card by name.
 */
export async function lookupCards(entries) {
  const out = new Map();
  const want = [];
  const cachedPrint = await store.getMany("cards", entries.map((e) => (e.set && e.number ? printKey(e.set, e.number) : e.set ? `set:${norm(e.set)}:${norm(e.name)}` : "-")));
  const cachedName = await store.getMany("cards", entries.map((e) => "name:" + norm(e.name)));
  entries.forEach((e, i) => {
    const hit = cachedPrint[i] || cachedName[i] || null;
    if (hit) out.set(i, hit); else want.push(i);
  });
  // ask Scryfall for the rest: by printing first, then by name (also the front face name of a two-faced card)
  const ask = async (idx, ident) => {
    const misses = [];
    for (let k = 0; k < idx.length; k += BATCH) {
      const chunk = idx.slice(k, k + BATCH);
      const j = await collection(chunk.map(ident));
      const found = j.data || [];
      // results come back in request order with the misses left out; match them by name/printing
      const byName = new Map(), byPrint = new Map();
      for (const c of found) {
        byName.set(norm(c.name), c);
        if (c.card_faces) for (const f of c.card_faces) if (!byName.has(norm(f.name))) byName.set(norm(f.name), c);
        byPrint.set(printKey(c.set, c.collector_number), c);
      }
      for (const i of chunk) {
        const e = entries[i];
        const c = (e.set && e.number && byPrint.get(printKey(e.set, e.number))) || byName.get(norm(e.name)) || byName.get(norm(front(e.name)));
        if (c) {
          const s = slim(c);
          out.set(i, s);
          await store.put("cards", "name:" + norm(e.name), s);
          await store.put("cards", "name:" + norm(c.name), s);
          if (e.set && e.number) await store.put("cards", printKey(e.set, e.number), s);
          else if (e.set) await store.put("cards", `set:${norm(e.set)}:${norm(e.name)}`, s);
        } else misses.push(i);
      }
    }
    return misses;
  };
  let left = want;
  const withPrint = left.filter((i) => entries[i].set && entries[i].number);
  if (withPrint.length) {
    const miss = await ask(withPrint, (i) => ({ set: norm(entries[i].set), collector_number: String(entries[i].number) }));
    left = left.filter((i) => !withPrint.includes(i)).concat(miss);
  }
  const withSet = left.filter((i) => entries[i].set && !entries[i].number);
  if (withSet.length) {
    const miss = await ask(withSet, (i) => ({ name: front(entries[i].name), set: norm(entries[i].set) }));
    left = left.filter((i) => !withSet.includes(i)).concat(miss);
  }
  if (left.length) left = await ask(left, (i) => ({ name: entries[i].name }));
  if (left.length) left = await ask(left, (i) => ({ name: front(entries[i].name) }));
  return out;
}

/** One card by exact name (tokens and odd names included), for the image of something not in any deck. */
export async function namedCard(name, set) {
  const key = "named:" + norm(name) + (set ? ":" + norm(set) : "");
  const hit = await store.get("cards", key);
  if (hit !== undefined) return hit;
  await pace();
  let c = null;
  try {
    const r = await fetchImpl(`${API}/cards/named?exact=${encodeURIComponent(name)}${set ? "&set=" + encodeURIComponent(set) : ""}`);
    if (r.ok) c = slim(await r.json());
  } catch { /* offline */ }
  await store.put("cards", key, c);
  return c;
}

/** A token's picture by its name (Scryfall's token cards), or null. Cached like the other lookups. */
export async function tokenImage(name) {
  const key = "token:" + norm(name);
  const hit = await store.get("cards", key);
  if (hit !== undefined) return hit;
  await pace();
  let url = null;
  try {
    const q = `!"${String(name).replace(/"/g, "")}" type:token`;
    const r = await fetchImpl(`${API}/cards/search?q=${encodeURIComponent(q)}&include_extras=true&order=released`);
    if (r.ok) { const j = await r.json(); url = imageOf(j.data?.[0]); }
  } catch { /* offline */ }
  await store.put("cards", key, url);
  return url;
}

/** The picture of a card: its printing's normal-size image (the face shown for two-faced cards). */
export function imageOf(card, back = false) {
  if (!card) return null;
  if (card.image_uris?.normal) return card.image_uris.normal;
  const f = card.card_faces?.[back ? 1 : 0];
  return f?.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal || null;
}

// Random decks, dealt from the card pool in web/data/cardpool.json (every card that appears in a precon): a 60-card
// deck in one to three colours, or a random legendary commander with a 99-card singleton deck in its colours.

let fetchImpl = (...a) => fetch(...a);
let dataBase = new URL("../data/", import.meta.url).href;
export function setRandomDeckFetch(f, base) { fetchImpl = f; if (base) dataBase = base; }

let pool = null;
async function cardPool() {
  if (!pool) {
    const r = await fetchImpl(dataBase + "cardpool.json");
    if (!r.ok) throw new Error("The card pool for random decks is missing (web/data/cardpool.json).");
    pool = (await r.json()).map(([name, colors, identity, type, cmc, flags]) => ({ name, colors, identity, type, cmc, legend: flags.includes("g"), basic: flags.includes("b") }));
  }
  return pool;
}

const COLOURS = "WUBRG";
const WORDS = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
const BASICS = { W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" };

function colourWords(cs) {
  const list = COLOURS.split("").filter((c) => cs.includes(c)).map((c) => WORDS[c]);
  if (list.length === 5) return "five-colour";
  return list.length ? list.join("-") : "colourless";
}

const pick = (a, rand) => a[Math.floor(rand() * a.length)];
const within = (cs, allowed) => [...cs].every((c) => allowed.includes(c));

/** Spells for a deck: mostly creatures, a curve leaning on two to four mana. */
function chooseSpells(cands, n, rand, singleton) {
  const weight = (c) => (c.type === "C" ? 1.6 : 1) * ([0.5, 1.2, 1.6, 1.5, 1.2, 0.8, 0.5][Math.min(c.cmc, 6)] || 0.2);
  const out = [];
  const left = [...cands];
  while (out.length < n && left.length) {
    const total = left.reduce((a, c) => a + weight(c), 0);
    let r = rand() * total, k = 0;
    while (k < left.length - 1 && (r -= weight(left[k])) > 0) k++;
    const c = left.splice(k, 1)[0];
    const copies = singleton ? 1 : Math.min(4, n - out.length, 2 + Math.floor(rand() * 3));
    for (let i = 0; i < copies; i++) out.push(c.name);
  }
  return out;
}

/** Basic lands split by how many spells of each colour there are. */
function lands(spells, byName, colours, n) {
  const need = Object.fromEntries([...colours].map((c) => [c, 1]));
  for (const s of spells) for (const c of byName.get(s)?.colors || "") if (c in need) need[c]++;
  const total = Object.values(need).reduce((a, b) => a + b, 0);
  const out = [];
  const cs = Object.keys(need);
  cs.forEach((c, i) => {
    const k = i === cs.length - 1 ? n - out.length : Math.round((n * need[c]) / total);
    for (let j = 0; j < k; j++) out.push(BASICS[c]);
  });
  if (!cs.length) for (let j = 0; j < n; j++) out.push("Wastes");
  return out;
}

function count(names) {
  const m = new Map();
  for (const n of names) m.set(n, (m.get(n) || 0) + 1);
  return [...m.entries()].map(([name, c]) => ({ name, count: c, section: "main" }));
}

export async function randomDeck(commander, rand = Math.random) {
  const p = await cardPool();
  const byName = new Map(p.map((c) => [c.name, c]));
  if (commander) {
    const cmdrs = p.filter((c) => c.legend && c.identity.length >= 1);
    const cmd = pick(cmdrs, rand);
    const id = cmd.identity;
    const cands = p.filter((c) => c.type !== "L" && c.name !== cmd.name && within(c.identity, id));
    const spells = chooseSpells(cands, 62, rand, true);
    const nonBasic = p.filter((c) => c.type === "L" && !c.basic && c.identity.length && within(c.identity, id) && [...id].length > 1);
    const duals = [];
    for (let i = 0; i < 6 && nonBasic.length; i++) duals.push(nonBasic.splice(Math.floor(rand() * nonBasic.length), 1)[0].name);
    const land = lands(spells, byName, id, 37 - duals.length);
    return {
      name: "Random: " + cmd.name, url: "random:commander",
      entries: [{ name: cmd.name, count: 1, section: "commander" }, ...count([...spells, ...duals, ...land])],
    };
  }
  const k = rand() < 0.25 ? 1 : rand() < 0.8 ? 2 : 3;
  const cs = [];
  while (cs.length < k) { const c = pick(COLOURS.split(""), rand); if (!cs.includes(c)) cs.push(c); }
  const colours = cs.join("");
  const cands = p.filter((c) => c.type !== "L" && !c.legend && c.colors.length > 0 && within(c.colors, colours) && within(c.identity, colours));
  const spells = chooseSpells(cands, 36, rand, false);
  return { name: `Random ${colourWords(colours)} deck`, url: "random", entries: count([...spells, ...lands(spells, byName, colours, 24)]) };
}

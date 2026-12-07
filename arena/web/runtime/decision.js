// One question put to a player: what the agent sees (payload + options), how its answer is checked, and the answer
// used when it times out. Answers are plain JSON objects, exactly as agents POST them to /api/agent/act.

let SEQ = 0;
export function resetDecisionIds(n = 0) { SEQ = n; }
export const decisionSeq = () => SEQ;

export const norm = (s) => (s == null ? null : String(s).trim().toLowerCase().replace(/^#/, ""));
export const str = (a, k) => (a && a[k] != null && typeof a[k] !== "object" ? String(a[k]) : null);
export const strList = (a, k) => {
  if (!a || a[k] == null) return null;
  if (Array.isArray(a[k])) return a[k].map((x) => (typeof x === "object" && x ? String(x.id ?? x.choice ?? "") : String(x)));
  return [String(a[k])];
};
export const int = (a, k) => {
  if (!a || a[k] == null) return null;
  const n = typeof a[k] === "number" ? a[k] : Number(String(a[k]).trim());
  return Number.isInteger(n) ? n : null;
};
export const bool = (a, k, d) => (a && a[k] != null ? a[k] === true || a[k] === "true" || a[k] === 1 : d);

/** Engine card ids written into prose stay as they are; this keeps the old "(c12)" convention for agents. */
export function withCardIds(s) { return s; }

export class Decision {
  constructor(type, prompt) {
    this.id = "d" + ++SEQ;
    this.type = type;
    this.payload = { id: this.id, type, prompt: String(prompt ?? "").trim() };
    this.options = [];
    this.validator = () => null;
    this.defaultAnswer = {};
    this.answerSummary = null;
    this.reasoning = null;
    this.debug = {};
    this.createdAt = Date.now();
    this.done = false;
  }

  addOption(id, text, value, ref) {
    const o = { id, text, value, ref, extra: {} };
    this.options.push(o);
    return o;
  }

  optionJson(o) {
    const m = { id: o.id, text: o.text };
    if (o.ref && o.ref !== o.id) m[o.ref.startsWith("p") ? "player" : o.ref.startsWith("s") ? "stack_item" : "card"] = o.ref;
    Object.assign(m, o.extra);
    return m;
  }

  toJSON() {
    const m = { ...this.payload };
    if (this.options.length || this.type === "choose" || this.type === "priority") m.options = this.options.map((o) => this.optionJson(o));
    return m;
  }

  /** The option an agent meant: by option id, by the card/player id it stands for, by number or by its text. */
  resolve(s) {
    if (s == null) return null;
    const n = norm(s);
    let o = this.options.find((x) => x.id.toLowerCase() === n);
    if (o) return o;
    const byRef = this.options.filter((x) => x.ref && x.ref.toLowerCase() === n);
    if (byRef.length === 1) return byRef[0];
    if (/^\d+$/.test(n)) {
      o = this.options.find((x) => x.id.toLowerCase() === "o" + n);
      if (o) return o;
      const c = this.options.filter((x) => x.ref && x.ref.toLowerCase() === "c" + n);
      if (c.length === 1) return c[0];
    }
    const byText = this.options.filter((x) => x.text && x.text.trim().toLowerCase() === String(s).trim().toLowerCase());
    return byText.length === 1 ? byText[0] : null;
  }

  /** Reads "choices" (or "choice") and resolves every entry. Returns [error, options]. */
  resolveAll(a, min, max) {
    let raw = strList(a, "choices");
    if (raw == null) raw = strList(a, "choice");
    if (raw == null) return ['Answer must contain "choices": [option ids] (or "choice": "<option id>").', null];
    const seen = [];
    for (const r of raw) {
      const o = this.resolve(r);
      if (!o) return [`Unknown option '${r}'. Valid ids: ${this.optionIds()}`, null];
      if (seen.includes(o)) return [`Option '${r}' was given twice.`, null];
      seen.push(o);
    }
    if (seen.length < min) return [`Choose at least ${min} option(s); you gave ${seen.length}.`, null];
    if (max >= 0 && seen.length > max) return [`Choose at most ${max} option(s); you gave ${seen.length}.`, null];
    return [null, seen];
  }

  optionIds() { return this.options.map((o) => o.id).join(", "); }

  nameIn(listKey, id) {
    const l = this.payload[listKey];
    if (Array.isArray(l)) for (const m of l) if (m && id != null && String(m.id).toLowerCase() === String(id).toLowerCase()) return String(m.name ?? m.text);
    return id;
  }

  /** A readable description of an answer, for the spectators' feed. */
  summarize(a) {
    if (!a) return "(no answer)";
    if (bool(a, "concede", false)) return "conceded";
    try {
      if (Array.isArray(a.attacks)) {
        const s = a.attacks.map((e) => `${this.nameIn("attackers", norm(e.attacker))} → ${this.nameIn("defenders", norm(e.defender))}`).join(", ");
        return s ? "attacks: " + s : "no attack";
      }
      if (Array.isArray(a.blocks)) {
        const s = a.blocks.map((e) => `${this.nameIn("blockers", norm(e.blocker))} blocks ${this.nameIn("attackers", norm(e.attacker))}`).join(", ");
        return s || "no blocks";
      }
      if (bool(a, "auto", false)) return "auto";
      if (a.amounts && typeof a.amounts === "object") return Object.entries(a.amounts).map(([k, v]) => `${v} to ${this.nameIn("targets", norm(k))}`).join(", ");
      if (a.number != null) return "chose " + a.number;
      if (a.text != null) return `"${a.text}"`;
      const ids = strList(a, "order") || strList(a, "choices") || strList(a, "choice");
      if (ids) {
        let s = ids.map((id) => { const o = this.resolve(id); return o ? o.text : id; }).join("; ");
        if (!ids.length) s = "(nothing)";
        if (str(a, "pass_until") === "end_of_turn") s += " (until end of turn)";
        return s;
      }
    } catch { /* fall through */ }
    return JSON.stringify(a);
  }
}

export const truncate = (s, n) => (String(s).length <= n ? String(s) : String(s).slice(0, n - 1) + "…");
export const stripLines = (s) => String(s ?? "").replace(/\r/g, "").replace(/\n+/g, " | ").replace(/\s+/g, " ").trim();

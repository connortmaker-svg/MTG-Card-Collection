package mtgai;

import com.google.gson.JsonObject;

import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;

/**
 * One question put to an agent. The agent-facing part is {@link #payload}; the answer comes back as raw JSON, is
 * checked by {@link #validator} on the HTTP thread (so a bad answer is refused straight away and the decision stays
 * open) and is then handed to the game thread waiting in {@link Seat#ask}.
 */
public final class Decision {
    private static final AtomicLong SEQ = new AtomicLong();

    public static final class Option {
        public final String id;
        public final String text;
        public final Object value;
        public final String ref;      // card/player/stack id this option stands for, if any
        public final Map<String, Object> extra = new LinkedHashMap<>();
        public Option(String id, String text, Object value, String ref) {
            this.id = id; this.text = text; this.value = value; this.ref = ref;
        }
        public Map<String, Object> toJson() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", id);
            m.put("text", withCardIds(text));
            if (ref != null && !ref.equals(id)) m.put(ref.startsWith("p") ? "player" : ref.startsWith("s") ? "stack_item" : "card", ref);
            m.putAll(extra);
            return m;
        }
    }

    public final String id = "d" + SEQ.incrementAndGet();
    public final String type;
    public final Map<String, Object> payload = new LinkedHashMap<>();
    public final List<Option> options = new ArrayList<>();
    public final CompletableFuture<JsonObject> answer = new CompletableFuture<>();
    public final long createdAt = System.currentTimeMillis();
    public Function<JsonObject, String> validator = a -> null;
    /** Used when the decision times out or the game ends while it is open. */
    public JsonObject defaultAnswer = new JsonObject();
    /** Human-readable description of what the agent answered, for the spectator log. */
    public volatile String answerSummary;
    /** Optional short justification the agent gave with its answer (shown to spectators only). */
    public volatile String reasoning;
    /** Kept in the game's history on disk only, never shown to agents (e.g. what was left out of the options and why). */
    public final Map<String, Object> debug = new LinkedHashMap<>();

    public Decision(String type, String prompt) {
        this.type = type;
        payload.put("id", id);
        payload.put("type", type);
        payload.put("prompt", prompt == null ? "" : withCardIds(prompt.trim()));
    }

    /** Forge writes card ids as "Name (123)"; agents see them as "c123". */
    public static String withCardIds(String s) {
        return s == null ? null : s.replaceAll("\\((\\d+)\\)", "(c$1)");
    }

    public Option addOption(String id, String text, Object value, String ref) {
        Option o = new Option(id, text, value, ref);
        options.add(o);
        return o;
    }

    public Map<String, Object> toJson() {
        Map<String, Object> m = new LinkedHashMap<>(payload);
        if (!options.isEmpty() || "choose".equals(type) || "priority".equals(type)) {
            List<Object> os = new ArrayList<>();
            for (Option o : options) os.add(o.toJson());
            m.put("options", os);
        }
        return m;
    }

    /** Finds the option an agent meant: by option id, by the card/player id it stands for, by index or by text. */
    public Option resolve(String s) {
        if (s == null) return null;
        String n = Ids.norm(s);
        for (Option o : options) if (o.id.equalsIgnoreCase(n)) return o;
        Option byRef = null;
        int refs = 0;
        for (Option o : options) if (o.ref != null && o.ref.equalsIgnoreCase(n)) { byRef = o; refs++; }
        if (refs == 1) return byRef;
        if (n.matches("\\d+")) {
            for (Option o : options) if (o.id.equalsIgnoreCase("o" + n)) return o;
            refs = 0;
            for (Option o : options) if (o.ref != null && o.ref.equalsIgnoreCase("c" + n)) { byRef = o; refs++; }
            if (refs == 1) return byRef;
        }
        Option byText = null;
        int texts = 0;
        for (Option o : options) if (o.text != null && o.text.trim().equalsIgnoreCase(s.trim())) { byText = o; texts++; }
        return texts == 1 ? byText : null;
    }

    /** Reads "choices" (or "choice") from an answer and resolves every entry; returns an error message or null. */
    public String resolveAll(JsonObject a, List<Option> out, int min, int max) {
        List<String> raw = Json.strList(a, "choices");
        if (raw == null) raw = Json.strList(a, "choice");
        if (raw == null) return "Answer must contain \"choices\": [option ids] (or \"choice\": \"<option id>\").";
        Set<Option> seen = new LinkedHashSet<>();
        for (String r : raw) {
            Option o = resolve(r);
            if (o == null) return "Unknown option '" + r + "'. Valid ids: " + optionIds();
            if (!seen.add(o)) return "Option '" + r + "' was given twice.";
        }
        if (seen.size() < min) return "Choose at least " + min + " option(s); you gave " + seen.size() + ".";
        if (max >= 0 && seen.size() > max) return "Choose at most " + max + " option(s); you gave " + seen.size() + ".";
        out.addAll(seen);
        return null;
    }

    @SuppressWarnings("unchecked")
    private String nameIn(String listKey, String id) {
        Object l = payload.get(listKey);
        if (l instanceof List<?> list) {
            for (Object o : list) {
                if (o instanceof Map<?, ?> m && id != null && id.equalsIgnoreCase(String.valueOf(m.get("id")))) {
                    Object n = m.get("name");
                    if (n == null) n = m.get("text");
                    return String.valueOf(n);
                }
            }
        }
        return id;
    }

    /** A human-readable description of an answer, for the spectator feed. */
    public String summarize(JsonObject a) {
        if (a == null) return "(no answer)";
        if (Json.bool(a, "concede", false)) return "conceded";
        StringBuilder sb = new StringBuilder();
        try {
            if (a.has("attacks") && a.get("attacks").isJsonArray()) {
                for (var e : a.getAsJsonArray("attacks")) {
                    JsonObject o = e.getAsJsonObject();
                    if (sb.length() > 0) sb.append(", ");
                    sb.append(nameIn("attackers", Ids.norm(Json.str(o, "attacker")))).append(" → ").append(nameIn("defenders", Ids.norm(Json.str(o, "defender"))));
                }
                return sb.length() == 0 ? "no attack" : "attacks: " + sb;
            }
            if (a.has("blocks") && a.get("blocks").isJsonArray()) {
                for (var e : a.getAsJsonArray("blocks")) {
                    JsonObject o = e.getAsJsonObject();
                    if (sb.length() > 0) sb.append(", ");
                    sb.append(nameIn("blockers", Ids.norm(Json.str(o, "blocker")))).append(" blocks ").append(nameIn("attackers", Ids.norm(Json.str(o, "attacker"))));
                }
                return sb.length() == 0 ? "no blocks" : sb.toString();
            }
            if (Json.bool(a, "auto", false)) return "auto";
            if (a.has("amounts") && a.get("amounts").isJsonObject()) {
                for (var e : a.getAsJsonObject("amounts").entrySet()) {
                    if (sb.length() > 0) sb.append(", ");
                    sb.append(e.getValue()).append(" to ").append(nameIn("targets", Ids.norm(e.getKey())));
                }
                return sb.toString();
            }
            if (a.has("number")) return "chose " + Json.str(a, "number");
            if (a.has("text")) return "\"" + Json.str(a, "text") + "\"";
            List<String> ids = Json.strList(a, "order");
            if (ids == null) ids = Json.strList(a, "choices");
            if (ids == null) ids = Json.strList(a, "choice");
            if (ids != null) {
                for (String id : ids) {
                    Option o = resolve(id);
                    if (sb.length() > 0) sb.append("; ");
                    sb.append(o == null ? id : withCardIds(o.text));
                }
                if (ids.isEmpty()) sb.append("(nothing)");
                if ("end_of_turn".equals(Json.str(a, "pass_until"))) sb.append(" (until end of turn)");
                return sb.toString();
            }
        } catch (Exception ignored) { }
        return a.toString();
    }

    public String optionIds() {
        StringBuilder sb = new StringBuilder();
        for (Option o : options) { if (sb.length() > 0) sb.append(", "); sb.append(o.id); }
        return sb.toString();
    }
}

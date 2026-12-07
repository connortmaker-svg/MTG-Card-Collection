package mtgai;

import com.google.gson.*;

import java.util.*;

public final class Json {
    public static final Gson GSON = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
    public static final Gson PRETTY = new GsonBuilder().disableHtmlEscaping().setPrettyPrinting().create();
    private Json() {}

    /** Tiny ordered-map builder: Json.obj("a", 1, "b", "x"). */
    public static Map<String, Object> obj(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }

    public static String str(JsonObject o, String k) {
        if (o == null || !o.has(k) || o.get(k).isJsonNull()) return null;
        JsonElement e = o.get(k);
        return e.isJsonPrimitive() ? e.getAsString() : e.toString();
    }

    public static Integer integer(JsonObject o, String k) {
        if (o == null || !o.has(k) || o.get(k).isJsonNull()) return null;
        try { return o.get(k).getAsInt(); } catch (Exception e) {
            try { return Integer.parseInt(o.get(k).getAsString().trim()); } catch (Exception e2) { return null; }
        }
    }

    public static boolean bool(JsonObject o, String k, boolean def) {
        if (o == null || !o.has(k) || o.get(k).isJsonNull()) return def;
        try { return o.get(k).getAsBoolean(); } catch (Exception e) { return def; }
    }

    /** Reads a list of strings; a single string is treated as a one-element list. */
    public static List<String> strList(JsonObject o, String k) {
        if (o == null || !o.has(k) || o.get(k).isJsonNull()) return null;
        JsonElement e = o.get(k);
        List<String> out = new ArrayList<>();
        if (e.isJsonArray()) {
            for (JsonElement x : e.getAsJsonArray()) out.add(x.isJsonPrimitive() ? x.getAsString() : x.toString());
        } else if (e.isJsonPrimitive()) {
            out.add(e.getAsString());
        }
        return out;
    }
}

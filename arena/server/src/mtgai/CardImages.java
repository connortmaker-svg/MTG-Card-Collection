package mtgai;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Resolves a card name (+ set) to a Scryfall image URL, once, and remembers the answer on disk. The browser is then
 * redirected to Scryfall's image CDN, which has no rate limit, while the API lookups are throttled here.
 *
 * <p>Lookups try, in order: the exact printing (name + set), any printing of the card, Scryfall's fuzzy name match,
 * and for tokens a token search. Only a definite "Scryfall has no such card" is remembered as a miss, and only for a
 * day; network errors and rate limiting are retried rather than cached, so a hiccup never leaves a card without art.
 */
public final class CardImages {
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10))
            .followRedirects(HttpClient.Redirect.NORMAL).build();
    private static final Map<String, String> CACHE = new ConcurrentHashMap<>();
    /** Misses (key → time of the miss), kept in memory only so a restart retries them. */
    private static final Map<String, Long> MISSES = new ConcurrentHashMap<>();
    private static final long MISS_TTL_MS = 24L * 3600 * 1000;
    private static final Path FILE = Config.dataDir().resolve("image-cache.json");
    private static long lastCall = 0;
    private static boolean loaded = false;

    private CardImages() {}

    /** Thrown for failures worth retrying later (network, rate limit, server error). */
    private static final class Transient extends Exception {
        Transient(String m) { super(m); }
    }

    private static synchronized void load() {
        if (loaded) return;
        loaded = true;
        try {
            if (Files.exists(FILE)) {
                Map<String, String> m = Json.GSON.fromJson(Files.readString(FILE), new TypeToken<Map<String, String>>() {}.getType());
                if (m != null) m.forEach((k, v) -> { if (v != null && !v.isEmpty()) CACHE.put(k, v); }); // old caches stored misses as ""
            }
        } catch (Exception e) {
            Log.error("image cache", e);
        }
    }

    private static synchronized void save() {
        try {
            Files.createDirectories(FILE.getParent());
            Files.writeString(FILE, Json.GSON.toJson(CACHE));
        } catch (Exception ignored) { }
    }

    /** Forge display names that Scryfall would not recognise, turned into the printed card name. */
    static String cleanName(String name) {
        String n = name == null ? "" : name.trim();
        n = n.replaceAll("\\s*\\(c?\\d+\\)", "");             // "Grove's Bounty (157)" → "Grove's Bounty"
        n = n.replaceAll("(?i)'s adventure$", "");             // adventure half shown as its own spell
        n = n.replaceAll("(?i)^(A-)", "");                      // Alchemy rebalanced names
        return n.trim();
    }

    static boolean looksLikeToken(String name) {
        return name != null && name.trim().toLowerCase().endsWith(" token");
    }

    /** @return an image URL, or null if Scryfall does not know the card. */
    public static String resolve(String rawName, String set, boolean back) { return resolve(rawName, set, back, false); }

    public static String resolve(String rawName, String set, boolean back, boolean token) {
        load();
        String name = cleanName(rawName);
        if (name.isEmpty()) return null;
        token = token || looksLikeToken(name);
        String key = (name + "|" + (set == null ? "" : set.toLowerCase()) + (back ? "|back" : "") + (token ? "|token" : "")).toLowerCase();
        String hit = CACHE.get(key);
        if (hit != null) return hit;
        Long missAt = MISSES.get(key);
        if (missAt != null && System.currentTimeMillis() - missAt < MISS_TTL_MS) return null;
        try {
            String url = null;
            if (token) url = tokenLookup(name.replaceAll("(?i)\\s+token$", ""), set);
            if (url == null && set != null && !set.isEmpty()) url = named("exact", name, set, back);
            if (url == null) url = named("exact", name, null, back);
            if (url == null && !token) url = named("fuzzy", name, null, back);
            if (url == null && !token && looksLikeToken(rawName)) url = tokenLookup(name, null);
            if (url == null) {
                MISSES.put(key, System.currentTimeMillis());
                return null;
            }
            CACHE.put(key, url);
            save();
            return url;
        } catch (Transient t) {
            Log.info("Card image for " + name + " not available yet (" + t.getMessage() + "); will retry.");
            return null;
        }
    }

    private static JsonObject get(String url) throws Transient {
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                synchronized (CardImages.class) {
                    long wait = lastCall + 110 - System.currentTimeMillis();
                    if (wait > 0) Thread.sleep(wait);
                    lastCall = System.currentTimeMillis();
                }
                HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(15))
                        .header("User-Agent", "mtgai-arena/1.0").header("Accept", "application/json").GET().build();
                HttpResponse<String> r = HTTP.send(req, HttpResponse.BodyHandlers.ofString());
                if (r.statusCode() == 200) return JsonParser.parseString(r.body()).getAsJsonObject();
                if (r.statusCode() == 404 || r.statusCode() == 400) return null;  // a definite "no such card"
                // 429 / 5xx: back off and try again
                Thread.sleep(400L * (attempt + 1));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new Transient("interrupted");
            } catch (Exception e) {
                if (attempt == 2) throw new Transient(e.getMessage());
            }
        }
        throw new Transient("Scryfall kept refusing");
    }

    private static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8); }

    private static String named(String mode, String name, String set, boolean back) throws Transient {
        String q = "https://api.scryfall.com/cards/named?" + mode + "=" + enc(name)
                + (set == null || set.isEmpty() ? "" : "&set=" + enc(set.toLowerCase()));
        JsonObject o = get(q);
        return o == null ? null : imageOf(o, name, back);
    }

    private static String tokenLookup(String name, String set) throws Transient {
        String q = "!\"" + name.replace("\"", "") + "\" t:token" + (set == null || set.isEmpty() ? "" : " (s:t" + set.toLowerCase() + " or s:" + set.toLowerCase() + ")");
        JsonObject o = get("https://api.scryfall.com/cards/search?unique=art&order=released&q=" + enc(q));
        if (o == null && set != null && !set.isEmpty()) return tokenLookup(name, null);
        if (o == null || !o.has("data")) return null;
        JsonArray data = o.getAsJsonArray("data");
        for (JsonElement e : data) {
            String u = imageOf(e.getAsJsonObject(), name, false);
            if (u != null) return u;
        }
        return null;
    }

    /** The "normal" image of the face called {@code name} (or the front/back face), falling back to other sizes. */
    private static String imageOf(JsonObject o, String name, boolean back) {
        if (o.has("card_faces") && !o.has("image_uris")) {
            JsonArray faces = o.getAsJsonArray("card_faces");
            JsonObject pick = null;
            for (JsonElement f : faces) {
                JsonObject fo = f.getAsJsonObject();
                if (fo.has("name") && fo.get("name").getAsString().equalsIgnoreCase(name)) pick = fo;
            }
            if (pick == null && faces.size() > 0) pick = faces.get(back && faces.size() > 1 ? 1 : 0).getAsJsonObject();
            if (pick != null && pick.has("image_uris")) return sized(pick.getAsJsonObject("image_uris"));
        }
        if (o.has("image_uris")) return sized(o.getAsJsonObject("image_uris"));
        return null;
    }

    private static String sized(JsonObject uris) {
        for (String k : new String[]{"normal", "large", "png", "small"}) if (uris.has(k)) return uris.get(k).getAsString();
        return null;
    }
}

package mtgai;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import forge.StaticData;
import forge.deck.Deck;
import forge.deck.DeckSection;
import forge.item.PaperCard;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Turns an Archidekt deck URL (https://archidekt.com/decks/<id>/<slug>) into a Forge {@link Deck}.
 * Archidekt exposes a public JSON API at https://archidekt.com/api/decks/<id>/ which lists every card
 * with its categories. A card's first category decides where it goes; categories flagged
 * "includedInDeck: false" (e.g. Maybeboard) are left out, "Sideboard" goes to the sideboard and any card
 * in a premier category (normally "Commander") goes to the command zone.
 */
public final class DeckImporter {
    private static final Pattern ID = Pattern.compile("archidekt\\.com/(?:api/)?decks/(\\d+)");
    private static final HttpClient HTTP = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(15)).followRedirects(HttpClient.Redirect.NORMAL).build();

    public static final class Result {
        public final Deck deck;
        public final String name;
        public final String url;
        public boolean hasCommander;
        public final List<String> missing = new ArrayList<>();
        public final List<String> commanders = new ArrayList<>();
        public int mainCount;
        Result(Deck deck, String name, String url, boolean hasCommander) {
            this.deck = deck; this.name = name; this.url = url; this.hasCommander = hasCommander;
        }
        public Map<String, Object> summary() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", name);
            m.put("url", url);
            m.put("commanders", commanders);
            m.put("main_count", mainCount);
            m.put("format", hasCommander ? "commander" : "constructed");
            m.put("missing_cards", missing);
            return m;
        }
    }

    private DeckImporter() {}

    public static String deckId(String url) {
        Matcher m = ID.matcher(url);
        if (m.find()) return m.group(1);
        if (url.matches("\\d+")) return url;
        throw new IllegalArgumentException("Not an Archidekt deck URL: " + url);
    }

    /** A seat's deck_url asks for a random deck: "random", or "random:commander" / "random:constructed". */
    public static boolean isRandom(String url) {
        return url != null && url.trim().toLowerCase().startsWith("random");
    }

    /**
     * A random deck from Forge's deck generator (cards its AI knows how to play): a 1-3 colour 60-card deck, or with
     * {@code commander} a random legendary commander and a 100-card deck around it.
     */
    public static Result random(boolean commander) {
        Deck deck = null;
        for (int attempt = 0; attempt < 5 && (deck == null || deck.getMain().countAll() == 0); attempt++) {
            deck = commander ? forge.deck.DeckgenUtil.generateCommanderDeck(true, forge.game.GameType.Commander)
                    : forge.deck.DeckgenUtil.getRandomColorDeck(true);
        }
        if (deck == null) throw new RuntimeException("Forge could not generate a random deck.");
        int mask = 0;
        for (Map.Entry<PaperCard, Integer> e : deck.getMain()) mask |= e.getKey().getRules().getColor().getColor();
        var cmd = deck.get(DeckSection.Commander);
        List<String> cmdNames = new ArrayList<>();
        if (cmd != null) for (Map.Entry<PaperCard, Integer> e : cmd) { cmdNames.add(e.getKey().getName()); mask |= e.getKey().getRules().getColorIdentity().getColor(); }
        String colours = colourWords(mask);
        String name = commander && !cmdNames.isEmpty() ? "Random: " + String.join(" & ", cmdNames) : "Random " + colours + " deck";
        deck.setName(name);
        Result r = new Result(deck, name, "random" + (commander ? ":commander" : ""), !cmdNames.isEmpty());
        r.commanders.addAll(cmdNames);
        r.mainCount = deck.getMain().countAll();
        return r;
    }

    private static String colourWords(int mask) {
        String[] names = {"white", "blue", "black", "red", "green"};
        byte[] bits = {forge.card.MagicColor.WHITE, forge.card.MagicColor.BLUE, forge.card.MagicColor.BLACK, forge.card.MagicColor.RED, forge.card.MagicColor.GREEN};
        List<String> out = new ArrayList<>();
        for (int i = 0; i < 5; i++) if ((mask & bits[i]) != 0) out.add(names[i]);
        if (out.size() == 5) return "five-colour";
        return out.isEmpty() ? "colourless" : String.join("-", out);
    }

    public static Result fromUrl(String url) throws Exception {
        String id = deckId(url.trim());
        Path cache = Config.dataDir().resolve("deck-cache").resolve(id + ".json");
        String body;
        try {
            HttpRequest req = HttpRequest.newBuilder(URI.create("https://archidekt.com/api/decks/" + id + "/"))
                    .timeout(Duration.ofSeconds(30))
                    .header("User-Agent", "mtgai-arena/1.0")
                    .header("Accept", "application/json").GET().build();
            HttpResponse<String> resp = HTTP.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (resp.statusCode() != 200) throw new RuntimeException("Archidekt returned HTTP " + resp.statusCode() + " for deck " + id);
            body = resp.body();
            Files.createDirectories(cache.getParent());
            Files.writeString(cache, body);
        } catch (Exception e) {
            if (Files.exists(cache)) {
                Log.info("Archidekt fetch failed (" + e.getMessage() + "), using cached copy of deck " + id);
                body = Files.readString(cache);
            } else {
                throw e;
            }
        }
        return fromJson(JsonParser.parseString(body).getAsJsonObject(), "https://archidekt.com/decks/" + id);
    }

    public static Result fromJson(JsonObject d, String url) {
        String name = d.has("name") && !d.get("name").isJsonNull() ? d.get("name").getAsString() : "Archidekt deck";
        Set<String> excluded = new HashSet<>();
        Set<String> premier = new HashSet<>();
        if (d.has("categories")) {
            for (JsonElement ce : d.getAsJsonArray("categories")) {
                JsonObject c = ce.getAsJsonObject();
                String cn = c.get("name").getAsString();
                if (c.has("includedInDeck") && !c.get("includedInDeck").getAsBoolean()) excluded.add(cn);
                if (c.has("isPremier") && c.get("isPremier").getAsBoolean()) premier.add(cn);
            }
        }
        excluded.add("Maybeboard");

        Deck deck = new Deck(name);
        boolean hasCommander = false;
        Result r = new Result(deck, name, url, false);
        JsonArray cards = d.getAsJsonArray("cards");
        for (JsonElement ee : cards) {
            JsonObject e = ee.getAsJsonObject();
            if (e.has("deletedAt") && !e.get("deletedAt").isJsonNull()) continue;
            int qty = e.get("quantity").getAsInt();
            if (qty <= 0) continue;
            List<String> cats = new ArrayList<>();
            if (e.has("categories") && e.get("categories").isJsonArray()) {
                for (JsonElement c : e.getAsJsonArray("categories")) cats.add(c.getAsString());
            }
            String primary = cats.isEmpty() ? "" : cats.get(0);
            if (excluded.contains(primary)) continue;
            boolean isCommander = cats.stream().anyMatch(premier::contains);
            DeckSection section = isCommander ? DeckSection.Commander
                    : ("Sideboard".equalsIgnoreCase(primary) ? DeckSection.Sideboard : DeckSection.Main);

            JsonObject card = e.getAsJsonObject("card");
            JsonObject oracle = card.getAsJsonObject("oracleCard");
            String cardName = oracle.get("name").getAsString();
            String set = null, num = null;
            if (card.has("edition") && card.get("edition").isJsonObject()) {
                set = card.getAsJsonObject("edition").get("editioncode").getAsString().toUpperCase(Locale.ROOT);
            }
            if (card.has("collectorNumber") && !card.get("collectorNumber").isJsonNull()) num = card.get("collectorNumber").getAsString();

            PaperCard pc = lookup(cardName, set, num);
            if (pc == null) {
                r.missing.add(cardName);
                continue;
            }
            deck.getOrCreate(section).add(pc, qty);
            if (section == DeckSection.Commander) { hasCommander = true; r.commanders.add(pc.getName()); }
            if (section == DeckSection.Main) r.mainCount += qty;
        }
        r.hasCommander = hasCommander;
        return r;
    }

    /**
     * Build a Forge {@link Deck} directly from an inline My MTG Collection JSON payload:
     * { "name": "...", "commanders": [{"name": "...", "set": "...", "collectorNumber": "..."}],
     *   "main": [{"name": "...", "quantity": 1, "set": "...", "collectorNumber": "..."}] }
     */
    public static Result fromInlineJson(JsonObject d) {
        String name = d.has("name") && !d.get("name").isJsonNull() ? d.get("name").getAsString() : "Collection Deck";
        Deck deck = new Deck(name);
        Result r = new Result(deck, name, "vault:" + name, false);

        if (d.has("commanders") && d.get("commanders").isJsonArray()) {
            for (JsonElement ce : d.getAsJsonArray("commanders")) {
                if (!ce.isJsonObject()) continue;
                JsonObject c = ce.getAsJsonObject();
                String cardName = c.has("name") && !c.get("name").isJsonNull() ? c.get("name").getAsString() : null;
                if (cardName == null || cardName.isBlank()) continue;
                String set = c.has("set") && !c.get("set").isJsonNull() ? c.get("set").getAsString().toUpperCase(Locale.ROOT) : null;
                String num = c.has("collectorNumber") && !c.get("collectorNumber").isJsonNull() ? c.get("collectorNumber").getAsString() : null;
                PaperCard pc = lookup(cardName, set, num);
                if (pc == null) {
                    r.missing.add(cardName);
                    continue;
                }
                deck.getOrCreate(DeckSection.Commander).add(pc, 1);
                r.hasCommander = true;
                r.commanders.add(pc.getName());
            }
        }

        if (d.has("main") && d.get("main").isJsonArray()) {
            for (JsonElement me : d.getAsJsonArray("main")) {
                if (!me.isJsonObject()) continue;
                JsonObject c = me.getAsJsonObject();
                String cardName = c.has("name") && !c.get("name").isJsonNull() ? c.get("name").getAsString() : null;
                if (cardName == null || cardName.isBlank()) continue;
                int qty = c.has("quantity") && !c.get("quantity").isJsonNull() ? c.get("quantity").getAsInt() : 1;
                if (qty <= 0) continue;
                String set = c.has("set") && !c.get("set").isJsonNull() ? c.get("set").getAsString().toUpperCase(Locale.ROOT) : null;
                String num = c.has("collectorNumber") && !c.get("collectorNumber").isJsonNull() ? c.get("collectorNumber").getAsString() : null;
                PaperCard pc = lookup(cardName, set, num);
                if (pc == null) {
                    r.missing.add(cardName);
                    continue;
                }
                deck.getOrCreate(DeckSection.Main).add(pc, qty);
                r.mainCount += qty;
            }
        }

        return r;
    }

    static PaperCard lookup(String name, String set, String num) {
        var db = StaticData.instance().getCommonCards();
        List<String> names = new ArrayList<>();
        names.add(name);
        if (name.contains(" // ")) names.add(name.substring(0, name.indexOf(" // ")));
        for (String n : names) {
            PaperCard pc = null;
            try {
                if (set != null && num != null) pc = db.getCard(n, set, num);
                if (pc == null && set != null) pc = db.getCard(n, set);
                if (pc == null) pc = db.getCard(n);
            } catch (Exception ignored) { }
            if (pc != null) return pc;
        }
        // tokens / other card databases (e.g. variant cards)
        try {
            PaperCard pc = StaticData.instance().getVariantCards().getCard(name);
            if (pc != null) return pc;
        } catch (Exception ignored) { }
        return null;
    }
}

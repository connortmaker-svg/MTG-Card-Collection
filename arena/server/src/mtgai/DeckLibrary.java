package mtgai;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import forge.deck.Deck;
import forge.deck.DeckSection;
import forge.deck.io.DeckSerializer;
import forge.item.PaperCard;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * The decks a seat can be given without pasting a link: the Archidekt decks played here before, and the preconstructed
 * decks that come with Forge (every Commander precon, and the other precons). A precon is asked for as
 * {@code "precon:commander/<file name>"} or {@code "precon:constructed/<file name>"} in a seat's deck_url.
 */
public final class DeckLibrary {
    private DeckLibrary() {}

    private static final Pattern YEAR_SET = Pattern.compile("^(.*?)\\s*\\[([^\\]]+)\\]\\s*\\[(\\d{4})\\]$");
    private static volatile List<Map<String, Object>> precons;

    public static boolean isPrecon(String url) {
        return url != null && url.trim().toLowerCase(Locale.ROOT).startsWith("precon:");
    }

    private static Path dir(String kind) {
        return Config.forgeDir().resolve("res/quest").resolve(kind.equals("commander") ? "commanderprecons" : "precons");
    }

    /** Loads a precon by its id ("precon:commander/Abzan Armor [TDC] [2025]"). */
    public static DeckImporter.Result load(String id) {
        String spec = id.trim().substring("precon:".length());
        int slash = spec.indexOf('/');
        if (slash < 0) throw new IllegalArgumentException("A precon is \"precon:commander/<name>\" or \"precon:constructed/<name>\".");
        String kind = spec.substring(0, slash).toLowerCase(Locale.ROOT), file = spec.substring(slash + 1);
        if (!kind.equals("commander") && !kind.equals("constructed")) throw new IllegalArgumentException("Unknown precon kind '" + kind + "'.");
        if (file.contains("/") || file.contains("\\") || file.contains("..")) throw new IllegalArgumentException("Bad precon name.");
        Path p = dir(kind).resolve(file.endsWith(".dck") ? file : file + ".dck");
        if (!Files.isRegularFile(p)) throw new IllegalArgumentException("No precon named '" + file + "'.");
        Deck deck = DeckSerializer.fromFile(p.toFile());
        if (deck == null) throw new IllegalArgumentException("Could not read the precon '" + file + "'.");
        String name = displayName(deck.getName() == null || deck.getName().isBlank() ? stripExt(file) : deck.getName());
        List<String> cmd = new ArrayList<>();
        var cs = deck.get(DeckSection.Commander);
        if (cs != null) for (Map.Entry<PaperCard, Integer> e : cs) cmd.add(e.getKey().getName());
        DeckImporter.Result r = new DeckImporter.Result(deck, name, "precon:" + kind + "/" + stripExt(file), !cmd.isEmpty());
        r.commanders.addAll(cmd);
        r.mainCount = deck.getMain().countAll();
        return r;
    }

    private static String stripExt(String f) { return f.endsWith(".dck") ? f.substring(0, f.length() - 4) : f; }

    /** "Abzan Armor [TDC] [2025]" → "Abzan Armor (TDC, 2025)". */
    private static String displayName(String n) {
        Matcher m = YEAR_SET.matcher(n);
        return m.matches() ? m.group(1) + " (" + m.group(2) + ", " + m.group(3) + ")" : n;
    }

    /** Every precon that comes with Forge (read once; the files never change while the server runs). */
    private static List<Map<String, Object>> precons() {
        List<Map<String, Object>> list = precons;
        if (list != null) return list;
        list = new ArrayList<>();
        for (String kind : List.of("commander", "constructed")) {
            try (Stream<Path> s = Files.list(dir(kind))) {
                for (Path p : s.filter(x -> x.toString().endsWith(".dck")).sorted().toList()) {
                    String file = stripExt(p.getFileName().toString());
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", "precon:" + kind + "/" + file);
                    m.put("name", displayName(metaName(p, file)));
                    m.put("format", kind);
                    m.put("group", kind.equals("commander") ? "Commander precons" : "Precons");
                    list.add(m);
                }
            } catch (Exception e) {
                Log.info("No precons found in " + dir(kind) + ": " + e.getMessage());
            }
        }
        precons = list;
        return list;
    }

    /** The Name= line of a .dck file's metadata, without parsing the whole deck. */
    private static String metaName(Path p, String fallback) {
        try (Stream<String> lines = Files.lines(p)) {
            return lines.limit(40).filter(l -> l.startsWith("Name=")).map(l -> l.substring(5).trim()).findFirst().orElse(fallback);
        } catch (Exception e) { return fallback; }
    }

    /** The Archidekt decks played here before: every deck fetched (the deck cache) and every deck in a game's record. */
    private static List<Map<String, Object>> recent() {
        Map<String, Map<String, Object>> byUrl = new LinkedHashMap<>();
        Map<String, Long> when = new HashMap<>();
        Path cache = Config.dataDir().resolve("deck-cache");
        if (Files.isDirectory(cache)) {
            try (Stream<Path> s = Files.list(cache)) {
                for (Path p : s.filter(x -> x.toString().endsWith(".json")).toList()) {
                    try {
                        JsonObject d = JsonParser.parseString(Files.readString(p)).getAsJsonObject();
                        String id = p.getFileName().toString().replace(".json", "");
                        String name = d.has("name") && !d.get("name").isJsonNull() ? d.get("name").getAsString() : "Archidekt deck " + id;
                        String url = "https://archidekt.com/decks/" + id;
                        byUrl.put(url, Json.obj("id", url, "name", name, "group", "Played here before"));
                        when.put(url, Files.getLastModifiedTime(p).toMillis());
                    } catch (Exception ignored) { }
                }
            } catch (Exception ignored) { }
        }
        List<Map<String, Object>> out = new ArrayList<>(byUrl.values());
        out.sort(Comparator.comparingLong((Map<String, Object> m) -> when.getOrDefault((String) m.get("id"), 0L)).reversed());
        return out;
    }

    public static Map<String, Object> list() {
        List<Map<String, Object>> all = new ArrayList<>(recent());
        all.addAll(precons());
        return Json.obj("decks", all);
    }
}

package mtgai;

import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;

import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.text.SimpleDateFormat;
import java.util.*;

/**
 * Keeps every game's history on disk, so a game can still be looked into after the server restarts:
 * {@code data/games/<yyyyMMdd-HHmmss>_<game id>/}, with
 * <ul>
 *   <li>{@code game.json}: the seats, decks and settings, rewritten when the game starts and ends;</li>
 *   <li>{@code events.jsonl}: one JSON object per line, as things happen: the activity feed, the game log, every
 *       decision in full (its options, the board as that player saw it, and at priority what was left out of the
 *       options and why) and every answer;</li>
 *   <li>{@code final-state.txt}: Forge's own record of the last board.</li>
 * </ul>
 * Writing never gets in the way of the game: a failure is logged once and recording stops.
 */
public final class GameRecord {
    private static final Path ROOT = Config.dataDir().resolve("games");

    private final GameSession session;
    private Path dir;
    private BufferedWriter out;
    private boolean broken;
    private int logCursor;

    GameRecord(GameSession session) {
        this.session = session;
    }

    /** How many games were recorded before, so new game ids carry on counting instead of repeating old ones. */
    public static int recordedGames() {
        try (var s = Files.list(ROOT)) {
            return (int) s.filter(Files::isDirectory).count();
        } catch (IOException e) {
            return 0;
        }
    }

    /** Worked out on first use: the session's id isn't set yet while it is being constructed. */
    public synchronized Path dir() {
        if (dir == null) dir = ROOT.resolve(new SimpleDateFormat("yyyyMMdd-HHmmss").format(new Date(session.createdAt)) + "_" + session.id);
        return dir;
    }

    /** Writes (or rewrites) game.json. */
    public synchronized void writeSummary() {
        if (broken) return;
        try {
            Files.createDirectories(dir());
            Map<String, Object> m = session.lobbyJson(false, "");
            m.put("started_at", session.startedAt == 0 ? null : session.startedAt);
            m.put("finished_at", session.finishedAt == 0 ? null : session.finishedAt);
            Game g = session.game;
            if (g != null) m.put("turn", g.getPhaseHandler().getTurn());
            List<Object> decks = new ArrayList<>();
            for (Seat s : session.seats) {
                Map<String, Object> d = new LinkedHashMap<>();
                d.put("seat", s.index);
                d.put("name", s.deck.name);
                d.put("url", s.deck.url);
                d.put("list", deckList(s.deck.deck));
                decks.add(d);
            }
            m.put("decks", decks);
            Files.writeString(dir().resolve("game.json"), Json.GSON.toJson(m), StandardCharsets.UTF_8);
        } catch (Throwable t) {
            fail(t);
        }
    }

    private static Map<String, List<String>> deckList(forge.deck.Deck deck) {
        Map<String, List<String>> m = new LinkedHashMap<>();
        for (var e : deck) {
            List<String> cards = new ArrayList<>();
            for (var c : e.getValue()) cards.add(c.getValue() + " " + c.getKey().getName());
            if (!cards.isEmpty()) m.put(e.getKey().name().toLowerCase(), cards);
        }
        return m;
    }

    /** Appends one event; game-log lines written since the last event go first, so everything stays in order. */
    public synchronized void event(String kind, Map<String, Object> fields) {
        if (broken) return;
        try {
            if (out == null) {
                Files.createDirectories(dir());
                out = Files.newBufferedWriter(dir().resolve("events.jsonl"), StandardCharsets.UTF_8,
                        StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            }
            flushGameLog();
            write(kind, fields);
            out.flush();
        } catch (Throwable t) {
            fail(t);
        }
    }

    private void write(String kind, Map<String, Object> fields) throws IOException {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("t", System.currentTimeMillis());
        m.put("kind", kind);
        Game g = session.game;
        if (g != null) {
            try {
                m.put("turn", g.getPhaseHandler().getTurn());
                m.put("phase", StateView.phaseName(g.getPhaseHandler().getPhase()));
            } catch (Throwable ignored) { }
        }
        m.putAll(fields);
        out.write(Json.GSON.toJson(m).replace("\n", " "));
        out.write('\n');
    }

    private void flushGameLog() throws IOException {
        Game g = session.game;
        if (g == null) return;
        List<GameLogEntry> all = g.getGameLog().getAllEntries();
        for (; logCursor < all.size(); logCursor++) {
            GameLogEntry e = all.get(logCursor);
            if (e.type() == GameLogEntryType.PHASE) continue;
            write("log", Json.obj("type", e.type().name().toLowerCase(), "text", GameSession.logLine(e)));
        }
    }

    /** The game is over: the rest of the log, the summary and the final board. */
    public synchronized void finish() {
        event("finished", Json.obj("winner", session.winner, "error", session.error));
        writeSummary();
        if (broken) return;
        try {
            Game g = session.game;
            if (g != null) {
                forge.game.GameState gs = new forge.game.GameState();
                gs.initFromGame(g);
                Files.writeString(dir().resolve("final-state.txt"), gs.toString(), StandardCharsets.UTF_8);
            }
        } catch (Throwable t) {
            Log.error("Game " + session.id + ": could not save the final board", t);
        }
        try { if (out != null) out.close(); } catch (IOException ignored) { }
        out = null;
    }

    private void fail(Throwable t) {
        broken = true;
        Log.error("Game " + session.id + ": recording to " + dir() + " stopped", t);
    }
}

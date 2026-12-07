package mtgai;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * Records the all-seeing board state whenever it changes, so the viewer can scrub back through the game and replay
 * it. A daemon thread samples the game a few times a second (and right after every answered decision); a snapshot
 * is kept only when the state differs from the previous one. Snapshots are stored gzipped (a few KB each).
 */
public final class Timeline {
    private static final long SAMPLE_MS = 200;
    private static final int MAX_SNAPSHOTS = 8000;

    public static final class Snapshot {
        public final int index;
        public final long time;
        public final int turn;
        public final String phase;
        public final String activePlayer;
        /** Activity seq and game-log size at capture time: what happened before this snapshot. */
        public final long activitySeq;
        public final int logSize;
        final byte[] gz;
        /** Forge's own full game state (every zone in order, life, counters, mana, turn and step), to branch a new
         *  game from this moment; null when it could not be read. */
        volatile byte[] forgeGz;
        /** Spells or abilities were on the stack (a branch can't carry those over). */
        final boolean stackBusy;
        Snapshot(int index, long time, int turn, String phase, String activePlayer, long activitySeq, int logSize, byte[] gz, byte[] forgeGz, boolean stackBusy) {
            this.index = index; this.time = time; this.turn = turn; this.phase = phase; this.activePlayer = activePlayer;
            this.activitySeq = activitySeq; this.logSize = logSize; this.gz = gz; this.forgeGz = forgeGz; this.stackBusy = stackBusy;
        }
        Map<String, Object> meta(forge.game.Game g) {
            return Json.obj("i", index, "time", time, "turn", turn, "round", Rounds.of(g, turn), "phase", phase, "active", activePlayer, "branchable", forgeGz != null, "stack_busy", stackBusy);
        }
    }

    private final GameSession session;
    private final List<Snapshot> snaps = new ArrayList<>();
    private final Object wake = new Object();
    private volatile boolean running;
    private volatile boolean soon;
    private String lastJson;
    /** The last recorded board, leaving out who holds priority. */
    private String lastBoard;
    private Thread thread;

    Timeline(GameSession session) { this.session = session; }

    synchronized void start() {
        if (running) return;
        running = true;
        thread = new Thread(this::loop, "timeline-" + session.id);
        thread.setDaemon(true);
        thread.start();
    }

    void stop() {
        running = false;
        synchronized (wake) { wake.notifyAll(); }
        capture(); // the final board
    }

    /** Ask for a capture shortly (after an answer, when the board is likely to change). */
    void captureSoon() {
        soon = true;
        synchronized (wake) { wake.notifyAll(); }
    }

    private void loop() {
        while (running) {
            try {
                capture();
                synchronized (wake) {
                    if (!soon && running) wake.wait(SAMPLE_MS);
                }
                if (soon) { soon = false; Thread.sleep(40); }
            } catch (InterruptedException e) {
                return;
            } catch (Throwable t) {
                // a state that could not be read this time is simply skipped
            }
        }
    }

    /**
     * Records a moment whenever a player gets priority, on the game's own thread: the board can't change while it is
     * read there, so these moments can always be branched from (the sampler alone misses fast turns, such as the
     * Forge AI's, where the board never sits still).
     */
    public final class PriorityListener {
        @com.google.common.eventbus.Subscribe
        public void onEvent(forge.game.event.GameEvent ev) {
            if (ev instanceof forge.game.event.GameEventPlayerPriority && running) {
                try { capture(true); } catch (Throwable ignored) { }
            }
        }
    }

    private void capture() { capture(false); }

    /** @param exact on the game thread: the board holds still, so Forge's state needs no second look */
    private synchronized void capture(boolean exact) {
        var g = session.game;
        if (g == null) return;
        Map<String, Object> state;
        try {
            state = StateView.build(g, null, false, session.seatNamesByPlayerId());
        } catch (Throwable t) {
            return;
        }
        String json = Json.GSON.toJson(state);
        if (json.equals(lastJson)) {
            // the board has settled: the latest moment can now be saved for branching if it couldn't be before
            Snapshot last;
            synchronized (snaps) { last = snaps.isEmpty() ? null : snaps.get(snaps.size() - 1); }
            if (last != null && last.forgeGz == null && last.turn > 0) last.forgeGz = forgeState(g, exact ? null : json);
            return;
        }
        Map<String, Object> boardOnly = new LinkedHashMap<>(state);
        boardOnly.remove("priority_player");
        String board = Json.GSON.toJson(boardOnly);
        if (exact && board.equals(lastBoard)) {
            // only priority moved on: no new moment, but the latest one can be saved for branching now
            Snapshot last;
            synchronized (snaps) { last = snaps.isEmpty() ? null : snaps.get(snaps.size() - 1); }
            if (last != null && last.forgeGz == null && last.turn > 0) last.forgeGz = forgeState(g, null);
            return;
        }
        lastJson = json;
        lastBoard = board;
        String active = null;
        Object ap = state.get("active_player");
        Object players = state.get("players");
        if (players instanceof List<?> pl) {
            for (Object o : pl) if (o instanceof Map<?, ?> pm && Objects.equals(pm.get("id"), ap)) active = String.valueOf(pm.get("name"));
        }
        int turn = state.get("turn") instanceof Number n ? n.intValue() : 0;
        // Forge's own record of the board, so a game can be branched off from this moment (only once turns have begun)
        boolean busy = !g.getStack().isEmpty();
        byte[] forge = turn > 0 ? forgeState(g, exact ? null : json) : null;
        synchronized (snaps) {
            if (snaps.size() >= MAX_SNAPSHOTS) thin();
            snaps.add(new Snapshot(snaps.isEmpty() ? 0 : snaps.get(snaps.size() - 1).index + 1, System.currentTimeMillis(), turn,
                    String.valueOf(state.get("phase")), active, session.activitySeq(), session.logSize(), gzip(json), forge, busy));
        }
    }

    /**
     * Forge's own state of the game, gzipped, if the board still matches {@code json} (null: no check) after it was read (the game runs
     * on meanwhile; a moment is branched from exactly the board it shows), else null.
     */
    private byte[] forgeState(forge.game.Game g, String json) {
        try {
            forge.game.GameState gs = new forge.game.GameState();
            gs.initFromGame(g);
            String text = gs.toString();
            if (json == null) return gzip(text);
            String again = Json.GSON.toJson(StateView.build(g, null, false, session.seatNamesByPlayerId()));
            return again.equals(json) ? gzip(text) : null;
        } catch (Throwable t) {
            return null;
        }
    }

    /** Drops every other snapshot from the older half, so a very long game keeps its shape within the cap. */
    private void thin() {
        int half = snaps.size() / 2;
        List<Snapshot> kept = new ArrayList<>();
        for (int i = 0; i < snaps.size(); i++) if (i >= half || i % 2 == 0) kept.add(snaps.get(i));
        snaps.clear();
        snaps.addAll(kept);
    }

    public List<Map<String, Object>> index() {
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (snaps) { for (Snapshot s : snaps) out.add(s.meta(session.game)); }
        return out;
    }

    /**
     * The snapshot with the given index, plus the activity and log entries that happened between the previous
     * snapshot and this one (what a replay should narrate when it arrives at this board).
     */
    public Map<String, Object> get(int index) {
        Snapshot s = null, prev = null;
        synchronized (snaps) {
            for (int k = 0; k < snaps.size(); k++) {
                if (snaps.get(k).index == index) { s = snaps.get(k); prev = k > 0 ? snaps.get(k - 1) : null; break; }
                if (snaps.get(k).index > index) { s = snaps.get(k); prev = k > 0 ? snaps.get(k - 1) : null; break; }
            }
            if (s == null && !snaps.isEmpty()) { s = snaps.get(snaps.size() - 1); prev = snaps.size() > 1 ? snaps.get(snaps.size() - 2) : null; }
        }
        if (s == null) return null;
        Map<String, Object> m = new LinkedHashMap<>(s.meta(session.game));
        m.put("state", Json.GSON.fromJson(gunzip(s.gz), Map.class));
        long fromSeq = prev == null ? 0 : prev.activitySeq;
        int fromLog = prev == null ? 0 : prev.logSize;
        m.put("activity", session.activityBetween(fromSeq, s.activitySeq));
        m.put("log_entries", session.logEntries(fromLog, s.logSize, 60));
        return m;
    }

    public int size() { synchronized (snaps) { return snaps.size(); } }

    /** Forge's game state at a snapshot (as text), with its turn and step, or null when that moment can't be branched from. */
    public Map<String, Object> forgeState(int index) {
        synchronized (snaps) {
            int k = -1;
            for (int j = 0; j < snaps.size(); j++) if (snaps.get(j).index == index) { k = j; break; }
            if (k < 0) return null;
            // that moment, or else the nearest saved one of the same turn (earlier first)
            int turn = snaps.get(k).turn;
            for (int d = 0; d < snaps.size(); d++) {
                for (int j : new int[]{k - d, k + d}) {
                    if (j < 0 || j >= snaps.size()) continue;
                    Snapshot s = snaps.get(j);
                    if (s.turn != turn || s.forgeGz == null) continue;
                    return Json.obj("state", gunzip(s.forgeGz), "i", s.index, "turn", s.turn, "phase", s.phase, "active", s.activePlayer, "stack_busy", s.stackBusy);
                }
                if (k - d < 0 && k + d >= snaps.size()) break;
            }
        }
        return null;
    }

    private static byte[] gzip(String s) {
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (GZIPOutputStream z = new GZIPOutputStream(bo)) { z.write(s.getBytes(StandardCharsets.UTF_8)); }
            return bo.toByteArray();
        } catch (Exception e) {
            return new byte[0];
        }
    }

    private static String gunzip(byte[] b) {
        try (GZIPInputStream z = new GZIPInputStream(new ByteArrayInputStream(b))) {
            return new String(z.readAllBytes(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "{}";
        }
    }
}

package mtgai;

import forge.ai.LobbyPlayerAi;
import forge.game.*;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.player.LobbyPlayerHuman;
import forge.player.PlayerControllerHuman;

import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.atomic.AtomicLong;

/** One game: its seats, the Forge match once started, and the activity feed shown to spectators. */
public final class GameSession {
    public enum Status { LOBBY, RUNNING, FINISHED, ERROR }

    private static final SecureRandom RNG = new SecureRandom();
    private static final Set<GameLogEntryType> PUBLIC_LOG = EnumSet.of(GameLogEntryType.TURN, GameLogEntryType.MULLIGAN,
            GameLogEntryType.ZONE_CHANGE, GameLogEntryType.PLAYER_CONTROL, GameLogEntryType.DAMAGE, GameLogEntryType.LIFE,
            GameLogEntryType.LAND, GameLogEntryType.DISCARD, GameLogEntryType.COMBAT, GameLogEntryType.INFORMATION,
            GameLogEntryType.STACK_RESOLVE, GameLogEntryType.STACK_ADD, GameLogEntryType.EFFECT_REPLACED, GameLogEntryType.GAME_OUTCOME);

    public final String id;
    public final String hostKey;
    public final List<Seat> seats = new ArrayList<>();
    public final GameType gameType;
    public final long createdAt = System.currentTimeMillis();
    public volatile int decisionTimeoutSeconds;
    public volatile boolean autoPassWhenNoActions = true;
    /** With a decision timeout: concede for a seat after this many timeouts in a row (0 = never). */
    public volatile int concedeAfterTimeouts = 3;
    public final Integer startingLife;
    /** How long the game waits after each of the Forge AI's moves (see {@link ForgePacer}); the host can change it. */
    public volatile int forgeDelayMs = DEFAULT_FORGE_DELAY_MS;
    public static final int DEFAULT_FORGE_DELAY_MS = 2000, MAX_FORGE_DELAY_MS = 30_000;

    public volatile Status status = Status.LOBBY;
    public volatile String error;
    public volatile Game game;
    private Match match;
    public volatile String winner;
    public volatile long startedAt, finishedAt;

    /** Spectator activity feed: decisions asked and answered, automatic actions, notable events. */
    public static final class Activity {
        public final long seq;
        public final long time = System.currentTimeMillis();
        public final int seat;
        public final String kind;
        public final String text;
        public volatile String reasoning;
        /** For answers: the decision type and its prompt, so the viewer can say what the answer was about. */
        public volatile String decisionType, prompt;
        Activity(long seq, int seat, String kind, String text) { this.seq = seq; this.seat = seat; this.kind = kind; this.text = text; }
        Map<String, Object> toJson() {
            Map<String, Object> m = Json.obj("seq", seq, "time", time, "seat", seat, "kind", kind, "text", text);
            if (reasoning != null) m.put("reasoning", reasoning);
            if (decisionType != null) m.put("decision_type", decisionType);
            if (prompt != null) m.put("prompt", prompt);
            return m;
        }
    }
    private final List<Activity> activity = new ArrayList<>();
    /** Board snapshots for the viewer's replay timeline. */
    public final Timeline timeline = new Timeline(this);
    /** This game's history on disk (data/games/...). */
    public final GameRecord recordFile = new GameRecord(this);
    /** A game branched off another: Forge's game state to start from (the board, turn and step), else null. */
    public volatile String startState;
    /** A branched game: the round it starts in (as counted in the game it was branched from). */
    public volatile int startRound, startFirstSeat;
    /** Where this game came from, in words ("Rematch of g1…", "Branch of g1… at turn 12, Main I"), or null. */
    public volatile String origin;
    /** The game this one was made from (a rematch or a branch), or null. */
    public volatile String parentId;
    private final AtomicLong activitySeq = new AtomicLong();
    /** Per seat: automatic actions not yet reported to the agent, with auto-passes folded into counts. */
    private final Map<Integer, List<String>> pendingAuto = new HashMap<>();
    private final Map<Integer, Map<String, Integer>> pendingAutoPass = new HashMap<>();

    GameSession(String id, GameType type, int timeout, Integer startingLife) {
        this.id = id;
        byte[] b = new byte[12];
        RNG.nextBytes(b);
        this.hostKey = "host-" + Base64.getUrlEncoder().withoutPadding().encodeToString(b);
        this.gameType = type;
        this.decisionTimeoutSeconds = timeout;
        this.startingLife = startingLife;
    }

    Seat addSeat(Seat.Kind kind, DeckImporter.Result deck, String name) {
        return addSeat(kind, deck, name, null);
    }

    Seat addSeat(Seat.Kind kind, DeckImporter.Result deck, String name, String token) {
        Seat s = new Seat(this, seats.size(), kind, deck, name, token);
        seats.add(s);
        return s;
    }

    public void setForgeDelay(int ms) { forgeDelayMs = Math.max(0, Math.min(ms, MAX_FORGE_DELAY_MS)); }

    public boolean isOver() { return status == Status.FINISHED || status == Status.ERROR; }

    /** Set when the host ends the game early: open decisions get their default answer so the game can stop. */
    public volatile boolean ended = false;

    /** Ends a running game now, as a draw (players still waiting on a decision are released). */
    public void end() {
        if (isOver()) return;
        ended = true;
        record(-1, "info", "The host ended the game.");
        Game g = game;
        if (g != null) {
            try { g.setGameOver(GameEndReason.Draw); } catch (Throwable t) { Log.error("end game " + id, t); }
        } else {
            status = Status.FINISHED;
            finishedAt = System.currentTimeMillis();
        }
        seats.forEach(Seat::wakeAll);
    }

    public Seat seatByToken(String token) {
        for (Seat s : seats) if (s.token.equals(token)) return s;
        return null;
    }

    public synchronized Seat join(String name, Integer seatIndex, boolean host) {
        if (status != Status.LOBBY) throw new IllegalStateException("The game has already started; no seats are free.");
        Seat chosen = null;
        if (seatIndex != null) {
            if (seatIndex < 0 || seatIndex >= seats.size()) throw new IllegalArgumentException("No seat " + seatIndex + "; seats are 0.." + (seats.size() - 1) + ".");
            chosen = seats.get(seatIndex);
            if (chosen.kind == Seat.Kind.FORGE_AI) throw new IllegalArgumentException("Seat " + seatIndex + " is played by the built-in Forge AI.");
            if (chosen.kind == Seat.Kind.HUMAN && !host) throw new IllegalArgumentException("Seat " + seatIndex + " is reserved for a human player in the browser. Join without a \"seat\" to get a free agent seat.");
            if (chosen.joined) throw new IllegalArgumentException("Seat " + seatIndex + " is already taken by " + chosen.name + ".");
        } else {
            for (Seat s : seats) if (s.kind == Seat.Kind.AGENT && !s.joined) { chosen = s; break; }
            if (chosen == null) throw new IllegalStateException("All agent seats are taken.");
        }
        chosen.joined = true;
        if (!chosen.nameFixed && name != null && !name.isBlank()) chosen.name = name.trim().length() > 40 ? name.trim().substring(0, 40) : name.trim();
        chosen.lastSeen = System.currentTimeMillis();
        record(chosen.index, "join", chosen.name + " reserved seat " + chosen.index + " (" + chosen.deck.name + ")");
        boolean all = seats.stream().allMatch(s -> s.joined);
        if (all) start();
        return chosen;
    }

    public synchronized void start() {
        if (status != Status.LOBBY) return;
        for (Seat s : seats) if (!s.joined) throw new IllegalStateException("Seat " + s.index + " has no agent yet.");
        status = Status.RUNNING;
        startedAt = System.currentTimeMillis();
        try {
            // a branch starts the way Forge's puzzles do: no coin toss or mulligans, then the saved board is laid out
            // (the game keeps its own variant, so Commander rules still apply)
            GameRules rules = new GameRules(startState != null ? GameType.Puzzle : gameType);
            rules.setAppliedVariants(EnumSet.of(gameType));
            rules.setGamesPerMatch(1);
            List<RegisteredPlayer> players = new ArrayList<>();
            Map<RegisteredPlayer, Seat> bySeat = new HashMap<>();
            for (Seat s : seats) {
                RegisteredPlayer rp = gameType == GameType.Commander ? RegisteredPlayer.forCommander(s.deck.deck) : new RegisteredPlayer(s.deck.deck);
                if (startingLife != null) rp.setStartingLife(startingLife);
                String pname = uniqueName(s);
                if (s.kind == Seat.Kind.FORGE_AI) rp.setPlayer(new LobbyPlayerAi(pname, null));  // agents and humans both use the human controller
                else rp.setPlayer(new LobbyPlayerHuman(pname));
                players.add(rp);
                bySeat.put(rp, s);
            }
            match = new Match(rules, players, "mtgai " + id);
            Game g = match.createGame();
            for (Player p : g.getPlayers()) {
                Seat s = bySeat.get(p.getRegisteredPlayer());
                if (s == null) continue;
                s.player = p;
                if (p.getController() instanceof PlayerControllerHuman pch) {
                    AgentGuiGame gui = new AgentGuiGame(s);
                    s.gui = gui;
                    s.controller = pch;
                    pch.setGui(gui);
                    gui.setGameView(null);
                    gui.setGameView(g.getView());
                    gui.setOriginalGameController(p.getView(), pch);
                    g.subscribeToEvents(pch.getYieldController());
                }
            }
            for (Player p : g.getPlayers()) p.updateOpponentsForView();
            game = g;
            Rounds.track(g);
            GameStats.track(g);
            recordFile.writeSummary();
            record(-1, "info", "Game started: " + gameType + ", " + seats.size() + " players.");
            g.subscribeToEvents(timeline.new PriorityListener());
            timeline.start();
            g.subscribeToEvents(new ForgePacer(this, g));  // after the timeline, which records the moment first
            g.getAction().invoke(() -> {
                try {
                    if (startState == null) match.startGame(g);
                    else {
                        forge.game.GameState gs = new forge.game.GameState();
                        gs.parse(Arrays.asList(branchState(startState, seats.size()).split("\n")));
                        match.startGame(g, () -> {
                            try {
                                gs.applyToGame(g);
                            } catch (Throwable t) {
                                error = "Could not start from that moment: Forge failed to lay out the board (" + t + "). Try a moment from another step or turn.";
                                throw t;
                            }
                            // the combat that the beginning of combat would have opened
                            var ph = g.getPhaseHandler();
                            if (ph.getPhase() == forge.game.phase.PhaseType.COMBAT_BEGIN && ph.getCombat() == null) ph.setCombat(new forge.game.combat.Combat(ph.getPlayerTurn()));
                            // the turn number and whose turn it is, as the viewers and agents see them
                            g.updateTurnForView();
                            g.updatePhaseForView();
                            g.updatePlayerTurnForView();
                            Rounds.resume(g, startRound, startFirstSeat);
                            record(-1, "info", "Branched game: play resumes from " + origin.replaceFirst("^Branch of \\S+ at ", "") + ".");
                        });
                    }
                } catch (Throwable t) {
                    Log.error("Game " + id + " crashed", t);
                    error = String.valueOf(t);
                } finally {
                    finish(g);
                }
            });
        } catch (Throwable t) {
            Log.error("Could not start game " + id, t);
            status = Status.ERROR;
            error = String.valueOf(t);
            seats.forEach(Seat::wakeAll);
        }
    }

    /**
     * Forge can set up a combat in progress only between two players, and only at the attack and block steps: a branch
     * taken after damage starts at the end of combat, and with more than two players one taken during the attack or
     * block steps starts at the beginning of combat (attackers are declared again).
     */
    static String branchState(String state, int players) {
        state = state.replaceAll("(?m)^activephase=COMBAT_(FIRST_STRIKE_DAMAGE|DAMAGE)$", "activephase=COMBAT_END");
        if (players <= 2) return state;
        return state.replaceAll("(?m)^activephase=COMBAT_(DECLARE_ATTACKERS|DECLARE_BLOCKERS)$", "activephase=COMBAT_BEGIN");
    }

    private String uniqueName(Seat s) {
        String base = s.name == null || s.name.isBlank() ? "Player " + (s.index + 1) : s.name;
        for (Seat o : seats) if (o != s && o.index < s.index && base.equalsIgnoreCase(o.name)) return base + " #" + (s.index + 1);
        return base;
    }

    private void finish(Game g) {
        finishedAt = System.currentTimeMillis();
        try {
            if (!g.isGameOver()) g.setGameOver(GameEndReason.Draw);
            GameOutcome o = g.getOutcome();
            if (ended) winner = "draw";  // the host ended it: nobody won
            else if (o != null) winner = o.isDraw() ? "draw" : o.getWinningLobbyPlayer().getName();
        } catch (Throwable t) {
            Log.error("outcome", t);
        }
        status = error != null ? Status.ERROR : Status.FINISHED;
        record(-1, "info", "Game over. " + (winner == null ? "" : "draw".equals(winner) ? "It's a draw." : winner + " won."));
        timeline.stop();
        recordFile.finish();
        Log.info("Game " + id + " finished: " + winner + " (history in " + recordFile.dir() + ")");
        seats.forEach(Seat::wakeAll);
    }

    // ----------------------------------------------------------------------------------------------------------
    // activity feed

    public void record(int seat, String kind, String text) {
        synchronized (activity) {
            activity.add(new Activity(activitySeq.incrementAndGet(), seat, kind, text));
            if (activity.size() > 5000) activity.remove(0);
        }
        recordFile.event("activity", Json.obj("seat", seat, "type", kind, "text", text));
    }

    public List<Map<String, Object>> activitySince(long seq, int limit) {
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (activity) {
            for (Activity a : activity) if (a.seq > seq) out.add(a.toJson());
        }
        if (out.size() > limit) out = out.subList(out.size() - limit, out.size());
        return out;
    }

    public long activitySeq() { return activitySeq.get(); }

    /** Activity with seq in (from, to]. */
    public List<Map<String, Object>> activityBetween(long from, long to) {
        List<Map<String, Object>> out = new ArrayList<>();
        synchronized (activity) {
            for (Activity a : activity) if (a.seq > from && a.seq <= to) out.add(a.toJson());
        }
        return out;
    }

    public void onDecisionOpened(Seat s, Decision d) {
        // the decision in full, with the board as this player saw it: enough to tell later why something was or wasn't offered
        Map<String, Object> ev = Json.obj("seat", s.index, "decision", d.toJson());
        if (!d.debug.isEmpty()) ev.put("debug", d.debug);
        Game g = game;
        if (g != null) {
            try { ev.put("state", StateView.build(g, StateView.viewerOf(s), false, seatNamesByPlayerId())); } catch (Throwable ignored) { }
        }
        recordFile.event("decision", ev);
        record(s.index, "decision", "[" + d.type + "] " + AgentGuiGame.truncate(String.valueOf(d.payload.get("prompt")), 200));
    }

    public void onDecisionClosed(Seat s, Decision d) {
        recordFile.event("answer", Json.obj("seat", s.index, "decision_id", d.id,
                "answer", d.answer.isDone() ? String.valueOf(d.answer.getNow(null)) : null, "summary", d.answerSummary));
        String txt = d.answerSummary; // set when a default/timeout answer was used
        if (txt == null && d.answer.isDone()) {
            try { txt = AgentGuiGame.truncate(d.summarize(d.answer.getNow(null)), 300); } catch (Exception ignored) { }
        }
        if (txt == null) return;
        recordAnswer(s.index, txt, d.reasoning, d.type, AgentGuiGame.truncate(String.valueOf(d.payload.get("prompt")), 200));
        timeline.captureSoon();
    }

    private void recordAnswer(int seat, String text, String reasoning, String type, String prompt) {
        synchronized (activity) {
            Activity a = new Activity(activitySeq.incrementAndGet(), seat, "answer", text);
            a.reasoning = reasoning;
            a.decisionType = type;
            a.prompt = prompt;
            activity.add(a);
            if (activity.size() > 5000) activity.remove(0);
        }
        recordFile.event("activity", Json.obj("seat", seat, "type", "answer", "text", text, "reasoning", reasoning));
    }

    public void autoPass(Seat s, String why) {
        synchronized (pendingAuto) {
            pendingAutoPass.computeIfAbsent(s.index, k -> new LinkedHashMap<>()).merge(why, 1, Integer::sum);
        }
    }

    public void auto(Seat s, String text) {
        synchronized (pendingAuto) {
            pendingAuto.computeIfAbsent(s.index, k -> new ArrayList<>()).add(text);
        }
        record(s.index, "auto", text);
    }

    /** Like {@link #auto} but not shown in the spectator feed (too frequent to be interesting). */
    public void autoQuiet(Seat s, String text) {
        synchronized (pendingAuto) {
            List<String> l = pendingAuto.computeIfAbsent(s.index, k -> new ArrayList<>());
            l.add(text);
            if (l.size() > 30) l.remove(0);
        }
    }

    public void event(String text) { record(-1, "info", text); }

    /** Automatic actions taken for this seat since its agent last looked. */
    public List<String> drainAuto(Seat s) {
        List<String> out = new ArrayList<>();
        synchronized (pendingAuto) {
            Map<String, Integer> passes = pendingAutoPass.remove(s.index);
            if (passes != null && !passes.isEmpty()) {
                int total = passes.values().stream().mapToInt(Integer::intValue).sum();
                List<String> why = new ArrayList<>();
                List<String> steps = new ArrayList<>();
                for (String k : passes.keySet()) {
                    if (k.startsWith("no stop at ")) steps.add(k.substring("no stop at ".length()));
                    else why.add(k);
                }
                if (!steps.isEmpty()) why.add(0, "steps without a stop: " + String.join(", ", steps));
                out.add("Passed priority automatically " + total + "x (" + String.join("; ", why) + ")");
            }
            List<String> a = pendingAuto.remove(s.index);
            if (a != null) out.addAll(a);
        }
        return out;
    }

    /** Public game-log lines this seat has not seen yet. */
    public List<String> newLogFor(Seat s) {
        List<String> out = new ArrayList<>();
        Game g = game;
        if (g == null) return out;
        List<GameLogEntry> all = g.getGameLog().getAllEntries();
        int from = Math.min(s.logCursor(), all.size());
        for (int i = from; i < all.size(); i++) {
            GameLogEntry e = all.get(i);
            if (PUBLIC_LOG.contains(e.type())) out.add(logLine(e));
        }
        s.setLogCursor(all.size());
        if (out.size() > 80) {
            int skipped = out.size() - 80;
            out = new ArrayList<>(out.subList(skipped, out.size()));
            out.add(0, "(" + skipped + " older log lines omitted)");
        }
        return out;
    }

    static String logLine(GameLogEntry e) {
        String msg = Decision.withCardIds(e.message());
        try {
            var src = e.sourceCard();
            if (src != null && src.getName() != null && !src.getName().isEmpty() && !msg.contains(src.getName())) {
                msg = src.getName() + " (" + Ids.card(src) + "): " + msg;
            }
        } catch (Exception ignored) { }
        return msg;
    }

    public List<String> recentLog(int n) {
        Game g = game;
        List<String> out = new ArrayList<>();
        if (g == null) return out;
        List<GameLogEntry> all = g.getGameLog().getAllEntries();
        for (int i = Math.max(0, all.size() - n); i < all.size(); i++) {
            GameLogEntry e = all.get(i);
            if (e.type() != GameLogEntryType.PHASE) out.add(logLine(e));
        }
        return out;
    }

    /** Number of entries in the game log (the index the next entry will get). */
    public int logSize() {
        Game g = game;
        return g == null ? 0 : g.getGameLog().size();
    }

    /**
     * Game-log entries with index in [from, to), oldest first, each as {i, type, text}, for the spectator viewer.
     * At most {@code max} (the newest) are returned.
     */
    public List<Map<String, Object>> logEntries(int from, int to, int max) {
        Game g = game;
        List<Map<String, Object>> out = new ArrayList<>();
        if (g == null) return out;
        List<GameLogEntry> all = g.getGameLog().getAllEntries();
        to = Math.min(to, all.size());
        from = Math.max(0, Math.max(from, to - max * 3));
        for (int i = from; i < to; i++) {
            GameLogEntry e = all.get(i);
            if (e.type() == GameLogEntryType.PHASE) continue;
            Map<String, Object> le = Json.obj("i", i, "type", e.type().name().toLowerCase(), "text", logLine(e));
            if (e.type() == GameLogEntryType.TURN) {
                // which round (once round the table) the turn belongs to
                var mt = java.util.regex.Pattern.compile("(\\d+)").matcher(e.message());
                if (mt.find()) le.put("round", Rounds.of(g, Integer.parseInt(mt.group(1))));
            }
            out.add(le);
        }
        if (out.size() > max) out = new ArrayList<>(out.subList(out.size() - max, out.size()));
        return out;
    }

    public Map<Integer, String> deckNamesByPlayerId() {
        Map<Integer, String> m = new HashMap<>();
        for (Seat s : seats) if (s.player != null) m.put(s.player.getId(), s.deck.name);
        return m;
    }

    public Map<Integer, String> seatNamesByPlayerId() {
        Map<Integer, String> m = new HashMap<>();
        for (Seat s : seats) if (s.player != null) m.put(s.player.getId(), s.name + (s.kind == Seat.Kind.FORGE_AI ? " [Forge AI]" : s.kind == Seat.Kind.HUMAN ? " [human]" : ""));
        return m;
    }

    public Map<String, Object> lobbyJson(boolean host, String baseUrl) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("game_id", id);
        m.put("status", status.name().toLowerCase());
        m.put("format", gameType == GameType.Commander ? "commander" : "constructed");
        m.put("decision_timeout_s", decisionTimeoutSeconds);
        m.put("forge_ai_delay_ms", forgeDelayMs);
        m.put("created_at", createdAt);
        if (error != null) m.put("error", error);
        if (winner != null) m.put("winner", winner);
        if (origin != null) m.put("origin", origin);
        if (parentId != null) m.put("parent_id", parentId);
        List<Object> ss = new ArrayList<>();
        for (Seat s : seats) {
            Map<String, Object> sm = new LinkedHashMap<>();
            sm.put("seat", s.index);
            sm.put("controller", kindName(s.kind));
            sm.put("name", s.name);
            sm.put("joined", s.joined);
            sm.put("name_fixed", s.nameFixed);
            sm.put("player_id", s.playerId());
            sm.put("deck", s.deck.summary());
            if (host && s.kind == Seat.Kind.AGENT) sm.put("join_prompt", JoinPrompt.text(this, s, baseUrl));
            // a human on another computer has no host key: the host hands them this link, which carries only the seat's token
            if (host && s.kind == Seat.Kind.HUMAN && !s.joined) sm.put("invite_url", baseUrl + "/#game=" + id + "&p=" + s.index + "&invite=" + s.token);
            Decision d = s.current();
            if (d != null) sm.put("waiting_on_decision", Json.obj("id", d.id, "type", d.type, "since_ms", System.currentTimeMillis() - d.createdAt));
            sm.put("decisions_asked", s.decisionCount());
            if (s.kind == Seat.Kind.AGENT && s.joined) sm.put("last_seen_ms_ago", System.currentTimeMillis() - s.lastSeen);
            ss.add(sm);
        }
        m.put("seats", ss);
        if (host && seats.stream().anyMatch(s -> s.kind == Seat.Kind.AGENT)) m.put("universal_prompt", JoinPrompt.text(this, null, baseUrl));
        return m;
    }

    public static String kindName(Seat.Kind k) {
        return switch (k) { case AGENT -> "agent"; case HUMAN -> "human"; case FORGE_AI -> "forge_ai"; };
    }
}

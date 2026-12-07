package mtgai;

import com.google.gson.JsonObject;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.player.PlayerControllerHuman;

import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** One player slot of a game: who controls it, its deck, and the decision currently waiting for its agent. */
public final class Seat {
    public enum Kind { AGENT, HUMAN, FORGE_AI }

    private static final SecureRandom RNG = new SecureRandom();

    public final GameSession session;
    public final int index;
    public final Kind kind;
    public final DeckImporter.Result deck;
    public final String token;
    public volatile String name;
    /** Set by the host when creating the game: the player keeps this name whatever they send when joining. */
    public volatile boolean nameFixed;
    public volatile boolean joined;
    public volatile long lastSeen;

    // set when the game starts
    public volatile Player player;
    public volatile PlayerControllerHuman controller;
    public volatile AgentGuiGame gui;

    // agent settings
    public final Set<PhaseType> ownStops = EnumSet.of(PhaseType.MAIN1, PhaseType.MAIN2);
    public final Set<PhaseType> oppStops = EnumSet.of(PhaseType.COMBAT_DECLARE_ATTACKERS, PhaseType.COMBAT_DECLARE_BLOCKERS, PhaseType.END_OF_TURN);
    public volatile boolean respondToOwnStack = false;
    public volatile boolean autoPayMana = true;
    /** Turn number up to which priority is passed automatically ("pass_until": "end_of_turn"), or -1. */
    public volatile int passUntilTurn = -1;
    public volatile boolean concedeRequested = false;
    public volatile boolean passUntilMyTurn = false;
    public volatile int passUntilTurnStarted = -1;
    public volatile boolean respondToOpponentTriggers = false;
    /** Ids of the cards in hand at this agent's previous observation (to report new cards). */
    public volatile Set<String> lastHand;

    /** Card names whose text was already sent to this agent (for ?text=new). */
    public final Set<String> textSent = Collections.synchronizedSet(new HashSet<>());

    /** Where the game was at this agent's previous observation ("turn 3, main1"), to tell it how far things moved. */
    public volatile String lastSeenPoint;
    public volatile int answered;
    private int consecutiveTimeouts;

    private final Object lock = new Object();
    private Decision current;
    private int decisionCount;
    /** Messages for the agent (reveals, errors, notes) not yet delivered. */
    private final List<String> notes = new ArrayList<>();
    /** Index into the game log of the next entry this agent has not seen. */
    private int logCursor = 0;

    Seat(GameSession session, int index, Kind kind, DeckImporter.Result deck, String name) {
        this(session, index, kind, deck, name, null);
    }

    /** With {@code token}, the seat keeps the token of the same seat in an earlier game (a rematch), so whoever
     *  played it carries on without joining again. */
    Seat(GameSession session, int index, Kind kind, DeckImporter.Result deck, String name, String token) {
        this.session = session;
        this.index = index;
        this.kind = kind;
        this.deck = deck;
        this.name = name;
        byte[] b = new byte[18];
        RNG.nextBytes(b);
        this.token = token != null ? token : "seat-" + Base64.getUrlEncoder().withoutPadding().encodeToString(b);
        if (kind == Kind.FORGE_AI) joined = true;
    }

    public String playerId() { return player == null ? null : "p" + player.getId(); }

    public Decision current() { synchronized (lock) { return current; } }
    public int decisionCount() { synchronized (lock) { return decisionCount; } }

    public void note(String s) {
        if (s == null || s.startsWith("AI can't play these cards well") || s.contains("=== Main Deck ===")) return; // would reveal a decklist
        synchronized (lock) {
            notes.add(s);
            if (notes.size() > 200) notes.remove(0);
            lock.notifyAll();
        }
    }

    public List<String> drainNotes() {
        synchronized (lock) {
            List<String> out = new ArrayList<>(notes);
            notes.clear();
            return out;
        }
    }

    public int logCursor() { synchronized (lock) { return logCursor; } }
    public void setLogCursor(int c) { synchronized (lock) { logCursor = c; } }

    /**
     * Called on the game thread: publishes the decision and blocks until the agent answers it (or it times out, or the
     * game ends, in which case the decision's default answer is used).
     */
    public JsonObject ask(Decision d) {
        synchronized (lock) {
            current = d;
            decisionCount++;
            lock.notifyAll();
        }
        session.onDecisionOpened(this, d);
        try {
            int timeout = session.decisionTimeoutSeconds;
            long deadline = timeout > 0 ? System.currentTimeMillis() + timeout * 1000L : Long.MAX_VALUE;
            while (true) {
                if (session.isOver() || session.ended) return d.defaultAnswer;
                if (concedeRequested) {
                    JsonObject c = new JsonObject();
                    c.addProperty("concede", true);
                    return c;
                }
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) {
                    consecutiveTimeouts++;
                    int limit = session.concedeAfterTimeouts;
                    if (kind != Kind.HUMAN && limit > 0 && consecutiveTimeouts >= limit) {
                        session.event(name + " did not answer " + consecutiveTimeouts + " decisions in a row and is conceded automatically.");
                        d.answerSummary = "(timed out " + consecutiveTimeouts + "x in a row: conceded)";
                        concedeRequested = true;
                        JsonObject c = new JsonObject();
                        c.addProperty("concede", true);
                        return c;
                    }
                    note("Decision " + d.id + " timed out after " + timeout + "s; the default answer was used.");
                    d.answerSummary = "(timed out, default used)";
                    return d.defaultAnswer;
                }
                try {
                    JsonObject got = d.answer.get(Math.min(left, 1000), TimeUnit.MILLISECONDS);
                    consecutiveTimeouts = 0;
                    return got;
                } catch (TimeoutException ignored) {
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return d.defaultAnswer;
                } catch (Exception e) {
                    return d.defaultAnswer;
                }
            }
        } finally {
            synchronized (lock) {
                if (current == d) current = null;
                lock.notifyAll();
            }
            session.onDecisionClosed(this, d);
        }
    }

    /** Called on an HTTP thread with the agent's answer. Returns null if accepted, otherwise the error. */
    public String submit(JsonObject answer) {
        synchronized (lock) {
            Decision d = current;
            if (d == null || d.answer.isDone()) return "There is no open decision for you right now. Call GET /api/agent/next to wait for one.";
            String did = Json.str(answer, "decision_id");
            if (did == null) did = Json.str(answer, "id");
            if (did != null && !did.equalsIgnoreCase(d.id)) {
                return "decision_id '" + did + "' is not the open decision; the open decision is '" + d.id + "'. Answer that one (fetch it with GET /api/agent/next).";
            }
            if (Json.bool(answer, "concede", false)) {
                concedeRequested = true;
                d.answer.complete(answer);
                return null;
            }
            String err;
            try {
                err = d.validator.apply(answer);
            } catch (Exception e) {
                err = "Could not read your answer: " + e.getMessage();
            }
            if (err != null) return err;
            String why = Json.str(answer, "reasoning");
            if (why != null && !why.isBlank()) d.reasoning = why.length() > 400 ? why.substring(0, 399) + "…" : why.trim();
            d.answer.complete(answer);
            answered++;
            lock.notifyAll();
            return null;
        }
    }

    /**
     * Blocks an HTTP thread until there is an unanswered decision for this seat, the game is over, or the wait runs out.
     * Returns early when notes arrive only if {@code wakeOnNotes}.
     */
    public void awaitDecision(long waitMs) {
        long deadline = System.currentTimeMillis() + waitMs;
        synchronized (lock) {
            while (true) {
                if (current != null && !current.answer.isDone()) return;
                if (session.isOver()) return;
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) return;
                try { lock.wait(Math.min(left, 500)); } catch (InterruptedException e) { return; }
            }
        }
    }

    public void wakeAll() { synchronized (lock) { lock.notifyAll(); } }
}

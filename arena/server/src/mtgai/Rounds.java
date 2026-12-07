package mtgai;

import com.google.common.eventbus.Subscribe;
import forge.game.Game;
import forge.game.event.GameEvent;
import forge.game.event.GameEventTurnBegan;
import forge.game.player.Player;

import java.util.*;

/**
 * Counts rounds: one round is every player taking a turn. Forge numbers each player's turn (turn 1, 2, 3… across all
 * players), so in a four-player game "turn 8" is only the second time around the table. A round begins when the turn
 * comes back round the table (seats counted from the one that took the first turn); an extra turn stays in its round.
 */
public final class Rounds {
    private static final Map<Game, Rounds> BY_GAME = Collections.synchronizedMap(new WeakHashMap<>());

    private final List<Integer> order = new ArrayList<>();
    /** Forge's turn number → the round it belongs to. */
    private final Map<Integer, Integer> roundOfTurn = new HashMap<>();
    private int round = 0, lastSeat = -1;
    /** The seat that took the game's first turn: a round runs from its turn round the table. */
    private int firstSeat = -1;

    private Rounds(Game g) {
        for (Player p : g.getRegisteredPlayers()) order.add(p.getId());
    }

    /** Starts counting a game's rounds (before its first turn). */
    static void track(Game g) {
        Rounds r = new Rounds(g);
        BY_GAME.put(g, r);
        g.subscribeToEvents(r);
    }

    /** A branched game picks up the round count of the game it was branched from, at its current turn. */
    static void resume(Game g, int round, int firstSeat) {
        Rounds r = BY_GAME.get(g);
        var ph = g.getPhaseHandler();
        if (r == null || round <= 0 || ph.getPlayerTurn() == null) return;
        synchronized (r) {
            r.round = round;
            r.firstSeat = Math.max(0, firstSeat);
            r.lastSeat = r.rel(r.order.indexOf(ph.getPlayerTurn().getId()));
            r.roundOfTurn.put(ph.getTurn(), round);
        }
    }

    @Subscribe
    public void onEvent(GameEvent ev) {
        if (!(ev instanceof GameEventTurnBegan e) || e.turnOwner() == null) return;
        synchronized (this) {
            int abs = order.indexOf(e.turnOwner().getId());
            if (firstSeat < 0) firstSeat = Math.max(0, abs);
            int seat = rel(abs);
            if (round == 0) round = Math.max(1, estimate(e.turnNumber()));  // (a branch starts part-way through a game)
            else if (seat < lastSeat) round++;
            lastSeat = seat;
            roundOfTurn.put(e.turnNumber(), round);
        }
    }

    /** A seat's place in turn order, counted from the seat that took the first turn. */
    private int rel(int seat) {
        int n = Math.max(1, order.size());
        return ((seat - Math.max(0, firstSeat)) % n + n) % n;
    }

    /** The seat (index in the game's players) that took the first turn, or 0 when not known yet. */
    static int firstSeat(Game g) {
        Rounds r = g == null ? null : BY_GAME.get(g);
        if (r == null) return 0;
        synchronized (r) { return Math.max(0, r.firstSeat); }
    }

    private int estimate(int turn) {
        return turn <= 0 ? 0 : (turn + order.size() - 1) / Math.max(1, order.size());
    }

    /** The round a turn of a game belongs to (0 before the first turn). */
    static int of(Game g, int turn) {
        if (g == null || turn <= 0) return 0;
        Rounds r = BY_GAME.get(g);
        if (r == null) return Math.max(1, (turn + g.getRegisteredPlayers().size() - 1) / Math.max(1, g.getRegisteredPlayers().size()));
        synchronized (r) {
            Integer k = r.roundOfTurn.get(turn);
            return k != null ? k : Math.max(1, r.round == 0 ? r.estimate(turn) : r.round);
        }
    }
}

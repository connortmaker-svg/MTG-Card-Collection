package mtgai;

import com.google.common.eventbus.Subscribe;
import forge.game.Game;
import forge.game.event.*;
import forge.game.player.PlayerView;

/**
 * Slows the built-in Forge AI down so a person can follow it: after each of its visible moves (a turn beginning, a
 * land, a spell or ability going on the stack, attackers, blockers) the game thread waits for the game's
 * {@link GameSession#forgeDelayMs}. Forge's events are delivered on that thread, so nothing happens meanwhile, and
 * the viewers see the board with the move just made.
 */
public final class ForgePacer {
    private static final long STEP_MS = 50;
    private final GameSession session;
    private final Game game;

    ForgePacer(GameSession session, Game game) { this.session = session; this.game = game; }

    @Subscribe
    public void onEvent(GameEvent ev) {
        PlayerView actor = null;
        if (ev instanceof GameEventTurnBegan e) actor = e.turnOwner();
        else if (ev instanceof GameEventLandPlayed e) actor = e.player();
        else if (ev instanceof GameEventSpellAbilityCast e) actor = e.si() == null ? null : e.si().getActivatingPlayer();
        else if (ev instanceof GameEventAttackersDeclared e) actor = e.attackersMap().isEmpty() ? null : e.player();
        else if (ev instanceof GameEventBlockersDeclared e) actor = e.blockers().values().stream().allMatch(m -> m.isEmpty()) ? null : e.defendingPlayer();
        if (actor != null && isForgeAi(actor.getId())) pause();
    }

    private boolean isForgeAi(int playerId) {
        for (Seat s : session.seats) if (s.kind == Seat.Kind.FORGE_AI && s.player != null && s.player.getId() == playerId) return true;
        return false;
    }

    /** Waits in short steps: a new speed applies to the wait in progress, and ending the game cuts it short. */
    private void pause() {
        long start = System.nanoTime();
        try {
            while (!session.ended && !game.isGameOver() && (System.nanoTime() - start) / 1_000_000 < session.forgeDelayMs) Thread.sleep(STEP_MS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}

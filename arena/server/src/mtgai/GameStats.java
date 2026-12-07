package mtgai;

import com.google.common.eventbus.Subscribe;
import forge.game.Game;
import forge.game.event.*;
import forge.game.player.Player;
import forge.game.player.PlayerView;

import java.util.*;

/**
 * What each player did over a game, for the closing table: damage dealt and taken, spells cast, lands played,
 * creatures sent to attack, turns taken, and when (and why) they were knocked out.
 */
public final class GameStats {
    private static final Map<Game, GameStats> BY_GAME = Collections.synchronizedMap(new WeakHashMap<>());

    private static final class P {
        int damageDealt, combatDamageDealt, damageTaken, spellsCast, landsPlayed, attacks, turns, highestLife = Integer.MIN_VALUE;
        int outRound, outPlace;
        String outReason;
    }

    private final Game game;
    private final Map<Integer, P> byPlayer = new LinkedHashMap<>();
    private int knockedOut = 0;

    private GameStats(Game g) {
        game = g;
        for (Player p : g.getRegisteredPlayers()) byPlayer.put(p.getId(), new P());
    }

    static void track(Game g) {
        GameStats s = new GameStats(g);
        BY_GAME.put(g, s);
        g.subscribeToEvents(s);
    }

    private P of(PlayerView v) { return v == null ? null : byPlayer.get(v.getId()); }

    @Subscribe
    public void onEvent(GameEvent ev) {
        synchronized (this) {
            if (ev instanceof GameEventPlayerDamaged e) {
                P t = of(e.target());
                if (t != null) t.damageTaken += e.amount();
                P src = e.source() == null ? null : of(e.source().getController());
                if (src != null && src != t) { src.damageDealt += e.amount(); if (e.combat()) src.combatDamageDealt += e.amount(); }
            } else if (ev instanceof GameEventSpellAbilityCast e) {
                if (e.sa() != null && e.sa().isSpell() && e.si() != null) { P p = of(e.si().getActivatingPlayer()); if (p != null) p.spellsCast++; }
            } else if (ev instanceof GameEventLandPlayed e) {
                P p = of(e.player()); if (p != null) p.landsPlayed++;
            } else if (ev instanceof GameEventAttackersDeclared e) {
                P p = of(e.player()); if (p != null) p.attacks += e.attackersMap().size();
            } else if (ev instanceof GameEventTurnBegan e) {
                P p = of(e.turnOwner()); if (p != null) p.turns++;
            }
            noteLife();
            noteKnockouts();
        }
    }

    private void noteLife() {
        for (Player p : game.getRegisteredPlayers()) {
            P s = byPlayer.get(p.getId());
            if (s != null && !p.hasLost()) s.highestLife = Math.max(s.highestLife, p.getLife());
        }
    }

    /** Players who lost since the last event, in the order they went out. */
    private void noteKnockouts() {
        int n = byPlayer.size();
        for (Player p : game.getRegisteredPlayers()) {
            P s = byPlayer.get(p.getId());
            if (s == null || s.outPlace != 0 || !p.hasLost()) continue;
            knockedOut++;
            s.outPlace = n - knockedOut + 1;  // the first one out comes last
            s.outRound = Rounds.of(game, game.getPhaseHandler().getTurn());
            try { s.outReason = p.getOutcome() == null ? null : p.getOutcome().toString(); } catch (Exception ignored) { }
        }
    }

    /** When and why a player was knocked out ({"out_in_round", "out_reason"}), empty while they are still in. */
    static Map<String, Object> knockout(Game g, int playerId) {
        GameStats st = g == null ? null : BY_GAME.get(g);
        Map<String, Object> m = new LinkedHashMap<>();
        if (st == null) return m;
        synchronized (st) {
            st.noteKnockouts();
            P s = st.byPlayer.get(playerId);
            if (s != null && s.outPlace != 0) {
                m.put("out_in_round", s.outRound);
                if (s.outReason != null) m.put("out_reason", s.outReason);
            }
        }
        return m;
    }

    /** Every player's numbers, by player id ("p1": {...}). */
    static Map<String, Object> of(Game g) {
        GameStats st = g == null ? null : BY_GAME.get(g);
        Map<String, Object> out = new LinkedHashMap<>();
        if (st == null) return out;
        synchronized (st) {
            st.noteKnockouts();
            for (Player p : g.getRegisteredPlayers()) {
                P s = st.byPlayer.get(p.getId());
                if (s == null) continue;
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("damage_dealt", s.damageDealt);
                m.put("combat_damage_dealt", s.combatDamageDealt);
                m.put("damage_taken", s.damageTaken);
                m.put("spells_cast", s.spellsCast);
                m.put("lands_played", s.landsPlayed);
                m.put("attackers_sent", s.attacks);
                m.put("turns_taken", s.turns);
                if (s.highestLife != Integer.MIN_VALUE) m.put("highest_life", s.highestLife);
                if (s.outPlace != 0) {
                    m.put("place", s.outPlace);
                    m.put("out_in_round", s.outRound);
                    if (s.outReason != null) m.put("out_reason", s.outReason);
                } else if (g.isGameOver()) {
                    m.put("place", 1);
                    try { if (p.getOutcome() != null) m.put("result", p.getOutcome().toString()); } catch (Exception ignored) { }
                }
                out.put(Ids.player(p.getView()), m);
            }
        }
        return out;
    }
}

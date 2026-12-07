package mtgai;

import forge.game.GameEntityView;
import forge.game.card.CardView;
import forge.game.player.PlayerView;
import forge.game.spellability.StackItemView;

/** Wire ids: cards "c<id>", players "p<id>", stack items "s<id>". */
public final class Ids {
    private Ids() {}
    public static String card(CardView c) { return c == null ? null : "c" + c.getId(); }
    public static String player(PlayerView p) { return p == null ? null : "p" + p.getId(); }
    public static String stack(StackItemView s) { return s == null ? null : "s" + s.getId(); }
    public static String entity(GameEntityView e) {
        if (e instanceof CardView c) return card(c);
        if (e instanceof PlayerView p) return player(p);
        return e == null ? null : "e" + e.getId();
    }
    /** Normalises what an agent typed: trims, lowercases, accepts bare numbers as card ids. */
    public static String norm(String s) {
        if (s == null) return null;
        s = s.trim().toLowerCase();
        if (s.startsWith("#")) s = s.substring(1);
        return s;
    }
}

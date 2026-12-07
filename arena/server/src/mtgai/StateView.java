package mtgai;

import com.google.common.collect.Multiset;
import forge.card.mana.ManaAtom;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.GameView;
import forge.game.card.CardView;
import forge.game.card.CardView.CardStateView;
import forge.game.card.CounterType;
import forge.game.combat.CombatView;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;
import forge.game.spellability.StackItemView;
import forge.game.zone.ZoneType;

import java.util.*;

/**
 * Serialises the game as one viewer would see it. {@code viewer == null} is the all-seeing spectator view; otherwise
 * hidden information (other hands, libraries, face-down cards) is left out exactly as Forge would hide it on that
 * player's screen.
 */
public final class StateView {
    private StateView() {}

    /** When set, card text is only included for card names not in this set (and the names are added): text=new. */
    static final ThreadLocal<Set<String>> TEXT_SEEN = new ThreadLocal<>();
    static final ThreadLocal<Map<Integer, String>> DECK_NAMES = new ThreadLocal<>();

    public static PlayerView viewerOf(Seat s) {
        return s == null || s.player == null ? null : s.player.getView();
    }

    public static String phaseName(PhaseType p) {
        if (p == null) return "none";
        return switch (p) {
            case UNTAP -> "untap";
            case UPKEEP -> "upkeep";
            case DRAW -> "draw";
            case MAIN1 -> "main1";
            case COMBAT_BEGIN -> "beginning_of_combat";
            case COMBAT_DECLARE_ATTACKERS -> "declare_attackers";
            case COMBAT_DECLARE_BLOCKERS -> "declare_blockers";
            case COMBAT_FIRST_STRIKE_DAMAGE -> "first_strike_damage";
            case COMBAT_DAMAGE -> "combat_damage";
            case COMBAT_END -> "end_of_combat";
            case MAIN2 -> "main2";
            case END_OF_TURN -> "end_step";
            case CLEANUP -> "cleanup";
            default -> p.name().toLowerCase();
        };
    }

    public static PhaseType phaseFromName(String s) {
        for (PhaseType p : PhaseType.values()) if (phaseName(p).equalsIgnoreCase(s.trim())) return p;
        return null;
    }

    public static String zoneName(ZoneType z) {
        return z == null ? null : z.name().toLowerCase();
    }

    /** Minimal description used inside decisions. */
    public static Map<String, Object> cardBrief(CardView c) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", Ids.card(c));
        m.put("name", c.getName());
        CardStateView s = c.getCurrentState();
        if (s.isCreature()) {
            m.put("power", s.getPower());
            m.put("toughness", s.getToughness());
        }
        if (c.isTapped()) m.put("tapped", true);
        String kw = keywords(c);
        if (!kw.isEmpty()) m.put("keywords", kw);
        return m;
    }

    public static String cardLabel(CardView c, PlayerView viewer) {
        if (viewer != null && !c.canBeShownTo(viewer)) return "a hidden card (" + Ids.card(c) + ")";
        StringBuilder sb = new StringBuilder(c.getName().isEmpty() ? "Face-down card" : c.getName());
        CardStateView s = c.getCurrentState();
        if (s.isCreature()) sb.append(" ").append(s.getPower()).append("/").append(s.getToughness());
        sb.append(" (").append(Ids.card(c));
        if (c.getZone() != null && c.getZone() != ZoneType.Battlefield) sb.append(", in ").append(zoneName(c.getZone()));
        if (c.getController() != null) sb.append(", ").append(c.getController().getName());
        sb.append(")");
        return sb.toString();
    }

    private static String keywords(CardView c) {
        List<String> k = new ArrayList<>();
        CardStateView s = c.getCurrentState();
        try {
            if (s.hasKeyword(forge.game.keyword.Keyword.FLYING)) k.add("flying");
            if (s.hasKeyword(forge.game.keyword.Keyword.REACH)) k.add("reach");
            if (s.hasKeyword(forge.game.keyword.Keyword.TRAMPLE)) k.add("trample");
            if (s.hasKeyword(forge.game.keyword.Keyword.DEATHTOUCH)) k.add("deathtouch");
            if (s.hasKeyword(forge.game.keyword.Keyword.FIRST_STRIKE)) k.add("first strike");
            if (s.hasKeyword(forge.game.keyword.Keyword.DOUBLE_STRIKE)) k.add("double strike");
            if (s.hasKeyword(forge.game.keyword.Keyword.LIFELINK)) k.add("lifelink");
            if (s.hasKeyword(forge.game.keyword.Keyword.VIGILANCE)) k.add("vigilance");
            if (s.hasKeyword(forge.game.keyword.Keyword.HASTE)) k.add("haste");
            if (s.hasKeyword(forge.game.keyword.Keyword.MENACE)) k.add("menace");
            if (s.hasKeyword(forge.game.keyword.Keyword.HEXPROOF)) k.add("hexproof");
            if (s.hasKeyword(forge.game.keyword.Keyword.SHROUD)) k.add("shroud");
            if (s.hasKeyword(forge.game.keyword.Keyword.INDESTRUCTIBLE)) k.add("indestructible");
            if (s.hasKeyword(forge.game.keyword.Keyword.DEFENDER)) k.add("defender");
            if (s.hasKeyword(forge.game.keyword.Keyword.INFECT)) k.add("infect");
            if (s.hasKeyword(forge.game.keyword.Keyword.WARD)) k.add("ward");
            if (s.hasKeyword(forge.game.keyword.Keyword.FLASH)) k.add("flash");
        } catch (Throwable ignored) { }
        return String.join(", ", k);
    }

    /** Full card description. */
    public static Map<String, Object> card(CardView c, PlayerView viewer, boolean withText) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", Ids.card(c));
        if (viewer != null && !c.canBeShownTo(viewer)) {
            m.put("hidden", true);
            return m;
        }
        CardStateView s = c.getCurrentState();
        boolean faceDown = c.isFaceDown();
        String name = c.getName();
        if (faceDown) {
            m.put("face_down", true);
            if (viewer == null || c.canFaceDownBeShownTo(viewer)) {
                CardStateView alt = c.getAlternateState();
                if (alt != null && !alt.getName().isEmpty()) m.put("real_name", alt.getName());
            }
            if (name.isEmpty()) name = "Face-down card";
        }
        m.put("name", name);
        if (s.getManaCost() != null && !s.getManaCost().isNoCost()) m.put("mana_cost", s.getManaCost().toString());
        m.put("type", s.getType() == null ? "" : s.getType().toString());
        if (s.isCreature()) {
            m.put("power", s.getPower());
            m.put("toughness", s.getToughness());
        }
        if (s.isPlaneswalker() && s.getLoyalty() != null) m.put("loyalty", s.getLoyalty());
        if (s.isBattle() && s.getDefense() != null) m.put("defense", s.getDefense());
        Set<String> seen = TEXT_SEEN.get();
        if (withText && seen != null && !seen.add(name)) withText = false;
        if (withText) {
            String text = "";
            try { text = c.getText(); } catch (Exception e) { text = s.getOracleText(); }
            text = cleanText(text, c.getController() == null ? null : c.getController().getName());
            if (!text.isBlank()) m.put("text", text);
        }
        String kw = keywords(c);
        if (!kw.isEmpty()) m.put("keywords", kw);
        if (c.getZone() == ZoneType.Battlefield) {
            m.put("tapped", c.isTapped());
            if (s.isCreature() && c.isSick()) m.put("summoning_sick", true);
            if (c.getDamage() > 0) m.put("damage", c.getDamage());
            if (c.isAttacking()) m.put("attacking", true);
            if (c.isBlocking()) m.put("blocking", true);
            if (c.isPhasedOut()) m.put("phased_out", true);
            GameEntityView att = c.getEntityAttachedTo();
            if (att != null) m.put("attached_to", Ids.entity(att));
        }
        Multiset<CounterType> counters = c.getCounters();
        if (counters != null && !counters.isEmpty()) {
            Map<String, Integer> cm = new LinkedHashMap<>();
            for (Multiset.Entry<CounterType> e : counters.entrySet()) if (e.getCount() > 0) cm.put(e.getElement().getName(), e.getCount());
            if (!cm.isEmpty()) m.put("counters", cm);
        }
        if (c.isToken()) m.put("token", true);
        if (c.isCommander()) m.put("commander", true);
        boolean shared = c.getZone() == ZoneType.Battlefield || c.getZone() == ZoneType.Stack || c.getZone() == ZoneType.Exile;
        if (shared && c.getController() != null) m.put("controller", Ids.player(c.getController()));
        if (c.getOwner() != null && c.getController() != null && !c.getOwner().equals(c.getController())) m.put("owner", Ids.player(c.getOwner()));
        if (viewer == null) m.put("set", s.getSetCode());
        return m;
    }

    /** Forge's rules text with its display artefacts removed. */
    public static String cleanText(String t, String controllerName) {
        if (t == null) return "";
        t = t.replace("\r", "");
        int nab = t.indexOf("Non ability features:");
        if (nab >= 0) t = t.substring(0, nab);
        if (controllerName != null) t = t.replace(controllerName + "'s Commander\n", "Commander. ");
        t = t.replace(",,,", ". ");
        t = t.replaceAll("[ \t]+\n", "\n").replaceAll("\n{2,}", "\n").trim();
        return t;
    }

    private static List<Object> cards(Iterable<CardView> list, PlayerView viewer, boolean withText) {
        List<Object> out = new ArrayList<>();
        if (list == null) return out;
        for (CardView c : list) out.add(card(c, viewer, withText));
        return out;
    }

    private static List<Object> names(Iterable<CardView> list, PlayerView viewer) {
        List<Object> out = new ArrayList<>();
        if (list == null) return out;
        for (CardView c : list) {
            if (viewer != null && !c.canBeShownTo(viewer)) out.add(Json.obj("id", Ids.card(c), "hidden", true));
            else out.add(Json.obj("id", Ids.card(c), "name", c.isFaceDown() && c.getName().isEmpty() ? "Face-down card" : c.getName()));
        }
        return out;
    }

    private static final String[] MANA_NAMES = {"W", "U", "B", "R", "G", "C"};

    public static Map<String, Object> build(Game game, PlayerView viewer, boolean compact, Map<Integer, String> seatNames) {
        for (int attempt = 0; ; attempt++) {
            try {
                return buildOnce(game, viewer, compact, seatNames);
            } catch (ConcurrentModificationException | NoSuchElementException | NullPointerException | IndexOutOfBoundsException e) {
                if (attempt >= 4) throw e;
                try { Thread.sleep(15); } catch (InterruptedException ignored) { }
            }
        }
    }

    private static Map<String, Object> buildOnce(Game game, PlayerView viewer, boolean compact, Map<Integer, String> seatNames) {
        GameView gv = game.getView();
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("turn", gv.getTurn());
        // a round is every player taking a turn (Forge's turn number counts each player's turn)
        m.put("round", Rounds.of(game, gv.getTurn()));
        m.put("phase", phaseName(gv.getPhase()));
        m.put("active_player", Ids.player(gv.getPlayerTurn()));
        var prio = game.getPhaseHandler().getPriorityPlayer();
        m.put("priority_player", prio == null ? null : Ids.player(prio.getView()));
        if (viewer != null) m.put("you", Ids.player(viewer));
        m.put("game_over", gv.isGameOver());
        boolean withText = !compact;

        List<Object> players = new ArrayList<>();
        for (PlayerView p : gv.getPlayers()) {
            Map<String, Object> pm = new LinkedHashMap<>();
            pm.put("id", Ids.player(p));
            pm.put("name", p.getName());
            if (viewer != null && p.equals(viewer)) pm.put("is_you", true);
            pm.put("life", p.getLife());
            Multiset<CounterType> counters = p.getCounters();
            if (counters != null && !counters.isEmpty()) {
                Map<String, Integer> cm = new LinkedHashMap<>();
                for (Multiset.Entry<CounterType> e : counters.entrySet()) if (e.getCount() > 0) cm.put(e.getElement().getName().toLowerCase(), e.getCount());
                if (!cm.isEmpty()) pm.put("counters", cm);
            }
            if (p.getHasLost()) { pm.put("has_lost", true); pm.putAll(GameStats.knockout(game, p.getId())); }
            Map<String, Integer> pool = new LinkedHashMap<>();
            for (int i = 0; i < ManaAtom.MANATYPES.length; i++) {
                int n = p.getMana(ManaAtom.MANATYPES[i]);
                if (n > 0) pool.put(MANA_NAMES[i], n);
            }
            if (!pool.isEmpty()) pm.put("mana_pool", pool);
            pm.put("hand_count", p.getZoneSize(ZoneType.Hand));
            pm.put("library_count", p.getZoneSize(ZoneType.Library));
            pm.put("lands_played_this_turn", p.getNumLandThisTurn());
            boolean seeHand = viewer == null || p.equals(viewer);
            if (seeHand) {
                pm.put("hand", cards(p.getHand(), viewer, withText));
            } else {
                // cards an opponent revealed to you stay visible
                List<Object> known = new ArrayList<>();
                FCollectionHelper.each(p.getHand(), c -> { if (c.canBeShownTo(viewer)) known.add(card(c, viewer, withText)); });
                if (!known.isEmpty()) pm.put("known_hand_cards", known);
            }
            if (viewer == null) {
                var lib = p.getLibrary();
                if (lib != null && !lib.isEmpty()) pm.put("library_top", card(lib.get(0), null, false));
            }
            pm.put("battlefield", cards(p.getBattlefield(), viewer, withText));
            pm.put("graveyard", compact ? names(p.getGraveyard(), viewer) : cards(p.getGraveyard(), viewer, false));
            pm.put("exile", names(p.getExile(), viewer));
            List<Object> command = cards(p.getCommand(), viewer, withText);
            if (!command.isEmpty()) pm.put("command_zone", command);
            List<CardView> cmdrs = p.getCommanders();
            if (cmdrs != null && !cmdrs.isEmpty()) {
                List<Object> cl = new ArrayList<>();
                for (CardView cv : cmdrs) cl.add(Json.obj("id", Ids.card(cv), "name", cv.getName(), "zone", zoneName(cv.getZone())));
                pm.put("commanders", cl);
            }
            Map<String, Integer> cdmg = new LinkedHashMap<>();
            for (PlayerView other : gv.getPlayers()) {
                List<CardView> oc = other.getCommanders();
                if (oc == null) continue;
                for (CardView cv : oc) {
                    int dmg = p.getCommanderDamage(cv);
                    if (dmg > 0) cdmg.put(cv.getName() + " (" + Ids.card(cv) + ")", dmg);
                }
            }
            if (!cdmg.isEmpty()) pm.put("commander_damage_taken", cdmg);
            if (seatNames != null && seatNames.containsKey(p.getId())) pm.put("seat_name", seatNames.get(p.getId()));
            if (DECK_NAMES.get() != null && DECK_NAMES.get().containsKey(p.getId())) pm.put("deck", DECK_NAMES.get().get(p.getId()));
            players.add(pm);
        }
        m.put("players", players);

        List<Object> stack = new ArrayList<>();
        for (StackItemView si : gv.getStack()) {
            Map<String, Object> sm = new LinkedHashMap<>();
            sm.put("id", Ids.stack(si));
            sm.put("text", si.getText());
            if (si.getSourceCard() != null) sm.put("source", Json.obj("id", Ids.card(si.getSourceCard()), "name", si.getSourceCard().getName()));
            sm.put("controller", Ids.player(si.getActivatingPlayer()));
            List<String> targets = new ArrayList<>();
            if (si.getTargetCards() != null) for (CardView t : si.getTargetCards()) targets.add(Ids.card(t));
            if (si.getTargetPlayers() != null) for (PlayerView t : si.getTargetPlayers()) targets.add(Ids.player(t));
            if (!targets.isEmpty()) sm.put("targets", targets);
            stack.add(sm);
        }
        m.put("stack", stack);

        CombatView cv = gv.getCombat();
        if (cv != null && cv.getNumAttackers() > 0) {
            List<Object> atk = new ArrayList<>();
            for (CardView a : cv.getAttackers()) {
                Map<String, Object> am = new LinkedHashMap<>();
                am.put("attacker", Ids.card(a));
                am.put("name", a.getName());
                GameEntityView d = cv.getDefender(a);
                am.put("defender", Ids.entity(d));
                List<String> bl = new ArrayList<>();
                var blockers = cv.getBlockers(a);
                if (blockers != null) for (CardView b : blockers) bl.add(Ids.card(b));
                am.put("blocked_by", bl);
                atk.add(am);
            }
            m.put("combat", Json.obj("attackers", atk));
        }
        if (gv.isGameOver()) {
            m.put("winner", gv.getWinningPlayerName());
            // each player's numbers over the game, for the closing table
            m.put("stats", GameStats.of(game));
        }
        return m;
    }

    /** Iteration helper that tolerates the game thread modifying the collection. */
    static final class FCollectionHelper {
        static void each(Iterable<CardView> it, java.util.function.Consumer<CardView> f) {
            if (it == null) return;
            for (CardView c : it) f.accept(c);
        }
    }
}

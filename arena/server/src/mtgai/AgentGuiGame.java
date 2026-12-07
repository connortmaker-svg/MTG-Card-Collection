package mtgai;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import forge.LobbyPlayer;
import forge.ai.ComputerUtilAbility;
import forge.ai.ComputerUtilMana;
import forge.ai.PlayerControllerAi;
import forge.deck.CardPool;
import forge.game.Game;
import forge.game.GameEntity;
import forge.game.GameEntityView;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.phase.PhaseHandler;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.Player;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.spellability.SpellAbilityView;
import forge.game.spellability.StackItemView;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.AbstractGuiGame;
import forge.gamemodes.match.Selection;
import forge.gamemodes.match.input.*;
import forge.gui.GuiBase;
import forge.interfaces.IGameController;
import forge.item.PaperCard;
import forge.localinstance.skin.FSkinProp;
import forge.player.PlayerControllerHuman;
import forge.trackable.TrackableCollection;
import forge.trackable.TrackableObject;
import forge.util.FSerializableFunction;
import forge.util.ITriggerEvent;

import java.lang.reflect.Field;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * The "screen" of one agent seat. Forge's human player controller drives everything through an IGuiGame: blocking
 * dialogs (choose one of these, pick a number, order these cards) and prompts that wait for clicks (priority, attacks,
 * blocks, targets, paying mana). This class turns each of those into a {@link Decision} for the agent, waits for the
 * answer, and performs the corresponding clicks itself — on the game thread, inside {@link #awaitInput}.
 */
public class AgentGuiGame extends AbstractGuiGame {
    private static final ITriggerEvent RIGHT_CLICK = new ITriggerEvent() {
        public int getButton() { return 3; }
        public int getX() { return 0; }
        public int getY() { return 0; }
    };

    private final Seat seat;
    private int failures;
    private PlayerControllerHuman pch;

    private volatile String promptText = "";
    private volatile CardView promptCard;
    private volatile String okLabel = "OK", cancelLabel = "Cancel";
    private volatile boolean okEnabled, cancelEnabled;
    /** Errors/flashes produced while applying the last answer; reported with the next decision. */
    private final List<String> pendingErrors = Collections.synchronizedList(new ArrayList<>());

    public AgentGuiGame(Seat seat) {
        this.seat = seat;
    }

    public PlayerControllerHuman controller() { return pch; }

    private Game game() { return pch.getGame(); }
    private Player me() { return pch.getPlayer(); }

    // ------------------------------------------------------------------------------------------------------------
    // Prompt state reported by Forge's inputs

    @Override
    public void showPromptMessage(PlayerView playerView, String message, CardView card) {
        promptText = message == null ? "" : message;
        promptCard = card;
    }

    @Override
    public void updateButtons(PlayerView owner, String label1, String label2, boolean enable1, boolean enable2, boolean focus1) {
        okLabel = label1 == null ? "OK" : label1;
        cancelLabel = label2 == null ? "Cancel" : label2;
        okEnabled = enable1;
        cancelEnabled = enable2;
    }

    @Override
    public void flashIncorrectAction() {
        pendingErrors.add("That action was not allowed.");
    }

    @Override
    public void message(String message, String title) {
        if (message == null || message.isBlank()) return;
        // Forge tells everyone which cards the built-in AI cannot play well; that would reveal the AI's decklist.
        if (message.startsWith("AI can't play these cards well") || message.contains("=== Main Deck ===")) return;
        pendingErrors.add(message);
        seat.note(message);
    }

    @Override
    public void showErrorDialog(String message, String title) {
        message(message, title);
    }

    @Override
    public void setOriginalGameController(PlayerView player, IGameController gameController) {
        // Deliberately not registered with AbstractGuiGame: its "local player" check rejects prompts in multiplayer
        // games, and this class talks to its controller directly.
        if (gameController instanceof PlayerControllerHuman h) pch = h;
    }

    // ------------------------------------------------------------------------------------------------------------
    // The input loop

    @Override
    public void awaitInput(final CountDownLatch done) throws InterruptedException {
        while (done.getCount() > 0) {
            flushEdt();
            if (done.getCount() == 0) break;
            if (seat.session.isOver()) { done.await(200, TimeUnit.MILLISECONDS); continue; }
            Input inp = pch.getInputProxy().getInput();
            if (inp == null || inp instanceof InputLockUI || inp.getOwner() == null) { done.await(30, TimeUnit.MILLISECONDS); continue; }
            try {
                handleInput(inp);
                failures = 0;
            } catch (Exception e) {
                failures++;
                Log.error("Seat " + seat.index + ": error handling " + inp.getClass().getSimpleName() + " (" + failures + "x)", e);
                pendingErrors.add("Internal server error on this prompt: " + e);
                // never spin on a broken prompt: pass priority, or back out of anything else
                try {
                    if (inp instanceof InputPassPriority pp) pp.passPriority();
                    else if (failures >= 2) { if (cancelEnabled) inp.selectButtonCancel(); else inp.selectButtonOK(); }
                } catch (Exception ignored) { }
                done.await(200, TimeUnit.MILLISECONDS);
            }
            if (done.getCount() > 0 && pch.getInputProxy().getInput() == inp) {
                // the same prompt is still up (e.g. an illegal block): give asynchronous error messages a moment
                done.await(120, TimeUnit.MILLISECONDS);
            }
        }
    }

    private static void flushEdt() {
        try {
            GuiBase.getInterface().invokeInEdtAndWait(() -> { });
        } catch (Exception ignored) { }
    }

    private void handleInput(Input inp) {
        if (seat.concedeRequested) { doConcede(); return; }
        if (inp instanceof InputPassPriority p) { handlePriority(p); return; }
        if (inp instanceof InputAttack a) { handleAttack(a); return; }
        if (inp instanceof InputBlock b) { handleBlock(b); return; }
        if (inp instanceof InputPayMana && seat.autoPayMana && okEnabled) {
            Player me = me();
            List<Card> untapped = new ArrayList<>();
            try { for (Card c : me.getCardsIn(ZoneType.Battlefield)) if (!c.isTapped()) untapped.add(c); } catch (Exception ignored) { }
            inp.selectButtonOK();
            flushEdt();
            List<String> tapped = new ArrayList<>();
            for (Card c : untapped) if (c.isTapped()) tapped.add(c.getName() + " (" + Ids.card(c.getView()) + ")");
            String what = Decision.withCardIds(stripLines(promptText));
            String text = tapped.isEmpty() ? "Paid mana automatically for: " + what
                    : "auto-tapped " + String.join(", ", tapped) + " to pay mana";
            if (seat.kind == Seat.Kind.HUMAN) seat.session.auto(seat, text); else seat.session.autoQuiet(seat, text);
            return;
        }
        handleGeneric(inp);
    }

    private void doConcede() {
        seat.session.event(seat.name + " conceded.");
        pch.concede();
    }

    private String takeErrors() {
        synchronized (pendingErrors) {
            if (pendingErrors.isEmpty()) return null;
            String s = String.join(" ", new LinkedHashSet<>(pendingErrors));
            pendingErrors.clear();
            return s;
        }
    }

    private JsonObject ask(Decision d) {
        String err = takeErrors();
        if (err != null) d.payload.put("error", err);
        JsonObject a = seat.ask(d);
        if (Json.bool(a, "concede", false)) {
            seat.concedeRequested = true;
        }
        return a;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Priority

    /** The last action this seat chose at priority, to notice when it silently did nothing (cancelled, or a cost
     *  or target that could not be paid or chosen): Forge then just asks for priority again. */
    private String lastTryOption, lastTryText;
    private int lastTryLog = -1, lastTryTurn = -1;
    private PhaseType lastTryPhase;

    /** Game log entries that show something happened (mana taps alone don't count). */
    private static int eventCount(Game game) {
        int n = 0;
        for (forge.game.GameLogEntry e : game.getGameLog().getAllEntries()) if (e.type() != forge.game.GameLogEntryType.MANA) n++;
        return n;
    }

    private void handlePriority(InputPassPriority inp) {
        Game game = game();
        Player me = me();
        PhaseHandler ph = game.getPhaseHandler();
        String failedOption = null;
        if (lastTryOption != null) {
            if (ph.getTurn() == lastTryTurn && ph.getPhase() == lastTryPhase && eventCount(game) == lastTryLog) {
                failedOption = lastTryOption;
                pendingErrors.add("“" + lastTryText + "” didn't happen: it was cancelled, or its cost or targets couldn't be paid or chosen right now.");
            }
            lastTryOption = null;
        }
        boolean myTurn = ph.isPlayerTurn(me);
        PhaseType phase = ph.getPhase();
        boolean stackEmpty = game.getStack().isEmpty();
        boolean oppOnStack = false;
        if (!stackEmpty) {
            SpellAbilityStackInstance top = game.getStack().peek();
            oppOnStack = top != null && top.getActivatingPlayer() != null && !top.getActivatingPlayer().equals(me);
        }
        if (seat.passUntilMyTurn && myTurn && ph.getTurn() > seat.passUntilTurnStarted) seat.passUntilMyTurn = false;
        boolean oppTrigger = false;
        if (oppOnStack) {
            SpellAbilityStackInstance top = game.getStack().peek();
            oppTrigger = top != null && top.isTrigger();
        }
        boolean wanted;
        String why;
        if (seat.passUntilMyTurn) { wanted = false; why = "pass_until my_turn"; }
        else if (oppOnStack && oppTrigger && !seat.respondToOpponentTriggers) { wanted = false; why = "opponent's triggered ability on stack (respond_to_opponent_triggers is off)"; }
        else if (oppOnStack) { wanted = true; why = "opponent's object on stack"; }
        else if (!stackEmpty) { wanted = seat.respondToOwnStack; why = "your own object on stack"; }
        else { wanted = (myTurn ? seat.ownStops : seat.oppStops).contains(phase); why = "no stop at " + StateView.phaseName(phase); }
        if (wanted && seat.passUntilTurn == ph.getTurn() && !oppOnStack) { wanted = false; why = "pass_until end_of_turn"; }

        if (!wanted) {
            seat.session.autoPass(seat, why);
            inp.passPriority();
            return;
        }
        List<Map<String, Object>> notOffered = new ArrayList<>();
        List<SpellAbility> playable = playableAbilities(me, notOffered);
        if (playable.isEmpty() && seat.session.autoPassWhenNoActions) {
            if (!notOffered.isEmpty()) seat.session.recordFile.event("auto_pass", Json.obj("seat", seat.index, "why", "no playable actions", "not_offered", notOffered));
            seat.session.autoPass(seat, "no playable actions");
            inp.passPriority();
            return;
        }

        StringBuilder prompt = new StringBuilder();
        prompt.append("You have priority. Turn ").append(ph.getTurn()).append(" (").append(myTurn ? "your turn" : ph.getPlayerTurn().getName() + "'s turn")
                .append("), ").append(StateView.phaseName(phase)).append(". ");
        prompt.append(stackEmpty ? "The stack is empty." : "The stack has " + game.getStack().size() + " item(s); the top one will resolve if everyone passes.");
        Decision d = new Decision("priority", prompt.toString());
        d.debug.put("not_offered", notOffered);
        d.addOption("pass", stackEmpty ? "Pass priority (move to the next step)" : "Pass priority (let the top of the stack resolve)", null, null);
        Map<String, Integer> baseCount = new HashMap<>();
        for (SpellAbility sa : playable) baseCount.merge(actionBase(sa), 1, Integer::sum);
        for (SpellAbility sa : playable) {
            String base = actionBase(sa);
            String oid = baseCount.get(base) > 1 ? base + "-" + sa.getId() : base;
            Decision.Option o = d.addOption(oid, describeAbility(sa), sa, Ids.card(sa.getHostCard().getView()));
            if (oid.equals(failedOption)) o.extra.put("disabled", true);
            if (sa.isSpell()) {
                try {
                    String eff = sa.toString().replace("(X=0)", "").replace("\n", " ").trim();
                    if (!eff.isEmpty() && !eff.equalsIgnoreCase(sa.getHostCard().getName())) o.extra.put("effect", truncate(Decision.withCardIds(eff), 300));
                } catch (Exception ignored) { }
            }
            o.extra.put("kind", sa.isLandAbility() ? "play_land" : sa.isSpell() ? "cast_spell" : "activate_ability");
            o.extra.put("from_zone", StateView.zoneName(sa.getHostCard().getZone() == null ? null : sa.getHostCard().getZone().getZoneType()));
        }
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"choice\": \"<option id>\"} — when passing you may add \"pass_until\": \"end_of_turn\" or \"my_turn\".");
        try {
            d.payload.put("untapped_mana_sources", untappedManaSources(me));
            if (me.getManaPool().totalMana() > 0) d.payload.put("mana_in_pool", me.getManaPool().totalMana());
        } catch (Exception ignored) { }
        d.validator = a -> {
            String c = Json.str(a, "choice");
            if (c == null) {
                List<String> cs = Json.strList(a, "choices");
                if (cs != null && cs.size() == 1) c = cs.get(0);
            }
            if (c == null) return "Answer with \"choice\": \"pass\" or one of the option ids (" + d.optionIds() + ").";
            if (d.resolve(c) == null) return "Unknown option '" + c + "'. Valid: " + d.optionIds();
            String pu = Json.str(a, "pass_until");
            if (pu != null && !pu.equals("end_of_turn") && !pu.equals("my_turn") && !pu.equals("none")) return "pass_until may only be \"end_of_turn\" or \"my_turn\".";
            return null;
        };
        JsonObject def = new JsonObject();
        def.addProperty("choice", "pass");
        d.defaultAnswer = def;

        JsonObject a = ask(d);
        if (seat.concedeRequested) { doConcede(); return; }
        String c = Json.str(a, "choice");
        if (c == null) { List<String> cs = Json.strList(a, "choices"); c = cs == null || cs.isEmpty() ? "pass" : cs.get(0); }
        Decision.Option o = d.resolve(c);
        if (o == null || o.value == null) {
            if ("end_of_turn".equals(Json.str(a, "pass_until"))) seat.passUntilTurn = ph.getTurn();
            if ("my_turn".equals(Json.str(a, "pass_until"))) { seat.passUntilMyTurn = true; seat.passUntilTurnStarted = ph.getTurn(); }
            d.answerSummary = "pass" + ("end_of_turn".equals(Json.str(a, "pass_until")) ? " (until end of turn)" : "");
            inp.passPriority();
        } else {
            d.answerSummary = o.text;
            lastTryOption = o.id; lastTryText = o.text.replaceAll("\\s*\\(c\\d+\\)", "");
            lastTryTurn = ph.getTurn(); lastTryPhase = ph.getPhase(); lastTryLog = eventCount(game);
            inp.selectAbility((SpellAbility) o.value);
        }
    }

    /** Untapped permanents with a usable mana ability. */
    private static int untappedManaSources(Player me) {
        int n = 0;
        for (Card c : me.getCardsIn(ZoneType.Battlefield)) {
            if (c.isTapped()) continue;
            try { if (!InputPayMana.getAllManaAbilities(c, me).isEmpty()) n++; } catch (Exception ignored) { }
        }
        return n;
    }

    /** Stable option id for a playable action: play-c40, cast-c55, activate-c100. */
    private static String actionBase(SpellAbility sa) {
        String card = Ids.card(sa.getHostCard().getView());
        return (sa.isLandAbility() ? "play-" : sa.isSpell() ? "cast-" : "activate-") + card;
    }

    /** Every non-mana spell, land play and ability this player could start right now and can probably afford. */
    private List<SpellAbility> playableAbilities(Player me, List<Map<String, Object>> notOffered) {
        Game game = me.getGame();
        List<SpellAbility> candidates = new ArrayList<>();
        Set<Integer> seen = new HashSet<>();
        List<Card> cards = new ArrayList<>();
        for (Player p : game.getPlayers()) {
            for (ZoneType z : new ZoneType[]{ZoneType.Hand, ZoneType.Battlefield, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command, ZoneType.Flashback}) {
                for (Card c : p.getCardsIn(z)) if (seen.add(c.getId())) cards.add(c);
            }
            var lib = p.getCardsIn(ZoneType.Library);
            if (!lib.isEmpty() && seen.add(lib.get(0).getId())) cards.add(lib.get(0));
        }
        for (Card c : cards) {
            try {
                for (SpellAbility sa : c.getAllPossibleAbilities(me, true)) {
                    if (!sa.isManaAbility()) candidates.add(sa);
                }
            } catch (Exception e) {
                Log.error("playable scan failed for " + c, e);
            }
        }
        // cards in hand that Forge itself won't let this player start now (timing, restrictions...)
        Set<Integer> withCandidates = new HashSet<>();
        for (SpellAbility sa : candidates) withCandidates.add(sa.getHostCard().getId());
        for (Card c : me.getCardsIn(ZoneType.Hand)) {
            if (!withCandidates.contains(c.getId()))
                notOffered.add(Json.obj("card", Ids.card(c.getView()), "name", c.getName(), "why", "Forge says it can't be played now"));
        }
        List<SpellAbility> out = new ArrayList<>();
        me.runWithController(() -> {
            for (SpellAbility sa : candidates) {
                try {
                    String why = null;
                    if (sa.getPayCosts() != null && sa.getPayCosts().hasManaCost() && !ComputerUtilMana.canPayManaCost(sa, me, 0, false))
                        why = "mana cost can't be paid";
                    // non-mana costs too (tap another creature, sacrifice, discard...): an action whose cost can't be
                    // paid would only be cancelled again
                    else if (sa.getPayCosts() != null && !sa.isLandAbility() && !forge.game.cost.CostPayment.canPayAdditionalCosts(sa.getPayCosts(), sa, false, me))
                        why = "other costs can't be paid";
                    else if (!sa.isLandAbility() && !ComputerUtilAbility.isFullyTargetable(sa))
                        why = "no legal targets";
                    if (why == null) out.add(sa);
                    else notOffered.add(Json.obj("card", Ids.card(sa.getHostCard().getView()), "name", sa.getHostCard().getName(),
                            "ability", truncate(describeAbility(sa), 200), "why", why));
                } catch (Exception e) {
                    out.add(sa); // when in doubt, offer it
                }
            }
        }, new PlayerControllerAi(game, me, me.getOriginalLobbyPlayer()));
        return out;
    }

    private static String describeAbility(SpellAbility sa) {
        Card host = sa.getHostCard();
        String name = host.getName() + " (" + Ids.card(host.getView()) + ")";
        String cost = "";
        try {
            if (sa.getPayCosts() != null) cost = sa.getPayCosts().toSimpleString();
        } catch (Exception ignored) { }
        String desc;
        try { desc = sa.toString(); } catch (Exception e) { desc = sa.getDescription(); }
        desc = desc == null ? "" : desc.replace("\n", " ").trim();
        if (sa.isLandAbility()) return "Play land " + name;
        if (sa.isSpell()) {
            String s = "Cast " + name + (cost.isEmpty() ? "" : " for " + cost);
            if (cost.contains("X")) s += " (you choose X after picking this)";
            if (!sa.getHostCard().isInZone(ZoneType.Hand)) {
                // alternative ways to cast (flashback, foretell, from command zone...) say how in their description
                String how = sa.getDescription() == null ? "" : sa.getDescription().replace("\n", " ").trim();
                if (!how.isEmpty() && how.length() < 120 && !how.equalsIgnoreCase(host.getName())) s += " [" + how + "]";
            }
            return s;
        }
        return "Activate " + name + ": " + truncate(desc, 240);
    }

    // ------------------------------------------------------------------------------------------------------------
    // Combat

    private void handleAttack(InputAttack inp) {
        Game game = game();
        Player me = me();
        Combat combat = game.getCombat();
        List<CardView> candidates = new ArrayList<>();
        for (Card c : me.getCreaturesInPlay()) if (CombatUtil.canAttack(c)) candidates.add(c.getView());
        if (candidates.isEmpty()) {
            seat.session.auto(seat, "No creature could attack; declared no attackers.");
            inp.selectButtonOK();
            return;
        }
        List<GameEntity> defenders = new ArrayList<>();
        for (GameEntity ge : combat.getDefenders()) defenders.add(ge);

        Decision d = new Decision("declare_attackers", "Declare attackers (" + me.getName() + "'s turn, declare attackers step). "
                + "List each attacking creature with the player, planeswalker or battle it attacks; an empty list means no attack.");
        List<Object> atk = new ArrayList<>();
        Map<String, Card> atkMap = new HashMap<>();
        for (CardView cv : candidates) {
            Card c = pch.getCard(cv);
            if (c == null) continue;
            atkMap.put(Ids.card(cv), c);
            List<String> can = new ArrayList<>();
            for (GameEntity ge : defenders) if (CombatUtil.canAttack(c, ge)) can.add(entityId(ge));
            Map<String, Object> m = StateView.cardBrief(cv);
            m.put("can_attack", can);
            atk.add(m);
        }
        List<Object> defs = new ArrayList<>();
        Map<String, GameEntity> defMap = new HashMap<>();
        for (GameEntity ge : defenders) {
            defMap.put(entityId(ge), ge);
            defs.add(Json.obj("id", entityId(ge), "text", entityText(ge)));
        }
        d.payload.put("attackers", atk);
        d.payload.put("defenders", defs);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"attacks\": [{\"attacker\": \"c12\", \"defender\": \"p1\"}]}  (use [] to not attack)");
        d.validator = a -> parseAttacks(a, atkMap, defMap, null);
        JsonObject def = new JsonObject();
        def.add("attacks", new com.google.gson.JsonArray());
        d.defaultAnswer = def;

        JsonObject a = ask(d);
        if (seat.concedeRequested) { doConcede(); return; }
        List<Object[]> pairs = new ArrayList<>();
        if (parseAttacks(a, atkMap, defMap, pairs) != null) { pairs.clear(); }
        // reset whatever was declared, then click defender + attacker for each pair, then OK
        for (Card c : new ArrayList<>(combat.getAttackers())) {
            if (c.getController().equals(me)) inp.selectCard(c, null, RIGHT_CLICK);
        }
        StringBuilder sum = new StringBuilder();
        for (Object[] p : pairs) {
            Card attacker = (Card) p[0];
            GameEntity target = (GameEntity) p[1];
            if (target instanceof Player pl) inp.selectPlayer(pl, null);
            else if (target instanceof Card tc) inp.selectCard(tc, null, null);
            inp.selectCard(attacker, null, null);
            if (sum.length() > 0) sum.append(", ");
            sum.append(attacker.getName()).append(" → ").append(entityText(target));
        }
        d.answerSummary = pairs.isEmpty() ? "no attack" : sum.toString();
        inp.selectButtonOK();
    }

    private String parseAttacks(JsonObject a, Map<String, Card> atkMap, Map<String, GameEntity> defMap, List<Object[]> out) {
        if (!a.has("attacks") || !a.get("attacks").isJsonArray()) return "Answer must contain \"attacks\": [{\"attacker\": \"c..\", \"defender\": \"p..\"}] (empty list for no attack).";
        Set<String> used = new HashSet<>();
        for (JsonElement el : a.getAsJsonArray("attacks")) {
            if (!el.isJsonObject()) return "Each entry of \"attacks\" must be an object {\"attacker\", \"defender\"}.";
            JsonObject e = el.getAsJsonObject();
            String at = Ids.norm(Json.str(e, "attacker"));
            if (at != null && at.matches("\\d+")) at = "c" + at;
            String df = Ids.norm(Json.str(e, "defender"));
            Card c = atkMap.get(at);
            if (c == null) return "'" + Json.str(e, "attacker") + "' is not a creature that can attack. Possible attackers: " + atkMap.keySet();
            if (!used.add(at)) return "Creature " + at + " is listed twice.";
            GameEntity ge = df == null && defMap.size() == 1 ? defMap.values().iterator().next() : defMap.get(df);
            if (ge == null) return "'" + Json.str(e, "defender") + "' is not a valid defender. Defenders: " + defMap.keySet();
            if (!CombatUtil.canAttack(c, ge)) return c.getName() + " (" + at + ") cannot attack " + entityText(ge) + ".";
            if (out != null) out.add(new Object[]{c, ge});
        }
        return null;
    }

    private void handleBlock(InputBlock inp) {
        Game game = game();
        Player me = me();
        Combat combat = game.getCombat();
        List<Card> attackers = new ArrayList<>(combat.getAttackers());
        List<CardView> blockerViews = new ArrayList<>();
        for (Card b : me.getCreaturesInPlay()) {
            if (!CombatUtil.canBlock(b)) continue;
            for (Card at : attackers) if (CombatUtil.canBlock(at, b, combat)) { blockerViews.add(b.getView()); break; }
        }
        if (blockerViews.isEmpty()) {
            seat.session.auto(seat, "None of your creatures could block; declared no blockers.");
            inp.selectButtonOK();
            return;
        }
        Decision d = new Decision("declare_blockers", "Declare blockers. Attackers are listed with what they attack; each of your untapped creatures shows which attackers it can block. "
                + "A creature may block one attacker (unless it says otherwise); several creatures may block the same attacker. An empty list means no blocks.");
        Map<String, Card> atkMap = new LinkedHashMap<>();
        List<Object> atk = new ArrayList<>();
        for (Card c : attackers) {
            atkMap.put(Ids.card(c.getView()), c);
            Map<String, Object> m = StateView.cardBrief(c.getView());
            GameEntity def = combat.getDefenderByAttacker(c);
            m.put("attacking", def == null ? null : entityId(def));
            atk.add(m);
        }
        Map<String, Card> blkMap = new LinkedHashMap<>();
        List<Object> blk = new ArrayList<>();
        for (CardView bv : blockerViews) {
            Card b = pch.getCard(bv);
            if (b == null) continue;
            blkMap.put(Ids.card(bv), b);
            List<String> can = new ArrayList<>();
            for (Card at : attackers) if (CombatUtil.canBlock(at, b, combat)) can.add(Ids.card(at.getView()));
            Map<String, Object> m = StateView.cardBrief(bv);
            m.put("can_block", can);
            blk.add(m);
        }
        d.payload.put("attackers", atk);
        d.payload.put("blockers", blk);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"blocks\": [{\"blocker\": \"c20\", \"attacker\": \"c12\"}]}  (use [] to not block)");
        d.validator = a -> parseBlocks(a, atkMap, blkMap, null);
        JsonObject def = new JsonObject();
        def.add("blocks", new com.google.gson.JsonArray());
        d.defaultAnswer = def;

        JsonObject a = ask(d);
        if (seat.concedeRequested) { doConcede(); return; }
        List<Card[]> pairs = new ArrayList<>();
        if (parseBlocks(a, atkMap, blkMap, pairs) != null) pairs.clear();
        for (Card b : blkMap.values()) {
            if (combat.isBlocking(b)) inp.selectCard(b, null, RIGHT_CLICK);
        }
        StringBuilder sum = new StringBuilder();
        for (Card[] p : pairs) {
            inp.selectCard(p[1], null, null); // make the attacker current
            inp.selectCard(p[0], null, null); // assign the blocker
            if (sum.length() > 0) sum.append(", ");
            sum.append(p[0].getName()).append(" blocks ").append(p[1].getName());
        }
        d.answerSummary = pairs.isEmpty() ? "no blocks" : sum.toString();
        inp.selectButtonOK();
    }

    private String parseBlocks(JsonObject a, Map<String, Card> atkMap, Map<String, Card> blkMap, List<Card[]> out) {
        if (!a.has("blocks") || !a.get("blocks").isJsonArray()) return "Answer must contain \"blocks\": [{\"blocker\": \"c..\", \"attacker\": \"c..\"}] (empty list for no blocks).";
        Set<String> pairsSeen = new HashSet<>();
        for (JsonElement el : a.getAsJsonArray("blocks")) {
            if (!el.isJsonObject()) return "Each entry of \"blocks\" must be an object {\"blocker\", \"attacker\"}.";
            JsonObject e = el.getAsJsonObject();
            String bl = Ids.norm(Json.str(e, "blocker"));
            String at = Ids.norm(Json.str(e, "attacker"));
            if (bl != null && bl.matches("\\d+")) bl = "c" + bl;
            if (at != null && at.matches("\\d+")) at = "c" + at;
            Card b = blkMap.get(bl);
            Card c = atkMap.get(at);
            if (b == null) return "'" + Json.str(e, "blocker") + "' is not one of your creatures that can block. Possible blockers: " + blkMap.keySet();
            if (c == null) return "'" + Json.str(e, "attacker") + "' is not an attacking creature. Attackers: " + atkMap.keySet();
            if (!pairsSeen.add(bl + ">" + at)) return "Block " + bl + " -> " + at + " is listed twice.";
            if (!CombatUtil.canBlock(c, b, game().getCombat())) return b.getName() + " (" + bl + ") cannot block " + c.getName() + " (" + at + ").";
            if (out != null) out.add(new Card[]{b, c});
        }
        return null;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Any other prompt: click the chosen cards/players/stack items, then a button

    private void handleGeneric(Input inp) {
        Selection sel = getSelection();
        String prompt = stripLines(promptText);
        Decision d = new Decision("choose", prompt.isEmpty() ? inp.getClass().getSimpleName() : prompt);
        if (promptCard != null) d.payload.put("source_card", StateView.cardBrief(promptCard));

        Map<String, Object> clickables = new LinkedHashMap<>();
        int min = sel.min(), max = sel.max();
        if (inp instanceof InputLondonMulligan) {
            int toReturn = readIntField(inp, "toReturn", 1);
            for (Card c : me().getCardsIn(ZoneType.Hand)) clickables.put(Ids.card(c.getView()), c.getView());
            min = max = toReturn;
            d.payload.put("prompt", "Mulligan (London rule): you keep this hand, but must first choose exactly " + toReturn + " card(s) from it to put on the bottom of your library. Your current hand is listed in the options (and in state).");
        } else {
            for (CardView cv : sel.cards()) clickables.put(Ids.card(cv), cv);
            for (TrackableObject t : sel.targets()) {
                if (t instanceof CardView cv) clickables.put(Ids.card(cv), cv);
                else if (t instanceof PlayerView pv) clickables.put(Ids.player(pv), pv);
                else if (t instanceof StackItemView sv) clickables.put(Ids.stack(sv), sv);
            }
            if (clickables.isEmpty() && inp instanceof InputPayMana) {
                for (ZoneType z : new ZoneType[]{ZoneType.Battlefield, ZoneType.Hand, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command}) {
                    for (Card c : me().getCardsIn(z)) {
                        try { if (!InputPayMana.getAllManaAbilities(c, me()).isEmpty()) clickables.put(Ids.card(c.getView()), c.getView()); } catch (Exception ignored) { }
                    }
                }
                min = 0;
                max = 1;
                d.payload.put("note_mana", "Pick one mana source to tap (you will be asked again until the cost is paid), or press a button.");
            }
            if (clickables.isEmpty()) {
                for (CardView cv : sel.actionable()) clickables.put(Ids.card(cv), cv);
                min = 0;
                max = -1;
            }
        }
        for (Map.Entry<String, Object> e : clickables.entrySet()) {
            d.addOption(e.getKey(), describe(e.getValue()), e.getValue(), e.getKey());
        }
        boolean hasEntities = !clickables.isEmpty();
        if (okEnabled) d.addOption("ok", buttonText(okLabel, true, hasEntities), "#ok", null);
        if (cancelEnabled) d.addOption("cancel", buttonText(cancelLabel, false, hasEntities), "#cancel", null);
        if (d.options.isEmpty()) {
            // nothing to click: Forge is busy, try again shortly
            return;
        }
        final int fmin = Math.max(0, min), fmax = max <= 0 ? -1 : max;
        d.payload.put("min", hasEntities ? fmin : 1);
        d.payload.put("max", hasEntities ? (fmax < 0 ? clickables.size() : fmax) : 1);
        if (hasEntities) {
            d.payload.put("note", "Pick the card/player options you want (between min and max of them); they are confirmed automatically. "
                    + "The button options (ok/cancel) are separate: choose exactly one button alone instead of cards if you want to press it.");
        }
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"choices\": [\"<option id>\", ...]}");
        d.validator = a -> {
            List<Decision.Option> picked = new ArrayList<>();
            String err = d.resolveAll(a, picked, 1, -1);
            if (err != null) return err;
            long buttons = picked.stream().filter(o -> o.value instanceof String s && s.startsWith("#")).count();
            if (buttons > 1) return "Choose at most one button (ok or cancel).";
            if (buttons == 1 && picked.size() > 1) return "Choose either a button or card/player options, not both.";
            if (buttons == 0) {
                if (picked.size() < fmin) return "Choose at least " + fmin + " option(s).";
                if (fmax >= 0 && picked.size() > fmax) return "Choose at most " + fmax + " option(s).";
            }
            return null;
        };
        JsonObject def = new JsonObject();
        com.google.gson.JsonArray defc = new com.google.gson.JsonArray();
        if (okEnabled && (!hasEntities || fmin == 0)) defc.add("ok");
        else if (cancelEnabled) defc.add("cancel");
        else {
            int k = 0;
            for (String id : clickables.keySet()) { if (k++ >= Math.max(1, fmin)) break; defc.add(id); }
        }
        def.add("choices", defc);
        d.defaultAnswer = def;

        JsonObject a = ask(d);
        if (seat.concedeRequested) { doConcede(); return; }
        List<Decision.Option> picked = new ArrayList<>();
        if (d.resolveAll(a, picked, 0, -1) != null) picked.clear();
        d.answerSummary = summarize(picked);
        boolean pressed = false;
        for (Decision.Option o : picked) {
            if ("#ok".equals(o.value)) { inp.selectButtonOK(); pressed = true; }
            else if ("#cancel".equals(o.value)) { inp.selectButtonCancel(); pressed = true; }
            else if (o.value instanceof CardView cv) { Card c = pch.getCard(cv); if (c != null) inp.selectCard(c, null, null); }
            else if (o.value instanceof PlayerView pv) { Player p = game().getPlayer(pv); if (p != null) inp.selectPlayer(p, null); }
            else if (o.value instanceof StackItemView sv) { pch.selectStackItem(sv); }
        }
        if (!pressed && hasEntities && !(inp instanceof InputPayMana)) {
            flushEdt();
            if (pch.getInputProxy().getInput() == inp && okEnabled) inp.selectButtonOK();
        }
    }

    private static String buttonText(String label, boolean ok, boolean hasEntities) {
        String l = label == null || label.isBlank() ? (ok ? "OK" : "Cancel") : label;
        if (ok && hasEntities && l.equalsIgnoreCase("OK")) return "Press OK (confirm / done)";
        if (!ok && l.equalsIgnoreCase("Cancel")) return "Press Cancel (back out)";
        if (l.equalsIgnoreCase("Auto")) return ok ? "Press 'Auto' (pay automatically)" : "Press 'Auto' (let the server choose for you)";
        return "Press '" + l + "'";
    }

    private static int readIntField(Object o, String name, int def) {
        Class<?> k = o.getClass();
        while (k != null) {
            try {
                Field f = k.getDeclaredField(name);
                f.setAccessible(true);
                return f.getInt(o);
            } catch (NoSuchFieldException e) {
                k = k.getSuperclass();
            } catch (Exception e) {
                return def;
            }
        }
        return def;
    }

    // ------------------------------------------------------------------------------------------------------------
    // Blocking dialogs

    private String describe(Object o) {
        if (o instanceof CardView cv) return StateView.cardLabel(cv, StateView.viewerOf(seat));
        if (o instanceof PlayerView pv) return pv.getName() + (pv.equals(me().getView()) ? " (you)" : "") + " (" + Ids.player(pv) + ")";
        if (o instanceof StackItemView sv) return "Stack item: " + sv.getText() + " (" + Ids.stack(sv) + ")";
        if (o instanceof SpellAbilityView sav) return sav.toString() + (sav.getHostCard() != null ? " [" + sav.getHostCard().getName() + "]" : "");
        if (o instanceof GameEntityView ge) return ge.toString();
        if (o instanceof PaperCard pc) return pc.getName();
        return String.valueOf(o);
    }

    private static String refOf(Object o) {
        if (o instanceof CardView cv) return Ids.card(cv);
        if (o instanceof PlayerView pv) return Ids.player(pv);
        if (o instanceof StackItemView sv) return Ids.stack(sv);
        if (o instanceof SpellAbilityView sav && sav.getHostCard() != null) return Ids.card(sav.getHostCard());
        return null;
    }

    private <T> Decision chooseDecision(String prompt, List<T> choices, int min, int max, FSerializableFunction<T, String> display) {
        Decision d = new Decision("choose", prompt);
        int i = 0;
        Set<String> refs = new HashSet<>();
        boolean uniqueRefs = true;
        for (T t : choices) {
            String r = refOf(t);
            if (r == null || !(t instanceof CardView || t instanceof PlayerView || t instanceof StackItemView) || !refs.add(r)) { uniqueRefs = false; break; }
        }
        for (T t : choices) {
            String text;
            try { text = display != null ? display.apply(t) : describe(t); } catch (Exception e) { text = String.valueOf(t); }
            if (t instanceof CardView || t instanceof PlayerView) text = describe(t);
            d.addOption(uniqueRefs ? refOf(t) : "o" + (++i), text, t, refOf(t));
        }
        int fmax = max < 0 ? choices.size() : Math.min(max, choices.size());
        int fmin = Math.max(0, Math.min(min, fmax));
        d.payload.put("min", fmin);
        d.payload.put("max", fmax);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"choices\": [\"<option id>\", ...]}" + (fmin == 0 ? "  (an empty list chooses nothing)" : ""));
        d.validator = a -> d.resolveAll(a, new ArrayList<>(), fmin, fmax);
        JsonObject def = new JsonObject();
        com.google.gson.JsonArray arr = new com.google.gson.JsonArray();
        for (int k = 0; k < fmin; k++) arr.add(d.options.get(k).id);
        def.add("choices", arr);
        d.defaultAnswer = def;
        return d;
    }

    @SuppressWarnings("unchecked")
    private <T> List<T> runChoose(Decision d) {
        JsonObject a = ask(d);
        List<Decision.Option> picked = new ArrayList<>();
        int min = (Integer) d.payload.get("min"), max = (Integer) d.payload.get("max");
        if (d.resolveAll(a, picked, min, max) != null) {
            picked.clear();
            d.resolveAll(d.defaultAnswer, picked, 0, -1);
        }
        d.answerSummary = summarize(picked);
        List<T> out = new ArrayList<>();
        for (Decision.Option o : picked) out.add((T) o.value);
        return out;
    }

    private static String summarize(List<Decision.Option> picked) {
        if (picked.isEmpty()) return "(nothing)";
        StringBuilder sb = new StringBuilder();
        for (Decision.Option o : picked) { if (sb.length() > 0) sb.append("; "); sb.append(o.text); }
        return sb.toString();
    }

    @Override
    public <T> List<T> getChoices(String message, int min, int max, List<T> choices, List<T> selected, FSerializableFunction<T, String> display) {
        if (choices == null || choices.isEmpty()) return new ArrayList<>();
        if (min == -1 && max == -1) { // "reveal": nothing to decide
            // decklist reveals (cards Forge removed or its AI can't play) would leak an opponent's deck
            for (T t : choices) if (t instanceof PaperCard) return new ArrayList<>();
            StringBuilder sb = new StringBuilder(message == null ? "Revealed" : stripLines(message)).append(": ");
            if (choices.size() > 15) { seat.note(sb.append(choices.size()).append(" cards").toString()); return new ArrayList<>(); }
            int k = 0;
            for (T t : choices) { if (k++ > 0) sb.append(", "); sb.append(describe(t)); }
            seat.note(sb.toString());
            return new ArrayList<>();
        }
        if (min >= choices.size() && (max < 0 || max >= choices.size())) return new ArrayList<>(choices);
        return runChoose(chooseDecision(stripLines(message), choices, min, max, display));
    }

    @Override
    public <T> List<T> many(String title, String topCaption, int min, int max, List<T> sourceChoices, List<T> destChoices, CardView c) {
        if (sourceChoices == null || sourceChoices.isEmpty()) return new ArrayList<>();
        String p = stripLines((title == null ? "" : title) + (topCaption == null || topCaption.equals(title) ? "" : " — " + topCaption));
        if (min >= sourceChoices.size() && (max < 0 || max >= sourceChoices.size()) && min >= 0) return new ArrayList<>(sourceChoices);
        return runChoose(chooseDecision(p, sourceChoices, min, max, null));
    }

    @Override
    public <T> OrderResult<T> order(String title, String top, int remainingObjectsMin, int remainingObjectsMax, List<T> sourceChoices, List<T> destChoices, CardView referenceCard, boolean sideboardingMode, boolean showRememberCheckbox) {
        List<T> src = sourceChoices == null ? new ArrayList<>() : new ArrayList<>(sourceChoices);
        if (src.size() <= 1 && remainingObjectsMin == 0 && remainingObjectsMax == 0) return new OrderResult<>(src, false);
        String p = stripLines((title == null ? "Order these" : title) + (top == null ? "" : " — " + top));
        if (remainingObjectsMin == 0 && remainingObjectsMax <= 0) {
            return new OrderResult<>(runOrder(p, src), false);
        }
        // choose a subset (and its order)
        int n = src.size();
        int min = remainingObjectsMax < 0 ? 0 : n - remainingObjectsMax;
        int max = n - remainingObjectsMin;
        return new OrderResult<>(runChoose(chooseDecision(p + " (choices are kept in the order you list them)", src, min, max, null)), false);
    }

    @SuppressWarnings("unchecked")
    private <T> List<T> runOrder(String prompt, List<T> items) {
        Decision d = new Decision("order", prompt);
        int i = 0;
        for (T t : items) d.addOption("o" + (++i), describe(t), t, refOf(t));
        d.payload.put("note", "List every option id exactly once. The first id you list takes the position the prompt names first (e.g. 'Resolve first' = resolves first, 'top' = top card).");
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"order\": [\"o2\", \"o1\", ...]}");
        d.validator = a -> {
            List<String> raw = Json.strList(a, "order");
            if (raw == null) raw = Json.strList(a, "choices");
            if (raw == null) return "Answer must contain \"order\": [all option ids in order].";
            List<Decision.Option> picked = new ArrayList<>();
            JsonObject tmp = new JsonObject();
            com.google.gson.JsonArray arr = new com.google.gson.JsonArray();
            raw.forEach(arr::add);
            tmp.add("choices", arr);
            String err = d.resolveAll(tmp, picked, d.options.size(), d.options.size());
            return err == null ? null : err + " (every option must appear exactly once)";
        };
        JsonObject def = new JsonObject();
        com.google.gson.JsonArray arr = new com.google.gson.JsonArray();
        for (Decision.Option o : d.options) arr.add(o.id);
        def.add("order", arr);
        d.defaultAnswer = def;
        JsonObject a = ask(d);
        List<String> raw = Json.strList(a, "order");
        if (raw == null) raw = Json.strList(a, "choices");
        List<T> out = new ArrayList<>();
        Set<Decision.Option> seen = new LinkedHashSet<>();
        if (raw != null) for (String r : raw) { Decision.Option o = d.resolve(r); if (o != null) seen.add(o); }
        if (seen.size() != d.options.size()) { seen.clear(); seen.addAll(d.options); }
        for (Decision.Option o : seen) out.add((T) o.value);
        d.answerSummary = summarize(new ArrayList<>(seen));
        return out;
    }

    @Override
    public <T> List<T> insertInList(String title, T newItem, List<T> oldItems) {
        List<Object> positions = new ArrayList<>();
        positions.add("At the very beginning (before " + (oldItems.isEmpty() ? "everything" : describe(oldItems.get(0))) + ")");
        for (T t : oldItems) positions.add("After " + describe(t));
        Decision d = chooseDecision(stripLines(title) + " — where to put " + describe(newItem) + "?", positions, 1, 1, null);
        List<Object> r = runChoose(d);
        int idx = r.isEmpty() ? 0 : positions.indexOf(r.get(0));
        List<T> out = new ArrayList<>(oldItems);
        out.add(Math.max(0, Math.min(idx, out.size())), newItem);
        return out;
    }

    @Override
    public boolean confirm(CardView c, String question, boolean defaultIsYes, List<String> options) {
        List<String> opts = options == null || options.isEmpty() ? InputConfirm.defaultOptions : options;
        Decision d = chooseDecision(stripLines(question), opts, 1, 1, null);
        if (c != null) d.payload.put("source_card", StateView.cardBrief(c));
        if (!defaultIsYes && d.options.size() > 1) {
            JsonObject def = new JsonObject();
            com.google.gson.JsonArray arr = new com.google.gson.JsonArray();
            arr.add(d.options.get(1).id);
            def.add("choices", arr);
            d.defaultAnswer = def;
        }
        List<String> r = runChoose(d);
        return !r.isEmpty() && r.get(0).equals(opts.get(0));
    }

    @Override
    public boolean showConfirmDialog(String message, String title, String yesButtonText, String noButtonText, boolean defaultYes) {
        return confirm(null, (title == null ? "" : title + ": ") + message, defaultYes, List.of(yesButtonText, noButtonText));
    }

    @Override
    public int showOptionDialog(String message, String title, FSkinProp icon, List<String> options, int defaultOption) {
        if (options == null || options.isEmpty()) return -1;
        Decision d = chooseDecision(stripLines((title == null ? "" : title + ": ") + message), options, 1, 1, null);
        List<String> r = runChoose(d);
        return r.isEmpty() ? defaultOption : options.indexOf(r.get(0));
    }

    @Override
    public String showInputDialog(String message, String title, FSkinProp icon, String initialInput, List<String> inputOptions, boolean isNumeric) {
        if (inputOptions != null && !inputOptions.isEmpty()) {
            List<String> r = runChoose(chooseDecision(stripLines((title == null ? "" : title + ": ") + message), inputOptions, 1, 1, null));
            return r.isEmpty() ? inputOptions.get(0) : r.get(0);
        }
        if (isNumeric) {
            Integer n = askNumber(stripLines((title == null ? "" : title + ": ") + message), 0, Integer.MAX_VALUE);
            return n == null ? null : String.valueOf(n);
        }
        Decision d = new Decision("text", stripLines((title == null ? "" : title + ": ") + message));
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"text\": \"...\"}");
        d.validator = a -> Json.str(a, "text") == null ? "Answer must contain \"text\"." : null;
        JsonObject def = new JsonObject();
        def.addProperty("text", initialInput == null ? "" : initialInput);
        d.defaultAnswer = def;
        String t = Json.str(ask(d), "text");
        d.answerSummary = t;
        return t;
    }

    private Integer askNumber(String prompt, int min, int max) {
        if (max <= min) return min;
        // Forge asks keyword costs (Multikicker, Replicate, ...) as "Choose Amount for Multikicker: {2}". That reads like
        // a mana amount, but it is how many times to pay the cost, so say so.
        java.util.regex.Matcher kw = prompt == null ? null
                : java.util.regex.Pattern.compile("^Choose Amount for ([^:]+): (.+)$").matcher(prompt.trim());
        String timesCost = null;
        if (kw != null && kw.matches()) {
            timesCost = kw.group(2).trim();
            prompt = "How many times do you want to pay " + kw.group(1).trim() + " " + timesCost + "? Each time adds "
                    + timesCost + " to the cost; 0 means don't pay it at all (you pay only the spell's normal cost).";
        }
        Decision d = new Decision("number", prompt);
        if (timesCost != null) {
            d.payload.put("times_cost", timesCost);
            try {
                d.payload.put("untapped_mana_sources", untappedManaSources(me()));
                if (me().getManaPool().totalMana() > 0) d.payload.put("mana_in_pool", me().getManaPool().totalMana());
            } catch (Exception ignored) { }
            d.payload.put("note", "This is a count of times, not an amount of mana: answering 2 adds " + timesCost + " twice.");
        } else if (prompt != null && prompt.contains("X")) {
            try {
                d.payload.put("untapped_mana_sources", untappedManaSources(me()));
                if (me().getManaPool().totalMana() > 0) d.payload.put("mana_in_pool", me().getManaPool().totalMana());
                d.payload.put("note", "untapped_mana_sources counts your untapped permanents that can make mana (most make 1); remember the rest of the spell's cost when choosing X.");
            } catch (Exception ignored) { }
        }
        d.payload.put("min", min);
        d.payload.put("max", max == Integer.MAX_VALUE ? null : max);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"number\": <integer>}");
        d.validator = a -> {
            Integer n = Json.integer(a, "number");
            if (n == null) n = Json.integer(a, "choice");
            if (n == null) return "Answer must contain \"number\": <integer between " + min + " and " + (max == Integer.MAX_VALUE ? "∞" : max) + ">.";
            if (n < min || n > max) return "Number must be between " + min + " and " + (max == Integer.MAX_VALUE ? "∞" : max) + ".";
            return null;
        };
        JsonObject def = new JsonObject();
        def.addProperty("number", min);
        d.defaultAnswer = def;
        JsonObject a = ask(d);
        Integer n = Json.integer(a, "number");
        if (n == null) n = Json.integer(a, "choice");
        if (n == null || n < min || n > max) n = min;
        d.answerSummary = String.valueOf(n);
        return n;
    }

    @Override
    public Integer getInteger(String message, int min, int max, boolean sortDesc) {
        return askNumber(stripLines(message), min, max);
    }

    @Override
    public Integer getInteger(String message, int min, int max, int cutoff) {
        return askNumber(stripLines(message), min, max);
    }

    @Override
    public SpellAbilityView getAbilityToPlay(CardView hostCard, List<SpellAbilityView> abilities, ITriggerEvent triggerEvent) {
        if (abilities == null || abilities.isEmpty()) return null;
        if (abilities.size() == 1) return abilities.get(0);
        List<SpellAbilityView> r = runChoose(chooseDecision("Choose which ability of " + (hostCard == null ? "the card" : hostCard.getName()) + " to use", abilities, 1, 1, null));
        return r.isEmpty() ? abilities.get(0) : r.get(0);
    }

    @Override
    public GameEntityView chooseSingleEntityForEffect(String title, List<? extends GameEntityView> optionList, DelayedReveal delayedReveal, boolean isOptional) {
        if (optionList == null || optionList.isEmpty()) return null;
        if (delayedReveal != null) noteReveal(delayedReveal);
        if (optionList.size() == 1 && !isOptional) return optionList.get(0);
        List<GameEntityView> r = runChoose(chooseDecision(stripLines(title), new ArrayList<>(optionList), isOptional ? 0 : 1, 1, null));
        return r.isEmpty() ? null : r.get(0);
    }

    @Override
    public List<GameEntityView> chooseEntitiesForEffect(String title, List<? extends GameEntityView> optionList, int min, int max, DelayedReveal delayedReveal) {
        if (optionList == null || optionList.isEmpty()) return new ArrayList<>();
        if (delayedReveal != null) noteReveal(delayedReveal);
        return runChoose(chooseDecision(stripLines(title), new ArrayList<>(optionList), min, max, null));
    }

    private void noteReveal(DelayedReveal r) {
        try {
            StringBuilder sb = new StringBuilder("Revealed to you");
            if (r.getMessagePrefix() != null) sb.append(" (").append(stripLines(r.getMessagePrefix())).append(")");
            sb.append(": ");
            int k = 0;
            int total = r.getCards().size();
            if (total > 15) { seat.note(sb.append(total).append(" cards (e.g. a library search; the eligible ones are the options of the next decision)").toString()); return; }
            for (CardView c : r.getCards()) { if (k++ > 0) sb.append(", "); sb.append(c.getName()).append(" (").append(Ids.card(c)).append(")"); }
            seat.note(sb.toString());
        } catch (Exception ignored) { }
    }

    @Override
    public List<CardView> manipulateCardList(String title, Iterable<CardView> cards, Iterable<CardView> manipulable, boolean toTop, boolean toBottom, boolean toAnywhere) {
        // Only the manipulable cards (e.g. the ones being scried) may move: to the top or the bottom of the list.
        List<CardView> all = new ArrayList<>();
        cards.forEach(all::add);
        List<CardView> movable = new ArrayList<>();
        manipulable.forEach(movable::add);
        if (movable.isEmpty()) return all;
        List<CardView> bottom = new ArrayList<>();
        if (toBottom && toTop) {
            bottom = runChoose(chooseDecision(stripLines(title) + " — choose the cards to put on the BOTTOM (the rest stay on top)", movable, 0, movable.size(), null));
        } else if (toBottom) {
            bottom = new ArrayList<>(movable);
        }
        List<CardView> top = new ArrayList<>(movable);
        top.removeAll(bottom);
        if (top.size() > 1) top = runOrder("Order the cards you keep on TOP of your library (first = top card)", top);
        if (bottom.size() > 1) bottom = runOrder("Order the cards going to the BOTTOM of your library (first = highest of them)", bottom);
        List<CardView> out = new ArrayList<>(top);
        for (CardView c : all) if (!movable.contains(c)) out.add(c);
        out.addAll(bottom);
        return out;
    }

    @Override
    public Map<CardView, Integer> assignCombatDamage(CardView attacker, List<CardView> blockers, int damage, GameEntityView defender, boolean overrideOrder, boolean maySkip) {
        Map<String, Object> targets = new LinkedHashMap<>();
        for (CardView b : blockers) targets.put(Ids.card(b), b);
        if (defender != null) targets.put("defender", defender);
        Decision d = new Decision("assign_amounts", "Assign " + damage + " combat damage from " + attacker.getName() + " (" + Ids.card(attacker) + ")"
                + (defender != null ? ". It has trample (or similar): damage beyond lethal to all blockers may go to " + entityText(defender) + " (id \"defender\")." : ""));
        List<Object> ts = new ArrayList<>();
        for (CardView b : blockers) {
            Map<String, Object> m = StateView.cardBrief(b);
            m.put("lethal_damage", b.getLethalDamage());
            ts.add(m);
        }
        if (defender != null) ts.add(Json.obj("id", "defender", "text", entityText(defender)));
        d.payload.put("targets", ts);
        d.payload.put("total", damage);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"amounts\": {\"<target id>\": n, ...}}  (must add up to " + damage + "), or {\"auto\": true}");
        d.validator = a -> {
            if (Json.bool(a, "auto", false)) return null;
            if (!a.has("amounts") || !a.get("amounts").isJsonObject()) return "Answer must contain \"amounts\": {\"<target id>\": n} or \"auto\": true.";
            int sum = 0;
            for (Map.Entry<String, JsonElement> e : a.getAsJsonObject("amounts").entrySet()) {
                if (!targets.containsKey(Ids.norm(e.getKey()))) return "Unknown target '" + e.getKey() + "'. Targets: " + targets.keySet();
                int n;
                try { n = e.getValue().getAsInt(); } catch (Exception ex) { return "Amount for " + e.getKey() + " must be an integer."; }
                if (n < 0) return "Amounts cannot be negative.";
                sum += n;
            }
            if (sum != damage) return "Amounts add up to " + sum + " but must add up to exactly " + damage + ".";
            return null;
        };
        JsonObject def = new JsonObject();
        def.addProperty("auto", true);
        d.defaultAnswer = def;
        JsonObject a = ask(d);
        Map<CardView, Integer> out = new HashMap<>();
        if (Json.bool(a, "auto", false) || !a.has("amounts")) {
            int left = damage;
            boolean deathtouch = attacker.getCurrentState().hasDeathtouch();
            for (int i = 0; i < blockers.size(); i++) {
                CardView b = blockers.get(i);
                int lethal = deathtouch ? Math.min(1, Math.max(0, b.getLethalDamage())) : Math.max(0, b.getLethalDamage());
                boolean last = i == blockers.size() - 1 && defender == null;
                int give = last ? left : Math.min(left, lethal);
                out.put(b, give);
                left -= give;
            }
            if (left > 0) {
                if (defender != null) out.put(null, left);
                else if (!blockers.isEmpty()) out.merge(blockers.get(0), left, Integer::sum);
            }
            d.answerSummary = "auto";
        } else {
            StringBuilder sb = new StringBuilder();
            for (Map.Entry<String, JsonElement> e : a.getAsJsonObject("amounts").entrySet()) {
                Object t = targets.get(Ids.norm(e.getKey()));
                int n = e.getValue().getAsInt();
                if (t instanceof CardView cv) out.merge(cv, n, Integer::sum);
                else out.merge(null, n, Integer::sum);
                sb.append(e.getKey()).append("=").append(n).append(" ");
            }
            d.answerSummary = sb.toString().trim();
        }
        return out;
    }

    @Override
    public Map<Object, Integer> assignGenericAmount(CardView effectSource, Map<Object, Integer> target, int amount, boolean atLeastOne, String amountLabel) {
        Map<String, Object> ids = new LinkedHashMap<>();
        List<Object> ts = new ArrayList<>();
        int i = 0;
        for (Object o : target.keySet()) {
            String id;
            String text;
            if (o instanceof CardView cv) { id = Ids.card(cv); text = describe(cv); }
            else if (o instanceof PlayerView pv) { id = Ids.player(pv); text = describe(pv); }
            else if (o instanceof Byte b) { id = "color" + (++i); text = forge.card.MagicColor.toLongString(b); }
            else { id = "o" + (++i); text = String.valueOf(o); }
            ids.put(id, o);
            ts.add(Json.obj("id", id, "text", text));
        }
        String label = amountLabel == null ? "amount" : amountLabel;
        Decision d = new Decision("assign_amounts", "Divide " + amount + " " + label + (effectSource != null ? " from " + effectSource.getName() : "") + " among these" + (atLeastOne ? " (each gets at least 1)" : ""));
        d.payload.put("targets", ts);
        d.payload.put("total", amount);
        d.payload.put("answer_format", "{\"decision_id\": \"" + d.id + "\", \"amounts\": {\"<target id>\": n, ...}}  (must add up to " + amount + "), or {\"auto\": true}");
        d.validator = a -> {
            if (Json.bool(a, "auto", false)) return null;
            if (!a.has("amounts") || !a.get("amounts").isJsonObject()) return "Answer must contain \"amounts\": {\"<target id>\": n} or \"auto\": true.";
            int sum = 0;
            Set<String> given = new HashSet<>();
            for (Map.Entry<String, JsonElement> e : a.getAsJsonObject("amounts").entrySet()) {
                String k = Ids.norm(e.getKey());
                if (!ids.containsKey(k)) return "Unknown target '" + e.getKey() + "'. Targets: " + ids.keySet();
                int n;
                try { n = e.getValue().getAsInt(); } catch (Exception ex) { return "Amount for " + e.getKey() + " must be an integer."; }
                if (n < 0 || (atLeastOne && n < 1)) return "Each amount must be at least " + (atLeastOne ? 1 : 0) + ".";
                if (n > 0) given.add(k);
                sum += n;
            }
            if (atLeastOne && given.size() < ids.size()) return "Every target must get at least 1.";
            if (sum != amount) return "Amounts add up to " + sum + " but must add up to exactly " + amount + ".";
            return null;
        };
        JsonObject def = new JsonObject();
        def.addProperty("auto", true);
        d.defaultAnswer = def;
        JsonObject a = ask(d);
        Map<Object, Integer> out = new LinkedHashMap<>();
        if (Json.bool(a, "auto", false) || !a.has("amounts")) {
            List<Object> keys = new ArrayList<>(target.keySet());
            int left = amount;
            for (Object k : keys) { int give = atLeastOne ? 1 : 0; out.put(k, give); left -= give; }
            if (!keys.isEmpty()) out.merge(keys.get(0), Math.max(0, left), Integer::sum);
            d.answerSummary = "auto";
        } else {
            for (Map.Entry<String, JsonElement> e : a.getAsJsonObject("amounts").entrySet()) {
                out.merge(ids.get(Ids.norm(e.getKey())), e.getValue().getAsInt(), Integer::sum);
            }
            d.answerSummary = a.get("amounts").toString();
        }
        return out;
    }

    @Override
    public List<PaperCard> sideboard(CardPool sideboard, CardPool main, String message) {
        return null; // keep the deck as it is
    }

    // ------------------------------------------------------------------------------------------------------------
    // Helpers and no-op UI hooks

    private String entityId(GameEntity ge) {
        if (ge instanceof Player p) return Ids.player(p.getView());
        if (ge instanceof Card c) return Ids.card(c.getView());
        return ge == null ? null : String.valueOf(ge.getId());
    }

    private String entityText(GameEntity ge) {
        if (ge instanceof Player p) return p.getName() + (p.equals(me()) ? " (you)" : "") + " (" + Ids.player(p.getView()) + ")";
        if (ge instanceof Card c) return c.getName() + " (" + Ids.card(c.getView()) + ", controlled by " + c.getController().getName() + ")";
        return String.valueOf(ge);
    }

    private String entityText(GameEntityView ge) {
        if (ge instanceof PlayerView p) return describe(p);
        if (ge instanceof CardView c) return c.getName() + " (" + Ids.card(c) + ")";
        return String.valueOf(ge);
    }

    static String stripLines(String s) {
        if (s == null) return "";
        return s.replace("\r", "").replaceAll("\n+", " | ").replaceAll("\\s+", " ").trim();
    }

    static String truncate(String s, int n) {
        return s.length() <= n ? s : s.substring(0, n - 1) + "…";
    }

    @Override protected void updateCurrentPlayer(PlayerView player) { }
    @Override public void openView(TrackableCollection<PlayerView> myPlayers) { }
    @Override public void showCombat() { }
    @Override public void finishGame() { }
    @Override public void setPanelSelection(CardView hostCard) { }
    @Override public <T> void reveal(String message, List<T> items) { getChoices(message, -1, -1, items); }
    @Override public void setCard(CardView card) { }
    @Override public void setPlayerAvatar(LobbyPlayer player, IHasIcon ihi) { }
    @Override public boolean isUiSetToSkipPhase(PlayerView playerTurn, PhaseType phase) { return false; }
    @Override public void alertUser() { }
    @Override public void updateAutoPassPrompt() { }
    @Override public void awaitNextInput() { }
    @Override public void setGameSpeed(forge.gui.control.PlaybackSpeed gameSpeed) { }
}

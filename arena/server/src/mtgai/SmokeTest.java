package mtgai;

import forge.ai.LobbyPlayerAi;
import forge.game.*;
import forge.game.player.RegisteredPlayer;
import forge.gui.GuiBase;
import forge.model.FModel;

import java.util.*;

/** AI vs AI game from two Archidekt URLs, to check engine init and deck import. */
public class SmokeTest {
    public static void main(String[] args) throws Exception {
        GuiBase.setInterface(new HeadlessGui());
        FModel.initialize(null, null);
        List<RegisteredPlayer> pp = new ArrayList<>();
        boolean commander = true;
        List<DeckImporter.Result> decks = new ArrayList<>();
        for (String u : args) {
            DeckImporter.Result r = DeckImporter.fromUrl(u);
            System.out.println(r.summary());
            decks.add(r);
            commander &= r.hasCommander;
        }
        GameType type = commander ? GameType.Commander : GameType.Constructed;
        GameRules rules = new GameRules(type);
        rules.setAppliedVariants(EnumSet.of(type));
        int i = 0;
        for (DeckImporter.Result r : decks) {
            RegisteredPlayer rp = commander ? RegisteredPlayer.forCommander(r.deck) : new RegisteredPlayer(r.deck);
            rp.setPlayer(new LobbyPlayerAi("AI" + (++i), null));
            pp.add(rp);
        }
        Match mc = new Match(rules, pp, "Smoke");
        Game g = mc.createGame();
        g.setNoGUIUser();
        long t = System.currentTimeMillis();
        mc.startGame(g);
        List<GameLogEntry> log = g.getGameLog().getLogEntries(null);
        Collections.reverse(log);
        for (int k = 0; k < Math.min(60, log.size()); k++) System.out.println(log.get(k));
        System.out.println("... " + log.size() + " log entries; turn " + g.getPhaseHandler().getTurn() + "; took " + (System.currentTimeMillis() - t) + "ms");
        System.out.println("Winner: " + (g.getOutcome().isDraw() ? "draw" : g.getOutcome().getWinningLobbyPlayer().getName()));
        System.exit(0);
    }
}

package mtgai;

import forge.GuiDesktop;
import forge.gamemodes.match.HostedMatch;
import forge.gui.interfaces.IGuiGame;

/**
 * The desktop GUI base, run headless. Forge's own "sim" mode does the same thing; the only Swing-dependent bits we
 * would reach (a match screen) are never requested because every game is hosted by {@link GameSession}.
 */
public class HeadlessGui extends GuiDesktop {
    @Override
    public String getAssetsDir() {
        return Config.forgeDir().toString() + "/";
    }
    @Override
    public IGuiGame getNewGuiGame() {
        throw new UnsupportedOperationException("no match screens in headless mode");
    }
    @Override
    public HostedMatch hostMatch() {
        throw new UnsupportedOperationException("no hosted matches in headless mode");
    }
    @Override
    public boolean hasNetGame() { return false; }
}

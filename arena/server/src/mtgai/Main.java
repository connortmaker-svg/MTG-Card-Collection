package mtgai;

import forge.gui.GuiBase;
import forge.localinstance.properties.ForgeConstants;
import forge.localinstance.properties.ForgePreferences;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

import java.net.DatagramSocket;
import java.net.InetAddress;

public final class Main {
    public static void main(String[] args) throws Exception {
        int port = 8080;
        String host = "0.0.0.0";
        String publicUrl = null;
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--port" -> port = Integer.parseInt(args[++i]);
                case "--host" -> host = args[++i];
                case "--public-url" -> publicUrl = args[++i].replaceAll("/+$", "");
                default -> { System.err.println("Unknown argument " + args[i]); System.exit(2); }
            }
        }
        Thread.setDefaultUncaughtExceptionHandler((t, ex) -> Log.error("Uncaught in " + t.getName(), ex));
        Log.info("Loading the Forge engine and card database (takes a few seconds)...");
        GuiBase.setInterface(new HeadlessGui());
        FModel.initialize(null, null);
        ForgePreferences prefs = FModel.getPreferences();
        prefs.setPref(FPref.UI_UNDO_MODE, ForgeConstants.UNDO_MODE_OFF);
        prefs.setPref(FPref.UI_MANA_LOST_PROMPT, false);
        prefs.setPref(FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS, false);
        prefs.setPref(FPref.UI_SHOW_AUTOTAP_PREVIEW, false);
        prefs.setPref(FPref.YIELD_AUTO_PASS_NO_ACTIONS, false);
        prefs.setPref(FPref.YIELD_DECLINE_SCOPE_STACK_YIELD, "NEVER");
        prefs.setPref(FPref.YIELD_DECLINE_SCOPE_NO_ACTIONS, "NEVER");
        prefs.setPref(FPref.UI_ENABLE_SOUNDS, false);
        prefs.setPref(FPref.UI_SELECT_FROM_CARD_DISPLAYS, false); // scry/surveil etc. as simple choices, not whole-library views
        prefs.setPref(FPref.UI_ENABLE_MUSIC, false);
        if (publicUrl == null && host.equals("0.0.0.0")) {
            String ip = lanIp();
            if (ip != null) publicUrl = "http://" + ip + ":" + port;
        }
        HttpApi api = new HttpApi(publicUrl);
        api.start(host, port);
        Log.info("MTG AI arena running. Open http://localhost:" + port + "/ in a browser."
                + (publicUrl != null ? " Agents on other machines can reach it at " + publicUrl : ""));
    }

    private static String lanIp() {
        try (DatagramSocket s = new DatagramSocket()) {
            s.connect(InetAddress.getByName("8.8.8.8"), 53);
            String ip = s.getLocalAddress().getHostAddress();
            return ip.equals("0.0.0.0") ? null : ip;
        } catch (Exception e) {
            return null;
        }
    }
}

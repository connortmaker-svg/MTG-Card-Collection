package mtgai;

import java.time.LocalTime;
import java.time.format.DateTimeFormatter;

public final class Log {
    private static final DateTimeFormatter F = DateTimeFormatter.ofPattern("HH:mm:ss");
    private Log() {}
    public static synchronized void info(String s) { System.out.println("[" + LocalTime.now().format(F) + "] " + s); System.out.flush(); }
    public static synchronized void error(String s, Throwable t) {
        System.out.println("[" + LocalTime.now().format(F) + "] ERROR " + s);
        if (t != null) t.printStackTrace(System.out);
        System.out.flush();
    }
}

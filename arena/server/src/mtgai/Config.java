package mtgai;

import java.nio.file.Path;
import java.nio.file.Paths;

public final class Config {
    private Config() {}
    public static Path root() { return Paths.get(System.getProperty("mtgai.root", "..")).toAbsolutePath().normalize(); }
    public static Path forgeDir() { return Paths.get(System.getProperty("mtgai.forge", root().resolve("vendor/forge").toString())).toAbsolutePath().normalize(); }
    public static Path dataDir() { return root().resolve("data"); }
    public static Path webDir() { return root().resolve("server/web"); }
}

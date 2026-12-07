package mtgai;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import forge.game.GameType;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.phase.PhaseType;
import forge.game.player.PlayerView;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

/** The HTTP+JSON API (agents, web UI) and the static web UI. */
public final class HttpApi {
    private final Map<String, GameSession> games = new ConcurrentHashMap<>();
    private final Map<String, StaticCacheEntry> staticCache = new ConcurrentHashMap<>();
    private final String publicUrl;

    private static final class StaticCacheEntry {
        final long lastModified;
        final String contentType;
        final byte[] bytes;
        StaticCacheEntry(long lastModified, String contentType, byte[] bytes) {
            this.lastModified = lastModified;
            this.contentType = contentType;
            this.bytes = bytes;
        }
    }
    private final boolean allowAgents = Boolean.parseBoolean(System.getProperty("mtgai.allowAgents", "false"));
    private final ExecutorService deckPool = Executors.newFixedThreadPool(4);
    /** Carries on from the games recorded on disk, so ids don't repeat after a restart. */
    private int gameCounter = GameRecord.recordedGames();

    static class ApiError extends RuntimeException {
        final int code;
        ApiError(int code, String msg) { super(msg); this.code = code; }
    }

    public HttpApi(String publicUrl) {
        this.publicUrl = publicUrl;
    }

    public void start(String host, int port) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(host, port), 128);
        server.setExecutor(Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "http");
            t.setDaemon(true);
            return t;
        }));
        server.createContext("/", this::handle);
        server.start();
    }

    // ----------------------------------------------------------------------------------------------------------

    private void handle(HttpExchange ex) {
        try {
            ex.getResponseHeaders().add("Access-Control-Allow-Origin", "*");
            ex.getResponseHeaders().add("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Host-Key");
            ex.getResponseHeaders().add("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
            String method = ex.getRequestMethod().toUpperCase();
            if (method.equals("OPTIONS")) { send(ex, 204, "text/plain", new byte[0]); return; }
            String path = ex.getRequestURI().getPath();
            Map<String, String> q = query(ex);
            if (path.startsWith("/api/")) {
                Object res;
                try { res = route(ex, method, path, q); } finally { StateView.TEXT_SEEN.remove(); StateView.DECK_NAMES.remove(); }
                if (res != null) sendJson(ex, 200, res);
            } else {
                serveStatic(ex, path);
            }
        } catch (ApiErrorWithBody e) {
            StateView.TEXT_SEEN.remove();
            sendJson(ex, e.code, e.body);
        } catch (ApiError e) {
            sendJson(ex, e.code, Json.obj("error", e.getMessage()));
        } catch (Throwable t) {
            Log.error("HTTP " + ex.getRequestURI(), t);
            sendJson(ex, 500, Json.obj("error", "Internal server error: " + t));
        } finally {
            ex.close();
        }
    }

    private Object route(HttpExchange ex, String method, String path, Map<String, String> q) throws Exception {
        String[] p = Arrays.stream(path.split("/")).filter(s -> !s.isEmpty()).toArray(String[]::new);
        // p[0] == "api"
        if (p.length == 2 && p[1].equals("health")) return Json.obj("ok", true, "games", games.size());
        if (p.length == 2 && p[1].equals("docs")) return rawText(ex, Config.webDir().resolve("AGENT_API.md"), "text/markdown; charset=utf-8");
        if (p.length == 2 && p[1].equals("openapi.json")) return rawText(ex, Config.webDir().resolve("openapi.json"), "application/json");
        if (p.length == 3 && p[1].equals("decks") && p[2].equals("preview") && method.equals("POST")) return previewDeck(body(ex));
        if (p.length == 2 && p[1].equals("decks") && method.equals("GET")) return DeckLibrary.list();
        if (p.length == 2 && p[1].equals("cardimage")) {
            String name = q.get("name");
            if (name == null || name.isBlank()) throw new ApiError(400, "name required");
            String url = CardImages.resolve(name, q.get("set"), "1".equals(q.get("back")), "1".equals(q.get("token")));
            if (url == null) throw new ApiError(404, "no image");
            ex.getResponseHeaders().set("Location", url);
            ex.getResponseHeaders().set("Cache-Control", "public, max-age=86400");
            ex.sendResponseHeaders(302, -1);
            return null;
        }

        if (p.length >= 2 && p[1].equals("games")) {
            if (p.length == 2 && method.equals("GET")) return listGames();
            if (p.length == 2 && method.equals("POST")) return createGame(body(ex), ex);
            GameSession g = games.get(p[2]);
            if (g == null) throw new ApiError(404, "No game with id '" + p[2] + "'.");
            if (p.length == 3 && method.equals("GET")) return g.lobbyJson(isHost(ex, q, g), baseUrl(ex));
            if (p.length == 4 && p[3].equals("join") && method.equals("POST")) return join(g, body(ex), ex);
            if (p.length == 4 && p[3].equals("start") && method.equals("POST")) { requireHost(ex, q, g); g.start(); return g.lobbyJson(true, baseUrl(ex)); }
            if (p.length == 4 && p[3].equals("view") && method.equals("GET")) {
                Seat player = viewerSeat(ex, q, g);
                return spectatorView(g, q, player);
            }
            if (p.length == 4 && p[3].equals("timeline") && method.equals("GET")) {
                viewerSeat(ex, q, g);
                return Json.obj("status", g.status.name().toLowerCase(), "snapshots", g.timeline.index());
            }
            if (p.length == 5 && p[3].equals("timeline") && method.equals("GET")) {
                Seat player = viewerSeat(ex, q, g);
                int i;
                try { i = Integer.parseInt(p[4]); } catch (NumberFormatException e) { throw new ApiError(400, "Snapshot index must be a number."); }
                Map<String, Object> snap = g.timeline.get(i);
                if (snap == null) throw new ApiError(404, "No snapshots recorded yet.");
                if (player != null) maskSnapshot(snap, player);
                return snap;
            }
            if (p.length == 4 && p[3].equals("rematch") && method.equals("POST")) { requireHost(ex, q, g); return rematch(g, ex); }
            if (p.length == 4 && p[3].equals("branch") && method.equals("POST")) { requireHost(ex, q, g); return branch(g, body(ex), ex); }
            if (p.length == 4 && p[3].equals("close") && method.equals("POST")) {
                requireHost(ex, q, g);
                g.end();
                games.remove(g.id);
                Log.info("Closed game " + g.id + " (by the host)");
                return Json.obj("ok", true, "closed", g.id);
            }
            if (p.length == 4 && p[3].equals("pace") && method.equals("POST")) {
                requireHost(ex, q, g);
                Integer delay = Json.integer(body(ex), "forge_ai_delay_ms");
                if (delay == null) throw new ApiError(400, "Give \"forge_ai_delay_ms\".");
                g.setForgeDelay(delay);
                return Json.obj("ok", true, "forge_ai_delay_ms", g.forgeDelayMs);
            }
            if (p.length == 4 && p[3].equals("concede") && method.equals("POST")) {
                requireHost(ex, q, g);
                JsonObject b = body(ex);
                Integer si = Json.integer(b, "seat");
                if (si == null || si < 0 || si >= g.seats.size()) throw new ApiError(400, "Give \"seat\".");
                g.seats.get(si).concedeRequested = true;
                return Json.obj("ok", true);
            }
        }

        if (p.length >= 3 && p[1].equals("agent")) {
            Seat s = agentSeat(ex, q);
            s.lastSeen = System.currentTimeMillis();
            String textMode = q.getOrDefault("text", "all");
            boolean compact = "1".equals(q.get("compact")) || "true".equals(q.get("compact")) || "none".equals(textMode);
            if ("new".equals(textMode)) StateView.TEXT_SEEN.set(s.textSent); else StateView.TEXT_SEEN.remove();
            switch (p[2]) {
                case "next": {
                    long wait = waitMs(q);
                    s.awaitDecision(wait);
                    return observation(s, compact);
                }
                case "state":
                    return observation(s, compact, true);
                case "act": {
                    if (!method.equals("POST")) throw new ApiError(405, "Use POST.");
                    JsonObject b = body(ex);
                    String err = s.submit(b);
                    if (err != null) {
                        Map<String, Object> o = observation(s, true);
                        o.put("accepted", false);
                        o.put("error", err);
                        o.remove("state");
                        throw new ApiErrorWithBody(400, o);
                    }
                    long wait = waitMs(q);
                    s.awaitDecision(wait);
                    Map<String, Object> o = observation(s, compact);
                    o.put("accepted", true);
                    return o;
                }
                case "card": {
                    if (p.length < 4) throw new ApiError(400, "Use /api/agent/card/<card id>.");
                    return cardInfo(s, p[3]);
                }
                case "settings":
                    if (method.equals("POST") || method.equals("PUT")) applySettings(s, body(ex));
                    return settingsJson(s);
                case "concede": {
                    s.concedeRequested = true;
                    s.wakeAll();
                    return Json.obj("ok", true, "message", "You will concede at your next decision (immediately if one is open).");
                }
                default:
                    throw new ApiError(404, "Unknown agent endpoint '" + p[2] + "'.");
            }
        }
        throw new ApiError(404, "Unknown endpoint " + method + " " + path + ". See GET /api/docs.");
    }

    static final class ApiErrorWithBody extends ApiError {
        final Object body;
        ApiErrorWithBody(int code, Object body) { super(code, "error"); this.body = body; }
    }

    // ----------------------------------------------------------------------------------------------------------
    // lobby

    private Object previewDeck(JsonObject b) {
        String url = Json.str(b, "url");
        if (url == null) throw new ApiError(400, "Give \"url\": an Archidekt deck URL.");
        try {
            DeckImporter.Result r = DeckImporter.fromUrl(url);
            Map<String, Object> m = r.summary();
            List<Object> cards = new ArrayList<>();
            for (var e : r.deck.getMain()) cards.add(Json.obj("name", e.getKey().getName(), "count", e.getValue()));
            m.put("cards", cards);
            return m;
        } catch (IllegalArgumentException e) {
            throw new ApiError(400, e.getMessage());
        } catch (Exception e) {
            throw new ApiError(502, "Could not load the deck: " + e.getMessage());
        }
    }

    private Object listGames() {
        List<Object> out = new ArrayList<>();
        List<GameSession> gs = new ArrayList<>(games.values());
        gs.sort(Comparator.comparingLong((GameSession g) -> g.createdAt).reversed());
        for (GameSession g : gs) {
            List<Object> seats = new ArrayList<>();
            for (Seat s : g.seats) seats.add(Json.obj("seat", s.index, "name", s.name, "deck", s.deck.name, "controller", GameSession.kindName(s.kind), "joined", s.joined));
            out.add(Json.obj("game_id", g.id, "status", g.status.name().toLowerCase(), "format", g.gameType == GameType.Commander ? "commander" : "constructed",
                    "seats", seats, "winner", g.winner, "created_at", g.createdAt));
        }
        return Json.obj("games", out);
    }

    private Object createGame(JsonObject b, HttpExchange ex) throws Exception {
        if (b == null || !b.has("seats") || !b.get("seats").isJsonArray()) throw new ApiError(400, "Give \"seats\": [{\"deck_url\": ..., \"controller\": \"agent\"|\"forge_ai\", \"name\": ...}, ...].");
        var arr = b.getAsJsonArray("seats");
        if (arr.size() < 2) throw new ApiError(400, "A game needs at least 2 seats.");
        if (arr.size() > 8) throw new ApiError(400, "At most 8 seats.");
        List<Future<DeckImporter.Result>> decks = new ArrayList<>();
        List<JsonObject> seatDefs = new ArrayList<>();
        for (JsonElement e : arr) {
            JsonObject so = e.getAsJsonObject();
            seatDefs.add(so);
            if (so.has("deck") && so.get("deck").isJsonObject()) {
                JsonObject inlineDeck = so.getAsJsonObject("deck");
                decks.add(deckPool.submit(() -> DeckImporter.fromInlineJson(inlineDeck)));
                continue;
            }
            String url = Json.str(so, "deck_url");
            if (url == null || url.isBlank()) throw new ApiError(400, "Every seat needs a \"deck\" object or a \"deck_url\" (an Archidekt link, a precon id from GET /api/decks, or \"random\").");
            // random decks are generated once the format is known (below)
            decks.add(DeckImporter.isRandom(url) ? null : deckPool.submit(() -> DeckLibrary.isPrecon(url) ? DeckLibrary.load(url) : DeckImporter.fromUrl(url)));
        }
        List<DeckImporter.Result> results = new ArrayList<>();
        for (int i = 0; i < decks.size(); i++) {
            if (decks.get(i) == null) { results.add(null); continue; }
            try {
                results.add(decks.get(i).get(90, TimeUnit.SECONDS));
            } catch (ExecutionException e) {
                throw new ApiError(400, "Seat " + i + ": could not load deck: " + e.getCause().getMessage());
            }
        }
        String format = Optional.ofNullable(Json.str(b, "format")).orElse("auto").toLowerCase();
        // a random deck is a commander deck in a commander game: asked for, or when every other deck has a commander
        List<DeckImporter.Result> fixed = results.stream().filter(Objects::nonNull).toList();
        boolean randomCommander = format.equals("commander") || (format.equals("auto") && !fixed.isEmpty() && fixed.stream().allMatch(r -> r.hasCommander));
        List<Future<DeckImporter.Result>> randoms = new ArrayList<>();
        for (int i = 0; i < results.size(); i++) {
            if (results.get(i) != null) { randoms.add(null); continue; }
            String url = Json.str(seatDefs.get(i), "deck_url").trim().toLowerCase();
            boolean cmd = url.endsWith(":commander") || (!url.endsWith(":constructed") && randomCommander);
            randoms.add(deckPool.submit(() -> DeckImporter.random(cmd)));
        }
        for (int i = 0; i < randoms.size(); i++) {
            if (randoms.get(i) == null) continue;
            try {
                results.set(i, randoms.get(i).get(90, TimeUnit.SECONDS));
            } catch (ExecutionException e) {
                throw new ApiError(400, "Seat " + i + ": could not generate a random deck: " + e.getCause().getMessage());
            }
        }
        boolean allCommander = results.stream().allMatch(r -> r.hasCommander);
        GameType type;
        switch (format) {
            case "commander" -> {
                if (!allCommander) throw new ApiError(400, "format \"commander\" needs a commander in every deck.");
                type = GameType.Commander;
            }
            case "constructed" -> type = GameType.Constructed;
            default -> type = allCommander ? GameType.Commander : GameType.Constructed;
        }
        for (int i = 0; i < results.size(); i++) {
            if (results.get(i).mainCount == 0) throw new ApiError(400, "Seat " + i + ": deck has no playable cards.");
        }
        if (type == GameType.Constructed) {
            // commanders of a non-commander game simply join the main deck
            for (DeckImporter.Result r : results) {
                var cmd = r.deck.get(forge.deck.DeckSection.Commander);
                if (cmd != null) { r.deck.getMain().addAll(cmd); r.deck.getOrCreate(forge.deck.DeckSection.Commander).clear(); }
            }
        }
        Integer timeout = Json.integer(b, "decision_timeout_s");
        Integer life = Json.integer(b, "starting_life");
        String id;
        synchronized (this) {
            id = String.format("g%d%s", ++gameCounter, Long.toString(System.currentTimeMillis() % 100000, 36));
        }
        GameSession g = new GameSession(id, type, timeout == null ? 0 : Math.max(0, timeout), life);
        g.autoPassWhenNoActions = Json.bool(b, "auto_pass_when_no_actions", true);
        Integer cat = Json.integer(b, "concede_after_timeouts");
        if (cat != null) g.concedeAfterTimeouts = Math.max(0, cat);
        Integer delay = Json.integer(b, "forge_ai_delay_ms");
        if (delay != null) g.setForgeDelay(delay);
        boolean agentsChooseNames = Json.bool(b, "agents_choose_names", true);
        for (int i = 0; i < seatDefs.size(); i++) {
            JsonObject so = seatDefs.get(i);
            String ctl = Optional.ofNullable(Json.str(so, "controller")).orElse(allowAgents ? "agent" : "forge_ai").toLowerCase();
            Seat.Kind kind = ctl.startsWith("forge") || ctl.equals("ai") ? Seat.Kind.FORGE_AI : ctl.startsWith("human") ? Seat.Kind.HUMAN : Seat.Kind.AGENT;
            if (!allowAgents && kind == Seat.Kind.AGENT) {
                throw new ApiError(400, "External AI agent seats are disabled. Choose \"human\" or \"forge_ai\".");
            }
            String name = Json.str(so, "name");
            boolean given = name != null && !name.isBlank();
            if (!given) name = kind == Seat.Kind.FORGE_AI ? "Forge AI " + (i + 1) : kind == Seat.Kind.HUMAN ? "Human " + (i + 1) : "Agent " + (i + 1);
            Seat seat = g.addSeat(kind, results.get(i), name.trim());
            // a name the host typed always wins; an unnamed agent seat takes the name its agent joins with (if allowed)
            seat.nameFixed = given || kind == Seat.Kind.FORGE_AI || (kind == Seat.Kind.AGENT && !agentsChooseNames);
        }
        games.put(id, g);
        g.recordFile.writeSummary();
        Log.info("Created game " + id + " (" + type + ", " + g.seats.size() + " seats)");
        if (g.seats.stream().allMatch(s -> s.joined)) g.start();
        Map<String, Object> m = g.lobbyJson(true, baseUrl(ex));
        m.put("host_key", g.hostKey);
        m.put("viewer_url", baseUrl(ex) + "/#game=" + id + "&key=" + g.hostKey);
        return m;
    }

    /**
     * A new game like {@code old}: the same format, settings, decks and seats. With {@code carryTokens}, every seat
     * keeps its token and joined state, so the agents and players of the old game simply carry on in the new one.
     */
    private GameSession gameLike(GameSession old, boolean carryTokens) {
        String id;
        synchronized (this) {
            id = String.format("g%d%s", ++gameCounter, Long.toString(System.currentTimeMillis() % 100000, 36));
        }
        GameSession g = new GameSession(id, old.gameType, old.decisionTimeoutSeconds, old.startingLife);
        g.autoPassWhenNoActions = old.autoPassWhenNoActions;
        g.concedeAfterTimeouts = old.concedeAfterTimeouts;
        g.forgeDelayMs = old.forgeDelayMs;
        g.parentId = old.id;
        for (Seat s : old.seats) {
            Seat n = g.addSeat(s.kind, s.deck, s.name, carryTokens ? s.token : null);
            n.nameFixed = s.nameFixed || carryTokens;
            if (carryTokens && s.joined) { n.joined = true; n.lastSeen = System.currentTimeMillis(); }
        }
        return g;
    }

    private Map<String, Object> created(GameSession g, HttpExchange ex) {
        games.put(g.id, g);
        g.recordFile.writeSummary();
        Log.info("Created game " + g.id + " (" + g.origin + ")");
        if (g.seats.stream().allMatch(s -> s.joined)) g.start();
        Map<String, Object> m = g.lobbyJson(true, baseUrl(ex));
        m.put("host_key", g.hostKey);
        m.put("viewer_url", baseUrl(ex) + "/#game=" + g.id + "&key=" + g.hostKey);
        return m;
    }

    /** A new game with the same decks and seats. A finished game is closed, and its players carry straight on. */
    private Object rematch(GameSession old, HttpExchange ex) {
        boolean over = old.isOver();
        GameSession g = gameLike(old, over);
        g.origin = "Rematch of " + old.id;
        if (over) {
            games.remove(old.id);
            Log.info("Closed game " + old.id + " (rematch " + g.id + ")");
        }
        Map<String, Object> m = created(g, ex);
        m.put("closed", over ? old.id : null);
        m.put("tokens_carried", over);
        return m;
    }

    /** A new game that starts from the board at one moment of this game's timeline, to try other decisions. */
    private Object branch(GameSession old, JsonObject b, HttpExchange ex) {
        Integer at = Json.integer(b, "at");
        if (at == null) throw new ApiError(400, "Give \"at\": the timeline moment (its \"i\") to branch from.");
        Map<String, Object> st = old.timeline.forgeState(at);
        if (st == null) throw new ApiError(400, "No moment of that turn could be saved for branching (or it is before the first turn). Pick another turn.");
        GameSession g = gameLike(old, false);
        g.startState = (String) st.get("state");
        g.startRound = Rounds.of(old.game, st.get("turn") instanceof Number tn ? tn.intValue() : 0);
        g.startFirstSeat = Rounds.firstSeat(old.game);
        g.origin = "Branch of " + old.id + " at round " + g.startRound + " (" + st.get("active") + "'s turn, " + String.valueOf(st.get("phase")).replace("main1", "first main phase").replace("main2", "second main phase").replace('_', ' ') + ")";
        Map<String, Object> m = created(g, ex);
        m.put("stack_dropped", st.get("stack_busy"));
        return m;
    }

    private Object join(GameSession g, JsonObject b, HttpExchange ex) {
        // reconnect with an existing token
        String tok = bearer(ex, Map.of());
        if (tok != null) {
            Seat s = g.seatByToken(tok);
            if (s != null && s.joined) return joinResponse(g, s, ex, true);
            // an invite link: the seat's token (only the host could hand it out) claims that seat, human seats included
            if (s != null) {
                try { return joinResponse(g, g.join(Json.str(b, "name"), s.index, true), ex, false); }
                catch (IllegalArgumentException | IllegalStateException e) { throw new ApiError(409, e.getMessage()); }
            }
        }
        try {
            Seat s = g.join(Json.str(b, "name"), Json.integer(b, "seat"), isHost(ex, query(ex), g));
            return joinResponse(g, s, ex, false);
        } catch (IllegalArgumentException | IllegalStateException e) {
            throw new ApiError(409, e.getMessage());
        }
    }

    private Object joinResponse(GameSession g, Seat s, HttpExchange ex, boolean reconnect) {
        return Json.obj("token", s.token, "seat", s.index, "name", s.name, "game_id", g.id, "reconnected", reconnect,
                "deck", s.deck.summary(), "game_status", g.status.name().toLowerCase(),
                "next", "Send 'Authorization: Bearer " + s.token + "' and call GET " + baseUrl(ex) + "/api/agent/next?wait=60",
                "settings", settingsJson(s));
    }

    // ----------------------------------------------------------------------------------------------------------
    // agent

    private Seat agentSeat(HttpExchange ex, Map<String, String> q) {
        String tok = bearer(ex, q);
        if (tok == null) throw new ApiError(401, "Missing token. Send the header 'Authorization: Bearer <token>' (the token comes from POST /api/games/<id>/join).");
        for (GameSession g : games.values()) {
            Seat s = g.seatByToken(tok);
            if (s != null) return s;
        }
        throw new ApiError(401, "Unknown token.");
    }

    @SuppressWarnings("unchecked")
    private void reportNewHandCards(Seat s, Map<String, Object> st, Map<String, Object> m) {
        for (Object po : (List<Object>) st.get("players")) {
            Map<String, Object> pm = (Map<String, Object>) po;
            if (!Boolean.TRUE.equals(pm.get("is_you")) || !(pm.get("hand") instanceof List)) continue;
            Set<String> now = new LinkedHashSet<>();
            List<String> fresh = new ArrayList<>();
            for (Object co : (List<Object>) pm.get("hand")) {
                Map<String, Object> cm = (Map<String, Object>) co;
                String id = String.valueOf(cm.get("id"));
                now.add(id);
                if (s.lastHand != null && !s.lastHand.contains(id)) fresh.add(cm.get("name") + " (" + id + ")");
            }
            s.lastHand = now;
            if (!fresh.isEmpty()) pendingNewHand.put(s, fresh);
        }
    }

    private final Map<Seat, List<String>> pendingNewHand = new ConcurrentHashMap<>();

    private Map<String, Object> observation(Seat s, boolean compact) { return observation(s, compact, false); }

    private Map<String, Object> observation(Seat s, boolean compact, boolean forceState) {
        GameSession g = s.session;
        Map<String, Object> m = new LinkedHashMap<>();
        Decision d = s.current();
        String status;
        if (g.status == GameSession.Status.LOBBY) status = "not_started";
        else if (g.status == GameSession.Status.ERROR) status = "error";
        else if (g.status == GameSession.Status.FINISHED) status = "game_over";
        else status = d != null && !d.answer.isDone() ? "decision" : "waiting";
        m.put("status", status);
        m.put("game_id", g.id);
        m.put("seat", s.index);
        m.put("you", s.playerId());
        m.put("answers_accepted", s.answered);
        if (g.status == GameSession.Status.LOBBY) {
            long free = g.seats.stream().filter(x -> !x.joined).count();
            m.put("message", "Waiting for " + free + " more player(s) to join. Call GET /api/agent/next?wait=60 again.");
            return m;
        }
        if (g.status == GameSession.Status.ERROR) m.put("error", g.error);
        if (g.game != null) {
            boolean withState = !"waiting".equals(status) || forceState;
            if (withState) {
                try {
                    StateView.DECK_NAMES.set(g.deckNamesByPlayerId());
                    Map<String, Object> st = StateView.build(g.game, StateView.viewerOf(s), compact, g.seatNamesByPlayerId());
                    m.put("state", st);
                    reportNewHandCards(s, st, m);
                } catch (Exception e) {
                    m.put("state_error", "State temporarily unavailable: " + e);
                }
            }
            Map<String, Object> recent = new LinkedHashMap<>();
            String point = "turn " + g.game.getPhaseHandler().getTurn() + " (" + StateView.phaseName(g.game.getPhaseHandler().getPhase()) + ")";
            if (s.lastSeenPoint != null && !s.lastSeenPoint.equals(point)) recent.put("progress", "Since your previous observation (" + s.lastSeenPoint + ") the game moved on to " + point + ".");
            s.lastSeenPoint = point;
            recent.put("log", g.newLogFor(s));
            List<String> auto = g.drainAuto(s);
            if (!auto.isEmpty()) recent.put("auto_actions", auto);
            List<String> notes = s.drainNotes();
            if (!notes.isEmpty()) recent.put("notes", notes);
            List<String> fresh = pendingNewHand.remove(s);
            if (fresh != null) recent.put("new_cards_in_hand", fresh);
            m.put("recent", recent);
        }
        if ("decision".equals(status)) {
            Map<String, Object> dj = d.toJson();
            if (StateView.TEXT_SEEN.get() != null || compact) {
                Object os = dj.get("options");
                if (os instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> om) om.remove("effect");
            }
            m.put("decision", dj);
        }
        if ("waiting".equals(status)) {
            m.put("message", "Another player is deciding (or the engine is resolving). Call GET /api/agent/next?wait=60 again.");
            for (Seat o : g.seats) {
                Decision od = o.current();
                if (o != s && od != null && !od.answer.isDone()) {
                    m.put("waiting_on", Json.obj("seat", o.index, "name", o.name, "decision_type", od.type, "seconds", (System.currentTimeMillis() - od.createdAt) / 1000));
                }
            }
            if (g.decisionTimeoutSeconds > 0) m.put("decision_timeout_s", g.decisionTimeoutSeconds);
        }
        if (g.status == GameSession.Status.FINISHED) {
            m.put("result", Json.obj("winner", g.winner, "you_won", s.player != null && s.player.getName().equals(g.winner)));
        }
        return m;
    }

    private Object cardInfo(Seat s, String rawId) {
        Integer id = null;
        String n = Ids.norm(rawId);
        if (n.startsWith("c")) n = n.substring(1);
        try { id = Integer.parseInt(n); } catch (Exception ignored) { }
        if (id == null || s.session.game == null) throw new ApiError(404, "No card '" + rawId + "'.");
        PlayerView viewer = StateView.viewerOf(s);
        for (Card c : s.session.game.getCardsInGame()) {
            if (c.getId() == id) {
                CardView cv = c.getView();
                if (!cv.canBeShownTo(viewer)) throw new ApiError(403, "You cannot see card " + rawId + ".");
                Map<String, Object> m = StateView.card(cv, viewer, true);
                m.put("zone", StateView.zoneName(cv.getZone()));
                try { m.put("oracle_text", cv.getCurrentState().getOracleText()); } catch (Exception ignored) { }
                return m;
            }
        }
        throw new ApiError(404, "No card '" + rawId + "' (it may have left the game, e.g. a token).");
    }

    private void applySettings(Seat s, JsonObject b) {
        if (b == null) return;
        if (b.has("stops") && b.get("stops").isJsonObject()) {
            JsonObject st = b.getAsJsonObject("stops");
            if (st.has("own_turn")) setStops(s.ownStops, Json.strList(st, "own_turn"));
            if (st.has("opponent_turn")) setStops(s.oppStops, Json.strList(st, "opponent_turn"));
        }
        if (b.has("respond_to_own_stack")) s.respondToOwnStack = Json.bool(b, "respond_to_own_stack", false);
        if (b.has("auto_pay_mana")) s.autoPayMana = Json.bool(b, "auto_pay_mana", true);
        if (b.has("respond_to_opponent_triggers")) s.respondToOpponentTriggers = Json.bool(b, "respond_to_opponent_triggers", false);
    }

    private void setStops(Set<PhaseType> set, List<String> names) {
        Set<PhaseType> n = EnumSet.noneOf(PhaseType.class);
        for (String x : names) {
            PhaseType p = StateView.phaseFromName(x);
            if (p == null) throw new ApiError(400, "Unknown step '" + x + "'. Steps: upkeep, draw, main1, beginning_of_combat, declare_attackers, declare_blockers, first_strike_damage, combat_damage, end_of_combat, main2, end_step, cleanup.");
            n.add(p);
        }
        synchronized (set) { set.clear(); set.addAll(n); }
    }

    private Map<String, Object> settingsJson(Seat s) {
        List<String> own = new ArrayList<>(), opp = new ArrayList<>();
        for (PhaseType p : s.ownStops) own.add(StateView.phaseName(p));
        for (PhaseType p : s.oppStops) opp.add(StateView.phaseName(p));
        return Json.obj("stops", Json.obj("own_turn", own, "opponent_turn", opp), "respond_to_own_stack", s.respondToOwnStack,
                "respond_to_opponent_triggers", s.respondToOpponentTriggers, "auto_pay_mana", s.autoPayMana);
    }

    // ----------------------------------------------------------------------------------------------------------
    // spectator

    /**
     * Who may watch: the host (any perspective) or a player holding a seat token. A player only ever sees the game
     * through their own eyes, so a player link never needs the host key. Returns the player's seat, or null for the host.
     */
    private Seat viewerSeat(HttpExchange ex, Map<String, String> q, GameSession g) {
        if (isHost(ex, q, g)) return null;
        String tok = bearer(ex, q);
        Seat s = tok == null ? null : g.seatByToken(tok);
        if (s == null) throw new ApiError(403, "Watching needs the game's host key (?key=...) or a player's seat token.");
        // once the game is over, nothing is hidden any more: players may look through everyone's eyes
        if (g.status == GameSession.Status.FINISHED || g.status == GameSession.Status.ERROR) return null;
        return s;
    }

    /** Hides from a timeline snapshot (recorded all-seeing) what this player could not have seen. */
    @SuppressWarnings("unchecked")
    private static void maskSnapshot(Map<String, Object> snap, Seat seat) {
        String me = seat.playerId();
        Object st = snap.get("state");
        if (st instanceof Map<?, ?> sm) {
            ((Map<String, Object>) sm).put("you", me);
            if (sm.get("players") instanceof List<?> pl) for (Object po : pl) {
                if (!(po instanceof Map<?, ?> pm0)) continue;
                Map<String, Object> pm = (Map<String, Object>) pm0;
                if (Objects.equals(pm.get("id"), me)) { pm.put("is_you", true); continue; }
                pm.remove("hand"); pm.remove("library_top");
                for (String zone : List.of("battlefield", "exile")) {
                    if (pm.get(zone) instanceof List<?> cards) for (Object co : cards) {
                        if (co instanceof Map<?, ?> cm && Boolean.TRUE.equals(cm.get("face_down"))) ((Map<String, Object>) cm).remove("real_name");
                    }
                }
            }
        }
        if (snap.get("activity") instanceof List<?> acts) {
            List<Object> kept = new ArrayList<>();
            for (Object a : acts) {
                Object si = a instanceof Map<?, ?> am ? am.get("seat") : null;
                if (!(si instanceof Number n) || n.intValue() == -1 || n.intValue() == seat.index) kept.add(a);
            }
            snap.put("activity", kept);
        }
    }

    private Object spectatorView(GameSession g, Map<String, String> q, Seat player) {
        String persp = player != null ? String.valueOf(player.index) : Optional.ofNullable(q.get("perspective")).orElse("all");
        Seat viewerSeat = null;
        if (!persp.equals("all")) {
            for (Seat s : g.seats) {
                if (persp.equals(String.valueOf(s.index)) || persp.equals("seat" + s.index) || persp.equalsIgnoreCase(s.playerId())) viewerSeat = s;
            }
            if (viewerSeat == null) throw new ApiError(400, "Unknown perspective '" + persp + "'. Use all or a seat number.");
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("lobby", g.lobbyJson(player == null, publicUrl));
        m.put("perspective", viewerSeat == null ? "all" : viewerSeat.index);
        m.put("viewer", player == null ? "host" : "player");
        if (g.game != null) {
            try {
                m.put("state", StateView.build(g.game, viewerSeat == null ? null : StateView.viewerOf(viewerSeat), false, g.seatNamesByPlayerId()));
            } catch (Exception e) {
                m.put("state_error", String.valueOf(e));
            }
            int logSince = -1;
            try { logSince = Integer.parseInt(q.getOrDefault("log_since", "-1")); } catch (Exception ignored) { }
            int size = g.logSize();
            m.put("log_entries", g.logEntries(logSince < 0 ? 0 : logSince, size, 150));
            m.put("log_next", size);
            m.put("timeline_size", g.timeline.size());
        }
        long since = 0;
        try { since = Long.parseLong(q.getOrDefault("since", "0")); } catch (Exception ignored) { }
        List<Map<String, Object>> act = g.activitySince(since, 400);
        if (viewerSeat != null) {
            final int vi = viewerSeat.index;
            act.removeIf(a -> { int si = (Integer) a.get("seat"); return si != -1 && si != vi; });
        }
        m.put("activity", act);
        List<Object> pend = new ArrayList<>();
        for (Seat s : g.seats) {
            if (viewerSeat != null && s != viewerSeat) continue;
            Decision d = s.current();
            if (d != null && !d.answer.isDone()) pend.add(Json.obj("seat", s.index, "name", s.name, "decision", d.toJson(), "waiting_ms", System.currentTimeMillis() - d.createdAt));
        }
        m.put("pending_decisions", pend);
        return m;
    }

    // ----------------------------------------------------------------------------------------------------------
    // plumbing

    private boolean isHost(HttpExchange ex, Map<String, String> q, GameSession g) {
        String k = q.get("key");
        if (k == null) k = ex.getRequestHeaders().getFirst("X-Host-Key");
        return g.hostKey.equals(k);
    }

    private void requireHost(HttpExchange ex, Map<String, String> q, GameSession g) {
        if (!isHost(ex, q, g)) throw new ApiError(403, "This endpoint needs the game's host key (?key=... or X-Host-Key header).");
    }

    private static long waitMs(Map<String, String> q) {
        long w = 30;
        try { w = Long.parseLong(q.getOrDefault("wait", "30")); } catch (Exception ignored) { }
        return Math.max(0, Math.min(w, 120)) * 1000L;
    }

    private static String bearer(HttpExchange ex, Map<String, String> q) {
        String h = ex.getRequestHeaders().getFirst("Authorization");
        if (h != null && h.toLowerCase().startsWith("bearer ")) return h.substring(7).trim();
        if (h != null && !h.isBlank() && h.startsWith("seat-")) return h.trim();
        String t = ex.getRequestHeaders().getFirst("X-Agent-Token");
        if (t != null) return t.trim();
        return q.get("token");
    }

    private String baseUrl(HttpExchange ex) {
        if (publicUrl != null) return publicUrl;
        String host = ex.getRequestHeaders().getFirst("Host");
        return "http://" + (host == null ? "localhost" : host);
    }

    private static JsonObject body(HttpExchange ex) throws IOException {
        byte[] b = ex.getRequestBody().readAllBytes();
        if (b.length == 0) return new JsonObject();
        String s = new String(b, StandardCharsets.UTF_8).trim();
        if (s.isEmpty()) return new JsonObject();
        try {
            JsonElement e = JsonParser.parseString(s);
            if (!e.isJsonObject()) throw new ApiError(400, "The request body must be a JSON object.");
            return e.getAsJsonObject();
        } catch (ApiError e) {
            throw e;
        } catch (Exception e) {
            throw new ApiError(400, "The request body is not valid JSON: " + e.getMessage());
        }
    }

    private static Map<String, String> query(HttpExchange ex) {
        Map<String, String> m = new HashMap<>();
        String raw = ex.getRequestURI().getRawQuery();
        if (raw == null) return m;
        for (String kv : raw.split("&")) {
            int i = kv.indexOf('=');
            String k = i < 0 ? kv : kv.substring(0, i);
            String v = i < 0 ? "" : kv.substring(i + 1);
            m.put(URLDecoder.decode(k, StandardCharsets.UTF_8), URLDecoder.decode(v, StandardCharsets.UTF_8));
        }
        return m;
    }

    private static final class Raw {
        final byte[] bytes; final String type;
        Raw(byte[] b, String t) { bytes = b; type = t; }
    }

    private static Object rawText(HttpExchange ex, Path f, String type) throws IOException {
        if (!Files.exists(f)) throw new ApiError(404, "Missing " + f.getFileName());
        return new Raw(Files.readAllBytes(f), type);
    }

    private void sendJson(HttpExchange ex, int code, Object o) {
        try {
            if (o instanceof Raw r) { send(ex, code, r.type, r.bytes); return; }
            byte[] b = Json.GSON.toJson(o).getBytes(StandardCharsets.UTF_8);
            send(ex, code, "application/json; charset=utf-8", b);
        } catch (Exception e) {
            Log.error("send", e);
        }
    }

    private static void send(HttpExchange ex, int code, String type, byte[] b) throws IOException {
        send(ex, code, type, b, "no-store");
    }

    private static void send(HttpExchange ex, int code, String type, byte[] b, String cacheControl) throws IOException {
        ex.getResponseHeaders().set("Content-Type", type);
        ex.getResponseHeaders().set("Cache-Control", cacheControl);
        ex.sendResponseHeaders(code, code == 204 ? -1 : b.length);
        if (code != 204) try (OutputStream os = ex.getResponseBody()) { os.write(b); }
    }

    private void serveStatic(HttpExchange ex, String path) throws IOException {
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        Path root = Config.webDir().toAbsolutePath().normalize();
        Path f = root.resolve(path.substring(1)).normalize();
        if (!f.startsWith(root) || !Files.isRegularFile(f)) {
            send(ex, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8));
            return;
        }
        String key = f.toString();
        long mtime = Files.getLastModifiedTime(f).toMillis();
        StaticCacheEntry cached = staticCache.get(key);
        if (cached == null || cached.lastModified != mtime) {
            String name = f.getFileName().toString();
            String type = name.endsWith(".html") ? "text/html; charset=utf-8" : name.endsWith(".js") ? "text/javascript; charset=utf-8"
                    : name.endsWith(".css") ? "text/css; charset=utf-8" : name.endsWith(".md") ? "text/markdown; charset=utf-8"
                    : name.endsWith(".json") ? "application/json" : name.endsWith(".svg") ? "image/svg+xml"
                    : name.endsWith(".ico") ? "image/x-icon" : "application/octet-stream";
            cached = new StaticCacheEntry(mtime, type, Files.readAllBytes(f));
            staticCache.put(key, cached);
        }
        String cacheControl = path.endsWith(".html") ? "no-cache" : "public, max-age=300";
        send(ex, 200, cached.contentType, cached.bytes, cacheControl);
    }
}

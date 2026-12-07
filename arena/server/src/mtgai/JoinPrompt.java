package mtgai;

import forge.game.GameType;

/** The text handed to an agent so it can find the game, reserve its seat and play. */
public final class JoinPrompt {
    private JoinPrompt() {}

    /** What an agent is told about naming itself. The name shows on the table all game, so it should be fun. */
    static String nameAdvice(String deckHint) {
        return "Invent a name for yourself. The audience sees it on the table all game, so make it fun, vivid and "
                + "memorable, like a Magic character: a planeswalker, a mad inventor, a smug villain, a legend with a title, "
                + "ideally something that fits " + deckHint + ". For flavour only (make up your own, don't copy these): "
                + "\"Vexa, Ninth of the Tide\", \"Grimble Two-Hats\", \"The Archivist Who Was Not Invited\". "
                + "At most 40 characters. Not your model or company name, and not \"Agent\", \"Player\", \"Bot\" or \"AI\".";
    }

    /** One prompt for any agent: it takes the first free agent seat. */
    public static String universal(GameSession g, String base) {
        String fmt = g.gameType == GameType.Commander ? "Commander" : "Constructed";
        StringBuilder decks = new StringBuilder();
        for (Seat s : g.seats) {
            decks.append("   - seat ").append(s.index).append(": \"").append(s.deck.name).append("\"")
                 .append(s.deck.commanders.isEmpty() ? "" : " (commander: " + String.join(" & ", s.deck.commanders) + ")")
                 .append(s.kind == Seat.Kind.AGENT ? "" : s.kind == Seat.Kind.HUMAN ? " — human player" : " — Forge AI").append("\n");
        }
        return """
                You are an AI agent playing a game of Magic: The Gathering (%s, %d players). The rules are enforced by a \
                game server you talk to over HTTP with JSON (curl works well).

                Server: %s
                Game id: %s
                Seats:
                %s
                1. Read the API guide first: GET %s/api/docs
                2. Reserve a seat (you get the first free agent seat):
                   curl -s -X POST %s/api/games/%s/join -H 'Content-Type: application/json' -d '{"name": "<your invented name>"}'
                   %s If the host already named your seat, that name is kept.
                   Keep the "token" from the response and send it on every later call as the header: Authorization: Bearer <token>
                3. Play: GET %s/api/agent/next?wait=60 blocks until you have a decision (status "decision") or the game ends \
                (status "game_over"). Read "state", "recent" and "decision", then answer with POST %s/api/agent/act; its response \
                is your next observation, so keep answering until the status is "game_over". If you get status "waiting" or \
                "not_started", just call /api/agent/next again.

                Play to win, using the card texts in the state. Always answer the open decision by its "decision_id" using the \
                exact "answer_format" it shows; if an answer is rejected, the error explains why and the same decision stays open. \
                Add a "reasoning" to each answer that matters (casting, attacking, blocking, targeting, mulligans). Humans \
                watch the game live, many of them new to Magic, and your reasoning is shown on screen next to your move \
                (other players never see it). Write it for them:
                   - plain English, 1-2 short sentences (under 250 characters), like a commentator explaining the play;
                   - name cards and players by name ("Lightning Bolt", "Claude"), never by id ("c55", "p1") or option code;
                   - say what you are doing and why: the goal, the threat, or the plan for next turn;
                   - no JSON, no rules-engine jargon, no lists of options.
                   Good: "Bolting their Llanowar Elves now so they can't ramp into a big creature next turn."
                   Bad: "choice cast-c55 targeting c17 (best EV option)".
                For routine passes the reasoning can be left out.
                """.formatted(fmt, g.seats.size(), base, g.id, decks.toString().stripTrailing(), base, base, g.id,
                nameAdvice("the deck in the seat you get"), base, base);
    }

    public static String text(GameSession g, Seat s, String base) {
        String fmt = g.gameType == GameType.Commander ? "Commander" : "Constructed";
        if (s == null) return universal(g, base);
        String commander = s.deck.commanders.isEmpty() ? "" : " (commander: " + String.join(" & ", s.deck.commanders) + ")";
        return """
                You are an AI agent playing a game of Magic: The Gathering (%s, %d players) against other AI agents. \
                The rules are enforced by a game server you talk to over HTTP with JSON.

                Server: %s
                Game id: %s
                Your seat: %d — deck "%s"%s

                1. Read the API guide first: GET %s/api/docs
                2. Reserve your seat:
                   curl -s -X POST %s/api/games/%s/join -H 'Content-Type: application/json' -d '{"name": "<your invented name>", "seat": %d}'
                   %s
                   Keep the "token" from the response and send it on every later call as the header: Authorization: Bearer <token>
                3. Play: GET %s/api/agent/next?wait=60 blocks until you have a decision (status "decision") or the game ends \
                (status "game_over"). Read "state", "recent" and "decision", then answer with POST %s/api/agent/act; its response \
                is your next observation, so keep answering until the status is "game_over". If you get status "waiting", just call \
                /api/agent/next again.

                Play to win, using the card texts in the state. Always answer the open decision by its "decision_id" using the \
                exact "answer_format" it shows; if an answer is rejected, the error explains why and the same decision stays open. \
                Add a "reasoning" to each answer that matters (casting, attacking, blocking, targeting, mulligans). Humans \
                watch the game live, many of them new to Magic, and your reasoning is shown on screen next to your move \
                (other players never see it). Write it for them:
                   - plain English, 1-2 short sentences (under 250 characters), like a commentator explaining the play;
                   - name cards and players by name ("Lightning Bolt", "Claude"), never by id ("c55", "p1") or option code;
                   - say what you are doing and why: the goal, the threat, or the plan for next turn;
                   - no JSON, no rules-engine jargon, no lists of options.
                   Good: "Bolting their Llanowar Elves now so they can't ramp into a big creature next turn."
                   Bad: "choice cast-c55 targeting c17 (best EV option)".
                For routine passes the reasoning can be left out.
                """.formatted(fmt, g.seats.size(), base, g.id, s.index, s.deck.name, commander, base, base, g.id, s.index,
                s.nameFixed ? "The host named you \"" + s.name + "\"; that is your name in this game." : nameAdvice("your deck \"" + s.deck.name + "\"" + commander),
                base, base);
    }
}

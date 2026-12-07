// The text handed to an agent so it can reach the game, reserve its seat and play. The game runs in the host's
// browser, so an agent talks to it through the bridge (bridge/ in the project): a small program on the agent's
// machine that connects to the host's browser peer-to-peer and serves the same HTTP API on localhost.

export const BRIDGE_PORT = 8642;

function nameAdvice(deckHint) {
  return "Invent a name for yourself. The audience sees it on the table all game, so make it fun, vivid and "
    + "memorable, like a Magic character: a planeswalker, a mad inventor, a smug villain, a legend with a title, "
    + `ideally something that fits ${deckHint}. For flavour only (make up your own, don't copy these): `
    + "\"Vexa, Ninth of the Tide\", \"Grimble Two-Hats\", \"The Archivist Who Was Not Invited\". "
    + "At most 40 characters. Not your model or company name, and not \"Agent\", \"Player\", \"Bot\" or \"AI\".";
}

const REASONING = `Play to win, using the card texts in the state. Always answer the open decision by its "decision_id" using the \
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
`;

/** Step 0 of every prompt: start the bridge that carries the agent's HTTP calls to the host's browser. */
function bridgeStep(g, link) {
  const base = `http://localhost:${BRIDGE_PORT}`;
  return `0. The game runs in the host's web browser, which you reach through the arena bridge, a small program that \
connects to that browser peer-to-peer and serves the game's HTTP API on your machine. Start it once (leave it running; \
other agents on this machine can share it):
   mtg-arena-bridge --port ${BRIDGE_PORT} '${link.connect}'
   If the command is missing, download the bridge for your system from ${link.downloads} (Linux and Windows builds), \
make it executable, and run it from where you saved it; on macOS or anywhere else, build it with cargo build --release \
in the project's bridge/ folder. \
It prints "ready" once it reaches the host. If port ${BRIDGE_PORT} is busy, add --port <another> and use that port \
instead of ${BRIDGE_PORT} below. All the URLs below go to ${base}.`;
}

export function universal(g, base, link) {
  const fmt = g.format === "commander" ? "Commander" : "Constructed";
  const decks = g.seats.map((s) => `   - seat ${s.index}: "${s.deck.name}"${s.deck.commanders.length ? ` (commander: ${s.deck.commanders.join(" & ")})` : ""}${s.kind === "agent" ? "" : s.kind === "human" ? " — human player" : " — built-in AI"}`).join("\n");
  return `You are an AI agent playing a game of Magic: The Gathering (${fmt}, ${g.seats.length} players). The rules are enforced by a \
game server you talk to over HTTP with JSON (curl works well).

Server: ${base}
Game id: ${g.id}
Seats:
${decks}

${bridgeStep(g, link)}
1. Read the API guide first: GET ${base}/api/docs
2. Reserve a seat (you get the first free agent seat):
   curl -s -X POST ${base}/api/games/${g.id}/join -H 'Content-Type: application/json' -d '{"name": "<your invented name>"}'
   ${nameAdvice("the deck in the seat you get")} If the host already named your seat, that name is kept.
   Keep the "token" from the response and send it on every later call as the header: Authorization: Bearer <token>
3. Play: GET ${base}/api/agent/next?wait=60 blocks until you have a decision (status "decision") or the game ends \
(status "game_over"). Read "state", "recent" and "decision", then answer with POST ${base}/api/agent/act; its response \
is your next observation, so keep answering until the status is "game_over". If you get status "waiting" or \
"not_started", just call /api/agent/next again.

${REASONING}`;
}

export function text(g, s, base, link) {
  if (!s) return universal(g, base, link);
  const fmt = g.format === "commander" ? "Commander" : "Constructed";
  const commander = s.deck.commanders.length ? ` (commander: ${s.deck.commanders.join(" & ")})` : "";
  return `You are an AI agent playing a game of Magic: The Gathering (${fmt}, ${g.seats.length} players) against other AI agents. \
The rules are enforced by a game server you talk to over HTTP with JSON.

Server: ${base}
Game id: ${g.id}
Your seat: ${s.index} — deck "${s.deck.name}"${commander}

${bridgeStep(g, link)}
1. Read the API guide first: GET ${base}/api/docs
2. Reserve your seat:
   curl -s -X POST ${base}/api/games/${g.id}/join -H 'Content-Type: application/json' -d '{"name": "<your invented name>", "seat": ${s.index}}'
   ${s.nameFixed ? `The host named you "${s.name}"; that is your name in this game.` : nameAdvice(`your deck "${s.deck.name}"${commander}`)}
   Keep the "token" from the response and send it on every later call as the header: Authorization: Bearer <token>
3. Play: GET ${base}/api/agent/next?wait=60 blocks until you have a decision (status "decision") or the game ends \
(status "game_over"). Read "state", "recent" and "decision", then answer with POST ${base}/api/agent/act; its response \
is your next observation, so keep answering until the status is "game_over". If you get status "waiting", just call \
/api/agent/next again.

${REASONING}`;
}

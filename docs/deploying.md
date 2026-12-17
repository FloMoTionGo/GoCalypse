# Deploying GoCalypse

[Back to the README](../README.md)

Live at `wss://gocalypse.fly.dev`. Deploys to [Fly.io](https://fly.io) via
the included `Dockerfile` and `fly.toml` (`fly deploy` from `server/`).
One machine is kept running (`min_machines_running = 1`, about $2/month):
letting Fly autostop an idle machine dropped players sitting in a lobby.

**Abuse limits** (`src/util/limits.ts`): one address may hold 16 live tables
and 32 sockets, and make 32 matchmake calls inside 15 seconds; a refused join
says why. One client may send 20 messages a second (a burst of 40); past that,
messages are dropped and the first drop is answered with a notice. The caps
are read once at start from `GOCALYPSE_MAX_ROOMS_PER_IP`,
`GOCALYPSE_MAX_SOCKETS_PER_IP` and `GOCALYPSE_MAX_RESERVATIONS_PER_IP`
(`fly.toml [env]` to change them without a code change). `/rejoin` takes ten
calls a minute per address (429 with `Retry-After` beyond that) and finds a
seat by an index the rooms keep, not by a scan. Behind Fly the address is
`Fly-Client-IP`, the one header a client cannot write (`src/util/net.ts`).

**E-mail turn notices** (`src/mail/`) are off unless the server's environment
turns them on. They tell the player of a correspondence table, by e-mail, that
it is their turn, when they asked for it (double opt-in, one short mail at most
every 6 hours per seat and table, a stop link in every mail) and have no page
open at that table. The address is kept only in `DATA_DIR/notices.json`
(owner-only), never in snapshots or replays, and is deleted when the player
stops, gives up the seat, the game ends, or the table closes.

| variable | meaning |
|---|---|
| `GOCALYPSE_MAIL` | `off` (default), `outbox` (one JSON line per mail in `DATA_DIR/outbox.jsonl`: for trying it out) or `resend` |
| `GOCALYPSE_MAIL_KEY` | the Resend API key (resend) |
| `GOCALYPSE_MAIL_FROM` | the sender, `GoCalypse <noreply@a-domain-you-own>`: the domain needs SPF and DKIM records at the provider, which `fly.dev` and `github.io` cannot have (resend) |
| `GOCALYPSE_PUBLIC_URL` | where the game page lives; the mail's table link is this plus `#table=<id>` (resend: required) |
| `GOCALYPSE_SERVER_URL` | where the server is reached from outside, for the confirm and stop links; default `https://$FLY_APP_NAME.fly.dev` |
| `GOCALYPSE_MAIL_DAILY_CAP` | mails a day over everybody, default 100 |

A resend setup missing its key, sender or public URL stays off and the start-up
log says which. Put the key in `fly secrets set`, not in `fly.toml`. Nothing
is sent unless a player asks for it at a table.

The image is `node:24-alpine`, installed with `npm ci` from the lockfile. It
starts as root only to make the data volume the `node` user's, then the
server drops to `node` before it opens a port (`RUN_AS=node` in the
Dockerfile; `src/util/privileges.ts`). Without `RUN_AS`, as locally and in
the tests, it runs as whoever started it.

**Single instance only.** Room state lives in each machine's memory with no
shared backend (Redis, etc), so a client's WebSocket must land on the same
machine that reserved its seat. Fly's default HA behavior spins up a second
machine on the first deploy from zero, which breaks this ("seat reservation
expired" errors) — after a from-scratch deploy, run
`fly scale count 1 -a gocalypse` once. Redeploys to existing machines
(`fly deploy`) are unaffected.

The client (`web/`) deploys to GitHub Pages via
`.github/workflows/pages.yml`, which publishes on every push to `master`
that touches `web/`. GitHub Pages requires a public repo on the free plan,
which is why this repo is public.

## Saved games

**Removing a game:** on the machine that holds the data,
`DATA_DIR=/data node build/tools/forgetGame.js <game id>` deletes it (the id
is the one in the replay's URL and in `GET /history`). A server that is
running keeps the game in its list until its next restart.

**Test noise is not kept:** a game from a debug table, or one nobody human
played (every seat filled by the server; a person who left before the end
still played), is never saved and never teaches the
haiku where the board is quiet. Games saved before this rule are cleared with
`DATA_DIR=/data node build/tools/purgeHistory.js --dry-run` (lists what would
go and why), then without `--dry-run`; `--any-bot` also drops the games where
only some seats were bots. Same restart note as above.

**Short games are not kept:** a game of fewer than 50 turns, counted across the
whole table (`HISTORY_MIN_TURNS`), is never saved. Games saved before this rule
are cleared with the same tool and `--short` instead of `--any-bot`, which
removes those games and nothing else.

## Outside bots

A program can play at a table over plain HTTP (`/api/v1`, bearer token; the
reference is `tasks/2026-12-01_bot-api/API.md`). It joins a correspondence table
a person opened (a private one, by the room id they give it; a public one it
finds on the home screen's list, `GET /tables`, `POST /api/v1/games/<id>/join`).
The table's creator, the first person seated, can send it away with the "Kick"
button on its plate while the table waits and in the first rounds of the game
(see [rules.md](rules.md#playing-with-bots)); its seat then stands open for a
person (`kind: "open"` in the API), and it cannot sit down at that table again
(`403 kicked`).
It can also open a table of its own: `POST /api/v1/games` makes a public correspondence table with
the bot and up to two different, randomly drawn server bots seated and a seat
free for whoever finds it on the home screen (the fourth seat starts the game).
A `size` or `scoring` the request leaves out is drawn at random: the lobby's
board sizes, "?" (14 to 18) included, and the three scoring modes. `"size": "?"`
asks for the ? table outright, a board of 14 to 18 lines the server draws, in the
? quick-join pool.
A bot keeps at most four such tables waiting and sits at eight unfinished games
in all; an unfilled table closes after three days, and the bot opens another.

Tokens are made by hand on the machine that holds the data, never over HTTP:

    fly ssh console -a gocalypse
    cd /app
    DATA_DIR=/data node build/tools/botToken.js create <name>   # prints the token ONCE
    DATA_DIR=/data node build/tools/botToken.js list
    DATA_DIR=/data node build/tools/botToken.js disable <name>  # refused from the next call
    DATA_DIR=/data node build/tools/botToken.js enable <name>
    DATA_DIR=/data node build/tools/botToken.js rotate <name>   # new token, old one dead

`/data/bots.json` keeps each bot's name, id and the SHA-256 of its token, never
the token itself; it goes with the volume like the saved games. The running
server reads it on every call, so no restart is needed. A disabled bot keeps
the seats it already holds and cannot move in them, so those tables wait on it
(no sweep is built; the idle close of correspondence tables still applies).
Each token gets 60 calls a minute; a bad token gets 401, and twenty of those a
minute from one address get 429.

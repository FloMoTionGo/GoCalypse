import { test } from "node:test";
import assert from "node:assert/strict";
import { RECRUIT_IDS } from "../bots/styles";
import { fakeClient, makeRoom } from "./room.testkit";
import { botOf, uid } from "./outside.testkit";

// An outside bot that opens its own table (tasks/2026-12-14_bot-opens-tables): a PUBLIC correspondence
// table the API makes for the bot. The bot sits down at it, the server seats up to two different bots
// beside it, and the free seat is for whoever finds the table on the home screen: the fourth seat
// starts the game. The room's side of POST /api/v1/games; the route's side is api/routesOpen.test.ts
// and a real server is tests/integration/botopens.test.mjs.

/** A public 13x13 correspondence table nobody sits at yet, as the API's createRoom leaves it. */
const hostedRoom = (size = 13) => makeRoom({ roomName: "go_corr", size });
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const kinds = (room: any) => room.seats() as (string | null)[];
const serverBots = (room: any) => kinds(room).filter((s) => typeof s === "string" && s.startsWith("bot:") && s !== "bot:outside") as string[];

test("outside host: a bot that opens a table sits at it with two different server bots, one seat stays free, and the table is public correspondence", () => {
  const room = hostedRoom();
  const bot = botOf();
  assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
  assert.equal(room.state.status, "waiting");
  assert.equal(room.state.private, false, "a visitor must be able to find it");
  assert.equal(room.state.pace, "correspondence");
  assert.equal(room.state.players.length, 3);
  assert.equal(room.outsideSeatFor(bot.id)?.name, "ClaudeGoing");
  const seats = kinds(room);
  assert.equal(seats.filter((s) => s === "bot:outside").length, 1);
  assert.equal(seats.filter((s) => s === null).length, 1, "the fourth seat is the visitor's");
  const bots = serverBots(room);
  assert.equal(bots.length, 2);
  assert.equal(new Set(bots).size, 2, `two different bots, not ${bots}`);
  for (const id of bots) assert.ok(RECRUIT_IDS.includes(id.slice("bot:".length)), `${id} is one of the bots the lobby offers`);
});

test("outside host: the table the bot opened takes no second outside bot, which only joins an invitation", () => {
  const room = hostedRoom();
  assert.equal(room.seatOutsideHost(botOf(), { bots: 2 }), null);
  const other = botOf("Rival");
  assert.equal(room.seatOutside(other)?.code, "not_found", "a public table is nobody's invitation");
  assert.equal(room.state.players.length, 3);
});

test("outside host: twelve tables do not all draw the same two bots", () => {
  const pairs = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const room = hostedRoom();
    assert.equal(room.seatOutsideHost(botOf(), { bots: 2 }), null);
    pairs.add(serverBots(room).sort().join("+"));
  }
  assert.ok(pairs.size > 1, `the same pair every time: ${[...pairs]}`);
});

test("outside host: the bot asks for 0, 1 or 2 server bots, and a number that would fill the table is refused and seats nobody", () => {
  for (const [bots, seated] of [[0, 1], [1, 2], [2, 3]] as const) {
    const room = hostedRoom();
    assert.equal(room.seatOutsideHost(botOf(), { bots }), null, `bots: ${bots}`);
    assert.equal(room.state.players.length, seated, `bots: ${bots}`);
    assert.equal(serverBots(room).length, bots);
  }
  for (const bad of [3, 4, -1, 1.5, "2", null, undefined, NaN]) {
    const room = hostedRoom();
    const refused = room.seatOutsideHost(botOf(), { bots: bad });
    assert.equal(refused?.code, "bad_request", `bots: ${String(bad)}`);
    assert.equal(room.state.players.length, 0, `bots: ${String(bad)} seated nobody`);
  }
});

test("outside host: a table the bot opened is not closed as unclaimed after its minute, and closes unfilled after three days", () => {
  const room = hostedRoom();
  assert.equal(room.seatOutsideHost(botOf(), { bots: 2 }), null);
  const opened = room.openedAt;
  room.closeIfIdle(opened + 2 * MINUTE);
  room.closeIfIdle(opened + DAY);
  assert.equal(room.disconnects, 0, "it waits for its visitor");
  room.closeIfIdle(opened + 3 * DAY + 1);
  assert.equal(room.disconnects, 1, "and does not wait for ever: the bot opens another");
});

test("outside host: the fourth seat is the visitor's: sitting down starts the game, and the bot's view of it says playing with four seats", () => {
  const room = hostedRoom();
  const bot = botOf();
  assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
  const waiting = room.outsideGame(bot.id, false);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.private, false);
  room.onJoin(fakeClient("visitor"), { name: "Visitor", playerKey: uid("visitor") });
  assert.equal(room.state.status, "playing");
  const view = room.outsideGame(bot.id, true);
  assert.equal(view.status, "playing");
  assert.deepEqual(view.players.map((p: any) => p.kind).sort(), ["bot", "bot", "outside_bot", "person"]);
});

test("outside host: the bot giving up its seat at its own waiting table closes the table", () => {
  const room = hostedRoom();
  const bot = botOf();
  assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
  assert.deepEqual(room.outsideMove(bot.id, { action: "resign" }), { ok: true });
  assert.equal(room.disconnects, 1, "nobody holds a table of server bots");
});

test("outside host: a bot keeps at most four tables of its own waiting, and a table that started frees one of the four", () => {
  const bot = botOf();
  const mine = [0, 1, 2, 3].map(() => {
    const room = hostedRoom();
    assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
    return room;
  });
  const fifth = hostedRoom();
  const refused = fifth.seatOutsideHost(bot, { bots: 2 });
  assert.equal(refused?.code, "too_many_open");
  assert.match(refused.message, /4/);
  assert.equal(fifth.state.players.length, 0, "nothing was seated");
  mine[0].onJoin(fakeClient("visitor"), { name: "Visitor", playerKey: uid("visitor") });
  assert.equal(mine[0].state.status, "playing");
  const again = hostedRoom();
  assert.equal(again.seatOutsideHost(bot, { bots: 2 }), null, "the started table no longer waits");
});

test("outside host: eight unfinished games are the most a bot sits at, tables it opened included, and that is said before the four-table limit", () => {
  const bot = botOf();
  const open = () => {
    const room = hostedRoom();
    assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
    return room;
  };
  for (let i = 0; i < 4; i++) open().onJoin(fakeClient(`v${i}`), { name: `V${i}`, playerKey: uid("v") }); // four games under way
  for (let i = 0; i < 4; i++) open(); // and four waiting
  const ninth = hostedRoom();
  assert.equal(ninth.seatOutsideHost(bot, { bots: 2 })?.code, "too_many_games");
  assert.equal(ninth.state.players.length, 0);
});

test("outside host: only a correspondence table can be opened this way", () => {
  const live = makeRoom({ roomName: "go_custom", size: 13 });
  assert.equal(live.seatOutsideHost(botOf(), { bots: 2 })?.code, "not_found");
  assert.equal(live.state.players.length, 0);
});

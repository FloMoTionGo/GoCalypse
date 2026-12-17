import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { DATA_DIR, makeRoom } from "./room.testkit";
import { botOf, peopleAt } from "./outside.testkit";
import { queueRestore, Snapshot } from "../state/persist";
// Read at run time: these names arrive with the feature, and the file has to compile before it.
const { gamesForOutsideBot } = require("./GoRoom") as any;

// An outside bot that joins a table a player opened (tasks/2026-12-14_bot-joins-tables): any waiting
// PUBLIC correspondence table with a person at it takes the bot, and the table's creator (the first
// person seated) may send it away again, for good. The room's side of POST /api/v1/games/<id>/join on a
// public table and of the page's "Kick" button; the HTTP side is tests/integration/botjoins.test.mjs.

/** A public 13x13 correspondence table with these people at it, as a player's "Play by correspondence" leaves it. */
function publicTable(ids: string[] = ["a"]) {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const { clients, keys } = peopleAt(room, ids);
  return { room, clients, keys };
}

const sentAway = (room: any, from: any, bot: { id: string }) => {
  const seat = room.outsideSeatFor(bot.id);
  room.handleKickOutside(from, { color: seat.color });
  return seat;
};

test("outside join: a bot sits down at a public correspondence table a player opened, and it shows there as an outside bot", () => {
  const { room } = publicTable(["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  assert.equal(room.state.players.length, 2);
  assert.equal(room.state.private, false);
  assert.equal(room.outsideSeatFor(bot.id)?.name, "ClaudeGoing");
  const seats: (string | null)[] = room.seats();
  assert.equal(seats.filter((x) => x === "p").length, 1);
  assert.equal(seats.filter((x) => x === "bot:outside").length, 1);
  assert.equal(seats.filter((x) => x === null).length, 2);
  assert.match(room.state.lastEvent, /ClaudeGoing joined as player \d/);
  assert.equal(room.state.status, "waiting", "two of four seats: the table goes on waiting for players");
  assert.deepEqual(gamesForOutsideBot(bot.id).map((g: any) => g.room), [room]);
});

test("outside join: a public table nobody has sat down at, and one the bot itself opened, are not joined", () => {
  const empty = makeRoom({ roomName: "go_corr", size: 13 });
  const refused = empty.seatOutside(botOf());
  assert.equal(refused?.code, "table_closed", "a table with no person is nobody's");
  assert.equal(empty.state.players.length, 0);

  const hosted = makeRoom({ roomName: "go_corr", size: 13 });
  assert.equal(hosted.seatOutsideHost(botOf(), { bots: 1 }), null);
  const refusedTwin = hosted.seatOutside(botOf("Rival"));
  assert.equal(refusedTwin?.code, "not_found", "a table another bot opened is not for an outside bot to join");
  assert.equal(hosted.state.players.length, 2);
});

test("outside join: a live table is still not joined, and a table that has started or is over says it is closed", () => {
  const live = makeRoom({ size: 13 });
  peopleAt(live, ["a"]);
  assert.equal(live.seatOutside(botOf())?.code, "not_found");
  const started = makeRoom({ roomName: "go_corr", size: 13 });
  peopleAt(started, ["a", "b", "c", "d"]);
  assert.equal(started.seatOutside(botOf())?.code, "table_closed");
});

test("outside join: the creator, the first person seated, sends the bot away: the seat is free again and the table stays", () => {
  const { room, clients } = publicTable(["a", "b"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  const seat = room.outsideSeatFor(bot.id);
  room.handleKickOutside(clients[0], { color: seat.color });
  assert.equal(room.outsideSeatFor(bot.id), undefined, "it is no longer the bot's seat");
  assert.equal(room.state.players.length, 2, "the two people are left");
  assert.ok(!room.seats().includes("bot:outside"));
  assert.match(room.state.lastEvent, /ClaudeGoing was sent away/);
  assert.deepEqual(gamesForOutsideBot(bot.id), [], "it is not at the table any more: its list and its calls say so");
  assert.equal(room.disconnects, 0, "the table is not closed: two people are still waiting at it");
});

test("outside join: a bot that was sent away cannot sit down at that table again, and says why", () => {
  const { room, clients } = publicTable(["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  sentAway(room, clients[0], bot);
  const again = room.seatOutside(bot);
  assert.equal(again?.code, "kicked");
  assert.ok(typeof again.message === "string" && again.message.length > 0);
  assert.equal(room.state.players.length, 1, "nobody sat down");
  const other = botOf("Other");
  assert.equal(room.seatOutside(other), null, "another bot is another matter: only this one was sent away");
});

test("outside join: only the creator can send the bot away: a second person's request changes nothing", () => {
  const { room, clients } = publicTable(["a", "b"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  const seat = room.outsideSeatFor(bot.id);
  room.handleKickOutside(clients[1], { color: seat.color });
  assert.equal(room.outsideSeatFor(bot.id), seat, "still seated");
  assert.equal(room.state.players.length, 3);
  assert.equal(room.seatOutside(bot)?.code, "already_seated", "and not sent away: it is not banned");
});

test("outside join: when the creator gives up the seat the next person at the table can send the bot away", () => {
  const { room, clients } = publicTable(["a", "b"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  const seat = room.outsideSeatFor(bot.id);
  room.handleGiveUpSeat(clients[0]);
  room.handleKickOutside(clients[1], { color: seat.color });
  assert.equal(room.outsideSeatFor(bot.id), undefined);
  assert.equal(room.seatOutside(bot)?.code, "kicked");
});

test("outside join: the request only ever reaches a bot's seat: a person's, a missing one or a nonsense colour stay as they are, a server bot's is sent away", () => {
  const { room, clients } = publicTable(["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  room.handleAddBots(clients[0], { ids: ["pure"] });
  assert.equal(room.state.status, "waiting");
  const before = room.state.players.length;
  const person = room.state.players.find((p: any) => p.sessionId === "a");
  const server = room.state.players.find((p: any) => p.bot);
  for (const message of [{ color: person.color }, { color: 9 }, { color: "1" }, {}, null, undefined, "x"]) {
    room.handleKickOutside(clients[0], message as any);
  }
  assert.equal(room.state.players.length, before);
  assert.ok(room.outsideSeatFor(bot.id), "the bot is still seated");
  assert.ok(person && room.state.players.includes(person));
  room.handleKickOutside(clients[0], { color: server.color });
  assert.equal(room.state.players.length, before - 1, "a server bot's seat is a bot's seat too");
  assert.ok(!room.state.players.includes(server));
});

test("outside join: sent away in a game under way, the seat stands open, and the bot is out", () => {
  const { room, clients } = publicTable(["a", "b"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  room.handleAddBots(clients[0], { ids: ["pure"] });
  assert.equal(room.state.status, "playing");
  const seat = sentAway(room, clients[0], bot);
  assert.equal(seat.bot, false, "nobody plays it");
  assert.match(seat.sessionId, /^open:/);
  assert.equal(room.outsideSeatFor(bot.id), undefined);
  assert.deepEqual(gamesForOutsideBot(bot.id), []);
  assert.match(room.state.lastEvent, /ClaudeGoing was sent away/);
  assert.equal(room.seatOutside(bot)?.code, "kicked");
});

test("outside join: that the bot was sent away is saved with the table, so a restart does not let it back", () => {
  const { room, clients } = publicTable(["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  sentAway(room, clients[0], bot);
  room.dirty = true;
  room.saveSnapshot();
  const file = path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);
  const snap: Snapshot & { kicked?: string[] } = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(snap.kicked, [bot.id]);
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  assert.equal(back.seatOutside(bot)?.code, "kicked");
});

test("outside join: a game the bot joined is not one it opened, a game it opened is, and that is saved over a restart too", () => {
  const { room } = publicTable(["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  assert.equal(room.outsideGame(bot.id, false).opened, false);

  const hosted = makeRoom({ roomName: "go_corr", size: 13 });
  const owner = botOf("Host");
  assert.equal(hosted.seatOutsideHost(owner, { bots: 2 }), null);
  assert.equal(hosted.outsideGame(owner.id, false).opened, true);
  peopleAt(hosted, ["visitor"]);
  assert.equal(hosted.state.status, "playing");
  hosted.dirty = true;
  hosted.saveSnapshot();
  const file = path.join(DATA_DIR!, "rooms", `${hosted.roomId}.json`);
  const snap: Snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  assert.equal(back.outsideGame(owner.id, false).opened, true, "still the bot's own table after a restart");
});

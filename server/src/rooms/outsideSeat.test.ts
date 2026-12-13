import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { DATA_DIR, fakeClient, makeRoom, playerOf } from "./room.testkit";
import { botOf, giveTurn, newBotId, outsideTable, peopleAt, uid } from "./outside.testkit";
import { queueRestore, Snapshot } from "../state/persist";
// Read at run time: these names arrive with the feature, and the file has to compile before it.
const { CORRESPONDENCE_SEATS_PER_KEY, findRoomForKey, gamesForOutsideBot, tablesForKey } = require("./GoRoom") as any;

// Outside bots (tasks/2026-12-01_bot-api): a program on the other side of the HTTP API holds a seat
// with no socket. The seat is the bot's by its bot id (made into a secret seat key); it shows as
// an outside bot, never as a person; and it counts like any seat. These are the room's side of the
// API's join, move and resign.

test("outside seat: a bot takes a seat at a private correspondence table, marked as an outside bot, and the table's seats say so", () => {
  const { room, bot, seat, refused } = outsideTable({ humans: 1 });
  assert.equal(refused, null);
  assert.equal(room.state.players.length, 2);
  assert.ok(seat, "the room knows the bot's seat by its id");
  assert.ok(seat.sessionId.startsWith("api:"), "a session id no socket can hold, and the mark of an outside seat");
  assert.equal(seat.name, "ClaudeGoing");
  assert.equal(seat.bot, false, "the room plays nothing for it: it is polled");
  assert.equal(seat.connected, true, "never shown as away");
  assert.match(room.state.lastEvent, /ClaudeGoing joined as player \d/);
  assert.ok(room.seats().includes("bot:outside"), "the table's listing shows a bot, never a person");
  assert.equal(room.seats().filter((s: string | null) => s === "p").length, 1, "one person, the opener");
  assert.deepEqual(gamesForOutsideBot(bot.id).map((g: any) => g.room), [room]);
  assert.equal(gamesForOutsideBot(bot.id)[0].seat, seat);

  const twin = { id: newBotId(), name: "ClaudeGoing" };
  assert.equal(room.seatOutside(twin), null);
  assert.equal(room.outsideSeatFor(twin.id).name, "ClaudeGoing 2", "two of a name are told apart, as at any table");
});

test("outside seat: only a waiting private correspondence table seats an outside bot, not a public one, a live one, one under way or one that is over", () => {
  const bot = botOf();
  const publicSlow = makeRoom({ roomName: "go_corr", size: 9 });
  peopleAt(publicSlow, ["a"]);
  const privateLive = makeRoom({ private: true, size: 9 });
  peopleAt(privateLive, ["a"]);
  const started = makeRoom({ roomName: "go_corr", private: true, size: 9 });
  peopleAt(started, ["a", "b", "c", "d"]);
  const over = makeRoom({ roomName: "go_corr", private: true, size: 9 });
  peopleAt(over, ["a", "b", "c", "d"]);
  over.finishGame();
  const results = [publicSlow, privateLive, started, over].map((room) => ({ room, refused: room.seatOutside(bot) }));
  assert.deepEqual(results.map((r) => r.refused?.code), ["not_found", "not_found", "table_closed", "table_closed"]);
  for (const { room, refused } of results) {
    assert.ok(typeof refused.message === "string" && refused.message.length > 0, "says why");
    assert.ok(!room.state.players.some((p: any) => p.sessionId.startsWith("api:")), "and seated nobody");
  }
  assert.deepEqual(gamesForOutsideBot(bot.id), []);
});

test("outside seat: the bot's seat is the fourth and starts the table under the usual rules", () => {
  const { room, seat, refused } = outsideTable({ humans: 3 });
  assert.equal(refused, null);
  assert.equal(room.state.players.length, 4);
  assert.equal(room.state.status, "playing", "the last seat starts the game, whoever takes it");
  assert.ok([0, 5, 10, 15].includes(seat.fireflies), "it gets its place's fireflies in the turn order like any seat");
  assert.ok([1, 2, 3, 4].includes(seat.color));
  assert.equal(new Set(room.state.players.map((p: any) => p.color)).size, 4, "four colours, each once");
});

test("outside seat: a browser's key can never open an outside bot's seat, whatever key it sends", () => {
  const { room, bot, seat } = outsideTable({ humans: 2 });
  const real = room.seatKeys.get(seat.color);
  assert.ok(typeof real === "string" && real.length > 0, "the room keeps a secret key for the seat");
  assert.equal(room.seatFor(real), undefined, "a socket's rejoin finds no seat under it");
  assert.equal(findRoomForKey(real), undefined, "nor does /rejoin");
  assert.deepEqual(tablesForKey(real), [], "nor does /my-tables");

  const sneak = fakeClient("sneak");
  assert.throws(() => room.onJoin(sneak, { name: "sneak", playerKey: real }), /can't keep a seat/i, "the outside keys are not for browsers: a correspondence seat needs a key of its own");
  assert.throws(() => room.onJoin(sneak, { name: "sneak", playerKey: `api:${bot.id}` }), /can't keep a seat/i);
  assert.equal(room.state.players.length, 3, "nobody was seated");
  assert.ok(seat.sessionId.startsWith("api:"), "and the seat is still the bot's");

  room.onJoin(fakeClient("fourth"), { name: "fourth", playerKey: uid("fourth") });
  assert.equal(room.state.status, "playing");
  assert.throws(() => room.onJoin(sneak, { name: "sneak", playerKey: real }), /full|can't keep a seat/i, "and once it has started, no key brings anyone in");
});

test("outside seat: a bot sits once at a table, and at most eight correspondence games at a time", () => {
  const bot = botOf();
  const rooms: any[] = [];
  for (let i = 0; i < CORRESPONDENCE_SEATS_PER_KEY; i++) {
    const room = makeRoom({ roomName: "go_corr", private: true, size: 9 });
    peopleAt(room, ["a"]);
    assert.equal(room.seatOutside(bot), null, `game ${i + 1}`);
    rooms.push(room);
  }
  assert.equal(CORRESPONDENCE_SEATS_PER_KEY, 8);
  assert.equal(gamesForOutsideBot(bot.id).length, 8);
  assert.equal(rooms[0].seatOutside(bot)?.code, "already_seated", "not twice at one table");
  const ninth = makeRoom({ roomName: "go_corr", private: true, size: 9 });
  peopleAt(ninth, ["a"]);
  assert.equal(ninth.seatOutside(bot)?.code, "too_many_games");
  assert.equal(rooms[0].outsideMove(bot.id, { action: "resign" }).ok, true, "giving up a seat");
  assert.equal(ninth.seatOutside(bot), null, "makes room for another game");
  assert.equal(gamesForOutsideBot(bot.id).length, 8);
});

test("outside seat: resigning hands a game under way to a lantern keeper, and frees a seat at a table still waiting", () => {
  const waiting = outsideTable({ humans: 1 });
  assert.equal(waiting.room.outsideMove(waiting.bot.id, { action: "resign" }).ok, true);
  assert.equal(waiting.room.state.players.length, 1, "the seat is free again");
  assert.equal(waiting.room.outsideSeatFor(waiting.bot.id), undefined);
  assert.deepEqual(gamesForOutsideBot(waiting.bot.id), []);
  assert.equal(waiting.room.disconnects, 0, "the opener is still there: the table stays");

  const { room, bot, seat } = outsideTable();
  const result = room.outsideMove(bot.id, { action: "resign" });
  assert.equal(result.ok, true);
  assert.equal(seat.bot, true, "a keeper plays the seat from here on, as for a person who leaves");
  assert.match(room.state.lastEvent, /ClaudeGoing left; .* plays the seat/);
  assert.equal(room.outsideSeatFor(bot.id), undefined, "it is no longer the bot's seat");
  assert.equal(room.outsideMove(bot.id, { action: "pass" }).code, "not_found");
});

test("outside seat: an outside seat survives a restart: the restored table still knows its bot, and no keeper takes the seat", () => {
  const { room, bot, seat } = outsideTable();
  room.dirty = true;
  room.saveSnapshot();
  const file = path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);
  const snap: Snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(Object.values(snap.keys).some((k) => typeof k === "string" && k.startsWith("api:")), "the seat key is saved with the game");
  assert.ok(snap.state.players.some((p: any) => typeof p.sessionId === "string" && p.sessionId.startsWith("api:")), "and the seat itself");
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  const again = back.outsideSeatFor(bot.id);
  assert.ok(again, "found by the bot's id");
  assert.equal(again.name, "ClaudeGoing");
  assert.equal(again.color, seat.color);
  assert.equal(again.connected, true, "still not away");
  for (const timer of [...back.clock.delayed]) timer.tick(130_000); // past the two minutes a live game gives
  assert.ok(back.state.players.every((p: any) => !p.bot), "no keeper took any seat");
  assert.ok(gamesForOutsideBot(bot.id).map((g: any) => g.room).includes(back), "the restored table is among the bot's games");
});

test("outside seat: a table with no person left closes, as for bots: an outside bot is nobody to watch", () => {
  const waiting = outsideTable({ humans: 1 });
  waiting.room.handleGiveUpSeat(waiting.clients[0]);
  assert.equal(waiting.room.disconnects, 1, "the opener gave up the seat: only an outside bot is left, and the table closes");

  const room = makeRoom({ roomName: "go_corr", private: true, size: 9 });
  const { clients } = peopleAt(room, ["a"]);
  room.handleAddBots(clients[0], { ids: ["pure", "pure"] });
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  assert.equal(room.state.status, "playing");
  giveTurn(room, room.state.players.find((p: any) => p.bot));
  room.handleGiveUpSeat(clients[0]);
  assert.equal(room.disconnects, 1, "with the last person gone, nothing but bots (the outside one too) is left to play for nobody");
});

test("outside seat: Your tables lists a person's game and names an outside bot on turn as one", () => {
  const { room, clients, keys, seat } = outsideTable();
  giveTurn(room, seat);
  const mine = tablesForKey(keys.a).find((t: any) => t.roomId === room.roomId);
  assert.equal(mine.turn, "ClaudeGoing");
  assert.equal(mine.turnOutside, true, "so the home screen can say outside bot");
  assert.equal(mine.yourTurn, false);
  giveTurn(room, playerOf(room, clients[0]));
  const next = tablesForKey(keys.a).find((t: any) => t.roomId === room.roomId);
  assert.equal(next.turn, "a");
  assert.equal(next.turnOutside, undefined, "a person on turn: no mark");
  assert.equal(next.yourTurn, true);
  assert.equal(room.tableFor(seat).you, "ClaudeGoing", "the bot's own listing names its seat");
});

test("outside seat: the replay record marks the seat as an outside bot, and a game with no person in it is still noise", () => {
  const { noiseOf } = require("../history/store");
  const { room, clients, seat } = outsideTable();
  giveTurn(room, playerOf(room, clients[0]));
  room.handlePass(clients[0]);
  room.finishGame();
  const record = room.recorder.finish(room.state, "finished");
  const mine = record.players.find((p: any) => p.name === "ClaudeGoing");
  assert.equal(mine.outside, true, "named as an outside bot in the record");
  assert.equal(mine.bot, true, "and a bot to a client that knows nothing of outside bots");
  assert.equal(mine.color, seat.color);
  for (const p of record.players.filter((q: any) => q.name !== "ClaudeGoing")) {
    assert.equal(p.outside, undefined);
    assert.equal(p.bot, false);
  }
  assert.equal(noiseOf({ room: "go_corr", players: record.players }), undefined, "three people and a bot: a game worth keeping");
  assert.equal(noiseOf({ room: "go_corr", players: record.players.map((p: any) => ({ ...p, bot: true })) }), "bots");
});

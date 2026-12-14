import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom, notices, seatHumans } from "./room.testkit";

// Moving seats in the waiting room (inbox P6c): the colour of a seat is its place in the turn order, 1 to 4.
// At a hosted table that still waits, the host (moveSeat {from, to}) moves any seat to a free colour, or swaps
// it with the seat that holds the colour. What the room keys by colour follows the seat: the key a returning
// browser sits down by, a bot's kind, and a bot's session id and style.

const hosted = () => makeRoom({ host: true });
const seatOf = (room: any, name: string) => room.state.players.find((p: any) => p.name === name);
const layout = (room: any) => room.state.players.map((p: any) => [p.name, p.color]);
const freeColor = (room: any): number => [1, 2, 3, 4].find((c) => !room.state.players.some((p: any) => p.color === c))!;

test("the host moves a person to a free colour: the seat key and the lobby's seats follow", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"], { a: "key-a-move", b: "key-b-move" });
  const old = seatOf(room, "b").color;
  const free = freeColor(room);
  room.handleMoveSeat(a, { from: old, to: free });
  assert.equal(seatOf(room, "b").color, free);
  assert.equal(room.seatKeys.get(free), "key-b-move");
  assert.equal(room.seatKeys.has(old), false, "the old colour keeps no key");
  assert.equal(room.seats()[old - 1], null);
  assert.equal(room.seats()[free - 1], "p");
  assert.equal(room.state.players.length, 2);
  void b;
});

test("a bot moved to a free colour keeps its kind, its play and its seat's session id", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["shark"] });
  const bot = room.state.players.find((p: any) => p.bot);
  const old = bot.color;
  const free = freeColor(room);
  room.handleMoveSeat(a, { from: old, to: free });
  assert.equal(bot.color, free);
  assert.equal(bot.sessionId, `bot:${free}`);
  assert.equal(room.botIds.get(free), "shark");
  assert.equal(room.botIds.has(old), false);
  assert.equal(room.botStyles.get(`bot:${free}`).name, "Ko");
  assert.equal(room.botStyles.has(`bot:${old}`), false);
  assert.equal(room.seats()[free - 1], "bot:shark");
});

test("moving onto a taken seat swaps the two, a person with a bot and a person with a person", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a", "b"], { a: "key-a-swap", b: "key-b-swap" });
  room.handleAddBots(a, { ids: ["items"] });
  const bot = room.state.players.find((p: any) => p.bot);
  const [ca, cb, cbot] = [seatOf(room, "a").color, seatOf(room, "b").color, bot.color];
  room.handleMoveSeat(a, { from: ca, to: cbot });
  assert.equal(seatOf(room, "a").color, cbot);
  assert.equal(bot.color, ca);
  assert.equal(bot.sessionId, `bot:${ca}`);
  assert.equal(room.botIds.get(ca), "items");
  assert.equal(room.botIds.has(cbot), false, "the bot's kind went with it");
  assert.equal(room.seatKeys.get(cbot), "key-a-swap");
  assert.equal(room.seatKeys.has(ca), false, "a bot has no key");
  room.handleMoveSeat(a, { from: cbot, to: cb });
  assert.equal(seatOf(room, "a").color, cb);
  assert.equal(seatOf(room, "b").color, cbot);
  assert.equal(room.seatKeys.get(cb), "key-a-swap");
  assert.equal(room.seatKeys.get(cbot), "key-b-swap");
  room.handleAddBots(a, { ids: ["pure"] }); // the table is full: the host starts it, and the secrets find their seats
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
  assert.equal(room.seatFor("key-a-swap"), seatOf(room, "a"));
  assert.equal(room.seatFor("key-b-swap"), seatOf(room, "b"));
});

test("the host may move their own seat and stays the host", () => {
  const room = hosted();
  const [a, b, c, d] = seatHumans(room);
  const mine = seatOf(room, "a").color;
  room.handleMoveSeat(a, { from: mine, to: mine === 1 ? 2 : 1 });
  assert.notEqual(seatOf(room, "a").color, mine);
  room.handleStart(b);
  assert.equal(room.state.status, "waiting", "the host is still the first person seated");
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
  void c;
  void d;
});

test("the seats decide who plays first: colour 1 opens the game", () => {
  const room = hosted();
  const [a] = seatHumans(room);
  const d = seatOf(room, "d");
  room.handleMoveSeat(a, { from: d.color, to: 1 });
  assert.equal(d.color, 1);
  room.handleStart(a);
  assert.equal(room.state.players[room.state.turnIndex].name, "d");
  assert.deepEqual(room.state.players.map((p: any) => p.color).sort(), [1, 2, 3, 4], "the four colours are each held once");
});

test("only the host moves seats, only while the table waits, and only between two different colours of 1 to 4", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"]);
  const [ca, cb] = [seatOf(room, "a").color, seatOf(room, "b").color];
  const free = freeColor(room);
  const before = JSON.stringify(layout(room));
  room.handleMoveSeat(b, { from: cb, to: free });
  assert.equal(JSON.stringify(layout(room)), before, "a guest cannot");
  assert.match(notices(b).at(-1) ?? "", /host/i);
  for (const message of [
    { from: ca, to: ca }, { from: free, to: ca }, { from: ca, to: 0 }, { from: ca, to: 5 }, { from: ca, to: "1" }, { from: ca, to: free + 0.5 },
    { from: ca }, { to: free }, {}, null, "x",
  ]) room.handleMoveSeat(a, message);
  assert.equal(JSON.stringify(layout(room)), before, "an empty seat, a colour off the board and nonsense change nothing");
  seatHumans(room, ["c", "d"]);
  room.handleStart(a);
  const started = JSON.stringify(layout(room));
  room.handleMoveSeat(a, { from: seatOf(room, "a").color, to: seatOf(room, "b").color });
  assert.equal(JSON.stringify(layout(room)), started, "a game under way keeps its seats");
});

test("a table without a host has no one to move seats", () => {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  const old = seatOf(room, "a").color;
  room.handleMoveSeat(a, { from: old, to: freeColor(room) });
  assert.equal(seatOf(room, "a").color, old);
});

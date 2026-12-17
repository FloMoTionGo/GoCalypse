import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { at, DATA_DIR, fakeClient, makeRoom, put, seatHumans } from "./room.testkit";
import { botOf, giveTurn, peopleAt, uid } from "./outside.testkit";
import { queueRestore, Snapshot } from "../state/persist";
import { gamesForOutsideBot, tablesForKey } from "./GoRoom";

// Kicking bots at the start of a game (tasks/2026-12-17_kick-bots): the table's creator may send away any
// bot, a server bot or an outside one, while the table waits and for the first rounds of the game: 1 round
// on 9x9, 3 on 13x13, 4 on the "?" sizes, 5 on 19x19, 9 on 25x25. In a game under way the seat stays, open:
// its colour and stones wait for a new player, and the table is back on the home screen.

/** A table with one person and three server bots, so the fourth seat has started the game. */
function botTable(size = 13) {
  const room = makeRoom({ size });
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure", "pure"] });
  return { room, a };
}
const botSeat = (room: any) => room.state.players.find((p: any) => p.bot);
const kick = (room: any, from: any, seat: any) => room.handleKickOutside(from, { color: seat.color });
const isOpen = (seat: any) => seat.sessionId.startsWith("open:");

test("kick bots: a table says up to which turn its bots may be kicked, more rounds on a bigger board", () => {
  for (const [size, rounds] of [[9, 1], [13, 3], [19, 5], [25, 9]]) {
    assert.equal((makeRoom({ size }).state as any).kickUntil, rounds * 4, `${size}x${size}`);
  }
  const drawn: any = makeRoom({ size: 0 }).state;
  assert.ok(drawn.size >= 14 && drawn.size <= 18);
  assert.equal(drawn.kickUntil, 16, "4 rounds on any ? size");
});

test("kick bots: at a table still waiting, the creator kicks a server bot and its seat is free again", () => {
  const room = makeRoom({ size: 13 });
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  kick(room, a, botSeat(room));
  assert.equal(room.state.players.length, 2);
  assert.equal(room.seats().filter((s: unknown) => s === null).length, 2);
  assert.match(room.state.lastEvent, /was sent away/);
  assert.equal(room.maxClients, 3, "matchmaking counts the freed seat again");
});

test("kick bots: kicked in a running game, the seat keeps its colour, stands open, and the table unlocks", () => {
  const { room, a } = botTable();
  assert.equal(room.state.status, "playing");
  assert.equal(room.locked, true);
  const bot = botSeat(room);
  const color = bot.color;
  kick(room, a, bot);
  assert.equal(room.state.players.length, 4, "the colour keeps its place in the turn order");
  assert.ok(isOpen(bot));
  assert.equal(bot.bot, false);
  assert.equal(bot.color, color);
  assert.equal(bot.name, "Open seat");
  assert.equal(room.seats()[color - 1], null);
  assert.equal(room.locked, false);
});

test("kick bots: when the open seat is on turn the game waits there, and nobody plays it", () => {
  const { room, a } = botTable();
  const bot = botSeat(room);
  giveTurn(room, bot);
  kick(room, a, bot);
  assert.ok(isOpen(bot));
  assert.equal(room.botTimer, undefined, "the kicked bot is not still thinking");
  room.runBotTurn();
  room.handlePass(a);
  assert.equal(room.state.turnCount, 0);
  assert.equal(room.state.players[room.state.turnIndex], bot);
});

test("kick bots: the next person to join takes the open seat with its colour, stones and turn, and the table locks again", () => {
  const { room, a } = botTable();
  const bot = botSeat(room);
  const color = bot.color;
  giveTurn(room, bot);
  put(room, 3, 3, color);
  kick(room, a, bot);
  const late = fakeClient("late");
  room.onJoin(late, { name: "Latecomer", playerKey: uid("late") });
  assert.equal(room.state.players.length, 4);
  assert.equal(bot.sessionId, "late");
  assert.equal(bot.name, "Latecomer");
  assert.equal(at(room, 3, 3), color, "the colour's stones stay");
  assert.equal(room.seats()[color - 1], "p");
  assert.equal(room.locked, true);
  room.handleMove(late, { x: 5, y: 5, axis: "base" });
  assert.equal(room.state.turnCount, 1, "and it plays the turn that was waiting");
});

test("kick bots: a player who took an open seat does not become the creator while the creator stays", () => {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const bot = botOf();
  assert.equal(room.seatOutsideHost(bot, { bots: 2 }), null);
  const { clients } = peopleAt(room, ["visitor"]);
  const hostSeat = room.outsideSeatFor(bot.id);
  kick(room, clients[0], hostSeat);
  const late = fakeClient("late");
  room.onJoin(late, { name: "Latecomer", playerKey: uid("late") });
  assert.equal(hostSeat.sessionId, "late", "it sits where the host bot sat, first in the list");
  const other = botSeat(room);
  kick(room, late, other);
  assert.equal(other.bot, true, "the latecomer is not the creator");
  kick(room, clients[0], other);
  assert.ok(isOpen(other), "the visitor still is");
});

test("kick bots: only the creator, and only a bot's seat: other requests change nothing", () => {
  const room = makeRoom({ size: 13 });
  const [a, b] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  const bot = botSeat(room);
  const person = room.state.players.find((p: any) => p.sessionId === "b");
  kick(room, b, bot);
  kick(room, fakeClient("stranger"), bot);
  for (const message of [{ color: person.color }, { color: 9 }, { color: "1" }, {}, null, undefined, "x"]) {
    room.handleKickOutside(a, message as any);
  }
  assert.ok(room.state.players.every((p: any) => !isOpen(p)));
  assert.equal(room.state.players.filter((p: any) => p.bot).length, 2);
  assert.ok(room.state.players.includes(person));
  kick(room, a, bot);
  assert.ok(isOpen(bot), "the creator's request for a bot's seat is the one that counts");
});

test("kick bots: the rounds run out: the fifth turn is too late on 9x9, the thirteenth on 13x13", () => {
  for (const [size, lastTurn] of [[9, 3], [13, 11]]) {
    const { room, a } = botTable(size);
    const bot = botSeat(room);
    room.state.turnCount = lastTurn + 1;
    kick(room, a, bot);
    assert.equal(bot.bot, true, `${size}x${size}: too late`);
    room.state.turnCount = lastTurn;
    kick(room, a, bot);
    assert.ok(isOpen(bot), `${size}x${size}: the last turn that still counts`);
  }
});

test("kick bots: ClaudeGoing kicked in a running game leaves its seat open and cannot come back", () => {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const { clients } = peopleAt(room, ["a", "b"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  room.handleAddBots(clients[0], { ids: ["pure"] });
  assert.equal(room.state.status, "playing");
  const seat = room.outsideSeatFor(bot.id);
  kick(room, clients[0], seat);
  assert.ok(isOpen(seat), "no lantern keeper takes it");
  assert.equal(room.outsideSeatFor(bot.id), undefined);
  assert.deepEqual(gamesForOutsideBot(bot.id), []);
  assert.match(room.state.lastEvent, /ClaudeGoing was sent away/);
  assert.equal(room.seatOutside(bot)?.code, "kicked");
  assert.equal(room.seats()[seat.color - 1], null);
});

test("kick bots: an open seat survives a restart, still open for a person", () => {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const { clients } = peopleAt(room, ["a"]);
  room.handleAddBots(clients[0], { ids: ["pure", "pure", "pure"] });
  kick(room, clients[0], botSeat(room));
  room.dirty = true;
  room.saveSnapshot();
  const file = path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);
  const snap: Snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  const seat = back.state.players.find(isOpen);
  assert.ok(seat, "still open");
  assert.equal(back.locked, false);
  back.onJoin(fakeClient("late"), { name: "Latecomer", playerKey: uid("late") });
  assert.equal(seat.name, "Latecomer");
});

test("kick bots: Your tables and the outside API both name the open seat as one", () => {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const { clients, keys } = peopleAt(room, ["a"]);
  const bot = botOf();
  assert.equal(room.seatOutside(bot), null);
  room.handleAddBots(clients[0], { ids: ["pure", "pure"] });
  const kicked = botSeat(room);
  giveTurn(room, kicked);
  kick(room, clients[0], kicked);
  const mine: any = tablesForKey(keys.a).find((t) => t.roomId === room.roomId);
  assert.equal(mine.turnOpen, true);
  const view = room.outsideGame(bot.id, false);
  assert.equal(view.turn.kind, "open");
  assert.equal(view.players.filter((p: any) => p.kind === "open").length, 1);
});

test("kick bots: a correspondence table its last person gives up while a seat is open on turn closes", () => {
  const room = makeRoom({ roomName: "go_corr", size: 13 });
  const { clients } = peopleAt(room, ["a"]);
  room.handleAddBots(clients[0], { ids: ["pure", "pure", "pure"] });
  const bot = botSeat(room);
  giveTurn(room, bot);
  kick(room, clients[0], bot);
  assert.ok(isOpen(bot));
  room.handleGiveUpSeat(clients[0]);
  assert.equal(room.disconnects, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeClient, makeRoom, notices, seatHumans } from "./room.testkit";

// The waiting room's seats (inbox P6b): at a hosted table that is still waiting, the host sends a bot
// away (kickBot) and changes what kind of bot sits in a seat (setBot). Seats are by colour, 1 to 4.

const hosted = () => makeRoom({ host: true });
const botColors = (room: any): number[] => room.state.players.filter((p: any) => p.bot).map((p: any) => p.color).sort();
const botAt = (room: any, color: number) => room.state.players.find((p: any) => p.bot && p.color === color);

test("the host sends a bot away: its seat is free again, for people to take", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "shark", "items"] });
  assert.equal(room.state.players.length, 4);
  const [first] = botColors(room);
  const name = botAt(room, first).name;
  room.handleKickBot(a, { color: first });
  assert.equal(room.state.players.length, 3);
  assert.equal(botAt(room, first), undefined);
  assert.equal(room.botIds.has(first), false, "the table forgets its kind");
  assert.equal(room.seats()[first - 1], null, "the lobby shows the seat free");
  assert.equal(room.maxClients, 2, "matchmaking counts the two bots left");
  assert.match(room.state.lastEvent, new RegExp(name));
  const [late] = seatHumans(room, ["late"]);
  assert.equal(room.state.players.length, 4);
  assert.equal(room.state.players.find((p: any) => p.sessionId === late.sessionId).color, first, "the free colour is the one a person gets");
  assert.equal(room.state.status, "waiting");
});

test("only the host sends bots away, only a bot's seat goes, and only while the table waits", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  const [bot] = botColors(room);
  room.handleKickBot(b, { color: bot });
  assert.equal(room.state.players.length, 4, "a guest cannot");
  assert.match(notices(b).at(-1) ?? "", /host/i);
  const mine = room.state.players.find((p: any) => p.sessionId === "a").color;
  for (const message of [{ color: mine }, { color: 9 }, { color: "1" }, { color: bot + 0.5 }, {}, null, "x"]) room.handleKickBot(a, message);
  room.handleKickBot(fakeClient("stranger"), { color: bot });
  assert.equal(room.state.players.length, 4, "a person's seat, a seat that is not there and nonsense change nothing");
  room.handleStart(a);
  room.handleKickBot(a, { color: bot });
  assert.equal(room.state.players.length, 4, "a game under way keeps its bots");
});

test("a table without a host has nobody to send a bot away", () => {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure"] });
  const [bot] = botColors(room);
  room.handleKickBot(a, { color: bot });
  room.handleSetBot(a, { color: bot, id: "shark" });
  assert.equal(room.state.players.length, 2);
  assert.equal(botAt(room, bot).name, "Honte");
});

test("the host changes a bot's kind in place: same seat, the new kind's name and play", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure"] });
  const [color] = botColors(room);
  const seat = botAt(room, color);
  room.handleSetBot(a, { color, id: "shark" });
  assert.equal(room.state.players.length, 2, "no seat came or went");
  assert.equal(seat.color, color);
  assert.equal(seat.sessionId, `bot:${color}`);
  assert.equal(seat.name, "Ko");
  assert.equal(room.botIds.get(color), "shark");
  assert.equal(room.botStyles.get(seat.sessionId).name, "Ko", "it plays as the new kind");
  assert.equal(room.seats()[color - 1], "bot:shark");
  assert.match(room.state.lastEvent, /Ko/);
});

test("two bots of one kind stay told apart when one is changed to or from it", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  const [one, two] = botColors(room);
  assert.deepEqual([botAt(room, one).name, botAt(room, two).name].sort(), ["Honte", "Honte 2"]);
  room.handleSetBot(a, { color: one, id: "shark" });
  room.handleSetBot(a, { color: two, id: "shark" });
  assert.deepEqual([botAt(room, one).name, botAt(room, two).name].sort(), ["Ko", "Ko 2"]);
  const before = botAt(room, two).name;
  room.handleSetBot(a, { color: two, id: "shark" });
  assert.equal(botAt(room, two).name, before, "asking for the kind it already is changes no name");
});

test("only the host changes a bot, only to a kind the table knows, and only while it waits", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  const [color] = botColors(room);
  room.handleSetBot(b, { color, id: "shark" });
  assert.equal(botAt(room, color).name === "Ko" || botAt(room, color).name === "Ko 2", false, "a guest cannot");
  assert.match(notices(b).at(-1) ?? "", /host/i);
  const mine = room.state.players.find((p: any) => p.sessionId === "a");
  for (const message of [{ color, id: "nobody" }, { color, id: 7 }, { color }, { id: "shark" }, { color: mine.color, id: "shark" }, null]) room.handleSetBot(a, message);
  assert.equal(botAt(room, color).name.startsWith("Honte"), true, "an unknown kind, a person's seat and nonsense change nothing");
  assert.equal(mine.bot, false);
  room.handleStart(a);
  room.handleSetBot(a, { color, id: "shark" });
  assert.equal(botAt(room, color).name.startsWith("Honte"), true, "a game under way keeps its bots");
});

test("a bot sent away or changed leaves the table playable: Start follows the seats as they are", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure", "pure"] });
  const [first, second] = botColors(room);
  room.handleKickBot(a, { color: first });
  room.handleStart(a);
  assert.equal(room.state.status, "waiting", "a seat is open now");
  room.handleSetBot(a, { color: second, id: "careful" });
  room.handleAddBots(a, { ids: ["shark"] });
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
  const kinds = room.state.players.filter((p: any) => p.bot).map((p: any) => room.botIds.get(p.color)).sort();
  assert.deepEqual(kinds, ["careful", "pure", "shark"]);
});

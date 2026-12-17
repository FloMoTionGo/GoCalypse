import { test } from "node:test";
import assert from "node:assert/strict";
import { at, fakeClient, makeRoom, move, notices, seatHumans } from "./room.testkit";
import { RANDOM_SIZE, RANDOM_SIZES } from "./sizes";

// The waiting room's table settings (inbox P6d): at a hosted table that still waits, the host picks the board
// size and the scoring (setTable {size, scoring}, either one). A table set from 13 to 9 and on to 19 is the
// table a fresh 19x19 would have been, in every field the size decides; the quick-join pool and the home
// screen's islet follow it.

const hosted = (opts: Record<string, unknown> = {}) => makeRoom({ host: true, ...opts });

/** Everything the size decides, in one comparable piece (what the stalls are is drawn each time: only their mix is the same). */
function shape(room: any) {
  const s = room.state;
  return {
    size: s.size,
    scoring: s.scoring,
    board: Array.from(s.board as ArrayLike<number>).length,
    boardEmpty: Array.from(s.board as ArrayLike<number>).every((v) => v === 0),
    seen: s.seen.length,
    stormEvery: [s.storm.every, room.stormEvery],
    riverEvery: [s.river.every, room.riverEvery],
    shopAfter: s.shopAfter,
    handLimit: s.handLimit,
    stalls: s.market.map((m: any) => [m.tier, m.stock, m.share, m.left]).sort(),
    positions: room.positions.save(),
    koSize: room.kos.size,
    pool: room.pool,
    cards: s.players.map((p: any) => [p.powerups.includes("stone_card"), p.card.length]),
  };
}

test("a table set 13 to 9 and on to 19 is the table a fresh 19x19 would have been, in every field the size decides", () => {
  const room = hosted({ scoring: "japanese" });
  const [a] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(a, { ids: ["pure"] });
  room.handleSetTable(a, { size: 9 });
  room.handleSetTable(a, { size: 19 });
  const fresh = hosted({ size: 19, scoring: "japanese" });
  const [fa] = seatHumans(fresh, ["a", "b"]);
  fresh.handleAddBots(fa, { ids: ["pure"] });
  assert.deepEqual(shape(room), shape(fresh));
  assert.equal(room.state.status, "waiting");
  assert.equal(room.state.players.length, 3, "nobody lost a seat");
  assert.match(room.state.lastEvent, /19/);
});

test("a 9x9 table is pure Go: no stalls, storm or river, and nobody holds a Kata; 13x13 brings them back", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["shark"] });
  assert.ok(room.state.market.length > 0);
  room.handleSetTable(a, { size: 9 });
  const nine = shape(room);
  assert.equal(nine.size, 9);
  assert.equal(room.state.market.length, 0);
  assert.deepEqual([nine.stormEvery, nine.riverEvery], [[0, 0], [0, 0]]);
  assert.deepEqual(nine.cards, [[false, 0], [false, 0]]);
  room.handleSetTable(a, { size: 13 });
  const back = shape(room);
  assert.ok(room.state.market.length > 0);
  assert.ok(back.stormEvery[0] > 0 && back.riverEvery[0] > 0, "the storm and the river are back");
  assert.ok(back.cards.every(([has, cells]: [boolean, number]) => has && cells > 0), "everyone holds a Kata again");
});

test("picking 9x9 picks Japanese scoring with it, unless a scoring is named; other picks leave the scoring alone", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  assert.equal(room.state.scoring, "gocalypse");
  room.handleSetTable(a, { size: 9 });
  assert.equal(room.state.scoring, "japanese");
  room.handleSetTable(a, { size: 13 });
  assert.equal(room.state.scoring, "japanese", "it does not go back by itself");
  room.handleSetTable(a, { scoring: "gocalypse" });
  room.handleSetTable(a, { size: 9, scoring: "gocalypse" });
  assert.equal(room.state.size, 9);
  assert.equal(room.state.scoring, "gocalypse", "named: it is what was asked");
  room.handleSetTable(a, { scoring: "chinese" });
  assert.deepEqual([room.state.size, room.state.scoring], [9, "chinese"]);
});

test("only the host sets the table, only to a size and scoring the game knows, and only while it waits", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"]);
  const before = JSON.stringify(shape(room));
  room.handleSetTable(b, { size: 19 });
  assert.equal(JSON.stringify(shape(room)), before, "a guest cannot");
  assert.match(notices(b).at(-1) ?? "", /host/i);
  for (const message of [{ size: 14 }, { size: "19" }, { size: RANDOM_SIZE }, { scoring: "area" }, { scoring: 3 }, { size: 19, scoring: "area" }, {}, null, "x"]) room.handleSetTable(a, message);
  room.handleSetTable(fakeClient("stranger"), { size: 19 });
  assert.equal(JSON.stringify(shape(room)), before, "an unknown size or scoring, an empty ask and a stranger change nothing");
  seatHumans(room, ["c", "d"]);
  room.handleStart(a);
  const started = JSON.stringify(shape(room));
  room.handleSetTable(a, { size: 19 });
  assert.equal(JSON.stringify(shape(room)), started, "a game under way keeps its board");
});

test("a table without a host cannot be set", () => {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  room.handleSetTable(a, { size: 19 });
  assert.equal(room.state.size, 13);
});

test("the quick-join pool and the home screen's islet follow the new size and scoring", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleSetTable(a, { size: 19, scoring: "chinese" });
  assert.equal(room.listing.size, 19, "quick join filters on the listing's size");
  assert.equal(room.listing.scoring, "chinese");
  assert.equal(room.listing.metadata.size, 19, "the islet reads the size from the metadata");
  assert.deepEqual(room.pool, { size: 19, scoring: "chinese" });
});

test("a table opened as '?' becomes a table of the size the host picks, in that size's pool", () => {
  const room = hosted({ size: RANDOM_SIZE });
  const [a] = seatHumans(room, ["a"]);
  assert.ok(RANDOM_SIZES.includes(room.state.size));
  assert.equal(room.pool.size, RANDOM_SIZE);
  room.handleSetTable(a, { size: 13 });
  assert.equal(room.state.size, 13);
  assert.equal(room.pool.size, 13, "no longer the random pool");
  assert.equal(room.listing.size, 13);
});

test("the game that follows is played on the board the host set", () => {
  const room = hosted();
  const clients = seatHumans(room, ["a", "b", "c"]);
  room.handleSetTable(clients[0], { size: 19 });
  clients.push(...seatHumans(room, ["d"]));
  room.handleStart(clients[0]);
  assert.equal(room.state.status, "playing");
  assert.equal(room.state.seen.length, 19 * 19);
  move(room, clients, 17, 17);
  assert.notEqual(at(room, 17, 17), 0, "a point only a 19x19 board has");
});

test("a '?' table whose host only changes the scoring stays in the '?' pool", () => {
  const room = hosted({ size: RANDOM_SIZE });
  const [a] = seatHumans(room, ["a"]);
  const drawn = room.state.size;
  room.handleSetTable(a, { scoring: "chinese" });
  assert.equal(room.state.size, drawn);
  assert.equal(room.state.scoring, "chinese");
  assert.deepEqual(room.pool, { size: RANDOM_SIZE, scoring: "chinese" });
  assert.equal(room.listing.size, RANDOM_SIZE);
});

// The kick window (GoState.kickUntil, rooms/sizes.ts kickRounds) is the board's: a host who sets the table again
// has the window of the size it is now, as a fresh table of that size would have.

test("a table the host sets again has the kick window of the size it is now", () => {
  const room = hosted({ size: 13 });
  const [a] = seatHumans(room, ["a"]);
  assert.equal(room.state.kickUntil, 3 * 4, "13x13: 3 rounds");
  room.handleSetTable(a, { size: 19 });
  assert.equal(room.state.kickUntil, 5 * 4, "19x19: 5 rounds");
  room.handleSetTable(a, { size: 9 });
  assert.equal(room.state.kickUntil, 1 * 4, "9x9: 1 round");
  room.handleSetTable(a, { scoring: "chinese" });
  assert.equal(room.state.kickUntil, 1 * 4, "a new scoring leaves it");
  room.handleSetTable(a, { size: 13 });
  assert.equal(room.state.kickUntil, 3 * 4, "and back to 13x13");
});

test("a hosted table set from 13x13 to 19x19 still lets its creator kick a bot on the thirteenth turn", () => {
  const room = hosted({ size: 13 });
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure", "pure"] });
  room.handleSetTable(a, { size: 19 });
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
  const bot = room.state.players.find((p: any) => p.bot);
  room.state.turnCount = 12; // 13x13 would be too late: its three rounds are twelve turns
  room.handleKickOutside(a, { color: bot.color });
  assert.equal(bot.bot, false, "19x19 has five rounds: the seat is open");
  assert.ok(bot.sessionId.startsWith("open:"));
});

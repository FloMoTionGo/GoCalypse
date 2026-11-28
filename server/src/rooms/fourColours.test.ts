import { test } from "node:test";
import assert from "node:assert/strict";
import { at, makeRoom, onTurn, playerOf, put, seatHumans, startedRoom } from "./room.testkit";
import { boardIndex, DRIFTWOOD, stoneCode } from "../rules/goRules";

// Four colours at the table (tasks/2026-11-11_four_colours): prisoners by the colours a player
// holds, one territory map, and on a Japanese table the dead stones split between a colour's seats.

/** A stone at (3,3), walled in by driftwood on three sides: (3,4) is its last liberty. */
function lastLiberty(room: any, code: number) {
  put(room, 3, 3, code);
  for (const [x, y] of [[2, 3], [4, 3], [3, 2]]) put(room, x, y, DRIFTWOOD);
}

/** The seat that holds neither of `color`'s two colours: 1 and 4 are such a pair, and 2 and 3. */
const stranger = (color: number) => 5 - color;

test("four colours: a black or white stone that takes a gray or transparent group books prisoners, not smothered stones", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  lastLiberty(room, stoneCode(stranger(me.color), "pattern"));
  room.handleMove(client, { x: 3, y: 4, axis: "base" });
  assert.equal(at(room, 3, 3), 0, "the stone is gone");
  assert.equal(me.basePrisoners, 1, "a prisoner on the total of the colour that took it");
  assert.equal(me.patternPrisoners, 0);
  assert.equal(me.smothered, 0);
  assert.doesNotMatch(room.state.lastEvent, /smothered/);
});

test("four colours: taking your own other colour's stones smothers them", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  lastLiberty(room, stoneCode(me.color, "pattern"));
  room.handleMove(client, { x: 3, y: 4, axis: "base" });
  assert.equal(at(room, 3, 3), 0, "the stone is gone");
  assert.equal(me.basePrisoners + me.patternPrisoners, 0, "no prisoners");
  assert.equal(me.smothered, 1);
  assert.match(room.state.lastEvent, /smothered 1 (gray|transparent) stone \(no points\)/);
});

test("four colours: taking a colour-partner's stone of the shared colour smothers it too", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  // Seats 1 and 3 share black, 2 and 4 white: the partner on the first colour is two seats on.
  const partner = me.color <= 2 ? me.color + 2 : me.color - 2;
  lastLiberty(room, stoneCode(partner, "base"));
  room.handleMove(client, { x: 3, y: 4, axis: "pattern" });
  assert.equal(at(room, 3, 3), 0);
  assert.equal(me.basePrisoners + me.patternPrisoners, 0);
  assert.equal(me.smothered, 1);
});

const SIZE = 13;

/** A corner of 16 points walled by `wall` with `inside` stones in it; four passes end the game. */
function cornered(scoring: string, wall: number, inside: [number, number, number][]) {
  const room: any = makeRoom({ scoring } as any);
  seatHumans(room);
  for (let y = 0; y < 4; y++) put(room, 4, y, wall);
  for (let x = 0; x <= 4; x++) put(room, x, 4, wall);
  for (const [x, y, code] of inside) put(room, x, y, code);
  for (let i = 0; i < 4; i++) room.applyPass(room.state.turnIndex);
  assert.equal(room.state.status, "finished");
  const seat = (color: number) => room.state.players.find((p: any) => p.color === color);
  return { room, seat };
}

test("four colours: a finished table sends one territory map and leaves the two old ones empty", () => {
  const { room } = cornered("gocalypse", stoneCode(1, "base"), []);
  const state = room.state;
  assert.equal(state.territoryOwner.length, SIZE * SIZE);
  assert.equal(state.territoryOwner[boardIndex(SIZE, 1, 1)], 1, "black's corner");
  assert.equal(state.baseTerritoryOwner.length, 0);
  assert.equal(state.patternTerritoryOwner.length, 0);
});

test("four colours: a gray stone inside black's ground spoils it on a GoCalypse table, though one player holds both", () => {
  const { room, seat } = cornered("gocalypse", stoneCode(1, "base"), [[1, 1, stoneCode(1, "pattern")]]);
  assert.deepEqual(Array.from(room.state.deadStones), []);
  assert.equal(seat(1).baseTerritory, 144, "only the open side");
  assert.equal(room.state.territoryOwner[boardIndex(SIZE, 0, 0)], 0, "the corner is no one's");
});

test("four colours: on a Japanese table the two seats of the colour around dead stones split them, rounded down", () => {
  const white = stoneCode(2, "base");
  const { room, seat } = cornered("japanese", stoneCode(1, "base"), [[0, 0, white], [1, 0, white], [2, 0, white], [0, 2, white], [1, 2, white]]);
  assert.equal(room.state.deadStones.length, 5);
  assert.equal(seat(1).basePrisoners, 2, "five dead stones: two each");
  assert.equal(seat(3).basePrisoners, 2);
  assert.equal(seat(2).basePrisoners + seat(4).basePrisoners, 0);
  assert.equal(seat(1).baseCounted, 2);
  assert.equal(seat(1).baseTerritory, 160, "the open side and the corner");
});

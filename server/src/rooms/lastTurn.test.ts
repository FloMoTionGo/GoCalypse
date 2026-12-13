import { test } from "node:test";
import assert from "node:assert/strict";
import { at, move, onTurn, playerOf, put, startedRoom, stock } from "./room.testkit";
import { stoneCode } from "../rules/goRules";
import { STONE_CARD } from "../rules/stoneCard";

// The players panel shows what each seat did on its latest turn (ideas.md section 13, the
// inbox note "Anzeige bei Namen was letzter Zug war"): a stone's point inside the stone it
// was played with, a pass and an item in words. The server keeps it on the seat, so a reload
// or a late join shows it too. It is open to everyone, so it never tells more than the board
// does: a stone played in a Mist keeps its point (the Mist marks it) but not its colour.

test("a seat that has not played yet has nothing to show", () => {
  const { room } = startedRoom();
  for (const p of room.state.players) {
    assert.equal(p.lastKind, "", "no kind");
    assert.equal(p.lastX, -1);
    assert.equal(p.lastY, -1);
    assert.equal(p.lastTook, 0);
    assert.equal(p.lastStone, "");
    assert.equal(p.lastItem, "");
  }
});

test("a stone's point and which of the seat's two stones it was are kept on the seat", () => {
  const { room, clients } = startedRoom();
  const client = move(room, clients, 3, 4, "base");
  const me = playerOf(room, client);
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastX, 3);
  assert.equal(me.lastY, 4);
  assert.equal(me.lastTook, 0);
  assert.equal(me.lastStone, "base");
  assert.equal(me.lastItem, "");
});

test("a pattern stone is kept as the seat's pattern stone", () => {
  const { room, clients } = startedRoom();
  const client = move(room, clients, 8, 2, "pattern");
  assert.equal(playerOf(room, client).lastStone, "pattern");
  assert.equal(playerOf(room, client).lastKind, "move");
});

test("the stones a move captured are kept with it", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  const mine = stoneCode(me.color, "base");
  const rival = me.color % 2 === 1 ? 2 : 1;
  // A rival stone on (6, 6) with (5, 6) as its last liberty.
  put(room, 6, 6, rival);
  put(room, 6, 5, mine);
  put(room, 6, 7, mine);
  put(room, 7, 6, mine);
  room.handleMove(client, { x: 5, y: 6, axis: "base" });
  assert.equal(at(room, 6, 6), 0, "the rival stone is taken");
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastTook, 1);
  assert.equal(me.lastX, 5);
  assert.equal(me.lastY, 6);
});

test("the other seats' turns leave a seat's last turn alone", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  move(room, clients, 3, 3);
  for (let i = 0; i < 3; i++) move(room, clients, 8 + i, 8); // the other three seats play
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastX, 3);
  assert.equal(me.lastY, 3);
});

test("a pass is kept as a pass, with no point", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  room.handlePass(client);
  const me = playerOf(room, client);
  assert.equal(me.lastKind, "pass");
  assert.equal(me.lastX, -1);
  assert.equal(me.lastStone, "");
});

test("a stone after a pass replaces it", () => {
  const { room, clients } = startedRoom();
  const first = onTurn(room, clients);
  room.handlePass(first);
  for (let i = 0; i < 3; i++) move(room, clients, 1 + i, 1 + i); // the other three seats play
  room.handleMove(first, { x: 9, y: 9, axis: "pattern" });
  const me = playerOf(room, first);
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastX, 9);
  assert.equal(me.lastStone, "pattern");
});

test("an item is kept by its id", () => {
  const { room, clients } = startedRoom({ debug: true });
  stock(room, ["driftwood"]);
  const client = onTurn(room, clients);
  room.handleBuy(client, { id: "driftwood" });
  room.handleUsePowerup(client, { id: "driftwood", target: { x: 4, y: 4 } });
  const me = playerOf(room, client);
  assert.equal(me.lastKind, "item");
  assert.equal(me.lastItem, "driftwood");
  assert.equal(me.lastStone, "");
  assert.equal(me.lastTook, 0);
});

test("the Kata is kept as an item, by its id", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  me.card.clear();
  for (const c of [1, 0, 0, 0, 1, 0, 0, 0, 0]) me.card.push(c);
  assert.equal(room.applyUsePowerup(room.state.turnIndex, { id: STONE_CARD, target: { x: 6, y: 6 } }), null);
  assert.equal(me.lastKind, "item");
  assert.equal(me.lastItem, STONE_CARD);
});

test("an item that keeps the turn is replaced by the stone played after it", () => {
  const { room, clients } = startedRoom({ debug: true });
  stock(room, ["firefly_jar"]);
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  room.handleBuy(client, { id: "firefly_jar" });
  room.handleUsePowerup(client, { id: "firefly_jar" });
  assert.equal(me.lastKind, "item", "the Firefly Jar is an item");
  assert.equal(me.lastItem, "firefly_jar");
  assert.equal(onTurn(room, clients), client, "and it keeps the turn");
  room.handleMove(client, { x: 7, y: 7, axis: "base" });
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastX, 7);
  assert.equal(me.lastItem, "", "the item is no longer what it last did");
});

test("a stone played in a Mist keeps its point but not which colour it was", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  me.mist = true;
  room.handleMove(client, { x: 5, y: 5, axis: "pattern" });
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastX, 5);
  assert.equal(me.lastY, 5);
  assert.equal(me.lastStone, "", "its colour is a secret under the Mist");
});

test("a Twin Wick stone is kept as showing both colours", () => {
  const { room, clients } = startedRoom();
  const client = onTurn(room, clients);
  const me = playerOf(room, client);
  me.twin = true;
  room.handleMove(client, { x: 5, y: 5, axis: "base" });
  assert.equal(me.lastKind, "move");
  assert.equal(me.lastStone, "both");
});

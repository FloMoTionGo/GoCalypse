import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom, onTurn, passAround, seatHumans } from "./room.testkit";

// Seats per key (tasks/2026-11-28_lobby_modes/PROPOSAL.md §6, step 2): one browser's seat secret
// may hold seats at several tables at once. /rejoin can ask for one of them by its room id,
// and the home screen's "Your tables" lists every game under way the key sits at.
function goRoom(): any {
  return require("./GoRoom");
}

/** A game under way with `key` on the first seat. */
function gameFor(key: string): any {
  const room = makeRoom();
  seatHumans(room, ["a", "b", "c", "d"], { a: key });
  assert.equal(room.state.status, "playing");
  return room;
}

test("seats per key: one key holds seats at two tables, and each is found again by its room id", () => {
  const { findRoomForKey } = goRoom();
  const first = gameFor("key-two-tables");
  const second = gameFor("key-two-tables");
  assert.equal(findRoomForKey("key-two-tables", first.roomId), first);
  assert.equal(findRoomForKey("key-two-tables", second.roomId), second);
  assert.equal(findRoomForKey("key-two-tables", "no-such-room"), undefined, "a room the key has no seat at");
  assert.ok([first, second].includes(findRoomForKey("key-two-tables")), "without a room id: one of its games");
  first.onDispose();
  second.onDispose();
});

test("seats per key: a table whose game ends lets go of the key, and the other table keeps it", () => {
  const { findRoomForKey, keysIndexed } = goRoom();
  const before = keysIndexed();
  const done = gameFor("key-one-ends");
  const going = gameFor("key-one-ends");
  const clients = ["a", "b", "c", "d"].map((sessionId) => ({ sessionId, sent: [], send() {} }));
  passAround(done, clients, 4);
  assert.equal(done.state.status, "finished");
  assert.equal(findRoomForKey("key-one-ends", done.roomId), undefined, "no seat to hand back at a finished game");
  assert.equal(findRoomForKey("key-one-ends", going.roomId), going);
  done.onDispose();
  assert.equal(findRoomForKey("key-one-ends"), going, "the game still under way");
  assert.equal(keysIndexed(), before + 1, "the key stays indexed for the table still going");
  going.onDispose();
  assert.equal(keysIndexed(), before);
});

test("seats per key: tablesForKey lists every game under way a key sits at, with the board, whose turn it is and whether it is yours", () => {
  const { tablesForKey } = goRoom();
  const first = gameFor("key-your-tables");
  const big = makeRoom({ size: 19, private: true });
  seatHumans(big, ["e", "f", "g", "h"], { h: "key-your-tables" });
  const list = tablesForKey("key-your-tables");
  assert.equal(list.length, 2);
  const one = list.find((t: any) => t.roomId === first.roomId);
  const turnName = first.state.players[first.state.turnIndex].name;
  assert.deepEqual(one, { roomId: first.roomId, size: 13, scoring: first.state.scoring, private: false, pace: "live", waiting: false, finished: false, seated: 4, turn: turnName, yourTurn: turnName === "a", you: "a" });
  const two = list.find((t: any) => t.roomId === big.roomId);
  assert.equal(two.size, 19);
  assert.equal(two.private, true);
  assert.equal(two.you, "h");
  assert.deepEqual(tablesForKey("nobody-sits-anywhere"), []);
  assert.deepEqual(tablesForKey(""), []);
  first.onDispose();
  big.onDispose();
});

test("seats per key: yourTurn follows the turn", () => {
  const { tablesForKey } = goRoom();
  const room = gameFor("key-turns");
  const clients = ["a", "b", "c", "d"].map((sessionId) => ({ sessionId, sent: [], send() {} }));
  for (let i = 0; i < 4; i++) {
    const turn = room.state.players[room.state.turnIndex].name;
    assert.equal(tablesForKey("key-turns")[0].yourTurn, turn === "a", `turn of ${turn}`);
    room.handlePass(onTurn(room, clients as any));
    if (room.state.status !== "playing") break;
  }
  room.onDispose();
});

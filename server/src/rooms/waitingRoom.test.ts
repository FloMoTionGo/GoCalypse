import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeClient, makeRoom, notices, playerOf, seatHumans } from "./room.testkit";

// The waiting room (inbox P6): a live table opened by a person has a host, the first person to sit
// down at it. The fourth seat no longer starts the game; the host's Start does. The host also adds
// and sends away the bots (P6b), moves the seats (P6c) and sets the board (P6d).

const hosted = (opts: Record<string, unknown> = {}) => makeRoom({ host: true, ...opts });

test("a table opened with a host does not start when its fourth seat fills", () => {
  const room = hosted();
  seatHumans(room);
  assert.equal(room.state.hasHost, true);
  assert.equal(room.state.players.length, 4);
  assert.equal(room.state.status, "waiting", "it waits for the host to say Start");
  assert.equal(room.maxClients, 4, "nothing was locked or loosened for a game under way");
});

test("a table opened without a host starts at the fourth seat, as it always did", () => {
  const room = makeRoom();
  seatHumans(room);
  assert.equal(room.state.hasHost, false);
  assert.equal(room.state.status, "playing");
});

test("only the first person to sit down starts a full hosted table", () => {
  const room = hosted();
  const [a, b, c, d] = seatHumans(room);
  for (const other of [b, c, d]) {
    room.handleStart(other);
    assert.equal(room.state.status, "waiting", "a guest's Start does nothing");
    assert.match(notices(other).at(-1) ?? "", /host/i, "and says why");
  }
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
});

test("Start waits for all four seats, bots included", () => {
  const room = hosted();
  const [a, b, c] = seatHumans(room, ["a", "b", "c"]);
  room.handleStart(a);
  assert.equal(room.state.status, "waiting");
  assert.match(notices(a).at(-1) ?? "", /seat|full|four/i);
  room.handleAddBots(a, { ids: ["pure"] });
  assert.equal(room.state.status, "waiting", "the bot fills the last seat, and the host still decides");
  room.handleStart(b);
  assert.equal(room.state.status, "waiting");
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
  void c;
});

test("a host alone with three bots starts the game when they say so", () => {
  const room = hosted();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "shark", "pattern"] });
  assert.equal(room.state.players.length, 4);
  assert.equal(room.state.status, "waiting");
  assert.equal(room.maxClients, 1, "matchmaking still counts the bots' seats while it waits");
  room.handleStart(a);
  assert.equal(room.state.status, "playing");
});

test("only the host adds bots to a hosted table", () => {
  const room = hosted();
  const [a, b] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(b, { ids: ["pure"] });
  assert.equal(room.state.players.length, 2, "a guest's request is turned down");
  assert.match(notices(b).at(-1) ?? "", /host/i);
  room.handleAddBots(a, { ids: ["pure"] });
  assert.equal(room.state.players.length, 3);
});

test("when the host leaves a waiting table, the person who sat down next is the host", async () => {
  const room = hosted();
  const [a, b, c] = seatHumans(room, ["a", "b", "c"]);
  await room.onLeave(a, false);
  const [d, e] = seatHumans(room, ["d", "e"]);
  assert.equal(room.state.players.length, 4);
  room.handleStart(c);
  assert.equal(room.state.status, "waiting", "c came after b");
  room.handleStart(b);
  assert.equal(room.state.status, "playing");
  void d;
  void e;
});

test("Start twice, or from a stranger, or on a game under way, changes nothing", () => {
  const room = hosted();
  const [a] = seatHumans(room);
  room.handleStart(fakeClient("stranger"));
  assert.equal(room.state.status, "waiting");
  room.handleStart(a);
  const fireflies = room.state.players.map((p: any) => p.fireflies);
  const turn = room.state.turnIndex;
  room.handleStart(a);
  assert.deepEqual(room.state.players.map((p: any) => p.fireflies), fireflies, "no second seat bonus");
  assert.equal(room.state.turnIndex, turn);
  assert.equal(playerOf(room, a).bot, false);
});

test("a correspondence table or the debug room is never hosted, whatever the page asks", () => {
  const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (const opts of [{ roomName: "go_corr" }, { debug: true }]) {
    const room = hosted(opts);
    seatHumans(room, ["a", "b", "c", "d"], { a: uid("a"), b: uid("b"), c: uid("c"), d: uid("d") }); // a correspondence seat needs a key
    assert.equal(room.state.hasHost, false, JSON.stringify(opts));
    assert.equal(room.state.status, "playing", "the fourth seat starts it");
  }
});

test("only a real true opens a hosted table", () => {
  for (const host of ["true", 1, "yes", {}, null]) {
    const room = makeRoom({ host });
    assert.equal(room.state.hasHost, false, String(host));
  }
});

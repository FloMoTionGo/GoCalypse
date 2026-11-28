// Seats per key over real sockets (tasks/2026-11-28_lobby_modes/PROPOSAL.md §6, step 2): one
// browser key sits at two games; /rejoin with a room id hands back that game's seat, and
// POST /my-tables lists both, with whose turn it is.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, startServer, until } from "../lib/harness.mjs";

const { Client } = colyseus();
let server;
const open = [];
before(async () => (server = await startServer()));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

const post = (route, body) => fetch(`${server.http}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** A game under way: this key's player and three bots. */
async function gameWithBots(playerKey, size) {
  const room = await new Client(server.ws).create("go_custom", { name: "Wanderer", playerKey, size });
  open.push(room);
  await until(() => room.state.players.length === 1, 5000, "the seat");
  room.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => room.state.status === "playing", 5000, "the game to start");
  return room;
}

test("seats per key over the wire: one key at two games, /rejoin with a room id hands back that game's seat, and POST /my-tables lists both", async () => {
  const key = `two-games-${Math.random().toString(36).slice(2)}`;
  const first = await gameWithBots(key, 9);
  const second = await gameWithBots(key, 13);
  const res = await post("/my-tables", { playerKey: key });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const { tables } = await res.json();
  assert.deepEqual(tables.map((t) => t.roomId).sort(), [first.roomId, second.roomId].sort());
  assert.equal(tables.find((t) => t.roomId === first.roomId).size, 9);
  assert.ok(tables.every((t) => typeof t.yourTurn === "boolean" && typeof t.turn === "string"));
  for (const room of [first, second]) {
    const seat = await post("/rejoin", { playerKey: key, roomId: room.roomId });
    assert.equal(seat.status, 200, `the seat at ${room.roomId}`);
    assert.equal((await seat.json()).room.roomId, room.roomId);
  }
  const none = await post("/my-tables", { playerKey: "nobody-sits-here" });
  assert.deepEqual(await none.json(), { tables: [] });
});

test("seats per key over the wire: the same key sitting down again on a second socket takes the seat, and the first socket is closed with 4100", async () => {
  const key = `two-tabs-${Math.random().toString(36).slice(2)}`;
  const first = await gameWithBots(key, 9);
  let closed = null;
  first.onLeave((code) => (closed = code));
  const res = await post("/rejoin", { playerKey: key, roomId: first.roomId });
  assert.equal(res.status, 200);
  const second = await new Client(server.ws).consumeSeatReservation(await res.json());
  open.push(second);
  await until(() => closed !== null, 5000, "the first socket to be closed");
  assert.equal(closed, 4100, "told the table is open somewhere else");
  await until(() => second.state.players.some((p) => p.sessionId === second.sessionId && p.name === "Wanderer"), 5000, "the seat on the second socket");
});

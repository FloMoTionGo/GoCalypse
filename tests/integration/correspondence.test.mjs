// Correspondence tables over real sockets (tasks/2026-11-28_lobby_modes/PROPOSAL.md §4): they are
// a pool of their own ("go_corr"), GET /tables lists them apart under `slow`, and a seat outlives
// its socket.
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

const key = () => `corr-${Math.random().toString(36).slice(2)}`;
const keep = async (promise) => {
  const room = await promise;
  open.push(room);
  await until(() => room.state.size > 0, 5000, "the first state");
  return room;
};
const post = (route, body) => fetch(`${server.http}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("correspondence over the wire: a waiting correspondence table is listed under slow, never among the live tables, and a live quick join never sits down at it", async () => {
  const host = await keep(new Client(server.ws).joinOrCreate("go_corr", { name: "Turtle", playerKey: key(), size: 9 }));
  assert.equal(host.state.pace, "correspondence");
  let body;
  await until(async () => {
    body = await (await fetch(`${server.http}/tables`)).json();
    return body.slow?.rooms?.some((r) => r.roomId === host.roomId);
  }, 5000, "the table under slow");
  assert.ok(!body.rooms.some((r) => r.roomId === host.roomId), "not among the live islets");
  assert.ok(!body.tables.some((t) => t.size === 9), "nor counted with the live tables");
  assert.deepEqual(body.slow.tables, [{ size: 9, scoring: "gocalypse", waiting: 1, tables: 1 }]);
  const hare = await keep(new Client(server.ws).joinOrCreate("go_custom", { name: "Hare", playerKey: key(), size: 9 }));
  assert.notEqual(hare.roomId, host.roomId);
  assert.equal(hare.state.pace, "live");
  const second = await keep(new Client(server.ws).joinOrCreate("go_corr", { name: "Turtle2", playerKey: key(), size: 9 }));
  assert.equal(second.roomId, host.roomId, "a correspondence quick join finds it");
});

test("correspondence over the wire: a seat outlives its socket, is listed under Your tables with its pace, and /rejoin sits its player down again", async () => {
  const mine = key();
  const room = await new Client(server.ws).create("go_corr", { name: "Wanderer", playerKey: mine, size: 9 });
  await until(() => room.state.players.length === 1, 5000, "the seat");
  room.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => room.state.status === "playing", 5000, "the game to start");
  const roomId = room.roomId;
  await room.leave(true);
  let tables;
  await until(async () => {
    ({ tables } = await (await post("/my-tables", { playerKey: mine })).json());
    return tables.length === 1;
  }, 5000, "the kept seat");
  assert.equal(tables[0].roomId, roomId);
  assert.equal(tables[0].pace, "correspondence");
  const seat = await post("/rejoin", { playerKey: mine, roomId });
  assert.equal(seat.status, 200);
  const back = await new Client(server.ws).consumeSeatReservation(await seat.json());
  open.push(back);
  await until(() => back.state.players.some((p) => p.sessionId === back.sessionId && p.name === "Wanderer" && !p.bot), 5000, "the same seat, still a person's");
  back.send("giveUpSeat");
  await until(async () => (await (await post("/my-tables", { playerKey: mine })).json()).tables.length === 0, 5000, "the seat to be given up");
});

test("correspondence over the wire: a waiting table whose host went away stays on the river, a quick join sits down at it, and the host comes back to the same seat", async () => {
  const mine = key();
  const host = await new Client(server.ws).create("go_corr", { name: "Sleeper", playerKey: mine, size: 19 });
  await until(() => host.state.players.length === 1, 5000, "the seat");
  const roomId = host.roomId;
  await host.leave(true);
  let body;
  await until(async () => {
    body = await (await fetch(`${server.http}/tables`)).json();
    return body.slow?.rooms?.some((r) => r.roomId === roomId);
  }, 5000, "the table to stay on the river");
  assert.deepEqual(body.slow.rooms.find((r) => r.roomId === roomId).seats.filter(Boolean), ["p"]);
  const guest = await keep(new Client(server.ws).joinOrCreate("go_corr", { name: "Guest", playerKey: key(), size: 19 }));
  assert.equal(guest.roomId, roomId, "quick join finds the table nobody is connected to");
  assert.equal(guest.state.players.length, 2);
  const { tables } = await (await post("/my-tables", { playerKey: mine })).json();
  assert.equal(tables.find((t) => t.roomId === roomId)?.waiting, true);
  const seat = await post("/rejoin", { playerKey: mine, roomId });
  assert.equal(seat.status, 200);
  const back = await new Client(server.ws).consumeSeatReservation(await seat.json());
  open.push(back);
  await until(() => back.state.players.some((p) => p.sessionId === back.sessionId && p.name === "Sleeper"), 5000, "the host's own seat");
  assert.equal(back.state.players.length, 2);
  back.send("giveUpSeat");
  await until(() => guest.state.players.length === 1, 5000, "the host's seat to be freed");
});

test("correspondence over the wire: a private correspondence table is off the river, and its invitation link lists it marked private and slow", async () => {
  const host = await keep(new Client(server.ws).create("go_corr", { name: "Recluse", playerKey: key(), size: 25, private: true }));
  assert.equal(host.state.private, true);
  assert.equal(host.state.pace, "correspondence");
  let body;
  await until(async () => {
    body = await (await fetch(`${server.http}/tables?invite=${encodeURIComponent(host.roomId)}`)).json();
    return body.rooms.some((r) => r.roomId === host.roomId);
  }, 5000, "the invitation to be listed");
  const invite = body.rooms.find((r) => r.roomId === host.roomId);
  assert.equal(invite.private, true);
  assert.equal(invite.slow, true);
  assert.equal(invite.size, 25);
  const plain = await (await fetch(`${server.http}/tables`)).json();
  assert.ok(!plain.rooms.some((r) => r.roomId === host.roomId) && !plain.slow.rooms.some((r) => r.roomId === host.roomId), "nowhere without its link");
});

// The waiting room over real sockets (inbox 2026-12-13, P6): a hosted table waits for its host's Start, the host's
// messages change the seats and the table, and what a client is sent follows each change, the board's size
// included. The rules themselves are in server/src/rooms/waiting*.test.ts.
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

const key = () => `waiting-${Math.random().toString(36).slice(2)}`;
const keep = async (promise) => {
  const room = await promise;
  open.push(room);
  await until(() => room.state.size > 0, 5000, "the first state");
  return room;
};
const hostTable = (extra = {}) => keep(new Client(server.ws).create("go_custom", { name: "Host", playerKey: key(), size: 13, host: true, ...extra }));

test("waiting room over the wire: a client's board follows every size the host sets, up and down", async () => {
  const host = await hostTable();
  assert.equal(host.state.hasHost, true);
  for (const size of [19, 13, 9, 25, 13]) {
    host.send("setTable", { size });
    await until(() => host.state.size === size && host.state.seen.length === size * size, 5000, `a ${size}x${size} table, the whole board sent`);
  }
  host.send("setTable", { size: 9 });
  await until(() => host.state.size === 9 && host.state.scoring === "japanese", 5000, "9x9 on Japanese");
  // Pure Go as a client is sent it: no stalls, no storm, no Kata in anyone's hand; the size after it brings them all back.
  await until(() => host.state.market.length === 0 && host.state.storm.every === 0 && host.state.players.every((p) => p.card.length === 0), 5000, "pure Go");
  host.send("setTable", { size: 13 });
  await until(() => host.state.market.length > 0 && host.state.storm.every > 0 && host.state.players.every((p) => p.card.length > 0), 5000, "the night's stalls, storm and Kata back");
});

test("waiting room over the wire: four seats wait for the host's Start, a guest's Start is refused, and the host moves the seats first", async () => {
  const host = await hostTable();
  host.send("addBots", { ids: ["pure", "careful"] });
  await until(() => host.state.players.length === 3, 5000, "two bots seated");
  const guest = await keep(new Client(server.ws).joinById(host.roomId, { name: "Guest", playerKey: key() }));
  await until(() => host.state.players.length === 4, 5000, "the fourth seat");
  const told = [];
  guest.onMessage("notice", (text) => told.push(String(text)));
  guest.send("start");
  await until(() => told.length > 0, 3000, "the guest's notice");
  assert.match(told[0], /host/i);
  assert.equal(host.state.status, "waiting");

  const colorOf = (room, name) => room.state.players.find((p) => p.name === name).color;
  const [hostSeat, guestSeat] = [colorOf(host, "Host"), colorOf(host, "Guest")];
  host.send("moveSeat", { from: hostSeat, to: guestSeat });
  await until(() => colorOf(host, "Host") === guestSeat && colorOf(host, "Guest") === hostSeat, 5000, "the two seats swapped");
  const bot = host.state.players.find((p) => p.bot && p.name === "Honte");
  host.send("setBot", { color: bot.color, id: "shark" });
  await until(() => host.state.players.some((p) => p.bot && p.name === "Ko"), 5000, "the Honte to become a Ko");
  host.send("kickBot", { color: host.state.players.find((p) => p.name === "Ko").color });
  await until(() => host.state.players.length === 3, 5000, "the Ko to go");
  host.send("addBots", { ids: ["items"] });
  await until(() => host.state.players.length === 4, 5000, "a bot back in the seat");
  host.send("start");
  await until(() => host.state.status === "playing" && guest.state.status === "playing", 5000, "the host's Start");
});

// Private tables over real sockets (tasks/2026-11-28_lobby_modes/PROPOSAL.md §3): quick join
// never finds one, the invitation link (its room id) does, GET /tables leaves it out unless the
// link asks for it, and once it has started the link no longer seats anyone.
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

const key = () => `private-${Math.random().toString(36).slice(2)}`;
const keep = async (promise) => {
  const room = await promise;
  open.push(room);
  await until(() => room.state.size > 0, 5000, "the first state");
  return room;
};
const tables = async (query = "") => (await fetch(`${server.http}/tables${query}`)).json();

test("private tables over the wire: quick join never sits down at a private table, its link does, and a started one refuses the link", async () => {
  const host = await keep(new Client(server.ws).create("go_custom", { name: "Host", playerKey: key(), size: 9, private: true }));
  assert.equal(host.state.private, true);
  const stranger = await keep(new Client(server.ws).joinOrCreate("go_custom", { name: "Stranger", playerKey: key(), size: 9 }));
  assert.notEqual(stranger.roomId, host.roomId, "quick join opens a table of its own");
  for (const name of ["Friend", "Friend2", "Friend3"]) {
    const friend = await keep(new Client(server.ws).joinById(host.roomId, { name, playerKey: key() }));
    assert.equal(friend.roomId, host.roomId, `${name} sits down by the link`);
  }
  await until(() => host.state.status === "playing", 5000, "the private game to start");
  await assert.rejects(new Client(server.ws).joinById(host.roomId, { name: "Late", playerKey: key() }), "a started table takes nobody new");
});

test("private tables over the wire: GET /tables leaves a private table out, and lists it, marked private, only for its own link", async () => {
  const host = await keep(new Client(server.ws).create("go_custom", { name: "Hidden", playerKey: key(), size: 19, private: true }));
  let body;
  await until(async () => {
    body = await tables(`?invite=${encodeURIComponent(host.roomId)}`);
    return body.rooms.some((r) => r.roomId === host.roomId);
  }, 5000, "the invitation to be listed");
  const invite = body.rooms.find((r) => r.roomId === host.roomId);
  assert.equal(invite.private, true);
  assert.equal(invite.size, 19);
  assert.ok(!body.tables.some((t) => t.size === 19), "nobody is counted as waiting at it");
  const plain = await tables();
  assert.ok(!plain.rooms.some((r) => r.roomId === host.roomId), "not on the river for anyone else");
  const wrong = await tables("?invite=nosuchroom");
  assert.ok(!wrong.rooms.some((r) => r.private), "a wrong link shows no private table");
});

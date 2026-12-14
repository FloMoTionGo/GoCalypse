// The waiting room's host and Start (inbox 2026-12-13, P6a): a live table a person opened has a host, the first
// person seated. P.waitingRoom(state, sessionId) reads the synced state alone and says what this player may do
// and what to tell them; the DOM is in tests/gui/waitingroom.test.mjs. The server's side is in
// server/src/rooms/waitingRoom.test.ts: the host is the first person in join order, bots never host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { P } = loadWeb();

const person = (sessionId, name) => ({ sessionId, name, bot: false });
const bot = (n) => ({ sessionId: `bot:${n}`, name: `Honte ${n}`, bot: true });
const table = (players, fields = {}) => ({ hasHost: true, status: "waiting", players, ...fields });

test("waiting room: a table without a host is no waiting room, however full it is, and an old server's state says the same", () => {
  const four = [person("a", "Ann"), person("b", "Bo"), person("c", "Cy"), person("d", "Di")];
  for (const state of [table(four, { hasHost: false }), { status: "waiting", players: four }]) {
    const room = P.waitingRoom(state, "a");
    assert.equal(room.hosted, false);
    assert.equal(room.canStart, false);
    assert.equal(room.iAmHost, false);
    assert.equal(room.note, "");
  }
});

test("waiting room: once the game is under way there is nothing left to wait for", () => {
  const room = P.waitingRoom(table([person("a", "Ann"), bot(1), bot(2), bot(3)], { status: "playing" }), "a");
  assert.equal(room.hosted, false);
  assert.equal(room.canStart, false);
});

test("waiting room: the first person seated is the host, whoever sits where, and a bot's seat is never the host's", () => {
  const players = [bot(1), person("b", "Bo"), person("c", "Cy")];
  const asBo = P.waitingRoom(table(players), "b");
  assert.equal(asBo.hosted, true);
  assert.equal(asBo.iAmHost, true);
  assert.equal(asBo.host.name, "Bo");
  const asCy = P.waitingRoom(table(players), "c");
  assert.equal(asCy.iAmHost, false);
  assert.equal(asCy.host.name, "Bo");
});

test("waiting room: an outside bot's seat (api:) is no person, so it never hosts either", () => {
  const room = P.waitingRoom(table([{ sessionId: "api:abc", name: "Gobot", bot: false }, person("b", "Bo")]), "b");
  assert.equal(room.host.name, "Bo");
});

test("waiting room: the host cannot start with a seat open, and is told how many are", () => {
  const room = P.waitingRoom(table([person("a", "Ann"), bot(1)]), "a");
  assert.equal(room.full, false);
  assert.equal(room.canStart, false);
  assert.match(room.note, /2 seats|two seats/i);
  assert.match(P.waitingRoom(table([person("a", "Ann"), bot(1), bot(2)]), "a").note, /1 seat|one seat/i);
});

test("waiting room: the host may start once all four seats are taken, people and bots alike", () => {
  const room = P.waitingRoom(table([person("a", "Ann"), bot(1), bot(2), bot(3)]), "a");
  assert.equal(room.full, true);
  assert.equal(room.canStart, true);
  assert.match(room.note, /start/i);
  assert.equal(P.waitingRoom(table([person("a", "Ann"), person("b", "Bo"), person("c", "Cy"), bot(1)]), "a").canStart, true);
});

test("waiting room: a guest never starts, and is told whom the table waits for", () => {
  const full = P.waitingRoom(table([person("a", "Ann"), person("b", "Bo"), bot(1), bot(2)]), "b");
  assert.equal(full.canStart, false);
  assert.equal(full.iAmHost, false);
  assert.match(full.note, /Waiting for Ann to start/);
  const open = P.waitingRoom(table([person("a", "Ann"), person("b", "Bo")]), "b");
  assert.equal(open.canStart, false);
  assert.match(open.note, /Ann/);
});

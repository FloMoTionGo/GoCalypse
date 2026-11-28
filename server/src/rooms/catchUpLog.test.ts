import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { DATA_DIR, fakeClient, makeRoom, move, onTurn, playerOf, seatHumans } from "./room.testkit";
import { queueRestore, Snapshot } from "../state/persist";

// The catch-up log (tasks/2026-11-28_lobby_modes/PROPOSAL.md §4, "Seeing what happened while
// away"): a correspondence table keeps the last two rounds of its public event lines in the state
// every player is sent, each with its turn, its point and whose turn it was, so someone who sits
// down a day later can read what the others did. It holds only what the event line told everyone.

const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ALL = ["a", "b", "c", "d"];
const keysOf = () => Object.fromEntries(ALL.map((id) => [id, uid(id)]));
const table = (roomName = "go_corr") => {
  const room = makeRoom({ roomName });
  room.stormEvery = room.riverEvery = 0; // no weather: these lines are the players' own
  const keys = keysOf();
  return { room, keys, clients: seatHumans(room, ALL, keys) };
};
const log = (room: any) => Array.from(room.state.log as any[]).map((e: any) => ({ text: e.text, turn: e.turn, x: e.x, y: e.y, color: e.color }));
const fileOf = (room: any) => path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);

test("catch-up log: a correspondence table keeps each turn's event line with its turn, its point and whose turn it was", () => {
  const { room, clients } = table();
  const first = playerOf(room, onTurn(room, clients));
  move(room, clients, 3, 4);
  const second = playerOf(room, onTurn(room, clients));
  room.handlePass(onTurn(room, clients));
  const entries = log(room);
  assert.equal(entries.length, 2);
  assert.match(entries[0].text, new RegExp(`^${first.name} played`));
  assert.deepEqual({ turn: entries[0].turn, x: entries[0].x, y: entries[0].y, color: entries[0].color }, { turn: 0, x: 3, y: 4, color: first.color });
  assert.match(entries[1].text, new RegExp(`^${second.name} passed`));
  assert.deepEqual({ turn: entries[1].turn, x: entries[1].x, y: entries[1].y, color: entries[1].color }, { turn: 1, x: -1, y: -1, color: second.color });
});

test("catch-up log: the last two rounds are kept and nothing older", () => {
  const { room, clients } = table();
  for (let i = 0; i < 13; i++) move(room, clients, i % 13, 2 + 2 * Math.floor(i / 13));
  assert.equal(room.state.turnCount, 13);
  const entries = log(room);
  assert.equal(entries.length, 8, "two rounds of four turns");
  assert.deepEqual(entries.map((e) => e.turn), [5, 6, 7, 8, 9, 10, 11, 12]);
});

test("catch-up log: the same line is logged once, and a line that grows replaces its shorter self", () => {
  const { room, clients } = table();
  move(room, clients, 3, 3);
  room.onBeforePatch();
  room.onBeforePatch();
  assert.equal(log(room).length, 1);
  room.state.lastEvent += " The river rises.";
  room.onBeforePatch();
  const entries = log(room);
  assert.equal(entries.length, 1);
  assert.match(entries[0].text, /The river rises\.$/);
  assert.equal(entries[0].x, 3, "still the move's point");
});

test("catch-up log: what happens between two turns is logged too, as nobody's move", async () => {
  const { room, clients, keys } = table();
  move(room, clients, 3, 3);
  await room.onLeave(clients[2], true);
  room.onJoin(fakeClient("c-back"), { name: "c", playerKey: keys.c });
  room.onBeforePatch();
  const entries = log(room);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].text, "c is back");
  assert.deepEqual({ x: entries[1].x, y: entries[1].y, color: entries[1].color, turn: entries[1].turn }, { x: -1, y: -1, color: 0, turn: 1 });
});

test("catch-up log: a live table keeps no log", () => {
  const { room, clients } = table("go_custom");
  move(room, clients, 3, 3);
  room.onBeforePatch();
  assert.equal(room.state.log.length, 0);
});

test("catch-up log: the log is saved with the game and comes back from a restart", () => {
  const { room, clients } = table();
  move(room, clients, 3, 3);
  move(room, clients, 5, 5);
  room.saveSnapshot();
  const snap: Snapshot = JSON.parse(fs.readFileSync(fileOf(room), "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  assert.deepEqual(log(back), log(room));
  assert.equal(log(back).length, 2);
});

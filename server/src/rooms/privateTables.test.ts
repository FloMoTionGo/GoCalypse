import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom, move, passAround, seatHumans } from "./room.testkit";
import { storeModule } from "../history/history.testkit";

// Private tables (tasks/2026-11-28_lobby_modes/PROPOSAL.md §3): a table opened with the key is
// off the matchmaker's list (no quick join, no islet, no "just started"), its players know it is
// private, and its game is kept for replays but left off the public list.

test("private tables: a table opened with private: true is private on its listing and in its state", () => {
  const room = makeRoom({ private: true });
  assert.equal(room.listing.private, true, "off the matchmaker's list");
  assert.equal(room.state.private, true, "its players can tell");
  const plain = makeRoom();
  assert.notEqual(plain.listing.private, true, "a plain table stays listed");
  assert.equal(plain.state.private, false);
});

test("private tables: only a real true opens a private table, any other value a plain one", () => {
  for (const value of ["true", 1, "yes", {}, null]) {
    const room = makeRoom({ private: value });
    assert.notEqual(room.listing.private, true, `private: ${JSON.stringify(value)}`);
    assert.equal(room.state.private, false, `private: ${JSON.stringify(value)}`);
  }
});

test("private tables: a private table that fills is not remembered as just started, so no islet sinks for it", () => {
  const { startedTables } = require("./tables");
  const room = makeRoom({ private: true });
  seatHumans(room);
  assert.equal(room.state.status, "playing");
  assert.ok(!startedTables.list().some((e: any) => e.roomId === room.roomId));
});

test("private tables: a private game is kept for replays, marked private, and left off the public list", () => {
  const { HistoryStore, historyDir } = storeModule();
  const room = makeRoom({ private: true });
  const clients = seatHumans(room);
  move(room, clients, 6, 6);
  passAround(room, clients, 4);
  assert.equal(room.state.status, "finished");
  const store = new HistoryStore(historyDir());
  const record = store.get(room.recorder.id);
  assert.ok(record, "kept, and found by its id");
  assert.equal(record.private, true);
  assert.ok(!store.list({ limit: 200 }).games.some((g: any) => g.id === record.id), "not on the public list");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { DATA_DIR, fakeClient, makeRoom, playerOf, seatHumans } from "./room.testkit";
import { queueRestore, Snapshot } from "../state/persist";

// Read at run time: these names arrive with the feature, and the file has to compile before it.
const G = () => require("./GoRoom") as any;
const T = () => require("./tables") as any;

// A correspondence table while it gathers its players (tasks/2026-11-28_lobby_modes/PROPOSAL.md
// §4, "Gathering players takes time too"): the seats are kept while people are away, the table is
// saved to disk, it closes after three days unfilled, and the river lists it by its seats, since
// nobody may be connected to it.

const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const corr = () => makeRoom({ roomName: "go_corr" });
const fileOf = (room: any) => path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);

test("correspondence waiting: a player who leaves a waiting table keeps the seat, and the key sits them down at it again", async () => {
  const room = corr();
  const keys = { a: uid("a"), b: uid("b") };
  const [a] = seatHumans(room, ["a", "b"], keys);
  const seat = playerOf(room, a);
  await room.onLeave(a, false);
  assert.equal(room.state.players.length, 2, "the seat is not freed");
  assert.equal(seat.connected, false);
  assert.equal(room.seatFor(keys.a), seat);
  room.onJoin(fakeClient("a-later"), { name: "other name", playerKey: keys.a });
  assert.equal(room.state.players.length, 2, "the same seat, not a third");
  assert.equal(seat.connected, true);
  assert.equal(seat.sessionId, "a-later");
  assert.equal(seat.name, "a");
});

test("correspondence waiting: giving up the seat at a waiting table frees it, and the last person to give up closes the table", () => {
  const room = corr();
  const keys = { a: uid("a"), b: uid("b") };
  const [a, b] = seatHumans(room, ["a", "b"], keys);
  room.handleGiveUpSeat(a);
  assert.deepEqual(room.state.players.map((p: any) => p.name), ["b"]);
  assert.equal(room.seatFor(keys.a), undefined);
  assert.equal(room.disconnects, 0);
  room.handleGiveUpSeat(b);
  assert.equal(room.state.players.length, 0);
  assert.ok(room.disconnects >= 1, "nobody holds a seat: the table closes");
});

test("correspondence waiting: the fourth seat starts the game although the others are away", async () => {
  const room = corr();
  const ids = ["a", "b", "c"];
  const clients = seatHumans(room, ids, Object.fromEntries(ids.map((id) => [id, uid(id)])));
  for (const c of clients) await room.onLeave(c, true);
  assert.equal(room.state.status, "waiting");
  room.onJoin(fakeClient("d"), { name: "d", playerKey: uid("d") });
  assert.equal(room.state.status, "playing");
  assert.equal(room.state.players.filter((p: any) => !p.bot).length, 4);
});

test("correspondence waiting: a waiting table with a person at it is saved, and comes back from a restart still waiting, with its seats and their keys", () => {
  const room = corr();
  const keys = { a: uid("a"), b: uid("b") };
  const [a] = seatHumans(room, ["a", "b"], keys);
  room.handleAddBots(a, { ids: ["pure"] });
  room.saveSnapshot();
  assert.ok(fs.existsSync(fileOf(room)), "saved while waiting");
  const snap: Snapshot = JSON.parse(fs.readFileSync(fileOf(room), "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  assert.equal(back.state.status, "waiting");
  assert.deepEqual(back.state.players.map((p: any) => p.name).sort(), room.state.players.map((p: any) => p.name).sort());
  assert.ok(back.state.players.filter((p: any) => !p.bot).every((p: any) => !p.connected), "nobody is connected yet");
  assert.equal(back.seatFor(keys.b)?.name, "b");
  assert.equal(back.autoDispose, false);
  back.onJoin(fakeClient("d"), { name: "d", playerKey: uid("d") });
  assert.equal(back.state.status, "playing", "the last seat still starts it");

  const live = makeRoom();
  seatHumans(live, ["a"], { a: uid("a") });
  live.saveSnapshot();
  assert.equal(fs.existsSync(fileOf(live)), false, "a live waiting table is still not saved");
});

test("correspondence waiting: a table that has not filled within three days closes, and a game under way is not held to that", () => {
  const { CORRESPONDENCE_FILL_MS } = G();
  assert.equal(CORRESPONDENCE_FILL_MS, 3 * 24 * 60 * 60 * 1000);
  const room = corr();
  seatHumans(room, ["a"], { a: uid("a") });
  const now = Date.now();
  room.closeIfIdle(now + CORRESPONDENCE_FILL_MS - 60_000);
  assert.equal(room.disconnects, 0, "not yet");
  room.closeIfIdle(now + CORRESPONDENCE_FILL_MS + 60_000);
  assert.equal(room.disconnects, 1);

  const started = corr();
  const ids = ["a", "b", "c", "d"];
  seatHumans(started, ids, Object.fromEntries(ids.map((id) => [id, uid(id)])));
  started.closeIfIdle(now + CORRESPONDENCE_FILL_MS + 60_000);
  assert.equal(started.disconnects, 0);
});

test("correspondence waiting: Your tables lists a waiting table as waiting, with its seats taken", () => {
  const key = uid("host");
  const room = corr();
  seatHumans(room, ["a", "b"], { a: key, b: uid("b") });
  const mine = G().tablesForKey(key);
  const entry = mine.find((t: any) => t.roomId === room.roomId);
  assert.ok(entry, "listed before the game starts");
  assert.equal(entry.waiting, true);
  assert.equal(entry.seated, 2);
  assert.equal(entry.yourTurn, false);
  const live = makeRoom();
  seatHumans(live, ["a"], { a: key });
  assert.ok(!G().tablesForKey(key).some((t: any) => t.roomId === live.roomId), "a live waiting table is not a kept seat");
});

test("correspondence waiting: a waiting seat counts towards the eight a key may hold", () => {
  const key = uid("many");
  for (let i = 0; i < 8; i++) seatHumans(corr(), ["a"], { a: key });
  assert.throws(() => corr().onJoin(fakeClient("a"), { name: "a", playerKey: key }), /8 correspondence/i);
});

test("correspondence waiting: the river holds at most 200 correspondence tables, and a closed one makes room", () => {
  const { CORRESPONDENCE_TABLES_MAX, correspondenceTables } = G();
  assert.equal(CORRESPONDENCE_TABLES_MAX, 200);
  let last: any;
  while (correspondenceTables() < CORRESPONDENCE_TABLES_MAX) last = corr();
  assert.throws(() => corr(), /correspondence tables/i);
  makeRoom(); // a live table is not counted
  last.onDispose();
  assert.equal(correspondenceTables(), CORRESPONDENCE_TABLES_MAX - 1);
  corr();
});

/** A correspondence room's listing as the matchmaker keeps it: nobody need be connected to it. */
function listing(over: Record<string, unknown> = {}) {
  return { name: "go_corr", roomId: "r1", clients: 0, maxClients: 8, locked: false, private: false, size: 9, metadata: { seats: ["p", null, "bot:pure", null], size: 9 }, ...over };
}

test("correspondence waiting: the river lists a correspondence table by its seats, with nobody connected to it", () => {
  const { listSlowTables, summarizeSlowTables, listTables } = T();
  const rooms = [listing(), listing({ roomId: "r2", clients: 1, metadata: { seats: ["p", "p", "p", null], size: 9 } })];
  assert.deepEqual(listSlowTables(rooms).map((r: any) => r.roomId), ["r1", "r2"]);
  assert.deepEqual(listSlowTables(rooms)[0].seats, ["p", null, "bot:pure", null]);
  assert.deepEqual(summarizeSlowTables(rooms), [{ size: 9, scoring: "gocalypse", waiting: 4, tables: 2 }], "the people seated, connected or not");
  assert.deepEqual(listTables([listing()]), [], "a live listing with nobody connected is still nobody to join");
});

test("correspondence waiting: a correspondence table that is locked, private, full, or holds no person is not on the river", () => {
  const { listSlowTables, summarizeSlowTables } = T();
  const none = [
    listing({ locked: true }),
    listing({ private: true }),
    listing({ metadata: { seats: ["p", "p", "bot:pure", "p"], size: 9 } }),
    listing({ metadata: { seats: [null, "bot:pure", null, null], size: 9 } }),
    listing({ metadata: undefined }),
  ];
  assert.deepEqual(listSlowTables(none), []);
  assert.deepEqual(summarizeSlowTables(none), []);
});

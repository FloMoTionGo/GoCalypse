import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { DATA_DIR, fakeClient, makeRoom, move, playerOf, seatHumans } from "./room.testkit";
import { queueRestore, Snapshot } from "../state/persist";
// Read at run time: these names arrive with the feature, and the file has to compile before it.
const { CORRESPONDENCE_IDLE_MS, CORRESPONDENCE_SEATS_PER_KEY, tablesForKey } = require("./GoRoom") as any;

// Correspondence tables (tasks/2026-11-28_lobby_modes/PROPOSAL.md §4): a table of the room
// "go_corr" plays at the turtle's pace. Once its game is under way a seat belongs to its key, not
// to an open tab: leaving the page keeps it, no keeper steps in, the table stays open with nobody
// at it, and only "give up the seat" or 30 days without a move end that.

const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const corr = () => makeRoom({ roomName: "go_corr" });
const keysOf = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, uid(id)]));
const ALL = ["a", "b", "c", "d"];
const fileOf = (room: any) => path.join(DATA_DIR!, "rooms", `${room.roomId}.json`);

test("correspondence: a go_corr table says its pace in its state, and a go_custom table is live", () => {
  assert.equal(corr().state.pace, "correspondence");
  assert.equal(makeRoom().state.pace, "live");
  assert.equal(makeRoom({ debug: true }).state.pace, "live");
});

test("correspondence: a player whose connection drops in a game under way keeps the seat, and no keeper takes it", async () => {
  const room = corr();
  const keys = keysOf(ALL);
  const clients = seatHumans(room, ALL, keys);
  let graces = 0;
  room.allowReconnection = async () => {
    graces += 1;
    throw new Error("nobody came back");
  };
  const seat = playerOf(room, clients[1]);
  await room.onLeave(clients[1], false);
  assert.equal(seat.connected, false, "shown as away");
  assert.equal(seat.bot, false, "still that player's own seat");
  assert.equal(graces, 0, "no 60 s rule at this pace");
  assert.equal(room.seatFor(keys.b), seat, "and the key still opens it");
});

test("correspondence: leaving on purpose keeps the seat too, and only giving it up hands it to a keeper", async () => {
  const room = corr();
  const clients = seatHumans(room, ALL, keysOf(ALL));
  const away = playerOf(room, clients[0]);
  await room.onLeave(clients[0], true);
  assert.equal(away.bot, false, "back to the river: the seat is kept");
  const gone = playerOf(room, clients[2]);
  room.handleGiveUpSeat(clients[2]);
  assert.equal(gone.bot, true, "given up: a keeper plays it");
  assert.match(room.state.lastEvent, /left; .* plays the seat/);
});

test("correspondence: giving up the seat does nothing at a live table, where leaving already does it", () => {
  const room = makeRoom();
  const clients = seatHumans(room, ALL, keysOf(ALL));
  room.handleGiveUpSeat(clients[2]);
  assert.equal(playerOf(room, clients[2]).bot, false);
});

test("correspondence: the table stays open with nobody at it while a person holds a seat", async () => {
  const room = corr();
  const clients = seatHumans(room, ALL, keysOf(ALL));
  assert.equal(room.autoDispose, false, "an empty table is not a dead one");
  for (const c of clients) await room.onLeave(c, true);
  assert.equal(room.disconnects, 0);
  assert.ok(room.state.players.every((p: any) => !p.bot));
});

test("correspondence: a finished game's table stays for three days, so a player who was away finds the result, and then closes", async () => {
  const { CORRESPONDENCE_RESULT_MS } = require("./GoRoom") as any;
  assert.equal(CORRESPONDENCE_RESULT_MS, 3 * 24 * 60 * 60 * 1000);
  const room = corr();
  const keys = keysOf(ALL);
  const clients = seatHumans(room, ALL, keys);
  move(room, clients, 3, 3);
  for (const c of clients) await room.onLeave(c, true);
  room.finishGame();
  const over = room.state.lastEvent;
  assert.match(over, /Game over/);
  assert.equal(room.disconnects, 0, "nobody was there to read the result: the table waits");
  assert.equal(room.autoDispose, false);
  const seat = room.seatFor(keys.b);
  assert.equal(seat?.name, "b", "the key still opens the seat");
  const mine = tablesForKey(keys.b).find((t: any) => t.roomId === room.roomId);
  assert.equal(mine?.finished, true, "Your tables says the game is over");
  assert.equal(mine?.yourTurn, false);
  const fresh = fakeClient("b-next-week");
  room.onJoin(fresh, { name: "b", playerKey: keys.b });
  assert.equal(seat.connected, true);
  assert.equal(room.state.lastEvent, over, "coming back does not write over the result");
  assert.ok(room.state.players.every((p: any) => fresh.view.has(p)), "the result shows every seat's cards");
  await room.onLeave(fresh, false);
  assert.equal(seat.bot, false, "no keeper for a game that is over");
  const now = Date.now();
  room.closeIfIdle(now + CORRESPONDENCE_RESULT_MS - 60_000);
  assert.equal(room.disconnects, 0, "not yet");
  room.closeIfIdle(now + CORRESPONDENCE_RESULT_MS + 60_000);
  assert.equal(room.disconnects, 1, "three days on: closed");
});

test("correspondence: a finished table is saved, and comes back from a restart still showing its result for what is left of the three days", () => {
  const { CORRESPONDENCE_RESULT_MS } = require("./GoRoom") as any;
  const room = corr();
  const keys = keysOf(ALL);
  const clients = seatHumans(room, ALL, keys);
  move(room, clients, 3, 3);
  room.finishGame();
  room.finishedAt = Date.now() - CORRESPONDENCE_RESULT_MS + 5_000; // nearly three days ago
  room.dirty = true;
  room.saveSnapshot();
  assert.ok(fs.existsSync(fileOf(room)), "kept on disk after the end");
  const snap: Snapshot = JSON.parse(fs.readFileSync(fileOf(room), "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  assert.equal(back.state.status, "finished");
  assert.match(back.state.lastEvent, /Game over/);
  assert.equal(back.seatFor(keys.c)?.name, "c");
  assert.ok(back.state.players.every((p: any) => !p.bot), "no keepers at a finished table");
  back.closeIfIdle(Date.now() + 60_000);
  assert.equal(back.disconnects, 1, "the three days ran on through the restart");
  back.onDispose();
  assert.equal(fs.existsSync(fileOf(back)), false, "a closed table leaves nothing on disk");
});

test("correspondence: a finished game does not count towards a key's eight seats, and a live game's table still closes with its game", async () => {
  const key = uid("done");
  const others = () => ({ a: key, b: uid("b"), c: uid("c"), d: uid("d") });
  for (let i = 0; i < CORRESPONDENCE_SEATS_PER_KEY; i++) {
    const room = corr();
    seatHumans(room, ALL, others());
    if (i === 0) room.finishGame();
  }
  const next = corr();
  next.onJoin(fakeClient("a"), { name: "a", playerKey: key });
  assert.equal(next.state.players.length, 1, "seven games under way and one over: room for another");

  const live = makeRoom();
  const liveKey = uid("live");
  seatHumans(live, ALL, { a: liveKey, b: uid("b"), c: uid("c"), d: uid("d") });
  live.finishGame();
  assert.equal(live.seatFor(liveKey), undefined, "a live table keeps no seat once its game is over");
  assert.equal(fs.existsSync(fileOf(live)), false);
});

test("correspondence: a seat nobody is connected to is sat down at again with its key", async () => {
  const room = corr();
  const keys = keysOf(ALL);
  const clients = seatHumans(room, ALL, keys);
  const seat = playerOf(room, clients[3]);
  await room.onLeave(clients[3], true);
  const fresh = fakeClient("d-next-day");
  room.onJoin(fresh, { name: "someone", playerKey: keys.d });
  assert.equal(seat.sessionId, "d-next-day");
  assert.equal(seat.connected, true);
  assert.equal(room.state.players.length, 4);
});

test("correspondence: a game restored after a restart keeps its seats past the two minutes a live game gives", () => {
  const restoredAndWaited = (roomName: string) => {
    const room = makeRoom({ roomName });
    const clients = seatHumans(room, ALL, keysOf(ALL));
    move(room, clients, 3, 3);
    room.saveSnapshot();
    const snap: Snapshot = JSON.parse(fs.readFileSync(fileOf(room), "utf8"));
    assert.equal(snap.room, roomName);
    const back = makeRoom({ roomName, restoreToken: queueRestore(snap) });
    for (const timer of [...back.clock.delayed]) timer.tick(130_000); // the room's clock, run on by hand past the two minutes
    return back;
  };
  const live = restoredAndWaited("go_custom");
  assert.ok(live.state.players.every((p: any) => p.bot), "the live table's unclaimed seats went to keepers");
  const slow = restoredAndWaited("go_corr");
  assert.equal(slow.state.pace, "correspondence");
  assert.ok(slow.state.players.every((p: any) => !p.bot), "the correspondence table's seats wait for their players");
  assert.equal(slow.autoDispose, false);
});

test("correspondence: a table nobody has moved at for 30 days closes, and one moved at since does not", () => {
  const room = corr();
  const clients = seatHumans(room, ALL, keysOf(ALL));
  move(room, clients, 3, 3);
  const now = Date.now();
  room.closeIfIdle(now + CORRESPONDENCE_IDLE_MS - 60_000);
  assert.equal(room.disconnects, 0, "not yet");
  room.closeIfIdle(now + CORRESPONDENCE_IDLE_MS + 60_000);
  assert.equal(room.disconnects, 1, "30 days of nothing: closed");

  const busy = corr();
  const others = seatHumans(busy, ALL, keysOf(ALL));
  busy.movedAt = now - CORRESPONDENCE_IDLE_MS + 5_000; // nearly a month old
  move(busy, others, 3, 3);
  busy.closeIfIdle(now + 60_000);
  assert.equal(busy.disconnects, 0, "a move starts the 30 days again");
  const live = makeRoom();
  seatHumans(live, ALL, keysOf(ALL));
  live.closeIfIdle(now + 2 * CORRESPONDENCE_IDLE_MS);
  assert.equal(live.disconnects, 0, "a live table has no such rule");
});

test("correspondence: the day of the last move is saved with the game, so a restart does not start the 30 days again", () => {
  const room = corr();
  const clients = seatHumans(room, ALL, keysOf(ALL));
  move(room, clients, 3, 3);
  room.movedAt = Date.now() - CORRESPONDENCE_IDLE_MS + 5_000;
  room.dirty = true;
  room.saveSnapshot();
  const snap: Snapshot = JSON.parse(fs.readFileSync(fileOf(room), "utf8"));
  const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(snap) });
  back.closeIfIdle(Date.now() + 60_000);
  assert.equal(back.disconnects, 1);
});

test("correspondence: a seat needs a key to come back with, so a join without one is refused", () => {
  const room = corr();
  assert.throws(() => room.onJoin(fakeClient("nokey"), { name: "nokey" }), /can't keep a seat/i);
  assert.equal(room.state.players.length, 0);
  room.onJoin(fakeClient("haskey"), { name: "haskey", playerKey: uid("k") });
  assert.equal(room.state.players.length, 1);
});

test("correspondence: one key holds at most eight seats at correspondence games, and live games do not count", () => {
  const key = uid("many");
  const others = () => ({ a: key, b: uid("b"), c: uid("c"), d: uid("d") });
  const live = makeRoom();
  seatHumans(live, ALL, others());
  const rooms: any[] = [];
  for (let i = 0; i < CORRESPONDENCE_SEATS_PER_KEY; i++) {
    const room = corr();
    seatHumans(room, ALL, others());
    rooms.push(room);
  }
  assert.equal(CORRESPONDENCE_SEATS_PER_KEY, 8);
  const ninth = corr();
  assert.throws(() => ninth.onJoin(fakeClient("a"), { name: "a", playerKey: key }), /8 correspondence/i);
  rooms[0].handleGiveUpSeat({ sessionId: "a" });
  ninth.onJoin(fakeClient("a"), { name: "a", playerKey: key });
  assert.equal(ninth.state.players.length, 1, "a seat given up makes room for another");
});

test("correspondence: Your tables says each game's pace", () => {
  const key = uid("paces");
  const slow = corr();
  seatHumans(slow, ALL, { a: key, b: uid("b"), c: uid("c"), d: uid("d") });
  const live = makeRoom();
  seatHumans(live, ALL, { a: key, b: uid("b"), c: uid("c"), d: uid("d") });
  const mine = tablesForKey(key);
  assert.equal(mine.find((t: any) => t.roomId === slow.roomId)?.pace, "correspondence");
  assert.equal(mine.find((t: any) => t.roomId === live.roomId)?.pace, "live");
});

test("correspondence: a correspondence game is a match like any other for the replays, not debug noise", () => {
  const { noiseOf } = require("../history/store");
  const people = [{ bot: false }, { bot: false }, { bot: true }, { bot: true }];
  assert.equal(noiseOf({ room: "go_corr", players: people }), undefined);
  assert.equal(noiseOf({ room: "go_debug", players: people }), "debug");
});

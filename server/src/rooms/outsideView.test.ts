import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { boardIndex, DRIFTWOOD, GREY_STONE, stoneCode } from "../rules/goRules";
import { DATA_DIR, makeRoom, playerOf, put } from "./room.testkit"; // first: it points DATA_DIR at a temp folder before persist is loaded
import { queueRestore, Snapshot } from "../state/persist";
import { effect, giveTurn, outsideTable, rival } from "./outside.testkit";

// What an outside bot is told of its game (GET /api/v1/games/:id, tasks/2026-12-01_bot-api): the
// board and the table as a person in the seat sees them, nothing more, and which points a stone
// may go on, worked out by the room's own move check.

const VIEW_KEYS = ["board", "effects", "id", "lastEvent", "lastMove", "opened", "pace", "passes", "players", "private", "scoring", "size", "status", "stormGrey", "turn", "turnCount", "yourTurn", "you"];
const SEAT_KEYS = ["captured", "color", "kind", "name", "passed", "stones"];

test("outside view: the board is what a person in the seat is sent: fog and a rival's mist read empty, its own mist shows, and the storm's grey hides whose stone is whose", () => {
  const { room, bot, seat } = outsideTable();
  const R = rival(seat.color);
  put(room, 6, 6, stoneCode(R, "pattern"));
  effect(room, "mist", 6, 6, R, 8); // a rival's stone in a mist
  put(room, 5, 5, stoneCode(R, "base"));
  effect(room, "fog", 5, 5, R, 8); // fog hides a stone from everyone
  put(room, 2, 2, stoneCode(seat.color, "pattern"));
  effect(room, "mist", 2, 2, seat.color, 8); // its own mist: it still sees its stone
  put(room, 1, 1, stoneCode(R, "base"));
  put(room, 3, 3, DRIFTWOOD);

  const view = room.outsideGame(bot.id, false);
  assert.equal(view.board.length, 9);
  assert.ok(view.board.every((row: number[]) => row.length === 9), "rows of columns: board[y][x]");
  assert.equal(view.board[6][6], 0, "a rival's mist hides what is under it");
  assert.equal(view.board[5][5], 0, "fog hides it from everyone, its owner too");
  assert.equal(view.board[2][2], stoneCode(seat.color, "pattern"), "its own misted stone is shown to it");
  assert.equal(view.board[1][1], stoneCode(R, "base"));
  assert.equal(view.board[3][3], DRIFTWOOD);

  // exactly what the socket sends a person in this seat: GoState.seen, and the seat's own misted stones
  const sent = Array.from(room.state.seen) as number[];
  for (let i = 0; i + 1 < seat.misted.length; i += 2) sent[seat.misted[i]] = seat.misted[i + 1];
  assert.deepEqual(view.board.flat(), sent);

  room.state.storm.until = room.state.turnCount + 4;
  const grey = room.outsideGame(bot.id, false);
  assert.equal(grey.stormGrey, true);
  assert.equal(grey.board[1][1], GREY_STONE, "a rival's stone and");
  assert.equal(grey.board[2][2], GREY_STONE, "its own are all one grey");
  assert.equal(grey.board[3][3], DRIFTWOOD, "driftwood is no one's");
  assert.ok(grey.effects.every((e: any) => e.owner === 0), "and the owners' marks go too, as the page hides them");
  room.state.storm.until = room.state.turnCount;
  const clear = room.outsideGame(bot.id, false);
  assert.equal(clear.stormGrey, false);
  assert.equal(clear.board[1][1], stoneCode(R, "base"), "the colours are back once it clears");
});

test("outside view: nothing private of another seat, no seat key and no id is in it", () => {
  const { room, clients, keys, bot, seat } = outsideTable();
  const other = playerOf(room, clients[0]);
  other.fireflies = 4242;
  other.powerups.push("kite", "firefly_jar");
  other.mist = true;
  other.jar = 3;
  put(room, 5, 5, stoneCode(other.color, "base"));
  effect(room, "mist", 5, 5, other.color, 8);
  giveTurn(room, seat);

  const view = room.outsideGame(bot.id, true);
  assert.deepEqual(Object.keys(view).sort(), [...VIEW_KEYS, "legal"].sort(), "exactly the documented fields");
  assert.deepEqual(Object.keys(view.you).sort(), ["captured", "color", "name", "passed", "stones"]);
  for (const p of view.players) assert.deepEqual(Object.keys(p).sort(), SEAT_KEYS, `seat ${p.color}`);
  const text = JSON.stringify(view);
  for (const secret of ["4242", "kite", "firefly_jar", "fireflies", "powerups", "misted", "sessionId", "playerKey", bot.id, "api:", ...Object.values(keys as Record<string, string>)]) {
    assert.ok(!text.includes(secret), `the view does not hold ${secret}`);
  }
  assert.equal(view.id, room.roomId, "only the table's own id, which the bot was told");
});

test("outside view: it says who is on turn, who is a person, a bot or an outside bot, each seat's colours, the last move and the event line", () => {
  const { room, clients, bot, seat } = outsideTable({ humans: 1 });
  let view = room.outsideGame(bot.id, false);
  assert.equal(view.status, "waiting");
  assert.equal(view.turn, null, "nobody is on turn before the start");
  assert.equal(view.yourTurn, false);
  assert.equal(view.lastMove, null);
  assert.deepEqual(view.players.map((p: any) => p.kind).sort(), ["outside_bot", "person"]);

  room.handleAddBots(clients[0], { ids: ["pure", "pure"] });
  assert.equal(room.state.status, "playing");
  giveTurn(room, seat);
  assert.equal(room.outsideMove(bot.id, { action: "play", x: 4, y: 4 }).ok, true);
  giveTurn(room, seat);
  view = room.outsideGame(bot.id, false);
  assert.equal(view.status, "playing");
  assert.equal(view.size, 9);
  assert.equal(view.scoring, room.state.scoring);
  assert.equal(view.pace, "correspondence");
  assert.equal(view.private, true);
  assert.equal(view.yourTurn, true);
  assert.deepEqual(view.turn, { color: seat.color, name: "ClaudeGoing", kind: "outside_bot" });
  assert.deepEqual(view.you, { color: seat.color, name: "ClaudeGoing", stones: view.players.find((p: any) => p.color === seat.color).stones, captured: 0, passed: false });
  assert.deepEqual(view.lastMove, { x: 4, y: 4 });
  assert.equal(view.lastEvent, "ClaudeGoing played (4, 4)");
  assert.equal(view.turnCount, 1);
  assert.equal(view.passes, 0);
  assert.deepEqual(view.players.map((p: any) => p.kind).sort(), ["bot", "bot", "outside_bot", "person"]);
  assert.deepEqual(view.players.map((p: any) => p.color), [1, 2, 3, 4], "by colour, which is the turn order");
  const looks: Record<number, [string, string]> = { 1: ["black", "gray"], 2: ["white", "gray"], 3: ["black", "transparent"], 4: ["white", "transparent"] };
  for (const p of view.players) assert.deepEqual([p.stones.base, p.stones.pattern], looks[p.color], `colour ${p.color}`);
});

test("outside view: a finished game shows places, scores and the true board", () => {
  const { room, bot, seat } = outsideTable();
  const R = rival(seat.color);
  put(room, 6, 6, stoneCode(R, "pattern"));
  effect(room, "mist", 6, 6, R, 8);
  put(room, 1, 1, stoneCode(seat.color, "base"));
  room.finishGame();
  const view = room.outsideGame(bot.id, true);
  assert.equal(view.status, "finished");
  assert.equal(view.board[6][6], stoneCode(R, "pattern"), "once it is over, everything is shown as it is");
  assert.deepEqual(Object.keys(view.players[0]).sort(), [...SEAT_KEYS, "finalScore", "place", "tiebreak"].sort());
  assert.ok(view.players.some((p: any) => p.place === 1));
  assert.equal(view.legal, null);
  assert.equal(view.legalWhyNot, "not_playing");
  assert.match(view.lastEvent, /^Game over/);
  assert.ok(Array.isArray(view.deadStones));
});

// ---- the legal list ---------------------------------------------------------------------------

/** A position with a capture, a suicide, a fire, a fog, lily pads, mists, a superko and a held ko in it. */
function position(opts: { superko?: boolean } = {}) {
  const t = outsideTable();
  const { room, seat } = t;
  const B = seat.color, R = rival(B);
  const idx = (x: number, y: number) => boardIndex(9, x, y);
  put(room, 0, 0, stoneCode(R, "base")); // a rival stone in the corner...
  put(room, 1, 0, stoneCode(B, "base")); // ...with one liberty left: (0, 1) takes it
  put(room, 1, 8, stoneCode(R, "base")); // (0, 8) is a point with no liberty for anyone's stone
  put(room, 0, 7, stoneCode(R, "base"));
  room.addEffect("fire", 4, 4, 0, 3); // still burning
  put(room, 6, 2, stoneCode(R, "base"));
  room.addEffect("fog", 6, 2, R, 3); // a fog over a hidden stone
  room.addEffect("lily", 2, 6, R, 3); // a rival's lily pad: reserved
  room.addEffect("lily", 3, 6, B, 3); // its own: open to it
  put(room, 7, 3, stoneCode(R, "pattern"));
  room.addEffect("mist", 7, 3, R, 3); // a rival's mist over a stone
  room.addEffect("mist", 5, 7, R, 3); // and over a point with nothing on it
  put(room, 7, 6, stoneCode(R, "base")); // a rival stone on its last liberty (7, 7)...
  put(room, 6, 6, stoneCode(B, "base"));
  put(room, 8, 6, stoneCode(B, "base"));
  put(room, 7, 5, stoneCode(B, "base"));
  room.kos.held.push({ point: idx(7, 7), stone: idx(7, 6), code: stoneCode(R, "base"), until: room.state.turnCount + 4 }); // ...but a ko held shut
  if (opts.superko !== false) {
    const sup = room.state.board.toArray();
    sup[idx(5, 1)] = B;
    room.positions.record(sup); // a stone on (5, 1) would bring back a board that has stood
  }
  giveTurn(room, seat);
  return { ...t, B, R };
}

const listed = (legal: any, axis: "base" | "pattern", x: number, y: number) => legal[axis].some((p: number[]) => p[0] === x && p[1] === y);

test("outside legal: the list agrees with the room's own move check, point by point and for both colours of stone", () => {
  const { room, bot } = position();
  const { legal } = room.outsideGame(bot.id, true);
  assert.ok(legal && Array.isArray(legal.base) && Array.isArray(legal.pattern));
  assert.ok(legal.base.every((p: unknown) => Array.isArray(p) && p.length === 2), "points as [x, y]");

  // the room's own say, asked of a copy of the table brought back from its snapshot
  room.dirty = true;
  room.saveSnapshot();
  const snap: Snapshot = JSON.parse(fs.readFileSync(path.join(DATA_DIR!, "rooms", `${room.roomId}.json`), "utf8"));
  const hidden = (x: number, y: number) => [[6, 2], [7, 3], [5, 7]].some(([hx, hy]) => hx === x && hy === y);
  let agreed = 0;
  for (const axis of ["base", "pattern"] as const) {
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 9; x++) {
        if (hidden(x, y)) continue; // under a fog or a rival's mist: never listed, see the next test
        const back = makeRoom({ roomName: "go_corr", restoreToken: queueRestore(JSON.parse(JSON.stringify(snap))) });
        const res = back.outsideMove(bot.id, { action: "play", x, y, axis });
        back.recorder = undefined; // a copy made for one question leaves no replay behind
        back.onDispose();
        assert.equal(listed(legal, axis, x, y), res.ok, `${axis} stone on (${x}, ${y}): the list says ${listed(legal, axis, x, y)}, the room says ${JSON.stringify(res)}`);
        agreed += 1;
      }
    }
  }
  assert.equal(agreed, 2 * (81 - 3));
  // and the position really holds what it was built to hold
  for (const axis of ["base", "pattern"] as const) {
    assert.equal(listed(legal, axis, 0, 1), true, "(0, 1) takes the corner stone");
    assert.equal(listed(legal, axis, 3, 6), true, "its own lily pad is open to it");
    assert.equal(listed(legal, axis, 8, 8), true, "an ordinary point");
    for (const [x, y, why] of [[0, 8, "no liberty"], [4, 4, "burning"], [2, 6, "a rival's lily pad"], [5, 1, "superko"], [7, 7, "a ko held shut"], [0, 0, "taken"]] as [number, number, string][]) {
      assert.equal(listed(legal, axis, x, y), false, `(${x}, ${y}) is out: ${why}`);
    }
  }
});

test("outside legal: points under a fog or a rival's mist are never listed, and the list says nothing of what lies under them", () => {
  // No superko in this position: that rule reads the whole true board, hidden stones too, so what it
  // forbids can tell what lies under a mist -- no more than a click on the point would (NOTES.md).
  const { room, bot } = position({ superko: false });
  const first = room.outsideGame(bot.id, true).legal;
  for (const axis of ["base", "pattern"] as const) for (const [x, y] of [[6, 2], [7, 3], [5, 7]]) assert.equal(listed(first, axis, x, y), false, `(${x}, ${y})`);
  // take the hidden stones away and look again: nothing in the list changes
  room.state.board[boardIndex(9, 6, 2)] = 0;
  room.state.board[boardIndex(9, 7, 3)] = 0;
  const second = room.outsideGame(bot.id, true).legal;
  assert.deepEqual(second, first, "an empty fog and a stone in it look the same");
});

test("outside legal: there is no list off turn, before the start, after the end, or while the storm's grey hides the stones, and it says why", () => {
  const { room, clients, bot, seat } = position();
  assert.ok(room.outsideGame(bot.id, true).legal, "on its turn there is one");
  assert.equal("legalWhyNot" in room.outsideGame(bot.id, true), false);

  giveTurn(room, playerOf(room, clients[0]));
  let view = room.outsideGame(bot.id, true);
  assert.equal(view.legal, null);
  assert.equal(view.legalWhyNot, "not_your_turn");

  giveTurn(room, seat);
  room.state.storm.until = room.state.turnCount + 3;
  view = room.outsideGame(bot.id, true);
  assert.equal(view.legal, null, "the grey hides whose stones are whose, and a list worked out on the true board would give that away");
  assert.equal(view.legalWhyNot, "storm_grey");
  room.state.storm.until = 0;

  const waiting = outsideTable({ humans: 1 });
  const early = waiting.room.outsideGame(waiting.bot.id, true);
  assert.equal(early.legal, null);
  assert.equal(early.legalWhyNot, "not_playing");

  room.finishGame();
  assert.equal(room.outsideGame(bot.id, true).legalWhyNot, "not_playing");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { boardIndex, stoneCode, twinCode } from "../rules/goRules";
import { sidesOf, territoryScore } from "../rules/endgame";
import { deadStones } from "../rules/deadStones";
import { playMatch } from "./selfplay";
import { BotView, estimateArea, rankMoves } from "./scoring";
import { heron, moth, oldToad, randomStyle, tanuki } from "./styles";

// Bots on four colours (tasks/2026-11-11_four_colours): every colour a bot does not hold is
// a rival, its own two colours never share a wall, and a match is counted as the room counts it.

// Read loosely: written before what it calls.
const scoring: any = require("./scoring");

function view(size: number, color: number, over: Partial<BotView> = {}): BotView {
  return {
    board: new Array(size * size).fill(0),
    size,
    color,
    lastMove: null,
    fireflies: 0,
    rounds: 0,
    seats: 4,
    passes: 0,
    prisoners: { base: 0, pattern: 0 },
    powerups: [],
    bought: [],
    shopAfter: 5,
    market: [],
    handLimit: 5,
    isWarded: () => false,
    lilyOwnerAt: () => 0,
    isBurning: () => false,
    ...over,
  };
}

test("bots: a stone is a rival's when it shows no colour the bot holds, and a twin that shows one is no rival", () => {
  const v = view(5, 1); // black and gray
  for (const code of [1, 3, 5, 6]) assert.equal(scoring.fightsUs(v, code), false, `code ${code} shows black or gray`);
  for (const code of [2, 4, 7, 8]) assert.equal(scoring.fightsUs(v, code), true, `code ${code} shows white or transparent`);
  assert.equal(scoring.fightsUs(v, twinCode(2)), false, "white and gray: gray is ours");
  assert.equal(scoring.fightsUs(v, twinCode(3)), false, "black and transparent: black is ours");
  assert.equal(scoring.fightsUs(v, twinCode(4)), true, "white and transparent");
  assert.equal(scoring.fightsUs(v, 9), false, "driftwood is no one's");
});

test("bots: the area estimate splits ground four ways, and a point between a bot's own two colours is no one's", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 0, 2)] = stoneCode(1, "base"); // black on the left edge
  board[boardIndex(size, 4, 2)] = stoneCode(1, "pattern"); // gray on the right edge
  const area = estimateArea(board, size);
  // Each reaches three steps; the middle column is as near to one as to the other.
  assert.equal(area.black, area.gray);
  assert.equal(area.black + area.gray, 18, "the 23 empty points less the five of the middle column");
  assert.deepEqual([area.white, area.transparent], [0, 0]);
});

test("bots: closing a wall in one colour is worth far more than closing it with the other colour", () => {
  // Black walls in the top two rows of a 7x7 but for one gap, at (3,2).
  const size = 7;
  const v = view(size, 1);
  for (let x = 0; x < size; x++) if (x !== 3) v.board[boardIndex(size, x, 2)] = stoneCode(1, "base");
  v.board[boardIndex(size, 3, 5)] = stoneCode(2, "base"); // white below, so the open side is no one's yet
  const style: any = tanuki();
  const ranked = rankMoves(v, style);
  const black = ranked.find((c) => c.x === 3 && c.y === 2 && c.axis === "base")!;
  const gray = ranked.find((c) => c.x === 3 && c.y === 2 && c.axis === "pattern")!;
  assert.ok(black && gray, "both stones are legal there");
  // Black wins the fourteen points behind the wall at once; gray would leave them no one's.
  assert.ok(black.score - gray.score >= 8 * style.ground, `black ${black.score}, gray ${gray.score}`);
});

test("bots: a stone of the other colour inside ground a bot already holds is charged for the ground it spoils", () => {
  const size = 7;
  const v = view(size, 1);
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 2)] = stoneCode(1, "base"); // black holds the top two rows
  v.board[boardIndex(size, 3, 5)] = stoneCode(2, "base");
  const style: any = tanuki();
  const inside = scoring.scoreMove(v, 3, 0, "pattern", style);
  const plain = scoring.scoreMove(v, 3, 0, "pattern", { ...style, ground: 0 });
  assert.equal(plain - inside, 8 * style.ground, "fourteen points lost, charged up to the cap of eight");
});

test("selfplay: a Japanese match is counted with its dead groups taken off, as the room counts it", () => {
  let dead = 0;
  for (const seed of [11, 12, 13, 14, 15, 16]) {
    const m = playMatch(seed, [heron(), tanuki(), oldToad(), moth()], { size: 9, scoring: "japanese" });
    const off = deadStones(m.board, 9);
    dead += off.length;
    const counted = m.board.slice();
    for (const at of off) counted[at] = 0;
    const ground = territoryScore(counted, 9);
    for (const r of m.results) {
      const sides = sidesOf(r.color);
      assert.deepEqual([r.baseTerritory, r.patternTerritory], [ground[sides.base], ground[sides.pattern]], `seed ${seed}, seat ${r.color}`);
    }
  }
  assert.ok(dead > 0, "some of these boards have dead stones on them");
});

// Opening room (2026-11-29): on a small board one of the four colours rarely got a foothold.
// A colour's first stones are paid for the distance to the nearest stone of any other colour.

test("bots: a colour's first stones are paid for room, more the further the other colours are", () => {
  const size = 9;
  const style: any = { ...randomStyle(), extension: 100 };
  const v = view(size, 1);
  v.board[boardIndex(size, 0, 0)] = stoneCode(2, "base"); // one white stone in the corner
  // Black has no stone yet. Four steps and more from white pays in full, one step a quarter.
  assert.equal(scoring.scoreMove(v, 4, 4, "base", style), 800);
  assert.equal(scoring.scoreMove(v, 6, 2, "base", style), 800, "further is not more");
  assert.equal(scoring.scoreMove(v, 2, 2, "base", style), 400);
  assert.equal(scoring.scoreMove(v, 1, 1, "base", style), 200);
  // Black's own stones do not crowd it: only other colours do.
  v.board[boardIndex(size, 8, 8)] = stoneCode(3, "base");
  assert.equal(scoring.scoreMove(v, 4, 4, "base", style), 800 + 80, "room in full, and the extension from its own stone four away");
});

test("bots: the room pay ends once a colour has more than six stones on the board", () => {
  const size = 13;
  const style: any = { ...randomStyle(), extension: 100 };
  const v = view(size, 1);
  for (let x = 0; x < 6; x++) v.board[boardIndex(size, x, 0)] = stoneCode(1, "base");
  assert.equal(scoring.scoreMove(v, 12, 12, "base", style), 800 + 15, "six stones: still paid");
  v.board[boardIndex(size, 6, 0)] = stoneCode(3, "base"); // a seventh black stone, the partner's
  assert.equal(scoring.scoreMove(v, 12, 12, "base", style), 15, "seven: only the extension is left");
});

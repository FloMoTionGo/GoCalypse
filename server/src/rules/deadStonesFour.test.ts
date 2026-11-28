import { test } from "node:test";
import assert from "node:assert/strict";
import { boardIndex, twinCode } from "./goRules";

// Dead stones read across all four colours (tasks/2026-11-21_welcome_lanterns_dead): a stone
// dies in any other colour's ground, not only in its own front's. rules/deadStones.ts.

const rules = () => require("./deadStones");
const deadStones = (board: number[], size: number): number[] => rules().deadStones(board, size);
const deadStonesBy = (board: number[], size: number): { at: number; by: string[] }[] => rules().deadStonesBy(board, size);

// B black and W white (the base front), G gray and T transparent (the pattern front), . empty.
const CODES: Record<string, number> = { ".": 0, B: 1, W: 2, G: 5, T: 7 };
const parse = (rows: string[]) => ({ board: rows.join("").split("").map((c) => CODES[c]), size: rows.length });
const deadOf = (rows: string[]) => {
  const { board, size } = parse(rows);
  return deadStones(board, size).map((i) => [i % size, Math.floor(i / size)]);
};

// The final board of replay mwdcrmvb-z4acenna (12 Nov 2026, 249 turns), in board codes.
const REPLAY = [
  "0002010702420",
  "5666707701225",
  "3313010011442",
  "0503101344540",
  "6611333314044",
  "8333011032420",
  "7071731124040",
  "8887888844504",
  "1830888440442",
  "0888208744440",
  "3080888440606",
  "0703788202020",
  "3020608440507",
];
const ROWS = "ABCDEFGHJKLMN";
const named = (size: number, at: number) => `${ROWS[Math.floor(at / size)]}${(at % size) + 1}`;

test("dead stones, four colours: the 12 Nov replay loses the 27 stones that stand in another colour's ground", () => {
  const size = REPLAY.length, board = REPLAY.join("").split("").map(Number);
  const want = "A4 A8 B1 B2 B3 B4 B5 B7 B8 B13 D2 D11 E1 E2 H11 J1 J3 K5 L1 L11 L13 M4 N1 N3 N5 N11 N13".split(" ");
  assert.deepEqual(deadStones(board, size).map((at) => named(size, at)).sort(), want.slice().sort());
});

test("dead stones, four colours: a stone inside the ground of a colour of the other front is dead", () => {
  assert.deepEqual(deadOf([
    "....B..",
    ".G..B..",
    "....B..",
    "BBBBB..",
    ".......",
    ".......",
    ".......",
  ]), [[1, 1]]);
});

test("dead stones, four colours: stones of two colours inside one ground both go", () => {
  assert.deepEqual(deadOf([
    "....B..",
    ".WG.B..",
    "....B..",
    "BBBBB..",
    ".......",
    ".......",
    ".......",
  ]), [[1, 1], [2, 1]]);
});

test("dead stones, four colours: stones of another front make no eyes, so a group between them is dead", () => {
  // Transparent's two points at the top are walled by black, not by transparent: no eyes.
  assert.deepEqual(deadOf([
    "B.T.T.B",
    "BTTTTTB",
    "BBBBBBB",
    ".......",
    ".......",
    ".......",
    ".......",
  ]).length, 7);
});

test("dead stones, four colours: a twin stone goes when neither of its colours lives there", () => {
  const size = 7;
  const { board } = parse([
    "....B..",
    ".W..B..",
    "....B..",
    "BBBBB..",
    ".......",
    ".......",
    ".......",
  ]);
  board[boardIndex(size, 1, 1)] = twinCode(2); // white and gray, both alone in black's ground
  assert.deepEqual(deadStones(board, size), [boardIndex(size, 1, 1)]);
});

test("dead stones, four colours: a twin stone stands while one of its colours lives, and walls its own colour's eyes", () => {
  const size = 7;
  const { board } = parse([
    "WWWWWB.",
    "W.W.WB.",
    "WWWWWB.",
    "BBBBBB.",
    ".......",
    ".......",
    ".......",
  ]);
  board[boardIndex(size, 1, 0)] = twinCode(2); // white and gray: in the wall of white's first eye
  assert.deepEqual(deadStones(board, size), []);
});

test("dead stones, four colours: each dead stone names the colours it died to", () => {
  const { board, size } = parse([
    "....B..",
    ".G..B..",
    "....B..",
    "BBBBB..",
    ".......",
    ".......",
    ".......",
  ]);
  assert.deepEqual(deadStonesBy(board, size), [{ at: boardIndex(size, 1, 1), by: ["black"] }]);
  const replay = REPLAY.join("").split("").map(Number), n = REPLAY.length;
  const by = new Map(deadStonesBy(replay, n).map((d) => [named(n, d.at), d.by]));
  assert.deepEqual(by.get("K5"), ["transparent"], "the white stone in transparent's ground");
  assert.deepEqual(by.get("D11"), ["white"], "a gray stone in white's ground");
  assert.deepEqual(by.get("J1"), ["transparent"], "a black stone in transparent's ground");
});

test("dead stones, four colours: with no living group on the board nothing is dead", () => {
  assert.deepEqual(deadOf([
    ".....",
    ".B.G.",
    ".....",
    ".T.W.",
    ".....",
  ]), []);
});

test("dead stones, four colours: a stone in the open stands though another colour lives elsewhere", () => {
  assert.deepEqual(deadOf([
    "B.B.B....",
    "BBBBB....",
    ".........",
    ".........",
    ".....G...",
    ".........",
    ".........",
    ".........",
    ".........",
  ]), []);
});

test("dead stones, four colours: driftwood is a wall for every colour and is never dead", () => {
  const size = 7;
  const { board } = parse([
    "....B..",
    ".G..B..",
    "....B..",
    "BBBBB..",
    ".......",
    ".......",
    ".......",
  ]);
  board[boardIndex(size, 2, 2)] = 9;
  assert.deepEqual(deadStones(board, size), [boardIndex(size, 1, 1)]);
});

test("dead stones, four colours: a 25x25 board of many small groups in four colours takes no time", () => {
  const size = 25;
  const board = new Array(size * size).fill(0);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if ((x * 3 + y * 5) % 4 === 0) board[y * size + x] = 1 + ((x * 7 + y * 3) % 8);
  const before = board.slice();
  const t0 = Date.now();
  deadStones(board, size);
  assert.deepEqual(board, before);
  assert.ok(Date.now() - t0 < 500, `${Date.now() - t0} ms`);
});

// From the review of the first cut (tasks/2026-11-21_welcome_lanterns_dead): boards it got wrong.

test("dead stones, four colours: a stone inside a wall's only ground is dead, though its own colour stands beyond the wall", () => {
  assert.deepEqual(deadOf([
    ".....BW..",
    ".....BW.B",
    ".....BW..",
    ".....BW..",
    ".....BWWW",
    ".....BBBB",
    ".........",
    ".........",
    ".........",
  ]), [[8, 1]]);
  assert.deepEqual(deadOf([
    "....B.W..",
    "....B.W.B",
    "....B.W..",
    "....B.W..",
    "....B.WWW",
    "....B....",
    "....BBBBB",
    ".........",
    ".........",
  ]), [[8, 1]], "and with a neutral line between the two walls");
});

test("dead stones, four colours: a stone in one of a group's two eyes is dead, whoever stands outside the group", () => {
  for (const outside of ["B", "G"]) {
    assert.deepEqual(deadOf([
      ".........",
      ".OOOOOOO.",
      ".OWWWWWO.",
      ".OW.WB.WO",
      ".OWWWWWO.",
      ".OOOOOOO.",
      ".........",
      ".........",
      ".........",
    ].map((row) => row.replace(/O/g, outside))), [[5, 3]], `${outside} outside`);
  }
});

test("dead stones, four colours: driftwood in an eye's wall leaves it an eye", () => {
  const eyes = parse([
    "W.W.WB...",
    "WWWWWB...",
    "BBBBBB...",
    ".........",
    ".........",
    ".........",
    ".........",
    ".........",
    ".........",
  ]);
  eyes.board[boardIndex(eyes.size, 4, 0)] = 9;
  assert.deepEqual(deadStones(eyes.board, eyes.size), [], "two eyes, one of them walled by driftwood");
  const wall = parse([
    "...W.....",
    ".B.W.....",
    "...W.....",
    "WWWW.....",
    ".........",
    ".........",
    ".........",
    ".........",
    ".........",
  ]);
  wall.board[boardIndex(wall.size, 3, 2)] = 9;
  assert.deepEqual(deadStones(wall.board, wall.size), [boardIndex(wall.size, 1, 1)], "a wall with driftwood in it still holds its ground");
});

test("dead stones, four colours: plain stones chained to a twin die without it when the twin's other colour lives", () => {
  const { board, size } = parse([
    "....B....",
    ".W..B....",
    ".W..B....",
    "BWBBB....",
    "GGGB.....",
    "G.GB.....",
    "GGGB.....",
    "G.GB.....",
    "GGGB.....",
  ]);
  board[boardIndex(size, 1, 3)] = twinCode(2); // white and gray: its gray lives on two eyes below
  // The black stone at the left edge goes too: cut off from black, on its last liberty between gray and the dead white.
  assert.deepEqual(deadStones(board, size), [boardIndex(size, 1, 1), boardIndex(size, 1, 2), boardIndex(size, 0, 3)]);
});

test("dead stones, four colours: a twin in the wall of its own colour's eye keeps that eye", () => {
  const { board, size } = parse([
    "WWWWWB...",
    "W.W.WB...",
    "WWWWWB...",
    "BBBBBB...",
    ".........",
    ".........",
    ".........",
    ".........",
    ".........",
  ]);
  board[boardIndex(size, 1, 0)] = twinCode(2);
  assert.deepEqual(deadStones(board, size), [], "17 points inside black's wall: only the two eyes save it");
  board[boardIndex(size, 1, 0)] = 1; // a black stone there instead: white takes it and has its two eyes
  assert.deepEqual(deadStones(board, size), [boardIndex(size, 1, 0)], "a black stone in that wall is the dead one");
});

test("dead stones, four colours: stones between two living colours died to both, in the colours' order", () => {
  const { board, size } = parse([
    "...BW........",
    "...BW........",
    "GGGBW........",
    "G.GWW........",
    "GGGW.........",
    "G.GW.........",
    "GGGW.........",
    "WWWW.........",
    ".............",
    ".............",
    ".............",
    ".............",
    ".............",
  ]);
  assert.deepEqual(deadStonesBy(board, size), [0, 1, 2].map((y) => ({ at: boardIndex(size, 3, y), by: ["white", "gray"] })));
});

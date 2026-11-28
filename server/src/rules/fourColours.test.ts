import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCaptures, boardIndex, DRIFTWOOD, stoneCode, twinCode } from "./goRules";

// Four colours on one board (tasks/2026-11-11_four_colours). Every colour is its own side:
// black, white, gray and transparent all fight each other, and only driftwood is a wall.
//  - A captured stone is a prisoner unless the capturing player holds its colour (D1), on
//    the total of the colour that took it (D2).
//  - An empty region is territory for the one colour every stone around it shows (D3).
//  - The room and self-play count a finished board with one function, countGame. On a
//    Japanese table each colour's dead stones are split evenly between its holders (D7).

// Read loosely: these were written before the functions they call.
const rules: any = require("./goRules");
const endgame: any = require("./endgame");

// B black and W white (players 1 and 2), G gray and T transparent (players 1 and 3),
// D driftwood, X player 1's twin (black and gray), . empty.
const CODES: Record<string, number> = { ".": 0, B: 1, W: 2, G: 5, T: 7, D: DRIFTWOOD, X: twinCode(1) };
const parse = (rows: string[]) => ({ board: rows.join("").split("").map((c) => CODES[c]), size: rows.length });
const territory = (rows: string[]) => {
  const { board, size } = parse(rows);
  return endgame.territoryScore(board, size);
};
const taken = (color: number, by: number) => ({ point: { x: 0, y: 0 }, color, view: "base", by });

// ---- prisoners (D1, D2) ----------------------------------------------------------

test("four colours: a capture names the stone that made it", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 0, 0)] = stoneCode(2, "base");
  board[boardIndex(size, 1, 0)] = stoneCode(1, "pattern");
  board[boardIndex(size, 0, 1)] = stoneCode(1, "pattern");
  const captured = applyCaptures(board, size, 0, 1, stoneCode(1, "pattern")) as any[];
  assert.equal(captured.length, 1);
  assert.equal(captured[0].by, stoneCode(1, "pattern"));
});

test("four colours: a rival colour's stones are prisoners on the total of the colour that took them", () => {
  // Player 1 (black and gray) takes a white stone.
  assert.equal(rules.prisonerAxis(1, taken(2, stoneCode(1, "pattern"))), "pattern", "with its gray");
  assert.equal(rules.prisonerAxis(1, taken(2, stoneCode(1, "base"))), "base", "with its black");
  // And a transparent one, which the two fronts never let black take for points.
  assert.equal(rules.prisonerAxis(1, taken(7, stoneCode(1, "base"))), "base");
});

test("four colours: stones of a colour you hold are smothered, never prisoners", () => {
  for (const [what, code] of [["its own black", 1], ["its own gray", 5], ["player 3's black", 3], ["player 2's gray", 6], ["player 2's twin, which shows gray", twinCode(2)]] as [string, number][]) {
    assert.equal(rules.prisonerAxis(1, taken(code, stoneCode(1, "base"))), null, what);
  }
});

test("four colours: an item that carries an ally's stone books its captures on the carrier's matching colour", () => {
  // Player 3's black stone lands for player 1: black is player 1's first colour.
  assert.equal(rules.prisonerAxis(1, taken(2, stoneCode(3, "base"))), "base");
  // Player 2's gray stone lands for player 1: gray is player 1's second colour.
  assert.equal(rules.prisonerAxis(1, taken(4, stoneCode(2, "pattern"))), "pattern");
});

test("four colours: a twin's captures count on its first colour", () => {
  assert.equal(rules.prisonerAxis(1, taken(2, twinCode(1))), "base");
});

// ---- territory (D3) ------------------------------------------------------------------

test("four colours: a region belongs to the one colour every stone around it shows", () => {
  const t = territory([
    ".B.W.",
    ".B.W.",
    ".B.W.",
    ".B.W.",
    ".B.W.",
  ]);
  assert.deepEqual(t, { black: 5, white: 5, gray: 0, transparent: 0 }); // the middle column is between two colours
  // Gray and transparent own ground exactly as black and white do.
  assert.deepEqual(territory([".G.T.", ".G.T.", ".G.T.", ".G.T.", ".G.T."]), { black: 0, white: 0, gray: 5, transparent: 5 });
});

test("four colours: ground walled in by a player's own two colours belongs to no one", () => {
  // Player 1's black and gray wall the left column in together.
  const t = territory([
    ".B...",
    ".B...",
    ".G...",
    ".G...",
    ".G...",
  ]);
  assert.deepEqual(t, { black: 0, white: 0, gray: 0, transparent: 0 });
});

test("four colours: a stone of another colour inside a region spoils it, whichever click placed it", () => {
  const black = ["BBBBB", ".....", ".....", ".....", "....."];
  assert.equal(territory(black).black, 20);
  for (const inside of ["W", "G", "T"]) {
    const rows = black.slice();
    rows[3] = `..${inside}..`;
    assert.deepEqual(territory(rows), { black: 0, white: 0, gray: 0, transparent: 0 }, inside);
  }
});

test("four colours: driftwood and the board edge border no one", () => {
  // Driftwood closes black's wall, and a log inside black's ground spoils nothing.
  const t = territory([
    ".B...",
    ".B...",
    ".D...",
    "DB...",
    ".B...",
  ]);
  assert.equal(t.black, 19);
  // Ground walled in by driftwood alone is no one's.
  assert.deepEqual(territory([".D.", ".D.", ".D."]), { black: 0, white: 0, gray: 0, transparent: 0 });
});

test("four colours: a twin fits a wall of either of its colours, and alone it owns nothing", () => {
  assert.equal(territory([".B...", ".X...", ".B...", ".B...", ".B..."]).black, 20, "in a black wall");
  assert.equal(territory([".G...", ".X...", ".G...", ".G...", ".G..."]).gray, 20, "in a gray wall");
  assert.deepEqual(territory([".X.", "...", "..."]), { black: 0, white: 0, gray: 0, transparent: 0 }, "alone it shows two colours");
});

test("four colours: territoryOwners is one map over the board and sums to territoryScore", () => {
  const { board, size } = parse([".B.G.", ".B.G.", ".B.G.", ".B.T.", ".B.T."]);
  const owners: number[] = endgame.territoryOwners(board, size);
  const totals = endgame.territoryScore(board, size);
  assert.equal(owners.length, size * size);
  assert.deepEqual(totals, { black: 5, white: 0, gray: 0, transparent: 0 });
  for (const side of ["black", "white", "gray", "transparent"] as const) {
    assert.equal(owners.filter((c) => c === endgame.SIDE_CODE[side]).length, totals[side], side);
  }
  assert.deepEqual([owners[0], owners[2], owners[4]], [endgame.SIDE_CODE.black, 0, 0]); // the right column touches gray and transparent
});

test("four colours: regionAt names the one colour that owns a region, and isSettled needs that owner", () => {
  const { board, size } = parse([".B.W.", ".B.W.", ".B.W.", ".B.W.", ".B.W."]);
  assert.deepEqual(endgame.regionAt(board, size, 0), { region: 5, owner: "black" });
  assert.deepEqual(endgame.regionAt(board, size, 2), { region: 5, owner: null });
  assert.deepEqual(endgame.regionAt(board, size, 1), { region: 0, owner: null }, "a stone is in no region");
  assert.equal(endgame.isSettled(size, 5, "black"), true);
  assert.equal(endgame.isSettled(size, 5, null), false, "ground between two colours is never settled");
  assert.equal(endgame.isSettled(size, 2 * size + 1, "black"), false, "nor is open board that one colour touches");
});

// ---- the count (D4, D7) ----------------------------------------------------------------

const SEATS = [1, 2, 3, 4];
const none = () => SEATS.map(() => ({ base: 0, pattern: 0 }));
const count = (rows: string[], mode: string, prisoners = none()) => {
  const { board, size } = parse(rows);
  return endgame.countGame(board, size, mode, SEATS, prisoners);
};

/** Black's corner of sixteen points on a 9x9 board, with `inside` laid over its first rows. */
function corner(inside: string[]): string[] {
  const rows = ["....B....", "....B....", "....B....", "....B....", "BBBBB....", ".........", ".........", ".........", "........."];
  inside.forEach((row, y) => (rows[y] = row + rows[y].slice(row.length)));
  return rows;
}

test("countGame: a GoCalypse table takes nothing off", () => {
  const c = count(corner(["....", ".W.."]), "gocalypse");
  assert.deepEqual(c.dead, []);
  assert.equal(c.results[0].baseTerritory, 56, "only the open side: a white stone stands in the corner");
  assert.deepEqual(c.prisoners, none());
});

test("countGame: a Japanese table splits each colour's dead stones evenly between its two holders", () => {
  const c = count(corner(["WW..", "....", "WW.."]), "japanese");
  assert.equal(c.dead.length, 4);
  assert.deepEqual(c.prisoners, [{ base: 2, pattern: 0 }, { base: 0, pattern: 0 }, { base: 2, pattern: 0 }, { base: 0, pattern: 0 }]);
  assert.equal(c.results[0].baseTerritory, 72, "the open side and the whole corner");
  assert.equal(c.owners[0], endgame.SIDE_CODE.black, "a dead stone's point is ground on the map");
});

test("countGame: the split rounds down over the whole board, not per group", () => {
  // Two dead groups, of three and of two: five stones give each black seat 2, not 1 + 1.
  const c = count(corner(["WWW.", "....", "WW.."]), "japanese");
  assert.equal(c.dead.length, 5);
  assert.deepEqual(c.prisoners.map((p: any) => p.base), [2, 0, 2, 0]);
});

test("countGame: a stone hemmed in by two colours goes to both, and a seat that holds both counts it on each total", () => {
  // Black lives on the left, gray on the right, and two white stones lie between them.
  const c = count([
    "..BWWG...",
    "..B..G...",
    "..BBGG...",
    "BBB..GGGG",
    ".........",
    ".........",
    ".........",
    ".........",
    ".........",
  ], "japanese");
  assert.equal(c.dead.length, 2);
  assert.deepEqual(c.prisoners, [
    { base: 1, pattern: 1 }, // black and gray: half of each colour's two
    { base: 0, pattern: 0 }, // white and gray: it holds the dead stones' colour
    { base: 1, pattern: 0 }, // black and transparent
    { base: 0, pattern: 0 },
  ]);
  assert.equal(c.owners[boardIndex(9, 3, 0)], 0, "and their ground is no one's");
});

test("countGame: a holder who holds the dead stone's colour gets no share of it, and the partner still gets only half", () => {
  // Gray stones dead in black's corner. Player 1 holds black and gray; player 3 black and transparent.
  const c = count(corner(["GGG.", "...."]), "japanese");
  assert.equal(c.dead.length, 3);
  assert.deepEqual(c.prisoners.map((p: any) => p.base), [0, 0, 1, 0]);
  assert.deepEqual(c.prisoners.map((p: any) => p.pattern), [0, 0, 0, 0]);
});

test("countGame: captures made during the game are not split", () => {
  const during = [{ base: 3, pattern: 1 }, { base: 0, pattern: 5 }, { base: 1, pattern: 0 }, { base: 2, pattern: 2 }];
  const c = count(corner(["WW..", "....", "WW.."]), "japanese", during);
  assert.deepEqual(c.prisoners, [{ base: 5, pattern: 1 }, { base: 0, pattern: 5 }, { base: 3, pattern: 0 }, { base: 2, pattern: 2 }]);
  assert.deepEqual(during[0], { base: 3, pattern: 1 }, "what was passed in is left alone");
  assert.equal(c.results[0].basePrisoners, 5);
});

test("countGame: a Chinese table frees the dead group's ground and books no prisoners", () => {
  const c = count(corner(["WW..", "....", "WW.."]), "chinese");
  assert.equal(c.dead.length, 4);
  assert.deepEqual(c.prisoners, none());
  assert.equal(c.results[0].baseTerritory, 72);
  assert.equal(c.results[0].baseCounted, 9, "black's nine stones");
  assert.equal(c.results[1].baseCounted, 0, "white has none left");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCaptures,
  axisOf,
  boardIndex,
  canPlaceNeutral,
  DRIFTWOOD,
  findGroup,
  flipStone,
  isSuicide,
  ownerOf,
  prisonerAxis,
  stoneCode,
  twinCode,
} from "./goRules";

// Player identity: 1 = black+gray, 2 = white+gray, 3 = black+transparent, 4 = white+transparent.
// A move chooses which axis that stone fights on:
//   stoneCode(player, "base")    -> solid black/white, neutral (a wall) on the pattern view.
//   stoneCode(player, "pattern") -> gray/transparent, neutral (a wall) on the base view.

test("stoneCode / ownerOf / axisOf round-trip", () => {
  const base = stoneCode(3, "base");
  const pattern = stoneCode(3, "pattern");
  assert.equal(ownerOf(base), 3);
  assert.equal(axisOf(base), "base");
  assert.equal(ownerOf(pattern), 3);
  assert.equal(axisOf(pattern), "pattern");
  assert.notEqual(base, pattern);
});

test("base-axis stones from different players (1 black, 3 black) merge and are captured together", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 2, 2)] = stoneCode(1, "base"); // black, player 1
  board[boardIndex(size, 2, 3)] = stoneCode(3, "base"); // black, player 3 -- merges with the above
  board[boardIndex(size, 1, 2)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 3, 2)] = stoneCode(4, "base"); // white
  board[boardIndex(size, 2, 1)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 1, 3)] = stoneCode(4, "base"); // white
  board[boardIndex(size, 3, 3)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 2, 4)] = stoneCode(4, "base"); // white, last move -- completes the surround

  const captured = applyCaptures(board, size, 2, 4, stoneCode(4, "base"));
  const owners = captured.map((c) => ownerOf(c.color)).sort();
  assert.equal(captured.length, 2);
  assert.deepEqual(owners, [1, 3]);
});

test("a pattern-axis (gray or transparent) stone is a wall on the base view: blocks, but can't be captured or merged there", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 2, 2)] = stoneCode(1, "base"); // black, the target
  board[boardIndex(size, 1, 2)] = stoneCode(3, "pattern"); // pattern-axis wall -- occupies but neutral on base
  board[boardIndex(size, 3, 2)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 2, 1)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 2, 3)] = stoneCode(2, "base"); // white, last move -- all 4 sides now occupied

  const captured = applyCaptures(board, size, 2, 3, stoneCode(2, "base"));
  assert.equal(captured.length, 1);
  assert.equal(ownerOf(captured[0].color), 1);
});

test("a base-axis move DOES smother a pattern group whose last liberty it fills", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  // A lone gray stone (player 1) surrounded by transparent stones (rivals on
  // pattern) plus one base-axis stone as the actual last move.
  board[boardIndex(size, 2, 2)] = stoneCode(1, "pattern"); // gray
  board[boardIndex(size, 1, 2)] = stoneCode(3, "pattern"); // transparent -- pattern rival
  board[boardIndex(size, 3, 2)] = stoneCode(3, "pattern"); // transparent
  board[boardIndex(size, 2, 1)] = stoneCode(3, "pattern"); // transparent
  board[boardIndex(size, 2, 3)] = stoneCode(2, "base"); // white, last move -- a base-axis move

  // No liberties left is no liberties left, whoever filled the last one.
  const captured = applyCaptures(board, size, 2, 3, stoneCode(2, "base"));
  assert.equal(captured.length, 1);
  assert.equal(ownerOf(captured[0].color), 1);
  assert.equal(board[boardIndex(size, 2, 2)], 0);
});

test("a group hemmed in by one single colour dies: four white base stones kill a gray stone", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  // The reported case: only ONE colour around a stone of another pattern.
  // None of these white stones fights the pattern war at all -- they just
  // occupy every free point the gray stone had.
  board[boardIndex(size, 2, 2)] = stoneCode(1, "pattern"); // gray
  board[boardIndex(size, 1, 2)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 3, 2)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 2, 1)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 2, 3)] = stoneCode(2, "base"); // white, last move

  const captured = applyCaptures(board, size, 2, 3, stoneCode(2, "base"));
  assert.equal(captured.length, 1);
  assert.equal(ownerOf(captured[0].color), 1);
  assert.equal(axisOf(captured[0].color), "pattern");
});

test("a mixed ring of walls and rivals kills a multi-stone group", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  // Black chain (1,1)-(2,1) surrounded by a mixture: white base stones (rivals
  // on its own front), a gray stone and a transparent stone (walls that
  // fight a different war entirely), and driftwood.
  board[boardIndex(size, 1, 1)] = stoneCode(1, "base"); // black
  board[boardIndex(size, 2, 1)] = stoneCode(3, "base"); // black, merges
  board[boardIndex(size, 0, 1)] = stoneCode(2, "pattern"); // gray wall
  board[boardIndex(size, 1, 0)] = DRIFTWOOD;
  board[boardIndex(size, 2, 0)] = stoneCode(4, "pattern"); // transparent wall
  board[boardIndex(size, 3, 1)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 1, 2)] = stoneCode(4, "base"); // white
  board[boardIndex(size, 2, 2)] = stoneCode(2, "base"); // white, last move

  const captured = applyCaptures(board, size, 2, 2, stoneCode(2, "base"));
  assert.equal(captured.length, 2);
  assert.deepEqual(captured.map((c) => ownerOf(c.color)).sort(), [1, 3]);
});

test("your own stone can smother your own group on the other front", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Player 1's gray stone in the corner, with player 1's own solid black
  // stone about to take its last liberty. It dies all the same.
  board[boardIndex(size, 0, 0)] = stoneCode(1, "pattern"); // gray
  board[boardIndex(size, 1, 0)] = stoneCode(1, "base"); // own black stone
  board[boardIndex(size, 0, 1)] = stoneCode(1, "base"); // own black stone, last move

  const captured = applyCaptures(board, size, 0, 1, stoneCode(1, "base"));
  assert.equal(captured.length, 1);
  assert.equal(ownerOf(captured[0].color), 1);
  assert.equal(board[boardIndex(size, 0, 0)], 0);
});

test("allies on the same front are never smothered by each other's placements", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Player 1 and player 3 are both black: (0,0) has no liberties of its own,
  // but it merges with the stone just placed, so this is the suicide question,
  // not a capture. applyCaptures must leave it alone.
  board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  board[boardIndex(size, 1, 0)] = stoneCode(2, "base"); // white
  board[boardIndex(size, 0, 1)] = stoneCode(3, "base"); // black, last move -- merges with (0,0)

  const captured = applyCaptures(board, size, 0, 1, stoneCode(3, "base"));
  assert.equal(captured.length, 0);
  assert.equal(board[boardIndex(size, 0, 0)], stoneCode(1, "base"));
});

test("that same pattern-view kill DOES happen when the last move is itself pattern-axis", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 2, 2)] = stoneCode(1, "pattern"); // gray
  board[boardIndex(size, 1, 2)] = stoneCode(3, "pattern"); // transparent
  board[boardIndex(size, 3, 2)] = stoneCode(3, "pattern"); // transparent
  board[boardIndex(size, 2, 1)] = stoneCode(3, "pattern"); // transparent
  board[boardIndex(size, 2, 3)] = stoneCode(3, "pattern"); // transparent, last move

  const captured = applyCaptures(board, size, 2, 3, stoneCode(3, "pattern"));
  assert.equal(captured.length, 1);
  assert.equal(ownerOf(captured[0].color), 1);
  assert.equal(axisOf(captured[0].color), "pattern");
});

test("a wall neighbor blocks a liberty without joining the group", () => {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 2, 2)] = stoneCode(1, "base");
  board[boardIndex(size, 2, 3)] = stoneCode(3, "pattern"); // pattern-axis wall, adjacent

  const { group, liberties } = findGroup(board, size, 2, 2, "base");
  assert.equal(group.length, 1); // did not merge
  assert.equal(liberties, 3); // 4 sides minus the one the wall occupies
});

test("suicide is checked only on the placed stone's own axis", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Center surrounded on all 4 sides by pattern-axis (gray/transparent) stones -- a
  // base-axis placement here has 0 real base-view liberties (all neighbors
  // are walls on the base view, so none merge and none are empty).
  board[boardIndex(size, 0, 1)] = stoneCode(3, "pattern");
  board[boardIndex(size, 2, 1)] = stoneCode(3, "pattern");
  board[boardIndex(size, 1, 0)] = stoneCode(3, "pattern");
  board[boardIndex(size, 1, 2)] = stoneCode(3, "pattern");
  board[boardIndex(size, 1, 1)] = stoneCode(1, "base");

  assert.equal(isSuicide(board, size, 1, 1), true);
});

test("not suicide when a real liberty or an allied merge exists on the placed stone's own axis", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 0, 1)] = stoneCode(3, "pattern"); // wall on base view
  board[boardIndex(size, 2, 1)] = stoneCode(3, "pattern"); // wall on base view
  board[boardIndex(size, 1, 0)] = stoneCode(2, "base"); // white -- occupied, blocks
  // (1, 2) left empty -> a real liberty on the base view
  board[boardIndex(size, 1, 1)] = stoneCode(1, "base");

  assert.equal(isSuicide(board, size, 1, 1), false);
});

test("driftwood is owned by no one and is a wall on both views", () => {
  assert.equal(ownerOf(DRIFTWOOD), 0);
  const size = 3;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 1, 1)] = stoneCode(1, "base");
  board[boardIndex(size, 1, 0)] = DRIFTWOOD;
  const base = findGroup(board, size, 1, 1, "base");
  assert.equal(base.group.length, 1);
  assert.equal(base.liberties, 3);

  // A lone driftwood surrounded by rivals on every view is never captured.
  const b2 = new Array(size * size).fill(0);
  b2[boardIndex(size, 1, 1)] = DRIFTWOOD;
  b2[boardIndex(size, 0, 1)] = stoneCode(2, "base");
  b2[boardIndex(size, 2, 1)] = stoneCode(2, "base");
  b2[boardIndex(size, 1, 0)] = stoneCode(4, "pattern");
  b2[boardIndex(size, 1, 2)] = stoneCode(4, "pattern");
  assert.equal(applyCaptures(b2, size, 1, 2, stoneCode(4, "pattern")).length, 0);
  assert.equal(applyCaptures(b2, size, 2, 1, stoneCode(2, "base")).length, 0);
  assert.equal(b2[boardIndex(size, 1, 1)], DRIFTWOOD);
});

test("driftwood can't be dropped where it would smother a group", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Black corner stone at (0,0) with one liberty left at (1,0).
  board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  board[boardIndex(size, 0, 1)] = stoneCode(2, "base");
  assert.equal(canPlaceNeutral(board, size, 1, 0), false);
  assert.equal(canPlaceNeutral(board, size, 2, 2), true);
  assert.equal(canPlaceNeutral(board, size, 0, 1), false); // occupied
});

test("a protected (warded) group survives with zero liberties", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  board[boardIndex(size, 1, 0)] = stoneCode(2, "base");
  board[boardIndex(size, 0, 1)] = stoneCode(2, "base"); // last move
  const warded = new Set([boardIndex(size, 0, 0)]);
  const captured = applyCaptures(board, size, 0, 1, stoneCode(2, "base"), (i) => warded.has(i));
  assert.equal(captured.length, 0);
  assert.equal(board[boardIndex(size, 0, 0)], stoneCode(1, "base"));
  // Same position without the ward: captured.
  assert.equal(applyCaptures(board, size, 0, 1, stoneCode(2, "base")).length, 1);
});

test("flipStone moves a stone to its other axis and captures on the new view", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Gray (player 1) at (0,0), hemmed in by a transparent stone and ...
  board[boardIndex(size, 0, 0)] = stoneCode(1, "pattern");
  board[boardIndex(size, 1, 0)] = stoneCode(3, "pattern");
  // ... player 3's solid black stone at (0,1), which flips to transparent.
  board[boardIndex(size, 0, 1)] = stoneCode(3, "base");
  const captured = flipStone(board, size, 0, 1);
  assert.ok(captured);
  assert.equal(captured!.length, 1);
  assert.equal(ownerOf(captured![0].color), 1);
  assert.equal(board[boardIndex(size, 0, 1)], stoneCode(3, "pattern"));
  assert.equal(board[boardIndex(size, 0, 0)], 0);
});

test("flipStone refuses a flip that leaves the flipped stone without liberties", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Solid black corner stone whose neighbours are transparent (rivals of gray on the pattern view).
  board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  board[boardIndex(size, 1, 0)] = stoneCode(3, "pattern");
  board[boardIndex(size, 0, 1)] = stoneCode(3, "pattern");
  const before = board.slice();
  assert.equal(flipStone(board, size, 0, 0), null);
  assert.deepEqual(board, before);
});

test("flipStone captures a former group-mate the flip strands", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  // Black chain (0,0)-(1,0) whose only liberties come through (1,0).
  board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  board[boardIndex(size, 1, 0)] = stoneCode(3, "base");
  board[boardIndex(size, 0, 1)] = stoneCode(2, "base");
  // Flipping (1,0) to pattern turns it into a wall on the base view, so (0,0)
  // is left with nothing to breathe -- and no liberties means dead.
  const captured = flipStone(board, size, 1, 0);
  assert.ok(captured);
  assert.equal(captured!.length, 1);
  assert.equal(ownerOf(captured![0].color), 1);
  assert.equal(board[boardIndex(size, 0, 0)], 0);
  assert.equal(board[boardIndex(size, 1, 0)], stoneCode(3, "pattern"));
});

// ---- cross-front kills (ideas.md §11.6) --------------------------------------------
// A capture is cross-front when the stone that took the dead group's last
// liberty does not fight on that group's front. The stones still die; the room
// books no prisoners for them.

// Four colours: whose prisoner a captured stone is depends on the stone that took it and on
// the colours of the player who is credited (prisonerAxis), not on a front.

/** A gray (player 1) stone at (2,2) on a 5x5 board, hemmed in on three sides by transparent stones. */
function grayInAtari() {
  const size = 5;
  const board = new Array(size * size).fill(0);
  board[boardIndex(size, 2, 2)] = stoneCode(1, "pattern");
  board[boardIndex(size, 1, 2)] = stoneCode(3, "pattern");
  board[boardIndex(size, 3, 2)] = stoneCode(3, "pattern");
  board[boardIndex(size, 2, 1)] = stoneCode(3, "pattern");
  return { size, board };
}

test("four colours: a white stone filling a gray group's last liberty takes it as a prisoner on its white total", () => {
  const { size, board } = grayInAtari();
  board[boardIndex(size, 2, 3)] = stoneCode(4, "base");
  const captured = applyCaptures(board, size, 2, 3, stoneCode(4, "base"));
  assert.equal(captured.length, 1);
  assert.equal(captured[0].view, "pattern");
  assert.equal(prisonerAxis(4, captured[0]), "base"); // player 4 holds white and transparent, not gray
});

test("four colours: a transparent stone taking the same gray group books it on the transparent total", () => {
  const { size, board } = grayInAtari();
  board[boardIndex(size, 2, 3)] = stoneCode(3, "pattern");
  const captured = applyCaptures(board, size, 2, 3, stoneCode(3, "pattern"));
  assert.equal(captured.length, 1);
  assert.equal(prisonerAxis(3, captured[0]), "pattern");
});

test("four colours: a twin stone's capture is a prisoner on its owner's first colour", () => {
  const { size, board } = grayInAtari();
  board[boardIndex(size, 2, 3)] = twinCode(4); // white and transparent
  const captured = applyCaptures(board, size, 2, 3, twinCode(4));
  assert.equal(captured.length, 1);
  assert.equal(prisonerAxis(4, captured[0]), "base");
});

test("four colours: a Turn the Lantern capture is judged by the flipped stone's new colour", () => {
  const size = 3;
  // Player 3's black stone turns transparent and takes the gray stone beside it: a prisoner on transparent.
  const same = new Array(size * size).fill(0);
  same[boardIndex(size, 0, 0)] = stoneCode(1, "pattern");
  same[boardIndex(size, 1, 0)] = stoneCode(3, "pattern");
  same[boardIndex(size, 0, 1)] = stoneCode(3, "base");
  const took = flipStone(same, size, 0, 1)!;
  assert.equal(took.length, 1);
  assert.equal(prisonerAxis(3, took[0]), "pattern");
  // A black stone stranded by the flip dies too, and player 3 holds black: smothered, no prisoner.
  const left = new Array(size * size).fill(0);
  left[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  left[boardIndex(size, 1, 0)] = stoneCode(3, "base");
  left[boardIndex(size, 0, 1)] = stoneCode(2, "base");
  const stranded = flipStone(left, size, 1, 0)!;
  assert.equal(stranded.length, 1);
  assert.equal(prisonerAxis(3, stranded[0]), null);
});

test("driftwood: a point needs at least one empty neighbour, however many it has", () => {
  const size = 3;
  const empty = () => new Array(size * size).fill(0);
  const wall = (board: number[], points: number[][]) => {
    for (const [x, y] of points) board[y * size + x] = DRIFTWOOD;
    return board;
  };
  assert.equal(canPlaceNeutral(wall(empty(), [[0, 1], [2, 1], [1, 0], [1, 2]]), size, 1, 1), false, "the middle, walled in on four sides");
  assert.equal(canPlaceNeutral(wall(empty(), [[1, 0], [0, 1]]), size, 0, 0), false, "a corner, on its two sides");
  assert.equal(canPlaceNeutral(wall(empty(), [[0, 0], [2, 0], [1, 1]]), size, 1, 0), false, "an edge, on its three sides");
  assert.equal(canPlaceNeutral(wall(empty(), [[0, 1], [2, 1], [1, 0]]), size, 1, 1), true, "one empty neighbour is enough");
  assert.equal(canPlaceNeutral(wall(empty(), [[1, 0]]), size, 0, 0), true, "a corner with one side open");
});

// A liberty is a point, not a side of a stone: an empty point that touches four stones of a
// group is one liberty of it, however many of its stones it touches. The bots read atari
// (one liberty) and two liberties off this count.
test("an empty point touching four stones of a group is one liberty of it, not four", () => {
  const size = 3;
  const board = new Array(size * size).fill(0);
  for (let i = 0; i < board.length; i++) board[i] = stoneCode(1, "base");
  board[boardIndex(size, 1, 1)] = 0; // the hole in a ring of eight
  const { group, liberties } = findGroup(board, size, 0, 0, "base");
  assert.equal(group.length, 8);
  assert.equal(liberties, 1);
});

test("two holes in a big group are two liberties, whatever number of its stones each touches", () => {
  const size = 5;
  const board = new Array(size * size).fill(stoneCode(1, "base"));
  board[boardIndex(size, 1, 1)] = 0; // touches four stones
  board[boardIndex(size, 0, 4)] = 0; // a corner: touches two
  const { group, liberties } = findGroup(board, size, 2, 2, "base");
  assert.equal(group.length, 23);
  assert.equal(liberties, 2);
});

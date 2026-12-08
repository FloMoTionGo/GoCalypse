import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCaptures, DRIFTWOOD, isSuicide, isTwin, prisonerAxis, stoneCode, twinCode } from "../rules/goRules";
import { finalResults, Prisoners, SCORING_MODES, ScoringMode, stoneScore, territoryScore } from "../rules/endgame";
import { Rng } from "./rng";

// Read loosely: these were written before the module they call (bots/playout.ts).
const P = () => require("./playout") as any;
type PlayoutStart = any;
const preparePlayout = (s: PlayoutStart) => P().preparePlayout(s);
const playout = (position: any, rng: Rng, out: Float64Array): void => P().playout(position, rng, out);
const playoutBoard = (position: any, rng: Rng): number[] => P().playoutBoard(position, rng);
const playStones = (position: any, moves: { idx: number; code: number }[]): { board: number[]; prisoners: number[]; legal: boolean[] } =>
  P().playStones(position, moves);
const countPosition = (position: any, out: Float64Array): void => P().countPosition(position, out);

const ORDER = [1, 2, 3, 4];

function start(board: number[], size: number, extra: Partial<PlayoutStart> = {}): PlayoutStart {
  return { board, size, order: ORDER, prisoners: [], scoring: "gocalypse", cap: 3 * size * size, ...extra };
}

function scores(s: PlayoutStart, seed: number): number[] {
  const out = new Float64Array(4);
  playout(preparePlayout(s), new Rng(seed), out);
  return Array.from(out);
}

/** A board from rows of text: `.` empty, 1..8 a stone code, `D` driftwood, `a`..`d` the twin of player 1..4. */
function boardOf(rows: string[]): number[] {
  return rows.join("").split("").map((ch) => (ch === "." ? 0 : ch === "D" ? DRIFTWOOD : ch >= "a" ? twinCode(ch.charCodeAt(0) - 96) : Number(ch)));
}

test("playout: the same seed replays the same game, and a different seed does not", () => {
  const empty = new Array(81).fill(0);
  const boards = (seed: number) =>
    Array.from({ length: 6 }, (_, k) => playoutBoard(preparePlayout(start(empty, 9, { cap: 60 })), new Rng(seed + k)).join(""));
  assert.deepEqual(boards(100), boards(100));
  assert.notDeepEqual(boards(100), boards(200));
  // And the count that comes out of it.
  assert.deepEqual(scores(start(empty, 9, { cap: 60 }), 100), scores(start(empty, 9, { cap: 60 }), 100));
});

test("playout: every capture it makes is one applyCaptures makes, and every prisoner one prisonerAxis books", () => {
  // Random stones, driftwood and twins on the board, then one more stone through
  // both: the same legality, the same board after it, the same prisoners booked.
  const rng = new Rng(4242);
  let lifted = 0, refused = 0, compared = 0, smothered = 0;
  for (let game = 0; game < 200; game++) {
    const size = 9;
    const board: number[] = new Array(size * size).fill(0);
    if (game % 3 === 0) for (let k = 0; k < 3; k++) board[rng.below(81)] = DRIFTWOOD;
    for (let turn = 0; turn < 150; turn++) {
      const idx = rng.below(81);
      if (board[idx] !== 0) continue;
      const player = 1 + (turn % 4);
      const code = stoneCode(player, rng.below(2) ? "pattern" : "base");

      const want = board.slice();
      want[idx] = code;
      const captured = applyCaptures(want, size, idx % size, Math.floor(idx / size), code);
      const legal = !(captured.length === 0 && isSuicide(want, size, idx % size, Math.floor(idx / size)));
      const took = [0, 0, 0, 0, 0, 0, 0, 0];
      for (const c of captured) {
        const axis = prisonerAxis(player, c);
        if (axis) took[(player - 1) * 2 + (axis === "pattern" ? 1 : 0)] += 1;
        else smothered += 1;
      }

      const got = playStones(preparePlayout(start(board, size)), [{ idx, code }]);
      assert.equal(got.legal[0], legal, `game ${game} turn ${turn}: legality`);
      compared += 1;
      if (!legal) {
        refused += 1;
        assert.deepEqual(got.board, board, `game ${game} turn ${turn}: a refused stone leaves the board alone`);
        continue;
      }
      assert.deepEqual(got.board, want, `game ${game} turn ${turn}: the board after the stone`);
      assert.deepEqual(got.prisoners, took, `game ${game} turn ${turn}: the prisoners booked`);
      lifted += captured.length;
      for (let i = 0; i < 81; i++) board[i] = want[i];
      // Now and then a stone becomes its owner's twin, so groups in both of a twin's colours get tested.
      if (turn % 11 === 0 && !isTwin(board[idx])) board[idx] = twinCode(player);
    }
  }
  assert.ok(
    compared > 10000 && lifted > 2000 && refused > 300 && smothered > 200,
    `too little was exercised: ${compared} stones, ${lifted} lifted, ${refused} refused, ${smothered} smothered`
  );
});

test("playout: it never fills a one-point eye of its own colour and never plays a suicide", () => {
  // Black holds the whole board but two one-point eyes. Black will not fill
  // them (its own eyes), and a stone of any other colour there has no liberty
  // and takes nothing: no seat has a move, so every playout ends where it began.
  const board = boardOf(["11111", "1.1.1", "11111", "11111", "11111"]);
  for (let seed = 1; seed <= 30; seed++) {
    assert.deepEqual(playoutBoard(preparePlayout(start(board, 5)), new Rng(seed)), board, `seed ${seed}`);
    // Two points of black ground, and no ground in any second colour: the lower total is 0 for everybody.
    assert.deepEqual(scores(start(board, 5), seed), [0, 0, 0, 0], `seed ${seed}`);
  }
  for (const idx of [6, 8]) {
    for (const code of [2, 4, 5, 6, 7, 8]) {
      assert.deepEqual(playStones(preparePlayout(start(board, 5)), [{ idx, code }]).legal, [false], `code ${code} into the eye at ${idx}`);
    }
  }
});

test("playout: driftwood is never taken and a burning or fogged point is never played", () => {
  const board = new Array(49).fill(0);
  board[24] = DRIFTWOOD;
  board[10] = DRIFTWOOD;
  const blockedPoints = new Set([0, 6, 42, 48, 23]);
  let stones = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const position = preparePlayout(start(board, 7, { blocked: (idx: number) => blockedPoints.has(idx), cap: 80 }));
    const end = playoutBoard(position, new Rng(seed));
    assert.equal(end[24], DRIFTWOOD, `seed ${seed}: the log in the middle`);
    assert.equal(end[10], DRIFTWOOD, `seed ${seed}: the other log`);
    for (const idx of blockedPoints) assert.equal(end[idx], 0, `seed ${seed}: blocked point ${idx}`);
    stones += end.filter((c) => c >= 1 && c <= 8).length;
    assert.equal(position.cells[24], DRIFTWOOD, "the start is not written to");
    assert.equal(Array.from(position.cells as Int8Array).filter((c) => c !== 0).length, 2, "the start is not written to");
  }
  assert.ok(stones > 40 * 20, "the playouts did play");
  // A log with stones all round it and no free point beside it still stands.
  const closed = boardOf([".1...", "1D...", ".....", ".....", "....."]);
  const got = playStones(preparePlayout(start(closed, 5)), [{ idx: 7, code: 2 }, { idx: 11, code: 6 }]);
  assert.deepEqual(got.legal, [true, true]);
  assert.equal(got.board[6], DRIFTWOOD);
  assert.deepEqual(got.prisoners, [0, 0, 0, 0, 0, 0, 0, 0]);
});

test("playout: a twin dies when either of its groups runs out of liberties", () => {
  // Player 1's twin (black and gray) in the corner, a white stone beside it.
  // Player 4 (white and transparent) plays transparent below it: the twin has
  // no liberty left. It shows neither of player 4's colours, so it is a
  // prisoner, booked on the colour that took it: player 4's second.
  const board = boardOf(["a2...", ".....", ".....", ".....", "....."]);
  const taken = playStones(preparePlayout(start(board, 5)), [{ idx: 5, code: stoneCode(4, "pattern") }]);
  assert.deepEqual(taken.legal, [true]);
  assert.equal(taken.board[0], 0, "the twin is taken");
  assert.deepEqual(taken.prisoners, [0, 0, 0, 0, 0, 0, 0, 1]);

  // Player 3 (black and transparent) doing the same holds one of the twin's
  // colours: the twin comes off all the same, smothered, and nobody books it.
  const smothered = playStones(preparePlayout(start(board, 5)), [{ idx: 5, code: stoneCode(3, "pattern") }]);
  assert.equal(smothered.board[0], 0);
  assert.deepEqual(smothered.prisoners, [0, 0, 0, 0, 0, 0, 0, 0]);

  // A twin in a black group that still breathes, its gray side closed in: gone, and only it.
  const joined = boardOf(["a1...", ".....", ".....", ".....", "....."]);
  const split = playStones(preparePlayout(start(joined, 5)), [{ idx: 5, code: stoneCode(4, "base") }]);
  assert.equal(split.board[0], 0, "its gray group had the one liberty");
  assert.equal(split.board[1], 1, "the black stone beside it still stands");

  // With a free point below it, the corner twin breathes in both colours and stays.
  const kept = playStones(preparePlayout(start(board, 5)), [{ idx: 10, code: stoneCode(4, "pattern") }]);
  assert.equal(kept.board[0], twinCode(1));
});

test("playout: it ends within its cap on 9x9, 13x13 and 19x19", () => {
  for (const size of [9, 13, 19]) {
    const empty = new Array(size * size).fill(0);
    for (const cap of [10, size * size, 3 * size * size]) {
      const began = Date.now();
      const end = playoutBoard(preparePlayout(start(empty, size, { cap })), new Rng(7 + size));
      assert.ok(end.filter((c) => c !== 0).length <= cap, `${size}x${size}: no more stones than turns`);
      assert.ok(Date.now() - began < 2000, `${size}x${size} with cap ${cap} took too long`);
    }
    // No turns at all: the board is counted as it stands.
    assert.deepEqual(scores(start(empty, size, { cap: 0 }), 1), [0, 0, 0, 0]);
    // Ten turns put ten stones down: nobody passes on an empty board.
    assert.equal(playoutBoard(preparePlayout(start(empty, size, { cap: 10 })), new Rng(3)).filter((c) => c !== 0).length, 10);
  }
});

test("playout: a seat's score is the lower of its two totals, prisoners counted up to the cap", () => {
  // Black walls off 4 points top left; gray walls off 1 point bottom right. The
  // rest touches both and is no one's. Player 1 is black and gray: 4 and 1.
  const board = boardOf(["..1..", "..1..", "111..", "...55", "...5."]);
  const count = (prisoners: (Prisoners | undefined)[], scoring: ScoringMode) => {
    const out = new Float64Array(4);
    countPosition(preparePlayout(start(board, 5, { prisoners, scoring, cap: 0 })), out);
    return Array.from(out);
  };
  assert.deepEqual(count([], "gocalypse"), [1, 0, 0, 0]);
  assert.equal(count([{ base: 0, pattern: 5 }], "gocalypse")[0], 2, "one point of gray ground counts one of the five prisoners");
  assert.equal(count([{ base: 0, pattern: 5 }], "japanese")[0], 4, "Japanese counts every prisoner: black 4, gray 1 + 5");
  assert.equal(count([{ base: 0, pattern: 5 }], "chinese")[0], 4, "Chinese counts stones and no prisoners: black 4 + 5, gray 1 + 3");
  // Player 3 holds black too, with transparent: nothing there, so 0 whatever black has.
  assert.equal(count([undefined, undefined, { base: 9, pattern: 9 }], "gocalypse")[2], 0);
});

test("playout: above 9x9 a Japanese count caps prisoners at the ground, as GoCalypse does", () => {
  // Black walls off 4 points top left on 13x13, gray 4 bottom right. Player 1 is black and gray.
  const size = 13;
  const board = new Array(size * size).fill(0);
  for (const [x, y] of [[2, 0], [2, 1], [0, 2], [1, 2], [2, 2]]) board[y * size + x] = 1;
  for (const [x, y] of [[10, 12], [10, 11], [10, 10], [11, 10], [12, 10]]) board[y * size + x] = 5; // gray walls off 4 bottom right
  const count = (scoring: ScoringMode) => {
    const out = new Float64Array(4);
    countPosition(preparePlayout(start(board, size, { prisoners: [{ base: 999, pattern: 999 }], scoring, cap: 0 })), out);
    return Array.from(out);
  };
  const ground = territoryScore(board, size);
  assert.deepEqual([ground.black, ground.gray], [4, 4], "the open middle touches both: no one's");
  assert.equal(count("gocalypse")[0], 8, "each colour: 4 ground + 4 of 999 prisoners");
  assert.equal(count("japanese")[0], 8, "the same on a Japanese table above 9x9");
});

test("playout: any board is counted as territoryScore and finalResults count it, in every mode", () => {
  const rng = new Rng(99);
  let boards = 0, owned = 0;
  for (let game = 0; game < 80; game++) {
    const size = game % 2 ? 9 : 7;
    const board: number[] = new Array(size * size).fill(0);
    const stones = 10 + rng.below(size * size - 12);
    for (let k = 0; k < stones; k++) {
      const idx = rng.below(size * size);
      const roll = rng.below(20);
      // Mostly two colours a board, so that some ground has one colour round it.
      board[idx] = roll === 0 ? DRIFTWOOD : roll === 1 ? twinCode(1 + rng.below(4)) : roll < 14 ? 1 + (game % 8) : 1 + rng.below(8);
    }
    const prisoners: Prisoners[] = [1, 2, 3, 4].map(() => ({ base: rng.below(6), pattern: rng.below(6) }));
    const territory = territoryScore(board, size);
    owned += territory.black + territory.white + territory.gray + territory.transparent;
    for (const scoring of SCORING_MODES) {
      const want = finalResults(territory, ORDER, prisoners, scoring, stoneScore(board, size), size).map((r) => r.score);
      const out = new Float64Array(4);
      countPosition(preparePlayout(start(board, size, { prisoners, scoring })), out);
      assert.deepEqual(Array.from(out), want, `game ${game}, ${scoring}`);
      boards += 1;
    }
  }
  assert.equal(boards, 240);
  assert.ok(owned > 200, `the boards held too little ground to say anything: ${owned} points`);
});

test("playout: in the first round a stone left in atari is taken by a seat that holds neither of its colours", () => {
  // Player 1's black stone with white on three sides: one liberty, at 13. With
  // `hot` on it the next seat (player 2: white and gray) fills that liberty
  // every time; left to chance it plays one of twenty other points instead.
  const board = boardOf([".....", "..2..", ".21..", "..2..", "....."]);
  let withHot = 0, without = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const s = start(board, 5, { order: [2, 3, 4, 1], cap: 1 });
    if (playoutBoard(preparePlayout({ ...s, hot: 12 }), new Rng(seed))[12] === 0) withHot += 1;
    if (playoutBoard(preparePlayout(s), new Rng(seed))[12] === 0) without += 1;
  }
  assert.equal(withHot, 60, "with the stone named, it is taken every time");
  assert.ok(without < 20, `random play alone took it ${without} times in 60`);

  // Player 3 holds black: it leaves the stone alone, hot or not, unless chance takes it there.
  let byPartner = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const s = start(board, 5, { order: [3, 4, 1, 2], cap: 1, hot: 12 });
    if (playoutBoard(preparePlayout(s), new Rng(seed))[12] === 0) byPartner += 1;
  }
  assert.ok(byPartner < 20, `the seat sharing its colour took it ${byPartner} times in 60`);
});

// ---- from the review of the engine (tasks/2026-11-28_better_bots) ---------------

test("playout: the first-round reply never plays a blocked point, and a hot point off the board is no hot stone", () => {
  // The black stone's last liberty, 13, is burning: nobody may fill it, reply or not.
  const board = boardOf([".....", "..2..", ".21..", "..2..", "....."]);
  for (let seed = 1; seed <= 60; seed++) {
    const s = start(board, 5, { order: [2, 3, 4, 1], cap: 3, hot: 12, blocked: (idx: number) => idx === 13 });
    const end = playoutBoard(preparePlayout(s), new Rng(seed));
    assert.equal(end[13], 0, `seed ${seed}: the burning point`);
    assert.equal(end[12], 1, `seed ${seed}: so the stone stands`);
  }
  // A hot point that is not on the board is ignored: the playout is the one without it.
  for (const hot of [25, 999, -7]) {
    for (let seed = 1; seed <= 10; seed++) {
      const s = start(board, 5, { cap: 12 });
      assert.deepEqual(playoutBoard(preparePlayout({ ...s, hot }), new Rng(seed)), playoutBoard(preparePlayout(s), new Rng(seed)), `hot ${hot}, seed ${seed}`);
    }
  }
});

test("playout: a seat tries its other colour on a point before it gives the point up", () => {
  // One point left. Gray there is suicide; black there takes the whole gray
  // group. Player 1 holds both, and must find the black stone whichever colour
  // the dice name first.
  const board = boardOf(["55.", "555", "555"]);
  for (let seed = 1; seed <= 80; seed++) {
    const end = playoutBoard(preparePlayout(start(board, 3, { order: [1], cap: 1 })), new Rng(seed));
    assert.equal(end[2], 1, `seed ${seed}: the black stone`);
    assert.equal(end.filter((c) => c === 5).length, 0, `seed ${seed}: the gray group is taken`);
  }
});

test("playout: the reply to a stone in atari belongs to the first round only, and not to the seat that played it", () => {
  // Two seats. The mover is last in the order, so the round has one reply: the
  // first seat's. Player 2 first takes the black stone every time. Player 3
  // first holds black and leaves it; player 2 then moves in the second round,
  // where there is no reply any more, and takes it only by chance.
  const board = boardOf([".....", "..2..", ".21..", "..2..", "....."]);
  let first = 0, second = 0;
  for (let seed = 1; seed <= 60; seed++) {
    if (playoutBoard(preparePlayout(start(board, 5, { order: [2, 3], cap: 2, hot: 12 })), new Rng(seed))[12] === 0) first += 1;
    if (playoutBoard(preparePlayout(start(board, 5, { order: [3, 2], cap: 2, hot: 12 })), new Rng(seed))[12] === 0) second += 1;
  }
  assert.equal(first, 60, "the seat to move first takes it every time");
  assert.ok(second < 25, `in the second round it was taken ${second} times in 60`);
});

test("playout: after stones are lifted the next ones land as the rules have them, several in a row", () => {
  // Six stones through one load, so every later stone is placed on the board
  // and the empties list the earlier ones left behind.
  const rng = new Rng(777);
  let lifted = 0, played = 0;
  for (let game = 0; game < 400; game++) {
    const size = 5 + (game % 3);
    const n = size * size;
    const board: number[] = new Array(n).fill(0);
    for (let k = 0; k < Math.floor(n * 0.7); k++) {
      const roll = rng.below(20);
      board[rng.below(n)] = roll === 0 ? DRIFTWOOD : roll === 1 ? twinCode(1 + rng.below(4)) : 1 + rng.below(8);
    }
    const want = board.slice();
    const moves: { idx: number; code: number }[] = [];
    const legal: boolean[] = [];
    const took = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 6; k++) {
      const idx = rng.below(n);
      const player = 1 + rng.below(4);
      const code = stoneCode(player, rng.below(2) ? "pattern" : "base");
      moves.push({ idx, code });
      if (want[idx] !== 0) {
        legal.push(false);
        continue;
      }
      const trial = want.slice();
      trial[idx] = code;
      const captured = applyCaptures(trial, size, idx % size, Math.floor(idx / size), code);
      const ok = !(captured.length === 0 && isSuicide(trial, size, idx % size, Math.floor(idx / size)));
      legal.push(ok);
      if (!ok) continue;
      for (let i = 0; i < n; i++) want[i] = trial[i];
      for (const c of captured) {
        const axis = prisonerAxis(player, c);
        if (axis) took[(player - 1) * 2 + (axis === "pattern" ? 1 : 0)] += 1;
      }
      lifted += captured.length;
      played += 1;
    }
    const got = playStones(preparePlayout(start(board, size)), moves);
    assert.deepEqual(got.legal, legal, `game ${game}: which stones were taken`);
    assert.deepEqual(got.board, want, `game ${game}: the board after six stones`);
    assert.deepEqual(got.prisoners, took, `game ${game}: the prisoners`);
  }
  assert.ok(lifted > 150 && played > 600, `too little was exercised: ${played} stones played, ${lifted} lifted`);
});

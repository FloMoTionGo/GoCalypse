// A random game to the end of the board, for a bot that reads ahead.
//
// "The Style proposes, playouts decide" (bots/reading.ts): a bot plays each of
// its best few moves on a copy of the board, lets all four seats throw stones
// at random from there many times over, and keeps the move that comes out best.
// The idea is the Monte Carlo player of DipGoBot, a multicolour Go client
// written next to this repository; nothing of it is copied, and it had to be
// written again for this board: two colours a player, shared with two others.
// Nothing here is trained and nothing learns: it is hand-written rules and a
// random number generator.
//
// What a playout knows of the rules: stones, groups and liberties in all four
// colours, captures exactly as rules/goRules.ts `applyCaptures` makes them and
// prisoners as `prisonerAxis` books them (playout.test.ts holds them against
// each other), suicide, driftwood, twin stones, and the count of
// rules/endgame.ts in all three modes.
//
// What it leaves out, on purpose:
//  - the ko rules. A playout is random and short; a repeated position costs
//    it nothing and checking for one would cost most of its speed;
//  - wards, lily pads, seeds, river creatures, storms and everything else the
//    Night Market does after the move being judged. The first stone -- the
//    move itself -- is played by the real rules before a playout starts;
//  - dead groups. A Japanese or Chinese table takes them off before it counts
//    (rules/deadStones.ts); a playout counts what stands, as GoCalypse does.
//
// It runs hundreds of times per decision, so it works on typed arrays that are
// kept per board size and allocates nothing per call. Buffers only, never
// answers: nothing in them outlives the call that fills them (findings P3).

import { DRIFTWOOD, isPlayerStone, isTwin, Side, stoneCode, StoneView, viewValue } from "../rules/goRules";
import { capsPrisoners, Prisoners, ScoringMode } from "../rules/endgame";
import { Rng } from "./rng";

const SIDE_INDEX: Record<Side, number> = { black: 0, white: 1, gray: 2, transparent: 3 };
const VIEWS: StoneView[] = ["base", "pattern"];

// What every board code shows on each axis: a colour 0..3 (black, white, gray,
// transparent), or -1 for none there. And the same as bits, one per colour: a
// stone has one, a twin two, driftwood none. Read off rules/goRules.ts once, so
// the two cannot drift apart.
const CODES = 16;
const SIDE_ON = [new Int8Array(CODES).fill(-1), new Int8Array(CODES).fill(-1)];
const BITS = new Uint8Array(CODES);
const PLAYER_STONE = new Uint8Array(CODES);
for (let code = 1; code < CODES; code++) {
  if (!isPlayerStone(code)) continue;
  PLAYER_STONE[code] = 1;
  VIEWS.forEach((view, axis) => {
    const side = viewValue(view, code) as Side | null;
    if (!side) return;
    SIDE_ON[axis][code] = SIDE_INDEX[side];
    BITS[code] |= 1 << SIDE_INDEX[side];
  });
}
/** The colour of player 1..4 on each axis, [player][axis], and the two a player holds, as bits. */
const SIDE_OF: number[][] = [[-1, -1]];
const HELD: number[] = [0];
for (let player = 1; player <= 4; player++) {
  SIDE_OF.push(VIEWS.map((view, axis) => SIDE_ON[axis][stoneCode(player, view)]));
  HELD.push((1 << SIDE_OF[player][0]) | (1 << SIDE_OF[player][1]));
}

/** Where a playout starts: the board after the move being judged, and who moves from there. */
export interface PlayoutStart {
  board: ArrayLike<number>;
  size: number;
  /** The players (combos 1..4) in turn order, the next to move first and the one who just moved last. */
  order: number[];
  /** Prisoners so far, by player: `prisoners[player - 1]`. A missing entry is none. */
  prisoners: (Prisoners | undefined)[];
  scoring: ScoringMode;
  /** Points nothing may be placed on (burning, fogged). */
  blocked?(idx: number): boolean;
  /**
   * The stone just played. In the first round a seat that holds neither of its
   * colours takes it if it stands on its last liberty. Random play almost never
   * does, and so reads a stone thrown into atari as a stone kept: without this
   * a table of readers retook the same points half again as often
   * (tasks/2026-11-28_better_bots).
   */
  hot?: number;
  /** Turns a playout runs for at most, passes included. */
  cap: number;
}

/** A start, copied into typed arrays once so that every playout from it is a plain copy. */
export interface PlayoutPosition {
  size: number;
  cells: Int8Array;
  blocked: Uint8Array;
  prisoners: Int32Array; // [(player - 1) * 2 + axis]
  order: Int8Array;
  scoring: ScoringMode;
  hot: number;
  cap: number;
}

export function preparePlayout(start: PlayoutStart): PlayoutPosition {
  const n = start.size * start.size;
  const cells = new Int8Array(n);
  const blocked = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const code = start.board[i];
    // Anything that is no stone of a player's is a wall for everyone, as driftwood is.
    cells[i] = code === 0 || (code > 0 && code < CODES && PLAYER_STONE[code]) ? code : DRIFTWOOD;
    if (code === 0 && start.blocked?.(i)) blocked[i] = 1;
  }
  const prisoners = new Int32Array(8);
  for (let player = 1; player <= 4; player++) {
    const took = start.prisoners[player - 1];
    if (!took) continue;
    prisoners[(player - 1) * 2] = took.base;
    prisoners[(player - 1) * 2 + 1] = took.pattern;
  }
  return {
    size: start.size, cells, blocked, prisoners, order: Int8Array.from(start.order),
    scoring: start.scoring, hot: start.hot !== undefined && start.hot >= 0 && start.hot < n ? start.hot : -1, cap: start.cap,
  };
}

// ---- working room, per board size ---------------------------------------------

interface Scratch {
  n: number;
  neighbours: Int16Array; // 4 per point, -1 off the board, in the order of goRules `neighbors`
  cells: Int8Array;
  empties: Int16Array;
  where: Int16Array; // a point's place in `empties`; meaningless while it holds a stone
  mark: Int32Array;
  stack: Int16Array;
  prisoners: Int32Array;
  territory: Int32Array;
  stones: Int32Array;
  count: number; // empties in use
  gen: number;
}
const scratches = new Map<number, Scratch>();

function scratchFor(size: number): Scratch {
  let s = scratches.get(size);
  if (!s) {
    const n = size * size;
    const neighbours = new Int16Array(n * 4);
    for (let i = 0; i < n; i++) {
      const x = i % size;
      const y = (i - x) / size;
      // Left, right, up, down: applyCaptures checks the groups around a stone
      // in this order, and taking one can give the next its liberty back.
      neighbours[i * 4] = x > 0 ? i - 1 : -1;
      neighbours[i * 4 + 1] = x < size - 1 ? i + 1 : -1;
      neighbours[i * 4 + 2] = y > 0 ? i - size : -1;
      neighbours[i * 4 + 3] = y < size - 1 ? i + size : -1;
    }
    s = {
      n, neighbours, cells: new Int8Array(n), empties: new Int16Array(n), where: new Int16Array(n),
      mark: new Int32Array(n), stack: new Int16Array(n), prisoners: new Int32Array(8),
      territory: new Int32Array(4), stones: new Int32Array(4), count: 0, gen: 0,
    };
    scratches.set(size, s);
  }
  return s;
}

function load(s: Scratch, position: PlayoutPosition): void {
  s.cells.set(position.cells);
  s.prisoners.set(position.prisoners);
  s.count = 0;
  for (let i = 0; i < s.n; i++) {
    if (s.cells[i] === 0) {
      s.where[i] = s.count;
      s.empties[s.count++] = i;
    }
  }
  // The marks are compared with a counter that only grows. Long before it could
  // run out of a 32-bit integer, start it again.
  if (s.gen > 1_000_000_000) {
    s.mark.fill(0);
    s.gen = 0;
  }
}

/**
 * How the group at `start` breathes in the colour it shows on `axis`: -1 with
 * no liberty, the point itself with exactly one, -2 with more. With `any` it
 * stops at the first liberty found (and returns that point), which is all a
 * capture check needs.
 */
function breath(s: Scratch, start: number, axis: number, any: boolean): number {
  const { cells, neighbours, mark, stack } = s;
  const sideOn = SIDE_ON[axis];
  const side = sideOn[cells[start]];
  const gen = ++s.gen;
  let top = 0;
  let only = -1;
  stack[top++] = start;
  mark[start] = gen;
  while (top > 0) {
    const p = stack[--top];
    for (let k = p * 4; k < p * 4 + 4; k++) {
      const q = neighbours[k];
      if (q < 0) continue;
      const c = cells[q];
      if (c === 0) {
        if (any) return q;
        if (only === -1) only = q;
        else if (only !== q) return -2;
      } else if (mark[q] !== gen && sideOn[c] === side) {
        mark[q] = gen;
        stack[top++] = q;
      }
    }
  }
  return only;
}

/**
 * Lifts the group at `start` (in the colour it shows on `axis`) off the board.
 * Returns how many of its stones are prisoners of a player holding the colours
 * `held`: every one that shows neither of them (goRules `prisonerAxis`). The
 * others are smothered: off the board, for no points.
 */
function lift(s: Scratch, start: number, axis: number, held: number): number {
  const { cells, neighbours, mark, stack } = s;
  const sideOn = SIDE_ON[axis];
  const side = sideOn[cells[start]];
  const gen = ++s.gen;
  let top = 0;
  let prisoners = 0;
  stack[top++] = start;
  mark[start] = gen;
  while (top > 0) {
    const p = stack[--top];
    for (let k = p * 4; k < p * 4 + 4; k++) {
      const q = neighbours[k];
      if (q >= 0 && mark[q] !== gen && cells[q] !== 0 && sideOn[cells[q]] === side) {
        mark[q] = gen;
        stack[top++] = q;
      }
    }
    if ((BITS[cells[p]] & held) === 0) prisoners += 1;
    cells[p] = 0;
    s.where[p] = s.count;
    s.empties[s.count++] = p;
  }
  return prisoners;
}

/**
 * Puts the plain stone `code` on the empty point `i` as the rules do: every
 * neighbouring group it does not merge with and that is left without liberties
 * comes off, a twin judged in each of its colours. The move is refused (false,
 * board untouched) if nothing came off and the stone's own group cannot
 * breathe. Prisoners go to the stone's owner, on the total of the colour played.
 */
function place(s: Scratch, i: number, code: number): boolean {
  const { cells, neighbours } = s;
  const myAxis = code > 4 ? 1 : 0;
  const player = code - myAxis * 4;
  const before = s.count;
  cells[i] = code;
  let open = false;
  for (let k = i * 4; k < i * 4 + 4; k++) {
    const q = neighbours[k];
    if (q < 0) continue;
    if (cells[q] === 0) {
      open = true;
      continue;
    }
    for (let axis = 0; axis < 2; axis++) {
      const c = cells[q];
      if (c === 0 || !PLAYER_STONE[c]) break; // driftwood, or a twin its first colour already took
      const side = SIDE_ON[axis][c];
      if (side < 0 || side === SIDE_ON[axis][code]) continue; // shows no colour on this axis, or merged with the new stone
      if (breath(s, q, axis, true) !== -1) continue;
      s.prisoners[(player - 1) * 2 + myAxis] += lift(s, q, axis, HELD[player]);
    }
  }
  if (s.count === before && !open && breath(s, i, myAxis, true) === -1) {
    cells[i] = 0;
    return false;
  }
  // Off the empties list: the last one takes its place.
  const at = s.where[i];
  const last = s.empties[--s.count];
  s.empties[at] = last;
  s.where[last] = at;
  return true;
}

/** Every neighbour on the board is a stone showing this colour: an eye of its own, never filled. */
function ownEye(s: Scratch, i: number, bit: number): boolean {
  for (let k = i * 4; k < i * 4 + 4; k++) {
    const q = s.neighbours[k];
    if (q >= 0 && (BITS[s.cells[q]] & bit) === 0) return false;
  }
  return true;
}

/**
 * Territory and stones per colour on the board as it stands, as rules/endgame.ts
 * counts them: an empty region is a colour's when every stone around it shows
 * that one colour, and no one's otherwise.
 */
function count(s: Scratch): void {
  const { cells, neighbours, mark, stack, territory, stones, n } = s;
  territory.fill(0);
  stones.fill(0);
  for (let i = 0; i < n; i++) {
    const c = cells[i];
    if (c === 0) continue;
    if (SIDE_ON[0][c] >= 0) stones[SIDE_ON[0][c]] += 1;
    if (SIDE_ON[1][c] >= 0) stones[SIDE_ON[1][c]] += 1;
  }
  const gen = ++s.gen;
  for (let start = 0; start < n; start++) {
    if (cells[start] !== 0 || mark[start] === gen) continue;
    let top = 0;
    let points = 0;
    let shared = 15; // the colours every bordering stone shows
    let walled = false;
    stack[top++] = start;
    mark[start] = gen;
    while (top > 0) {
      const p = stack[--top];
      points += 1;
      for (let k = p * 4; k < p * 4 + 4; k++) {
        const q = neighbours[k];
        if (q < 0) continue;
        const c = cells[q];
        if (c === 0) {
          if (mark[q] !== gen) {
            mark[q] = gen;
            stack[top++] = q;
          }
        } else if (BITS[c] !== 0) {
          shared &= BITS[c];
          walled = true;
        }
      }
    }
    if (!walled) continue;
    if (shared === 1) territory[0] += points;
    else if (shared === 2) territory[1] += points;
    else if (shared === 4) territory[2] += points;
    else if (shared === 8) territory[3] += points;
  }
}

/**
 * What the count gives each player on the board as it stands: the lower of its
 * two totals. This and `count` are the one place a playout knows how a table
 * counts; when the count changes, it changes here.
 */
function countPlayout(s: Scratch, scoring: ScoringMode, size: number, out: Float64Array): void {
  count(s);
  const capped = capsPrisoners(scoring, size);
  for (let player = 1; player <= 4; player++) {
    let low = Infinity;
    for (let axis = 0; axis < 2; axis++) {
      const side = SIDE_OF[player][axis];
      const ground = s.territory[side];
      const took = s.prisoners[(player - 1) * 2 + axis];
      const total =
        scoring === "chinese" ? ground + s.stones[side] : capped ? ground + Math.min(took, ground) : ground + took;
      if (total < low) low = total;
    }
    out[player - 1] = low;
  }
}

/**
 * The first round's reply to the stone just played: fill its last liberty, if
 * this player holds neither of its colours, it stands in atari, and that point
 * may be played at all.
 */
function takeHot(s: Scratch, hot: number, player: number, blocked: Uint8Array, rng: Rng): boolean {
  const c = s.cells[hot];
  if (c === 0 || (BITS[c] & HELD[player]) !== 0) return false;
  for (let axis = 0; axis < 2; axis++) {
    if (SIDE_ON[axis][c] < 0) continue;
    const at = breath(s, hot, axis, false);
    if (at >= 0 && !blocked[at] && place(s, at, player + (rng.next() & 1) * 4)) return true;
  }
  return false;
}

/**
 * One random game from `position`, counted into `out[player - 1]`.
 *
 * A seat plays a random empty point in one of its two colours, never its own
 * eye: the dice name a colour, and if the point will not take that one it tries
 * the other. It passes when no point will take a stone; the game ends when every
 * seat has passed in a row, or after `cap` turns -- random play in four colours
 * keeps capturing and refilling and would not end by itself for a long time,
 * and measured, the short game judged a move better than the long one.
 */
export function playout(position: PlayoutPosition, rng: Rng, out: Float64Array): void {
  const s = scratchFor(position.size);
  load(s, position);
  run(s, position, rng);
  countPlayout(s, position.scoring, position.size, out);
}

function run(s: Scratch, position: PlayoutPosition, rng: Rng): void {
  const { order, blocked, hot } = position;
  const seats = order.length;
  let passes = 0;
  for (let turn = 0; turn < position.cap && passes < seats; turn++) {
    const player = order[turn % seats];
    // The mover is last in the order, so the first seats - 1 turns are the others' one reply each.
    let moved = turn < seats - 1 && hot >= 0 && takeHot(s, hot, player, blocked, rng);
    const total = s.count;
    if (!moved && total > 0) {
      const first = rng.below(total);
      for (let d = 0; d < total; d++) {
        const i = s.empties[(first + d) % total];
        if (blocked[i]) continue;
        const axis = rng.next() & 1;
        if (
          (!ownEye(s, i, 1 << SIDE_OF[player][axis]) && place(s, i, player + axis * 4)) ||
          (!ownEye(s, i, 1 << SIDE_OF[player][1 - axis]) && place(s, i, player + (1 - axis) * 4))
        ) {
          moved = true;
          break;
        }
      }
    }
    passes = moved ? 0 : passes + 1;
  }
}

/** For tests: the board one playout ends on. */
export function playoutBoard(position: PlayoutPosition, rng: Rng): number[] {
  const s = scratchFor(position.size);
  load(s, position);
  run(s, position, rng);
  return Array.from(s.cells);
}

/** For tests: the board and the prisoners after `moves` played through the playout's own `place`. */
export function playStones(
  position: PlayoutPosition,
  moves: { idx: number; code: number }[]
): { board: number[]; prisoners: number[]; legal: boolean[] } {
  const s = scratchFor(position.size);
  load(s, position);
  const legal = moves.map((m) => s.cells[m.idx] === 0 && !isTwin(m.code) && place(s, m.idx, m.code));
  return { board: Array.from(s.cells), prisoners: Array.from(s.prisoners), legal };
}

/** For tests: what the playout's count makes of a position, without playing a stone. */
export function countPosition(position: PlayoutPosition, out: Float64Array): void {
  const s = scratchFor(position.size);
  load(s, position);
  countPlayout(s, position.scoring, position.size, out);
}

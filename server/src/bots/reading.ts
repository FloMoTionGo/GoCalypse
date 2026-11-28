// Reading ahead: the Style proposes, playouts decide.
//
// A bot with `reading` in its Style does not draw its stone from its best few
// moves. It plays each of them on a copy of the board, lets all four seats
// throw stones at random from there (bots/playout.ts) a few hundred times, and
// keeps the move after which it stands best against its strongest rival. The
// Style still chooses which moves are looked at, so a reader keeps its
// character; passing stays with `isPointless`, and items and the Stone Card
// are judged exactly as before (bots/index.ts).
//
// The idea is the Monte Carlo player of DipGoBot, a multicolour Go client
// written next to this repository: its heuristic's best moves, each played out
// at random with every colour moving in turn. Nothing of it is copied. What
// differs here was measured on this board (tasks/2026-11-28_better_bots):
// short playouts judge better than long ones, a narrow pool with many playouts
// beats a wide one with few, and the mean score over the best rival says more
// than how often the bot comes out on top.
//
// Nothing here is trained and nothing learns: hand-written rules, a random
// number generator, and an average.
//
// The number of playouts is fixed by the Style and the board size, never by
// the clock, so a seed still names a game exactly. The work can be taken in
// steps (`ReadingJob.step`), which is how a room spreads it over the bot's
// pause without holding any other table up. The playouts always run in the
// same order, a round of one for every move and then the next round, so
// however the work is cut into steps the answer is the same.

import { applyCaptures, boardIndex, findGroup, prisonerAxis, stoneCode, StoneView, twinCode, viewsOf } from "../rules/goRules";
import { Prisoners } from "../rules/endgame";
import { playout, PlayoutPosition, preparePlayout } from "./playout";
import { Rng } from "./rng";
import { BotView, Candidate } from "./scoring";
import { Reading } from "./styles";

// A playout runs for this share of the points still empty when it starts.
// Random play in four colours keeps capturing and refilling; the short game is
// both the better judge and the cheaper one.
const PLAYOUT_LENGTH = 0.75;

// The board `Reading.playouts` is meant for. A playout costs about as much as
// the board has points, so a bigger board gets fewer of them and a turn costs
// the same everywhere; a smaller one gets no more than the Style asks for.
const REFERENCE_POINTS = 13 * 13;
const FEWEST_PLAYOUTS = 24;

/** How many playouts each candidate gets on a board of this size: a whole number, never below zero. */
export function playoutsFor(reading: Reading, size: number): number {
  const asked = Math.max(0, Math.floor(reading.playouts));
  const scaled = Math.round((asked * REFERENCE_POINTS) / (size * size));
  return Math.max(Math.min(FEWEST_PLAYOUTS, asked), Math.min(asked, scaled));
}

/** A reading under way. `step` does some of the work and says whether it is done; `best` is the answer so far. */
export interface ReadingJob {
  step(maxPlayouts: number): boolean;
  best(): Candidate;
  /** Playouts still to run, over all candidates. */
  left(): number;
}

interface Line {
  move: Candidate;
  position: PlayoutPosition;
  rng: Rng;
  total: number; // the sum of (my score - the best rival's) over the playouts so far
  played: number;
  penalty: number;
}

/**
 * The players in turn order after this bot, the bot itself last. A table in
 * play always has its four seats, one for each combo, and they move in the
 * order of their combos whoever sits where (GoRoom turnOrder); so unless the
 * view names an order, that is the order, whatever `seats` says.
 */
function orderAfter(view: BotView): number[] {
  if (view.order && view.order.length > 0 && view.order[view.order.length - 1] === view.color) return view.order;
  return [1, 2, 3, 4].map((step) => ((view.color - 1 + step) % 4) + 1);
}

/** How many points the stone on (x, y) can still breathe on: the fewest of the groups it is in, one for each colour it shows. */
function breath(board: number[], size: number, x: number, y: number): number {
  let fewest = Infinity;
  for (const view of viewsOf(board[boardIndex(size, x, y)])) fewest = Math.min(fewest, breathOn(board, size, x, y, view));
  return fewest;
}

/** The distinct empty points beside a group. (findGroup counts a point once for every stone it touches.) */
function breathOn(board: number[], size: number, x: number, y: number, view: StoneView): number {
  const points = new Set<number>();
  for (const stone of findGroup(board, size, x, y, view).group) {
    if (stone.x > 0 && board[boardIndex(size, stone.x - 1, stone.y)] === 0) points.add(boardIndex(size, stone.x - 1, stone.y));
    if (stone.x < size - 1 && board[boardIndex(size, stone.x + 1, stone.y)] === 0) points.add(boardIndex(size, stone.x + 1, stone.y));
    if (stone.y > 0 && board[boardIndex(size, stone.x, stone.y - 1)] === 0) points.add(boardIndex(size, stone.x, stone.y - 1));
    if (stone.y < size - 1 && board[boardIndex(size, stone.x, stone.y + 1)] === 0) points.add(boardIndex(size, stone.x, stone.y + 1));
  }
  return points.size;
}

/**
 * Starts reading the moves in `pool` (at least one). `seed` is one draw from
 * the caller's generator: every candidate gets a stream of its own from it, so
 * what one move's playouts come to does not depend on the rest of the pool.
 */
export function startReading(view: BotView, pool: Candidate[], reading: Reading, seed: number): ReadingJob {
  const me = view.color - 1;
  const order = orderAfter(view);
  const each = playoutsFor(reading, view.size);
  const out = new Float64Array(4);

  const lines: Line[] = pool.map((move, c) => {
    // The move itself, by the real rules: wards hold, a lit Twin Wick makes it a twin.
    const board = Array.from(view.board);
    const code = view.twin ? twinCode(view.color) : stoneCode(view.color, move.axis);
    const idx = boardIndex(view.size, move.x, move.y);
    board[idx] = code;
    const lifted = applyCaptures(board, view.size, move.x, move.y, code, (i) => view.isWarded(i));
    const mine: Prisoners = { base: view.prisoners.base, pattern: view.prisoners.pattern };
    for (const stone of lifted) {
      const axis = prisonerAxis(view.color, stone);
      if (axis) mine[axis] += 1;
    }
    // A view holds this seat's prisoners only; the others start a playout with none.
    const prisoners: (Prisoners | undefined)[] = [];
    prisoners[me] = mine;
    let empty = 0;
    for (const cell of board) if (cell === 0) empty += 1;

    // A capture that leaves its own stone with one point to breathe on is a
    // trade: the stone is taken back, and a table of readers that all like such
    // trades keeps the same points changing hands. It costs the move a fixed amount.
    const trade = lifted.length > 0 && breath(board, view.size, move.x, move.y) === 1;

    return {
      move,
      position: preparePlayout({
        board,
        size: view.size,
        order,
        prisoners,
        scoring: reading.count === "area" ? "chinese" : view.scoring ?? "gocalypse",
        blocked: (i) => view.isBurning(i) || view.isFogged?.(i) === true,
        hot: idx,
        cap: Math.max(order.length * 2, Math.round(PLAYOUT_LENGTH * empty)),
      }),
      rng: new Rng((seed + Math.imul(c + 1, 104729)) >>> 0),
      total: 0,
      played: 0,
      penalty: trade ? reading.trade ?? 0 : 0,
    };
  });

  let round = 0; // playouts every line has had
  let at = 0; // the line whose turn it is in this round

  function one(line: Line): void {
    playout(line.position, line.rng, out);
    let top = -Infinity;
    for (let p = 0; p < 4; p++) if (p !== me && out[p] > top) top = out[p];
    line.total += out[me] - top;
    line.played += 1;
  }

  return {
    // One candidate after another, a playout each, round after round: stopped
    // anywhere, no candidate is more than one playout ahead of another.
    step(maxPlayouts: number): boolean {
      let budget = maxPlayouts;
      while (round < each && budget > 0) {
        one(lines[at]);
        budget -= 1;
        at += 1;
        if (at === lines.length) {
          at = 0;
          round += 1;
        }
      }
      return round >= each;
    },
    best(): Candidate {
      let best = lines[0];
      let bestValue = -Infinity;
      for (const line of lines) {
        // Until every line has had a playout there are no means to compare -- a
        // move not yet read would beat one that came out behind -- so the
        // Style's own order decides, less the charge for a trade.
        const mean = round > 0 ? line.total / line.played : 0;
        const value = mean - line.penalty;
        // Level on value, the Style's higher score wins; the pool is in that order already.
        if (value > bestValue) {
          bestValue = value;
          best = line;
        }
      }
      return best.move;
    },
    left(): number {
      return Math.max(0, (each - round) * lines.length - at);
    },
  };
}

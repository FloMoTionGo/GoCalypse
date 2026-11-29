import { StoneView } from "../rules/goRules";
import { STONE_CARD } from "../rules/stoneCard";
import { planCard } from "./card";
import { planItem } from "./items";
import { ReadingJob, startReading } from "./reading";
import { Rng } from "./rng";
import { BotView, Candidate, isPointless, Judgement, rankMoves } from "./scoring";
import { Style } from "./styles";

export { Rng } from "./rng";
export { chooseBuy, chooseFree } from "./items";
export { chooseCardUpgrade, planCard } from "./card";
export type { FreeUse } from "./items";
export { rankMoves, scoreMove, chooseMove, isPointless } from "./scoring";
export type { BotView, Candidate, MarketRow } from "./scoring";
export type { Reading, Style } from "./styles";
export { playoutsFor, startReading } from "./reading";
export type { ReadingJob } from "./reading";
export {
  BOT_NAMES,
  DRIFTER_ID,
  heron,
  magpie,
  moth,
  oldToad,
  randomStyle,
  RECRUIT_IDS,
  recruitStyle,
  reed,
  styleFor,
  tanuki,
  temperamentFor,
  temperamentId,
  yomi,
} from "./styles";

/**
 * One turn's worth of intent. "pass" is what a bot returns when the board
 * offers it nothing legal; the room turns it into a real pass, which counts
 * towards the four in a row that end the game.
 */
export type BotAction =
  | { kind: "move"; x: number; y: number; axis: StoneView }
  | { kind: "powerup"; id: string; target: { x: number; y: number }; target2?: { x: number; y: number }; axis?: StoneView }
  | { kind: "pass" };

/**
 * A stone or an item, whichever is worth more.
 *
 * Both sides are scored on the same scale, so the comparison is a real one:
 * `itemBias` is the only thumb on it, and it says how much this bot enjoys
 * spending a turn at the market rather than on the board. The move itself is
 * drawn from the best few rather than taken outright -- that draw, and the
 * Style behind the scores, are what make four seats read as four people. A
 * Style with `reading` does not draw: it reads its best few moves and takes the
 * one that comes out best (bots/reading.ts).
 */
export function chooseAction(view: BotView, style: Style, rng: Rng): BotAction {
  const pending = startAction(view, style, rng);
  if (pending.reading) while (!pending.reading.step(4096));
  return pending.finish();
}

/**
 * A decision that may still have reading to do. With `reading` null the
 * decision is made and `finish` only hands it over. Otherwise the caller runs
 * `reading.step` until it says done -- all at once, or a few playouts at a
 * time, always with a whole number above zero -- and then `finish` gives the
 * action. Every draw from `rng` happens in startAction, so the caller's stream
 * is the same however the steps are cut.
 */
export interface PendingAction {
  reading: ReadingJob | null;
  finish(): BotAction;
}

/** chooseAction, with the reading left to the caller: a room spreads it over the bot's pause. */
export function startAction(view: BotView, style: Style, rng: Rng): PendingAction {
  if (everyoneElsePassed(view)) return { reading: null, finish: () => ({ kind: "pass" }) };
  const ranked = rankMoves(view, style);
  const pool = poolOf(view, style, ranked);
  // A reader with a real choice reads; with one move, or none, there is nothing to read.
  const reading = style.reading && pool.length > 1 ? startReading(view, pool, style.reading, rng.next()) : null;
  const drawn = reading ? null : pool.length === 0 ? null : style.reading ? pool[0] : rng.pick(pool);
  const item = planItem(view, style, ranked);
  const card = planCard(view, style);

  return {
    reading,
    finish(): BotAction {
      const move = reading ? reading.best() : drawn;
      // An item is weighed against the stone without its opening room (scoring.ts ROOM): that pay
      // only sorts the points of the board among themselves, and would otherwise outbid every item
      // while a colour has few stones.
      const stone = move ? move.score - (move.room ?? 0) : 0;
      // The Stone Card is not a market item, so no itemBias: it has to beat the move and the item on its own.
      if (card && (!move || card.score > stone) && (!item || card.score > item.score + style.itemBias)) {
        return { kind: "powerup", id: STONE_CARD, target: card.target };
      }
      if (item && (!move || item.score + style.itemBias > stone)) {
        return { kind: "powerup", id: item.id, target: item.target, target2: item.target2, axis: item.axis };
      }
      if (move) return { kind: "move", x: move.x, y: move.y, axis: move.axis };
      return { kind: "pass" };
    },
  };
}

/**
 * Whether the whole rest of the table has passed in a row. One more pass ends
 * the game, and a bot always gives it: however many points are still legal,
 * the others have called the board finished, and a seat that played on would
 * be alone in a game nobody else is still playing.
 */
function everyoneElsePassed(view: BotView): boolean {
  return view.seats > 1 && view.passes >= view.seats - 1;
}

/**
 * The best few points, of which one is played: drawn at random, or by reading
 * (startAction). A bot with judgement only takes moves worth making into it.
 * When every point left is pointless the pool is empty, which becomes a pass:
 * better to hand the turn over than to fill in its own area or throw a stone
 * into atari. A reader's pool is as wide as it reads, not as wide as it draws.
 * With a Twin Wick lit the stone is a twin whichever colour is picked, so the
 * two colours of a point are one move: a reader takes the better-ranked one
 * and reads another point in the place of the second. (A bot that draws keeps
 * both, as it always has: its draw is what its games are replayed by.)
 */
export function poolOf(view: BotView, style: Style, ranked: Candidate[]): Candidate[] {
  const width = Math.max(1, style.reading ? style.reading.width : style.variation);
  const judge: Judgement = {}; // this decision's count of the board before the move
  const once = style.reading && view.twin ? new Set<number>() : null;
  const pool: Candidate[] = [];
  for (const move of ranked) {
    if (pool.length >= width) break;
    if (style.judgement && isPointless(view, move, judge)) continue;
    if (once) {
      const point = move.y * view.size + move.x;
      if (once.has(point)) continue;
      once.add(point);
    }
    pool.push(move);
  }
  return pool;
}

import { StoneView } from "../rules/goRules";
import { STONE_CARD } from "../rules/stoneCard";
import { planCard } from "./card";
import { planItem } from "./items";
import { Rng } from "./rng";
import { BotView, Candidate, isPointless, Judgement, rankMoves } from "./scoring";
import { Style } from "./styles";

export { Rng } from "./rng";
export { chooseBuy, chooseFree } from "./items";
export { chooseCardUpgrade, planCard } from "./card";
export type { FreeUse } from "./items";
export { rankMoves, scoreMove, chooseMove, isPointless } from "./scoring";
export type { BotView, Candidate, MarketRow } from "./scoring";
export type { Style } from "./styles";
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
 * Style behind the scores, are what make four seats read as four people.
 */
export function chooseAction(view: BotView, style: Style, rng: Rng): BotAction {
  if (everyoneElsePassed(view)) return { kind: "pass" };
  const ranked = rankMoves(view, style);
  const move = pickMove(view, style, rng, ranked);
  const item = planItem(view, style, ranked);
  const card = planCard(view, style);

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
 * One of the best few points, drawn at random -- but a bot with judgement
 * only draws from moves worth making. When every point left is pointless it
 * has no move at all, which chooseAction turns into a pass: better to hand
 * the turn over than to fill in its own area or throw a stone into atari.
 */
function pickMove(view: BotView, style: Style, rng: Rng, ranked: Candidate[]): Candidate | null {
  const width = Math.max(1, style.variation);
  const pool = style.judgement ? [] : ranked.slice(0, width);
  if (style.judgement) {
    const judge: Judgement = {}; // this decision's count of the board before the move
    for (const move of ranked) {
      if (isPointless(view, move, judge)) continue;
      pool.push(move);
      if (pool.length >= width) break;
    }
  }
  return pool.length > 0 ? rng.pick(pool) : null;
}

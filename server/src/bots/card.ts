import { applyCaptures, boardIndex, Point } from "../rules/goRules";
import { CARD_CELLS, CARD_EMPTY, cardLandings, cardStones, landCard, nextStoneCost, STONE_CARD } from "../rules/stoneCard";
import { Rng } from "./rng";
import { BotView, pointOf, scoreMove } from "./scoring";
import { Style } from "./styles";

// The Stone Card, from a bot's side of the table (rules/stoneCard.ts).
//
// Every bot takes the free first stone. After that, adding stones goes by the
// purse habits a Style already has: a bot that never shops never pays for one,
// a careful one (itemBias below zero) keeps as much again as the stone costs,
// and the rest add one whenever they can pay. A bot only ever adds its main
// (base) stone, on a random empty point, never switches or removes one, and
// stops at BOT_CARD_STONES: a solid 3x3 block is a clump, not a shape.
//
// No bot ever plays a card of one stone: a lone stone is a move, not a Kata.
// Honte, who never shops, still buys exactly the second stone (and no third).
//
// Playing it has to beat the move the bot would otherwise make. A card that is
// as good as it will get -- those five stones, or the two of a bot that pays
// for no more -- or any card once the table starts passing, needs no more
// than that. A card still growing is played early from BOT_CARD_EARLY
// stones on, but only for a shape that earns it: every stone lands, and landing
// together they are worth more than the same stones are each on their own, on
// the board as it stands. Two stones that fill a group's last two liberties at
// once pass that; two stones on open ground, which two moves would do as well,
// do not.

/** Stones on a bot's card before it stops adding to it: 5 of the 9. */
export const BOT_CARD_STONES = 5;

/** Stones a growing card needs before a bot will play it for its shape. */
export const BOT_CARD_EARLY = 2;

/** Stones a card needs before any bot plays it, Honte included. */
export const BOT_CARD_MIN = 2;

export interface CardPlan {
  target: Point;
  score: number;
}

function cardInHand(view: BotView): number[] | null {
  const card = view.card;
  return card && card.length === CARD_CELLS && view.powerups.includes(STONE_CARD) ? card : null;
}

/** Fireflies this bot keeps back beside a stone's price; null when it never adds one. */
function reserveFor(style: Style, cost: number): number | null {
  if (style.shopping.length === 0) return null;
  return style.itemBias < 0 ? cost : 0;
}

/** The card cell to add the bot's next stone to, or null to leave the card as it is. */
export function chooseCardUpgrade(view: BotView, style: Style, rng: Rng): number | null {
  const card = cardInHand(view);
  if (!card) return null;
  const cost = nextStoneCost(card);
  if (cost === null || cardStones(card) >= BOT_CARD_STONES) return null;
  if (cost > 0) {
    // A bot that never shops still pays for the second stone, so its Kata can be played.
    const reserve = reserveFor(style, cost) ?? (cardStones(card) < BOT_CARD_MIN ? 0 : null);
    if (reserve === null || view.fireflies < cost + reserve) return null;
  }
  const empty: number[] = [];
  for (let i = 0; i < CARD_CELLS; i++) if (card[i] === CARD_EMPTY) empty.push(i);
  return empty.length ? empty[rng.below(empty.length)] : null;
}

function cardReady(view: BotView, style: Style, card: number[]): boolean {
  if (cardStones(card) >= BOT_CARD_STONES) return true; // as many stones as a bot wants on it
  if (reserveFor(style, 0) === null) return true; // never pays for more: its two stones are all it gets
  return view.passes > 0; // the table is winding down: play what there is
}

/**
 * The best centre for the card, scored as its stones landing one after the
 * other, each judged like a move on the board the ones before it left, and a
 * stone that cannot land yet tried again after the others, as the room plays
 * it (rules/stoneCard.ts landCard). Null
 * while the bot would rather keep the card, or when no stone would land.
 */
export function planCard(view: BotView, style: Style): CardPlan | null {
  const card = cardInHand(view);
  if (!card) return null;
  const stones = cardStones(card);
  if (stones < BOT_CARD_MIN) return null;
  const early = !cardReady(view, style, card);
  if (early && stones < BOT_CARD_EARLY) return null;
  const { size } = view;
  let best: CardPlan | null = null;

  for (let idx = 0; idx < view.board.length; idx++) {
    const centre = pointOf(size, idx);
    const board = view.board.slice();
    // The card's stones are never twins, whatever wick is lit.
    const trial: BotView = { ...view, board, twin: false };
    let score = 0;
    let apart = 0; // what the same stones are worth one by one, on the board as it stands
    const landed = landCard(cardLandings(card, centre, view.color, size), (s) => {
      const axis = s.code > 4 ? "pattern" : "base";
      const value = scoreMove(trial, s.x, s.y, axis, style);
      if (value === null) return false;
      if (early) apart += Math.max(0, scoreMove({ ...view, twin: false }, s.x, s.y, axis, style) ?? 0);
      board[boardIndex(size, s.x, s.y)] = s.code;
      applyCaptures(board, size, s.x, s.y, s.code, (i) => view.isWarded(i));
      score += value;
      return true;
    });
    if (landed === 0 || view.repeats?.(board)) continue;
    if (early && (landed < stones || score <= apart)) continue; // not the whole shape, or nothing its stones would not do singly
    if (!best || score > best.score) best = { target: centre, score };
  }
  return best;
}

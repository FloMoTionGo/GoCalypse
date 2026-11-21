import { isOnBoard, Point, stoneCode, StoneView } from "./goRules";

// The Kata (型, "a set form"), once called the Stone Card, and still `stone_card`
// on the wire, in snapshots and in saved games: every player is dealt one at
// the start, an empty 3x3 go
// board. It sits in the hand like an item, but it is never sold. Its owner puts
// stones on it at any time -- the first for free, each one after that for
// fireflies -- may switch a stone to their other front or take it off again
// (no refund), and playing it takes a turn: all its stones land on the board at
// once, around a centre point the player picks, in the card's own orientation
// (no rotation). "At once" is what landCard below makes true: a stone that
// cannot land yet is tried again after the others, so what a shape does never
// depends on which of its stones happens to be the centre.
//
// PlayerState.card holds the 3x3 grid row by row (index = (dy + 1) * 3 + dx + 1),
// each cell one of CARD_EMPTY / CARD_BASE / CARD_PATTERN: which of the owner's
// two fronts that stone fights on. An empty array means no card: played already,
// or a game saved before the card existed.

export const STONE_CARD = "stone_card";
export const STONE_CARD_NAME = "Kata"; // what players are told it is called
export const CARD_CELLS = 9;
export const CARD_CENTRE = 4;
export const CARD_EMPTY = 0;
export const CARD_BASE = 1;
export const CARD_PATTERN = 2;

const SECOND_STONE_COST = 100;
const STONE_COST_STEP = 25;

/** A fresh card: all nine points empty. */
export function newCard(): number[] {
  return new Array(CARD_CELLS).fill(CARD_EMPTY);
}

export function cellFor(axis: StoneView): number {
  return axis === "pattern" ? CARD_PATTERN : CARD_BASE;
}

/** Stones on the card. */
export function cardStones(card: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < card.length; i++) if (card[i] !== CARD_EMPTY) n++;
  return n;
}

/**
 * Fireflies the next stone costs, by how many are on the card now: the first
 * is free, then 100, 125, 150 ... 275. Null once all nine points are taken.
 * Taking a stone off refunds nothing, so it only ever lowers the next price
 * back to what that stone cost.
 */
export function nextStoneCost(card: ArrayLike<number>): number | null {
  const n = cardStones(card);
  if (n >= CARD_CELLS) return null;
  return n === 0 ? 0 : SECOND_STONE_COST + STONE_COST_STEP * (n - 1);
}

/**
 * The order the stones land in: the centre, then the ring around it clockwise
 * from its top-left corner. Card indices.
 */
export const LANDING_ORDER = [CARD_CENTRE, 0, 1, 2, 5, 8, 7, 6, 3];

/**
 * Lands a card's stones as one play. `land` puts one stone down and says
 * whether it could. The stones go in the order given, and the ones refused are
 * tried again, round after round, for as long as a round lands any: a stone
 * with no liberty of its own may have one, or take something, once its
 * neighbours from the same card are down. Returns how many landed.
 */
export function landCard<S>(stones: readonly S[], land: (stone: S) => boolean): number {
  let waiting = stones.slice();
  let landed = 0;
  for (;;) {
    const refused = waiting.filter((stone) => !land(stone));
    landed += waiting.length - refused.length;
    if (refused.length === 0 || refused.length === waiting.length) return landed;
    waiting = refused;
  }
}

/**
 * Where each of the card's stones would land for a centre point, in landing
 * order, with the board code it lands as. Cells that fall off the board are
 * left out; whether the point is free is for the caller to judge.
 */
export function cardLandings(card: ArrayLike<number>, centre: Point, player: number, size: number): { x: number; y: number; code: number }[] {
  const out: { x: number; y: number; code: number }[] = [];
  for (const cell of LANDING_ORDER) {
    const kind = card[cell];
    if (kind !== CARD_BASE && kind !== CARD_PATTERN) continue;
    const x = centre.x + (cell % 3) - 1;
    const y = centre.y + Math.floor(cell / 3) - 1;
    if (!isOnBoard(size, x, y)) continue;
    out.push({ x, y, code: stoneCode(player, kind === CARD_PATTERN ? "pattern" : "base") });
  }
  return out;
}

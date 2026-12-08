import {
  applyCaptures,
  axisOf,
  boardIndex,
  Captured,
  findGroup,
  isOnBoard,
  isPlayerStone,
  neighbors,
  prisonerAxis,
  sameView,
  sharesColour,
  stoneCode,
  StoneView,
  twinCode,
} from "../rules/goRules";
import { capsPrisoners, COLOUR_BITS, Ground, groundOf, isSettled, Prisoners, prisonersWorth, regionAt, ScoringMode, Side, sidesOf, stoneScore, Territory, territoryScore } from "../rules/endgame";
import { koOpenedBy } from "../rules/ko";
import { Rng } from "./rng";
import { Style } from "./styles";

/** A market row, flattened off the synced state so the scorer stays pure. */
export interface MarketRow {
  id: string;
  price: number;
  /** Copies still for sale to the table, and the most one player may buy. Absent means no limit. */
  left?: number;
  share?: number;
}

/**
 * Everything a bot is allowed to see, as plain arrays rather than schema
 * objects. Keeping it plain is what makes the whole player testable: a test
 * hands it a board literal and a seed and asserts the move, with no room, no
 * socket and no Colyseus (see bots.test.ts).
 */
export interface BotView {
  board: number[];
  size: number;
  color: number; // this bot's combo, 1..4
  lastMove: { x: number; y: number } | null;
  fireflies: number;
  rounds: number; // finished by the whole table; the market opens after shopAfter of them
  scoring?: ScoringMode; // how this table counts; GoCalypse when not said
  /** Seats at this table, and how many of them have passed in a row already. */
  seats: number;
  passes: number;
  /**
   * The players (combos 1..4) in turn order after this bot, the bot itself
   * last: what a bot that reads ahead plays out. Absent means the seats hold
   * combos 1, 2, 3, 4 in that order, as they do in self-play.
   */
  order?: number[];
  /** Stones this bot has captured so far, by the colour that took them: they count at the end. */
  prisoners: Prisoners;
  powerups: string[];
  bought: string[];
  shopAfter: number;
  market: MarketRow[];
  handLimit: number;
  /** The Stone Card's 9 cells while it is in the hand (rules/stoneCard.ts). Absent or empty means none. */
  card?: number[];
  isWarded(idx: number): boolean;
  lilyOwnerAt(idx: number): number;
  isBurning(idx: number): boolean;
  /** Under a Fog: nothing may be placed there. Absent means no fog anywhere. */
  isFogged?(idx: number): boolean;
  /** Whether a Seedling already waits on this point. Absent means none does. */
  hasSeed?(idx: number): boolean;
  /** Free items already lit on this seat: Firefly Jar turns, Mist, Twin Wick, Stepping Stones. */
  jar?: number;
  mist?: boolean;
  twin?: boolean;
  extra?: number;
  /** Whether a board would repeat an earlier position (the ko rule). Absent means nothing does. */
  repeats?(board: number[]): boolean;
  /** Whether a stone on `idx` lifting `captured` would take back a ko held for the round. Absent means none is. */
  retakesKo?(idx: number, captured: Captured[]): boolean;
  /**
   * The river creatures on the pier (rules/river.ts): the points each can take
   * a stone from, and the turns until its timer runs out. Absent means none.
   */
  creatures?: Creature[];
  /** The haiku lines still to collect (rules/haiku.ts), and this bot's lines in each haiku so far. */
  haiku?: { idx: number; haiku: string; line: number }[];
  haikuLevels?: Record<string, number>;
}

export interface Creature {
  kind: string; // "crab" | "spirit"
  at?: number; // the edge point it faces (absent: the middle of its reach)
  reach: number[];
  turnsLeft: number;
}

export interface Candidate {
  x: number;
  y: number;
  axis: StoneView;
  score: number;
  /** The part of `score` that is opening room (scoreMove): what a stone is paid before an item is weighed against it. */
  room?: number;
}

export const AXES: StoneView[] = ["base", "pattern"];

// Percentages applied to the matching style weight; the index is a distance in
// points and anything further away reads off the last entry.
const LINE = [-120, 30, 100, 95, 70, 50, 35]; // 0 = the first line
const EXTENSION = [0, 25, 75, 100, 80, 45, 15]; // 0 = touching one of our own
const LOCALITY = [100, 100, 80, 55, 35, 20, 10]; // 0 = the last move itself

// How far (in steps over empty points) a side's stones reach into open ground
// in the area estimate. Three is the classic extension's gap and a little more:
// close enough to be ground a side could defend, far enough to see an empty
// corner as somebody's before it is walled in.
const AREA_REACH = 3;

// The most ground one move is paid for. A stone alone on open board claims
// two dozen points of estimate; uncapped, that dwarfs every other term and every
// item, and the opening becomes a race to open board rather than shape.
const AREA_GAIN_CAP = 10;

// The most real ground one move is paid or charged for (Style.ground).
const GROUND_CAP = 8;

// Opening room: a colour with no more than ROOM_STONES stones on the board is paid ROOM times
// the extension weight for a point ROOM_REACH steps or more from every other colour, and in
// proportion nearer. Measured on 120 matches a board (tasks/2026-11-11_four_colours/NOTES.md):
// seats on nothing on 9x9 fall from 42 % to 34 %, and 13x13 holds.
const ROOM = 8;
const ROOM_STONES = 6;
const ROOM_REACH = 4;

const BIT_OF_SIDE: Record<Side, number> = { black: 1, white: 2, gray: 4, transparent: 8 };
let groundStamp: Int32Array = new Int32Array(0);
let groundMark = 0;
const groundStack: number[] = [];

/**
 * The settled ground of this bot's two colours a stone on `idx` wins (or loses, below zero):
 * what its colours hold on `after`, less what they held on `board`. A stone only changes the
 * region it lands in, so only the regions beside it are read, each once; a move that lifts
 * stones opens ground elsewhere, and reads the whole board.
 */
function groundWon(board: number[], after: number[], size: number, idx: number, lifted: boolean, color: number, ground: Ground): Prisoners {
  const sides = sidesOf(color);
  if (lifted) {
    const was = (ground.totals ??= settledGround(board, size)), now = settledGround(after, size);
    return { base: now[sides.base] - was[sides.base], pattern: now[sides.pattern] - was[sides.pattern] };
  }
  const baseBit = BIT_OF_SIDE[sides.base], patternBit = BIT_OF_SIDE[sides.pattern];
  const limit = 2 * size;
  const won = { base: 0, pattern: 0 };
  if (ground.owner[idx] && ground.region[idx] <= limit) {
    const bit = 1 << (ground.owner[idx] - 1);
    if (bit === baseBit) won.base -= ground.region[idx];
    else if (bit === patternBit) won.pattern -= ground.region[idx];
  }

  const n = size * size;
  if (groundStamp.length < n) groundStamp = new Int32Array(n);
  const { neighbours } = areaScratchFor(size);
  // The marks are kept in 32 bits: long before they run out, start them again.
  if (groundMark > 0x3fffffff) {
    groundStamp.fill(0);
    groundMark = 0;
  }
  const first = groundMark + 1;
  for (let k = idx * 4; k < idx * 4 + 4; k++) {
    const start = neighbours[k];
    if (start < 0 || after[start] !== 0) continue;
    if (groundStamp[start] >= first) continue; // walked already, from another side of the stone
    groundMark += 1;
    const mark = groundMark;
    let count = 0, shared = 15, walled = false, open = false;
    groundStack.length = 0;
    groundStack.push(start);
    groundStamp[start] = mark;
    while (groundStack.length) {
      const at = groundStack.pop()!;
      count += 1;
      if (count > limit) open = true; // keep walking: the marks have to cover the region, or its other sides are walked again
      for (let j = at * 4; j < at * 4 + 4; j++) {
        const q = neighbours[j];
        if (q < 0) continue;
        const code = after[q];
        if (code === 0) {
          if (groundStamp[q] !== mark) {
            groundStamp[q] = mark;
            groundStack.push(q);
          }
        } else if (COLOUR_BITS[code]) {
          shared &= COLOUR_BITS[code];
          walled = true;
        }
      }
    }
    if (!open && walled && shared === baseBit) won.base += count;
    else if (!open && walled && shared === patternBit) won.pattern += count;
  }
  return won;
}

/** The ground each colour holds for good: territoryScore without the regions too wide to be settled. */
export function settledGround(board: ArrayLike<number>, size: number): Territory {
  const totals: Territory = { black: 0, white: 0, gray: 0, transparent: 0 };
  const { region, owner } = groundOf(board, size);
  for (let i = 0; i < region.length; i++) {
    if (owner[i] && region[i] <= 2 * size) totals[GROUND_SIDES[owner[i] - 1]] += 1;
  }
  return totals;
}
const GROUND_SIDES: Side[] = ["black", "white", "gray", "transparent"]; // by SIDE_CODE

function table(values: number[], i: number): number {
  return values[Math.min(Math.max(i, 0), values.length - 1)];
}

function chebyshev(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

export function pointOf(size: number, idx: number): { x: number; y: number } {
  return { x: idx % size, y: Math.floor(idx / size) };
}

/**
 * Whether this stone is a rival's: one that shows no colour we hold. Not the
 * same question as "does someone else own it": every colour is held by two
 * seats, so another seat's stone is often of a colour of ours, and it builds our
 * ground. Removal items may still hit it -- the rules only check the owner --
 * but doing so does the work of the seats we are fighting.
 */
export function fightsUs(view: BotView, code: number): boolean {
  return isPlayerStone(code) && !sharesColour(code, view.color);
}

/** Chebyshev distance to the nearest stone of the colour this stone is played in, or -1 if there is none yet. */
function distanceToOwnSide(view: BotView, x: number, y: number, code: number, axis: StoneView): number {
  const { board, size } = view;
  let best = -1;
  for (let i = 0; i < board.length; i++) {
    const c = board[i];
    if (c === 0 || !sameView(axis, c, code)) continue;
    const d = chebyshev(x, y, i % size, Math.floor(i / size));
    if (best === -1 || d < best) best = d;
  }
  return best;
}

// Working room for estimateArea, by board size: a neighbour table, and the
// buffers one walk of the board needs. The estimate runs for every candidate
// of every decision, and allocating these afresh each time was most of its
// cost (findings P3). Buffers only, never answers -- nothing in here outlives
// the call that fills it.
interface AreaScratch {
  neighbours: Int32Array; // 4 per point, -1 off the board
  dist: Int16Array;
  side: Int8Array;
  queue: Int32Array;
}
const areaScratch = new Map<number, AreaScratch>();

function areaScratchFor(size: number): AreaScratch {
  let scratch = areaScratch.get(size);
  if (!scratch) {
    const n = size * size;
    const neighbours = new Int32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const x = i % size;
      const y = (i - x) / size;
      neighbours[i * 4] = x > 0 ? i - 1 : -1;
      neighbours[i * 4 + 1] = x < size - 1 ? i + 1 : -1;
      neighbours[i * 4 + 2] = y > 0 ? i - size : -1;
      neighbours[i * 4 + 3] = y < size - 1 ? i + size : -1;
    }
    scratch = { neighbours, dist: new Int16Array(n), side: new Int8Array(n), queue: new Int32Array(n) };
    areaScratch.set(size, scratch);
  }
  return scratch;
}

const AREA_SIDES: Side[] = ["black", "white", "gray", "transparent"];
const TIED = 0;
// The colour a board code walks for, as an index into AREA_SIDES plus one: a
// twin walks as its owner's first colour. 0 for anything that is no stone.
const AREA_SIDE_OF = [0, 1, 2, 1, 2, 3, 3, 4, 4, 0, 1, 2, 1, 2];

/**
 * A rough count of the ground each colour will end up with: every empty point
 * goes to the colour whose stones are strictly nearest, if they are within
 * AREA_REACH steps, and to no one on a tie -- a tie between this bot's own two
 * colours included, since ground walled in by two colours is no one's. The real
 * count (territoryScore) only sees regions already walled in, so for most of a
 * game it says nothing; this is what a bot reads instead, to tell building from
 * brawling.
 *
 * One walk from every colour's stones at once, over empty points only (any
 * stone, driftwood included, stops it, exactly as it stops a territory flood).
 * Points are reached in order of distance, so the first colour to reach one is
 * the nearest; another arriving at the same distance makes it a tie, and a tie
 * spreads on as a tie, since both are equally near beyond it.
 */
export function estimateArea(board: number[], size: number): Territory {
  const area: Territory = { black: 0, white: 0, gray: 0, transparent: 0 };
  const n = board.length;
  const { neighbours, dist, side, queue } = areaScratchFor(size);
  dist.fill(-1);
  let tail = 0;
  for (let i = 0; i < n; i++) {
    const s = AREA_SIDE_OF[board[i]] || 0;
    if (s === 0) continue;
    dist[i] = 0;
    side[i] = s;
    queue[tail++] = i;
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const d = dist[i];
    if (d >= AREA_REACH) continue;
    const s = side[i];
    for (let k = i * 4; k < i * 4 + 4; k++) {
      const q = neighbours[k];
      if (q < 0 || board[q] !== 0) continue;
      if (dist[q] === -1) {
        dist[q] = d + 1;
        side[q] = s;
        queue[tail++] = q;
      } else if (dist[q] === d + 1 && side[q] !== s) {
        side[q] = TIED;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (board[i] !== 0 || dist[i] < 0 || side[i] === TIED) continue;
    area[AREA_SIDES[side[i] - 1]] += 1;
  }
  return area;
}

/**
 * The estimated ground of this bot's two colours, added together. Only
 * its own: counting the rival's loss too pays a stone for touching theirs (it
 * cuts their reach short), and that measured as more contact, not less.
 */
function ownArea(area: Territory, color: number): number {
  const { base, pattern } = sidesOf(color);
  return area[base] + area[pattern];
}

/**
 * The colour this bot leans to: the one with the lower total, because that is
 * its score (rules/endgame.ts) and ground piled onto the higher one is wasted.
 * Each total is that colour's estimated ground plus the prisoners this bot
 * took with it, no more of them than that ground, as the final count has it.
 * While the two are level -- an empty board, say -- it leans to the colour its
 * Style prefers, and that is when four bots look most unlike each other.
 */
export function leaningFront(view: BotView, prefers: StoneView, area: Territory): StoneView {
  const sides = sidesOf(view.color);
  const mode = view.scoring ?? "gocalypse";
  // Under Chinese scoring the stones on the board count instead of prisoners.
  const stones = mode === "chinese" ? stoneScore(view.board, view.size) : null;
  const base = area[sides.base] + (stones ? stones[sides.base] : prisonersWorth(mode, view.prisoners.base, area[sides.base], view.size));
  const pattern = area[sides.pattern] + (stones ? stones[sides.pattern] : prisonersWorth(mode, view.prisoners.pattern, area[sides.pattern], view.size));
  if (base === pattern) return prefers;
  return base < pattern ? "base" : "pattern";
}

/**
 * What this point is worth to this bot in this colour, or null if the move is
 * illegal (or is one no bot should make: filling its own eye).
 *
 * The terms are GoSequencer's classic scorer written over this board, plus the
 * three variant terms styles.ts describes. Each neighbouring group is judged
 * in its own colour, exactly as applyCaptures judges it: the colour this stone
 * is played in decides who it merges with, not who it can suffocate.
 */
export function scoreMove(
  view: BotView,
  x: number,
  y: number,
  axis: StoneView,
  style: Style,
  areaBefore?: Territory,
  groundBefore?: Ground
): number | null {
  const scored = scoreParts(view, x, y, axis, style, areaBefore, groundBefore);
  return scored ? scored.score : null;
}

/** scoreMove, with the opening room it paid told apart. */
function scoreParts(
  view: BotView,
  x: number,
  y: number,
  axis: StoneView,
  style: Style,
  areaBefore?: Territory,
  groundBefore?: Ground
): { score: number; room: number } | null {
  const { size } = view;
  if (!isOnBoard(size, x, y)) return null;
  const idx = boardIndex(size, x, y);
  if (view.board[idx] !== 0) return null;

  const lily = view.lilyOwnerAt(idx);
  if (lily !== 0 && lily !== view.color) return null;
  if (view.isBurning(idx)) return null; // still alight after the storm
  if (view.isFogged?.(idx)) return null; // lost in fog

  // A lit Twin Wick makes the next stone a twin whichever colour was picked, and
  // a twin is lost if EITHER of its groups runs out of liberties, so it is
  // judged by the tighter of the two.
  const code = view.twin ? twinCode(view.color) : stoneCode(view.color, axis);

  // ---- the neighbours it arrives among ------------------------------------
  // Each chain is looked at once, so a move touching two stones of one group
  // does not read as two groups.
  const seen = new Set<number>();
  let ownChains = 0;
  let enemyChains = 0;
  let rescued = 0;
  let touching = 0;
  let hemmed = 0;
  let open = false; // an empty neighbour, or one that doesn't show this stone's colour

  for (const n of neighbors(size, x, y)) {
    const nIdx = boardIndex(size, n.x, n.y);
    const nCode = view.board[nIdx];
    if (nCode === 0) {
      open = true;
      continue;
    }
    if (!isPlayerStone(nCode)) {
      open = true;
      hemmed += 1; // driftwood: takes a liberty and can never be taken back
      continue;
    }

    // A group is judged in its OWN colour -- a liberty is a liberty whoever
    // fills it -- so a stone of any other colour is a target, this bot's own
    // other colour included. The only group that is ours is the one this
    // stone merges into, and that one is judged in the colour this stone is
    // played in: a twin next to it (which shows two colours) joins it there,
    // and its group in its other colour gains nothing from the move.
    const friendly = sameView(axis, nCode, code);
    if (!friendly) {
      touching += 1;
      open = true;
    }
    const front = friendly ? axis : axisOf(nCode);
    const key = nIdx * 2 + (front === "pattern" ? 1 : 0); // a twin sits in a group of each of its colours
    if (seen.has(key)) continue;

    const { group, liberties } = findGroup(view.board, size, n.x, n.y, front);
    for (const p of group) seen.add(boardIndex(size, p.x, p.y) * 2 + (front === "pattern" ? 1 : 0));
    if (friendly) {
      ownChains += 1;
      if (liberties === 1) rescued += group.length; // in atari before this move
    } else {
      enemyChains += 1;
    }
  }

  // Every neighbour already shows this stone's colour: filling it gains
  // nothing and usually costs a liberty. Unless one of them is down to its last
  // liberty -- then the point is no eye but the one move that saves it. That is
  // exactly what a ko looks like to the stone that just took it, and a bot that
  // never fills there leaves every ko it wins open for the other side to take back.
  if (!open && rescued === 0) return null;

  const after = view.board.slice();
  after[idx] = code;
  const captured = applyCaptures(after, size, x, y, code, (i) => view.isWarded(i));
  let mine = findGroup(after, size, x, y, axis);
  if (view.twin) {
    const other = findGroup(after, size, x, y, axis === "base" ? "pattern" : "base");
    if (other.liberties < mine.liberties) mine = { group: mine.group, liberties: other.liberties };
  }
  if (captured.length === 0 && mine.liberties === 0) return null; // suicide
  if (view.repeats?.(after)) return null; // ko
  if (view.retakesKo?.(idx, captured)) return null; // and a ko is held for a round

  // ---- what the move took -------------------------------------------------
  // Paid to the mover: the room credits captures per player, so taking the
  // stones yourself is worth more than leaving them to the ally who shares this
  // colour. But prisoners count only up to the territory of the colour that took
  // them (countedPrisoners, rules/endgame.ts), so only the stones that still fit
  // under that cap are paid -- the ground that colour can expect to hold, less
  // what this bot has already taken with it. Past the cap a capture is worth what
  // it does for the ground and for the stones it saves, and nothing more; so is
  // a stone of a colour this bot holds (prisonerAxis), which books no prisoner at all.
  const sides = sidesOf(view.color);
  const areaAfter = style.area !== 0 || captured.length > 0 ? estimateArea(after, size) : null;
  let counted = 0;
  if (areaAfter) {
    for (const front of AXES) {
      const taken = captured.filter((c) => prisonerAxis(view.color, c) === front).length;
      if (taken === 0) continue;
      counted += takenThatCount(view.scoring ?? "gocalypse", view.size, taken, areaAfter[sides[front]], view.prisoners[front]);
    }
  }
  let score = style.capture * counted;

  // ---- the ground it claims -----------------------------------------------
  // Paid per point of estimated ground this bot's two colours gain together (a
  // stone of one cuts the other's reach short too, so it moves both).
  if (style.area !== 0 && areaAfter) {
    const before = areaBefore ?? estimateArea(view.board, size);
    score += style.area * Math.min(AREA_GAIN_CAP, ownArea(areaAfter, view.color) - ownArea(before, view.color));
  }

  // ---- the ground it walls in, or spoils -----------------------------------
  // Ground counts only for the one colour that walls it in. The move that closes
  // a wall of one colour wins its ground at once; a stone of this bot's other
  // colour in ground one of its colours already holds turns it into no one's, and
  // a stone of the same colour there fills a point of it. Open board that one
  // colour happens to touch alone is not ground yet (isSettled), on either side
  // of the move.
  if (style.ground !== 0) {
    const won = groundWon(view.board, after, size, idx, captured.length > 0, view.color, groundBefore ?? groundOf(view.board, size));
    const total = won.base + won.pattern;
    // Ground behind a stone on its last liberty is not won: the next stone there takes it.
    if (total < 0 || mine.liberties >= 2) score += style.ground * Math.max(-GROUND_CAP, Math.min(GROUND_CAP, total));
  }

  if (ownChains > 1) score += style.connect * (ownChains - 1);
  if (enemyChains > 1) score += style.cut * (enemyChains - 1);
  score += style.contact * touching;
  score -= style.hemmed * hemmed;

  // ---- the position it leaves behind --------------------------------------
  if (mine.liberties >= 2) {
    score += style.save * rescued;
  } else if (captured.length === 0 || !holdsKo(after, size, idx, captured, axis)) {
    // One liberty left, and nothing taken for it -- or a take the other side
    // simply takes back. With three other seats a stone in atari rarely lives
    // to see its owner's next turn, so a capture that leaves one there is a
    // trade rather than a gain, and a table of bots trading like that keeps the
    // same few points changing hands all night. The exception is a ko the rules
    // hold for a round (rules/ko.ts) that this stone can fill when its turn
    // comes back. Scaled by what is being given away, so a lone stone thrown in
    // is a smaller mistake than a whole group.
    score -= style.selfAtari * Math.min(mine.group.length, 6);
  }
  // Two liberties is one turn from atari in two-player Go. Here three seats move
  // before this one comes back, and any stone fills a liberty whoever plays it,
  // so a group left on two is very often lost before it can be helped: most of
  // what four bots used to capture in the middle game was exactly that.
  if (mine.liberties === 2) score -= style.thin * Math.min(mine.group.length, 6);

  const seenAfter = new Set<number>();
  let atariStones = 0;
  for (const n of neighbors(size, x, y)) {
    const nIdx = boardIndex(size, n.x, n.y);
    const nCode = after[nIdx];
    if (!isPlayerStone(nCode) || seenAfter.has(nIdx)) continue;
    const nAxis = axisOf(nCode);
    if (sameView(nAxis, nCode, code)) continue; // merged with the stone we just played

    const { group, liberties } = findGroup(after, size, n.x, n.y, nAxis);
    for (const p of group) seenAfter.add(boardIndex(size, p.x, p.y));
    if (liberties === 1) atariStones += group.length;
  }
  score += style.atari * atariStones;

  // ---- where it is --------------------------------------------------------
  // These three are paid at a percentage, so they divide back down.
  const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
  score += Math.trunc((style.line * table(LINE, edge)) / 100);

  // Room for a colour that has barely started. With four colours on one board, and most of
  // all on a small one, a colour that opens among the others never gets a foothold and is
  // taken off whole. So its first stones are paid for the distance to the nearest stone of
  // any other colour, in full from ROOM_REACH steps on. A stone left on its last liberty is
  // no foothold, and is paid nothing.
  let room = 0;
  if (style.extension !== 0 && mine.liberties >= 2) {
    let own = 0;
    let far = ROOM_REACH;
    for (let i = 0; i < view.board.length && own <= ROOM_STONES; i++) {
      const c = view.board[i];
      if (!isPlayerStone(c)) continue;
      if (sameView(axis, c, code)) own += 1;
      else far = Math.min(far, chebyshev(x, y, i % size, Math.floor(i / size)));
    }
    if (own <= ROOM_STONES) room = Math.trunc((style.extension * ROOM * far) / ROOM_REACH);
    score += room;
  }

  const nearest = distanceToOwnSide(view, x, y, code, axis);
  if (nearest >= 0) score += Math.trunc((style.extension * table(EXTENSION, nearest)) / 100);

  if (view.lastMove) {
    const d = chebyshev(x, y, view.lastMove.x, view.lastMove.y);
    score += Math.trunc((style.locality * table(LOCALITY, d)) / 100);
  }

  if (style.axisBias !== 0) {
    const lean = leaningFront(view, style.prefers, areaBefore ?? estimateArea(view.board, size));
    if (axis === lean) score += style.axisBias;
  }

  // A haiku line still lying here (rules/haiku.ts): a third of a capture for each
  // level it would bring its haiku to, so the whole haiku is worth one.
  const line = view.haiku?.find((h) => h.idx === idx);
  if (line) score += Math.trunc((style.capture * Math.min(3, (view.haikuLevels?.[line.haiku] ?? 0) + 1)) / 3);

  return { score, room };
}

/**
 * Whether a take that leaves its stone on one liberty is a ko this side keeps:
 * one the rules hold shut for a round, on a point the stone's own side can fill
 * once its turn comes back and come out with room to breathe. `board` is the
 * board after the take.
 */
function holdsKo(board: number[], size: number, idx: number, captured: Captured[], axis: StoneView): boolean {
  const ko = koOpenedBy(board, size, idx, captured);
  if (!ko) return false;
  const filled = board.slice();
  filled[ko.point] = board[idx];
  const { x, y } = pointOf(size, ko.point);
  return findGroup(filled, size, x, y, axis).liberties >= 2;
}

/**
 * Every legal point in both colours, best first. Ties break by board index and
 * then by axis, so the ordering depends on the position alone and the draw
 * that follows depends only on the seed.
 */
export function rankMoves(view: BotView, style: Style): Candidate[] {
  const { size } = view;
  const scored: Candidate[] = [];
  // A new stone where a river creature can reach it is likely lost when its
  // timer runs out: it is worth a capture less.
  const reached = new Set((view.creatures || []).flatMap((c) => c.reach));
  // The ground before the move is the same for every candidate: count it once.
  // The area weight pays against it, and the colour a bot leans to is read off it.
  const before = style.area !== 0 || style.axisBias !== 0 ? estimateArea(view.board, size) : undefined;
  const ground = style.ground !== 0 ? groundOf(view.board, size) : undefined; // and so is the ground already walled in

  for (let idx = 0; idx < view.board.length; idx++) {
    if (view.board[idx] !== 0) continue;
    const { x, y } = pointOf(size, idx);
    for (const axis of AXES) {
      const parts = scoreParts(view, x, y, axis, style, before, ground);
      if (parts !== null) scored.push({ x, y, axis, score: reached.has(idx) ? parts.score - style.capture : parts.score, room: parts.room });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      boardIndex(size, a.x, a.y) - boardIndex(size, b.x, b.y) ||
      a.axis.localeCompare(b.axis)
  );
  return scored;
}

/** One of the best few points, drawn at random. How wide the draw is, is part of the Style. */
export function chooseMove(view: BotView, style: Style, rng: Rng): Candidate | null {
  const ranked = rankMoves(view, style);
  return ranked.length === 0 ? null : rng.pick(ranked.slice(0, Math.max(1, style.variation)));
}

// What a move must take or save to be worth a turn on its own: captures and
// rescues only. Atari and cuts are threats, and a threat that gains no area is
// how a table ends up playing stones for the fireflies alone.
const TACTICAL: Style = {
  name: "tactical",
  capture: 1,
  save: 1,
  atari: 0,
  connect: 0,
  cut: 0,
  contact: 0,
  locality: 0,
  extension: 0,
  line: 0,
  area: 0,
  ground: 0,
  thin: 0,
  selfAtari: 0,
  hemmed: 0,
  axisBias: 0,
  prefers: "base",
  itemBias: 0,
  shopping: [],
  variation: 1,
  judgement: false,
};

/** How many of `taken` new prisoners add to the score under this mode and board size, with `held` already taken on `ground`. */
function takenThatCount(mode: ScoringMode, size: number, taken: number, ground: number, held: number): number {
  if (mode === "chinese") return 0;
  return capsPrisoners(mode, size) ? Math.min(taken, Math.max(0, ground - held)) : taken;
}

/** What the count pays for on this board: territory, and under Chinese scoring the stones as well. */
function counted(view: BotView, board: number[], territory: Territory): Territory {
  if (view.scoring !== "chinese") return territory;
  const stones = stoneScore(board, view.size);
  return { black: territory.black + stones.black, white: territory.white + stones.white, gray: territory.gray + stones.gray, transparent: territory.transparent + stones.transparent };
}

/**
 * The bot's two totals, by the axis a stone is played on. Each is what the
 * final count would give that colour: its territory plus the prisoners the bot
 * took with it, no more of them than that territory. Prisoners are not a constant that cancels out of the
 * comparison below -- they decide WHICH total is the lower one, and the lower
 * total is the score.
 */
function frontsOf(
  view: BotView,
  territory: Territory,
  axis: StoneView,
  took: Prisoners
): { mine: number; other: number } {
  const sides = sidesOf(view.color);
  const mode = view.scoring ?? "gocalypse";
  const base = territory[sides.base] + prisonersWorth(mode, took.base, territory[sides.base], view.size);
  const pattern = territory[sides.pattern] + prisonersWorth(mode, took.pattern, territory[sides.pattern], view.size);
  return axis === "base" ? { mine: base, other: pattern } : { mine: pattern, other: base };
}

/**
 * What one decision's judging shares between its candidates: the count of the
 * board before the move, which is the same for every candidate (findings P3).
 * A caller makes one per decision and hands it to every isPointless of that
 * decision; it must never outlive the board it counted.
 *
 * That is also why there is no cache beyond it. A WeakMap keyed on the board
 * array looks like free speed, but a caller is free to hand the same array back
 * after playing on it -- selfplay.ts keeps one board for a whole match and
 * mutates it -- and such a cache then answers with the position as it was
 * several moves ago. Tried, and it quietly changed how the bots played before
 * it changed how fast they played.
 */
export interface Judgement {
  territory?: Territory;
}

/**
 * Whether a bot with judgement would rather pass than play this move. This is
 * the whole endgame: under territory scoring a stone is worth nothing but the
 * ground it surrounds, so a bot that keeps playing after the board is settled
 * hands away a point a turn, and one that stops too early leaves the dame
 * unfilled and its dead stones standing.
 *
 * A move is worth a turn when any of these holds:
 *
 *  1. it takes stones that still count under the prisoner cap, or saves stones
 *     (the TACTICAL probe) -- a group left standing is a group that counts
 *     against nobody;
 *  2. it raises the bot's score, the lower of its two totals, each of them that
 *     colour's territory plus the prisoners this bot took with it, up to that
 *     territory;
 *  3. the point is still open ground -- the empty region it sits in is walled in
 *     by no one, or contested between two sides -- and playing it does not cost
 *     the bot anything.
 *
 * Rule 3 is what makes a bot play the game out: every dame, every contested
 * point, right to the end. It stops firing exactly when the region a point
 * belongs to is walled in by a single side, because then the point is settled
 * territory and there is nothing there left to win -- the bot's own, which it
 * would only be filling in, or somebody else's, where a stone is a gift.
 *
 * A stone of one colour in ground the bot's other colour holds turns that ground
 * into no one's, so a move can also take points off the bot's OTHER total.
 * Spending a turn to end up behind is never worth it, whatever else the move does.
 */
export function isPointless(view: BotView, move: Candidate, judge?: Judgement): boolean {
  if (move.score <= 0) return true;
  const tactical = scoreMove(view, move.x, move.y, move.axis, TACTICAL);
  if (tactical === null || tactical > 0) return false; // takes or saves: always worth it

  // A capture can still get this far: TACTICAL pays only for the stones that
  // fit under the prisoner cap, so one past it is judged like any other move,
  // by what it does for the score -- with the stones it takes added on.
  const after = view.board.slice();
  const code = stoneCode(view.color, move.axis);
  after[boardIndex(view.size, move.x, move.y)] = code;
  const taken = applyCaptures(after, view.size, move.x, move.y, code, (i) => view.isWarded(i));
  const took = { ...view.prisoners };
  for (const c of taken) {
    const booked = prisonerAxis(view.color, c);
    if (booked) took[booked] += 1;
  }
  const ground = judge?.territory ?? territoryScore(view.board, view.size);
  if (judge) judge.territory = ground;
  const before = frontsOf(view, counted(view, view.board, ground), move.axis, view.prisoners);
  const now = frontsOf(view, counted(view, after, territoryScore(after, view.size)), move.axis, took);
  const was = Math.min(before.mine, before.other);
  const is = Math.min(now.mine, now.other);
  if (is > was) return false; // the score rises: always worth the turn
  if (is < was) return true; // and ending up behind never is

  // The score holds, so it comes down to the ground this point sits on. Open or
  // contested ground is reason enough to play: that is how the dame get filled
  // and how a bot keeps going to the very end. Settled territory is not:
  //
  //  - ours, and a stone there only eats into what we had already won. The
  //    score above cannot always see that -- it is the LOWER total, and the
  //    total being spent may be the higher one -- so it is caught here;
  //  - somebody else's, and a stone there is a gift rather than a reduction,
  //    because it is surrounded before it lands. Under this count it hands them
  //    a prisoner as well.
  const { region, owner } = regionAt(view.board, view.size, boardIndex(view.size, move.x, move.y));
  return isSettled(view.size, region, owner);
}


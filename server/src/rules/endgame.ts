// End-of-game scoring: territory scoring over four colours on one board, folded
// into one score per player.
//
// The game ends when all four players pass in a row.
//
// A point counts for a colour only when it is EMPTY and every stone around the
// empty region it lies in shows that one colour. Stones score nothing -- that is
// what makes this territory scoring rather than area scoring -- but they wall
// regions off, so a stone is worth exactly the territory it surrounds. Ground
// walled in by two colours is no one's, even when one player holds both.
// Driftwood shows no colour: it scores for no one and does not spoil a region
// for anyone, exactly like the edge of the board. A twin stone shows both of its
// colours, so it fits a wall of either.
//
// On top of its colours' territory, each player counts the PRISONERS it took
// itself: stones it captured over the match, each on the total of the colour
// that took it. A stone of a colour the player holds, its own or its
// colour-partner's, is no prisoner (GoRoom counts it as smothered). Territory
// belongs to a colour and is therefore shared by the two seats that hold it;
// prisoners belong to the player who played the capturing move, which is the
// same accounting GoRoom already uses for fireflies, and it is why taking a
// group yourself is worth more than leaving it to the ally who shares the colour.
//
// Prisoners count only up to the territory of their colour, though: a player
// with 4 points of ground in a colour and 9 prisoners taken with it counts 4 of
// them. A colour is worth at most twice its ground, so fighting can win you
// points only as far as you also hold land -- the cap is what keeps a table of
// four from turning into a capture race.
//
// That gives each player two totals -- territory + counted prisoners on its
// first colour, and the same on its second. The lower of the two is their
// final score; the higher only breaks a tie. (In the code the two are still
// "base" and "pattern", the names of the two fronts they once were.)
//
// That is GoCalypse scoring, the default: nothing is removed first, so the
// board is scored as it stands -- capture what should go before you pass, and a
// stone still standing is alive. A table can pick another at creation: Japanese
// caps prisoners the same way, except on 9x9 (JAPANESE_UNCAPPED_UP_TO), where it
// counts every one; Chinese counts territory and stones on the board, and no prisoners. Both of those take dead groups off before counting
// (rules/deadStones.ts), and a Japanese table splits each colour's dead stones
// between the seats that hold it (countGame, below).

import { sharesColour, Side, StoneView, stoneCode, viewValue } from "./goRules";
import { deadStonesBy } from "./deadStones";

export const SCORING_MODES = ["gocalypse", "japanese", "chinese"] as const;
export type ScoringMode = (typeof SCORING_MODES)[number];

/**
 * The scoring mode a table was asked for, if it is one; anything else is GoCalypse (never trust
 * client input). The room plays by it, and GET /tables tells it (rooms/tables.ts), so both agree.
 */
export function scoringModeOf(asked: unknown): ScoringMode {
  return SCORING_MODES.includes(asked as ScoringMode) ? (asked as ScoringMode) : "gocalypse";
}

export type { Side };
export type Territory = Record<Side, number>;

/** Wire encoding for a side, used by GoState's per-point territory maps: 0 means "no side". */
export const SIDE_CODE: Record<Side, number> = { black: 1, white: 2, gray: 3, transparent: 4 };

/** Prisoners one player took, by which of its two colours took them (prisonerAxis). */
export interface Prisoners {
  base: number;
  pattern: number;
}

export interface PlayerResult {
  color: number; // 1..4
  baseTerritory: number; // territory of this player's base side (black or white)
  patternTerritory: number; // territory of this player's pattern side (gray or transparent)
  basePrisoners: number; // prisoners this player took with its first colour
  patternPrisoners: number; // and with its second
  baseCounted: number; // what counts on top of baseTerritory: prisoners (GoCalypse: no more than it), or Chinese stones
  patternCounted: number; // the same for the second colour
  base: number; // baseTerritory + baseCounted
  pattern: number; // patternTerritory + patternCounted
  score: number; // the lower of the two: the final score
  tiebreak: number; // the higher of the two
  place: number; // 1 = first; players level on score and tiebreak share a place
}

/**
 * Floods the empty region containing `start`, counting its points and finding
 * its owner: the one colour every stone around it shows. A twin shows both of
 * its colours, so it fits a wall of either. Driftwood and the edge of the board
 * show none: they stop the flood and border no one.
 */
function flood(board: ArrayLike<number>, size: number, start: number, seen: Uint8Array): { points: number[]; owner: Side | null } {
  const points: number[] = [];
  // The colours every bordering stone shows, as bits: a stone clears the bits it does not show.
  let shared = 15;
  let walled = false;
  const stack = [start];
  seen[start] = 1;
  const visit = (q: number) => {
    const code = board[q];
    if (code === 0) {
      if (!seen[q]) {
        seen[q] = 1;
        stack.push(q);
      }
    } else if (COLOUR_BITS[code]) {
      shared &= COLOUR_BITS[code];
      walled = true;
    }
  };
  while (stack.length > 0) {
    const idx = stack.pop()!;
    points.push(idx);
    const x = idx % size;
    if (x > 0) visit(idx - 1);
    if (x < size - 1) visit(idx + 1);
    if (idx >= size) visit(idx - size);
    if (idx < size * (size - 1)) visit(idx + size);
  }
  const owner = (walled && SIDE_OF_BITS[shared]) || null;
  return { points, owner };
}

// What each board code shows, as bits (black 1, white 2, gray 4, transparent 8): one for a
// stone, two for a twin, none for an empty point, driftwood or the storm's grey.
export const COLOUR_BITS = [0, 1, 2, 1, 2, 4, 4, 8, 8, 0, 1 | 4, 2 | 4, 1 | 8, 2 | 8, 0];
const SIDE_OF_BITS: (Side | undefined)[] = [];
SIDE_OF_BITS[1] = "black";
SIDE_OF_BITS[2] = "white";
SIDE_OF_BITS[4] = "gray";
SIDE_OF_BITS[8] = "transparent";

/**
 * The empty region this point belongs to: how big it is, and the one colour
 * that walls it in, if there is one. The size is what says whether that means
 * anything yet -- see `isSettled`.
 */
export function regionAt(board: ArrayLike<number>, size: number, start: number): { region: number; owner: Side | null } {
  if (board[start] !== 0) return { region: 0, owner: null };
  const { points, owner } = flood(board, size, start, new Uint8Array(size * size));
  return { region: points.length, owner };
}

/**
 * Whether an empty region is settled territory rather than open board.
 *
 * One colour around it is not enough on its own: on a nearly empty board the
 * single huge region touches one lone stone and so counts, by the letter of the
 * rule, as that colour's territory. Read literally, every seat then believes
 * the game is already decided on move one and passes. Real territory at the end
 * of a game is small and enclosed, so size is what tells the two apart. Two
 * rows' worth of points is the line: comfortably above the eye-space and corner
 * territory a finished board leaves behind, and far below the open board.
 *
 * It is a threshold, and it is the one judgement in the endgame that is not
 * derived from the rules. Nothing in the scoring depends on it -- only a bot's
 * decision to stop playing does.
 */
export function isSettled(size: number, region: number, owner: Side | null): boolean {
  return owner !== null && region <= 2 * size;
}

/** Territory for all four colours, counted once over the board as it stands. */
export function territoryScore(board: ArrayLike<number>, size: number): Territory {
  const totals: Territory = { black: 0, white: 0, gray: 0, transparent: 0 };
  const seen = new Uint8Array(size * size);
  for (let start = 0; start < size * size; start++) {
    // A stone scores nothing under territory scoring. It is not skipped over,
    // though: the flood still reads it as a border.
    if (board[start] !== 0 || seen[start]) continue;
    const { points, owner } = flood(board, size, start, seen);
    if (owner) totals[owner] += points.length;
  }
  return totals;
}

/**
 * Which colour owns each point, as SIDE_CODE values (0 where the point is a
 * stone, or ground that is no one's). The same regions and the same rule as
 * territoryScore: this keeps the "who" per point, so a client can mark the board.
 */
export function territoryOwners(board: ArrayLike<number>, size: number): number[] {
  const owners = new Array<number>(size * size).fill(0);
  const seen = new Uint8Array(size * size);
  for (let start = 0; start < size * size; start++) {
    if (board[start] !== 0 || seen[start]) continue;
    const { points, owner } = flood(board, size, start, seen);
    if (!owner) continue;
    for (const p of points) owners[p] = SIDE_CODE[owner];
  }
  return owners;
}

/** Every empty point's region, read once: its size, and the SIDE_CODE of the colour that owns it (0: no one). */
export interface Ground {
  region: Int32Array;
  owner: Int8Array;
  totals?: Territory; // a caller's own note of what each colour holds on this board
}

/** `regionAt` for every point at once, for a caller that asks about many points of one board. */
export function groundOf(board: ArrayLike<number>, size: number): Ground {
  const ground: Ground = { region: new Int32Array(size * size), owner: new Int8Array(size * size) };
  const seen = new Uint8Array(size * size);
  for (let start = 0; start < size * size; start++) {
    if (board[start] !== 0 || seen[start]) continue;
    const { points, owner } = flood(board, size, start, seen);
    for (const p of points) {
      ground.region[p] = points.length;
      ground.owner[p] = owner ? SIDE_CODE[owner] : 0;
    }
  }
  return ground;
}

/** The two sides a player (combo 1..4) belongs to. */
export function sidesOf(color: number): { base: Side; pattern: Side } {
  return {
    base: viewValue("base", stoneCode(color, "base")) as Side,
    pattern: viewValue("pattern", stoneCode(color, "pattern")) as Side,
  };
}

/** The prisoners that count on a colour's total: never more than the territory that colour holds. */
export function countedPrisoners(prisoners: number, territory: number): number {
  return Math.max(0, Math.min(prisoners, territory));
}

/**
 * The largest board a Japanese table counts every prisoner on. On 9x9 one of the four
 * colours is usually taken off, and the cap would leave its two players on nothing.
 */
export const JAPANESE_UNCAPPED_UP_TO = 9;

/** Whether prisoners count only up to their colour's territory: GoCalypse always, Japanese above 9x9. A board of unknown size is capped. */
export function capsPrisoners(mode: ScoringMode, size?: number): boolean {
  if (mode === "japanese") return size === undefined || size > JAPANESE_UNCAPPED_UP_TO;
  return mode === "gocalypse";
}

/** What a player's prisoners on one total are worth under a mode on a board of `size`: Chinese counts stones instead, so none. */
export function prisonersWorth(mode: ScoringMode, prisoners: number, territory: number, size?: number): number {
  if (mode === "chinese") return 0;
  return capsPrisoners(mode, size) ? countedPrisoners(prisoners, territory) : prisoners;
}

/** Stones on the board per colour: each for the colour it shows, a twin for both, driftwood for neither. */
export function stoneScore(board: ArrayLike<number>, size: number): Territory {
  const totals: Territory = { black: 0, white: 0, gray: 0, transparent: 0 };
  for (let i = 0; i < size * size; i++) {
    for (const view of ["base", "pattern"] as StoneView[]) {
      const side = viewValue(view, board[i]) as Side | null;
      if (side) totals[side] += 1;
    }
  }
  return totals;
}

/**
 * Final scores and places for the given combos, in the order they are given.
 * `prisoners` runs alongside `colors`: one entry per player, since two players
 * can share a side and still hold different prisoners.
 */
export function finalResults(
  territory: Territory,
  colors: number[],
  prisoners: Prisoners[] = [],
  mode: ScoringMode = "gocalypse",
  stones: Territory = { black: 0, white: 0, gray: 0, transparent: 0 },
  size?: number
): PlayerResult[] {
  const results: PlayerResult[] = colors.map((color, i) => {
    const sides = sidesOf(color);
    const took = prisoners[i] ?? { base: 0, pattern: 0 };
    const baseTerritory = territory[sides.base];
    const patternTerritory = territory[sides.pattern];
    // What goes on top of the ground: prisoners, or under Chinese scoring the stones on the board.
    const baseCounted = mode === "chinese" ? stones[sides.base] : prisonersWorth(mode, took.base, baseTerritory, size);
    const patternCounted = mode === "chinese" ? stones[sides.pattern] : prisonersWorth(mode, took.pattern, patternTerritory, size);
    const base = baseTerritory + baseCounted;
    const pattern = patternTerritory + patternCounted;
    return {
      color,
      baseTerritory,
      patternTerritory,
      basePrisoners: took.base,
      patternPrisoners: took.pattern,
      baseCounted,
      patternCounted,
      base,
      pattern,
      score: Math.min(base, pattern),
      tiebreak: Math.max(base, pattern),
      place: 0,
    };
  });
  for (const r of results) {
    const better = results.filter(
      (o) => o.score > r.score || (o.score === r.score && o.tiebreak > r.tiebreak)
    ).length;
    r.place = 1 + better;
  }
  return results;
}

/** A finished board, counted the table's way. */
export interface GameCount {
  results: PlayerResult[];
  dead: number[]; // the points of the stones judged dead, in board order; none on a GoCalypse table
  owners: number[]; // territoryOwners of the board without them
  prisoners: Prisoners[]; // what each seat counts: its own captures, and on a Japanese table its share of the dead
}

/**
 * Counts a finished board: the one count the room and self-play share.
 *
 * A GoCalypse table takes nothing off: whatever stands is alive. Chinese and
 * Japanese tables take the dead stones off first (rules/deadStones.ts). On a
 * Japanese table they are prisoners as well: each goes to every colour it died
 * to, and each colour's dead stones, counted over the whole board, are split
 * evenly between the seats that hold that colour, rounded down. A seat that
 * holds a colour the dead stone shows takes no part of it, and the other
 * holder still gets only half. Captures made during the game are never split.
 */
export function countGame(board: ArrayLike<number>, size: number, mode: ScoringMode, colors: number[], prisoners: Prisoners[]): GameCount {
  const died = mode === "gocalypse" ? [] : deadStonesBy(board, size);
  const counted = Array.from(board);
  for (const { at } of died) counted[at] = 0;
  const took = colors.map((_, i) => ({ base: prisoners[i]?.base ?? 0, pattern: prisoners[i]?.pattern ?? 0 }));
  if (mode === "japanese") {
    colors.forEach((color, i) => {
      const sides = sidesOf(color);
      for (const axis of ["base", "pattern"] as StoneView[]) {
        const colour = sides[axis];
        const holders = colors.filter((c) => sidesOf(c)[axis] === colour).length;
        const mine = died.filter((d) => d.by.includes(colour) && !sharesColour(board[d.at], color)).length;
        took[i][axis] += Math.floor(mine / holders);
      }
    });
  }
  return {
    results: finalResults(territoryScore(counted, size), colors, took, mode, stoneScore(counted, size), size),
    dead: died.map((d) => d.at),
    owners: territoryOwners(counted, size),
    prisoners: took,
  };
}

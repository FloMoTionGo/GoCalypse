import { boardIndex, DRIFTWOOD, isPlayerStone, neighbors, StoneView, viewsOf, viewValue } from "./goRules";

// Which stones are dead when a Chinese or Japanese table ends. Nobody is asked:
// four players can't easily agree, so the server decides, by looking at the
// board and nothing else. No dice: the same board always gives the same answer.
//
// The board is read once with all four colours on it: black, white, gray and
// transparent. A stone of another colour is no wall here, whichever front it
// fights on: it makes no eyes for anyone else, and it dies in anyone else's
// ground. (Each front used to be read alone, with the other front's stones as
// walls. Stones then lived on eyes that another front had built round them.)
//
//   1. A group LIVES with two eyes, or one eye of BIG_EYE points or more, which
//      is room for two. An eye is an empty region walled only by the group's own
//      stones (a twin stone is in a group of each of its colours) and driftwood.
//   2. Every other group is WEAK. A weak group lives after all if it has its eyes
//      once the other weak groups are taken off: eyes walled by its own stones,
//      not by a living group of its colour it would then touch. Repeated until
//      nothing changes.
//   3. With the remaining weak groups off, every empty point has its nearest
//      living colour, by steps through empty points; at the same distance, both.
//   4. A weak group is DEAD when it lies in ground no wider than a settled one
//      (2 * size, as endgame.isSettled), and none of its stones has its own
//      colour among the nearest. It died to those nearest colours (`by`).
//
// Anything else stands. A twin stone goes only if it is dead in both colours;
// the plain stones chained to it go without it. Driftwood is a wall for
// everyone, like the edge of the board.

const BIG_EYE = 6; // an empty region this large can be split into two eyes
/** The four colours, in the order `by` lists them. */
const COLOURS = ["black", "white", "gray", "transparent"];

/** A dead stone and the colours whose ground it died in. */
export interface DeadStone {
  at: number;
  by: string[];
}

interface Region {
  points: number[];
  stones: Set<number>; // the stones on its border
  groups: Set<number>; // the groups (index into Reading.groups) it touches
}

interface Group {
  colour: string;
  points: number[];
  regions: Set<number>; // the regions (index into Reading.regions) it touches
}

interface Reading {
  groups: Group[];
  regions: Region[];
  regionAt: Int32Array; // region of each empty point, -1 elsewhere
}

/** The colours a code shows: one for a plain stone, two for a twin, none for empty points and driftwood. */
function coloursOf(code: number): string[] {
  if (!isPlayerStone(code)) return [];
  return viewsOf(code).map((view) => viewValue(view, code) as string);
}

const around = (size: number, at: number): number[] =>
  neighbors(size, at % size, Math.floor(at / size)).map((n) => boardIndex(size, n.x, n.y));

/**
 * The board as groups and empty regions, all four colours at once. A group is
 * every chain of one colour joined through the empty regions they share: what
 * lives or dies together. A twin stone is in one chain of each of its colours.
 */
function read(board: ArrayLike<number>, size: number): Reading {
  const regions: Region[] = [];
  const regionAt = new Int32Array(board.length).fill(-1);
  for (let start = 0; start < board.length; start++) {
    if (board[start] !== 0 || regionAt[start] !== -1) continue;
    const id = regions.length;
    const region: Region = { points: [], stones: new Set(), groups: new Set() };
    regions.push(region);
    regionAt[start] = id;
    for (const stack = [start]; stack.length; ) {
      const at = stack.pop()!;
      region.points.push(at);
      for (const next of around(size, at)) {
        if (board[next] !== 0) region.stones.add(next);
        else if (regionAt[next] === -1) {
          regionAt[next] = id;
          stack.push(next);
        }
      }
    }
  }

  const chains: { colour: string; points: number[] }[] = [];
  const touching = regions.map(() => new Set<number>());
  for (const colour of COLOURS) {
    const chainAt = new Int32Array(board.length).fill(-1);
    for (let start = 0; start < board.length; start++) {
      if (chainAt[start] !== -1 || !coloursOf(board[start]).includes(colour)) continue;
      const id = chains.length;
      const chain = { colour, points: [] as number[] };
      chains.push(chain);
      chainAt[start] = id;
      for (const stack = [start]; stack.length; ) {
        const at = stack.pop()!;
        chain.points.push(at);
        for (const next of around(size, at)) {
          if (regionAt[next] !== -1) touching[regionAt[next]].add(id);
          else if (chainAt[next] === -1 && coloursOf(board[next]).includes(colour)) {
            chainAt[next] = id;
            stack.push(next);
          }
        }
      }
    }
  }

  // Chains of a colour that touch the same empty region are one group.
  const parent = chains.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const set of touching) {
    const first = new Map<string, number>();
    for (const c of set) {
      const seen = first.get(chains[c].colour);
      if (seen === undefined) first.set(chains[c].colour, c);
      else parent[find(c)] = find(seen);
    }
  }
  const groupOf = new Map<number, number>();
  const groups: Group[] = [];
  chains.forEach((chain, c) => {
    const root = find(c);
    if (!groupOf.has(root)) {
      groupOf.set(root, groups.length);
      groups.push({ colour: chain.colour, points: [], regions: new Set() });
    }
    groups[groupOf.get(root)!].points.push(...chain.points);
  });
  touching.forEach((set, r) => {
    for (const c of set) {
      const g = groupOf.get(find(c))!;
      groups[g].regions.add(r);
      regions[r].groups.add(g);
    }
  });
  return { groups, regions, regionAt };
}

/** An eye of the group `own`: every stone on the region's border is one of its stones, driftwood aside. */
function isEye(board: ArrayLike<number>, region: Region, own: Set<number>): boolean {
  let walled = false;
  for (const at of region.stones) {
    if (board[at] === DRIFTWOOD) continue;
    if (!own.has(at)) return false;
    walled = true;
  }
  return walled;
}

/** Two eyes, or one with room for two, among the regions the group's stones touch on this board. */
function hasEyes(board: ArrayLike<number>, size: number, reading: Reading, points: number[]): boolean {
  const eyes = new Set<number>(), own = new Set(points);
  for (const at of points) {
    for (const next of around(size, at)) {
      const r = reading.regionAt[next];
      if (r === -1 || eyes.has(r) || !isEye(board, reading.regions[r], own)) continue;
      if (reading.regions[r].points.length >= BIG_EYE) return true;
      eyes.add(r);
    }
  }
  return eyes.size >= 2;
}

/** The board without the `gone` groups. A twin leaves only when both its colours' groups are gone. */
function without(board: ArrayLike<number>, groups: Group[], gone: Iterable<number>): number[] {
  const out = Array.from(board);
  const lost = new Map<number, number>(); // point -> how many of its colours are gone
  for (const g of gone) for (const at of groups[g].points) lost.set(at, (lost.get(at) || 0) + 1);
  for (const [at, n] of lost) if (n === coloursOf(board[at]).length) out[at] = 0;
  return out;
}

/** Every dead stone with the colours it died to, in board order. `board` is left as it is. */
export function deadStonesBy(board: ArrayLike<number>, size: number): DeadStone[] {
  const reading = read(board, size);
  const { groups } = reading;
  const weak = new Set<number>();
  groups.forEach((group, g) => {
    if (!hasEyes(board, size, reading, group.points)) weak.add(g);
  });

  // 2. A weak group with its eyes once the other weak groups are off lives after all.
  for (let round = 0; round < groups.length && weak.size; round++) {
    const saved: number[] = [];
    for (const g of weak) {
      const others = Array.from(weak).filter((o) => o !== g);
      const alone = without(board, groups, others);
      if (hasEyes(alone, size, read(alone, size), groups[g].points)) saved.push(g);
    }
    if (!saved.length) break;
    for (const g of saved) weak.delete(g);
  }
  if (!weak.size) return [];

  // 3. The nearest living colours of every point that is empty with the weak groups off.
  const settled = without(board, groups, weak);
  const weakColours = new Map<number, Set<string>>();
  for (const g of weak) {
    for (const at of groups[g].points) {
      if (!weakColours.has(at)) weakColours.set(at, new Set());
      weakColours.get(at)!.add(groups[g].colour);
    }
  }
  const distance = new Int32Array(board.length).fill(-1);
  const nearest: Set<string>[] = Array.from({ length: board.length }, () => new Set<string>());
  const queue: number[] = [];
  for (let at = 0; at < board.length; at++) {
    if (settled[at] === 0) continue;
    const living = coloursOf(settled[at]).filter((c) => !(weakColours.get(at) || new Set()).has(c));
    if (!living.length) continue; // driftwood, or a twin's weak colour: a wall, and nobody's
    distance[at] = 0;
    for (const c of living) nearest[at].add(c);
    queue.push(at);
  }
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head];
    for (const next of around(size, at)) {
      if (settled[next] !== 0) continue;
      if (distance[next] === -1) {
        distance[next] = distance[at] + 1;
        queue.push(next);
      }
      if (distance[next] === distance[at] + 1) for (const c of nearest[at]) nearest[next].add(c);
    }
  }

  // 4. Dead: off the settled board, in ground no wider than a settled one, and nearer to other colours than to its own.
  const ground = read(settled, size);
  const diedTo = new Map<number, Set<string>[]>(); // point -> the nearest colours, once per colour of its that died
  for (const g of weak) {
    const group = groups[g];
    // A twin of it may still stand, on its other colour: the stones that are off are judged without it.
    const off = group.points.filter((at) => settled[at] === 0);
    if (!off.length) continue;
    if (off.some((at) => ground.regions[ground.regionAt[at]].points.length > 2 * size)) continue;
    if (off.some((at) => nearest[at].size === 0 || nearest[at].has(group.colour))) continue;
    const by = new Set<string>();
    for (const at of off) for (const c of nearest[at]) by.add(c);
    for (const at of group.points) {
      if (!diedTo.has(at)) diedTo.set(at, []);
      diedTo.get(at)!.push(by);
    }
  }
  const dead: DeadStone[] = [];
  for (let at = 0; at < board.length; at++) {
    const sets = diedTo.get(at);
    if (!sets || sets.length !== coloursOf(board[at]).length) continue;
    const by = new Set<string>();
    for (const set of sets) for (const c of set) by.add(c);
    dead.push({ at, by: COLOURS.filter((c) => by.has(c)) });
  }
  return dead;
}

/** The points of every dead stone, in board order. `board` is left as it is. */
export function deadStones(board: ArrayLike<number>, size: number): number[] {
  return deadStonesBy(board, size).map((d) => d.at);
}

/** The front a colour fights on. */
export function frontOf(colour: string): StoneView {
  return colour === "black" || colour === "white" ? "base" : "pattern";
}

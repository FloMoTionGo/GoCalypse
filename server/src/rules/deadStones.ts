import { boardIndex, DRIFTWOOD, isPlayerStone, neighbors, viewsOf, viewValue } from "./goRules";

// Which stones are dead when a Chinese or Japanese table ends. Nobody is asked:
// four players can't easily agree, so the server decides, by looking at the
// board and nothing else. No dice: the same board always gives the same answer.
//
// The board is read once with all four colours on it: black, white, gray and
// transparent. A stone of another colour is no wall here: it makes no eyes for
// anyone else, and it dies in anyone else's ground. It runs only on Chinese and
// Japanese tables; a GoCalypse table takes nothing off.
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
//      An eye beats no eye: a weak group without any eye and with two liberties
//      or fewer is judged first, with the other weak groups still standing
//      beside it. Two weak
//      groups side by side otherwise make one hole too wide to judge, and both
//      would stand.
//   5. A STRAGGLER is dead too: a chain of a living group that touches none of
//      the group's eyes and touches a living rival's stone, and that is cut
//      off: no empty point joins it to the rest and it has two liberties or
//      fewer, or one point joins it and it is on its last liberty. Another
//      straggler is no living rival: two of them side by side both stand. Sharing an empty region with a living group makes
//      a stone part of that group, but it does not make it safe.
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

/** The eyes among the regions the group's stones touch on this board, and whether one has room for two. */
function eyesOf(board: ArrayLike<number>, size: number, reading: Reading, points: number[]): { eyes: Set<number>; big: boolean } {
  const eyes = new Set<number>(), own = new Set(points);
  let big = false;
  for (const at of points) {
    for (const next of around(size, at)) {
      const r = reading.regionAt[next];
      if (r === -1 || eyes.has(r) || !isEye(board, reading.regions[r], own)) continue;
      if (reading.regions[r].points.length >= BIG_EYE) big = true;
      eyes.add(r);
    }
  }
  return { eyes, big };
}

/** Two eyes, or one with room for two, among the regions the group's stones touch on this board. */
function hasEyes(board: ArrayLike<number>, size: number, reading: Reading, points: number[]): boolean {
  const { eyes, big } = eyesOf(board, size, reading, points);
  return big || eyes.size >= 2;
}

/**
 * The stragglers of the living groups on `board` (rule 5), as points with the rival colours
 * they touch. `board` already has every dead group off; `standing` is the board as it stands.
 */
function stragglers(board: ArrayLike<number>, size: number, standing: ArrayLike<number>): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  const reading = read(board, size);
  const { groups, regions, regionAt } = reading;
  const eyed = groups.map((group) => eyesOf(board, size, reading, group.points));
  const alive = eyed.map((e) => e.big || e.eyes.size >= 2);
  // The living colours on each point: what a straggler has to touch to be hemmed in.
  const living: Set<string>[] = Array.from({ length: board.length }, () => new Set<string>());
  const cut: { colour: string; chain: number[] }[] = []; // the chains that are cut off, in board order of their groups
  const unsafe = new Set<number>(); // their stones
  groups.forEach((group, g) => {
    if (alive[g]) for (const at of group.points) living[at].add(group.colour);
  });

  groups.forEach((group, g) => {
    if (!alive[g]) return;
    // Its chains: the stones joined stone to stone.
    const chainAt = new Map<number, number>();
    const chains: number[][] = [];
    const own = new Set(group.points);
    for (const start of group.points) {
      if (chainAt.has(start)) continue;
      const chain: number[] = [];
      chainAt.set(start, chains.length);
      for (const stack = [start]; stack.length; ) {
        const at = stack.pop()!;
        chain.push(at);
        for (const next of around(size, at)) {
          if (own.has(next) && !chainAt.has(next)) {
            chainAt.set(next, chains.length);
            stack.push(next);
          }
        }
      }
      chains.push(chain);
    }
    if (chains.length < 2) return;

    // The empty points beside each chain, and which chains touch an eye of the group.
    const beside = chains.map((chain) => {
      const set = new Set<number>();
      for (const at of chain) for (const next of around(size, at)) if (board[next] === 0) set.add(next);
      return set;
    });
    const safe = beside.map((set) => Array.from(set).some((at) => eyed[g].eyes.has(regionAt[at])));
    // A chain is joined to the safe ones by two empty points or more: a rival can take only one.
    const linksOf = (c: number) => Array.from(beside[c]).filter((at) => beside.some((set, o) => safe[o] && set.has(at))).length;
    for (let again = true; again; ) {
      again = false;
      chains.forEach((_, c) => {
        if (!safe[c] && linksOf(c) >= 2) safe[c] = again = true;
      });
    }

    chains.forEach((chain, c) => {
      if (safe[c]) return;
      // Cut off for good: nothing joins it and it has two liberties or fewer. Or about to be:
      // one point joins it, and as the board stands it is on its last liberty.
      const free = new Set<number>();
      for (const at of chain) for (const next of around(size, at)) if (standing[next] === 0) free.add(next);
      const links = linksOf(c);
      if (!(links === 0 && beside[c].size <= 2) && !(links === 1 && free.size <= 1)) return;
      if (chain.some((at) => coloursOf(board[at]).length > 1)) return; // a twin: when in doubt, it stands
      const holes = new Set<number>();
      for (const at of beside[c]) holes.add(regionAt[at]);
      let hole = chain.length;
      for (const r of holes) hole += regions[r].points.length;
      if (hole > 2 * size) return;
      cut.push({ colour: group.colour, chain });
      for (const at of chain) unsafe.add(at);
    });
  });

  // A cut-off chain dies to the living rivals it touches, but not to another cut-off chain:
  // two of them side by side are a race that whoever moves first wins, so both stand.
  for (const { colour, chain } of cut) {
    const by = new Set<string>();
    for (const at of chain) {
      for (const next of around(size, at)) {
        if (unsafe.has(next)) continue;
        for (const rival of living[next]) if (rival !== colour) by.add(rival);
      }
    }
    if (by.size) for (const at of chain) out.set(at, by);
  }
  return out;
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

  /**
   * 3 and 4 for the groups in `off`, taken off the board together: every group of them that is
   * dead, with the colours it died to. Every other group stands as a living one, weak or not.
   */
  const judge = (off: Set<number>): Map<number, Set<string>> => {
    const verdicts = new Map<number, Set<string>>();
    // 3. The nearest living colours of every point that is empty with these groups off.
    const settled = without(board, groups, off);
    const offColours = new Map<number, Set<string>>();
    for (const g of off) {
      for (const at of groups[g].points) {
        if (!offColours.has(at)) offColours.set(at, new Set());
        offColours.get(at)!.add(groups[g].colour);
      }
    }
    const distance = new Int32Array(board.length).fill(-1);
    const nearest: Set<string>[] = Array.from({ length: board.length }, () => new Set<string>());
    const queue: number[] = [];
    for (let at = 0; at < board.length; at++) {
      if (settled[at] === 0) continue;
      const living = coloursOf(settled[at]).filter((c) => !(offColours.get(at) || new Set()).has(c));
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
    for (const g of off) {
      const group = groups[g];
      // A twin of it may still stand, on its other colour: the stones that are off are judged without it.
      const gone = group.points.filter((at) => settled[at] === 0);
      if (!gone.length) continue;
      if (gone.some((at) => ground.regions[ground.regionAt[at]].points.length > 2 * size)) continue;
      if (gone.some((at) => nearest[at].size === 0 || nearest[at].has(group.colour))) continue;
      const by = new Set<string>();
      for (const at of gone) for (const c of nearest[at]) by.add(c);
      verdicts.set(g, by);
    }
    return verdicts;
  };

  // An eye beats no eye: the weak groups without one are judged first, beside the one-eyed.
  // Only one short of liberties, though: with room to breathe it may yet make an eye of its own.
  const liberties = (g: number) => {
    const free = new Set<number>();
    for (const at of groups[g].points) for (const next of around(size, at)) if (board[next] === 0) free.add(next);
    return free.size;
  };
  const eyeless = new Set(
    Array.from(weak).filter((g) => eyesOf(board, size, reading, groups[g].points).eyes.size === 0 && liberties(g) <= 2)
  );
  const first = eyeless.size && eyeless.size < weak.size ? judge(eyeless) : new Map<number, Set<string>>();
  const verdicts = judge(weak);
  for (const [g, by] of first) {
    if (verdicts.has(g)) continue;
    // It died beside a one-eyed group: that group's colour took it only if the group itself stands.
    const standing = new Set<string>();
    groups.forEach((group, o) => {
      if (!weak.has(o) || !verdicts.has(o)) standing.add(group.colour);
    });
    const kept = new Set(Array.from(by).filter((c) => standing.has(c)));
    verdicts.set(g, kept.size ? kept : by);
  }

  const diedTo = new Map<number, Set<string>[]>(); // point -> the nearest colours, once per colour of its that died
  for (const [g, by] of verdicts) {
    for (const at of groups[g].points) {
      if (!diedTo.has(at)) diedTo.set(at, []);
      diedTo.get(at)!.push(by);
    }
  }
  const dead = new Map<number, Set<string>>();
  for (let at = 0; at < board.length; at++) {
    const sets = diedTo.get(at);
    if (!sets || sets.length !== coloursOf(board[at]).length) continue;
    const by = new Set<string>();
    for (const set of sets) for (const c of set) by.add(c);
    dead.set(at, by);
  }

  // 5. With the dead off, the stragglers of the living groups.
  const clean = Array.from(board);
  for (const at of dead.keys()) clean[at] = 0;
  for (const [at, by] of stragglers(clean, size, board)) dead.set(at, by);

  return Array.from(dead.keys())
    .sort((x, y) => x - y)
    .map((at) => ({ at, by: COLOURS.filter((c) => dead.get(at)!.has(c)) }));
}

/** The points of every dead stone, in board order. `board` is left as it is. */
export function deadStones(board: ArrayLike<number>, size: number): number[] {
  return deadStonesBy(board, size).map((d) => d.at);
}

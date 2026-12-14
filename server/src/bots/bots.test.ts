import { mock, test } from "node:test";
import assert from "node:assert/strict";
import * as endgame from "../rules/endgame";
import * as scoring from "./scoring";
import {
  applyCaptures,
  boardIndex,
  isSuicide,
  stoneCode,
  twinCode,
  StoneView,
} from "../rules/goRules";
import { isSettled, regionAt, sidesOf, territoryScore } from "../rules/endgame";
import { chooseAction, chooseBuy } from "./index";
import { playMatch } from "./selfplay";
import { Rng } from "./rng";
import { BotView, estimateArea, isPointless, rankMoves, scoreMove } from "./scoring";
import {
  DRIFTER_ID,
  heron,
  magpie,
  moth,
  oldToad,
  randomStyle,
  RECRUIT_IDS,
  recruitStyle,
  reed,
  Style,
  styleFor,
  tanuki,
  temperamentFor,
  temperamentId,
} from "./styles";

// The players are pure functions over a plain board, so everything below runs
// without a room, a socket or a clock. Seat 1 is black+gray throughout.

function view(size: number, color: number, over: Partial<BotView> = {}): BotView {
  return {
    board: new Array(size * size).fill(0),
    size,
    color,
    lastMove: null,
    fireflies: 0,
    rounds: 0,
    seats: 4,
    passes: 0,
    prisoners: { base: 0, pattern: 0 },
    powerups: [],
    bought: [],
    shopAfter: 5,
    market: [],
    handLimit: 5,
    isWarded: () => false,
    lilyOwnerAt: () => 0,
    isBurning: () => false,
    ...over,
  };
}

/** Plays a stone the way GoRoom does, and fails the test if the rules refuse it. */
function play(board: number[], size: number, x: number, y: number, axis: StoneView, color: number): number {
  const idx = boardIndex(size, x, y);
  assert.equal(board[idx], 0, `bot played on an occupied point (${x}, ${y})`);
  const code = stoneCode(color, axis);
  board[idx] = code;
  const captured = applyCaptures(board, size, x, y, code);
  assert.ok(
    captured.length > 0 || !isSuicide(board, size, x, y),
    `bot played a suicide at (${x}, ${y})`
  );
  return captured.length;
}

test("a seed names a sequence exactly", () => {
  const a = new Rng(12345);
  const b = new Rng(12345);
  const c = new Rng(12346);
  const first = [a.next(), a.next(), a.next()];
  assert.deepEqual(first, [b.next(), b.next(), b.next()]);
  assert.notDeepEqual(first, [c.next(), c.next(), c.next()]);
});

test("every ranked move is one the rules would accept", () => {
  const size = 7;
  const v = view(size, 1);
  // A scattering of all four seats on both fronts.
  const seeded: [number, number, number, StoneView][] = [
    [3, 3, 2, "base"],
    [3, 4, 4, "base"],
    [4, 3, 3, "pattern"],
    [2, 3, 1, "base"],
    [5, 5, 2, "pattern"],
    [1, 1, 4, "pattern"],
  ];
  for (const [x, y, color, axis] of seeded) v.board[boardIndex(size, x, y)] = stoneCode(color, axis);

  const ranked = rankMoves(v, tanuki());
  assert.ok(ranked.length > 0);
  for (const c of ranked) {
    const trial = v.board.slice();
    const idx = boardIndex(size, c.x, c.y);
    assert.equal(trial[idx], 0, "ranked an occupied point");
    const code = stoneCode(v.color, c.axis);
    trial[idx] = code;
    const captured = applyCaptures(trial, size, c.x, c.y, code);
    assert.ok(captured.length > 0 || !isSuicide(trial, size, c.x, c.y), "ranked a suicide");
  }
});

test("takes the capture in front of it", () => {
  const size = 5;
  const v = view(size, 1); // black+gray
  v.board[boardIndex(size, 2, 2)] = stoneCode(2, "base"); // a white stone, base front
  for (const [x, y] of [[1, 2], [3, 2], [2, 1]]) {
    v.board[boardIndex(size, x, y)] = stoneCode(1, "base"); // ours, down to its last liberty
  }

  const best = rankMoves(v, tanuki())[0];
  // Either front takes it -- any stone fills the white stone's last liberty --
  // and the pattern stone claims ground on a front nobody has played yet.
  assert.deepEqual({ x: best.x, y: best.y }, { x: 2, y: 3 });
  assert.equal(play(v.board.slice(), size, best.x, best.y, best.axis, 1), 1);
});

test("never fills its own eye", () => {
  const size = 5;
  const v = view(size, 1);
  for (const [x, y] of [[1, 2], [3, 2], [2, 1], [2, 3]]) {
    v.board[boardIndex(size, x, y)] = stoneCode(1, "base");
  }
  const centre = rankMoves(v, heron()).filter((c) => c.x === 2 && c.y === 2);
  assert.equal(centre.length, 0);
});

test("a self-atari is worth less than a quiet point", () => {
  const size = 5;
  const v = view(size, 1);
  v.board[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  for (const [x, y] of [[0, 1], [1, 1], [2, 1]]) {
    v.board[boardIndex(size, x, y)] = stoneCode(2, "base");
  }

  const selfAtari = scoreMove(v, 1, 0, "base", heron()); // leaves the pair on one liberty
  const quiet = scoreMove(v, 3, 3, "base", heron());
  assert.ok(selfAtari !== null && quiet !== null);
  assert.ok(selfAtari < quiet, `${selfAtari} should be below ${quiet}`);
});

test("a burning point is not on the board as far as a bot is concerned", () => {
  const size = 5;
  const burning = boardIndex(size, 2, 2);
  const v = view(size, 1, { isBurning: (idx) => idx === burning });
  assert.equal(scoreMove(v, 2, 2, "base", heron()), null);
  assert.equal(rankMoves(v, heron()).filter((c) => c.x === 2 && c.y === 2).length, 0);
});

test("someone else's lily pad is not on the board either", () => {
  const size = 5;
  const reserved = boardIndex(size, 2, 2);
  const mine = view(size, 1, { lilyOwnerAt: (idx) => (idx === reserved ? 3 : 0) });
  const theirs = view(size, 3, { lilyOwnerAt: (idx) => (idx === reserved ? 3 : 0) });
  assert.equal(scoreMove(mine, 2, 2, "base", heron()), null);
  assert.ok(scoreMove(theirs, 2, 2, "base", heron()) !== null); // the owner may still play it
});

// A whole match, driven by bots/selfplay.ts -- the same engine tools/tune runs
// on, so what the tuner measures is what the tests check. playMatch throws on an
// occupied point or a suicide, which makes it the cheapest fuzzer goRules will
// ever get.
// The four temperaments' weights alone: these matches measure the weights. What reading adds on top
// has its own tests (reading.test.ts) and a match costs a hundred times as much with it.
const TABLE = [heron, tanuki, oldToad, moth].map((make) => make());

test("four bots play a 13x13 out to four passes", () => {
  const match = playMatch(20260920, TABLE);
  assert.ok(match.finished, "the game ended on passes, not on the turn cap");
  assert.ok(match.stones > 100, `only ${match.stones} stones went down`);
  assert.ok(match.board.some((c) => c !== 0));
});

test("a finished board leaves territory standing, not just prisoners", () => {
  // The point of the territory count: if bots fill the board in to the last
  // point there is nothing left to score, and the game is only a capture race.
  const match = playMatch(20260920, TABLE);
  const empty = match.board.filter((c) => c === 0).length;
  assert.ok(empty > 20, `only ${empty} points left empty`);
  assert.ok(
    match.results.some((r) => r.baseTerritory > 0 && r.patternTerritory > 0),
    "somebody should hold ground on both fronts"
  );
});

test("the same seed replays the same match", () => {
  assert.deepEqual(playMatch(7, TABLE).board, playMatch(7, TABLE).board);
  assert.notDeepEqual(playMatch(7, TABLE).board, playMatch(8, TABLE).board);
});

/**
 * A frozen Style, on purpose. Pinning a match played by the shipped recruits
 * would mean re-pinning it every time tools/tune moves a weight, and a pin that
 * is routinely rewritten catches nothing. These numbers belong to this test and
 * nothing else reads them, so the hash below moves only when the engine does --
 * the scorer, the pass judgement, the rules or the count.
 */
const PINNED: Style = {
  name: "pinned",
  capture: 1400,
  save: 1000,
  atari: 500,
  connect: 250,
  cut: 300,
  contact: 120,
  locality: 500,
  extension: 350,
  line: 200,
  area: 0,
  ground: 0,
  thin: 0,
  selfAtari: 1600,
  hemmed: 100,
  axisBias: 0,
  prefers: "base",
  itemBias: -1_000_000,
  shopping: [],
  variation: 3,
  judgement: true,
};

function digest(board: number[]): string {
  let h = 0x811c9dc5;
  for (const c of board) {
    h ^= c + 1;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

test("a match by a frozen style still comes out move for move the same", () => {
  // Update this only with a note saying which change to the engine moved it,
  // and why that change was wanted.
  //
  // 2026-09-25, d8fcccc2 -> 773a7fb0: bots kept trading the same few points --
  // a take left its stone in atari, the next seat took it back, round and round.
  // Kos are now held for a round (rules/ko.ts, and selfplay.ts uses the room's
  // occupied-points superko instead of colour-exact keys), a take that leaves
  // its stone in atari pays the self-atari penalty unless it is a ko the bot can
  // fill, and a point that saves a group in atari is no longer mistaken for an eye.
  //
  // 2026-10-05, 773a7fb0 -> 5ecc2340: prisoners count only up to the territory of
  // their front. A capture now pays only for the stones that fit under that cap
  // (the bot's estimated ground there, less what it took already), and the pass
  // judgement counts prisoners the same way, so this frozen style plays a longer game.
  //
  // 2026-10-25, 5ecc2340 -> 47eebda9: cross-front kills score nothing (ideas.md
  // §11.6, asked for by the user on 2026-10-24). A kill by a stone of the other
  // front books no prisoner, so the bot pays it no capture weight, and selfplay
  // stops counting it as one. The match is shorter: 269 turns, 257 stones.
  //
  // 2026-11-28, 47eebda9 -> ed0722e2: four colours on one board (asked for by the
  // user on 2026-11-11, tasks/2026-11-11_four_colours). Territory is counted once,
  // for the one colour around a region; a capture is a prisoner unless the bot
  // holds the stone's colour; the area estimate walks four colours at once. The
  // match is longer: 301 turns, 293 stones.
  //
  // 2026-11-29, ed0722e2 -> 8d95afdc: opening room. A colour's first six stones
  // are paid for the distance to the nearest stone of any other colour, so the
  // four colours start apart (tasks/2026-11-11_four_colours, the 9x9 bot work).
  // The match is longer again: 357 turns, 353 stones.
  //
  // 2026-12-13, 8d95afdc -> f13e1d33: a group's liberties are counted as points
  // (rules/goRules.ts findGroup), no longer once for every stone of the group
  // that touches one. The bots read atari and two liberties off that count, so a
  // big group on its last liberty read as safe and a bot filled its own
  // second-to-last one (a replay, 19x19, turn 414: 27 stones lost). The match is
  // longer, 405 turns and 400 stones, where it was 357 and 353.
  const match = playMatch(20260922, [PINNED, PINNED, PINNED, PINNED]);
  assert.equal(digest(match.board), "f13e1d33");
  assert.deepEqual([match.turns, match.stones, match.finished], [405, 400, true]);
});

test("the drifter still only offers legal points", () => {
  const size = 9;
  const v = view(size, 2);
  v.board[boardIndex(size, 4, 4)] = stoneCode(1, "base");
  const ranked = rankMoves(v, randomStyle());
  assert.equal(new Set(ranked.map((c) => c.score)).size, 1); // every point equal: a flat draw
  assert.ok(ranked.length > 0);
});

// ---- the last pass ---------------------------------------------------------------
//
// Whatever is still legal, a bot that comes to a table where everyone else has
// passed in a row passes too: one more pass ends the game, and playing on would
// leave a seat alone in a game nobody else is still in.

/** The capture fixture from above: seat 1 to play at (2, 3) and lift a white stone. */
function captureOffered(over: Partial<BotView> = {}): BotView {
  const size = 5;
  const v = view(size, 1, over);
  v.board[boardIndex(size, 2, 2)] = stoneCode(2, "base");
  for (const [x, y] of [[1, 2], [3, 2], [2, 1]]) {
    v.board[boardIndex(size, x, y)] = stoneCode(1, "base");
  }
  return v;
}

test("every bot passes once the rest of the table has passed in a row", () => {
  for (const make of [reed, tanuki, magpie, heron, moth, oldToad, randomStyle]) {
    const v = captureOffered({ passes: 3 });
    const action = chooseAction(v, make(), new Rng(4242));
    assert.equal(action.kind, "pass", `${make().name} played on after three passes`);
  }
});

test("a capture waiting in front of it does not buy a bot one more turn", () => {
  // The same board with nobody passing: the capture is the bot's best move.
  // (Whether this seed draws it from the best few is the draw's business: the
  // pass below must hold however the draw falls.)
  const best = rankMoves(captureOffered(), tanuki())[0];
  assert.deepEqual({ x: best.x, y: best.y }, { x: 2, y: 3 });
  const ending = chooseAction(captureOffered({ passes: 3 }), tanuki(), new Rng(4242));
  assert.equal(ending.kind, "pass");
});

test("a run of passes short of the table plays on as before", () => {
  for (const passes of [0, 1, 2]) {
    const action = chooseAction(captureOffered({ passes }), tanuki(), new Rng(4242));
    assert.equal(action.kind, "move", `passed on ${passes} of 4 passes`);
  }
});

test("the count is against the seats at the table, not against four", () => {
  // A table that lost a seat ends on its own number of passes.
  assert.equal(chooseAction(captureOffered({ seats: 3, passes: 2 }), tanuki(), new Rng(1)).kind, "pass");
  assert.equal(chooseAction(captureOffered({ seats: 5, passes: 3 }), tanuki(), new Rng(1)).kind, "move");
});

// ---- the bots a player can seat from the welcome screen ---------------------------

const MARKET = [
  { id: "driftwood", price: 30 },
  { id: "lily_pad", price: 40 },
  { id: "lantern_ward", price: 60 },
  { id: "turn_lantern", price: 80 },
];

/** Our two black stones in the corner, both on their last liberty at (1, 1). */
function corneredPair(over: Partial<BotView> = {}): BotView {
  const size = 5;
  const v = view(size, 1, over);
  for (const [x, y, color] of [[0, 0, 1], [1, 0, 1], [2, 0, 2], [0, 1, 2]]) {
    v.board[boardIndex(size, x, y)] = stoneCode(color, "base");
  }
  return v;
}

test("recruit ids resolve to a style, and anything else to nothing", () => {
  assert.deepEqual(RECRUIT_IDS, ["pure", "careful", "pattern", "balanced", "items", "shark"]);
  for (const id of RECRUIT_IDS) assert.ok(recruitStyle(id) !== null, id);
  for (const id of ["", "PURE", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(recruitStyle(id), null, id);
  }
});

test("every bot a room seats has an id that brings the same style back (room snapshots)", () => {
  for (const id of RECRUIT_IDS) assert.deepEqual(styleFor(id), recruitStyle(id), id);
  assert.deepEqual(styleFor(DRIFTER_ID), randomStyle());
  assert.equal(recruitStyle(DRIFTER_ID), null, "no client can ask for a drifter");
  for (let seat = 0; seat < 8; seat++) assert.deepEqual(styleFor(temperamentId(seat)), temperamentFor(seat), `seat ${seat}`);
  assert.equal(styleFor("Atsumi"), null);
});

test("the recruits run from no items to every item in how readily they spend a turn on one, and every one but Honte may shop the whole list", () => {
  // The order the menus list them in: each one readier to spend a turn on an item than the last.
  const styles = RECRUIT_IDS.map((id) => recruitStyle(id)!);
  for (let i = 1; i < styles.length; i++) assert.ok(styles[i - 1].itemBias < styles[i].itemBias, styles[i].name);
  const pure = styles[0], shark = styles[styles.length - 1];
  assert.equal(pure.shopping.length, 0);
  for (const s of styles.slice(1)) assert.equal(s.shopping.length, shark.shopping.length, s.name);
  assert.equal(new Set(styles.map((s) => s.name)).size, styles.length);
});

test("the pure Go bot never buys, and never uses an item even when handed one", () => {
  const rich = { rounds: 9, fireflies: 500, market: MARKET };
  assert.equal(chooseBuy(view(5, 1, rich), reed()), null);

  const v = corneredPair({ powerups: ["lantern_ward"] });
  const action = chooseAction(v, reed(), new Rng(1));
  assert.equal(action.kind, "move");
});

test("the market bot shops as soon as the market opens, and spends a turn on an item", () => {
  const rich = { rounds: 5, fireflies: 500, market: MARKET };
  assert.equal(chooseBuy(view(5, 1, rich), magpie()), "lantern_ward");
  assert.equal(chooseBuy(view(5, 1, { ...rich, rounds: 4 }), magpie()), null); // not open yet

  const v = corneredPair({ powerups: ["lantern_ward"] });
  const action = chooseAction(v, magpie(), new Rng(1));
  assert.equal(action.kind, "powerup");
  if (action.kind === "powerup") assert.equal(action.id, "lantern_ward");
});

test("the balanced bot would rather take the board than a ward it barely needs", () => {
  // The same cornered pair, but a stone that captures is on the board: Seme's
  // itemBias is small enough that the capture wins.
  const size = 5;
  const v = view(size, 1, { powerups: ["lantern_ward"] });
  v.board[boardIndex(size, 2, 2)] = stoneCode(2, "base");
  for (const [x, y] of [[1, 2], [3, 2], [2, 1]]) v.board[boardIndex(size, x, y)] = stoneCode(1, "base");
  const action = chooseAction(v, tanuki(), new Rng(1));
  assert.equal(action.kind, "move");
});

test("a bot with judgement passes when every point left is a loss", () => {
  const size = 3;
  const v = view(size, 1);
  // Driftwood everywhere but two adjacent corner points: a stone on either
  // would sit on its last liberty and take nothing for it.
  v.board = [0, 0, 9, 9, 9, 9, 9, 9, 9];
  assert.ok(rankMoves(v, heron()).length > 0, "there are legal points to be declined");
  assert.deepEqual(chooseAction(v, heron(), new Rng(7)), { kind: "pass" });
  // The fallback style has no judgement and plays any legal point.
  assert.equal(chooseAction(v, randomStyle(), new Rng(7)).kind, "move");
});

test("a move that only refills its own area is pointless, one that grows it is not", () => {
  const size = 5;
  const v = view(size, 1);
  // A black wall across row 2 with two liberties to spare: the empty points
  // above it are black area on the base front already.
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 2)] = stoneCode(1, "base");
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 3)] = stoneCode(1, "pattern");
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 4)] = 9;
  const fill = rankMoves(v, heron()).find((c) => c.x === 2 && c.y === 1 && c.axis === "base");
  assert.ok(fill, "the fill is a legal point");
  assert.equal(isPointless(v, fill), true);
  const open = view(size, 1);
  const first = rankMoves(open, heron())[0];
  assert.equal(isPointless(open, first), false);
});

test("a lone stone does not own the board, whatever the count says", () => {
  // By the letter of the territory rule one black stone on an empty 7x7 walls
  // in all 48 remaining points, so black "leads" the base front and every
  // further black stone reads as giving a point back. Believed, that argument
  // makes all four seats pass on move two -- so isSettled sizes the region and
  // refuses to call the open board anybody's territory.
  const size = 7;
  const v = view(size, 1);
  v.board[boardIndex(size, 3, 3)] = stoneCode(1, "base");
  assert.equal(territoryScore(v.board, size).black, 48, "the count really does say this");

  const more = rankMoves(v, heron()).find((c) => c.x === 0 && c.y === 0 && c.axis === "base");
  assert.ok(more, "the extra stone is a legal point");
  assert.equal(isPointless(v, more), false, "there is still a whole board to play on");
  const other = rankMoves(v, heron()).find((c) => c.axis === "pattern");
  assert.ok(other);
  assert.equal(isPointless(v, other), false, "the lagging front is worth building");
});

test("a small region walled in by one side is territory, and filling it is pointless", () => {
  // The same shape, shrunk until it is real territory rather than open board:
  // a black wall across a 5x5 with driftwood behind it, leaving ten points that
  // only black borders. Ten is inside the 2 x size the endgame allows, so the
  // bot leaves them alone instead of spending its own ground.
  const size = 5;
  const v = view(size, 1);
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 2)] = stoneCode(1, "base");
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 3)] = stoneCode(1, "pattern");
  for (let x = 0; x < size; x++) v.board[boardIndex(size, x, 4)] = 9;

  const { region, owner } = regionAt(v.board, size, boardIndex(size, 2, 1));
  assert.deepEqual([region, owner], [10, "black"]);
  assert.equal(isSettled(size, region, owner), true);

  const fill = rankMoves(v, heron()).find((c) => c.x === 2 && c.y === 1 && c.axis === "base");
  assert.ok(fill, "the fill is a legal point");
  assert.equal(isPointless(v, fill), true);
});

test("a stone of the bot's other colour that spoils its own ground is pointless", () => {
  // Player 1 holds four points in black (top left) and three in gray (the right
  // edge). A gray stone at (0,0) leaves black's four between two colours: no one's.
  const size = 5;
  const v = view(size, 1);
  v.board = [0, 0, 1, 5, 0, 0, 0, 1, 5, 0, 1, 1, 1, 5, 0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0];
  const score = (board: number[]) => {
    const area = territoryScore(board, size);
    const sides = sidesOf(1);
    return Math.min(area[sides.base], area[sides.pattern]);
  };
  const after = v.board.slice();
  after[boardIndex(size, 0, 0)] = stoneCode(1, "pattern");
  assert.deepEqual([score(v.board), score(after)], [3, 0], "the move really does cost the lower total");
  const drop = rankMoves(v, heron()).find((c) => c.x === 0 && c.y === 0 && c.axis === "pattern");
  assert.ok(drop, "the stone is a legal point the bot would otherwise rank");
  assert.equal(isPointless(v, drop), true);
});

test("a bot with judgement still plays on an open board", () => {
  for (const style of [heron(), tanuki(), oldToad(), moth()]) {
    const action = chooseAction(view(7, 1), style, new Rng(3));
    assert.equal(action.kind, "move", style.name);
  }
});

test("a move that would repeat a board position is not offered", () => {
  const size = 5;
  const v = view(size, 1, { repeats: () => true });
  assert.equal(rankMoves(v, heron()).length, 0);
  const only = 12; // ko applies only to the point that recreates the board
  const w = view(size, 1, { repeats: (b) => b[only] !== 0 });
  const ranked = rankMoves(w, heron());
  assert.ok(ranked.length > 0);
  assert.ok(ranked.every((c) => boardIndex(size, c.x, c.y) !== only));
});

// A ko on 5x5: black (1) takes white's (1,1) by playing (2,1). In KO_WALLED the
// points around (1,1) are player 2's gray stones instead -- rivals of black, so
// filling there would leave black's two stones on one liberty -- and white takes
// the stone straight back. The black stone in the far corner gives black ground
// to expect, so the prisoner counts under the cap on both boards.
const KO_OPEN = [".12..", "12.2.", ".12..", ".....", "....."];
const KO_WALLED = [".62..", "62.2.", ".62..", ".....", "....1"];

function board(rows: string[]): number[] {
  return rows.join("").split("").map((c) => (c === "." ? 0 : Number(c)));
}

// Every weight but the two a take is judged on set to zero, so the score says only that.
const TAKES_ONLY: Style = {
  ...reed(),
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
  hemmed: 0,
  axisBias: 0,
};

test("a take the next seat simply takes back is paid for like a self-atari", () => {
  const s = TAKES_ONLY;
  assert.equal(scoreMove(view(5, 1, { board: board(KO_OPEN) }), 2, 1, "base", s), s.capture);
  assert.equal(scoreMove(view(5, 1, { board: board(KO_WALLED) }), 2, 1, "base", s), s.capture - s.selfAtari);
});

test("a bot fills the ko it took instead of calling the point its own eye", () => {
  const b = board(KO_OPEN);
  play(b, 5, 2, 1, "base", 1);
  const ranked = rankMoves(view(5, 1, { board: b }), reed());
  assert.ok(ranked.some((c) => c.x === 1 && c.y === 1 && c.axis === "base"));
});

test("a ko the rules hold for the round is not offered", () => {
  const b = board(KO_OPEN);
  play(b, 5, 2, 1, "base", 1);
  const retake = boardIndex(5, 1, 1);
  const free = rankMoves(view(5, 2, { board: b }), reed());
  assert.ok(free.some((c) => boardIndex(5, c.x, c.y) === retake));
  const held = rankMoves(view(5, 2, { board: b, retakesKo: (idx) => idx === retake }), reed());
  assert.ok(held.every((c) => boardIndex(5, c.x, c.y) !== retake));
});

// A twin fights on both fronts. Here seat 1's twin at (1,0) sits between two of
// seat 3's base stones: on the pattern front those are walls, so its pattern
// group is down to one liberty, (1,1); on the base front they share its black
// and it breathes freely. Only `save` is weighted, so the score is what the
// rescue pays.
const SAVES_ONLY: Style = { ...randomStyle(), save: 1000 };

function twinBetweenWalls(): number[] {
  const b = board(["3.3..", ".....", ".....", ".....", "....."]);
  b[boardIndex(5, 1, 0)] = twinCode(1);
  return b;
}

test("a stone that joins a twin on the front where it is in atari pays for the save", () => {
  const v = view(5, 1, { board: twinBetweenWalls() });
  assert.equal(scoreMove(v, 1, 1, "pattern", SAVES_ONLY), SAVES_ONLY.save);
});

test("a stone on the other front saves nothing: it isn't the twin's group there", () => {
  // Now seat 2's grey stones flank the twin. On the pattern front they are its
  // own side's grey, so the three breathe through (0,1), (1,1), (2,1) and (3,0);
  // on the base front they are walls, and the twin's base group is in atari.
  // A pattern stone at (1,1) doesn't join that group: it saves nothing.
  const b = board(".....".repeat(5).match(/.{5}/g)!);
  b[boardIndex(5, 0, 0)] = stoneCode(2, "pattern");
  b[boardIndex(5, 1, 0)] = twinCode(1);
  b[boardIndex(5, 2, 0)] = stoneCode(2, "pattern");
  assert.equal(scoreMove(view(5, 1, { board: b }), 1, 1, "pattern", SAVES_ONLY), 0);
  assert.equal(scoreMove(view(5, 1, { board: b }), 1, 1, "base", SAVES_ONLY), SAVES_ONLY.save);
});

// ---- area over combat --------------------------------------------------------
//
// Prisoners count only up to the territory of their front (rules/endgame.ts), so
// a bot judges a capture by the room left under that cap, and pays for the open
// ground a move claims.

const withArea = (style: Style, area: number): Style => ({ ...style, area });
const CAPTURE_ONLY = withArea(TAKES_ONLY, 0);

test("a capture past the prisoner cap is worth less than the same capture under it", () => {
  const under = scoreMove(captureOffered(), 2, 3, "base", CAPTURE_ONLY)!;
  const over = scoreMove(captureOffered({ prisoners: { base: 200, pattern: 0 } }), 2, 3, "base", CAPTURE_ONLY)!;
  assert.equal(under, CAPTURE_ONLY.capture);
  assert.ok(over < under, `over the cap ${over}, under it ${under}`);
});

test("a capture past the prisoner cap pays no capture weight at all", () => {
  const over = scoreMove(captureOffered({ prisoners: { base: 200, pattern: 0 } }), 2, 3, "base", CAPTURE_ONLY);
  assert.equal(over, 0);
});

test("a capture pays the capture weight whichever of the bot's colours makes it: the stone is a prisoner on that colour's total", () => {
  // A gray stone of ours fills the white stone's last liberty. Gray and white are rivals like any two colours,
  // so the stone is a prisoner on the gray total, under the cap of the ground gray can expect there.
  const v = captureOffered();
  const across = scoreMove(v, 2, 3, "pattern", CAPTURE_ONLY);
  assert.equal(across, CAPTURE_ONLY.capture);
  assert.equal(scoreMove(v, 2, 3, "base", CAPTURE_ONLY), CAPTURE_ONLY.capture, "the same kill with a black stone pays");
});

test("the area estimate hands open ground to the nearest side, and a tie to no one", () => {
  const size = 9;
  const b = new Array(size * size).fill(0);
  b[boardIndex(size, 1, 4)] = stoneCode(1, "base"); // black
  b[boardIndex(size, 7, 4)] = stoneCode(2, "base"); // white, the mirror image
  const area = estimateArea(b, size);
  assert.ok(area.black > 0);
  assert.equal(area.black, area.white);
  assert.ok(area.black + area.white < size * size - 2, "the middle column is nobody's");
  // Both stones are walls on the pattern front, and nobody plays there.
  assert.deepEqual([area.gray, area.transparent], [0, 0]);
});

test("a move into open ground is paid the area weight for the ground it claims", () => {
  const size = 9;
  const b = new Array(size * size).fill(0);
  b[boardIndex(size, 2, 2)] = stoneCode(1, "base");
  b[boardIndex(size, 6, 6)] = stoneCode(2, "base");
  const v = view(size, 1, { board: b });
  const plain = scoreMove(v, 2, 6, "base", withArea(reed(), 0))!;
  const paid = scoreMove(v, 2, 6, "base", withArea(reed(), 100))!;
  assert.ok(paid > plain, `with an area weight ${paid}, without ${plain}`);
});

test("the shipped recruits capture far fewer stones than they place", () => {
  // Under the cap a fight scores only as far as the ground behind it, and the
  // recruits are weighted to build rather than brawl. Before the cap, about half
  // of all stones placed in a match were captured again; over 280 self-play
  // matches the retuned recruits lose about a third (tasks/area_cap measured it).
  let placed = 0;
  let taken = 0;
  for (const seed of [11, 12, 13, 14]) {
    const match = playMatch(seed, TABLE);
    placed += match.stones;
    taken += match.results.reduce((n, r) => n + r.basePrisoners + r.patternPrisoners, 0);
  }
  assert.ok(taken < 0.4 * placed, `${taken} of ${placed} stones placed were captured`);
});

// ---- the lower front ---------------------------------------------------------
//
// A player's score is the LOWER of its two fronts (rules/endgame.ts), so a bot
// leans to the front it is behind on: `axisBias` is paid there, judged by the
// estimated ground plus the prisoners that count, and `prefers` only decides
// while the two are level. Every other weight is zero here, so a score is
// either the bias or nothing.

const LEANS_ONLY: Style = { ...randomStyle(), axisBias: 300, prefers: "base" };

test("a bot ahead on its base front leans to its pattern front", () => {
  const size = 9;
  const v = view(size, 1);
  v.board[boardIndex(size, 2, 2)] = stoneCode(1, "base"); // black: ground on the base front only
  assert.equal(scoreMove(v, 6, 6, "pattern", LEANS_ONLY), LEANS_ONLY.axisBias);
  assert.equal(scoreMove(v, 6, 6, "base", LEANS_ONLY), 0);
});

test("while its two fronts are level a bot leans to the front it prefers", () => {
  const v = view(9, 1);
  for (const prefers of ["base", "pattern"] as StoneView[]) {
    const s: Style = { ...LEANS_ONLY, prefers };
    assert.equal(scoreMove(v, 4, 4, prefers, s), s.axisBias);
    assert.equal(scoreMove(v, 4, 4, prefers === "base" ? "pattern" : "base", s), 0);
  }
});

test("the prisoners a bot took lift the front they were taken on", () => {
  // Its black at (2,2) and its own grey at (6,6) mirror each other: level ground.
  const size = 9;
  const b = new Array(size * size).fill(0);
  b[boardIndex(size, 2, 2)] = stoneCode(1, "base");
  b[boardIndex(size, 6, 6)] = stoneCode(1, "pattern");
  const area = estimateArea(b, size);
  assert.equal(area.black, area.gray);
  assert.equal(scoreMove(view(size, 1, { board: b }), 4, 0, "base", LEANS_ONLY), LEANS_ONLY.axisBias);
  const took = view(size, 1, { board: b, prisoners: { base: 4, pattern: 0 } });
  assert.equal(scoreMove(took, 4, 0, "pattern", LEANS_ONLY), LEANS_ONLY.axisBias);
  assert.equal(scoreMove(took, 4, 0, "base", LEANS_ONLY), 0);
});

test("prisoners past the cap do not lift a front", () => {
  // Black in the corner reaches 9 points, the bot's grey in the middle 24.
  // Twenty base prisoners would put the base front ahead, but only 9 count.
  const size = 9;
  const b = new Array(size * size).fill(0);
  b[boardIndex(size, 0, 0)] = stoneCode(1, "base");
  b[boardIndex(size, 4, 4)] = stoneCode(1, "pattern");
  const area = estimateArea(b, size);
  assert.deepEqual([area.black, area.gray], [9, 24]);
  const s: Style = { ...LEANS_ONLY, prefers: "pattern" };
  const v = view(size, 1, { board: b, prisoners: { base: 20, pattern: 0 } });
  assert.equal(scoreMove(v, 8, 8, "base", s), s.axisBias);
  assert.equal(scoreMove(v, 8, 8, "pattern", s), 0);
});

test("Moyo still opens on the pattern front", () => {
  const top = rankMoves(view(13, 4), moth())[0];
  assert.equal(top.axis, "pattern");
});

test("the recruits keep their two fronts close", () => {
  // The lower front is the score, so ground piled onto the higher one is
  // wasted. With a fixed favourite front these four seats ended 14.25 points
  // apart on average over these seeds; leaning to the lower front, 8.06.
  let gap = 0;
  const seeds = [11, 12, 13, 14];
  for (const seed of seeds) {
    for (const r of playMatch(seed, TABLE).results) gap += Math.abs(r.base - r.pattern);
  }
  gap /= 4 * seeds.length;
  assert.ok(gap < 11, `the fronts ended ${gap} points apart on average`);
});

test("a 4-bot match on 19x19 ends on passes, well inside its turn cap", () => {
  // The weights were tuned on 13x13 (ideas.md §11.10): no retune, but every game must end.
  // The area weight off, to keep it to seconds: with it a 19x19 match takes half a minute,
  // and a 25x25 one about three (measured once on 2026-10-25: 798 turns, ended on passes).
  const flat = (style: Style): Style => ({ ...style, area: 0 });
  for (const size of [19]) {
    const match = playMatch(20261025 + size, [flat(heron()), flat(tanuki()), flat(oldToad()), flat(moth())], { size });
    assert.equal(match.finished, true, `${size}x${size} ended`);
    assert.equal(match.board.length, size * size);
    assert.ok(match.stones > size * size * 0.3, `${size}x${size}: ${match.stones} stones, a real game`);
  }
});

// findings.md P3 item 1: judging a candidate counted the territory of the board
// before the move afresh for every candidate, though it is the same board every
// time within one decision.
test("judging a turn counts the ground before the move once per decision, not once per candidate", () => {
  const size = 9;
  const v = view(size, 1);
  // A cross of walls two stones thick, one colour to a quarter: black walls in
  // the top left, white the top right, gray the bottom left and transparent the
  // bottom right. Every empty point is one colour's settled territory, so every
  // candidate is pointless and the bot passes -- after judging them all.
  const quarter = (x: number, y: number) => (y <= 3 ? (x <= 3 ? stoneCode(1, "base") : stoneCode(2, "base")) : x <= 3 ? stoneCode(1, "pattern") : stoneCode(3, "pattern"));
  for (let i = 0; i < size; i++) {
    for (const [x, y] of [[3, i], [4, i], [i, 3], [i, 4]]) v.board[boardIndex(size, x, y)] = quarter(x, y);
  }
  const judging: Style = {
    ...heron(),
    name: "judging",
    capture: 0, save: 0, atari: 0, connect: 0, contact: 1, cut: 0, locality: 0, extension: 0, line: 0,
    area: 0, ground: 0, thin: 0, selfAtari: 0, hemmed: 0, axisBias: 0, itemBias: 0,
    variation: 1,
    judgement: true,
  };
  const judged = mock.method(scoring, "isPointless");
  const counted = mock.method(endgame, "territoryScore");
  try {
    const action = chooseAction(v, judging, new Rng(1));
    assert.equal(action.kind, "pass", "every point is settled: the bot passes");
    // Only a candidate with a score reaches the count; the rest are pointless on sight.
    const reached = judged.mock.calls.filter((c) => (c.arguments[1] as { score: number }).score > 0).length;
    assert.ok(reached >= 4, `many candidates were judged by the count (${reached})`);
    assert.ok(
      counted.mock.callCount() <= reached + 2,
      `the ground before the move is counted once, not per candidate: ${counted.mock.callCount()} counts for ${reached} candidates`
    );
  } finally {
    judged.mock.restore();
    counted.mock.restore();
  }
});

test("scoring modes: a capture past the cap still pays under Japanese, and pays no prisoner under Chinese", () => {
  const size = 5;
  const make = (scoring: string) => {
    const v = view(size, 1, { prisoners: { base: 99, pattern: 0 }, scoring } as any);
    v.board[boardIndex(size, 2, 2)] = stoneCode(2, "base");
    for (const [x, y] of [[1, 2], [3, 2], [2, 1]]) v.board[boardIndex(size, x, y)] = stoneCode(1, "base");
    return v;
  };
  const pay = (scoring: string) => scoreMove(make(scoring), 2, 3, "base", tanuki())!;
  assert.ok(pay("japanese") > pay("gocalypse"), `${pay("japanese")} against ${pay("gocalypse")}`);
  assert.ok(pay("chinese") <= pay("gocalypse"));
});

test("scoring modes: above 9x9 a capture past the cap pays no more under Japanese than under GoCalypse", () => {
  const size = 13;
  const make = (scoring: string) => {
    const v = view(size, 1, { prisoners: { base: 999, pattern: 0 }, scoring } as any);
    v.board[boardIndex(size, 2, 2)] = stoneCode(2, "base");
    for (const [x, y] of [[1, 2], [3, 2], [2, 1]]) v.board[boardIndex(size, x, y)] = stoneCode(1, "base");
    return v;
  };
  const pay = (scoring: string) => scoreMove(make(scoring), 2, 3, "base", tanuki())!;
  assert.equal(pay("japanese"), pay("gocalypse"));
});

// ---- liberties are points, and a group's own liberties are not spent for nothing -------------

// A black base group of 22 stones across the whole 5x5 board, with driftwood at (1,0) so that
// the hole at (1,1) is not an eye (a neighbour that is not black keeps it a point worth
// weighing). HOLES_ONE has that hole alone, HOLES_TWO adds (3,3), which touches four of its stones.
const HOLES_ONE = ["19111", "1.111", "11111", "11111", "11111"];
const HOLES_TWO = ["19111", "1.111", "11111", "11.11", "11111"];

test("a stone on a big group's second-to-last liberty is charged as the self-atari it is, however many stones the last one touches", () => {
  const s = TAKES_ONLY;
  const none = scoreMove(view(5, 1, { board: board(HOLES_TWO) }), 1, 1, "base", { ...s, selfAtari: 0 });
  assert.equal(none, 0, "the position itself is neutral under a style that charges nothing");
  assert.equal(scoreMove(view(5, 1, { board: board(HOLES_TWO) }), 1, 1, "base", s), -s.selfAtari * 6);
});

test("a stone that leaves a big group on two liberties pays the thin charge, however many stones each of them touches", () => {
  const s: Style = { ...TAKES_ONLY, thin: 700 };
  const three = ["19111", "1.111", "11111", "1.1.1", "11111"]; // three holes: filling (1,1) leaves (1,3) and (3,3)
  assert.equal(scoreMove(view(5, 1, { board: board(three) }), 1, 1, "base", s), -s.thin * 6);
  assert.equal(scoreMove(view(5, 1, { board: board(HOLES_ONE) }), 1, 1, "base", s), null, "its only liberty is not a move: it is suicide");
});

test("a stone that saves a group whose single liberty touches two of its stones still pays the save", () => {
  const s: Style = { ...TAKES_ONLY, save: 500 };
  // Black's three stones in the corner breathe through (1,1) alone, and (1,1) touches two of them.
  const corner = ["112..", "1....", "2....", ".....", "....."];
  assert.equal(scoreMove(view(5, 1, { board: board(corner) }), 1, 1, "base", s), s.save * 3);
});

// Step 479 of a game on the live table (a replay, 19x19, turn 414): Ko, who holds black and
// transparent, played M13 with its transparent stone. Point (12,11) was one of the last two
// liberties of a transparent group of 26 stones (ten of Ko's, sixteen of Honte's). The move
// left 27 stones on one liberty, nothing taken, and two turns later all of them were captured.
// The board is the position before that move; "." is empty and a digit is a stone code.
const M13_REPLAY = [
  "8.78311.3.12242.2..",
  ".8878833.314.242...",
  "738183.31124.42.4..",
  "313.3.1.312424.222.",
  ".3.3.18111124.2.4.4",
  "3.3318873842...2424",
  "633.3783182.2.2.42.",
  "663118887784222222.",
  "5.56117858872.2....",
  "56553655557.82.42..",
  ".55.56.588782224.42",
  "5.756.546667.4.224.",
  ".886444465672444.24",
  "67764.2.65314.4.2.4",
  "686.624.63112412222",
  "686555.665311233211",
  "6666.6656113221313.",
  "...5665.53.1121.1.3",
  "6.56.6..61.1.1.333.",
];

test("Ko does not fill the second-to-last liberty of a 26-stone group at M13 of the replay", () => {
  const v = view(19, 3, { board: board(M13_REPLAY) });
  const ko = magpie();
  assert.ok((scoreMove(v, 12, 11, "pattern", ko) ?? 0) < 0, "the move is a loss");
  const move = rankMoves(v, ko).find((c) => c.x === 12 && c.y === 11 && c.axis === "pattern");
  assert.ok(move, "the point is still a legal one");
  assert.equal(isPointless(v, move!), true);
});

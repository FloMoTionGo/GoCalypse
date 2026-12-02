import { test } from "node:test";
import assert from "node:assert/strict";
import { SCORING_MODES } from "../rules/endgame";
import { boardIndex, stoneCode } from "../rules/goRules";
import { chooseAction, isPointless, rankMoves, reed, Rng } from "./index";
import { playMatch } from "./selfplay";
import { BotView, Candidate } from "./scoring";

// A bot that reads ahead (tasks/2026-11-28_better_bots): its Style proposes its
// best few moves and random playouts choose among them.

// Read loosely: these were written before what they call (bots/reading.ts,
// startAction and yomi in bots/index.ts, Style.reading).
const bots = () => require("./index") as any;
const startReading = (v: BotView, pool: Candidate[], reading: any, seed: number) => bots().startReading(v, pool, reading, seed);
const startAction = (v: BotView, style: any, rng: Rng) => bots().startAction(v, style, rng);
const playoutsFor = (reading: any, size: number): number => bots().playoutsFor(reading, size);
const yomi = (): any => bots().yomi();
/** Honte's weights with a small reading: enough playouts to mean something, few enough for a unit test. */
const reader = (reading: object = {}): any => ({ ...reed(), name: "reader", reading: { width: 4, playouts: 24, ...reading } });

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

/** A 9x9 middle game: forty turns of a real match between four Hontes. */
function middleGame(seed = 11): number[] {
  return playMatch(seed, [reed(), reed(), reed(), reed()], { size: 9, turnCap: 40 }).board;
}

const same = (a: Candidate, b: Candidate) => a.x === b.x && a.y === b.y && a.axis === b.axis;

test("reading: the same seed gives the same move, however the work is cut into steps", () => {
  const v = view(9, 2, { board: middleGame() });
  const pool = rankMoves(v, reed()).slice(0, 4);
  assert.equal(pool.length, 4);
  const reading = { width: 4, playouts: 40 };

  const whole = startReading(v, pool, reading, 12345);
  assert.equal(whole.step(1_000_000), true);
  const answer = whole.best();

  for (const chunk of [1, 3, 7, 50]) {
    const job = startReading(v, pool, reading, 12345);
    let steps = 0;
    while (!job.step(chunk)) steps += 1;
    assert.ok(same(job.best(), answer), `in steps of ${chunk}`);
    if (chunk === 1) assert.equal(steps + 1, 4 * playoutsFor(reading, 9), "one playout a step, for every candidate");
    assert.equal(job.left(), 0);
  }
  // Another run of the same thing, after other readings have used the buffers.
  startReading(view(9, 1), rankMoves(view(9, 1), reed()).slice(0, 4), reading, 5).step(1_000_000);
  const again = startReading(v, pool, reading, 12345);
  again.step(1_000_000);
  assert.ok(same(again.best(), answer));
});

test("reading: it only ever names a move from its pool, also when it is stopped early", () => {
  const board = middleGame(12);
  for (const color of [1, 2, 3, 4]) {
    const v = view(9, color, { board });
    const pool = rankMoves(v, reed()).slice(0, 4);
    const job = startReading(v, pool, { width: 4, playouts: 30 }, 99 + color);
    assert.ok(pool.some((m) => same(m, job.best())), "before a single playout");
    assert.equal(job.left(), 4 * playoutsFor({ width: 4, playouts: 30 }, 9));
    for (let k = 0; k < 9; k++) {
      job.step(13);
      assert.ok(pool.some((m) => same(m, job.best())), `after ${(k + 1) * 13} playouts`);
    }
    // And the board it read from is untouched.
    assert.deepEqual(v.board, board);
  }
});

test("reading: before a first playout the Style's own first choice stands", () => {
  const v = view(9, 3, { board: middleGame(13) });
  const pool = rankMoves(v, reed()).slice(0, 4);
  assert.ok(same(startReading(v, pool, { width: 4, playouts: 30 }, 1).best(), pool[0]));
});

test("reading: a bigger board gets fewer playouts a move, and a smaller one no more than the Style asks", () => {
  const reading = { width: 4, playouts: 320 };
  assert.equal(playoutsFor(reading, 13), 320);
  assert.equal(playoutsFor(reading, 9), 320, "never more than asked");
  assert.equal(playoutsFor(reading, 19), Math.round((320 * 169) / 361));
  assert.equal(playoutsFor(reading, 25), Math.round((320 * 169) / 625));
  assert.ok(playoutsFor(reading, 25) < playoutsFor(reading, 19));
  // About the same work a turn on every size: playouts times points stays level.
  assert.ok(Math.abs(playoutsFor(reading, 19) * 361 - 320 * 169) < 361);
  // A floor, so a huge board still reads something; and a Style asking for less than the floor gets what it asks.
  assert.equal(playoutsFor({ width: 4, playouts: 320 }, 60), 24);
  assert.equal(playoutsFor({ width: 4, playouts: 10 }, 60), 10);
});

test("reading: a capture that leaves its own stone on one liberty is charged the trade, and a calm capture is not", () => {
  // White (player 2) can take the black stone at b2 two ways... on a board built
  // so that one taking stone ends on one liberty and the other breathes freely.
  //   . 2 . . .        the black stone at (1,1) has one liberty left, (1,2);
  //   2 1 2 . .        white at (1,2) takes it and stands there with
  //   3 . 3 . .        black on both sides: one liberty, the point it emptied.
  //   . 3 . . .
  //   . . . . .
  const size = 5;
  const board = new Array(size * size).fill(0);
  const put = (x: number, y: number, code: number) => (board[boardIndex(size, x, y)] = code);
  put(1, 0, 2); put(0, 1, 2); put(2, 1, 2); put(1, 1, 1);
  put(0, 2, 3); put(2, 2, 3); put(1, 3, 3);
  const v = view(size, 2, { board });
  const trade: Candidate = { x: 1, y: 2, axis: "base", score: 900 };
  const calm: Candidate = { x: 4, y: 4, axis: "base", score: 100 };
  // No playouts at all: every move's mean is 0, so only the charge tells them apart.
  const charged = startReading(v, [trade, calm], { width: 2, playouts: 0, trade: 1 }, 7);
  assert.equal(charged.step(10), true, "nothing to play out");
  assert.ok(same(charged.best(), calm), "the trade is charged, the calm move stands first");
  const free = startReading(v, [trade, calm], { width: 2, playouts: 0 }, 7);
  assert.ok(same(free.best(), trade), "with no charge set, the Style's order decides");
  // A capture whose stone breathes is no trade: the same shape without the black wall below.
  const open = board.slice();
  open[boardIndex(size, 0, 2)] = 0;
  const breathing = startReading(view(size, 2, { board: open }), [trade, calm], { width: 2, playouts: 0, trade: 1 }, 7);
  assert.ok(same(breathing.best(), trade));
});

test("reading: chooseAction is startAction with the reading run to its end, and draws the same from the caller's stream", () => {
  const board = middleGame(14);
  for (const color of [1, 4]) {
    const v = view(9, color, { board });
    const a = new Rng(77), b = new Rng(77);
    const direct = chooseAction(v, reader(), a);
    const pending = startAction(v, reader(), b);
    assert.notEqual(pending.reading, null, "four moves to choose from: it reads");
    while (!pending.reading.step(5));
    assert.deepEqual(pending.finish(), direct);
    assert.equal(a.next(), b.next(), "both took the same from the stream");
    assert.equal(direct.kind, "move");
  }
  // A bot without reading has nothing pending, and is the bot it was.
  const v = view(9, 1, { board });
  const plain = startAction(v, reed(), new Rng(5));
  assert.equal(plain.reading, null);
  assert.deepEqual(plain.finish(), chooseAction(v, reed(), new Rng(5)));
});

test("reading: a reader's stone is one of its Style's best moves worth making", () => {
  const board = middleGame(15);
  for (let seed = 1; seed <= 6; seed++) {
    const v = view(9, 1 + (seed % 4), { board });
    const action = chooseAction(v, reader(), new Rng(seed));
    assert.equal(action.kind, "move");
    // The pool bots/index.ts builds: the first four ranked moves that are not pointless.
    const pool = rankMoves(v, reed()).filter((m) => !isPointless(v, m)).slice(0, 4);
    assert.equal(pool.length, 4);
    assert.ok(pool.some((m) => action.kind === "move" && m.x === action.x && m.y === action.y && m.axis === action.axis), `seed ${seed}`);
  }
});

test("reading: a reader passes when the rest of the table has passed, and when no move is worth making", () => {
  const v = view(9, 1, { board: middleGame(16), passes: 3 });
  const done = startAction(v, reader(), new Rng(1));
  assert.equal(done.reading, null);
  assert.deepEqual(done.finish(), { kind: "pass" });

  // A board that is all black but two eyes: nothing left for anyone.
  const size = 5;
  const full = new Array(size * size).fill(stoneCode(1, "base"));
  full[6] = 0;
  full[8] = 0;
  for (const color of [1, 2, 3, 4]) {
    const settled = startAction(view(size, color, { board: full }), reader(), new Rng(2));
    assert.equal(settled.reading, null, `player ${color}: nothing to read`);
    assert.deepEqual(settled.finish(), { kind: "pass" });
  }
});

test("reading: Yomi is Honte's weights with reading, and takes no item", () => {
  const y = yomi();
  const h: any = reed();
  assert.equal(y.name, "Yomi");
  assert.ok(y.reading && y.reading.width >= 2 && y.reading.playouts >= 100);
  assert.deepEqual(y.shopping, []);
  assert.equal(y.itemBias, h.itemBias);
  for (const key of Object.keys(h)) {
    if (key === "name" || key === "reading") continue;
    assert.deepEqual(y[key], h[key], `weight ${key}`);
  }
  assert.equal(h.reading, undefined, "Honte itself does not read");
});

test("reading: a full match with one reader among three recruits finishes on 9x9 in every scoring mode, and replays from its seed", () => {
  for (const scoring of SCORING_MODES) {
    const lineup = () => [reed(), reader({ playouts: 12 }), reed(), reed()];
    const first = playMatch(21, lineup(), { size: 9, scoring });
    assert.equal(first.finished, true, `${scoring}: ended on four passes`);
    assert.ok(first.stones > 30, `${scoring}: a real game was played`);
    const second = playMatch(21, lineup(), { size: 9, scoring });
    assert.deepEqual(second.board, first.board, `${scoring}: the same seed, the same game`);
    assert.deepEqual(second.results.map((r) => r.score), first.results.map((r) => r.score));
    // And it is not the game four plain Hontes play on that seed: the reader did read.
    assert.notDeepEqual(first.board, playMatch(21, [reed(), reed(), reed(), reed()], { size: 9, scoring }).board, `${scoring}: reading changed the game`);
  }
});

// ---- from the review of the reading (tasks/2026-11-28_better_bots) ---------------

test("reading: it refuses the move that gives its own group away, though its Style ranks that move first", () => {
  // Player 1 (black and gray). Its black group top left has two liberties, (2,1)
  // and (3,0). A stone on (3,0) fills one and gains none: the next seat takes
  // all four stones. The calm move is a gray stone by its gray wall. Ranked
  // first or second, the give-away must lose: the playouts decide, not the order.
  const size = 7;
  const board = new Array(size * size).fill(0);
  const put = (x: number, y: number, code: number) => (board[boardIndex(size, x, y)] = code);
  for (const [x, y] of [[0, 0], [1, 0], [2, 0]]) put(x, y, 1);
  for (const [x, y] of [[0, 1], [1, 1], [3, 1], [4, 0]]) put(x, y, 2);
  for (const [x, y] of [[0, 6], [1, 6], [2, 6], [3, 6], [4, 6], [5, 6]]) put(x, y, 5);
  const before = board.slice();
  const v = view(size, 1, { board });
  const giveaway: Candidate = { x: 3, y: 0, axis: "base", score: 900 };
  const calm: Candidate = { x: 3, y: 5, axis: "pattern", score: 100 };
  const reading = { width: 2, playouts: 200, count: "area" };
  for (let seed = 1; seed <= 12; seed++) {
    for (const pool of [[giveaway, calm], [calm, giveaway]]) {
      const job = startReading(v, pool, reading, seed);
      while (!job.step(64));
      assert.ok(same(job.best(), calm), `seed ${seed}, ${pool[0] === giveaway ? "give-away" : "calm move"} ranked first`);
    }
  }
  assert.deepEqual(board, before, "and the board it read from is as it was");
});

test("reading: until every move has had a playout, the Style's own order stands", () => {
  // A mean over no playouts is no mean: a move not yet read must not win
  // against one that was, just because the one that was came out behind.
  for (let seed = 1; seed <= 40; seed++) {
    const v = view(9, 1 + (seed % 4), { board: middleGame(20 + (seed % 5)) });
    const pool = rankMoves(v, reed()).slice(0, 4);
    const job = startReading(v, pool, { width: 4, playouts: 30 }, seed);
    for (let k = 0; k < 3; k++) {
      job.step(1);
      assert.ok(same(job.best(), pool[0]), `seed ${seed}: after ${k + 1} of the first four playouts`);
    }
  }
});

test("reading: a trade is told by the points a group can breathe on, and a twin by the tighter of its two groups", () => {
  // White takes the black stone at (1,1) with a stone on (1,0). Its group of
  // three is left with the one point it just emptied, which touches two of its
  // stones: one liberty, not two, and black takes all three back.
  const size = 5;
  const board = new Array(size * size).fill(0);
  const put = (b: number[], x: number, y: number, code: number) => (b[boardIndex(size, x, y)] = code);
  for (const [x, y] of [[0, 0], [0, 1], [2, 1], [1, 2]]) put(board, x, y, 2);
  for (const [x, y] of [[1, 1], [0, 2], [2, 0]]) put(board, x, y, 1);
  const trade: Candidate = { x: 1, y: 0, axis: "base", score: 900 };
  const calm: Candidate = { x: 4, y: 4, axis: "base", score: 100 };
  const charged = startReading(view(size, 2, { board }), [trade, calm], { width: 2, playouts: 0, trade: 1 }, 3);
  assert.ok(same(charged.best(), calm), "three stones on one point of breath are a trade");

  // A lit Twin Wick: player 2's stone is white and gray at once. It takes the
  // black stone at (1,1) from (1,2); white breathes there on two points, gray on
  // the one it emptied. The tighter group counts.
  const twinBoard = new Array(size * size).fill(0);
  for (const [x, y] of [[1, 0], [0, 1], [2, 1], [1, 3]]) put(twinBoard, x, y, 2);
  put(twinBoard, 1, 1, 1);
  for (const [x, y] of [[0, 2], [2, 2]]) put(twinBoard, x, y, 7);
  const twinTrade: Candidate = { x: 1, y: 2, axis: "base", score: 900 };
  const lit = startReading(view(size, 2, { board: twinBoard, twin: true }), [twinTrade, calm], { width: 2, playouts: 0, trade: 1 }, 3);
  assert.ok(same(lit.best(), calm), "the twin's gray group has one point of breath");
  const plain = startReading(view(size, 2, { board: twinBoard }), [twinTrade, calm], { width: 2, playouts: 0, trade: 1 }, 3);
  assert.ok(same(plain.best(), twinTrade), "a plain white stone there joins the white stone below and breathes on two");
});

test("reading: the number of playouts is whole and never below zero, whatever a Style asks", () => {
  assert.equal(playoutsFor({ width: 4, playouts: 12.5 }, 13), 12);
  assert.equal(playoutsFor({ width: 4, playouts: -5 }, 13), 0);
  assert.equal(playoutsFor({ width: 4, playouts: 0 }, 13), 0);
  const job = startReading(view(9, 1, { board: middleGame(31) }), rankMoves(view(9, 1, { board: middleGame(31) }), reed()).slice(0, 3), { width: 3, playouts: 12.5 }, 1);
  assert.equal(job.left(), 3 * 12);
  assert.equal(job.step(1000), true);
  assert.equal(job.left(), 0);
});

test("reading: fewer seats in a view do not drop the reader from its own playouts", () => {
  // A table in play always has its four seats; a view that says otherwise still reads all four combos, the reader last.
  const board = middleGame(32);
  for (const seats of [2, 3, 4, 5]) {
    for (const color of [1, 4]) {
      const v = view(9, color, { board, seats });
      const full = view(9, color, { board, seats: 4 });
      const pool = rankMoves(full, reed()).slice(0, 3);
      const a = startReading(v, pool, { width: 3, playouts: 24, count: "area" }, 5);
      const b = startReading(full, pool, { width: 3, playouts: 24, count: "area" }, 5);
      a.step(1000);
      b.step(1000);
      assert.ok(same(a.best(), b.best()), `seats ${seats}, player ${color}`);
    }
  }
});

// ---- all six read (tasks/2026-11-29_all_read) ---------------------------------------

test("bots: all six recruits read ahead, each with its own weights, shopping and name", () => {
  const b = bots();
  const plain: Record<string, any> = { pure: b.reed(), careful: b.heron(), pattern: b.moth(), balanced: b.tanuki(), items: b.oldToad(), shark: b.magpie() };
  assert.deepEqual(b.RECRUIT_IDS, Object.keys(plain));
  for (const id of b.RECRUIT_IDS as string[]) {
    const recruit = b.recruitStyle(id);
    assert.ok(recruit.reading && recruit.reading.width >= 2 && recruit.reading.playouts >= 100, `${id} reads`);
    assert.equal(recruit.reading.count, "area", `${id} counts a playout as stones and ground`);
    assert.equal(plain[id].reading, undefined, `${id}'s weights alone do not read`);
    const { reading, ...weights } = recruit;
    assert.deepEqual(weights, plain[id], `${id} is otherwise the bot it was`);
    assert.deepEqual(b.styleFor(id), recruit, "and a saved table gets the same bot back");
  }
});

test("bots: the bot that keeps an abandoned seat reads like the recruit of its name; the drifter does not", () => {
  const b = bots();
  for (let seat = 0; seat < 4; seat++) {
    const keeper = b.temperamentFor(seat);
    assert.ok(keeper.reading && keeper.reading.playouts >= 100, `the keeper of seat ${seat} reads`);
    assert.deepEqual(keeper, b.recruitStyle(b.temperamentId(seat)), "it is that recruit");
  }
  assert.deepEqual([0, 1, 2, 3].map((seat) => b.temperamentFor(seat).name), ["Atsumi", "Seme", "Tenuki", "Moyo"]);
  assert.equal(b.styleFor(b.DRIFTER_ID).reading, undefined);
});

test("reading: with a Twin Wick lit a reader reads each point once, not once for each colour", () => {
  // A lit Twin Wick makes the stone a twin whichever colour is picked: the two are one move.
  const board = middleGame(32);
  for (const color of [1, 2, 3, 4]) {
    const v = view(9, color, { board, twin: true });
    const style = reader();
    const pool: Candidate[] = bots().poolOf(v, style, rankMoves(v, style));
    assert.ok(pool.length >= 2, `player ${color} has a choice`);
    assert.equal(new Set(pool.map((m) => boardIndex(9, m.x, m.y))).size, pool.length, `player ${color}: every point once`);
    // Without the wick the two colours of a point are two stones, and both may be read.
    const unlit = view(9, color, { board });
    const wide: Candidate[] = bots().poolOf(unlit, reader({ width: 400 }), rankMoves(unlit, style));
    assert.ok(new Set(wide.map((m) => boardIndex(9, m.x, m.y))).size < wide.length, "unlit, a point can be in the pool in both colours");
  }
});

// ---- cheaper reading (tasks/2026-12-02_cheaper_reading) ----------------------------

// 160 playouts a move read as strongly as 320 (within about 0.3 points on 9x9 and 13x13, and for
// Ko in full rooms) for 0.55 of the time a turn (tasks/2026-12-01_stronger_bots NOTES.md,
// "Cheaper reading"). The server's CPU is what limits how many bot tables it can hold.
const CHEAP = 160;

test("reading: every bot at a table reads 160 playouts a move on 13x13, and Yomi reads as Honte does", () => {
  const b = bots();
  for (const id of b.RECRUIT_IDS as string[]) assert.equal(b.recruitStyle(id).reading.playouts, CHEAP, id);
  for (let seat = 0; seat < 4; seat++) assert.equal(b.temperamentFor(seat).reading.playouts, CHEAP, `the keeper of seat ${seat}`);
  assert.deepEqual(yomi().reading, b.recruitStyle("pure").reading, "Yomi is the recruit Honte's reading");
});

test("reading: a recruit's turn is at most four moves of 160 playouts on 13x13, and no more work on 19x19", () => {
  const b = bots();
  for (const size of [13, 19]) {
    const board = playMatch(5, [reed(), reed(), reed(), reed()], { size, turnCap: 60 }).board;
    const each = playoutsFor({ width: 4, playouts: CHEAP }, size);
    for (const id of b.RECRUIT_IDS as string[]) {
      const pending = startAction(view(size, 1, { board }), b.recruitStyle(id), new Rng(3));
      assert.ok(pending.reading, `${size}x${size}, ${id}: reads`);
      const work: number = pending.reading.left();
      assert.ok(work >= 2 * each && work <= 4 * each && work % each === 0, `${size}x${size}, ${id}: ${work} playouts, ${each} a move`);
      // About the same work a turn on either board: playouts times points.
      assert.ok(work * size * size <= 4 * CHEAP * 13 * 13 + size * size * 4, `${size}x${size}, ${id}: ${work} playouts is more than 13x13's`);
    }
  }
});

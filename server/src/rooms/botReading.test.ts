import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom, seatHumans } from "./room.testkit";
import { reed } from "../bots";

// A bot that reads ahead at a real table (tasks/2026-11-28_better_bots). Its
// reading is some hundred playouts; run in one go it would hold every table on
// the server up, so the room takes it in slices between other work, and the
// stone lands when the reading is done.

// Read loosely: written before what they call (yomi, GoRoom's reading slices, BotView.order).
const bots = () => require("../bots") as any;
const G = () => require("./GoRoom") as any;
const reader = (playouts = 60): any => ({ ...bots().yomi(), reading: { width: 4, playouts } });

/** A started four-seat table with the seat on turn handed to a bot of this style. Nothing is for sale. */
function tableWithBot(style: any) {
  const room = makeRoom();
  seatHumans(room);
  for (const stall of room.state.market) stall.left = 0;
  const playerIndex: number = room.state.turnIndex;
  const player = room.state.players[playerIndex];
  player.bot = true; // the others stay people: a table of nothing but bots closes itself
  room.botStyles.set(player.sessionId, style);
  const stones = () => Array.from(room.state.board as number[]).filter((c) => c !== 0).length;
  const close = () => {
    room.clock.clear();
    room.onDispose();
  };
  return { room, player, playerIndex, stones, close };
}

/** Lets the event loop turn until `done()` or `turns` have passed. Returns how many it took. */
async function loop(done: () => boolean, turns = 4000): Promise<number> {
  let n = 0;
  while (!done() && n < turns) {
    await new Promise((resolve) => setImmediate(resolve));
    n += 1;
  }
  return n;
}

test("room: a bot without reading still plays its stone inside runBotTurn", () => {
  const t = tableWithBot(reed());
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  assert.equal(t.room.state.turnCount, turn + 1);
  assert.equal(t.stones(), 1);
  t.close();
});

test("room: a reading bot's stone lands when its reading is done, some event-loop turns later", async () => {
  const t = tableWithBot(reader());
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  assert.equal(t.room.state.turnCount, turn, "the reading is not done inside the call");
  assert.equal(t.stones(), 0);
  const took = await loop(() => t.room.state.turnCount !== turn);
  assert.equal(t.room.state.turnCount, turn + 1, "then the turn is played");
  assert.equal(t.stones(), 1, "with one stone");
  assert.ok(took >= 2, `in slices: it took ${took} turns of the event loop`);
  // Seats move in the order of their combos, whoever sits where.
  assert.equal(t.room.state.players[t.room.state.turnIndex].color, (t.player.color % 4) + 1);
  t.close();
});

test("room: a slice of reading is a few milliseconds of playouts on any board, and never none", () => {
  const { readingSlice } = G();
  // A playout costs about as much as the board has points: playouts times points stays level.
  for (const size of [9, 13, 19, 25]) {
    const playouts: number = readingSlice(size);
    assert.ok(Number.isInteger(playouts) && playouts >= 1, `${size}x${size}: ${playouts}`);
    assert.ok(playouts * size * size <= 8000, `${size}x${size}: ${playouts} playouts is too long a slice`);
  }
  assert.ok(readingSlice(9) > readingSlice(13) && readingSlice(13) > readingSlice(19));
  assert.equal(readingSlice(200), 1);
});

test("room: a reading is dropped when a person takes the seat back before it ends", async () => {
  const t = tableWithBot(reader(400));
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  t.player.bot = false; // the person is back
  await loop(() => false, 400);
  assert.equal(t.room.state.turnCount, turn, "the turn is the person's to play");
  assert.equal(t.stones(), 0);
  t.close();
});

test("room: a reading is dropped when the table is closed, and when the game ends under it", async () => {
  const closed = tableWithBot(reader(400));
  closed.room.runBotTurn();
  closed.close();
  await loop(() => false, 400);
  assert.equal(closed.stones(), 0, "nothing is played on a closed table");

  const ended = tableWithBot(reader(400));
  const turn = ended.room.state.turnCount;
  ended.room.runBotTurn();
  ended.room.state.status = "finished";
  await loop(() => false, 400);
  assert.equal(ended.room.state.turnCount, turn);
  assert.equal(ended.stones(), 0);
  ended.close();
});

test("room: asking for the same bot turn again while it reads does not start it over", async () => {
  const t = tableWithBot(reader());
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  // What a seat handed to a bot elsewhere at the table does: it schedules the bot turn afresh.
  t.room.scheduleBotTurn();
  t.room.scheduleBotTurn();
  assert.equal(t.room.botTimer, undefined, "no second pause is set while the first turn is being read");
  await loop(() => t.room.state.turnCount !== turn);
  assert.equal(t.room.state.turnCount, turn + 1);
  assert.equal(t.stones(), 1, "one stone, once");
  await loop(() => false, 50);
  assert.equal(t.stones(), 1);
  t.close();
});

test("room: a bot's view names the seats after it in turn order, itself last", () => {
  const room = makeRoom();
  seatHumans(room);
  const colours: number[] = Array.from(room.state.players as any[]).map((p) => p.color);
  assert.deepEqual([...colours].sort(), [1, 2, 3, 4]);
  // Seats move in the order of their combos, whoever sits where: after combo c come c + 1, c + 2, c + 3, round the four.
  for (let i = 0; i < 4; i++) {
    const c = colours[i];
    const order: number[] = room.botView(i).order;
    assert.deepEqual(order, [(c % 4) + 1, ((c + 1) % 4) + 1, ((c + 2) % 4) + 1, c], `the seat holding combo ${c}`);
  }
  // And that is the order the table really moves in.
  const first = room.state.players[room.state.turnIndex];
  const expected: number[] = room.botView(room.state.turnIndex).order;
  for (let k = 0; k < 3; k++) {
    room.handlePass({ sessionId: room.state.players[room.state.turnIndex].sessionId, send() {} });
    assert.equal(room.state.players[room.state.turnIndex].color, expected[k], `turn ${k + 1} after combo ${first.color}`);
  }
  room.clock.clear();
  room.onDispose();
});

test("room: a reading bot plays a whole round of turns at a table, one stone a turn", async () => {
  const t = tableWithBot(reader(30));
  // Every seat a reader but one, as a full table of recruits is: three bots and a person.
  const players: any[] = Array.from(t.room.state.players as any[]);
  // Seats move in the order of their combos: the person is the one three turns on.
  const person = players.find((p) => p.color === ((t.player.color + 2) % 4) + 1);
  for (const p of players) {
    if (p === person) continue;
    p.bot = true;
    t.room.botStyles.set(p.sessionId, reader(30));
  }
  for (let k = 0; k < 3; k++) {
    const turn = t.room.state.turnCount;
    t.room.runBotTurn();
    await loop(() => t.room.state.turnCount !== turn);
    assert.equal(t.room.state.turnCount, turn + 1, `bot turn ${k + 1}`);
  }
  assert.equal(t.stones(), 3);
  assert.equal(t.room.state.players[t.room.state.turnIndex], person, "and the person is on turn");
  t.close();
});

test("room: a Honte seated from the welcome screen reads: its stone lands some event-loop turns into its turn", async () => {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure", "pure"] });
  assert.equal(room.state.status, "playing");
  for (const stall of room.state.market) stall.left = 0;
  if (!room.state.players[room.state.turnIndex].bot) room.handlePass(a); // the person passes; a Honte is on turn
  const honte = room.state.players[room.state.turnIndex];
  assert.equal(honte.bot, true);
  assert.match(honte.name, /^Honte/);
  const turn = room.state.turnCount;
  const stones = () => Array.from(room.state.board as number[]).filter((c) => c !== 0).length;
  const before = stones();
  room.runBotTurn();
  assert.equal(room.state.turnCount, turn, "it is reading");
  const took = await loop(() => room.state.turnCount !== turn);
  assert.equal(room.state.turnCount, turn + 1);
  assert.equal(stones(), before + 1);
  assert.ok(took >= 2, `in slices: ${took} turns of the event loop`);
  room.clock.clear();
  room.onDispose();
});

// ---- from the review of the room's reading (tasks/2026-11-28_better_bots) -----------

test("room: an error while a bot reads is reported to the room, not thrown at the server, and the table can go on", async () => {
  const t = tableWithBot(reader());
  const reported: string[] = [];
  t.room.onUncaughtException = (error: Error, where: string) => reported.push(`${where}: ${error.message}`);
  // What Node does with an error nobody caught: Colyseus answers it by shutting every room down.
  const escaped: Error[] = [];
  const catchIt = (error: Error) => escaped.push(error);
  process.on("uncaughtException", catchIt);
  try {
    const turn = t.room.state.turnCount;
    // Whatever the bot decides on -- a stone, its Stone Card, a pass -- playing it breaks.
    const broken = () => {
      throw new Error("the board broke");
    };
    t.room.applyMove = broken;
    t.room.applyUsePowerup = broken;
    t.room.applyPass = broken;
    t.room.runBotTurn();
    await loop(() => reported.length > 0 || escaped.length > 0);
    await loop(() => false, 20);
    assert.deepEqual(escaped, [], "nothing reached the process");
    assert.equal(reported.length, 1, "the room was told");
    assert.match(reported[0], /the board broke/);
    assert.equal(t.room.state.turnCount, turn, "the turn was not played");
    assert.equal(t.room.botReading, undefined, "and no reading is left standing");
    // The table is not stuck on a reading that is over: the bot turn can be scheduled again.
    delete t.room.applyMove;
    delete t.room.applyUsePowerup;
    delete t.room.applyPass;
    t.room.scheduleBotTurn();
    assert.notEqual(t.room.botTimer, undefined, "the bot's pause is set afresh");
  } finally {
    process.off("uncaughtException", catchIt);
    t.close();
  }
});

test("room: a reading is dropped when the server shuts down, so no stone lands after the last save", async () => {
  const t = tableWithBot(reader(400));
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  assert.notEqual(t.room.botReading, undefined, "it is reading");
  t.room.onBeforeShutdown();
  assert.equal(t.room.botReading, undefined, "the shutdown stopped it");
  await loop(() => false, 400);
  assert.equal(t.room.state.turnCount, turn);
  assert.equal(t.stones(), 0);
  t.close();
});

test("room: a table left with nothing but bots closes rather than read on", async () => {
  const t = tableWithBot(reader(400));
  const turn = t.room.state.turnCount;
  t.room.runBotTurn();
  assert.notEqual(t.room.botReading, undefined, "it is reading");
  // The last person's seat goes to a bot, which asks for the bot turn afresh (seatToBot).
  for (const p of Array.from(t.room.state.players as any[])) p.bot = true;
  const before: number = t.room.disconnects;
  t.room.scheduleBotTurn();
  assert.equal(t.room.disconnects, before + 1, "nobody is left to watch: the room closes");
  assert.equal(t.room.botReading, undefined);
  await loop(() => false, 400);
  assert.equal(t.room.state.turnCount, turn, "and no stone is played on the way out");
  assert.equal(t.stones(), 0);
  t.close();
});

// ---- all six read (tasks/2026-11-29_all_read) ---------------------------------------

test("room: an Atsumi, a Tenuki and a Ko seated from the welcome screen read: each stone lands some event-loop turns into its turn", async () => {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["careful", "items", "shark"] });
  assert.equal(room.state.status, "playing");
  for (const stall of room.state.market) stall.left = 0; // nothing to buy: every bot turn is a stone
  const stones = () => Array.from(room.state.board as number[]).filter((c) => c !== 0).length;
  const read: string[] = [];
  for (let k = 0; k < 4; k++) {
    const onTurn = room.state.players[room.state.turnIndex];
    if (!onTurn.bot) {
      room.handlePass(a);
      continue;
    }
    const turn = room.state.turnCount;
    const before = stones();
    room.runBotTurn();
    assert.equal(room.state.turnCount, turn, `${onTurn.name} is reading`);
    const took = await loop(() => room.state.turnCount !== turn);
    assert.equal(room.state.turnCount, turn + 1, `${onTurn.name} played`);
    assert.equal(stones(), before + 1, `${onTurn.name} placed one stone`);
    assert.ok(took >= 2, `${onTurn.name} read in slices: ${took} turns of the event loop`);
    read.push(onTurn.name);
  }
  assert.deepEqual(read.sort(), ["Atsumi", "Ko", "Tenuki"]);
  room.clock.clear();
  room.onDispose();
});

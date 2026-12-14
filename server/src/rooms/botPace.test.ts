import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom, seatHumans, startedRoom, playerOf } from "./room.testkit";
import { reed } from "../bots";

// Every bot move at a table takes the same ten seconds (ideas.md inbox of 2026-12-13, D3): no spread,
// no setting, no "thinking" cue. The debug table and the test server keep their quick bots.

type Timer = { fn: () => void; ms: number };

/** Replaces the room's clock so a timer is recorded, not run: what the room asked for is what we read. */
function recordTimers(room: any): Timer[] {
  const timers: Timer[] = [];
  room.clock.setTimeout = (fn: () => void, ms: number) => {
    timers.push({ fn, ms });
    return { clear() {}, active: true };
  };
  return timers;
}

/** A started four-seat table whose seat on turn is a bot (the others stay people: a table of bots alone closes). */
function tableWithBotOnTurn(opts: { debug?: boolean } = {}) {
  const room = makeRoom(opts);
  seatHumans(room);
  const player = room.state.players[room.state.turnIndex];
  player.bot = true;
  room.botStyles.set(player.sessionId, reed());
  return { room, player };
}

function withEnv<T>(name: string, value: string | undefined, run: () => T): T {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

test("bot pace: a bot at a live table answers after exactly ten seconds, every time, and a debug table stays quick", () => {
  withEnv("BOT_THINK_MS", undefined, () => {
    const { room } = tableWithBotOnTurn();
    const timers = recordTimers(room);
    for (let i = 0; i < 6; i++) room.scheduleBotTurn();
    assert.equal(timers.length, 6);
    assert.deepEqual(
      timers.map((t) => t.ms),
      [10_000, 10_000, 10_000, 10_000, 10_000, 10_000],
      "no spread: the same wait whichever bot and whichever turn",
    );

    const debug = tableWithBotOnTurn({ debug: true });
    const quick = recordTimers(debug.room);
    for (let i = 0; i < 12; i++) debug.room.scheduleBotTurn();
    for (const t of quick) assert.ok(t.ms >= 700 && t.ms < 1400, `a debug table's bot answers in 0.7 to 1.4 s, not ${t.ms}`);
    room.clock.clear();
    debug.room.clock.clear();
  });
});

test("bot pace: the bot plays when that wait is over, and not before the room's clock says so", () => {
  withEnv("BOT_THINK_MS", undefined, () => {
    const { room } = tableWithBotOnTurn();
    const timers = recordTimers(room);
    const turn = room.state.turnCount;
    room.scheduleBotTurn();
    assert.equal(timers.length, 1, "one timer, set for the bot's turn");
    assert.equal(timers[0].ms, 10_000);
    assert.equal(room.state.turnCount, turn, "nothing is played while the timer waits");
    timers[0].fn();
    assert.equal(room.state.turnCount, turn + 1, "the stone lands when the timer fires");
    room.clock.clear();
  });
});

test("bot pace: BOT_THINK_MS sets the wait for a test server, and a value that is no number is ignored", () => {
  withEnv("BOT_THINK_MS", "250", () => {
    const { room } = tableWithBotOnTurn();
    const timers = recordTimers(room);
    room.scheduleBotTurn();
    assert.equal(timers[0].ms, 250);
    room.clock.clear();
  });
  for (const junk of ["", "soon", "-5", "NaN"]) {
    withEnv("BOT_THINK_MS", junk, () => {
      const { room } = tableWithBotOnTurn();
      const timers = recordTimers(room);
      room.scheduleBotTurn();
      assert.equal(timers[0].ms, 10_000, `"${junk}" falls back to ten seconds`);
      room.clock.clear();
    });
  }
  withEnv("BOT_THINK_MS", "250", () => {
    const debug = tableWithBotOnTurn({ debug: true });
    const timers = recordTimers(debug.room);
    debug.room.scheduleBotTurn();
    assert.equal(timers[0].ms, 250, "the test server's setting reaches a debug table too");
    debug.room.clock.clear();
  });
});

test("bot pace: a bot that takes over a leaver's seat waits the same ten seconds", async () => {
  const before = process.env.BOT_THINK_MS;
  delete process.env.BOT_THINK_MS;
  try {
    const { room, clients } = startedRoom();
    const timers = recordTimers(room);
    const leaver = room.state.players[room.state.turnIndex];
    const client = clients.find((c) => c.sessionId === leaver.sessionId)!;
    await room.onLeave(client, true);
    assert.equal(playerOf(room, client).bot, true, "the seat is a bot's now");
    assert.ok(timers.length >= 1, "it is on turn, so a bot move is scheduled");
    assert.equal(timers[timers.length - 1].ms, 10_000);
    room.clock.clear();
  } finally {
    if (before !== undefined) process.env.BOT_THINK_MS = before;
  }
});

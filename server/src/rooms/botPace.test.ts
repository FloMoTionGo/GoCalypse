import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeClient, makeRoom, notices, seatHumans, startedRoom, playerOf } from "./room.testkit";
import { giveTurn } from "./outside.testkit";
import { reed } from "../bots";
import { GoState } from "../state/GoState";
import { restoreState } from "../state/persist";

// Every bot move at a table takes the same ten seconds (ideas.md inbox of 2026-12-13, D3): no spread,
// no "thinking" cue. The debug table and the test server keep their quick bots. Since 2026-12-17 the
// table's creator can switch that wait off: GoState.botPace is "think" (the ten seconds) or "instant".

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

// ---- the switch: GoState.botPace, set by the table's creator (2026-12-17) ----------------------------------------

/** A table with its creator "a" and three server bots: the game has started. */
function botTable() {
  const room = makeRoom();
  const [a] = seatHumans(room, ["a"]);
  room.handleAddBots(a, { ids: ["pure", "pure", "pure"] });
  const bot = room.state.players.find((p: any) => p.bot);
  return { room, a, bot };
}

test("bot pace: a new table's bots think, and botPace says so", () => {
  assert.equal(makeRoom().state.botPace, "think");
  assert.equal(makeRoom({ debug: true }).state.botPace, "think");
  assert.equal((new GoState() as any).botPace, "think");
});

test("bot pace: at botPace instant a bot answers with no wait at all, whoever the table is and whatever BOT_THINK_MS says", () => {
  for (const env of [undefined, "250"]) {
    withEnv("BOT_THINK_MS", env, () => {
      for (const debug of [false, true]) {
        const { room } = tableWithBotOnTurn({ debug });
        room.state.botPace = "instant";
        const timers = recordTimers(room);
        room.scheduleBotTurn();
        assert.deepEqual(timers.map((t) => t.ms), [0], `debug ${debug}, BOT_THINK_MS ${env}`);
        room.clock.clear();
      }
    });
  }
  withEnv("BOT_THINK_MS", undefined, () => {
    const { room } = tableWithBotOnTurn();
    room.state.botPace = "think";
    const timers = recordTimers(room);
    room.scheduleBotTurn();
    assert.deepEqual(timers.map((t) => t.ms), [10_000], "think is the ten seconds again");
    room.clock.clear();
  });
});

test("bot pace: the creator sets the bots to instant and back with setBotPace, and the table's last event says so", () => {
  const { room, a } = botTable();
  room.handleSetBotPace(a, { pace: "instant" });
  assert.equal(room.state.botPace, "instant");
  assert.match(room.state.lastEvent, /instantly/);
  assert.equal(room.dirty, true, "the change is saved with the table");
  room.handleSetBotPace(a, { pace: "think" });
  assert.equal(room.state.botPace, "think");
  assert.match(room.state.lastEvent, /10 seconds/);
  room.clock.clear();
});

test("bot pace: a guest, a stranger, a wrong value and a finished table change nothing, and a guest is told why", () => {
  const room = makeRoom();
  const [a, b] = seatHumans(room, ["a", "b"]);
  room.handleAddBots(a, { ids: ["pure", "pure"] });
  room.handleSetBotPace(b, { pace: "instant" });
  assert.equal(room.state.botPace, "think", "the second person seated is not the creator");
  assert.ok(notices(b).some((n) => /creator/i.test(n)), `and is told so: ${JSON.stringify(notices(b))}`);
  room.handleSetBotPace(fakeClient("stranger"), { pace: "instant" });
  assert.equal(room.state.botPace, "think", "somebody not at the table");
  for (const pace of ["fast", "", 10, null, undefined, { pace: "instant" }]) {
    room.handleSetBotPace(a, { pace });
    assert.equal(room.state.botPace, "think", `a ${JSON.stringify(pace)} pace`);
  }
  room.handleSetBotPace(a, undefined);
  room.handleSetBotPace(a, null);
  assert.equal(room.state.botPace, "think");
  room.state.status = "finished";
  room.handleSetBotPace(a, { pace: "instant" });
  assert.equal(room.state.botPace, "think", "a finished game keeps what it was played at");
  room.clock.clear();
});

test("bot pace: switching to instant while a bot waits makes that bot answer at once, and back to think waits the ten seconds anew", () => {
  withEnv("BOT_THINK_MS", undefined, () => {
    const { room, a, bot } = botTable();
    giveTurn(room, bot);
    const timers = recordTimers(room);
    room.scheduleBotTurn();
    assert.deepEqual(timers.map((t) => t.ms), [10_000]);
    room.handleSetBotPace(a, { pace: "instant" });
    assert.equal(timers[timers.length - 1].ms, 0, "the bot's wait is set again, at nothing");
    room.handleSetBotPace(a, { pace: "think" });
    assert.equal(timers[timers.length - 1].ms, 10_000);
    room.handleSetBotPace(a, { pace: "think" });
    assert.equal(timers.length, 3, "the same pace again sets nothing afresh");
    room.clock.clear();
  });
});

test("bot pace: botPace is saved with the table, and a snapshot from before the switch reads think", () => {
  const { room, a } = botTable();
  room.handleSetBotPace(a, { pace: "instant" });
  const saved = JSON.parse(JSON.stringify(room.state.toJSON()));
  assert.equal(saved.botPace, "instant");
  const back = new GoState();
  restoreState(back, saved);
  assert.equal((back as any).botPace, "instant", "a restart keeps it");
  delete saved.botPace;
  const old = new GoState();
  restoreState(old, saved);
  assert.equal((old as any).botPace, "think");
  room.clock.clear();
});

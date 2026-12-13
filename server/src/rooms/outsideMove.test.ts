import { test } from "node:test";
import assert from "node:assert/strict";
import { boardIndex, stoneCode } from "../rules/goRules";
import { notices, playerOf, put } from "./room.testkit";
import { botOf, effect, giveTurn, outsideTable, rival } from "./outside.testkit";

// What an outside bot may do at its seat (tasks/2026-12-01_bot-api): play a stone, pass, or
// resign, through the same room code a socket's messages reach (applyMove, applyPass,
// applyGiveUpSeat). Items, the market and the Kata are not on offer, and nothing waits for them.

const at = (room: any, x: number, y: number) => room.state.board[boardIndex(room.state.size, x, y)];

test("outside move: a stone played through the API lands like a socket's move, and the table goes on for its socket players", () => {
  const { room, clients, bot, seat } = outsideTable();
  giveTurn(room, seat);
  const before = { turn: room.state.turnCount, seq: room.state.action.seq };
  assert.deepEqual(room.outsideMove(bot.id, { action: "play", x: 3, y: 4 }), { ok: true });
  assert.equal(at(room, 3, 4), seat.color, "its first colour, the base stone, by default");
  assert.equal(room.state.lastEvent, "ClaudeGoing played (3, 4)");
  assert.equal(room.state.turnCount, before.turn + 1);
  assert.equal(room.state.action.seq, before.seq + 1);
  assert.deepEqual([room.state.action.x, room.state.action.y, room.state.action.player], [3, 4, seat.color]);
  assert.equal(seat.moves, 1);
  assert.notEqual(room.state.players[room.state.turnIndex], seat, "the turn went on");

  giveTurn(room, seat);
  assert.equal(room.outsideMove(bot.id, { action: "play", x: 5, y: 5, axis: "pattern" }).ok, true);
  assert.equal(at(room, 5, 5), seat.color + 4, "the pattern axis is its second colour");

  const person = playerOf(room, clients[0]);
  giveTurn(room, person);
  room.handleMove(clients[0], { x: 6, y: 6 });
  assert.deepEqual(notices(clients[0]), [], "a socket player moves at the same table afterwards, unrefused");
  assert.equal(at(room, 6, 6), person.color);
  assert.equal(room.state.lastEvent, "a played (6, 6)");
});

test("outside move: a refusal carries a code and a reason, and changes nothing at the table", () => {
  const { room, clients, bot, seat } = outsideTable();
  const R = rival(seat.color);
  giveTurn(room, seat);
  put(room, 4, 4, stoneCode(R, "base")); // occupied
  effect(room, "fire", 2, 2, 0, 3); // burning
  effect(room, "fog", 6, 6, R, 3); // fogged
  effect(room, "lily", 1, 1, R, 3); // a rival's lily pad
  put(room, 1, 8, stoneCode(R, "base")); // a corner (0, 8) with no liberties for a stone of ours
  put(room, 0, 7, stoneCode(R, "base"));
  const board = room.state.board.toArray();
  const turn = room.state.turnCount;
  const seq = room.state.action.seq;
  const refusal = (x: number, y: number, reason: string) => {
    const res = room.outsideMove(bot.id, { action: "play", x, y });
    assert.equal(res.ok, false, `(${x}, ${y})`);
    assert.equal(res.code, "illegal_move", `(${x}, ${y})`);
    assert.equal(res.reason, reason, `(${x}, ${y})`);
    assert.ok(typeof res.message === "string" && res.message.length > 0, `(${x}, ${y}) says why`);
  };
  refusal(4, 4, "occupied");
  refusal(9, 0, "off_board");
  refusal(0, -1, "off_board");
  refusal(2, 2, "burning");
  refusal(6, 6, "fog");
  refusal(1, 1, "reserved");
  refusal(0, 8, "suicide");
  const sup = room.state.board.toArray();
  sup[boardIndex(9, 5, 1)] = seat.color;
  room.positions.record(sup);
  refusal(5, 1, "ko");
  assert.deepEqual(room.state.board.toArray(), board, "no stone moved");
  assert.equal(room.state.turnCount, turn);
  assert.equal(room.state.action.seq, seq);
  assert.equal(room.state.players[room.state.turnIndex], seat, "and it is still its turn");

  giveTurn(room, playerOf(room, clients[1]));
  const early = room.outsideMove(bot.id, { action: "play", x: 3, y: 3 });
  assert.equal(early.ok, false);
  assert.equal(early.code, "not_your_turn");
  assert.equal(early.reason, undefined, "a turn is not a rule of the board");
  assert.equal(room.outsideMove(bot.id, { action: "pass" }).code, "not_your_turn");
  assert.equal(at(room, 3, 3), 0);
});

test("outside move: a pass takes the turn, and when every seat has passed the game ends with its result in the view", () => {
  const { room, clients, bot, seat } = outsideTable();
  giveTurn(room, seat);
  assert.equal(room.outsideMove(bot.id, { action: "pass" }).ok, true);
  assert.equal(room.state.passes, 1);
  assert.equal(seat.passed, true);
  assert.match(room.state.lastEvent, /^ClaudeGoing passed \(1 of 4 in a row\)$/);
  for (let i = 0; i < 3; i++) {
    const on = room.state.players[room.state.turnIndex];
    room.handlePass(clients.find((c) => c.sessionId === on.sessionId));
  }
  assert.equal(room.state.status, "finished", "four passes in a row end the game, whoever passed");
  const done = room.outsideGame(bot.id, false);
  assert.equal(done.status, "finished");
  assert.deepEqual(done.players.map((p: any) => typeof p.place), ["number", "number", "number", "number"]);
  const late = room.outsideMove(bot.id, { action: "pass" });
  assert.equal(late.ok, false);
  assert.equal(late.code, "game_over");
  assert.equal(room.outsideMove(bot.id, { action: "play", x: 1, y: 1 }).code, "game_over");
});

test("outside move: nothing at the table waits on an item, a card or the market, so a table with an outside seat runs on stones and passes alone", () => {
  const { room, clients, bot, seat } = outsideTable({ size: 13 });
  assert.ok(seat.powerups.includes("stone_card"), "a Kata is in its hand, as in every hand");
  room.state.turnCount = 100; // the Night Market has long been open
  seat.fireflies = 500;
  let turns = 0;
  for (let i = 0; i < 12; i++) {
    const on = room.state.players[room.state.turnIndex];
    const before = room.state.turnCount;
    if (on === seat) {
      const res = room.outsideMove(bot.id, { action: "play", x: 2 + turns, y: 3 });
      assert.equal(res.ok, true, `${JSON.stringify(res)}`);
      turns += 1;
    } else {
      room.handlePass(clients.find((c) => c.sessionId === on.sessionId));
    }
    assert.equal(room.state.turnCount, before + 1, `turn ${i + 1}: the table moved on without a word from anyone about items`);
    assert.equal(room.state.status, "playing");
  }
  assert.ok(turns >= 2, "the bot had turns of its own");
  for (let i = 0; i < 4; i++) {
    const on = room.state.players[room.state.turnIndex];
    if (on === seat) room.outsideMove(bot.id, { action: "pass" });
    else room.handlePass(clients.find((c) => c.sessionId === on.sessionId));
  }
  assert.equal(room.state.status, "finished", "and it ends by passes");
  assert.ok(seat.powerups.includes("stone_card"), "the Kata was never asked for");
});

test("outside move: anything that is not a play, a pass or a resign is a bad request and does nothing, and a bot with no seat has none to act at", () => {
  const { room, bot, seat } = outsideTable();
  giveTurn(room, seat);
  const board = room.state.board.toArray();
  const turn = room.state.turnCount;
  for (const bad of [
    undefined,
    null,
    "play",
    {},
    { action: "dance" },
    { action: "play" },
    { action: "play", x: 1.5, y: 2 },
    { action: "play", x: "1", y: 2 },
    { action: "play", x: 1, y: 2, axis: "diagonal" },
    { action: "buy", id: "fog" },
    { action: "use", id: "kite" },
  ]) {
    const res = room.outsideMove(bot.id, bad);
    assert.equal(res.ok, false, JSON.stringify(bad));
    assert.equal(res.code, "bad_request", JSON.stringify(bad));
  }
  assert.deepEqual(room.state.board.toArray(), board);
  assert.equal(room.state.turnCount, turn);
  const stranger = botOf("Stranger");
  assert.equal(room.outsideMove(stranger.id, { action: "pass" }).code, "not_found");
  assert.equal(room.outsideGame(stranger.id, false), undefined, "nor a view of someone else's game");
});

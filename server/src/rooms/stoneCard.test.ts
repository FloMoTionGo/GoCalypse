import { test } from "node:test";
import assert from "node:assert/strict";
import os from "os";
import path from "path";

// Snapshots from these rooms must not land in the server's own data folder.
process.env.DATA_DIR = path.join(os.tmpdir(), `gocalypse-test-${process.pid}`);

import { GoState } from "../state/GoState";
import { restoreState } from "../state/persist";
import { boardIndex, DRIFTWOOD, stoneCode } from "../rules/goRules";
import {
  CARD_BASE,
  CARD_CENTRE,
  CARD_PATTERN,
  cardLandings,
  LANDING_ORDER,
  nextStoneCost,
  STONE_CARD,
  STONE_CARD_NAME,
} from "../rules/stoneCard";
import { BOT_CARD_STONES, chooseCardUpgrade, planCard } from "../bots/card";
import { chooseAction } from "../bots/index";
import { Rng } from "../bots/rng";
import { BotView } from "../bots/scoring";
import { heron, magpie, reed } from "../bots/styles";
import { GoDebugRoom, GoRoom } from "./GoRoom";

// A real room with four seated clients and no server: Colyseus only needs its
// matchmaking listing stubbed for lock(). The private apply* methods are the
// ones the message handlers call, so they are driven directly.
function table(debug = false) {
  const room: any = debug ? new GoDebugRoom() : new GoRoom();
  room.listing = { updateOne: async () => {} };
  room.onCreate({});
  for (const id of ["a", "b", "c", "d"]) room.onJoin({ sessionId: id, send() {} }, { name: id });
  const size: number = room.state.size;
  return {
    room,
    size,
    state: room.state,
    /** Index (into players) of the seat on turn, and of the one after it. */
    onTurn: (): number => room.state.turnIndex,
    offTurn: (): number => (room.state.turnIndex + 1) % 4,
    put(x: number, y: number, code: number) {
      room.state.board[boardIndex(size, x, y)] = code;
    },
    at: (x: number, y: number): number => room.state.board[boardIndex(size, x, y)],
    close() {
      room.clock.clear();
      room.onDispose();
    },
  };
}

test("the first stone on the card is free, then 100 and 25 more for each after, 9 in all", () => {
  const card = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const costs: number[] = [];
  for (const cell of [4, 0, 1, 2, 3, 5, 6, 7, 8]) {
    costs.push(nextStoneCost(card)!);
    card[cell] = CARD_BASE;
  }
  assert.deepEqual(costs, [0, 100, 125, 150, 175, 200, 225, 250, 275]);
  assert.equal(nextStoneCost(card), null);
});

test("stones land centre first, then the ring clockwise from the top-left, never rotated", () => {
  assert.deepEqual(LANDING_ORDER, [4, 0, 1, 2, 5, 8, 7, 6, 3]);
  const full = [1, 2, 1, 2, 1, 2, 1, 2, 1];
  const at = cardLandings(full, { x: 5, y: 5 }, 3, 13).map((s) => [s.x, s.y, s.code]);
  assert.deepEqual(at, [
    [5, 5, stoneCode(3, "base")],
    [4, 4, stoneCode(3, "base")],
    [5, 4, stoneCode(3, "pattern")],
    [6, 4, stoneCode(3, "base")],
    [6, 5, stoneCode(3, "pattern")],
    [6, 6, stoneCode(3, "base")],
    [5, 6, stoneCode(3, "pattern")],
    [4, 6, stoneCode(3, "base")],
    [4, 5, stoneCode(3, "pattern")],
  ]);
  // In a corner, what falls off the board is left out.
  assert.equal(cardLandings(full, { x: 0, y: 0 }, 3, 13).length, 4);
});

test("every seat is dealt an empty Stone Card, in its hand", () => {
  const t = table();
  for (const p of t.state.players) {
    assert.deepEqual(Array.from(p.powerups), [STONE_CARD]);
    assert.deepEqual(Array.from(p.card), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  }
  t.close();
});

test("a stone goes on any empty point, at any time, on or off turn: the first free, then for fireflies", () => {
  const t = table();
  const off = t.state.players[t.offTurn()];
  off.fireflies = 230;
  assert.equal(t.room.applyUpgradeCard(t.offTurn(), { cell: 0, axis: "pattern" }), null);
  assert.equal(off.fireflies, 230, "the first stone is free");
  assert.equal(off.card[0], CARD_PATTERN);
  assert.equal(t.room.applyUpgradeCard(t.offTurn(), { cell: CARD_CENTRE }), null);
  assert.equal(off.fireflies, 130);
  assert.equal(off.card[CARD_CENTRE], CARD_BASE);
  assert.equal(t.room.applyUpgradeCard(t.offTurn(), { cell: 8 }), null);
  assert.equal(off.fireflies, 5);
  assert.match(t.room.applyUpgradeCard(t.offTurn(), { cell: 1 }), /costs 150/);
  assert.equal(off.fireflies, 5);
  t.close();
});

test("a stone can't go on a point that already has one, or off the card", () => {
  const t = table();
  const me = t.state.players[0];
  me.fireflies = 1000;
  assert.equal(t.room.applyUpgradeCard(0, { cell: 2 }), null);
  assert.equal(t.room.applyUpgradeCard(0, { cell: 2 }), "");
  assert.equal(t.room.applyUpgradeCard(0, { cell: 9 }), "");
  assert.equal(t.room.applyUpgradeCard(0, { cell: -1 }), "");
  assert.equal(me.fireflies, 1000);
  t.close();
});

test("a stone on the card switches front for free, and comes off again for no refund", () => {
  const t = table();
  const me = t.state.players[0];
  me.fireflies = 100;
  t.room.applyUpgradeCard(0, { cell: 4 }); // free
  t.room.applyUpgradeCard(0, { cell: 0 }); // 100
  assert.equal(me.fireflies, 0);
  assert.equal(t.room.applyFlipCardStone(0, { cell: 0 }), null);
  assert.equal(me.card[0], CARD_PATTERN);
  assert.equal(t.room.applyFlipCardStone(0, { cell: 0 }), null);
  assert.equal(me.card[0], CARD_BASE);
  assert.equal(t.room.applyFlipCardStone(0, { cell: 1 }), "", "nothing to switch on an empty point");
  assert.equal(t.room.applyRemoveCardStone(0, { cell: 0 }), null);
  assert.equal(me.card[0], 0);
  assert.equal(me.fireflies, 0, "no refund");
  assert.equal(t.room.applyRemoveCardStone(0, { cell: 0 }), "");
  // The next stone costs what the one taken off did, never less.
  me.fireflies = 100;
  assert.equal(t.room.applyUpgradeCard(0, { cell: 8 }), null);
  assert.equal(me.fireflies, 0);
  // Off the whole card, the first stone is free again.
  t.room.applyRemoveCardStone(0, { cell: 4 });
  t.room.applyRemoveCardStone(0, { cell: 8 });
  assert.equal(t.room.applyUpgradeCard(0, { cell: 3 }), null);
  assert.equal(me.fireflies, 0);
  t.close();
});

test("with an axis, a stone switches to that front and comes off only from its own front", () => {
  const t = table();
  const me = t.state.players[0];
  t.room.applyUpgradeCard(0, { cell: 4, axis: "base" });
  // Right click on the solid stone: to the pattern front; sent twice, it stays there.
  assert.equal(t.room.applyFlipCardStone(0, { cell: 4, axis: "pattern" }), null);
  assert.equal(me.card[4], CARD_PATTERN);
  assert.equal(t.room.applyFlipCardStone(0, { cell: 4, axis: "pattern" }), "");
  assert.equal(me.card[4], CARD_PATTERN);
  // A left-click removal doesn't take a pattern stone off; a right-click one does.
  assert.equal(t.room.applyRemoveCardStone(0, { cell: 4, axis: "base" }), "");
  assert.equal(me.card[4], CARD_PATTERN);
  assert.equal(t.room.applyRemoveCardStone(0, { cell: 4, axis: "pattern" }), null);
  assert.equal(me.card[4], 0);
  t.close();
});

test("an empty card can't be played", () => {
  const t = table();
  const seat = t.onTurn();
  assert.match(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 6, y: 6 } }), /empty/);
  assert.deepEqual(Array.from(t.state.players[seat].powerups), [STONE_CARD]);
  assert.equal(t.onTurn(), seat);
  t.close();
});

test("playing the card lands its stones on empty points only and leaves the rest alone", () => {
  const t = table();
  const seat = t.onTurn();
  const me = t.state.players[seat];
  const rival = t.state.players[t.offTurn()];
  me.card.clear();
  for (const c of [1, 2, 0, 0, 1, 0, 0, 0, 2]) me.card.push(c); // top-left, top, centre, bottom-right
  t.put(6, 5, stoneCode(rival.color, "base")); // under the card's top cell
  t.put(7, 7, DRIFTWOOD); // under its bottom-right

  assert.equal(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 6, y: 6 } }), null);
  assert.equal(t.at(6, 6), stoneCode(me.color, "base"));
  assert.equal(t.at(5, 5), stoneCode(me.color, "base"));
  assert.equal(t.at(6, 5), stoneCode(rival.color, "base"), "the rival stone is neither replaced nor taken");
  assert.equal(t.at(7, 7), DRIFTWOOD);
  assert.deepEqual(Array.from(me.powerups), []);
  assert.equal(me.card.length, 0);
  assert.notEqual(t.onTurn(), seat, "playing the card takes the turn");
  assert.equal(t.state.action.id, STONE_CARD);
  t.close();
});

test("the card lands off the edge only as far as the board goes", () => {
  const t = table();
  const seat = t.onTurn();
  const me = t.state.players[seat];
  me.card.clear();
  for (const c of [1, 1, 1, 1, 1, 1, 1, 1, 1]) me.card.push(c);
  assert.equal(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 0, y: 0 } }), null);
  const mine = Array.from(t.state.board as number[]).filter((c) => c === stoneCode(me.color, "base")).length;
  assert.equal(mine, 4);
  t.close();
});

test("a card that would land nothing is refused, and kept, and the turn stays", () => {
  const t = table();
  const seat = t.onTurn();
  t.state.players[seat].card[CARD_CENTRE] = CARD_BASE;
  t.put(4, 4, stoneCode(t.state.players[t.offTurn()].color, "base"));
  assert.match(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 4, y: 4 } }), /None of the card/);
  assert.deepEqual(Array.from(t.state.players[seat].powerups), [STONE_CARD]);
  assert.equal(t.onTurn(), seat);
  t.close();
});

test("the card's stones capture, and the captures are paid", () => {
  const t = table();
  const seat = t.onTurn();
  const me = t.state.players[seat];
  const rival = t.state.players.find((p: any) => p.color !== me.color && (p.color % 2) !== (me.color % 2));
  // A lone rival stone on the base front with three of our base stones around it.
  const rc = stoneCode(rival.color, "base");
  const mc = stoneCode(me.color, "base");
  t.put(5, 5, rc);
  t.put(4, 5, mc);
  t.put(6, 5, mc);
  t.put(5, 4, mc);
  const before = me.fireflies;
  // Centre on (5, 7): its top cell lands on (5, 6), the rival stone's last liberty.
  me.card.clear();
  for (const c of [0, 1, 0, 0, 1, 0, 0, 0, 0]) me.card.push(c);
  assert.equal(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 5, y: 7 } }), null);
  assert.equal(t.at(5, 5), 0);
  assert.equal(me.basePrisoners, 1);
  assert.equal(me.fireflies, before + 5);
  t.close();
});

// A ring of seven stones walled in from outside, on two liberties: the point
// inside it (5, 5) and the one at its top-left corner (4, 4).
const RING = [[5, 4], [6, 4], [6, 5], [6, 6], [5, 6], [4, 6], [4, 5]];
const RING_WALL = [[5, 3], [6, 3], [7, 4], [7, 5], [7, 6], [6, 7], [5, 7], [4, 7], [3, 6], [3, 5]];

test("a Kata stone that could not land gets another try once the card's other stones are down", () => {
  const t = table();
  const seat = t.onTurn();
  const me = t.state.players[seat];
  const rival = t.state.players.find((p: any) => (p.color % 2) !== (me.color % 2));
  const mc = stoneCode(me.color, "base");
  for (const [x, y] of RING) t.put(x, y, stoneCode(rival.color, "base"));
  for (const [x, y] of RING_WALL) t.put(x, y, mc);
  // Top-left and centre, centred inside the ring: the centre lands first by
  // the order and has no liberty there until the top-left stone is down.
  me.card.clear();
  for (const c of [1, 0, 0, 0, 1, 0, 0, 0, 0]) me.card.push(c);
  assert.equal(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 5, y: 5 } }), null);
  assert.equal(t.at(4, 4), mc);
  assert.equal(t.at(5, 5), mc, "the stone inside the ring landed on its second try");
  for (const [x, y] of RING) assert.equal(t.at(x, y), 0, `the ring stone on ${x},${y} is taken`);
  assert.equal(me.basePrisoners, 7);
  assert.match(t.state.lastEvent, /2 stones, captured 7/);
  t.close();
});

test("the card takes one of the hand's places", () => {
  const t = table(true); // debug room: rich, and the market is open at once
  const seat = t.onTurn();
  const me = t.state.players[seat];
  me.powerups.push("x1", "x2", "x3", "x4"); // stand-ins: the hand is now full
  const stall = t.state.market[0];
  assert.match(t.room.applyBuy(seat, stall.id), /hand only holds 5/);
  t.close();
});

// ---- bots -------------------------------------------------------------------------

function botView(over: Partial<BotView> = {}): BotView {
  return {
    board: new Array(81).fill(0),
    size: 9,
    color: 1,
    lastMove: null,
    fireflies: 0,
    rounds: 20,
    seats: 4,
    passes: 0,
    prisoners: { base: 0, pattern: 0 },
    powerups: [STONE_CARD],
    bought: [],
    shopAfter: 5,
    market: [],
    handLimit: 5,
    card: [0, 0, 0, 0, CARD_BASE, 0, 0, 0, 0],
    isWarded: () => false,
    lilyOwnerAt: () => 0,
    isBurning: () => false,
    ...over,
  };
}

test("every bot takes the free first stone, then adds by its purse habits: eager, careful, or never", () => {
  const rng = new Rng(7);
  const empty = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const style of [magpie(), heron(), reed()]) {
    assert.notEqual(chooseCardUpgrade(botView({ card: empty, fireflies: 0 }), style, rng), null, style.name);
  }
  assert.equal(chooseCardUpgrade(botView({ fireflies: 99 }), magpie(), rng), null);
  assert.notEqual(chooseCardUpgrade(botView({ fireflies: 100 }), magpie(), rng), null);
  // Atsumi is careful (itemBias < 0): it keeps as much again as the stone costs.
  assert.equal(chooseCardUpgrade(botView({ fireflies: 150 }), heron(), rng), null);
  assert.notEqual(chooseCardUpgrade(botView({ fireflies: 200 }), heron(), rng), null);
  // Honte never shops: it pays for nothing but its second Kata stone (tested below).
  assert.equal(chooseCardUpgrade(botView({ card: [CARD_BASE, 0, 0, 0, CARD_BASE, 0, 0, 0, 0], fireflies: 5000 }), reed(), rng), null);
});

test("a bot only ever adds its main (base) stone", () => {
  const t = table(true);
  const me = t.state.players[t.onTurn()];
  me.bot = true; // the others stay people: a table of nothing but bots closes itself
  t.room.botStyles.set(me.sessionId, magpie());
  for (const stall of t.state.market) stall.left = 0; // nothing to buy: the purse goes to the card
  me.fireflies = 230; // the free stone, then 100 + 125: three, so the card can still grow and is kept
  t.room.runBotTurn();
  const stones = Array.from(me.card as number[]).filter((c) => c !== 0);
  assert.equal(stones.length, 3);
  assert.ok(stones.every((c) => c === CARD_BASE));
  t.close();
});

test("a bot stops adding at 5 stones of 9", () => {
  assert.equal(BOT_CARD_STONES, 5);
  const rng = new Rng(3);
  const four = botView({ card: [1, 0, 1, 0, 1, 0, 0, 1, 0], fireflies: 5000 });
  assert.notEqual(chooseCardUpgrade(four, magpie(), rng), null);
  const five = botView({ card: [1, 0, 1, 0, 1, 0, 1, 1, 0], fireflies: 5000 });
  assert.equal(chooseCardUpgrade(five, magpie(), rng), null);
});

test("a bot keeps a card below 5 stones, and plays one with 5 where it pays", () => {
  const growing = botView({ card: [1, 0, 0, 0, 1, 0, 0, 0, 0] });
  assert.equal(planCard(growing, magpie()), null);
  const five = botView({ card: [1, 0, 1, 0, 1, 0, 1, 0, 1] });
  const plan = planCard(five, magpie());
  assert.ok(plan);
  // Five stones on an empty board: it goes where all five land.
  assert.ok(plan.target.x >= 1 && plan.target.x <= 7 && plan.target.y >= 1 && plan.target.y <= 7);
  // Once the table starts passing, even a growing card is played.
  assert.ok(planCard({ ...growing, passes: 1 }, magpie()));
});

test("a bot plays a Kata of two stones early when its shape does more than its stones would one turn at a time", () => {
  // Seven white stones in a ring, walled in by black, on two liberties: the
  // point inside the ring and the one at its top-left corner. One stone at a
  // time, white answers in between; the two together take the ring.
  const size = 9;
  const board: number[] = new Array(size * size).fill(0);
  const put = (code: number, points: number[][]) => {
    for (const [x, y] of points) board[boardIndex(size, x, y)] = code;
  };
  put(2, [[5, 4], [6, 4], [6, 5], [6, 6], [5, 6], [4, 6], [4, 5]]);
  put(1, [[5, 3], [6, 3], [7, 4], [7, 5], [7, 6], [6, 7], [5, 7], [4, 7], [3, 6], [3, 5]]);
  const corner = [0, 0, 0, 0, CARD_BASE, 0, 0, 0, CARD_BASE]; // the centre, and the point below and right of it
  const ring = botView({ board, card: corner });

  const plan = planCard(ring, magpie());
  assert.deepEqual(plan && plan.target, { x: 4, y: 4 });
  const action = chooseAction(ring, magpie(), new Rng(5));
  assert.deepEqual(action, { kind: "powerup", id: STONE_CARD, target: { x: 4, y: 4 } });

  // One stone is a move, not a shape: that card waits for its second.
  assert.equal(planCard(botView({ board, card: [0, 0, 0, 0, CARD_BASE, 0, 0, 0, 0] }), magpie()), null);
  // And two stones on open ground do nothing two moves would not: kept, to grow.
  assert.equal(planCard(botView({ card: corner }), magpie()), null);
});

test("a bot reads its Kata with the second try: centred inside a ring when that is how its shape lies", () => {
  const size = 9;
  const board: number[] = new Array(size * size).fill(0);
  for (const [x, y] of RING) board[boardIndex(size, x, y)] = 2;
  for (const [x, y] of RING_WALL) board[boardIndex(size, x, y)] = 1;
  const plan = planCard(botView({ board, card: [CARD_BASE, 0, 0, 0, CARD_BASE, 0, 0, 0, 0] }), magpie());
  assert.deepEqual(plan && plan.target, { x: 5, y: 5 });
});

test("Honte buys exactly the second Kata stone, and no third", () => {
  const rng = new Rng(11);
  const one = [0, 0, 0, 0, CARD_BASE, 0, 0, 0, 0];
  const two = [CARD_BASE, 0, 0, 0, CARD_BASE, 0, 0, 0, 0];
  assert.equal(chooseCardUpgrade(botView({ card: one, fireflies: 99 }), reed(), rng), null);
  assert.notEqual(chooseCardUpgrade(botView({ card: one, fireflies: 100 }), reed(), rng), null);
  assert.equal(chooseCardUpgrade(botView({ card: two, fireflies: 5000 }), reed(), rng), null);
});

test("no bot plays a Kata of one stone, ready or passing", () => {
  const one = [0, 0, 0, 0, CARD_BASE, 0, 0, 0, 0];
  for (const style of [magpie(), heron(), reed()]) {
    assert.equal(planCard(botView({ card: one }), style), null, style.name);
    assert.equal(planCard(botView({ card: one, passes: 2 }), style), null, style.name);
  }
});

test("Honte with two Kata stones plays them where they beat its best stone", () => {
  const size = 9;
  const board: number[] = new Array(size * size).fill(0);
  for (const [x, y] of RING) board[boardIndex(size, x, y)] = 2;
  for (const [x, y] of RING_WALL) board[boardIndex(size, x, y)] = 1;
  const plan = planCard(botView({ board, card: [CARD_BASE, 0, 0, 0, CARD_BASE, 0, 0, 0, 0] }), reed());
  assert.deepEqual(plan && plan.target, { x: 5, y: 5 });
});

test("a Honte table seat does not play its Kata on the first turn with one stone", () => {
  const t = table(true);
  const seat = t.onTurn();
  const me = t.state.players[seat];
  me.bot = true;
  t.room.botStyles.set(me.sessionId, reed());
  me.fireflies = 0;
  t.room.runBotTurn();
  assert.equal(me.powerups.includes(STONE_CARD), true, "the Kata is still in hand");
  assert.equal(me.card.filter((c: number) => c !== 0).length, 1);
  t.close();
});

// ---- snapshots ----------------------------------------------------------------------

test("a saved game with a field that no longer exists still restores", () => {
  const state = new GoState();
  state.handLimit = 5;
  restoreState(state, { retiredLimit: 7, size: 13, players: [], market: [], effects: [] });
  assert.equal(state.handLimit, 5);
  assert.equal((state as any).retiredLimit, undefined);
});

test("the card is called the Kata (型) in all the server says, and keeps its id stone_card", () => {
  assert.equal(STONE_CARD, "stone_card", "the id snapshots and saved games hold");
  assert.equal(STONE_CARD_NAME, "Kata");
  const t = table();
  const seat = t.onTurn();
  const me = t.state.players[seat];
  const said: string[] = [t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 6, y: 6 } })];
  said.push(t.room.applyUsePowerup(seat, { id: STONE_CARD }));
  assert.equal(t.room.applyUpgradeCard(seat, { cell: CARD_CENTRE, axis: "base" }), null);
  said.push(t.state.lastEvent);
  me.fireflies = 0;
  said.push(t.room.applyUpgradeCard(seat, { cell: 0, axis: "base" }));
  me.card.clear();
  for (let i = 0; i < 9; i++) me.card.push(CARD_BASE);
  me.fireflies = 1000;
  said.push(t.room.applyUpgradeCard(seat, { cell: 0, axis: "base" }) || "");
  assert.equal(t.room.applyUsePowerup(seat, { id: STONE_CARD, target: { x: 6, y: 6 } }), null);
  said.push(t.state.lastEvent);
  for (const text of said.filter(Boolean)) {
    assert.doesNotMatch(text, /Stone Card/, text);
  }
  assert.ok(said.filter((text) => /\bKata\b/.test(text)).length >= 4, said.join(" | "));
  t.close();
});

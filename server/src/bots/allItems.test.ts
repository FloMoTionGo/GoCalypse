import { test } from "node:test";
import assert from "node:assert/strict";
import { allPowerups } from "../powerups/definitions";
import { chooseBuy } from "./items";
import { BotView } from "./scoring";
import { recruitStyle } from "./styles";

// Every bot but Honte may shop from the whole Night Market (inbox of 2026-12-13, D8). What it prefers still comes
// first, in its own order; the rest of the fifteen items follow. How readily it spends a turn on one (itemBias) and
// Atsumi's reserve stay as they were: the bots still differ in habit, only no item is out of reach.

/** What each of the four bought before, in order: their own taste. Honte buys nothing, Ko already shopped the whole list. */
const OWN: Record<string, string[]> = {
  careful: ["lantern_ward", "fog", "lily_pad", "seedling", "driftwood", "ferry", "echo_chime"], // Atsumi
  pattern: ["driftwood", "turn_lantern", "twin_wick", "fog", "lantern_ward", "ferry"], // Moyo
  balanced: ["firefly_jar", "twin_wick", "skiff", "lantern_ward"], // Seme
  items: ["driftwood", "lily_pad", "seedling", "mist", "lantern_ward", "turn_lantern", "skiff", "stepping_stones", "echo_chime"], // Tenuki
};
const SHOPPERS = [...Object.keys(OWN), "shark"];
const EVERY_ITEM = () => allPowerups().map((p) => p.id);

function view(over: Partial<BotView> = {}): BotView {
  return {
    board: new Array(13 * 13).fill(0),
    size: 13,
    color: 1,
    lastMove: null,
    fireflies: 5000,
    rounds: 20,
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

test("all items: every bot but Honte may buy any item of the market, none twice, its own taste first in its own order, and Honte still none", () => {
  const every = EVERY_ITEM();
  assert.ok(every.length >= 15, `the registry has its ${every.length} items`);
  for (const id of SHOPPERS) {
    const list = recruitStyle(id)!.shopping;
    assert.equal(new Set(list).size, list.length, `${id} names no item twice`);
    assert.deepEqual([...list].sort(), [...every].sort(), `${id} may buy every item`);
  }
  for (const [id, own] of Object.entries(OWN)) {
    assert.deepEqual(recruitStyle(id)!.shopping.slice(0, own.length), own, `${recruitStyle(id)!.name}'s own taste comes first`);
  }
  assert.equal(recruitStyle("shark")!.shopping[0], "stepping_stones", "Ko's list is as it was");
  assert.deepEqual(recruitStyle("pure")!.shopping, [], "Honte never shops");
});

test("all items: a bot buys an item its old list did not name when none of its own is on sale, and its own when both are", () => {
  for (const [id, own] of Object.entries(OWN)) {
    const extra = EVERY_ITEM().find((item) => !own.includes(item) && item !== "bait")!;
    const style = recruitStyle(id)!;
    assert.equal(chooseBuy(view({ market: [{ id: extra, price: 10 }] }), style), extra, `${style.name} buys ${extra}`);
    const both = [{ id: extra, price: 10 }, { id: own[1], price: 10 }];
    assert.equal(chooseBuy(view({ market: both }), style), own[1], `${style.name} prefers ${own[1]} to ${extra}`);
  }
});

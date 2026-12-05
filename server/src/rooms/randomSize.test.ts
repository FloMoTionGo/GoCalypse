import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRoom } from "./room.testkit";
import { playMatch } from "../bots/selfplay";
import { heron, moth, oldToad, tanuki } from "../bots/styles";

// The "?" table (tasks/2026-11-28_lobby_sign): a create that asks for size 0 gets a board the
// server draws, 14 to 18 lines (between 13 and 19, neither of them). The listing keeps the 0 it
// was asked with, so everyone who picks "?" meets in one quick-join pool; the size drawn goes
// out in the listing's metadata for the home screen.

// Loaded per test, so each shows red on its own until the code is in.
const sizes = (): any => require("./sizes");
const tables = (): any => require("./tables");

test("random size: the draw gives 14, 15, 16, 17 or 18, each for a fifth of the dice", () => {
  const { randomSize } = sizes();
  assert.deepEqual([0, 0.19, 0.2, 0.39, 0.4, 0.6, 0.8, 0.999999].map((r) => randomSize(() => r)), [14, 14, 15, 15, 16, 17, 18, 18]);
});

test("random size: a room asked for size 0 has a board of 14 to 18 lines, not always the same", () => {
  const seen = new Set<number>();
  for (let i = 0; i < 60; i++) {
    const room = makeRoom({ size: 0 });
    const n = room.state.size;
    assert.ok(Number.isInteger(n) && n > 13 && n < 19, `a size between 13 and 19: ${n}`);
    assert.deepEqual([room.state.board.length, room.kos.size], [n * n, n]);
    seen.add(n);
  }
  assert.ok(seen.size >= 3, `sixty draws give several sizes: ${[...seen].sort().join(", ")}`);
});

test("random size: the tables of the random size are counted together under 0", () => {
  const { summarizeTables } = tables();
  const listing = (over: Record<string, unknown>) => ({ name: "go_custom", clients: 1, maxClients: 4, locked: false, private: false, ...over });
  const out = summarizeTables([listing({ size: 0, metadata: { size: 16 } }), listing({ size: 0, clients: 2, metadata: { size: 14 } }), listing({ size: 13 })]);
  assert.deepEqual(out, [
    { size: 0, scoring: "gocalypse", waiting: 3, tables: 2 },
    { size: 13, scoring: "gocalypse", waiting: 1, tables: 1 },
  ]);
});

test("random size: each lobby of the random size is listed with the size it drew, and one without a drawn size is left out", () => {
  const { listTables } = tables();
  const listing = (over: Record<string, unknown>) => ({ name: "go_custom", clients: 1, maxClients: 4, locked: false, private: false, createdAt: new Date(0).toISOString(), ...over });
  const out = listTables([
    listing({ roomId: "a", size: 0, metadata: { size: 16 } }),
    listing({ roomId: "b", size: 0, metadata: { size: 14, seats: ["p", "bot:pure", null, null] } }),
    listing({ roomId: "c", size: 0, metadata: { size: 21 } }),
    listing({ roomId: "d", size: 0 }),
    listing({ roomId: "e", size: 0, metadata: { size: "16" } }),
  ]);
  assert.deepEqual(out.map((t: any) => [t.roomId, t.size]), [["a", 16], ["b", 14]]);
  assert.deepEqual(out[1].seats, ["p", "bot:pure", null, null]);
});

// Nothing in the bots is tuned to one board size or needs a centre point: a whole game
// on an even board and on an odd one in between, to the end, with every seat moving.
test("random size: four bots play a whole game on a 14x14 and on a 17x17 board", () => {
  for (const size of [14, 17]) {
    const result: any = playMatch(7, [heron(), moth(), oldToad(), tanuki()], { size });
    assert.equal(result.finished, true, `${size}x${size}: the game ends by passes`);
    assert.ok(result.turns > size * 4, `${size}x${size}: a real game, ${result.turns} turns`);
  }
});

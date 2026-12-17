import { test } from "node:test";
import assert from "node:assert/strict";
// Read at run time: the name arrives with the feature, and the file has to compile before it.
const { botTableSettings } = require("./tables") as any;

// The table a bot opens (POST /api/v1/games) with no size or scoring named: both are drawn
// (tasks/2026-12-17_kick-bots).

test("bot tables: a size the bot does not name is drawn from every lobby size, the ? table included", () => {
  const sizes = [0, 0.2, 0.4, 0.6, 0.8, 0.999].map((r) => botTableSettings({}, () => r).size);
  assert.deepEqual(sizes, [9, 13, 19, 25, 0, 0]);
});

test("bot tables: a scoring the bot does not name is drawn from all three", () => {
  const scorings = [0, 0.34, 0.67, 0.999].map((r) => botTableSettings({}, () => r).scoring);
  assert.deepEqual(scorings, ["gocalypse", "japanese", "chinese", "chinese"]);
});

test("bot tables: a size or a scoring the bot does name is kept", () => {
  assert.deepEqual(botTableSettings({ size: 13 }, () => 0.999), { size: 13, scoring: "chinese" });
  assert.deepEqual(botTableSettings({ scoring: "japanese" }, () => 0), { size: 9, scoring: "japanese" });
  assert.deepEqual(botTableSettings({ size: 25, scoring: "gocalypse" }, () => 0), { size: 25, scoring: "gocalypse" });
});

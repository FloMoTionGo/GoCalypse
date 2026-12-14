import { test } from "node:test";
import assert from "node:assert/strict";

// rooms/tables.ts and a correspondence table an outside bot opened (tasks/2026-12-14_bot-opens-tables):
// no person sits at it, yet it is a table a visitor can sit down at, so GET /tables lists it under
// `slow` and counts the bot as the one waiting. Loaded at run time, like rooms/tables.test.ts.
function tables(): any {
  return require("./tables");
}

function listing(over: Record<string, unknown> = {}) {
  return { name: "go_corr", clients: 0, maxClients: 8, locked: false, private: false, size: 13, ...over };
}

const hosted = { seats: ["bot:outside", "bot:pure", "bot:shark", null] };

test("outside tables: a correspondence table an outside bot holds, with a seat free, is listed under slow with its seats", () => {
  const { listSlowTables } = tables();
  const out = listSlowTables([listing({ roomId: "h", metadata: hosted })]);
  assert.deepEqual(out, [{ roomId: "h", size: 13, scoring: "gocalypse", seats: ["bot:outside", "bot:pure", "bot:shark", null] }]);
});

test("outside tables: the outside bot counts as the one waiting there, so the home screen says someone waits at 13x13", () => {
  const { summarizeSlowTables } = tables();
  assert.deepEqual(summarizeSlowTables([listing({ roomId: "h", metadata: hosted }), listing({ roomId: "i", size: 9, metadata: hosted })]), [
    { size: 9, scoring: "gocalypse", waiting: 1, tables: 1 },
    { size: 13, scoring: "gocalypse", waiting: 1, tables: 1 },
  ]);
});

test("outside tables: a person at a table with the bot counts too, and a full, locked or private one is not offered", () => {
  const { listSlowTables, summarizeSlowTables } = tables();
  const withPerson = listing({ roomId: "p", metadata: { seats: ["bot:outside", "p", null, null] } });
  assert.deepEqual(summarizeSlowTables([withPerson]), [{ size: 13, scoring: "gocalypse", waiting: 2, tables: 1 }]);
  const full = listing({ roomId: "f", metadata: { seats: ["bot:outside", "bot:pure", "bot:shark", "p"] } });
  const locked = listing({ roomId: "l", locked: true, metadata: hosted });
  const priv = listing({ roomId: "q", private: true, metadata: hosted });
  assert.deepEqual(listSlowTables([full, locked, priv]), []);
});

test("outside tables: a table of server bots alone is nobody's, and stays off the list", () => {
  const { listSlowTables } = tables();
  assert.deepEqual(listSlowTables([listing({ roomId: "b", metadata: { seats: ["bot:pure", "bot:shark", null, null] } })]), []);
});

// The "This table" box at the top of How to play (inbox 2026-12-13, P4): the fixed facts of the table, read from the
// synced state alone so every client says the same. P.tableFacts(state, { debug }) returns rows { id, label, value }
// in the order the box shows them; the DOM is in tests/gui/thistable.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { P } = loadWeb();

const table = (fields = {}) => ({
  size: 13,
  scoring: "gocalypse",
  pace: "live",
  private: false,
  shopAfter: 5,
  handLimit: 5,
  storm: { every: 20 },
  river: { every: 5 },
  players: [{ bot: false }, { bot: true }, { bot: true }, { bot: true }],
  ...fields,
});
const facts = (state, opts) => Object.fromEntries(P.tableFacts(state, opts).map((f) => [f.id, f.value]));
const ids = (state, opts) => P.tableFacts(state, opts).map((f) => f.id);

test("this table: a 13x13 GoCalypse table with bots lists its size, scoring, cap, pace, access, bot pace and the night's settings in that order", () => {
  assert.deepEqual(ids(table()), ["board", "scoring", "prisoners", "pace", "access", "bots", "market", "storm", "river", "hand"]);
  assert.deepEqual(facts(table()), {
    board: "13×13",
    scoring: "GoCalypse",
    prisoners: "count up to the territory",
    pace: "Live",
    access: "Anyone, by quick join",
    bots: "10 seconds a move",
    market: "opens in round 6",
    storm: "a roll every 20 turns",
    river: "a roll every 5 turns",
    hand: "5 cards",
  });
});

test("this table: every row has a label to read, not only an id", () => {
  for (const row of P.tableFacts(table())) assert.ok(row.label && row.label.length > 2, `${row.id} has a label`);
  assert.deepEqual(P.tableFacts(table()).slice(0, 3).map((r) => r.label), ["Board", "Scoring", "Prisoners"]);
});

test("this table: the prisoner cap follows the scoring way and the size", () => {
  const prisoners = (scoring, size) => facts(table({ scoring, size })).prisoners;
  assert.equal(prisoners("gocalypse", 9), "count up to the territory", "GoCalypse caps at every size");
  assert.equal(prisoners("gocalypse", 25), "count up to the territory");
  assert.equal(prisoners("japanese", 13), "count up to the territory", "Japanese caps above 9x9");
  assert.equal(prisoners("japanese", 19), "count up to the territory");
  assert.equal(prisoners("japanese", 9), "every prisoner counts", "Japanese on 9x9 counts them all");
  assert.equal(prisoners("chinese", 13), "don't count: the stones on the board do");
});

test("this table: a 9x9 table is pure Go and says the night's extras are none, in one row", () => {
  const nine = table({ size: 9, scoring: "japanese", players: [{ bot: false }] });
  assert.deepEqual(ids(nine), ["board", "scoring", "prisoners", "pace", "access", "extras"]);
  assert.equal(facts(nine).board, "9×9");
  assert.equal(facts(nine).extras, "none: pure Go, no Night Market, Kata, haiku, storm or river");
});

test("this table: a correspondence table keeps seats, a private one is reached by its link", () => {
  const f = facts(table({ pace: "correspondence", private: true }));
  assert.equal(f.pace, "Correspondence: your seat is kept");
  assert.equal(f.access, "Invited players, by the table's link");
});

test("this table: the bots row is there only while a bot is seated, and a debug table's bots are quick", () => {
  assert.ok(!ids(table({ players: [{ bot: false }, { bot: false }] })).includes("bots"), "no bot, no row");
  assert.equal(facts(table(), { debug: true }).bots, "0.7 to 1.4 seconds a move");
  assert.equal(facts(table({ players: [{ bot: false }, { bot: true }] })).bots, "10 seconds a move");
});

test("this table: the night's numbers are the table's own, not the defaults", () => {
  const f = facts(table({ size: 19, shopAfter: 3, handLimit: 4, storm: { every: 12 }, river: { every: 7 } }));
  assert.equal(f.market, "opens in round 4");
  assert.equal(f.storm, "a roll every 12 turns");
  assert.equal(f.river, "a roll every 7 turns");
  assert.equal(f.hand, "4 cards");
});

test("this table: a state from an old server without the newer fields still reads as a live, open GoCalypse table", () => {
  const old = { size: 13, players: [], storm: { every: 20 }, river: { every: 5 }, shopAfter: 5, handLimit: 5 };
  const f = facts(old);
  assert.equal(f.scoring, "GoCalypse");
  assert.equal(f.pace, "Live");
  assert.equal(f.access, "Anyone, by quick join");
});

test("this table: a table whose bots move at once says instant moves in the bots row, a debug table too, and the other pace keeps its words", () => {
  assert.equal(facts(table({ botPace: "instant" })).bots, "instant moves");
  assert.equal(facts(table({ botPace: "instant" }), { debug: true }).bots, "instant moves");
  assert.equal(facts(table({ botPace: "think" })).bots, "10 seconds a move");
  assert.equal(facts(table({ botPace: "think" }), { debug: true }).bots, "0.7 to 1.4 seconds a move");
  assert.equal(facts(table({ botPace: undefined })).bots, "10 seconds a move", "an older server sends no botPace: the wait");
  assert.deepEqual(ids(table({ botPace: "instant" })), ids(table()), "the same rows in the same order");
});

test("this table: every row belongs to a group, the game, the table or the night, and a group's rows sit together", () => {
  const groups = (state) => P.tableFacts(state).map((r) => r.group);
  assert.deepEqual(groups(table()), ["game", "game", "game", "table", "table", "table", "night", "night", "night", "night"]);
  const nine = table({ size: 9, scoring: "japanese", players: [{ bot: false }] });
  assert.deepEqual(groups(nine), ["game", "game", "game", "table", "table", "night"], "the extras row is the night's");
  assert.deepEqual(groups(table({ players: [{ bot: false }] })), ["game", "game", "game", "table", "table", "night", "night", "night", "night"], "no bots, no bots row");
});

// The waiting room's seat list (inbox 2026-12-13, P6b/P6c): P.roomSeats(state, sessionId) gives one row per
// colour, 1 to 4, which is the turn order: who sits there (a person, a bot, or no one), whether it is this
// player and whether it is the host. The DOM is in tests/gui/waitingpanel.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { P } = loadWeb();

const person = (sessionId, name, color) => ({ sessionId, name, color, bot: false });
const bot = (name, color) => ({ sessionId: `bot:${color}`, name, color, bot: true });
const table = (players, fields = {}) => ({ hasHost: true, status: "waiting", players, ...fields });

test("room seats: one row per colour in turn order, whoever joined first, with the seats nobody holds open", () => {
  const rows = P.roomSeats(table([person("a", "Ann", 3), bot("Honte", 1)]), "a");
  assert.deepEqual(rows.map((r) => r.color), [1, 2, 3, 4]);
  assert.deepEqual(rows.map((r) => r.kind), ["bot", "open", "person", "open"]);
  assert.deepEqual(rows.map((r) => r.name), ["Honte", "", "Ann", ""]);
});

test("room seats: the row of this player says so, and the host's row says so", () => {
  const players = [person("a", "Ann", 2), person("b", "Bo", 4)];
  const asBo = P.roomSeats(table(players), "b");
  assert.deepEqual(asBo.filter((r) => r.you).map((r) => r.name), ["Bo"]);
  assert.deepEqual(asBo.filter((r) => r.host).map((r) => r.name), ["Ann"], "the first person seated hosts, wherever they sit");
  const asAnn = P.roomSeats(table(players), "a");
  assert.deepEqual(asAnn.filter((r) => r.you && r.host).map((r) => r.name), ["Ann"]);
});

test("room seats: a bot is never the host or this player, and two of a kind keep their numbers", () => {
  const rows = P.roomSeats(table([bot("Honte", 1), bot("Honte 2", 2), person("a", "Ann", 3)]), "a");
  assert.deepEqual(rows.filter((r) => r.kind === "bot").map((r) => [r.name, r.you, r.host]), [["Honte", false, false], ["Honte 2", false, false]]);
});

test("room seats: a table without a host has no waiting room, so no rows to show", () => {
  assert.deepEqual(P.roomSeats(table([person("a", "Ann", 1)], { hasHost: false }), "a"), []);
  assert.deepEqual(P.roomSeats(table([person("a", "Ann", 1)], { status: "playing" }), "a"), []);
});

test("room seats: P.botKind finds which kind a seated bot is from its name, numbered or not", () => {
  assert.equal(P.botKind("Honte"), "pure");
  assert.equal(P.botKind("Honte 2"), "pure");
  assert.equal(P.botKind("Ko"), "shark");
  assert.equal(P.botKind("Atsumi 3"), "careful");
  assert.equal(P.botKind("Someone"), null);
});

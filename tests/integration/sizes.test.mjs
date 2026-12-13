// 19x19 and 25x25 tables over real sockets (ideas.md §11.10): Quick join only
// finds a waiting table of the size asked for, and a table is the size it was made.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, startServer, until } from "../lib/harness.mjs";

const { Client } = colyseus();
let server;
const open = [];
before(async () => (server = await startServer()));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

const join = async (options) => {
  const room = await new Client(server.ws).joinOrCreate("go_custom", options);
  open.push(room);
  await until(() => room.state.size > 0, 5000, "the first state");
  return room;
};

test("sizes over the wire: a 19x19 join doesn't sit down at a waiting 13x13 table, and a 13x13 one does", async () => {
  const small = await join({ name: "Thirteen", size: 13 });
  const big = await join({ name: "Nineteen", size: 19 });
  assert.notEqual(big.roomId, small.roomId, "a table of its own size");
  assert.equal(big.state.size, 19);
  assert.equal(big.state.seen.length, 361);
  const again = await join({ name: "Another13", size: 13 });
  assert.equal(again.roomId, small.roomId, "the waiting 13x13 table");
  assert.equal(small.state.size, 13);
});

test("sizes over the wire: a 25x25 table is made for a 25x25 join", async () => {
  const room = await join({ name: "TwentyFive", size: 25 });
  assert.equal(room.state.size, 25);
  assert.equal(room.state.seen.length, 625);
});

// The "?" table (tasks/2026-11-28_lobby_sign): size 0 asks the server to draw the board, 14 to 18 lines.
test("sizes over the wire: two joins for the random size sit down at one table of 14 to 18 lines, which GET /tables counts under 0 and lists with the size drawn", async () => {
  const first = await join({ name: "Dice", size: 0 });
  const n = first.state.size;
  assert.ok(Number.isInteger(n) && n > 13 && n < 19, `a size between 13 and 19: ${n}`);
  assert.equal(first.state.seen.length, n * n);
  const second = await join({ name: "MoreDice", size: 0 });
  assert.equal(second.roomId, first.roomId, "the waiting random table, whatever size it drew");
  const fixed = await join({ name: "Fifteen", size: 15 });
  assert.notEqual(fixed.roomId, first.roomId, "nobody names a size in between themselves");
  assert.equal(fixed.state.size, 13, "such an ask is the 13x13 everyone knows");
  let body;
  await until(async () => {
    body = await (await fetch(`${server.http}/tables`)).json();
    return body.rooms.some((t) => t.roomId === first.roomId && t.size === n);
  }, 5000, "the random table to be listed with its size");
  assert.deepEqual(body.tables.find((t) => t.size === 0), { size: 0, scoring: "gocalypse", waiting: 2, tables: 1 });
});

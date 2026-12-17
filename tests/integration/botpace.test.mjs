// The bots' pace switch over a real server (2026-12-17): the table's creator sends setBotPace, the new pace is synced
// to everyone at the table, anyone else is refused, and the bots really answer faster. The test server's bots wait
// 0.7 s a move (BOT_THINK_MS in tests/lib/harness.mjs), so three bots take about 2 s between two turns of the creator.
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

const key = () => `botpace-${Math.random().toString(36).slice(2)}`;
const myTurn = (room) => room.state.status === "playing" && room.state.players[room.state.turnIndex].sessionId === room.sessionId;

/** The creator passes and waits for the turn to come back round the three bots: how long that took, in ms. */
async function aRound(host) {
  await until(() => myTurn(host), 10000, "the creator's turn");
  const since = Date.now();
  host.send("pass");
  await until(() => !myTurn(host), 5000, "the turn to leave the creator");
  await until(() => myTurn(host), 10000, "the turn back at the creator");
  return Date.now() - since;
}

test("bot pace over the wire: the creator switches the bots to instant and back, everyone at the table sees it, and the bots answer faster", async () => {
  const host = await new Client(server.ws).create("go_custom", { name: "Host", playerKey: key(), size: 9 });
  open.push(host);
  await until(() => host.state.botPace !== undefined, 3000, "the table's state to arrive");
  assert.equal(host.state.botPace, "think", "a new table's bots think");
  host.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => host.state.status === "playing", 8000, "the game to start");

  const thinking = await aRound(host);
  assert.ok(thinking >= 1800, `three bots at 0.7 s each take their time: ${thinking} ms`);

  host.send("setBotPace", { pace: "instant" });
  await until(() => host.state.botPace === "instant", 3000, "the switch to reach the creator");
  const instant = await aRound(host);
  assert.ok(instant < 1500, `at instant the three bots are done at once: ${instant} ms`);

  host.send("setBotPace", { pace: "think" });
  await until(() => host.state.botPace === "think", 3000, "the switch back");
  const again = await aRound(host);
  assert.ok(again >= 1800, `and the wait is back: ${again} ms`);
});

test("bot pace over the wire: a guest at the table cannot change it, and sees the creator's change", async () => {
  const host = await new Client(server.ws).create("go_custom", { name: "Host", playerKey: key(), size: 9 });
  open.push(host);
  host.send("addBots", { ids: ["pure", "pure"] });
  await until(() => host.state.players.length === 3, 5000, "two bots at the table");
  const guest = await new Client(server.ws).joinById(host.roomId, { name: "Guest", playerKey: key() });
  open.push(guest);
  const notices = [];
  guest.onMessage("notice", (text) => notices.push(String(text)));
  await until(() => guest.state.status === "playing", 8000, "the game to start");

  guest.send("setBotPace", { pace: "instant" });
  await until(() => notices.length > 0, 3000, "the guest to be told");
  assert.equal(host.state.botPace, "think", "nothing changed");
  assert.equal(guest.state.botPace, "think");

  host.send("setBotPace", { pace: "instant" });
  await until(() => guest.state.botPace === "instant", 3000, "the guest to see the creator's switch");
});

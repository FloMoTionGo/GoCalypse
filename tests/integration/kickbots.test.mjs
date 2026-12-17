// Kicking bots and the seat that opens (tasks/2026-12-17_kick-bots), over a real server: the creator sends a
// bot away in the first rounds, GET /tables lists the running table again, and a newcomer sits down in it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";

const { Client } = colyseus();
const dataDir = tempDir("kickbots");
let server;
const open = [];

const made = spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), "create", "ClaudeGoing"], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const token = made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];

const call = async (method, url, body) => {
  const res = await fetch(`${server.http}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => undefined) };
};
const tables = async () => (await fetch(`${server.http}/tables`)).json();
const key = () => `kickbots-${Math.random().toString(36).slice(2)}`;
const seatOf = (room, color) => Array.from(room.state.players).find((p) => p.color === color);

before(async () => (server = await startServer({ dataDir })));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("kick bots over the wire: the home screen lists the running table again, and a newcomer takes the open seat", async () => {
  const host = await new Client(server.ws).create("go_custom", { name: "Host", playerKey: key(), size: 13 });
  open.push(host);
  host.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => host.state.status === "playing", 8000, "the game to start");
  const listed = async () => (await tables()).rooms.find((r) => r.roomId === host.roomId);
  assert.equal(await listed(), undefined, "a running table is not listed");
  const color = Array.from(host.state.players).find((p) => p.bot).color;

  host.send("kickOutside", { color });
  await until(() => seatOf(host, color).name === "Open seat", 5000, "the seat to open");
  await until(async () => (await listed())?.seats[color - 1] === null, 8000, "the table on the home screen");

  const late = await new Client(server.ws).joinById(host.roomId, { name: "Late", playerKey: key() });
  open.push(late);
  await until(() => seatOf(host, color).name === "Late", 5000, "the newcomer in the seat");
  assert.equal(seatOf(late, color).sessionId, late.sessionId);
  await until(async () => (await listed()) === undefined, 8000, "the full table off the home screen");
});

test("kick bots over HTTP: at a table ClaudeGoing opened, the visitor sends it away and the seat is listed under slow", async () => {
  const table = await call("POST", "/games", { size: 13, scoring: "gocalypse", bots: 2 });
  assert.equal(table.status, 201, JSON.stringify(table.body));
  const visitor = await new Client(server.ws).joinById(table.body.id, { name: "Visitor", playerKey: key() });
  open.push(visitor);
  await until(() => visitor.state.status === "playing", 8000, "the game to start");
  const bot = Array.from(visitor.state.players).find((p) => p.name === "ClaudeGoing");

  visitor.send("kickOutside", { color: bot.color });
  await until(() => seatOf(visitor, bot.color).name === "Open seat", 5000, "the seat to open");
  await until(async () => (await tables()).slow.rooms.find((r) => r.roomId === table.body.id)?.seats[bot.color - 1] === null, 8000, "the islet back");
  assert.equal((await call("GET", `/games/${table.body.id}`)).status, 404, "ClaudeGoing has no seat there");
});

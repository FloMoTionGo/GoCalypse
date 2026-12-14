// An outside bot joins a table a player opened (tasks/2026-12-14_bot-joins-tables), over a real server:
// a PUBLIC correspondence table with a person at it is on the home screen's list, the bot sits down at it
// over POST /api/v1/games/<id>/join, and the table's creator (the first person seated) can send it away
// with the page's "kickOutside" message, after which it cannot sit down there again. The token is minted
// the only way there is, the tool on the data folder; the people join the way the page does.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until, wait } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";

const { Client } = colyseus();
const dataDir = tempDir("botjoins");
let server;
const open = [];

const tool = (...args) => spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), ...args], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
const mint = (name) => {
  const made = tool("create", name);
  assert.equal(made.status, 0, made.stderr);
  return made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];
};
const tokens = { Joiner: mint("Joiner"), Other: mint("Other") };

const call = async (token, method, url, body) => {
  const res = await fetch(`${server.http}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => undefined) };
};
const tables = async () => (await fetch(`${server.http}/tables`)).json();
const key = () => `botjoins-${Math.random().toString(36).slice(2)}`;
const outsideSeat = (room) => [...room.state.players].find((p) => p.sessionId.startsWith("api:"));

/** A player's public correspondence table, as "Play by correspondence" opens one. */
async function opened(name = "Creator") {
  const room = await new Client(server.ws).create("go_corr", { name, playerKey: key(), size: 13, scoring: "gocalypse" });
  open.push(room);
  await until(() => room.state.players.length === 1, 5000, "the creator's seat");
  return room;
}
async function sitAt(room, name) {
  const guest = await new Client(server.ws).joinById(room.roomId, { name, playerKey: key() });
  open.push(guest);
  await until(() => guest.state.players.length >= 2, 5000, `${name}'s seat`);
  return guest;
}
const listed = async (roomId) => (await tables()).slow.rooms.find((r) => r.roomId === roomId);

before(async () => (server = await startServer({ dataDir })));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("bot joins over HTTP: a player's public table is on the home screen's list, and the bot sits down at it, not as a table it opened", async () => {
  const creator = await opened();
  await until(async () => !!(await listed(creator.roomId)), 8000, "the table on the river");
  const lobby = await listed(creator.roomId);
  assert.deepEqual(lobby.seats.filter((s) => s === "p").length, 1);
  assert.equal(lobby.seats.filter((s) => s === null).length, 3);

  const res = await call(tokens.Joiner, "POST", `/games/${creator.roomId}/join`);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.private, false);
  assert.equal(res.body.opened, false, "it joined this table, it did not open it");
  assert.deepEqual(res.body.players.map((p) => p.kind).sort(), ["outside_bot", "person"]);
  await until(() => !!outsideSeat(creator), 5000, "the bot's seat to reach the creator's page");
  assert.equal(outsideSeat(creator).name, "Joiner");
  await until(async () => (await listed(creator.roomId))?.seats.includes("bot:outside"), 8000, "the islet to show the outside bot");
  assert.equal((await listed(creator.roomId)).seats.filter((s) => s === null).length, 2, "two seats are still free for people");

  const mine = await call(tokens.Joiner, "GET", "/games");
  const row = mine.body.find((g) => g.id === creator.roomId);
  assert.ok(row, JSON.stringify(mine.body));
  assert.equal(row.opened, false);
  assert.equal(row.private, false);
});

test("bot joins over HTTP: a table the bot opened says so, in the list and in its view", async () => {
  const res = await call(tokens.Other, "POST", "/games", { bots: 2 });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.opened, true);
  const mine = await call(tokens.Other, "GET", "/games");
  assert.equal(mine.body.find((g) => g.id === res.body.id).opened, true);
  const view = await call(tokens.Other, "GET", `/games/${res.body.id}`);
  assert.equal(view.body.opened, true);
});

test("bot joins over HTTP: the creator sends the bot away, the seat is free again, and the bot is told 404 for the table and 403 kicked if it tries again", async () => {
  const creator = await opened("Boss");
  const res = await call(tokens.Joiner, "POST", `/games/${creator.roomId}/join`);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await until(() => !!outsideSeat(creator), 5000, "the bot's seat");
  creator.send("kickOutside", { color: outsideSeat(creator).color });
  await until(() => !outsideSeat(creator), 5000, "the bot to be sent away");
  assert.equal(creator.state.players.length, 1, "the creator stays");
  assert.match(creator.state.lastEvent, /Joiner was sent away/);

  const view = await call(tokens.Joiner, "GET", `/games/${creator.roomId}`);
  assert.equal(view.status, 404, "it has no seat there any more");
  const again = await call(tokens.Joiner, "POST", `/games/${creator.roomId}/join`);
  assert.equal(again.status, 403, JSON.stringify(again.body));
  assert.equal(again.body.error, "kicked");
  await until(async () => !(await listed(creator.roomId))?.seats.includes("bot:outside"), 8000, "the islet to lose the outside bot");

  const other = await call(tokens.Other, "POST", `/games/${creator.roomId}/join`);
  assert.equal(other.status, 201, "another bot is not the one sent away");
});

test("bot joins over HTTP: only the creator can send the bot away, a guest's request is ignored, and once the creator leaves the guest can", async () => {
  const creator = await opened("Chief");
  const guest = await sitAt(creator, "Guest");
  const res = await call(tokens.Joiner, "POST", `/games/${creator.roomId}/join`);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await until(() => !!outsideSeat(guest), 5000, "the bot's seat on the guest's page");
  guest.send("kickOutside", { color: outsideSeat(guest).color });
  await wait(800);
  assert.ok(outsideSeat(creator), "a guest cannot send the bot away");
  assert.equal((await call(tokens.Joiner, "GET", `/games/${creator.roomId}`)).status, 200);

  creator.send("giveUpSeat");
  await until(() => guest.state.players.length === 2, 5000, "the creator's seat to be free");
  guest.send("kickOutside", { color: outsideSeat(guest).color });
  await until(() => !outsideSeat(guest), 5000, "the bot to be sent away by the next person");
  assert.equal((await call(tokens.Joiner, "GET", `/games/${creator.roomId}`)).status, 404);
});

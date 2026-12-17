// A bot opens its own table (tasks/2026-12-14_bot-opens-tables), over a real server: POST /api/v1/games
// makes a public correspondence table with two different server bots beside the bot and a seat free; the
// home screen lists it, a visitor who finds it sits down, and the fourth seat starts the game. The token
// is minted the only way there is, the tool on the data folder; the visitor joins the way the page does.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until, wait } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";

const { Client } = colyseus();
const dataDir = tempDir("botopens");
let server;
const open = [];

const tool = (...args) => spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), ...args], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
const mint = (name) => {
  const made = tool("create", name);
  assert.equal(made.status, 0, made.stderr);
  return made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];
};
const tokens = { Opener: mint("Opener"), Capped: mint("Capped"), Quick: mint("Quick"), Dice1: mint("Dice1"), Dice2: mint("Dice2"), Qmark: mint("Qmark") };

const call = async (token, method, url, body) => {
  const res = await fetch(`${server.http}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => undefined) };
};
const tables = async () => (await fetch(`${server.http}/tables`)).json();
const key = () => `botopens-${Math.random().toString(36).slice(2)}`;
const kinds = (game) => game.players.map((p) => p.kind).sort();

before(async () => (server = await startServer({ dataDir })));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

let first;

test("bot opens over HTTP: POST /games opens a public correspondence table with two different server bots and a free seat, and the home screen lists it under slow", async () => {
  const res = await call(tokens.Opener, "POST", "/games", { size: 13, scoring: "gocalypse" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  first = res.body;
  assert.equal(first.status, "waiting");
  assert.equal(first.private, false);
  assert.equal(first.pace, "correspondence");
  assert.equal(first.size, 13);
  assert.deepEqual(kinds(first), ["bot", "bot", "outside_bot"]);
  const names = first.players.filter((p) => p.kind === "bot").map((p) => p.name);
  assert.equal(new Set(names).size, 2, `two different bots: ${names}`);

  const home = await tables();
  const lobby = home.slow.rooms.find((r) => r.roomId === first.id);
  assert.ok(lobby, `the table is on the river: ${JSON.stringify(home.slow)}`);
  assert.equal(lobby.seats.filter((s) => s === null).length, 1);
  assert.equal(lobby.seats.filter((s) => s === "bot:outside").length, 1);
  const bots = lobby.seats.filter((s) => typeof s === "string" && s.startsWith("bot:") && s !== "bot:outside");
  assert.equal(new Set(bots).size, 2);
  assert.ok(home.slow.tables.some((t) => t.size === 13 && t.scoring === "gocalypse" && t.waiting >= 1), JSON.stringify(home.slow.tables));
  assert.ok(!home.rooms.some((r) => r.roomId === first.id), "it is not a live table");
  const mine = await call(tokens.Opener, "GET", "/games");
  assert.ok(mine.body.some((g) => g.id === first.id && g.status === "waiting"));
});

test("bot opens over HTTP: a visitor sits down at the free seat, the game starts, and the bot plays on when its turn comes", async () => {
  const visitor = await new Client(server.ws).joinById(first.id, { name: "Visitor", playerKey: key() });
  open.push(visitor);
  await until(() => visitor.state.status === "playing", 8000, "the game to start at the fourth seat");
  const view = await call(tokens.Opener, "GET", `/games/${first.id}`);
  assert.equal(view.body.status, "playing");
  assert.deepEqual(kinds(view.body), ["bot", "bot", "outside_bot", "person"]);

  let played = false;
  for (let i = 0; i < 80 && !played; i++) {
    const g = await call(tokens.Opener, "GET", `/games/${first.id}`);
    if (g.body.yourTurn) {
      const move = await call(tokens.Opener, "POST", `/games/${first.id}/moves`, { action: "pass" });
      assert.equal(move.status, 200, JSON.stringify(move.body));
      played = true;
    } else if (visitor.state.players[visitor.state.turnIndex]?.sessionId === visitor.sessionId) {
      visitor.send("pass");
    }
    if (!played) await wait(250);
  }
  assert.ok(played, "the bot got its turn");
});

test("bot opens over HTTP: Play by correspondence, a quick join, lands a visitor at a table a bot opened", async () => {
  const table = await call(tokens.Quick, "POST", "/games", { size: 13, scoring: "gocalypse", bots: 2 });
  assert.equal(table.status, 201, JSON.stringify(table.body));
  const visitor = await new Client(server.ws).joinOrCreate("go_corr", { name: "Wanderer", playerKey: key(), size: 13, scoring: "gocalypse" });
  open.push(visitor);
  assert.equal(visitor.roomId, table.body.id, "the quick join found the bot's table, not a new one");
  await until(() => visitor.state.status === "playing", 8000, "the game to start");
});

test("bot opens over HTTP: a bot keeps four tables of its own waiting, the fifth is refused, and giving one up closes it and makes room", async () => {
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const res = await call(tokens.Capped, "POST", "/games", { size: 9, bots: 2 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ids.push(res.body.id);
  }
  const fifth = await call(tokens.Capped, "POST", "/games", { size: 9 });
  assert.equal(fifth.status, 409);
  assert.equal(fifth.body.error, "too_many_open");

  const gone = await call(tokens.Capped, "POST", `/games/${ids[0]}/moves`, { action: "resign" });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  await until(async () => !(await tables()).slow.rooms.some((r) => r.roomId === ids[0]), 8000, "the given-up table to leave the river");
  const again = await call(tokens.Capped, "POST", "/games", { size: 9 });
  assert.equal(again.status, 201, JSON.stringify(again.body));
});

test("bot opens over HTTP: a size or a count the lobby does not offer is 400 and opens no table", async () => {
  const before = (await tables()).slow.rooms.length;
  for (const body of [{ size: 4 }, { bots: 3 }, { scoring: "korean" }, { private: true }]) {
    const res = await call(tokens.Quick, "POST", "/games", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, "bad_request");
  }
  assert.equal((await tables()).slow.rooms.length, before);
});

// Before the test that draws tables: those can land in the ? pool with the same scoring, and the quick join
// would then find one of them. Here the pool holds this table alone.
test('bot opens over HTTP: size "?" opens a ? table, a board of 14 to 18, and a visitor who picks ? finds it', async () => {
  const table = await call(tokens.Qmark, "POST", "/games", { size: "?", scoring: "japanese", bots: 2 });
  assert.equal(table.status, 201, JSON.stringify(table.body));
  assert.ok(table.body.size >= 14 && table.body.size <= 18, `the server drew a ? board: ${table.body.size}`);
  assert.equal(table.body.scoring, "japanese");
  const visitor = await new Client(server.ws).joinOrCreate("go_corr", { name: "Drifter", playerKey: key(), size: 0, scoring: "japanese" });
  open.push(visitor);
  assert.equal(visitor.roomId, table.body.id, "a quick join at ? finds the bot's table, not a new one");
});

test("bot opens over HTTP: with nothing named, the board size and the scoring are drawn", async () => {
  const drawn = [];
  for (const token of [tokens.Dice1, tokens.Dice2]) {
    for (let i = 0; i < 4; i++) {
      const res = await call(token, "POST", "/games");
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok([9, 13, 14, 15, 16, 17, 18, 19, 25].includes(res.body.size), `a lobby size: ${res.body.size}`);
      assert.ok(["gocalypse", "japanese", "chinese"].includes(res.body.scoring), res.body.scoring);
      drawn.push(`${res.body.size}/${res.body.scoring}`);
    }
  }
  assert.ok(new Set(drawn).size > 1, `not the same table eight times: ${drawn}`);
});

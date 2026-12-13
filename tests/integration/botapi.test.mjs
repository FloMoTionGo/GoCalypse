// The bot API over a real server (tasks/2026-12-01_bot-api): a program with a token plays at a
// private correspondence table over plain HTTP, next to people on the Colyseus websocket. The
// token is minted the only way there is, the tool on the data folder; the people join the way the
// page does.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until, wait } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";

const { Client } = colyseus();
const dataDir = tempDir("botapi");
let server;
const open = [];

const TOKEN = /gcb_[A-Za-z0-9_-]{43}/;
const tool = (...args) => spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), ...args], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
const mint = (name) => {
  const made = tool("create", name);
  assert.equal(made.status, 0, made.stderr);
  return made.stdout.match(TOKEN)[0];
};
const tokens = { ClaudeGoing: mint("ClaudeGoing"), Second: mint("Second"), Burst: mint("Burst") };

const api = (token, method, url, body, headers = {}) =>
  fetch(`${server.http}/api/v1${url}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (res) => ({ status: res.status, headers: res.headers, body: await res.json().catch(() => undefined) });
const call = async (token, method, url, body, headers) => json(await api(token, method, url, body, headers));
const key = () => `botapi-${Math.random().toString(36).slice(2)}`;

/** A person's seat at a private correspondence table, as the page makes one. */
async function opener(opts = {}) {
  const room = await new Client(server.ws).create("go_corr", { name: "Host", playerKey: key(), size: 9, private: true, ...opts });
  open.push(room);
  await until(() => room.state.players.length === 1, 5000, "the host's seat");
  return room;
}
async function sitAt(room, name) {
  const guest = await new Client(server.ws).joinById(room.roomId, { name, playerKey: key() });
  open.push(guest);
  await until(() => guest.state.players.length >= 2, 5000, `${name}'s seat`);
  return guest;
}
const seatOf = (room, sessionId) => room.state.players.find((p) => p.sessionId === sessionId);
const stateIs = (room, status) => until(() => room.state.status === status, 5000, `the table to be ${status}`);

before(async () => (server = await startServer({ dataDir })));
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("bot api over HTTP: no token, a wrong token and a disabled one are refused alike, and the API grants no browser from another site anything", async () => {
  const none = await call(null, "GET", "/me");
  const wrong = await call(`gcb_${"A".repeat(43)}`, "GET", "/me");
  assert.deepEqual([none.status, wrong.status], [401, 401]);
  assert.deepEqual(none.body, wrong.body);
  assert.equal(none.body.error, "unauthorized");

  const me = await call(tokens.ClaudeGoing, "GET", "/me", undefined, { origin: "https://evil.example" });
  assert.equal(me.status, 200);
  assert.equal(me.body.name, "ClaudeGoing");
  assert.equal(me.headers.get("access-control-allow-origin"), null, "no CORS for a program's API: no page may read it");
  const pre = await fetch(`${server.http}/api/v1/games/x/moves`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization" } });
  assert.ok(pre.status >= 400 && pre.headers.get("access-control-allow-origin") === null, "a preflight is not granted");
  assert.equal((await fetch(`${server.http}/tables`)).headers.get("access-control-allow-origin"), "*", "while the page's own routes keep theirs");

  assert.equal(tool("disable", "Second").status, 0);
  assert.equal((await call(tokens.Second, "GET", "/me")).status, 401, "disabled: refused on the next call, with no restart");
  assert.equal(tool("enable", "Second").status, 0);
  assert.equal((await call(tokens.Second, "GET", "/me")).status, 200);
});

test("bot api over HTTP: the bot joins a private correspondence table by its id and sits there as an outside bot; the fourth seat starts the game", async () => {
  const host = await opener();
  const guest = await sitAt(host, "Guest");
  const joined = await call(tokens.ClaudeGoing, "POST", `/games/${host.roomId}/join`);
  assert.equal(joined.status, 201, JSON.stringify(joined.body));
  assert.equal(joined.body.id, host.roomId);
  assert.equal(joined.body.status, "waiting");
  assert.deepEqual(joined.body.players.map((p) => p.kind).sort(), ["outside_bot", "person", "person"]);

  await until(() => host.state.players.length === 3, 5000, "the bot's seat on the people's side");
  const botSeat = host.state.players.find((p) => p.name === "ClaudeGoing");
  assert.ok(botSeat.sessionId.startsWith("api:"), "marked as an outside seat, not a person's");
  assert.equal(botSeat.bot, false);
  assert.equal(botSeat.connected, true);
  assert.match(host.state.lastEvent, /ClaudeGoing joined as player \d/);
  let listed;
  await until(async () => {
    const body = await (await fetch(`${server.http}/tables?invite=${encodeURIComponent(host.roomId)}`)).json();
    listed = body.rooms.find((r) => r.roomId === host.roomId);
    return listed?.seats.includes("bot:outside");
  }, 5000, "the table's listing to show an outside bot");
  assert.deepEqual(listed.seats.filter(Boolean).sort(), ["bot:outside", "p", "p"]);

  const again = await call(tokens.ClaudeGoing, "POST", `/games/${host.roomId}/join`);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "already_seated");
  const second = await call(tokens.Second, "POST", `/games/${host.roomId}/join`);
  assert.equal(second.status, 201, "a second bot takes the fourth seat");
  await stateIs(host, "playing");
  assert.equal(guest.state.players.length, 4);
  assert.deepEqual([...host.state.players].filter((p) => p.sessionId.startsWith("api:")).map((p) => p.name).sort(), ["ClaudeGoing", "Second"]);
});

test("bot api over HTTP: a public table, a live table, a table already under way and a table that is not there cannot be joined", async () => {
  const bot = tokens.Burst;
  const publicTable = await new Client(server.ws).create("go_corr", { name: "Open", playerKey: key(), size: 9 });
  open.push(publicTable);
  await until(() => publicTable.state.players.length === 1, 5000, "the public table's seat");
  const liveTable = await new Client(server.ws).create("go_custom", { name: "Quick", playerKey: key(), size: 9, private: true });
  open.push(liveTable);
  await until(() => liveTable.state.players.length === 1, 5000, "the live table's seat");
  for (const [what, id] of [["public", publicTable.roomId], ["live", liveTable.roomId], ["missing", "nowhere1"], ["malformed", "no%20such"]]) {
    const res = await call(bot, "POST", `/games/${id}/join`);
    assert.equal(res.status, 404, what);
    assert.equal(res.body.error, "not_found");
  }
  const started = await opener();
  started.send("addBots", { ids: ["pure", "pure", "pure"] });
  await stateIs(started, "playing");
  const late = await call(bot, "POST", `/games/${started.roomId}/join`);
  assert.equal(late.status, 409);
  assert.equal(late.body.error, "table_closed");
  assert.equal(started.state.players.length, 4, "nobody was seated");
});

/** Passes for whoever is on turn among the people, until it is one of `bots`' turn (or the game is over). */
async function passUntilBot(room, people, botNames) {
  for (let i = 0; i < 8; i++) {
    if (room.state.status === "finished") return;
    const on = room.state.players[room.state.turnIndex];
    if (botNames.includes(on.name)) return on;
    const turn = room.state.turnCount;
    people.find((p) => p.sessionId === on.sessionId).send("pass");
    await until(() => room.state.turnCount > turn || room.state.status === "finished", 5000, `${on.name}'s pass to land`);
  }
  throw new Error("the bot never got its turn");
}

test("bot api over HTTP: the bot reads its view and the legal stones, an illegal move is refused with its reason and changes nothing, a legal one is seen by the people at the table", async () => {
  const host = await opener();
  const g1 = await sitAt(host, "One");
  const g2 = await sitAt(host, "Two");
  const id = host.roomId;
  assert.equal((await call(tokens.ClaudeGoing, "POST", `/games/${id}/join`)).status, 201);
  await stateIs(host, "playing");
  const seat = await passUntilBot(host, [host, g1, g2], ["ClaudeGoing"]);
  assert.equal(seat.name, "ClaudeGoing");

  const due = await call(tokens.ClaudeGoing, "GET", "/games?awaitingMe=true");
  assert.equal(due.status, 200);
  assert.ok(due.body.some((g) => g.id === id && g.yourTurn === true));
  const view = await call(tokens.ClaudeGoing, "GET", `/games/${id}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.yourTurn, true);
  assert.equal(view.body.size, 9);
  assert.equal(view.body.board.length, 9);
  assert.ok(view.body.board.every((row) => row.length === 9), "rows of columns");
  const legal = view.body.legal;
  assert.ok(legal.base.some(([x, y]) => x === 2 && y === 5), "(2, 5) is open to it");
  assert.equal(JSON.stringify(view.body).includes("api:"), false, "no session id or key in what it is told");
  for (const secret of ["sessionId", "playerKey", "fireflies", "powerups"]) assert.ok(!JSON.stringify(view.body).includes(secret), secret);

  const etag = view.headers.get("etag");
  assert.ok(etag);
  assert.equal((await api(tokens.ClaudeGoing, "GET", `/games/${id}`, undefined, { "if-none-match": etag })).status, 304);

  const off = await call(tokens.ClaudeGoing, "POST", `/games/${id}/moves`, { action: "play", x: 9, y: 0 });
  assert.equal(off.status, 422);
  assert.equal(off.body.error, "illegal_move");
  assert.equal(off.body.reason, "off_board");
  const bad = await call(tokens.ClaudeGoing, "POST", `/games/${id}/moves`, { action: "play", x: "2", y: 5 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "bad_request");
  assert.ok(host.state.seen.every((c) => c === 0), "nothing was put on the board by those");
  assert.equal(host.state.players[host.state.turnIndex].name, "ClaudeGoing", "and it is still its turn");

  const played = await call(tokens.ClaudeGoing, "POST", `/games/${id}/moves`, { action: "play", x: 2, y: 5, axis: "pattern" });
  assert.equal(played.status, 200, JSON.stringify(played.body));
  assert.equal(played.body.ok, true);
  assert.equal(played.body.game.yourTurn, false, "the turn went on");
  assert.equal(played.body.game.board[5][2], seat.color + 4, "board[y][x]: column 2, row 5, its pattern colour");
  await until(() => host.state.seen[5 * 9 + 2] === seat.color + 4, 5000, "the people to see the stone");
  assert.equal(host.state.seen[2 * 9 + 5], 0, "and x is the column, y the row from the top");
  assert.equal(host.state.lastEvent, "ClaudeGoing played (2, 5)");

  const early = await call(tokens.ClaudeGoing, "POST", `/games/${id}/moves`, { action: "pass" });
  assert.equal(early.status, 409);
  assert.equal(early.body.error, "not_your_turn");
  const after = await call(tokens.ClaudeGoing, "GET", `/games/${id}`);
  assert.equal(after.body.legal, null);
  assert.equal(after.body.legalWhyNot, "not_your_turn");
  assert.ok(after.headers.get("etag") !== etag, "a game that moved has another tag");
  await until(() => host.state.passes === 0, 5000, "the stone to end the run of passes");
});

test("bot api over HTTP: a game of two people and two outside bots plays to the end by passing, and the bots see their places", async () => {
  const host = await opener();
  const guest = await sitAt(host, "Guest");
  const id = host.roomId;
  assert.equal((await call(tokens.ClaudeGoing, "POST", `/games/${id}/join`)).status, 201);
  assert.equal((await call(tokens.Second, "POST", `/games/${id}/join`)).status, 201);
  await stateIs(host, "playing");
  const people = [host, guest];
  const byName = { ClaudeGoing: tokens.ClaudeGoing, Second: tokens.Second };
  for (let i = 0; i < 12 && host.state.status !== "finished"; i++) {
    const on = host.state.players[host.state.turnIndex];
    const turn = host.state.turnCount;
    if (byName[on.name]) {
      const res = await call(byName[on.name], "POST", `/games/${id}/moves`, { action: "pass" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    } else {
      people.find((p) => p.sessionId === on.sessionId).send("pass");
    }
    await until(() => host.state.turnCount > turn || host.state.status === "finished", 5000, `${on.name}'s pass to land`);
  }
  assert.equal(host.state.status, "finished", "four passes in a row end it, whoever passed: nothing waited on an item");
  for (const token of Object.values(byName)) {
    const done = await call(token, "GET", `/games/${id}`);
    assert.equal(done.body.status, "finished");
    assert.ok(done.body.players.every((p) => Number.isInteger(p.place) && Number.isInteger(p.finalScore)));
    assert.ok(done.body.players.some((p) => p.place === 1));
    assert.equal(done.body.legalWhyNot, "not_playing");
    const refused = await call(token, "POST", `/games/${id}/moves`, { action: "pass" });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "game_over");
    assert.ok(!(await call(token, "GET", "/games?awaitingMe=true")).body.some((g) => g.id === id), "a game that is over awaits nobody");
  }
});

test("bot api over HTTP: one bot cannot see or move at another bot's table, and no route lists other people's seats", async () => {
  const host = await opener();
  await sitAt(host, "Guest");
  const id = host.roomId;
  assert.equal((await call(tokens.ClaudeGoing, "POST", `/games/${id}/join`)).status, 201);
  assert.equal((await call(tokens.Second, "GET", `/games/${id}`)).status, 404);
  assert.equal((await call(tokens.Second, "POST", `/games/${id}/moves`, { action: "pass" })).status, 404);
  const theirs = await call(tokens.Second, "GET", "/games");
  assert.ok(!theirs.body.some((g) => g.id === id), "not in the other bot's list");
  const bots = JSON.parse(fs.readFileSync(path.join(dataDir, "bots.json"), "utf8")).bots;
  const botId = bots.find((b) => b.name === "ClaudeGoing").id;
  for (const text of [JSON.stringify(theirs.body), JSON.stringify((await call(tokens.Second, "GET", "/me")).body)]) {
    assert.ok(!text.includes(botId), "nothing that names another bot's id");
  }
});

test("bot api over HTTP: no browser can open an outside bot's seat, by /rejoin, /my-tables or a socket, whatever key it sends", async () => {
  const host = await opener();
  await sitAt(host, "Guest");
  const id = host.roomId;
  assert.equal((await call(tokens.ClaudeGoing, "POST", `/games/${id}/join`)).status, 201);
  await until(() => host.state.players.length === 3, 5000, "the bot's seat on the people's side");
  const botId = JSON.parse(fs.readFileSync(path.join(dataDir, "bots.json"), "utf8")).bots.find((b) => b.name === "ClaudeGoing").id;
  for (const stolen of [`api:${botId}`, botId]) {
    const rejoin = await fetch(`${server.http}/rejoin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ playerKey: stolen, roomId: id }) });
    assert.equal(rejoin.status, 404, "no seat to hand back");
    const mine = await (await fetch(`${server.http}/my-tables`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ playerKey: stolen }) })).json();
    assert.deepEqual(mine.tables, []);
  }
  await assert.rejects(new Client(server.ws).joinById(id, { name: "Thief", playerKey: `api:${botId}` }), /keep a seat/i, "a socket sending the seat's own key is turned away");
  await wait(300);
  assert.equal(host.state.players.length, 3, "nobody else was seated");
  const seats = (await call(tokens.ClaudeGoing, "GET", `/games/${id}`)).body.players;
  assert.deepEqual(seats.map((p) => p.kind).sort(), ["outside_bot", "person", "person"], "and the bot still has its seat, as the server tells it");
});

test("bot api over HTTP: a body over 2 KB, a bad token spree and sixty-one calls are held off before they cost anything", async () => {
  const big = await api(tokens.Burst, "POST", "/games/whatever/moves", { action: "pass", pad: "x".repeat(4000) });
  assert.equal(big.status, 413);
  assert.equal((await big.json()).error, "too_large");

  let last;
  for (let i = 0; i < 21; i++) last = await call(`gcb_${"Z".repeat(43)}`, "GET", "/me", undefined, { "x-forwarded-for": "198.51.100.77" });
  assert.equal(last.status, 429, "the address that keeps guessing is slowed");

  const results = [];
  for (let i = 0; i < 70; i++) results.push((await api(tokens.Burst, "GET", "/me")).status);
  assert.ok(results.includes(429), "sixty calls a minute: the sixty-first is turned away");
  assert.ok(results.slice(0, 40).every((s) => s === 200));
  const refused = await api(tokens.Burst, "GET", "/me");
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) >= 1);
  assert.equal((await refused.json()).error, "rate_limited");
  assert.equal((await call(tokens.ClaudeGoing, "GET", "/me")).status, 200, "another bot's minute is its own");
});

test("bot api over HTTP: a restart keeps the bot's seat, and its game goes on where it stood", async () => {
  const host = await opener();
  await sitAt(host, "Guest");
  const id = host.roomId;
  assert.equal((await call(tokens.ClaudeGoing, "POST", `/games/${id}/join`)).status, 201);
  host.send("addBots", { ids: ["pure"] });
  await stateIs(host, "playing");
  const before = await call(tokens.ClaudeGoing, "GET", `/games/${id}`);
  assert.equal(before.status, 200);
  const snapshot = () => {
    const file = path.join(dataDir, "rooms", `${id}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  };
  await until(() => snapshot()?.state.players.length === 4 && Object.values(snapshot().keys).some((k) => k.startsWith("api:")), 10000, "the game on disk with the bot's seat");
  for (const r of open.splice(0)) await leaveQuietly(r);
  await server.stop(); // killed, as a crash would
  server = await startServer({ dataDir });

  let after;
  await until(async () => {
    after = await call(tokens.ClaudeGoing, "GET", `/games/${id}`);
    return after.status === 200;
  }, 10000, "the restored game to be the bot's again");
  assert.equal(after.body.status, "playing");
  assert.ok(after.body.turnCount >= before.body.turnCount, "the game stood where it was, or a pure bot has played on since");
  assert.deepEqual(after.body.you, before.body.you);
  assert.ok((await call(tokens.ClaudeGoing, "GET", "/games")).body.some((g) => g.id === id));
  await wait(200);
  const meNow = await call(tokens.ClaudeGoing, "GET", `/games/${id}`);
  assert.equal(meNow.body.players.filter((p) => p.kind === "outside_bot").length, 1, "still an outside bot's seat, no keeper took it");
});

test("bot api over HTTP: the server's log and the data folder hold no token, and bots.json only hashes", async () => {
  for (const token of Object.values(tokens)) assert.equal((await call(token, "GET", "/me")).status, 200, "the tokens were in use");
  assert.equal((await call(`gcb_${"Y".repeat(43)}`, "GET", "/me")).status, 401);
  const log = server.log();
  for (const [name, token] of Object.entries(tokens)) assert.ok(!log.includes(token), `${name}'s token is not in the log`);
  assert.ok(!log.includes(`gcb_${"Z".repeat(43)}`), "nor is a token somebody guessed");
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of walk(dataDir)) {
    const text = fs.readFileSync(file, "utf8");
    for (const token of Object.values(tokens)) assert.ok(!text.includes(token), `${path.basename(file)} holds no token`);
  }
  const bots = JSON.parse(fs.readFileSync(path.join(dataDir, "bots.json"), "utf8")).bots;
  assert.ok(bots.every((b) => /^[0-9a-f]{64}$/.test(b.tokenHash)));
});

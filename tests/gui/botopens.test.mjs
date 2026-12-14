// A visitor finds a table a bot opened (tasks/2026-12-14_bot-opens-tables): ClaudeGoing opens a
// correspondence table over the HTTP API with two server bots at it, the home screen shows its islet
// with the turtle and an outside bot's seat, Play by correspondence counts the bot as one waiting, and
// the visitor who sits down at the free seat starts the game. A real page on a real server.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { tempDir } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";
import { guiRig } from "./page.mjs";

const dataDir = tempDir("botopens-gui");
const made = spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), "create", "ClaudeGoing"], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const token = made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];

let rig, b, table;
before(async () => {
  rig = await guiRig({ dataDir });
  b = rig.browser;
});
after(async () => rig?.close());

const api = (method, url, body) =>
  fetch(`${rig.server.http}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("bot opens: the home screen shows the bot's table as a correspondence islet with an outside bot's seat, and Play by correspondence counts the bot as waiting", async () => {
  await b.load(rig.url({ name: "Visitor", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page to be ready");
  const res = await api("POST", "/games", { size: 13, scoring: "gocalypse", bots: 2 });
  assert.equal(res.status, 201, await res.clone().text());
  table = (await res.json()).id;
  const id = JSON.stringify(table);
  await b.waitFor(`GoLobbyIslets.list().some((t) => t.roomId === ${id})`, 15000, "the bot's islet");
  const islet = await b.ev(`GoLobbyIslets.list().find((t) => t.roomId === ${id})`);
  assert.equal(islet.pace, "correspondence");
  assert.equal(islet.mark, "open");
  assert.equal(islet.seats.filter((s) => s === "bot:outside").length, 1);
  assert.equal(islet.seats.filter((s) => s === null).length, 1);
  await b.waitFor(`/Click to join/.test(GoLobbyIslets.captionOf(${id}))`, 8000, "the islet risen");
  const caption = await b.ev(`GoLobbyIslets.captionOf(${id})`);
  assert.match(caption, /outside bot/i, caption);
  assert.match(caption, /correspondence/i, caption);
  await b.ev("setPacePick('correspondence'), true");
  await b.waitFor("/1 waiting/.test(joinButton.textContent)", 8000, "Play to count the bot waiting by correspondence");
  rig.assertClean("the bot's islet");
});

test("bot opens: Play by correspondence sits the visitor at the bot's table, the fourth seat starts the game, and the plates name the bot, the server bots and the visitor", async () => {
  await rig.clickEl("#join-button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(table)} && !gameEl.hidden`, 15000, "a seat at the bot's table");
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
  await b.waitFor("playersEl.querySelectorAll('.player-row').length === 4", 5000, "four islands");
  const rows = await b.ev(`Array.from(playersEl.querySelectorAll(".player-row")).map((r) => {
    const name = r.querySelector(".name"), bot = r.querySelector(".bot");
    return { name: name.textContent, bot: bot ? bot.textContent : "", you: r.querySelectorAll("img.you").length };
  })`);
  const bot = rows.find((r) => r.name === "ClaudeGoing");
  assert.ok(bot, JSON.stringify(rows));
  assert.equal(bot.bot, "(API)");
  assert.equal(rows.filter((r) => r.bot === "(B)").length, 2, "two server bots");
  assert.equal(rows.find((r) => r.name === "Visitor").you, 1);
  assert.equal(await b.ev("lastState.pace"), "correspondence");
  rig.assertClean("the bot's table");
});

// An outside bot joins a table a player opened (tasks/2026-12-14_bot-joins-tables), as the page shows it:
// the table's creator sees a "Kick" button on the outside bot's plate and a click sends the bot away for
// good; a guest at the same table sees the bot but no button. A real page on a real server; the bot joins
// through the real API, the guest through a real socket. Tests share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { colyseus, leaveQuietly, tempDir } from "../lib/harness.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";
import { guiRig } from "./page.mjs";

const { Client } = colyseus();
const dataDir = tempDir("botjoins-gui");
const made = spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), "create", "ClaudeGoing"], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const token = made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];

let rig, b;
const others = [];
before(async () => {
  rig = await guiRig({ dataDir });
  b = rig.browser;
});
after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const api = (method, url, body) =>
  fetch(`${rig.server.http}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const plates = () =>
  b.ev(`Array.from(playersEl.querySelectorAll(".player-row")).map((r) => {
    const kick = r.querySelector(".kick"), rect = kick ? kick.getBoundingClientRect() : null;
    return { name: r.querySelector(".name").textContent, bot: (r.querySelector(".bot") || {}).textContent || "",
      kick: kick ? { text: kick.textContent, label: kick.getAttribute("aria-label") || "", title: kick.title, tag: kick.tagName, w: rect.width, h: rect.height } : null };
  })`);

test("bot joins: at a table the page's player opened, the outside bot's plate has a Kick button, and one click sends the bot away for good", async () => {
  await b.load(rig.url({ name: "Boss", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page to be ready");
  await b.ev("setPacePick('correspondence'), true");
  await rig.clickEl("#join-button");
  await b.waitFor("!!room && !gameEl.hidden && lastState.status === 'waiting'", 15000, "the player's own table");
  const id = await b.ev("room.roomId");
  const joined = await api("POST", `/games/${id}/join`);
  assert.equal(joined.status, 201, await joined.clone().text());
  await b.waitFor("Array.from(lastState.players).some((p) => p.name === 'ClaudeGoing')", 8000, "the bot at the table");
  await b.waitFor("!!playersEl.querySelector('.player-row .kick')", 8000, "the Kick button");
  const seats = await plates();
  const bot = seats.find((s) => s.name === "ClaudeGoing");
  assert.equal(bot.bot, "(API)");
  assert.ok(bot.kick, JSON.stringify(seats));
  assert.equal(bot.kick.tag, "BUTTON");
  assert.equal(bot.kick.text, "Kick");
  assert.match(bot.kick.label, /Kick ClaudeGoing/);
  assert.ok(bot.kick.w > 8 && bot.kick.h > 8, `a button one can hit: ${bot.kick.w}x${bot.kick.h}`);
  assert.equal(seats.filter((s) => s.kick).length, 1, "only the outside bot's plate: not mine, not a server bot's");
  rig.assertClean("the Kick button");

  await rig.clickEl(".player-row .kick");
  await b.waitFor("Array.from(lastState.players).every((p) => p.name !== 'ClaudeGoing')", 8000, "the bot to leave the table");
  assert.match(await b.ev("lastState.lastEvent"), /ClaudeGoing was sent away/);
  assert.equal((await api("GET", `/games/${id}`)).status, 404, "the bot has no seat there");
  const again = await api("POST", `/games/${id}/join`);
  assert.equal(again.status, 403);
  assert.equal((await again.json()).error, "kicked");
  assert.equal(await b.ev("playersEl.querySelectorAll('.kick').length"), 0, "no button without a bot");
  rig.assertClean("after the kick");
  await b.ev("room.send('giveUpSeat'), leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
});

test("bot joins: a guest at somebody else's table sees the outside bot with no Kick button, and gets one when the creator is gone", async () => {
  const creator = await new Client(rig.server.ws).create("go_corr", { name: "Hostess", playerKey: `hostess-${Date.now()}`, size: 13, scoring: "gocalypse" });
  others.push(creator);
  const id = creator.roomId;
  const joined = await api("POST", `/games/${id}/join`);
  assert.equal(joined.status, 201, await joined.clone().text());
  await b.load(rig.url({ name: "Guest", nowelcome: "1", table: id }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page to be ready");
  await rig.clickEl("#join-button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(id)} && !gameEl.hidden`, 15000, "a seat at the table");
  await b.waitFor("Array.from(lastState.players).some((p) => p.name === 'ClaudeGoing')", 8000, "the bot on the page");
  const seats = await plates();
  assert.equal(seats.find((s) => s.name === "ClaudeGoing").bot, "(API)");
  assert.equal(seats.filter((s) => s.kick).length, 0, `the guest is not the creator: ${JSON.stringify(seats)}`);

  creator.send("giveUpSeat");
  await b.waitFor("!!playersEl.querySelector('.player-row .kick')", 8000, "the Kick button for the next person");
  rig.assertClean("the guest's plates");
});

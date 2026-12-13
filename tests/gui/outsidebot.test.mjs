// An outside bot at a table, as the page shows it (tasks/2026-12-01_bot-api): a program over the HTTP
// API holds a seat, and the page says so wherever it names a seat: the island's plate, the Results,
// Your tables, the lobby islet, and a replay -- "outside bot", never a person, and not the same as a
// server bot. The bot plays through the real API on a real server; the replay is a saved game.
// Tests share one page and one table, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { colyseus, leaveQuietly, tempDir } from "../lib/harness.mjs";
import { fixtureGames, seedHistory } from "../lib/historyFixtures.mjs";
import { SERVER_BUILD } from "../lib/paths.mjs";
import { guiRig } from "./page.mjs";

const { Client } = colyseus();
const dataDir = tempDir("outsidebot");
const tool = (...args) => spawnSync(process.execPath, [path.join(SERVER_BUILD, "tools", "botToken.js"), ...args], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
const mint = (name) => {
  const made = tool("create", name);
  assert.equal(made.status, 0, made.stderr);
  return made.stdout.match(/gcb_[A-Za-z0-9_-]{43}/)[0];
};
const token = mint("ClaudeGoing");

// A saved game with an outside bot in it, as the server records one (history/recorder.ts: outside, and bot for older pages).
const [fixture] = fixtureGames();
const outsideGame = {
  ...fixture,
  id: "fx-outside-bot",
  players: fixture.players.map((p, i) => (i === 1 ? { ...p, name: "ClaudeGoing", bot: true, outside: true } : p)),
};

let rig, b, host, roomId;
const others = [];
before(async () => {
  seedHistory(dataDir, [outsideGame]);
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
const rows = () =>
  b.ev(`Array.from(playersEl.querySelectorAll(".player-row")).map((r) => {
    const name = r.querySelector(".name"), bot = r.querySelector(".bot");
    return { name: name.textContent, clipped: name.scrollWidth > name.clientWidth + 1, bot: bot ? bot.textContent : "", botClass: bot ? bot.className : "", botTitle: bot ? bot.title : "", botLabel: bot ? bot.getAttribute("aria-label") : "", you: r.querySelectorAll("img.you").length };
  })`);

/** Passes for whoever is on turn until it is ClaudeGoing's (or the game is over), the page's player through the page. */
async function passRound(untilBot) {
  for (let i = 0; i < 40; i++) {
    const state = await b.ev(`({ status: lastState.status, on: lastState.players[lastState.turnIndex].name, turn: lastState.turnCount })`);
    if (state.status === "finished") return;
    if (untilBot && state.on === "ClaudeGoing") return;
    if (state.on === "ClaudeGoing") {
      assert.equal((await api("POST", `/games/${roomId}/moves`, { action: "pass" })).status, 200);
    } else if (state.on === "Hostess") {
      host.send("pass");
    } else if (state.on === "Viewer") {
      await b.ev(`room.send("pass"), true`);
    } // a server bot plays by itself
    await b.waitFor(`lastState.turnCount > ${state.turn} || lastState.status === "finished"`, 15000, `${state.on}'s turn to pass`).catch(() => {});
  }
  throw new Error("the game did not reach the point asked for");
}

test("outside bot: the lobby islet counts the bot as an outside bot, not as a person or a server bot", async () => {
  host = await new Client(rig.server.ws).create("go_corr", { name: "Hostess", playerKey: `hostess-${Date.now()}`, size: 9, private: true });
  others.push(host);
  roomId = host.roomId;
  const joined = await api("POST", `/games/${roomId}/join`);
  assert.equal(joined.status, 201, await joined.text());
  await b.load(rig.url({ name: "Viewer", nowelcome: "1", table: roomId }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
  await b.waitFor(`GoLobbyIslets.list().some((t) => t.roomId === ${JSON.stringify(roomId)})`, 12000, "the invitation's islet");
  await b.waitFor(`/Click to join/.test(GoLobbyIslets.captionOf(${JSON.stringify(roomId)}))`, 8000, "the islet risen");
  const caption = await b.ev(`GoLobbyIslets.captionOf(${JSON.stringify(roomId)})`);
  assert.match(caption, /1 player and an outside bot waiting/, caption);
  assert.doesNotMatch(caption, /a bot \(bot\)|outside bot \(bot\)/);
  rig.assertClean("the islet");
});

test("outside bot: the island's plate names the seat an outside bot, apart from a person and a server bot, and it fits", async () => {
  await rig.clickEl("#join-button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "a seat at the table");
  host.send("addBots", { ids: ["pure"] });
  await b.waitFor("lastState.status === 'playing'", 15000, "the fourth seat to start the game");
  await b.waitFor("playersEl.querySelectorAll('.player-row').length === 4", 5000, "four islands");
  const seats = await rows();
  const by = (name) => seats.find((r) => r.name === name);
  assert.equal(by("ClaudeGoing").bot, "(API)", "the outside bot's badge");
  assert.match(by("ClaudeGoing").botClass, /\boutside\b/);
  assert.match(by("ClaudeGoing").botTitle, /Outside bot: ClaudeGoing/);
  assert.equal(by("ClaudeGoing").botLabel, "Outside bot");
  assert.equal(by("ClaudeGoing").you, 0);
  assert.equal(by("Hostess").bot, "", "a person: no badge");
  assert.equal(by("Viewer").bot, "");
  assert.equal(by("Viewer").you, 1);
  const server = seats.filter((r) => r.bot === "(B)");
  assert.equal(server.length, 1, "the server's own bot keeps its (B)");
  assert.doesNotMatch(server[0].botClass, /outside/);
  assert.ok(seats.every((r) => !r.clipped), `every name fits its plate: ${JSON.stringify(seats)}`);
  assert.equal(await b.ev("lastState.players.find((p) => p.name === 'ClaudeGoing').bot"), false, "to the table it is nobody's keeper");
  rig.assertClean("the plates");
});

test("outside bot: Your tables says an outside bot is on turn as one, and counts no move of the viewer's", async () => {
  await passRound(true); // until it is ClaudeGoing's turn
  assert.equal(await b.ev("lastState.players[lastState.turnIndex].name"), "ClaudeGoing");
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.waitFor("/ClaudeGoing \\(outside bot\\) to move/.test(document.getElementById('your-tables').textContent)", 20000, "Your tables to name the bot");
  assert.match(await b.ev("document.getElementById('your-tables').textContent"), /private · correspondence · ClaudeGoing \(outside bot\) to move/);
  assert.doesNotMatch(await b.ev("document.title"), /^\(\d+\) /, "it is not the viewer's move");
  rig.assertClean("Your tables");
});

test("outside bot: the Results name the seat an outside bot once the game is over", async () => {
  await rig.clickEl("#your-tables button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "back at the table");
  await passRound(false); // the whole table passes: four in a row end it
  await b.waitFor("lastState.status === 'finished'", 20000, "the game to end");
  await b.waitFor("document.querySelectorAll('#result-table .result-row:not(.head)').length === 4", 10000, "the Results");
  const names = await b.ev(`Array.from(document.querySelectorAll("#result-table .result-row:not(.head) .name")).map((n) => n.textContent)`);
  assert.ok(names.includes("ClaudeGoing (outside bot)"), JSON.stringify(names));
  assert.ok(names.includes("Viewer (you)"));
  assert.ok(names.includes("Hostess"));
  assert.equal(names.filter((n) => / \(bot\)$/.test(n)).length, 1, "the server's bot is still (bot)");
  rig.assertClean("the Results");
});

test("outside bot: a saved game with an outside bot in it names the seat in its replay", async () => {
  if (await b.ev("document.getElementById('result').open")) await rig.clickEl("#result-close");
  // Coming back to the table opened "Since your last move" (the bot had moved); it stays over the home screen until closed.
  if (await b.ev("document.getElementById('event-log').open")) await rig.clickEl("#log-close");
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.waitFor("joinButton.disabled === false", 15000, "the home screen to settle");
  await rig.clickEl("#home-replays");
  await b.waitFor("document.getElementById('replays').open", 5000, "the Replays dialog");
  await b.waitFor(`!!document.querySelector('#replays-list button[data-id="fx-outside-bot"]')`, 5000, "the saved game");
  await rig.clickEl('#replays-list button[data-id="fx-outside-bot"]');
  await b.waitFor("!document.getElementById('replays-viewer').hidden", 5000, "the viewer");
  const names = await b.ev(`Array.from(document.querySelectorAll("#replay-players .name")).map((n) => n.textContent)`);
  assert.ok(names.includes("ClaudeGoing (outside bot)"), JSON.stringify(names));
  assert.deepEqual(names.filter((n) => /\(bot\)$/.test(n)).sort(), ["Ko (bot)", "Moyo (bot)"], "the other bots are plain bots, as before");
  assert.ok(names.includes("Alice"), "and the person is a person");
  rig.assertClean("the replay");
});

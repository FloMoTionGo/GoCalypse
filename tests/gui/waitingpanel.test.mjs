// The waiting room's panel (inbox 2026-12-13, P6b to P6d), in a real browser: a TABLE plank in the header
// opens the welcome dialog on a "Waiting room" with the table's board and scoring, and one row per seat in
// turn order. The host moves seats, changes or sends away bots, sets the board and scoring and starts the
// game; a guest sees the same, and can change nothing. The rows are P.roomSeats (tests/web/roomSeats.test.mjs),
// the rules are the server's (server/src/rooms/waiting*.test.ts). Tests share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, until, wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const others = [];

before(async () => {
  rig = await guiRig({ width: 1400, height: 1000 });
  b = rig.browser;
  await b.load(rig.url({ name: "Hostess", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
});

after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const seats = () =>
  b.ev(`Array.from(document.querySelectorAll("#welcome-room-seats > li")).map((li) => ({
    color: +li.dataset.color, kind: li.dataset.kind, name: li.querySelector(".seat-name").textContent,
    controls: Array.from(li.querySelectorAll("button, select")).filter((c) => !c.disabled).map((c) => c.className.split(" ")[0]),
  }))`);
const openPanel = async () => {
  if (!(await b.ev("welcomeEl.open"))) await rig.clickEl("#table-button");
  await b.waitFor("welcomeEl.open && !document.getElementById('welcome-room').hidden", 3000, "the waiting room");
};
const closePanel = async () => {
  await b.ev("if (welcomeEl.open) welcomeCloseButton.click(); true");
  await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
};
const choose = (id, value) =>
  b.ev(`(() => { const s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);

test("waiting panel: the TABLE plank opens the waiting room, with a row for each seat in turn order and the host's controls", async () => {
  await rig.joinWithBots([0], { start: false }); // the host and a Honte
  await b.waitFor("lastState && lastState.players.length === 2", 5000, "two seats");
  assert.equal(await b.ev("document.getElementById('table-button').hidden"), false, "the plank is in the header");
  await openPanel();
  try {
    const rows = await seats();
    assert.deepEqual(rows.map((r) => r.color), [1, 2, 3, 4]);
    assert.deepEqual(rows.map((r) => r.kind).sort(), ["bot", "open", "open", "person"]);
    const mine = rows.find((r) => r.kind === "person");
    assert.equal(mine.name.startsWith("Hostess"), true);
    assert.ok(mine.controls.some((c) => c === "seat-up" || c === "seat-down"), "the host moves their own seat too");
    const bot = rows.find((r) => r.kind === "bot");
    assert.ok(bot.controls.includes("seat-bot") && bot.controls.includes("seat-kick"), "a bot's row changes its kind or sends it away");
    assert.equal(await b.ev("document.getElementById('room-size').disabled"), false);
    assert.equal(await b.ev("document.getElementById('room-size').value"), "13");
    assert.equal(await b.ev("document.getElementById('room-scoring').value"), "gocalypse");
    assert.match(await b.ev("document.getElementById('welcome-room').textContent"), /fireflies/, "it says what the seat order is worth");
  } finally {
    await closePanel();
  }
});

test("waiting panel: the host changes a bot's kind in its row, and sends it away", async () => {
  await openPanel();
  try {
    const bot = (await seats()).find((r) => r.kind === "bot");
    await b.ev(`(() => { const s = document.querySelector('#welcome-room-seats li[data-color="${bot.color}"] select.seat-bot'); s.value = "shark"; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await b.waitFor("lastState.players.some((p) => p.bot && p.name === 'Ko')", 5000, "the bot to become a Ko");
    await b.waitFor(`document.querySelector('#welcome-room-seats li[data-color="${bot.color}"] .seat-name').textContent.startsWith('Ko')`, 3000, "the row to say Ko");
    assert.equal(await b.ev(`document.querySelector('#welcome-room-seats li[data-color="${bot.color}"] select.seat-bot').value`), "shark");
    await rig.clickEl(`#welcome-room-seats li[data-color="${bot.color}"] .seat-kick`);
    await b.waitFor("lastState.players.length === 1", 5000, "the bot to go");
    await b.waitFor(`document.querySelector('#welcome-room-seats li[data-color="${bot.color}"]').dataset.kind === 'open'`, 3000, "the seat to show open");
  } finally {
    await closePanel();
  }
});

test("waiting panel: the host moves their seat down and up the turn order, onto a free seat and onto a bot's", async () => {
  await b.ev("room.send('addBots', { ids: ['pure'] }); true");
  await b.waitFor("lastState.players.length === 2", 5000, "a bot again");
  await openPanel();
  try {
    const start = await b.ev("myPlayer.color");
    const down = start < 4 ? "seat-down" : "seat-up";
    const to = start < 4 ? start + 1 : start - 1;
    await rig.clickEl(`#welcome-room-seats li[data-color="${start}"] .${down}`);
    await b.waitFor(`myPlayer.color === ${to}`, 5000, "my seat to move");
    const rows = await seats();
    assert.equal(rows.find((r) => r.color === to).kind, "person");
    assert.equal(rows.find((r) => r.color === to).name.startsWith("Hostess"), true);
    // onto the bot's seat: the two swap
    const botColor = rows.find((r) => r.kind === "bot").color;
    const towards = botColor > to ? "seat-down" : "seat-up";
    if (Math.abs(botColor - to) === 1) {
      await rig.clickEl(`#welcome-room-seats li[data-color="${to}"] .${towards}`);
      await b.waitFor(`myPlayer.color === ${botColor}`, 5000, "the swap");
      assert.equal(await b.ev(`lastState.players.find((p) => p.bot).color`), to, "the bot took my old seat");
    }
    assert.equal(await b.ev("document.querySelector('#welcome-room-seats li[data-color=\"1\"] .seat-up').disabled"), true, "nothing is above seat 1");
    assert.equal(await b.ev("document.querySelector('#welcome-room-seats li[data-color=\"4\"] .seat-down').disabled"), true, "nothing is below seat 4");
  } finally {
    await closePanel();
  }
});

test("waiting panel: the host sets the board and the scoring, and 9x9 brings Japanese scoring with it", async () => {
  await openPanel();
  try {
    await choose("room-size", "19");
    await b.waitFor("lastState.size === 19", 5000, "a 19x19 table");
    await b.waitFor("scene.layout.size === 19", 5000, "the page's board to follow");
    assert.equal(await b.ev("document.getElementById('room-size').value"), "19");
    await choose("room-size", "9");
    await b.waitFor("lastState.size === 9 && lastState.scoring === 'japanese'", 5000, "a 9x9 table on Japanese");
    await b.waitFor("document.getElementById('room-scoring').value === 'japanese'", 3000, "the scoring box to follow");
    await choose("room-scoring", "chinese");
    await b.waitFor("lastState.scoring === 'chinese'", 5000, "Chinese scoring");
    await choose("room-size", "13");
    await b.waitFor("lastState.size === 13 && scene.layout.size === 13", 5000, "back to 13x13");
    assert.match(await b.ev("document.querySelector('#welcome-table [data-fact=board] dd').textContent"), /13/, "This table says so too");
    rig.assertClean("the host's page");
  } finally {
    await closePanel();
  }
});

test("waiting panel: START in the panel begins the game once the table is full", async () => {
  await b.ev("room.send('addBots', { ids: ['pure', 'pure'] }); true");
  await b.waitFor("lastState.players.length === 4", 5000, "a full table");
  await openPanel();
  try {
    assert.equal(await b.ev("document.getElementById('welcome-room-start').hidden"), false);
    await rig.clickEl("#welcome-room-start");
    await b.waitFor("lastState.status === 'playing'", 5000, "the game");
  } finally {
    await b.ev("if (welcomeEl.open) welcomeCloseButton.click(); true");
  }
  assert.equal(await b.ev("document.getElementById('table-button').hidden"), true, "no waiting room once the game is on");
});

test("waiting panel: a guest sees the same rows and settings, and can change none of them", async () => {
  await b.ev("document.getElementById('leave-button').click(); true");
  try {
    await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
    await rig.clickEl("#leave-confirm");
  } finally {
    await b.ev("(() => { const d = document.getElementById('leave-dialog'); if (d.open) d.close(); return true; })()");
  }
  await b.waitFor("!lobbyEl.hidden && gameEl.hidden && joinButton.disabled === false", 10000, "back home");
  const { Client } = colyseus();
  const host = await new Client(rig.server.ws).create("go_custom", { name: "Hosty", playerKey: `hosty-${Date.now()}`, size: 13, host: true });
  others.push(host);
  host.send("addBots", { ids: ["pure"] });
  await until(() => host.state && host.state.players && host.state.players.length === 2, 5000, "the host's table with a bot");
  await b.ev(`joinLobby(${JSON.stringify(host.roomId)}); true`);
  await b.waitFor(`room && room.roomId === ${JSON.stringify(host.roomId)} && lastState.players.length === 3 && !!myPlayer`, 10000, "the guest's seat at Hosty's table");
  await openPanel();
  try {
    const rows = await seats();
    assert.deepEqual(rows.map((r) => r.color), [1, 2, 3, 4]);
    assert.deepEqual(rows.flatMap((r) => r.controls), [], "no button and no menu in a seat row works for a guest");
    assert.equal(await b.ev("document.getElementById('room-size').disabled"), true);
    assert.equal(await b.ev("document.getElementById('room-scoring').disabled"), true);
    assert.equal(await b.ev("document.getElementById('welcome-room-start').hidden"), true);
    // the host changes the table: the guest's panel follows
    host.send("setTable", { size: 19 });
    await b.waitFor("lastState.size === 19 && document.getElementById('room-size').value === '19'", 5000, "the guest's panel to follow the host");
    host.send("kickBot", { color: rows.find((r) => r.kind === "bot").color });
    await b.waitFor("lastState.players.length === 2", 5000, "the bot to go");
    await wait(100);
    assert.equal((await seats()).filter((r) => r.kind === "open").length, 2);
    rig.assertClean("the guest's page");
  } finally {
    await closePanel();
  }
});

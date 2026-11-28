// The lobby board's Table line (tasks/2026-11-28_lobby_modes), in a real browser: a door for a
// table anyone may join and a key for a private one, under the size line; and the same mark in
// each lobby islet's bottom frame beside its board size. Tests share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const others = [];
before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Keyholder", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
});
after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const point = (key) => b.ev(`window.GoLobbyIsland.table.find((t) => t.key === ${JSON.stringify(key)})`);
const caption = () => b.ev("document.getElementById('lobby-caption').textContent");

test("table line: the door is picked to begin with, and the sign says what the door and the key do", async () => {
  assert.equal(await b.ev("privatePicked()"), false);
  const door = await point("open"), key = await point("private");
  let p = await rig.lobbyPoint(door.col, door.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/^Open table/.test(document.getElementById('lobby-caption').textContent)", 3000, "the door's words");
  assert.match(await caption(), /picked/, "the door is the one picked");
  p = await rig.lobbyPoint(key.col, key.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/^Private table/.test(document.getElementById('lobby-caption').textContent)", 3000, "the key's words");
  assert.match(await caption(), /link/, "it says a link brings people in");
  assert.match(await b.ev("document.getElementById('lobby-sign-text').textContent"), /^Private table/, "on the sign too");
});

test("table line: a black stone on the key picks a private table, Play says so, and one on the door picks the open table again", async () => {
  const key = await point("private"), door = await point("open");
  await rig.clickLobby(key.col, key.row);
  assert.equal(await b.ev("privatePicked()"), true);
  assert.match(await b.ev("joinButton.textContent"), /private/i);
  await rig.clickLobby(key.col, key.row, "right");
  assert.equal(await b.ev("privatePicked()"), true, "a white stone changes no pick");
  await rig.clickLobby(door.col, door.row);
  assert.equal(await b.ev("privatePicked()"), false);
  assert.doesNotMatch(await b.ev("joinButton.textContent"), /private/i);
});

test("table line: the keyboard reaches the door and the key, and Enter on the key picks it", async () => {
  await b.ev("document.getElementById('lobby-board').focus(); true");
  for (let i = 0; i < 12; i++) await b.key("ArrowDown");
  for (let i = 0; i < 12; i++) await b.key("ArrowRight");
  assert.match(await caption(), /^Private table/, "the key is the last point of the line");
  await b.key("Enter");
  assert.equal(await b.ev("privatePicked()"), true);
  await b.key("ArrowLeft");
  assert.match(await caption(), /^Open table/);
  await b.key("Enter");
  assert.equal(await b.ev("privatePicked()"), false);
  await b.ev("document.getElementById('lobby-board').blur(); true");
});

test("table line: a private table opened with the key on the board is private at the table", async () => {
  const key = await point("private");
  await rig.clickLobby(key.col, key.row);
  const start = await b.ev("(({ startRow, startCol }) => ({ row: startRow, col: startCol }))(window.GoLobbyIsland)");
  await rig.clickLobby(start.col, start.row);
  await b.waitFor("!!room && !!lastState && !gameEl.hidden", 15000, "the table");
  assert.equal(await b.ev("lastState.private"), true);
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.ev("setPrivatePick(false), true");
  rig.assertClean("the table line");
});

test("table line: an open lobby's islet carries the door beside its board size, an invitation's the key", async () => {
  const { Client } = colyseus();
  const open = await new Client(rig.server.ws).create("go_custom", { name: "Doorway", playerKey: `door-${Date.now()}`, size: 19 });
  const hidden = await new Client(rig.server.ws).create("go_custom", { name: "Keyhole", playerKey: `keyhole-${Date.now()}`, size: 9, private: true });
  others.push(open, hidden);
  await b.load("about:blank");
  await b.load(rig.url({ name: "Keyholder", nowelcome: "1", table: hidden.roomId }));
  const mark = (id) => b.ev(`(GoLobbyIslets.list().find((t) => t.roomId === ${JSON.stringify(id)}) || {}).mark || null`);
  await b.waitFor(`GoLobbyIslets.list().filter((t) => t.roomId === ${JSON.stringify(open.roomId)} || t.roomId === ${JSON.stringify(hidden.roomId)}).length === 2`, 12000, "both islets");
  await wait(300);
  assert.equal(await mark(open.roomId), "open");
  assert.equal(await mark(hidden.roomId), "private");
  rig.assertClean("the islets' marks");
});

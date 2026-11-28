// Private tables and "Your tables" in a real browser (tasks/2026-11-28_lobby_modes/PROPOSAL.md
// §3, §5): an invitation link (#table=<roomId>) puts its private table on the river and Play joins
// it; a private table shows the link to pass on; a game this browser sits at in another tab is
// listed on the home screen, and its button sits you back down. Tests share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const others = [];
before(async () => {
  rig = await guiRig();
  b = rig.browser;
});
after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const home = async (params = {}) => {
  await b.load("about:blank");
  await b.load(rig.url({ name: "Invitee", nowelcome: "1", ...params }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
};

test("invitation: a #table= link puts the private table on the river, and Play sits you down at it", async () => {
  const { Client } = colyseus();
  const host = await new Client(rig.server.ws).create("go_custom", { name: "Hostess", playerKey: `hostess-${Date.now()}`, size: 19, private: true });
  others.push(host);
  await home({ table: host.roomId });
  await b.waitFor(`GoLobbyIslets.list().some((t) => t.roomId === ${JSON.stringify(host.roomId)})`, 12000, "the invitation's islet");
  assert.match(await b.ev("joinButton.textContent"), /invitation/i, "Play says it joins the invitation");
  await rig.clickEl("#join-button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(host.roomId)} && !gameEl.hidden`, 15000, "a seat at the private table");
  assert.equal(await b.ev("lastState.private"), true);
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  rig.assertClean("the invitation");
});

test("invitation: a link to a table that is gone says so, and Play opens a table as usual", async () => {
  await home({ table: "nosuchroom" });
  await b.waitFor("/invitation/i.test(lobbyStatus.textContent)", 12000, "a word about the invitation");
  assert.match(await b.ev("lobbyStatus.textContent"), /started|closed/i);
  assert.doesNotMatch(await b.ev("joinButton.textContent"), /invitation/i);
  rig.assertClean("a stale invitation");
});

test("invitation: a private table opened from the home screen shows its link to pass on, with the table's id", async () => {
  await home();
  await b.ev("setPrivatePick(true), true");
  assert.match(await b.ev("joinButton.textContent"), /private/i, "Play says it opens a private table");
  await rig.clickEl("#join-button");
  await b.waitFor("!!room && !!lastState && !gameEl.hidden", 15000, "the private table");
  assert.equal(await b.ev("lastState.private"), true);
  await b.waitFor("!document.getElementById('invite-button').hidden", 5000, "the INVITE plank");
  await rig.clickEl("#invite-button");
  await b.waitFor("document.getElementById('invite-dialog').open", 3000, "the invitation dialog");
  const link = await b.ev("document.getElementById('invite-link').value");
  const hash = new URLSearchParams(new URL(link).hash.slice(1));
  assert.equal(hash.get("table"), await b.ev("room.roomId"), link);
  assert.equal(hash.get("server"), rig.server.ws, "this server, since it isn't the usual one");
  assert.ok(link.startsWith(await b.ev("location.origin")), "a link to this page");
  await rig.clickEl("#invite-close");
  await b.waitFor("!document.getElementById('invite-dialog').open", 3000, "the dialog to close");
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.ev("setPrivatePick(false), true");
  rig.assertClean("the private table");
});

test("your tables: a game this browser sits at in another tab is listed on the home screen, and its button sits you back down", async () => {
  await home({ name: "Wanderer" });
  await rig.joinWithBots([0, 1, 2]);
  const roomId = await b.ev("room.roomId");
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
  // Another tab of this browser: same key, but not the tab the table was open in.
  await b.ev("sessionStorage.clear(), true");
  await home({ name: "Wanderer" });
  assert.equal(await b.ev("gameEl.hidden"), true, "a fresh tab doesn't sit down by itself");
  await b.waitFor("!document.getElementById('your-tables').hidden", 12000, "Your tables");
  const text = await b.ev("document.getElementById('your-tables').textContent");
  assert.match(text, /13×13/, text);
  await rig.clickEl("#your-tables button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "back at that game");
  rig.assertClean("your tables");
});

// The waiting room's host and Start (inbox 2026-12-13, P6a), in a real browser. A table opened from the page
// is hosted: its fourth seat does not start the game, the host's START plank in the header does, and only
// the host seats bots. What the page may do and say is P.waitingRoom (tests/web/waitingRoom.test.mjs); the
// server's rules are in server/src/rooms/waitingRoom.test.ts. Tests share one page, in order.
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

const startShown = () => b.ev("!!document.getElementById('start-button') && !document.getElementById('start-button').hidden");
const note = () => b.ev("(document.getElementById('start-note') || { hidden: true }).hidden ? '' : document.getElementById('start-note').textContent");

test("waiting room: the creator of a table is its host; START shows once all four seats are taken, and a guest's Start is turned down", async () => {
  await rig.joinWithBots([0, 0], { start: false }); // the host and two Hontes: one seat open
  await b.waitFor("lastState && lastState.players.length === 3", 5000, "three seats");
  assert.equal(await b.ev("lastState.hasHost"), true, "a table the page opens is hosted");
  assert.equal(await b.ev("lastState.status"), "waiting");
  assert.equal(await startShown(), false, "a seat is open: nothing to start yet");
  assert.equal(await b.ev("botsButton.hidden"), false, "the host seats bots");

  const { Client } = colyseus();
  const roomId = await b.ev("room.roomId");
  const guest = await new Client(rig.server.ws).joinById(roomId, { name: "Guest", playerKey: `guest-${Date.now()}` });
  others.push(guest);
  const told = [];
  guest.onMessage("notice", (text) => told.push(String(text)));
  await b.waitFor("lastState.players.length === 4", 5000, "the fourth seat");
  assert.equal(await b.ev("lastState.status"), "waiting", "four seats do not start a hosted table");
  assert.equal(await startShown(), true, "the host may start now");
  assert.match(await note(), /start/i);
  assert.match(await b.ev("document.getElementById('hdr-label').dataset.text"), /^big_4\/4_/, "the header still counts the seats");

  guest.send("start");
  await until(() => told.length > 0, 3000, "the guest's notice");
  assert.match(told[0], /host/i);
  await wait(300);
  assert.equal(await b.ev("lastState.status"), "waiting", "a guest's Start did nothing");
});

test("waiting room: the host's START plank begins the game, and goes away", async () => {
  await rig.clickEl("#start-button");
  await b.waitFor("lastState.status === 'playing'", 5000, "the game under way");
  assert.equal(await startShown(), false);
  assert.equal(await note(), "");
  rig.assertClean("the host's page");
});

test("waiting room: a guest's page has no START and no ADD BOTS, and says whom the table waits for", async () => {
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
  host.send("addBots", { ids: ["pure", "pure"] });
  await until(() => host.state && host.state.players && host.state.players.length === 3, 5000, "the host's table with two bots");
  await b.ev(`joinLobby(${JSON.stringify(host.roomId)}); true`);
  await b.waitFor(`room && room.roomId === ${JSON.stringify(host.roomId)} && lastState.players.length === 4 && !!myPlayer`, 10000, "the guest's seat at Hosty's table");
  assert.equal(await b.ev("lastState.status"), "waiting", "the table waits for Hosty");
  assert.equal(await startShown(), false, "a guest has no START");
  assert.equal(await b.ev("botsButton.hidden"), true, "and does not seat bots");
  assert.match(await note(), /Waiting for Hosty to start/);

  host.send("start");
  await b.waitFor("lastState.status === 'playing'", 5000, "the host's Start");
  assert.equal(await note(), "");
  rig.assertClean("the guest's page");
});

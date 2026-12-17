// Kicking bots from the page (tasks/2026-12-17_kick-bots): a Kick button on every bot's plate for the
// table's creator, the open seat it leaves, and the running table back on the home screen for someone else.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

const { Client } = colyseus();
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

const names = () => b.ev(`Array.from(playersEl.querySelectorAll(".player-row .name")).map((n) => ({ name: n.textContent, clipped: n.scrollWidth > n.clientWidth + 1 }))`);
const buttons = "playersEl.querySelectorAll('.player-row .kick').length";

test("kick bots: every bot's plate has a Kick button, one click leaves an open seat, and the game waits there", async () => {
  await b.load(rig.url({ name: "Kicker", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page to be ready");
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState.status === 'playing'", 15000, "the game");
  await b.waitFor(`${buttons} === 3`, 5000, "a button per bot");
  await rig.clickEl(".player-row .kick");
  await b.waitFor("Array.from(lastState.players).some((p) => p.name === 'Open seat')", 8000, "the open seat");
  await b.waitFor(`${buttons} === 2`, 5000, "no button on the open seat");
  const plates = await names();
  assert.ok(plates.some((p) => p.name === "Open seat"), JSON.stringify(plates));
  assert.ok(plates.every((p) => !p.clipped), `every name fits its plate: ${JSON.stringify(plates)}`);

  for (let i = 0; i < 20; i++) {
    if (await b.ev("lastState.players[lastState.turnIndex].name === 'Open seat'")) break;
    const turn = await b.ev("lastState.turnCount");
    if (await b.ev("isMyTurn")) await b.ev("room.send('pass'), true");
    await b.waitFor(`lastState.turnCount > ${turn} || lastState.players[lastState.turnIndex].name === 'Open seat'`, 15000, "the turn to move on");
  }
  await b.waitFor("/Waiting for a new player/.test(document.getElementById('turn-indicator').textContent)", 5000, "the page to say it waits");
  rig.assertClean("the open seat");
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
});

test("kick bots: a running table with an open seat is an island on the home screen again, and a click sits you in it", async () => {
  const host = await new Client(rig.server.ws).create("go_custom", { name: "Elsewhere", playerKey: `elsewhere-${Date.now()}`, size: 9 });
  others.push(host);
  host.send("addBots", { ids: ["pure", "pure", "pure"] });
  await b.waitFor("joinButton.disabled === false", 15000, "the home screen");
  const id = JSON.stringify(host.roomId);
  await new Promise((resolve) => {
    const check = () => (host.state.status === "playing" ? resolve() : setTimeout(check, 100));
    check();
  });
  host.send("kickOutside", { color: Array.from(host.state.players).find((p) => p.bot).color });
  await b.waitFor(`GoLobbyIslets.list().some((t) => t.roomId === ${id} && t.phase === "idle")`, 30000, "the island");
  await rig.clickEl(`.islet-label[data-room="${host.roomId}"]`);
  await b.waitFor(`!!room && room.roomId === ${id} && !gameEl.hidden && !!myPlayer`, 15000, "the seat");
  assert.equal(await b.ev("lastState.status"), "playing");
  assert.equal(await b.ev("lastState.players.some((p) => p.name === 'Open seat')"), false);
  assert.equal(await b.ev(buttons), 0, "the latecomer is not the creator");
  rig.assertClean("the latecomer");
});

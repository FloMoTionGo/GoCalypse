// The bots' pace switch in "This table" (2026-12-17), in a real browser: the table's creator sees a two-way switch,
// Instant or 10 s, under the Bots row; flipping it changes the table for everyone, and anyone else sees the row and no
// switch. The rows are P.tableFacts (tests/web/tableFacts.test.mjs), the rules the server's (server/src/rooms/botPace.test.ts).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

const { Client } = colyseus();
let rig, b;
const others = [];

before(async () => {
  rig = await guiRig({ width: 1400, height: 1000 });
  b = rig.browser;
  await b.load(rig.url({ name: "Creator", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});
after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const open = async () => {
  await b.ev("helpButton.click(); true");
  await b.waitFor("welcomeEl.open", 3000, "How to play");
};
const close = async () => {
  await b.ev("if (welcomeEl.open) welcomeCloseButton.click(); true");
  await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
};
const botsRow = () => b.ev(`(document.querySelector('#welcome-table [data-fact="bots"] dd') || {}).textContent`);
/** The switch as the page shows it: visible or not, which side is on, its name. */
const sw = () =>
  b.ev(`(() => {
    const el = document.getElementById("bot-pace");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const radio = (v) => el.querySelector('input[value="' + v + '"]');
    return {
      shown: !el.hidden && r.width > 20 && r.height > 8,
      role: el.getAttribute("role"),
      name: el.getAttribute("aria-label"),
      labels: Array.from(el.querySelectorAll("label")).map((l) => l.textContent.trim()),
      instant: !!radio("instant") && radio("instant").checked,
      think: !!radio("think") && radio("think").checked,
      inRow: !!el.closest('#welcome-table [data-fact="bots"]'),
    };
  })()`);

test("bot pace: the creator of a table with bots sees a switch under Bots, on 10 s, with both sides named", async () => {
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState && lastState.status === 'playing'", 15000, "a game under way");
  await open();
  try {
    const s = await sw();
    assert.ok(s, "the switch is in the page");
    assert.equal(s.shown, true, "and on screen");
    assert.equal(s.inRow, true, "in the Bots row");
    assert.equal(s.role, "radiogroup");
    assert.match(s.name, /bots/i, "it has a name to a screen reader");
    assert.deepEqual(s.labels, ["Instant", "10 s"]);
    assert.deepEqual([s.instant, s.think], [false, true]);
    assert.equal(await botsRow(), "10 seconds a move");
  } finally {
    await close();
  }
  rig.assertClean("the switch");
});

test("bot pace: the facts sit in three groups, the game, the table and the night, each with a heading", async () => {
  await open();
  try {
    const groups = await b.ev(`Array.from(document.querySelectorAll("#welcome-table .table-group")).map((g) => ({
      id: g.dataset.group, heading: g.querySelector("h4").textContent, facts: Array.from(g.querySelectorAll("[data-fact]")).map((f) => f.dataset.fact),
    }))`);
    assert.deepEqual(groups, [
      { id: "game", heading: "The game", facts: ["board", "scoring", "prisoners"] },
      { id: "table", heading: "The table", facts: ["pace", "access", "bots"] },
      { id: "night", heading: "The night", facts: ["market", "storm", "river", "hand"] },
    ]);
    const box = await b.ev(`(() => {
      const r = document.getElementById("welcome-table").getBoundingClientRect();
      return { right: r.right, groups: Array.from(document.querySelectorAll("#welcome-table .table-group")).map((g) => { const q = g.getBoundingClientRect(); return [Math.round(q.left), Math.round(q.top), Math.round(q.right)]; }), boxRight: Math.round(r.right) };
    })()`);
    assert.equal(new Set(box.groups.map((g) => g[1])).size, 1, `the three groups stand side by side: ${JSON.stringify(box.groups)}`);
    assert.ok(box.groups.every((g) => g[2] <= box.boxRight), "and fit in the box");
  } finally {
    await close();
  }
});

test("bot pace: a click on Instant changes the table for everyone, the row says so, and the switch keeps its focus while the game goes on", async () => {
  await open();
  try {
    await rig.clickEl('#bot-pace label[data-pace="instant"]');
    await b.waitFor("lastState.botPace === 'instant'", 5000, "the table to be set to instant");
    await b.waitFor(`document.querySelector('#welcome-table [data-fact="bots"] dd').textContent === "instant moves"`, 3000, "the row to say so");
    const s = await sw();
    assert.deepEqual([s.instant, s.think], [true, false]);

    await b.ev(`document.querySelector('#bot-pace input[value="instant"]').focus(); true`);
    const turn = await b.ev("lastState.turnCount");
    if (await b.ev("isMyTurn")) await b.ev("room.send('pass'), true"); // the bots then play on, a patch for each move
    await b.waitFor(`lastState.turnCount > ${turn}`, 20000, "the game to go on");
    await b.waitFor("isMyTurn", 20000, "my turn again");
    assert.equal(await b.ev(`document.activeElement && document.activeElement.value`), "instant", "the switch was not rebuilt under the player's hands");

    await rig.clickEl('#bot-pace label[data-pace="think"]');
    await b.waitFor("lastState.botPace === 'think'", 5000, "the table to be set back");
    assert.equal(await botsRow(), "10 seconds a move");
    assert.deepEqual(await sw().then((x) => [x.instant, x.think]), [false, true]);
  } finally {
    await close();
  }
  rig.assertClean("flipping the switch");
});

test("bot pace: at a table someone else opened the row is there, the switch is not, and the creator's change shows at once", async () => {
  await b.ev("leaving = true, room.leave(true), true");
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.waitFor("joinButton.disabled === false", 15000, "the home screen to be ready");
  const host = await new Client(rig.server.ws).create("go_custom", { name: "Elsewhere", playerKey: `elsewhere-${Date.now()}`, size: 13 });
  others.push(host);
  host.send("addBots", { ids: ["pure", "pure"] });
  await b.waitFor(`GoLobbyIslets.list().some((t) => t.roomId === ${JSON.stringify(host.roomId)} && t.phase === "idle")`, 15000, "the table's island, settled");
  await rig.clickEl(`.islet-label[data-room="${host.roomId}"]`);
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(host.roomId)} && !!myPlayer && lastState.status === 'playing'`, 15000, "the seat at their table");
  await open();
  try {
    assert.equal(await botsRow(), "10 seconds a move", "a guest reads the pace");
    const s = await sw();
    assert.ok(!s || s.shown === false, `a guest has no switch: ${JSON.stringify(s)}`);
    host.send("setBotPace", { pace: "instant" });
    await b.waitFor(`document.querySelector('#welcome-table [data-fact="bots"] dd').textContent === "instant moves"`, 5000, "the open dialog to show the creator's change");
  } finally {
    await close();
  }
  rig.assertClean("the guest's table");
});

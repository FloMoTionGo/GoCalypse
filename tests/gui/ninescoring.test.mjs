// A 9x9 table starts on Japanese scoring (four colours, 2026-11-29): on so small a board one
// colour is usually taken off, and GoCalypse scoring's cap then leaves its two seats on nothing.
// Picking 9x9 on the lobby board picks Japanese with it; GoCalypse can still be picked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Niner", room: "go_debug", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});

after(async () => rig?.close());

const size = (n) => b.ev(`window.GoLobbyIsland.sizes.find((s) => s.size === ${n})`);
const mode = (id) => b.ev(`window.GoLobbyIsland.modes.find((m) => m.mode === "${id}")`);
const pick = async (p) => {
  await rig.clickLobby(p.col, p.row);
  await wait(150);
};
const picks = () => b.ev(`({ size: boardSizePick(), scoring: scoringPick(), said: document.getElementById("lobby-announce").textContent })`);

test("nine scoring: picking 9x9 on the lobby board picks Japanese scoring with it, and says so", async () => {
  assert.deepEqual(await b.ev("[boardSizePick(), scoringPick()]"), [13, "gocalypse"], "a first visit starts at 13x13, GoCalypse");
  await pick(await size(9));
  const r = await picks();
  assert.deepEqual([r.size, r.scoring], [9, "japanese"]);
  assert.match(r.said, /9×9 board picked/);
  assert.match(r.said, /Japanese scoring/);
});

test("nine scoring: leaving 9x9 gives GoCalypse scoring back when Japanese came with the board", async () => {
  await pick(await size(13));
  const r = await picks();
  assert.deepEqual([r.size, r.scoring], [13, "gocalypse"]);
  assert.match(r.said, /GoCalypse scoring/);
});

test("nine scoring: GoCalypse can still be picked for a 9x9 table, and stays picked", async () => {
  await pick(await size(9));
  await pick(await mode("gocalypse"));
  assert.deepEqual(await b.ev("[boardSizePick(), scoringPick()]"), [9, "gocalypse"]);
  assert.equal(await b.ev(`localStorage.getItem("gocalypse.scoring")`), "gocalypse", "and the page remembers it");
});

test("nine scoring: a scoring picked by hand is kept when the board changes", async () => {
  await pick(await size(13));
  await pick(await mode("chinese"));
  await pick(await size(9));
  assert.deepEqual(await b.ev("[boardSizePick(), scoringPick()]"), [9, "chinese"], "Chinese stays on 9x9");
  await pick(await size(19));
  assert.deepEqual(await b.ev("[boardSizePick(), scoringPick()]"), [19, "chinese"], "and after it");
  rig.assertClean("the lobby board");
});

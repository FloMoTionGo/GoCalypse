// The "?" point on the lobby board (tasks/2026-11-28_lobby_sign), in a real browser: between 13
// and 19 on the size line, a black stone on it asks for a table whose size the server draws,
// 14 to 18 lines. Tests in this file share one page, and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const home = async () => {
  await b.load(rig.url({ name: "Dicer", room: "go_debug", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
};

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await home();
});
after(async () => rig?.close());

const random = () => b.ev("window.GoLobbyIsland.random || null");

test("random size: the lobby board has a ? point between 13 and 19, under Start", async () => {
  const q = await random();
  assert.ok(q, "the board knows its ? point");
  const I = await b.ev("(({ sizes, startCol }) => ({ sizes: sizes.map((s) => [s.size, s.col, s.row]), startCol }))(window.GoLobbyIsland)");
  const at = (n) => I.sizes.find((s) => s[0] === n);
  assert.equal(q.row, at(13)[2], "on the size line");
  assert.ok(q.col > at(13)[1] && q.col < at(19)[1], `between 13 and 19: column ${q.col}`);
  assert.equal(q.col, I.startCol, "the centre column");
  assert.equal(await b.ev("boardSizePick()"), 13, "13 is still what a first visit gets");
});

test("random size: the sign says the ? point draws a board of 14 to 18 lines", async () => {
  const q = await random();
  const p = await rig.lobbyPoint(q.col, q.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/14 to 18/.test(document.getElementById('lobby-sign-text').textContent)", 3000, "the sign to say 14 to 18");
  assert.match(await b.ev("document.getElementById('lobby-caption').textContent"), /^Random board/);
});

test("random size: a black stone on ? picks it, Play says a random size, and the page remembers it", async () => {
  const q = await random();
  await rig.clickLobby(q.col, q.row);
  assert.equal(await b.ev("boardSizePick()"), 0, "the pick is the random table");
  assert.match(await b.ev("joinButton.textContent"), /random size/);
  assert.doesNotMatch(await b.ev("joinButton.textContent"), /0×0/);
  await home();
  assert.equal(await b.ev("boardSizePick()"), 0, "remembered");
  assert.match(await b.ev("joinButton.textContent"), /random size/);
});

test("random size: picking ? gives a board of 14 to 18 lines at the table", async () => {
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState && lastState.size > 13 && lastState.size < 19", 15000, "a table of 14 to 18 lines");
  const n = await b.ev("lastState.size");
  await b.waitFor(`scene && scene.layout.size === ${n}`, 5000, `a ${n}x${n} scene`);
  await wait(300);
  assert.equal(await b.ev("document.documentElement.scrollHeight > innerHeight"), false, "the stage fits the window");
  assert.equal(await b.ev("board.length"), n * n);
  rig.assertClean(`the ${n}x${n} table`);
});

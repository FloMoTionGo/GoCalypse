// The lobby's info sign (tasks/2026-11-28_lobby_sign), in a real browser: what the point under
// the pointer does is written on a sign that stands in the river right of the island's top, not
// in a line of text under the scene. It rises while the pointer is on the island and sinks
// again when it leaves. Tests in this file share one page, and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Reader", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});
after(async () => rig?.close());

const away = async () => {
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  await wait(350);
};
const over = async (col, row) => {
  const p = await rig.lobbyPoint(col, row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await wait(350);
};
/** The sign as the page lays it out: up or down, its words, and its box against the river's and the island's. */
const SIGN = `(() => {
  const el = document.getElementById("lobby-sign");
  if (!el) return null;
  const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  return {
    up: el.classList.contains("up"),
    text: document.getElementById("lobby-sign-text").textContent,
    sign: box(el), river: box(document.getElementById("logo")), isle: box(document.getElementById("lobby-board-wrap")),
  };
})()`;
const sign = () => b.ev(SIGN);
const point = (line, key, value) => b.ev(`(() => { const p = window.GoLobbyIsland.${line}.find((x) => x.${key} === ${JSON.stringify(value)}); return { col: p.col, row: p.row }; })()`);

test("lobby sign: a scoring mode under the pointer raises a sign in the river right of the island's top, with that mode on it", async () => {
  const jp = await point("modes", "mode", "japanese");
  await over(jp.col, jp.row);
  await b.waitFor(`(${SIGN} || {}).up === true`, 3000, "the sign to rise");
  const s = await sign();
  assert.match(s.text, /^Japanese scoring/, "the mode's own text");
  assert.match(s.text, /prisoner/, "and what it counts");
  assert.ok(s.sign.left >= s.river.left && s.sign.right <= s.river.right && s.sign.top >= s.river.top && s.sign.bottom <= s.river.bottom, `inside the river: ${JSON.stringify(s)}`);
  assert.ok(s.sign.left >= s.isle.right - 1, `right of the island: ${s.sign.left} against ${s.isle.right}`);
  assert.ok(s.sign.top < (s.isle.top + s.isle.bottom) / 2, "by the island's top half");
  const cn = await point("modes", "mode", "chinese");
  await over(cn.col, cn.row);
  assert.match((await sign()).text, /^Chinese scoring/, "the next mode's text as the pointer moves on");
  rig.assertClean();
});

test("lobby sign: a board size under the pointer is written on the sign too", async () => {
  const s19 = await point("sizes", "size", 19);
  await over(s19.col, s19.row);
  const s = await sign();
  assert.equal(s.up, true);
  assert.match(s.text, /^19×19 board/);
  assert.match(s.text, /full Go board/);
});

test("lobby sign: a bot's seat and Start are written on the sign as well", async () => {
  await over(await rig.botCol(0), 0);
  assert.match((await sign()).text, new RegExp(`^${await b.ev("BOT_OPTIONS[0].name")} as Player 2`));
  const I = await b.ev("(({ startRow, startCol }) => ({ startRow, startCol }))(window.GoLobbyIsland)");
  await over(I.startCol, I.startRow);
  assert.match((await sign()).text, /^Start/);
});

test("lobby sign: it sinks again when the pointer leaves the island", async () => {
  await away();
  await b.waitFor(`(${SIGN} || {}).up === false`, 3000, "the sign to sink");
});

test("lobby sign: the caption is no longer shown as a line of text under the scene", async () => {
  const r = await b.ev(`(() => {
    const c = document.getElementById("lobby-caption"), box = c.getBoundingClientRect();
    return { w: box.width, h: box.height, text: c.textContent.length, describes: document.getElementById("lobby-board").getAttribute("aria-describedby") };
  })()`);
  assert.ok(r.w <= 1 && r.h <= 1, `the caption takes no room on the page: ${r.w}x${r.h}`);
  assert.ok(r.text > 0, "it still holds the words for a screen reader");
  assert.equal(r.describes, "lobby-caption", "and still describes the board");
});

test("lobby sign: the keyboard's point is written on the sign while the board has the focus", async () => {
  await b.ev("document.getElementById('lobby-board').focus(); true");
  await b.key("ArrowDown");
  await b.waitFor(`(${SIGN} || {}).up === true`, 3000, "the sign to rise for the keyboard");
  assert.match((await sign()).text, /as Player 3/);
  await b.ev("document.getElementById('lobby-board').blur(); true");
  await b.waitFor(`(${SIGN} || {}).up === false`, 3000, "the sign to sink once the focus is gone");
  rig.assertClean();
});

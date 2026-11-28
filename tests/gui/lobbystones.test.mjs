// The lobby board's stones (tasks/2026-11-11_lobby_hover_stones), in a real browser: seven
// rows and seven columns with Start on the tengen (tasks/2026-11-21_welcome_lanterns_dead), a
// random two-look stone at every point, never the same beside or above it, the game's hover stone over an empty point and
// nothing at all over a placed one. Tests in this file share one page, and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Stoner", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});
after(async () => rig?.close());

/** The canvas around a point, as a short hash: whatever is drawn there right now. */
const snap = (col, row) => b.ev(`(() => {
  const I = window.GoLobbyIsland, p = I.point(${col}, ${row}), ctx = document.getElementById("lobby-board").getContext("2d");
  const d = ctx.getImageData(p.x - 12, p.y - 16, 25, 21).data; // stops inside the kaya: the frame below it is lit by the stone lantern, and flickers
  let h = 2166136261;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619);
  return (h >>> 0).toString(16);
})()`);
/** How many opaque pixels of the point's own stone the canvas draws differently (0: the stone is there as it is). */
const wrongPixels = (col, row) => b.ev(`(() => {
  const I = window.GoLobbyIsland, p = I.point(${col}, ${row}), ctx = document.getElementById("lobby-board").getContext("2d");
  const spr = G.stoneSprite(I.stoneAt(${col}, ${row})), x0 = p.x - ((spr.w - 1) >> 1), y0 = p.y - ((spr.h - 1) >> 1);
  const d = ctx.getImageData(x0, y0, spr.w, spr.h).data;
  let wrong = 0;
  for (let i = 0; i < spr.px.length; i++) {
    if (spr.px[i] === G.TRANSPARENT) continue;
    const [r, g, bl] = G.PALETTE_RGB[spr.px[i]];
    if (d[i * 4] !== r || d[i * 4 + 1] !== g || d[i * 4 + 2] !== bl) wrong++;
  }
  return wrong;
})()`);
/** Polls until `ok(await read())` holds (a slow machine draws its frames late); returns the last read. */
const settle = async (read, ok, label, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) assert.fail(`${label}: still ${JSON.stringify(v)}`);
    await wait(150);
  }
};
const away = async () => {
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  await wait(350);
};
const over = async (col, row) => {
  const p = await rig.lobbyPoint(col, row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await wait(350);
};

test("lobby board: seven columns and seven rows, the middle column free, and Start on the tengen", async () => {
  const I = await b.ev(`(({ rows, cols, startRow, freeRow, freeCol, tengen, colOf }) =>
    ({ rows, cols, startRow, freeRow, freeCol, tengen, bots: BOT_OPTIONS.map((_, i) => colOf(i)) }))(window.GoLobbyIsland)`);
  assert.equal(I.rows, 7);
  assert.equal(I.cols, 7, "six bots and a free column");
  assert.equal(I.freeCol, 3, "the free column is the middle one");
  assert.deepEqual(I.bots, [0, 1, 2, 4, 5, 6], "three bots on each side of it");
  assert.deepEqual(I.tengen, { col: 3, row: 3 }, "a real centre point");
  assert.equal(I.startRow, 3, "Start is the centre row");
  assert.equal(I.freeRow, 6);
  assert.equal(await b.ev(`document.querySelector('.board-label[data-row="3"]').textContent`), "Start");
  assert.equal(await b.ev(`document.querySelector('.board-label[data-row="6"]')`), null, "the free row has no label");
  assert.deepEqual(await b.ev(`Array.from(document.querySelectorAll('.board-label.bot')).map((el) => Number(el.dataset.col))`), [0, 1, 2, 4, 5, 6], "the bot initials stand over their columns");
});

test("lobby board: the scoring modes and the sizes sit mirrored round the centre column, under Start", async () => {
  const I = await b.ev("(({ modes, sizes }) => ({ modes: modes.map((m) => [m.col, m.row]), sizes: sizes.map((s) => [s.col, s.row]) }))(window.GoLobbyIsland)");
  assert.deepEqual(I.modes, [[2, 4], [3, 4], [4, 4]]);
  assert.deepEqual(I.sizes, [[1, 5], [2, 5], [4, 5], [5, 5]]);
});

test("lobby board: a click on the middle column seats nobody and leaves no stone, and the column right of it is the fourth bot's", async () => {
  await rig.clickLobby(3, 0);
  await wait(500);
  assert.equal(await b.ev("pickedTotal()"), 0, "no bot seated by the middle column");
  assert.ok((await wrongPixels(3, 0)) > 20, "and no stone stands on its point");
  await rig.clickLobby(4, 0);
  assert.deepEqual(await b.ev("pickedIds()"), [await b.ev("BOT_OPTIONS[3].id")]);
  await rig.clickLobby(4, 0, "right");
  assert.equal(await b.ev("pickedTotal()"), 0);
});

test("lobby stones: every point wears one of the 16 two-look stones, and none matches the point beside it or above it", async () => {
  const grid = await b.ev(`(() => {
    const I = window.GoLobbyIsland;
    return Array.from({ length: I.rows }, (_, r) => Array.from({ length: I.cols }, (_, c) => I.stoneAt(c, r)));
  })()`);
  const codes = await b.ev("G.LOBBY_STONE_CODES");
  assert.equal(grid.length, 7);
  for (let r = 0; r < 7; r++) for (let c = 0; c < grid[r].length; c++) {
    assert.ok(codes.includes(grid[r][c]), `(${c}, ${r}) is one of the 16`);
    if (c > 0) assert.notEqual(grid[r][c], grid[r][c - 1], `(${c}, ${r}) beside (${c - 1}, ${r})`);
    if (r > 0) assert.notEqual(grid[r][c], grid[r - 1][c], `(${c}, ${r}) under (${c}, ${r - 1})`);
  }
});

test("lobby stones: a black stone seats a bot and is drawn as that point's own stone, and the pick count follows", async () => {
  await rig.clickLobby(0, 0);
  assert.equal(await b.ev("pickedTotal()"), 1);
  await settle(() => wrongPixels(0, 0), (n) => n === 0, "the stone on the canvas is the point's stone");
  assert.equal(await wrongPixels(0, 0), 0, "the stone on the canvas is the point's stone");
});

test("lobby stones: hovering an already placed stone changes nothing: no ghost, no lift, no glow", async () => {
  await away();
  const alone = await snap(0, 0);
  await over(0, 0);
  const hovered = await snap(0, 0);
  await wait(700); // past a whole bob step
  const later = await snap(0, 0);
  assert.equal(hovered, alone, "the same pixels with the pointer on it");
  assert.equal(later, alone, "and still the same later");
  assert.equal(await wrongPixels(0, 0), 0);
});

test("lobby stones: hovering an empty point lifts its own stone and bobs it, as in the game", async () => {
  await away();
  const alone = await snap(1, 1);
  await over(1, 1);
  const seen = new Set();
  for (let i = 0; i < 16; i++) {
    seen.add(await snap(1, 1));
    await wait(150);
  }
  assert.ok(!seen.has(alone), "the stone is up over the point");
  assert.ok(seen.size >= 3, `it moves over two seconds (${seen.size} different frames)`);
  await away();
  assert.equal(await snap(1, 1), alone, "and is gone when the pointer leaves");
});

test("lobby stones: a white stone takes a placed bot off again", async () => {
  await rig.clickLobby(0, 0, "right");
  assert.equal(await b.ev("pickedTotal()"), 0);
});

test("lobby board: a click on the bottom row leaves no stone and changes no pick", async () => {
  await away();
  const empty = await snap(1, 6);
  await rig.clickLobby(1, 6);
  await wait(600);
  assert.equal(await b.ev("pickedTotal()"), 0, "no bot seated");
  assert.ok((await wrongPixels(1, 6)) > 20, "no stone on the point");
  await away();
  assert.equal(await snap(1, 6), empty, "the point looks as it did");
});

test("lobby board: the points beside Start offer nothing: no caption of their own, no stone, no join", async () => {
  const caption = () => b.ev("document.getElementById('lobby-caption').textContent");
  const I = await b.ev("(({ startRow, startCol }) => ({ startRow, startCol }))(window.GoLobbyIsland)");
  assert.equal(I.startCol, 3);
  await over(0, I.startRow);
  assert.doesNotMatch(await caption(), /free point/i, "left of Start: nothing is offered");
  assert.doesNotMatch(await caption(), /^Start/, "and it is not Start");
  assert.notEqual(await b.ev("document.getElementById('lobby-board').style.cursor"), "pointer", "the pointer shows nothing to click");
  await rig.clickLobby(0, I.startRow);
  await wait(600);
  assert.ok((await wrongPixels(0, I.startRow)) > 20, "a click there leaves no stone");
  assert.equal(await b.ev("!room && !lobbyEl.hidden"), true, "and joins no table");
  await over(I.startCol, I.startRow);
  assert.match(await caption(), /^Start/, "the centre point");
  await away();
});

test("lobby board: the keyboard passes the points that offer nothing, and Enter there plays no stone", async () => {
  const caption = () => b.ev("document.getElementById('lobby-caption').textContent");
  await b.ev("document.getElementById('lobby-board').focus(); true");
  for (let i = 0; i < 7; i++) await b.key("ArrowUp");
  for (let i = 0; i < 7; i++) await b.key("ArrowLeft");
  for (let i = 0; i < 3; i++) await b.key("ArrowDown");
  assert.match(await caption(), /^Nothing to play/, "column 1 of the Start row offers nothing");
  await b.key("Enter");
  await wait(600);
  const start = await b.ev("window.GoLobbyIsland.startRow");
  assert.ok((await wrongPixels(0, start)) > 20, "Enter there plays no stone");
  assert.equal(await b.ev("!room && !lobbyEl.hidden"), true, "and joins no table");
  for (let i = 0; i < 3; i++) await b.key("ArrowRight");
  assert.match(await caption(), /^Start/, "three steps right is Start");
  for (let i = 0; i < 3; i++) await b.key("ArrowLeft");
  await b.key("ArrowUp");
  assert.match(await caption(), /as Player 4/, "and back up in the first bot's column");
});

test("lobby board: a bot right of the free column is drawn in its own column, from the board and from the bot menu", async () => {
  await away();
  await rig.clickLobby(4, 0);
  await settle(() => wrongPixels(4, 0), (n) => n === 0, "the fourth bot's stone stands on column 5");
  assert.ok((await wrongPixels(3, 0)) > 20, "and no stone on the free column beside it");
  await rig.clickLobby(4, 0, "right");
  await b.ev("changePick(BOT_OPTIONS[5].id, 1); true"); // as the welcome dialog's bot menu does
  await settle(() => wrongPixels(6, 0), (n) => n === 0, "the sixth bot's stone stands on the last column");
  await b.ev("changePick(BOT_OPTIONS[5].id, -1); true");
  await settle(() => b.ev("pickedTotal()"), (n) => n === 0, "and off again");
});

test("lobby board: the keyboard comes back to its own column after the Scoring and Size rows", async () => {
  const caption = () => b.ev("document.getElementById('lobby-caption').textContent");
  const home = async () => {
    await b.ev("document.getElementById('lobby-board').focus(); true");
    for (let i = 0; i < 7; i++) await b.key("ArrowUp");
    for (let i = 0; i < 7; i++) await b.key("ArrowLeft");
  };
  await home();
  for (let i = 0; i < 3; i++) await b.key("ArrowRight");
  for (let i = 0; i < 3; i++) await b.key("ArrowDown");
  assert.match(await caption(), /^Start/, "down the middle column to Start");
  await b.key("ArrowDown");
  assert.match(await caption(), /^Japanese scoring/, "the mode under Start");
  await b.key("ArrowDown"); // the Size row has no point under Start: the nearest one
  assert.match(await caption(), /board/, "a size");
  await b.key("ArrowUp");
  await b.key("ArrowUp");
  assert.match(await caption(), /^Start/, "and back up on Start, not beside it");
  await home();
  for (let i = 0; i < 6; i++) await b.key("ArrowDown");
  for (let i = 0; i < 6; i++) await b.key("ArrowUp");
  assert.match(await caption(), new RegExp(`^${await b.ev("BOT_OPTIONS[0].name")} as Player 2`), "down the first column and back up it");
});

test("lobby board: a free point lights no row label", async () => {
  const hot = () => b.ev("Array.from(document.querySelectorAll('.board-label.hot')).map((el) => el.textContent)");
  const start = await b.ev("window.GoLobbyIsland.startRow");
  await over(0, start);
  assert.deepEqual(await hot(), [], "beside Start");
  await over(3, 0);
  assert.deepEqual(await hot(), [], "on the free column");
  await over(3, start);
  assert.deepEqual(await hot(), ["Start"], "while Start itself lights its label");
  await away();
});

test("lobby board: the keyboard stops on the size line, the bottom row is out of reach", async () => {
  await b.ev("document.getElementById('lobby-board').focus(); true");
  for (let i = 0; i < 9; i++) await b.key("ArrowDown");
  assert.match(await b.ev("document.getElementById('lobby-caption').textContent"), /board/, "still a size");
  await b.ev("document.getElementById('lobby-board').blur(); true");
  rig.assertClean("the lobby board");
});

// What each seat did on its latest turn, on its island (ideas.md section 13, P3): a stone's
// point written inside the stone it was played with, the stones it took as a badge on that
// stone, a pass as a word on the name plate, an item by its name under the island (a short
// word on the plate at 9x9, which has no water under an island). The logic is in
// tests/web/lastTurn.test.mjs; this is what the page makes of it. The seats are drawn by
// renderPlayers from made-up states and measured in the same evaluation, so no live update
// gets in between; the last test plays a real move against bots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { guiRig } from "./page.mjs";

let rig, b;
const LONG_NAME = "Rindfleischetikettierung"; // 24 code points: the server's cap

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Florian", room: "go_debug", nowelcome: "1" }));
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState.status === 'playing'", 15000, "the game to start");
});

after(async () => rig?.close());

const NONE = { lastKind: "", lastX: -1, lastY: -1, lastTook: 0, lastStone: "", lastItem: "" };

/** `seats` drawn as a made-up game on a `size` table, every island measured, then the live state drawn back. */
function madeUp(seats, size = 13) {
  return `(() => {
    const players = ${JSON.stringify(seats)}.map((s, i) => Object.assign({
      sessionId: "seat" + i, name: "Seat " + (i + 1), color: i + 1, connected: true, bot: false,
      passed: false, jar: 0, mist: false, twin: false, extra: 0, score: 0, fireflies: 0, finalScore: 0, place: 0,
      card: [0, 0, 0, 0, 0, 0, 0, 0, 0], powerups: [], ${JSON.stringify(NONE).slice(1, -1)},
    }, s));
    renderPlayers({ status: "playing", turnIndex: 0, size: ${size}, players,
      market: [{ id: "turn_lantern", name: "Turn the Lantern" }, { id: "stepping_stones", name: "Stepping Stones" }] });
    const box = (el) => { if (!el) return null; const q = el.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom, w: q.width, h: q.height }; };
    const out = {
      px: artPx(),
      rows: Array.from(playersEl.querySelectorAll(".player-row")).map((r) => {
        const chip = r.querySelector(".plate .last"), tag = r.querySelector(".last-tag"), badge = r.querySelector(".cap-badge");
        const name = r.querySelector(".name");
        return {
          row: box(r), plate: box(r.querySelector(".plate")), kata: !!r.querySelector(".card-mini"),
          nameClipped: name.scrollWidth > name.clientWidth + 1,
          stones: Array.from(r.querySelectorAll(".stones > img")).map((i) => ({ last: i.dataset.last || "", alt: i.alt, src: i.src })),
          badge: badge ? { took: badge.dataset.took, title: badge.title, box: box(badge) } : null,
          chip: chip ? { text: chip.dataset.text, title: chip.title, box: box(chip) } : null,
          tag: tag ? { text: tag.dataset.text, title: tag.title, box: box(tag) } : null,
        };
      }),
    };
    renderPlayers(lastState);
    return out;
  })()`;
}

test("lastturn: a stone's point is written inside the stone it was played with, the other stone stays plain", async () => {
  const m = await b.ev(madeUp([
    { lastKind: "move", lastX: 12, lastY: 11, lastStone: "pattern" },
    { lastKind: "move", lastX: 2, lastY: 3, lastStone: "base" },
    NONE, NONE,
  ]));
  const plain = await b.ev(madeUp([NONE, NONE, NONE, NONE]));
  assert.deepEqual(m.rows[0].stones.map((s) => s.last), ["", "M13"], "seat 1: its second stone");
  assert.deepEqual(m.rows[1].stones.map((s) => s.last), ["D3", ""], "seat 2: its first stone");
  assert.match(m.rows[0].stones[1].alt, /M13/, "the stone says it in words too");
  assert.notEqual(m.rows[0].stones[1].src, plain.rows[0].stones[1].src, "the stone with a point is not the plain stone");
  assert.equal(m.rows[0].stones[0].src, plain.rows[0].stones[0].src, "the other stone is");
  assert.equal(m.rows[1].stones[1].src, plain.rows[1].stones[1].src);
});

test("lastturn: a move that took stones wears the count as a badge on its stone", async () => {
  const m = await b.ev(madeUp([
    { lastKind: "move", lastX: 12, lastY: 11, lastStone: "pattern", lastTook: 2 },
    { lastKind: "move", lastX: 2, lastY: 3, lastStone: "base", lastTook: 0 },
    NONE, NONE,
  ]));
  assert.equal(m.rows[0].badge.took, "2");
  assert.match(m.rows[0].badge.title, /captured 2/);
  assert.equal(m.rows[1].badge, null, "no badge for a move that took nothing");
  assert.equal(m.rows[2].badge, null);
});

test("lastturn: a pass is a word on the name plate, and nothing hangs under the island", async () => {
  const m = await b.ev(madeUp([{ lastKind: "pass" }, NONE, NONE, NONE]));
  assert.equal(m.rows[0].chip.text, "PASS");
  assert.match(m.rows[0].chip.title, /Seat 1 passed/);
  assert.equal(m.rows[0].tag, null);
  assert.deepEqual(m.rows[0].stones.map((s) => s.last), ["", ""], "no stone carries a point after a pass");
  const { plate, chip } = m.rows[0];
  assert.ok(chip.box.l >= plate.l - 1 && chip.box.r <= plate.r + 1, "the chip is inside the plate");
});

test("lastturn: an item hangs under the island by its full name from 13x13 up", async () => {
  const m = await b.ev(madeUp([NONE, { lastKind: "item", lastItem: "turn_lantern" }, NONE, { lastKind: "item", lastItem: "stepping_stones" }]));
  assert.equal(m.rows[1].tag.text, "TURN THE LANTERN");
  assert.match(m.rows[1].tag.title, /Seat 2 used Turn the Lantern/);
  assert.equal(m.rows[1].chip, null, "nothing on the plate");
  assert.equal(m.rows[3].tag.text, "STEPPING STONES");
  const { row, tag } = m.rows[1];
  assert.ok(tag.box.t >= row.b - m.px * 2, "the tag hangs from the island's front edge");
  assert.ok(tag.box.l >= row.l - 1 && tag.box.r <= row.r + 1, "and stays within the island's width");
});

test("lastturn: on 9x9 an item is a short word on the plate, and nothing hangs under the island", async () => {
  const m = await b.ev(madeUp([NONE, { lastKind: "item", lastItem: "turn_lantern" }, NONE, NONE], 9));
  assert.equal(m.rows[1].chip.text, "TURN");
  assert.match(m.rows[1].chip.title, /Seat 2 used Turn the Lantern/);
  assert.equal(m.rows[1].tag, null);
});

test("lastturn: a stone whose colour is a secret, or both, goes on the plate with its point and its count", async () => {
  const m = await b.ev(madeUp([
    { lastKind: "move", lastX: 5, lastY: 5, lastStone: "", lastTook: 3 },
    { lastKind: "move", lastX: 1, lastY: 1, lastStone: "both" },
    NONE, NONE,
  ]));
  assert.equal(m.rows[0].chip.text, "F6");
  assert.match(m.rows[0].chip.title, /played F6, captured 3/);
  assert.deepEqual(m.rows[0].stones.map((s) => s.last), ["", ""], "no stone carries it");
  assert.equal(m.rows[0].badge, null);
  assert.equal(m.rows[1].chip.text, "B2");
});

test("lastturn: a seat that has not played shows nothing extra", async () => {
  const m = await b.ev(madeUp([NONE, NONE, NONE, NONE]));
  for (const r of m.rows) {
    assert.equal(r.chip, null);
    assert.equal(r.tag, null);
    assert.equal(r.badge, null);
    assert.deepEqual(r.stones.map((s) => s.last), ["", ""]);
  }
});

test("lastturn: a Kata card and a 24-letter name still leave a whole name and a whole chip", async () => {
  const card = [1, 0, 1, 0, 1, 0, 0, 0, 0];
  const m = await b.ev(madeUp([
    { name: LONG_NAME, lastKind: "pass", card, powerups: ["stone_card"] },
    { name: "Tenuki", bot: true, lastKind: "item", lastItem: "turn_lantern", card, powerups: ["stone_card"] },
    NONE, NONE,
  ]));
  const r = m.rows[0];
  assert.ok(r.kata, "the seat's Kata is drawn");
  assert.ok(!r.nameClipped, "the long name is not cut");
  // The longest name beside a chip cannot shrink to the 92 art px before a Kata (the font has a floor):
  // it takes the whole line, over the Kata's corner, as a name beside an AWAY stamp does (main.js fitPlayerNames).
  assert.ok(r.plate.w <= 117 * m.px + 1, `the plate stays on the island's first line (${r.plate.w} of ${117 * m.px})`);
  assert.ok(r.chip.box.l >= r.plate.l && r.chip.box.r <= r.plate.r + 1, "the chip is inside it");
  assert.equal(m.rows[1].tag.text, "TURN THE LANTERN", "an item's full name goes under the island, not on the crowded plate");
  assert.ok(m.rows[1].plate.w <= 92 * m.px + 1, "so its plate is as short as without it");
  // An ordinary name beside a pass chip and a Kata does stay before the Kata.
  const plain = await b.ev(madeUp([
    { name: "Florian", lastKind: "pass", card, powerups: ["stone_card"] },
    { name: "SwiftFalcon165", lastKind: "pass", card, powerups: ["stone_card"] },
    NONE, NONE,
  ]));
  for (const row of plain.rows.slice(0, 2)) {
    assert.ok(!row.nameClipped, "the name is whole");
    assert.ok(row.plate.w <= 92 * plain.px + 1, `the plate stays before the Kata (${row.plate.w} of ${92 * plain.px})`);
    assert.ok(row.chip.box.r <= row.plate.r + 1, "the chip is inside it");
  }
});

test("lastturn: the draw follows a seat's last turn when it changes", async () => {
  const first = await b.ev(madeUp([{ lastKind: "move", lastX: 0, lastY: 0, lastStone: "base" }, NONE, NONE, NONE]));
  const second = await b.ev(madeUp([{ lastKind: "move", lastX: 1, lastY: 1, lastStone: "base" }, NONE, NONE, NONE]));
  assert.equal(first.rows[0].stones[0].last, "A1");
  assert.equal(second.rows[0].stones[0].last, "B2");
});

test("lastturn: after a real move the seat shows where it played, in the stone it used", async () => {
  await rig.waitMyTurn();
  // A point nothing has taken yet: a bot may have played its Kata already (two stones around its centre), and a fixed
  // point near a corner can be one of them, which refuses the click. It is my turn, so no stone lands before mine.
  const at = await rig.freePoint();
  assert.ok(at, "a point on the board with nothing around it");
  const named = "ABCDEFGHJKLMNOPQRSTUVWXYZ"[at.y] + (at.x + 1); // rows A to Z without I, columns from 1
  await rig.playAt(at.x, at.y, "left", "myPlayer.lastKind === 'move'", "my move to reach my seat's last turn");
  const m = await b.ev(`(() => {
    const mine = Array.from(playersEl.querySelectorAll(".player-row")).find((r) => r.querySelector("img.you"));
    return { stones: Array.from(mine.querySelectorAll(".stones > img")).map((i) => i.dataset.last || ""), at: [myPlayer.lastX, myPlayer.lastY, myPlayer.lastStone] };
  })()`);
  assert.deepEqual(m.at, [at.x, at.y, "base"]);
  assert.deepEqual(m.stones, [named, ""], "my first stone carries the point");
  rig.assertClean("playing one move");
});

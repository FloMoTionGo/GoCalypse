// One pixel grid for the whole game screen (ideas.md §11.9) and the header in
// the game's own style (§11.8): the stage in art pixels, the scale k that fits
// it into the window in whole device pixels, and the header's sprites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { G, P } = loadWeb();
const RGB = new Set(G.PALETTE_RGB.map(([r, g, b]) => `${r},${g},${b}`));
const inPalette = (spr) => Array.from(spr.px).every((i) => i === 255 || RGB.has(G.PALETTE_RGB[i].join()));

test("stage: k is the largest scale that fills the window's physical pixels with the hand under the board, uncapped, never 0", () => {
  assert.equal(P.pickScale(1920, 950, 1, 13).k, 2);
  assert.equal(P.pickScale(1536, 760, 1.25, 13).k, 2, "the same physical pixels give the same k");
  assert.equal(P.pickScale(2560, 1310, 1, 13).k, 3, "1440p: a step more than 1080p");
  assert.equal(P.pickScale(3840, 2175, 1, 13).k, 5, "a 4K window: no cap");
  assert.equal(P.pickScale(3840, 2100, 1.5, 13).k, 7.5, "physical pixels, whatever the display scaling (a half step past 7: 7.5 fits 3150 px)");
  assert.equal(P.pickScale(300, 200, 1, 13).k, 1, "never 0");
  assert.equal(P.pickScale(2560, 1300, 1, 25).k, 2, "25x25 in 1440p, with the hand row");
});

test("stage: the hand stays under the board on every board size, whatever the window", () => {
  for (const size of [13, 19, 25]) {
    for (const [w, h, dpr] of [[1920, 950, 1], [1536, 864, 1.25], [2560, 1300, 1], [3840, 2175, 1]]) {
      assert.ok(!P.pickScale(w, h, dpr, size).handInSidebar, `${size}x${size} in ${w}x${h} at ${dpr}`);
    }
  }
});

test("home stage: k is the whole scale nearest to 75% of the window's physical pixels, never more than fits, never 0", () => {
  const stage = { w: 539, h: 455 }; // the narrowest scene and the home screen's height, in art px
  assert.equal(P.HOME.share, 0.75);
  assert.equal(P.pickHomeScale(1920, 950, 1, stage).k, 2, "1080p: 2 is nearer 75% than 1");
  assert.equal(P.pickHomeScale(1536, 760, 1.25, stage).k, 2, "the same physical pixels give the same k");
  assert.equal(P.pickHomeScale(2560, 1310, 1, stage).k, 2);
  assert.equal(P.pickHomeScale(3840, 2175, 1, stage).k, 4);
  assert.equal(P.pickHomeScale(3840, 1950, 1, stage).k, 3);
  assert.equal(P.pickHomeScale(300, 200, 1, stage).k, 1, "never 0");
  for (const [w, h] of [[1100, 950], [1920, 1000], [2560, 1440], [3840, 2400]]) {
    const { k } = P.pickHomeScale(w, h, 1, stage);
    assert.ok(stage.w * k <= w && stage.h * k <= h, `${w}x${h}: k=${k} fits`);
  }
});

test("home stage: the river spans 75% of the window's width at that scale, never narrower than the word", () => {
  const stage = { w: 539, h: 455 };
  assert.equal(P.pickHomeScale(1920, 950, 1, stage).sceneW, 720);
  assert.equal(P.pickHomeScale(3840, 2175, 1, stage).sceneW, 720);
  assert.equal(P.pickHomeScale(1000, 950, 1, stage).sceneW, 750);
  assert.equal(P.pickHomeScale(600, 950, 1, stage).sceneW, 539);
});

test("sprites: the big pixel font spells every capital letter, and the header's marks", () => {
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ?/-") {
    const g = G.FONT_BIG.glyphs[ch];
    assert.ok(g, `big ${ch}`);
    assert.equal(g.h, 6);
    assert.ok(g.bits.some(Boolean), `${ch} has ink`);
  }
  assert.ok(G.textWidth(G.FONT_BIG, "YOUR TURN") > 30);
});

test("sprites: a plank button is drawn to any size in the palette, with hover and disabled faces", () => {
  const faces = ["normal", "hover", "disabled"].map((state) => G.plankButton(30, 12, state));
  for (const f of faces) {
    assert.deepEqual([f.w, f.h], [30, 12]);
    assert.ok(inPalette(f));
  }
  assert.equal(new Set(faces.map((f) => f.px.join())).size, 3, "three different faces");
  const wide = G.plankButton(60, 12, "normal");
  assert.equal(wide.w, 60, "it stretches without blurring: drawn to size, not scaled");
});

test("sprites: the turn lantern holds a player's two stones, lit on their turn and dark otherwise", () => {
  const lit = G.turnLantern(1, true), dark = G.turnLantern(1, false), other = G.turnLantern(4, true);
  for (const l of [lit, dark, other]) {
    assert.ok(l.h <= 18 && l.w <= 24, `${l.w}x${l.h} fits the header`);
    assert.ok(inPalette(l));
  }
  assert.notEqual(lit.px.join(), dark.px.join());
  assert.notEqual(lit.px.join(), other.px.join(), "another player's stones");
});

// Under k = 2 a whole k wastes most of a laptop screen (REVIEW.md U1: a 1366x768
// laptop played a 256 px board in a corner), so the stage takes half steps
// there: 1.5 draws each art pixel as 1-2-1-2 device pixels, still crisp enough.
test("stage: under k = 2 the scale takes half steps, so a 1366x660 laptop plays at 1.5", () => {
  assert.equal(P.pickScale(1366, 660, 1, 13).k, 1.5, "a 1366x768 laptop at 100%");
  assert.equal(P.pickScale(1280, 720, 1, 13).k, 1.5, "a 720p window");
  assert.equal(P.pickScale(1024, 700, 1, 13).k, 1.5);
  assert.equal(P.pickScale(1920, 950, 1, 13).k, 2, "a whole step where no half step fits");
  assert.equal(P.pickScale(2560, 1310, 1, 13).k, 3);
  assert.equal(P.pickScale(300, 200, 1, 13).k, 1, "never under 1");
  assert.equal(P.pickScale(1366, 660, 1, 19).k, 1, "a 19x19 stage is 515 art px tall: 1.5 does not fit a 660 px window");
  assert.equal(P.pickScale(1920, 950, 1, 19).k, 1.5, "19x19 in a 1080p window: 1.5, where it used to get 1");
});

// Whole steps from 2 up left a 19x19 table in a 1604x1312 window at k = 2, a fifth of
// the window's height empty (one more whole step needs 1545 px): the half step
// is there from 2 up too (tasks/2026-12-13_scaling).
test("stage: from 2 up the scale takes half steps too, so a 19x19 table fills a 1604x1312 window's height at 2.5, not 2", () => {
  assert.equal(P.pickScale(1604, 1312, 1, 19).k, 2.5, "19x19 in the window of the report");
  assert.equal(P.pickScale(2560, 1310, 1, 19).k, 2.5, "19x19 in a maximised 1440p window");
  assert.equal(P.pickScale(3840, 2100, 1.5, 13).k, 7.5, "13x13 on a scaled 4K screen");
  assert.equal(P.pickScale(1920, 950, 1, 13).k, 2, "where the half step does not fit, the whole one stays");
  assert.equal(P.pickScale(2560, 1310, 1, 13).k, 3);
});

test("stage: k is always the largest half step that fits, on every board size and window", () => {
  for (const size of [9, 13, 19, 25]) {
    const s = P.stageSize(size);
    // As in pickScale: the art, and the three lines under the hand at their text floor.
    const need = (k) => (s.h - P.STAGE.status) * k + Math.max(P.STAGE.status * k, 3 * (11 * 1.2 + k));
    for (const [w, h, dpr] of [[1280, 720, 1], [1366, 660, 1], [1604, 1312, 1], [1920, 950, 1], [1920, 1200, 2], [2560, 1310, 1], [3440, 1310, 1], [3840, 2175, 1], [3840, 2100, 1.5]]) {
      const { k } = P.pickScale(w, h, dpr, size);
      const where = `${size}x${size} in ${w}x${h} at ${dpr}`;
      assert.equal(k * 2, Math.round(k * 2), `${where}: k = ${k} is a multiple of a half`);
      assert.ok(k >= 1, `${where}: never under 1`);
      if (k === 1) continue; // the floor: nothing fits, and 1 is what it gets
      assert.ok(s.w * k <= w * dpr && need(k) <= h * dpr, `${where}: k = ${k} fits`);
      assert.ok(s.w * (k + 0.5) > w * dpr || need(k + 0.5) > h * dpr, `${where}: k = ${k} + 0.5 does not`);
    }
  }
});

test("stage: the lines under the hand get their room at the text floor, so a window that fits the art but not the words steps down", () => {
  // Three lines of text never under 11 device px (style.css --min-font), 1.2 line height, a margin of one art px each.
  const words = 3 * 11 * 1.2 + 3 * 1.5;
  const s = P.stageSize(13), art = (s.h - P.STAGE.status) * 1.5;
  const wide = Math.ceil(s.w * 1.5) + 1; // wide enough at 1.5: the height decides
  assert.equal(P.pickScale(wide, Math.ceil(art + words) + 1, 1, 13).k, 1.5, "just enough for the words: 1.5");
  assert.equal(P.pickScale(wide, Math.floor(art + P.STAGE.status * 1.5), 1, 13).k, 1, "enough for the art at 1.5 but not for the words: 1");
});

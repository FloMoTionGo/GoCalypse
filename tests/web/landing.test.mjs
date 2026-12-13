// The Landing (tasks/2026-11-07_turn_landing/PLAN.md): the turn overview moves out
// of the sidebar into the river. Left of the deck, one island per seat in turn
// order (nothing hangs by it: whose turn it is shows on the island's row);
// lanterns drifting round the islands on loops of their own. The boat with the
// round on its sign drifts along the wide river at the bottom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { P } = loadWeb();
const SIZES = [13, 19, 25];
const OLD_WIDTH = { 13: 256, 19: 352, 25: 448 }; // the scene before the landing
const LANDING = 146;

/** The pixels of a box of an RGBA frame, as one string. */
function box(rgba, W, [x0, y0, w, h]) {
  const out = [];
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) out.push(rgba.slice((y * W + x) * 4, (y * W + x) * 4 + 3).join());
  return out.join("|");
}

/** How many pixels differ between two frames outside a box. */
function diffOutside(a, b, W, H, [x0, y0, w, h]) {
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h) continue;
    const i = (y * W + x) * 4;
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
  }
  return n;
}

const seatsLit = (lit) => [1, 2, 3, 4].map((color, i) => ({ color, lit: i === lit }));
const draw = (scene, state) => Uint8ClampedArray.from(scene.render({ board: [], ...state }));

/** Where two frames differ: the box round it, or null. */
function diffBox(a, b, W, H) {
  let out = null;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
    out = out || { x0: x, x1: x, y0: y, y1: y };
    out.x0 = Math.min(out.x0, x); out.x1 = Math.max(out.x1, x); out.y0 = Math.min(out.y0, y); out.y1 = Math.max(out.y1, y);
  }
  return out;
}

test("landing: the scene gains a landing 146 art px wide left of the deck, and the deck moves right with it", () => {
  for (const n of SIZES) {
    const L = P.computeLayout(n);
    assert.equal(L.landingW, LANDING, `${n}: the landing`);
    assert.equal(L.streamX1 + 2, OLD_WIDTH[n] + LANDING, `${n}: the channel and bank end wider by it alone`);
    assert.equal(L.boardX, LANDING + 13, `${n}: the deck after the landing and the old 13 px channel`);
    assert.equal(L.height, P.computeLayout(n).height);
  }
});

test("landing: four islands, one a seat, each centred on an eighth of the deck's height, with water all round it", () => {
  for (const n of SIZES) {
    const scene = P.createScene({ size: n });
    const L = scene.layout;
    assert.equal(L.islands.length, 4, `${n}: four islands`);
    L.islands.forEach((isl, i) => {
      const where = `${n}x${n} island ${i}`;
      const mid = isl.y + (isl.h + isl.front) / 2, want = L.boardY + ((2 * i + 1) * L.boardH) / 8;
      assert.ok(Math.abs(mid - want) <= 1, `${where}: centred on its eighth (${mid} vs ${want})`);
      assert.ok(isl.x >= 8 && isl.x + isl.w <= L.channelX0, `${where}: left of the channel`);
      assert.ok(L.boardX - L.channelX0 >= 21, `${where}: the channel holds a lantern and the boat`);
      const midY = isl.y + (isl.h >> 1), x = isl.x + (isl.w >> 1) + 7;
      assert.equal(scene.regionAt(isl.x + 20, isl.y + 10), P.REGION.ISLAND, `${where}: the island itself`);
      assert.equal(scene.regionAt(isl.x - 3, midY), P.REGION.WATER, `${where}: water on its left`);
      assert.equal(scene.regionAt(isl.x + isl.w + 3, midY), P.REGION.WATER, `${where}: water on its right`);
      assert.equal(scene.regionAt(x, isl.y - 3), P.REGION.WATER, `${where}: water above`);
      assert.equal(scene.regionAt(x, isl.y + isl.h + isl.front + 4), P.REGION.WATER, `${where}: water below`);
    });
  }
});

test("landing: the stage is wider by the landing alone, and a maximised window keeps the board's scale on every size", () => {
  // k per size [13, 19, 25]: width is free, the height decides (tasks/2026-11-07_turn_landing/stage-k-table.cjs
  // had whole steps from 2 up; the half steps of tasks/2026-12-13_scaling are the largest k that fits, checked by hand).
  const want = [[3840, 2260, [5, 4, 3.5]], [3840, 2030, [4.5, 3.5, 3]], [2560, 1310, [3, 2.5, 2]], [1920, 1070, [2.5, 2, 1.5]], [1920, 950, [2, 1.5, 1.5]], [1366, 650, [1.5, 1, 1]]];
  SIZES.forEach((n, i) => {
    assert.equal(P.stageSize(n).w, OLD_WIDTH[n] + LANDING + 72, `${n}: across: the old scene, the landing and the market's water`);
    for (const [w, h, ks] of want) assert.equal(P.pickScale(w, h, 1, n).k, ks[i], `${n}x${n} in ${w}x${h}`);
  });
});

test("landing: nothing hangs by an island: no post at its tip, no arm over the channel and no stones sign, whoever's turn it is", () => {
  const { G } = loadWeb();
  const INK = G.PALETTE_RGB[G.INDEX.K].join(), SLATE = G.PALETTE_RGB[G.INDEX.S].join();
  for (const n of SIZES) {
    const scene = P.createScene({ size: n });
    const L = scene.layout, W = scene.width;
    const at = (seats) => draw(scene, { time: 1, reducedMotion: true, seats });
    const none = at(undefined);
    const px = (x, y) => none.slice((y * W + x) * 4, (y * W + x) * 4 + 3).join();
    assert.equal(diffOutside(at(seatsLit(0)), none, W, scene.height, [0, 0, 0, 0]), 0, `${n}: the scene is the same on seat 1's turn`);
    assert.equal(diffOutside(at(seatsLit(2)), none, W, scene.height, [0, 0, 0, 0]), 0, `${n}: and on seat 3's`);
    L.islands.forEach((isl, i) => {
      const where = `${n}x${n} island ${i}`, postX = isl.x + isl.w - 2;
      for (let y = isl.y - 7; y < isl.y; y++) assert.equal(scene.regionAt(postX, y), P.REGION.WATER, `${where}: water where the post stood (${y})`);
      for (let x = postX; x <= L.channelCx + 1; x++) assert.equal(scene.regionAt(x, isl.y - 7), P.REGION.WATER, `${where}: water where the arm ran (${x})`);
      const post = [], arm = [];
      for (let y = isl.y - 7; y < isl.y; y++) post.push(px(postX, y));
      for (let x = postX; x <= L.channelCx + 1; x++) arm.push(px(x, isl.y - 7));
      assert.ok(post.some((c) => c !== SLATE), `${where}: no slate post`);
      assert.ok(arm.some((c) => c !== INK), `${where}: no ink arm`);
    });
  }
});

test("round boat: it drifts left and right along the wide river at the bottom on its own clock, only the number on its sign following the play", () => {
  const scene = P.createScene({ size: 19 });
  const L = scene.layout, W = scene.width, H = scene.height;
  const frame = (o) => draw(scene, { time: 1, seats: seatsLit(1), ...o });
  // The sign is what differs between round 4 and round 9.
  const sign = (ambientTime, seats = seatsLit(1)) => diffBox(frame({ ambientTime, seats, round: 4 }), frame({ ambientTime, seats, round: 9 }), W, H);
  const seen = new Set();
  for (const t of [0, 20, 40, 60, 80, 100, 120]) {
    const s = sign(t);
    assert.ok(s, `at ${t}s: the round on its sign`);
    assert.ok(s.y0 >= L.riverY0, `at ${t}s: on the wide river, below the deck (${s.y0})`);
    assert.ok(s.x0 >= 20 && s.x1 < L.streamX1, `at ${t}s: under the deck and the landing, not past the channel`);
    seen.add(s.x0);
  }
  assert.ok(seen.size >= 5, "it travels along the river");
  const a = sign(30), b = sign(31);
  assert.ok(Math.abs(a.x0 - b.x0) <= 6, `slowly: ${Math.abs(a.x0 - b.x0)} px in a second`);
  assert.equal(sign(45, seatsLit(2)).x0, sign(45, seatsLit(0)).x0, "a new turn doesn't move it");
  const still = (time) => draw(scene, { time, reducedMotion: true, round: 4 });
  assert.equal(box(still(1), W, [0, L.riverY0, W, H - L.riverY0]), box(still(9), W, [0, L.riverY0, W, H - L.riverY0]), "with reduced motion it holds still");
});

test("landing: lanterns drift round the islands on loops of their own, never over an island or the deck, each loop closing in LANDING_LOOP", () => {
  assert.ok(P.LANDING_LOOP >= 60, "a long loop, so the pattern doesn't show");
  for (const n of SIZES) {
    const scene = P.createScene({ size: n });
    const L = scene.layout;
    const first = scene.landingLanterns(0);
    assert.ok(first.length >= 8, `${n}: eight lanterns or more`);
    for (let t = 0; t < P.LANDING_LOOP; t += 0.25) {
      for (const p of scene.landingLanterns(t)) {
        const x0 = p.x - 3, x1 = p.x + 3, y0 = p.y - 3, y1 = p.y + 4; // the 7x8 lantern
        assert.ok(x0 >= 0 && x1 < L.boardX, `${n} at ${t}s: in the landing's water (${p.x},${p.y})`);
        for (const isl of L.islands) {
          const over = x1 >= isl.x && x0 < isl.x + isl.w && y1 >= isl.y && y0 < isl.y + isl.h + isl.front;
          assert.ok(!over, `${n} at ${t}s: a lantern over island at ${isl.y} (${p.x},${p.y})`);
        }
      }
    }
    assert.deepEqual(scene.landingLanterns(P.LANDING_LOOP), first, `${n}: the loops close`);
    const loops = scene.landingLoops;
    assert.ok(new Set(loops.map((l) => l.speed.toFixed(2))).size >= 4, `${n}: their speeds differ, no copied pattern`);
    assert.ok(new Set(loops.map((l) => `${l.from}-${l.to}`)).size >= 5, `${n}: round one, two or three islands`);
    for (let i = 0; i < 4; i++) assert.ok(loops.some((l) => l.from <= i && i <= l.to), `${n}: island ${i} has lanterns round it`);
  }
});

test("landing: the drifting lanterns are drawn where they float on the scene's ambient clock, and light the water round them", () => {
  const { G } = loadWeb();
  const AMBER = G.PALETTE_RGB[G.INDEX.A].join(), CREAM = G.PALETTE_RGB[G.INDEX.C].join();
  const scene = P.createScene({ size: 19 });
  const W = scene.width;
  for (const ambientTime of [2, 37.5]) {
    const rgba = draw(scene, { time: 1, ambientTime, seats: seatsLit(0) });
    const px = (x, y) => rgba.slice((y * W + x) * 4, (y * W + x) * 4 + 3).join();
    let drawn = 0, lit = 0;
    for (const p of scene.landingLanterns(ambientTime)) {
      let paper = 0, glow = 0;
      for (let y = p.y - 3; y <= p.y + 4; y++) for (let x = p.x - 3; x <= p.x + 3; x++) if (px(x, y) === AMBER || px(x, y) === CREAM) paper++;
      for (let y = p.y - 9; y <= p.y + 9; y++) for (let x = p.x - 9; x <= p.x + 9; x++) {
        const d = Math.hypot(x - p.x, y - p.y);
        if (d > 5 && d < 9 && scene.regionAt(x, y) === P.REGION.WATER && px(x, y) === AMBER) glow++;
      }
      if (paper >= 6) drawn++;
      if (glow >= 3) lit++;
    }
    // A lantern can pass behind a hanging lantern or the boat for a moment: most, not all.
    assert.ok(drawn >= 6, `at ${ambientTime}s: ${drawn} lanterns drawn where they float`);
    assert.ok(lit >= 6, `at ${ambientTime}s: ${lit} lanterns light the water round them`);
  }
});

// A storm over the landing (2026-12-07): the players' rows are the page's, laid over the
// islands' tops, so the canvas's dusk and rain fell under them and the rows stayed bright.
// The scene hands what the weather does there to a layer of its own, laid over the rows.
/** The islands' tops, inside their frames: where the players' rows lie. */
function islandTops(L) {
  return L.islands.map((isl) => [isl.x + isl.frame, isl.y + isl.frame, isl.w - 2 * isl.frame, isl.h - 2 * isl.frame]);
}
const inBox = (x, y, [x0, y0, w, h]) => x >= x0 && x < x0 + w && y >= y0 && y < y0 + h;
const STORM = { time: 5, ambientTime: 5, storm: { start: 0, seq: 1, strikes: [] }, turnCount: 0, stormUntil: 8, roundLength: 4 };

test("landing: a storm's dusk and rain fall over the players' islands too, on a weather layer laid above their rows", () => {
  for (const n of SIZES) {
    const scene = P.createScene({ size: n });
    const L = scene.layout, W = scene.width, H = scene.height;
    scene.render({ board: [], ...STORM });
    const layer = scene.weather;
    assert.ok(layer && layer.rgba && layer.rgba.length === W * H * 4, `${n}x${n}: a layer the scene's size`);
    assert.equal(layer.changed, true, `${n}x${n}: drawn this frame`);
    const tops = islandTops(L);
    const r = layer.rect;
    for (const t of tops) assert.ok(r.x <= t[0] && r.y <= t[1] && r.x + r.w >= t[0] + t[2] && r.y + r.h >= t[1] + t[3], `${n}x${n}: its rect covers every island's top`);
    const count = tops.map(() => 0);
    let outside = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (layer.rgba[(y * W + x) * 4 + 3] === 0) continue;
      const k = tops.findIndex((t) => inBox(x, y, t));
      if (k < 0) outside++;
      else count[k]++;
    }
    count.forEach((c, k) => assert.ok(c > 40, `${n}x${n}: island ${k + 1} lies under the weather (${c} px)`));
    assert.equal(outside, 0, `${n}x${n}: nothing on the layer off the islands' tops`);
  }
});

test("landing: with no weather the layer over the islands is clear, and it is only redrawn when that changes", () => {
  const scene = P.createScene({ size: 13 });
  scene.render({ board: [], time: 1, ambientTime: 1 });
  assert.ok(scene.weather.rgba.every((v, i) => i % 4 !== 3 || v === 0), "a calm scene: nothing on it");
  scene.render({ board: [], ...STORM });
  assert.ok(scene.weather.rgba.some((v, i) => i % 4 === 3 && v === 255), "a storm: weather on it");
  scene.render({ board: [], time: 30, ambientTime: 30, turnCount: 8, stormUntil: 8, roundLength: 4 });
  assert.equal(scene.weather.changed, true, "the storm gone: cleared once");
  assert.ok(scene.weather.rgba.every((v, i) => i % 4 !== 3 || v === 0), "and clear");
  scene.render({ board: [], time: 31, ambientTime: 31, turnCount: 9, stormUntil: 8, roundLength: 4 });
  assert.equal(scene.weather.changed, false, "then left alone");
});

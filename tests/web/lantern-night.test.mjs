// Lanterns that are off, and the Lantern Festival's night (tasks/2026-11-21_welcome_lanterns_dead):
// a river lantern or the stone lantern turned off is still drawn as a lantern, only its
// shine is gone; the festival's night is an even half-dark over the whole scene, not a
// dither pattern, with a soft glow round each of its lanterns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { G, P } = loadWeb();
const REGION_WATER = 1;
const PALETTE = new Set(G.PALETTE_RGB.map((c) => c.join()));

const blank = (n) => ({ board: new Array(n * n).fill(0), effects: [], overlays: [] });
const draw = (scene, state) => Uint8ClampedArray.from(scene.render(state));
const rgbAt = (rgba, W, x, y) => { const i = (y * W + x) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2]]; };
const sum = (c) => c[0] + c[1] + c[2];

/** How many opaque pixels of `spr`, its top-left at (x0, y0), the frame draws in another colour. */
function wrongPixels(rgba, W, spr, x0, y0) {
  let wrong = 0;
  for (let y = 0; y < spr.h; y++) for (let x = 0; x < spr.w; x++) {
    const v = spr.px[y * spr.w + x];
    if (v === G.TRANSPARENT) continue;
    if (rgbAt(rgba, W, x0 + x, y0 + y).join() !== G.PALETTE_RGB[v].join()) wrong++;
  }
  return wrong;
}

test("lantern off: a river lantern turned off is still drawn as a lantern, in its own colours", () => {
  const n = 19, scene = P.createScene({ size: n }), W = scene.width;
  const spr = G.ANIMS.floatLantern.frames[0];
  const corner = (f, frame) => [f.x - ((frame.w - 1) >> 1), f.y - ((frame.h - 1) >> 1)];
  let judged = 0;
  for (const t of [3, 20, 37, 54, 71, 88]) {
    const all = scene.floatersAt(t), base = { ...blank(n), time: t, ambientTime: t };
    const lit = draw(scene, base);
    // Lanterns clear of each other, and of whatever scenery is drawn over the river at this moment.
    const alone = all.filter((f) => f.x > 20 && f.y > 20 && f.x < W - 20 && f.y < scene.height - 20 &&
      all.every((o) => o === f || Math.max(Math.abs(o.x - f.x), Math.abs(o.y - f.y)) > 24) &&
      G.ANIMS.floatLantern.frames.some((frame) => wrongPixels(lit, W, frame, ...corner(f, frame)) === 0));
    if (t === 37) assert.ok(alone.length >= 3, `${alone.length} lanterns stand alone on the water`);
    const off = draw(scene, { ...base, outLanterns: alone.map((f) => f.i) });
    for (const f of alone) {
      assert.equal(wrongPixels(off, W, spr, f.x - ((spr.w - 1) >> 1), f.y - ((spr.h - 1) >> 1)), 0, `lantern #${f.i} at ${f.x},${f.y}`);
      judged++;
    }
  }
  assert.ok(judged >= 12, `${judged} lanterns judged over the six moments`);
});

test("lantern off: the stone lantern turned off is still drawn as a stone lantern, in its own colours", () => {
  const n = 13, scene = P.createScene({ size: n }), b = scene.stoneLantern, t = 37;
  const off = draw(scene, { ...blank(n), time: t, ambientTime: t, stoneLanternOut: true });
  assert.equal(wrongPixels(off, scene.width, G.ANIMS.toro.frames[0], b.x, b.y), 0);
});

/** The water pixels at least `far` px from every festival lantern and from the stone lantern. */
function farWater(scene, spots, far) {
  const b = scene.stoneLantern, cx = b.x + b.w / 2, cy = b.y + b.h / 2, out = [];
  for (let y = 0; y < scene.height; y++) for (let x = 0; x < scene.width; x++) {
    if (scene.regionAt(x, y) !== REGION_WATER) continue;
    if (Math.hypot(x - cx, y - cy) < far || spots.some((q) => Math.hypot(x - q.x, y - q.y) < far)) continue;
    out.push([x, y]);
  }
  return out;
}

test("festival night: away from every lantern each colour is an even half of itself, with no pattern", () => {
  const n = 13, scene = P.createScene({ size: n }), W = scene.width, seed = 5, spots = scene.festivalLayout(seed);
  const base = { ...blank(n), time: 17, ambientTime: 17, outLanterns: Array.from({ length: 12 }, (_, i) => i) };
  const day = draw(scene, base), night = draw(scene, { ...base, festival: { seed, start: 0 } });
  const points = farWater(scene, spots, 40);
  assert.ok(points.length > 2000, `${points.length} water pixels far from any lantern`);
  let uneven = 0;
  for (const [x, y] of points) {
    const a = rgbAt(day, W, x, y), b = rgbAt(night, W, x, y);
    if (a.some((v, k) => Math.abs(b[k] - v * 0.5) > 1)) uneven++;
  }
  assert.equal(uneven, 0, "every one of them at 50%");
});

test("festival night: it falls and lifts evenly over three seconds", () => {
  const n = 13, scene = P.createScene({ size: n }), W = scene.width, seed = 5, spots = scene.festivalLayout(seed);
  const [x, y] = farWater(scene, spots, 40)[0];
  const share = (time) => {
    const base = { ...blank(n), time, ambientTime: 17, outLanterns: Array.from({ length: 12 }, (_, i) => i) };
    return sum(rgbAt(draw(scene, { ...base, festival: { seed, start: 0 } }), W, x, y)) / sum(rgbAt(draw(scene, base), W, x, y));
  };
  assert.ok(Math.abs(share(1.5) - 0.75) < 0.03, `half way in: ${share(1.5)}`);
  assert.ok(Math.abs(share(P.FESTIVAL_SECONDS - 1.5) - 0.75) < 0.03, `half way out: ${share(P.FESTIVAL_SECONDS - 1.5)}`);
  assert.ok(Math.abs(share(17) - 0.5) < 0.02, `at its height: ${share(17)}`);
});

test("festival night: a risen lantern keeps its colours, and its glow fades out softly into the dark", () => {
  const n = 13, scene = P.createScene({ size: n }), W = scene.width, seed = 5, spots = scene.festivalLayout(seed);
  const base = { ...blank(n), time: 17, ambientTime: 17 };
  const day = draw(scene, base), night = draw(scene, { ...base, festival: { seed, start: 0 } });
  let centres = 0;
  for (const q of spots) if (PALETTE.has(rgbAt(night, W, q.x, q.y).join())) centres++;
  assert.equal(centres, spots.length, "the middle of every lantern is undimmed");
  // The share of the day's brightness left, by distance from the nearest lantern: it only ever falls, in many small steps.
  const rings = Array.from({ length: 30 }, () => [0, 0]);
  for (let y = 0; y < scene.height; y++) for (let x = 0; x < W; x++) {
    const d = Math.min(...spots.map((q) => Math.hypot(x - q.x, y - q.y)));
    if (d < 8 || d >= 30 || scene.regionAt(x, y) !== REGION_WATER) continue;
    rings[Math.floor(d)][0] += sum(rgbAt(night, W, x, y));
    rings[Math.floor(d)][1] += sum(rgbAt(day, W, x, y));
  }
  const share = rings.map(([a, b]) => (b ? a / b : null)).slice(8);
  assert.ok(share.every((v) => v !== null), "water at every distance");
  for (let i = 1; i < share.length; i++) assert.ok(share[i] <= share[i - 1] + 0.02, `darker further out: ${share.map((v) => v.toFixed(2)).join(" ")}`);
  assert.ok(share[0] > 0.7 && share[share.length - 1] < 0.56, `from bright to the night: ${share[0]} -> ${share[share.length - 1]}`);
  const colours = new Set();
  for (let i = 0; i < night.length; i += 4) colours.add(`${night[i]},${night[i + 1]},${night[i + 2]}`);
  assert.ok(colours.size > 40, `a soft fade has many shades: ${colours.size}`);
});

test("festival night: the hover stone and its coordinate tags are not dimmed", () => {
  const n = 13, scene = P.createScene({ size: n });
  const base = { ...blank(n), time: 17, ambientTime: 17, festival: { seed: 5, start: 0 }, myColor: 1 };
  const plain = draw(scene, base), hovered = draw(scene, { ...base, hover: { x: 3, y: 4 }, hoverKind: "stone" });
  let changed = 0, dimmed = 0;
  for (let i = 0; i < plain.length; i += 4) {
    if (plain[i] === hovered[i] && plain[i + 1] === hovered[i + 1] && plain[i + 2] === hovered[i + 2]) continue;
    changed++;
    if (!PALETTE.has(`${hovered[i]},${hovered[i + 1]},${hovered[i + 2]}`)) dimmed++;
  }
  assert.ok(changed > 50, `the hover shows: ${changed} pixels`);
  assert.equal(dimmed, 0, "all of it in the full palette colours");
});

test("festival night: a stone lantern that is off stays in the dark under a hover stone in its corner", () => {
  const n = 13, scene = P.createScene({ size: n }), W = scene.width, b = scene.stoneLantern, toro = G.ANIMS.toro.frames[0];
  const base = { ...blank(n), time: 17, ambientTime: 17, festival: { seed: 5, start: 0 }, stoneLanternOut: true, myColor: 1 };
  const plain = draw(scene, base), hovered = draw(scene, { ...base, hover: { x: n - 1, y: n - 1 }, hoverKind: "stone" });
  let lit = 0;
  for (let y = 0; y < toro.h; y++) for (let x = 0; x < toro.w; x++) {
    if (toro.px[y * toro.w + x] === G.TRANSPARENT) continue;
    if (rgbAt(plain, W, b.x + x, b.y + y).join() !== rgbAt(hovered, W, b.x + x, b.y + y).join()) lit++;
  }
  assert.equal(lit, 0, "no pixel of the lantern is spared the night by the hover behind it");
});

test("festival night: the frame after it carries nothing of it over", () => {
  const n = 13, scene = P.createScene({ size: n }), festival = { seed: 5, start: 0 };
  const after = { ...blank(n), time: P.FESTIVAL_SECONDS + 1, ambientTime: 17, hover: { x: 3, y: 4 }, hoverKind: "stone", myColor: 1 };
  const fresh = draw(P.createScene({ size: n }), after);
  draw(scene, { ...after, time: 17, festival });
  assert.ok(draw(scene, { ...after, festival }).every((v, i) => v === fresh[i]), "the same picture as on a scene that never saw a festival");
});

test("festival night: before it and after it the scene is in the five palette colours", () => {
  const n = 13, scene = P.createScene({ size: n }), festival = { seed: 5, start: 10 };
  for (const time of [9, 10 + P.FESTIVAL_SECONDS + 0.1]) {
    const rgba = draw(scene, { ...blank(n), time, ambientTime: time, festival });
    let bad = 0;
    for (let i = 0; i < rgba.length; i += 4) if (!PALETTE.has(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`)) bad++;
    assert.equal(bad, 0, `t=${time}`);
  }
});

test("festival night: at its height every festival lantern is on the border", () => {
  for (const n of [13, 19, 25]) {
    const scene = P.createScene({ size: n }), W = scene.width, seed = 5, spots = scene.festivalLayout(seed);
    const time = 17, base = { ...blank(n), time, ambientTime: time };
    const off = draw(scene, base), on = draw(scene, { ...base, festival: { seed, start: 0 } });
    for (const q of spots) {
      let differs = 0;
      for (let y = q.y - 3; y <= q.y + 3; y++) for (let x = q.x - 3; x <= q.x + 3; x++) {
        const i = (y * W + x) * 4;
        if (off[i] !== on[i] || off[i + 1] !== on[i + 1] || off[i + 2] !== on[i + 2]) differs++;
      }
      assert.ok(differs >= 12, `${n}: a lantern at ${q.x},${q.y}`);
    }
  }
});

test("9x9: the scene draws in the palette, lanterns turned off included", () => {
  const n = 9, scene = P.createScene({ size: n });
  for (const extra of [{}, { outLanterns: [0, 1, 2], stoneLanternOut: true }]) {
    const rgba = scene.render({ board: new Array(n * n).fill(0), effects: [], overlays: [], time: 25, ambientTime: 25, ...extra });
    let bad = 0;
    for (let i = 0; i < rgba.length; i += 4) if (!PALETTE.has(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`)) bad++;
    assert.equal(bad, 0, JSON.stringify(Object.keys(extra)));
  }
});

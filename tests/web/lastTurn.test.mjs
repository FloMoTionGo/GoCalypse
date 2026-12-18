// What the players panel says of a seat's latest turn (server PlayerState.last*): what P.lastTurn
// makes of it, and the stone with the point written in it (G.stoneWithText). The page draws
// them in renderPlayers; the DOM is in tests/gui/lastturn.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWeb } from "../lib/paths.mjs";

const { G, P } = loadWeb();

const seat = (fields) => ({ lastKind: "", lastX: -1, lastY: -1, lastTook: 0, lastStone: "", lastItem: "", ...fields });
const NAMES = { turn_lantern: "Turn the Lantern", stepping_stones: "Stepping Stones", mist: "Mist", firefly_jar: "Firefly Jar" };
const nameOf = (id) => NAMES[id];

test("a seat that has not played has no last turn", () => {
  assert.equal(P.lastTurn(seat({}), 13, nameOf), null);
});

test("a state from a server without the last-turn fields has no last turn either", () => {
  assert.equal(P.lastTurn({ name: "Old", color: 1, score: 3 }, 13, nameOf), null);
});

test("a stone with its colour known goes inside that stone, named like the board names its points", () => {
  const last = P.lastTurn(seat({ lastKind: "move", lastX: 12, lastY: 11, lastStone: "pattern" }), 13, nameOf);
  assert.equal(last.kind, "move");
  assert.equal(last.place, "stone");
  assert.equal(last.stone, "pattern");
  assert.equal(last.text, "M13");
  assert.equal(last.took, 0);
  assert.equal(last.speak, "played M13");
});

test("the stones a move captured go with it", () => {
  const last = P.lastTurn(seat({ lastKind: "move", lastX: 12, lastY: 11, lastStone: "base", lastTook: 2 }), 13, nameOf);
  assert.equal(last.took, 2);
  assert.equal(last.speak, "played M13, captured 2");
});

test("a stone whose colour is a secret or both goes on the plate instead of in a stone", () => {
  for (const lastStone of ["", "both"]) {
    const last = P.lastTurn(seat({ lastKind: "move", lastX: 0, lastY: 0, lastStone, lastTook: 1 }), 13, nameOf);
    assert.equal(last.place, "chip", `stone ${JSON.stringify(lastStone)}`);
    assert.equal(last.stone, null);
    assert.equal(last.text, "A1");
    assert.equal(last.took, 1);
  }
});

test("a pass goes on the plate in one word", () => {
  const last = P.lastTurn(seat({ lastKind: "pass" }), 13, nameOf);
  assert.equal(last.kind, "pass");
  assert.equal(last.place, "chip");
  assert.equal(last.text, "PASS");
  assert.equal(last.speak, "passed");
});

test("an item goes under the island, by its full name, from 13x13 up", () => {
  for (const size of [13, 19, 25]) {
    const last = P.lastTurn(seat({ lastKind: "item", lastItem: "turn_lantern" }), size, nameOf);
    assert.equal(last.kind, "item", `size ${size}`);
    assert.equal(last.place, "under", `size ${size}`);
    assert.equal(last.text, "TURN THE LANTERN", `size ${size}`);
    assert.equal(last.speak, "used Turn the Lantern", `size ${size}`);
  }
});

test("on 9x9 an item is a short word on the plate, since no water lies under an island", () => {
  const last = P.lastTurn(seat({ lastKind: "item", lastItem: "turn_lantern" }), 9, nameOf);
  assert.equal(last.place, "chip");
  assert.equal(last.text, "TURN");
  assert.equal(last.speak, "used Turn the Lantern");
  assert.equal(P.lastTurn(seat({ lastKind: "item", lastItem: "stepping_stones" }), 9, nameOf).text, "STEPS");
});

test("the Kata and the haiku have names the small font can draw", () => {
  assert.equal(P.lastTurn(seat({ lastKind: "item", lastItem: "stone_card" }), 13, nameOf).text, "KATA");
  assert.equal(P.lastTurn(seat({ lastKind: "item", lastItem: "haiku_river" }), 13, nameOf).text, "RIVER HAIKU");
  assert.equal(P.lastTurn(seat({ lastKind: "item", lastItem: "haiku_moon" }), 9, nameOf).text, "MOON");
});

test("an item the table's market does not list is named from its id", () => {
  const last = P.lastTurn(seat({ lastKind: "item", lastItem: "lily_pad" }), 13, nameOf);
  assert.equal(last.text, "LILY PAD");
  assert.equal(last.speak, "used Lily Pad");
});

test("a move with no point is no last turn at all", () => {
  assert.equal(P.lastTurn(seat({ lastKind: "move", lastX: -1, lastY: -1, lastStone: "base" }), 13, nameOf), null);
});

test("the small font draws an I, for the items' names", () => {
  const glyph = G.FONT_SMALL.glyphs.I;
  assert.ok(glyph, "an I glyph");
  assert.equal(glyph.w, 3);
  assert.equal(glyph.h, 5);
  const rows = [0, 1, 2, 3, 4].map((y) => Array.from(glyph.bits.slice(y * 3, y * 3 + 3)).join(""));
  assert.deepEqual(rows, ["111", "010", "010", "010", "111"]);
  assert.ok(G.textSprite(G.FONT_SMALL, "LILY PAD", G.INDEX.C).w > 0);
});

// ---- the stone with its point written in it -------------------------------------------------

const looks = [[1, "black"], [2, "white"], [5, "gray"], [7, "transparent"]];
const same = (a, b) => a.w === b.w && a.h === b.h;

test("a stone with a point in it is the stone's size", () => {
  for (const [code] of looks) {
    const plain = G.stoneSprite(code), marked = G.stoneWithText(code, "M13");
    assert.ok(same(plain, marked), `code ${code}`);
    assert.equal(marked.px.length, marked.w * marked.h);
  }
});

test("the point is written in the middle of the stone, inside its outline", () => {
  for (const [code] of looks) {
    const plain = G.stoneSprite(code), marked = G.stoneWithText(code, "M13");
    let changed = 0;
    for (let y = 0; y < plain.h; y++) {
      for (let x = 0; x < plain.w; x++) {
        const i = y * plain.w + x;
        if (plain.px[i] === marked.px[i]) continue;
        changed += 1;
        // The 3 x 5 letters sit on rows 5 to 9 and (three of them) columns 2 to 12; nothing round them changes.
        assert.ok(y >= 5 && y <= 9 && x >= 2 && x <= 12, `code ${code}: a pixel changed at ${x},${y}, outside the middle`);
      }
    }
    assert.ok(changed >= 10, `code ${code}: the point shows`);
  }
});

test("a point on a black stone is cream, on a white one ink", () => {
  const count = (spr, colour) => spr.px.filter((v) => v === colour).length;
  const black = G.stoneWithText(1, "M13"), blackPlain = G.stoneSprite(1);
  assert.ok(count(black, G.INDEX.C) > count(blackPlain, G.INDEX.C), "cream added on black");
  assert.equal(count(black, G.INDEX.K) < count(blackPlain, G.INDEX.K) + 1, true, "no ink added on black");
  const white = G.stoneWithText(2, "M13"), whitePlain = G.stoneSprite(2);
  assert.ok(count(white, G.INDEX.K) > count(whitePlain, G.INDEX.K), "ink added on white");
});

test("a point on a gray or see-through stone is written straight on the stone in ink, with no cream label behind it", () => {
  for (const code of [5, 7]) {
    const plain = G.stoneSprite(code), marked = G.stoneWithText(code, "M13");
    const mid = (spr, x, y) => spr.px[y * spr.w + x];
    // Inside the letters' box no pixel turns cream (no label disc), and the letters themselves are ink.
    let cream = 0, ink = 0;
    for (let y = 4; y <= 10; y++) for (let x = 1; x <= 13; x++) {
      if (mid(marked, x, y) === G.INDEX.C && mid(plain, x, y) !== G.INDEX.C) cream += 1;
      if (mid(marked, x, y) === G.INDEX.K && mid(plain, x, y) !== G.INDEX.K) ink += 1;
    }
    assert.equal(cream, 0, `code ${code}: no cream label (${cream} pixels turned cream)`);
    assert.ok(ink >= 8, `code ${code}: ink letters (${ink} pixels)`);
  }
});

test("a point on a gray or see-through stone is written in white straight on the stone, with no cream label behind it", () => {
  for (const code of [5, 7]) {
    const plain = G.stoneSprite(code), marked = G.stoneWithText(code, "M13");
    const glyph = G.textSprite(G.FONT_SMALL, "M13", G.INDEX.C);
    const ox = Math.floor((plain.w - glyph.w) / 2), oy = Math.floor((plain.h - glyph.h) / 2);
    let letters = 0;
    for (let y = 0; y < plain.h; y++) {
      for (let x = 0; x < plain.w; x++) {
        const i = y * plain.w + x;
        const gx = x - ox, gy = y - oy;
        const inLetter = gx >= 0 && gy >= 0 && gx < glyph.w && gy < glyph.h && glyph.px[gy * glyph.w + gx] !== G.TRANSPARENT;
        if (inLetter) {
          assert.equal(marked.px[i], G.INDEX.C, `code ${code}: the letter at ${x},${y} is white`);
          letters += 1;
        } else {
          assert.equal(marked.px[i], plain.px[i], `code ${code}: ${x},${y} is the plain stone, no label`);
        }
      }
    }
    assert.ok(letters >= 8, `code ${code}: white letters (${letters} pixels)`);
  }
});

test("writing a point in a stone leaves the plain stone alone", () => {
  const before = Array.from(G.stoneSprite(1).px);
  G.stoneWithText(1, "M13");
  assert.deepEqual(Array.from(G.stoneSprite(1).px), before);
});

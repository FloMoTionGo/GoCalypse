// Haiku points in a real browser (ideas.md §11.11): a glyph on each point still to
// collect, gone once a stone collects it, and the haiku's card in the hand with its
// level in pips. A debug room with three bots, without storms (their grey would
// hide whose stone is whose); the tests share one page and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { guiRig } from "./page.mjs";

let rig, b;
let point; // the haiku point this page collects: {x, y, haiku, line}

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Poet", room: "go_debug", nowelcome: "1", nostorm: "1" }));
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState.status === 'playing' && lastState.haiku && lastState.haiku.length === 9", 15000, "the game with its haiku");
});

after(async () => {
  await rig?.close();
});

test("haiku: each point still to collect is on the board as a glyph", async () => {
  await rig.waitMyTurn();
  point = await b.ev(`(() => { const p = Array.from(lastState.haiku).find((h) => !h.by && !board[h.y * lastState.size + h.x]); return p && { x: p.x, y: p.y, haiku: p.haiku, line: p.line }; })()`);
  assert.ok(point, "a haiku point free to take");
  assert.equal(await b.ev(`overlays.filter((o) => o.kind === "haiku").length`), await b.ev("Array.from(lastState.haiku).filter((h) => !h.by).length"));
  assert.equal(await b.ev(`overlays.some((o) => o.kind === "haiku" && o.x === ${point.x} && o.y === ${point.y} && o.axis === "${point.haiku}" && o.until === ${point.line})`), true);
});

test("haiku: a stone on it collects the line: the glyph goes, and the card comes with one pip lit", async () => {
  await rig.playAt(point.x, point.y, "left", `Array.from(lastState.haiku).some((h) => h.x === ${point.x} && h.y === ${point.y} && h.by === myPlayer.color)`, "the line collected");
  await b.waitFor(`!overlays.some((o) => o.kind === "haiku" && o.x === ${point.x} && o.y === ${point.y})`, 3000, "the glyph gone");
  await b.waitFor(`!!handEl.querySelector('.card.haiku-card[data-id="haiku_${point.haiku}"]')`, 5000, "the haiku's card in the hand");
  assert.equal(await b.ev(`handEl.querySelector('.card.haiku-card[data-id="haiku_${point.haiku}"]').dataset.level`), "1");
  assert.match(await b.ev(`handEl.querySelector('.card.haiku-card').getAttribute("aria-label")`), /level 1/i);
  rig.assertClean("the haiku");
});

test("haiku: the card highlights only the lines I collected of its haiku", async () => {
  const card = `handEl.querySelector('.card.haiku-card[data-id="haiku_${point.haiku}"]')`;
  assert.equal(await b.ev(`${card}.querySelectorAll(".haiku-line").length`), 3, "all three lines on the card");
  assert.deepEqual(await b.ev(`Array.from(${card}.querySelectorAll(".haiku-line.got")).map((el) => Number(el.dataset.line))`), [point.line]);
});

test("haiku: every power fits its card under the poem", async () => {
  const sizes = await b.ev(`(() => {
    const out = [];
    for (const h of HAIKU) h.powers.forEach((power, i) => {
      const card = document.createElement("div");
      card.className = "card haiku-card";
      const text = document.createElement("span");
      text.className = "card-text";
      text.textContent = h.lines.join(" / ") + " -- " + power;
      card.append(text);
      handEl.append(card);
      out.push({ id: h.id, level: i + 1, need: text.scrollHeight, has: text.clientHeight });
      card.remove();
    });
    return out;
  })()`);
  assert.equal(sizes.length, 9);
  for (const s of sizes) assert.ok(s.need <= s.has + 1, `${s.id} level ${s.level}: needs ${s.need}, has ${s.has}`);
});

test("haiku: 川 at level 3 marks every stone of my two colours, below that only my own", async () => {
  const v = await b.ev(`(() => {
    const realPlayer = myPlayer, realLevel = haikuLevel, real = selectedPowerup;
    myPlayer = Object.assign(Object.create(realPlayer), { color: 1 });
    selectedPowerup = "haiku_river";
    const codes = [1, 5, 3, 6, 2, 7, 4, 8, 10, 11, 12, 13];
    const at = (level) => { haikuLevel = () => level; return codes.filter((c) => mayCarry(c)); };
    const out = { two: at(2), three: at(3) };
    haikuLevel = realLevel; myPlayer = realPlayer; selectedPowerup = real;
    return out;
  })()`);
  assert.deepEqual(v.two, [1, 5, 10], "level 2: my own, the twin included");
  assert.deepEqual(v.three, [1, 5, 3, 6, 10, 11, 12], "level 3: black and gray whoever's, and any twin showing either");
});

test("haiku: 木 at level 3 sends the colour of each click, left then right and right then left", async () => {
  await b.ev(`(() => {
    window.__real = { send: room.send, level: haikuLevel };
    window.__seeds = [];
    room.send = function (type, msg) { if (type === "usePowerup") window.__seeds.push(msg); };
    haikuLevel = () => 3;
    return true;
  })()`);
  try {
    for (const [first, second] of [["left", "right"], ["right", "left"]]) {
      await b.ev(`setSelectedPowerup("haiku_tree"); true`);
      await rig.clickBoard(2, 2, first);
      await rig.clickBoard(9, 9, second);
    }
  } finally {
    await b.ev("room.send = window.__real.send; haikuLevel = window.__real.level; setSelectedPowerup(null); true");
  }
  const sent = await b.ev("window.__seeds");
  assert.deepEqual(sent.map((m) => [m.target.x, m.target2.x, m.axis, m.axis2]), [[2, 9, "base", "pattern"], [2, 9, "pattern", "base"]]);
});

// issues.md 2026-11-08: a haiku speaks of an item (the ferry, the sprout, the lantern) the player
// may never have seen, since the market stocks only some items a night. Resting the pointer on the
// card shows that item in a small box beside the enlarged card.
test("haiku: the item a haiku comes from follows its level: 川 the Ferry at level 1 and the Skiff after, 月 the Lantern Ward, 木 the Seedling", async () => {
  const ids = await b.ev(`(() => {
    const real = haikuLevel, out = {};
    try {
      for (const h of HAIKU) out[h.id] = [1, 2, 3].map((level) => { haikuLevel = () => level; return haikuSource("haiku_" + h.id).id; });
    } finally { haikuLevel = real; }
    return out;
  })()`);
  assert.deepEqual(ids, {
    moon: ["lantern_ward", "lantern_ward", "lantern_ward"],
    river: ["ferry", "skiff", "skiff"],
    tree: ["seedling", "seedling", "seedling"],
  });
});

test("haiku: the pointer on the hand's card shows the item it comes from in a box beside the enlarged card, gone when the pointer leaves", async () => {
  const want = { moon: "lantern_ward", river: "ferry", tree: "seedling" }[point.haiku];
  await b.ev("hideCardZoom(); setSelectedPowerup(null); true");
  const at = await b.ev(`(() => { const el = handEl.querySelector('.card.haiku-card[data-id="haiku_${point.haiku}"]'); el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  try {
    await b.waitFor("!!document.querySelector('.card.zoom.haiku-card')", 2000, "the haiku card enlarged");
    await b.waitFor("!!document.querySelector('.haiku-item')", 2000, "the item's box");
    const v = await b.ev(`(() => {
      const box = document.querySelector(".haiku-item"), r = box.getBoundingClientRect();
      const z = document.querySelector(".card.zoom.haiku-card").getBoundingClientRect();
      const item = HAIKU_ITEMS.find((i) => i.id === box.dataset.item);
      return {
        boxes: document.querySelectorAll(".haiku-item").length,
        item: box.dataset.item,
        text: box.textContent,
        name: item && item.name,
        description: item && item.description,
        art: !!box.querySelector("img"),
        onSale: Array.from(lastState.market).some((m) => m.id === box.dataset.item),
        apart: r.right <= z.left || r.left >= z.right || r.bottom <= z.top || r.top >= z.bottom,
        inView: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
        passes: getComputedStyle(box).pointerEvents,
      };
    })()`);
    assert.equal(v.boxes, 1, "one box");
    assert.equal(v.item, want, `the ${point.haiku} haiku at level 1`);
    assert.ok(v.name && v.text.includes(v.name), `the item's name in "${v.text}"`);
    assert.ok(v.text.includes(v.description), `the item's description in "${v.text}"`);
    assert.equal(v.art, true, "the item's card art");
    assert.match(v.text, v.onSale ? /On sale at the Night Market tonight/ : /Not at the Night Market tonight/);
    assert.equal(v.apart, true, "beside the enlarged card, not over it");
    assert.equal(v.inView, true, "inside the window");
    assert.equal(v.passes, "none", "the pointer passes through it to the hand");
  } finally {
    await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  }
  await b.waitFor("!document.querySelector('.card.zoom') && !document.querySelector('.haiku-item')", 2000, "the enlarged card and its box gone");
  rig.assertClean("the haiku item box");
});

test("haiku: a market card enlarged has no item box", async () => {
  const shown = await b.ev(`(() => {
    const card = itemCard("lily_pad");
    handEl.append(card);
    try { showCardZoom(card); return { zoom: !!document.querySelector(".card.zoom"), box: !!document.querySelector(".haiku-item") }; }
    finally { hideCardZoom(); card.remove(); }
  })()`);
  assert.deepEqual(shown, { zoom: true, box: false });
});

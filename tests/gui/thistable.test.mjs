// "This table" at the top of How to play (inbox 2026-12-13, P4): a box of the table's fixed facts, always open,
// and the scoring chapter open from the start. The facts themselves are P.tableFacts (tests/web/tableFacts.test.mjs);
// this file checks the page puts them on screen, for the table the player really sits at.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { guiRig } from "./page.mjs";

let rig, b;

before(async () => {
  rig = await guiRig({ width: 1400, height: 1000 });
  b = rig.browser;
  await b.load(rig.url({ name: "Reader", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});

after(async () => rig?.close());

const open = async () => {
  await b.ev("helpButton.click(); true");
  await b.waitFor("welcomeEl.open", 3000, "How to play");
};
const close = async () => {
  await b.ev("if (welcomeEl.open) welcomeCloseButton.click(); true");
  await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
};
/** Row id -> value, as the dialog shows it. */
const rows = () =>
  b.ev(`Object.fromEntries(Array.from(document.querySelectorAll("#welcome-table [data-fact]")).map((r) => [r.dataset.fact, r.querySelector("dd").textContent]))`);

test("this table: before sitting down there is no table to describe, and the box stays out of the general rules", async () => {
  await b.ev("document.getElementById('home-help').click(); true");
  await b.waitFor("welcomeEl.open", 3000, "How to play");
  try {
    assert.equal(await b.ev("!!document.getElementById('welcome-table')"), true, "the box is in the page");
    assert.equal(await b.ev("document.getElementById('welcome-table').hidden"), true, "and hidden until there is a table");
  } finally {
    await close();
  }
});

test("this table: a 13x13 GoCalypse table with bots tells its size, scoring, cap, pace, bots and the night, open and above the rules", async () => {
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState && lastState.status === 'playing'", 15000, "a game under way");
  await open();
  try {
    assert.deepEqual(await rows(), {
      board: "13×13",
      scoring: "GoCalypse",
      prisoners: "count up to the territory",
      pace: "Live",
      access: "Anyone, by quick join",
      bots: "10 seconds a move",
      market: "opens in round 6",
      storm: "a roll every 20 turns",
      river: "a roll every 5 turns",
      hand: "5 cards",
    });
    const box = await b.ev(`(() => {
      const el = document.getElementById("welcome-table");
      const r = el.getBoundingClientRect();
      const howTo = Array.from(welcomeEl.querySelectorAll("h3")).find((h) => /how to play/i.test(h.textContent));
      return {
        shown: !el.hidden && r.height > 20 && r.width > 100,
        folded: !!el.closest("details:not([open])"),
        aboveHowTo: r.bottom <= howTo.getBoundingClientRect().top + 1,
        heading: el.querySelector("h3").textContent,
      };
    })()`);
    assert.equal(box.shown, true, "on screen");
    assert.equal(box.folded, false, "not behind a fold");
    assert.equal(box.aboveHowTo, true, "above the rules");
    assert.equal(box.heading, "This table");
  } finally {
    await close();
  }
  rig.assertClean("the 13x13 table's facts");
});

test("this table: the scoring chapter is open from the start, before anyone has passed", async () => {
  await b.ev("passSeen = false; true");
  await open();
  try {
    assert.equal(await b.ev("document.getElementById('welcome-scoring-fold').open"), true);
    assert.ok((await b.ev("document.getElementById('welcome-scoring').getBoundingClientRect().height")) > 40, "its facts are on show");
  } finally {
    await close();
  }
});

test("this table: How to play opens at its top with the box in view, however far it was scrolled last time", async () => {
  await open();
  try {
    await b.ev("welcomeEl.querySelector('.welcome-body').scrollTop = 600; true");
    assert.ok((await b.ev("welcomeEl.querySelector('.welcome-body').scrollTop")) > 0, "scrolled down");
  } finally {
    await close();
  }
  await open();
  try {
    const at = await b.ev(`(() => {
      const r = document.getElementById("welcome-table").getBoundingClientRect();
      return { scrollTop: welcomeEl.querySelector(".welcome-body").scrollTop, top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight };
    })()`);
    assert.equal(at.scrollTop, 0, "from the top again");
    assert.ok(at.top >= 0 && at.bottom <= at.height, `the box is on screen: ${JSON.stringify(at)}`);
  } finally {
    await close();
  }
});

test("this table: a 9x9 Japanese table says every prisoner counts, and that the night's extras are none", async () => {
  await b.load("about:blank"); // a new address that differs only in its hash would not reload the page: it would still be at the 13x13 table
  await b.load(rig.url({ name: "Niner", nowelcome: "1", size: "9", scoring: "japanese" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState && lastState.size === 9 && lastState.status === 'playing'", 15000, "a 9x9 table");
  await open();
  try {
    const r = await rows();
    assert.equal(r.board, "9×9");
    assert.equal(r.scoring, "Japanese");
    assert.equal(r.prisoners, "every prisoner counts");
    assert.equal(r.extras, "none: pure Go, no Night Market, Kata, haiku, storm or river");
    for (const gone of ["market", "storm", "river", "hand"]) assert.equal(r[gone], undefined, `no ${gone} row on 9x9`);
  } finally {
    await close();
  }
  rig.assertClean("the 9x9 table's facts");
});

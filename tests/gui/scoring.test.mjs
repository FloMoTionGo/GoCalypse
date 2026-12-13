// Picking a table's scoring mode on the lobby board, and what the table then says about
// it. A debug room with three bots.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { guiRig } from "./page.mjs";

let rig, b;

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Scorer", room: "go_debug", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board");
});

after(async () => rig?.close());

test("scoring modes: the lobby board offers GoCalypse, Japanese and Chinese, GoCalypse to begin with", async () => {
  assert.deepEqual(await b.ev("window.GoLobbyIsland.modes.map((m) => m.mode)"), ["gocalypse", "japanese", "chinese"]);
  assert.equal(await b.ev("scoringPick()"), "gocalypse");
});

test("scoring modes: the lobby board labels the three modes GC, JP and CN", async () => {
  assert.deepEqual(await b.ev("window.GoLobbyIsland.modes.map((m) => m.label)"), ["GC", "JP", "CN"]);
});

test("scoring modes: the lobby board names the row", async () => {
  const row = await b.ev("window.GoLobbyIsland.modes[0].row");
  assert.equal(await b.ev(`document.querySelector('.board-label[data-row="${row}"]').textContent`), "Scoring");
});

test("scoring modes: a black stone on Japanese picks it, the page remembers it, and the table is Japanese", async () => {
  const p = await b.ev(`window.GoLobbyIsland.modes.find((m) => m.mode === "japanese")`);
  await rig.clickLobby(p.col, p.row);
  assert.equal(await b.ev("scoringPick()"), "japanese");
  await b.load(rig.url({ name: "Scorer", room: "go_debug", nowelcome: "1" }));
  await b.waitFor("!!window.GoLobbyIsland", 10000, "the lobby board again");
  assert.equal(await b.ev("scoringPick()"), "japanese", "remembered");
  await rig.joinWithBots([0, 0, 0]);
  await b.waitFor("lastState && lastState.status === 'playing'", 15000, "the table");
  assert.equal(await b.ev("lastState.scoring"), "japanese");
  rig.assertClean("the Japanese table");
});

test("scoring modes: How to play says how this table counts, and what happens to dead groups", async () => {
  await b.ev("helpButton.click(); true");
  await b.waitFor("welcomeEl.open", 3000, "How to play");
  const text = await b.ev("document.getElementById('welcome-scoring').textContent");
  assert.match(text, /Japanese/);
  assert.match(text, /every prisoner/i);
  assert.match(text, /dead/i);
  assert.match(text, /in doubt/i);
  await b.ev("welcomeCloseButton.click(); true");
  await b.waitFor("!welcomeEl.open", 3000, "How to play to close");
});

test("scoring modes: the results name the mode, say how many stones were dead, and spell Chinese totals as stones", async () => {
  const r = await b.ev(`(() => {
    const fake = Object.create(lastState);
    const players = Array.from(lastState.players).map((p, i) => Object.assign(Object.create(p), { place: i + 1, finalScore: 10 - i, baseTerritory: 6, patternTerritory: 7, baseCounted: 4, patternCounted: 3, basePrisoners: 1, patternPrisoners: 0 }));
    Object.defineProperty(fake, "players", { value: players });
    Object.defineProperty(fake, "scoring", { value: "chinese" });
    Object.defineProperty(fake, "deadStones", { value: [3, 4, 5] });
    openResult(fake);
    const out = { mode: document.getElementById("result-scoring").textContent, table: document.getElementById("result-table").textContent };
    resultEl.close();
    return out;
  })()`);
  assert.match(r.mode, /Chinese/);
  assert.match(r.mode, /3 dead stones/);
  assert.match(r.table, /6 territory \+ 4 stones/);
});

test("scoring modes: a GoCalypse table says that whatever stands is alive", async () => {
  const facts = await b.ev(`(() => {
    const fake = Object.create(lastState);
    Object.defineProperty(fake, "scoring", { value: "gocalypse" });
    return scoringFacts(fake).map((f) => f[2]).join(" ");
  })()`);
  assert.match(facts, /stands is alive/i);
  assert.match(facts, /never more/i);
});

test("scoring modes: How to play caps a Japanese table's prisoners above 9x9, and counts every one on 9x9", async () => {
  const facts = await b.ev(`(() => {
    const of = (size) => {
      const fake = Object.create(lastState);
      Object.defineProperty(fake, "scoring", { value: "japanese" });
      Object.defineProperty(fake, "size", { value: size });
      return scoringFacts(fake).map((f) => f[2]).join(" ");
    };
    return { big: of(13), small: of(9) };
  })()`);
  assert.match(facts.big, /never more than its territory/i, "13x13: the cap");
  assert.doesNotMatch(facts.small, /never more than its territory/i, "9x9: no cap");
  assert.match(facts.small, /no limit/i);
});

test("scoring modes: the lobby board says Japanese caps prisoners, but not on 9x9", async () => {
  const text = await b.ev(`window.GoLobbyIsland.modes.find((m) => m.mode === "japanese").text`);
  assert.match(text, /never more prisoners than territory/);
  assert.match(text, /9x9/);
});

// Lobby modes, finished (tasks/2026-12-05_lobby_modes_finish): How to play tells the table's own
// way in full, and the other two in a line each, so a player knows what the other tables mean.
test("scoring modes: How to play at a table explains its own way in full and names the other two ways in a line each", async () => {
  const facts = await b.ev(`(() => {
    const fake = Object.create(lastState);
    Object.defineProperty(fake, "scoring", { value: "chinese" });
    return scoringFacts(fake).map((f) => [f[1], f[2]]);
  })()`);
  const titles = facts.map((f) => f[0]);
  assert.ok(titles.includes("This table counts the Chinese way"), titles.join(" | "));
  const line = (title) => facts.find((f) => f[0] === title)?.[1] ?? "";
  assert.match(line("Japanese tables"), /every prisoner/i, "the Japanese way in a line");
  assert.match(line("GoCalypse tables"), /stands is alive/i, "the GoCalypse way in a line");
  assert.ok(!titles.includes("Chinese tables"), "its own way is not told twice");
});

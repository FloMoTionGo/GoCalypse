// The home screen in a real browser: logo, lobby board, bot picks, How to play,
// and the clean-console and accessible-name rules. Tests in this file share one
// page and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Tester" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
});
after(async () => rig?.close());

test("home: loads without errors, the lobby on show and the game hidden", async () => {
  assert.equal(await b.ev("document.title"), "GoCalypse");
  assert.equal(await b.ev("lobbyEl.hidden"), false);
  assert.equal(await b.ev("gameEl.hidden"), true);
  assert.equal(await b.ev("nameInput.value"), "Tester", "the name from the link");
  assert.equal(await b.ev("serverInput.value"), rig.server.ws, "the server from the link");
  assert.equal(await b.ev("joinButton.textContent"), "Play online");
  rig.assertClean();
});

test("home: the logo and the lobby board are drawn, sized, and not blank", async () => {
  await wait(300);
  for (const id of ["logo", "lobby-board"]) {
    const r = await b.ev(`(() => {
      const c = document.getElementById("${id}"), box = c.getBoundingClientRect();
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const colours = new Set();
      for (let i = 0; i < d.length; i += 16) colours.add(d[i] + "," + d[i + 1] + "," + d[i + 2] + "," + d[i + 3]);
      return { w: c.width, h: c.height, cssW: box.width, cssH: box.height, colours: colours.size };
    })()`);
    assert.ok(r.w > 0 && r.h > 0 && r.cssW > 0 && r.cssH > 0, `${id} has a size: ${JSON.stringify(r)}`);
    assert.ok(r.colours >= 3, `${id} is drawn: ${r.colours} colours`);
  }
});

test("home: nothing scrolls sideways at this window size", async () => {
  assert.ok(await b.ev("document.documentElement.scrollWidth <= window.innerWidth"));
});

/** The home screen as the page lays it out, in device px. */
const HOME_MEASURE = `(() => {
  const dpr = devicePixelRatio, logo = document.getElementById("logo"), l = logo.getBoundingClientRect();
  const j = joinButton.getBoundingClientRect(), foot = document.getElementById("home-footer").getBoundingClientRect();
  return {
    k: (l.height * dpr) / logo.height,
    logoW: l.width * dpr, winW: innerWidth * dpr, winH: innerHeight * dpr,
    logoMid: (l.left + l.width / 2) * dpr, joinMid: (j.left + j.width / 2) * dpr,
    joinFont: parseFloat(getComputedStyle(joinButton).fontSize) * dpr,
    tagFont: parseFloat(getComputedStyle(document.querySelector("#lobby .tagline")).fontSize) * dpr,
    bottom: foot.bottom * dpr,
    scrolls: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
  };
})()`;

test("home: one picture in whole pixels near 75% of the window, centred, its text scaled with it", async () => {
  const at = async (width, height) => {
    await b.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await wait(500);
    return b.ev(HOME_MEASURE);
  };
  // 1920x950 is k = 1, where text keeps its 11 device px floor; the text is compared from k = 2 up.
  const hd = await at(1920, 950), small = await at(2560, 1440), big = await at(3840, 2175);
  await b.cdp("Emulation.clearDeviceMetricsOverride", {});
  await wait(300);
  for (const [m, name] of [[hd, "1920x950"], [small, "2560x1440"], [big, "3840x2175"]]) {
    assert.ok(Number.isInteger(m.k) && m.k >= 1, `${name}: whole pixels, k=${m.k}`);
    assert.ok(m.logoW <= 0.75 * m.winW + 0.5 && m.logoW > 0.75 * m.winW - m.k - 0.5, `${name}: the river spans 75% of the width (${m.logoW} of ${m.winW})`);
    assert.ok(Math.abs(m.logoMid - m.winW / 2) <= 1, `${name}: the scene is centred (${m.logoMid})`);
    assert.ok(Math.abs(m.joinMid - m.winW / 2) <= 1, `${name}: Play is centred (${m.joinMid})`);
    assert.ok(m.bottom <= m.winH && !m.scrolls, `${name}: all of it fits the window`);
  }
  assert.ok(big.k > small.k, `a bigger window, a bigger picture: ${small.k} -> ${big.k}`);
  assert.ok(Math.abs(big.joinFont / big.k - small.joinFont / small.k) < 0.01, `Play's text scales with k: ${small.joinFont} -> ${big.joinFont}`);
  assert.ok(Math.abs(big.tagFont / big.k - small.tagFont / small.k) < 0.01, `the tagline too: ${small.tagFont} -> ${big.tagFont}`);
});

test("home: the empty name field reads YourNameHere", async () => {
  assert.equal(await b.ev("nameInput.getAttribute('placeholder')"), "YourNameHere");
});

test("home: the narrowest river still has water for a lobby islet beside the main island", async () => {
  await b.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1340, deviceScaleFactor: 1, mobile: false });
  await wait(500);
  try {
    const g = await b.ev("(({ W, islandX, islandW }) => ({ W, islandX, islandW }))(window.GoLogo.geometry())");
    const slots = await b.ev("window.GoLobbyIsletsCore.layoutSlots(window.GoLogo.geometry()).length");
    assert.ok(slots >= 1, `${slots} slots on a river ${g.W} wide with the island at ${g.islandX}, ${g.islandW} wide`);
  } finally {
    await b.cdp("Emulation.clearDeviceMetricsOverride", {});
    await wait(300);
  }
});

test("home: every button, link, input and canvas a user can reach has an accessible name", async () => {
  const unnamed = await b.ev(`Array.from(document.querySelectorAll("button, a[href], input, [role=button], canvas[tabindex]"))
    .filter((el) => !el.closest("[hidden]") && el.getAttribute("aria-hidden") !== "true" && el.tabIndex >= 0)
    .filter((el) => {
      const label = el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent.trim() ||
        (el.labels && Array.from(el.labels).map((l) => l.textContent.trim()).join("")) || el.getAttribute("placeholder");
      return !label;
    })
    .map((el) => el.outerHTML.slice(0, 80))`);
  assert.deepEqual(unnamed, []);
});

test("home: a black stone on the lobby board seats that column's bot, and the Join label follows", async () => {
  await rig.clickLobby(await rig.botCol(0), 0); // Honte as Player 2
  assert.deepEqual(await b.ev("pickedIds()"), ["pure"]);
  assert.equal(await b.ev("joinButton.textContent"), "Play with 1 bot");
  await rig.clickLobby(await rig.botCol(5), 1); // Ko as Player 3
  assert.deepEqual(await b.ev("pickedIds()"), ["pure", "shark"]);
  assert.equal(await b.ev("joinButton.textContent"), "Play with 2 bots");
  await b.waitFor("document.getElementById('lobby-announce').textContent === 'Ko seated as Player 3.'", 3000, "the screen-reader announcement");
});

test("home: a white stone (right click) takes a bot off again", async () => {
  await rig.clickLobby(await rig.botCol(5), 1, "right");
  assert.deepEqual(await b.ev("pickedIds()"), ["pure"]);
});

test("home: a black stone on a seat another bot holds replaces it", async () => {
  await rig.clickLobby(await rig.botCol(2), 0); // Moyo onto Honte's seat
  assert.deepEqual(await b.ev("pickedIds()"), ["pattern"]);
});

test("home: never more than 3 bots", async () => {
  await rig.clickLobby(await rig.botCol(0), 1);
  await rig.clickLobby(await rig.botCol(1), 2);
  assert.equal(await b.ev("pickedTotal()"), 3);
  await rig.clickLobby(await rig.botCol(4), 2); // replaces the seat's bot: still 3
  assert.equal(await b.ev("pickedTotal()"), 3);
  for (const [c, r] of [[2, 0], [0, 1], [4, 2]]) await rig.clickLobby(await rig.botCol(c), r, "right");
  assert.equal(await b.ev("pickedTotal()"), 0);
  assert.equal(await b.ev("joinButton.textContent"), "Play online");
});

test("home: the lobby board works from the keyboard: arrows move, Enter seats, Delete takes off", async () => {
  await b.ev("document.getElementById('lobby-board').focus(); true");
  for (let i = 0; i < (await rig.botCol(1)) - (await rig.botCol(0)); i++) await b.key("ArrowRight"); // from the first bot's column
  await b.key("Enter"); // Atsumi's column, row 0
  assert.deepEqual(await b.ev("pickedIds()"), ["careful"]);
  assert.match(await b.ev("document.getElementById('lobby-caption').textContent"), /Atsumi as Player 2/);
  await b.key("Delete");
  assert.deepEqual(await b.ev("pickedIds()"), []);
});

test("home: How to play opens the general rules; Escape closes them and they count as seen", async () => {
  await b.ev("document.getElementById('home-help').click(); true");
  await b.waitFor("welcomeEl.open", 3000, "the welcome dialog");
  assert.match(await b.ev("welcomeEl.textContent"), /How to play/);
  assert.equal(await b.ev("welcomeBotsEl.hidden"), true, "no bot menu without a table");
  await b.key("Escape");
  await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
  // The dialog's close event, which marks it seen, comes a task after `open` turns false.
  await b.waitFor("localStorage.getItem('gocalypse.welcomeSeen') === '1'", 2000, "the welcome marked seen");
  rig.assertClean("the home screen");
});

test("home: someone waiting at another board size is shown, and picking them sets that size", async () => {
  // A person at a 19x19 table on the rig's server, as the home screen sees them through GET /tables.
  const { Client } = colyseus();
  const waiting = await new Client(rig.server.ws).create("go_custom", { name: "Early", playerKey: `early-${Date.now()}`, size: 19 });
  try {
    await b.waitFor("/1 waiting at 19.19/.test(document.getElementById('lobby-presence').textContent)", 12000, "the presence line to name the table");
    assert.equal(await b.ev("document.getElementById('lobby-presence').hidden"), false);
    assert.equal(await b.ev("boardSize"), 13, "the pick is still the default");
    await rig.clickEl("#lobby-presence button");
    assert.equal(await b.ev("boardSize"), 19, "picking the table picks its size");
    assert.match(await b.ev("joinButton.textContent"), /19.19/, "the Play label follows");
    assert.match(await b.ev("joinButton.textContent"), /1 waiting/, "and says who is there");
  } finally {
    await leaveQuietly(waiting);
  }
  await b.waitFor("/Nobody is waiting/.test(document.getElementById('lobby-presence').textContent)", 12000, "the line to say nobody waits once they left");
  assert.equal(await b.ev("joinButton.textContent"), "Play online · 19×19", "no one to count any more");
  await b.ev("setBoardSize(13); true");
  rig.assertClean("the home screen");
});

// Lobby modes, finished (tasks/2026-12-05_lobby_modes_finish): quick join meets only the tables of
// the picked size and scoring, so the waiting line names each table's scoring, and Play counts
// only the people it would sit down with.
test("home: the waiting line names each table's scoring, and Play counts only the people at the picked size and scoring", async () => {
  await b.ev("setPacePick('live'); setScoringPick('gocalypse'); setBoardSize(13); true");
  const { Client } = colyseus();
  const waiting = await new Client(rig.server.ws).create("go_custom", { name: "Kansai", playerKey: `kansai-${Date.now()}`, size: 13, scoring: "japanese" });
  try {
    await b.waitFor("/1 waiting at 13.13/.test(document.getElementById('lobby-presence').textContent)", 12000, "the presence line to name the table");
    assert.match(await b.ev("document.getElementById('lobby-presence').textContent"), /1 waiting at 13.13, Japanese scoring/);
    assert.doesNotMatch(await b.ev("joinButton.textContent"), /waiting/, "Play online at a GoCalypse 13x13 would not meet them");
    await rig.clickEl("#lobby-presence button");
    assert.equal(await b.ev("scoringPick()"), "japanese", "picking the table picks its scoring");
    assert.equal(await b.ev("boardSize"), 13);
    assert.match(await b.ev("joinButton.textContent"), /1 waiting/, "now Play would sit down with them");
  } finally {
    await leaveQuietly(waiting);
    await b.ev("setScoringPick('gocalypse'); renderLobbyBots(); true");
  }
  await b.waitFor("/Nobody is waiting/.test(document.getElementById('lobby-presence').textContent)", 12000, "the line to say nobody waits once they left");
  rig.assertClean("the home screen");
});

test("home: How to play on the home screen explains the scoring picked on the lobby board, and the other two ways in a line each", async () => {
  const mode = (m) => b.ev(`window.GoLobbyIsland.modes.find((o) => o.mode === "${m}")`);
  const cn = await mode("chinese");
  await rig.clickLobby(cn.col, cn.row);
  assert.equal(await b.ev("scoringPick()"), "chinese");
  try {
    await b.ev("document.getElementById('home-help').click(); true");
    await b.waitFor("welcomeEl.open", 3000, "the welcome dialog");
    const text = await b.ev("document.getElementById('welcome-scoring').textContent");
    assert.match(text, /next table counts the Chinese way/i);
    assert.match(text, /Japanese tables/);
    assert.match(text, /GoCalypse tables/);
    assert.doesNotMatch(text, /Chinese tables/, "the picked way is told in full, not twice");
    await b.key("Escape");
    await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
  } finally {
    await b.ev("(() => { if (welcomeEl.open) welcomeEl.close(); return true; })()");
    const gc = await mode("gocalypse");
    await rig.clickLobby(gc.col, gc.row);
  }
  assert.equal(await b.ev("scoringPick()"), "gocalypse");
  rig.assertClean("the home screen");
});

test("home: with Japanese or Chinese picked, no scoring row of How to play runs past 34 words", async () => {
  const mode = (m) => b.ev(`window.GoLobbyIsland.modes.find((o) => o.mode === "${m}")`);
  try {
    for (const m of ["japanese", "chinese"]) {
      const o = await mode(m);
      await rig.clickLobby(o.col, o.row);
      assert.equal(await b.ev("scoringPick()"), m);
      await b.ev("document.getElementById('home-help').click(); true");
      await b.waitFor("welcomeEl.open", 3000, "the welcome dialog");
      const rows = await b.ev(`Array.from(document.querySelectorAll("#welcome-scoring p")).map((p) => [p.textContent.trim().split(/\\s+/).length, p.textContent.trim().slice(0, 40)])`);
      assert.ok(rows.length >= 8, `${m}: ${rows.length} rows`);
      for (const [count, text] of rows) assert.ok(count <= 34, `${m}: ${count} words in "${text}..."`);
      await b.key("Escape");
      await b.waitFor("!welcomeEl.open", 3000, "the dialog to close");
    }
  } finally {
    await b.ev("(() => { if (welcomeEl.open) welcomeEl.close(); return true; })()");
    const gc = await mode("gocalypse");
    await rig.clickLobby(gc.col, gc.row);
  }
  assert.equal(await b.ev("scoringPick()"), "gocalypse");
  rig.assertClean("the home screen");
});

// Review D4: a bot's tip on the lobby board, its kind and its powerups a line each.
test("home: a bot's tip gives its kind and its powerups a line each, no middle dot (D4)", async () => {
  const tips = await b.ev(`Array.from(document.querySelectorAll(".bot-tip")).map((t) => ({ text: t.textContent, kind: t.querySelector(".kind")?.textContent, items: t.querySelector(".items")?.textContent }))`);
  assert.ok(tips.length >= 6, `${tips.length} tips`);
  for (const t of tips) assert.doesNotMatch(t.text, /·/, t.text);
  const honte = tips.find((t) => t.text.startsWith("Honte"));
  assert.ok(honte, "Honte's tip");
  assert.equal(honte.kind, "Pure Go");
  assert.equal(honte.items, "No powerups");
});

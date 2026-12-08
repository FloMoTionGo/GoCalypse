// The browser as one of four humans at a debug table, the other three played by
// Colyseus clients from here (quick, so storms come round fast). Covers the
// storm's grey in the client (findings B6-B9, was findings-tests/client-browser.mjs)
// and the end of the game: Results. Tests in this file share one table and run in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, until, wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

const { Client } = colyseus();
let rig, b, others = [], playing = true;

/** The three other seats take their turns with random points that look free to them. */
async function playOthers() {
  while (playing) {
    for (const r of others) {
      const s = r.state;
      if (s.status !== "playing" || s.players[s.turnIndex]?.sessionId !== r.sessionId) continue;
      const me = Array.from(s.players).find((p) => p.sessionId === r.sessionId);
      const cells = Array.from(s.seen);
      const m = Array.from(me.misted || []);
      for (let i = 0; i + 1 < m.length; i += 2) cells[m[i]] = m[i + 1];
      const free = cells.map((c, i) => (c ? -1 : i)).filter((i) => i >= 0);
      const i = free[Math.floor(Math.random() * free.length)];
      r.send("move", { x: i % s.size, y: (i / s.size) | 0, axis: Math.random() < 0.5 ? "base" : "pattern" });
    }
    await wait(60);
  }
}

// The browser's own turns: random base stones on points that look free to it.
const AUTOPLAY = `window.__auto = setInterval(() => {
  if (!room || !isMyTurn || !lastState) return;
  const free = Array.from(board).map((c, i) => (c ? -1 : i)).filter((i) => i >= 0), n = lastState.size;
  const i = free[Math.floor(Math.random() * free.length)];
  room.send("move", { x: i % n, y: (i / n) | 0, axis: "base" });
}, 150); true`;

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Tester", room: "go_debug", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "Join to unlock");
  await b.ev("joinButton.click(); true");
  await b.waitFor("!!room && !!lastState", 15000, "a table");
  const roomId = await b.ev("room.roomId");
  for (const n of ["B", "C", "D"]) others.push(await new Client(rig.server.ws).joinById(roomId, { name: n, playerKey: `${n}-${Date.now()}` }));
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
});
after(async () => {
  playing = false;
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

test("table: a storm breaks during play and the client shows the cloudburst", async () => {
  const loop = playOthers();
  await b.ev(AUTOPLAY);
  await b.waitFor("lastStormSeq > 0", 180000, "a storm to break");
  await b.ev("clearInterval(window.__auto); true");
  assert.match(await b.ev("noticeEl.textContent"), /Thunder/);
  playing = false;
  await loop;
  playing = true;
  void playOthers(); // the others play on until it is my turn again
  await b.waitFor("storm === null && isMyTurn", 60000, "the cloudburst to pass and my turn");
  playing = false;
  assert.equal(await b.ev("stormGreys()"), true, "the grey is still on for the checks below");
});

// 2026-12-07: the players' rows lay over the canvas's weather, bright through the storm.
test("table: while the storm lasts its weather lies over the players' rows too, on a layer above them that takes no clicks", async () => {
  const r = await b.ev(`(() => {
    const el = document.getElementById("board-weather");
    if (!el) return { missing: true };
    const a = el.getBoundingClientRect(), c = boardEl.getBoundingClientRect();
    const rows = document.getElementById("players");
    const data = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    const tops = scene.layout.islands.slice(0, lastState.players.length).map((isl) => {
      let n = 0;
      for (let y = isl.y + isl.frame; y < isl.y + isl.h - isl.frame; y++)
        for (let x = isl.x + isl.frame; x < isl.x + isl.w - isl.frame; x++) if (data[(y * el.width + x) * 4 + 3]) n++;
      return n;
    });
    return { missing: false, same: el.width === boardEl.width && el.height === boardEl.height && Math.abs(a.left - c.left) < 1 && Math.abs(a.top - c.top) < 1 && Math.abs(a.width - c.width) < 1,
      after: !!(rows.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING), clicks: getComputedStyle(el).pointerEvents, tops };
  })()`);
  assert.equal(r.missing, false, "the layer is on the page");
  assert.ok(r.same, "it lies exactly over the board's canvas");
  assert.ok(r.after, "after the rows, so above them");
  assert.equal(r.clicks, "none");
  r.tops.forEach((n, k) => assert.ok(n > 0, `island ${k + 1}: the weather is on its row (${n} px)`));
  rig.assertClean();
});

/** In-page tools: turn every stone and owner to the next player's colour, and count changed pixels. */
const P2 = `window.__p2 = {
  rot(c) { return c >= 1 && c <= 4 ? (c % 4) + 1 : c >= 5 && c <= 8 ? ((c - 4) % 4) + 5 : c >= 10 && c <= 13 ? ((c - 9) % 4) + 10 : c; },
  recolor(b) { return Array.from(b, (c) => this.rot(c)); },
  diff(s1, s2) { const a = scene.render(s1).slice(), b = scene.render(s2); let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; },
}; true`;

test("table (B6): a recalled board is drawn as grey as the live one while the storm lasts", async () => {
  await b.ev(P2);
  await b.ev("window.__args = null; window.__r1 = scene.render; scene.render = function (...a) { window.__args = a[0]; return window.__r1.apply(this, a); }; true");
  const r = await b.ev(`(async () => {
    viewId = history[0].id;
    await new Promise((res) => setTimeout(res, 300));
    const a = window.__args;
    const out = { stones: a.board.filter(Boolean).length, stormTurnCount: a.stormTurnCount, turnCount, argUntil: a.stormUntil, liveUntil: stormUntil,
      diff: __p2.diff(a, Object.assign({}, a, { board: __p2.recolor(a.board) })) };
    viewId = null;
    scene.render = window.__r1;
    return out;
  })()`);
  assert.ok(r.stones > 0, JSON.stringify(r));
  assert.equal(r.stormTurnCount, r.turnCount);
  assert.equal(r.argUntil, r.liveUntil);
  assert.equal(r.diff, 0, "recolouring the recalled board changes no pixel");
});

test("table (B8): arming an own-stone item in the storm marks none of my stones, and the hint says why", async () => {
  const r = await b.ev(`(() => {
    const id = Array.from(OWN_STONE_TARGET_ITEMS).find((k) => marketItem(k));
    if (!id) return { skipped: true };
    setSelectedPowerup(id);
    const out = { storm: ownStoneHighlight(board), hint: boardHintEl.textContent };
    const keep = stormUntil; stormUntil = 0;
    out.calm = ownStoneHighlight([0, myPlayer.color, 0]); out.calmHint = targetingText();
    stormUntil = keep;
    setSelectedPowerup(null);
    return { storm: out.storm, calm: out.calm && out.calm.length, hint: out.hint, calmHint: out.calmHint };
  })()`);
  if (r.skipped) return; // this match's market stocks no own-stone item: nothing to arm
  assert.equal(r.storm, null);
  assert.ok(r.calm > 0);
  assert.match(r.hint, /storm hides/);
  assert.match(r.calmHint, /ember/);
});

test("table (B9): no stone preview over a rival's mist; one's own mist still offers it", async () => {
  const r = await b.ev(`(() => {
    // A free point nothing lies on: the storm before this test leaves fires, and nothing is offered over a fire.
    const n = lastState.size, i = Array.from(board).findIndex((c, k) => !c && !overlays.some((o) => o.x === k % n && o.y === ((k / n) | 0)));
    const x = i % n, y = (i / n) | 0, rival = myPlayer.color % 4 + 1, keep = hoverPoint;
    hoverPoint = { x, y };
    overlays.push({ kind: "mist", x, y, owner: rival });
    const theirs = hoverKind();
    overlays[overlays.length - 1].owner = myPlayer.color;
    const mine = hoverKind();
    overlays.pop();
    hoverPoint = keep;
    return { theirs, mine };
  })()`);
  assert.deepEqual(r, { theirs: "none", mine: "stone" });
});

test("table: four passes end the game and Results opens by itself with every seat", async () => {
  const onTurn = () => others.find((r) => r.state.players[r.state.turnIndex]?.sessionId === r.sessionId);
  for (let t = 0; t < 40; t++) {
    if (await b.ev("lastState.status === 'finished'")) break;
    if (await b.ev("isMyTurn")) await b.ev("passButton.click(); true");
    else onTurn()?.send("pass");
    await wait(150);
  }
  await b.waitFor("lastState.status === 'finished'", 10000, "the game to finish");
  await b.waitFor("resultEl.open", 5000, "Results to open");
  const r = await b.ev(`({
    rows: document.querySelectorAll("#result-table .result-row:not(.head)").length,
    summary: document.getElementById("result-summary").textContent,
    you: Array.from(document.querySelectorAll("#result-table .name")).filter((e) => /\\(you\\)/.test(e.textContent)).length,
    territory: document.getElementById("result-territory").children.length,
  })`);
  assert.equal(r.rows, 4);
  assert.equal(r.you, 1);
  assert.match(r.summary, /(wins|share first place) with \d+\./);
  assert.equal(r.territory, 1, "the territory diagram is drawn");
  assert.equal(await b.ev("passButton.hidden"), true);
  assert.equal(await b.ev("resultButton.hidden"), false);
});

test("table: Results shows one territory diagram for the whole board, captioned Territory", async () => {
  const r = await b.ev(`({
    owners: lastState.territoryOwner ? lastState.territoryOwner.length : -1,
    points: lastState.size * lastState.size,
    boards: document.querySelectorAll("#result-territory .territory-board").length,
    labels: Array.from(document.querySelectorAll("#result-territory .territory-label")).map((e) => e.textContent),
  })`);
  assert.equal(r.owners, r.points, "the server sent one owner per point");
  assert.equal(r.boards, 1);
  assert.deepEqual(r.labels, ["Territory"]);
});

test("table: Results draws no territory diagram for a server that sends no territoryOwner", async () => {
  const r = await b.ev(`(() => {
    const old = Object.create(lastState);
    Object.defineProperty(old, "territoryOwner", { value: undefined });
    renderResultTerritory(old);
    const none = document.getElementById("result-territory").children.length;
    renderResultTerritory(lastState);
    return { none, back: document.getElementById("result-territory").children.length };
  })()`);
  assert.deepEqual(r, { none: 0, back: 1 });
});

test("table: Results closes, and the Results button opens it again", async () => {
  await b.ev("resultCloseButton.click(); true");
  await b.waitFor("!resultEl.open", 3000, "Results to close");
  await b.ev("resultButton.click(); true");
  await b.waitFor("resultEl.open", 3000, "Results to open again");
  assert.match(await b.ev("roomStatusEl.textContent"), /Game finished/);
  rig.assertClean("the table");
});

test("table: Results shows prisoners past the cap as captured but not counted", async () => {
  // The finished table rarely has a colour that took more than it holds, so the
  // window is drawn once more from a copy of the state with one that has.
  const r = await b.ev(`(() => {
    const players = Array.from(lastState.players).map((p, i) => ({
      name: p.name, color: p.color, sessionId: p.sessionId, bot: p.bot, place: i + 1,
      baseTerritory: 4, basePrisoners: i === 0 ? 9 : 2, patternTerritory: 6, patternPrisoners: 0,
      baseCounted: i === 0 ? 4 : 2, patternCounted: 0,
      finalScore: 6, tiebreak: i === 0 ? 8 : 6,
    }));
    openResult({ players, size: lastState.size });
    const row = document.querySelectorAll("#result-table .result-row:not(.head)")[0];
    const sides = Array.from(row.querySelectorAll(".side"));
    const out = { total: sides[0].querySelector(".side-total").textContent,
      breakdown: sides[0].querySelector(".side-breakdown").textContent,
      title: sides[0].title,
      hint: document.querySelector("#result .hint").textContent };
    openResult(lastState);
    return out;
  })()`);
  assert.match(r.total, / 8$/);
  assert.equal(r.breakdown, "4 territory + 4 of 9 captured");
  assert.match(r.title, /only 4 count/);
  assert.match(r.hint, /never more prisoners than territory/);
  rig.assertClean("the table");
});

test("table: the hint under Results tells how this table counted: Japanese capped above 9x9, every prisoner on 9x9", async () => {
  const hints = await b.ev(`(() => {
    const hintOf = (scoring, size) => {
      openResult({ players: Array.from(lastState.players), size, scoring });
      return document.querySelector("#result .hint").textContent;
    };
    const out = { japanese: hintOf("japanese", 13), japanese19: hintOf("japanese", 19), japanese9: hintOf("japanese", 9), chinese: hintOf("chinese", 13) };
    openResult(lastState);
    return out;
  })()`);
  assert.match(hints.japanese, /never more prisoners than territory/, "Japanese on 13x13 has the cap");
  assert.match(hints.japanese19, /never more prisoners than territory/, "and on 19x19");
  assert.doesNotMatch(hints.japanese9, /never more prisoners/, "a 9x9 Japanese table has no cap");
  assert.match(hints.japanese9, /every one/);
  assert.doesNotMatch(hints.chinese, /never more prisoners/, "Chinese counts no prisoners");
  assert.match(hints.chinese, /prisoners don't count/);
  rig.assertClean("the table");
});

test("table: opening How to play draws the bots menu for the room as it stands", async () => {
  // A finished table has no seats to fill, so a section left showing must go as the dialog opens.
  const hidden = await b.ev(`(() => {
    welcomeBotsEl.hidden = false;
    openWelcome(lastState);
    const now = welcomeBotsEl.hidden;
    welcomeEl.close();
    return now;
  })()`);
  assert.equal(hidden, true);
  rig.assertClean("the table");
});

test("table: Results from a server without the prisoner cap counts every prisoner and highlights its score", async () => {
  // The Pages client ships before the Fly server: a server from before the cap
  // sends no counted prisoners, and its scores count every one. The window must
  // show that server's own totals, and mark the one that is the score.
  const r = await b.ev(`(() => {
    const players = Array.from(lastState.players).map((p, i) => ({
      name: p.name, color: p.color, sessionId: p.sessionId, bot: p.bot, place: i + 1,
      baseTerritory: 5, basePrisoners: 14, patternTerritory: 20, patternPrisoners: 17,
      finalScore: 19, tiebreak: 37,
    }));
    openResult({ players, size: lastState.size });
    const row = document.querySelectorAll("#result-table .result-row:not(.head)")[0];
    const side = row.querySelectorAll(".side")[0];
    const out = { total: side.querySelector(".side-total").textContent,
      breakdown: side.querySelector(".side-breakdown").textContent,
      low: side.classList.contains("low") };
    openResult(lastState);
    return out;
  })()`);
  assert.match(r.total, / 19$/);
  assert.equal(r.breakdown, "5 territory + 14 captured");
  assert.equal(r.low, true);
  rig.assertClean("the table");
});

test("table: Results shows the stones a player smothered, for no points; an older server's Results shows none", async () => {
  const r = await b.ev(`(() => {
    const row = (smothered) => {
      const players = Array.from(lastState.players).map((p, i) => ({
        name: p.name, color: p.color, sessionId: p.sessionId, bot: p.bot, place: i + 1,
        baseTerritory: 4, basePrisoners: 2, patternTerritory: 6, patternPrisoners: 0, baseCounted: 2, patternCounted: 0,
        finalScore: 6, tiebreak: 6, smothered: i === 0 ? smothered : 0,
      }));
      openResult({ players, size: lastState.size });
      const rows = document.querySelectorAll("#result-table .result-row:not(.head)");
      return { first: rows[0].textContent, second: rows[1].textContent };
    };
    const out = { now: row(3), old: row(undefined), hint: document.querySelector("#result .hint").textContent };
    openResult(lastState);
    return out;
  })()`);
  assert.match(r.now.first, /3 smothered \(0 points\)/);
  assert.doesNotMatch(r.now.second, /smothered/, "none smothered, nothing said");
  assert.doesNotMatch(r.old.first, /smothered|undefined/);
  assert.match(r.hint, /a colour you hold that you capture are smothered/);
  rig.assertClean("the table");
});

// ---- the wide Results window: scores on the left, the board on the right, nothing to scroll ----

/** Where the window, the score table and the territory board sit, and whether anything scrolls. */
const RESULT_BOXES = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const body = resultEl.querySelector(".welcome-body");
  return {
    dialog: box(resultEl), table: box(document.getElementById("result-table")),
    board: box(document.querySelector("#result-territory img")),
    scrollH: body.scrollHeight, clientH: body.clientHeight, scrollW: body.scrollWidth, clientW: body.clientWidth,
    winW: window.innerWidth, winH: window.innerHeight,
  };
})()`;

function assertResultFits(r, label) {
  assert.ok(r.board.left >= r.table.right, `${label}: the board is right of the table ${JSON.stringify(r)}`);
  assert.ok(r.board.top < r.table.bottom, `${label}: the board starts beside the table, not under it ${JSON.stringify(r)}`);
  assert.ok(r.scrollH <= r.clientH + 1, `${label}: nothing to scroll down to ${JSON.stringify(r)}`);
  assert.ok(r.scrollW <= r.clientW + 1, `${label}: nothing to scroll sideways to ${JSON.stringify(r)}`);
  assert.ok(r.dialog.left >= 0 && r.dialog.right <= r.winW && r.dialog.top >= 0 && r.dialog.bottom <= r.winH, `${label}: the window is inside the page ${JSON.stringify(r)}`);
}

test("table: Results puts the territory board to the right of the score table, with nothing to scroll", async () => {
  await b.ev("openResult(lastState); true");
  assertResultFits(await b.ev(RESULT_BOXES), "this table");
  rig.assertClean("the table");
});

test("table: Results of a 19x19 game scales down to fit a 1280 by 720 window, and again when the window shrinks", async () => {
  try {
    await b.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await b.waitFor("window.innerWidth === 1280", 3000, "the window to shrink");
    await b.ev(`(() => {
      const n = 19, players = Array.from(lastState.players).map((p, i) => ({
        name: p.name, color: p.color, sessionId: p.sessionId, bot: p.bot, place: i + 1,
        baseTerritory: 40, basePrisoners: 12, patternTerritory: 31, patternPrisoners: 7, baseCounted: 12, patternCounted: 7,
        finalScore: 38, tiebreak: 52, smothered: 2,
      }));
      openResult({ players, size: n, scoring: "japanese", deadStones: [0, 1], board: Array.from({ length: n * n }, (_, i) => (i % 3 ? 0 : 1 + (i % 4))), territoryOwner: Array.from({ length: n * n }, (_, i) => 1 + (i % 4)) });
      return true;
    })()`);
    assertResultFits(await b.ev(RESULT_BOXES), "19x19 at 1280x720");
    // Smaller still, with the window left open: it fits itself again.
    await b.cdp("Emulation.setDeviceMetricsOverride", { width: 1100, height: 620, deviceScaleFactor: 1, mobile: false });
    await b.waitFor("window.innerWidth === 1100", 3000, "the window to shrink again");
    await wait(300);
    assertResultFits(await b.ev(RESULT_BOXES), "19x19 at 1100x620");
  } finally {
    await b.cdp("Emulation.clearDeviceMetricsOverride", {});
    await b.ev("openResult(lastState); true");
  }
  rig.assertClean("the table");
});

test("table: Results explains the count in rows with a picture each, for every way of counting", async () => {
  const r = await b.ev(`(() => {
    const rowsOf = (scoring) => {
      openResult({ players: Array.from(lastState.players), size: lastState.size, scoring });
      const rows = Array.from(document.querySelectorAll("#result-hint .fact"));
      return { rows: rows.length, pictured: rows.filter((f) => f.querySelector(".fact-art img, .fact-art .flip")).length, titled: rows.filter((f) => f.querySelector("b") && f.querySelector("b").textContent).length };
    };
    const out = { gocalypse: rowsOf("gocalypse"), japanese: rowsOf("japanese"), chinese: rowsOf("chinese") };
    openResult(lastState);
    return out;
  })()`);
  for (const mode of ["gocalypse", "japanese", "chinese"]) {
    assert.ok(r[mode].rows >= 3, `${mode}: at least three rows ${JSON.stringify(r[mode])}`);
    assert.equal(r[mode].pictured, r[mode].rows, `${mode}: every row has its picture`);
    assert.equal(r[mode].titled, r[mode].rows, `${mode}: every row has its title`);
  }
  rig.assertClean("the table");
});

test("table: Results draws a dead stone faded on its territory board", async () => {
  const r = await b.ev(`(() => {
    const [ar, ag, ab] = G.PALETTE_RGB[G.INDEX.A];
    const drawn = (dead) => {
      const c = territoryBoardCanvas([0, 0, 0, 0, 1, 0, 0, 0, 0], 3, [0, 0, 0, 0, 0, 0, 0, 0, 0], dead);
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] !== ar || d[i + 1] !== ag || d[i + 2] !== ab) n++;
      return n;
    };
    return { alive: drawn([]), dead: drawn([4]) };
  })()`);
  assert.ok(r.dead > 0, "the dead stone is still there to see");
  assert.ok(r.dead < r.alive, `fewer of its pixels are drawn: ${JSON.stringify(r)}`);
});

test("table: Results draws the territory board as tall as the scores beside it, the same for a 9x9, a 13x13 and a 19x19 game", async () => {
  const r = await b.ev(`(() => {
    const boxOf = (n) => {
      const players = Array.from(lastState.players).map((p, i) => ({
        name: p.name, color: p.color, sessionId: p.sessionId, bot: p.bot, place: i + 1,
        baseTerritory: 7, basePrisoners: 2, patternTerritory: 4, patternPrisoners: 0, baseCounted: 2, patternCounted: 0,
        finalScore: 4, tiebreak: 9,
      }));
      openResult({ players, size: n, scoring: "japanese", deadStones: [], board: Array.from({ length: n * n }, (_, i) => (i % 3 ? 0 : 1)), territoryOwner: Array.from({ length: n * n }, () => 1) });
      const img = document.querySelector("#result-territory img").getBoundingClientRect();
      const main = resultEl.querySelector(".result-main").getBoundingClientRect();
      const dialog = resultEl.getBoundingClientRect();
      return { h: img.height, w: img.width, bottomGap: Math.abs(main.bottom - img.bottom), rightGap: dialog.right - img.right, zoom: resultEl.style.zoom };
    };
    const out = { 9: boxOf(9), 13: boxOf(13), 19: boxOf(19) };
    openResult(lastState);
    return out;
  })()`);
  for (const n of [9, 13, 19]) {
    assert.equal(r[n].zoom, "", `${n}: this page has room, nothing is scaled down ${JSON.stringify(r)}`);
    assert.ok(Math.abs(r[n].h - r[9].h) <= 1, `${n}: as tall as the 9x9 board ${JSON.stringify(r)}`);
    assert.ok(Math.abs(r[n].w - r[n].h) <= 1, `${n}: square ${JSON.stringify(r)}`);
    assert.ok(r[n].bottomGap <= 2, `${n}: it ends where the scores and rules end ${JSON.stringify(r)}`);
    assert.ok(r[n].rightGap > 0 && Math.abs(r[n].rightGap - r[9].rightGap) <= 1, `${n}: the window is as wide as the board needs ${JSON.stringify(r)}`);
  }
  rig.assertClean("the table");
});

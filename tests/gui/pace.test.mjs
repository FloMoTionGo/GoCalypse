// The table's pace on the page (tasks/2026-11-28_lobby_modes, correspondence without e-mail), in a
// real browser: a hare and a turtle on the lobby board's Table line, left of the centre; a
// correspondence table that says what it is and that no e-mail is sent yet; a Leave dialog that
// keeps the seat or gives it up; Your tables for such a table; the turtle on its islet; and the
// catch-up log when its player comes back. Tests share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { colyseus, leaveQuietly, wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const others = [];
before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Tortoise", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
});
after(async () => {
  for (const r of others) await leaveQuietly(r);
  await rig?.close();
});

const point = (key) => b.ev(`window.GoLobbyIsland.pace.find((t) => t.key === ${JSON.stringify(key)})`);
const caption = () => b.ev("document.getElementById('lobby-caption').textContent");
const start = () => b.ev("(({ startRow, startCol }) => ({ row: startRow, col: startCol }))(window.GoLobbyIsland)");
const yourTables = () => b.ev("document.getElementById('your-tables').hidden ? '' : document.getElementById('your-tables').textContent");
const home = async () => {
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.waitFor("joinButton.disabled === false", 10000, "Play to unlock");
};

test("pace: a hare and a turtle sit on the Table line left of the centre, mirrored to the door and the key, and the hare is picked to begin with", async () => {
  const I = await b.ev("(({ pace, table, startCol, tableRow }) => ({ pace: pace.map((t) => [t.key, t.col, t.row]), table: table.map((t) => [t.key, t.col, t.row]), startCol, tableRow }))(window.GoLobbyIsland)");
  assert.deepEqual(I.pace, [["live", I.startCol - 2, I.tableRow], ["correspondence", I.startCol - 1, I.tableRow]]);
  assert.deepEqual(I.table, [["open", I.startCol + 1, I.tableRow], ["private", I.startCol + 2, I.tableRow]], "the door and the key stay where they were");
  assert.equal(await b.ev("pacePicked()"), "live");
});

test("pace: the sign says what the hare and the turtle do, and for the turtle that no e-mail is sent yet", async () => {
  const hare = await point("live"), turtle = await point("correspondence");
  let p = await rig.lobbyPoint(hare.col, hare.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/^Live table/.test(document.getElementById('lobby-caption').textContent)", 3000, "the hare's words");
  assert.match(await caption(), /picked/, "the hare is the one picked");
  p = await rig.lobbyPoint(turtle.col, turtle.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/^Correspondence table/.test(document.getElementById('lobby-caption').textContent)", 3000, "the turtle's words");
  assert.match(await caption(), /seat is kept/i, "it says the seat waits for you");
  assert.match(await caption(), /no e-mail/i, "and that nothing is mailed yet");
  assert.match(await caption(), /Your tables/, "and where to look instead");
  assert.match(await b.ev("document.getElementById('lobby-sign-text').textContent"), /^Correspondence table/, "on the sign too");
});

test("pace: a black stone on the turtle picks correspondence, Play says so, and one on the hare picks live again", async () => {
  const hare = await point("live"), turtle = await point("correspondence");
  await rig.clickLobby(turtle.col, turtle.row);
  assert.equal(await b.ev("pacePicked()"), "correspondence");
  assert.match(await b.ev("joinButton.textContent"), /correspondence/i);
  await rig.clickLobby(turtle.col, turtle.row, "right");
  assert.equal(await b.ev("pacePicked()"), "correspondence", "a white stone changes no pick");
  await rig.clickLobby(hare.col, hare.row);
  assert.equal(await b.ev("pacePicked()"), "live");
  assert.doesNotMatch(await b.ev("joinButton.textContent"), /correspondence/i);
});

test("pace: the keyboard walks the whole Table line, hare, turtle, door, key", async () => {
  await b.ev("document.getElementById('lobby-board').focus(); true");
  for (let i = 0; i < 12; i++) await b.key("ArrowDown");
  for (let i = 0; i < 12; i++) await b.key("ArrowLeft");
  assert.match(await caption(), /^Live table/, "the hare is the first point of the line");
  await b.key("ArrowRight");
  assert.match(await caption(), /^Correspondence table/);
  await b.key("Enter");
  assert.equal(await b.ev("pacePicked()"), "correspondence");
  await b.key("ArrowRight");
  assert.match(await caption(), /^Open table/);
  await b.key("ArrowLeft");
  await b.key("ArrowLeft");
  await b.key("Enter");
  assert.equal(await b.ev("pacePicked()"), "live");
  await b.ev("document.getElementById('lobby-board').blur(); true");
});

test("pace: a table opened with the turtle is a correspondence table and says so; Leave keeps the seat, Your tables lists it and sits you back down, and giving up the seat lets it go", async () => {
  const turtle = await point("correspondence"), s = await start();
  await rig.clickLobby(turtle.col, turtle.row);
  await rig.clickLobby(s.col, s.row);
  await b.waitFor("!!room && !!lastState && !gameEl.hidden", 15000, "the table");
  assert.equal(await b.ev("lastState.pace"), "correspondence");
  assert.equal(await b.ev("document.getElementById('welcome-slow').hidden"), false, "the welcome says what kind of table this is");
  assert.match(await b.ev("document.getElementById('welcome-slow').textContent"), /no e-mail/i);
  const roomId = await b.ev("room.roomId");

  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  assert.match(await b.ev("document.getElementById('leave-why').textContent"), /seat is kept/i);
  assert.equal(await b.ev("document.getElementById('leave-confirm').textContent"), "Back to the river");
  assert.equal(await b.ev("document.getElementById('leave-giveup').hidden"), false, "and a way to give the seat up");
  await rig.clickEl("#leave-confirm");
  await home();
  await b.waitFor("/waiting for players/i.test(document.getElementById('your-tables').textContent)", 15000, "the kept seat under Your tables");
  assert.match(await yourTables(), /correspondence/i);
  assert.match(await yourTables(), /1 of 4/);

  await rig.clickEl("#your-tables button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "back at the same table");
  await b.waitFor("lastState.players.length === 1", 5000, "the same seat, not a second one");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-giveup");
  await home();
  await b.ev("pollMyTables(), true");
  await wait(1500);
  assert.equal(await yourTables(), "", "nothing is kept after giving the seat up");
  assert.equal(await b.ev("document.getElementById('welcome-slow').hidden"), true, "back home, How to play is about no table in particular");
  await b.ev("setPacePick('live'), true");
  rig.assertClean("the correspondence table");
});

test("pace: the Leave dialog of a live table is as before: Stay or Leave, no seat to give up", async () => {
  await rig.joinWithBots([0]);
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  assert.equal(await b.ev("document.getElementById('leave-confirm').textContent"), "Leave");
  assert.equal(await b.ev("document.getElementById('leave-giveup').hidden"), true);
  await rig.clickEl("#leave-confirm");
  await home();
});

test("pace: a correspondence lobby's islet carries the turtle and says its pace, a live one the hare, and Play by correspondence counts who waits there", async () => {
  const { Client } = colyseus();
  const slow = await new Client(rig.server.ws).create("go_corr", { name: "Slowpoke", playerKey: `slow-${Date.now()}`, size: 19 });
  const live = await new Client(rig.server.ws).create("go_custom", { name: "Quick", playerKey: `quick-${Date.now()}`, size: 9 });
  others.push(slow, live);
  const islet = (id) => b.ev(`(({ pace, mark } = {}) => ({ pace, mark }))(GoLobbyIslets.list().find((t) => t.roomId === ${JSON.stringify(id)}))`);
  await b.waitFor(`GoLobbyIslets.list().filter((t) => t.roomId === ${JSON.stringify(slow.roomId)} || t.roomId === ${JSON.stringify(live.roomId)}).length === 2`, 15000, "both islets");
  assert.deepEqual(await islet(slow.roomId), { pace: "correspondence", mark: "open" });
  assert.deepEqual(await islet(live.roomId), { pace: "live", mark: "open" });
  await b.waitFor(`/Click to join/.test(GoLobbyIslets.captionOf(${JSON.stringify(slow.roomId)})) && /Click to join/.test(GoLobbyIslets.captionOf(${JSON.stringify(live.roomId)}))`, 8000, "both islets risen");
  assert.match(await b.ev(`GoLobbyIslets.captionOf(${JSON.stringify(slow.roomId)})`), /correspondence/i);
  assert.doesNotMatch(await b.ev(`GoLobbyIslets.captionOf(${JSON.stringify(live.roomId)})`), /correspondence/i);
  await b.ev("setBoardSize(19), setPacePick('correspondence'), true");
  await b.waitFor("/1 waiting/.test(joinButton.textContent)", 8000, "Play to count the one waiting by correspondence");
  assert.match(await b.ev("joinButton.textContent"), /correspondence/i);
  await b.ev("setPacePick('live'), true");
  assert.doesNotMatch(await b.ev("joinButton.textContent"), /waiting/, "nobody waits at a live 19x19 table");
  await b.ev("setBoardSize(13), true");
  rig.assertClean("the islets' pace");
});

test("pace: back at a correspondence game, the event log opens on what happened since your last move, and the tab's title counted your turn while you were away", async () => {
  await b.ev("setPacePick('correspondence'), true");
  await rig.joinWithBots([0, 1, 2]);
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
  const roomId = await b.ev("room.roomId");
  await rig.waitMyTurn();
  const turn = await b.ev("lastState.turnCount");
  const pt = await rig.freePoint();
  await b.ev(`room.send("move", { x: ${pt.x}, y: ${pt.y}, axis: "base" }), true`);
  await b.waitFor(`lastState.turnCount > ${turn}`, 5000, "my move to be taken");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-confirm");
  await home();
  await b.waitFor("/your move/i.test(document.getElementById('your-tables').textContent)", 30000, "the bots to play round to me");
  assert.match(await b.ev("document.title"), /^\(1\) /, "the tab says one game waits for a move");

  await rig.clickEl("#your-tables button");
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "back at the game");
  assert.equal(await b.ev("lastState.players.filter((p) => !p.bot).length"), 1, "the seat was kept, no keeper took it");
  await b.waitFor("document.getElementById('event-log').open", 5000, "the catch-up log to open by itself");
  assert.equal(await b.ev("document.getElementById('event-log-title').textContent"), "Since your last move");
  const lines = await b.ev("Array.from(document.querySelectorAll('#event-log-list li')).map((li) => li.textContent)");
  assert.ok(lines.length >= 3, `the three others' turns at least: ${JSON.stringify(lines)}`);
  assert.ok(lines.every((l) => !/Tortoise/.test(l)), "none of them mine");
  await rig.clickEl("#log-close");
  assert.doesNotMatch(await b.ev("document.title"), /^\(\d+\) /, "at the table the count is gone");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-giveup");
  await home();
  await b.ev("setPacePick('live'), true");
  rig.assertClean("the catch-up log");
});

test("pace: with no mail at the server a correspondence table has no MAIL plank and Your tables offers no e-mail, and the hint stays as it was", async () => {
  assert.equal(await b.ev("mailOn"), false, "this server's mail is off, and says so in /tables");
  await b.ev("setPacePick('correspondence'), true");
  await rig.joinWithBots([0, 1, 2]);
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
  assert.equal(await b.ev("document.getElementById('mail-button').hidden"), true, "no plank");
  assert.match(await b.ev("document.getElementById('welcome-slow').textContent"), /no e-mail/i, "the hint says none is sent");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-confirm");
  await home();
  await b.ev("pollMyTables(), true");
  await b.waitFor("!!document.querySelector('#your-tables button')", 25000, "the kept seat under Your tables");
  assert.equal(await b.ev("document.querySelectorAll('#your-tables button[data-mail]').length"), 0, "no e-mail button beside it");
  await rig.clickEl("#your-tables button");
  await b.waitFor("!!room && !gameEl.hidden && !!lastState", 15000, "back at the table");
  // A seat that comes back is shown what it missed, in a dialog that opens by itself: out of the way for what follows.
  if (await b.ev("document.getElementById('event-log').open")) await rig.clickEl("#log-close");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-giveup");
  await home();
  await b.ev("setPacePick('live'), true");
  rig.assertClean("the table without mail");
});

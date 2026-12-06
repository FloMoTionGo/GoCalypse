// E-mail notices on the page (tasks/2026-12-06_correspondence_email), in a real browser against a server
// whose mail is the outbox: a MAIL plank at a correspondence table that opens a dialog (address,
// Send, status line, Stop), the same dialog from Your tables, the hint on the home screen that changes
// once mail is on, and the link in a turn mail that sits the seat's owner back down. Tests share one page,
// in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b, roomId;
const ADDRESS = "guitest.player@example.com";
const MASKED = "g***@e***.com";

before(async () => {
  rig = await guiRig({ env: { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/" } });
  b = rig.browser;
  await b.load(rig.url({ name: "Postie", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
  await b.waitFor("mailOn === true", 15000, "the server's word that it sends mail");
});
after(async () => rig?.close());

const outbox = () => {
  const file = path.join(rig.server.dataDir, "outbox.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const mailsTo = (address) => outbox().filter((m) => m.to === address);
const turnMails = () => mailsTo(ADDRESS).filter((m) => /your turn/i.test(m.subject));
const linkIn = (mail, what) => new RegExp(`https?://\\S+/notify/${what}\\?t=[\\w-]+`).exec(mail.text)?.[0];
const status = () => b.ev("document.getElementById('mail-status').textContent");
const home = async () => {
  await b.waitFor("!lobbyEl.hidden", 10000, "back home");
  await b.waitFor("joinButton.disabled === false", 10000, "Play to unlock");
};
const type = async (text) => {
  await b.ev("(() => { const i = document.getElementById('mail-input'); i.focus(); i.select(); return true; })()");
  await b.cdp("Input.insertText", { text });
};
const point = (key) => b.ev(`window.GoLobbyIsland.pace.find((t) => t.key === ${JSON.stringify(key)})`);

test("mail gui: once the server sends mail the turtle's words offer turn notices instead of saying none are sent", async () => {
  const turtle = await point("correspondence");
  const p = await rig.lobbyPoint(turtle.col, turtle.row);
  await b.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  await b.waitFor("/^Correspondence table/.test(document.getElementById('lobby-caption').textContent)", 3000, "the turtle's words");
  const words = await b.ev("document.getElementById('lobby-caption').textContent");
  assert.match(words, /seat is kept/i);
  assert.match(words, /e-mail/i, "it talks of e-mail");
  assert.doesNotMatch(words, /no e-mail is sent/i, "and no longer says none is sent");
});

test("mail gui: at a correspondence table a MAIL plank opens a dialog with a named address field, a Send button and a status line", async () => {
  await b.ev("setPacePick('correspondence'), true");
  await rig.joinWithBots([0, 1, 2]);
  await b.waitFor("lastState.status === 'playing'", 10000, "the game to start");
  roomId = await b.ev("room.roomId");
  assert.equal(await b.ev("document.getElementById('mail-button').hidden"), false, "the plank is there");
  assert.equal(await b.ev("document.getElementById('mail-button').getAttribute('aria-label')"), "E-mail me when it's my turn");
  assert.match(await b.ev("document.getElementById('welcome-slow').textContent"), /e-mail/i);
  assert.doesNotMatch(await b.ev("document.getElementById('welcome-slow').textContent"), /no e-mail yet/i);
  await rig.clickEl("#mail-button");
  await b.waitFor("document.getElementById('mail-dialog').open", 3000, "the dialog");
  const d = await b.ev(`(() => {
    const i = document.getElementById('mail-input'), s = document.getElementById('mail-send'), st = document.getElementById('mail-status'), dlg = document.getElementById('mail-dialog');
    return { type: i.type, name: i.getAttribute('aria-label') || (i.labels && i.labels[0] && i.labels[0].textContent) || '', autocomplete: i.autocomplete, send: s.textContent.trim(), role: st.getAttribute('role'),
      stopHidden: document.getElementById('mail-stop').hidden, text: dlg.textContent, labelled: document.getElementById(dlg.getAttribute('aria-labelledby')) ? true : false };
  })()`);
  assert.equal(d.type, "email");
  assert.match(d.name, /e-mail address/i, "an accessible name for the field");
  assert.equal(d.autocomplete, "email");
  assert.equal(d.send, "Send");
  assert.equal(d.role, "status", "the status line is read out");
  assert.equal(d.stopHidden, true, "nothing to stop yet");
  assert.equal(d.labelled, true, "the dialog has a heading to name it");
  assert.match(d.text, /one short mail/i);
  assert.match(d.text, /deleted/i, "it says when the address goes");
  assert.match(d.text, /nobody|no one/i, "and that nobody else sees it");
  assert.match(await status(), /address/i, "the status line says what to do first");
  await rig.clickEl("#mail-close");
  await b.waitFor("!document.getElementById('mail-dialog').open", 3000, "the dialog to close");
});

test("mail gui: an address that is not one is refused in words that say what to do, and no mail is sent", async () => {
  await rig.clickEl("#mail-button");
  await b.waitFor("document.getElementById('mail-dialog').open", 3000, "the dialog");
  await type("nonsense");
  await rig.clickEl("#mail-send");
  await b.waitFor("/e-mail address/i.test(document.getElementById('mail-status').textContent)", 3000, "the refusal");
  assert.match(await status(), /doesn't look like an e-mail address/i);
  assert.match(await status(), /check it and try again/i);
  assert.equal(outbox().length, 0, "nothing was sent");
});

test("mail gui: a good address is sent a confirmation, the status says so with the masked address, and following the mail's link turns it to confirmed by itself", async () => {
  await type(ADDRESS);
  await rig.clickEl("#mail-send");
  await b.waitFor("/We sent a mail/i.test(document.getElementById('mail-status').textContent)", 8000, "the status after Send");
  const waiting = await status();
  assert.ok(waiting.includes(MASKED), waiting);
  assert.ok(!waiting.includes(ADDRESS), "the page shows the masked address, as the server answered it");
  assert.match(waiting, /confirm/i, "it says what to do next");
  const confirmation = mailsTo(ADDRESS).find((m) => /confirm/i.test(m.subject));
  assert.ok(confirmation, JSON.stringify(outbox()));
  assert.equal(await b.ev("document.getElementById('mail-stop').hidden"), false, "a way to take it back");
  assert.equal((await fetch(linkIn(confirmation, "confirm"))).status, 200, "the person opens the mail's link in their own tab");
  await b.waitFor("/Confirmed/.test(document.getElementById('mail-status').textContent)", 12000, "the dialog to see the confirmation");
  assert.ok((await status()).includes(MASKED));
  await rig.clickEl("#mail-close");
});

test("mail gui: Your tables offers e-mail beside a correspondence table, named for that table, and opens the same dialog for it", async () => {
  await rig.waitMyTurn();
  const turn = await b.ev("lastState.turnCount");
  const pt = await rig.freePoint();
  await b.ev(`room.send("move", { x: ${pt.x}, y: ${pt.y}, axis: "base" }), true`);
  await b.waitFor(`lastState.turnCount > ${turn}`, 5000, "my move to be taken");
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-confirm");
  await home();
  await b.ev("pollMyTables(), true");
  await b.waitFor("!!document.querySelector('#your-tables button[data-mail]')", 25000, "Your tables with the table kept");
  const label = await b.ev("document.querySelector('#your-tables button[data-mail]').getAttribute('aria-label')");
  assert.match(label, /^E-mail me when it's my turn at the \d+×\d+ correspondence table/);
  const unnamed = await b.ev(`Array.from(document.querySelectorAll("#your-tables button")).filter((el) => !(el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent.trim())).length`);
  assert.equal(unnamed, 0, "every button there has a name");
  await rig.clickEl("#your-tables button[data-mail]");
  await b.waitFor("document.getElementById('mail-dialog').open", 3000, "the dialog from Your tables");
  assert.equal(await b.ev("mailRoomId"), roomId, "it is for that very table");
  await b.waitFor("/Confirmed/.test(document.getElementById('mail-status').textContent)", 5000, "the status already known for that table");
  await rig.clickEl("#mail-close");
});

test("mail gui: the link in a turn mail sits the seat's owner back down at the table", async () => {
  let mail;
  const end = Date.now() + 60000;
  while (!(mail = turnMails()[0]) && Date.now() < end) await wait(500);
  assert.ok(mail, `no turn mail within a minute: ${JSON.stringify(outbox().map((m) => m.subject))}`);
  const link = /https:\/\/example\.test\/GoCalypse\/(#\S+)/.exec(mail.text);
  assert.ok(link, mail.text);
  assert.equal(new URLSearchParams(link[1].slice(1)).get("table"), roomId, "the link names the table");
  await b.load("about:blank");
  await b.load(rig.url({ table: roomId, name: "Postie", nowelcome: "1" }));
  await b.waitFor(`!!room && room.roomId === ${JSON.stringify(roomId)} && !gameEl.hidden`, 15000, "the link to sit the player down at the table");
  assert.equal(await b.ev("lastState.players.filter((p) => !p.bot).length"), 1, "in the seat that was kept, not a second one");
  assert.doesNotMatch(await b.ev("location.hash"), /table=/, "the link is used up and off the address");
  // A seat that comes back is shown what it missed, in a dialog that opens by itself: out of the way for what follows.
  await b.waitFor("document.getElementById('event-log').open", 5000, "the catch-up log to open by itself");
  await rig.clickEl("#log-close");
});

test("mail gui: Stop in the dialog ends the notices and says so", async () => {
  await rig.clickEl("#mail-button");
  await b.waitFor("document.getElementById('mail-dialog').open", 3000, "the dialog");
  await b.waitFor("/Confirmed/.test(document.getElementById('mail-status').textContent)", 5000, "the status");
  await rig.clickEl("#mail-stop");
  await b.waitFor("/Stopped/.test(document.getElementById('mail-status').textContent)", 5000, "the stop to be said");
  assert.match(await status(), /no more mail/i);
  assert.equal(await b.ev("document.getElementById('mail-stop').hidden"), true);
  const stored = fs.readFileSync(path.join(rig.server.dataDir, "notices.json"), "utf8");
  assert.ok(!stored.includes(ADDRESS), "the address is off the server");
  const before = outbox().length;
  await wait(500);
  assert.equal(outbox().length, before);
  await rig.clickEl("#mail-close");
});

test("mail gui: a live table has no MAIL plank, and nothing here logged an error", async () => {
  await rig.clickEl("#leave-button");
  await b.waitFor("document.getElementById('leave-dialog').open", 3000, "the Leave dialog");
  await rig.clickEl("#leave-giveup");
  await home();
  await b.ev("setPacePick('live'), true");
  await rig.joinWithBots([0]);
  assert.equal(await b.ev("lastState.pace"), "live");
  assert.equal(await b.ev("document.getElementById('mail-button').hidden"), true);
  rig.assertClean("the mail dialog");
});

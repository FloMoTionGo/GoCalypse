import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
// Read at run time: these modules arrive with the feature, and the file has to compile before it.
const mail = () => ({ ...(require("./notices") as any), ...(require("./mailer") as any) });

// E-mail notices for correspondence tables (tasks/2026-12-06_correspondence_email): the service that
// keeps the addresses, makes the tokens, and decides who may be mailed when. Everything runs on a
// fake clock and a fake transport: no mail goes anywhere.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const TABLE = { size: 9, scoring: "japanese" };

interface Rig {
  notices: any;
  sent: any[];
  fail: { on: boolean; message: string };
  clock: { t: number };
  dataDir: string;
  config: any;
  /** A second service on the same data folder: what a restart is. */
  reopen(): any;
}

function rig(env: Record<string, string> = {}, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-notices-"))): Rig {
  const { Notices, mailConfig } = mail();
  const sent: any[] = [];
  const fail = { on: false, message: "the provider said no" };
  const mailer = {
    async send(m: any) {
      if (fail.on) throw new Error(fail.message);
      sent.push(m);
    },
  };
  const clock = { t: Date.parse("2026-12-07T10:00:00Z") };
  const config = mailConfig(
    { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/", GOCALYPSE_SERVER_URL: "https://srv.example.test", ...env },
    dataDir
  );
  const open = () => new Notices({ config, mailer, now: () => clock.t });
  return { notices: open(), sent, fail, clock, dataDir, config, reopen: open };
}

const tokenIn = (text: string, what: "confirm" | "stop"): string => {
  const m = new RegExp(`/notify/${what}\\?t=([\\w-]+)`).exec(text);
  assert.ok(m, `a ${what} link in: ${text}`);
  return m![1];
};

/** Asks for notices and confirms them through the mail's own link; returns the key and the room it is for. */
async function confirmed(r: Rig, address = "florian@example.com", key = uid("key"), roomId = uid("room")) {
  const res = await r.notices.subscribe({ key, roomId, address, table: TABLE });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(r.notices.confirm(tokenIn(r.sent[r.sent.length - 1].text, "confirm")).ok, true);
  return { key, roomId };
}
const turn = (r: Rig, who: { key: string; roomId: string }, over: Record<string, unknown> = {}) =>
  r.notices.turnPassed({ key: who.key, roomId: who.roomId, size: 9, scoring: "japanese", connected: false, ...over });
const turnMails = (r: Rig) => r.sent.filter((m) => /your turn/i.test(m.subject));
const storeText = (r: Rig) => {
  const file = path.join(r.dataDir, "notices.json");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
};

test("mail: a confirmation mail goes to the address asked for, with a confirm link and a stop link, and the answer shows only the masked address", async () => {
  const r = rig();
  const res = await r.notices.subscribe({ key: uid("k"), roomId: "room-1", address: "florian@example.com", table: TABLE });
  assert.deepEqual([res.ok, res.status, res.address], [true, "waiting", "f***@e***.com"]);
  assert.equal(r.sent.length, 1);
  const m = r.sent[0];
  assert.equal(m.to, "florian@example.com");
  assert.match(m.subject, /confirm/i);
  assert.match(m.text, /https:\/\/srv\.example\.test\/notify\/confirm\?t=[\w-]{20,}/);
  assert.match(m.text, /https:\/\/srv\.example\.test\/notify\/stop\?t=[\w-]{20,}/);
  assert.match(m.text, /ignore this mail/i, "it says what to do when it was not you");
  assert.match(m.headers["List-Unsubscribe"], /^<https:\/\/srv\.example\.test\/notify\/stop\?t=[\w-]{20,}>$/);
  assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.ok(!JSON.stringify(res).includes("florian@example.com"), "the answer never carries the address back");
});

test("mail: the tokens are random, single-purpose and stored hashed: neither the confirm nor the stop token, nor the seat's key, is in the store", async () => {
  const r = rig();
  const key = uid("secret-seat-key");
  await r.notices.subscribe({ key, roomId: "room-1", address: "florian@example.com", table: TABLE });
  await r.notices.subscribe({ key: uid("other"), roomId: "room-2", address: "other@example.com", table: TABLE });
  const [first, second] = r.sent;
  const confirmToken = tokenIn(first.text, "confirm"), stopToken = tokenIn(first.text, "stop");
  assert.notEqual(confirmToken, stopToken);
  assert.notEqual(confirmToken, tokenIn(second.text, "confirm"), "random, not derived from the address");
  assert.ok(confirmToken.length >= 22 && stopToken.length >= 22, "at least 128 bits of base64");
  const stored = storeText(r);
  assert.ok(stored.includes("florian@example.com"), "the address is on the server volume, in the store");
  for (const secret of [confirmToken, stopToken, key]) assert.ok(!stored.includes(secret), `${secret} must not be stored as it is`);
  assert.equal(r.notices.confirm(stopToken).ok, false, "a stop token confirms nothing");
  assert.equal(r.notices.stop(confirmToken).ok, false, "a confirm token stops nothing");
  assert.equal(r.notices.confirm("").ok, false);
  assert.equal(r.notices.confirm("x".repeat(5000)).ok, false);
  assert.equal(r.notices.status(key, "room-1").status, "waiting", "the wrong-purpose tries changed nothing");
});

test("mail: nothing but the confirmation ever goes to an address nobody confirmed, however many turns pass", async () => {
  const r = rig();
  const who = { key: uid("k"), roomId: uid("room") };
  await r.notices.subscribe({ ...who, address: "florian@example.com", table: TABLE });
  for (let i = 0; i < 5; i++) {
    r.clock.t += 7 * HOUR;
    await turn(r, who);
  }
  assert.equal(r.sent.length, 1, "the confirmation, and nothing after it");
  assert.equal(r.notices.status(who.key, who.roomId).status, "waiting");
});

test("mail: a confirm link confirms once, and the same link twice says it is spent", async () => {
  const r = rig();
  const who = { key: uid("k"), roomId: uid("room") };
  await r.notices.subscribe({ ...who, address: "florian@example.com", table: TABLE });
  const token = tokenIn(r.sent[0].text, "confirm");
  const first = r.notices.confirm(token);
  assert.deepEqual([first.ok, first.roomId], [true, who.roomId]);
  assert.deepEqual(r.notices.status(who.key, who.roomId), { status: "confirmed", address: "f***@e***.com" });
  assert.equal(r.notices.confirm(token).ok, false, "single use");
  assert.equal(r.notices.status(who.key, who.roomId).status, "confirmed", "the spent link did not undo anything");
});

test("mail: a stop link deletes the subscription for good, works from any mail it came in, and a second use says it is already stopped", async () => {
  const r = rig();
  const who = await confirmed(r);
  await turn(r, who);
  r.clock.t += 7 * HOUR;
  await turn(r, who);
  assert.equal(turnMails(r).length, 2);
  const [asked, turn1, turn2] = r.sent;
  assert.notEqual(tokenIn(turn1.text, "stop"), tokenIn(turn2.text, "stop"), "each mail has a stop link of its own");
  assert.equal(turn1.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  // An older mail's stop link still works, whichever mail it came in.
  const stopped = r.notices.stop(tokenIn(turn1.text, "stop"));
  assert.deepEqual([stopped.ok, stopped.roomId], [true, who.roomId]);
  assert.equal(r.notices.status(who.key, who.roomId).status, "off");
  assert.ok(!storeText(r).includes("florian@example.com"), "the address is gone from the store");
  r.clock.t += 7 * HOUR;
  await turn(r, who);
  assert.equal(turnMails(r).length, 2, "and no mail follows");
  assert.equal(r.notices.stop(tokenIn(turn2.text, "stop")).ok, false, "every link of that subscription is spent");
  assert.equal(r.notices.stop(tokenIn(asked.text, "stop")).ok, false);
  assert.equal(r.notices.confirm(tokenIn(asked.text, "confirm")).ok, false, "and the confirmation can no longer revive it");
});

test("mail: the player can stop it from the table too, and a seat with nothing to stop says so", async () => {
  const r = rig();
  const who = await confirmed(r);
  assert.equal(r.notices.stopSeat(who.key, who.roomId), true);
  assert.equal(r.notices.status(who.key, who.roomId).status, "off");
  assert.equal(r.notices.stopSeat(who.key, who.roomId), false);
  assert.equal(r.notices.stopSeat(uid("nobody"), who.roomId), false);
});

test("mail: a new address for the same seat replaces the old one and has to be confirmed again; the same address again, once confirmed, sends nothing", async () => {
  const r = rig();
  const who = await confirmed(r, "old@example.com");
  const oldToken = tokenIn(r.sent[0].text, "stop");
  const before = r.sent.length;
  const same = await r.notices.subscribe({ ...who, address: "old@example.com", table: TABLE });
  assert.deepEqual([same.ok, same.status], [true, "confirmed"]);
  assert.equal(r.sent.length, before, "nothing new for an address that is already confirmed");
  const changed = await r.notices.subscribe({ ...who, address: "new@example.com", table: TABLE });
  assert.deepEqual([changed.ok, changed.status], [true, "waiting"]);
  assert.equal(r.sent.length, before + 1);
  assert.equal(r.sent[before].to, "new@example.com");
  assert.equal(r.notices.status(who.key, who.roomId).status, "waiting", "the new address is not trusted yet");
  r.clock.t += 7 * HOUR;
  await turn(r, who);
  assert.equal(turnMails(r).length, 0, "and the old one is no longer written to");
  assert.equal(r.notices.stop(oldToken).ok, false, "the old address's links are dead");
  assert.ok(!storeText(r).includes("old@example.com"));
});

test("mail: a turn mail goes only to a confirmed seat whose player has no socket at the table", async () => {
  const r = rig();
  const who = await confirmed(r);
  await turn(r, who, { connected: true });
  assert.equal(turnMails(r).length, 0, "a seat looking at the table needs no mail");
  await turn(r, who, { connected: false });
  assert.equal(turnMails(r).length, 1, "and the turn it skipped did not use up its slot");
  const m = turnMails(r)[0];
  assert.equal(m.to, "florian@example.com");
});

test("mail: a subscription belongs to one seat at one table: another key, or another table, gets nothing", async () => {
  const r = rig();
  const who = await confirmed(r);
  await turn(r, { key: uid("someone-else"), roomId: who.roomId });
  await turn(r, { key: who.key, roomId: uid("another-table") });
  assert.equal(turnMails(r).length, 0);
  await turn(r, who);
  assert.equal(turnMails(r).length, 1);
});

test("mail: at most one turn mail per seat per table in six hours", async () => {
  const r = rig();
  const who = await confirmed(r);
  await turn(r, who);
  r.clock.t += HOUR;
  await turn(r, who);
  r.clock.t += 4 * HOUR + 59 * 60 * 1000;
  await turn(r, who);
  assert.equal(turnMails(r).length, 1, "5 hours 59 minutes after the first is too soon");
  r.clock.t += 2 * 60 * 1000;
  await turn(r, who);
  assert.equal(turnMails(r).length, 2, "six hours on, the next one goes");
  await turn(r, who);
  assert.equal(turnMails(r).length, 2, "and a turn passed in the same breath is not a second mail");
});

test("mail: two turns passed before the first mail has left still send one mail", async () => {
  const r = rig();
  const who = await confirmed(r);
  await Promise.all([turn(r, who), turn(r, who), turn(r, who)]);
  assert.equal(turnMails(r).length, 1);
});

test("mail: at most ten mails per address a day, the confirmations and every table and seat counted together", async () => {
  const r = rig();
  const seats = [await confirmed(r), await confirmed(r), await confirmed(r)]; // three confirmation mails
  assert.equal(r.sent.length, 3);
  for (let round = 0; round < 3; round++) {
    for (const who of seats) await turn(r, who);
    r.clock.t += 6 * HOUR + 60 * 1000;
  }
  assert.equal(r.sent.length, 10, "three confirmations and seven turn mails, then the address is spoken for: 3 + 3 + 3 + 1");
  assert.equal(turnMails(r).length, 7);
  r.clock.t = Date.parse("2026-12-07T10:00:00Z") + DAY + 60 * 1000;
  for (const who of seats) await turn(r, who);
  assert.equal(r.sent.length, 13, "a day after the first mails, room again");
  const other = await confirmed(r, "someone.else@example.com");
  await turn(r, other);
  assert.equal(turnMails(r).length, 11, "and another address was never held back by this one's count");
});

test("mail: at most three confirmation mails per address a day, so nobody can fill a stranger's inbox through the game", async () => {
  const r = rig();
  const ask = (n: number) => r.notices.subscribe({ key: uid(`k${n}`), roomId: uid(`room${n}`), address: "victim@example.com", table: TABLE });
  for (let n = 0; n < 3; n++) assert.equal((await ask(n)).ok, true);
  const fourth = await ask(3);
  assert.equal(fourth.ok, false);
  assert.equal(fourth.reason, "limit");
  assert.match(fourth.message, /today|tomorrow|later/i, "it says when to try again");
  assert.equal(r.sent.length, 3);
  r.clock.t += DAY + 60 * 1000;
  assert.equal((await ask(4)).ok, true, "the next day it may ask again");
});

test("mail: a daily cap over every address stops all mail, so a bug cannot flood the provider", async () => {
  const r = rig({ GOCALYPSE_MAIL_DAILY_CAP: "4" });
  const a = await confirmed(r, "a@example.com"); // 1
  const b = await confirmed(r, "b@example.com"); // 2
  await turn(r, a); // 3
  await turn(r, b); // 4
  assert.equal(r.sent.length, 4);
  r.clock.t += 7 * HOUR;
  await turn(r, a);
  await turn(r, b);
  assert.equal(r.sent.length, 4, "the cap holds for the rest of the day");
  const refused = await r.notices.subscribe({ key: uid("k"), roomId: uid("room"), address: "c@example.com", table: TABLE });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "limit");
  r.clock.t += DAY;
  await turn(r, a);
  assert.equal(r.sent.length, 5, "and the next day mail goes again");
});

test("mail: a mail's text says only that it is the player's turn at a correspondence table, its board size and scoring, and where to sit down", async () => {
  const r = rig();
  const who = await confirmed(r, "florian@example.com", uid("k"), "RoomAbc123");
  await turn(r, who);
  const m = turnMails(r)[0];
  assert.match(m.subject, /your turn/i);
  assert.match(m.text, /correspondence table/i);
  assert.match(m.text, /9x9/);
  assert.match(m.text, /Japanese scoring/);
  assert.ok(m.text.includes("https://example.test/GoCalypse/#table=RoomAbc123"), "the client's own table link");
  assert.match(m.text, /https:\/\/srv\.example\.test\/notify\/stop\?t=[\w-]{20,}/, "every mail carries its stop link");
  assert.equal(m.headers["List-Unsubscribe"], `<${/(https:\/\/srv\.example\.test\/notify\/stop\?t=[\w-]+)/.exec(m.text)![1]}>`);
  assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.doesNotMatch(m.text, /stone|captur|prisoner|firefl|passed|played|\(\d+, ?\d+\)|\bscore[sd]?\b/i, "no board, no moves, no scores");
  assert.ok(m.text.length < 900, `short: ${m.text.length} characters`);
  assert.ok(!m.text.includes(who.key), "the seat's secret is nowhere in it");
  const chinese = await confirmed(r, "x@example.com");
  await turn(r, chinese, { size: 19, scoring: "chinese" });
  assert.match(turnMails(r)[1].text, /19x19.*Chinese scoring|Chinese scoring.*19x19/s);
});

test("mail: a mail whose transport fails costs the seat no six-hour slot, and still counts against the day's caps", async () => {
  const r = rig({ GOCALYPSE_MAIL_DAILY_CAP: "3" });
  const who = await confirmed(r); // 1 of 3
  r.fail.on = true;
  await turn(r, who); // tried: 2 of 3
  assert.equal(r.sent.length, 1);
  r.fail.on = false;
  await turn(r, who); // goes: 3 of 3
  assert.equal(turnMails(r).length, 1, "the retry was not held back by the failed one");
  r.clock.t += 7 * HOUR;
  await turn(r, who);
  assert.equal(turnMails(r).length, 1, "but the failed try was counted: the cap of three is used");
});

test("mail: asking for notices when the transport fails says so, and keeps nothing a stranger could confirm", async () => {
  const r = rig();
  r.fail.on = true;
  const res = await r.notices.subscribe({ key: uid("k"), roomId: "room-1", address: "florian@example.com", table: TABLE });
  assert.deepEqual([res.ok, res.reason], [false, "transport"]);
  assert.match(res.message, /try again/i);
  assert.ok(!storeText(r).includes("florian@example.com"), "an address no mail reached is not kept");
});

test("mail: the logs hold at most a masked address: never the address, a link, a token or the seat's key, even when the transport fails", async () => {
  const r = rig({ GOCALYPSE_MAIL_DAILY_CAP: "5" });
  const lines: string[] = [];
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => void lines.push(a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : String(x))).join(" "));
  const key = uid("seat-key");
  try {
    r.fail.on = true;
    r.fail.message = "rejected florian@example.com with key re_abc";
    await r.notices.subscribe({ key, roomId: "room-1", address: "florian@example.com", table: TABLE });
    r.fail.on = false;
    const who = await confirmed(r, "florian@example.com", key, "room-1");
    for (let i = 0; i < 4; i++) {
      r.clock.t += 7 * HOUR;
      await turn(r, who);
    }
    r.fail.on = true;
    r.clock.t += 7 * HOUR;
    await turn(r, who); // mail that fails
    r.notices.stopSeat(key, "room-1");
    r.notices.forgetRoom("room-1");
  } finally {
    Object.assign(console, real);
  }
  const all = lines.join("\n");
  assert.ok(lines.length > 0, "a failed mail is worth a line");
  assert.ok(all.includes("f***@e***.com"), "the masked address is what a line may name");
  for (const secret of ["florian@example.com", "florian", "notify/confirm", "notify/stop", key, "re_abc"]) assert.ok(!all.includes(secret), `the log must not hold ${secret}:\n${all}`);
  const tokens = r.sent.flatMap((m) => [...m.text.matchAll(/\?t=([\w-]+)/g)].map((x) => x[1]));
  for (const t of tokens) assert.ok(!all.includes(t), "no token in the log");
});

test("mail: giving up a seat, a table closing and a game ending each delete the addresses they hold, and only those", async () => {
  const r = rig();
  const room = uid("room");
  const a = await confirmed(r, "a@example.com", uid("ka"), room);
  const b = await confirmed(r, "b@example.com", uid("kb"), room);
  const c = await confirmed(r, "c@example.com", uid("kc"), uid("elsewhere"));
  r.notices.forgetSeat(room, a.key);
  assert.equal(r.notices.status(a.key, room).status, "off");
  assert.equal(r.notices.status(b.key, room).status, "confirmed", "the other seat at the table keeps its own");
  assert.ok(!storeText(r).includes("a@example.com") && storeText(r).includes("b@example.com"));
  r.notices.forgetRoom(room);
  assert.equal(r.notices.status(b.key, room).status, "off");
  assert.equal(r.notices.status(c.key, c.roomId).status, "confirmed", "another table's seats are not touched");
  const stored = storeText(r);
  assert.ok(!stored.includes("b@example.com") && stored.includes("c@example.com"));
  r.notices.forgetRoom(room); // twice is fine
  r.notices.forgetSeat(room, a.key);
});

test("mail: an address nobody confirmed within two days is forgotten, and its links stop working", async () => {
  const r = rig();
  const who = { key: uid("k"), roomId: uid("room") };
  await r.notices.subscribe({ ...who, address: "florian@example.com", table: TABLE });
  const token = tokenIn(r.sent[0].text, "confirm");
  r.clock.t += 47 * HOUR;
  assert.equal(r.notices.status(who.key, who.roomId).status, "waiting");
  r.clock.t += 2 * HOUR;
  assert.equal(r.notices.status(who.key, who.roomId).status, "off");
  assert.equal(r.notices.confirm(token).ok, false);
  assert.ok(!storeText(r).includes("florian@example.com"), "and it is off the volume too");
  const old = await confirmed(r, "kept@example.com");
  r.clock.t += 30 * DAY;
  assert.equal(r.notices.status(old.key, old.roomId).status, "confirmed", "a confirmed one stays for as long as its table does");
});

test("mail: the subscriptions, the six-hour slots and the day's counts survive a restart", async () => {
  const r = rig();
  const who = await confirmed(r);
  await turn(r, who);
  const [, firstTurn] = r.sent;
  const again = r.reopen();
  assert.deepEqual(again.status(who.key, who.roomId), { status: "confirmed", address: "f***@e***.com" });
  r.clock.t += HOUR;
  await again.turnPassed({ key: who.key, roomId: who.roomId, size: 9, scoring: "japanese", connected: false });
  assert.equal(turnMails(r).length, 1, "the restart did not forget the mail just sent: no second one inside six hours");
  r.clock.t += 6 * HOUR;
  await again.turnPassed({ key: who.key, roomId: who.roomId, size: 9, scoring: "japanese", connected: false });
  assert.equal(turnMails(r).length, 2);
  assert.equal(again.stop(tokenIn(firstTurn.text, "stop")).ok, true, "a link mailed before the restart still stops it");
  assert.equal(again.status(who.key, who.roomId).status, "off");
  // The day's counts: three confirmations to one address, a restart, and the fourth is still refused.
  const q = rig();
  for (let n = 0; n < 3; n++) await q.notices.subscribe({ key: uid("k"), roomId: uid("room"), address: "victim@example.com", table: TABLE });
  const refused = await q.reopen().subscribe({ key: uid("k"), roomId: uid("room"), address: "victim@example.com", table: TABLE });
  assert.equal(refused.ok, false, "a restart is no way round the limits");
});

test("mail: after a restart the addresses of tables that did not come back are swept, and the ones of tables that did stay", async () => {
  const r = rig();
  const kept = await confirmed(r, "kept@example.com", uid("k1"), "room-back");
  const gone = await confirmed(r, "gone@example.com", uid("k2"), "room-lost");
  r.clock.t += HOUR;
  const cutoff = r.clock.t; // the restore begins
  r.clock.t += 1000;
  const young = await confirmed(r, "young@example.com", uid("k3"), "room-opened-meanwhile");
  r.notices.sweep(["room-back"], cutoff);
  assert.equal(r.notices.status(kept.key, kept.roomId).status, "confirmed", "its table came back");
  assert.equal(r.notices.status(gone.key, gone.roomId).status, "off", "its table did not");
  assert.equal(r.notices.status(young.key, young.roomId).status, "confirmed", "a table opened while the restore ran was never in the snapshots, and is not judged by them");
  assert.ok(!storeText(r).includes("gone@example.com"));
});

test("mail: with the mail off the service says it is off, stores nothing and sends nothing", async () => {
  const { Notices, mailConfig } = mail();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-notices-off-"));
  const sent: unknown[] = [];
  const off = new Notices({ config: mailConfig({}, dir), mailer: { send: async (m: unknown) => void sent.push(m) } });
  assert.equal(off.enabled, false);
  const res = await off.subscribe({ key: "k", roomId: "r", address: "florian@example.com", table: TABLE });
  assert.deepEqual([res.ok, res.reason], [false, "off"]);
  assert.equal(await off.turnPassed({ key: "k", roomId: "r", size: 9, scoring: "gocalypse", connected: false }), "off");
  assert.deepEqual(off.status("k", "r"), { status: "off" });
  assert.equal(off.confirm("anything").ok, false);
  off.forgetRoom("r");
  off.forgetSeat("r", "k");
  off.sweep([], Date.now());
  assert.deepEqual(sent, []);
  assert.deepEqual(fs.readdirSync(dir), [], "not a file written");
  assert.equal(new Notices({ config: mailConfig({ GOCALYPSE_MAIL: "outbox" }, dir) }).enabled, true, "and with a transport named, the service made its own and is on");
});

test("mail: the store is a file for the volume only, readable by its owner alone, and a damaged one does not stop the server", async () => {
  const r = rig();
  await confirmed(r);
  const file = path.join(r.dataDir, "notices.json");
  assert.ok(fs.existsSync(file));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "no access for group or others");
  assert.equal(fs.readdirSync(r.dataDir).some((f) => f.endsWith(".tmp")), false, "written whole or not at all");
  fs.writeFileSync(file, "{ this is not json");
  const quiet: unknown[] = [];
  const realError = console.error, realWarn = console.warn;
  console.error = console.warn = (...a: unknown[]) => void quiet.push(a);
  try {
    const fresh = r.reopen();
    assert.equal(fresh.status("anybody", "any-room").status, "off", "it starts empty");
  } finally {
    console.error = realError;
    console.warn = realWarn;
  }
  assert.ok(quiet.length > 0, "and says what happened to the file");
});

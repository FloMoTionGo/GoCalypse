// E-mail notices for correspondence tables over real sockets and HTTP (tasks/2026-12-06_correspondence_email),
// with the `outbox` transport: every mail the server would send is a line in DATA_DIR/outbox.jsonl.
// Three tables are brought to the same point in before(): the human's turn, connected, bots seated.
// Each test then plays its own table on from there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, until, wait } from "../lib/harness.mjs";

const { Client } = colyseus();
let server;
const open = [];
const mine = { away: null, here: null, stopped: null };
const ADDRESS = { away: "away.player@example.com", here: "here.player@example.com", stopped: "stopped.player@example.com" };

const key = (name) => `mail-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const post = (route, body) => fetch(`${server.http}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const outbox = () => {
  const file = path.join(server.dataDir, "outbox.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const mailsTo = (address) => outbox().filter((m) => m.to === address);
const turnMailsTo = (address) => mailsTo(address).filter((m) => /your turn/i.test(m.subject));
const linkIn = (mail, what) => new RegExp(`https?://\\S+/notify/${what}\\?t=[\\w-]+`).exec(mail.text)?.[0];
const myTurn = (room) => room.state.players[room.state.turnIndex]?.sessionId === room.sessionId;
const myStatus = async (who) => (await (await post("/notify/status", { playerKey: who.key, roomId: who.room.roomId })).json()).status;

/** A free point with four free neighbours, as this player sees the board. */
function freePoint(room) {
  const n = room.state.size, seen = room.state.seen.toArray();
  const at = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : seen[y * n + x]);
  for (let y = 2; y < n - 2; y++) for (let x = 2; x < n - 2; x++) if (![at(x, y), at(x + 1, y), at(x - 1, y), at(x, y + 1), at(x, y - 1)].some(Boolean)) return { x, y };
  throw new Error("no free point left");
}
/** Plays a stone on the human's turn and waits until the turn has moved on. */
async function playOne(who) {
  await until(() => myTurn(who.room), 40000, `${who.name}'s turn`);
  const turn = who.room.state.turnCount;
  who.room.send("move", { ...freePoint(who.room), axis: "base" });
  await until(() => who.room.state.turnCount > turn, 5000, `${who.name}'s move to be taken`);
}
/** Asks for notices at this table, and follows the confirmation mail's own link. */
async function optIn(who) {
  const res = await post("/notify", { playerKey: who.key, roomId: who.room.roomId, address: ADDRESS[who.name] });
  assert.equal(res.status, 200, await res.clone().text());
  const confirmation = mailsTo(ADDRESS[who.name]).find((m) => /confirm/i.test(m.subject));
  assert.ok(confirmation, `a confirmation mail for ${who.name}: ${JSON.stringify(outbox())}`);
  const page = await fetch(linkIn(confirmation, "confirm"));
  assert.equal(page.status, 200);
  return confirmation;
}
async function table(name) {
  const k = key(name);
  const room = await new Client(server.ws).create("go_corr", { name: `Player-${name}`, playerKey: k, size: 9 });
  open.push(room);
  await until(() => room.state.players.length === 1, 5000, "the seat");
  room.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => room.state.status === "playing", 5000, "the game to start");
  const who = { name, key: k, room };
  await until(() => myTurn(room), 40000, `${name}'s first turn`);
  return who;
}

before(async () => {
  server = await startServer({ env: { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/" } });
  [mine.away, mine.here, mine.stopped] = await Promise.all(["away", "here", "stopped"].map(table));
});
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("mail over the wire: by default the server sends no mail: /tables says so, /notify is not found, and the notice pages say they are switched off", async () => {
  const off = await startServer();
  try {
    const tables = await (await fetch(`${off.http}/tables`)).json();
    assert.equal(tables.mail, false);
    const ask = await fetch(`${off.http}/notify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playerKey: "k", roomId: "r", address: "a@example.com" }) });
    assert.equal(ask.status, 404);
    for (const route of ["/notify/confirm?t=abc", "/notify/stop?t=abc"]) {
      const res = await fetch(`${off.http}${route}`);
      assert.equal(res.status, 404);
      assert.match(await res.text(), /switched off/i);
    }
    assert.equal(fs.existsSync(path.join(off.dataDir, "outbox.jsonl")), false);
    assert.equal(fs.existsSync(path.join(off.dataDir, "notices.json")), false);
  } finally {
    await off.stop();
  }
});

test("mail over the wire: with the outbox on, /tables says so, a seat opts in, the confirmation mail's link confirms it, and the answers show the masked address only", async () => {
  const tables = await (await fetch(`${server.http}/tables`)).json();
  assert.equal(tables.mail, true);
  const who = mine.away;
  assert.equal(await myStatus(who), "off");
  const preflight = await fetch(`${server.http}/notify`, { method: "OPTIONS", headers: { Origin: "https://example.test", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  const ask = await post("/notify", { playerKey: who.key, roomId: who.room.roomId, address: ADDRESS.away });
  assert.equal(ask.status, 200);
  const answer = await ask.json();
  assert.deepEqual(answer, { mail: true, status: "waiting", address: "a***@e***.com" });
  assert.equal(await myStatus(who), "waiting");
  const sent = mailsTo(ADDRESS.away);
  assert.equal(sent.length, 1, "the confirmation, and nothing else yet");
  assert.match(sent[0].subject, /confirm/i);
  assert.ok(sent[0].headers["List-Unsubscribe"].includes("/notify/stop?t="), "a stop link in the headers");
  assert.equal(sent[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");

  const page = await fetch(linkIn(sent[0], "confirm"));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /turn notices are on/i);
  assert.deepEqual(await (await post("/notify/status", { playerKey: who.key, roomId: who.room.roomId })).json(), { mail: true, status: "confirmed", address: "a***@e***.com" });
  assert.equal((await fetch(linkIn(sent[0], "confirm"))).status, 404, "the link works once");
});

test("mail over the wire: a stranger's key and a live table are refused, and no mail goes to either", async () => {
  const who = mine.away;
  const own = await (await post("/notify/status", { playerKey: who.key, roomId: who.room.roomId })).json();
  assert.equal(own.mail, true, "this server sends mail: the refusals below are the route saying no, not a missing route");
  const stranger = await post("/notify", { playerKey: key("stranger"), roomId: who.room.roomId, address: "stranger@example.com" });
  assert.equal(stranger.status, 404);
  assert.equal((await stranger.json()).mail, true, "refused in the route's own words");
  const hareKey = key("hare");
  const live = await new Client(server.ws).create("go_custom", { name: "Hare", playerKey: hareKey, size: 9 });
  open.push(live);
  await until(() => live.state.players.length === 1, 5000, "the live seat");
  const hare = await post("/notify", { playerKey: hareKey, roomId: live.roomId, address: "hare@example.com" });
  assert.equal(hare.status, 404, "a live table has no notices");
  assert.equal((await hare.json()).mail, true, "refused in the route's own words");
  assert.deepEqual(mailsTo("stranger@example.com"), []);
  assert.deepEqual(mailsTo("hare@example.com"), []);
});

test("mail over the wire: a move that passes the turn to the subscribed seat, whose page is closed, sends exactly one mail with the table's link", async () => {
  const who = mine.away;
  assert.equal(await myStatus(who), "confirmed");
  await playOne(who);
  await leaveQuietly(who.room); // the page is closed; the seat is kept
  const mail = await until(() => turnMailsTo(ADDRESS.away)[0], 40000, "the turn mail");
  assert.equal(mail.to, ADDRESS.away);
  assert.match(mail.text, /9x9/);
  assert.ok(mail.text.includes(`#table=${who.room.roomId}`), mail.text);
  assert.ok(mail.text.includes("https://example.test/GoCalypse/"), "the client's own address");
  assert.ok(linkIn(mail, "stop"), "and a stop link");
  assert.doesNotMatch(mail.text, /stone|captur|prisoner/i, "no board in it");
  await wait(3000); // nobody moves for the seat, and nothing else is due
  assert.equal(turnMailsTo(ADDRESS.away).length, 1, "exactly one");
  const mine2 = await (await post("/my-tables", { playerKey: who.key })).json();
  assert.equal(mine2.tables[0].yourTurn, true, "and it really is that seat's turn");
});

test("mail over the wire: no mail goes to a seat with a live socket, whose turn comes round again and again", async () => {
  const who = mine.here;
  await optIn(who);
  await playOne(who);
  await until(() => myTurn(who.room), 40000, "the turn to come round to the seat that is looking");
  await wait(1500);
  assert.equal(turnMailsTo(ADDRESS.here).length, 0, "it is at the table: no mail");
  assert.equal(mailsTo(ADDRESS.here).length, 1, "only the confirmation");
});

test("mail over the wire: the stop link ends the notices, and no mail follows although the turn comes round to the absent seat", async () => {
  const who = mine.stopped;
  const confirmation = await optIn(who);
  assert.equal(await myStatus(who), "confirmed");
  const stop = await fetch(linkIn(confirmation, "stop"));
  assert.equal(stop.status, 200);
  assert.match(await stop.text(), /stopped/i);
  assert.equal(await myStatus(who), "off");
  await playOne(who);
  await leaveQuietly(who.room);
  await until(async () => (await (await post("/my-tables", { playerKey: who.key })).json()).tables[0]?.yourTurn === true, 40000, "the turn to reach the absent seat");
  await wait(1500);
  assert.equal(turnMailsTo(ADDRESS.stopped).length, 0);
  assert.equal(mailsTo(ADDRESS.stopped).length, 1, "only the confirmation it was sent before it stopped");
  assert.ok(!fs.readFileSync(path.join(server.dataDir, "notices.json"), "utf8").includes(ADDRESS.stopped), "and the address is off the volume");
});

test("mail over the wire: the address is in the outbox and the notice store only, never in a room snapshot or a replay", async () => {
  const dir = path.join(server.dataDir, "rooms");
  await until(() => fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(".json")), 10000, "snapshots on disk");
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(server.dataDir);
  const holding = files.filter((f) => fs.readFileSync(f, "utf8").includes("player@example.com")).map((f) => path.basename(f)).sort();
  assert.deepEqual(holding, ["notices.json", "outbox.jsonl"]);
  assert.ok(fs.readFileSync(path.join(server.dataDir, "notices.json"), "utf8").includes(ADDRESS.away), "the confirmed address is in the store");
  assert.ok(!server.log().includes("player@example.com"), "and never in the server's log");
});

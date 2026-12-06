// A confirmed e-mail notice outlives a server restart (tasks/2026-12-06_correspondence_email): the table
// comes back from its snapshot, the subscription from the notice store, and the six-hour slot with it, so
// the turn that comes round to the absent seat after the restart is mailed exactly once. A table that
// does not come back takes its address with it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until, wait } from "../lib/harness.mjs";

const { Client } = colyseus();
const dataDir = tempDir("mail-restart");
const env = { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/" };
const keyA = `mail-restart-a-${Date.now()}`;
const keyB = `mail-restart-b-${Date.now()}`;
const addressA = "kept.player@example.com";
const addressB = "lost.player@example.com";
let server, roomA, roomB;
const open = [];

const post = (route, body) => fetch(`${server.http}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const outbox = () => {
  const file = path.join(dataDir, "outbox.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const mailsTo = (address) => outbox().filter((m) => m.to === address);
const turnMailsTo = (address) => mailsTo(address).filter((m) => /your turn/i.test(m.subject));
const snapshot = (roomId) => {
  const file = path.join(dataDir, "rooms", `${roomId}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
};
const myTurn = (room) => room.state.players[room.state.turnIndex]?.sessionId === room.sessionId;
const optIn = async (k, roomId, address) => {
  const res = await post("/notify", { playerKey: k, roomId, address });
  assert.equal(res.status, 200, await res.clone().text());
  const confirmation = mailsTo(address).find((m) => /confirm/i.test(m.subject));
  const link = new RegExp("https?://\\S+/notify/confirm\\?t=[\\w-]+").exec(confirmation.text)[0];
  assert.equal((await fetch(link)).status, 200);
};

before(async () => {
  server = await startServer({ dataDir, env });
  // Table A: four seats, the human's turn, the human subscribed; it plays a stone and goes away.
  roomA = await new Client(server.ws).create("go_corr", { name: "Keeper", playerKey: keyA, size: 9 });
  open.push(roomA);
  await until(() => roomA.state.players.length === 1, 5000, "the seat at A");
  roomA.send("addBots", { ids: ["pure", "pure", "pure"] });
  await until(() => roomA.state.status === "playing", 5000, "A to start");
  await until(() => myTurn(roomA), 40000, "the first turn at A");
  await optIn(keyA, roomA.roomId, addressA);
  // Table B: waiting for players, its player subscribed.
  roomB = await new Client(server.ws).create("go_corr", { name: "Loser", playerKey: keyB, size: 13 });
  open.push(roomB);
  await until(() => roomB.state.players.length === 1, 5000, "the seat at B");
  await optIn(keyB, roomB.roomId, addressB);
  await until(() => snapshot(roomB.roomId), 10000, "B on disk");

  const turn = roomA.state.turnCount;
  const n = roomA.state.size, seen = roomA.state.seen.toArray();
  const at = (x, y) => seen[y * n + x];
  let spot;
  for (let y = 2; y < n - 2 && !spot; y++) for (let x = 2; x < n - 2 && !spot; x++) if (![at(x, y), at(x + 1, y), at(x - 1, y), at(x, y + 1), at(x, y - 1)].some(Boolean)) spot = { x, y };
  roomA.send("move", { ...spot, axis: "base" });
  await until(() => roomA.state.turnCount > turn, 5000, "A's move to be taken");
  await until(() => snapshot(roomA.roomId)?.state.turnCount > turn, 10000, "the move on disk");
  await leaveQuietly(roomA);
  await leaveQuietly(roomB);
  await server.stop(); // killed, as a crash or a machine stop would
  fs.rmSync(path.join(dataDir, "rooms", `${roomB.roomId}.json`), { force: true }); // B does not come back
  server = await startServer({ dataDir, env });
});
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("mail over the wire: after a restart the subscription is still confirmed, and the turn that reaches the absent seat is mailed exactly once", async () => {
  const status = await (await post("/notify/status", { playerKey: keyA, roomId: roomA.roomId })).json();
  assert.deepEqual(status, { mail: true, status: "confirmed", address: "k***@e***.com" });
  await until(() => turnMailsTo(addressA).length >= 1, 40000, "the turn mail");
  await until(async () => (await (await post("/my-tables", { playerKey: keyA })).json()).tables[0]?.yourTurn === true, 40000, "the turn to be the absent seat's");
  await wait(3000);
  assert.equal(turnMailsTo(addressA).length, 1, "one, though the table was replayed from a snapshot that may be older than the mail");
  assert.equal(mailsTo(addressA).length, 2, "the confirmation and the turn mail");
});

test("mail over the wire: a table that did not come back takes its address with it, and the one that did keeps its own", async () => {
  await until(async () => (await (await post("/notify/status", { playerKey: keyB, roomId: roomB.roomId })).json()).status === "off", 10000, "the lost table's address to be swept");
  assert.ok(!fs.readFileSync(path.join(dataDir, "notices.json"), "utf8").includes(addressB), "off the volume too");
  assert.equal((await (await post("/notify/status", { playerKey: keyA, roomId: roomA.roomId })).json()).status, "confirmed");
});

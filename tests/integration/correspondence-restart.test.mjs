// A waiting correspondence table outlives a server restart in its own quick-join pool: the
// restored room is listed with the board size it was opened with (a "?" table as a "?" table),
// so the river shows it rightly and a quick join for that size still finds it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { colyseus, leaveQuietly, startServer, tempDir, until } from "../lib/harness.mjs";

const { Client } = colyseus();
const dataDir = tempDir("corr-restart");
const hostKey = `corr-restart-${Date.now()}`;
const randomKey = `corr-restart-random-${Date.now()}`;
let server, drawn;
const open = [];

const snapshotFor = (k) => {
  const dir = path.join(dataDir, "rooms");
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const snap = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    if (Object.values(snap.keys).includes(k)) return snap;
  }
  return null;
};
const post = (route, body) => fetch(`${server.http}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

before(async () => {
  server = await startServer({ dataDir });
  const big = await new Client(server.ws).create("go_corr", { name: "Sleeper", playerKey: hostKey, size: 19, scoring: "japanese" });
  await until(() => big.state.players.length === 1, 5000, "the seat");
  const random = await new Client(server.ws).create("go_corr", { name: "Dicer", playerKey: randomKey, size: 0 });
  await until(() => random.state.players.length === 1, 5000, "the seat at the ? table");
  drawn = random.state.size;
  await until(() => snapshotFor(hostKey) && snapshotFor(randomKey), 10000, "both waiting tables on disk");
  await server.stop(); // killed, as a crash or a machine stop would
  server = await startServer({ dataDir });
});
after(async () => {
  for (const r of open) await leaveQuietly(r);
  await server?.stop();
});

test("correspondence restart: a waiting table comes back on the river with its board size, and a quick join for that size and scoring sits down at it", async () => {
  let body;
  await until(async () => {
    body = await (await fetch(`${server.http}/tables`)).json();
    return body.slow?.rooms?.length >= 2;
  }, 10000, "both restored tables on the river");
  const listed = body.slow.rooms.find((r) => r.size === 19);
  assert.ok(listed, JSON.stringify(body.slow));
  assert.deepEqual(listed.seats.filter(Boolean), ["p"]);
  const { tables } = await (await post("/my-tables", { playerKey: hostKey })).json();
  assert.equal(tables.length, 1);
  assert.equal(tables[0].roomId, listed.roomId);
  assert.equal(tables[0].waiting, true);
  const guest = await new Client(server.ws).joinOrCreate("go_corr", { name: "Guest", playerKey: `guest-${Date.now()}`, size: 19, scoring: "japanese" });
  open.push(guest);
  assert.equal(guest.roomId, listed.roomId, "the quick join found the restored table");
  await until(() => guest.state.players.length === 2, 5000, "two seats taken");
  assert.equal(guest.state.scoring, "japanese");
});

test("correspondence restart: a waiting ? table comes back as a ? table, with the size it drew", async () => {
  const body = await (await fetch(`${server.http}/tables`)).json();
  assert.ok(body.slow.tables.some((t) => t.size === 0), JSON.stringify(body.slow.tables));
  assert.ok(body.slow.rooms.some((r) => r.size === drawn), `a table of ${drawn} lines: ${JSON.stringify(body.slow.rooms)}`);
  const guest = await new Client(server.ws).joinOrCreate("go_corr", { name: "Guest2", playerKey: `guest2-${Date.now()}`, size: 0 });
  open.push(guest);
  await until(() => guest.state.players.length === 2, 5000, "the ? quick join to sit down at it");
  assert.equal(guest.state.size, drawn);
});

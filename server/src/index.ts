import http from "http";
import path from "path";
import express from "express";
import { matchMaker, Server } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { CORRESPONDENCE_ROOM, findRoomForKey, GoDebugRoom, GoRoom, mailSeatFor, tablesForKey } from "./rooms/GoRoom";
import { mailRoutes } from "./mail/routes";
import { notices } from "./mail/notices";
import { inviteListing, listSlowTables, listTables, startedTables, summarizeSlowTables, summarizeTables } from "./rooms/tables";
import { deleteSnapshot, loadSnapshots, queueRestore } from "./state/persist";
import { historyRoutes } from "./history/routes";
import { historyStore } from "./history/store";
import { dropPrivileges, system } from "./util/privileges";
import { addressLimits, TokenBucket } from "./util/limits";
import { clientIp } from "./util/net";
import { liveBotApi } from "./api/live";

// Before any file or port is opened: in the container (RUN_AS=node, the
// Dockerfile) the server makes the data volume the node user's and becomes
// that user (util/privileges.ts). Locally and in the tests nothing happens.
const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
if (dropPrivileges({ user: process.env.RUN_AS, dataDir }, system) === "dropped") {
  console.log(`Running as ${process.env.RUN_AS}; data in ${dataDir}`);
}

const port = Number(process.env.PORT) || 2567;
const app = express();
app.disable("x-powered-by"); // no need to name the framework on every response
// The outside bots' API (api/routes.ts) comes before the page's CORS headers and JSON parser below:
// it is for programs, and has neither (a bot's token is not a browser's to hold; the body limit is its own).
app.use("/api/v1", liveBotApi(addressOf));
app.use(express.json());

// The web client is served from elsewhere, so /rejoin and /history need CORS
// headers; nosniff keeps a browser from reading any answer as something else.
app.use((req, res, next) => {
  res.set({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

/** The address a request comes from, Fly's own header first (util/net.ts). */
function addressOf(req: express.Request): string {
  return clientIp(req.headers["x-real-ip"] ?? req.headers["x-forwarded-for"] ?? req.socket.remoteAddress, req.headers);
}

// /rejoin: ten calls a minute per address. The client knocks every 1.5 s for
// 15 s after a drop and never more; anything faster is nobody's seat.
const REJOIN_PER_MINUTE = 10;
const rejoinBuckets = new Map<string, TokenBucket>();
function rejoinAllowed(ip: string): boolean {
  let bucket = rejoinBuckets.get(ip);
  if (!bucket) {
    if (rejoinBuckets.size >= 10_000) rejoinBuckets.clear(); // never more than this many addresses in memory
    rejoinBuckets.set(ip, (bucket = new TokenBucket(REJOIN_PER_MINUTE / 60, REJOIN_PER_MINUTE)));
  }
  return bucket.take();
}

// The pid lets the test harness tell its own server from another one that took the port first.
app.get("/healthz", (_req, res) => res.status(200).set("X-Pid", String(process.pid)).send("ok"));

// Who is waiting right now (rooms/tables.ts): public go_custom tables with a person
// at them and a seat free, counted per board size for the presence line, and one
// by one with their seats for the lobby islands; plus the tables that just started.
// Private tables are left out, except the one an invitation link asks for.
app.get("/tables", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const rooms = await matchMaker.query({ name: "go_custom", locked: false });
    // Correspondence tables are told apart, under `slow`: a page that knows nothing of the pace
    // must not draw them as tables to sit down at now.
    const slowRooms = await matchMaker.query({ name: CORRESPONDENCE_ROOM, locked: false });
    // ?invite=<roomId>: the invitation link's own private table joins the islets, for that link only.
    // A private correspondence table's link finds it too, marked slow.
    const asked = typeof req.query.invite === "string" ? req.query.invite.slice(0, 64) : null;
    const invite = asked === null ? [] : [...inviteListing(rooms, asked), ...inviteListing(slowRooms, asked).map((r) => ({ ...r, slow: true }))];
    res.json({
      tables: summarizeTables(rooms),
      rooms: [...listTables(rooms), ...invite],
      started: startedTables.list(),
      slow: { tables: summarizeSlowTables(slowRooms), rooms: listSlowTables(slowRooms) },
      mail: notices().enabled, // whether "e-mail me when it's my turn" is offered (mail/notices.ts)
    });
  } catch (err) {
    console.error("/tables: could not list the rooms:", err);
    res.status(503).json({ error: "The server can't say who is waiting right now." });
  }
});

// Finished games, for the home screen's Replays (history/routes.ts).
app.use(historyRoutes(historyStore));

// "Your turn" notices by e-mail for correspondence tables, off unless GOCALYPSE_MAIL says otherwise (mail/).
app.use(mailRoutes({ notices: notices(), addressOf, seatAt: mailSeatFor }));
const mailProblems = notices().config.problems;
for (const problem of mailProblems) console.warn(`E-mail notices: ${problem}`);
console.log(`E-mail notices: ${notices().enabled ? notices().config.mode : "off"}`);

// A player whose connection dropped (or whose server restarted) asks for the seat
// its tab's secret belongs to. The answer is a seat reservation, which the
// client redeems with consumeSeatReservation -- the same as after matchmaking,
// but it works on a locked room, so nobody else can walk in.
app.post("/rejoin", async (req, res) => {
  res.set("Cache-Control", "no-store"); // a seat reservation is for this one call
  const ip = addressOf(req);
  if (!rejoinAllowed(ip)) return res.status(429).set("Retry-After", "6").json({ error: "Too many tries: wait a few seconds." });
  const key = typeof req.body?.playerKey === "string" ? req.body.playerKey.slice(0, 64) : "";
  // A key may sit at several games: roomId asks for one of them; without it, the one it sat down at last.
  const roomId = typeof req.body?.roomId === "string" ? req.body.roomId.slice(0, 64) : undefined;
  const room = key ? findRoomForKey(key, roomId) : undefined;
  if (!room) return res.status(404).json({ error: "no game to rejoin" });
  // The same address caps as a matchmake call (GoRoom.onAuth); the address rides
  // along as the seat's auth data, so the room counts the socket.
  const refused = addressLimits().reserve(ip, false);
  if (refused) return res.status(429).set("Retry-After", "15").json({ error: refused });
  try {
    const listing = await matchMaker.getRoomById(room.roomId);
    res.json(await matchMaker.reserveSeatFor(listing, { playerKey: key }, { ip }));
  } catch (err) {
    console.error(`/rejoin: could not reserve a seat in ${room.roomId}:`, err); // the detail stays in the log
    res.status(409).json({ error: "That seat can't be handed back right now. Try again in a moment." });
  }
});

// "Your tables" on the home screen: every game under way this browser's key sits at, with whose
// turn it is. The home screen asks every 12 s; a budget of its own, so it never eats /rejoin's.
const MY_TABLES_PER_MINUTE = 20;
const myTablesBuckets = new Map<string, TokenBucket>();
function myTablesAllowed(ip: string): boolean {
  let bucket = myTablesBuckets.get(ip);
  if (!bucket) {
    if (myTablesBuckets.size >= 10_000) myTablesBuckets.clear();
    myTablesBuckets.set(ip, (bucket = new TokenBucket(MY_TABLES_PER_MINUTE / 60, MY_TABLES_PER_MINUTE)));
  }
  return bucket.take();
}
app.post("/my-tables", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!myTablesAllowed(addressOf(req))) return res.status(429).set("Retry-After", "6").json({ error: "Too many tries: wait a few seconds." });
  const key = typeof req.body?.playerKey === "string" ? req.body.playerKey.slice(0, 64) : "";
  res.json({ tables: tablesForKey(key) });
});

const httpServer = http.createServer(app);
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

// Quick join finds only a waiting table of the board size (9, 13, 19, 25, or 0 for the "?" table) and scoring mode asked for.
gameServer.define("go_custom", GoRoom).filterBy(["size", "scoring"]);
// Correspondence tables, the same game at the turtle's pace: a pool of their own (GoRoom CORRESPONDENCE_ROOM).
gameServer.define(CORRESPONDENCE_ROOM, GoRoom).filterBy(["size", "scoring"]);
// Separate matchmaking pool for web/debug.html: same rules, but everyone
// starts with enough fireflies to try every market item. Local servers and
// staging have it (DEBUG_ROOMS=on in fly.staging.toml); production does not,
// so nobody plays a 1200-firefly table into the public replays.
const debugRooms = process.env.DEBUG_ROOMS === "on" || process.env.NODE_ENV !== "production";
if (debugRooms) gameServer.define("go_debug", GoDebugRoom).filterBy(["size", "scoring"]);
console.log(`Debug tables (go_debug): ${debugRooms ? "on" : "off"}`);

/** Games that were under way when the server last stopped come back as rooms of their own. */
async function restoreGames() {
  const restoreBegan = Date.now();
  const restored: string[] = [];
  for (const { roomId, snapshot } of loadSnapshots()) {
    try {
      // The pool the table was opened in goes back on its listing, so a correspondence table that
      // was still waiting is listed, and found by quick join, as before the restart.
      const pool = snapshot.pool;
      const filters = pool && typeof pool.size === "number" && typeof pool.scoring === "string" ? { size: pool.size, scoring: pool.scoring } : {};
      const made = await matchMaker.createRoom(snapshot.room, { ...filters, restoreToken: queueRestore({ ...snapshot, id: roomId }) });
      // The room took its old id and has written its snapshot over the old file; only if it
      // could not (an id it would not take) is the old file a leftover.
      if (made.roomId !== roomId) deleteSnapshot(roomId);
      restored.push(made.roomId);
      console.log(`Restored game ${roomId} (${snapshot.room})`);
    } catch (err) {
      console.error(`Could not restore game ${roomId}:`, err);
    }
  }
  // An e-mail address belongs to a table that is still there: those of tables that did not come back go too.
  notices().sweep(restored, restoreBegan);
}

gameServer.listen(port).then(restoreGames);
console.log(`GoCalypse server listening on ws://0.0.0.0:${port}`);

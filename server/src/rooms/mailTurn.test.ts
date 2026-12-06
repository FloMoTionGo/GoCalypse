import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { DATA_DIR, fakeClient, FakeClient, makeRoom, move, onTurn, playerOf, seatHumans } from "./room.testkit";
import { reed } from "../bots";
// Read at run time: these modules arrive with the feature, and the file has to compile before it.
const mail = () => ({ ...(require("../mail/notices") as any), ...(require("../mail/mailer") as any) });

// E-mail notices at a correspondence table (tasks/2026-12-06_correspondence_email): the room tells the
// notice service when the turn passes to a seat, when a seat is given up, when the game ends and when
// the table closes. The service is a real one with a fake transport; no mail goes anywhere.

const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ALL = ["a", "b", "c", "d"];
const keysOf = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, uid(id)]));
const corr = () => makeRoom({ roomName: "go_corr" });
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Puts a real notice service, on a fake transport, where the rooms find it; `done()` takes it away again. */
function install() {
  const { Notices, mailConfig, setNotices } = mail();
  const sent: any[] = [];
  const notices = new Notices({
    config: mailConfig(
      { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/", GOCALYPSE_SERVER_URL: "https://srv.example.test", GOCALYPSE_MAIL_DAILY_CAP: "1000" },
      fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-roommail-"))
    ),
    mailer: { send: async (m: unknown) => void sent.push(m) },
  });
  setNotices(notices);
  return { notices, sent, turnMails: () => sent.filter((m) => /your turn/i.test(m.subject)), done: () => setNotices(undefined) };
}

/** The seat's owner asks for notices at this table and confirms them through the mail's own link. */
async function subscribe(t: ReturnType<typeof install>, room: any, key: string, address: string) {
  const res = await t.notices.subscribe({ key, roomId: room.roomId, address, table: { size: room.state.size, scoring: room.state.scoring } });
  assert.equal(res.ok, true, JSON.stringify(res));
  const token = /notify\/confirm\?t=([\w-]+)/.exec(t.sent[t.sent.length - 1].text)![1];
  assert.equal(t.notices.confirm(token).ok, true);
}

/** The client of the seat that moves after the one on turn. */
function nextSeat(room: any, clients: FakeClient[]): FakeClient {
  const order: number[] = room.turnOrder();
  const next = room.state.players[order[(order.indexOf(room.state.turnIndex) + 1) % order.length]];
  return clients.find((c) => c.sessionId === next.sessionId)!;
}

test("mail: a move that passes the turn to a confirmed seat nobody is connected to sends one mail, to that seat's address and no other", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    const next = nextSeat(room, clients);
    await subscribe(t, room, keys[next.sessionId], "next@example.com");
    const bystander = clients.find((c) => c !== next && c !== onTurn(room, clients))!;
    await subscribe(t, room, keys[bystander.sessionId], "bystander@example.com");
    await room.onLeave(next, true); // closes the page: the seat is kept, with no socket
    move(room, clients, 3, 3);
    await settle();
    const mails = t.turnMails();
    assert.equal(mails.length, 1, "one mail, and not one for the bystander, who is still at the table");
    assert.equal(mails[0].to, "next@example.com");
    assert.ok(mails[0].text.includes(`#table=${room.roomId}`), "and it names this table");
    assert.match(mails[0].text, /13x13/);
  } finally {
    t.done();
  }
});

test("mail: no mail goes to a seat that has a socket at the table, even when it is subscribed and the turn passes to it", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    const next = nextSeat(room, clients);
    await subscribe(t, room, keys[next.sessionId], "next@example.com");
    move(room, clients, 3, 3);
    await settle();
    assert.equal(t.turnMails().length, 0, "it is looking at the board");
    assert.equal(room.state.players[room.state.turnIndex].sessionId, next.sessionId, "and the turn did pass to it");
  } finally {
    t.done();
  }
});

test("mail: a bot's move that passes the turn to a confirmed absent seat sends one mail too", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    for (const stall of room.state.market) stall.left = 0; // nothing for the bot to buy
    const botSeat = room.state.players[room.state.turnIndex];
    botSeat.bot = true;
    room.botStyles.set(botSeat.sessionId, reed());
    const next = nextSeat(room, clients);
    await subscribe(t, room, keys[next.sessionId], "next@example.com");
    await room.onLeave(next, true);
    room.runBotTurn();
    await settle();
    assert.equal(room.state.players[room.state.turnIndex].sessionId, next.sessionId);
    assert.equal(t.turnMails().length, 1);
    assert.equal(t.turnMails()[0].to, "next@example.com");
  } finally {
    t.done();
  }
});

test("mail: a game that starts with a confirmed seat on turn and no one at its socket mails that seat", async () => {
  const t = install();
  const realRandom = Math.random;
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const joined: FakeClient[] = [];
    Math.random = () => 0; // the first free colour to whoever sits down: a gets 1, and so moves first
    try {
      for (const id of ["a", "b", "c"]) {
        const client = fakeClient(id);
        room.onJoin(client, { name: id, playerKey: keys[id] });
        joined.push(client);
      }
    } finally {
      Math.random = realRandom;
    }
    assert.equal(playerOf(room, joined[0]).color, 1);
    await subscribe(t, room, keys.a, "first@example.com");
    await room.onLeave(joined[0], true); // a waiting correspondence table keeps the seat of a player who went away
    room.onJoin(fakeClient("d"), { name: "d", playerKey: keys.d }); // the last seat: the game starts
    await settle();
    assert.equal(room.state.status, "playing");
    assert.equal(room.state.players[room.state.turnIndex].sessionId, "a");
    assert.equal(t.turnMails().length, 1, "the game began on a seat nobody is at: it is told");
    assert.equal(t.turnMails()[0].to, "first@example.com");
  } finally {
    Math.random = realRandom;
    t.done();
  }
});

test("mail: a live table never mails, whatever is on file for one of its seats", async () => {
  const t = install();
  try {
    const room = makeRoom();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    const next = nextSeat(room, clients);
    await subscribe(t, room, keys[next.sessionId], "next@example.com");
    playerOf(room, next).connected = false;
    move(room, clients, 3, 3);
    await settle();
    assert.equal(t.turnMails().length, 0);
  } finally {
    t.done();
  }
});

test("mail: giving up the seat deletes its address, at a table under way and at one still waiting", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    await subscribe(t, room, keys.b, "b@example.com");
    await subscribe(t, room, keys.c, "c@example.com");
    room.handleGiveUpSeat(clients[1]);
    assert.equal(t.notices.status(keys.b, room.roomId).status, "off", "gone with the seat");
    assert.equal(t.notices.status(keys.c, room.roomId).status, "confirmed", "the others keep theirs");

    const waiting = corr();
    const wKeys = keysOf(["x", "y"]);
    const [x] = seatHumans(waiting, ["x", "y"], wKeys);
    await subscribe(t, waiting, wKeys.x, "x@example.com");
    waiting.handleGiveUpSeat(x);
    assert.equal(waiting.state.players.length, 1);
    assert.equal(t.notices.status(wKeys.x, waiting.roomId).status, "off");
  } finally {
    t.done();
  }
});

test("mail: the game's end deletes every address at its table, a table that closes does too, and a server shutting down keeps them for the restart", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    await subscribe(t, room, keys.a, "a@example.com");
    await subscribe(t, room, keys.b, "b@example.com");
    move(room, clients, 3, 3);
    room.finishGame();
    assert.equal(room.state.status, "finished");
    assert.equal(t.notices.status(keys.a, room.roomId).status, "off", "nothing is ever sent after the last move");
    assert.equal(t.notices.status(keys.b, room.roomId).status, "off");

    const waiting = corr();
    const wKeys = keysOf(["x"]);
    seatHumans(waiting, ["x"], wKeys);
    await subscribe(t, waiting, wKeys.x, "x@example.com");
    waiting.onDispose();
    assert.equal(t.notices.status(wKeys.x, waiting.roomId).status, "off", "closed: nobody keeps the address");

    const restarting = corr();
    const rKeys = keysOf(["p"]);
    seatHumans(restarting, ["p"], rKeys);
    await subscribe(t, restarting, rKeys.p, "p@example.com");
    restarting.shuttingDown = true; // what onBeforeShutdown sets: the table comes back from its snapshot
    restarting.onDispose();
    assert.equal(t.notices.status(rKeys.p, restarting.roomId).status, "confirmed");
  } finally {
    t.done();
  }
});

test("mail: the address is in no room snapshot and no replay record, only in the notice store", async () => {
  const t = install();
  try {
    const room = corr();
    const keys = keysOf(ALL);
    const clients = seatHumans(room, ALL, keys);
    await subscribe(t, room, keys.b, "secret.person@example.com");
    move(room, clients, 3, 3);
    room.dirty = true;
    room.saveSnapshot();
    const snapshot = fs.readFileSync(path.join(DATA_DIR!, "rooms", `${room.roomId}.json`), "utf8");
    assert.ok(snapshot.includes(keys.b), "the seat's secret is in the snapshot, as before");
    assert.ok(!snapshot.includes("secret.person") && !snapshot.includes("example.com"), "the address is not");
    room.finishGame(); // the replay record is written now
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (fs.readFileSync(file, "utf8").includes("secret.person")) found.push(file);
      }
    };
    walk(DATA_DIR!);
    assert.deepEqual(found, [], "not in any file under the data folder of the rooms and the replays");
    const state = JSON.stringify(room.state.toJSON());
    assert.ok(!state.includes("secret.person"), "and not in what every client is sent");
  } finally {
    t.done();
  }
});

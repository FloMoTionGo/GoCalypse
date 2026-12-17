import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { BotStore } from "./bots";
import { AuthFailures, BotLimiter } from "./limiter";

// POST /api/v1/games (tasks/2026-12-14_bot-opens-tables): a bot opens a table of its own, a public
// correspondence table with up to two different server bots beside it and a seat free for whoever finds
// it on the home screen. The route over a real socket with a directory that is only a script; the room's
// side is rooms/outsideHost.test.ts and a real server is tests/integration/botopens.test.mjs. Read at
// run time: the route arrives with the feature, and this file has to compile before it.
const routes = () => require("./routes") as { botApi: (deps: any) => express.Router };

async function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-botopen-"));
  const store = new BotStore(path.join(dir, "bots.json"));
  const alice = store.create("ClaudeGoing");
  const opened: { bot: { id: string; name: string }; options: unknown }[] = [];
  const script = { refusal: null as { code: string; message: string } | null, explodes: false };
  const table = {
    roomId: "open1",
    seatOutside: () => null,
    outsideGame: () => ({ id: "open1", status: "waiting", size: 13, scoring: "gocalypse", pace: "correspondence", private: false, you: { color: 2, name: "ClaudeGoing" }, players: [], turnCount: 0, lastEvent: "ClaudeGoing joined as player 2" }),
    outsideMove: () => ({ ok: true }),
  };
  const rooms = {
    table: () => undefined,
    gamesFor: () => [],
    open: async (bot: { id: string; name: string }, options: unknown) => {
      opened.push({ bot, options });
      if (script.explodes) throw new Error("boom in the matchmaker");
      return script.refusal ?? table;
    },
  };
  const app = express();
  app.use("/api/v1", routes().botApi({ store, limiter: new BotLimiter(), failures: new AuthFailures(), rooms, addressOf: () => "10.0.0.1" }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function call(method: string, url: string, opts: { token?: string | null; body?: unknown; raw?: string } = {}) {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? alice.token}`;
    const raw = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    if (raw !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${base}/api/v1${url}`, { method, headers, body: raw });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, headers: res.headers, text, json };
  }
  return { alice, opened, script, call, close: () => server.close() };
}

test("bot opens: POST /games with no body opens a table with two server bots and answers 201 with the waiting table", async () => {
  const h = await harness();
  try {
    const res = await h.call("POST", "/games");
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.id, "open1");
    assert.equal(res.json.status, "waiting");
    assert.equal(res.json.private, false);
    assert.equal(h.opened.length, 1);
    assert.equal(h.opened[0].bot.name, "ClaudeGoing", "the table is opened for the token's bot");
    assert.deepEqual(h.opened[0].options, { bots: 2 }, "no size and no scoring said: the table decides, as a quick join would");
    assert.equal(res.headers.get("cache-control"), "no-store");
  } finally {
    h.close();
  }
});

test("bot opens: the body may ask for a board size, a scoring and 0 to 2 server bots, and an empty object is no body", async () => {
  const h = await harness();
  try {
    assert.equal((await h.call("POST", "/games", { body: { size: 9, scoring: "japanese", bots: 1 } })).status, 201);
    assert.equal((await h.call("POST", "/games", { body: { bots: 0 } })).status, 201);
    assert.equal((await h.call("POST", "/games", { body: {} })).status, 201);
    assert.deepEqual(
      h.opened.map((o) => o.options),
      [{ size: 9, scoring: "japanese", bots: 1 }, { bots: 0 }, { bots: 2 }]
    );
  } finally {
    h.close();
  }
});

test("bot opens: a body that is not a size from the lobby, a scoring it knows and a bot count from 0 to 2 is 400 and opens nothing", async () => {
  const h = await harness();
  try {
    const bad: unknown[] = [{ size: 4 }, { size: "13" }, { size: 13.5 }, { size: 0 }, { scoring: "korean" }, { scoring: 3 }, { bots: 3 }, { bots: -1 }, { bots: "2" }, { bots: 1.5 }, { bots: null }, { colour: "black" }, { size: 13, private: true }, []];
    for (const body of bad) {
      const res = await h.call("POST", "/games", { body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error, "bad_request", JSON.stringify(body));
      assert.ok(res.json.message.length > 10, "it says what is wrong");
    }
    assert.equal(h.opened.length, 0, "nothing was opened");
  } finally {
    h.close();
  }
});

test("bot opens: what the table refuses keeps its code, too many games and too many open tables are 409, a full river 503", async () => {
  const h = await harness();
  try {
    for (const [code, status] of [["too_many_games", 409], ["too_many_open", 409], ["river_full", 503]] as const) {
      h.script.refusal = { code, message: `the room says ${code}` };
      const res = await h.call("POST", "/games");
      assert.equal(res.status, status, code);
      assert.equal(res.json.error, code);
      assert.equal(res.json.message, `the room says ${code}`);
    }
  } finally {
    h.close();
  }
});

test("bot opens: a table that fails while opening is a 500 in plain words, with none of the failure in the answer", async () => {
  const h = await harness();
  try {
    h.script.explodes = true;
    const res = await h.call("POST", "/games");
    assert.equal(res.status, 500);
    assert.equal(res.json.error, "server_error");
    assert.doesNotMatch(res.text, /boom|matchmaker/);
  } finally {
    h.close();
  }
});

test("bot opens: no token opens nothing, and /games now answers POST as well as GET and HEAD", async () => {
  const h = await harness();
  try {
    const none = await h.call("POST", "/games", { token: null });
    assert.equal(none.status, 401);
    assert.equal(h.opened.length, 0);
    const put = await h.call("PUT", "/games", { body: {} });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get("allow"), "GET, HEAD, POST");
    assert.equal(h.opened.length, 0);
  } finally {
    h.close();
  }
});

test('bot opens: size "?" asks for the lobby\'s ? table, whose board the server draws, and no other word is a size', async () => {
  const h = await harness();
  try {
    const res = await h.call("POST", "/games", { body: { size: "?", scoring: "chinese" } });
    assert.equal(res.status, 201, res.text);
    assert.deepEqual(h.opened[0].options, { size: 0, scoring: "chinese", bots: 2 }, "0 is the ? table's size in the lobby (rooms/sizes.ts RANDOM_SIZE)");
    for (const size of ["??", "x", "", " ?", ["?"], null]) {
      const bad = await h.call("POST", "/games", { body: { size } });
      assert.equal(bad.status, 400, JSON.stringify(size));
      assert.match(bad.json.message, /\?/, "it names the ? table among the sizes");
    }
    assert.equal(h.opened.length, 1, "only the first body opened a table");
  } finally {
    h.close();
  }
});

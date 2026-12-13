import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { BotStore } from "./bots";
import { AuthFailures, BotLimiter } from "./limiter";

// What the HTTP API answers (tasks/2026-12-01_bot-api): /api/v1, a bearer token, JSON in and out.
// These drive the router over a real socket with a table that is only a script; the real tables
// and a real server are tests/integration/botapi.test.mjs. Read at run time: the module arrives
// with the feature, and this file has to compile before it.
const routes = () => require("./routes") as { botApi: (deps: any) => express.Router };

// ---- a table that is only a script ---------------------------------------------------------------

class FakeTable {
  calls: [string, ...unknown[]][] = [];
  seated = new Set<string>();
  onTurn = new Set<string>();
  version = 1;
  seatRefusal: { code: string; message: string } | null = null;
  moveReply: any = { ok: true };
  explodes = false;
  constructor(readonly roomId: string) {}
  seatOutside(bot: { id: string; name: string }) {
    this.calls.push(["seat", bot.id, bot.name]);
    if (this.explodes) throw new Error(`boom in ${this.roomId}`);
    if (this.seatRefusal) return this.seatRefusal;
    this.seated.add(bot.id);
    return null;
  }
  outsideGame(botId: string, withLegal: boolean) {
    this.calls.push(["game", botId, withLegal]);
    if (this.explodes) throw new Error(`boom in ${this.roomId}`);
    if (!this.seated.has(botId)) return undefined;
    return {
      id: this.roomId,
      status: "playing",
      size: 9,
      scoring: "gocalypse",
      pace: "correspondence",
      private: true,
      board: [[0, 0], [0, 0]],
      yourTurn: this.onTurn.has(botId),
      you: { color: 2, name: "ClaudeGoing", stones: { base: "white", pattern: "gray" }, captured: 0, passed: false },
      turnCount: this.version,
      lastEvent: `event ${this.version}`,
      ...(withLegal ? { legal: { base: [[1, 1]], pattern: [] } } : {}),
    };
  }
  outsideMove(botId: string, body: unknown) {
    this.calls.push(["move", botId, body]);
    if (this.explodes) throw new Error(`boom in ${this.roomId}`);
    if (!this.seated.has(botId)) return { ok: false, code: "not_found", message: "You have no seat at that table." };
    return this.moveReply;
  }
}

async function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-botapi-"));
  const store = new BotStore(path.join(dir, "bots.json"));
  const alice = store.create("ClaudeGoing");
  const bob = store.create("Rival");
  let now = 1_000_000;
  const limiter = new BotLimiter({ now: () => now });
  const failures = new AuthFailures({ now: () => now });
  const tables = new Map<string, FakeTable>();
  const table = (id: string) => {
    const t = new FakeTable(id);
    tables.set(id, t);
    return t;
  };
  const rooms = {
    table: (id: string) => tables.get(id),
    gamesFor: (botId: string) => [...tables.values()].filter((t) => t.seated.has(botId)),
  };
  const app = express();
  app.use("/api/v1", routes().botApi({ store, limiter, failures, rooms, addressOf: (req: express.Request) => String(req.headers["x-test-address"] ?? "10.0.0.1") }));
  app.use((_req, res) => res.status(404).send("not the api"));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  async function call(method: string, url: string, opts: { token?: string | null; body?: unknown; raw?: string; type?: string | null; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? alice.token}`;
    const raw = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
    if (raw !== undefined && opts.type !== null) headers["content-type"] = opts.type ?? "application/json";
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
  return {
    dir,
    store,
    alice,
    bob,
    tables,
    table,
    call,
    advance: (ms: number) => (now += ms),
    close: () => server.close(),
  };
}

const failure = (res: { json: any }, error: string) => {
  assert.equal(res.json?.error, error, JSON.stringify(res.json));
  assert.equal(typeof res.json.message, "string");
  assert.ok(res.json.message.length > 0);
  assert.deepEqual(Object.keys(res.json).filter((k) => k !== "reason").sort(), ["error", "message"], "an error is {error, message}");
};

// ---- who may call --------------------------------------------------------------------------------

test("bot api: a call with no token, a malformed one, an unknown one or a disabled one is refused 401 alike, and reaches no table", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    h.store.setEnabled("Rival", false);
    const calls: [string, string, any][] = [
      ["GET", "/me", {}],
      ["GET", "/games", {}],
      ["GET", "/games/t1", {}],
      ["POST", "/games/t1/join", { body: {} }],
      ["POST", "/games/t1/moves", { body: { action: "pass" } }],
    ];
    const tokens: [string, string | null][] = [
      ["none", null],
      ["not a bearer", "x"],
      ["wrong shape", "gcb_short"],
      ["right shape, unknown", `gcb_${"A".repeat(43)}`],
      ["disabled", h.bob.token],
    ];
    const seen = new Set<string>();
    let address = 0; // a different one each time: twenty failures from one address are slowed (below)
    for (const [method, url, opts] of calls) {
      for (const [what, token] of tokens) {
        const headers: Record<string, string> = { "x-test-address": `10.2.0.${++address}`, ...(what === "not a bearer" ? { authorization: "Basic abc" } : {}) };
        const res = await h.call(method, url, { ...opts, token: what === "not a bearer" ? null : token, headers });
        assert.equal(res.status, 401, `${method} ${url} with ${what}`);
        failure(res, "unauthorized");
        assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer/);
        seen.add(res.text);
      }
    }
    assert.equal(seen.size, 1, "one and the same answer, so nothing tells a disabled token from a wrong one");
    assert.deepEqual(t.calls, [], "no table was asked anything");
  } finally {
    h.close();
  }
});

test("bot api: a token disabled while the server runs is refused on the very next call, and accepted again once enabled", async () => {
  const h = await harness();
  try {
    assert.equal((await h.call("GET", "/me")).status, 200);
    h.store.setEnabled("ClaudeGoing", false);
    assert.equal((await h.call("GET", "/me")).status, 401);
    h.store.setEnabled("ClaudeGoing", true);
    assert.equal((await h.call("GET", "/me")).status, 200);
    const rotated = h.store.rotate("ClaudeGoing");
    assert.equal((await h.call("GET", "/me")).status, 401, "a rotated token's predecessor stops");
    assert.equal((await h.call("GET", "/me", { token: rotated.token })).status, 200);
  } finally {
    h.close();
  }
});

test("bot api: GET /me names the bot, its call allowance and how many games it sits at, and says nothing of any token, hash or id", async () => {
  const h = await harness();
  try {
    h.table("t1").seated.add(h.alice.bot.id);
    h.table("t2").seated.add(h.bob.bot.id);
    const res = await h.call("GET", "/me");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { name: "ClaudeGoing", callsPerMinute: 60, games: 1 });
    for (const secret of [h.alice.token, h.alice.bot.tokenHash, h.alice.bot.id, h.bob.bot.id, "Rival"]) assert.ok(!res.text.includes(secret), `no ${secret.slice(0, 6)} in it`);
  } finally {
    h.close();
  }
});

// ---- the games -----------------------------------------------------------------------------------

test("bot api: GET /games lists only this bot's own games, and awaitingMe=true only those where it is on turn", async () => {
  const h = await harness();
  try {
    const mine = h.table("mine");
    mine.seated.add(h.alice.bot.id);
    mine.onTurn.add(h.alice.bot.id);
    const waiting = h.table("waiting");
    waiting.seated.add(h.alice.bot.id);
    const theirs = h.table("theirs");
    theirs.seated.add(h.bob.bot.id);
    theirs.onTurn.add(h.bob.bot.id);

    const all = await h.call("GET", "/games");
    assert.equal(all.status, 200);
    assert.ok(Array.isArray(all.json), "a list");
    assert.deepEqual(all.json.map((g: any) => g.id).sort(), ["mine", "waiting"]);
    const first = all.json.find((g: any) => g.id === "mine");
    assert.deepEqual(first, {
      id: "mine",
      status: "playing",
      size: 9,
      scoring: "gocalypse",
      pace: "correspondence",
      yourTurn: true,
      turnCount: 1,
      you: { color: 2, name: "ClaudeGoing", stones: { base: "white", pattern: "gray" }, captured: 0, passed: false },
      lastEvent: "event 1",
    });
    assert.ok(!all.text.includes("board"), "a list does not carry the boards");

    const due = await h.call("GET", "/games?awaitingMe=true");
    assert.deepEqual(due.json.map((g: any) => g.id), ["mine"]);
    const notDue = await h.call("GET", "/games?awaitingMe=false");
    assert.equal(notDue.json.length, 2);
    for (const bad of ["yes", "1", "TRUE", ""]) {
      const res = await h.call("GET", `/games?awaitingMe=${bad}`);
      assert.equal(res.status, 400, `awaitingMe=${bad}`);
      failure(res, "bad_request");
    }
    assert.ok(!all.text.includes("theirs"), "nothing of anyone else's tables");
  } finally {
    h.close();
  }
});

test("bot api: GET /games/:id answers with the seat's view and an ETag; the same ETag sent back is a 304 with no body, a changed game a fresh 200", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    const first = await h.call("GET", "/games/t1");
    assert.equal(first.status, 200);
    assert.equal(first.json.id, "t1");
    assert.deepEqual(first.json.legal, { base: [[1, 1]], pattern: [] }, "with the legal stones by default");
    const etag = first.headers.get("etag");
    assert.match(etag ?? "", /^"[0-9a-f]{16,}"$/);
    assert.match(first.headers.get("cache-control") ?? "", /no-cache|no-store/);

    const same = await h.call("GET", "/games/t1", { headers: { "if-none-match": etag! } });
    assert.equal(same.status, 304);
    assert.equal(same.text, "", "no body");
    assert.equal(same.headers.get("etag"), etag);
    const listed = await h.call("GET", "/games/t1", { headers: { "if-none-match": `"nope", W/${etag}, "other"` } });
    assert.equal(listed.status, 304, "one of several, weak or strong");
    const stale = await h.call("GET", "/games/t1", { headers: { "if-none-match": '"0000000000000000"' } });
    assert.equal(stale.status, 200);

    t.version = 2;
    const next = await h.call("GET", "/games/t1", { headers: { "if-none-match": etag! } });
    assert.equal(next.status, 200, "the game moved on");
    assert.notEqual(next.headers.get("etag"), etag);

    const lean = await h.call("GET", "/games/t1?legal=false");
    assert.equal(lean.status, 200);
    assert.equal("legal" in lean.json, false);
    assert.deepEqual(t.calls.filter((c) => c[0] === "game").slice(-1)[0], ["game", h.alice.bot.id, false]);
    assert.notEqual(lean.headers.get("etag"), next.headers.get("etag"), "another body, another tag");
    assert.equal((await h.call("GET", "/games/t1?legal=maybe")).status, 400);
  } finally {
    h.close();
  }
});

test("bot api: a table the bot has no seat at, no table at all, or a malformed table id is 404 not_found alike, for a look and for a move", async () => {
  const h = await harness();
  try {
    h.table("theirs").seated.add(h.bob.bot.id);
    h.table("empty");
    const answers = new Set<string>();
    for (const id of ["theirs", "empty", "nothere", "x".repeat(80), "a%20b", "..%2F..%2Fme"]) {
      for (const [method, tail, body] of [["GET", "", undefined], ["POST", "/moves", { action: "pass" }]] as [string, string, unknown][]) {
        const res = await h.call(method, `/games/${id}${tail}`, { body });
        assert.equal(res.status, 404, `${method} ${id}${tail}`);
        failure(res, "not_found");
        answers.add(res.text);
      }
    }
    assert.equal(answers.size, 1, "the same words whether the table is somebody else's or nobody's");
  } finally {
    h.close();
  }
});

test("bot api: join seats the token's own bot and answers 201 with its view; the room's refusals keep their code and become the right status", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    const ok = await h.call("POST", "/games/t1/join");
    assert.equal(ok.status, 201);
    assert.equal(ok.json.id, "t1");
    assert.deepEqual(t.calls[0], ["seat", h.alice.bot.id, "ClaudeGoing"], "the bot and name are the token's, from bots.json");
    assert.equal((await h.call("POST", "/games/t1/join", { body: {} })).status, 201, "an empty JSON object is as good as no body");
    // (the fake takes it twice; the room itself says already_seated, below)

    const cases: [string, number][] = [
      ["not_found", 404],
      ["already_seated", 409],
      ["table_closed", 409],
      ["too_many_games", 409],
    ];
    for (const [code, status] of cases) {
      t.seatRefusal = { code, message: `because ${code}` };
      const res = await h.call("POST", "/games/t1/join");
      assert.equal(res.status, status, code);
      failure(res, code);
      assert.equal(res.json.message, `because ${code}`);
    }
    t.seatRefusal = null;
    for (const body of [{ name: "Evil" }, { id: "x" }, []]) {
      const res = await h.call("POST", "/games/t1/join", { body });
      assert.equal(res.status, 400, JSON.stringify(body));
      failure(res, "bad_request");
    }
    const text = await h.call("POST", "/games/t1/join", { body: "text" });
    assert.equal(text.status, 400);
    failure(text, "bad_json");
    assert.ok(!t.calls.some((c) => c[0] === "seat" && c[2] === "Evil"), "nothing in a request names a bot");
  } finally {
    h.close();
  }
});

test("bot api: a move is handed to the room as the body says and answers with the new view; the room's refusals keep their code, reason and the right status", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    const body = { action: "play", x: 3, y: 4, axis: "pattern" };
    const ok = await h.call("POST", "/games/t1/moves", { body });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.game.id, "t1", "the game as it stands now, so the next call can be the move after");
    assert.deepEqual(t.calls.find((c) => c[0] === "move"), ["move", h.alice.bot.id, body]);

    const refusals: [any, number][] = [
      [{ ok: false, code: "illegal_move", reason: "occupied", message: "That point already holds a stone." }, 422],
      [{ ok: false, code: "not_your_turn", message: "It is not your turn." }, 409],
      [{ ok: false, code: "game_over", message: "That game is over." }, 409],
      [{ ok: false, code: "not_started", message: "Still waiting." }, 409],
      [{ ok: false, code: "bad_request", message: "x and y must be whole numbers." }, 400],
      [{ ok: false, code: "not_found", message: "You have no seat at that table." }, 404],
    ];
    for (const [reply, status] of refusals) {
      t.moveReply = reply;
      const res = await h.call("POST", "/games/t1/moves", { body });
      assert.equal(res.status, status, reply.code);
      assert.equal(res.json.error, reply.code);
      assert.equal(res.json.message, reply.message);
      assert.equal(res.json.reason, reply.reason);
      assert.equal("game" in res.json, false);
    }

  } finally {
    h.close();
  }
});

test("bot api: a resign that leaves the bot with no seat answers ok with no game, not a 404", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    t.moveReply = { ok: true };
    const original = t.outsideMove.bind(t);
    t.outsideMove = (botId: string, body: unknown) => {
      const res = original(botId, body);
      if ((body as any)?.action === "resign") t.seated.delete(botId);
      return res;
    };
    const res = await h.call("POST", "/games/t1/moves", { body: { action: "resign" } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true, game: null });
  } finally {
    h.close();
  }
});

// ---- what a request may be -----------------------------------------------------------------------

test("bot api: a body over 2 KB is 413, malformed JSON 400, a wrong content type 415, a body that is not an object 400", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    const big = await h.call("POST", "/games/t1/moves", { raw: JSON.stringify({ action: "pass", pad: "x".repeat(3000) }) });
    assert.equal(big.status, 413);
    failure(big, "too_large");
    const broken = await h.call("POST", "/games/t1/moves", { raw: '{"action": "pa' });
    assert.equal(broken.status, 400);
    failure(broken, "bad_json");
    const wrongType = await h.call("POST", "/games/t1/moves", { raw: '{"action":"pass"}', type: "text/plain" });
    assert.equal(wrongType.status, 415);
    failure(wrongType, "unsupported_media_type");
    for (const raw of ["42", '"pass"', "null"]) {
      const res = await h.call("POST", "/games/t1/moves", { raw });
      assert.equal(res.status, 400, raw);
      failure(res, "bad_json");
    }
    const array = await h.call("POST", "/games/t1/moves", { raw: "[]" });
    assert.equal(array.status, 400);
    failure(array, "bad_request");
    assert.deepEqual(t.calls.filter((c) => c[0] === "move"), [], "none of these reached the table as a move");
  } finally {
    h.close();
  }
});

test("bot api: an unknown path or a wrong method is a JSON error after the token check, never a page", async () => {
  const h = await harness();
  try {
    const nowhere = await h.call("GET", "/nowhere");
    assert.equal(nowhere.status, 404);
    failure(nowhere, "not_found");
    const wrong = await h.call("DELETE", "/games/t1");
    assert.equal(wrong.status, 405);
    failure(wrong, "method_not_allowed");
    assert.match(wrong.headers.get("allow") ?? "", /GET/);
    const post = await h.call("POST", "/me", { body: {} });
    assert.equal(post.status, 405);
    assert.equal((await h.call("GET", "/nowhere", { token: null })).status, 401, "who is asking comes first");
    for (const res of [nowhere, wrong, post]) assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  } finally {
    h.close();
  }
});

// ---- limits --------------------------------------------------------------------------------------

test("bot api: the 61st call inside a minute is 429 with Retry-After, counted per token, and every answer says how many calls are left", async () => {
  const h = await harness();
  try {
    const first = await h.call("GET", "/me");
    assert.equal(first.headers.get("x-ratelimit-limit"), "60");
    assert.equal(first.headers.get("x-ratelimit-remaining"), "59");
    for (let i = 0; i < 59; i++) assert.equal((await h.call("GET", "/me")).status, 200, `call ${i + 2}`);
    const over = await h.call("GET", "/me");
    assert.equal(over.status, 429);
    failure(over, "rate_limited");
    assert.equal(over.headers.get("retry-after"), "1");
    assert.equal(over.headers.get("x-ratelimit-remaining"), "0");
    assert.equal((await h.call("GET", "/me", { token: h.bob.token })).status, 200, "another token has its own minute");
    h.advance(1000);
    assert.equal((await h.call("GET", "/me")).status, 200, "a second later one more call");
    assert.equal((await h.call("GET", "/me")).status, 429);
  } finally {
    h.close();
  }
});

test("bot api: every call counts against the token, a 304 and a refused move included", async () => {
  const h = await harness();
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    t.moveReply = { ok: false, code: "illegal_move", reason: "occupied", message: "taken" };
    const etag = (await h.call("GET", "/games/t1")).headers.get("etag")!;
    assert.equal((await h.call("GET", "/games/t1", { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await h.call("POST", "/games/t1/moves", { body: { action: "play", x: 1, y: 1 } })).status, 422);
    const left = await h.call("GET", "/me");
    assert.equal(left.headers.get("x-ratelimit-remaining"), "56", "four calls were made before this one");
  } finally {
    h.close();
  }
});

test("bot api: bad tokens from one address are slowed to twenty a minute, while a good token from that address still gets in", async () => {
  const h = await harness();
  try {
    const guess = () => h.call("GET", "/me", { token: `gcb_${"B".repeat(43)}`, headers: { "x-test-address": "203.0.113.9" } });
    for (let i = 0; i < 20; i++) assert.equal((await guess()).status, 401, `guess ${i + 1}`);
    const slowed = await guess();
    assert.equal(slowed.status, 429);
    failure(slowed, "rate_limited");
    assert.ok(Number(slowed.headers.get("retry-after")) >= 1);
    const good = await h.call("GET", "/me", { headers: { "x-test-address": "203.0.113.9" } });
    assert.equal(good.status, 200, "only failures are counted against an address");
    assert.equal((await h.call("GET", "/me", { token: `gcb_${"C".repeat(43)}`, headers: { "x-test-address": "198.51.100.4" } })).status, 401, "another address has its own twenty");
  } finally {
    h.close();
  }
});

// ---- what leaves the server ----------------------------------------------------------------------

test("bot api: no answer lets a browser from another site read it: there are no CORS headers, and a preflight is not granted", async () => {
  const h = await harness();
  try {
    const origin = { origin: "https://evil.example" };
    const answers = [
      await h.call("GET", "/me", { headers: origin }),
      await h.call("GET", "/me", { token: null, headers: origin }),
      await h.call("GET", "/nowhere", { headers: origin }),
      await h.call("OPTIONS", "/games/t1/moves", { headers: { ...origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization" } }),
      await h.call("OPTIONS", "/games/t1/moves", { token: null, headers: { ...origin, "access-control-request-method": "POST" } }),
    ];
    for (const res of answers) {
      for (const [name] of res.headers) assert.ok(!name.startsWith("access-control-"), `${res.status}: ${name}`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    }
    assert.ok(answers[3].status >= 400, "a preflight with a token is not a yes");
  } finally {
    h.close();
  }
});

test("bot api: a table that throws is a 500 with plain words, the detail stays in the log, and no token is ever logged or sent back", async () => {
  const h = await harness();
  const logged: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ["log", "error", "warn"] as const) console[k] = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  try {
    const t = h.table("t1");
    t.seated.add(h.alice.bot.id);
    t.explodes = true;
    const results = [
      await h.call("GET", "/games/t1"),
      await h.call("POST", "/games/t1/join"),
      await h.call("POST", "/games/t1/moves", { body: { action: "pass" } }),
      await h.call("GET", "/me", { token: `gcb_${"D".repeat(43)}` }),
      await h.call("POST", "/games/t1/moves", { raw: "{" }),
    ];
    for (const res of results.slice(0, 3)) {
      assert.equal(res.status, 500);
      failure(res, "server_error");
      assert.ok(!res.text.includes("boom") && !/\.(ts|js):\d+/.test(res.text), "no message or stack of the failure goes out");
    }
    assert.ok(logged.some((l) => l.includes("boom in t1")), `the detail is logged: ${logged.join(" | ")}`);
    const everything = logged.join("\n") + results.map((r) => r.text).join("\n");
    for (const token of [h.alice.token, h.bob.token, `gcb_${"D".repeat(43)}`]) assert.ok(!everything.includes(token), "no token in the log or in an answer");
    assert.ok(!everything.includes(h.alice.bot.tokenHash));
  } finally {
    Object.assign(console, originals);
    h.close();
  }
});

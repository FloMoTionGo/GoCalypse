import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { BotStore } from "./bots";
import { AuthFailures, BotLimiter } from "./limiter";

// An outside bot at a table a player opened (tasks/2026-12-14_bot-joins-tables): the join route's answer
// when the creator has sent the bot away (403 kicked, with the room's own words), and what the list and
// the view say of a game: whether it is public and whether the bot opened it. The route over a real
// socket with a directory that is only a script; the room's side is rooms/outsideJoin.test.ts and a real
// server is tests/integration/botjoins.test.mjs. Read at run time, as routesOpen.test.ts does.
const routes = () => require("./routes") as { botApi: (deps: any) => express.Router };

async function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-botjoin-"));
  const store = new BotStore(path.join(dir, "bots.json"));
  const alice = store.create("ClaudeGoing");
  const script = { refusal: null as { code: string; message: string } | null };
  const view = (id: string, opened: boolean) => ({
    id,
    status: "waiting",
    size: 13,
    scoring: "gocalypse",
    pace: "correspondence",
    private: false,
    opened,
    yourTurn: false,
    turnCount: 0,
    you: { color: 2, name: "ClaudeGoing" },
    lastEvent: "ClaudeGoing joined as player 2",
    players: [],
  });
  const table = (id: string, opened: boolean) => ({
    roomId: id,
    seatOutside: () => script.refusal,
    outsideGame: () => view(id, opened),
    outsideMove: () => ({ ok: true }),
  });
  const tables = new Map([["joined1", table("joined1", false)], ["opened1", table("opened1", true)]]);
  const rooms = { table: (id: string) => tables.get(id), gamesFor: () => [...tables.values()], open: async () => ({ code: "river_full", message: "no" }) };
  const app = express();
  app.use("/api/v1", routes().botApi({ store, limiter: new BotLimiter(), failures: new AuthFailures(), rooms, addressOf: () => "10.0.0.1" }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function call(method: string, url: string) {
    const res = await fetch(`${base}/api/v1${url}`, { method, headers: { authorization: `Bearer ${alice.token}` } });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, text, json };
  }
  return { script, call, close: () => server.close() };
}

test("bot joins: a bot the creator sent away is answered 403 kicked, in the room's words, when it tries to sit down again", async () => {
  const h = await harness();
  try {
    h.script.refusal = { code: "kicked", message: "The table's creator sent you away." };
    const res = await h.call("POST", "/games/joined1/join");
    assert.equal(res.status, 403, res.text);
    assert.equal(res.json.error, "kicked");
    assert.equal(res.json.message, "The table's creator sent you away.");
  } finally {
    h.close();
  }
});

test("bot joins: the list of games says for each whether it is public and whether the bot opened it, so a bot can count the tables it joined", async () => {
  const h = await harness();
  try {
    const res = await h.call("GET", "/games");
    assert.equal(res.status, 200);
    const byId = Object.fromEntries(res.json.map((g: any) => [g.id, g]));
    assert.equal(byId.joined1.opened, false);
    assert.equal(byId.opened1.opened, true);
    assert.equal(byId.joined1.private, false);
  } finally {
    h.close();
  }
});

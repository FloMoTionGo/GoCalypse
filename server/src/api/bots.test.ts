import { mock, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

// The tokens of outside bots (tasks/2026-12-01_bot-api): handed out by hand, kept as hashes in
// DATA_DIR/bots.json. Read at run time: the module arrives with the feature, and this file has
// to compile before it.
const api = () => require("./bots") as any;

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-bots-"));
  const file = path.join(dir, "bots.json");
  return { dir, file, store: new (api().BotStore)(file) as any, again: () => new (api().BotStore)(file) as any };
}

test("bot tokens: a minted token is shown once and only its SHA-256 hash is stored", () => {
  const { file, store } = fresh();
  const { bot, token } = store.create("ClaudeGoing");
  assert.match(token, /^gcb_[A-Za-z0-9_-]{43}$/, "gcb_ and 32 random bytes");
  assert.equal(bot.name, "ClaudeGoing");
  assert.equal(bot.enabled, true);
  assert.match(bot.id, /^[0-9a-f]{32}$/);
  assert.ok(Number.isFinite(Date.parse(bot.createdAt)), "created at, as a date");
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!text.includes(token), "the token itself is nowhere in the file");
  const saved = JSON.parse(text).bots;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tokenHash, sha256(token));
  assert.deepEqual(Object.keys(saved[0]).sort(), ["createdAt", "enabled", "id", "name", "tokenHash"]);
  assert.notEqual(store.create("Another").token, token, "every token is its own");
});

test("bot tokens: the list never holds a token or its hash", () => {
  const { store } = fresh();
  const { token } = store.create("ClaudeGoing");
  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "ClaudeGoing");
  const json = JSON.stringify(listed);
  assert.ok(!json.includes(token) && !json.includes(sha256(token)) && !/tokenHash/.test(json));
});

test("bot tokens: a token opens its own bot, and a wrong, empty, truncated or oversized token opens nothing", () => {
  const { store } = fresh();
  const { bot, token } = store.create("ClaudeGoing");
  const other = store.create("Other");
  assert.equal(store.verify(token)?.id, bot.id);
  assert.equal(store.verify(other.token)?.name, "Other");
  for (const bad of [undefined, null, 42, {}, [], "", "gcb_", token.slice(0, -1), token + "x", token.toUpperCase(), "x".repeat(10_000), `gcb_${"A".repeat(43)}`, token.replace("gcb_", "")]) {
    assert.equal(store.verify(bad), undefined, `refused: ${String(bad).slice(0, 20)}`);
  }
});

test("bot tokens: tokens are compared hash to hash in constant time, against every bot, with no early exit", () => {
  const { store } = fresh();
  const first = store.create("One");
  store.create("Two");
  store.create("Three");
  const compare = mock.method(crypto, "timingSafeEqual");
  try {
    assert.equal(store.verify(first.token)?.name, "One");
    assert.equal(compare.mock.callCount(), 3, "the first bot's token still meets all three hashes");
    store.verify("gcb_" + "B".repeat(43));
    assert.equal(compare.mock.callCount(), 6, "a token that matches none meets them all too");
  } finally {
    compare.mock.restore();
  }
});

test("bot tokens: disabling a bot stops its token on the very next check, and enabling brings it back", () => {
  const { store, again } = fresh();
  const { token } = store.create("ClaudeGoing");
  assert.ok(store.verify(token));
  again().setEnabled("ClaudeGoing", false); // as the tool does it, from another process
  assert.equal(store.verify(token), undefined, "refused at once, with no restart and no cache");
  assert.equal(store.list()[0].enabled, false);
  again().setEnabled("ClaudeGoing", true);
  assert.ok(store.verify(token), "and back again");
});

test("bot tokens: rotating a bot's token retires the old one and keeps the bot's id", () => {
  const { store } = fresh();
  const made = store.create("ClaudeGoing");
  const rotated = store.rotate("ClaudeGoing");
  assert.notEqual(rotated.token, made.token);
  assert.equal(rotated.bot.id, made.bot.id, "the seats it holds stay its own");
  assert.equal(store.verify(made.token), undefined);
  assert.equal(store.verify(rotated.token)?.id, made.bot.id);
  assert.equal(store.list().length, 1);
});

test("bot tokens: names are plain and unique whatever their case, and never carry a bot or you tag", () => {
  const { store } = fresh();
  for (const bad of ["", " ", "A B", "Bad (bot)", "x (you)", "x".repeat(21), "../etc", "a/b", "Clаude", "emoji\u{1F600}", "‮evil", "tab\there", 7, undefined, null]) {
    assert.throws(() => store.create(bad), (err: any) => err.code === "bad_name", `refused: ${JSON.stringify(bad)}`);
  }
  store.create("ClaudeGoing");
  assert.throws(() => store.create("claudegoing"), (err: any) => err.code === "name_taken");
  assert.equal(store.create("Go_Bot-2.0").bot.name, "Go_Bot-2.0");
  assert.throws(() => store.setEnabled("nobody", false), (err: any) => err.code === "no_such_bot");
  assert.throws(() => store.rotate("nobody"), (err: any) => err.code === "no_such_bot");
});

test("bot tokens: a damaged bots.json lets no token in and is never written over", () => {
  const { file, store } = fresh();
  const { token } = store.create("ClaudeGoing");
  fs.writeFileSync(file, "{ not json");
  const log = mock.method(console, "error", () => {});
  try {
    assert.equal(store.verify(token), undefined, "nobody gets in on a file nobody can read");
    assert.throws(() => store.create("Second"), (err: any) => err.code === "corrupt");
    assert.throws(() => store.setEnabled("ClaudeGoing", true), (err: any) => err.code === "corrupt");
  } finally {
    log.mock.restore();
  }
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json", "left as it was, for a person to look at");
});

test("bot tokens: no bots.json yet is simply no bots", () => {
  const { store } = fresh();
  assert.deepEqual(store.list(), []);
  assert.equal(store.verify("gcb_" + "C".repeat(43)), undefined);
});

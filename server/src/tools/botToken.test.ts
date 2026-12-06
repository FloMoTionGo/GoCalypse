import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

// The tool Florian mints tokens with (tasks/2026-12-01_bot-api): run in a process of its own on a
// data folder, as `DATA_DIR=/data node build/tools/botToken.js create ClaudeGoing` is on the machine.
const tool = path.join(__dirname, "botToken.js");

function folder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-bottool-"));
}
function run(dir: string, ...args: string[]) {
  return spawnSync(process.execPath, [tool, ...args], { env: { ...process.env, DATA_DIR: dir }, encoding: "utf8" });
}
const TOKEN = /gcb_[A-Za-z0-9_-]{43}/g;

test("bot-token tool: create prints the token once, a later list never shows it, and bots.json keeps only its hash", () => {
  const dir = folder();
  const made = run(dir, "create", "ClaudeGoing");
  assert.equal(made.status, 0, made.stderr);
  const tokens = made.stdout.match(TOKEN) ?? [];
  assert.equal(tokens.length, 1, "the token appears once in what it prints");
  assert.match(made.stdout, /ClaudeGoing/);
  assert.equal((made.stderr.match(TOKEN) ?? []).length, 0, "and never on the error stream");

  const listed = run(dir, "list");
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /ClaudeGoing\s+enabled/);
  const hash = crypto.createHash("sha256").update(tokens[0]).digest("hex");
  assert.ok(!listed.stdout.includes(tokens[0]) && !listed.stdout.includes(hash), "the list shows neither the token nor its hash");

  const file = fs.readFileSync(path.join(dir, "bots.json"), "utf8");
  assert.ok(!file.includes(tokens[0]));
  assert.ok(file.includes(hash));
});

test("bot-token tool: disable, enable and rotate change what a server reading the file accepts, and misuse is refused", () => {
  const dir = folder();
  const { BotStore } = require("../api/bots") as any;
  const store = new BotStore(path.join(dir, "bots.json"));
  const token = (run(dir, "create", "ClaudeGoing").stdout.match(TOKEN) ?? [])[0];
  assert.ok(token, "minted");
  assert.ok(store.verify(token));

  assert.equal(run(dir, "disable", "ClaudeGoing").status, 0);
  assert.equal(store.verify(token), undefined, "disabled: refused");
  assert.match(run(dir, "list").stdout, /ClaudeGoing\s+disabled/);
  assert.equal(run(dir, "enable", "ClaudeGoing").status, 0);
  assert.ok(store.verify(token), "enabled again");

  const rotated = run(dir, "rotate", "ClaudeGoing");
  assert.equal(rotated.status, 0, rotated.stderr);
  const next = (rotated.stdout.match(TOKEN) ?? [])[0];
  assert.ok(next && next !== token);
  assert.equal(store.verify(token), undefined, "the old token is retired");
  assert.ok(store.verify(next));

  for (const bad of [["create", "ClaudeGoing"], ["create", "bad name"], ["disable", "Nobody"], ["rotate", "Nobody"]]) {
    const refused = run(dir, ...bad);
    assert.equal(refused.status, 1, `${bad.join(" ")}: ${refused.stdout}${refused.stderr}`);
    assert.ok(refused.stderr.length > 0, "says why on the error stream");
    assert.equal((refused.stdout.match(TOKEN) ?? []).length, 0);
  }
  for (const odd of [[], ["frobnicate"], ["create"], ["list", "extra"]]) {
    const refused = run(dir, ...odd);
    assert.equal(refused.status, 2, `${odd.join(" ") || "no arguments"}: usage`);
    assert.match(refused.stderr, /usage/i);
  }
});

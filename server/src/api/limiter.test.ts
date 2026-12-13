import { test } from "node:test";
import assert from "node:assert/strict";

// What one outside bot, and one address that sends bad tokens, may ask of the API per minute
// (tasks/2026-12-01_bot-api). Read at run time: the module arrives with the feature.
const api = () => require("./limiter") as any;

test("bot api limits: a token gets 60 calls a minute, then a refusal that says how long to wait, and the bucket refills a call a second", () => {
  let t = 1_000_000;
  const limiter = new (api().BotLimiter)({ now: () => t });
  assert.equal(limiter.take("a").remaining, 59, "the first call leaves 59");
  for (let i = 1; i < 60; i++) assert.equal(limiter.take("a").ok, true, `call ${i + 1}`);
  const refused = limiter.take("a");
  assert.equal(refused.ok, false, "the 61st call inside a minute");
  assert.equal(refused.retryAfter, 1, "a call is back within a second");
  t += 999;
  assert.equal(limiter.take("a").ok, false, "not yet");
  t += 2;
  assert.equal(limiter.take("a").ok, true, "a second on, one call is back");
  assert.equal(limiter.take("a").ok, false);
  t += 60_000;
  for (let i = 0; i < 60; i++) assert.equal(limiter.take("a").ok, true, `a minute on, call ${i + 1}`);
  assert.equal(limiter.take("a").ok, false);
});

test("bot api limits: one bot's calls never use up another bot's", () => {
  const limiter = new (api().BotLimiter)({ now: () => 5 });
  for (let i = 0; i < 60; i++) limiter.take("busy");
  assert.equal(limiter.take("busy").ok, false);
  assert.equal(limiter.take("quiet").ok, true);
  assert.equal(limiter.take("quiet").remaining, 58);
});

test("bot api limits: bad tokens are counted per address, twenty a minute, and one address never costs another", () => {
  let t = 0;
  const failures = new (api().AuthFailures)({ now: () => t });
  for (let i = 0; i < 20; i++) assert.equal(failures.allow("1.2.3.4"), true, `failure ${i + 1}`);
  assert.equal(failures.allow("1.2.3.4"), false, "the 21st within a minute is throttled");
  assert.equal(failures.allow("5.6.7.8"), true, "another address is its own");
  t += 3_000;
  assert.equal(failures.allow("1.2.3.4"), true, "and calls come back with time");
});

test("bot api limits: the table of addresses never grows past its bound", () => {
  const failures = new (api().AuthFailures)({ maxEntries: 5, now: () => 0 });
  for (let i = 0; i < 50; i++) failures.allow(`10.0.0.${i}`);
  assert.ok(failures.size() <= 5, `held ${failures.size()}`);
  assert.equal(failures.allow("10.0.0.99"), true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
// Read at run time: this module arrives with the feature, and the file has to compile before it.
const mailer = () => require("./mailer") as any;
const dirOf = () => fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-mailer-"));

// The transports and the environment that picks one (tasks/2026-12-06_correspondence_email): nothing
// is sent unless GOCALYPSE_MAIL says so, and no test here goes near the network.

test("mail: the mail is off unless GOCALYPSE_MAIL says outbox or resend, and a resend without its key, sender or link stays off and says why", () => {
  const { mailConfig } = mailer();
  const dir = dirOf();
  assert.equal(mailConfig({}, dir).mode, "off");
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "off" }, dir).mode, "off");
  const odd = mailConfig({ GOCALYPSE_MAIL: "smtp" }, dir);
  assert.equal(odd.mode, "off");
  assert.ok(odd.problems.some((p: string) => /GOCALYPSE_MAIL/.test(p) && /smtp/.test(p)), `${odd.problems}`);
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "outbox" }, dir).mode, "outbox");

  const full = { GOCALYPSE_MAIL: "resend", GOCALYPSE_MAIL_KEY: "re_secret", GOCALYPSE_MAIL_FROM: "GoCalypse <noreply@play.example.test>", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/" };
  const on = mailConfig(full, dir);
  assert.equal(on.mode, "resend");
  assert.equal(on.key, "re_secret");
  assert.equal(on.from, "GoCalypse <noreply@play.example.test>");
  assert.deepEqual(on.problems, []);
  for (const [missing, name] of [["GOCALYPSE_MAIL_KEY", "key"], ["GOCALYPSE_MAIL_FROM", "sender"], ["GOCALYPSE_PUBLIC_URL", "link"]]) {
    const env: Record<string, string> = { ...full };
    delete env[missing];
    const config = mailConfig(env, dir);
    assert.equal(config.mode, "off", `a resend without its ${name} is off`);
    assert.ok(config.problems.some((p: string) => p.includes(missing)), `${missing} is named: ${config.problems}`);
  }
  const bad = mailConfig({ ...full, GOCALYPSE_PUBLIC_URL: "not a url" }, dir);
  assert.equal(bad.mode, "off", "a link that is no URL is no link");
});

test("mail: the links point at the client's page and at the server's own address, which comes from the environment and never from a request", () => {
  const { mailConfig } = mailer();
  const dir = dirOf();
  const config = mailConfig({ GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/", GOCALYPSE_SERVER_URL: "https://srv.example.test/" }, dir);
  assert.equal(config.publicUrl, "https://example.test/GoCalypse/");
  assert.equal(config.serverUrl, "https://srv.example.test", "no trailing slash");
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "outbox", FLY_APP_NAME: "gocalypse" }, dir).serverUrl, "https://gocalypse.fly.dev", "Fly names the app");
  assert.match(mailConfig({ GOCALYPSE_MAIL: "outbox", PORT: "4000" }, dir).serverUrl, /^http:\/\/(127\.0\.0\.1|localhost):4000$/, "locally, the server itself");
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "outbox" }, dir).dailyCap, 100, "a day's mails stay inside a free provider plan unless told otherwise");
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "outbox", GOCALYPSE_MAIL_DAILY_CAP: "250" }, dir).dailyCap, 250);
  assert.equal(mailConfig({ GOCALYPSE_MAIL: "outbox", GOCALYPSE_MAIL_DAILY_CAP: "lots" }, dir).dailyCap, 100);
});

test("mail: the outbox transport appends one JSON line a mail to a file under the data folder, and nothing else", async () => {
  const { outboxMailer } = mailer();
  const dir = dirOf();
  const file = path.join(dir, "outbox.jsonl");
  const box = outboxMailer(file, "GoCalypse <noreply@localhost>");
  assert.equal(fs.existsSync(file), false, "no file until there is a mail");
  await box.send({ to: "a@b.co", subject: "One", text: "first\nbody", headers: { "List-Unsubscribe": "<https://x.test/stop>" } });
  await box.send({ to: "c@d.org", subject: "Two", text: "second", headers: {} });
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].to, lines[0].subject, lines[0].text, lines[0].from], ["a@b.co", "One", "first\nbody", "GoCalypse <noreply@localhost>"]);
  assert.deepEqual(lines[0].headers, { "List-Unsubscribe": "<https://x.test/stop>" });
  assert.ok(Number.isFinite(lines[0].at), "stamped with the time it was written");
  assert.equal(lines[1].to, "c@d.org");
});

test("mail: the resend transport posts JSON to Resend's emails endpoint with a bearer key, through the fetch it is given", async () => {
  const { resendMailer } = mailer();
  const calls: any[] = [];
  const fetchStub = async (url: string, init: any) => {
    calls.push({ url, init });
    return { ok: true, status: 200, text: async () => '{"id":"49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}' };
  };
  const resend = resendMailer({ key: "re_testkey", from: "GoCalypse <noreply@play.example.test>", fetch: fetchStub });
  await resend.send({ to: "a@b.co", subject: "Your turn", text: "Sit down.", headers: { "List-Unsubscribe": "<https://x.test/stop>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_testkey");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    from: "GoCalypse <noreply@play.example.test>",
    to: ["a@b.co"],
    subject: "Your turn",
    text: "Sit down.",
    headers: { "List-Unsubscribe": "<https://x.test/stop>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
  assert.ok(calls[0].init.signal, "a call that never answers is given up on");
});

test("mail: a refused or unreachable resend call is an error that names the status and the provider's reason, never the address or the key", async () => {
  const { resendMailer } = mailer();
  const refused = resendMailer({
    key: "re_testkey",
    from: "noreply@play.example.test",
    fetch: async () => ({ ok: false, status: 422, text: async () => '{"statusCode":422,"name":"validation_error","message":"The `to` address victim@example.com is invalid."}' }),
  });
  await assert.rejects(refused.send({ to: "victim@example.com", subject: "s", text: "t", headers: {} }), (err: any) => {
    assert.match(err.message, /422/);
    assert.match(err.message, /validation_error/);
    assert.ok(!err.message.includes("victim") && !err.message.includes("re_testkey"), err.message);
    return true;
  });
  const down = resendMailer({
    key: "re_testkey",
    from: "noreply@play.example.test",
    fetch: async () => {
      throw new TypeError("fetch failed: connect ECONNREFUSED while using re_testkey for victim@example.com");
    },
  });
  await assert.rejects(down.send({ to: "victim@example.com", subject: "s", text: "t", headers: {} }), (err: any) => {
    assert.match(err.message, /could not be reached/i);
    assert.ok(!err.message.includes("victim") && !err.message.includes("re_testkey"), err.message);
    return true;
  });
});

test("mail: makeMailer gives the transport the config names, and none while the mail is off", () => {
  const { mailConfig, makeMailer } = mailer();
  const dir = dirOf();
  assert.equal(makeMailer(mailConfig({}, dir)), null);
  const box = makeMailer(mailConfig({ GOCALYPSE_MAIL: "outbox" }, dir));
  assert.equal(typeof box.send, "function");
  const stub = async () => ({ ok: true, status: 200, text: async () => "{}" });
  const resend = makeMailer(
    mailConfig({ GOCALYPSE_MAIL: "resend", GOCALYPSE_MAIL_KEY: "k", GOCALYPSE_MAIL_FROM: "n@play.example.test", GOCALYPSE_PUBLIC_URL: "https://example.test/" }, dir),
    stub
  );
  assert.equal(typeof resend.send, "function");
});

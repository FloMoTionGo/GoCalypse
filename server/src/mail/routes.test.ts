import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import express from "express";
// Read at run time: these modules arrive with the feature, and the file has to compile before it.
const modules = () => ({ ...(require("./notices") as any), ...(require("./mailer") as any), ...(require("./routes") as any) });

// The notice routes (tasks/2026-12-06_correspondence_email): an Express router over the notice
// service, tried over real HTTP on a free port with a fake seat lookup and a fake transport.

const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function serve(env: Record<string, string> | null = {}) {
  const { Notices, mailConfig, mailRoutes } = modules();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gocalypse-routes-"));
  const sent: any[] = [];
  const failing = { on: false };
  const mailer = {
    async send(m: any) {
      if (failing.on) throw new Error("provider down");
      sent.push(m);
    },
  };
  const config = mailConfig(
    env === null ? {} : { GOCALYPSE_MAIL: "outbox", GOCALYPSE_PUBLIC_URL: "https://example.test/GoCalypse/", GOCALYPSE_SERVER_URL: "https://srv.example.test", ...env },
    dataDir
  );
  const notices = new Notices({ config, mailer });
  const seats: string[] = [];
  const app = express();
  app.use(express.json());
  app.use(
    mailRoutes({
      notices,
      addressOf: (req: express.Request) => String(req.headers["x-test-ip"] || "10.0.0.1"),
      seatAt: (key: string, roomId: string) => {
        seats.push(`${key}@${roomId}`);
        return key.startsWith("good-key") && !roomId.startsWith("closed") ? { size: 9, scoring: "japanese" } : null;
      },
    })
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // Each call comes from an address of its own unless a test names one, so no test but the bucket's meets a limit.
  let calls = 0;
  // Typed loosely on purpose: what comes back is read as JSON or HTML and asserted on, a line at a time.
  const post = (route: string, body: unknown, ip: string = `10.9.9.${++calls}`, extra: Record<string, string> = {}): Promise<any> =>
    fetch(`${url}${route}`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-ip": ip, ...extra }, body: JSON.stringify(body) });
  const get = (route: string, ip?: string): Promise<any> => fetch(`${url}${route}`, { headers: ip ? { "x-test-ip": ip } : {} });
  return { url, notices, sent, failing, seats, post, get, close: () => server.close() };
}
const tokenIn = (text: string, what: "confirm" | "stop") => new RegExp(`/notify/${what}\\?t=([\\w-]+)`).exec(text)![1];

test("mail: POST /notify sends the confirmation and answers with the masked address only; a seat that is not there, an address that is not one and a failing provider are each refused in words", async () => {
  const s = await serve();
  try {
    const gone = await s.post("/notify", { playerKey: "nobody", roomId: "room-1", address: "florian@example.com" });
    assert.equal(gone.status, 404);
    assert.match((await gone.json()).error, /seat|table/i);
    const closed = await s.post("/notify", { playerKey: "good-key-1", roomId: "closed-1", address: "florian@example.com" });
    assert.equal(closed.status, 404, "not a correspondence table in play: the seat lookup says no");
    assert.equal(s.sent.length, 0);

    for (const address of ["not an address", "a@b", "florian@example.com\r\nBcc: victim@example.net", "", 7, null]) {
      const res = await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address });
      assert.equal(res.status, 400, JSON.stringify(address));
      assert.match((await res.json()).error, /e-mail address/i);
    }
    const missing = await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1" });
    assert.equal(missing.status, 400);
    assert.equal(s.sent.length, 0, "not one mail for any of it");

    const ok = await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.deepEqual(body, { mail: true, status: "waiting", address: "f***@e***.com" });
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, "florian@example.com");
    assert.ok(s.seats.includes("good-key-1@room-1"), "the seat was looked up by the key and the room asked for");

    s.failing.on = true;
    const down = await s.post("/notify", { playerKey: "good-key-2", roomId: "room-1", address: "other@example.com" });
    assert.equal(down.status, 502);
    assert.match((await down.json()).error, /try again/i);
  } finally {
    s.close();
  }
});

test("mail: POST /notify answers 429 once an address has had too many confirmations today, and says when to come back", async () => {
  const s = await serve();
  try {
    for (let n = 0; n < 3; n++) assert.equal((await s.post("/notify", { playerKey: `good-key-${n}`, roomId: `room-${n}`, address: "victim@example.com" })).status, 200);
    const fourth = await s.post("/notify", { playerKey: "good-key-9", roomId: "room-9", address: "victim@example.com" });
    assert.equal(fourth.status, 429);
    assert.match((await fourth.json()).error, /today|tomorrow|later/i);
    assert.equal(s.sent.length, 3);
  } finally {
    s.close();
  }
});

test("mail: POST /notify has a bucket of its own per requester address, apart from the status route's", async () => {
  const s = await serve();
  try {
    const bad = { playerKey: "good-key-1", roomId: "room-1", address: "nonsense" };
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await s.post("/notify", bad, "203.0.113.7")).status);
    assert.ok(codes.slice(0, 5).every((c) => c === 400), `the first tries are answered: ${codes}`);
    assert.ok(codes.includes(429), `and then the bucket is empty: ${codes}`);
    const limited = await s.post("/notify", bad, "203.0.113.7");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0, "it says how long to wait");
    assert.equal((await s.post("/notify", bad, "198.51.100.9")).status, 400, "another requester has a bucket of its own");
    assert.equal((await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" }, "203.0.113.7")).status, 200, "and the status route has its own budget");
  } finally {
    s.close();
  }
});

test("mail: the confirm page is a tiny self-contained HTML page with a pinned style and no script, which says what happened and links back to the game", async () => {
  const s = await serve();
  try {
    await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    const token = tokenIn(s.sent[0].text, "confirm");
    const res = await s.get(`/notify/confirm?t=${token}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /^text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer", "the link's token must not travel on to the game site");
    const csp = res.headers.get("content-security-policy") || "";
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|script-src/);
    const page = await res.text();
    assert.doesNotMatch(page, /<script|\son\w+=|javascript:/i, "no script, no handler");
    assert.doesNotMatch(page, /<link|<img|<iframe|src=/i, "nothing is loaded from anywhere");
    const style = /<style>([\s\S]*?)<\/style>/.exec(page);
    assert.ok(style, "a style, inline");
    const hash = crypto.createHash("sha256").update(style![1]).digest("base64");
    assert.ok(csp.includes(`style-src 'sha256-${hash}'`), `the policy pins the page's own style: ${csp}`);
    assert.match(page, /<html lang="en">/);
    assert.match(page, /<meta name="viewport"/);
    assert.match(page, /turn notices are on/i);
    assert.match(page, /<a href="https:\/\/example\.test\/GoCalypse\/#table=room-1"[^>]*rel="noopener noreferrer"/, "a link back to the table");
    assert.ok(!page.includes("florian@example.com"), "the page never prints the address");
    assert.deepEqual((await (await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" })).json()).status, "confirmed");

    const again = await s.get(`/notify/confirm?t=${token}`);
    assert.equal(again.status, 404);
    assert.match(await again.text(), /already been used|expired/i);
    for (const junk of ["", "?t=", "?t=nope", `?t=${"x".repeat(3000)}`, `?t[]=a&t[]=b`]) {
      const res2 = await s.get(`/notify/confirm${junk}`);
      assert.equal(res2.status, 404, junk.slice(0, 30));
      assert.match(res2.headers.get("content-security-policy") || "", /default-src 'none'/, "every answer carries the policy");
    }
  } finally {
    s.close();
  }
});

test("mail: a table id is never printed into the page as markup", async () => {
  const s = await serve();
  try {
    const roomId = `a"><script>alert(1)</script>`;
    await s.notices.subscribe({ key: uid("k"), roomId, address: "florian@example.com", table: { size: 9, scoring: "japanese" } });
    const page = await (await s.get(`/notify/confirm?t=${tokenIn(s.sent[0].text, "confirm")}`)).text();
    assert.doesNotMatch(page, /<script|"><|alert\(1\)<\//i);
  } finally {
    s.close();
  }
});

test("mail: the stop page, from a link in a mail, deletes the address at once and says so; the second use says it is already stopped", async () => {
  const s = await serve();
  try {
    await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    await s.get(`/notify/confirm?t=${tokenIn(s.sent[0].text, "confirm")}`);
    const stop = tokenIn(s.sent[0].text, "stop");
    const res = await s.get(`/notify/stop?t=${stop}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const page = await res.text();
    assert.match(page, /stopped/i);
    assert.match(page, /deleted/i);
    assert.doesNotMatch(page, /<script/i);
    assert.equal((await (await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" })).json()).status, "off");
    const again = await s.get(`/notify/stop?t=${stop}`);
    assert.equal(again.status, 404);
    assert.match(await again.text(), /already stopped|nothing to stop/i);
  } finally {
    s.close();
  }
});

test("mail: the one-click stop of a mail client (a POST to the stop link with List-Unsubscribe=One-Click) stops it too", async () => {
  const s = await serve();
  try {
    await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    await s.get(`/notify/confirm?t=${tokenIn(s.sent[0].text, "confirm")}`);
    const stop = tokenIn(s.sent[0].headers["List-Unsubscribe"], "stop");
    const res = await fetch(`${s.url}/notify/stop?t=${stop}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    assert.equal(res.status, 200);
    assert.equal((await (await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" })).json()).status, "off");
  } finally {
    s.close();
  }
});

test("mail: POST /notify/status says off, waiting or confirmed with the masked address, and POST /notify/stop with the seat's key stops it from the table", async () => {
  const s = await serve();
  try {
    const status = async () => (await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" })).json();
    assert.deepEqual(await status(), { mail: true, status: "off" });
    await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    assert.deepEqual(await status(), { mail: true, status: "waiting", address: "f***@e***.com" });
    await s.get(`/notify/confirm?t=${tokenIn(s.sent[0].text, "confirm")}`);
    assert.deepEqual(await status(), { mail: true, status: "confirmed", address: "f***@e***.com" });
    assert.deepEqual(await (await s.post("/notify/status", { playerKey: "good-key-2", roomId: "room-1" })).json(), { mail: true, status: "off" }, "another seat's key sees nothing of it");
    assert.equal((await s.post("/notify/stop", { playerKey: "good-key-2", roomId: "room-1" })).status, 404, "nor can it stop it");
    const stopped = await s.post("/notify/stop", { playerKey: "good-key-1", roomId: "room-1" });
    assert.equal(stopped.status, 200);
    assert.deepEqual(await stopped.json(), { mail: true, status: "off" });
    assert.deepEqual(await status(), { mail: true, status: "off" });
    const junk = await s.post("/notify/status", { playerKey: 5 });
    assert.equal(junk.status, 200);
    assert.deepEqual(await junk.json(), { mail: true, status: "off" });
  } finally {
    s.close();
  }
});

test("mail: with the mail off the routes say so: /notify is not found, the status says mail is off, and the pages say the notices are switched off", async () => {
  const s = await serve(null);
  try {
    const ask = await s.post("/notify", { playerKey: "good-key-1", roomId: "room-1", address: "florian@example.com" });
    assert.equal(ask.status, 404);
    assert.equal((await ask.json()).mail, false);
    assert.deepEqual(await (await s.post("/notify/status", { playerKey: "good-key-1", roomId: "room-1" })).json(), { mail: false, status: "off" });
    for (const route of ["/notify/confirm?t=abc", "/notify/stop?t=abc"]) {
      const res = await s.get(route);
      assert.equal(res.status, 404);
      assert.match(await res.text(), /switched off/i);
    }
    assert.equal(s.sent.length, 0);
    assert.equal(s.seats.length, 0, "no seat was even looked up");
  } finally {
    s.close();
  }
});

/**
 * The notice routes (tasks/2026-12-06_correspondence_email), an Express router over the notice service:
 *
 *   POST /notify          { playerKey, roomId, address }  ask for turn notices at a seat; sends the confirmation mail
 *   POST /notify/status   { playerKey, roomId }           off | waiting | confirmed, with the masked address
 *   POST /notify/stop     { playerKey, roomId }           stop it from the table (with ?t=<token>: a mail client's one-click stop)
 *   GET  /notify/confirm?t=<token>                         the link in the confirmation mail
 *   GET  /notify/stop?t=<token>                            the link in every mail
 *
 * The two links answer with a tiny page of their own: its one style is pinned by hash in its Content-Security-Policy,
 * there is no script, nothing is loaded from anywhere, and the token never travels on (Referrer-Policy: no-referrer).
 * With the mail off every route says so and does nothing.
 */
import crypto from "crypto";
import express from "express";
import { TokenBucket } from "../util/limits";
import type { Notices } from "./notices";

export interface MailRoutesOptions {
  notices: Notices;
  /** The address a request comes from, for the per-requester budgets. */
  addressOf: (req: express.Request) => string;
  /** The table and size a key sits at, when that is a correspondence table still in play; else null. */
  seatAt: (key: string, roomId: string) => { size: number; scoring: string } | null;
}

const ASK_PER_MINUTE = 6;
const ASK_BURST = 5;
const STATUS_PER_MINUTE = 30;
const PAGE_PER_MINUTE = 30;
const MAX_BUCKETS = 10_000;

/** A budget per requester address, kept in memory, never more than MAX_BUCKETS of them. */
function budget(perMinute: number, burst: number): (ip: string) => boolean {
  const buckets = new Map<string, TokenBucket>();
  return (ip) => {
    let bucket = buckets.get(ip);
    if (!bucket) {
      if (buckets.size >= MAX_BUCKETS) buckets.clear();
      buckets.set(ip, (bucket = new TokenBucket(perMinute / 60, burst)));
    }
    return bucket.take();
  };
}

const STYLE = `body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#1f1a24;color:#f4e8c8;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}main{box-sizing:border-box;max-width:28rem;margin:1rem;padding:1.25rem 1.5rem;border:4px solid #767d88;box-shadow:6px 6px 0 #000}h1{margin:0 0 .75rem;font-size:1.25rem;color:#d49040}p{margin:.5rem 0}a{color:#d49040}a:focus-visible{outline:3px solid #f4e8c8;outline-offset:2px}`;
const STYLE_HASH = crypto.createHash("sha256").update(STYLE).digest("base64");
const PAGE_POLICY = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function pageHtml(title: string, lines: string[], link?: { href: string; text: string }): string {
  const body = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  const back = link ? `<p><a href="${escapeHtml(link.href)}" rel="noopener noreferrer">${escapeHtml(link.text)}</a></p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GoCalypse: ${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1>${body}${back}</main></body>
</html>
`;
}

function sendPage(res: express.Response, status: number, html: string) {
  res
    .status(status)
    .set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": PAGE_POLICY,
      "X-Content-Type-Options": "nosniff",
    })
    .send(html);
}

const text = (value: unknown, max = 64): string => (typeof value === "string" ? value.slice(0, max) : "");

export function mailRoutes(options: MailRoutesOptions): express.Router {
  const { notices, addressOf, seatAt } = options;
  const router = express.Router();
  const mayAsk = budget(ASK_PER_MINUTE, ASK_BURST);
  const mayStatus = budget(STATUS_PER_MINUTE, STATUS_PER_MINUTE);
  const mayOpenPage = budget(PAGE_PER_MINUTE, PAGE_PER_MINUTE);
  const gameLink = (roomId?: string) => `${notices.config.publicUrl}${roomId ? `#table=${encodeURIComponent(roomId)}` : ""}`;

  router.post("/notify", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!notices.enabled) return res.status(404).json({ mail: false, error: "E-mail notices are switched off on this server." });
    if (!mayAsk(addressOf(req))) return res.status(429).set("Retry-After", "10").json({ mail: true, error: "Too many tries: wait a minute." });
    const key = text(req.body?.playerKey);
    const roomId = text(req.body?.roomId);
    const seat = key && roomId ? seatAt(key, roomId) : null;
    if (!seat) return res.status(404).json({ mail: true, error: "There is no seat of yours at that table any more." });
    try {
      const result = await notices.subscribe({ key, roomId, address: req.body?.address, table: seat });
      if (result.ok) return res.json({ mail: true, status: result.status, address: result.address });
      const status = { off: 404, address: 400, limit: 429, transport: 502 }[result.reason];
      return res.status(status).json({ mail: result.reason !== "off", error: result.message });
    } catch (err) {
      console.error(`/notify: failed (${err instanceof Error ? err.name : "unknown"})`);
      return res.status(500).json({ mail: true, error: "That didn't work just now. Please try again in a little while." });
    }
  });

  router.post("/notify/status", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!notices.enabled) return res.json({ mail: false, status: "off" });
    if (!mayStatus(addressOf(req))) return res.status(429).set("Retry-After", "6").json({ mail: true, error: "Too many tries: wait a few seconds." });
    const key = text(req.body?.playerKey);
    const roomId = text(req.body?.roomId);
    return res.json({ mail: true, ...(key && roomId ? notices.status(key, roomId) : { status: "off" }) });
  });

  /** The page a stop link answers with. */
  const stopPage = (req: express.Request, res: express.Response, token: unknown) => {
    if (!notices.enabled) return sendPage(res, 404, pageHtml("Notices are off", ["E-mail notices are switched off on this server, so there is nothing to stop."]));
    if (!mayOpenPage(addressOf(req))) return sendPage(res, 429, pageHtml("Too many tries", ["Wait a minute, then open the link again."]));
    if (!notices.stop(token).ok) {
      return sendPage(res, 404, pageHtml("Nothing to stop", ["These notices were already stopped, or this is not a link we sent. Nothing more will be mailed to you from it."], { href: gameLink(), text: "Back to GoCalypse" }));
    }
    return sendPage(
      res,
      200,
      pageHtml("Notices stopped", ["No more turn notices will be mailed for that table. Your address has been deleted from the game's server."], { href: gameLink(), text: "Back to GoCalypse" })
    );
  };

  // The player stops it from the table, with the key of the seat; a mail client's one-click stop (RFC 8058)
  // is a POST to the link from the mail itself.
  router.post("/notify/stop", (req, res) => {
    if (typeof req.query.t === "string") return stopPage(req, res, req.query.t);
    res.set("Cache-Control", "no-store");
    if (!notices.enabled) return res.status(404).json({ mail: false, error: "E-mail notices are switched off on this server." });
    if (!mayStatus(addressOf(req))) return res.status(429).set("Retry-After", "6").json({ mail: true, error: "Too many tries: wait a few seconds." });
    const key = text(req.body?.playerKey);
    const roomId = text(req.body?.roomId);
    if (!key || !roomId || !notices.stopSeat(key, roomId)) return res.status(404).json({ mail: true, error: "There is nothing to stop at that seat." });
    return res.json({ mail: true, status: "off" });
  });

  router.get("/notify/stop", (req, res) => stopPage(req, res, req.query.t));

  router.get("/notify/confirm", (req, res) => {
    if (!notices.enabled) return sendPage(res, 404, pageHtml("Notices are off", ["E-mail notices are switched off on this server."]));
    if (!mayOpenPage(addressOf(req))) return sendPage(res, 429, pageHtml("Too many tries", ["Wait a minute, then open the link again."]));
    const done = notices.confirm(req.query.t);
    if (!done.ok) {
      return sendPage(res, 404, pageHtml("Link not valid", ["That link has already been used or has expired. If you still want turn notices, ask for them again at the table."], { href: gameLink(), text: "Back to GoCalypse" }));
    }
    return sendPage(
      res,
      200,
      pageHtml(
        "Turn notices are on",
        ["Thank you. You will get one short mail when it is your turn at that table and you are not at it. Every mail has a link that stops them for good."],
        { href: gameLink(done.roomId), text: "Back to the table" }
      )
    );
  });

  return router;
}

/**
 * Sending mail (tasks/2026-12-06_correspondence_email). Nothing is sent unless GOCALYPSE_MAIL says so:
 *
 *   GOCALYPSE_MAIL         off (default) | outbox | resend
 *   GOCALYPSE_MAIL_KEY     the Resend API key (resend only)
 *   GOCALYPSE_MAIL_FROM    the sender, "GoCalypse <noreply@a-domain-you-own>" (resend only; outbox has a stand-in)
 *   GOCALYPSE_PUBLIC_URL   where the game page lives, for the "#table=<id>" link in a mail (resend: required)
 *   GOCALYPSE_SERVER_URL   where this server is reached from outside, for the confirm and stop links
 *                          (default: https://<FLY_APP_NAME>.fly.dev, else the server on this machine)
 *   GOCALYPSE_MAIL_DAILY_CAP   mails a day over all players, default 100 (a free provider plan's limit)
 *
 * `outbox` appends each mail as one JSON line to DATA_DIR/outbox.jsonl: for trying the feature without a
 * provider, and for the tests. It holds whole addresses; it is a development transport.
 */
import fs from "fs";
import path from "path";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export type MailMode = "off" | "outbox" | "resend";

export interface MailConfig {
  mode: MailMode;
  key: string;
  from: string;
  /** The game page, always with a trailing slash path as given (the mail adds "#table=<id>"). */
  publicUrl: string;
  /** This server as the outside sees it, without a trailing slash. */
  serverUrl: string;
  dailyCap: number;
  /** Where the outbox file goes (DATA_DIR). */
  dir: string;
  /** Why a mode that was asked for is not on, or what was ignored. Names the variable. */
  problems: string[];
}

/** What of `fetch` the Resend transport needs, so a test can hand in a stand-in. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** A mail that could not be sent. The message never holds the address or the key. */
export class MailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailError";
  }
}

const DEFAULT_DAILY_CAP = 100;
const DEFAULT_PORT = 2567;
const OUTBOX_FROM = "GoCalypse <noreply@localhost>";
const LOCAL_PUBLIC_URL = "http://localhost:8080/";
const RESEND_URL = "https://api.resend.com/emails";
const RESEND_TIMEOUT_MS = 10_000;

function webUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Reads the environment into one config. A mode that cannot work stays off, with the reason in `problems`. */
export function mailConfig(env: Record<string, string | undefined>, dir: string): MailConfig {
  const problems: string[] = [];
  const asked = (env.GOCALYPSE_MAIL || "off").trim().toLowerCase();
  let mode: MailMode = "off";
  if (asked === "outbox" || asked === "resend") mode = asked;
  else if (asked !== "off") problems.push(`GOCALYPSE_MAIL="${asked.slice(0, 20)}" is not off, outbox or resend: the mail stays off.`);

  const key = (env.GOCALYPSE_MAIL_KEY || "").trim();
  let from = (env.GOCALYPSE_MAIL_FROM || "").trim();
  let publicUrl = "";
  const given = (env.GOCALYPSE_PUBLIC_URL || "").trim();
  if (given) {
    const url = webUrl(given);
    if (url) publicUrl = url;
    else {
      problems.push("GOCALYPSE_PUBLIC_URL is not a web address: the mail stays off.");
      mode = "off";
    }
  }
  if (/[\r\n]/.test(from)) {
    problems.push("GOCALYPSE_MAIL_FROM holds a line break: the mail stays off.");
    mode = "off";
  }
  if (mode === "resend") {
    if (!key) problems.push("GOCALYPSE_MAIL=resend needs GOCALYPSE_MAIL_KEY: the mail stays off.");
    if (!from) problems.push("GOCALYPSE_MAIL=resend needs GOCALYPSE_MAIL_FROM: the mail stays off.");
    if (!given) problems.push("GOCALYPSE_MAIL=resend needs GOCALYPSE_PUBLIC_URL: the mail stays off.");
    if (!key || !from || !publicUrl) mode = "off";
  }
  if (mode === "outbox") {
    if (!from) from = OUTBOX_FROM;
    if (!publicUrl) publicUrl = LOCAL_PUBLIC_URL;
  }

  let serverUrl = "";
  const serverGiven = webUrl(env.GOCALYPSE_SERVER_URL);
  if (serverGiven) serverUrl = serverGiven.replace(/\/+$/, "");
  else if (env.GOCALYPSE_SERVER_URL) problems.push("GOCALYPSE_SERVER_URL is not a web address and was ignored.");
  if (!serverUrl && env.FLY_APP_NAME && /^[A-Za-z0-9-]{1,63}$/.test(env.FLY_APP_NAME)) serverUrl = `https://${env.FLY_APP_NAME}.fly.dev`;
  if (!serverUrl) serverUrl = `http://127.0.0.1:${Number(env.PORT) || DEFAULT_PORT}`;

  const cap = Number(env.GOCALYPSE_MAIL_DAILY_CAP);
  const dailyCap = Number.isInteger(cap) && cap >= 1 ? cap : DEFAULT_DAILY_CAP;
  return { mode, key, from, publicUrl, serverUrl, dailyCap, dir, problems };
}

/** Appends each mail as a JSON line to `file`. */
export function outboxMailer(file: string, from: string): Mailer {
  return {
    async send(mail) {
      const line = JSON.stringify({ at: Date.now(), from, to: mail.to, subject: mail.subject, text: mail.text, headers: mail.headers });
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.appendFile(file, `${line}\n`, { mode: 0o600 });
    },
  };
}

/** The provider's own name for what went wrong ("validation_error"), when it is a plain word. */
async function reasonOf(res: { text(): Promise<string> }): Promise<string> {
  try {
    const parsed = JSON.parse(await res.text());
    const name = parsed && typeof parsed.name === "string" ? parsed.name : "";
    return /^[\w-]{1,40}$/.test(name) ? name : "";
  } catch {
    return "";
  }
}

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email): one JSON POST a mail. */
export function resendMailer(options: { key: string; from: string; fetch: FetchLike; timeoutMs?: number }): Mailer {
  return {
    async send(mail) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? RESEND_TIMEOUT_MS);
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await options.fetch(RESEND_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${options.key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: options.from, to: [mail.to], subject: mail.subject, text: mail.text, headers: mail.headers }),
          signal: controller.signal,
        });
      } catch {
        // Whatever the network said may hold the address or the key; the caller is told only that nobody answered.
        throw new MailError("The mail service could not be reached.");
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        const reason = await reasonOf(res);
        throw new MailError(`The mail service refused the mail (${res.status}${reason ? `, ${reason}` : ""}).`);
      }
    },
  };
}

/** The transport the config names, or null while the mail is off. */
export function makeMailer(config: MailConfig, fetchImpl?: FetchLike): Mailer | null {
  if (config.mode === "outbox") return outboxMailer(path.join(config.dir, "outbox.jsonl"), config.from);
  if (config.mode === "resend") return resendMailer({ key: config.key, from: config.from, fetch: fetchImpl ?? (globalThis.fetch as FetchLike) });
  return null;
}

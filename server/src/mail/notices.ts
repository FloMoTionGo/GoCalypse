/**
 * "Your turn" notices by e-mail for correspondence tables (tasks/2026-12-06_correspondence_email).
 *
 * What this keeps, and why it is safe to keep it:
 *  - An address lives only here, in DATA_DIR/notices.json (owner-only), tied to one seat at one table: a
 *    sha256 of the seat's secret key plus the room id. It is never copied into a room's state, a snapshot,
 *    a replay or a log (logs get the masked form, f***@o***.com).
 *  - Double opt-in: an address is only written to after its owner opened the link in the confirmation mail.
 *    An address nobody confirmed in 2 days is forgotten.
 *  - The confirm and stop links hold random tokens (24 bytes, single purpose); the store holds their sha256.
 *    Every mail carries a stop link of its own (and List-Unsubscribe headers for the mail program's button).
 *  - The address is deleted when the player stops, gives up the seat, the game ends, the table closes, or
 *    the table did not come back after a restart (sweep).
 *  - Caps: one turn mail per seat per table per 6 hours, 10 mails per address a day (3 of them
 *    confirmations), and a daily cap over everything (default 100). The day's counts are kept as hashes
 *    only, outlive a stop, and survive a restart, so none of it is a way round the limits.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { maskAddress, parseAddress } from "./address";
import { MailConfig, Mailer, MailError, makeMailer, mailConfig } from "./mailer";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TURN_MAIL_GAP = 6 * HOUR;
const UNCONFIRMED_LIFETIME = 48 * HOUR;
const ADDRESS_MAILS_A_DAY = 10;
const ADDRESS_CONFIRMATIONS_A_DAY = 3;
const STOP_TOKENS_KEPT = 30;
const TOKEN_MAX_LENGTH = 200;
const STORE_VERSION = 1;

export type Scoring = string;

interface Subscription {
  keyHash: string;
  roomId: string;
  address: string;
  status: "waiting" | "confirmed";
  createdAt: number;
  confirmedAt?: number;
  confirmTokenHash?: string;
  stopTokenHashes: string[];
  lastTurnMailAt?: number;
}

interface SentEntry {
  at: number;
  addr: string;
  kind: "confirm" | "turn";
}

interface Store {
  v: number;
  salt: string;
  subs: Subscription[];
  sent: SentEntry[];
}

export interface NoticesOptions {
  config: MailConfig;
  mailer?: Mailer | null;
  now?: () => number;
}

export type SubscribeResult =
  | { ok: true; status: "waiting" | "confirmed"; address: string }
  | { ok: false; reason: "off" | "address" | "limit" | "transport"; message: string };

export type TurnResult = "off" | "none" | "waiting" | "connected" | "soon" | "cap" | "sent" | "failed";

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const newToken = () => crypto.randomBytes(24).toString("base64url");

const SCORING_NAMES: Record<string, string> = { japanese: "Japanese", chinese: "Chinese", gocalypse: "GoCalypse" };

function tableLine(size: number, scoring: Scoring): string {
  const name = SCORING_NAMES[scoring] ?? "GoCalypse";
  return `${size}x${size}, ${name} scoring`;
}

export class Notices {
  readonly config: MailConfig;
  private readonly mailer: Mailer | null;
  private readonly now: () => number;
  private readonly file: string;
  private store: Store;
  /** Seats whose confirmation mail is on its way, so two asks in one breath send one mail. */
  private readonly asking = new Set<string>();

  constructor(options: NoticesOptions) {
    this.config = options.config;
    this.mailer = options.config.mode === "off" ? null : options.mailer ?? makeMailer(options.config);
    this.now = options.now ?? Date.now;
    this.file = path.join(options.config.dir, "notices.json");
    this.store = this.mailer ? this.load() : { v: STORE_VERSION, salt: "", subs: [], sent: [] };
  }

  get enabled(): boolean {
    return this.mailer !== null;
  }

  // ----- the store -----

  private load(): Store {
    const fresh = (): Store => ({ v: STORE_VERSION, salt: crypto.randomBytes(16).toString("hex"), subs: [], sent: [] });
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch {
      return fresh();
    }
    try {
      const parsed = JSON.parse(text);
      if (parsed && parsed.v === STORE_VERSION && typeof parsed.salt === "string" && Array.isArray(parsed.subs) && Array.isArray(parsed.sent)) return parsed as Store;
    } catch {
      console.error("mail: the notice store is damaged and could not be read; starting with an empty one");
      return fresh();
    }
    console.error("mail: the notice store is not in a form this server knows; starting with an empty one");
    return fresh();
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.store), { mode: 0o600 });
      fs.renameSync(`${this.file}.tmp`, this.file); // written whole or not at all
    } catch (err) {
      console.error(`mail: the notice store could not be written (${(err as NodeJS.ErrnoException).code ?? "unknown"})`);
    }
  }

  /** Forgets what has run out: unconfirmed addresses after 2 days, day counts after a day. True when a subscription went. */
  private purge(): boolean {
    const now = this.now();
    const subs = this.store.subs.filter((s) => s.status === "confirmed" || now - s.createdAt < UNCONFIRMED_LIFETIME);
    const changed = subs.length !== this.store.subs.length;
    if (changed) this.store.subs = subs;
    this.store.sent = this.store.sent.filter((e) => e.at > now - DAY);
    if (changed) this.save();
    return changed;
  }

  private addrHash(address: string): string {
    return sha256(`${this.store.salt}:${address.toLowerCase()}`);
  }

  private find(key: string, roomId: string): Subscription | undefined {
    const keyHash = sha256(key);
    return this.store.subs.find((s) => s.keyHash === keyHash && s.roomId === roomId);
  }

  private remove(match: (s: Subscription) => boolean): number {
    const kept = this.store.subs.filter((s) => !match(s));
    const removed = this.store.subs.length - kept.length;
    if (removed > 0) {
      this.store.subs = kept;
      this.save();
    }
    return removed;
  }

  /** Why a mail to this address may not go now, or "" when it may. */
  private blocked(addr: string, kind: "confirm" | "turn"): "" | "address" | "day" {
    const mine = this.store.sent.filter((e) => e.addr === addr);
    if (mine.length >= ADDRESS_MAILS_A_DAY) return "address";
    if (kind === "confirm" && mine.filter((e) => e.kind === "confirm").length >= ADDRESS_CONFIRMATIONS_A_DAY) return "address";
    if (this.store.sent.length >= this.config.dailyCap) return "day";
    return "";
  }

  private stopLink(token: string) {
    return `${this.config.serverUrl}/notify/stop?t=${token}`;
  }

  private headersFor(token: string): Record<string, string> {
    return { "List-Unsubscribe": `<${this.stopLink(token)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  }

  private logFailure(what: string, address: string, err: unknown) {
    const why = err instanceof MailError ? err.message : "the transport failed";
    console.warn(`mail: ${what} to ${maskAddress(address)} was not sent: ${why}`);
  }

  // ----- asking, confirming, stopping -----

  /** A player asks for notices at their seat. Sends the confirmation mail; nothing else is ever sent before it is used. */
  async subscribe(request: { key: string; roomId: string; address: unknown; table: { size: number; scoring: Scoring } }): Promise<SubscribeResult> {
    if (!this.mailer) return { ok: false, reason: "off", message: "E-mail notices are switched off on this server." };
    const address = parseAddress(request.address);
    if (!address) return { ok: false, reason: "address", message: "That doesn't look like an e-mail address. Check it and try again." };
    this.purge();
    const seat = `${sha256(request.key)}:${request.roomId}`;
    const existing = this.find(request.key, request.roomId);
    if (existing && existing.status === "confirmed" && existing.address === address) return { ok: true, status: "confirmed", address: maskAddress(address) };
    if (this.asking.has(seat)) return { ok: false, reason: "limit", message: "The last request is still being sent. Wait a moment, then try again." };

    const addr = this.addrHash(address);
    const blocked = this.blocked(addr, "confirm");
    if (blocked === "address") return { ok: false, reason: "limit", message: "That address has had its mails for today. Try again tomorrow." };
    if (blocked === "day") return { ok: false, reason: "limit", message: "The game has sent all the mail it may today. Try again tomorrow." };

    const confirmToken = newToken();
    const stopToken = newToken();
    const text = [
      `Someone, hopefully you, asked at a GoCalypse correspondence table (${tableLine(request.table.size, request.table.scoring)}) to be mailed when it is their turn.`,
      "",
      "To switch these mails on, open this link once:",
      `${this.config.serverUrl}/notify/confirm?t=${confirmToken}`,
      "",
      "If that was not you, ignore this mail: nothing is sent to this address until the link is opened, and the request is forgotten after 2 days.",
      "To delete the request right away, open this link instead:",
      this.stopLink(stopToken),
    ].join("\n");

    this.asking.add(seat);
    this.store.sent.push({ at: this.now(), addr, kind: "confirm" }); // counted even if the transport fails: the provider may have taken it
    try {
      await this.mailer.send({ to: address, subject: "Please confirm: GoCalypse notices by e-mail", text, headers: this.headersFor(stopToken) });
    } catch (err) {
      this.logFailure("a confirmation mail", address, err);
      this.save();
      return { ok: false, reason: "transport", message: "The mail could not be sent just now. Please try again in a little while." };
    } finally {
      this.asking.delete(seat);
    }
    const keyHash = sha256(request.key);
    this.store.subs = this.store.subs.filter((s) => !(s.keyHash === keyHash && s.roomId === request.roomId));
    this.store.subs.push({
      keyHash,
      roomId: request.roomId,
      address,
      status: "waiting",
      createdAt: this.now(),
      confirmTokenHash: sha256(confirmToken),
      stopTokenHashes: [sha256(stopToken)],
    });
    this.save();
    return { ok: true, status: "waiting", address: maskAddress(address) };
  }

  /** The confirm link was opened. Single use. */
  confirm(token: unknown): { ok: boolean; roomId?: string } {
    if (!this.mailer || typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_LENGTH) return { ok: false };
    this.purge();
    const hash = sha256(token);
    const sub = this.store.subs.find((s) => s.status === "waiting" && s.confirmTokenHash === hash);
    if (!sub) return { ok: false };
    sub.status = "confirmed";
    sub.confirmedAt = this.now();
    delete sub.confirmTokenHash;
    this.save();
    return { ok: true, roomId: sub.roomId };
  }

  /** A stop link was opened: deletes the subscription it came from. Any mail's link will do, once. */
  stop(token: unknown): { ok: boolean; roomId?: string } {
    if (!this.mailer || typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_LENGTH) return { ok: false };
    this.purge();
    const hash = sha256(token);
    const sub = this.store.subs.find((s) => s.stopTokenHashes.includes(hash));
    if (!sub) return { ok: false };
    this.remove((s) => s === sub);
    return { ok: true, roomId: sub.roomId };
  }

  /** The player stops it from the table. */
  stopSeat(key: string, roomId: string): boolean {
    if (!this.mailer) return false;
    this.purge();
    const sub = this.find(key, roomId);
    if (!sub) return false;
    this.remove((s) => s === sub);
    return true;
  }

  status(key: string, roomId: string): { status: "off" | "waiting" | "confirmed"; address?: string } {
    if (!this.mailer) return { status: "off" };
    this.purge();
    const sub = this.find(key, roomId);
    return sub ? { status: sub.status, address: maskAddress(sub.address) } : { status: "off" };
  }

  // ----- the room's side -----

  /** The turn passed to this seat at a correspondence table. Mails it when it is subscribed, confirmed, absent and not mailed lately. */
  async turnPassed(turn: { key: string; roomId: string; size: number; scoring: Scoring; connected: boolean }): Promise<TurnResult> {
    if (!this.mailer) return "off";
    try {
      this.purge();
      const sub = this.find(turn.key, turn.roomId);
      if (!sub) return "none";
      if (sub.status !== "confirmed") return "waiting";
      if (turn.connected) return "connected";
      const now = this.now();
      if (sub.lastTurnMailAt !== undefined && now - sub.lastTurnMailAt < TURN_MAIL_GAP) return "soon";
      const addr = this.addrHash(sub.address);
      if (this.blocked(addr, "turn")) return "cap";

      // Everything that decides is settled before the first await, so a second turn passed meanwhile finds the slot taken.
      const before = sub.lastTurnMailAt;
      sub.lastTurnMailAt = now;
      this.store.sent.push({ at: now, addr, kind: "turn" });
      const stopToken = newToken();
      sub.stopTokenHashes.push(sha256(stopToken));
      if (sub.stopTokenHashes.length > STOP_TOKENS_KEPT) sub.stopTokenHashes.splice(0, sub.stopTokenHashes.length - STOP_TOKENS_KEPT);
      const text = [
        `It is your turn at a GoCalypse correspondence table (${tableLine(turn.size, turn.scoring)}).`,
        "",
        "Sit down at it here:",
        `${this.config.publicUrl}#table=${turn.roomId}`,
        "",
        "You get at most one of these mails every 6 hours for a table, and only while you are not at it.",
        "To stop the mails for this table for good, open this link once:",
        this.stopLink(stopToken),
      ].join("\n");
      try {
        await this.mailer.send({ to: sub.address, subject: "Your turn at a GoCalypse correspondence table", text, headers: this.headersFor(stopToken) });
      } catch (err) {
        sub.lastTurnMailAt = before; // a mail that never left costs the seat no slot (it still counts against the day's caps)
        this.logFailure("a turn mail", sub.address, err);
        this.save();
        return "failed";
      }
      this.save();
      return "sent";
    } catch (err) {
      console.error(`mail: a turn notice failed (${err instanceof Error ? err.name : "unknown"})`);
      return "failed";
    }
  }

  /** A seat's address goes with the seat (given up, or dropped by the room). */
  forgetSeat(roomId: string, key: string) {
    if (!this.mailer) return;
    const keyHash = sha256(key);
    this.remove((s) => s.roomId === roomId && s.keyHash === keyHash);
  }

  /** Every address at a table goes with it (the game ended, or the table closed). */
  forgetRoom(roomId: string) {
    if (!this.mailer) return;
    this.remove((s) => s.roomId === roomId);
  }

  /**
   * After a restart: the addresses of tables that did not come back go too. `liveRoomIds` are the tables
   * restored; `cutoff` is when the restore began, so a table opened since then, which was never in a snapshot, is left alone.
   */
  sweep(liveRoomIds: Iterable<string>, cutoff: number) {
    if (!this.mailer) return;
    const live = new Set(liveRoomIds);
    this.purge();
    this.remove((s) => !live.has(s.roomId) && s.createdAt < cutoff);
  }
}

// ----- the one the server uses -----

let shared: Notices | undefined;

/** The server's service, made from the environment on first use (off unless GOCALYPSE_MAIL says otherwise). */
export function notices(): Notices {
  if (!shared) shared = new Notices({ config: mailConfig(process.env, process.env.DATA_DIR || path.join(process.cwd(), "data")) });
  return shared;
}

/** For tests: put a service where the rooms find it, or take it away (undefined) so the next use reads the environment again. */
export function setNotices(service: Notices | undefined) {
  shared = service;
}

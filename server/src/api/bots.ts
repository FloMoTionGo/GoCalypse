import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * The outside bots that may play over the HTTP API (tasks/2026-12-01_bot-api, GoRoom "outside
 * bots"). Tokens are handed out by hand, to Florian only: the tool in tools/botToken.ts creates
 * one and prints it once, and nothing over HTTP can mint one. DATA_DIR/bots.json keeps what is
 * needed to recognise a token and nothing to make one: the SHA-256 of it. A token is 32 random
 * bytes, so a fast hash is enough (there is nothing to guess and nothing to stretch), and tokens
 * are compared hash to hash, in constant time, against every bot.
 *
 * The file is read again on every check, not cached: the tool runs in another process, and a
 * token that was disabled must stop working on the next call, with no restart in between. The
 * file is a few hundred bytes.
 */

export const TOKEN_PREFIX = "gcb_";
const TOKEN_LENGTH = TOKEN_PREFIX.length + 43; // 32 bytes in base64url

export interface BotRecord {
  id: string; // random, never shown: the seat key of the bot's seats is made from it
  name: string; // the seat's name at a table
  tokenHash: string; // SHA-256 of the token, hex
  enabled: boolean;
  createdAt: string; // ISO date
}

/** What may be shown of a bot: never the hash. */
export interface PublicBot {
  name: string;
  enabled: boolean;
  createdAt: string;
}

export class BotError extends Error {
  constructor(readonly code: "bad_name" | "name_taken" | "no_such_bot" | "corrupt", message: string) {
    super(message);
  }
}

// Letters, digits, dot, dash and underscore, 1 to 20: no space, no parenthesis (a name ending in
// "(bot)" or "(you)" would read as a tag on the page), nothing invisible or look-alike.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

const sha256 = (text: string): Buffer => crypto.createHash("sha256").update(text).digest();

/** Where the bots are kept: DATA_DIR/bots.json (DATA_DIR as the snapshots and the history have it). */
export function botsFile(): string {
  return path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "bots.json");
}

export class BotStore {
  constructor(private readonly file: string = botsFile()) {}

  /** Every bot, without its hash. */
  list(): PublicBot[] {
    return this.read().map(({ name, enabled, createdAt }) => ({ name, enabled, createdAt }));
  }

  /** A new bot and its token: the only time the token exists outside the bot's own hands. */
  create(name: unknown): { bot: BotRecord; token: string } {
    const bots = this.read();
    const clean = this.checkName(name);
    if (bots.some((b) => b.name.toLowerCase() === clean.toLowerCase())) throw new BotError("name_taken", `There is a bot named ${bots.find((b) => b.name.toLowerCase() === clean.toLowerCase())!.name} already.`);
    const token = this.newToken();
    const bot: BotRecord = { id: crypto.randomBytes(16).toString("hex"), name: clean, tokenHash: sha256(token).toString("hex"), enabled: true, createdAt: new Date().toISOString() };
    this.write([...bots, bot]);
    return { bot, token };
  }

  /** A new token for a bot that lost its own: the old one stops, the bot (and its seats) stay. */
  rotate(name: unknown): { bot: BotRecord; token: string } {
    const bots = this.read();
    const bot = this.find(bots, name);
    const token = this.newToken();
    bot.tokenHash = sha256(token).toString("hex");
    this.write(bots);
    return { bot, token };
  }

  setEnabled(name: unknown, enabled: boolean): BotRecord {
    const bots = this.read();
    const bot = this.find(bots, name);
    bot.enabled = enabled;
    this.write(bots);
    return bot;
  }

  /**
   * The enabled bot a bearer token belongs to, or none. The given token is hashed and that hash is
   * compared with every bot's, with no early exit, so nothing about which bot (or how many) shows
   * in the time it takes. A file that cannot be read lets nobody in.
   */
  verify(token: unknown): BotRecord | undefined {
    if (typeof token !== "string" || token.length !== TOKEN_LENGTH || !token.startsWith(TOKEN_PREFIX)) return undefined;
    let bots: BotRecord[];
    try {
      bots = this.read();
    } catch (err) {
      console.error("bots.json can't be read, so no token is let in:", err instanceof Error ? err.message : err);
      return undefined;
    }
    const given = sha256(token);
    let found: BotRecord | undefined;
    for (const bot of bots) {
      const same = crypto.timingSafeEqual(given, Buffer.from(bot.tokenHash, "hex"));
      if (same && !found) found = bot;
    }
    return found?.enabled ? found : undefined;
  }

  private newToken(): string {
    return TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");
  }

  private checkName(name: unknown): string {
    if (typeof name !== "string" || !NAME.test(name)) {
      throw new BotError("bad_name", "A bot's name is 1 to 20 letters, digits, dots, dashes or underscores: no spaces, no brackets.");
    }
    return name;
  }

  private find(bots: BotRecord[], name: unknown): BotRecord {
    const bot = typeof name === "string" ? bots.find((b) => b.name.toLowerCase() === name.toLowerCase()) : undefined;
    if (!bot) throw new BotError("no_such_bot", `There is no bot named ${String(name)}.`);
    return bot;
  }

  private read(): BotRecord[] {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new BotError("corrupt", `${this.file} can't be read: ${(err as Error).message}`);
    }
    try {
      const bots = JSON.parse(text)?.bots;
      if (!Array.isArray(bots) || !bots.every(isRecord)) throw new Error("not a list of bots");
      return bots;
    } catch (err) {
      throw new BotError("corrupt", `${this.file} is damaged (${(err as Error).message}); fix it by hand: it is left as it is.`);
    }
  }

  private write(bots: BotRecord[]) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Readable by the server's user even when this runs as root on the machine; nothing in it
    // makes a token.
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ bots }, null, 2) + "\n", { mode: 0o644 });
    fs.renameSync(`${this.file}.tmp`, this.file); // never a half-written file
  }
}

function isRecord(b: any): b is BotRecord {
  return (
    !!b &&
    typeof b.id === "string" &&
    typeof b.name === "string" &&
    typeof b.tokenHash === "string" &&
    /^[0-9a-f]{64}$/.test(b.tokenHash) &&
    typeof b.enabled === "boolean" &&
    typeof b.createdAt === "string"
  );
}

let shared: BotStore | undefined;
/** The server's own store, on DATA_DIR. */
export function botStore(): BotStore {
  return (shared ??= new BotStore());
}

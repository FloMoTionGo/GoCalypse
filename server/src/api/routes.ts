import crypto from "crypto";
import express from "express";
import type { BotRecord } from "./bots";
import type { AuthFailures, BotLimiter } from "./limiter";
import type { OutsideGame, OutsideResult } from "../rooms/outside";
import { BOARD_SIZES, RANDOM_SIZE } from "../rooms/sizes";
import { SCORING_MODES } from "../rules/endgame";

/**
 * The HTTP API outside bots play through (tasks/2026-12-01_bot-api; API.md is its reference): JSON
 * under /api/v1, a bearer token per bot, versioned so a later shape can sit beside this one.
 *
 * What is deliberately not here:
 * - CORS. The API is for programs. A page in some browser has no business holding a bot's token, and
 *   with no Access-Control-* headers no page can read an answer or pass a preflight (index.ts mounts
 *   this before the page's own CORS headers and JSON parser for that reason).
 * - A way to make a token (tools/botToken.ts is the only one), or to list other people's seats.
 * - Items, the market or the Kata: a bot plays stones, passes and resigns.
 *
 * It is a thin skin over the room: the handlers find the table in this process (RoomDirectory) and
 * call the same room logic a socket's messages reach. Everything the room refuses comes back as
 * {error, message} with the room's own code.
 */

/** What a table (a GoRoom) offers the API. */
export interface TableHandle {
  roomId: string;
  seatOutside(bot: { id: string; name: string }): { code: string; message: string } | null;
  outsideGame(botId: string, withLegal: boolean): OutsideGame | undefined;
  outsideMove(botId: string, body: unknown): OutsideResult;
}

/** What POST /games asks of the table: a size and a scoring only when the body said so, and how many server bots. */
export interface OpenOptions {
  size?: number;
  scoring?: string;
  bots: number;
}

export interface RoomDirectory {
  table(roomId: string): TableHandle | undefined;
  /** Every table this bot sits at. */
  gamesFor(botId: string): TableHandle[];
  /** Opens a public correspondence table for the bot, or says why it may not (a refusal has a `code`, a table a `roomId`). */
  open(bot: { id: string; name: string }, options: OpenOptions): Promise<TableHandle | { code: string; message: string }>;
}

export interface BotApiDeps {
  store: { verify(token: unknown): BotRecord | undefined };
  limiter: BotLimiter;
  failures: AuthFailures;
  rooms: RoomDirectory;
  /** The address a request comes from (index.ts addressOf). */
  addressOf(req: express.Request): string;
}

/** The most a request body may be. A move is thirty bytes. */
export const BODY_LIMIT = 2048;

const NO_SEAT = "You have no seat at that table.";
const ROOM_ID = /^[\w-]{1,32}$/;

// What the room's codes are as HTTP statuses: a conflict with the state of the table is 409, a
// stone the rules refuse 422, a request that is not one 400.
const STATUS: Record<string, number> = {
  not_found: 404,
  already_seated: 409,
  table_closed: 409,
  too_many_games: 409,
  too_many_open: 409,
  river_full: 503,
  kicked: 403,
  not_started: 409,
  not_your_turn: 409,
  game_over: 409,
  illegal_move: 422,
  bad_request: 400,
};

const fail = (res: express.Response, status: number, error: string, message: string, extra: Record<string, unknown> = {}) => res.status(status).json({ error, message, ...extra });

/** The bearer token of a request, if it sent something that could be one. */
function bearer(req: express.Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string" || header.length > 200) return undefined;
  return /^Bearer ([\x21-\x7e]+)$/i.exec(header)?.[1];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a table opened over POST /games may be told: how big (a lobby size or "?"), how it counts, how many server bots sit beside the bot. */
const OPEN_KEYS = ["size", "scoring", "bots"];
const OPEN_BOTS_MAX = 2; // one seat stays free for a visitor, and the bot has one of the four

/** The options a POST /games body asks for, or a sentence saying what is wrong with it. No body at all is {}. */
function openOptions(body: unknown): OpenOptions | string {
  if (body !== undefined && !isObject(body)) return 'The body must be a JSON object such as {"bots": 2}, or no body at all.';
  const asked: Record<string, unknown> = body ?? {};
  for (const key of Object.keys(asked)) {
    if (!OPEN_KEYS.includes(key)) return `Unknown key "${key.slice(0, 20)}": a table takes ${OPEN_KEYS.join(", ")} only.`;
  }
  const { size, scoring, bots } = asked;
  if (size !== undefined && size !== "?" && !(typeof size === "number" && BOARD_SIZES.includes(size))) {
    return `size must be one of ${BOARD_SIZES.join(", ")}, or "?" for a board of 14 to 18 lines the server draws.`;
  }
  if (scoring !== undefined && !(typeof scoring === "string" && (SCORING_MODES as readonly string[]).includes(scoring))) return `scoring must be one of ${SCORING_MODES.join(", ")}.`;
  if (bots !== undefined && !(typeof bots === "number" && Number.isInteger(bots) && bots >= 0 && bots <= OPEN_BOTS_MAX)) {
    return `bots must be a whole number from 0 to ${OPEN_BOTS_MAX}: one seat stays free for a visitor.`;
  }
  // "?" is the lobby's ? table: the room is asked for RANDOM_SIZE, draws its board, and sits in the ? quick-join pool.
  return { ...(size !== undefined ? { size: size === "?" ? RANDOM_SIZE : (size as number) } : {}), ...(scoring !== undefined ? { scoring: scoring as string } : {}), bots: (bots as number | undefined) ?? OPEN_BOTS_MAX };
}

/** An If-None-Match header against an ETag: any one of its tags, weak or strong, or "*". */
function matches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((t) => {
    const tag = t.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

export function botApi(deps: BotApiDeps): express.Router {
  const { store, limiter, failures, rooms } = deps;
  const router = express.Router();

  router.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    next();
  });

  // Who is calling, and whether this call is within their minute. A token that is missing, wrong,
  // another kind or disabled gets one and the same answer.
  router.use((req, res, next) => {
    const bot = store.verify(bearer(req));
    if (!bot) {
      if (!failures.allow(deps.addressOf(req))) return fail(res.set("Retry-After", "3"), 429, "rate_limited", "Too many calls with a token that is not accepted: wait a few seconds.");
      return fail(res.set("WWW-Authenticate", 'Bearer realm="gocalypse-bots"'), 401, "unauthorized", "Send a bot's token as: Authorization: Bearer <token>.");
    }
    const taken = limiter.take(bot.id);
    res.set("X-RateLimit-Limit", String(limiter.limit));
    if (!taken.ok) {
      res.set({ "X-RateLimit-Remaining": "0", "Retry-After": String(taken.retryAfter) });
      return fail(res, 429, "rate_limited", `At most ${limiter.limit} calls a minute: wait ${taken.retryAfter} second(s).`);
    }
    res.set("X-RateLimit-Remaining", String(taken.remaining));
    res.locals.bot = bot;
    next();
  });

  // A JSON body, in at most BODY_LIMIT bytes, or none at all.
  const parse = express.json({ limit: BODY_LIMIT, strict: true, type: "application/json" });
  const readBody: express.RequestHandler = (req, res, next) => {
    const length = Number(req.headers["content-length"] ?? 0);
    if (length > BODY_LIMIT) return fail(res, 413, "too_large", `A request body is at most ${BODY_LIMIT} bytes.`);
    const has = length > 0 || req.headers["transfer-encoding"] !== undefined;
    if (has && !req.is("application/json")) return fail(res, 415, "unsupported_media_type", "Send the body as Content-Type: application/json.");
    parse(req, res, (err) => {
      if (err) return next(err);
      if (!has) req.body = undefined;
      next();
    });
  };

  const botOf = (res: express.Response): BotRecord => res.locals.bot;
  /** `fn`, with whatever it throws handed to the error handler rather than left to take the request down. */
  const guarded = (fn: (req: express.Request, res: express.Response) => void): express.RequestHandler => (req, res, next) => {
    try {
      fn(req, res);
    } catch (err) {
      next(err);
    }
  };
  /** The same for a handler that waits on something: what it rejects with goes to the error handler too. */
  const guardedAsync = (fn: (req: express.Request, res: express.Response) => Promise<void>): express.RequestHandler => (req, res, next) => {
    fn(req, res).catch(next);
  };
  const roomIdOf = (req: express.Request) => (ROOM_ID.test(req.params.id) ? req.params.id : undefined);
  const flag = (value: unknown): boolean | undefined => (value === "true" ? true : value === "false" ? false : undefined);
  const badFlag = (value: unknown) => value !== undefined && value !== "true" && value !== "false";

  router.get(
    "/me",
    guarded((_req, res) => {
      const bot = botOf(res);
      res.json({ name: bot.name, callsPerMinute: limiter.limit, games: rooms.gamesFor(bot.id).length });
    })
  );

  router.get(
    "/games",
    guarded((req, res) => {
      const bot = botOf(res);
      if (badFlag(req.query.awaitingMe)) return void fail(res, 400, "bad_request", "awaitingMe must be true or false.");
      const awaiting = flag(req.query.awaitingMe) === true;
      const list = [];
      for (const table of rooms.gamesFor(bot.id)) {
        const g = table.outsideGame(bot.id, false);
        if (!g) continue;
        if (awaiting && !(g.status === "playing" && g.yourTurn)) continue;
        list.push({ id: g.id, status: g.status, size: g.size, scoring: g.scoring, pace: g.pace, opened: g.opened, yourTurn: g.yourTurn, turnCount: g.turnCount, you: g.you, lastEvent: g.lastEvent });
      }
      res.json(list);
    })
  );

  // A table of the bot's own: public correspondence, the bot and up to two server bots seated, a seat free
  // for a visitor who finds it on the home screen (rooms/GoRoom.ts seatOutsideHost).
  router.post(
    "/games",
    readBody,
    guardedAsync(async (req, res) => {
      const bot = botOf(res);
      const options = openOptions(req.body);
      if (typeof options === "string") return void fail(res, 400, "bad_request", options);
      const opened = await rooms.open({ id: bot.id, name: bot.name }, options);
      if (!("roomId" in opened)) return void fail(res, STATUS[opened.code] ?? 409, opened.code, opened.message);
      const game = opened.outsideGame(bot.id, true);
      if (!game) throw new Error(`the bot opened ${opened.roomId} and has no seat there`);
      res.status(201).json(game);
    })
  );

  router.get(
    "/games/:id",
    guarded((req, res) => {
      const bot = botOf(res);
      if (badFlag(req.query.legal)) return void fail(res, 400, "bad_request", "legal must be true or false.");
      const id = roomIdOf(req);
      const game = id ? rooms.table(id)?.outsideGame(bot.id, flag(req.query.legal) !== false) : undefined;
      if (!game) return void fail(res, 404, "not_found", NO_SEAT);
      const body = JSON.stringify(game);
      const etag = `"${crypto.createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
      res.set({ ETag: etag, "Cache-Control": "private, no-cache" });
      if (matches(req.headers["if-none-match"], etag)) return void res.status(304).end();
      res.type("application/json").send(body);
    })
  );

  router.post(
    "/games/:id/join",
    readBody,
    guarded((req, res) => {
      const bot = botOf(res);
      if (req.body !== undefined && !(isObject(req.body) && Object.keys(req.body).length === 0)) {
        return void fail(res, 400, "bad_request", "Joining takes no body: the seat is the token's bot's, named as it is.");
      }
      const id = roomIdOf(req);
      const table = id ? rooms.table(id) : undefined;
      if (!table) return void fail(res, 404, "not_found", "There is no such table.");
      const refused = table.seatOutside({ id: bot.id, name: bot.name });
      if (refused) return void fail(res, STATUS[refused.code] ?? 409, refused.code, refused.message);
      const game = table.outsideGame(bot.id, true);
      if (!game) throw new Error(`the bot sat down at ${table.roomId} and has no seat there`);
      res.status(201).json(game);
    })
  );

  router.post(
    "/games/:id/moves",
    readBody,
    guarded((req, res) => {
      const bot = botOf(res);
      const id = roomIdOf(req);
      const table = id ? rooms.table(id) : undefined;
      if (!table) return void fail(res, 404, "not_found", NO_SEAT);
      if (!isObject(req.body)) return void fail(res, 400, "bad_request", 'The body must be a JSON object such as {"action": "pass"}.');
      const result = table.outsideMove(bot.id, req.body);
      if (!result.ok) {
        return void fail(res, STATUS[result.code] ?? 400, result.code, result.message, result.reason ? { reason: result.reason } : {});
      }
      res.json({ ok: true, game: table.outsideGame(bot.id, true) ?? null });
    })
  );

  // The paths that exist, asked the wrong way, and the paths that do not.
  const only = (allow: string): express.RequestHandler => (_req, res) => void fail(res.set("Allow", allow), 405, "method_not_allowed", `That path answers ${allow} only.`);
  router.all("/me", only("GET, HEAD"));
  router.all("/games", only("GET, HEAD, POST"));
  router.all("/games/:id", only("GET, HEAD"));
  router.all("/games/:id/join", only("POST"));
  router.all("/games/:id/moves", only("POST"));
  router.use((_req, res) => void fail(res, 404, "not_found", "There is no such route."));

  // Whatever went wrong, in plain words. Body-parser's errors say what was wrong with the request;
  // anything else is ours, kept in the log (never a token: none is ever logged) and not sent out.
  router.use((err: { status?: number; type?: string } & Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.status === 413) return void fail(res, 413, "too_large", `A request body is at most ${BODY_LIMIT} bytes.`);
    if (err.status === 415) return void fail(res, 415, "unsupported_media_type", "Send the body as Content-Type: application/json, in UTF-8.");
    if (err.status === 400) return void fail(res, 400, "bad_json", "The body is not a JSON object.");
    console.error(`bot api: ${req.method} ${req.path} failed:`, err);
    fail(res, 500, "server_error", "The server could not do that just now. Try again in a moment.");
  });

  return router;
}

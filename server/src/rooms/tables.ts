import { SCORING_MODES, ScoringMode, scoringModeOf } from "../rules/endgame";
import { BOARD_SIZES, RANDOM_SIZE, isRandomSize } from "./sizes";

/**
 * Who is waiting (GET /tables, index.ts): the home screen says "2 waiting at
 * 13x13, Japanese scoring" before anyone clicks Play, instead of leaving a first
 * visit to find out at "Waiting for players (1/4)". Built from the matchmaker's
 * room listings: `clients` counts the people (bots hold seats without sockets,
 * and countBotSeats lowers maxClients for them), `size` and `scoring` are the
 * filter options the table was created with
 * (gameServer.define(...).filterBy(["size", "scoring"])), so they name the pool
 * a quick join looks in, and the people waiting are counted per pool.
 */

export type TableListing = {
  roomId?: string;
  clients: number;
  maxClients: number;
  locked: boolean;
  private?: boolean;
  size?: unknown;
  scoring?: unknown;
  createdAt?: unknown;
  metadata?: { seats?: unknown; size?: unknown };
};

export type TableSummary = { size: number; scoring: ScoringMode; waiting: number; tables: number };

/**
 * Who sits where at a waiting table, by colour (seat i is colour i + 1): "p"
 * for a person, "bot:<recruit id>" for a bot, null for a free seat. GoRoom
 * publishes it as its listing's metadata. Never a name: the home screen is public.
 */
export type Seat = "p" | `bot:${string}` | null;
export type Lobby = { roomId: string; size: number; scoring: ScoringMode; seats: Seat[] };
/** A table whose game just started: its islet only sinks, so its scoring isn't told again. */
export type StartedLobby = { roomId: string; size: number; seats: Seat[]; at: number };

const DEFAULT_SIZE = 13;
const MAX_LOBBIES = 24; // more than any river has slots for; the home screen shows the nearest
const SEAT = /^(p|bot:[a-z]{1,16})$/;

/**
 * The table's pool: the board size it was asked with, RANDOM_SIZE for a "?" table, or null for one the
 * home screen can't offer.
 */
function sizeOf(room: TableListing): number | null {
  const size = room.size === undefined ? DEFAULT_SIZE : room.size;
  return typeof size === "number" && (size === RANDOM_SIZE || BOARD_SIZES.includes(size)) ? size : null;
}

/** The lines on the table's board: its pool's size, or what a "?" table drew (null until it has said so). */
function linesOf(room: TableListing): number | null {
  const size = sizeOf(room);
  if (size !== RANDOM_SIZE) return size;
  const drawn = room.metadata?.size;
  return isRandomSize(drawn) ? (drawn as number) : null;
}

/** How the table counts: the mode it was asked for, and GoCalypse for none or a strange one, as its room plays (GoRoom onCreate). */
const scoringOf = (room: TableListing): ScoringMode => scoringModeOf(room.scoring);

/** A public table with a person waiting and a seat free. */
function open(room: TableListing): boolean {
  return !room.locked && !room.private && room.clients > 0 && room.clients < room.maxClients;
}

/**
 * The open tables counted per quick-join pool, board size and scoring mode ("?" tables together,
 * as RANDOM_SIZE): smallest board first, then GoCalypse, Japanese, Chinese. `people` counts a table's.
 */
function summarize(listings: TableListing[], isOpen: (room: TableListing) => boolean, people: (room: TableListing) => number): TableSummary[] {
  const byPool = new Map<string, TableSummary>();
  for (const room of listings) {
    if (!isOpen(room)) continue;
    const size = sizeOf(room);
    if (size === null) continue;
    const scoring = scoringOf(room);
    const pool = `${size}/${scoring}`;
    const entry = byPool.get(pool) ?? { size, scoring, waiting: 0, tables: 0 };
    entry.waiting += people(room);
    entry.tables += 1;
    byPool.set(pool, entry);
  }
  return Array.from(byPool.values()).sort((a, b) => a.size - b.size || SCORING_MODES.indexOf(a.scoring) - SCORING_MODES.indexOf(b.scoring));
}

/** Public tables with a person waiting and a seat free, counted per pool: `waiting` is the people connected. */
export function summarizeTables(listings: TableListing[]): TableSummary[] {
  return summarize(listings, open, (room) => room.clients);
}

/** The seats a room published, or, when they are missing or malformed, its people in the first seats. */
function seatsOf(room: TableListing): Seat[] {
  const seats = room.metadata?.seats;
  if (Array.isArray(seats) && seats.length === 4 && seats.every((s) => s === null || (typeof s === "string" && SEAT.test(s)))) {
    return seats as Seat[];
  }
  return [0, 1, 2, 3].map((i) => (i < room.clients ? "p" : null));
}

const createdAt = (room: TableListing) => {
  const t = room.createdAt instanceof Date ? room.createdAt.getTime() : Date.parse(String(room.createdAt));
  return Number.isFinite(t) ? t : 0;
};

/** The open tables one by one, each with its seats and scoring, for the islets: oldest first, at most MAX_LOBBIES. */
function lobbies(listings: TableListing[], isOpen: (room: TableListing) => boolean): Lobby[] {
  return listings
    .filter((room) => isOpen(room) && linesOf(room) !== null && typeof room.roomId === "string")
    .sort((a, b) => createdAt(a) - createdAt(b) || String(a.roomId).localeCompare(String(b.roomId)))
    .slice(0, MAX_LOBBIES)
    .map((room) => ({ roomId: room.roomId!, size: linesOf(room)!, scoring: scoringOf(room), seats: seatsOf(room) }));
}

/** Every open lobby with its seats and scoring, for the home screen's islets: oldest first, at most MAX_LOBBIES. */
export function listTables(listings: TableListing[]): Lobby[] {
  return lobbies(listings, open);
}

/**
 * A public correspondence table with a person's seat taken, or an outside bot's that opened it (POST
 * /api/v1/games: a visitor is who it waits for), and a seat free: judged by its seats, since nobody need be
 * connected to it.
 */
function openSlow(room: TableListing): boolean {
  const seats = seatsOf(room);
  return !room.locked && !room.private && seats.some(waits) && seats.includes(null);
}

/** A seat that is somebody waiting at a table: a person, or an outside bot (a program has no socket, and waits all the same). */
const waits = (s: Seat) => s === "p" || s === "bot:outside";

/** Correspondence tables gathering players, counted per pool: `waiting` is who is seated, connected or not, an outside bot too. */
export function summarizeSlowTables(listings: TableListing[]): TableSummary[] {
  return summarize(listings, openSlow, (room) => seatsOf(room).filter(waits).length);
}

/** Every correspondence table gathering players, with its seats and scoring: oldest first, at most MAX_LOBBIES. */
export function listSlowTables(listings: TableListing[]): Lobby[] {
  return lobbies(listings, openSlow);
}

/**
 * A private table for its invitation link (GET /tables?invite=<roomId>): the one waiting private
 * table with that id and a seat free, marked private, or none. Its id is the secret, so asking
 * for another id shows nothing; it is never counted or listed for anyone else.
 */
export function inviteListing(listings: TableListing[], roomId: unknown): (Lobby & { private: true })[] {
  if (typeof roomId !== "string" || !roomId) return [];
  const room = listings.find((r) => r.roomId === roomId && r.private === true);
  if (!room || room.locked || room.clients >= room.maxClients) return [];
  const size = linesOf(room); // the lines on its board, a "?" table's drawn size included
  if (size === null) return [];
  return [{ roomId, size, scoring: scoringOf(room), seats: seatsOf(room), private: true }];
}

/**
 * Tables whose game just started, for a few seconds: a lobby leaves the
 * listing when it locks, and also when its last person leaves. The home
 * screen polls, so this is how it tells the two apart (its islet sinks with
 * lanterns, not quietly) even when a table fills between two polls.
 */
export class StartedTables {
  static readonly KEEP_MS = 15_000;
  private entries: StartedLobby[] = [];

  record(lobby: Omit<StartedLobby, "at">, now = Date.now()) {
    this.entries = this.list(now).filter((e) => e.roomId !== lobby.roomId);
    this.entries.push({ roomId: lobby.roomId, size: lobby.size, seats: [...lobby.seats], at: now });
    if (this.entries.length > MAX_LOBBIES) this.entries.shift();
  }

  list(now = Date.now()): StartedLobby[] {
    return this.entries.filter((e) => now - e.at <= StartedTables.KEEP_MS);
  }
}

/** The server's one record of just-started tables (GoRoom.startGame writes, GET /tables reads). */
export const startedTables = new StartedTables();

/**
 * The size and scoring of a table a bot opens (POST /api/v1/games): what it named, and for the rest a draw,
 * each as likely as the next. The sizes are the lobby's, its "?" table included.
 */
export function botTableSettings(asked: { size?: number; scoring?: string }, rnd: () => number = Math.random): { size: number; scoring: string } {
  const draw = <T>(list: readonly T[]) => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))];
  return { size: asked.size ?? draw([...BOARD_SIZES, RANDOM_SIZE]), scoring: asked.scoring ?? draw(SCORING_MODES) };
}

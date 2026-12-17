import { AuthContext, Client, Delayed, ErrorCode, Room, ServerError } from "colyseus";
import { ArraySchema, StateView } from "@colyseus/schema";
import { API_SESSION, BOT_SESSION, BoardEffect, CreatureState, GoState, HaikuPoint, LogEntry, MarketItem, OPEN_SESSION, openSeated, outsideSeated, PlayerState } from "../state/GoState";
import { randomBytes } from "crypto";
import { randomGuestName, sanitizeName } from "../util/usernames";
import { addressLimits, MessageBudget } from "../util/limits";
import { clientIp } from "../util/net";
import { notices } from "../mail/notices";
import { Seat, startedTables } from "./tables";
import { Legal, LegalStones, MoveRefusal, OutsideCode, OutsideGame, OutsideRefusal, OutsideResult, outsideView, parseAction, REFUSAL_WORDS } from "./outside";
import { BOARD_SIZES, RANDOM_SIZE, isPureGo, randomSize, kickRounds } from "./sizes";
import { deleteSnapshot, restoreState, saveSnapshot, Snapshot, takeRestore } from "../state/persist";
import { GameRecorder, Outcome } from "../history/recorder";
import { historyStore, minReplayTurns, noiseOf, tooShort } from "../history/store";
import { heatmap } from "../history/heatmap";
import { HAIKU, HAIKU_LATE_FIREFLIES, haikuCardId, haikuOfCard, isHaikuCard, pickHaikuPoints } from "../rules/haiku";
import {
  applyCaptures,
  axisOf,
  Captured,
  captureSlot,
  CAPTURES_GREY,
  isTwin,
  twinCode,
  viewsOf,
  boardIndex,
  DRIFTWOOD,
  findGroup,
  GREY_STONE,
  isOnBoard,
  isPlayerStone,
  isSuicide,
  ownerOf,
  stoneCode,
  StoneView,
  viewValue,
  prisonerAxis,
} from "../rules/goRules";
import { countGame, ScoringMode, scoringModeOf } from "../rules/endgame";
import {
  CARD_BASE,
  CARD_CELLS,
  CARD_EMPTY,
  CARD_PATTERN,
  cardLandings,
  landCard,
  cardStones,
  cellFor,
  newCard,
  nextStoneCost,
  STONE_CARD,
  STONE_CARD_NAME,
} from "../rules/stoneCard";
import { KoWatch, PositionHistory } from "../rules/ko";
import { seedStep } from "../rules/seed";
import {
  alwaysStocked,
  copiesBought,
  fairShare,
  getPowerup,
  haikuPower,
  stallCopies,
  stallRefusal,
  tonightsStalls,
} from "../powerups/definitions";
import { EffectKind, PowerupContext, PowerupDefinition } from "../powerups/types";
import {
  BOT_NAMES,
  BotAction,
  BotView,
  chooseAction,
  chooseBuy,
  chooseCardUpgrade,
  chooseFree,
  DRIFTER_ID,
  PendingAction,
  randomStyle,
  rankMoves,
  RECRUIT_IDS,
  recruitStyle,
  Rng,
  startAction,
  Style,
  styleFor,
  temperamentFor,
  temperamentId,
} from "../bots";
import {
  FIRE_ROUNDS,
  isRollTurn,
  isStormRoll,
  pickStrikes,
  stormStrikes,
  rollDie,
  STORM_EVERY_TURNS,
  stormChance,
  stormLevel,
} from "../rules/storm";
import {
  creatureReach,
  creatureRisesOn,
  CREATURE_KINDS,
  CreatureKind,
  nearerCreature,
  pickKind,
  pickSpot,
  RIVER_EVERY_TURNS,
  rollRiverDie,
  spotFacing,
  takes,
  timerTurns,
} from "../rules/river";

interface JoinOptions {
  name?: string;
  playerKey?: string; // secret the browser tab keeps, to win its seat back after a disconnect or restart
}

interface MoveMessage {
  x: number;
  y: number;
  axis?: StoneView; // left click -> "base" (default), right click -> "pattern"
}

interface UsePowerupMessage {
  id: string;
  target?: { x: number; y: number };
  target2?: { x: number; y: number }; // second point, for items that take two (Ferry)
  axis?: StoneView; // Seedling: right click plants a seed that grows the pattern stone
  axis2?: StoneView; // the 木 haiku at level 3: the second seed's, from its own click (absent: the same as axis)
}

interface BuyMessage {
  id: string;
}

interface UpgradeCardMessage {
  cell: number; // 0..8, row by row
  axis?: StoneView; // which of the player's two colours the new stone shows
}

interface CardCellMessage {
  cell: number; // 0..8, row by row: a point of the card that holds a stone
  axis?: StoneView; // flip: the colour to switch to; remove: the colour the stone must show
}

interface AddBotsMessage {
  ids?: unknown; // recruit ids from bots/styles.ts, at most 3
}

export const BOARD_SIZE = 13; // the default table
export { BOARD_SIZES }; // the tables one may ask for (rooms/sizes.ts)

/**
 * The board size a create asked for, if it is one of BOARD_SIZES; RANDOM_SIZE (the lobby's "?") draws one of
 * 14 to 18; any other value is 13x13 (never trust client input).
 */
function boardSizeOf(asked: unknown): number {
  if (asked === RANDOM_SIZE) return randomSize();
  return typeof asked === "number" && BOARD_SIZES.includes(asked) ? asked : BOARD_SIZE;
}
const MAX_PLAYERS = 4;
// Later seats move later, so they start with fireflies: SEAT_BONUS per place in the
// turn order (0, 5, 10, 15). Under the cheapest item's price, so no one shops on it alone.
export const SEAT_BONUS = 5;
const MAX_BOTS = 3; // bots a table may be given in all, from any mix of kinds
const SHOP_AFTER_MOVES = 5;
const FIREFLIES_PER_MOVE = 3;
const FIREFLIES_PER_CAPTURE = 5;
const CONSOLATION_PER_STONE = 3; // paid to the owner of a stone the storm burnt or a river creature took

/** ", smothered 3 gray stones (no points)" for the stones of a colour the player holds that its stone took, or "". */
function smotheredNews(captured: Captured[], player: number): string {
  const byLook = new Map<string, number>();
  for (const c of captured) {
    if (prisonerAxis(player, c) !== null) continue;
    const look = viewValue(c.view, c.color) ?? "";
    byLook.set(look, (byLook.get(look) ?? 0) + 1);
  }
  const parts = Array.from(byLook, ([look, n]) => `${n} ${look} stone${n === 1 ? "" : "s"}`);
  return parts.length ? `, smothered ${parts.join(" and ")} (no points)` : "";
}
const HAND_LIMIT = 5; // cards a player may hold at once, the Stone Card included
const FESTIVAL_BUSY_MS = 36_000; // a Lantern Festival's length on the page (web/pixelScene.js FESTIVAL_SECONDS), and a little over
const DEBUG_STORM_EVERY_TURNS = 6; // debug rooms roll far more often, so storms can be watched
const DEBUG_RIVER_EVERY_TURNS = 2; // and the river's D6 too, so the crab, the spirit and the Bait can be tried
// Bots are only ever seated on request (the welcome screen's "add bots"), or to
// take over a seat whose player is gone for good (ideas.md D-G8).
// Every bot move at a table takes the same ten seconds, with no spread and no "thinking" cue
// (the inbox of 2026-12-13, D3): with three bots that is about 30 s between a person's turns, long enough to
// follow the game. The debug table keeps its quick bots (0.7 to 1.4 s), and a test server sets BOT_THINK_MS.
const BOT_MOVE_MS = 10_000;
// GoState.botPace: the table's creator may switch the wait off (handleSetBotPace); "think" is the BOT_MOVE_MS.
const BOT_PACE_THINK = "think";
const BOT_PACE_INSTANT = "instant";
const DEBUG_BOT_THINK_MIN_MS = 700;
const DEBUG_BOT_THINK_SPREAD_MS = 700;

/** BOT_THINK_MS, the pause a test server gives every bot (tests/lib/harness.mjs); empty, negative or no number counts as unset. */
function botThinkOverride(): number | null {
  const raw = process.env.BOT_THINK_MS;
  if (raw === undefined || raw.trim() === "") return null;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
// A bot that reads ahead (bots/reading.ts) plays some hundred random games per
// turn: tens of milliseconds, which in one go would hold up every table on the
// server. So a room takes the reading in slices and lets everything else run
// in between. A playout costs about as much as the board has points, so a slice
// is this many points' worth of playouts, about four milliseconds on any board.
const READING_SLICE_POINTS = 6000;

/** How many playouts one slice of a bot's reading runs on a board of this size. */
export function readingSlice(size: number): number {
  return Math.max(1, Math.floor(READING_SLICE_POINTS / (size * size)));
}
// How often a changed game is written to disk (state/persist.ts). Nothing is
// serialised while `dirty` is false, so an idle table costs the timer alone.
const SAVE_EVERY_MS = 1000;
// After a restart nobody is connected. Seats not claimed back within this long
// are handed to lantern keepers, as for a player who drops mid-game.
const RESTORE_GRACE_MS = 120_000;
// The close code for a socket whose seat was taken up on another socket with the same key
// (web/main.js: "open in another tab").
export const TAKEN_ELSEWHERE = 4100;
// Correspondence tables (tasks/2026-11-28_lobby_modes/PROPOSAL.md section 4) are a room name of
// their own, not an option: the matchmaker ignores a filter a client leaves out, so a quick join
// from a page that knows nothing of the pace would otherwise sit down at one.
export const CORRESPONDENCE_ROOM = "go_corr";
// A correspondence table nobody has moved at for this long closes itself: with no deadline per
// move, this and "give up the seat" are the only ways out of a table somebody abandoned.
export const CORRESPONDENCE_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const IDLE_CHECK_EVERY_MS = 60 * 60 * 1000;
// The catch-up log never holds more lines than this, whatever happened within its two rounds.
const CATCH_UP_LINES = 24;
// Correspondence seats one browser's key may hold at once: each keeps a table in memory for weeks.
export const CORRESPONDENCE_SEATS_PER_KEY = 8;
// A correspondence table gathers its players over days, not minutes; one that has not filled by then closes.
export const CORRESPONDENCE_FILL_MS = 3 * 24 * 60 * 60 * 1000;
// A correspondence table stays this long after its game has ended, so a player who was away
// finds the result (the user's word, 2026-11-28).
export const CORRESPONDENCE_RESULT_MS = 3 * 24 * 60 * 60 * 1000;
// A correspondence table with no person's seat at all (its opener never arrived) is closed after this long.
const UNCLAIMED_TABLE_MS = 60_000;
// Correspondence tables stay in memory between visits, so the server holds only so many at once.
export const CORRESPONDENCE_TABLES_MAX = 200;
// Tables one outside bot may have waiting for a visitor at once (POST /api/v1/games): each is an islet on the
// home screen, and the river only has room for so many.
export const OUTSIDE_OPEN_TABLES_MAX = 4;
// Server bots an outside bot may have seated beside it at a table it opens: one seat stays free for a visitor.
const OUTSIDE_HOST_BOTS_MAX = MAX_PLAYERS - 2;
let slowTables = 0;

/** How many correspondence tables are open, waiting or under way. */
export function correspondenceTables(): number {
  return slowTables;
}

// Every human seat's secret -> the rooms it sits at, kept by the rooms (keepKey, dropKey,
// onDispose), so /rejoin finds a returning player's table in one step. One browser's secret may
// sit at several tables at once (tasks/2026-11-28_lobby_modes, seats per key).
const roomsByKey = new Map<string, Set<GoRoom>>();

/**
 * The room whose game under way this secret holds a seat at: the one with `roomId` when it is
 * given, otherwise the one it sat down at last.
 */
export function findRoomForKey(key: string, roomId?: string): GoRoom | undefined {
  const rooms = Array.from(roomsByKey.get(key) ?? []).filter((room) => room.seatFor(key));
  if (roomId !== undefined) return rooms.find((room) => room.roomId === roomId);
  return rooms[rooms.length - 1];
}

/** One game a secret sits at, as the home screen's "Your tables" lists it (POST /my-tables). */
export interface KeyTable {
  roomId: string;
  size: number;
  scoring: string;
  private: boolean;
  pace: string; // "live" | "correspondence"
  waiting: boolean; // a correspondence table still gathering its players
  finished: boolean; // a correspondence game that is over, its table kept for the result
  seated: number; // seats taken, bots included
  turn: string; // the name of the seat on turn; none while waiting
  yourTurn: boolean;
  turnOutside?: true; // only when the seat on turn is an outside bot's (the HTTP API), which the home screen names as one
  turnOpen?: true; // only when the seat on turn is open: the game waits for a new player
  you: string; // the name of this secret's seat
}

/**
 * Every game under way this secret holds a seat at, and every correspondence table it sits at that
 * is still waiting or shows a finished game's result, in the order it sat down.
 */
export function tablesForKey(key: string): KeyTable[] {
  if (!key) return [];
  const out: KeyTable[] = [];
  for (const room of roomsByKey.get(key) ?? []) {
    const seat = room.seatFor(key);
    if (seat) out.push(room.tableFor(seat));
  }
  return out;
}

/**
 * The table a secret sits at, as the e-mail notice routes need it (mail/routes.ts): the board size and
 * scoring of a correspondence table that is waiting or under way, or null for anything else.
 */
export function mailSeatFor(key: string, roomId: string): { size: number; scoring: string } | null {
  const room = findRoomForKey(key, roomId);
  if (!room || room.state.pace !== "correspondence" || room.state.status === "finished") return null;
  return { size: room.state.size, scoring: room.state.scoring };
}

/** How many seats' secrets the index holds (the tests). */
export function keysIndexed(): number {
  return roomsByKey.size;
}

/** Takes one room off a secret's list, and the secret out of the index once it sits nowhere. */
function unindexKey(key: string, room: GoRoom) {
  const rooms = roomsByKey.get(key);
  if (!rooms) return;
  rooms.delete(room);
  if (rooms.size === 0) roomsByKey.delete(key);
}

function cleanKey(value: unknown): string {
  // The keys of outside bots' seats (GoRoom.seatOutside) are never a browser's: whatever a page sends, it opens none of them.
  return typeof value === "string" && !value.startsWith(API_SESSION) ? value.slice(0, 64) : "";
}

/** The seat key of an outside bot's seat: kept with the seat, indexed like any key, and never one a browser can send. */
const outsideKey = (botId: string) => `${API_SESSION}${botId}`;

/** A seat a person holds: not a server bot, a lantern keeper, an outside bot (which is nobody to watch the table) or an open seat. */
const isPerson = (p: PlayerState) => !p.bot && !outsideSeated(p) && !openSeated(p);

/** Every table this outside bot sits at, waiting, under way or showing its result, in the order it sat down. */
export function gamesForOutsideBot(botId: string): { room: GoRoom; seat: PlayerState }[] {
  const out: { room: GoRoom; seat: PlayerState }[] = [];
  for (const room of roomsByKey.get(outsideKey(botId)) ?? []) {
    const seat = room.outsideSeatFor(botId);
    if (seat) out.push({ room, seat });
  }
  return out;
}

/**
 * Whether this outside bot may open another table of its own (POST /api/v1/games), as the answer it would
 * get, or null when it may. It sits at eight unfinished games at the most, tables it opened included, and
 * keeps four of its own waiting for a visitor: each is an islet on the home screen.
 */
export function outsideOpenRefusal(botId: string): { code: OutsideCode; message: string } | null {
  const mine = gamesForOutsideBot(botId).filter((g) => g.room.state.status !== "finished");
  if (mine.length >= CORRESPONDENCE_SEATS_PER_KEY) {
    return { code: "too_many_games", message: `You already sit at ${CORRESPONDENCE_SEATS_PER_KEY} correspondence games. Finish one, or resign a seat, first.` };
  }
  const waiting = mine.filter((g) => g.room.hostedByBot && g.room.state.status === "waiting").length;
  if (waiting >= OUTSIDE_OPEN_TABLES_MAX) {
    return { code: "too_many_open", message: `You already have ${OUTSIDE_OPEN_TABLES_MAX} tables of your own waiting for a visitor. Wait for one to fill, or resign a seat, first.` };
  }
  return null;
}

/** Why a stone may not go on a point, or what landing it there would do (GoRoom.judgeMove). */
type MoveJudgement =
  | { refusal: { reason: MoveRefusal; message: string } }
  | { refusal?: undefined; idx: number; code: number; rawBoard: number[]; captured: Captured[]; lily: number; seed: BoardEffect | undefined };

// The client appends exactly " (bot)" / " (you)" (main.js renderPlayers); a
// human choosing a name ending the same way, or a bot's own name, would show
// as a bot or as another player's own seat on their screen (findings.md).
const FAKE_TAG = /\s*\((?:bot|you)\)\s*$/i;

function looksLikeBot(name: string): boolean {
  return FAKE_TAG.test(name) || BOT_NAMES.some((n) => n.toLowerCase() === name.toLowerCase());
}

/** Makes `list` equal to `want`, touching only the entries that differ. */
function syncNumbers(list: ArraySchema<number>, want: number[]) {
  while (list.length > want.length) list.pop();
  want.forEach((v, i) => {
    if (i >= list.length) list.push(v);
    else if (list[i] !== v) list[i] = v;
  });
}

export class GoRoom extends Room<GoState> {
  maxClients = MAX_PLAYERS;
  // Not taken from create options on purpose: Colyseus merges client-supplied
  // options into those, so a client could grant itself fireflies (or weather).
  protected startingFireflies = 0;
  protected shopAfterMoves = SHOP_AFTER_MOVES;
  protected stormEvery = STORM_EVERY_TURNS;
  protected riverEvery = RIVER_EVERY_TURNS;
  // The river's dice (its D6, the creature, the spot and the crab's pick). Tests script it.
  protected riverRandom: () => number = Math.random;
  private botTimer?: Delayed;
  /** The bot turn whose reading is under way, if one is: whose it is, and a flag that drops it. */
  private botReading?: { turn: number; playerIndex: number; dropped: boolean };
  private botStyles = new Map<string, Style>();
  // player color -> the styleFor id of the bot on that seat, saved with the game so a restore seats the same bot.
  private botIds = new Map<number, string>();
  private seatKeys = new Map<number, string>(); // player color -> that player's secret; see state/persist.ts
  private lastSaved = "";
  // Whether anything may have changed since the last save: set wherever a
  // message, a join, a leave, a bot or a timer gets at the game, cleared by
  // saveSnapshot. Set liberally -- a refused move marks it too -- because a
  // path missed here would be a game lost on the next restart.
  private dirty = true;
  private saveTimer?: Delayed;
  private shuttingDown = false;
  // Every board position so far, for the ko rule (rules/ko.ts).
  private positions = new PositionHistory();
  // The storm and river rolls this table has at any size but 9x9 (pure Go turns both off): kept, so a table the host
  // sets back from 9x9 gets them again (configure). Read at onCreate, after the debug room has set its own.
  private stormBase = 0;
  private riverBase = 0;
  // And every ko taken in the last round, held shut until its taker's next turn.
  private kos = new KoWatch(BOARD_SIZE);
  // Seeded per room, so two tables never play out the same. Tests drive the
  // bot functions directly with a seed of their own.
  private rng = new Rng((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  // The game's record for replays (history/), from the start of play; none with HISTORY=off.
  private recorder?: GameRecorder;
  // Stones taken in the storm's grey, by their real slot in PlayerState.captures: kept off the
  // state every client is sent, and moved out of the grey when the storm lifts (findings B5).
  private stormCaptures: { color: number; slot: number }[] = [];
  // What each client may send per second (util/limits.ts): past it, messages are dropped.
  private budget = new MessageBudget();
  // When the last turn was taken (a correspondence table's 30 days run from here); saved with the game.
  private movedAt = Date.now();
  // When the table was opened (a waiting correspondence table's three days run from here); saved with it.
  private openedAt = Date.now();
  private countedSlow = false; // whether this room is in slowTables
  // Opened by an outside bot (seatOutsideHost): until a visitor comes, the bot's seat is what holds the table.
  hostedByBot = false;
  // The outside bots the table's creator sent away (handleKickOutside), by bot id: none of them sits down here again. Saved with the table.
  private kickedBots = new Set<string>();
  // When the game ended (a finished correspondence table's three days run from here); saved with it.
  private finishedAt = 0;
  // The quick-join pool the table was opened in: the size asked for (RANDOM_SIZE for a "?" table,
  // whatever it drew) and the scoring. Saved with the table, so a restored room is listed in the same pool.
  private pool = { size: BOARD_SIZE, scoring: "" };
  // The action (GoState.action.seq) the catch-up log has already put a line to.
  private notedSeq = 0;

  /** A correspondence table: seats outlive their sockets (CORRESPONDENCE_ROOM). */
  private get slow(): boolean {
    return this.state.pace === "correspondence";
  }

  /**
   * At the matchmaking step, before a seat is reserved or a room opened: what
   * one address may hold at once (util/limits.ts). A refusal carries the reason
   * the client shows. The address comes back as the client's auth data, which
   * onJoin counts and onLeave releases. A join into an existing table (join,
   * joinById, reconnect) is held to the sockets cap only.
   */
  static async onAuth(_token: string, _options: unknown, context: AuthContext) {
    const ip = clientIp(context.ip, context.headers as Record<string, unknown>);
    const url = (context as { req?: { url?: string } }).req?.url ?? "";
    const method = /\/matchmake\/(\w+)\//.exec(url)?.[1] ?? "";
    const opens = !["join", "joinById", "reconnect"].includes(method);
    const refused = addressLimits().reserve(ip, opens);
    if (refused) {
      console.log(`GoRoom: ${method || "a join"} from ${ip} refused: ${refused}`);
      throw new ServerError(ErrorCode.AUTH_FAILED, refused);
    }
    return { ip };
  }

  onCreate(options?: { restoreToken?: string; size?: unknown; storms?: unknown; scoring?: unknown; private?: unknown; host?: unknown }) {
    const restored = takeRestore(options?.restoreToken);
    // A game back from a restart keeps its room id (Colyseus lets onCreate set it): the page asks
    // for its own table by that id (/rejoin), and an invitation link names it.
    if (restored?.id && /^[\w-]{1,32}$/.test(restored.id)) this.roomId = restored.id;
    const state = new GoState();
    const size = boardSizeOf(options?.size);
    this.stormBase = this.stormEvery;
    this.riverBase = this.riverEvery;
    state.scoring = scoringModeOf(options?.scoring);
    state.pace = this.roomName === CORRESPONDENCE_ROOM ? "correspondence" : "live";
    this.pool = { size: options?.size === RANDOM_SIZE ? RANDOM_SIZE : size, scoring: state.scoring };
    if (state.pace === "correspondence") {
      // A table coming back from a restart is never turned away: it was counted before.
      if (!restored && slowTables >= CORRESPONDENCE_TABLES_MAX) {
        throw new Error("The river holds as many correspondence tables as it can right now. Try again later.");
      }
      slowTables += 1;
      this.countedSlow = true;
      // Nobody at the table is its usual state, waiting or playing; seats without sockets hold it
      // (onJoin guards the fifth), so maxClients only has to leave room for those coming back.
      this.autoDispose = false;
      this.makeRoomForReturns();
    }
    // A private table (the key on the lobby board): only a real true, never a value that merely looks like one.
    state.private = options?.private === true;
    if (state.private) void this.setPrivate(true);
    // A live table a person opens is hosted when the page asks (only a real true does): the host starts it.
    // A correspondence table gathers its players over days and the debug room is a test bench: both start as they fill.
    state.hasHost = options?.host === true && this.roomName === "go_custom";
    state.shopAfter = this.shopAfterMoves;
    state.handLimit = HAND_LIMIT;
    this.configure(state, size, state.scoring);
    if (restored) {
      restoreState(state, restored.state);
      if (state.private) void this.setPrivate(true); // the snapshot says the table was private: it stays off the lists
      // A game saved before the Bait was sold: its stall opens now.
      // The size comes back with the snapshot, so whether it is pure Go is only known now.
      if (isPureGo(state.size)) this.stormEvery = this.riverEvery = 0;
      for (const def of isPureGo(state.size) ? [] : alwaysStocked()) {
        if (!state.market.some((m) => m.id === def.id)) state.market.push(this.stall(def));
      }
      // A game saved before stalls had stock: stock them now, less what was already bought.
      for (const item of state.market) {
        if (item.stock > 0) continue;
        item.stock = stallCopies(item.tier as 1 | 2 | 3, MAX_PLAYERS);
        item.share = fairShare(item.stock, MAX_PLAYERS);
        const sold = state.players.reduce((n, p) => n + copiesBought(p.bought, item.id), 0);
        item.left = Math.max(0, item.stock - sold);
      }
      // The snapshot's own size wins (older snapshots are all 13x13, and say so).
      this.kos = new KoWatch(state.size);
      // Snapshots from before these were saved have none: ko then remembers from here on.
      this.positions.load(restored.positions, state.board.length);
      this.positions.record(state.board.toArray());
      this.kos.load(restored.kos);
      for (const [color, key] of Object.entries(restored.keys)) this.keepKey(Number(color), key);
      for (const player of state.players) {
        const id = restored.bots?.[player.color];
        const style = player.bot && typeof id === "string" ? styleFor(id) : null;
        if (style) this.playBot(player, id!, style);
      }
      if (restored.history) this.recorder = GameRecorder.load(restored.history);
      this.stormCaptures = restored.stormCaptures ?? [];
      if (typeof restored.movedAt === "number") this.movedAt = restored.movedAt;
      if (typeof restored.openedAt === "number") this.openedAt = restored.openedAt;
      // A table that ended before this was saved counts its three days from now.
      this.finishedAt = typeof restored.finishedAt === "number" ? restored.finishedAt : Date.now();
      this.pool = restored.pool ?? { size: state.size, scoring: state.scoring };
      this.kickedBots = new Set(Array.isArray(restored.kicked) ? restored.kicked.filter((id) => typeof id === "string") : []);
      this.hostedByBot = restored.hosted === true;
      this.notedSeq = state.action.seq; // whatever was done before the restart has its line already
    }
    state.kickUntil = kickRounds(state.size) * MAX_PLAYERS; // of the snapshot's size, for a game coming back
    this.setState(state);
    this.publishSeats();
    this.refreshSeen();
    this.updateForecast();
    this.saveTimer = this.clock.setInterval(() => this.saveSnapshot(), SAVE_EVERY_MS);
    if (this.slow) this.clock.setInterval(() => this.closeIfIdle(), IDLE_CHECK_EVERY_MS);

    // Every handler runs within the client's budget (util/limits.ts): past it, the
    // message is dropped, and the first drop says so once. Each handler marks the
    // room dirty itself (the tests call them directly), so the next save tick
    // serialises whatever it did.
    const within = (client: Client) => {
      if (this.budget.allow(client.sessionId)) return true;
      if (this.budget.dropped(client.sessionId) === 1) this.notice(client, "Slow down: too many messages at once; the rest were dropped.");
      return false;
    };
    this.onMessage("move", (client, message: MoveMessage) => within(client) && this.handleMove(client, message));
    this.onMessage("usePowerup", (client, message: UsePowerupMessage) => within(client) && this.handleUsePowerup(client, message));
    this.onMessage("buy", (client, message: BuyMessage) => within(client) && this.handleBuy(client, message));
    this.onMessage("pass", (client) => within(client) && this.handlePass(client));
    this.onMessage("addBots", (client, message: AddBotsMessage) => within(client) && this.handleAddBots(client, message));
    this.onMessage("start", (client) => within(client) && this.handleStart(client));
    this.onMessage("kickBot", (client, message: unknown) => within(client) && this.handleKickBot(client, message));
    this.onMessage("setBot", (client, message: unknown) => within(client) && this.handleSetBot(client, message));
    this.onMessage("moveSeat", (client, message: unknown) => within(client) && this.handleMoveSeat(client, message));
    this.onMessage("setTable", (client, message: unknown) => within(client) && this.handleSetTable(client, message));
    this.onMessage("upgradeCard", (client, message: UpgradeCardMessage) => within(client) && this.handleUpgradeCard(client, message));
    this.onMessage("flipCardStone", (client, message: CardCellMessage) => within(client) && this.handleCardCell(client, message, "flip"));
    this.onMessage("removeCardStone", (client, message: CardCellMessage) => within(client) && this.handleCardCell(client, message, "remove"));
    this.onMessage("lanternFestival", (client) => within(client) && this.handleLanternFestival(client));
    this.onMessage("giveUpSeat", (client) => within(client) && this.handleGiveUpSeat(client));
    this.onMessage("kickOutside", (client, message: unknown) => within(client) && this.handleKickOutside(client, message));
    this.onMessage("setBotPace", (client, message: unknown) => within(client) && this.handleSetBotPace(client, message));

    if (restored) this.resumeRestored();
  }

  /**
   * The seat a returning player's secret opens, if any: a human seat in a game under way, or at a
   * correspondence table at any time (waiting for its players, or showing a finished game's result).
   */
  seatFor(key: string): PlayerState | undefined {
    if (!key) return undefined;
    const kept = this.state.status === "playing" || this.slow;
    if (!kept) return undefined;
    return this.state.players.find((p) => isPerson(p) && this.seatKeys.get(p.color) === key);
  }

  /** This seat's game as "Your tables" shows it (tablesForKey). */
  tableFor(seat: PlayerState): KeyTable {
    const waiting = this.state.status === "waiting";
    const finished = this.state.status === "finished";
    const turn = this.state.status === "playing" ? this.state.players[this.state.turnIndex] : undefined;
    return {
      roomId: this.roomId,
      size: this.state.size,
      scoring: this.state.scoring,
      private: this.state.private,
      pace: this.state.pace,
      waiting,
      finished,
      seated: this.state.players.length,
      turn: turn?.name ?? "",
      yourTurn: turn === seat,
      ...(turn && !turn.bot && outsideSeated(turn) ? { turnOutside: true as const } : {}),
      ...(turn && openSeated(turn) ? { turnOpen: true as const } : {}),
      you: seat.name,
    };
  }

  /**
   * A room rebuilt from disk has no sockets yet: every human seat waits for its
   * player to come back through /rejoin. The room must not be disposed as empty
   * while it waits, and seats still unclaimed afterwards are handed to bots.
   */
  private resumeRestored() {
    // An outside bot's seat has no socket to wait for: it is never away.
    for (const player of this.state.players) if (isPerson(player)) player.connected = false;
    if (this.state.status === "waiting") {
      // A correspondence table that was still gathering its players: open again, seats kept.
      this.publishSeats();
      this.saveSnapshot();
      return;
    }
    if (this.state.status === "finished") {
      // A correspondence game that was over: its table shows the result for what is left of its three days.
      this.lock();
      this.saveSnapshot();
      return;
    }
    this.lock();
    if (this.state.players.some(openSeated)) void this.unlock(); // an open seat stays open
    this.makeRoomForReturns();
    this.autoDispose = false;
    this.saveSnapshot();
    this.scheduleBotTurn();
    if (this.slow) return; // a correspondence seat waits for its player as long as it takes
    this.clock.setTimeout(() => {
      this.autoDispose = true; // disposes the room if nobody came back
      this.state.players.forEach((player, i) => {
        if (!player.bot && !player.connected) this.seatToBot(player, i);
      });
    }, RESTORE_GRACE_MS);
  }

  /**
   * Writes the game to disk when it has changed. Serialising the state is the
   * cost here (findings.md P4), so it only happens once something marked the
   * room dirty; a finished game is taken off the disk by forgetSnapshot.
   */
  private saveSnapshot() {
    // A game under way; or a correspondence table that is still waiting with a person's seat at
    // it, or keeps a finished game's result.
    const kept = this.state.status === "playing" || (this.slow && (this.state.status === "finished" || this.state.players.some(isPerson)));
    if (this.shuttingDown || !kept || !this.dirty) return;
    this.dirty = false;
    const json = JSON.stringify({
      room: this.roomName,
      keys: Object.fromEntries(this.seatKeys),
      state: this.state.toJSON(),
      bots: Object.fromEntries(this.botIds),
      positions: this.positions.save(),
      kos: this.kos.save(),
      history: this.recorder?.save(),
      stormCaptures: this.stormCaptures,
      movedAt: this.movedAt,
      openedAt: this.openedAt,
      finishedAt: this.finishedAt,
      pool: this.pool,
      kicked: [...this.kickedBots],
      hosted: this.hostedByBot,
    } satisfies Snapshot);
    if (json === this.lastSaved) return;
    try {
      saveSnapshot(this.roomId, json);
      this.lastSaved = json;
    } catch (err) {
      this.dirty = true; // the next tick tries again
      console.error(`GoRoom ${this.roomId}: could not save snapshot:`, err);
    }
  }

  /** The game is over: its snapshot comes off the disk, once, and the save timer stops with it. */
  private forgetSnapshot() {
    this.saveTimer?.clear();
    deleteSnapshot(this.roomId);
  }

  onJoin(client: Client, options: JoinOptions, auth?: { ip?: string }) {
    this.dirty = true;
    const key = cleanKey(options?.playerKey);
    const seat = this.seatFor(key);
    if (seat) {
      // Back after a dropped connection or a server restart: same seat, new socket. A socket still
      // open on the seat (the same browser's other tab: the key is per browser) is closed with 4100,
      // which its page reads as "open in another tab"; its onLeave finds no seat and changes nothing.
      const earlier = seat.sessionId !== client.sessionId ? this.clients.find((c) => c.sessionId === seat.sessionId) : undefined;
      seat.sessionId = client.sessionId;
      if (earlier) earlier.leave(TAKEN_ELSEWHERE);
      seat.connected = true;
      this.giveView(client, seat);
      if (this.state.status !== "finished") this.state.lastEvent = `${seat.name} is back`; // the result stays written there
      this.countSocket(client, auth);
      return;
    }
    // Two joins reserved before either reached onJoin can both land at a table
    // with one seat left; the second would become a fifth player (color 5).
    const opened = this.state.status === "playing" ? this.state.players.find(openSeated) : undefined;
    if (!opened && (this.state.status !== "waiting" || this.state.players.length >= MAX_PLAYERS)) {
      throw new Error("This table is full.");
    }
    if (this.slow) {
      // Its player comes back to the seat on another day, and the key is the only way back to it.
      if (!key) throw new Error("This browser can't keep a seat, and a correspondence table needs one that does.");
      if (tablesForKey(key).filter((t) => t.pace === "correspondence" && !t.finished).length >= CORRESPONDENCE_SEATS_PER_KEY) {
        throw new Error(`You already sit at ${CORRESPONDENCE_SEATS_PER_KEY} correspondence games. Finish one, or give up a seat, first.`);
      }
    }
    this.countSocket(client, auth);
    if (opened) return this.takeOpenSeat(opened, client, this.joiningName(options), key);

    const player = new PlayerState();
    player.sessionId = client.sessionId;
    player.name = this.joiningName(options);
    player.fireflies = this.startingFireflies;
    this.dealStoneCard(player);

    // A random color/pattern combo that nobody in the room holds yet, so
    // every game deals the pairings anew and no combo is ever doubled.
    // (Turns go by combo, 1 -> 4, so this also shuffles who moves first.)
    const taken = new Set(this.state.players.map((p) => p.color));
    const free = [1, 2, 3, 4].filter((c) => !taken.has(c));
    player.color = free.length ? free[Math.floor(Math.random() * free.length)] : this.state.players.length + 1;
    this.state.players.push(player);
    this.giveView(client, player);
    if (key) this.keepKey(player.color, key);
    this.state.lastEvent = `${player.name} joined as player ${player.color}`;
    this.publishSeats();

    this.fillUp();
  }

  /**
   * The person who hosts a hosted table: the first one seated, so when they leave the next one to have
   * sat down takes over. Bots never host. Nobody at a table that has no host.
   */
  private hostOf(): PlayerState | undefined {
    return this.state.hasHost ? this.state.players.find(isPerson) : undefined;
  }

  /**
   * Every seat is taken: a table without a host starts at once, a hosted one waits for its host's Start
   * (handleStart). Called wherever a seat fills, so the three ways to sit down (a person, a bot, an
   * outside bot) all end here. Returns whether the game started.
   */
  private fillUp(): boolean {
    if (this.state.status !== "waiting" || this.state.players.length !== MAX_PLAYERS || this.state.hasHost) return false;
    this.startGame();
    return true;
  }

  /**
   * The bot in the seat of the colour a message names, when the message is the host's of a hosted table that still
   * waits (kickBot, setBot): null for anyone else's, naming a person's seat or no seat, and after the start. A guest
   * is told only the host does this.
   */
  private botSeatOf(client: Client, message: unknown): PlayerState | null {
    if (this.state.status !== "waiting" || !this.state.hasHost) return null;
    if (this.findPlayerIndex(client.sessionId) === -1) return null;
    if (this.hostOf()?.sessionId !== client.sessionId) {
      this.notice(client, "Only the host changes the seats.");
      return null;
    }
    const color = (message as { color?: unknown } | null | undefined)?.color;
    if (typeof color !== "number") return null;
    return this.state.players.find((p) => p.bot && p.color === color) ?? null;
  }

  /** "Send away", from the host: the bot leaves its seat, which is free again for a person or another bot. */
  private handleKickBot(client: Client, message: unknown) {
    const seat = this.botSeatOf(client, message);
    if (!seat) return;
    this.dirty = true;
    this.botStyles.delete(seat.sessionId);
    this.botIds.delete(seat.color);
    this.state.players.splice(this.state.players.indexOf(seat), 1);
    this.state.lastEvent = `${seat.name} leaves the table`;
    this.publishSeats();
    this.countBotSeats();
  }

  /**
   * "Change the bot", from the host: the bot in that seat becomes this recruit kind (bots/styles.ts RECRUITS), in
   * the same seat, under the new kind's name, told apart from the other bots' as ever. An unknown kind changes nothing.
   */
  private handleSetBot(client: Client, message: unknown) {
    const seat = this.botSeatOf(client, message);
    if (!seat) return;
    const id = (message as { id?: unknown }).id;
    const style = typeof id === "string" ? recruitStyle(id) : null;
    if (!style) return;
    this.dirty = true;
    const was = seat.name;
    seat.name = ""; // so freeName does not count the name this seat is giving up
    seat.name = this.freeName(style.name);
    this.playBot(seat, id as string, style);
    if (seat.name !== was) this.state.lastEvent = `${was} makes way for ${seat.name}`;
    this.publishSeats();
  }

  /**
   * "Move seat", from the host of a hosted table that still waits: the seat of colour `from` goes to colour `to`,
   * a free one or, when someone sits there, in a swap with that seat. The colour is the place in the turn order, so
   * this is how the host seats who plays first. Anything else (a guest, an empty `from`, the same colour, a colour
   * off 1 to 4, a game under way) changes nothing.
   */
  private handleMoveSeat(client: Client, message: unknown) {
    if (this.state.status !== "waiting" || !this.state.hasHost) return;
    if (this.findPlayerIndex(client.sessionId) === -1) return;
    if (this.hostOf()?.sessionId !== client.sessionId) {
      this.notice(client, "Only the host changes the seats.");
      return;
    }
    const { from, to } = (message ?? {}) as { from?: unknown; to?: unknown };
    const isColor = (c: unknown): c is number => typeof c === "number" && Number.isInteger(c) && c >= 1 && c <= MAX_PLAYERS;
    if (!isColor(from) || !isColor(to) || from === to) return;
    const mover = this.state.players.find((p) => p.color === from);
    if (!mover) return;
    const other = this.state.players.find((p) => p.color === to);
    this.dirty = true;
    this.reseat(other ? [[mover, to], [other, from]] : [[mover, to]]);
    this.state.lastEvent = other ? `${mover.name} and ${other.name} swap seats` : `${mover.name} moves to seat ${to}`;
    this.publishSeats();
  }

  /**
   * Gives these seats these colours, and moves with them what the room keys by colour: a person's seat key, a bot's
   * kind, and for a bot its session id (which names its colour) and style. Every seat is lifted out first, so a swap
   * does not write over the seat it trades with.
   */
  private reseat(moves: [PlayerState, number][]) {
    const held = moves.map(([p]) => ({ key: this.seatKeys.get(p.color), id: this.botIds.get(p.color), style: this.botStyles.get(p.sessionId) }));
    for (const [p] of moves) {
      this.seatKeys.delete(p.color);
      this.botIds.delete(p.color);
      this.botStyles.delete(p.sessionId);
    }
    moves.forEach(([p, color], i) => {
      p.color = color;
      if (p.bot) p.sessionId = `${BOT_SESSION}${color}`;
      if (held[i].key) this.seatKeys.set(color, held[i].key!);
      if (held[i].id) this.botIds.set(color, held[i].id!);
      if (held[i].style) this.botStyles.set(p.sessionId, held[i].style!);
    });
  }

  /**
   * Everything the board's size and the scoring decide, for a table at its creation and for one its host sets again
   * while it waits (handleSetTable): the board and the positions that have stood on it, the ko watch, the rounds the creator may kick bots, whether the storm
   * and the river roll (not at pure-Go 9x9), and the six stalls drawn per match (3 of tier 1, 2 of tier 2 and 1 of
   * tier 3, with the Bait always there, the same for everyone at the table). A table set again is the table a fresh
   * one of that size would have been: only the players' Kata cards are left to the caller (resetStoneCard).
   */
  private configure(state: GoState, size: number, scoring: string) {
    const pure = isPureGo(size);
    state.size = size;
    state.scoring = scoring;
    state.kickUntil = kickRounds(size) * MAX_PLAYERS; // the creator's kick window is the board's (rooms/sizes.ts kickRounds)
    this.kos = new KoWatch(size);
    this.stormEvery = pure ? 0 : this.stormBase;
    this.riverEvery = pure ? 0 : this.riverBase;
    state.storm.every = this.stormEvery;
    state.river.every = this.riverEvery;
    state.board.clear();
    for (let i = 0; i < size * size; i++) state.board.push(0);
    this.positions = new PositionHistory();
    this.positions.record(state.board.toArray());
    state.market.clear();
    if (!pure) for (const def of tonightsStalls()) state.market.push(this.stall(def));
  }

  /** A seat's Stone Card after the table's size changed between pure Go and the rest: none at 9x9, a fresh one elsewhere. */
  private resetStoneCard(player: PlayerState) {
    const at = player.powerups.indexOf(STONE_CARD);
    if (at >= 0) player.powerups.splice(at, 1);
    player.card.clear();
    this.dealStoneCard(player);
  }

  /**
   * "Set table", from the host of a hosted table that still waits: a board size (one of BOARD_SIZES) and/or a scoring.
   * What is not asked stays; a size or scoring the game does not know, or an empty ask, changes nothing. Picking 9x9
   * from GoCalypse scoring picks Japanese with it unless a scoring is named (on a board that small the cap leaves
   * players on nothing, as the lobby board does too). The quick-join pool and the home islet follow: the table is in
   * the pool of what it is now, a "?" table's random one left for good.
   */
  private handleSetTable(client: Client, message: unknown) {
    if (this.state.status !== "waiting" || !this.state.hasHost) return;
    if (this.findPlayerIndex(client.sessionId) === -1) return;
    const host = this.hostOf();
    if (host?.sessionId !== client.sessionId) {
      this.notice(client, "Only the host sets the table.");
      return;
    }
    const ask = (message ?? {}) as { size?: unknown; scoring?: unknown };
    if (ask.size !== undefined && !(typeof ask.size === "number" && BOARD_SIZES.includes(ask.size))) return;
    if (ask.scoring !== undefined && !(typeof ask.scoring === "string" && scoringModeOf(ask.scoring) === ask.scoring)) return;
    const size = (ask.size as number | undefined) ?? this.state.size;
    const smallFromGoCalypse = ask.size === 9 && this.state.size !== 9 && this.state.scoring === "gocalypse";
    const scoring = (ask.scoring as string | undefined) ?? (smallFromGoCalypse ? "japanese" : this.state.scoring);
    const poolSize = ask.size === undefined ? this.pool.size : size; // a "?" table keeps its pool until a size is picked
    if (size === this.state.size && scoring === this.state.scoring && poolSize === this.pool.size) return;

    this.dirty = true;
    if (size !== this.state.size) {
      const wasPure = isPureGo(this.state.size);
      this.configure(this.state, size, scoring);
      if (wasPure !== isPureGo(size)) for (const player of this.state.players) this.resetStoneCard(player);
      // A new array, not the old one popped down: a client keeps the old length when a synced array shrinks this far
      // in one patch (13x13 stayed 361 points after 19 to 13), and its page reads the seen board by the table's size.
      this.state.seen = new ArraySchema<number>();
      this.refreshSeen();
    } else {
      this.state.scoring = scoring;
    }
    this.pool = { size: poolSize, scoring };
    const listing = this.listing as unknown as { size?: number; scoring?: string }; // the fields quick join filters on (filterBy)
    listing.size = poolSize;
    listing.scoring = scoring;
    this.state.lastEvent = `${host.name} sets the table: ${size}×${size}, ${scoring}`;
    this.publishSeats(); // saves the listing, with the size the islet reads
  }

  /**
   * "Start", from the host of a table whose four seats are taken (people and bots both): the game begins.
   * A guest's, a stranger's, one asked too early and one after the start change nothing; the first two say why.
   */
  private handleStart(client: Client) {
    this.dirty = true;
    if (this.state.status !== "waiting" || !this.state.hasHost) return;
    const seat = this.findPlayerIndex(client.sessionId);
    if (seat === -1) return;
    if (this.hostOf()?.sessionId !== client.sessionId) {
      this.notice(client, "Only the host starts the game.");
      return;
    }
    if (this.state.players.length < MAX_PLAYERS) {
      this.notice(client, "All four seats need someone in them first: people or bots.");
      return;
    }
    this.startGame();
  }

  /** The name a person sits down under: the one they ask for, unless it could pass for a bot's, else a guest's. */
  private joiningName(options: JoinOptions): string {
    const wanted = typeof options?.name === "string" ? sanitizeName(options.name) : "";
    return wanted && !looksLikeBot(wanted) ? this.freeName(wanted) : randomGuestName();
  }

  /**
   * A newcomer in a kicked bot's seat: its colour, stones, prisoners, hand and turn are theirs. Once no seat is
   * open the table locks again, as at its start.
   */
  private takeOpenSeat(player: PlayerState, client: Client, name: string, key: string) {
    player.sessionId = client.sessionId;
    player.name = name;
    player.connected = true;
    player.late = true;
    this.giveView(client, player);
    if (key) this.keepKey(player.color, key);
    this.state.lastEvent = `${player.name} took the open seat as player ${player.color}`;
    this.publishSeats();
    if (this.state.players.some(openSeated)) return;
    this.lock();
    this.noteStarted();
  }

  /** Who sits where, by colour, as GET /tables lists it (rooms/tables.ts): a person, a bot by kind, or free. */
  private seats(): Seat[] {
    return [1, 2, 3, 4].map((color): Seat => {
      const p = this.state.players.find((q) => q.color === color);
      if (!p || openSeated(p)) return null;
      if (p.bot) return `bot:${this.botIds.get(color) ?? "bot"}`;
      return outsideSeated(p) ? "bot:outside" : "p";
    });
  }

  /**
   * Puts the seats on this room's listing, for the home screen's islet of it (lobby islands), and the board's
   * size: a "?" table's listing only says RANDOM_SIZE, the size drawn is told here (rooms/tables.ts).
   */
  private publishSeats() {
    this.setMetadata({ seats: this.seats(), size: this.state.size }).catch((err) => console.error(`GoRoom ${this.roomId}: could not publish its seats:`, err));
  }

  /** A public lobby's islet sinks with lanterns on the home screen: say it started rather than closed. */
  private noteStarted() {
    if ((this.roomName === "go_custom" || this.roomName === CORRESPONDENCE_ROOM) && !this.listing?.private) {
      startedTables.record({ roomId: this.roomId, size: this.state.size, seats: this.seats() });
    }
  }

  private startGame() {
    this.noteStarted();
    this.turnOrder().forEach((playerIndex, seat) => {
      this.state.players[playerIndex].fireflies += SEAT_BONUS * seat;
    });
    this.layHaiku();
    this.state.status = "playing";
    this.state.turnIndex = this.turnOrder()[0];
    // Stop matchmaking from offering this room to fresh joinOrCreate
    // calls once it's in progress. Without this, maxClients only counts
    // real connected sockets -- if a player later disconnects for good,
    // a total stranger's joinOrCreate could land in their now-empty seat
    // mid-game. Reconnection (allowReconnection) bypasses the lock, so a
    // player who actually dropped can still get their own seat back.
    this.lock();
    this.makeRoomForReturns();
    if (process.env.HISTORY !== "off") {
      this.recorder = new GameRecorder({ room: this.roomName, size: this.state.size, private: this.state.private });
      this.recorder.capture(this.state);
    }
    this.scheduleBotTurn();
    this.mailTurn();
  }

  /**
   * E-mail notices (mail/notices.ts): the turn has passed to the seat on turn of a correspondence table.
   * The service mails it only if its player asked, confirmed, and has no socket here; nothing else is told.
   */
  private mailTurn() {
    if (!this.slow || this.state.status !== "playing") return;
    const player = this.state.players[this.state.turnIndex];
    const key = player && !player.bot ? this.seatKeys.get(player.color) : undefined;
    if (!key) return;
    void notices().turnPassed({ key, roomId: this.roomId, size: this.state.size, scoring: this.state.scoring, connected: player.connected });
  }

  // ---- haiku points (rules/haiku.ts) --------------------------------------------------

  /**
   * Tonight's haiku, line by line, on the board's least played points (the saved
   * games' heatmap, or its prior while there are too few of them), drawn with the
   * room's own seed; nobody has collected anything yet.
   */
  private layHaiku() {
    const size = this.state.size;
    const store = process.env.HISTORY === "off" ? undefined : historyStore();
    const seed = new Rng(this.rng.next());
    this.state.haiku.clear();
    for (const spot of pickHaikuPoints(heatmap(store).heatFor(size), size, () => seed.next() / 2 ** 32)) {
      const p = new HaikuPoint();
      Object.assign(p, spot);
      this.state.haiku.push(p);
    }
    for (const player of this.state.players) {
      player.haikuLines.clear();
      for (const _ of HAIKU) player.haikuLines.push(0);
    }
  }

  /** A haiku's level for this player: the lines collected, 1 to 3. */
  private haikuLevel(player: PlayerState, card: string): number {
    const at = HAIKU.findIndex((h) => h.id === haikuOfCard(card)?.id);
    return Math.max(1, Math.min(3, Number(player.haikuLines[at] ?? 0)));
  }

  // The Lantern Festival (tasks/2026-11-08_lantern_card/PLAN.md): only for show, so nothing
  // here touches the game state and nothing is saved. A restart can cost one extra animation.
  private festivalSeats = new Set<number>(); // seats that have had theirs
  private festivalUntil = 0; // when the one on the table's screens is over (Date.now())

  /** A player who has turned off every lantern, the stone one last, asks to show the whole table: once a seat, one festival at a time. */
  private handleLanternFestival(client: Client) {
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const player = this.state.players[playerIndex];
    if (this.festivalSeats.has(player.color)) return;
    const now = Date.now();
    if (now < this.festivalUntil) {
      this.notice(client, "The lanterns are still out. Turn off the stone lantern when they have gone.");
      return;
    }
    this.festivalSeats.add(player.color);
    this.festivalUntil = now + FESTIVAL_BUSY_MS;
    this.broadcast("lanternFestival", { by: player.color, name: player.name });
  }

  /** Cards in the hand that count toward HAND_LIMIT: the haiku's don't. */
  private handCount(player: PlayerState): number {
    return player.powerups.filter((id) => !isHaikuCard(id)).length;
  }

  /**
   * A stone of `player` has just landed on `idx`, by a move or by anything that
   * places one (Ferry, Skiff, Echo Chime, a Kata landing, a seed growing): a haiku
   * line still lying there is theirs for good. Their first line of a haiku brings
   * its card; each line after levels it up; once the card is played, a line pays
   * HAIKU_LATE_FIREFLIES instead. The news goes with the turn's.
   */
  private collectHaiku(idx: number, player: PlayerState) {
    const size = this.state.size;
    const point = this.state.haiku.find((h) => !h.by && boardIndex(size, h.x, h.y) === idx);
    if (!point) return;
    point.by = player.color;
    const at = HAIKU.findIndex((h) => h.id === point.haiku);
    if (at === -1) return;
    while (player.haikuLines.length < HAIKU.length) player.haikuLines.push(0);
    player.haikuLines[at] = Number(player.haikuLines[at]) + 1;
    const haiku = HAIKU[at];
    const card = haikuCardId(haiku.id);
    if (player.haikuPlayed.includes(haiku.id)) player.fireflies += HAIKU_LATE_FIREFLIES;
    else if (!player.powerups.includes(card)) player.powerups.push(card);
    const lines = Number(player.haikuLines[at]);
    this.riverNews.push(
      `${player.name} found a line of the ${haiku.kanji} haiku: "${haiku.lines[point.line - 1]}"` +
        (player.haikuPlayed.includes(haiku.id) ? "." : ` (level ${Math.min(3, lines)}).`)
    );
  }

  /**
   * Keeps the finished (or abandoned) game for replays, unless it is test noise
   * (a debug table, or no person ever at the table: history/store.ts noiseOf)
   * or it ended too soon to be worth watching (store.ts minReplayTurns).
   * A failed write costs the replay, never the game.
   */
  private saveHistory(outcome: Outcome) {
    if (!this.recorder) return;
    try {
      const record = this.recorder.finish(this.state, outcome);
      const noise = noiseOf(record);
      if (noise) {
        console.log(`GoRoom ${this.roomId}: game ${record.id} not kept (${noise === "debug" ? "a debug table" : "nobody human played"})`);
        return;
      }
      if (tooShort(record)) {
        console.log(`GoRoom ${this.roomId}: game ${record.id} not kept (${record.turns} turns, a replay needs ${minReplayTurns()})`);
        return;
      }
      historyStore().save(record);
      if (outcome === "finished") heatmap(historyStore()).add(record); // where tonight's stones went, for the next haiku
    } catch (err) {
      console.error(`GoRoom ${this.roomId}: could not save the game's history:`, err);
    }
  }

  // ---- what each player may see (findings B5) ----------------------------------

  /**
   * A client's view: its own seat's private fields (fireflies, satchel, what
   * it has lit, its misted stones), and once the game is over everyone's.
   */
  private giveView(client: Client, player: PlayerState) {
    client.view = new StateView();
    client.view.add(player);
    if (this.state.status === "finished") for (const p of this.state.players) client.view.add(p);
  }

  /** The game is over: every seat's private fields are shown to everyone. */
  private openViews() {
    for (const client of this.clients) {
      if (!client.view) continue;
      for (const p of this.state.players) client.view.add(p);
    }
  }

  /**
   * Runs before every patch goes out, so `seen` follows what messages changed.
   * colyseus 0.16 ticks the clock only after this hook (Room.broadcastPatch),
   * so whatever the clock's callbacks change, a bot's turn above all, rebuilds
   * `seen` itself (scheduleBotTurn); otherwise the patch carries the new turn
   * without the stone that ended the old one.
   */
  onBeforePatch() {
    this.noteEvent(0, this.state.turnCount);
    this.refreshSeen();
  }

  /**
   * The catch-up log of a correspondence table (GoState.log): the event line as it stands goes
   * into the log, once. A line that only grew (the river's news added to a move) replaces its
   * shorter self. `color` is whose turn the line belongs to and `turn` its turn count; a line
   * that came with a move or an item takes that action's point and player. Lines older than two
   * rounds are dropped.
   */
  private noteEvent(color: number, turn: number) {
    if (!this.slow) return;
    const text = this.state.lastEvent;
    if (!text) return;
    const log = this.state.log;
    const last = log.length ? log[log.length - 1] : undefined;
    if (last && last.text === text) return;
    if (last && text.startsWith(last.text)) {
      last.text = text;
      return;
    }
    const entry = new LogEntry();
    entry.text = text;
    entry.turn = turn;
    entry.color = color;
    const action = this.state.action;
    if (action.seq !== this.notedSeq) {
      this.notedSeq = action.seq;
      entry.x = action.x;
      entry.y = action.y;
      entry.color = action.player || color;
    }
    log.push(entry);
    const oldest = entry.turn - 2 * MAX_PLAYERS; // two rounds back from this line's own turn
    while (log.length > CATCH_UP_LINES || log[0].turn <= oldest) log.shift();
    this.dirty = true;
  }

  /**
   * Rebuilds GoState.seen, the board the clients are sent, from the true one:
   * - a fogged point reads 0 for everybody, the stones' owners included;
   * - a stone under a Mist reads 0, and its owner gets it through their
   *   private PlayerState.misted instead;
   * - while a storm's grey lasts (turnCount < storm.until) every player stone
   *   reads GREY_STONE, so nobody is told whose stone is whose;
   * - once the game is over, everything is shown as it is.
   * Only cells that changed are written, so an unchanged board costs no patch.
   */
  private refreshSeen() {
    const { board, seen, size, status, turnCount, storm, effects, players } = this.state;
    const n = size * size;
    const open = status === "finished";
    const grey = !open && turnCount < storm.until;
    const shown = (code: number) => (grey && isPlayerStone(code) ? GREY_STONE : code);

    const FOG = 1, MIST = 2;
    const hidden = new Uint8Array(n);
    const mistOwner = new Map<number, number>();
    if (!open) {
      for (const e of effects) {
        if (e.until <= turnCount || (e.kind !== "fog" && e.kind !== "mist")) continue;
        const i = boardIndex(size, e.x, e.y);
        if (e.kind === "fog") hidden[i] = FOG;
        else if (hidden[i] === 0) {
          hidden[i] = MIST;
          mistOwner.set(i, e.owner);
        }
      }
    }

    while (seen.length < n) seen.push(0);
    const misted = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const code = board[i] ?? 0;
      const value = hidden[i] ? 0 : shown(code);
      if (seen[i] !== value) seen[i] = value;
      if (hidden[i] === MIST && code) {
        const owner = mistOwner.get(i) ?? 0;
        if (!misted.has(owner)) misted.set(owner, []);
        misted.get(owner)!.push(i, shown(code));
      }
    }
    for (const p of players) syncNumbers(p.misted, misted.get(p.color) ?? []);
  }

  /**
   * A game under way: maxClients stops guarding the table (the lock and onJoin
   * do that) and leaves room for seat reservations instead. A dropped player's
   * allowReconnection holds a reservation for 60 s, and Colyseus counts it with
   * the sockets, so with four humans at MAX_PLAYERS the tab coming back through
   * /rejoin was refused (409) and the seat went to a bot.
   */
  private makeRoomForReturns() {
    this.maxClients = MAX_PLAYERS * 2;
  }

  /**
   * While waiting, bots hold seats without sockets: count them, so matchmaking
   * stops handing out reservations the table can't seat.
   */
  private countBotSeats() {
    if (this.slow) return; // seats there are held without sockets anyway (onCreate)
    this.maxClients = MAX_PLAYERS - this.state.players.filter((p) => p.bot).length;
  }

  /** Seats the bot with this recruit id in a free seat. False when the table is already full. */
  private addBot(id: string, style: Style): boolean {
    const taken = new Set(this.state.players.map((p) => p.color));
    const free = [1, 2, 3, 4].filter((c) => !taken.has(c));
    if (free.length === 0) return false;

    const bot = new PlayerState();
    bot.color = free[this.rng.below(free.length)];
    // Not a session id any socket can hold, so the client's "(you)" test
    // (main.js: player.sessionId === room.sessionId) can never match a bot.
    bot.sessionId = `${BOT_SESSION}${bot.color}`;
    bot.bot = true;
    bot.name = this.freeName(style.name);
    bot.fireflies = this.startingFireflies;
    this.dealStoneCard(bot);
    this.playBot(bot, id, style);
    this.state.players.push(bot);
    this.state.lastEvent = `${bot.name} takes a seat`;
    return true;
  }

  /** `base`, or `base 2`, `base 3`... when a seat already has that name, so two Hontes -- or two Alices -- are told apart. */
  private freeName(base: string): string {
    const names = new Set(this.state.players.map((p) => p.name));
    if (!names.has(base)) return base;
    for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  /**
   * "Add bots", from the home screen or the welcome screen: a seated player
   * asks for bots by recruit id while the room is still waiting for its fourth
   * player. The same id may repeat, so a table can hold up to three of one
   * kind, but never more than MAX_BOTS bots in all, however they were asked
   * for, and never more than the free seats, so it can never overfill the
   * table. Seats it leaves empty stay open for other players (or a second
   * request). Bots give the sender nothing, so there is nothing to abuse in
   * asking twice.
   */
  private handleAddBots(client: Client, message: AddBotsMessage) {
    this.dirty = true;
    if (this.state.status !== "waiting") return;
    if (this.findPlayerIndex(client.sessionId) === -1) return;
    if (this.state.hasHost && this.hostOf()?.sessionId !== client.sessionId) {
      this.notice(client, "Only the host seats the bots.");
      return;
    }
    const ids = Array.isArray(message?.ids) ? message.ids : [];

    const seated = this.state.players.filter((p) => p.bot).length;
    const room = Math.min(MAX_BOTS - seated, MAX_PLAYERS - this.state.players.length);
    let added = 0;
    for (const id of ids.slice(0, MAX_BOTS)) {
      if (added >= room) break;
      const style = typeof id === "string" ? recruitStyle(id) : null;
      if (style && this.addBot(id as string, style)) added += 1;
    }
    if (added === 0) return;
    this.publishSeats();
    if (!this.fillUp()) this.countBotSeats(); // a started game no longer counts them (makeRoomForReturns)
  }

  async onLeave(client: Client, consented: boolean) {
    this.dirty = true;
    this.releaseSocket(client);
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;

    if (this.state.status === "waiting" && this.slow) {
      // A correspondence table gathers its players over days: the seat is kept while its player
      // is away, and "give up the seat" frees it.
      this.state.players[playerIndex].connected = false;
      return;
    }
    if (this.state.status === "waiting") {
      // Pre-game: don't hold a reconnection grace period. A disconnect here
      // (e.g. a reloaded debug tab) should free the seat immediately so a
      // fresh join can take it -- otherwise the departed session lingers for
      // the full grace window, blocking new joins (maxClients) and then
      // permanently inflating this.state.players.length once it expires,
      // which also hands out invalid colors (> 4) to later joiners.
      this.dropKey(this.state.players[playerIndex].color);
      this.state.players.splice(playerIndex, 1);
      this.publishSeats();
      return;
    }

    const player = this.state.players[playerIndex];
    player.connected = false;

    // Correspondence: leaving the page, on purpose or not, keeps the seat, during the game and at
    // its result. No 60 s rule and no keeper; the key sits its player down again (onJoin), and
    // "give up the seat" is its own message.
    if (this.slow) return;

    if (this.state.status === "playing" && consented) {
      // Left on purpose: a random bot takes the seat at once (a table of nothing
      // but bots then closes in scheduleBotTurn).
      this.seatToBot(player, playerIndex, true);
      return;
    }
    if (consented) return;

    try {
      await this.allowReconnection(client, 60);
      player.connected = true;
      this.dirty = true;
    } catch {
      // The seat may have been won back through /rejoin on a new socket meanwhile.
      if (player.sessionId !== client.sessionId) return;
      this.seatToBot(player, playerIndex);
    }
  }

  /**
   * "Give up the seat" at a correspondence table. In a game under way a keeper plays it from here
   * on, as for a player who leaves a live table; at a table still waiting the seat is free again.
   */
  private handleGiveUpSeat(client: Client) {
    this.dirty = true;
    this.applyGiveUpSeat(this.findPlayerIndex(client.sessionId));
  }

  /**
   * "Kick": the table's creator, the first person seated, sends a bot away, a server bot or an outside one, while the
   * table waits and for the first kickRounds of the game (GoState.kickUntil). At a table still waiting the seat is free
   * again. In a game under way the seat stays in the turn order, open: nobody plays it, the game waits on its turn, and
   * the table is unlocked and back on the home screen for a new player. An outside bot is told it was sent away if it
   * tries to sit down here again. Anyone else, a person's colour, a later turn and any other message change nothing.
   * (The message keeps its first name, "kickOutside", from when only outside bots could be sent away.)
   */
  private handleKickOutside(client: Client, message: unknown) {
    this.dirty = true;
    if (this.state.status === "finished" || this.state.turnCount >= this.state.kickUntil) return;
    const creator = this.creator();
    if (!creator || creator.sessionId !== client.sessionId) return;
    const color = (message as { color?: unknown } | null | undefined)?.color;
    if (typeof color !== "number") return;
    const index = this.state.players.findIndex((p) => p.color === color && (p.bot || outsideSeated(p)));
    if (index === -1) return;
    const seat = this.state.players[index];
    const name = seat.name;
    const key = this.seatKeys.get(seat.color) ?? "";
    if (key.startsWith(API_SESSION)) this.kickedBots.add(key.slice(API_SESSION.length));
    // A keeper's seat may still hold the e-mail address of the person it plays for; not one they use at another seat here.
    if (key && Array.from(this.seatKeys.values()).filter((k) => k === key).length === 1) notices().forgetSeat(this.roomId, key);
    this.botStyles.delete(seat.sessionId);
    this.botIds.delete(seat.color);
    this.dropKey(seat.color);

    if (this.state.status === "waiting") {
      this.state.players.splice(index, 1);
      this.countBotSeats();
    } else {
      if (this.state.turnIndex === index) this.stopBotThinking();
      seat.sessionId = `${OPEN_SESSION}${seat.color}`;
      seat.name = this.freeName("Open seat");
      seat.bot = false;
      seat.connected = true;
      seat.passed = false;
      void this.unlock();
    }
    this.state.lastEvent = `${name} was sent away`;
    this.publishSeats();
  }

  /** The first person seated who was there before any open seat was taken; with none of those left, the first person. */
  private creator(): PlayerState | undefined {
    const people = this.state.players.filter(isPerson);
    return people.find((p) => !p.late) ?? people[0];
  }

  /** The seat-level half of handleGiveUpSeat, which an outside bot's resign reaches too. */
  private applyGiveUpSeat(playerIndex: number) {
    if (!this.slow || this.state.status === "finished") return;
    const player = this.state.players[playerIndex];
    if (!player || player.bot) return;
    const seatKey = this.seatKeys.get(player.color);
    if (seatKey) notices().forgetSeat(this.roomId, seatKey); // the address goes with the seat
    if (this.state.status === "playing") {
      this.seatToBot(player, playerIndex, true);
      return;
    }
    // Still waiting: the seat is free again, and a table no person sits at closes.
    this.dropKey(player.color);
    this.state.players.splice(playerIndex, 1);
    this.state.lastEvent = `${player.name} gave up the seat`;
    this.publishSeats();
    if (!this.holdsTable()) void this.disconnect();
  }

  /** Whether somebody holds this waiting table: a person's seat, or the outside bot's that opened it. */
  private holdsTable(): boolean {
    if (this.state.players.some(isPerson)) return true;
    return this.hostedByBot && this.state.players.some((p) => outsideSeated(p) && !p.bot);
  }

  /**
   * Closes a correspondence table whose time is up (run every hour): one still waiting after
   * CORRESPONDENCE_FILL_MS, or that nobody ever sat down at; a game nobody has moved at for
   * CORRESPONDENCE_IDLE_MS, which is kept for replays as abandoned (onDispose); a finished game's
   * table after CORRESPONDENCE_RESULT_MS.
   */
  private closeIfIdle(now = Date.now()) {
    if (!this.slow) return;
    if (this.state.status === "waiting") {
      // Not filled within three days; or opened and never sat down at.
      const unclaimed = !this.holdsTable() && now - this.openedAt >= UNCLAIMED_TABLE_MS;
      if (!unclaimed && now - this.openedAt < CORRESPONDENCE_FILL_MS) return;
      console.log(`GoRoom ${this.roomId}: ${unclaimed ? "nobody sat down" : "not filled in three days"}, closing`);
      void this.disconnect();
      return;
    }
    if (this.state.status === "finished") {
      if (now - this.finishedAt >= CORRESPONDENCE_RESULT_MS) void this.disconnect();
      return;
    }
    if (now - this.movedAt < CORRESPONDENCE_IDLE_MS) return;
    console.log(`GoRoom ${this.roomId}: no move for 30 days, closing`);
    void this.disconnect();
  }

  /**
   * Player did not return within the grace period. A lantern keeper plays
   * the seat rather than leaving the table stalled on someone who will
   * never move again (ideas.md D-G8). They stay marked disconnected, so the
   * client still shows the seat as theirs.
   */
  private seatToBot(player: PlayerState, playerIndex: number, left = false) {
    const id = left ? DRIFTER_ID : temperamentId(playerIndex);
    const style = styleFor(id)!;
    this.dirty = true;
    player.bot = true;
    this.playBot(player, id, style);
    this.state.lastEvent = left
      ? `${player.name} left; ${style.name} plays the seat`
      : `${player.name} drifted off; ${style.name} plays the seat`;
    this.scheduleBotTurn();
  }

  /** Hands a seat to the bot `style`, remembering its styleFor `id` for the snapshot. */
  private playBot(player: PlayerState, id: string, style: Style) {
    this.botStyles.set(player.sessionId, style);
    this.botIds.set(player.color, id);
  }

  // Saves the game one last time, then lets the shutdown go on: the disconnects
  // it causes must not overwrite the snapshot, nor onDispose delete it.
  onBeforeShutdown() {
    // A bot still reading its move must not land the stone after this last
    // save: the table comes back from the snapshot, and the bot's turn with it.
    this.stopBotThinking();
    this.saveSnapshot();
    this.shuttingDown = true;
    super.onBeforeShutdown();
  }

  onDispose() {
    this.stopBotThinking();
    if (this.countedSlow) {
      this.countedSlow = false;
      slowTables -= 1;
    }
    for (const key of this.seatKeys.values()) unindexKey(key, this);
    addressLimits().closed(this.roomId); // whatever sockets were still counted here
    const dropped = this.budget.totalDropped();
    if (dropped) console.log(`GoRoom ${this.roomId}: ${dropped} message(s) dropped over budget`);
    if (this.shuttingDown) return; // the game goes on after the restart, record and all
    notices().forgetRoom(this.roomId); // a table that closes keeps nobody's address
    deleteSnapshot(this.roomId);
    // Everyone left mid-game: still a game played, if anything was played at all.
    if (this.state.status === "playing" && this.state.turnCount > 0) this.saveHistory("abandoned");
  }

  /** Remembers a seat's secret, here and in the index /rejoin reads. */
  private keepKey(color: number, key: string) {
    this.seatKeys.set(color, key);
    const rooms = roomsByKey.get(key) ?? new Set<GoRoom>();
    rooms.delete(this); // to the end: the table it sat down at last
    rooms.add(this);
    roomsByKey.set(key, rooms);
  }

  private dropKey(color: number) {
    const key = this.seatKeys.get(color);
    this.seatKeys.delete(color);
    // The same secret may hold another seat here (its person left one to a keeper and took an open one).
    if (key && !Array.from(this.seatKeys.values()).includes(key)) unindexKey(key, this);
  }

  /** Counts the socket against its address (from static onAuth, or /rejoin's reservation); onLeave releases it. */
  private countSocket(client: Client, auth?: { ip?: string }) {
    const ip = auth?.ip;
    if (!ip) return; // no address known (the room tests drive onJoin directly): nothing to count
    client.userData = { ip };
    addressLimits().joined(ip, this.roomId);
  }

  private releaseSocket(client: Client) {
    const ip = (client.userData as { ip?: string } | undefined)?.ip;
    if (ip) addressLimits().left(ip, this.roomId);
    this.budget.forget(client.sessionId);
  }

  // Defining this makes Colyseus wrap every handler in try/catch. Without it,
  // a throw inside a message handler escapes into the WebSocket event loop
  // and takes down the whole process -- every room on the server.
  onUncaughtException(error: Error, methodName: string) {
    console.error(`GoRoom ${this.roomId}: uncaught error in ${methodName}:`, error);
  }

  private findPlayerIndex(sessionId: string): number {
    return this.state.players.findIndex((p) => p.sessionId === sessionId);
  }

  /** The Stone Card every seat starts with, in its hand and taking one of its places. */
  private dealStoneCard(player: PlayerState) {
    if (!isPureGo(this.state.size)) {
      player.powerups.push(STONE_CARD);
      for (const cell of newCard()) player.card.push(cell);
    }
  }

  private notice(client: Client, text: string) {
    client.send("notice", text);
  }

  private recordAction(kind: string, id: string, x: number, y: number, player: number, move?: { took: number; stone: string }) {
    const action = this.state.action;
    action.seq += 1;
    action.kind = kind;
    action.id = id;
    action.x = x;
    action.y = y;
    action.player = player;
    const seat = this.state.players.find((p) => p.color === player);
    if (!seat) return;
    if (kind === "move") this.noteLast(seat, "move", { x, y, took: move?.took ?? 0, stone: move?.stone ?? "" });
    else this.noteLast(seat, "item", { item: id });
  }

  /** What a seat did on its latest turn, kept on the seat for the players panel (PlayerState.lastKind). */
  private noteLast(seat: PlayerState, kind: "move" | "pass" | "item", what: { x?: number; y?: number; took?: number; stone?: string; item?: string } = {}) {
    seat.lastKind = kind;
    seat.lastX = what.x ?? -1;
    seat.lastY = what.y ?? -1;
    seat.lastTook = what.took ?? 0;
    seat.lastStone = what.stone ?? "";
    seat.lastItem = what.item ?? "";
  }

  // ---- timed board effects ---------------------------------------------------

  private effectAt(kind: EffectKind, idx: number): BoardEffect | undefined {
    const size = this.state.size;
    for (const e of this.state.effects) {
      if (e.kind === kind && boardIndex(size, e.x, e.y) === idx && e.until > this.state.turnCount) return e;
    }
    return undefined;
  }

  private isWarded(idx: number): boolean {
    // A fog shields the stones under it just as a ward does.
    return this.effectAt("ward", idx) !== undefined || this.effectAt("fog", idx) !== undefined;
  }

  /**
   * Whom a point is kept for: the owner of a lily pad on it, or the planter of
   * a seed past its first round (rules/seed.ts); 0 when it is open to anyone.
   * Items and bots read it as `lilyOwnerAt`.
   */
  private reservedFor(idx: number): number {
    const lily = this.effectAt("lily", idx);
    if (lily) return lily.owner;
    const seed = this.effectAt("seed", idx);
    return seed && this.seedStepOf(seed) > 1 ? seed.owner : 0;
  }

  /** A seed's step: 1 seed, 2 sprout, 3 sapling (rules/seed.ts). */
  private seedStepOf(seed: BoardEffect): number {
    return seedStep(seed.until, this.state.turnCount, this.state.players.length);
  }

  /** Under a fog: nothing may be placed there until it lifts. */
  private isFogged(idx: number): boolean {
    return this.effectAt("fog", idx) !== undefined;
  }

  private isBurning(idx: number): boolean {
    return this.effectAt("fire", idx) !== undefined;
  }

  /** A seed past its first round stands here: lightning passes it by. */
  private isSprouting(idx: number): boolean {
    const seed = this.effectAt("seed", idx);
    return seed !== undefined && this.seedStepOf(seed) > 1;
  }

  private addEffect(kind: EffectKind, x: number, y: number, owner: number, rounds: number, axis: StoneView = "base") {
    const effect = new BoardEffect();
    effect.axis = axis;
    effect.kind = kind;
    effect.x = x;
    effect.y = y;
    effect.owner = owner;
    effect.until = this.state.turnCount + rounds * this.state.players.length;
    this.state.effects.push(effect);
  }

  private removeEffectsAt(kind: EffectKind, idx: number) {
    const size = this.state.size;
    for (let i = this.state.effects.length - 1; i >= 0; i--) {
      const e = this.state.effects[i];
      if (e.kind === kind && boardIndex(size, e.x, e.y) === idx) this.state.effects.splice(i, 1);
    }
  }

  /**
   * Runs at every turn change: drifts expired driftwood away, burns out the
   * lightning fires (taking whatever stood in them with them) and lets expired
   * wards lapse.
   */
  private expireEffects() {
    const { board, size, turnCount } = this.state;
    const lapsedWards: number[] = [];
    const grownSeeds: { x: number; y: number; owner: number; axis: StoneView }[] = [];
    for (let i = this.state.effects.length - 1; i >= 0; i--) {
      const e = this.state.effects[i];
      if (e.until > turnCount) continue;
      const idx = boardIndex(size, e.x, e.y);
      if (e.kind === "drift" && board[idx] === DRIFTWOOD) board[idx] = 0;
      // The fire goes out and the stone it was eating is gone with it. Its
      // owner gets the same consolation as for a stone a river creature took.
      if (e.kind === "fire" && board[idx] !== 0) this.removePieces([idx], 0);
      if (e.kind === "ward" || e.kind === "fog") lapsedWards.push(idx);
      if (e.kind === "seed") grownSeeds.push({ x: e.x, y: e.y, owner: e.owner, axis: e.axis === "pattern" ? "pattern" : "base" });
      this.state.effects.splice(i, 1);
    }

    // A seed that is still on an empty point grows into its planter's stone, if
    // that stone would be legal there; otherwise it withers. Only a ko keeps it
    // waiting, or a fog over it: it tries again next turn, as a player would
    // once the ko is free or the fog has lifted.
    // Placed after the effects are cleared, so a lily pad or ward that lapsed in
    // the same turn no longer counts.
    for (const seed of grownSeeds) {
      const planter = this.state.players.findIndex((p) => p.color === seed.owner);
      if (planter === -1) continue;
      const grew = this.tryPlaceStone(planter, seed.x, seed.y, stoneCode(seed.owner, seed.axis));
      if (grew === "ko" || (grew === null && this.isFogged(boardIndex(size, seed.x, seed.y)))) {
        this.addEffect("seed", seed.x, seed.y, seed.owner, 0, seed.axis);
        this.state.effects[this.state.effects.length - 1].until = turnCount + 1;
      } else if (grew !== null) {
        this.state.lastEvent = `A seed of ${this.state.players[planter].name} grows into a stone`;
      }
    }

    // A ward can keep a group alive with no liberties left. Once it lapses,
    // that group is taken off the board (credited to no one).
    const raw = board.toArray();
    for (const idx of lapsedWards) {
      const code = raw[idx];
      if (!isPlayerStone(code) || this.isWarded(idx)) continue;
      for (const view of viewsOf(code)) {
        if (!isPlayerStone(raw[idx])) break; // already taken with its other group
        const { group, liberties } = findGroup(raw, size, idx % size, Math.floor(idx / size), view);
        if (liberties > 0 || group.some((p) => this.isWarded(boardIndex(size, p.x, p.y)))) continue;
        for (const p of group) {
          const pIdx = boardIndex(size, p.x, p.y);
          raw[pIdx] = 0;
          board[pIdx] = 0;
        }
      }
    }
  }

  /** Clears cells the storm burnt or a river creature took; pays consolation to the owners of removed stones. */
  private removePieces(indices: number[], byColor: number): number {
    const board = this.state.board;
    let removed = 0;
    for (const idx of indices) {
      const code = board[idx];
      if (code === 0) continue;
      if (code === DRIFTWOOD) {
        this.removeEffectsAt("drift", idx);
      } else {
        const owner = ownerOf(code);
        const victim = this.state.players.find((p) => p.color === owner);
        if (victim && owner !== byColor) victim.fireflies += CONSOLATION_PER_STONE;
      }
      board[idx] = 0;
      removed += 1;
    }
    return removed;
  }

  /**
   * Player indices in turn order: by color (1 -> 2 -> 3 -> 4), so turns
   * alternate black and white whatever order people joined in. (The array
   * itself stays in join order: reordering an ArraySchema in the same patch
   * as a push corrupts client state.)
   */
  private turnOrder(): number[] {
    return this.state.players
      .map((p, i) => ({ color: p.color, i }))
      .sort((a, b) => a.color - b.color)
      .map((o) => o.i);
  }

  private advanceTurn() {
    const leaving = this.state.players[this.state.turnIndex];
    if (leaving) {
      if (leaving.jar > 0) leaving.jar -= 1;
      leaving.extra = 0; // an unused second stone is lost with the turn
    }
    this.recorder?.capture(this.state); // the turn's stone, item or pass
    this.noteEvent(leaving?.color ?? 0, this.state.turnCount); // the turn's own line, before the weather writes over it
    this.movedAt = Date.now();
    this.state.turnCount += 1;
    if (this.state.turnCount >= this.state.storm.until) this.resolveStormCaptures();
    const order = this.turnOrder();
    this.state.turnIndex = order[(order.indexOf(this.state.turnIndex) + 1) % order.length];
    this.expireEffects();
    // The river's die first, so a creature still on the pier blocks its kind
    // even on the turn its timer runs out. Then those whose timer has run out
    // act, on the board the fires and seeds left: what they take is part of
    // the position the ko rule remembers.
    if (isRollTurn(this.state.turnCount, this.riverEvery) && this.marketOpen()) this.rollForCreature();
    this.creaturesAct();
    this.positions.record(this.state.board.toArray());
    if (isRollTurn(this.state.turnCount, this.stormEvery)) this.rollForStorm();
    this.flushRiverNews(); // after the storm, which writes its event afresh
    // What the turn change brought: seeds grown, fires out, a storm, a river
    // creature come or gone with the stones it took (and its news, just added).
    this.recorder?.capture(this.state);
    this.noteEvent(0, this.state.turnCount); // what the turn change brought, if it wrote a line of its own
    this.scheduleBotTurn();
    this.mailTurn();
  }

  // ---- weather ---------------------------------------------------------------

  /**
   * Every `stormEvery` turns a D20 is rolled out of sight, plus one for every
   * calm roll since the last storm. At 20 the sky opens: lightning hits up to
   * stormStrikes(size) random points, and each one catches fire for FIRE_ROUNDS
   * rounds. A stone standing there burns with it and is gone when the fire
   * dies; until then nobody may play on that point. Warded points and points
   * already alight are never struck.
   */
  private rollForStorm() {
    const state = this.state;
    if (state.status !== "playing") return;

    const roll = rollDie();
    state.storm.roll = roll;
    state.storm.rolledAt = state.turnCount;

    const size = state.size;
    const candidates: number[] = [];
    for (let idx = 0; idx < size * size; idx++) {
      if (!this.isWarded(idx) && !this.isBurning(idx) && !this.isSprouting(idx)) candidates.push(idx);
    }
    if (!isStormRoll(roll, state.storm.calm) || candidates.length === 0) {
      state.storm.calm += 1; // calm: the next roll is likelier
      this.updateForecast();
      return;
    }
    state.storm.calm = 0;
    this.updateForecast();

    const struck = pickStrikes(candidates, Math.random, stormStrikes(size));
    let stonesHit = 0;
    for (const idx of struck) {
      const x = idx % size;
      const y = Math.floor(idx / size);
      if (state.board[idx] !== 0) stonesHit += 1;
      this.addEffect("fire", x, y, 0, FIRE_ROUNDS);
    }
    state.storm.strikes = struck.length;
    state.storm.strike0 = struck[0] ?? -1;
    state.storm.strike1 = struck[1] ?? -1;
    state.storm.strike2 = struck[2] ?? -1;
    state.storm.bolts.clear();
    for (const idx of struck) state.storm.bolts.push(idx);
    state.storm.until = state.turnCount + FIRE_ROUNDS * state.players.length;
    state.storm.seq += 1;
    state.lastEvent =
      `A thunderstorm breaks: ${struck.length} lightning strike${struck.length === 1 ? "" : "s"}` +
      `${stonesHit ? `, ${stonesHit} stone${stonesHit === 1 ? "" : "s"} alight` : ""}. ` +
      `The fires burn for ${FIRE_ROUNDS} rounds.`;
  }

  // ---- the river crab and the river spirit (rules/river.ts) ------------------------

  /** News from the river this turn, added to the turn's event once it is written (flushRiverNews). */
  private riverNews: string[] = [];

  /** Adds the river's news to the turn's event, so whatever the turn did still reads first. */
  private flushRiverNews() {
    for (const text of this.riverNews.splice(0)) {
      const event = this.state.lastEvent.trim();
      this.state.lastEvent = event ? `${event}${/[.!?]$/.test(event) ? "" : "."} ${text}` : text;
    }
  }

  /** The Night Market opens for the whole table at once, when shopAfter rounds are done; no creature comes before anyone could buy a Bait. */
  private marketOpen(): boolean {
    return this.state.turnCount >= this.state.shopAfter * this.state.players.length;
  }

  private creatureOf(kind: CreatureKind): CreatureState {
    return this.state.river[kind];
  }

  private creatureReachOf(c: CreatureState): number[] {
    return [c.reach0, c.reach1, c.reach2].filter((idx) => idx >= 0);
  }

  /** The creature as the news names it: "river crab" or "river spirit". */
  private creatureName(c: CreatureState): string {
    return `river ${c.kind}`;
  }

  /**
   * Every `riverEvery` turns a D6 is rolled. On a 5 or 6 a creature climbs out
   * of the river onto the pier, the crab two times in three, the spirit one in
   * three, at a spot whose reach keeps clear of any other creature's. Its timer
   * runs RIVER_ROUNDS rounds. A kind already out is not brought twice: that
   * roll brings nothing, as a 1 to 4 does, and the next has the same odds.
   */
  private rollForCreature() {
    const state = this.state;
    const river = state.river;
    if (state.status !== "playing") return;

    const roll = rollRiverDie(this.riverRandom);
    river.roll = roll;
    river.rolledAt = state.turnCount;
    river.came = "";
    if (!creatureRisesOn(roll)) return;

    const kind = pickKind(this.riverRandom);
    const c = this.creatureOf(kind);
    if (c.out) return;
    const taken = CREATURE_KINDS.filter((k) => k !== kind && this.creatureOf(k).out).flatMap((k) => this.creatureReachOf(this.creatureOf(k)));
    const spot = pickSpot(state.size, this.riverRandom, taken);
    if (!spot) return;

    const reach = creatureReach(state.size, spot.x, spot.y);
    c.side = spot.side;
    c.x = spot.x;
    c.y = spot.y;
    c.reach0 = reach[0] ?? -1;
    c.reach1 = reach[1] ?? -1;
    c.reach2 = reach[2] ?? -1;
    c.rose = state.turnCount;
    c.by = state.turnCount + timerTurns(state.players.length);
    c.took0 = c.took1 = c.took2 = -1;
    c.fed = false;
    c.fromSide = "";
    c.fromX = c.fromY = -1;
    c.out = true;
    c.seq += 1;
    river.came = kind;
    this.riverNews.push(
      `A ${this.creatureName(c)} climbs out of the water beside (${spot.x}, ${spot.y}): ` +
        `in 3 rounds it will ${kind === "crab" ? "pinch a stone" : "steal every stone"} within its reach.`
    );
  }

  /**
   * A creature whose timer has run out acts and goes back into the water: the
   * crab pinches one of the stones within its reach, picked at random, the
   * spirit steals every one. Neither can take what a ward or a fog shields,
   * nor a stone it can't see under a mist, and driftwood is no stone. Nobody is
   * credited the stones; their owners get the consolation fireflies.
   */
  private creaturesAct() {
    const state = this.state;
    for (const kind of CREATURE_KINDS) {
      const c = this.creatureOf(kind);
      if (!c.out || state.turnCount < c.by) continue;

      const candidates = this.creatureReachOf(c).filter((idx) => this.creatureCanTake(idx));
      const taken = takes(kind, candidates, this.riverRandom);
      if (taken.length) this.removePieces(taken, 0);
      c.took0 = taken[0] ?? -1;
      c.took1 = taken[1] ?? -1;
      c.took2 = taken[2] ?? -1;
      c.out = false;
      const where = taken.map((idx) => `(${idx % state.size}, ${Math.floor(idx / state.size)})`).join(", ");
      this.riverNews.push(
        taken.length
          ? `The ${this.creatureName(c)} ${kind === "crab" ? "pinches" : "steals"} the stone${taken.length === 1 ? "" : "s"} on ${where} and goes back into the water.`
          : `The ${this.creatureName(c)} finds no stone within reach and goes back into the water.`
      );
    }
  }

  /** A stone a creature could take from here: a player's stone no ward or fog shields and no mist hides. */
  private creatureCanTake(idx: number): boolean {
    return isPlayerStone(this.state.board[idx]) && !this.isWarded(idx) && this.effectAt("mist", idx) === undefined;
  }

  /**
   * A Bait tossed on edge point `idx` by the player of `color`: the creature
   * nearer to it along the ring (the crab on a tie) walks over along the frame
   * and faces it, with its reach moved along and its timer as it was. The spirit
   * takes every stone in reach, so it only ever goes defensively (D-Q3): refused
   * when the new reach holds a stone of another player that it could take. The
   * crab takes one stone and may be lured onto anyone's. Also refused off the
   * ring, with nothing out, and on the point it already faces.
   */
  private lureCreature(idx: number, color: number): boolean {
    const size = this.state.size;
    const out = CREATURE_KINDS.map((k) => this.creatureOf(k))
      .filter((c) => c.out)
      .map((c) => ({ kind: c.kind as CreatureKind, at: boardIndex(size, c.x, c.y), c }));
    const near = nearerCreature(size, idx, out);
    if (!near || near.at === idx) return false;
    const spot = spotFacing(size, idx, near.at);
    if (!spot) return false;
    const reach = creatureReach(size, spot.x, spot.y);
    if (near.kind === "spirit" && reach.some((i) => this.creatureCanTake(i) && ownerOf(this.state.board[i]) !== color)) return false;

    const c = near.c;
    c.fromSide = c.side;
    c.fromX = c.x;
    c.fromY = c.y;
    c.side = spot.side;
    c.x = spot.x;
    c.y = spot.y;
    c.reach0 = reach[0] ?? -1;
    c.reach1 = reach[1] ?? -1;
    c.reach2 = reach[2] ?? -1;
    c.seq += 1;
    this.riverNews.push(`The ${this.creatureName(c)} walks over to (${spot.x}, ${spot.y}) for the bait.`);
    return true;
  }

  /** Puts the chance of the next roll breaking a storm, in numbers and in words, where clients can read it. */
  private updateForecast() {
    const storm = this.state.storm;
    storm.chance = Math.round(stormChance(storm.calm) * 100);
    storm.level = stormLevel(storm.calm);
  }

  // ---- outside bots (the HTTP API, api/) ---------------------------------------------------
  //
  // A program holds a seat by its bot id (data/bots.json): the seat's key is outsideKey(id), saved
  // with the game, and its session id starts with API_SESSION, so no socket and no key a browser can
  // send is ever that seat. The API's handlers find the room in this process and come in through
  // these, which reach the same judge and apply* functions a socket's messages do. Nothing here
  // waits on the bot: the table's own turn order is all there is (a correspondence table has no clock).

  /** The seat this outside bot holds here: its own, not one a keeper took over after it resigned. */
  outsideSeatFor(botId: string): PlayerState | undefined {
    const key = outsideKey(botId);
    return this.state.players.find((p) => outsideSeated(p) && !p.bot && this.seatKeys.get(p.color) === key);
  }

  /**
   * Sits the bot down at this table, as onJoin does a person: null when it sat down, otherwise why
   * not. Any correspondence table still gathering its players, private (the owner tells the bot its id)
   * or public (the bot found it on the home screen's list), takes an outside bot once a person sits at
   * it; a live table, and one another bot opened, are "not_found", as if they were not here. A bot the
   * table's creator sent away is "kicked". The fourth seat starts the game as ever.
   */
  seatOutside(bot: { id: string; name: string }): { code: OutsideCode; message: string } | null {
    if (!this.slow || this.hostedByBot) return { code: "not_found", message: "There is no such table." };
    if (this.kickedBots.has(bot.id)) return { code: "kicked", message: "The person who opened this table sent you away: you cannot sit down at it again." };
    if (this.outsideSeatFor(bot.id)) return { code: "already_seated", message: "You already sit at that table." };
    if (this.state.status !== "waiting" || this.state.players.length >= MAX_PLAYERS) {
      return { code: "table_closed", message: "That table has started, or is full." };
    }
    if (!this.state.players.some(isPerson)) return { code: "table_closed", message: "Nobody has sat down at that table yet." };
    const open = gamesForOutsideBot(bot.id).filter((g) => g.room.state.status !== "finished").length;
    if (open >= CORRESPONDENCE_SEATS_PER_KEY) {
      return { code: "too_many_games", message: `You already sit at ${CORRESPONDENCE_SEATS_PER_KEY} correspondence games. Finish one, or resign a seat, first.` };
    }
    this.sitOutside(bot);
    this.fillUp();
    return null;
  }

  /** The seat itself, for seatOutside and seatOutsideHost: a free colour, a name no other seat has, the bot's key. */
  private sitOutside(bot: { id: string; name: string }) {
    this.dirty = true;
    const player = new PlayerState();
    // Not a session id any socket can hold; and not the bot's id either, which the schema would tell every browser.
    player.sessionId = `${API_SESSION}${randomBytes(8).toString("hex")}`;
    const name = sanitizeName(bot.name);
    player.name = this.freeName(looksLikeBot(name) ? `${name}.bot` : name);
    player.fireflies = this.startingFireflies;
    this.dealStoneCard(player);
    // As onJoin: a colour pairing nobody at the table holds yet.
    const taken = new Set(this.state.players.map((p) => p.color));
    const free = [1, 2, 3, 4].filter((c) => !taken.has(c));
    player.color = free[Math.floor(Math.random() * free.length)];
    this.state.players.push(player);
    this.keepKey(player.color, outsideKey(bot.id));
    this.state.lastEvent = `${player.name} joined as player ${player.color}`;
    this.publishSeats();
  }

  /**
   * Opens this fresh, empty, public correspondence table for the bot (POST /api/v1/games): the bot sits
   * down, `bots` different server bots (0 to 2, drawn at random from the ones the lobby offers) take
   * seats beside it, and the rest stay free for whoever finds the table on the home screen; the fourth
   * seat starts the game as ever. Null when it is opened, otherwise why not, and then nobody sits.
   * Until a visitor comes the bot's seat is what holds the table (holdsTable), and it closes unfilled
   * after CORRESPONDENCE_FILL_MS like any other.
   */
  seatOutsideHost(bot: { id: string; name: string }, options: { bots?: unknown }): { code: OutsideCode; message: string } | null {
    if (!this.slow || this.state.private) return { code: "not_found", message: "There is no such table." };
    const wanted = options?.bots;
    if (typeof wanted !== "number" || !Number.isInteger(wanted) || wanted < 0 || wanted > OUTSIDE_HOST_BOTS_MAX) {
      return { code: "bad_request", message: `bots is how many server bots take a seat beside yours: 0 to ${OUTSIDE_HOST_BOTS_MAX}, one seat stays free for a visitor.` };
    }
    if (this.state.status !== "waiting" || this.state.players.length > 0) return { code: "table_closed", message: "That table is already in use." };
    const refused = outsideOpenRefusal(bot.id);
    if (refused) return refused;

    this.hostedByBot = true;
    this.sitOutside(bot);
    const ids = RECRUIT_IDS.slice();
    for (let n = 0; n < wanted; n++) {
      const id = ids.splice(this.rng.below(ids.length), 1)[0];
      const style = recruitStyle(id);
      if (style) this.addBot(id, style);
    }
    this.countBotSeats();
    this.publishSeats();
    return null;
  }

  /**
   * What the bot may do at its seat: play a stone, pass, or resign. The body is checked strictly
   * (outside.ts parseAction); a stone goes through the board's own say (judgeMove) and then
   * applyMove, a pass through applyPass, a resign through applyGiveUpSeat, so the table cannot tell
   * it from a socket's message. Items, the market and the Kata are not on offer, and nothing at the
   * table ever waits for them.
   */
  outsideMove(botId: string, raw: unknown): OutsideResult {
    this.dirty = true;
    const no = (code: OutsideCode, message: string, reason?: MoveRefusal): OutsideRefusal => ({ ok: false, code, message, ...(reason ? { reason } : {}) });
    const seat = this.outsideSeatFor(botId);
    if (!seat) return no("not_found", "You have no seat at that table.");
    const action = parseAction(raw);
    if (typeof action === "string") return no("bad_request", action);

    const index = this.state.players.indexOf(seat);
    const { status } = this.state;
    if (status === "finished") return no("game_over", "That game is over.");
    if (action.action === "resign") {
      // At a waiting table the seat is free again; in a game under way a lantern keeper plays it on.
      this.applyGiveUpSeat(index);
      this.dropKey(seat.color);
      return { ok: true };
    }
    if (status !== "playing") return no("not_started", "That table is still waiting for its fourth seat.");
    if (index !== this.state.turnIndex) return no("not_your_turn", "It is not your turn.");

    if (action.action === "pass") {
      const refused = this.applyPass(index);
      if (refused !== null) return no("illegal_move", refused || "That pass was refused.");
    } else {
      const judged = this.judgeMove(index, action.x, action.y, action.axis);
      if (judged.refusal) return no("illegal_move", judged.refusal.message || REFUSAL_WORDS[judged.refusal.reason], judged.refusal.reason);
      const refused = this.applyMove(index, { x: action.x, y: action.y, axis: action.axis });
      if (refused !== null) return no("illegal_move", refused || "That stone was refused.");
    }
    this.refreshSeen(); // the stone is in `seen` at once, whenever the next patch goes out
    return { ok: true };
  }

  /**
   * The game as the bot's seat is shown it (outside.ts outsideView), with the stones it may play when
   * `withLegal`. Undefined when the bot has no seat here.
   */
  outsideGame(botId: string, withLegal: boolean): OutsideGame | undefined {
    const seat = this.outsideSeatFor(botId);
    if (!seat) return undefined;
    this.refreshSeen(); // asked between patches, as a bot's view is
    return outsideView(this.state, seat, this.roomId, withLegal ? this.legalFor(seat) : undefined, this.hostedByBot);
  }

  /**
   * Every point a stone of the seat's may go on, by the board's own say (judgeMove), for each of its two
   * colours. Only what a person in the seat could tell is listed: a point under a fog or a rival's mist is
   * never listed, whether or not a stone lies there; there is no list at all off turn, outside a game
   * under way, or while the storm's grey hides whose stones are whose (a list worked out on the true board
   * would give that away).
   */
  private legalFor(seat: PlayerState): Legal {
    const state = this.state;
    if (state.status !== "playing") return { why: "not_playing" };
    if (state.players[state.turnIndex] !== seat) return { why: "not_your_turn" };
    if (state.turnCount < state.storm.until) return { why: "storm_grey" };

    const size = state.size;
    const fogged = new Set<number>();
    const mistOwner = new Map<number, number>();
    for (const e of state.effects) {
      if (e.until <= state.turnCount) continue;
      const i = boardIndex(size, e.x, e.y);
      if (e.kind === "fog") fogged.add(i);
      else if (e.kind === "mist" && !mistOwner.has(i)) mistOwner.set(i, e.owner);
    }
    const playerIndex = state.players.indexOf(seat);
    const stones: LegalStones = { base: [], pattern: [] };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = boardIndex(size, x, y);
        const unseen = fogged.has(i) || (mistOwner.has(i) && mistOwner.get(i) !== seat.color);
        if (unseen || state.board[i] !== 0) continue;
        for (const axis of ["base", "pattern"] as const) {
          if (!this.judgeMove(playerIndex, x, y, axis).refusal) stones[axis].push([x, y]);
        }
      }
    }
    return { stones };
  }

  // ---- bots ------------------------------------------------------------------

  /**
   * Everything a bot may see, flattened off the synced state. Its board is what
   * a human in its seat is sent (findings B13): `seen` plus its own misted
   * stones, so fog, a rival's mist and the storm's grey hide from bots too.
   */
  private botView(playerIndex: number): BotView {
    const player = this.state.players[playerIndex];
    const action = this.state.action;
    this.refreshSeen(); // bots act between patches, so bring `seen` up to date first
    const board = this.state.seen.toArray();
    const misted = player.misted;
    for (let i = 0; i + 1 < misted.length; i += 2) board[misted[i]] = misted[i + 1];
    // The questions the bots ask per stone, per candidate (isWarded and the
    // rest), answered off masks built in one pass over the effects rather than
    // by a walk of the list on every call (findings P3). The answers are the
    // room's own (effectAt, reservedFor...): the first effect of a kind on a
    // point counts, a lapsed one for nothing.
    const size = this.state.size;
    const n = size * size;
    const turnCount = this.state.turnCount;
    const warded = new Uint8Array(n); // a ward or a fog
    const fogged = new Uint8Array(n);
    const burning = new Uint8Array(n);
    const seeded = new Uint8Array(n); // a seed at any step
    const padOwner = new Uint8Array(n); // a lily pad's owner
    const sproutOwner = new Uint8Array(n); // a seed past its first round: its planter's point
    // A rival's mist is drawn for everybody, so like a human (hoverKind) a bot
    // knows not to play under it without knowing what, if anything, is there.
    const rivalMist = new Set<number>();
    for (const e of this.state.effects) {
      if (e.until <= turnCount) continue;
      const i = boardIndex(size, e.x, e.y);
      switch (e.kind) {
        case "ward":
          warded[i] = 1;
          break;
        case "fog":
          warded[i] = 1;
          fogged[i] = 1;
          break;
        case "fire":
          burning[i] = 1;
          break;
        case "lily":
          if (!padOwner[i]) padOwner[i] = e.owner;
          break;
        case "seed":
          seeded[i] = 1;
          if (!sproutOwner[i] && this.seedStepOf(e) > 1) sproutOwner[i] = e.owner;
          break;
        case "mist":
          if (e.owner !== player.color) rivalMist.add(i);
          break;
      }
    }
    return {
      board,
      size: this.state.size,
      color: player.color,
      lastMove: action.seq > 0 && action.x >= 0 ? { x: action.x, y: action.y } : null,
      fireflies: player.fireflies,
      rounds: Math.floor(this.state.turnCount / this.state.players.length),
      scoring: this.state.scoring as ScoringMode,
      seats: this.state.players.length,
      order: this.orderAfter(playerIndex),
      passes: this.state.passes,
      prisoners: { base: player.basePrisoners, pattern: player.patternPrisoners },
      powerups: Array.from(player.powerups),
      bought: Array.from(player.bought),
      shopAfter: this.state.shopAfter,
      market: Array.from(this.state.market).map((m) => ({
        id: m.id,
        price: m.price,
        left: m.left,
        share: m.share,
      })),
      handLimit: HAND_LIMIT,
      card: Array.from(player.card),
      isWarded: (idx) => warded[idx] === 1,
      lilyOwnerAt: (idx) => padOwner[idx] || sproutOwner[idx],
      isBurning: (idx) => burning[idx] === 1,
      isFogged: (idx) => fogged[idx] === 1 || rivalMist.has(idx), // "may not play here, can't see why"
      hasSeed: (idx) => seeded[idx] === 1,
      // The haiku lines still to collect, and this bot's level in each haiku.
      haiku: Array.from(this.state.haiku)
        .filter((h) => !h.by)
        .map((h) => ({ idx: boardIndex(this.state.size, h.x, h.y), haiku: h.haiku, line: h.line })),
      haikuLevels: Object.fromEntries(HAIKU.map((h, i) => [h.id, Number(player.haikuLines[i] ?? 0)])),
      jar: player.jar,
      mist: player.mist,
      twin: player.twin,
      extra: player.extra,
      repeats: (board) => this.positions.repeats(board),
      retakesKo: (idx, captured) => this.kos.blocks(idx, captured, this.state.turnCount),
      // The river creatures stand in plain sight, timers and all.
      creatures: CREATURE_KINDS.map((k) => this.creatureOf(k))
        .filter((c) => c.out)
        .map((c) => ({
          kind: c.kind,
          at: boardIndex(this.state.size, c.x, c.y),
          reach: this.creatureReachOf(c),
          turnsLeft: c.by - this.state.turnCount,
        })),
    };
  }

  /**
   * Hands the turn over if the seat on turn is a bot's. The pause before it
   * plays is not decoration: without it four bots resolve a whole round inside
   * one tick and the client's animations (diffTurn) get stampeded.
   */
  private scheduleBotTurn() {
    // Asked for again while this very turn is being read -- a seat elsewhere at
    // the table was just handed to a bot, say: the turn is under way, and
    // starting it over would shop and light its free items a second time.
    const reading = this.botReading;
    if (
      reading &&
      this.state.status === "playing" &&
      reading.turn === this.state.turnCount &&
      reading.playerIndex === this.state.turnIndex &&
      this.state.players[reading.playerIndex]?.bot &&
      this.state.players.some(isPerson) // with nobody left to watch, the table closes below instead
    ) {
      return;
    }
    this.stopBotThinking();
    if (this.state.status !== "playing") return;

    const player = this.state.players[this.state.turnIndex];
    if (!player || (!player.bot && !openSeated(player))) return;

    // A table of nothing but bots would play on for ever and keep the machine
    // awake -- fly.io only scales to zero while it is idle. Nobody left to
    // watch, so the room closes.
    if (!this.state.players.some(isPerson)) {
      void this.disconnect();
      return;
    }
    if (!player.bot) return; // an open seat: the game waits for someone to take it

    this.botTimer = this.clock.setTimeout(() => {
      this.runBotTurn();
      this.refreshSeen(); // the clock ticks after onBeforePatch: the stone goes out with its turn
    }, this.state.botPace === BOT_PACE_INSTANT ? 0 : this.botThinkMs());
  }

  /**
   * "Set bot pace", from the table's creator, in any game not yet finished: `{ pace: "instant" }` makes every server bot
   * play the moment its turn comes, `{ pace: "think" }` gives them their ten seconds again (GoState.botPace). A bot that is
   * waiting on its turn has its wait set afresh at the new pace, so the switch is felt at once. Anyone else is told only the
   * creator sets it; a pace that is neither, no message and a finished game change nothing.
   */
  private handleSetBotPace(client: Client, message: unknown) {
    if (this.state.status === "finished") return;
    const seat = this.findPlayerIndex(client.sessionId);
    if (seat === -1) return;
    const creator = this.creator();
    if (!creator || creator.sessionId !== client.sessionId) {
      this.notice(client, "Only the table's creator sets how fast the bots move.");
      return;
    }
    const pace = (message as { pace?: unknown } | null | undefined)?.pace;
    if (pace !== BOT_PACE_INSTANT && pace !== BOT_PACE_THINK) return;
    if (pace === this.state.botPace) return;
    this.dirty = true;
    this.state.botPace = pace;
    this.state.lastEvent = pace === BOT_PACE_INSTANT ? `${creator.name} sets the bots to move instantly` : `${creator.name} gives the bots ${BOT_MOVE_MS / 1000} seconds a move`;
    if (this.state.status === "playing") this.scheduleBotTurn();
  }

  /**
   * How long a bot takes before it plays: ten seconds at every table (a seat a bot took over from a leaver and a
   * table restored from its snapshot included, they go through scheduleBotTurn too). The reading that follows
   * (readBotTurn) is a few tens of milliseconds on top.
   */
  protected botThinkMs(): number {
    return botThinkOverride() ?? BOT_MOVE_MS;
  }

  /** The debug table's pause: 0.7 to 1.4 s, drawn from the room's own generator. */
  protected quickBotThinkMs(): number {
    return DEBUG_BOT_THINK_MIN_MS + this.rng.below(DEBUG_BOT_THINK_SPREAD_MS);
  }

  private runBotTurn() {
    this.dirty = true;
    this.botTimer = undefined;
    if (this.state.status !== "playing") return;

    const playerIndex = this.state.turnIndex;
    const player = this.state.players[playerIndex];
    if (!player || !player.bot) return;

    const style = this.botStyles.get(player.sessionId) ?? temperamentFor(playerIndex);

    // Nothing left to play for: the rest of the table has passed in a row, so
    // this turn ends the game. No sense shopping on the way out.
    if (this.state.passes >= this.state.players.length - 1) {
      this.applyPass(playerIndex);
      return;
    }

    // Buying never takes the turn, so it happens first and the action is then
    // chosen from a hand that already holds what was bought.
    const buy = chooseBuy(this.botView(playerIndex), style);
    if (buy) this.applyBuy(playerIndex, buy);

    // Stones for the Stone Card from what the purse still holds, as many as the
    // bot's style lets it buy; each one costs more than the last.
    for (let i = 0; i < CARD_CELLS; i++) {
      const cell = chooseCardUpgrade(this.botView(playerIndex), style, this.rng);
      if (cell === null || this.applyUpgradeCard(playerIndex, { cell, axis: "base" }) !== null) break;
    }

    // Then whatever in the hand costs no turn (Stepping Stones, Mist, a
    // Firefly Jar...), one at a time so each sees what the last one lit. The
    // cap is only a guard: every one of them stops asking once it is lit.
    for (let i = 0; i < HAND_LIMIT; i++) {
      const view = this.botView(playerIndex);
      const free = chooseFree(view, style, rankMoves(view, style));
      if (!free || this.applyUsePowerup(playerIndex, { id: free.id, target: free.target }) !== null) break;
    }

    // Under the storm's grey the bot can't tell its stones from anyone's, and a
    // style would read every grey stone as a wall (and a judging one might just
    // pass). It plays any point it can, as the drifter does, until it clears.
    const blind = this.state.turnCount < this.state.storm.until;
    const pending = startAction(this.botView(playerIndex), blind ? randomStyle() : style, this.rng);
    if (pending.reading) this.readBotTurn(playerIndex, player.sessionId, pending);
    else this.actBot(playerIndex, pending.finish());
  }

  /**
   * A bot's reading, a slice at a time. Between two slices the event loop
   * turns, so messages, patches and every other table's timers get their go;
   * the stone lands when the reading is done, a fraction of a second after the
   * bot's pause. Everything the reading needs was copied when it started
   * (bots/index.ts startAction), so nothing here reads the table until the end
   * -- and at the end the turn must still be this bot's: the game may be over
   * or the table closed, and should a seat ever go back from a bot to a person,
   * the turn is the person's.
   *
   * A slice runs from the event loop, not from a handler Colyseus guards. An
   * error in one would reach the process, which Colyseus answers by shutting
   * every room down; so each slice is guarded here and the error handed to the
   * room, as an error in the bot's timer always was.
   */
  private readBotTurn(playerIndex: number, sessionId: string, pending: PendingAction) {
    const mine = { turn: this.state.turnCount, playerIndex, dropped: false };
    this.botReading = mine;
    const slice = readingSlice(this.state.size);
    const work = () => {
      if (mine.dropped) return;
      try {
        if (!pending.reading!.step(slice)) {
          setImmediate(work);
          return;
        }
        if (this.botReading === mine) this.botReading = undefined;
        const seat = this.state.players[playerIndex];
        if (
          this.state.status !== "playing" ||
          this.state.turnCount !== mine.turn ||
          this.state.turnIndex !== playerIndex ||
          !seat ||
          !seat.bot ||
          seat.sessionId !== sessionId
        ) {
          return;
        }
        this.dirty = true;
        this.actBot(playerIndex, pending.finish());
        this.refreshSeen(); // so the stone is in `seen` at once, whenever the next patch goes out
      } catch (error) {
        // The reading is over either way: left standing, it would swallow every later bot turn of this seat.
        if (this.botReading === mine) this.botReading = undefined;
        this.onUncaughtException(error instanceof Error ? error : new Error(String(error)), "readBotTurn");
      }
    };
    // The first slice waits its turn too: the call that started the reading returns at once.
    setImmediate(work);
  }

  /** Stops a bot that is waiting out its pause or reading its move: whatever it was about to do is not done. */
  private stopBotThinking() {
    this.botTimer?.clear();
    this.botTimer = undefined;
    if (this.botReading) this.botReading.dropped = true;
    this.botReading = undefined;
  }

  /** The combos in turn order after this seat, the seat's own last: what a bot that reads ahead plays out. */
  private orderAfter(playerIndex: number): number[] {
    const order = this.turnOrder();
    const at = order.indexOf(playerIndex);
    return order.map((_, step) => this.state.players[order[(at + 1 + step) % order.length]].color);
  }

  /** Plays what a bot chose, or passes for it. */
  private actBot(playerIndex: number, wanted: BotAction) {
    // A pass is a decision, not a failure: a bot with judgement hands the turn
    // on rather than spend it on a stone that gains it nothing, and every bot,
    // the drifter included, passes once the rest of the table has passed in a
    // row -- the game ends here rather than on whatever is still legal. Only an
    // action the rules refused falls through to the drifter below.
    if (wanted.kind === "pass") {
      this.applyPass(playerIndex);
      return;
    }
    if (this.takeBotAction(playerIndex, wanted) === null) return;

    // The rules had the last word and refused it. Any legal point at all keeps
    // the table moving; a board with nothing legal left on it makes the seat pass.
    const drifter = chooseAction(this.botView(playerIndex), randomStyle(), this.rng);
    if (drifter.kind !== "pass" && this.takeBotAction(playerIndex, drifter) === null) return;

    this.applyPass(playerIndex);
  }

  /** Puts a bot's action through the same path a client's message takes. Null when it was taken. */
  private takeBotAction(playerIndex: number, action: BotAction): string | null {
    if (action.kind === "move") {
      return this.applyMove(playerIndex, { x: action.x, y: action.y, axis: action.axis });
    }
    if (action.kind === "powerup") {
      const { id, target, target2, axis } = action;
      const turn = this.state.turnCount;
      const refused = this.applyUsePowerup(playerIndex, { id, target, target2, axis });
      // An item that keeps the turn (the 川 haiku at level 3): the bot still has its move to make.
      if (refused === null && this.state.turnCount === turn) this.scheduleBotTurn();
      return refused;
    }
    return "pass";
  }

  // ---- messages --------------------------------------------------------------
  //
  // Each message handler resolves the seat from the socket and then hands off
  // to an `apply*` addressed by seat alone, so a bot takes its turn through
  // exactly the code a client does. The apply side returns null when the action
  // was taken, and otherwise why it was refused -- an empty string for the
  // silent refusals a client is never told about.

  private handleMove(client: Client, message: MoveMessage) {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = this.applyMove(playerIndex, message);
    if (refused) this.notice(client, refused);
  }

  private applyMove(playerIndex: number, message: MoveMessage): string | null {
    if (!message || typeof message !== "object") return "";
    if (this.state.status !== "playing") return "";
    if (playerIndex !== this.state.turnIndex) return "";

    const { x, y } = message;
    const axis: StoneView = message.axis === "pattern" ? "pattern" : "base";
    const size = this.state.size;
    const judged = this.judgeMove(playerIndex, x, y, axis);
    if (judged.refusal) return judged.refusal.message;
    const { idx, code, rawBoard, captured, lily, seed } = judged;

    const board = this.state.board;
    const player = this.state.players[playerIndex];
    board[idx] = code;
    captured.forEach(({ point }) => {
      board[boardIndex(size, point.x, point.y)] = 0;
    });
    this.collectHaiku(idx, player);

    if (lily) this.removeEffectsAt("lily", idx);
    if (seed) this.removeEffectsAt("seed", idx); // trampled, or its planter played there first
    player.score += captured.length;
    this.creditPrisoners(player, captured);
    player.moves += 1;
    player.fireflies += FIREFLIES_PER_MOVE + this.captureFireflies(player, captured.length);
    this.clearPasses();

    // Which of its two stones the seat played is public, except under a Mist (the colour is the secret), and a Twin Wick stone is both.
    const stoneSeen = player.mist ? "" : code >= 10 ? "both" : code > 4 ? "pattern" : "base";
    if (player.twin) player.twin = false;
    if (player.mist) {
      player.mist = false;
      this.addEffect("mist", x, y, player.color, 1);
    }

    const turn = this.state.turnCount;
    this.kos.open(rawBoard, idx, captured, turn, turn + this.state.players.length);
    this.recordAction("move", "", x, y, player.color, { took: captured.length, stone: stoneSeen });
    const planter = seed && seed.owner !== player.color ? this.state.players.find((p) => p.color === seed.owner) : undefined;
    this.state.lastEvent = `${player.name} played (${x}, ${y})${
      captured.length ? `, captured ${captured.length}` : ""
    }${planter ? ` and trampled ${planter.name}'s seed` : ""}${smotheredNews(captured, player.color)}`;
    if (player.extra > 0) {
      // Stepping Stones: this stone was the first of two, so the turn stays put.
      player.extra -= 1;
      this.state.lastEvent += " -- and moves again";
      this.positions.record(this.state.board.toArray());
      this.recorder?.capture(this.state);
      this.scheduleBotTurn(); // a seat taken over by a bot mid-turn still has to play its second stone
      return null;
    }
    this.advanceTurn();
    return null;
  }

  /**
   * The board's say on a stone of this seat going on (x, y), on a copy, so a refused move never
   * touches the synced board: whether the point is on the board and free, not burning, fogged or
   * reserved by someone else's lily pad or seed, and the stone would not be captured at once or
   * break a ko rule. Whose turn it is, and what the game is doing, are for the caller. The words are
   * what a socket's player is shown: empty where the page stays silent (off the board, a taken
   * point). An outside bot is told the reason too (outsideMove).
   */
  private judgeMove(playerIndex: number, x: number, y: number, axis: StoneView): MoveJudgement {
    const refused = (reason: MoveRefusal, message: string): MoveJudgement => ({ refusal: { reason, message } });
    const size = this.state.size;
    if (!isOnBoard(size, x, y)) return refused("off_board", "");

    const board = this.state.board;
    const idx = boardIndex(size, x, y);
    if (board[idx] !== 0) return refused("occupied", "");

    const player = this.state.players[playerIndex];
    if (this.isBurning(idx)) return refused("burning", "That point is still burning after the storm.");
    if (this.isFogged(idx)) return refused("fog", "That point is lost in fog: no stone can be placed there.");
    const lily = this.reservedFor(idx);
    if (lily && lily !== player.color) {
      return refused(
        "reserved",
        this.effectAt("lily", idx) ? "That point is reserved by someone's lily pad." : "A seed is sprouting there: only its planter may play on it."
      );
    }
    const seed = this.effectAt("seed", idx);

    // Twin Wick: this stone shows both colours, whichever button was pressed.
    const code = player.twin ? twinCode(player.color) : stoneCode(player.color, axis);
    const rawBoard = board.toArray();

    rawBoard[idx] = code;

    const captured = applyCaptures(rawBoard, size, x, y, code, (i) => this.isWarded(i));

    if (captured.length === 0 && isSuicide(rawBoard, size, x, y)) {
      return refused("suicide", "No liberties there -- that stone would be captured at once.");
    }
    if (this.positions.repeats(rawBoard)) {
      return refused("ko", "Ko: that would bring back a board position that has stood before.");
    }
    if (this.kos.blocks(idx, captured, this.state.turnCount)) {
      return refused("ko", "Ko: that stone was only just taken in a ko -- it can't be taken back until its taker has moved again.");
    }
    return { idx, code, rawBoard, captured, lily, seed };
  }

  /**
   * Books each captured stone as a prisoner of the player who took it, on the
   * total of the colour that took it (goRules.prisonerAxis). Stones the storm
   * burnt or a river creature took are not prisoners: their owner is already
   * paid consolation fireflies, and nobody surrounded them. Nor are stones of a
   * colour the player holds, their own or their colour-partner's: they are
   * counted as smothered, for no points. Each stone also goes into the player's
   * colour split, as everyone saw it (captureSlot).
   */
  private creditPrisoners(player: PlayerState, captured: Captured[]) {
    const { size, status, turnCount, storm } = this.state;
    const grey = status !== "finished" && turnCount < storm.until; // as refreshSeen greys the board
    for (const c of captured) {
      const booked = prisonerAxis(player.color, c);
      if (booked === null) player.smothered += 1;
      else if (booked === "pattern") player.patternPrisoners += 1;
      else player.basePrisoners += 1;
      const idx = boardIndex(size, c.point.x, c.point.y);
      const unseen = this.effectAt("mist", idx) !== undefined || this.isFogged(idx);
      const slot = captureSlot(c, grey, unseen);
      player.captures[slot] += 1;
      if (slot === CAPTURES_GREY) this.stormCaptures.push({ color: player.color, slot: captureSlot(c, false, false) });
    }
  }

  /** The storm is over: what it took shows in its real colours now, for everyone. */
  private resolveStormCaptures() {
    for (const { color, slot } of this.stormCaptures) {
      const player = this.state.players.find((p) => p.color === color);
      if (!player) continue;
      player.captures[CAPTURES_GREY] -= 1;
      player.captures[slot] += 1;
    }
    this.stormCaptures = [];
  }

  /** Fireflies for `count` captures, doubled while the player's Firefly Jar is lit. */
  private captureFireflies(player: PlayerState, count: number): number {
    return FIREFLIES_PER_CAPTURE * count * (player.jar > 0 ? 2 : 1);
  }

  /**
   * Puts a stone on an empty point for an item (Ferry, Skiff, Echo Chime, a
   * growing seed): captures are made and credited, and it is refused (null,
   * nothing changed) when the point is burning, reserved by someone else's lily
   * pad or sprouting seed, the stone would have no liberties, or it breaks a ko
   * rule a move would (findings B12). A fresh seed under it is trampled. It
   * leaves the turn alone and opens no ko of its own.
   */
  private placeStoneFor(playerIndex: number, x: number, y: number, code: number): number | null {
    const placed = this.tryPlaceStone(playerIndex, x, y, code);
    return placed === "ko" ? null : placed;
  }

  /** placeStoneFor, but telling a ko refusal ("ko") apart from any other (null). */
  private tryPlaceStone(playerIndex: number, x: number, y: number, code: number, checkKo = true): number | "ko" | null {
    const size = this.state.size;
    const board = this.state.board;
    const player = this.state.players[playerIndex];
    const raw = board.toArray();
    const captured = this.landStone(raw, player.color, x, y, code);
    if (captured === null) return null;

    const idx = boardIndex(size, x, y);
    if (checkKo && (this.positions.repeats(raw) || this.kos.blocks(idx, captured, this.state.turnCount))) return "ko";
    const lily = this.reservedFor(idx);
    board[idx] = code;
    for (const { point } of captured) board[boardIndex(size, point.x, point.y)] = 0;
    if (lily) this.removeEffectsAt("lily", idx);
    this.removeEffectsAt("seed", idx); // a stone on a seed tramples it
    this.collectHaiku(idx, player);
    player.score += captured.length;
    this.creditPrisoners(player, captured);
    player.fireflies += this.captureFireflies(player, captured.length);
    return captured.length;
  }

  /**
   * The rules placeStoneFor goes by, on a plain board: puts `code` on (x, y) of
   * `raw` and lifts what it captures, or returns null and leaves `raw` as it was
   * when the point is off the board, taken, burning, fogged, under a rival's
   * lily pad or sprouting seed, or the stone would have no liberties. A Stone Card is tried out
   * on a copy with this before any of its stones touch the synced board.
   */
  private landStone(raw: number[], color: number, x: number, y: number, code: number): Captured[] | null {
    const size = this.state.size;
    if (!isOnBoard(size, x, y)) return null;
    const idx = boardIndex(size, x, y);
    if (raw[idx] !== 0 || this.isBurning(idx) || this.isFogged(idx)) return null;
    const lily = this.reservedFor(idx);
    if (lily && lily !== color) return null;

    raw[idx] = code;
    const captured = applyCaptures(raw, size, x, y, code, (i) => this.isWarded(i));
    if (captured.length === 0 && isSuicide(raw, size, x, y)) {
      raw[idx] = 0; // nothing was lifted, so this is all there is to undo
      return null;
    }
    return captured;
  }

  /** A stone or an item ends the run of passes: every seat may play on again. */
  private clearPasses() {
    this.state.passes = 0;
    for (const p of this.state.players) p.passed = false;
  }

  private handlePass(client: Client) {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = this.applyPass(playerIndex);
    if (refused) this.notice(client, refused);
  }

  /**
   * Passing takes the turn and places nothing. A stone or an item played in
   * between resets the count; once every seat has passed in a row the game ends.
   */
  private applyPass(playerIndex: number): string | null {
    if (this.state.status !== "playing") return "";
    if (playerIndex !== this.state.turnIndex) return "";

    const state = this.state;
    const player = state.players[playerIndex];
    state.passes += 1;
    player.passed = true;
    this.noteLast(player, "pass");
    if (state.passes >= state.players.length) {
      this.finishGame();
      return null;
    }
    state.lastEvent = `${player.name} passed (${state.passes} of ${state.players.length} in a row)`;
    this.advanceTurn();
    return null;
  }

  /** Scores the board the table's way (rules/endgame.ts; Japanese and Chinese tables without their dead stones) and closes the game. */
  private finishGame() {
    const state = this.state;
    this.stopBotThinking();

    // Chinese and Japanese tables take dead groups off before counting; the stones stay on
    // the real board for everyone to see, and only the count goes without them. On a Japanese
    // table the seats also book their share of the dead stones (rules/endgame.ts countGame).
    const { results, dead, owners, prisoners } = countGame(
      state.board.toArray(),
      state.size,
      state.scoring as ScoringMode,
      state.players.map((p) => p.color),
      state.players.map((p) => ({ base: p.basePrisoners, pattern: p.patternPrisoners }))
    );
    for (const at of dead) state.deadStones.push(at);
    state.players.forEach((player, i) => {
      player.basePrisoners = prisoners[i].base;
      player.patternPrisoners = prisoners[i].pattern;
      player.baseTerritory = results[i].baseTerritory;
      player.patternTerritory = results[i].patternTerritory;
      player.baseCounted = results[i].baseCounted;
      player.patternCounted = results[i].patternCounted;
      player.finalScore = results[i].score;
      player.tiebreak = results[i].tiebreak;
      player.place = results[i].place;
    });
    for (const owner of owners) state.territoryOwner.push(owner);

    // Turns stop here, so a storm still in its three rounds would leave its
    // weather hanging over the final board for good.
    if (state.storm.until > state.turnCount) state.storm.until = state.turnCount;
    this.resolveStormCaptures();
    // Nor is there a turn left for a river creature to act on: it goes back into the water.
    for (const kind of CREATURE_KINDS) {
      const c = this.creatureOf(kind);
      if (!c.out) continue;
      c.out = false;
      c.took0 = c.took1 = c.took2 = -1;
    }
    state.status = "finished";
    this.openViews();
    this.refreshSeen();

    const winners = state.players.filter((p) => p.place === 1);
    state.lastEvent =
      `Game over: ${winners.map((p) => p.name).join(", ")} ` +
      `${winners.length === 1 ? "wins" : "share first place"} with ${winners[0].finalScore}.`;
    this.recorder?.capture(this.state);
    this.saveHistory("finished");
    if (this.slow) {
      // The table stays, on disk too, so a player who was away finds the result (closeIfIdle ends that).
      notices().forgetRoom(this.roomId); // no turn is left to mail anyone about: the addresses go now, not with the table
      this.finishedAt = Date.now();
      this.dirty = true;
      this.saveSnapshot();
    } else {
      this.forgetSnapshot();
    }
  }

  /** A stall for this item, stocked for a full table: its copies shared, a fair share each. */
  private stall(def: PowerupDefinition): MarketItem {
    const item = new MarketItem();
    item.id = def.id;
    item.name = def.name;
    item.description = def.description;
    item.price = def.price;
    item.tier = def.tier;
    item.points = def.points ?? 1;
    item.free = !!def.free;
    item.stock = item.left = stallCopies(def.tier, MAX_PLAYERS);
    item.share = fairShare(item.stock, MAX_PLAYERS);
    return item;
  }

  private handleBuy(client: Client, message: BuyMessage) {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = this.applyBuy(playerIndex, message?.id);
    if (refused) this.notice(client, refused);
  }

  private applyBuy(playerIndex: number, id: string | undefined): string | null {
    if (typeof id !== "string") return "";
    if (this.state.status !== "playing") return "";
    const player = this.state.players[playerIndex];

    const definition = getPowerup(id);
    // Only what this match's market actually stocks: the registry still holds
    // every item, but only six are on sale (see marketStock).
    const stall = definition && this.state.market.find((m) => m.id === definition.id);
    if (!definition || !stall) return "";

    if (!this.marketOpen()) {
      return `The Night Market opens at the start of round ${this.state.shopAfter + 1}.`;
    }
    // The stall's copies are shared by the table, and nobody may take more than their share.
    const refused = stallRefusal(stall, copiesBought(player.bought, definition.id));
    if (refused) return refused;
    if (this.handCount(player) >= HAND_LIMIT) {
      return `Your hand only holds ${HAND_LIMIT} cards. Play one first.`;
    }
    if (player.fireflies < definition.price) {
      return `Not enough fireflies for ${definition.name}.`;
    }

    player.fireflies -= definition.price;
    player.powerups.push(definition.id);
    player.bought.push(definition.id);
    stall.left -= 1;
    this.state.lastEvent =
      stall.left === 0 ? `${player.name} bought the last ${definition.name}` : `${player.name} bought ${definition.name}`;
    return null;
  }

  private handleUsePowerup(client: Client, message: UsePowerupMessage) {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = this.applyUsePowerup(playerIndex, message);
    if (refused) this.notice(client, refused);
  }

  private applyUsePowerup(playerIndex: number, message: UsePowerupMessage): string | null {
    if (!message || typeof message.id !== "string") return "";
    if (this.state.status !== "playing") return "";
    if (playerIndex !== this.state.turnIndex) return "";

    const player = this.state.players[playerIndex];
    const inventoryIndex = player.powerups.findIndex((id) => id === message?.id);
    if (inventoryIndex === -1) return "";
    if (message.id === STONE_CARD) return this.applyPlayCard(playerIndex, message.target);

    // A haiku card plays as its haiku's power at the level reached (powerups/definitions.ts haikuPower).
    const definition = isHaikuCard(message.id) ? haikuPower(message.id, this.haikuLevel(player, message.id)) : getPowerup(message.id);
    if (!definition) return "";

    const t = message.target;
    const target = t && typeof t.x === "number" && typeof t.y === "number" ? { x: t.x, y: t.y } : undefined;
    const t2 = message.target2;
    const target2 = t2 && typeof t2.x === "number" && typeof t2.y === "number" ? { x: t2.x, y: t2.y } : undefined;
    const points = definition.points ?? 1;
    if (points >= 1 && !target) return `${definition.name} needs a point on the board.`;
    if (points >= 2 && !target2) return `${definition.name} needs a second point.`;
    const ctx: PowerupContext = {
      state: this.state,
      size: this.state.size,
      playerIndex,
      target: points >= 1 ? target : undefined,
      target2: points >= 2 ? target2 : undefined,
      axis: message.axis === "pattern" ? "pattern" : "base",
      axis2: message.axis2 === "pattern" || message.axis2 === "base" ? message.axis2 : undefined,
      isWarded: (idx) => this.isWarded(idx),
      lilyOwnerAt: (idx) => this.reservedFor(idx),
      isBurning: (idx) => this.isBurning(idx),
      addEffect: (kind, x, y, owner, rounds, axis) => this.addEffect(kind, x, y, owner, rounds, axis),
      creditCaptures: (captured) => {
        player.score += captured.length;
        this.creditPrisoners(player, captured);
        player.fireflies += this.captureFireflies(player, captured.length);
      },
      placeStone: (x, y, code) => this.placeStoneFor(playerIndex, x, y, code),
      reveal: (text) => {
        if (player.bot) return;
        this.clients.getById(player.sessionId)?.send("reveal", text);
      },
      lureCreature: (idx) => this.lureCreature(idx, player.color),
    };

    // A Ferry, a Skiff or the 川 haiku carries a stone: what stood on the picked
    // point, and what the player had taken, so the event can name the crossing.
    const size = this.state.size;
    const carried = points >= 2 && target && target2 ? this.state.board[boardIndex(size, target.x, target.y)] : 0;
    const scoreBefore = player.score, smotheredBefore = player.smothered;

    if (!definition.apply(ctx)) {
      return `${definition.name} can't be used there.`;
    }

    // The crossing in words: a stone that vanished here and appeared there read
    // as a kill to a player watching (room 8PvdrurpM, round 19).
    const moved =
      isPlayerStone(carried) &&
      this.state.board[boardIndex(size, target!.x, target!.y)] === 0 &&
      this.state.board[boardIndex(size, target2!.x, target2!.y)] === carried;
    const took = player.score - scoreBefore, smothered = player.smothered - smotheredBefore;
    const crossing = moved
      ? `, moving a stone from (${target!.x}, ${target!.y}) to (${target2!.x}, ${target2!.y})${took ? `, captured ${took}` : ""}${
          smothered ? `, smothered ${smothered} (no points)` : ""
        }`
      : "";

    player.powerups.splice(inventoryIndex, 1);
    const haiku = haikuOfCard(message.id);
    if (haiku && !player.haikuPlayed.includes(haiku.id)) player.haikuPlayed.push(haiku.id); // played once
    if (definition.free) {
      // Costs nothing but the item: no turn, no reset of the passes, and no animation
      // -- unless a stone crossed the board (the 川 haiku at level 3), which the clients
      // animate from the action.
      if (moved) this.recordAction("powerup", definition.id, target2!.x, target2!.y, player.color);
      this.noteLast(player, "item", { item: definition.id }); // the table's event line names it too
      this.state.lastEvent = `${player.name} used ${definition.name}${crossing}`;
      this.flushRiverNews(); // a Bait's creature going back
      return null;
    }
    this.clearPasses();
    // The action's point is where something lands: the destination for a Ferry.
    const at = (definition.points ?? 1) >= 2 ? target2! : target!;
    this.recordAction("powerup", definition.id, at.x, at.y, player.color);
    this.state.lastEvent = `${player.name} used ${definition.name}${crossing}`;
    this.advanceTurn();
    return null;
  }

  // ---- the Kata, once the Stone Card (rules/stoneCard.ts) ----------------------

  /** The seat's card while it is still in the hand, else null. */
  private cardInHand(player: PlayerState): number[] | null {
    if (player.card.length !== CARD_CELLS || !player.powerups.includes(STONE_CARD)) return null;
    return Array.from(player.card);
  }

  private handleUpgradeCard(client: Client, message: UpgradeCardMessage) {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = this.applyUpgradeCard(playerIndex, message);
    if (refused) this.notice(client, refused);
  }

  /**
   * One more stone on the card, on an empty point the player picks. The first
   * is free, the rest cost fireflies by how many are on the card already. Done
   * at any time until the game ends, turn or not, and it never takes the turn.
   */
  private applyUpgradeCard(playerIndex: number, message: UpgradeCardMessage): string | null {
    if (!message || typeof message !== "object") return "";
    if (this.state.status === "finished") return "";
    const player = this.state.players[playerIndex];
    const card = this.cardInHand(player);
    if (!card) return "";
    const { cell } = message;
    if (!Number.isInteger(cell) || cell < 0 || cell >= CARD_CELLS) return "";
    if (card[cell] !== CARD_EMPTY) return "";
    const cost = nextStoneCost(card);
    if (cost === null) return `Your ${STONE_CARD_NAME} is full.`;
    if (player.fireflies < cost) return `Not enough fireflies: the next stone on your ${STONE_CARD_NAME} costs ${cost}.`;

    player.fireflies -= cost;
    player.card[cell] = cellFor(message.axis === "pattern" ? "pattern" : "base");
    this.state.lastEvent = `${player.name} put a stone on their ${STONE_CARD_NAME} (${cardStones(card) + 1} of ${CARD_CELLS})`;
    return null;
  }

  private handleCardCell(client: Client, message: CardCellMessage, what: "flip" | "remove") {
    this.dirty = true;
    const playerIndex = this.findPlayerIndex(client.sessionId);
    if (playerIndex === -1) return;
    const refused = what === "flip" ? this.applyFlipCardStone(playerIndex, message) : this.applyRemoveCardStone(playerIndex, message);
    if (refused) this.notice(client, refused);
  }

  /** The card point's stone, if the message names one: its index, else -1. */
  private cardStoneAt(player: PlayerState, message: CardCellMessage): number {
    if (this.state.status === "finished" || !message || typeof message !== "object") return -1;
    const card = this.cardInHand(player);
    const { cell } = message;
    if (!card || !Number.isInteger(cell) || cell < 0 || cell >= CARD_CELLS) return -1;
    return card[cell] === CARD_EMPTY ? -1 : cell;
  }

  /**
   * A stone on the card switched to the player's other colour, for free. With an
   * axis it is switched to that colour (nothing to do if it shows it already),
   * so a click sent twice doesn't switch it back.
   */
  private applyFlipCardStone(playerIndex: number, message: CardCellMessage): string | null {
    const player = this.state.players[playerIndex];
    const cell = this.cardStoneAt(player, message);
    if (cell === -1) return "";
    const to = message.axis ? cellFor(message.axis) : player.card[cell] === CARD_PATTERN ? CARD_BASE : CARD_PATTERN;
    if (player.card[cell] === to) return "";
    player.card[cell] = to;
    return null;
  }

  /**
   * A stone taken off the card again. Nothing is refunded; the next stone just
   * costs what this one did. With an axis, only a stone of that colour comes off.
   */
  private applyRemoveCardStone(playerIndex: number, message: CardCellMessage): string | null {
    const player = this.state.players[playerIndex];
    const cell = this.cardStoneAt(player, message);
    if (cell === -1) return "";
    if (message.axis && player.card[cell] !== cellFor(message.axis)) return "";
    player.card[cell] = CARD_EMPTY;
    return null;
  }

  /**
   * Plays the Stone Card as the turn: its stones land centre first, then the
   * ring clockwise from the top-left, each as if placed on its own, and a
   * stone that could not land is tried again after the others (landCard), so
   * the order never decides what the shape does. A stone whose point is still
   * taken then (or burning, fogged, a rival's lily pad, off the board, or
   * without liberties) is simply not placed, and whatever stands there is
   * left alone. Tried out on a copy first, so a card that would land
   * nothing, or bring back an earlier board (ko), changes nothing at all.
   */
  private applyPlayCard(playerIndex: number, t: { x: number; y: number } | undefined): string | null {
    const player = this.state.players[playerIndex];
    const card = this.cardInHand(player);
    if (!card) return "";
    const size = this.state.size;
    if (!t || typeof t.x !== "number" || typeof t.y !== "number" || !isOnBoard(size, t.x, t.y)) {
      return `The ${STONE_CARD_NAME} needs a point on the board for its centre.`;
    }
    if (cardStones(card) === 0) return `Your ${STONE_CARD_NAME} is empty: put a stone on it first.`;
    const centre = { x: t.x, y: t.y };
    const landings = cardLandings(card, centre, player.color, size);

    const trial = this.state.board.toArray();
    let retakes = false;
    const landed = landCard(landings, (s) => {
      const took = this.landStone(trial, player.color, s.x, s.y, s.code);
      if (took === null) return false;
      if (this.kos.blocks(boardIndex(size, s.x, s.y), took, this.state.turnCount)) retakes = true;
      return true;
    });
    if (landed === 0) return "None of the card's stones would land there.";
    if (this.positions.repeats(trial)) return "Ko: that would bring back a board position that has stood before.";
    if (retakes) {
      return "Ko: one of the card's stones would take back a ko before its taker has moved again.";
    }

    // Judged as one play above, so no stone is refused on its own for ko.
    let captured = 0;
    landCard(landings, (s) => {
      const took = this.tryPlaceStone(playerIndex, s.x, s.y, s.code, false);
      if (typeof took !== "number") return false;
      captured += took;
      return true;
    });
    player.powerups.splice(player.powerups.indexOf(STONE_CARD), 1);
    player.card.clear();

    this.clearPasses();
    this.recordAction("powerup", STONE_CARD, centre.x, centre.y, player.color);
    this.state.lastEvent =
      `${player.name} played their ${STONE_CARD_NAME}: ${landed} stone${landed === 1 ? "" : "s"}` +
      `${captured ? `, captured ${captured}` : ""}`;
    this.advanceTurn();
    return null;
  }
}

/**
 * Same rules in a separate matchmaking pool (web/debug.html): everyone starts
 * rich enough to try the whole market, and the sky and the river are rolled
 * far more often so a thunderstorm or a river creature can actually be watched
 * in a test session.
 */
export class GoDebugRoom extends GoRoom {
  protected startingFireflies = 1200;
  protected shopAfterMoves = 0; // the market is open from the first turn
  protected stormEvery = DEBUG_STORM_EVERY_TURNS;
  protected riverEvery = DEBUG_RIVER_EVERY_TURNS;

  /** Quick bots, so a session at web/debug.html is not left waiting. */
  protected botThinkMs(): number {
    return botThinkOverride() ?? this.quickBotThinkMs();
  }

  /**
   * A debug table can be asked for without storms ({ storms: false }): for the
   * GUI tests that need to tell my stones from the others', which a storm's grey
   * hides at random.
   */
  onCreate(options?: { restoreToken?: string; size?: unknown; storms?: unknown; scoring?: unknown; private?: unknown }) {
    if (options?.storms === false) this.stormEvery = 0;
    super.onCreate(options);
  }
}

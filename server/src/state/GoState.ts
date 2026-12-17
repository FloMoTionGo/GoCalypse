import { Schema, type, view, ArraySchema } from "@colyseus/schema";
import { CAPTURE_SLOTS } from "../rules/goRules";

/**
 * What each player may see (findings B5). A client's StateView holds its own
 * PlayerState, so the fields tagged @view() below reach only their owner --
 * and everyone once the game is finished (GoRoom.openViews). Nobody's view is
 * ever given SERVER_ONLY: the true board stays on the server, and the clients
 * get GoState.seen instead.
 */
export const SERVER_ONLY = 1;

export class PlayerState extends Schema {
  @type("string") sessionId: string = "";
  @type("string") name: string = "";
  @type("number") color: number = 0; // 1-4, assigned on join
  @type("boolean") connected: boolean = true;
  @type("boolean") bot: boolean = false; // a seat played by the server, not a socket (from the start, or since its person left)
  @type("boolean") passed: boolean = false; // passed in the current run of passes (reset by any stone or item)
  // What the player has lit and not yet used: their own business (a Kite peeks).
  @view() @type("number") jar: number = 0; // turns of double capture fireflies left (Firefly Jar)
  @view() @type("boolean") mist: boolean = false; // the next stone is played in a mist (Mist)
  @view() @type("boolean") twin: boolean = false; // the next stone shows both colours (Twin Wick)
  @view() @type("number") extra: number = 0; // 1 while the next stone is a free extra one (Stepping Stones)
  @type("number") score: number = 0; // stones captured
  // Prisoners: stones this player captured, split by which of its two colours
  // took them. Counted all match (not just at the end) and added to that
  // colour's total when the board is scored (rules/endgame.ts).
  @type("number") basePrisoners: number = 0;
  @type("number") patternPrisoners: number = 0;
  // Stones this player took that show a colour it holds, its own or its
  // colour-partner's: gone from the board, but no prisoners, so no points (ideas.md §11.6).
  @type("number") smothered: number = 0;
  // Every stone this player captured, split by colour as everyone saw it taken
  // (rules/goRules.ts captureSlot): codes 1..8, then grey in the storm and
  // unseen under a Mist. Adds up to score; the players panel's tip shows it.
  @type(["number"]) captures = new ArraySchema<number>(...Array(CAPTURE_SLOTS).fill(0));
  // Haiku (ideas.md §11.11): the lines this player collected of each haiku, in
  // rules/haiku.ts HAIKU order, and the haiku whose card they have played.
  @type(["number"]) haikuLines = new ArraySchema<number>();
  @type(["string"]) haikuPlayed = new ArraySchema<string>();
  @view() @type("number") fireflies: number = 0; // market currency, earned this match
  @type("number") moves: number = 0; // stones placed
  // Filled in once when the game ends (rules/endgame.ts); all 0 until then.
  @type("number") baseTerritory: number = 0; // territory of this player's base side (black or white)
  @type("number") patternTerritory: number = 0; // territory of this player's pattern side (gray or transparent)
  // The prisoners that count: no more than the territory of their colour. Sent so
  // Results shows the server's own count, whichever rule it runs.
  @type("number") baseCounted: number = 0;
  @type("number") patternCounted: number = 0;
  @type("number") finalScore: number = 0; // the lower of (territory + prisoners, no more than territory) in each of its two colours
  @type("number") tiebreak: number = 0; // the higher of the two
  @type("number") place: number = 0; // 1 = winner; players level on both numbers share a place
  @view() @type(["string"]) powerups = new ArraySchema<string>(); // owned, unused items (bought at the market)
  @view() @type(["string"]) bought = new ArraySchema<string>(); // every item bought this match, one entry per copy (for the fair share)
  // The Stone Card (rules/stoneCard.ts): 9 cells, row by row, each empty / base /
  // pattern. Empty once played. Open to everyone, as the hand is.
  @type(["number"]) card = new ArraySchema<number>();
  // This player's own stones that GoState.seen leaves out (under their Mist):
  // pairs of board index and the code they see there, [i0, c0, i1, c1, ...].
  @view() @type(["number"]) misted = new ArraySchema<number>();
  // Took an open seat in a game under way (GoRoom.takeOpenSeat): never ahead of a person who was there before as the table's creator.
  @type("boolean") late: boolean = false;
  // What this seat did on its latest turn, for the players panel (ideas.md section 13). Open to
  // everyone, so never more than the board shows: a stone keeps its point and the stones it took,
  // and which of the seat's two stones it was ("base" | "pattern") unless that is a secret (a stone
  // played in a Mist: "") or both (a Twin Wick: "both"); an item keeps its id; a pass is just a pass.
  @type("string") lastKind: string = ""; // "" before the seat's first turn, then "move" | "pass" | "item"
  @type("number") lastX: number = -1; // a move's point; -1 for a pass or an item
  @type("number") lastY: number = -1;
  @type("number") lastTook: number = 0; // stones that move captured
  @type("string") lastStone: string = "";
  @type("string") lastItem: string = ""; // an item's id (the Kata's too)
}

/** One item the Night Market sells. Filled from the powerup registry on room creation. */
export class MarketItem extends Schema {
  @type("string") id: string = "";
  @type("string") name: string = "";
  @type("string") description: string = "";
  @type("number") price: number = 0;
  @type("number") tier: number = 1; // 1 cozy, 2 tactical, 3 powerful
  @type("number") points: number = 1; // board points the use needs: 0, 1 or 2
  @type("boolean") free: boolean = false; // using it does not take the turn
  // Shared by the whole table (definitions.ts stallCopies / fairShare).
  @type("number") stock: number = 0; // copies the stall opened with
  @type("number") left: number = 0; // copies still for sale
  @type("number") share: number = 0; // the most copies one player may buy
}

/** A timed marker on a board cell. Ends when GoState.turnCount reaches `until`. */
export class BoardEffect extends Schema {
  @type("string") kind: string = ""; // "ward" | "lily" | "drift" | "fire"
  @type("number") x: number = 0;
  @type("number") y: number = 0;
  @type("number") owner: number = 0; // player color, 0 = nobody
  @type("number") until: number = 0;
  @type("string") axis: string = "base"; // seeds only: which stone view grows ("base" | "pattern")
}

/**
 * The last thunderstorm. `seq` changes only when a new storm breaks, which is
 * what the client watches to start its 10-second cloudburst. The strike points
 * are three plain fields rather than an array: at most three bolts ever fall,
 * and fixed fields can't run into the ArraySchema patching quirks that bit us
 * with `players` (see state.md).
 */
export class StormState extends Schema {
  @type("number") seq: number = 0;
  @type("number") roll: number = 0; // the last D20 roll (0 before the first one)
  @type("number") rolledAt: number = 0; // turnCount of that roll
  @type("number") every: number = 20; // a roll is made every this many turns
  @type("number") calm: number = 0; // calm rolls since the last storm; each adds 1 to the next roll
  @type("number") chance: number = 5; // percent chance that the next roll breaks a storm
  @type("string") level: string = "unlikely"; // that chance in words: unlikely | likely | very likely
  @type("number") until: number = 0; // turnCount when the fires go out
  @type("number") strikes: number = 0; // how many bolts fell (up to rules/storm.ts stormStrikes: 3, 6 or 11)
  @type("number") strike0: number = -1; // board indices, in the order they were struck: the first three,
  @type("number") strike1: number = -1; // for clients from before the bigger boards
  @type("number") strike2: number = -1;
  @type(["number"]) bolts = new ArraySchema<number>(); // every bolt of the last storm, in order
}

/**
 * One river creature, the crab or the spirit (rules/river.ts). `seq` changes
 * each time it comes up, which is what the client watches to play its climb. It
 * keeps its spot after it leaves, so the client can draw it going back into the
 * water where it stood. Like the storm's strikes, the reach and the stones it
 * took are plain fields.
 */
export class CreatureState extends Schema {
  @type("string") kind: string = ""; // "crab" | "spirit"
  @type("number") seq: number = 0;
  @type("boolean") out: boolean = false; // on the pier right now
  @type("string") side: string = ""; // "top" | "right" | "bottom" | "left": the river it came out of
  @type("number") x: number = -1; // the edge point it faces
  @type("number") y: number = -1;
  @type("number") reach0: number = -1; // board indices of the outer-ring points it can take from
  @type("number") reach1: number = -1;
  @type("number") reach2: number = -1;
  @type("number") rose: number = 0; // turnCount it came up
  @type("number") by: number = 0; // its timer runs out on this turnCount: it acts and leaves
  @type("number") took0: number = -1; // board indices of the stones it took as it last left, -1 for none
  @type("number") took1: number = -1;
  @type("number") took2: number = -1;
  @type("boolean") fed: boolean = false; // it last left because someone fed it a Bait (before the Bait lured; old replays)
  // Where it stood before a Bait last lured it (ideas.md §11.7), for its walk
  // along the frame; -1 / "" when it hasn't been lured since it came up.
  @type("string") fromSide: string = "";
  @type("number") fromX: number = -1;
  @type("number") fromY: number = -1;
}

function creature(kind: string): CreatureState {
  const c = new CreatureState();
  c.kind = kind;
  return c;
}

/** The river's D6 (rules/river.ts) and the two creatures it can bring, at most one of each. */
export class RiverState extends Schema {
  @type("number") every: number = 5; // a D6 is rolled every this many turns
  @type("number") roll: number = 0; // the last D6 roll (0 before the first one)
  @type("number") rolledAt: number = 0; // turnCount of that roll
  @type("string") came: string = ""; // the creature that roll brought: "crab", "spirit" or "" for none
  @type(CreatureState) crab = creature("crab");
  @type(CreatureState) spirit = creature("spirit");
}

/** The most recent move or powerup use, so clients can pick the matching animation. */
export class LastAction extends Schema {
  @type("number") seq: number = 0;
  @type("string") kind: string = ""; // "move" | "powerup"
  @type("string") id: string = ""; // powerup id for kind "powerup"
  @type("number") x: number = -1;
  @type("number") y: number = -1;
  @type("number") player: number = 0; // color of whoever acted
}

/**
 * One line of a correspondence table's catch-up log (GoRoom.noteEvent): an event line as
 * GoState.lastEvent told it to everyone, with the turn it happened in, the point of the move or
 * item behind it (-1, -1 when there is none) and the colour whose turn it was (0 for what
 * happened between two turns).
 */
export class LogEntry extends Schema {
  @type("string") text: string = "";
  @type("number") turn: number = 0;
  @type("number") x: number = -1;
  @type("number") y: number = -1;
  @type("number") color: number = 0;
}

/** One line of a haiku on the board (rules/haiku.ts): where it lies, and who collected it. */
export class HaikuPoint extends Schema {
  @type("string") haiku: string = ""; // "moon" | "river" | "tree"
  @type("number") line: number = 0; // 1, 2 or 3
  @type("number") x: number = -1;
  @type("number") y: number = -1;
  @type("number") by: number = 0; // the colour whose stone collected it; 0 while it waits
}

export class GoState extends Schema {
  @type("number") size: number = 13; // board is size x size
  // The true board, flattened; codes documented in rules/goRules.ts. Every rule,
  // bot and snapshot reads it, but no client is sent it (SERVER_ONLY).
  @view(SERVER_ONLY) @type(["number"]) board = new ArraySchema<number>();
  // The board as every player may see it (GoRoom.refreshSeen): fogged points
  // and stones under a Mist read 0, and while a storm's grey lasts every player
  // stone reads GREY_STONE. At the end of the game it is the true board.
  @type(["number"]) seen = new ArraySchema<number>();
  // No longer filled since four colours share one board (territoryOwner, below). Kept so a
  // client from before that skips its two diagrams instead of failing; drop after a release.
  @type(["number"]) baseTerritoryOwner = new ArraySchema<number>();
  @type(["number"]) patternTerritoryOwner = new ArraySchema<number>();
  @type([PlayerState]) players = new ArraySchema<PlayerState>();
  @type("number") turnIndex: number = 0; // index into players (turn order)
  @type("string") status: "waiting" | "playing" | "finished" = "waiting";
  @type("number") turnCount: number = 0;
  @type("number") passes: number = 0; // passes in a row; the game ends when every player has passed
  @type("string") lastEvent: string = ""; // human-readable log of the last action, for client toasts
  @type("number") shopAfter: number = 5; // the market opens for the whole table once this many rounds are done
  @type("number") handLimit: number = 5; // cards a player may hold at once, the Stone Card included
  @type("string") scoring: string = "gocalypse"; // how this table counts (rules/endgame.ts SCORING_MODES)
  @type("string") pace: string = "live"; // "live", or "correspondence": seats outlive their sockets (GoRoom CORRESPONDENCE_ROOM)
  @type("boolean") private: boolean = false; // opened with the key: off quick join and the river, reached by its invitation link
  // A live table a person opened has a host (the first person seated, GoRoom.hostOf): the fourth seat
  // does not start the game, the host's Start does, and the host alone seats and sends the bots away.
  // False at a correspondence table and the debug room, and in a snapshot from before hosts.
  @type("boolean") hasHost: boolean = false;
  @type("number") kickUntil: number = 0; // the creator may kick bots while turnCount is below this (rooms/sizes.ts kickRounds)
  // How the server's bots take their turns: "think" waits the ten seconds a move (GoRoom BOT_MOVE_MS), "instant" does not wait at all.
  // The table's creator flips it with setBotPace (GoRoom.handleSetBotPace); a snapshot from before the switch reads "think".
  @type("string") botPace: string = "think";
  @type(["number"]) deadStones = new ArraySchema<number>(); // board points of the stones judged dead; set when the game ends
  // Filled in once when the game ends (rules/endgame.ts territoryOwners), one entry per board
  // point: 0 (a stone, or ground that is no one's), else the SIDE_CODE of the colour that walls
  // it in (black 1, white 2, gray 3, transparent 4). Empty (length 0) until then.
  @type(["number"]) territoryOwner = new ArraySchema<number>();
  @type([MarketItem]) market = new ArraySchema<MarketItem>();
  @type([BoardEffect]) effects = new ArraySchema<BoardEffect>();
  @type([HaikuPoint]) haiku = new ArraySchema<HaikuPoint>(); // tonight's haiku points, set when the game starts
  // The last two rounds of event lines, oldest first, at a correspondence table only: what a
  // player who was away missed. Nothing in it that lastEvent did not already tell everyone.
  @type([LogEntry]) log = new ArraySchema<LogEntry>();
  @type(LastAction) action = new LastAction();
  @type(StormState) storm = new StormState();
  @type(RiverState) river = new RiverState();
}

/** Session ids the server gives the seats it fills with bots (GoRoom.addBot): no socket can hold one. */
export const BOT_SESSION = "bot:";

/**
 * Whether the server seated this player as a bot from the start. A person whose
 * seat a bot plays on (they left, or drifted off) keeps their own session id,
 * and the game stays theirs: history/recorder.ts records the seat as a person's.
 */
export const serverSeated = (p: { sessionId: string }) => p.sessionId.startsWith(BOT_SESSION);

/**
 * Session ids of the seats an outside bot holds over the HTTP API (api/, GoRoom.seatOutside): no
 * socket can hold one either, and the mark of such a seat for good, whoever plays it later.
 */
export const API_SESSION = "api:";

/** Whether an outside bot took this seat: it is a bot to the table, and never a person. */
export const outsideSeated = (p: { sessionId: string }) => p.sessionId.startsWith(API_SESSION);

/**
 * Session ids of the seats a kicked bot left in a game under way (GoRoom.handleKickOutside): nobody plays one,
 * its turn waits, and the next person to join takes it with its colour and stones.
 */
export const OPEN_SESSION = "open:";

/** Whether this seat is open, waiting for a new player. */
export const openSeated = (p: { sessionId: string }) => p.sessionId.startsWith(OPEN_SESSION);

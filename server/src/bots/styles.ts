import { StoneView } from "../rules/goRules";
import { allPowerups } from "../powerups/definitions";

// What one bot wants.
//
// Ported from the classic player in GoSequencer (Source/GoAI.h -- `Style` and
// `detail::scoreMove`), whose list of terms in turn comes from Leela, the Go
// engine by Gian-Carlo Pascutto (https://github.com/gcp/Leela, MIT): capture
// and saving sizes, self-atari, cutting and connecting, contact. Each is
// written again here over this variant's board. No Leela source and no Leela
// data is copied in, and its search and its neural networks are deliberately
// left out.
//
// Nothing here is trained and nothing learns while the server runs. These are
// numbers written by hand, and a move is a few hundred integer additions. A
// Style with `reading` adds random games on top (bots/reading.ts): it plays its
// best few moves out at random and keeps the one that comes out best. That is
// still hand-written rules and a random number generator; there is no model.

/**
 * Every weight is in hundredths of a point, so the terms add up to what a move
 * is worth and a stone move and an item use can be compared on one scale. The
 * differences between two Styles are the whole point: four seats holding four
 * Styles read as four people, not as one function run four times.
 */
export interface Style {
  name: string;
  capture: number; // per enemy stone this move lifts
  save: number; // per own stone pulled back out of atari
  atari: number; // per enemy stone left on one liberty
  connect: number; // per own chain joined beyond the first
  cut: number; // per enemy chain split beyond the first
  contact: number; // per enemy stone this one touches
  locality: number; // for staying near the last move, falling off with distance
  extension: number; // for a comfortable distance from its own side's stones
  line: number; // for the third and fourth lines, against the first
  area: number; // per point of estimated ground the move claims for this bot's two colours
  ground: number; // per point of real, walled-in ground of its two colours the move wins, or loses
  thin: number; // subtracted: the group the stone joins is left on two liberties
  selfAtari: number; // subtracted: one liberty left and nothing taken for it
  hemmed: number; // subtracted per driftwood log beside the point
  axisBias: number; // added when the move is in the colour it leans to: its lower total, or `prefers` while level
  prefers: StoneView; // the colour it reaches for while its two totals are level
  itemBias: number; // added to every item score: how readily it spends a turn at the market
  shopping: string[]; // what it buys, in order
  variation: number; // how many of the best points it draws from
  judgement: boolean; // passes rather than play a move that takes, saves and gains nothing
  reading?: Reading; // reads ahead instead of drawing: its best few moves, played out at random
}

/**
 * How a bot reads ahead (bots/reading.ts). Absent on a Style, the bot draws its
 * stone from its best `variation` moves, as every bot did before there was any
 * reading. The numbers are fixed, never a time limit, so a seed still names a
 * game exactly.
 */
export interface Reading {
  width: number; // how many of its best moves it reads
  playouts: number; // random games per move on a 13 x 13 board; fewer on a bigger one (reading.ts playoutsFor)
  count?: "table" | "area"; // how a playout is counted: as the table counts (the default), or stones and ground together
  trade?: number; // points taken off a capture that leaves its own stone on one liberty
}

const BALANCED: Style = {
  name: "balanced",
  capture: 420,
  save: 1000,
  atari: 150,
  connect: 250,
  cut: 90,
  contact: 24,
  locality: 100,
  extension: 525,
  line: 320,
  area: 300,
  ground: 2400,
  thin: 700,
  selfAtari: 1600,
  hemmed: 80,
  axisBias: 300,
  prefers: "base",
  itemBias: 0,
  shopping: ["lantern_ward", "driftwood", "firefly_jar", "ferry", "fog"],
  variation: 3,
  judgement: true,
};

/**
 * Three weights have no counterpart in two-player Go and are where this
 * variant actually lives:
 *
 *  - `atari` is worth less here than it is there. The player sharing a
 *    colour with you is not you: leave a group on one liberty and your ally may take it
 *    and bank the 5 fireflies a stone, because GoRoom credits captures to
 *    whoever plays the move, not to the side that gains.
 *  - `hemmed` prices driftwood. It takes a liberty like any stone and can
 *    never be taken back off the board, so a point hemmed in by logs is worth
 *    less than one hemmed in by enemies.
 *  - `axisBias` pulls a bot towards the colour it is behind in. A player's score is
 *    the lower of its two totals, so it is paid on the lower one (by the area
 *    estimate plus the prisoners that count, scoring.ts `leaningFront`).
 *    `prefers` decides only while the two are level: the opening, where it
 *    is the most visible difference between two bots at the same table. The
 *    favourite used to hold all game, and it cost the bot with the strongest
 *    pull most: Moyo, pinned to its second colour, scored 3.5 points a game
 *    less. 300 is where a table of four scores best; 600 brings more ko
 *    retakes, and every bot gains on its own from 300 (tasks/bot_strength).
 */

/**
 * The whole Night Market, dear things first: the purse is the only limit. Ko shops it in this order.
 * (The Bait only when a river creature reaches one of its stones: items.ts chooseBuy.)
 */
const WHOLE_MARKET = [
  "stepping_stones", "echo_chime", "lantern_ward", "turn_lantern", "twin_wick", "skiff", "ferry",
  "firefly_jar", "driftwood", "fog", "seedling", "lily_pad", "mist", "kite",
  "bait",
];

/**
 * A shopping list that reaches the whole market: what a bot likes first, in its own order, then every other item
 * (inbox 2026-12-13, D8). Every bot but Honte shops this way, so no item is out of reach; what tells two of them apart
 * is the order they prefer, how readily they spend a turn on one (itemBias) and Atsumi's reserve. An item the registry
 * gains later still ends up on every list, at the end.
 */
function wholeMarket(own: string[]): string[] {
  return [...new Set([...own, ...WHOLE_MARKET, ...allPowerups().map((p) => p.id)])];
}

/** Holds its stones together, takes the calm extension, fights only for something real. */
export function heron(): Style {
  return {
    ...BALANCED,
    name: "Atsumi",
    capture: 360,
    save: 1100,
    atari: 90,
    connect: 350,
    cut: 45,
    contact: 8,
    locality: 60,
    extension: 750,
    line: 480,
    hemmed: 140,
    axisBias: 300,
    prefers: "base",
    itemBias: -400,
    shopping: wholeMarket(["lantern_ward", "fog", "lily_pad", "seedling", "driftwood", "ferry", "echo_chime"]),
    variation: 4,
  };
}

/** Goes to the stones. Contact, cuts and ataris are worth more to it than shape is. */
export function tanuki(): Style {
  return {
    ...BALANCED,
    name: "Seme",
    capture: 480,
    save: 900,
    atari: 195,
    connect: 150,
    cut: 150,
    contact: 50,
    locality: 140,
    extension: 225,
    line: 192,
    hemmed: 40,
    axisBias: 300,
    prefers: "base",
    itemBias: 300,
    shopping: wholeMarket(["firefly_jar", "twin_wick", "skiff", "lantern_ward"]),
    variation: 2,
  };
}

/** Plays the market rather than the board: buys early, spends turns on items. */
export function oldToad(): Style {
  return {
    ...BALANCED,
    name: "Tenuki",
    capture: 390,
    save: 1000,
    atari: 135,
    connect: 200,
    cut: 75,
    contact: 18,
    locality: 70,
    extension: 450,
    line: 352,
    hemmed: 90,
    axisBias: 300,
    prefers: "base",
    itemBias: 900,
    shopping: wholeMarket([
      "driftwood", "lily_pad", "seedling", "mist", "lantern_ward", "turn_lantern", "skiff",
      "stepping_stones", "echo_chime",
    ]),
    variation: 3,
  };
}

/** Opens in its second colour and builds with walls: the other three keep bumping into it. */
export function moth(): Style {
  return {
    ...BALANCED,
    name: "Moyo",
    capture: 375,
    save: 950,
    atari: 120,
    connect: 400,
    cut: 105,
    contact: 22,
    locality: 80,
    extension: 630,
    line: 416,
    hemmed: 20,
    axisBias: 700,
    prefers: "pattern",
    itemBias: 100,
    shopping: wholeMarket(["driftwood", "turn_lantern", "twin_wick", "fog", "lantern_ward", "ferry"]),
    variation: 3,
  };
}

/** Plays the board and only the board: never buys, never uses an item. */
export function reed(): Style {
  return {
    ...BALANCED,
    name: "Honte",
    hemmed: 100,
    itemBias: -1_000_000, // no item can ever beat a stone
    shopping: [], // and nothing is ever bought, so there is nothing to use
    variation: 3,
  };
}

/**
 * How every bot at a table reads: its best four moves, 160 playouts each on
 * 13 x 13, counted as stones and ground. The width and the count were measured
 * for Honte (tasks/2026-11-28_better_bots). The playouts were 320 until
 * 2026-12: half of them played as strongly, within about 0.3 points on 9 x 9
 * and 13 x 13, for 0.55 of the time a turn, and twice as many gained nothing
 * either (tasks/2026-12-01_stronger_bots). CPU is what limits how many bot
 * tables a server holds.
 */
const READS: Reading = { width: 4, playouts: 160, count: "area" };

/**
 * Honte's weights with reading (yomi, 読み): the same refusal of every item,
 * and its stone chosen by playouts among its best four moves. At a table with
 * three other recruits it wins about 32 games in 100 on 13 x 13 where the same
 * weights without reading win 18, and a table of four readers retakes kos less
 * often than a table of four without (tasks/2026-11-28_better_bots, measured
 * 2026-11-29 at 320 playouts a move). The recruit Honte plays exactly this
 * under its own name, and the other five recruits read the same way over their
 * own weights; `reed` above is the weights alone, which the tests and the
 * tuner measure against.
 */
export function yomi(): Style {
  return {
    ...reed(),
    name: "Yomi",
    reading: { ...READS },
  };
}

/**
 * Spends a turn at the market rather than on a stone whenever an item can do
 * anything at all, and shops down the whole list. The purse is what limits it:
 * fireflies are only earned by placing stones, so it still has to play the
 * board every few moves to afford the next item.
 */
export function magpie(): Style {
  return {
    ...BALANCED,
    name: "Ko",
    capture: 390,
    atari: 135,
    contact: 20,
    locality: 90,
    extension: 480,
    line: 352,
    itemBias: 2400,
    shopping: wholeMarket([]), // the whole Night Market, dear things first: the purse is the only limit
    variation: 3,
  };
}

/** A Style's weights, with its stone chosen by reading among its best few moves. */
function reads(make: () => Style): () => Style {
  return () => ({ ...make(), reading: { ...READS } });
}

// The bots a player can seat from the welcome screen, from no items at all to
// every item there is. The ids are the wire names web/main.js sends in
// "addBots" -- a Map, so a client-supplied id like "constructor" finds nothing.
//
// All six read ahead (bots/reading.ts): each keeps its own weights, its own
// shopping and its own taste for items, and chooses its stone by playouts among
// its best four moves. The functions above (heron, reed, ...) stay the weights
// alone: that is what the tests, the tuner and the bench measure against.
const RECRUITS = new Map<string, () => Style>([
  ["pure", reads(reed)],
  ["careful", reads(heron)],
  ["pattern", reads(moth)],
  ["balanced", reads(tanuki)],
  ["items", reads(oldToad)],
  ["shark", reads(magpie)],
]);

// The bots that keep an abandoned seat, by seat: four of the recruits, so the
// Atsumi that takes a seat over plays like the Atsumi a player brings along,
// reading included. The room saves this id, and GET /tables shows it.
const TEMPERAMENTS = ["careful", "balanced", "items", "pattern"];

export const RECRUIT_IDS = Array.from(RECRUITS.keys());

// Every name a bot can show up under, so a human can be refused the same one
// (findings.md: pretending to be a bot). "drifter" is randomStyle()'s name,
// which is never a recruit but is a real bot name once one is seated.
export const BOT_NAMES = [...new Set(Array.from(RECRUITS.values()).map((make) => make().name))].concat("drifter");

export function recruitStyle(id: string): Style | null {
  const make = RECRUITS.get(id);
  return make ? make() : null;
}

/** A temperament (and with it a name) per seat, so no two bots at a table are alike. */
export function temperamentFor(seat: number): Style {
  return recruitStyle(temperamentId(seat))!;
}

/** The recruit id of temperamentFor(seat), so a room can save which bot it seated. */
export function temperamentId(seat: number): string {
  return TEMPERAMENTS[Math.abs(seat) % TEMPERAMENTS.length];
}

/** The id a room saves for randomStyle(); never a recruit id, so no client can ask for it. */
export const DRIFTER_ID = "drifter";

/**
 * The style a saved bot id stands for: a recruit id or DRIFTER_ID. Null for
 * anything else, e.g. a snapshot written before a recruit was renamed.
 */
export function styleFor(id: string): Style | null {
  return id === DRIFTER_ID ? randomStyle() : recruitStyle(id);
}

/**
 * Tier 0, and the room's fallback: every weight zero and a draw wide enough to
 * cover the whole board, so the scorer collapses to "any legal point that is
 * not our own eye". Nothing to tune, and it can never be the reason a table
 * stalls.
 */
export function randomStyle(): Style {
  return {
    ...BALANCED,
    name: "drifter",
    capture: 0,
    save: 0,
    atari: 0,
    connect: 0,
    cut: 0,
    contact: 0,
    locality: 0,
    extension: 0,
    line: 0,
    area: 0,
    ground: 0,
    thin: 0,
    selfAtari: 0,
    hemmed: 0,
    axisBias: 0,
    itemBias: -1_000_000, // never spends a turn at the market
    shopping: [],
    variation: Number.MAX_SAFE_INTEGER,
    judgement: false, // the fallback plays any legal point, so a stalled table always moves
  };
}

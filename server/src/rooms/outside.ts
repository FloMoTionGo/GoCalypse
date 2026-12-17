import { GoState, openSeated, outsideSeated, PlayerState } from "../state/GoState";
import { StoneView, stoneCode, viewValue } from "../rules/goRules";

/**
 * What an outside bot (a program on the far side of the HTTP API, api/) is told of its game and
 * what it may ask of it (tasks/2026-12-01_bot-api). GoRoom works the table; this file is only the
 * shapes, the parsing of a request and the plain-data view, so none of it can reach into the room.
 */

/** Who plays a seat, as the view names it. */
export type SeatKind = "person" | "bot" | "outside_bot" | "open";

/** A server bot, a lantern keeper or an outside bot's seat is "bot"-ish to the table; only the last is named so. A kicked bot's seat is "open". */
export const seatKind = (p: PlayerState): SeatKind => (p.bot ? "bot" : openSeated(p) ? "open" : outsideSeated(p) ? "outside_bot" : "person");

/** What a move may be refused for on the board itself (GoRoom.judgeMove). A turn is not one of them. */
export type MoveRefusal = "off_board" | "occupied" | "burning" | "fog" | "reserved" | "suicide" | "ko";

/** The words for each refusal, for the ones the page itself stays silent about. */
export const REFUSAL_WORDS: Record<MoveRefusal, string> = {
  off_board: "That point is not on the board.",
  occupied: "That point already holds a stone.",
  burning: "That point is still burning after the storm.",
  fog: "That point is lost in fog: no stone can be placed there.",
  reserved: "That point is reserved by a lily pad or a seed.",
  suicide: "No liberties there -- that stone would be captured at once.",
  ko: "Ko: that would bring back a board position that has stood before, or retake a ko too soon.",
};

/** The codes an outside bot's request may be answered with (api/routes.ts maps them to HTTP statuses). */
export type OutsideCode =
  | "not_found"
  | "already_seated"
  | "table_closed"
  | "too_many_games"
  | "too_many_open"
  | "river_full"
  | "kicked"
  | "bad_request"
  | "game_over"
  | "not_started"
  | "not_your_turn"
  | "illegal_move";

export type OutsideRefusal = { ok: false; code: OutsideCode; message: string; reason?: MoveRefusal };
export type OutsideResult = { ok: true } | OutsideRefusal;

export type OutsideAction = { action: "play"; x: number; y: number; axis: StoneView } | { action: "pass" } | { action: "resign" };

const COORDINATE_LIMIT = 1_000_000;

/**
 * What a request body says, or a sentence on what is wrong with it. Strict: nothing is guessed,
 * and anything the body says that this knows nothing of (an item, a purchase, a spare key) is
 * refused rather than ignored.
 */
export function parseAction(raw: unknown): OutsideAction | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return 'The body must be a JSON object such as {"action": "pass"}.';
  const body = raw as Record<string, unknown>;
  const allowed = (...keys: string[]) => Object.keys(body).every((k) => keys.includes(k));
  switch (body.action) {
    case "pass":
    case "resign":
      return allowed("action") ? { action: body.action } : `"${body.action}" takes no other fields.`;
    case "play": {
      if (!allowed("action", "x", "y", "axis")) return '"play" takes x, y and, if you like, axis.';
      const { x, y, axis } = body;
      const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && Math.abs(n) <= COORDINATE_LIMIT;
      if (!whole(x) || !whole(y)) return "x and y must be whole numbers.";
      if (axis !== undefined && axis !== "base" && axis !== "pattern") return 'axis must be "base" or "pattern".';
      return { action: "play", x, y, axis: axis ?? "base" };
    }
    default:
      return 'action must be "play", "pass" or "resign": stones are all an outside bot plays.';
  }
}

/** A point list, as [x, y]. */
export type Points = [number, number][];
export type LegalStones = { base: Points; pattern: Points };
/** What the room worked out of the legal stones: the list, or why there is none. */
export type Legal = { stones: LegalStones } | { why: "not_playing" | "not_your_turn" | "storm_grey" };

export interface OutsideSeatView {
  color: number;
  name: string;
  kind: SeatKind;
  stones: { base: string; pattern: string };
  captured: number;
  passed: boolean;
  finalScore?: number;
  place?: number;
  tiebreak?: number;
}

export interface OutsideGame {
  id: string;
  status: GoState["status"];
  size: number;
  scoring: string;
  pace: string;
  private: boolean;
  /** True for a table this bot opened itself (POST /games); false for one it joined. */
  opened: boolean;
  /** Rows of columns: board[y][x], the codes of rules/goRules.ts, as a person in this seat is shown them. */
  board: number[][];
  stormGrey: boolean;
  effects: { kind: string; x: number; y: number; owner: number; turnsLeft: number; axis?: string }[];
  turn: { color: number; name: string; kind: SeatKind } | null;
  yourTurn: boolean;
  you: { color: number; name: string; stones: { base: string; pattern: string }; captured: number; passed: boolean };
  players: OutsideSeatView[];
  turnCount: number;
  passes: number;
  lastMove: { x: number; y: number } | null;
  lastEvent: string;
  legal?: LegalStones | null;
  legalWhyNot?: string;
  deadStones?: Points;
}

const stonesOf = (color: number) => ({
  base: viewValue("base", stoneCode(color, "base")) ?? "",
  pattern: viewValue("pattern", stoneCode(color, "pattern")) ?? "",
});

/**
 * The game as `seat` is shown it: the board a person in the seat is sent over the socket (GoState.seen with
 * the seat's own misted stones, so fog, a rival's mist and the storm's grey hide from it as from a person), the
 * table's public state, and nothing of another seat's private fields (fireflies, hand, what it has lit), nor any
 * seat key or session id. `legal` is whatever the room worked out when asked (`undefined`: not asked). Fields are
 * named in api/API.md; GoRoom refreshes GoState.seen before calling.
 */
export function outsideView(state: GoState, seat: PlayerState, roomId: string, legal?: Legal, opened = false): OutsideGame {
  const finished = state.status === "finished";
  const grey = !finished && state.turnCount < state.storm.until;
  const size = state.size;

  const flat = state.seen.toArray();
  while (flat.length < size * size) flat.push(0);
  for (let i = 0; i + 1 < seat.misted.length; i += 2) flat[seat.misted[i]] = seat.misted[i + 1];
  const board: number[][] = [];
  for (let y = 0; y < size; y++) board.push(flat.slice(y * size, (y + 1) * size));

  const seats = [...state.players].sort((a, b) => a.color - b.color);
  const seatView = (p: PlayerState): OutsideSeatView => {
    const v: OutsideSeatView = { color: p.color, name: p.name, kind: seatKind(p), stones: stonesOf(p.color), captured: p.score, passed: p.passed };
    if (finished) Object.assign(v, { finalScore: p.finalScore, place: p.place, tiebreak: p.tiebreak });
    return v;
  };
  const onTurn = state.status === "playing" ? state.players[state.turnIndex] : undefined;
  const action = state.action;

  const view: OutsideGame = {
    id: roomId,
    status: state.status,
    size,
    scoring: state.scoring,
    pace: state.pace,
    private: state.private,
    opened,
    board,
    stormGrey: grey,
    effects: state.effects
      .filter((e) => e.until > state.turnCount)
      .map((e) => ({
        kind: e.kind,
        x: e.x,
        y: e.y,
        owner: grey ? 0 : e.owner, // the page hides whose marks they are while the storm hides whose stones
        turnsLeft: e.until - state.turnCount,
        ...(e.kind === "seed" ? { axis: e.axis } : {}),
      })),
    turn: onTurn ? { color: onTurn.color, name: onTurn.name, kind: seatKind(onTurn) } : null,
    yourTurn: onTurn === seat,
    you: { color: seat.color, name: seat.name, stones: stonesOf(seat.color), captured: seat.score, passed: seat.passed },
    players: seats.map(seatView),
    turnCount: state.turnCount,
    passes: state.passes,
    lastMove: action.seq > 0 && action.kind === "move" ? { x: action.x, y: action.y } : null,
    lastEvent: state.lastEvent,
  };
  if (legal) {
    if ("stones" in legal) view.legal = legal.stones;
    else {
      view.legal = null;
      view.legalWhyNot = legal.why;
    }
  }
  if (finished) {
    view.deadStones = state.deadStones.toArray().map((i): [number, number] => [i % size, Math.floor(i / size)]);
  }
  return view;
}

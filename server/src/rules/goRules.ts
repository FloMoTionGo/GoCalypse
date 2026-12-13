// Custom capture rules for a 4-player free-for-all Go variant.
// Hand-rolled (not a general Go rules library) since colors, captures, and
// board mutation all need to interact with the powerup system.
//
// There are four colours on one board: black, white, gray and transparent.
// Each player holds two of them, a first colour (black or white) and a second
// (gray or transparent):
//   1 = black+gray   2 = white+gray   3 = black+transparent   4 = white+transparent
//
// A stone shows one colour. Each move, the player picks which:
//   - left click  -> a stone of their FIRST colour (black/white);
//   - right click -> a stone of their SECOND colour (gray/transparent).
// Every colour is its own side. Stones of one colour merge into a group,
// whoever placed them, and any two different colours are rivals, a player's own
// two included: a group with no liberties dies whoever filled them. The only
// wall is driftwood.
//
// In the code the two colours are still the two "axes" or "views", "base" and
// "pattern": the names predate four colours (each used to be a front of its
// own, with the other front's stones as walls), and they are on the wire.
//
// Board cells store a CODE, not just a player id:
//   0        = empty
//   1..4     = that player's stone of its FIRST colour (the "base" axis)
//   5..8     = that player's stone of its SECOND colour ("pattern", player id + 4)
//   9        = DRIFTWOOD: a neutral piece owned by no one, a wall for everyone
//   10..13   = that player's TWIN stone (Twin Wick, player id + 9): it shows
//              BOTH of its owner's colours, so it merges with groups of both --
//              and is captured when either of its two groups runs out of liberties
//   14       = GREY_STONE: never on the true board. It is what GoState.seen shows
//              for every player stone while a storm's grey lasts, so no client
//              is told whose stone is whose (GoRoom.refreshSeen).

export interface Point {
  x: number;
  y: number;
}

export type StoneView = "base" | "pattern";
/** The four colours. Each is its own side: stones of one colour merge, whoever placed them. */
export type Side = "black" | "white" | "gray" | "transparent";

/** Optional capture shield: a group containing any protected cell can't be captured. */
export type IsProtected = (idx: number) => boolean;

export const DRIFTWOOD = 9;
/** The storm's grey: a player stone, colour unknown. Only ever in GoState.seen. */
export const GREY_STONE = 14;
/** A twin stone's code: 10..13 for player 1..4. */
export function twinCode(player: number): number {
  return player + 9;
}
export function isTwin(code: number): boolean {
  return code >= 10 && code <= 13;
}

const STONE_BASE: (string | null)[] = [null, "black", "white", "black", "white"];
const STONE_PATTERN: (string | null)[] = [null, "gray", "gray", "transparent", "transparent"];

export function stoneCode(player: number, axis: StoneView): number {
  return axis === "pattern" ? player + 4 : player;
}

export function isPlayerStone(code: number): boolean {
  return (code >= 1 && code <= 8) || isTwin(code);
}

/** Owning player (1..4) of a player stone; 0 for empty cells and neutral pieces. */
export function ownerOf(code: number): number {
  if (!isPlayerStone(code)) return 0;
  if (isTwin(code)) return code - 9;
  return code > 4 ? code - 4 : code;
}

/**
 * The axis of the one colour a plain stone (1..8) shows. A twin stone shows
 * both, so callers that judge groups use `viewsOf`; this says "base" for a twin
 * only so that it never returns nonsense.
 */
export function axisOf(code: number): StoneView {
  return code > 4 && !isTwin(code) ? "pattern" : "base";
}

/** The axes of the colours this stone shows: one for a normal stone, both for a twin. */
export function viewsOf(code: number): StoneView[] {
  return isTwin(code) ? ["base", "pattern"] : [axisOf(code)];
}

/** The same player's stone on the other axis (1..4 <-> 5..8). */
export function flipAxisCode(code: number): number {
  return code > 4 ? code - 4 : code + 4;
}

/** The colour this code shows on `view`, or null if it shows none there (a stone of the other axis, or a neutral piece). */
export function viewValue(view: StoneView, code: number): string | null {
  if (!isPlayerStone(code) || (!isTwin(code) && axisOf(code) !== view)) return null;
  const player = ownerOf(code);
  return view === "base" ? STONE_BASE[player] : STONE_PATTERN[player];
}

/** Whether a player stone shows either of `player`'s two colours, whoever placed it (a twin shows both of its owner's). */
export function sharesColour(code: number, player: number): boolean {
  return viewsOf(code).some((view) => {
    const colour = viewValue(view, code);
    return colour === STONE_BASE[player] || colour === STONE_PATTERN[player];
  });
}

/** The colours a code shows: one for a stone, two for a twin, none for an empty point or driftwood. */
export function coloursOf(code: number): Side[] {
  if (!isPlayerStone(code)) return [];
  return viewsOf(code).map((view) => viewValue(view, code) as Side);
}

/** Whether two (non-empty) codes show the same colour on this view. Never true if either shows none there. */
export function sameView(view: StoneView, a: number, b: number): boolean {
  const va = viewValue(view, a);
  const vb = viewValue(view, b);
  return va !== null && va === vb;
}

function index(size: number, x: number, y: number): number {
  return y * size + x;
}

function inBounds(size: number, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < size && y >= 0 && y < size;
}

export function neighbors(size: number, x: number, y: number): Point[] {
  return [
    { x: x - 1, y },
    { x: x + 1, y },
    { x, y: y - 1 },
    { x, y: y + 1 },
  ].filter((p) => inBounds(size, p.x, p.y));
}

/**
 * Flood-fills the group containing (x, y) under a single view and reports
 * its liberties. Grouping is anchored to the code at (x, y): a neighbor
 * joins the group if it shows that anchor's colour on this view. Stones of
 * any other colour never join, but being non-empty they still block -- they
 * just don't add a liberty either.
 *
 * A liberty is an empty point, counted once however many stones of the group
 * touch it: a hole walled in by four of them is one liberty, the group's last
 * if it is the only one. (It used to be counted once per touching stone, which
 * the rules never noticed, they only ask for zero, but the bots read atari
 * and two liberties off it and took a big group's last liberty for three.)
 */
export function findGroup(
  board: ArrayLike<number>,
  size: number,
  x: number,
  y: number,
  view: StoneView
): { group: Point[]; liberties: number } {
  const anchorCode = board[index(size, x, y)];
  const seen = new Set<number>();
  const group: Point[] = [];
  const liberties = new Set<number>();
  const stack: Point[] = [{ x, y }];

  while (stack.length > 0) {
    const p = stack.pop()!;
    const idx = index(size, p.x, p.y);
    if (seen.has(idx)) continue;
    seen.add(idx);
    group.push(p);

    for (const n of neighbors(size, p.x, p.y)) {
      const nIdx = index(size, n.x, n.y);
      const nCode = board[nIdx];
      if (nCode === 0) {
        liberties.add(nIdx);
      } else if (sameView(view, nCode, anchorCode) && !seen.has(nIdx)) {
        stack.push(n);
      }
    }
  }

  return { group, liberties: liberties.size };
}

/** One stone lifted off the board, the axis its group was judged on, and the stone that took it. */
export interface Captured {
  point: Point;
  color: number; // the board code that was removed
  view: StoneView; // the axis of the colour the dead group showed
  by: number; // the code of the stone whose landing took it: it decides whose prisoner it is (prisonerAxis)
}

/**
 * Which of `player`'s two totals a captured stone counts on, or null when it is
 * no prisoner at all. A stone of a colour the player holds, their own or their
 * colour-partner's, is smothered: off the board, for no points. Any other stone
 * is a prisoner on the total of the colour that took it: the colour the landing
 * stone (`by`) shares with the player. The player's own twin counts on the first
 * colour, as does a stone that shows none of the player's colours.
 */
export function prisonerAxis(player: number, c: Captured): StoneView | null {
  if (sharesColour(c.color, player)) return null;
  if (isTwin(c.by) && ownerOf(c.by) === player) return "base";
  const shown = coloursOf(c.by);
  if (shown.includes(STONE_BASE[player] as Side)) return "base";
  if (shown.includes(STONE_PATTERN[player] as Side)) return "pattern";
  return "base";
}

// A player's captured stones split by colour (PlayerState.captures): one count
// per board code 1..8 at index code - 1, then the two a viewer can't tell apart.
export const CAPTURES_GREY = 8; // taken while the storm's grey hid whose stones were whose
export const CAPTURES_UNSEEN = 9; // taken under a Mist (or a fog), unseen by the others
export const CAPTURE_SLOTS = 10;

/**
 * Where a captured stone is booked: by what everyone could see when it was
 * taken, so the split tells nobody what the grey or a mist hid (findings B5).
 * A twin stone counts as its owner's stone of the colour it died in.
 */
export function captureSlot(c: Captured, grey: boolean, unseen: boolean): number {
  if (unseen) return CAPTURES_UNSEEN;
  if (grey) return CAPTURES_GREY;
  return (isTwin(c.color) ? stoneCode(ownerOf(c.color), c.view) : c.color) - 1;
}

/**
 * After a stone lands on (x, y), remove any adjacent group left with zero
 * liberties. A liberty is a liberty whoever filled it: a stone of any colour
 * takes a group of any other colour by occupying its last free point. (The
 * colour of a stone decides who it *merges* with and who can be captured
 * *together with* it, not who can suffocate it.)
 *
 * The only neighbouring group skipped is one that merges with the stone just
 * placed: that group now contains the new stone, so it isn't a capture but a
 * suicide, which `isSuicide` decides separately. Driftwood is never a target
 * (it isn't a player stone and shows no colour).
 *
 * Returns the list of captured points, each tagged with the code that was
 * removed, the axis its group was judged on (a twin stone can die in either of
 * its colours) and the code of the stone that landed. Whose prisoner a stone
 * is, if anyone's, is `prisonerAxis`'s to say.
 */
export function applyCaptures(
  board: number[],
  size: number,
  x: number,
  y: number,
  placedCode: number,
  isProtected?: IsProtected
): Captured[] {
  const captured: Captured[] = [];
  const checked = new Set<number>();

  for (const n of neighbors(size, x, y)) {
    const nIdx = index(size, n.x, n.y);
    // A twin neighbour is judged in each of its two colours in turn; a group
    // taken in the first one may already have removed it.
    for (const view of viewsOf(board[nIdx])) {
      const nCode = board[nIdx];
      if (!isPlayerStone(nCode)) break;
      const key = nIdx + (view === "pattern" ? size * size : 0);
      if (checked.has(key)) continue;
      if (sameView(view, nCode, placedCode)) continue; // merged with the placed stone

      const { group, liberties } = findGroup(board, size, n.x, n.y, view);
      group.forEach((p) => checked.add(index(size, p.x, p.y) + (view === "pattern" ? size * size : 0)));

      const shielded = isProtected ? group.some((p) => isProtected(index(size, p.x, p.y))) : false;
      if (liberties === 0 && !shielded) {
        for (const p of group) {
          const pIdx = index(size, p.x, p.y);
          captured.push({ point: p, color: board[pIdx], view, by: placedCode });
          board[pIdx] = 0;
        }
      }
    }
  }

  return captured;
}

/**
 * True if the stone already sitting at (x, y) has zero liberties in a colour
 * it shows. Call this after the stone is placed and captures
 * have been applied -- a move that captured something (opening up new
 * liberties) will correctly no longer read as suicide.
 */
export function isSuicide(board: ArrayLike<number>, size: number, x: number, y: number): boolean {
  const code = board[index(size, x, y)];
  return viewsOf(code).some((view) => findGroup(board, size, x, y, view).liberties === 0);
}

/**
 * Whether a neutral piece (driftwood) may land on the empty cell (x, y): it
 * must have at least one empty neighbour (it can't plug an eye) and must not
 * leave any adjacent player group with zero liberties, since neutral pieces
 * never capture anything.
 */
export function canPlaceNeutral(board: ArrayLike<number>, size: number, x: number, y: number): boolean {
  const idx = index(size, x, y);
  if (board[idx] !== 0) return false;
  if (!neighbors(size, x, y).some((n) => board[index(size, n.x, n.y)] === 0)) return false;
  const trial = Array.from(board);
  trial[idx] = DRIFTWOOD;
  for (const n of neighbors(size, x, y)) {
    const code = trial[index(size, n.x, n.y)];
    if (isPlayerStone(code) && viewsOf(code).some((v) => findGroup(trial, size, n.x, n.y, v).liberties === 0)) return false;
  }
  return true;
}

/**
 * Flips the player stone at (x, y) to its owner's other colour, as if it had
 * just been placed there in the new colour: every neighbouring group left
 * without liberties is captured, including a former group-mate the flip just
 * split off (the stone stops merging with it, and what's left has nowhere to
 * breathe). The flip is illegal (returns null, board untouched) only if
 * afterwards the flipped stone itself has no liberties.
 */
export function flipStone(
  board: number[],
  size: number,
  x: number,
  y: number,
  isProtected?: IsProtected
): Captured[] | null {
  const idx = index(size, x, y);
  const oldCode = board[idx];
  if (!isPlayerStone(oldCode) || isTwin(oldCode)) return null; // a twin has no other colour to turn to

  const trial = board.slice();
  const newCode = flipAxisCode(oldCode);
  trial[idx] = newCode;
  const captured = applyCaptures(trial, size, x, y, newCode, isProtected);

  if (isSuicide(trial, size, x, y)) return null;

  for (let i = 0; i < board.length; i++) board[i] = trial[i];
  return captured;
}

export function isOnBoard(size: number, x: number, y: number): boolean {
  return inBounds(size, x, y);
}

export function boardIndex(size: number, x: number, y: number): number {
  return index(size, x, y);
}

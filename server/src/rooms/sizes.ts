// The board sizes a table may be asked for (ideas.md §11.10). A leaf of its own, so GoRoom.ts and
// rooms/tables.ts (which GoRoom.ts imports for the lobby islands) can both read it without importing each other.
export const BOARD_SIZES = [9, 13, 19, 25];

// The "?" table: a create asks for RANDOM_SIZE and the server draws the board, 14 to 18 lines (between
// 13 and 19, neither of them). Nobody can name one of these sizes themselves. The room's listing keeps
// the RANDOM_SIZE it was asked with, so everyone who picks "?" meets in one quick-join pool.
export const RANDOM_SIZE = 0;
export const RANDOM_SIZES = [14, 15, 16, 17, 18];
export const isRandomSize = (size: unknown): boolean => typeof size === "number" && RANDOM_SIZES.includes(size);

/** One of RANDOM_SIZES, each as likely as the next; `rnd` gives a number in [0, 1). */
export function randomSize(rnd: () => number = Math.random): number {
  return RANDOM_SIZES[Math.min(RANDOM_SIZES.length - 1, Math.floor(rnd() * RANDOM_SIZES.length))];
}

/** The smallest table is pure Go: no market, Kata, haiku, river creatures or storm. */
export const isPureGo = (size: number): boolean => size === 9;

/**
 * For how many rounds a table's creator may kick its bots (GoRoom.handleKickOutside): a bigger board has a longer
 * opening. 4 rounds is the "?" sizes, 14 to 18.
 */
export function kickRounds(size: number): number {
  return ({ 9: 1, 13: 3, 19: 5, 25: 9 } as Record<number, number>)[size] ?? 4;
}

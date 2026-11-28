import { test } from "node:test";
import assert from "node:assert/strict";

// Verdicts the user called wrong on the four-colours sheet (tasks/2026-11-11_four_colours,
// 2026-11-28): stones cut off from a living group they only share an empty region with, and a
// group with no eye and no room beside another weak one. The boards are final boards of bot
// self-play, in board codes. rules/deadStones.ts.

const deadStones = (board: number[], size: number): number[] => require("./deadStones").deadStones(board, size);
const ROWS = "ABCDEFGHJKLMNOPQRSTUVWXYZ";
const read = (rows: string[]) => {
  const size = rows.length, board = rows.join("").split("").map(Number);
  const dead = new Set(deadStones(board, size).map((at) => `${ROWS[Math.floor(at / size)]}${(at % size) + 1}`));
  return (...points: string[]) => points.map((p) => dead.has(p));
};

const BOARD_11 = [
  "0422220021030",
  "4204244441110",
  "4524422442133",
  "2564424111110",
  "6655222221131",
  "0606524243330",
  "0666447487131",
  "6066568887873",
  "6678588080778",
  "0657777877878",
  "0878877707747",
  "0687780787242",
  "0000088072200",
];
const BOARD_14 = [
  "0780500002410",
  "8785553444210",
  "0875511404221",
  "7078813424411",
  "8707831333230",
  "7887730342231",
  "0807873122242",
  "7007808313322",
  "8888787711114",
  "0778787081303",
  "0770807787101",
  "7087077878131",
  "0780771113100",
];
const BOARD_30 = [
  "0000505056506050005",
  "0116265505557555560",
  "1014244256688877605",
  "1112040024277885555",
  "0122224447788077557",
  "0242042022888707787",
  "4024202224870870708",
  "2222244441377078807",
  "0224404221038780787",
  "0202244441313137870",
  "0220402311000018880",
  "4222022330301117708",
  "0402224211301037877",
  "2422202221313131667",
  "0134243242436531357",
  "0142313340266536565",
  "1014113342460550506",
  "0113014420425555060",
  "0000100002424505500",
];
const BOARD_28 = [
  "0041033117778740000",
  "0223131878072422470",
  "4041331888878428807",
  "0423013387887877780",
  "4021330188077070807",
  "0421533368777077870",
  "0131663567807788087",
  "0663155565878777880",
  "0666113656567788808",
  "0661113565677855680",
  "0555111135565555650",
  "0566103135555606658",
  "0656130131531500567",
  "0651303301635666650",
  "0753133133113505570",
  "0883101031136566680",
  "7888311036656557880",
  "8888130136556058708",
  "8073113333166677870",
];

test("dead stones, cut off: a lone stone that no empty point joins to its living group is dead (M2)", () => {
  const dead = read(BOARD_11);
  assert.deepEqual(dead("M2"), [true]);
  assert.deepEqual(dead("K2", "K3", "L2", "M3"), [false, false, false, false]); // the gray group above it, and the stones round it
});

test("dead stones, cut off: a stone on its last liberty that one point joins to its group is dead (B4)", () => {
  const dead = read(BOARD_30);
  assert.deepEqual(dead("B4"), [true]);
  assert.deepEqual(dead("A5", "B5", "C4"), [false, false, false]);
});

test("dead stones, cut off: two stones on the edge that nothing joins to their group are dead (M19, N19)", () => {
  const dead = read(BOARD_28);
  assert.deepEqual(dead("M19", "N19"), [true, true]);
  assert.deepEqual(dead("J19", "P18", "M18"), [false, false, false]);
});

test("dead stones, no eye: a group with no eye and two liberties dies beside a weak group with one eye, which stands", () => {
  const dead = read(BOARD_14);
  assert.deepEqual(dead("A5", "B4", "B5", "B6", "C4", "C5"), [true, true, true, true, true, true]);
  assert.deepEqual(dead("B8", "C8", "A10", "A3", "B7"), [false, false, false, false, false]); // the white group, and the walls
});

// Found in review (2026-11-28): two cut-off chains of rival colours side by side each took the
// other for the living rival that hems it in, and both came off. Whoever moves first wins that
// race, so it is in doubt, and both stand. 1 black, 2 white, 9 driftwood.
const RACE = [
  "010102020",
  "111102222",
  "990000999",
  "990000999",
  "990120999",
  "999999999",
  "999999999",
  "999999999",
  "999999999",
];

test("dead stones, cut off: two cut-off stones of rival colours side by side both stand", () => {
  const dead = read(RACE);
  assert.deepEqual(dead("E4", "E5"), [false, false]);
});

// A paired self-play bench for the bots: is this one stronger, at what cost,
// and does it churn kos. See README.md in this folder.
//
//   node tools/bench/bench.js --lineup careful,balanced,items,pattern --matches 200
//   node tools/bench/bench.js --candidate pure --against careful,balanced,items --base <build dir>
//
// It plays the compiled server (../../build), so `npm run build` comes first.
// Nothing here ships and nothing here learns: it plays matches and counts.
//
// The match loop below is bots/selfplay.ts `playMatch` written out again, so
// that it can count what happens move by move and seat bots from two builds at
// one table. To keep the copy honest, every worker replays some of its matches
// through the build's own playMatch and stops if the final boards differ.

const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const SEATS = 4;
const HERE_BUILD = path.join(__dirname, "..", "..", "build");

// ---- one build of the server ---------------------------------------------------

function load(dir) {
  const r = (p) => require(path.resolve(dir, p));
  return {
    dir,
    goRules: r("rules/goRules"),
    endgame: r("rules/endgame"),
    ko: r("rules/ko"),
    bots: r("bots/index"),
    styles: r("bots/styles"),
    selfplay: r("bots/selfplay"),
  };
}

/** A seat's player: `spec` is { build: "main" | "base", id, set?, brain? }. */
function seatPlayer(builds, spec) {
  const B = builds[spec.build];
  if (!B) throw new Error(`no --base build given, but a seat asks for one (${spec.id})`);
  const style = B.styles.styleFor ? B.styles.styleFor(spec.id) : B.styles.recruitStyle(spec.id);
  if (!style) throw new Error(`unknown bot id "${spec.id}" in ${B.dir}`);
  for (const [k, v] of Object.entries(spec.set || {})) {
    if (!(k in style)) throw new Error(`style ${spec.id} has no weight "${k}"`);
    style[k] = v;
  }
  // A brain is a module exporting (build) => (view, style, rng) => BotAction:
  // how a spike tries a new way of choosing without touching the server.
  const choose = spec.brain ? require(path.resolve(spec.brain))(B) : B.bots.chooseAction;
  return { style, choose, plain: !spec.brain && !spec.set, build: spec.build };
}

// ---- one match -----------------------------------------------------------------

function playOne(builds, job) {
  const R = builds.main; // the rules of --build govern the table
  const { applyCaptures, boardIndex, isPlayerStone, isSuicide, stoneCode, neighbors, viewValue, prisonerAxis } = R.goRules;
  const { countGame, finalResults, stoneScore, territoryScore } = R.endgame;
  // Four colours on one board (a build with prisonerAxis), or the two fronts
  // before it: who a stone fights, whose prisoner it is and how the board is
  // counted differ, and --base may point at a build from either side of that.
  const fourColours = typeof prisonerAxis === "function";
  const { KoWatch, PositionHistory } = R.ko;
  const { size, scoring, seed } = job;
  const players = job.seats.map((spec) => seatPlayer(builds, spec));

  const board = new Array(size * size).fill(0);
  const rng = new R.bots.Rng(seed);
  const took = players.map(() => ({ base: 0, pattern: 0 }));
  const positions = new PositionHistory();
  positions.record(board);
  const kos = new KoWatch(size);
  const capturedAt = new Map(); // point -> the turn a stone was last lifted from it
  const moves = new Array(SEATS).fill(0);
  const ms = players.map(() => []);
  const turnCap = 8 * size * size;
  let passes = 0, last = null, stones = 0, turns = 0, finished = false;
  let retakes = 0, contact = 0, captured = 0, captureEvents = 0;

  for (; turns < turnCap; turns++) {
    const seat = turns % SEATS;
    const color = seat + 1;
    const view = {
      board, size, color, lastMove: last, fireflies: 0,
      rounds: moves[seat], moves: moves[seat], // `moves` is what builds before the rounds rename read
      scoring, seats: SEATS, passes, prisoners: took[seat], powerups: [], bought: [],
      shopAfter: Number.MAX_SAFE_INTEGER, market: [], handLimit: 5,
      isWarded: () => false, lilyOwnerAt: () => 0, isBurning: () => false,
      repeats: (next) => positions.repeats(next),
      retakesKo: (idx, lifted) => kos.blocks(idx, lifted, turns),
    };

    const t0 = performance.now();
    const action = players[seat].choose(view, players[seat].style, rng);
    ms[seat].push(performance.now() - t0);

    if (action.kind !== "move") {
      passes += 1;
      if (passes >= SEATS) { finished = true; turns += 1; break; }
      continue;
    }

    const idx = boardIndex(size, action.x, action.y);
    if (board[idx] !== 0) throw new Error(`seed ${seed}: a bot played on an occupied point at turn ${turns}`);
    const code = stoneCode(color, action.axis);
    // Contact: the stone touches a rival's. Under four colours that is any stone
    // of another colour; under two fronts, one that fights it on its own front.
    for (const n of neighbors(size, action.x, action.y)) {
      const c = board[boardIndex(size, n.x, n.y)];
      const side = viewValue(action.axis, c);
      const rival = fourColours ? isPlayerStone(c) && side !== viewValue(action.axis, code) : side !== null && side !== viewValue(action.axis, code);
      if (rival) { contact += 1; break; }
    }
    board[idx] = code;
    const lifted = applyCaptures(board, size, action.x, action.y, code);
    if (lifted.length === 0 && isSuicide(board, size, action.x, action.y)) {
      throw new Error(`seed ${seed}: a bot played a suicide at turn ${turns}`);
    }
    if (lifted.length > 0) {
      captureEvents += 1;
      captured += lifted.length;
      // A ko retake, counted as every bot bench since 2026-09 has counted it: a
      // capturing stone on a point a stone was lifted from within the last 8 turns.
      const back = capturedAt.get(idx);
      if (back !== undefined && turns - back <= 8) retakes += 1;
      for (const c of lifted) capturedAt.set(boardIndex(size, c.point.x, c.point.y), turns);
    }
    for (const c of lifted) {
      const booked = fourColours ? prisonerAxis(color, c) : c.cross ? null : c.view; // null: smothered, no prisoner
      if (booked) took[seat][booked] += 1;
    }

    positions.record(board);
    kos.open(board, idx, lifted, turns, turns + SEATS);
    last = { x: action.x, y: action.y };
    moves[seat] += 1;
    passes = 0;
    stones += 1;
  }

  const colours = players.map((_, seat) => seat + 1);
  const results = countGame
    ? countGame(board, size, scoring, colours, took).results // as the room counts it: Japanese and Chinese without their dead
    : finalResults(territoryScore(board, size), colours, took, scoring, stoneScore(board, size), size);

  // The copy against the original: a table of unchanged bots from one build must
  // end on the very board that build's playMatch ends on.
  if (job.verify && players.every((p) => p.plain && p.build === players[0].build)) {
    const B = builds[players[0].build];
    const own = B.selfplay.playMatch(seed, job.seats.map((spec) => seatPlayer(builds, spec).style), { size, scoring });
    if (own.board.join() !== board.join()) {
      throw new Error(`seed ${seed}: the bench's match loop no longer plays as ${B.dir}/bots/selfplay.js does`);
    }
  }

  return {
    key: job.key, seed, finished, turns, stones, retakes, contact, captured, captureEvents,
    seats: results.map((r, seat) => ({
      score: r.score, place: r.place, gap: Math.abs(r.base - r.pattern),
      ms: ms[seat].map((v) => Math.round(v * 1000) / 1000),
    })),
  };
}

// ---- the worker ----------------------------------------------------------------

if (!isMainThread) {
  const builds = { main: load(workerData.build), base: workerData.base ? load(workerData.base) : null };
  for (const job of workerData.jobs) parentPort.postMessage(playOne(builds, job));
  parentPort.postMessage(null);
  return;
}

// ---- the command line ----------------------------------------------------------

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
function flag(name) {
  return process.argv.includes("--" + name);
}
function die(message) {
  console.error(message + "\n\nSee tools/bench/README.md.");
  process.exit(2);
}
function parseSet(text) {
  return Object.fromEntries((text || "").split(",").filter(Boolean).map((kv) => {
    const [k, v] = kv.split("=");
    if (!k || !Number.isFinite(Number(v))) die(`--set wants weight=number pairs, got "${kv}"`);
    return [k, Number(v)];
  }));
}
function ids(text, n, what) {
  const list = (text || "").split(",").filter(Boolean);
  if (list.length !== n) die(`${what} wants ${n} bot ids separated by commas, got "${text || ""}"`);
  return list;
}

const KNOWN = ["lineup", "candidate", "against", "versus", "base", "build", "matches", "size", "scoring",
  "seed0", "workers", "out", "set", "brain", "low-priority", "help"];
for (const a of process.argv.slice(2)) {
  if (a.startsWith("--") && !KNOWN.includes(a.slice(2))) die(`unknown option ${a}`);
}
if (flag("help") || (!arg("lineup") && !arg("candidate"))) {
  console.log(fs.readFileSync(path.join(__dirname, "README.md"), "utf8"));
  process.exit(0);
}

const build = path.resolve(arg("build", HERE_BUILD));
const base = arg("base") ? path.resolve(arg("base")) : null;
for (const dir of [build, base]) {
  if (dir && !fs.existsSync(path.join(dir, "bots", "selfplay.js"))) die(`no compiled server in ${dir} (run npm run build)`);
}
const matches = Number(arg("matches", 100));
const size = Number(arg("size", 13));
const scoring = arg("scoring", "gocalypse");
const seed0 = Number(arg("seed0", 1000));
const workers = Math.max(1, Number(arg("workers", Math.max(1, Math.min(12, os.cpus().length - 2)))));
if (!(matches > 0) || !(size >= 5) || !Number.isInteger(seed0)) die("--matches, --size and --seed0 want whole numbers");
if (!["gocalypse", "japanese", "chinese"].includes(scoring)) die(`--scoring is gocalypse, japanese or chinese, not "${scoring}"`);
if (arg("lineup") && arg("candidate")) die("--lineup and --candidate are two modes: give one");

// A job is one match. `key` says what it is for the tables: the label of each
// seat, and in candidate mode which arm it belongs to and which pair.
//
// Every match has a seed of its own, so no two games in a run share their
// draws and each one counts as an independent game.
const jobs = [];
let mode;
if (arg("lineup")) {
  mode = "lineup";
  const names = ids(arg("lineup"), SEATS, "--lineup");
  for (let k = 0; k < matches; k++) {
    for (let rot = 0; rot < SEATS; rot++) {
      const order = names.map((_, seat) => names[(seat + rot) % SEATS]);
      jobs.push({
        key: { labels: order }, seed: seed0 + k * SEATS + rot, size, scoring,
        // With --brain every seat chooses by it: a whole table of the new idea.
        seats: order.map((id) => (arg("brain") ? { build: "main", id, brain: arg("brain") } : { build: "main", id })),
      });
    }
  }
} else {
  mode = "candidate";
  const candidate = { build: "main", id: arg("candidate"), set: parseSet(arg("set")), brain: arg("brain") };
  if (Object.keys(candidate.set).length === 0) delete candidate.set;
  if (!candidate.brain) delete candidate.brain;
  // What the candidate is paired with: the same bot from --base, or --versus from
  // this build (a brain or --set tried against the plain bot it started from).
  const versusId = arg("versus", candidate.id);
  const reference = { build: base ? "base" : "main", id: versusId };
  if (!base && !candidate.brain && !candidate.set && versusId === candidate.id) {
    die("the candidate and what it is paired with are the same bot: give --base, --versus, --set or --brain");
  }
  const field = ids(arg("against"), SEATS - 1, "--against").map((id) => ({ build: base ? "base" : "main", id }));
  for (let k = 0; k < matches; k++) {
    for (let seat = 0; seat < SEATS; seat++) {
      const seed = seed0 + k * SEATS + seat;
      for (const [arm, player] of [["candidate", candidate], ["reference", reference]]) {
        const seats = [];
        let take = 0;
        for (let i = 0; i < SEATS; i++) seats.push(i === seat ? player : field[take++]);
        jobs.push({
          key: { arm, pair: k * SEATS + seat, seat, labels: seats.map((s, i) => (i === seat ? arm : "field:" + s.id)) },
          seed, size, scoring, seats,
        });
      }
    }
  }
}
// Each worker checks its first match and every 25th against the build's own playMatch.
jobs.forEach((job, i) => { job.verify = i % (25 * workers) < workers; });

// --low-priority: a long run that leaves the machine usable. The whole process,
// workers included, drops below normal priority.
if (flag("low-priority")) os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);

// ---- run -----------------------------------------------------------------------

const rows = [];
const started = Date.now();
let open = Math.min(workers, jobs.length);
for (let w = 0; w < Math.min(workers, jobs.length); w++) {
  const worker = new Worker(__filename, { workerData: { build, base, jobs: jobs.filter((_, i) => i % workers === w) } });
  worker.on("message", (row) => {
    if (row) { rows.push(row); return; }
    if (--open === 0) report();
  });
  worker.on("error", (error) => { console.error(error.message); process.exit(1); });
}

// ---- report --------------------------------------------------------------------

function mean(xs) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; }
function stderr(xs) {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / (xs.length - 1) / xs.length);
}
function quantile(sorted, q) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : NaN;
}
const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "-");

/** One label's games: its score, its margin over the other three, its share of the win. */
function playerStats(samples) {
  const ms = samples.flatMap((s) => s.ms).sort((a, b) => a - b);
  return {
    games: samples.length,
    score: mean(samples.map((s) => s.score)), scoreSe: stderr(samples.map((s) => s.score)),
    margin: mean(samples.map((s) => s.margin)), marginSe: stderr(samples.map((s) => s.margin)),
    winShare: mean(samples.map((s) => s.win)),
    place: mean(samples.map((s) => s.place)),
    gap: mean(samples.map((s) => s.gap)),
    msP50: quantile(ms, 0.5), msP95: quantile(ms, 0.95), turns: ms.length,
  };
}
function tableStats(games) {
  return {
    games: games.length,
    retakes: mean(games.map((g) => g.retakes)), retakesSe: stderr(games.map((g) => g.retakes)),
    unfinished: games.filter((g) => !g.finished).length,
    stones: mean(games.map((g) => g.stones)),
    captured: mean(games.map((g) => g.captured)),
    contactPct: mean(games.map((g) => (100 * g.contact) / Math.max(1, g.stones))),
  };
}
/** A seat's game as one sample. A shared first place is split between those who share it. */
function sample(row, seat) {
  const mine = row.seats[seat];
  const others = row.seats.filter((_, i) => i !== seat);
  const firsts = row.seats.filter((s) => s.place === 1).length;
  return {
    score: mine.score, place: mine.place, gap: mine.gap, ms: mine.ms,
    margin: mine.score - mean(others.map((s) => s.score)),
    win: mine.place === 1 ? 1 / firsts : 0,
  };
}

function report() {
  const seconds = (Date.now() - started) / 1000;
  const byLabel = new Map();
  for (const row of rows) {
    row.key.labels.forEach((label, seat) => {
      if (!byLabel.has(label)) byLabel.set(label, []);
      byLabel.get(label).push(sample(row, seat));
    });
  }
  const players = Object.fromEntries([...byLabel].map(([label, samples]) => [label, playerStats(samples)]));
  const summary = {
    mode, build, base, size, scoring, seed0, matches, games: rows.length, workers, seconds,
    args: process.argv.slice(2).join(" "), players,
  };

  const lines = [];
  lines.push(`${mode}: ${rows.length} games on ${size}x${size}, ${scoring} scoring, seeds from ${seed0}, ${seconds.toFixed(1)} s on ${workers} workers`);
  lines.push("");
  lines.push("bot".padEnd(18) + ["games", "score", "+-", "margin", "+-", "win %", "place", "gap", "ms p50", "ms p95"].map((h) => h.padStart(8)).join(""));
  // In the order they were asked for, not the order the workers happened to report in.
  const order = mode === "candidate"
    ? ["candidate", "reference", ...jobs[0].key.labels.filter((l) => l.startsWith("field:"))]
    : arg("lineup").split(",").filter((id, i, all) => all.indexOf(id) === i);
  for (const label of order) {
    const p = players[label];
    lines.push(label.padEnd(18) + [String(p.games), f(p.score), f(p.scoreSe), f(p.margin), f(p.marginSe), f(100 * p.winShare, 1), f(p.place), f(p.gap), f(p.msP50), f(p.msP95)].map((c) => c.padStart(8)).join(""));
  }
  lines.push("");

  const tableLine = (name, t) =>
    `${name.padEnd(20)}ko retakes ${f(t.retakes)} +- ${f(t.retakesSe)} a match, unfinished ${t.unfinished}/${t.games}, stones ${f(t.stones, 1)}, captured ${f(t.captured, 1)}, contact ${f(t.contactPct, 1)} %`;
  if (mode === "lineup") {
    summary.table = tableStats(rows);
    lines.push(tableLine("table", summary.table));
  } else {
    const arm = (name) => rows.filter((r) => r.key.arm === name);
    summary.tables = { candidate: tableStats(arm("candidate")), reference: tableStats(arm("reference")) };
    lines.push(tableLine("candidate's tables", summary.tables.candidate));
    lines.push(tableLine("reference's tables", summary.tables.reference));

    // The paired comparison: the same seed, seat and field, once with each.
    const refByPair = new Map(arm("reference").map((r) => [r.key.pair, r]));
    const dScore = [], dMargin = [], dWin = [], dRetakes = [];
    for (const c of arm("candidate")) {
      const r = refByPair.get(c.key.pair);
      if (!r) continue;
      const a = sample(c, c.key.seat), b = sample(r, r.key.seat);
      dScore.push(a.score - b.score);
      dMargin.push(a.margin - b.margin);
      dWin.push(a.win - b.win);
      dRetakes.push(c.retakes - r.retakes);
    }
    summary.paired = {
      pairs: dScore.length,
      score: mean(dScore), scoreSe: stderr(dScore),
      margin: mean(dMargin), marginSe: stderr(dMargin),
      winShare: mean(dWin), winShareSe: stderr(dWin),
      retakes: mean(dRetakes), retakesSe: stderr(dRetakes),
    };
    const p = summary.paired;
    lines.push("");
    lines.push(`candidate - reference over ${p.pairs} pairs (same seed, seat and field):`);
    lines.push(`  score ${f(p.score)} +- ${f(p.scoreSe)}, margin ${f(p.margin)} +- ${f(p.marginSe)}, win share ${f(100 * p.winShare, 1)} +- ${f(100 * p.winShareSe, 1)} points, ko retakes ${f(p.retakes)} +- ${f(p.retakesSe)} a match`);
  }
  lines.push("");
  lines.push("+- is one standard error. ms is per bot turn" + (workers > 1 ? "; with several workers it reads high, use --workers 1 for a cost claim." : "."));
  console.log(lines.join("\n"));

  const out = arg("out");
  if (out) {
    fs.writeFileSync(path.resolve(out), JSON.stringify(summary, null, 1));
    console.log(`\nwritten to ${out}`);
  }
}

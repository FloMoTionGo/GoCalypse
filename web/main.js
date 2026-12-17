// GoCalypse client: connects to a Colyseus room and renders its state as the
// pixel lantern-river scene (sprites.js + pixelScene.js). No build step.
//
// Board codes (see server/src/rules/goRules.ts): 1-4 a player's solid
// base-axis stone, 5-8 (player + 4) their gray (players 1-2) or transparent (players 3-4) stone, 9 driftwood.
// Left click places the solid stone, right click the gray or transparent one.

const G = window.GoSprites;
const P = window.GoPixelScene;

const FRAME_INTERVAL = 1 / 30;

const lobbyEl = document.getElementById("lobby");
const gameEl = document.getElementById("game");
const serverInput = document.getElementById("server-input");
const nameInput = document.getElementById("name-input");
const joinButton = document.getElementById("join-button");
const lobbyStatus = document.getElementById("lobby-status");

const roomStatusEl = document.getElementById("room-status");
const turnIndicatorEl = document.getElementById("turn-indicator");
const boardEl = document.getElementById("board");
const noticeEl = document.getElementById("notice");
const logButton = document.getElementById("log-button");
const eventLogEl = document.getElementById("event-log");
const eventLogListEl = document.getElementById("event-log-list");
const lastEventEl = document.getElementById("last-event");
const playersEl = document.getElementById("players");
const handEl = document.getElementById("hand");
const marketStatusEl = document.getElementById("market-status");
const marketItemsEl = document.getElementById("market-items");
const helpButton = document.getElementById("help-button");
const welcomeEl = document.getElementById("welcome");
const welcomeCloseButton = document.getElementById("welcome-close");
const botsButton = document.getElementById("bots-button");
const startButton = document.getElementById("start-button");
const tableButton = document.getElementById("table-button");
const welcomeRoomEl = document.getElementById("welcome-room");
const roomSeatsEl = document.getElementById("welcome-room-seats");
const roomSizeEl = document.getElementById("room-size");
const roomScoringEl = document.getElementById("room-scoring");
const roomStartButton = document.getElementById("welcome-room-start");
const startNoteEl = document.getElementById("start-note");
const passButton = document.getElementById("pass-button");
const resultButton = document.getElementById("result-button");
const inviteButton = document.getElementById("invite-button"); // a private table's link to pass on (tasks/2026-11-28_lobby_modes)
const inviteDialogEl = document.getElementById("invite-dialog");
// Turn notices by e-mail at a correspondence table (tasks/2026-12-06_correspondence_email). `mailOn` is the
// server's word that it sends any (GET /tables: mail); nothing of this shows while it is false.
const mailButton = document.getElementById("mail-button");
const mailDialogEl = document.getElementById("mail-dialog");
const welcomeSlowEl = document.getElementById("welcome-slow");
let mailOn = false;
let mailKnown = false; // the server has answered about it
let mailAskedAt = 0; // when the page last asked outside the home screen's poll
let mailRoomId = null; // the table the open dialog is for
let lastYourTables = []; // the last Your tables answer, drawn again when mailOn becomes known
const resultEl = document.getElementById("result");
const resultCloseButton = document.getElementById("result-close");
const welcomeBotsEl = document.getElementById("welcome-bots");
const welcomeBotsIntroEl = document.getElementById("welcome-bots-intro");
const welcomeBotListEl = document.getElementById("welcome-bot-list");
const welcomeBotsAddButton = document.getElementById("welcome-bots-add");
const welcomeBotsNoteEl = document.getElementById("welcome-bots-note");
const boardHintEl = document.getElementById("board-hint");
const weatherEl = document.getElementById("weather");
const skyEl = document.getElementById("sky");

const boardCtx = boardEl.getContext("2d");
// The storm's weather over the players' rows (pixelScene.js scene.weather), laid over them.
const boardWeatherEl = document.getElementById("board-weather");
const boardWeatherCtx = boardWeatherEl.getContext("2d");
let weatherImage = null;
let weatherDrawn = false; // something of the scene's weather layer is on the canvas
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const clock = () => performance.now() / 1000;

let room = null;
let lastState = null;
let myPlayer = null;
let isMyTurn = false;
let selectedPowerup = null;
let hoverPoint = null; // {x, y} intersection under the mouse, or null

let scene = null;
let imageData = null;
let board = null; // latest board as a plain array
let overlays = []; // lily pads, wards and lightning fires: [{kind, x, y, owner, until}]

// ---- haiku points (ideas.md §11.11): mirrors server/src/rules/haiku.ts HAIKU ----------
const HAIKU = [
  {
    id: "moon", kanji: "月", name: "Moon",
    lines: ["Autumn moon rises", "over the stones on the pier", "none of them shall fall"],
    powers: ["Ward one of your stones: it can't be captured or removed until your next turn.", "Ward one of your groups: it can't be captured or removed until your next turn.", "Ward one of your groups for 2 rounds: it can't be captured or removed."],
  },
  {
    id: "river", kanji: "川", name: "River",
    lines: ["The river carries", "one stone to a quiet shore", "the ferry comes home"],
    powers: ["Move one of your stones one step to an empty point beside it.", "Glide one of your stones along its row or column to an empty point, as far as the way is clear.", "Glide any stone of your two colours along its row or column, as far as the way is clear, and keep your turn."],
  },
  {
    id: "tree", kanji: "木", name: "Tree",
    lines: ["Small sprout by the edge", "the stones have left it alone", "one day it stands tall"],
    powers: ["Plant a seed. Anyone can trample it in its first round; then only you may play there. It grows into your stone after 3 rounds.", "Plant a seed already sprouting: only you may play there, and it grows into your stone after 2 rounds.", "Plant two seeds already sprouting: only you may play there, and they grow into your stones after 2 rounds."],
  },
];
const HAIKU_LATE_FIREFLIES = 10; // a line found after its card was played
const haikuOfCard = (id) => HAIKU.find((h) => `haiku_${h.id}` === id);
const isHaikuCard = (id) => !!haikuOfCard(id);
/** A player's level in a haiku: the lines they collected, 1 to 3 (a card in hand is at least level 1). */
function haikuLevel(player, haikuId) {
  const at = HAIKU.findIndex((h) => h.id === haikuId);
  const lines = player && player.haikuLines ? Number(player.haikuLines[at]) || 0 : 0;
  return Math.max(1, Math.min(3, lines));
}
/** A haiku card as the targeting code reads an item: what it does at my level, its points, whether it keeps the turn. */
function haikuItem(id) {
  const h = haikuOfCard(id);
  const level = haikuLevel(myPlayer, h.id);
  return {
    id, haiku: h.id, level, tier: 2,
    name: `${h.kanji} ${h.name}`,
    description: h.powers[level - 1],
    points: h.id === "river" || (h.id === "tree" && level >= 3) ? 2 : 1,
    free: h.id === "river" && level >= 3,
  };
}
// The Night Market items the haiku's powers come from: mirrors server/src/powerups/definitions.ts
// (tests/web/haiku.test.mjs holds the two together). The state carries only tonight's stalls,
// and a haiku may speak of an item that is not among them.
const HAIKU_ITEMS = [
  { id: "lantern_ward", tier: 2, name: "Lantern Ward", description: "Light a lantern over one of your groups: it can't be captured or removed until the end of your next turn." },
  { id: "ferry", tier: 2, name: "Ferry", description: "Move one of your stones one step to an empty point beside it. Captures are judged as if you had played it there." },
  { id: "skiff", tier: 2, name: "Skiff", description: "Send one of your stones gliding along its row or column to an empty point, as far as the way is clear. Captures are judged as if you had played it there." },
  { id: "seedling", tier: 1, name: "Seedling", description: "Plant a seed. In its first round anyone can trample it; after that only you may play there. It grows into your stone after 3 rounds." },
];
/** The item a haiku card's power comes from at my level: 川 is a Ferry at level 1 and a Skiff after. */
function haikuSource(id) {
  const h = haikuOfCard(id);
  if (!h) return null;
  const source = h.id === "moon" ? "lantern_ward" : h.id === "tree" ? "seedling" : haikuLevel(myPlayer, "river") >= 2 ? "skiff" : "ferry";
  return HAIKU_ITEMS.find((item) => item.id === source) || null;
}
/** The haiku line lying on point (x, y), still to be collected, or null. */
function haikuAt(x, y) {
  return overlays.find((o) => o.kind === "haiku" && o.x === x && o.y === y) || null;
}
let effects = []; // animations in flight
let lastMove = null;
let lastActionSeq = null;
let lastFrameAt = 0;
let lastFrameKey = null; // what the last frame drew, while nothing on the scene moves on its own clock (frameKey)
// Recall: the last RECALL_STEPS boards before the live one, kept in the browser.
// Anyone can step back to look (bots move fast); nothing is sent to the server.
const RECALL_STEPS = 5;
let history = []; // [{id, seq, board, overlays, lastMove, event, turnCount}], oldest first, live is last (the storm's grey is always judged live)
let nextSnapId = 1;
// The event log: the last EVENT_LOG_STEPS event lines (GoState.lastEvent), oldest first, kept in the
// browser like the recall strip. A line under the board that is gone the next moment is hard to catch;
// here it can be read back with the round it happened in (logEvent / renderEventLog).
const EVENT_LOG_STEPS = 10;
let eventLog = []; // [{text, turnCount, round}]
let eventLogTurn = -1; // the turn count the last logged event was seen at
let viewId = null; // id of the snapshot on screen, or null while live
const recallEl = document.getElementById("recall");
const recallStepsEl = document.getElementById("recall-steps");
let noticeTimer = null;
let welcomeChecked = false;
let resultOpened = false; // the final scores open by themselves once, when the game ends
const botPicks = new Map(); // bot id -> how many of that bot are picked, in the home and welcome screen menus
let closeWelcomeOnStart = false; // the player just seated bots that fill the table
let storm = null; // {start, seq, strikes: [{x, y}]} while a thunderstorm plays
let lastStormSeq = null;
let turnCount = 0;
let roundLength = 0;
let stormUntil = 0; // turnCount when the current storm's fires go out; the lingering weather lasts until then
// The river creatures as the scene draws them, by kind: {kind, side, x, y, reach, by, rise?,
// takeAt?, fedAt?, leave?, walkAt?, path?}, clock() times of their moments (pixelScene.js creaturePhase).
// Kept after one leaves, for its going back into the water.
let riverCreatures = { crab: null, spirit: null };
let lastCreatureSeq = { crab: null, spirit: null };

// A URL hash lets debug.html drive this page from inside an <iframe>
// (prefill, auto-join, debug room) without touching the manual-join flow.
// The hash (not a query string) survives static hosts that 301-redirect
// "/index.html?..." to "/index" and drop the query (e.g. `npx serve`).
const hashParams = new URLSearchParams(location.hash.slice(1));

// The board size for the next table (ideas.md §11.10): 9, 13, 19 or 25, or RANDOM_SIZE for the "?"
// table, whose board the server draws (14 to 18 lines); picked on the lobby board and remembered in
// this browser; debug.html can ask for one (#size=19).
const RANDOM_SIZE = 0;
const BOARD_SIZES = [9, 13, 19, 25, RANDOM_SIZE];
const SIZE_STORE = "gocalypse.size";
/** A stored or asked size as a number; nothing there is no size (not 0, which is the "?" table). */
const sizeFrom = (text) => (text === null || text === "" ? NaN : Number(text));
/** A size in words: "19×19", or "a random size" for the "?" table. */
const sizeWords = (n) => (n === RANDOM_SIZE ? "a random size" : `${n}×${n}`);
let boardSize = (() => {
  const asked = sizeFrom(hashParams.get("size"));
  if (BOARD_SIZES.includes(asked)) return asked;
  try {
    const kept = sizeFrom(localStorage.getItem(SIZE_STORE));
    if (BOARD_SIZES.includes(kept)) return kept;
  } catch {
    // No storage (a private window, blocked site data): every visit starts at 13x13.
  }
  return 13;
})();
// How the next table counts, picked on the lobby board and remembered here; #scoring=chinese asks for one.
const SCORING_MODES = ["gocalypse", "japanese", "chinese"];
const SCORING_NAME = { gocalypse: "GoCalypse", japanese: "Japanese", chinese: "Chinese" };
const SCORING_STORE = "gocalypse.scoring";
let scoringMode = (() => {
  const asked = hashParams.get("scoring");
  if (SCORING_MODES.includes(asked)) return asked;
  try {
    const kept = localStorage.getItem(SCORING_STORE);
    if (SCORING_MODES.includes(kept)) return kept;
  } catch {
    // No storage (a private window, blocked site data): every visit starts at GoCalypse.
  }
  return "gocalypse";
})();
function scoringPick() {
  return scoringMode;
}
function setScoringPick(mode) {
  if (!SCORING_MODES.includes(mode)) return;
  scoringMode = mode;
  try {
    localStorage.setItem(SCORING_STORE, mode);
  } catch {
    // No storage: the pick lasts until the page is closed.
  }
}

function boardSizePick() {
  return boardSize;
}
function setBoardSize(n) {
  if (!BOARD_SIZES.includes(n)) return;
  boardSize = n;
  try {
    localStorage.setItem(SIZE_STORE, String(n));
  } catch {
    // No storage: the pick holds for this visit only.
  }
  renderLobbyBots();
}
const ROOM_NAME = hashParams.get("room") === "go_debug" ? "go_debug" : "go_custom";
// The game server: a link's #server= (?server= too, like debug.html, for hand-written links
// to a staging server) comes first, then an endpoint typed into the Server field on an
// earlier visit (remembered in this browser; a link's never is), else the field's own
// default. The footer names it whenever it isn't the usual server (renderServerNote).
const SERVER_STORE = "gocalypse.server";
const DEFAULT_SERVER = serverInput.defaultValue.trim();
const serverParam = hashParams.get("server") || new URLSearchParams(location.search).get("server");
if (serverParam) serverInput.value = serverParam;
else {
  try {
    const kept = localStorage.getItem(SERVER_STORE);
    if (kept) serverInput.value = kept;
  } catch {
    // No storage: the usual server.
  }
}
serverInput.addEventListener("change", () => {
  try {
    if (serverEndpoint() === DEFAULT_SERVER) localStorage.removeItem(SERVER_STORE);
    else localStorage.setItem(SERVER_STORE, serverEndpoint());
  } catch {
    // No storage: the typed server holds for this visit only.
  }
  renderServerNote();
  pollTables();
});
renderServerNote();
if (hashParams.has("name")) nameInput.value = hashParams.get("name");
if (hashParams.has("autojoin")) {
  joinButton.disabled = true; // connect() is already on its way
  setTimeout(connect, Number(hashParams.get("delay")) || 0);
}

joinButton.addEventListener("click", () => connect());
// Enter in the name field plays, through the very button the lobby board's Start stone clicks.
nameInput.addEventListener("keydown", (evt) => {
  if (evt.key !== "Enter" || joinButton.disabled) return;
  evt.preventDefault();
  joinButton.click();
});
boardEl.addEventListener("mousemove", (evt) => {
  const p = eventPoint(evt);
  const moved = !hoverPoint || !p || p.x !== hoverPoint.x || p.y !== hoverPoint.y;
  hoverPoint = p;
  if (moved && !selectedPowerup) setTargetingHint(); // a haiku line under the pointer says what it is
});
boardEl.addEventListener("mouseleave", () => (hoverPoint = null));
document.getElementById("recall-back").addEventListener("click", () => stepRecall(1));
document.getElementById("recall-fwd").addEventListener("click", () => stepRecall(-1));
document.getElementById("recall-live").addEventListener("click", () => setView(0));
logButton.addEventListener("click", openEventLog);
lastEventEl.addEventListener("click", openEventLog);
document.getElementById("log-close").addEventListener("click", () => eventLogEl.close());
window.addEventListener("keydown", (evt) => {
  if (evt.altKey || evt.ctrlKey || evt.metaKey || document.querySelector("dialog[open]")) return;
  const t = evt.target && evt.target.tagName;
  if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT") return;
  if (evt.key === "ArrowLeft") stepRecall(1);
  else if (evt.key === "ArrowRight") stepRecall(-1);
  else if (evt.key === "l" || evt.key === "L") openEventLog();
  else if (evt.key === "Escape" && selectedPowerup) setSelectedPowerup(null);
  else if (evt.key === "Escape" || evt.key === "End") setView(0);
  else return;
  evt.preventDefault();
});
boardEl.addEventListener("click", onBoardClick);
boardEl.addEventListener("contextmenu", onBoardRightClick);

// Touch (review U6): a tablet has no right click. Holding a point for LONG_PRESS_MS
// does what a right click does (the second stone, a seed's other colour, letting an
// armed item go); a tap stays the left click. One press is one action: the click a
// long press ends with is swallowed, and a browser's own long-press contextmenu
// stands in for the timer rather than adding to it.
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 12; // CSS px a finger may wander and still be holding
let pressTimer = 0;
let pressAt = null; // where a touch press began, while it lasts
let pressFired = false; // this press already acted as the right click
boardEl.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch") return;
  pressAt = { clientX: e.clientX, clientY: e.clientY };
  pressFired = false;
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    pressFired = true;
    onBoardRightClick({ clientX: pressAt.clientX, clientY: pressAt.clientY, preventDefault() {} });
  }, LONG_PRESS_MS);
});
boardEl.addEventListener("pointermove", (e) => {
  if (!pressAt || e.pointerType !== "touch") return;
  if (Math.hypot(e.clientX - pressAt.clientX, e.clientY - pressAt.clientY) > LONG_PRESS_SLOP) clearTimeout(pressTimer);
});
for (const type of ["pointerup", "pointercancel"]) {
  boardEl.addEventListener(type, (e) => {
    if (e.pointerType !== "touch") return;
    clearTimeout(pressTimer);
    pressAt = null;
  });
}
boardEl.addEventListener(
  "click",
  (e) => {
    if (!pressFired) return;
    pressFired = false;
    e.stopImmediatePropagation();
  },
  true
);
boardEl.addEventListener(
  "contextmenu",
  (e) => {
    if (pressFired) {
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (pressAt) {
      clearTimeout(pressTimer); // the browser's own long press: it is the right click
      pressFired = true;
    }
  },
  true
);
window.addEventListener("resize", sizeCanvas);
helpButton.addEventListener("click", () => lastState && openWelcome(lastState));
// The home screen's "How to play" (#home-help in the lobby's markup). Delegated, so it works
// whenever that element exists; before joining there is no room, and openWelcome says the general rules.
document.addEventListener("click", (evt) => {
  if (!evt.target.closest || !evt.target.closest("#home-help")) return;
  evt.preventDefault();
  openWelcome(lobbyEl.hidden ? lastState : null);
});
welcomeCloseButton.addEventListener("click", () => welcomeEl.close());
botsButton.addEventListener("click", () => {
  if (!lastState) return;
  openWelcome(lastState);
  welcomeBotsEl.scrollIntoView({ block: "nearest" });
});
tableButton.addEventListener("click", () => {
  if (!lastState) return;
  openWelcome(lastState);
  welcomeRoomEl.scrollIntoView({ block: "start" });
});
roomSizeEl.addEventListener("change", () => room && room.send("setTable", { size: Number(roomSizeEl.value) }));
roomScoringEl.addEventListener("change", () => room && room.send("setTable", { scoring: roomScoringEl.value }));
roomStartButton.addEventListener("click", () => room && room.send("start"));
welcomeBotsAddButton.addEventListener("click", seatPickedBots);
passButton.addEventListener("click", () => room && room.send("pass"));
const leaveDialogEl = document.getElementById("leave-dialog");
document.getElementById("leave-button").addEventListener("click", () => {
  // Always asked first, so a stray click never leaves the table: the page's own
  // dialog like the other three (review U7), Stay first. Escape closes it too.
  const status = lastState ? lastState.status : "";
  // A correspondence table keeps the seat: leaving is "back to the river", and giving the seat up is its own button.
  const slow = !!lastState && lastState.pace === "correspondence";
  const kept = "your seat is kept while you are away, and Your tables on the home screen brings you back.";
  const why = slow
    ? status === "finished"
      ? "The result stays at this table for three days, and the game stays in the Replays."
      : status === "playing"
      ? `This is a correspondence game: ${kept} Give up the seat, and a lantern keeper plays it out.`
      : `This is a correspondence table: ${kept} Give up the seat, and it opens for someone else.`
    : status === "playing"
      ? "A bot takes your seat straight away and plays it out."
      : status === "finished"
      ? "The game stays in the Replays."
      : "Your seat opens for someone else.";
  document.getElementById("leave-why").textContent = why;
  document.getElementById("leave-confirm").textContent = slow ? "Back to the river" : "Leave";
  document.getElementById("leave-giveup").hidden = !slow || status === "finished";
  if (!leaveDialogEl.open) leaveDialogEl.showModal();
});
document.getElementById("leave-stay").addEventListener("click", () => leaveDialogEl.close());
leaveDialogEl.addEventListener("click", (evt) => {
  if (evt.target === leaveDialogEl && isOutside(leaveDialogEl, evt)) leaveDialogEl.close();
});
document.getElementById("leave-confirm").addEventListener("click", () => {
  leaveDialogEl.close();
  leaving = true;
  forgetTabTable(); // the key stays: it may sit at other tables (Your tables)
  if (room) room.leave(true);
});
document.getElementById("leave-giveup").addEventListener("click", () => {
  leaveDialogEl.close();
  leaving = true;
  forgetTabTable();
  if (!room) return;
  room.send("giveUpSeat"); // before the socket closes: a keeper takes the seat, or it opens again
  room.leave(true);
});
resultButton.addEventListener("click", () => lastState && openResult(lastState));
resultCloseButton.addEventListener("click", () => resultEl.close());
resultEl.addEventListener("click", (evt) => {
  if (evt.target === resultEl && isOutside(resultEl, evt)) resultEl.close();
});
// The modal's backdrop swallows clicks, so a click outside the window closes
// it without also placing a stone on the board underneath.
welcomeEl.addEventListener("click", (evt) => {
  if (evt.target === welcomeEl && isOutside(welcomeEl, evt)) welcomeEl.close();
});
welcomeEl.addEventListener("contextmenu", (evt) => {
  if (evt.target !== welcomeEl || !isOutside(welcomeEl, evt)) return;
  evt.preventDefault();
  welcomeEl.close();
});
welcomeEl.addEventListener("close", markWelcomeSeen); // also fires for Esc
requestAnimationFrame(frame);

// A secret this browser keeps (localStorage: it outlives the tab) and shows the
// server on every join. The server ties it to the seat, so a dropped connection,
// a restarted server or a closed tab can hand the same seat back (see /rejoin in
// server/src/index.ts); one key may sit at several tables (Your tables). One
// secret per server host: a link naming another server (#server=) gets a key of
// its own and never sees the usual server's. Debug panels share one origin, hence
// the name in the key.
function playerKeyStore() {
  return `gocalypse.playerKey.${serverHost(serverEndpoint())}.${hashParams.get("name") || ""}`;
}
const memoryKeys = new Map(); // store name -> key, when storage is blocked

// crypto.randomUUID only exists in secure contexts (https or localhost); a plain
// http://<LAN-IP> page falls back to crypto.getRandomValues, which every browser has.
function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function playerKey() {
  const store = playerKeyStore();
  try {
    let key = localStorage.getItem(store);
    if (!key) localStorage.setItem(store, (key = newKey()));
    return key;
  } catch {
    if (!memoryKeys.has(store)) memoryKeys.set(store, newKey()); // storage blocked: rejoin works until refresh
    return memoryKeys.get(store);
  }
}

function serverEndpoint() {
  return serverInput.value.trim() || "ws://localhost:2567";
}

// The table this tab sits at (sessionStorage: a refresh keeps it, a new tab has none), so a
// reload sits back down at it, while a new tab of the same browser lists the browser's games
// under Your tables instead of taking one over.
const tabTableStore = () => `${playerKeyStore()}.atTable`;
function tabTable() {
  try {
    return sessionStorage.getItem(tabTableStore()) || null;
  } catch {
    return memoryKeys.get(tabTableStore()) || null;
  }
}
function rememberTabTable(roomId) {
  try {
    sessionStorage.setItem(tabTableStore(), roomId);
  } catch {
    memoryKeys.set(tabTableStore(), roomId);
  }
}
function forgetTabTable() {
  try {
    sessionStorage.removeItem(tabTableStore());
  } catch {
    memoryKeys.delete(tabTableStore());
  }
}

// An invitation link (#table=<roomId>, tasks/2026-11-28_lobby_modes): a private table's id. While
// the server lists it, its islet is on the river and Play joins it; once it has started or
// closed, the home screen says so and Play opens a table as usual.
let inviteId = /^[\w-]{1,64}$/.test(hashParams.get("table") || "") ? hashParams.get("table") : null;
let inviteFound = false; // the server listed it at the last answer
let inviteNote = ""; // what the status line says about it, while nothing else is said there
/** Whether Play joins the invitation. */
function inviteOpen() {
  return !!inviteId && inviteFound;
}
/** Takes #table= off the address once it is used or gone, so a reload doesn't ask again. */
function dropInvite() {
  inviteId = null;
  inviteFound = false;
  hashParams.delete("table");
  try {
    // window.history: a top-level `history` of this script is the recall list of boards, not the browser's.
    window.history.replaceState(null, "", `${location.pathname}${location.search}${hashParams.toString() ? `#${hashParams}` : ""}`);
  } catch (err) {
    console.warn("GoCalypse: could not take the invitation off the address", err); // a reload then asks about it once more
  }
}
/** The link to pass on for this private table: this page, the server when it isn't the usual one, and the table. */
function inviteLink(roomId) {
  const hash = new URLSearchParams();
  if (serverEndpoint() !== DEFAULT_SERVER) hash.set("server", serverEndpoint());
  hash.set("table", roomId);
  return `${location.origin}${location.pathname}#${hash}`;
}

// The key on the lobby board (tasks/2026-11-28_lobby_modes): the next table opened is private.
let privatePick = false;
function setPrivatePick(on) {
  privatePick = !!on;
  renderLobbyBots();
}
function privatePicked() {
  return privatePick;
}
// The hare and the turtle on the lobby board: the next table's pace. A correspondence table is a
// room name of its own on the server (GoRoom CORRESPONDENCE_ROOM), so Play asks for that room.
const CORRESPONDENCE_ROOM = "go_corr";
let pacePick = "live";
function setPacePick(pace) {
  pacePick = pace === "correspondence" ? "correspondence" : "live";
  renderLobbyBots();
}
function pacePicked() {
  return pacePick;
}

/** The host of an endpoint, as the key's name and the footer use it: "gocalypse.fly.dev", "127.0.0.1:2567". */
function serverHost(endpoint) {
  try {
    return new URL(endpoint).host || endpoint;
  } catch {
    return endpoint.replace(/[^\w.:-]/g, "_"); // no scheme, or not a URL at all: the text itself
  }
}

/** The host a message names: null for the usual server, the footer's host for one typed into the Server field. */
function typedServerHost() {
  return serverEndpoint() === DEFAULT_SERVER ? null : serverHost(serverEndpoint());
}

/** The footer's Server entry names the host whenever the endpoint isn't the usual server. */
function renderServerNote() {
  const off = serverEndpoint() !== DEFAULT_SERVER;
  document.querySelector("#server-menu summary").textContent = off ? `Server: ${serverHost(serverEndpoint())}` : "Server";
  document.getElementById("server-menu").classList.toggle("off-default", off);
}

// Who is waiting (review U5): GET /tables every few seconds while the home screen
// shows, so "Play online" says whether anyone is there before it is clicked. The
// line under Play names every table with people at it; a table at another board
// size is a button that picks that size, so one click lines you up with them.
const presenceEl = document.getElementById("lobby-presence");
const TABLES_EVERY = 4000;
let tablesWaiting = null; // the server's list, or null while unknown (not asked yet, or unreachable)
let slowWaiting = []; // the same for correspondence tables (the answer's `slow`); none from an older server
let tablesTimer = 0;

async function pollTables() {
  clearTimeout(tablesTimer);
  if (lobbyEl.hidden || document.hidden) return; // nothing to tell; showGame and visibilitychange ask again
  let lobbies = null, started = null; // each open lobby and the just started, for the lobby islands (lobbyIslets.js)
  try {
    const invite = inviteId ? `?invite=${encodeURIComponent(inviteId)}` : "";
    const res = await fetch(`${serverEndpoint().replace(/^ws/, "http")}/tables${invite}`);
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const body = await res.json();
    setMailOn(body.mail === true); // an older server says nothing: no e-mail
    tablesWaiting = body.tables || [];
    slowWaiting = (body.slow && Array.isArray(body.slow.tables) && body.slow.tables) || [];
    ({ rooms: lobbies, started } = body); // an older server sends neither: no islets
    // Correspondence tables come apart, under `slow`: they join the islets, marked as such.
    if (Array.isArray(lobbies) && body.slow && Array.isArray(body.slow.rooms)) lobbies = lobbies.concat(body.slow.rooms.map((r) => ({ ...r, slow: true })));
    if (inviteId) noteInvite(Array.isArray(lobbies) && lobbies.some((r) => r && r.roomId === inviteId));
  } catch {
    tablesWaiting = null; // an old server, or none: the line stays away rather than guessing
    slowWaiting = [];
  }
  renderPresence();
  if (window.GoLobbyIslets) window.GoLobbyIslets.sync(lobbies, started);
  if (tablesPolls++ % MY_TABLES_EVERY === 0) pollMyTables();
  tablesTimer = setTimeout(pollTables, TABLES_EVERY);
}
let tablesPolls = 0;

/** What the server said about the invitation: listed (Play joins it), or gone (say so, and let it go). */
function noteInvite(listed) {
  inviteFound = listed;
  if (listed) inviteNote = "You are invited to a private table: its island is on the river, and Play sits you down at it.";
  else {
    inviteNote = "That invitation's table has started or closed. Play opens a table as usual.";
    dropInvite();
  }
  if (!joinButton.disabled && (!lobbyStatus.textContent || /invit/i.test(lobbyStatus.textContent))) setLobbyStatus(inviteNote, false);
  renderLobbyBots();
}

// Your tables (tasks/2026-11-28_lobby_modes): every game under way this browser's key sits at,
// from POST /my-tables, every third poll of /tables (it shares /rejoin's budget on the server).
const yourTablesEl = document.getElementById("your-tables");
const MY_TABLES_EVERY = 3;
async function pollMyTables() {
  let tables = null;
  try {
    const res = await fetch(`${serverEndpoint().replace(/^ws/, "http")}/my-tables`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playerKey: playerKey() }),
    });
    if (res.ok) tables = (await res.json()).tables;
  } catch {
    // No answer: the line keeps what it had.
    return;
  }
  renderYourTables(Array.isArray(tables) ? tables : []);
}
const PAGE_TITLE = document.title;
function renderYourTables(tables) {
  lastYourTables = tables;
  // The tab's title counts the games that wait for this player's move while the home screen shows.
  const mine = lobbyEl.hidden ? 0 : tables.filter((t) => t.yourTurn).length;
  document.title = (mine ? `(${mine}) ` : "") + PAGE_TITLE;
  if (!yourTablesEl) return;
  yourTablesEl.replaceChildren();
  yourTablesEl.hidden = !tables.length;
  if (!tables.length) return;
  yourTablesEl.append("Your tables: ");
  tables.forEach((t, i) => {
    if (i) yourTablesEl.append(" · ");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-button";
    const size = Number.isInteger(t.size) ? `${t.size}×${t.size}` : "a table";
    const what = t.finished ? "finished, see the result" : t.waiting ? `waiting for players (${t.seated} of 4)` : t.yourTurn ? "your move" : t.turnOpen ? "waiting for a new player" : `${t.turn}${t.turnOutside ? " (outside bot)" : ""} to move`;
    b.textContent = `${size}${t.private ? " · private" : ""}${t.pace === "correspondence" ? " · correspondence" : ""} · ${what}`;
    b.title = t.finished ? "See how this game ended" : t.waiting ? "Sit back down at this table" : "Sit back down at this game";
    b.addEventListener("click", () => backToTable(t.roomId));
    yourTablesEl.append(b);
    // Turn notices by e-mail, beside a correspondence table that is not over, once the server sends mail.
    if (mailOn && t.pace === "correspondence" && !t.finished && Number.isInteger(t.size)) {
      const m = document.createElement("button");
      m.type = "button";
      m.className = "link-button";
      m.dataset.mail = t.roomId;
      m.textContent = "e-mail";
      m.title = "E-mail me when it's my turn at this table";
      m.setAttribute("aria-label", `E-mail me when it's my turn at the ${size} correspondence table`);
      m.addEventListener("click", () => openMailDialog(t.roomId));
      yourTablesEl.append(" ", m);
    }
  });
}
/** A Your tables button: that game's seat, through /rejoin with its room id. */
async function backToTable(roomId) {
  if (joinButton.disabled) return;
  joinButton.disabled = true;
  setLobbyStatus("Sitting back down...", false);
  try {
    if (await rejoin(roomId)) return;
    setLobbyStatus("That game is over, or your seat went to a lantern keeper.", true);
  } catch (err) {
    console.error(err);
    setLobbyStatus(GoErrorCopy.joinFailed(err, typedServerHost(), { lobby: true }), true);
  }
  joinButton.disabled = false;
  pollMyTables();
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) pollTables();
});

// ---- turn notices by e-mail (tasks/2026-12-06_correspondence_email) ------------------------
// The server says in GET /tables whether it sends mail at all (GOCALYPSE_MAIL). While it doesn't, the page is as
// it always was: no plank, no button in Your tables, "no e-mail yet" in the words.

/** Whether to offer e-mail (lobbyBoard.js words the turtle by it). */
function mailOffered() {
  return mailOn;
}

const slowHintText = () =>
  mailOn ? "Correspondence table: your seat is kept. Press MAIL to get an e-mail when it is your turn." : "Correspondence table: your seat is kept. No e-mail yet.";

/** The server's word on e-mail: what it changes on the page when it changes. */
function setMailOn(on) {
  mailKnown = true;
  if (on === mailOn) return;
  mailOn = on;
  welcomeSlowEl.textContent = slowHintText();
  renderYourTables(lastYourTables);
  renderMailPlank(lastState);
  if (window.GoLobbyIsland) window.GoLobbyIsland.refreshCaption();
}

/** The MAIL plank: at a correspondence table that isn't over, once the server sends mail. */
function renderMailPlank(state) {
  const slow = !!state && state.pace === "correspondence" && state.status !== "finished";
  if (slow && !mailKnown) learnMail();
  mailButton.hidden = !(mailOn && slow && myPlayer);
  if (mailButton.hidden && mailDialogEl.open && room && mailRoomId === room.roomId) mailDialogEl.close();
}

/** A page opened straight at a table never saw the home screen's poll: asks /tables once (again after 15 s if it failed). */
async function learnMail() {
  if (Date.now() - mailAskedAt < 15000) return;
  mailAskedAt = Date.now();
  try {
    const res = await fetch(`${serverEndpoint().replace(/^ws/, "http")}/tables`);
    if (res.ok) setMailOn((await res.json()).mail === true);
  } catch {
    mailAskedAt = Date.now(); // no answer: the plank stays away and the page asks again later
  }
}

const mailInput = document.getElementById("mail-input");
const mailStatusEl = document.getElementById("mail-status");
const mailSendButton = document.getElementById("mail-send");
const mailStopButton = document.getElementById("mail-stop");
const MAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/; // the server's check is stricter; this one only spares a refusal for a typo
const MAIL_POLL_MS = 3000; // while the confirmation mail's link is awaited
const MAIL_ASK = "Type the address to send the mails to, then press Send.";
let mailTimer = 0;

function setMailText(text) {
  mailStatusEl.textContent = text;
}

/** A POST to a notice route with this browser's key; throws {status, message} (the server's words) for a refusal. */
async function mailPost(route, body) {
  const res = await fetch(`${serverEndpoint().replace(/^ws/, "http")}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playerKey: playerKey(), ...body }),
  });
  let answer = null;
  try {
    answer = await res.json();
  } catch {
    answer = null; // not the server's JSON: mailFailed says it in the page's own words
  }
  if (!res.ok) throw Object.assign(new Error("the notice request was refused"), { status: res.status, message: answer && typeof answer.error === "string" ? answer.error : "" });
  return answer || {};
}

/** What the dialog says for the seat's status; waiting polls until the mail's link has been opened. */
function showMailStatus(answer, said) {
  clearTimeout(mailTimer);
  const status = answer.status;
  mailStopButton.hidden = status !== "waiting" && status !== "confirmed";
  if (status === "waiting") {
    setMailText(`We sent a mail to ${answer.address}. Open the link in it to confirm; nothing more is sent until you do.`);
    mailTimer = setTimeout(refreshMailStatus, MAIL_POLL_MS);
  } else if (status === "confirmed") {
    setMailText(`Confirmed: ${answer.address} gets one short mail when it is your turn here and you are not at the table.`);
  } else {
    setMailText(said || MAIL_ASK);
  }
}

async function refreshMailStatus() {
  const roomId = mailRoomId;
  try {
    const answer = await mailPost("/notify/status", { roomId });
    if (mailDialogEl.open && roomId === mailRoomId) showMailStatus(answer);
  } catch (err) {
    if (mailDialogEl.open && roomId === mailRoomId) setMailText(GoErrorCopy.mailFailed(err, typedServerHost()));
  }
}

/** Opens the dialog for a table: the MAIL plank's (the table on screen) or a Your tables button's. */
function openMailDialog(roomId) {
  mailRoomId = roomId;
  clearTimeout(mailTimer);
  mailInput.value = "";
  mailStopButton.hidden = true;
  setMailText(MAIL_ASK);
  if (!mailDialogEl.open) mailDialogEl.showModal();
  mailInput.focus();
  refreshMailStatus();
}

async function sendMail() {
  const address = mailInput.value.trim();
  if (!MAIL_SHAPE.test(address) || address.length > 254) {
    setMailText("That doesn't look like an e-mail address. Check it and try again.");
    return;
  }
  const roomId = mailRoomId;
  mailSendButton.disabled = true;
  setMailText("Sending...");
  try {
    const answer = await mailPost("/notify", { roomId, address });
    if (mailDialogEl.open && roomId === mailRoomId) showMailStatus(answer);
  } catch (err) {
    if (mailDialogEl.open && roomId === mailRoomId) setMailText(GoErrorCopy.mailFailed(err, typedServerHost()));
  }
  mailSendButton.disabled = false;
}

async function stopMail() {
  const roomId = mailRoomId;
  mailStopButton.disabled = true;
  try {
    await mailPost("/notify/stop", { roomId });
    if (mailDialogEl.open && roomId === mailRoomId) showMailStatus({ status: "off" }, "Stopped. No more mail will be sent for this table, and your address is deleted from the server.");
  } catch (err) {
    if (mailDialogEl.open && roomId === mailRoomId) setMailText(GoErrorCopy.mailFailed(err, typedServerHost(), "Stop the mails"));
  }
  mailStopButton.disabled = false;
}

mailButton.addEventListener("click", () => room && openMailDialog(room.roomId));
mailSendButton.addEventListener("click", sendMail);
mailStopButton.addEventListener("click", stopMail);
mailInput.addEventListener("keydown", (evt) => {
  if (evt.key !== "Enter") return;
  evt.preventDefault();
  sendMail();
});
document.getElementById("mail-close").addEventListener("click", () => mailDialogEl.close());
mailDialogEl.addEventListener("close", () => clearTimeout(mailTimer));
mailDialogEl.addEventListener("click", (evt) => {
  if (evt.target === mailDialogEl && isOutside(mailDialogEl, evt)) mailDialogEl.close();
});

/** A count of the pool picked now: its board size and scoring, as quick join matches them (an older server counts per size only). */
const atPick = (t) => t.size === boardSize && (!t.scoring || t.scoring === scoringMode);

/** The people a quick join would sit down with: at the board size, scoring and pace picked now, for the Play label. */
function waitingAtPick() {
  return (pacePick === "correspondence" ? slowWaiting : tablesWaiting)?.find(atPick)?.waiting || 0;
}

function renderPresence() {
  presenceEl.replaceChildren();
  const waiting = tablesWaiting === null ? [] : [...tablesWaiting.map((t) => ({ ...t, pace: "live" })), ...slowWaiting.map((t) => ({ ...t, pace: "correspondence" }))];
  presenceEl.hidden = !waiting.length; // nobody waiting: no line (its words stay for the tests and for a reader that asks)
  if (tablesWaiting === null) return renderLobbyBots();
  if (!waiting.length) {
    presenceEl.textContent = "Nobody is waiting right now. Bring bots, or open a table and wait.";
  } else {
    presenceEl.append("Waiting now: ");
    waiting.forEach((t, i) => {
      if (i) presenceEl.append(" · ");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "link-button";
      const how = t.pace === "correspondence" ? " by correspondence" : "";
      const known = SCORING_MODES.includes(t.scoring); // an older server doesn't say
      const mode = known ? `, ${SCORING_NAME[t.scoring]} scoring` : "";
      b.textContent = `${t.waiting} waiting at ${sizeWords(t.size)}${how}${mode}`;
      b.title = atPick(t) && t.pace === pacePick ? `${how ? "Play by correspondence" : "Play online"} joins them` : `Pick ${sizeWords(t.size)}${how}${mode} for the next table`;
      b.addEventListener("click", () => {
        setPacePick(t.pace);
        if (known) {
          setScoringPick(t.scoring);
          window.GoLobbyIsland?.scoringByHand?.(); // picked with the table, so a later board size never changes it
        }
        setBoardSize(t.size);
      });
      presenceEl.append(b);
    });
  }
  renderLobbyBots();
}

/**
 * Asks the server for this tab's seat in a game under way and sits back down.
 * False when there is no such game; throws when the server can't be reached.
 */
async function rejoin(roomId) {
  const endpoint = serverEndpoint();
  const res = await fetch(`${endpoint.replace(/^ws/, "http")}/rejoin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(roomId ? { playerKey: playerKey(), roomId } : { playerKey: playerKey() }),
  });
  if (res.status === 404) return false;
  if (!res.ok) throw Object.assign(new Error(`your seat could not be handed back (${res.status}); try again in a moment`), { status: res.status });
  attachRoom(await new Colyseus.Client(endpoint).consumeSeatReservation(await res.json()));
  cameBack = true; // a seat sat down at again: a correspondence game opens on what was missed (catchUp)
  return true;
}

/** After an unexpected disconnect: keeps knocking (a restarting server takes a few seconds to wake). */
async function rejoinAfterDrop(inGame, roomId) {
  for (let attempt = 0; attempt < 10; attempt++) {
    setLobbyStatus(`Disconnected. Reconnecting... (${attempt + 1}/10)`, true);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      if (await rejoin(roomId)) return;
      if (!inGame) {
        // The server is back but a lobby doesn't survive a restart: start a new one.
        setLobbyStatus(GoErrorCopy.serverRestarted(), true);
        joinButton.disabled = false;
        return;
      }
    } catch (err) {
      console.error(err);
    }
  }
  setLobbyStatus(GoErrorCopy.reconnectGaveUp(), true);
  joinButton.disabled = false;
}

let leaving = false;
let lastPasses = null; // null until this room's first state, so a rejoin doesn't flash an old pass
let passSeen = false; // a pass has happened in this game: the notice under the hand tells of it once (U2)
let passFlashAt;

/**
 * Forgets everything the last room left behind. Without this a new game would
 * diff its first board against the old one (a capture for every old stone),
 * replay a storm, step back into the old game's boards and never open Results.
 */
function resetRoomState() {
  caughtUp = false;
  cameBack = false;
  sinceLog = null;
  lastState = null;
  myPlayer = null;
  isMyTurn = false;
  selectedPowerup = null;
  firstTarget = null;
  boardEl.classList.remove("targeting", "my-turn");
  board = null; // the first state is taken as it stands, not diffed
  overlays = [];
  effects = [];
  lastMove = null;
  lastActionSeq = null;
  history = [];
  eventLog = [];
  eventLogTurn = -1;
  viewId = null;
  storm = null;
  lastStormSeq = null;
  turnCount = 0;
  roundLength = 0;
  stormUntil = 0;
  riverCreatures = { crab: null, spirit: null };
  lastCreatureSeq = { crab: null, spirit: null };
  resultOpened = false;
  closeWelcomeOnStart = false;
  lastPasses = null;
  passSeen = false;
  passFlashAt = undefined;
  handBought = null; // a new room: its first state is the hand as it stands, nothing flies in
  outLanterns = [];
  stoneLanternOut = false;
  festival = null;
  if (resultEl.open) resultEl.close();
  renderRecall();
}

function attachRoom(joined) {
  // A second room (Join pressed while the page-load rejoin was still out): keep
  // the newest, and let the old one go without it touching the screen.
  const previous = room;
  resetRoomState();
  room = joined;
  rememberTabTable(joined.roomId);
  if (previous && previous !== joined) previous.leave(true);
  // Every handler checks it still belongs to the room on screen.
  const current = () => room === joined;
  room.onStateChange((state) => current() && onState(state));
  room.onMessage("notice", (text) => current() && onServerNotice(text));
  room.onMessage("reveal", (text) => current() && showNotice(text, 15000));
  room.onMessage("lanternFestival", (m) => current() && onLanternFestival(m));
  loadLanternHunt();
  room.onLeave((code) => {
    if (!current()) return;
    room = null;
    if (leaving) {
      leaving = false;
      showGame(false);
      joinButton.disabled = false;
      setLobbyStatus("You left the game.", false);
      return;
    }
    const inGame = lastState && lastState.status === "playing";
    if (code === 4100) {
      // The same seat was taken up in another tab or window of this browser: it plays from there now.
      forgetTabTable();
      showGame(false);
      joinButton.disabled = false;
      setLobbyStatus("This table is open in another tab or window now. Your tables lists it, to sit back down here.", false);
      return;
    }
    const left = joined.roomId;
    showGame(false);
    joinButton.disabled = true;
    // 1012 = the server is restarting (Fly stops an idle machine); anything else in a lobby stays manual.
    if (inGame || code === 1012) {
      rejoinAfterDrop(inGame, left);
    } else {
      console.warn(`GoCalypse: the room closed (close code ${code})`);
      setLobbyStatus(GoErrorCopy.lostInLobby(), true);
      joinButton.disabled = false;
    }
  });
  // colyseus.js logs the code and message itself; the page says what to do. At the
  // table the lobby line is out of sight, so the notice under the hand carries it.
  room.onError(() => {
    if (!current()) return;
    const text = GoErrorCopy.tableTrouble();
    if (gameEl.hidden) setLobbyStatus(text, true);
    else showNotice(text, 15000);
  });

  showGame(true);
  sizeCanvas(); // a resize while a previous game was hidden was skipped; catch up now that #game is visible
}

/**
 * The table or the home screen. Each is a stage at k device pixels per art
 * pixel (a half step at the table, a whole one at home): at the table
 * sizeCanvas sets --px, back home logo.js does (GoLogo.fit).
 */
function showGame(on) {
  gameEl.hidden = !on;
  lobbyEl.hidden = on;
  document.documentElement.classList.toggle("in-game", on);
  if (on) document.title = PAGE_TITLE; // at a table the count of waiting games is gone
  if (on) return;
  welcomeSlowEl.hidden = true; // How to play on the home screen is about no table in particular
  hidePointNotice();
  for (const v of ["--stage-w", "--stage-h", "--scene-w"]) document.documentElement.style.removeProperty(v);
  if (window.GoLogo) window.GoLogo.fit();
  if (window.GoLobbyIslets) window.GoLobbyIslets.reset(); // the lobbies as they are now, not as they were before the game
  pollTables();
}

/** A click on a lobby island (lobbyIslets.js): sit down at that very lobby, unless a join is already on its way. */
function joinLobby(roomId) {
  if (joinButton.disabled) return;
  connect(roomId);
}

/** Play, or with `lobbyId` one lobby island's table: joined by id, and without the picked bots (they are for a table of your own). */
async function connect(lobbyId) {
  const endpoint = serverEndpoint();
  const name = nameInput.value.trim();
  if (!lobbyId && inviteOpen()) lobbyId = inviteId; // Play with an invitation joins it
  const bots = lobbyId ? [] : pickedIds();
  const opensPrivate = !lobbyId && privatePick;

  joinButton.disabled = true;
  setLobbyStatus("Connecting...", false);

  try {
    // A refreshed tab goes back to its game rather than starting a new one (only this tab's
    // table: the browser's other games are on Your tables, never taken over by a Play).
    try {
      if (tabTable() && (await rejoin(tabTable()))) return;
    } catch (err) {
      // The server has our game but refused the seat: joining a new lobby would
      // strand the old seat, which a bot then takes. Anything else: join normally.
      if (err.status) throw err;
      console.error(err);
    }

    const client = new Colyseus.Client(endpoint);
    const options = name ? { name, playerKey: playerKey(), size: boardSize, scoring: scoringMode } : { playerKey: playerKey(), size: boardSize, scoring: scoringMode };
    if (ROOM_NAME === "go_debug" && hashParams.has("nostorm")) options.storms = false; // GoDebugRoom: no storms (tests)
    if (opensPrivate) options.private = true; // the key on the lobby board: a table of your own, off the river
    // Bringing bots means a table of your own; without them you are matched with
    // whoever is already waiting, or sit down at the lobby island you picked.
    // The turtle on the lobby board asks for a correspondence table (the debug room has none).
    const roomName = ROOM_NAME === "go_custom" && pacePick === "correspondence" ? CORRESPONDENCE_ROOM : ROOM_NAME;
    // A live table this page opens has a host: the first person seated starts it (inbox P6a). Only the table's creation
    // reads this; a correspondence table and the debug room start as they fill, and the server never hosts them.
    if (roomName === "go_custom") options.host = true;
    attachRoom(lobbyId ? await client.joinById(lobbyId, options)
      : bots.length || opensPrivate ? await client.create(roomName, options) : await client.joinOrCreate(roomName, options));
    if (lobbyId && lobbyId === inviteId) {
      dropInvite();
      inviteNote = "";
    }

    if (bots.length) room.send("addBots", { ids: bots });
    // The picks were for a table of your own: none of them is left to seat at someone else's lobby.
    if (bots.length || lobbyId) {
      botPicks.clear();
      renderLobbyBots();
    }
  } catch (err) {
    console.error(err);
    setLobbyStatus(GoErrorCopy.joinFailed(err, typedServerHost(), { lobby: !!lobbyId }), true);
    joinButton.disabled = false;
    if (lobbyId === inviteId) inviteFound = false; // asked again at the next poll
    if (lobbyId) pollTables(); // that islet is out of date: show the river as it is now
  }
}

// Opening the page (or refreshing it) in the middle of a game puts you back at
// the table. Panels that autojoin get the same from connect(). Join waits until
// the answer is in, or a click could open a second room beside the rejoined one.
// Only this tab's own table: a new tab of the same browser lists the others under Your tables.
// And the table a link names (#table=<roomId>) when this browser's key holds a seat there: that is the
// link in a turn mail (tasks/2026-12-06_correspondence_email). Anyone else's answer is the usual 404.
async function rejoinAtLoad() {
  for (const id of new Set([inviteId, tabTable()])) {
    if (!id || !(await rejoin(id))) continue;
    if (id === inviteId) dropInvite(); // the link is used up
    return true;
  }
  return false;
}
if (!hashParams.has("autojoin")) {
  joinButton.disabled = true;
  setLobbyStatus("Looking for your game...", false);
  rejoinAtLoad()
    .catch(() => false)
    .then((found) => {
      if (!found) {
        forgetTabTable();
        joinButton.disabled = false;
        setLobbyStatus(inviteNote, false);
      }
    });
}

function setLobbyStatus(text, isError) {
  lobbyStatus.textContent = text;
  lobbyStatus.classList.toggle("error", !!isError);
}

/**
 * A pass is easy to miss in the log line: show the pixel PASS sign when the pass
 * count goes up. The first pass of a game also gets a line under the hand that
 * says what passes do and where scoring is explained, since the welcome keeps
 * scoring folded until then (review U2).
 */
function showPass(state) {
  if (lastPasses !== null && state.status === "playing" && state.passes > lastPasses && /passed/.test(state.lastEvent || "")) {
    passFlashAt = clock();
    if (!passSeen) {
      passSeen = true;
      const who = (state.lastEvent.match(/^(.*?) passed/) || [])[1];
      const name = who === (myPlayer && myPlayer.name) ? "You" : who || "Someone";
      showNotice(`${name} passed. Four passes in a row end the game; scoring is under How to play.`, 9000);
    }
  }
  lastPasses = state.passes;
}

/**
 * A line under the hand for a while; the notice is a live region, so it is read
 * out. With a board point the same words also show over that point (review U3),
 * where the eye already is after a click.
 */
function showNotice(text, ms = 4000, point = null) {
  noticeEl.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (noticeEl.textContent = ""), ms);
  if (point) showPointNotice(text, point, ms);
  else hidePointNotice();
}

let lastAim = null; // the board point of the last click that sent something, and when
const AIM_ANSWER_S = 2; // a refusal the server sends back comes well within this

/** The server's notice: a refusal, shown over the point just clicked when it answers that click. */
function onServerNotice(text) {
  const aim = lastAim && clock() - lastAim.at < AIM_ANSWER_S ? lastAim : null;
  lastAim = null;
  showNotice(text, 4000, aim);
}

let pointNoticeTimer = 0;

/** A small bubble just above a board point, for the eye only: the notice under the hand reads it out. */
function showPointNotice(text, point, ms) {
  hidePointNotice();
  if (!scene || gameEl.hidden) return;
  const r = boardEl.getBoundingClientRect(), p = scene.pointToNative(point.x, point.y);
  const el = document.createElement("div");
  el.id = "point-notice";
  el.className = "point-notice";
  el.setAttribute("aria-hidden", "true");
  el.textContent = text;
  el.style.left = `${r.left + ((p.x + 0.5) * r.width) / scene.width}px`;
  el.style.top = `${r.top + ((p.y + 0.5) * r.height) / scene.height}px`;
  document.body.append(el);
  pointNoticeTimer = setTimeout(hidePointNotice, ms);
}

function hidePointNotice() {
  clearTimeout(pointNoticeTimer);
  const el = document.getElementById("point-notice");
  if (el) el.remove();
}

// ---- scene & canvas -----------------------------------------------------------

function ensureScene(size) {
  if (scene && scene.layout.size === size) return;
  scene = P.createScene({ size });
  boardEl.width = scene.width;
  boardEl.height = scene.height;
  // Over the scene's own pixel buffer: render writes it, putImageData reads it, nothing is copied between.
  imageData = new ImageData(scene.rgba, scene.width, scene.height);
  boardWeatherEl.width = scene.width; // clears it too
  boardWeatherEl.height = scene.height;
  weatherImage = new ImageData(scene.weather.rgba, scene.width, scene.height);
  weatherDrawn = false;
  lastFrameKey = null;
  skyEl.width = scene.width;
  skyEl.height = G.SKY_H;
  skyImage = new ImageData(scene.width, G.SKY_H);
  lastSkyKey = null;
  sizeCanvas();
}

/**
 * Lays the game screen out as one stage (ideas.md §11.9): the whole of it in art
 * pixels -- one art pixel is one scene pixel -- each drawn as k device pixels, k
 * the largest whole or half number that fits the window (P.pickScale; at a half,
 * the art pixels are alternately one device pixel wider). The same physical
 * window gives the same picture whatever Windows' scaling.
 * Everything in style.css is sized in --px, one art pixel in CSS px; the hand
 * stays under the board on every board size.
 */
function sizeCanvas() {
  if (!scene || gameEl.hidden) return; // #game has size 0 while hidden; wait for attachRoom to show it
  const dpr = window.devicePixelRatio || 1;
  const size = scene.layout.size;
  const { k } = P.pickScale(window.innerWidth, window.innerHeight, dpr, size);
  const stage = P.stageSize(size);
  const root = document.documentElement.style;
  root.setProperty("--px", `${k / dpr}px`);
  root.setProperty("--hdr-px", `${(k * P.STAGE.headerScale) / dpr}px`);
  root.setProperty("--hand-px", `${(k * P.STAGE.handScale) / dpr}px`);
  root.setProperty("--min-font", `${11 / dpr}px`); // never under 11 device px (D-Q5)
  root.setProperty("--stage-w", String(stage.w));
  root.setProperty("--stage-h", String(stage.h));
  root.setProperty("--scene-w", String(scene.width));
  root.setProperty("--sky-words-x", String(G.skyPlan(scene.width).wordsX)); // right of the moon
  root.setProperty("--landing-w", String(scene.layout.landingW)); // the hand and the lines start past the islands
  root.setProperty("--market-w", String(scene.layout.marketX1 - scene.layout.marketX0)); // and end short of the market's water
  boardEl.style.width = `${(scene.width * k) / dpr}px`;
  boardEl.style.height = `${(scene.height * k) / dpr}px`;
  boardWeatherEl.style.width = boardEl.style.width;
  boardWeatherEl.style.height = boardEl.style.height;
  hideCardZoom(); // drawn at the old card size
  fitHand();
  fitPlayerNames();
}

/** One art pixel in CSS px, as sizeCanvas set it (style.css --px). */
function artPx() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--px")) || 2;
}

function reducedMotion() {
  return reducedMotionQuery.matches;
}

/**
 * A stone under someone else's mist is not to be seen (nor how it landed) until
 * the mist lifts or the game ends. A fog hides every stone under it from every
 * player, the one who rolled it and the stones' own owners included.
 */
function isVeiled(x, y, code, list = overlays) {
  if (!lastState || lastState.status === "finished") return false;
  const mine = myPlayer ? myPlayer.color : 0;
  return list.some((o) => o.x === x && o.y === y && (o.kind === "fog" || (o.kind === "mist" && o.owner !== mine)));
}

function veiled(cells, list) {
  if (!lastState || lastState.status === "finished") return cells;
  const out = cells.slice();
  for (const o of list) {
    if (o.kind !== "mist" && o.kind !== "fog") continue;
    const i = o.y * lastState.size + o.x;
    if (out[i] && isVeiled(o.x, o.y, out[i], list)) out[i] = 0;
  }
  return out;
}

function frame() {
  requestAnimationFrame(frame);
  if (!scene || !board || gameEl.hidden) return; // nothing on screen to draw
  const now = clock();
  if (now - lastFrameAt < FRAME_INTERVAL) return;
  lastFrameAt = now;

  const reduced = reducedMotion();
  drawSky(now, reduced);
  effects = P.pruneEffects(effects, now, reduced);
  if (storm && now - storm.start >= P.STORM_SECONDS) storm = null;
  if (festival && now - festival.start >= P.FESTIVAL_SECONDS) festival = null;
  shadePlayers(festival ? P.festivalDark(festival, now, reduced) : 0);
  const snap = viewedSnap();
  // The recall strip must not give away what a fog hides: a fog on the board now covers the older boards too.
  const displayBoard = veiled(
    snap ? snap.board : board,
    snap ? snap.overlays.concat(overlays.filter((o) => o.kind === "fog")) : overlays
  );
  const view = {
    time: now,
    board: displayBoard,
    hover: snap ? null : hoverPoint,
    hoverKind: hoverKind(),
    cardGhost: cardGhost(),
    myColor: myPlayer ? myPlayer.color : 0,
    lastMove: snap ? snap.lastMove : lastMove,
    effects: snap ? [] : effects.filter((e) => !isVeiled(e.x, e.y, e.code)),
    overlays: snap ? snap.overlays : overlays,
    storm: snap ? null : storm,
    // live scenery, like the weather: drawn as it is now even while looking back
    river: [riverCreatures.crab, riverCreatures.spirit].filter(Boolean),
    // the round on the river boat's sign (the round looked back at, while recalling an older board)
    ...landingView(lastState, snap ? snap.turnCount : turnCount),
    market: marketView(lastState), // live scenery too: tonight's boats, even while looking back
    garland: garlandView(lastState), // and the turns to the next roll
    passFlash: passFlashAt,
    outLanterns,
    stoneLanternOut,
    festival,
    deadStones: lastState && lastState.deadStones ? Array.from(lastState.deadStones) : [],
    fireflies: myPlayer && !P.isPureGo(lastState.size) ? myPlayer.fireflies : undefined,
    turnCount: snap ? snap.turnCount : turnCount,
    roundLength,
    // The grey is judged by the live storm, not the one the snapshot saw: a
    // storm on now greys the older boards too (as a fog on now covers them).
    stormTurnCount: turnCount,
    stormUntil,
    reducedMotion: reduced,
    highlightMine: snap ? null : ownStoneHighlight(displayBoard),
    highlightBlink: !snap && !!firstTarget, // a Ferry's or Skiff's picked stone
    landings: snap ? null : landingHints(displayBoard),
  };
  // A frame that would draw the same picture as the last one is not drawn at
  // all (findings P1): no render, no upload. The canvas keeps the last picture.
  const key = frameKey(view, now);
  if (key !== null && key === lastFrameKey) return;
  lastFrameKey = key;
  scene.render(view);
  boardCtx.putImageData(imageData, 0, 0); // imageData is a view over scene.rgba
  // The weather over the players' rows: uploaded while there is some, and once more to clear it.
  const weather = scene.weather;
  if (weather.shown || weatherDrawn) {
    const r = weather.rect;
    boardWeatherCtx.putImageData(weatherImage, 0, 0, r.x, r.y, r.w, r.h);
    weatherDrawn = weather.shown;
  }
}

/**
 * The turn as the scene draws it (pixelScene.js render `round`): the round of `turns`, on
 * the river boat's sign. Whose turn it is shows on the islands' rows (renderPlayers).
 */
function landingView(state, turns = turnCount) {
  return { round: state && roundLength > 0 ? Math.floor(turns / roundLength) + 1 : 1 };
}

/**
 * The Lantern Festival's night over the players' rows: they are the page's, laid over the
 * scene's islands, so the scene's night (pixelScene.js applyNight) cannot reach them. The
 * same share of their light goes, the lit seat's row included; `night` is P.festivalDark.
 */
let shownNight = 0;
function shadePlayers(night) {
  if (night === shownNight) return;
  shownNight = night;
  playersEl.style.filter = night > 0 ? `brightness(${+(1 - P.FESTIVAL_DARKNESS * night).toFixed(3)})` : "";
}

/**
 * What the next frame would show, as a string -- or null while something on the
 * scene moves on its own clock, so every frame is a new picture: effects in
 * flight, the weather and its lingering clouds, a river creature, fires and
 * wards, the PASS sign, the hover preview or reticle, and the marks of an armed
 * item. With none of those on, the picture changes only when the ambient clock
 * (water, lanterns, fireflies, the boats, the landing's drifting lanterns at
 * AMBIENT_FPS), the last-move ember or something
 * in the view itself does.
 */
function frameKey(view, now) {
  const moving =
    view.storm ||
    view.effects.length > 0 ||
    view.river.length > 0 ||
    view.stormTurnCount < view.stormUntil ||
    view.landings ||
    (view.festival && !view.reducedMotion) ||
    view.highlightMine ||
    (view.hover && (view.hoverKind === "stone" || view.hoverKind === "target")) ||
    (view.passFlash !== undefined && now - view.passFlash < P.PASS_SIGN_SECONDS) ||
    view.overlays.some((o) => o.kind === "fire" || o.kind === "ward");
  if (moving) return null;
  const { time, ...still } = view;
  const ambient = view.reducedMotion ? 0 : Math.floor(now * P.AMBIENT_FPS);
  const ember = view.reducedMotion || !view.lastMove ? 0 : Math.floor(now * G.ANIMS.ember.fps);
  return `${ambient}|${ember}|${JSON.stringify(still)}`;
}

/** Whom a point is kept for: a lily pad's owner, or a seed's planter once it sprouts (server reservedFor). */
function lilyOwnerAt(x, y, list = overlays) {
  const pad = list.find((o) => o.kind === "lily" && o.x === x && o.y === y);
  if (pad) return pad.owner;
  const seed = list.find((o) => o.kind === "seed" && o.x === x && o.y === y);
  return seed && P.seedStep(seed.until, turnCount, roundLength) > 1 ? seed.owner : 0;
}

function burningAt(x, y) {
  return overlays.some((o) => o.kind === "fire" && o.x === x && o.y === y);
}

/** An edge point of the board: where a Bait can lure a river creature to. */
function onEdge(p) {
  const n = lastState ? lastState.size : 13;
  return !!p && (p.x === 0 || p.y === 0 || p.x === n - 1 || p.y === n - 1);
}

/** What the hovered point shows: a powerup reticle, the split stone preview, or just the coordinates. */
function hoverKind() {
  if (!hoverPoint || viewId !== null) return "none";
  if (selectedPowerup === STONE_CARD) return "card";
  if (selectedPowerup === "bait") return onEdge(hoverPoint) ? "target" : "none"; // it lures to edge points only
  if (selectedPowerup) return "target";
  if (!isMyTurn || !myPlayer) return "none";
  if (burningAt(hoverPoint.x, hoverPoint.y)) return "none"; // nothing can be played into a fire
  if (overlays.some((o) => o.kind === "fog" && o.x === hoverPoint.x && o.y === hoverPoint.y)) return "none"; // nor into a fog
  // Nor over someone else's mist: the stone under it is taken out of what we
  // draw, so the point would look free. (The mist itself is on show anyway.)
  if (overlays.some((o) => o.kind === "mist" && o.owner !== myPlayer.color && o.x === hoverPoint.x && o.y === hoverPoint.y)) {
    return "none";
  }
  const owner = lilyOwnerAt(hoverPoint.x, hoverPoint.y);
  return owner && owner !== myPlayer.color ? "none" : "stone";
}

// ---- input ------------------------------------------------------------------------

function eventPoint(evt) {
  if (!scene) return null;
  const rect = boardEl.getBoundingClientRect();
  const nx = ((evt.clientX - rect.left) * scene.width) / rect.width;
  const ny = ((evt.clientY - rect.top) * scene.height) / rect.height;
  return scene.nativeToPoint(nx, ny);
}

let firstSeedAxis = "base"; // the 木 haiku at level 3: the colour the first click asked for

function onBoardClick(evt) {
  if (!room || !lastState) return;
  if (clickLantern(evt)) return;
  if (viewId !== null) return recallBlocked();
  const p = eventPoint(evt);
  if (!p) return;
  lastAim = { x: p.x, y: p.y, at: clock() }; // a refusal that answers this click shows here

  if (selectedPowerup) {
    const item = marketItem(selectedPowerup);
    if (item && item.points >= 2 && aimedAs(item.id) === "seedling") {
      // The 木 haiku at level 3: two empty points, each seed the colour of its own click.
      if (!firstTarget) {
        firstTarget = p;
        firstSeedAxis = "base";
        setTargetingHint();
        return;
      }
      room.send("usePowerup", { id: selectedPowerup, target: firstTarget, target2: p, axis: firstSeedAxis, axis2: "base" });
      setSelectedPowerup(null);
      return;
    }
    if (item && item.points >= 2) {
      // Ferry and Skiff: first one of your stones, then where it goes. Another of
      // your stones picks that one instead; the picked stone again un-picks it.
      // While the storm greys the stones, any stone is taken: there is no telling.
      const mineAt = stormGreys() || (myPlayer && mayCarry(board[p.y * lastState.size + p.x]));
      if (firstTarget && firstTarget.x === p.x && firstTarget.y === p.y) {
        firstTarget = null;
        setTargetingHint();
        return;
      }
      if (!firstTarget || (mineAt && !stormGreys())) {
        if (!mineAt) return showNotice(`${item.name}: pick one of your own stones first.`, 4000, p);
        firstTarget = p;
        setTargetingHint();
        return;
      }
    }
    room.send("usePowerup", { id: selectedPowerup, target: firstTarget || p, target2: firstTarget ? p : undefined });
    setSelectedPowerup(null);
    return;
  }
  room.send("move", { x: p.x, y: p.y, axis: "base" });
}

/**
 * Right click places the gray or transparent stone. With a powerup armed it
 * cancels the targeting -- except Seedling, where it plants a seed that grows
 * the gray or transparent stone (Escape cancels that one).
 */
function onBoardRightClick(evt) {
  evt.preventDefault();
  if (!room || !lastState) return;
  if (viewId !== null) return recallBlocked();
  if (aimedAs(selectedPowerup) === "seedling") {
    const seedPoint = eventPoint(evt);
    if (!seedPoint) return;
    lastAim = { x: seedPoint.x, y: seedPoint.y, at: clock() };
    // The 木 haiku at level 3 plants two: the first click picks a point, the second plants both.
    if (marketItem(selectedPowerup).points >= 2 && !firstTarget) {
      firstTarget = seedPoint;
      firstSeedAxis = "pattern";
      setTargetingHint();
      return;
    }
    const twin = firstTarget ? { target: firstTarget, target2: seedPoint, axis: firstSeedAxis, axis2: "pattern" } : { target: seedPoint, axis: "pattern" };
    room.send("usePowerup", { id: selectedPowerup, ...twin });
    setSelectedPowerup(null);
    return;
  }
  if (selectedPowerup) {
    setSelectedPowerup(null);
    return;
  }
  const p = eventPoint(evt);
  if (!p) return;
  lastAim = { x: p.x, y: p.y, at: clock() };
  room.send("move", { x: p.x, y: p.y, axis: "pattern" });
}

let firstTarget = null; // the first point of a two-point item, once picked

// Items whose target must be one of your own stones -- Ferry and Skiff only for
// their first target, since the second is the empty point you're moving it to.
// Mirrors the ownerOf() check each of these runs server-side in
// server/src/powerups/definitions.ts; keep the two in sync.
const OWN_STONE_TARGET_ITEMS = new Set(["lantern_ward", "turn_lantern", "ferry", "skiff", "haiku_moon", "haiku_river"]);

/** The item whose aiming an armed card follows: the 川 haiku is a Ferry at level 1 and a Skiff after. */
function aimedAs(id) {
  if (id === "haiku_river") return haikuLevel(myPlayer, "river") >= 2 ? "skiff" : "ferry";
  if (id === "haiku_tree") return "seedling";
  return id;
}

/** True if board code `code` is a stone this player placed (mirrors ownerOf() in goRules.ts). */
function isMyStoneCode(code, myColor) {
  if (!code || !myColor) return false;
  if (code <= 8) return (code > 4 ? code - 4 : code) === myColor;
  return code >= 10 && code <= 13 && code - 9 === myColor;
}

/** True if board code `code` shows one of this player's two colours, whoever placed it (mirrors sharesColour() in goRules.ts). */
function sharesMyColour(code, myColor) {
  const [base, pattern] = LOOK_NAMES[myColor];
  const looks = code >= 1 && code <= 4 ? [LOOK_NAMES[code][0]] : code >= 5 && code <= 8 ? [LOOK_NAMES[code - 4][1]] : code >= 10 && code <= 13 ? LOOK_NAMES[code - 9] : [];
  return looks.includes(base) || looks.includes(pattern);
}

/** The 川 haiku at level 3 carries any stone of my two colours; every other card, my own. */
const carriesMyColours = () => selectedPowerup === "haiku_river" && haikuLevel(myPlayer, "river") >= 3;

/** Whether the armed card may pick the stone with board code `code`. */
function mayCarry(code) {
  return carriesMyColours() ? sharesMyColour(code, myPlayer.color) : isMyStoneCode(code, myPlayer.color);
}

/** True while the storm greys the stones (its full three rounds): nobody is shown whose stone is whose. */
function stormGreys() {
  return P.stormLinger(turnCount, stormUntil, roundLength) > 0;
}

/**
 * Every point on `boardArr` that's my own stone, while an item that needs one
 * is armed and waiting for it. None while the storm greys the board: arming an
 * item and cancelling it again must not show which grey stones are mine. Once a
 * Ferry's or Skiff's stone is picked, that stone alone (it blinks: see frame()),
 * storm or not, since it is the one just clicked.
 */
function ownStoneHighlight(boardArr) {
  if (!myPlayer || !selectedPowerup || !OWN_STONE_TARGET_ITEMS.has(selectedPowerup)) return null;
  if (firstTarget) return [firstTarget.y * lastState.size + firstTarget.x];
  if (stormGreys()) return null;
  const points = [];
  for (let i = 0; i < boardArr.length; i++) {
    if (mayCarry(boardArr[i])) points.push(i);
  }
  return points;
}

/**
 * Where a Ferry or a Skiff can take the stone on `from`: board indices. A Ferry
 * steps to an empty point beside it; a Skiff glides along its row or column over
 * empty points, as far as the way is clear. Mirrors ferry / skiff in
 * server/src/powerups/definitions.ts and the points placeStone refuses (burning,
 * fogged, a rival's lily pad or sprouting seed); keep them in sync. A fogged point or a rival's
 * mist may hide a stone, so a Skiff's way stops there.
 */
function landingPoints(id, from, cells, size, list = overlays) {
  if (!from) return [];
  const on = (kind, x, y) => list.some((o) => o.kind === kind && o.x === x && o.y === y);
  const mine = myPlayer ? myPlayer.color : 0;
  const lands = (x, y) => {
    const keeper = lilyOwnerAt(x, y, list);
    return !on("fire", x, y) && (!keeper || keeper === mine);
  };
  const hidden = (x, y) => on("fog", x, y) || list.some((o) => o.kind === "mist" && o.owner !== mine && o.x === x && o.y === y);
  const out = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let x = from.x + dx, y = from.y + dy; x >= 0 && y >= 0 && x < size && y < size; x += dx, y += dy) {
      if (cells[y * size + x] || hidden(x, y)) break;
      if (lands(x, y)) out.push(y * size + x);
      if (id !== "skiff") break;
    }
  }
  return out;
}

/** The landing points of the armed Ferry or Skiff once its stone is picked, else null. */
function landingHints(boardArr) {
  const as = aimedAs(selectedPowerup);
  if (!firstTarget || !lastState || (as !== "ferry" && as !== "skiff")) return null;
  return landingPoints(as, firstTarget, boardArr, lastState.size);
}

/**
 * Picks an item from the hand. Items that need no point (Firefly Jar, Mist,
 * Twin Wick, Stepping Stones) go straight off; the rest wait for a click on the board.
 */
function pickPowerup(id) {
  const item = marketItem(id);
  if (item && item.points === 0) {
    if (room) room.send("usePowerup", { id });
    return;
  }
  setSelectedPowerup(selectedPowerup === id ? null : id);
}

function setSelectedPowerup(id) {
  selectedPowerup = id;
  firstTarget = null;
  boardEl.classList.toggle("targeting", !!id);
  setTargetingHint();
  if (lastState) renderSidebar(lastState);
}

/** The line under the cards: how to aim the armed item, or else what your two clicks play. */
function setTargetingHint() {
  boardEl.title = ""; // haikuHint sets it again while the pointer rests on a haiku line
  boardHintEl.textContent = targetingText() || haikuHint() || stoneHint();
  boardHintEl.classList.toggle("targeting", !!selectedPowerup);
}

/**
 * The pointer on a haiku line still to collect: which haiku and line, in the hint
 * under the board, and the whole power ladder in the board's tooltip.
 */
function haikuHint() {
  const line = hoverPoint && haikuAt(hoverPoint.x, hoverPoint.y);
  const h = line && HAIKU.find((x) => x.id === line.axis);
  boardEl.title = h
    ? `${h.kanji} ${h.name} haiku, line ${line.until} of 3: "${h.lines[line.until - 1]}"\n` +
      h.powers.map((p, i) => `${i + 1} line${i ? "s" : ""}: ${p}`).join("\n")
    : "";
  return h ? `${h.kanji} ${h.name} haiku, line ${line.until} of 3: "${h.lines[line.until - 1]}" -- a stone here collects it` : "";
}

function stoneHint() {
  if (!myPlayer) return boardHintEl.textContent;
  const [baseName, otherName] = LOOK_NAMES[myPlayer.color] || LOOK_NAMES[1];
  // What I have lit and not yet used comes first: the line is cut short at its end.
  const lit = [];
  if (myPlayer.jar > 0) lit.push("Firefly Jar lit: your captures earn double fireflies");
  if (myPlayer.mist) lit.push("Mist: your next stone hides which of your colours it is");
  const stones = myPlayer.twin
    ? "Twin Wick is lit: your next stone is both of your colours."
    : `Left click: your ${baseName} stone · Right click: your ${otherName} stone` +
      (myPlayer.extra > 0 ? " · Stepping Stones: this move doesn't end your turn" : "");
  return [...lit, stones].join(" · ");
}

function targetingText() {
  if (selectedPowerup === STONE_CARD) {
    return `${KATA_NAME}: click the point for its centre -- the see-through stones are the ones that land. Right click to cancel.`;
  }
  const item = selectedPowerup && marketItem(selectedPowerup);
  if (!item) return "";
  const ownStone = OWN_STONE_TARGET_ITEMS.has(item.id) && !firstTarget;
  const stones = carriesMyColours() ? "a stone of your two colours" : "one of your stones";
  const pickOwn = stormGreys()
    ? `${item.name}: pick ${stones} -- the storm hides which are yours -- right click to cancel.`
    : `${item.name}: pick ${stones}, each marked with an ember -- right click to cancel.`;
  return aimedAs(item.id) === "seedling"
    ? item.points >= 2
      ? firstTarget
        ? `${item.name}: now the second point -- click for a solid seed, right click for a gray or transparent one.`
        : `${item.name}: pick the first of two points -- click for a solid seed, right click for a gray or transparent one -- Esc to cancel.`
      : `${item.name}: click for a solid seed, right click for a gray or transparent one -- Esc to cancel.`
    : item.id === "bait"
    ? "Bait: pick an edge point to lure the creature to -- right click to cancel."
    : item.points >= 2
    ? firstTarget
      ? `${item.name}: now the empty point to move it to -- right click to cancel.`
      : pickOwn
    : ownStone
    ? pickOwn
    : `Pick a point for ${item.name} -- right click to cancel.`;
}

// ---- recall ---------------------------------------------------------------------------

/** Keep one snapshot per action (a re-sync of the same action just refreshes it). */
function recordHistory(state, action) {
  const snap = {
    id: 0,
    seq: action.seq,
    board,
    overlays,
    lastMove,
    event: state.lastEvent || "",
    turnCount: state.turnCount,
  };
  const last = history[history.length - 1];
  if (last && last.seq === action.seq) {
    snap.id = last.id;
    history[history.length - 1] = snap;
  } else {
    snap.id = nextSnapId++;
    history.push(snap);
    if (history.length > RECALL_STEPS + 1) history.shift();
  }
  if (viewId !== null && viewId < history[0].id) viewId = history[0].id; // fell off the end: stay on the oldest
  if (viewId === history[history.length - 1].id) viewId = null;
  renderRecall();
}

// ---- the event log ----------------------------------------------------------------------

/**
 * Keeps the event line as it changes. The same text again is the same event; a
 * line that grows (the river's news added to a move) replaces its shorter self.
 * The round is the one the event happened in: a move's turn count is already the
 * next player's when it arrives, so an event that moved the count on belongs to
 * the turn before.
 */
function logEvent(state) {
  const text = state.lastEvent || "";
  const turn = state.turnCount;
  if (!text) return;
  const last = eventLog[eventLog.length - 1];
  if (last && last.text === text) {
    eventLogTurn = turn;
    return;
  }
  const happenedOn = turn > eventLogTurn && eventLogTurn >= 0 ? turn - 1 : turn;
  const entry = { text, turnCount: happenedOn, round: roundLength > 0 ? Math.floor(happenedOn / roundLength) + 1 : 1 };
  if (last && text.startsWith(last.text)) eventLog[eventLog.length - 1] = entry;
  else {
    eventLog.push(entry);
    if (eventLog.length > EVENT_LOG_STEPS) eventLog.shift();
  }
  eventLogTurn = turn;
  if (eventLogEl.open) renderEventLog();
}

// A correspondence table's catch-up (GoState.log, the last two rounds the server kept): on a
// room's first state the event log is filled from it, and for a player who sat back down at a
// game under way it opens by itself on the lines since their own last move.
let caughtUp = false; // this room's first state has been read
let cameBack = false; // this room was sat down at again (rejoin), not joined afresh
let sinceLog = null; // the lines the open dialog shows instead of the last ten, or null
function catchUp(state) {
  if (state.pace !== "correspondence" || !state.log || !state.log.length) return;
  const me = Array.from(state.players).find((p) => p.sessionId === room.sessionId);
  const n = state.players.length || 1;
  const lines = Array.from(state.log);
  const asEntry = (e) => ({ text: e.text, turnCount: e.turn, round: Math.floor(e.turn / n) + 1 });
  let last = -1;
  if (me) lines.forEach((e, i) => { if (e.color === me.color) last = i; });
  const back = me ? `${me.name} is back` : "";
  const since = lines.slice(last + 1).filter((e) => e.text !== back).map(asEntry);
  eventLog = lines.map(asEntry).slice(-EVENT_LOG_STEPS);
  eventLogTurn = state.turnCount;
  if (!cameBack || state.status !== "playing" || !since.length) return;
  // After this state is drawn: the dialog opens over the table, not over the home screen.
  setTimeout(() => {
    if (!room || !lastState) return; // left again meanwhile
    sinceLog = since;
    openEventLog();
  }, 0);
}
eventLogEl.addEventListener("close", () => { sinceLog = null; });

/** The log's list, newest first: the round as a tag, then the line as it stood under the board. */
function renderEventLog() {
  document.getElementById("event-log-title").textContent = sinceLog ? "Since your last move" : "Last events";
  document.getElementById("event-log-tagline").textContent = sinceLog
    ? "What happened at the table while you were away, newest first. R is the round."
    : "The last ten things that happened, newest first. R is the round.";
  const items = (sinceLog || eventLog)
    .slice()
    .reverse()
    .map((e) => {
      const li = document.createElement("li");
      const round = document.createElement("span");
      round.className = "log-round";
      round.textContent = "R" + e.round;
      li.append(round, P.namePoints(e.text));
      return li;
    });
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "log-empty";
    li.textContent = "Nothing has happened yet.";
    items.push(li);
  }
  eventLogListEl.replaceChildren(...items);
}

function openEventLog() {
  if (!room || gameEl.hidden) return;
  renderEventLog();
  if (!eventLogEl.open) eventLogEl.showModal();
}

function viewedSnap() {
  return viewId === null ? null : history.find((h) => h.id === viewId) || null;
}

/** Steps behind live for the snapshot on screen (0 = live). */
function viewOffset() {
  return viewId === null ? 0 : history[history.length - 1].id - viewId;
}

function setView(offset) {
  const o = Math.max(0, Math.min(history.length - 1, offset));
  viewId = o === 0 ? null : history[history.length - 1 - o].id;
  renderRecall();
}

function stepRecall(delta) {
  if (history.length > 1) setView(viewOffset() + delta);
}

function recallBlocked() {
  showNotice("You are looking back -- press Live (Esc) to play.");
}

function renderRecall() {
  const back = history.length - 1;
  const off = viewOffset();
  recallStepsEl.textContent = off === 0 ? "0" : `-${off}`;
  const snap = viewedSnap();
  const title = snap ? `${off} back: ${P.namePoints(snap.event)}` : "Moves back from the live board";
  recallStepsEl.title = title;
  const count = document.getElementById("recall-count");
  pixelText(count, recallStepsEl.textContent, off > 0 ? G.INDEX.C : G.INDEX.A);
  count.title = title;
  document.getElementById("recall-back").disabled = off >= back;
  document.getElementById("recall-fwd").disabled = off === 0;
  document.getElementById("recall-live").classList.toggle("on", off === 0); // lit while the live board is on show
  recallEl.classList.toggle("looking", off > 0);
  boardEl.classList.toggle("recalling", off > 0);
  playersEl.classList.toggle("recalling", off > 0); // the cards and names get the board's recalled look
}

// ---- the header (ideas.md §11.8) ------------------------------------------------------

/**
 * Gives a plank button its faces (sprites.js plankLabel): normal, hover and
 * disabled, as images; style.css shows the one for its state. `label` is a word
 * in the big pixel font or an icon sprite.
 */
function plank(button, label) {
  const name = typeof label === "string" ? label : label.name;
  if (button.dataset.plank === name) return;
  button.dataset.plank = name;
  button.replaceChildren(
    ...[["normal", "n"], ["hover", "h"], ["disabled", "d"]].map(([state, cls]) => {
      const spr = G.plankLabel(label, state);
      const img = artImg(`plank_${name}_${state}`, spr);
      img.classList.add(cls);
      return img;
    })
  );
}

/** Sets an <img> to `text` in the big pixel font, in palette colour `color`. */
function pixelText(img, text, color) {
  const key = `big_${text}_${color}`;
  if (img.dataset.text === key) return;
  img.dataset.text = key;
  const spr = G.textSprite(G.FONT_BIG, text, color);
  img.src = spriteUrl(`text_${key}`, spr);
  img.style.width = `calc(${spr.w} * var(--px))`;
  img.style.height = `calc(${spr.h} * var(--px))`;
}

/**
 * The turn lantern in the middle of the header: the current player's two stones
 * in a paper lantern, lit amber and swaying on my turn, slate on another's; then
 * their name and the round (R12, as on the boat's sign). Waiting for players it
 * says how many are seated (2/4) beside ADD BOTS; once the game is over, RESULTS.
 */
/**
 * The header's middle: YOUR TURN on my turn, the seats taken while waiting, and
 * nothing else. Whose turn it is and the round live on the landing since
 * 2026-11-07 (the lit lantern, the river boat's sign), so the header's lantern and
 * name (#hdr-lantern, #hdr-name) stay hidden.
 */
function renderHeader(state, players) {
  const turnEl = document.getElementById("hdr-turn");
  const label = document.getElementById("hdr-label");
  const playing = state.status === "playing";
  const lit = playing && isMyTurn;
  turnEl.classList.toggle("my-turn", lit);
  const text = lit ? "YOUR TURN" : state.status === "waiting" ? `${players.length}/4` : "";
  if (text) pixelText(label, text, lit ? G.INDEX.A : G.INDEX.S);
  label.hidden = !text;
}

// ---- state --------------------------------------------------------------------------

/**
 * The board this player is allowed to see. The server sends `seen`: fogged
 * points and rivals' misted stones read 0, and in a storm's grey every player
 * stone reads the grey code (14). My own misted stones come separately, on my
 * own PlayerState (`misted`: index, code pairs), and go back in here. A server
 * from before this change sends only the true `board` (veiled() still hides
 * what it must then).
 */
function visibleBoard(state) {
  if (!state.seen || state.seen.length !== state.size * state.size) return Array.from(state.board);
  const cells = Array.from(state.seen);
  const me = room && Array.from(state.players).find((p) => p.sessionId === room.sessionId);
  const mine = me && me.misted ? Array.from(me.misted) : [];
  for (let i = 0; i + 1 < mine.length; i += 2) cells[mine[i]] = mine[i + 1];
  return cells;
}

/**
 * Follows the river crab and the river spirit (server/src/rules/river.ts) into
 * riverCreatures. A new `seq` while one is out: it has come up (its climb is
 * played only if this page saw it happen; a page that joins while it is up just
 * shows it there). A new `seq` with a `from` spot while this page already shows
 * it on the pier: a Bait lured it, and it walks along the frame to its new spot.
 * `out` turning false: it leaves. Fed a Bait (a server from before the Bait
 * lured), it catches it first; with stones taken, it holds its pose while they
 * come to it; then it goes back into the water. Returns the stones taken
 * ([{kind, took, side, x, y}]) for diffTurn.
 */
function followRiver(river) {
  const takes = [];
  if (!river) return takes;
  const now = clock();
  for (const kind of ["crab", "spirit"]) {
    const c = river[kind];
    if (!c) continue;
    const view = riverCreatures[kind];
    const lured = c.out && view && view.leave === undefined && c.seq !== lastCreatureSeq[kind] && c.fromX >= 0 && !!c.fromSide;
    if (lured) {
      const from = { side: c.fromSide, x: c.fromX, y: c.fromY };
      riverCreatures[kind] = {
        kind, side: c.side, x: c.x, y: c.y, by: c.by,
        reach: [c.reach0, c.reach1, c.reach2].filter((i) => i >= 0),
        walkAt: now,
        path: P.riverPath(lastState ? lastState.size : 13, from, { side: c.side, x: c.x, y: c.y }),
      };
    } else if (c.out && (c.seq !== lastCreatureSeq[kind] || !view)) {
      riverCreatures[kind] = {
        kind, side: c.side, x: c.x, y: c.y, by: c.by,
        reach: [c.reach0, c.reach1, c.reach2].filter((i) => i >= 0),
        rise: lastCreatureSeq[kind] === null ? undefined : now,
      };
    } else if (!c.out && view && view.leave === undefined) {
      const took = [c.took0, c.took1, c.took2].filter((i) => i >= 0);
      if (c.fed) {
        view.fedAt = now;
        view.leave = now + P.RIVER_FEED_SECONDS;
      } else if (took.length) {
        view.takeAt = now;
        view.leave = now + P.RIVER_TAKE_SECONDS;
        takes.push({ kind, took, side: view.side, x: view.x, y: view.y });
      } else {
        view.leave = now;
      }
    }
    lastCreatureSeq[kind] = c.seq;
  }
  return takes;
}

function onState(state) {
  lastState = state;
  ensureScene(state.size);

  const nextBoard = visibleBoard(state);
  const nextOverlays = Array.from(state.effects)
    .filter((e) => ["lily", "ward", "drift", "fire", "seed", "mist", "fog"].includes(e.kind))
    .map((e) => ({ kind: e.kind, x: e.x, y: e.y, owner: e.owner, until: e.until, axis: e.axis }))
    // Haiku lines still to collect, as the replays carry them: the line in `until`, the haiku in `axis`.
    .concat(Array.from(state.haiku || []).filter((h) => !h.by).map((h) => ({ kind: "haiku", x: h.x, y: h.y, owner: 0, until: h.line, axis: h.haiku })));
  const collected = nextHaikuCollected(state);
  const action = state.action;
  const actionChanged = lastActionSeq !== null && action.seq !== lastActionSeq;
  turnCount = state.turnCount;
  roundLength = state.players.length;
  // Synced, not derived from the ~10s cloudburst animation: a client that
  // joins mid-storm gets the lingering weather without ever seeing the flash.
  stormUntil = state.storm.until;

  // A storm breaks: the sky opens. Only a change in seq starts the
  // animation, so joining mid-match never replays an old storm.
  if (state.storm && lastStormSeq !== null && state.storm.seq !== lastStormSeq) {
    startStorm(state);
  }
  if (state.storm) lastStormSeq = state.storm.seq;
  const riverTakes = followRiver(state.river);

  if (board) {
    const known = new Set(overlays.map(overlayKey));
    const nextKeys = new Set(nextOverlays.map(overlayKey));
    const fresh = nextOverlays.filter((o) => !known.has(overlayKey(o)));
    const gone = overlays.filter((o) => !nextKeys.has(overlayKey(o)));
    const act = actionChanged ? { kind: action.kind, id: action.id, x: action.x, y: action.y } : null;
    effects = effects.concat(P.diffTurn(board, nextBoard, state.size, act, fresh, clock(), gone, riverTakes));
  }
  if ((actionChanged || lastActionSeq === null) && action.kind === "move") {
    lastMove = { x: action.x, y: action.y };
  }
  lastActionSeq = action.seq;
  board = nextBoard;
  overlays = nextOverlays;
  recordHistory(state, action);
  if (collected.length) requestAnimationFrame(() => collected.forEach(flyHaiku));

  const players = Array.from(state.players);
  myPlayer = players.find((p) => p.sessionId === room.sessionId) || null;
  const myIndex = myPlayer ? players.indexOf(myPlayer) : -1;
  // turnIndex defaults to 0, so without the status check the player in seat
  // 0 would see "your turn" (and the hover preview) while still waiting for
  // players -- before the server will even accept a move.
  isMyTurn = state.status === "playing" && myIndex !== -1 && myIndex === state.turnIndex;
  if (!isMyTurn && selectedPowerup) setSelectedPowerup(null);

  renderStatus(state, players);
  boardEl.classList.toggle("my-turn", isMyTurn && !selectedPowerup);
  renderSidebar(state);
  renderBotMenu(state);
  renderPass(state);
  renderWeather(state);
  setTargetingHint();
  lastEventEl.textContent = P.namePoints(state.lastEvent || "");
  welcomeSlowEl.hidden = state.pace !== "correspondence";
  welcomeSlowEl.textContent = slowHintText(); // "No e-mail yet", or where to ask for one once the server sends mail
  if (!caughtUp) {
    caughtUp = true;
    catchUp(state);
  }
  logEvent(state);
  showPass(state);

  if (state.status === "finished" && !resultOpened) {
    resultOpened = true;
    openResult(state);
  }

  // Bots that filled the table start the game at once: the player only opened
  // the welcome screen to seat them, so put the board back in front of them.
  if (closeWelcomeOnStart && (state.status === "playing" || (state.hasHost && state.players.length === BOT_SEATS))) {
    closeWelcomeOnStart = false;
    if (welcomeEl.open) welcomeEl.close();
  }

  if (!welcomeChecked && myPlayer) {
    welcomeChecked = true;
    if (!hashParams.has("nowelcome") && !welcomeSeen()) openWelcome(state);
  }
}

// ---- welcome screen -------------------------------------------------------------

const WELCOME_KEY = "gocalypse.welcomeSeen";

function welcomeSeen() {
  try {
    return localStorage.getItem(WELCOME_KEY) === "1";
  } catch {
    return false;
  }
}

function markWelcomeSeen() {
  try {
    localStorage.setItem(WELCOME_KEY, "1");
  } catch {
    // Storage blocked (private mode): it will just show again next time.
  }
}

function isOutside(el, evt) {
  const r = el.getBoundingClientRect();
  return evt.clientX < r.left || evt.clientX > r.right || evt.clientY < r.top || evt.clientY > r.bottom;
}

const LOOK_NAMES = { 1: ["black", "gray"], 2: ["white", "gray"], 3: ["black", "transparent"], 4: ["white", "transparent"] };

/** A board stone (code 1..8) at twice its board size. */
function stoneImg(code) {
  return spriteImg(`stone_big_${code}`, G.stoneSprite(code), 2);
}

function stoneChip(code) {
  const chip = document.createElement("span");
  chip.className = "stone-chip";
  chip.append(stoneImg(code));
  return chip;
}

// What the welcome screen says before there is a room to read it from (the home screen's
// "How to play"). Mirrors SHOP_AFTER_MOVES / HAND_LIMIT / STORM_EVERY_TURNS in server/src/rooms/GoRoom.ts,
// RIVER_EVERY_TURNS in server/src/rules/river.ts and MARKET_TIER_SLOTS in server/src/powerups/definitions.ts.
const WELCOME_DEFAULTS = { shopAfter: 5, handLimit: 5, stormEvery: 20, riverEvery: 5, stalls: [3, 2, 1] };
// The stall that is there every night, beside the drawn ones (alwaysStocked in server/src/powerups/definitions.ts).
const BAIT = "bait";

/** A picture of How to play (helpArt.js) as an element: an <img>, or a .flip that steps through a flipbook's sheet. */
function helpPicture(name) {
  const pic = HelpArt.PICTURES[name]();
  if (!pic.sheet) return spriteImg(`help_${name}`, pic, 2);
  const el = document.createElement("span");
  el.className = "flip px";
  el.style.backgroundImage = `url("${spriteUrl(`help_${name}`, pic.sheet)}")`;
  el.style.setProperty("--w", pic.w);
  el.style.setProperty("--h", pic.h);
  el.style.setProperty("--n", pic.frames);
  el.style.setProperty("--still", pic.still);
  el.style.animationDuration = `${pic.ms * pic.frames}ms`;
  return el;
}

let helpArtFilled = false;

/** Draws the pictures the markup names, the first time How to play opens. */
function fillHelpArt() {
  if (helpArtFilled) return;
  helpArtFilled = true;
  for (const el of welcomeEl.querySelectorAll("[data-art]")) el.append(helpPicture(el.dataset.art));
  for (const fold of welcomeEl.querySelectorAll(".welcome-more")) {
    const icon = document.createElement("span");
    icon.className = "tab-art";
    icon.append(helpPicture(fold.dataset.tab));
    fold.querySelector("summary").prepend(icon);
    // A click on a tab brings its chapter into view. Not the `toggle` event: that fires for the chapter openWelcome
    // opens by itself too (scoring, at a table), which would scroll the dialog past the table's facts.
    fold.querySelector("summary").addEventListener("click", () => {
      setTimeout(() => fold.open && fold.querySelector(".chapter").scrollIntoView({ block: "nearest" }), 0); // the browser flips `open` after this handler
    });
  }
}

const WELCOME_ART_W = 332; // art px across the dialog: #welcome in style.css

/**
 * The home screen runs at a small art pixel (its scene is wide), which would leave How to play
 * tiny on a big window: the dialog then takes the size it would have at a table, whole device
 * pixels as ever, as far as the window has room.
 */
function sizeWelcome() {
  const dpr = window.devicePixelRatio || 1;
  const here = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--px")) || 2) * dpr;
  const fits = Math.floor((0.94 * window.innerWidth * dpr) / WELCOME_ART_W);
  const k = Math.max(here, Math.min(2, fits));
  if (k > here) welcomeEl.style.setProperty("--px", `${k / dpr}px`);
  else welcomeEl.style.removeProperty("--px");
}

/** A chapter's rows, each [picture, title, a sentence or two]. */
function renderFacts(el, rows) {
  el.replaceChildren(
    ...rows.map(([art, title, words]) => {
      const row = document.createElement("div");
      row.className = "fact";
      const pic = document.createElement("span");
      pic.className = "fact-art";
      pic.append(helpPicture(art));
      const body = document.createElement("div");
      const name = document.createElement("b");
      name.textContent = title;
      const line = document.createElement("p");
      line.textContent = words;
      body.append(name, line);
      row.append(pic, body);
      return row;
    })
  );
}

/** Whether this table counts prisoners only up to territory (rules/endgame.ts capsPrisoners; pixelScene.js holds the copy the "This table" box shares). */
const capsPrisoners = P.capsPrisoners;
/** Each way of counting in a line, for How to play's other two ways (the lobby board's modes say the same, shorter). */
const SCORING_LINES = {
  gocalypse: ["prisoners", "Territory plus the prisoners you took, but never more prisoners than territory. Nothing is taken off at the end: whatever stands is alive."],
  japanese: ["deadStone", "Territory plus your prisoners, never more than territory (on 9x9 every prisoner counts). At the end the server takes off dead groups, and they count as prisoners for the colours around them."],
  chinese: ["territory", "Territory plus your colour's stones still on the board; prisoners don't count. At the end the server takes off dead groups first."],
};

/**
 * The Scoring chapter: this table's way in full and the other two in a line each. On the home
 * screen (`state` null) the way picked on the lobby board is the one told in full.
 * Mirrors finalResults and deadStones in server/src/rules/.
 */
function scoringFacts(state, yourTwo = "your two totals, one per colour", sharers = "Players who hold the same colour share its territory") {
  const deadSplit = "Dead stones go to the colours around them, split evenly between two players, rounded down.";
  const mode = state ? state.scoring || "gocalypse" : scoringPick();
  const counted = {
    gocalypse: ["prisoners", "Prisoners", "Add the stones you captured yourself with that colour, but never more than its territory: with 4 points of ground, 9 prisoners count as 4."],
    japanese: capsPrisoners(mode, state && state.size)
      ? ["prisoners", "Prisoners", `Add your prisoners, never more than its territory (4 points: 9 prisoners count 4); on 9x9 every prisoner counts. Dead stones go to the colours around them, split evenly, rounded down.`]
      : ["prisoners", "Prisoners", `Add every prisoner you took, with no limit: on 9x9 a cap would leave a colour's players on nothing. ${deadSplit}`],
    chinese: ["prisoners", "Stones on the board", "Add the stones of that colour still on the board. Prisoners don't count."],
  }[mode];
  const alive = mode === "gocalypse"
    ? ["otherKill", "Alive groups", "Nothing is taken off at the end: whatever stands is alive, so capture what should go before you pass."]
    : ["otherKill", "Dead groups", "At the end the server takes off groups that plainly can't live, even in another colour's ground. They fade on the final board; their points become ground. When in doubt, a group stands."];
  const way = state
    ? ["territory", `This table counts the ${SCORING_NAME[mode]} way`, "Chosen when the table was made, and the same for everyone."]
    : ["territory", `The next table counts the ${SCORING_NAME[mode]} way`, "Picked on the lobby board's Scoring row. Every table counts one of three ways, the same for everyone at it; the other two are at the end."];
  const others = SCORING_MODES.filter((m) => m !== mode).map((m) => [SCORING_LINES[m][0], `${SCORING_NAME[m]} tables`, SCORING_LINES[m][1]]);
  return [
    way,
    ["passTally", "Four passes in a row", "That ends the game. A stone or an item played in between starts the count again."],
    ["territory", "Territory", "Counted once over the board: the empty points one colour walls in alone. Walled in by two colours, even your own two, it is no one's. Driftwood and the edge count for no one."],
    counted,
    alive,
    ["otherKill", "Your own colours", "Capturing stones of a colour you hold, yours or your partner's, takes them off the board, but they are no prisoners and score nothing."],
    ["lowerScore", "Your score", `The lower of ${yourTwo}. The higher one only breaks ties.`],
    ["allies", "Shared ground", `${sharers}, but prisoners are yours alone, so take the capture rather than leave it to them.`],
    ...others,
  ];
}

/**
 * The welcome screen: how to play, the bots menu while the room waits, and tonight's
 * market. `state` is null on the home screen: then it tells the general rules
 * (no seat, no market yet) and closes back to the home screen.
 */
function openWelcome(state) {
  fillHelpArt();
  sizeWelcome();
  const seated = !!state && !!myPlayer;
  const color = seated ? myPlayer.color : 1;
  const [base, pattern] = LOOK_NAMES[color] || LOOK_NAMES[1];

  document.getElementById("welcome-you").textContent = seated
    ? `You play ${base} with ${pattern}.`
    : "One solid stone, one patterned, for example black with gray.";
  document.getElementById("welcome-base-icon").replaceChildren(stoneChip(color));
  document.getElementById("welcome-pattern-icon").replaceChildren(stoneChip(color + 4));

  // Rates mirror FIREFLIES_PER_MOVE / _PER_CAPTURE / CONSOLATION_PER_STONE in server/src/rooms/GoRoom.ts.
  // Stock and shares are synced per stall (stallCopies / fairShare in server/src/powerups/definitions.ts).
  document.getElementById("welcome-pure").hidden = !(state && P.isPureGo(state.size));
  const stalls = state ? Array.from(state.market).filter((m) => m.id !== BAIT) : [];
  const perTier = [1, 2, 3].map((tier) => stalls.filter((m) => m.tier === tier));
  const tierCounts = state ? perTier.map((list) => list.length) : WELCOME_DEFAULTS.stalls;
  const shopAfter = state ? state.shopAfter : WELCOME_DEFAULTS.shopAfter;
  const handLimit = state ? state.handLimit : WELCOME_DEFAULTS.handLimit;
  const stormEvery = state ? state.storm.every : WELCOME_DEFAULTS.stormEvery;
  const riverEvery = state && state.river ? state.river.every : WELCOME_DEFAULTS.riverEvery;
  const [cozy, tactical, powerful] = perTier.map((list) => list.find((m) => m.stock > 0));
  const stockRow =
    cozy && tactical && powerful
      ? [["stock", "Shared stock",
          `${cozy.stock} copies of each cozy item, ${tactical.stock} of each tactical, ` +
          `${powerful.stock === 1 ? "a single" : powerful.stock} powerful. Nobody may buy more than their share ` +
          `(${cozy.share}, ${tactical.share} and ${powerful.share}). A sold-out stall stays empty for the night.`]]
      : [];
  renderFacts(document.getElementById("welcome-economy"), [
    ["earnStone", "Place a stone", "Earns 3 fireflies."],
    ["earnCapture", "Capture a stone", "Earns 5 fireflies."],
    ["earnBack", "Lost to storm or river", "If the storm burns one of your stones or a river creature takes it, you get 3 back."],
    ["stall", "The market opens", `At the start of round ${shopAfter + 1}, the Night Market opens on the water right of the board, for everyone at once.`],
    ["tiers", `${tierCounts[0] + tierCounts[1] + tierCounts[2]} stalls a night`,
      `${tierCounts[0]} cozy, ${tierCounts[1]} tactical and ${tierCounts[2]} powerful, drawn for the night, and the Bait's stall, there every night.`],
    ...stockRow,
    ["hand", "Your hand", `Holds ${handLimit} cards under the board. Every item you buy flies into it as a card.`],
    ["useItem", "Using an item", "Buying doesn't use your turn; using an item does. Pick its card, then click a point on the board. Right click cancels."],
  ]);

  renderFacts(document.getElementById("welcome-kata"), [
    ["kataEmpty", `Your ${KATA_NAME} (${KATA_KANJI}, a set form)`, "An empty 3x3 board that takes one place in your hand from the start. Everyone can see everyone's."],
    ["kataPrices", "Building it", "The first stone is free, the next costs 100 fireflies and each one after it 25 more, up to nine. Building costs no turn, even while others move."],
    ["kataClicks", "Stones on it", "Click a point for your solid stone, right click for your pattern one. A stone's own button takes it off (no refund), the other switches it."],
    ["kataPlay", "Playing it", "Once per game, as your move: all its stones land at once, so nobody can answer in between. The point you click takes its centre."],
  ]);

  renderFacts(document.getElementById("welcome-haiku"), [
    ["haikuFind", "Find the lines", "The lines of three haiku lie on quiet points of the board, each marked with its kanji and its line's dots."],
    ["haikuClaim", "Claim one", "Put a stone on one, by a move or anything that lands a stone, and the line is yours for good, even if the stone is taken later."],
    ["haikuLevels", "Raise it", "Your first line of a haiku brings its card. Each further line raises its power, and the whole haiku is level 3."],
    ["haikuCard", "Play it", "Play the card once, at the level it has reached: early, or wait for more lines."],
    ["jar", "Late lines", `A line found after you played its card is worth ${HAIKU_LATE_FIREFLIES} fireflies. Haiku cards don't count toward your ${handLimit}.`],
  ]);
  rebuild(document.getElementById("welcome-haiku-list"), "haiku", () => {
    for (const h of HAIKU) {
      const li = document.createElement("li");
      li.append(artImg(`haiku_glyph_${h.id}`, G.haikuGlyph(h.id, 11, G.INDEX.A, 3, null)));
      const body = document.createElement("div");
      const poem = document.createElement("div");
      poem.className = "poem";
      poem.textContent = `${h.kanji} ${h.lines.join(" / ")}`;
      const ladder = document.createElement("ol");
      ladder.className = "ladder";
      for (const power of h.powers) {
        const step = document.createElement("li");
        step.textContent = power;
        ladder.append(step);
      }
      body.append(poem, ladder);
      li.append(body);
      document.getElementById("welcome-haiku-list").appendChild(li);
    }
  });

  rebuild(document.getElementById("welcome-skies"), "skies", () => {
    for (const sky of G.STORM_SKIES) {
      const figure = document.createElement("figure");
      const name = document.createElement("figcaption");
      name.textContent = sky.name;
      figure.append(artImg(`help_sky_${sky.id}`, G.stormSky(sky.id, 0)), name);
      document.getElementById("welcome-skies").append(figure);
    }
  });
  // Mirrors STORM_TARGET / STORM_DIE_FACES in server/src/rules/storm.ts; `every` is synced from the room.
  renderFacts(document.getElementById("welcome-storms"), [
    ["d20", "The roll", `Every ${stormEvery} turns a D20 is rolled behind the clouds, plus 1 for every calm roll since the last storm. At 20 or more a thunderstorm breaks.`],
    ["bolt", "The storm", "The night darkens, rain sweeps the board for ten seconds and up to three bolts come down on random points (six on a 19×19 board, eleven on 25×25)."],
    ["fire", "Fire", "Whatever stands there catches fire and burns away three rounds later. Nobody can play on a burning point until the fire goes out."],
    ["greyStones", "Every stone grey", "A fainter storm hangs over the river for those three rounds and every stone turns the same grey. The rules still know whose is whose, so remember."],
    ["dial", "The forecast", "The sky over the river is the next roll's chance: 5%, and 5% more with every calm roll. The garland has a lantern per turn between rolls; one goes out each turn."],
  ]);

  // Mirrors RIVER_RISES_FROM / RIVER_CRAB_SHARE / RIVER_ROUNDS in server/src/rules/river.ts.
  renderFacts(document.getElementById("welcome-weather"), [
    ["d6", "The roll", `Once the Night Market is open for everyone, a D6 is rolled for the river every ${riverEvery} turns. On a 5 or 6 a creature climbs onto the edge of the board.`],
    ["crabSpirit", "Who comes", "Usually the river crab, sometimes the river spirit, and never two of a kind at once."],
    ["reach", "What it threatens", "It faces one edge point. That point and its two neighbours along the edge are ringed, and a timer over its head counts down 3 rounds."],
    ["takes", "When the timer ends", "The crab pinches one stone on those points, at random; the spirit steals every one. Then it goes back into the water. Their owners get 3 fireflies back for each."],
    ["safe", "Staying safe", "A ward or a fog keeps a stone safe, and a mist hides one."],
    ["bait", "Bait", "On sale every night. Click an edge point: the creature nearer to it along the edge walks over and waits there instead, its timer running on."],
    ["baitAway", "Luring it", "The crab can be lured onto anyone's stones, the spirit only away from other players' stones. It doesn't use up your turn, and anyone may lure it."],
  ]);

  // Mirrors territoryScore / finalResults in server/src/rules/endgame.ts.
  const yourTwo = seated ? `your ${base} total and your ${pattern} total` : `your two totals, one per colour`;
  const sharers = seated
    ? `Players who also hold ${base} share the ${base} territory, and players who also hold ${pattern} share the ${pattern} territory`
    : `Players who hold the same colour share its territory`;
  renderFacts(document.getElementById("welcome-scoring"), scoringFacts(state, yourTwo, sharers));

  renderTableFacts(state);
  renderWaitingPanel(state);
  renderWelcomeBots(state);
  welcomeTableKey = state ? `${state.size}/${state.scoring}` : "";

  // At a table the scoring chapter is open from the start: how this table counts is one of its facts (P4).
  document.getElementById("welcome-scoring-fold").open = !!state;

  const list = document.getElementById("welcome-powerups");
  list.replaceChildren();
  const legend = document.createElement("p");
  legend.id = "welcome-turn-legend";
  legend.append(turnIcon(), " Using an item with this mark takes your turn. Items without it don't: play your stone after.");
  list.append(legend);
  if (!state) {
    const ids = G.POWERUP_ICON_IDS.filter((id) => id !== BAIT);
    const note = document.createElement("p");
    note.textContent = `Each night the market stocks a few of these ${ids.length} items. Tonight's are listed here once you sit down.`;
    const wall = document.createElement("div");
    wall.className = "item-wall";
    wall.append(...ids.map((id) => spriteImg(`icon_${id}`, G.powerupIcon(id), 2)));
    list.append(note, wall);
  }
  const grid = document.createElement("div");
  grid.className = "item-grid";
  for (const m of stalls) {
    const row = document.createElement("div");
    row.className = "welcome-item";
    const text = document.createElement("div");
    const title = document.createElement("div");
    title.className = "title";
    const name = document.createElement("span");
    name.textContent = m.name;
    title.append(name);
    if (!m.free) title.append(turnIcon());
    title.append(fireflies(m.price));
    const desc = document.createElement("div");
    desc.className = "desc";
    desc.textContent = m.description;
    text.append(title, desc);
    row.append(spriteImg(`icon_${m.id}`, G.powerupIcon(m.id) || G.SPRITES.fireflyIcon, 2), text);
    grid.appendChild(row);
  }
  list.append(grid);

  // How the window is left: before joining, back to the home screen; the first time at a table, to play;
  // reopened later, back to the game.
  document.getElementById("welcome-footer").textContent = !state
    ? "Click anywhere outside this window to get back to the home screen."
    : welcomeSeen()
    ? "Click anywhere outside this window to get back to the game."
    : "Click anywhere outside this window to start.";

  if (!welcomeEl.open) {
    welcomeEl.showModal();
    welcomeEl.querySelector(".welcome-body").scrollTop = 0; // always from the top: the table's facts come first
  }
}

/** The three columns of the "This table" box, in the order they stand: the `group` of each row P.tableFacts gives. */
const TABLE_GROUPS = [["game", "The game"], ["table", "The table"], ["night", "The night"]];

/** The two sides of the bot-pace switch: GoState.botPace, the words on the label, and what hovering it says. */
const BOT_PACES = [
  ["instant", "Instant", "The bots play the moment their turn comes"],
  ["think", "10 s", "The bots take ten seconds a move, so the game can be followed"],
];
let botPaceSwitch = null; // built once and kept: a switch rebuilt under a player's hands would lose its focus

/** The creator's switch, a radio pair shaped as one control. Picking a side asks the server; the page follows the table's state. */
function buildBotPaceSwitch() {
  const group = document.createElement("dd");
  group.id = "bot-pace";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "How fast the bots move");
  for (const [pace, words, hint] of BOT_PACES) {
    const label = document.createElement("label");
    label.dataset.pace = pace;
    label.title = hint;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "bot-pace";
    input.value = pace;
    input.addEventListener("change", () => {
      if (input.checked && room) room.send("setBotPace", { pace });
    });
    const text = document.createElement("span");
    text.textContent = words;
    label.append(input, text);
    group.append(label);
  }
  return group;
}

/**
 * The box of this table's fixed facts at the top of How to play (P.tableFacts), in three groups; before there is a
 * table there is none. It is updated in place, row by row, because it is drawn again while the dialog is open (the
 * creator's switch arrives as a state change): only a table's creator gets the bot-pace switch under the Bots row.
 */
function renderTableFacts(state) {
  const box = document.getElementById("welcome-table");
  const list = document.getElementById("welcome-table-facts");
  box.hidden = !state;
  if (!state) {
    list.replaceChildren();
    return;
  }
  if (!list.querySelector(".table-group")) {
    for (const [id, heading] of TABLE_GROUPS) {
      const group = document.createElement("section");
      group.className = "table-group";
      group.dataset.group = id;
      const title = document.createElement("h4");
      title.textContent = heading;
      group.append(title, document.createElement("dl"));
      list.append(group);
    }
  }
  const facts = P.tableFacts(state, { debug: ROOM_NAME === "go_debug" });
  const wanted = new Set(facts.map((fact) => fact.id));
  for (const row of list.querySelectorAll(".table-fact")) if (!wanted.has(row.dataset.fact)) row.remove();
  for (const fact of facts) {
    let row = list.querySelector(`.table-fact[data-fact="${fact.id}"]`);
    if (!row) {
      row = document.createElement("div");
      row.className = "table-fact";
      row.dataset.fact = fact.id;
      row.append(document.createElement("dt"), document.createElement("dd"));
      list.querySelector(`.table-group[data-group="${fact.group}"] dl`).append(row);
    }
    row.querySelector("dt").textContent = fact.label;
    row.querySelector("dd").textContent = fact.value;
  }

  if (!botPaceSwitch) botPaceSwitch = buildBotPaceSwitch();
  const bots = list.querySelector('.table-fact[data-fact="bots"]');
  if (bots && botPaceSwitch.parentNode !== bots) bots.append(botPaceSwitch);
  botPaceSwitch.hidden = !(bots && myPlayer && state.status !== "finished" && iAmCreator(state));
  const pace = state.botPace === "instant" ? "instant" : "think";
  for (const input of botPaceSwitch.querySelectorAll("input")) input.checked = input.value === pace;
}

// ---- bots ---------------------------------------------------------------------------

// The bots a player can bring, on the home screen before joining or on the welcome
// screen while the room waits for its fourth player. `id` is the wire name
// server/src/bots/styles.ts (RECRUITS) answers to, and `name` is the name the seated
// bot takes there (a second one is "Honte 2"). `items` is how much of the Night
// Market it uses, 0 to 3: from Honte, who never buys or uses a thing, to Ko,
// who spends turns on items whenever one can do anything.
const BOT_OPTIONS = [
  { id: "pure", name: "Honte", kind: "Pure Go", items: 0, itemsLabel: "No powerups",
    desc: "Plays stones and nothing else. Never visits the Night Market." },
  { id: "careful", name: "Atsumi", kind: "Careful builder", items: 1, itemsLabel: "Few powerups",
    desc: "Keeps its stones together and fights only for something real. Spends slowly and keeps a reserve." },
  { id: "pattern", name: "Moyo", kind: "Pattern fighter", items: 1, itemsLabel: "Some powerups",
    desc: "Reaches for its gray or transparent stones first and builds long walls of one colour." },
  { id: "balanced", name: "Seme", kind: "Fighter", items: 1, itemsLabel: "Some powerups",
    desc: "Goes looking for fights, and buys a trick when it pays off." },
  { id: "items", name: "Tenuki", kind: "Item player", items: 2, itemsLabel: "Many powerups",
    desc: "Plays the market as much as the board: logs, lily pads, seeds and the odd chime." },
  { id: "shark", name: "Ko", kind: "Market shark", items: 3, itemsLabel: "Max powerups",
    desc: "Spends turns on items whenever it can, and shops down the whole list." },
];
const BOT_SEATS = 4; // mirrors MAX_PLAYERS in server/src/rooms/GoRoom.ts
const MAX_BOTS = 3; // mirrors MAX_BOTS there: bots in all, from any mix of kinds (so up to 3 of one kind)

function freeSeats(state) {
  return Math.max(0, BOT_SEATS - state.players.length);
}

/**
 * A seat an outside bot holds (a program over the HTTP API, tasks/2026-12-01_bot-api): the server marks its
 * session id "api:", which no socket can have. Shown for what it is, never as a person. (A seat a lantern
 * keeper plays after the bot resigned reads as a bot, as for a person who left.)
 */
const outsideBot = (p) => !p.bot && typeof p.sessionId === "string" && p.sessionId.startsWith("api:");

/** A seat a kicked bot left in a game under way: nobody plays it until a new player takes it (GoState OPEN_SESSION). */
const openSeat = (p) => typeof p.sessionId === "string" && p.sessionId.startsWith("open:");

/**
 * Whether I may send this seat away: it is a bot's, a server one or an outside one, the game is still early
 * enough (state.kickUntil, by board size; a waiting table always is), and I am the table's creator, its first
 * person seated (the synced array is join order; the server judges the same way, so a button shown to anyone
 * else would do nothing). Someone who took an open seat (late) comes after those who were there before; when
 * the creator leaves, the next person is the creator.
 */
function canKick(state, player) {
  if (!room || state.status === "finished" || !(player.bot || outsideBot(player))) return false;
  if (!(state.turnCount < state.kickUntil)) return false;
  return iAmCreator(state);
}

/** Whether I am the table's creator, the one person the server lets kick bots and set their pace (GoRoom.creator()). */
function iAmCreator(state) {
  const people = Array.from(state.players).filter((p) => !p.bot && !outsideBot(p) && !openSeat(p));
  const creator = people.find((p) => !p.late) || people[0];
  return !!room && !!creator && creator.sessionId === room.sessionId;
}

/** Bots a table can still take: 3 in all, and never more than the free seats. */
function botRoom(state) {
  const seated = Array.from(state.players).filter((p) => p.bot).length;
  return Math.max(0, Math.min(MAX_BOTS - seated, freeSeats(state)));
}

/** How many bots the open menu may hold: a fresh table on the home screen, the real room in the game. */
function pickCap() {
  return lobbyEl.hidden && lastState ? botRoom(lastState) : MAX_BOTS;
}

function pickedTotal() {
  let n = 0;
  for (const count of botPicks.values()) n += count;
  return n;
}

/** The picks as the wire list the server takes: one id per bot, so two Hontes are "pure" twice. */
function pickedIds() {
  const ids = [];
  for (const option of BOT_OPTIONS) {
    for (let i = 0; i < (botPicks.get(option.id) || 0); i++) ids.push(option.id);
  }
  return ids;
}

/** Bots can be added by someone at the table, before the game starts, while there is room. */
function botMenuAvailable(state) {
  if (!state || !myPlayer || state.status !== "waiting" || botRoom(state) === 0) return false;
  const hosted = P.waitingRoom(state, room && room.sessionId);
  return !hosted.hosted || hosted.iAmHost; // at a hosted table only its host seats the bots
}

function renderBotMenu(state) {
  botsButton.hidden = !botMenuAvailable(state);
  inviteButton.hidden = !(state && state.private && state.status === "waiting" && myPlayer);
  if (inviteButton.hidden && inviteDialogEl.open) inviteDialogEl.close();
  renderMailPlank(state);
  renderWaitingRoom(state);
  renderWaitingPanel(state);
  if (welcomeEl.open) {
    if (state && `${state.size}/${state.scoring}` !== welcomeTableKey) openWelcome(state); // the host set another board or scoring
    else {
      renderTableFacts(state); // a bot seated or sent away, the creator's bot-pace switch
      renderWelcomeBots(state);
    }
  }
}

let welcomeTableKey = ""; // the size and scoring the open welcome dialog was filled for

/**
 * The waiting room in the welcome dialog (P.roomSeats, P.waitingRoom): the board and scoring menus, a row per seat in
 * turn order, and START. The host's rows move, change and send away; a guest gets the same rows with every control off.
 * The TABLE plank in the header opens it, for host and guests alike, while a hosted table waits.
 */
function renderWaitingPanel(state) {
  const waiting = P.waitingRoom(state, room && room.sessionId);
  const show = waiting.hosted && !!myPlayer;
  tableButton.hidden = !show;
  welcomeRoomEl.hidden = !show;
  if (!show) return;
  const host = waiting.iAmHost;
  document.getElementById("welcome-room-note").textContent = waiting.note;

  // A "?" table has a random size no menu offers: it is shown, and goes when the host picks one.
  const extra = roomSizeEl.querySelector("option[data-extra]");
  if (extra) extra.remove();
  if (!Array.from(roomSizeEl.options).some((o) => o.value === String(state.size))) {
    const option = document.createElement("option");
    option.value = String(state.size);
    option.dataset.extra = "1";
    option.textContent = `${state.size}×${state.size} (random)`;
    roomSizeEl.append(option);
  }
  roomSizeEl.value = String(state.size);
  roomScoringEl.value = state.scoring;
  roomSizeEl.disabled = roomScoringEl.disabled = !host;
  roomStartButton.hidden = !waiting.canStart;

  const rows = P.roomSeats(state, room.sessionId);
  rebuild(roomSeatsEl, JSON.stringify([rows, host]), () => {
    for (const seat of rows) roomSeatsEl.append(roomSeatRow(seat, host));
  });
}

/** One seat of the waiting room: its colour, who sits there, and for the host the buttons that move or change it. */
function roomSeatRow(seat, host) {
  const li = document.createElement("li");
  li.dataset.color = String(seat.color);
  li.dataset.kind = seat.kind;
  li.classList.toggle("you", seat.you);
  const no = document.createElement("span");
  no.className = "seat-no";
  no.textContent = String(seat.color);
  const name = document.createElement("span");
  name.className = "seat-name";
  name.textContent = seat.kind === "open" ? "Open" : seat.name + (seat.you ? " (you)" : "") + (seat.host ? " · host" : "") + (seat.kind === "bot" ? " (bot)" : "");
  li.append(no, name);

  const button = (cls, label, aria, off, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.setAttribute("aria-label", aria);
    b.disabled = !host || off;
    b.addEventListener("click", onClick);
    return b;
  };
  const taken = seat.kind !== "open";
  const who = taken ? seat.name : "the seat";
  li.append(
    button("seat-up", "▲", `Move ${who} up the turn order`, !taken || seat.color === 1, () => room && room.send("moveSeat", { from: seat.color, to: seat.color - 1 })),
    button("seat-down", "▼", `Move ${who} down the turn order`, !taken || seat.color === 4, () => room && room.send("moveSeat", { from: seat.color, to: seat.color + 1 })),
  );
  if (seat.kind === "bot") {
    const kinds = document.createElement("select");
    kinds.className = "seat-bot";
    kinds.setAttribute("aria-label", `${seat.name}'s kind`);
    for (const option of BOT_OPTIONS) {
      const o = document.createElement("option");
      o.value = option.id;
      o.textContent = option.name;
      kinds.append(o);
    }
    kinds.value = P.botKind(seat.name) || "";
    kinds.disabled = !host;
    kinds.addEventListener("change", () => room && room.send("setBot", { color: seat.color, id: kinds.value }));
    li.append(kinds, button("seat-kick", "Send away", `Send ${seat.name} away`, false, () => room && room.send("kickBot", { color: seat.color })));
  }
  return li;
}

/**
 * A hosted table waiting for its fourth seat or for its host (P.waitingRoom): the host's START plank shows once all
 * four seats are taken, and a note in the header says what is left to do (the host) or whom the table waits for (a guest).
 */
function renderWaitingRoom(state) {
  const waiting = P.waitingRoom(state, room && room.sessionId);
  startButton.hidden = !(waiting.canStart && myPlayer);
  startNoteEl.hidden = !(waiting.hosted && waiting.note && myPlayer);
  startNoteEl.textContent = startNoteEl.hidden ? "" : waiting.note;
}

/** One row per bot, built once and then updated in place so a click never loses keyboard focus. */
function buildBotRows(listEl) {
  for (const option of BOT_OPTIONS) {
    const row = document.createElement("div");
    row.className = "bot-option";
    row.dataset.id = option.id;

    const who = document.createElement("div");
    who.className = "who";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = option.name;
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = option.kind;
    const lamps = document.createElement("span");
    lamps.className = "lamps";
    lamps.title = `Uses ${option.items === 0 ? "none" : option.items === 3 ? "all" : "some"} of the Night Market`;
    for (let i = 0; i < 3; i++) {
      const lamp = document.createElement("i");
      lamp.className = "lamp" + (i < option.items ? " lit" : "");
      lamps.appendChild(lamp);
    }
    lamps.append(` ${option.itemsLabel}`);
    who.append(name, kind, lamps);

    const desc = document.createElement("div");
    desc.className = "desc";
    desc.textContent = option.desc;

    const body = document.createElement("div");
    body.className = "body";
    body.append(who, desc);

    const stepper = document.createElement("div");
    stepper.className = "stepper";
    const minus = document.createElement("button");
    minus.type = "button";
    minus.className = "step minus";
    minus.textContent = "−";
    minus.setAttribute("aria-label", `One fewer ${option.name}`);
    minus.addEventListener("click", () => changePick(option.id, -1));
    const count = document.createElement("span");
    count.className = "count";
    const plus = document.createElement("button");
    plus.type = "button";
    plus.className = "step plus";
    plus.textContent = "+";
    plus.setAttribute("aria-label", `One more ${option.name}`);
    plus.addEventListener("click", () => changePick(option.id, 1));
    stepper.append(minus, count, plus);

    row.append(body, stepper);
    listEl.appendChild(row);
  }
}

/** Shows each bot's count and switches off what can't go further: below 0, or past the table's room. */
function updateBotRows(listEl, cap) {
  const total = pickedTotal();
  for (const row of listEl.children) {
    const count = botPicks.get(row.dataset.id) || 0;
    row.querySelector(".count").textContent = String(count);
    row.querySelector(".minus").disabled = count === 0;
    row.querySelector(".plus").disabled = total >= cap;
    row.classList.toggle("picked", count > 0);
  }
}

function changePick(id, delta) {
  if (delta > 0 && pickedTotal() >= pickCap()) return;
  const next = Math.max(0, (botPicks.get(id) || 0) + delta);
  if (next === 0) botPicks.delete(id);
  else botPicks.set(id, next);
  renderLobbyBots();
  if (lastState && welcomeEl.open) renderWelcomeBots(lastState);
}

/** Drops picks the table no longer has room for (someone else seated a bot, or a seat filled). */
function trimPicks(cap) {
  let over = pickedTotal() - cap;
  for (const option of BOT_OPTIONS.slice().reverse()) {
    while (over > 0 && (botPicks.get(option.id) || 0) > 0) {
      botPicks.set(option.id, botPicks.get(option.id) - 1);
      if (botPicks.get(option.id) === 0) botPicks.delete(option.id);
      over -= 1;
    }
  }
}

/** The home screen's menu: bots to bring along before there is a room at all. */
/**
 * The home screen's picks are made on the lobby board (lobbyBoard.js, through
 * changePick); `botPicks` is the model, and the play button's label says what
 * joining will do. A lobby without that board (its markup still shows the
 * #lobby-bots list) gets the list of steppers instead, kept in step here.
 */
function renderLobbyBots() {
  const list = document.getElementById("lobby-bot-list");
  if (list && !list.closest("[hidden]")) {
    if (!list.firstChild) buildBotRows(list);
    updateBotRows(list, MAX_BOTS);
  }
  const n = pickedTotal();
  const size = boardSize === 13 ? "" : boardSize === RANDOM_SIZE ? " · random size" : ` · ${boardSize}×${boardSize}`; // 13x13 is the table everyone knows
  const waiting = n === 0 && waitingAtPick() ? ` · ${waitingAtPick()} waiting` : ""; // bots mean a table of your own
  const slow = pacePick === "correspondence"; // the turtle on the lobby board
  const play = slow ? "Play by correspondence" : "Play online";
  joinButton.textContent = (n === 0 ? play : `${slow ? play : "Play"} with ${n} bot${n === 1 ? "" : "s"}`) + size + waiting;
  // An invitation, or the key on the lobby board (tasks/2026-11-28_lobby_modes), say what Play does instead.
  const priv = slow ? "Open a private correspondence table" : "Open a private table";
  if (inviteOpen()) joinButton.textContent = "Join your invitation";
  else if (privatePick) joinButton.textContent = (n === 0 ? priv : `${priv} with ${n} bot${n === 1 ? "" : "s"}`) + size;
}

function renderWelcomeBots(state) {
  const show = botMenuAvailable(state);
  welcomeBotsEl.hidden = !show;
  if (!show) {
    // On the home screen (no room yet) the picks belong to the lobby board: keep them.
    if (state) botPicks.clear();
    return;
  }
  if (!welcomeBotListEl.firstChild) buildBotRows(welcomeBotListEl);

  const room = botRoom(state);
  trimPicks(room);
  updateBotRows(welcomeBotListEl, room);

  welcomeBotsIntroEl.textContent =
    `${state.players.length} of ${BOT_SEATS} seats are taken. Add up to ${room} bot${room === 1 ? "" : "s"}, ` +
    `in any mix: even ${room === 1 ? "one" : room === 2 ? "two" : "three"} of the same kind. ` +
    `All six read ahead before a stone. They differ in how much of the Night Market they use:`;

  const n = pickedTotal();
  welcomeBotsAddButton.disabled = n === 0;
  welcomeBotsAddButton.textContent = n === 0 ? "Seat bots" : `Seat ${n} bot${n === 1 ? "" : "s"}`;
  const left = freeSeats(state) - n;
  welcomeBotsNoteEl.textContent =
    n === 0 ? "" :
    left === 0 ? (state.hasHost ? "Then press Start, in the header, when you are ready." : "The game starts as soon as they sit down.") :
    `${left === 1 ? "1 seat stays" : `${left} seats stay`} open for other players.`;
}

function seatPickedBots() {
  if (!room || !lastState || pickedTotal() === 0) return;
  const ids = pickedIds();
  closeWelcomeOnStart = ids.length >= freeSeats(lastState);
  room.send("addBots", { ids });
  botPicks.clear();
  renderWelcomeBots(lastState);
}

renderLobbyBots();
pollTables();

function overlayKey(o) {
  return `${o.kind}:${o.x},${o.y}`;
}

/**
 * Start the 10-second cloudburst for the storm in `state`. The server picked
 * the strike points (board indices) when it rolled a 6; the client only plays
 * them out, one bolt at a time, and lights each fire as its bolt lands.
 */
function startStorm(state) {
  const size = state.size;
  // Every bolt (up to 11 on 25x25); a server from before the bigger boards sends only the first three.
  const bolts = state.storm.bolts && state.storm.bolts.length ? Array.from(state.storm.bolts) : [state.storm.strike0, state.storm.strike1, state.storm.strike2];
  const indices = bolts.slice(0, Math.max(0, state.storm.strikes)).filter((i) => i >= 0 && i < size * size);
  storm = {
    start: clock(),
    seq: state.storm.seq,
    strikes: indices.map((i) => ({ x: i % size, y: Math.floor(i / size) })),
  };
  showNotice("Thunder overhead -- lightning is coming down on the board.");
}

function renderStatus(state, players) {
  const statusLabel = {
    waiting: P.waitingRoom(state, room && room.sessionId).note || `Waiting for players (${players.length}/4)...`,
    playing: state.passes > 0 ? `Game in progress · ${state.passes}/${players.length} passed` : "Game in progress",
    finished: "Game finished",
  }[state.status] || state.status;
  roomStatusEl.textContent = statusLabel;
  renderHeader(state, players);

  if (state.status !== "playing") {
    turnIndicatorEl.textContent = "";
    turnIndicatorEl.classList.remove("my-turn");
    return;
  }
  const current = players[state.turnIndex];
  turnIndicatorEl.textContent = isMyTurn ? "Your turn" : current && openSeat(current) ? "Waiting for a new player" : `${current ? current.name : "?"}'s turn`;
  turnIndicatorEl.classList.toggle("my-turn", isMyTurn);
}

/**
 * The storm forecast's words, in the sky row: the sky's name for the room's synced odds of the
 * next roll (rules/storm.ts), calmer to wilder as calm rolls pile up. The pictures are the sky
 * itself (drawSky) and the garland (garlandView); the numbers are in the title.
 */
function renderWeather(state) {
  if (P.isPureGo(state.size)) return weatherEl.replaceChildren(); // no storms at this table
  const s = state.storm;
  const turnsToRoll = s.every > 0 ? s.every - (state.turnCount % s.every) : 0;
  const sky = G.stormSkyOf((Number(s.chance) || 0) / 100);
  const words =
    state.status === "playing"
      ? `Storm: ${sky.name}. ${s.chance}% chance the next roll brings one; next roll in ${turnsToRoll} turn${turnsToRoll === 1 ? "" : "s"}.`
      : `Storm: ${sky.name}. Rolled every ${s.every} turns, ${s.chance}% chance.`;
  rebuild(weatherEl, JSON.stringify([sky.id, s.every, turnsToRoll, state.status]), () => {
    const meter = document.createElement("div");
    meter.className = `meter sky-${sky.id}`;
    meter.title = words;
    meter.setAttribute("role", "img");
    meter.setAttribute("aria-label", words);
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = "Storm";
    const word = document.createElement("span");
    word.className = "level";
    word.textContent = sky.name;
    meter.append(label, word);
    weatherEl.append(meter);
  });
}

/** The garland as the scene draws it: a lantern a turn between rolls, lit for the turns left. None with storms off. */
function garlandView(state) {
  if (!state || !(state.storm.every > 0)) return undefined;
  const every = state.storm.every;
  return { every, left: state.status === "playing" ? every - (state.turnCount % every) : every };
}

let skyImage = null; // the sky row's pixels, as wide as the scene
let lastSkyKey = null;
/** The sky row: the forecast's sky in its two frames, redrawn only when the picture changes. */
function drawSky(now, reduced) {
  if (!lastState || !skyImage) return;
  const sky = G.stormSkyOf((Number(lastState.storm.chance) || 0) / 100);
  const f = reduced ? 0 : Math.floor(now / (sky.beat / 2)) & 1;
  const key = `${scene.width}:${sky.id}:${f}`;
  if (key === lastSkyKey) return;
  lastSkyKey = key;
  G.skyBand(scene.width, sky.id, f).toRGBA(skyImage.data);
  skyEl.getContext("2d").putImageData(skyImage, 0, 0);
}


/** The Pass button lives for as long as the game is on; Results appears once it is over. */
function renderPass(state) {
  passButton.hidden = state.status !== "playing";
  passButton.disabled = !isMyTurn;
  passButton.title =
    `Skip your turn without placing a stone. When all ${state.players.length} players pass in a row, ` +
    `the game ends and is scored.`;
  resultButton.hidden = state.status !== "finished";
}

const ORDINALS = ["1st", "2nd", "3rd", "4th"];

/** The final scores: one row per player, best first, with both of their totals. */
function openResult(state) {
  const players = Array.from(state.players).sort((a, b) => a.place - b.place || a.color - b.color);
  const winners = players.filter((p) => p.place === 1);
  document.getElementById("result-summary").textContent = winners.length
    ? `${winners.map((p) => p.name).join(", ")} ${winners.length === 1 ? "wins" : "share first place"} ` +
      `with ${winners[0].finalScore}.`
    : "";

  const mode = state.scoring || "gocalypse";
  const dead = state.deadStones ? Array.from(state.deadStones).length : 0;
  document.getElementById("result-scoring").textContent =
    `Counted the ${SCORING_NAME[mode]} way` +
    (mode === "gocalypse" ? ": whatever stood at the end was alive." : `: ${dead} dead stone${dead === 1 ? "" : "s"} taken off.`);
  renderFacts(document.getElementById("result-hint"), resultFacts(mode, dead, state.size));

  const table = document.getElementById("result-table");
  table.replaceChildren();

  const head = document.createElement("div");
  head.className = "result-row head";
  for (const label of ["Place", "Player", "Left click", "Right click", "Score"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    head.appendChild(cell);
  }
  table.appendChild(head);

  for (const player of players) {
    const [baseName, patternName] = LOOK_NAMES[player.color] || LOOK_NAMES[1];
    const row = document.createElement("div");
    row.className = "result-row" + (player.place === 1 ? " winner" : "");

    const place = document.createElement("span");
    place.textContent = ORDINALS[player.place - 1] || `${player.place}th`;

    const who = document.createElement("span");
    who.className = "who";
    const swatches = document.createElement("span");
    swatches.className = "swatch-pair";
    swatches.append(stoneImg(player.color), stoneImg(player.color + 4));
    const name = document.createElement("span");
    name.className = "name";
    name.textContent =
      player.name + (room && player.sessionId === room.sessionId ? " (you)" : player.bot ? " (bot)" : outsideBot(player) ? " (outside bot)" : "");
    // Stones of a colour the player holds that it captured: gone, but no prisoners. A
    // server from before that rule sends no count (undefined), and says nothing.
    if (player.smothered > 0) {
      const named = document.createElement("span");
      named.className = "name-col";
      const note = document.createElement("span");
      note.className = "side-breakdown";
      note.textContent = `${player.smothered} smothered (0 points)`;
      named.append(name, note);
      who.append(swatches, named);
    } else {
      who.append(swatches, name);
    }

    // One total: the colour's territory plus the prisoners this player took with it,
    // but never more prisoners than territory, except on a 9x9 Japanese table (countedPrisoners in
    // server/src/rules/endgame.ts). The server sends how many counted; a server
    // from before the cap sends nothing and counted them all, and Pages ships this
    // client before the server is deployed, so its count is the one shown. The
    // lower of the two totals is the score; the higher one is only the tie-break.
    // Spelled out on its own line (not "10+2") so it's clear at a glance which
    // number is captured stones and which is territory.
    const side = (label, territory, prisoners, sent) => {
      const counted = typeof sent === "number" ? sent : prisoners;
      const total = territory + counted;
      const cell = document.createElement("span");
      cell.className = "side" + (total === player.finalScore ? " low" : "");
      const totalLine = document.createElement("span");
      totalLine.className = "side-total";
      totalLine.textContent = `${label} ${total}`;
      cell.appendChild(totalLine);
      if (mode === "chinese" || prisoners > 0) {
        const breakdown = document.createElement("span");
        breakdown.className = "side-breakdown";
        breakdown.textContent =
          mode === "chinese" ? `${territory} territory + ${counted} stones`
          : counted < prisoners
            ? `${territory} territory + ${counted} of ${prisoners} captured`
            : `${territory} territory + ${prisoners} captured`;
        cell.appendChild(breakdown);
      }
      cell.title = mode === "chinese" ? `${territory} territory + ${counted} stones on the board` :
        `${territory} territory + ${prisoners} prisoner${prisoners === 1 ? "" : "s"}` +
        (counted < prisoners ? `, of which only ${counted} count: never more prisoners than territory` : "");
      return cell;
    };

    const score = document.createElement("span");
    score.className = "final";
    score.textContent = String(player.finalScore);

    row.append(
      place,
      who,
      side(baseName, player.baseTerritory, player.basePrisoners, player.baseCounted),
      side(patternName, player.patternTerritory, player.patternPrisoners, player.patternCounted),
      score
    );
    table.appendChild(row);
  }

  renderResultTerritory(state);

  if (!resultEl.open) resultEl.showModal();
  sizeResult();
}

/**
 * How this table counted, under the scores: a picture and a short line per rule (the pictures
 * of How to play's Scoring chapter, whose scoringFacts tells the same rules at length).
 */
function resultFacts(mode, dead, size) {
  const taken = dead ? `${dead} taken off, faded on the board.` : "None this game.";
  const own = ["otherKill", "Your own colours", "Stones of a colour you hold that you capture are smothered: off the board, but no prisoners."];
  return [
    ["lowerScore", "Your score", "The lower of your two totals. The higher one only breaks ties."],
    ...{
      gocalypse: [
        ["territory", "Territory", "Shared with anyone who also holds that colour."],
        ["prisoners", "Prisoners", "Yours alone, and never more prisoners than territory: with 4 points of ground, at most 4 count."],
        own,
      ],
      japanese: [
        ["territory", "Territory", "Shared with anyone who also holds that colour."],
        capsPrisoners(mode, size)
          ? ["prisoners", "Prisoners", "Yours alone, and never more prisoners than territory: with 4 points of ground, at most 4 count."]
          : ["prisoners", "Prisoners", "Yours alone, every one of them: on 9x9 there is no cap."],
        ["deadStone", "Dead stones", `${taken} Split evenly between the two players holding the colour around them, rounded down.`],
        own,
      ],
      chinese: [
        ["territory", "Territory and stones", "Ground and stones on the board, shared with anyone who also holds that colour."],
        ["prisoners", "Prisoners", "Stones on the board count instead: prisoners don't count."],
        ["deadStone", "Dead stones", `${taken} Their points become ground.`],
      ],
    }[mode],
  ];
}

/**
 * Results never scrolls. The board stands as tall as the scores and rules beside it, whatever
 * its size (9x9 or 19x19: the same square, so the window is as wide for both); a window too
 * big for the page is scaled down whole (zoom), text and all.
 */
function sizeResult() {
  if (!resultEl.open) return;
  const img = resultEl.querySelector("#result-territory img");
  const main = resultEl.querySelector(".result-main");
  resultEl.classList.add("fitted"); // the limits of style.css are off: measured and kept here
  resultEl.style.zoom = "";
  const roomW = window.innerWidth * 0.96, roomH = window.innerHeight * 0.94;
  const fits = () => resultEl.offsetWidth <= roomW && resultEl.offsetHeight <= roomH;
  // The caption comes off the height of the scores; what is left is the board's side, in whole
  // device pixels (the frame is inside the side: border-box).
  const square = () => {
    if (!img) return;
    const dpr = window.devicePixelRatio || 1;
    const side = Math.floor((main.offsetHeight - (img.parentElement.offsetHeight - img.offsetHeight)) * dpr) / dpr;
    if (side > 0) resultEl.style.setProperty("--board-side", `${side}px`);
    else resultEl.style.removeProperty("--board-side");
  };
  square();
  if (fits()) return;
  const z = Math.min(roomW / resultEl.offsetWidth, roomH / resultEl.offsetHeight);
  resultEl.style.zoom = String(Math.floor(z * 1000) / 1000);
  square(); // scaled down, the lines of the scores can break a little differently: measured once more
}
window.addEventListener("resize", sizeResult);

// rules/endgame.ts SIDE_CODE (sent as GoState.territoryOwner): 0 none,
// 1 black, 2 white, 3 gray, 4 transparent -- mapped here to a board code sharing
// that look, so G.stoneSprite can draw it.
const TERRITORY_LOOK_CODE = { 1: 1, 2: 2, 3: 5, 4: 7 };

/**
 * A small board diagram beside the score table, marking which points settled as
 * whose territory, all four colours on the one board. A full-size square is the
 * real stone at that point (so twins and driftwood look like themselves); a
 * small dot is an owner mark on an empty point that colour walled in; a stone
 * judged dead is see-through, as on the final board.
 *
 * Needs a server new enough to send territoryOwner; an older one leaves it
 * undefined or empty (see the deploy-skew gotcha in state.md), so this just
 * skips the diagram rather than showing "undefined".
 */
function renderResultTerritory(state) {
  const container = document.getElementById("result-territory");
  container.replaceChildren();
  const drawn = !!(state.territoryOwner && state.territoryOwner.length);
  container.parentElement.classList.toggle("no-board", !drawn);
  if (!drawn) return;

  const board = visibleBoard(state); // the true board: the game is over
  const dead = state.deadStones ? Array.from(state.deadStones) : [];
  for (const [label, owners] of [["Territory", Array.from(state.territoryOwner)]]) {
    const wrap = document.createElement("div");
    wrap.className = "territory-board";
    const caption = document.createElement("div");
    caption.className = "territory-label";
    caption.textContent = label;
    const canvas = territoryBoardCanvas(board, state.size, owners, dead);
    const img = document.createElement("img");
    img.className = "px";
    img.alt = label;
    img.src = canvas.toDataURL();
    img.width = canvas.width * 2;
    img.height = canvas.height * 2;
    img.style.width = `var(--board-side, calc(${canvas.width} * var(--px)))`; // --board-side: sizeResult
    img.style.height = `var(--board-side, calc(${canvas.height} * var(--px)))`;
    wrap.append(caption, img);
    container.appendChild(wrap);
  }
}

/** One point per cell: the real stone if occupied (see-through if judged dead), else a small owner mark if the point settled as territory. */
function territoryBoardCanvas(board, size, owners, dead = []) {
  const gone = new Set(dead);
  const cell = 9; // stones draw at "icon" size (9x9); territory marks ("mini", 7x7) sit centered in the same cell
  const w = size * cell, h = size * cell;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(w, h);
  const [ar, ag, ab] = G.PALETTE_RGB[G.INDEX.A]; // kaya amber background
  for (let i = 0; i < w * h; i++) {
    img.data[i * 4] = ar;
    img.data[i * 4 + 1] = ag;
    img.data[i * 4 + 2] = ab;
    img.data[i * 4 + 3] = 255;
  }
  // Bounds-checked per pixel: driftwood's sprite is wider than a cell, and this
  // keeps it from corrupting neighbouring rows instead of just spilling over them.
  const blit = (spr, ox, oy, coverage = 1) => {
    if (!spr) return;
    const dx = ox + ((cell - spr.w) >> 1), dy = oy + ((cell - spr.h) >> 1);
    for (let y = 0; y < spr.h; y++) {
      const py = dy + y;
      if (py < 0 || py >= h) continue;
      for (let x = 0; x < spr.w; x++) {
        const px = dx + x;
        if (px < 0 || px >= w) continue;
        const v = spr.px[y * spr.w + x];
        if (v === G.TRANSPARENT || !G.ditherOn(px, py, coverage)) continue;
        const [r, g, b] = G.PALETTE_RGB[v];
        const di = (py * w + px) * 4;
        img.data[di] = r;
        img.data[di + 1] = g;
        img.data[di + 2] = b;
        img.data[di + 3] = 255;
      }
    }
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const code = board[idx];
      if (code) blit(G.pieceSprite(code, "icon"), x * cell, y * cell, gone.has(idx) ? 0.5 : 1);
      else if (owners[idx]) blit(G.stoneSprite(TERRITORY_LOOK_CODE[owners[idx]], "mini"), x * cell, y * cell);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function marketItem(id) {
  if (isHaikuCard(id)) return haikuItem(id);
  return lastState ? Array.from(lastState.market).find((m) => m.id === id) : null;
}

// ---- sidebar ------------------------------------------------------------------------

const spriteUrlCache = new Map();

/** A palette sprite as a PNG data URL (transparent where the sprite is). */
function spriteUrl(key, spr) {
  if (!spr) return "";
  if (spriteUrlCache.has(key)) return spriteUrlCache.get(key);
  const c = document.createElement("canvas");
  c.width = spr.w;
  c.height = spr.h;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(spr.w, spr.h);
  for (let i = 0; i < spr.px.length; i++) {
    const v = spr.px[i];
    if (v === G.TRANSPARENT) continue;
    const [r, g, b] = G.PALETTE_RGB[v];
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const url = c.toDataURL();
  spriteUrlCache.set(key, url);
  return url;
}

/**
 * A sprite as an <img> at `scale` / 2 art pixels per sprite pixel: scale 2 draws
 * one sprite pixel as one art pixel, whole device pixels at any k.
 */
function spriteImg(key, spr, scale) {
  const img = document.createElement("img");
  img.className = "px";
  img.alt = "";
  img.src = spriteUrl(key, spr);
  img.width = spr.w * scale;
  img.height = spr.h * scale;
  img.style.width = `calc(${(spr.w * scale) / 2} * var(--px))`;
  img.style.height = `calc(${(spr.h * scale) / 2} * var(--px))`;
  return img;
}

/** A sprite as an <img>, one sprite pixel to one art pixel. */
function artImg(key, spr) {
  return spriteImg(key, spr, 2);
}

function fireflies(amount) {
  const span = document.createElement("span");
  span.className = "ff";
  span.append(spriteImg("firefly", G.SPRITES.fireflyIcon, 2), document.createTextNode(String(amount)));
  return span;
}

/** Rebuild an element only when what it shows changed (keeps buttons stable under the cursor); true if it did. */
function rebuild(el, signature, build) {
  if (el.dataset.sig === signature) return false;
  el.dataset.sig = signature;
  el.replaceChildren();
  build();
  return true;
}

function renderSidebar(state) {
  renderPlayers(state);
  renderMarket(state);
  renderHand(state); // after the market: a card just bought flies out of its stall
}

// An island's row (style.css .player-row), in art px from the top left of the island's
// kaya, inside its frame (pixelScene.js ISLAND_W x ISLAND_H less the frame: 122 x 38):
// the Kaya scorebook's grid edge to edge, a line down every 18 px through the digit and
// each stone, and a line across the name's row and across the stones' row.
const ISLAND_GRID = { cols: [8, 26, 44, 62, 80, 98, 116], rows: [7, 26] };
const NAME_PLATE_MAX = 117; // art px: the name's plate, across the island's first line
const NAME_PLATE_KATA = 92; // and where the seat's Kata stands at the line's end: up to a pixel before it

/** A word in the small pixel font, cream (it sits on ink): the letters of a last-turn chip or tag. */
function lastWord(text) {
  const img = spriteImg(`chip_C_${text}`, G.textSprite(G.FONT_SMALL, text, G.INDEX.C), 2);
  img.alt = "";
  return img;
}

/**
 * A seat's last turn as a note on its island (P.lastTurn): its word, and after a move whose stone's colour is
 * not shown the ring with the stones it took. A chip rides at the end of the name plate; a tag hangs under the island.
 */
function lastNote(player, last) {
  const el = document.createElement("span");
  el.className = last.place === "under" ? "last-tag under" : "last";
  el.dataset.text = last.text;
  el.title = `${player.name} ${last.speak}`;
  el.setAttribute("aria-label", el.title);
  el.append(lastWord(last.text));
  if (last.took) {
    const ring = G.SPRITES.capturedIcon;
    el.append(artImg("capturedIcon_cream", { ...ring, px: ring.px.map((v) => (v === G.INDEX.K ? G.INDEX.C : v)) }), lastWord(String(last.took)));
  }
  return el;
}

/** A line of an island's grid: down at `pos` art px from its left, or across at `pos` from its top. */
function playerGridLine(dir, pos) {
  const line = document.createElement("i");
  line.className = dir;
  line.style[dir === "v" ? "left" : "top"] = `calc(${pos} * var(--px))`;
  return line;
}

/**
 * The players on the landing (the Kaya scorebook, one island a seat in turn order,
 * left of the deck): each seat's row laid over its island's kaya, the grid under
 * everything. On the first line the name, on a plate of the row's colour; on the
 * second the turn-order digit (its place, once the game is over), both of its
 * stones at board size, so black, white, gray and see-through read at a glance,
 * the stones it has captured (its final score at the end); and at the row's right end,
 * on the middle of the grid's last box, its Kata, small: rivals may look. The ember marks my seat and (B) a bot's; the seat whose turn it
 * is (the winners, at the end) is lit. No fireflies: the board
 * shows mine, and the others' are their own business until the game ends.
 */
function renderPlayers(state) {
  const players = Array.from(state.players);
  const me = room ? room.sessionId : null;
  const layout = scene ? scene.layout : P.computeLayout(state.size || 13);
  const sig = JSON.stringify([
    state.turnIndex, state.status, me, layout.size, state.size, state.turnCount < state.kickUntil,
    players.map((p) => [p.sessionId, p.name, p.color, p.connected, p.bot, p.passed, p.score, p.finalScore, p.place, hasStoneCard(p), Array.from(p.card).join(""),
      p.captures ? Array.from(p.captures).join() : null, p.lastKind, p.lastX, p.lastY, p.lastTook, p.lastStone, p.lastItem, p.late]),
  ]);
  const marketNames = new Map(Array.from(state.market || [], (m) => [m.id, m.name]));
  const rebuilt = rebuild(playersEl, sig, () => {
    const finished = state.status === "finished";

    // Listed by color, which is also the turn order (the synced array is join order).
    const seats = players.map((player, index) => ({ player, index })).sort((a, b) => a.player.color - b.player.color);
    shownSeats = seats.map((s) => s.player);
    seats.forEach(({ player, index }, n) => {
      const away = !finished && !player.connected;
      const row = document.createElement("div");
      row.className = "player-row";
      const isl = layout.islands[n];
      if (isl) Object.assign(row.style, { left: `calc(${isl.x + isl.frame} * var(--px))`, top: `calc(${isl.y + isl.frame} * var(--px))` });
      const grid = document.createElement("div");
      grid.className = "grid";
      grid.setAttribute("aria-hidden", "true");
      for (const x of ISLAND_GRID.cols) grid.append(playerGridLine("v", x));
      for (const y of ISLAND_GRID.rows) grid.append(playerGridLine("h", y));
      row.append(grid);
      row.classList.toggle("current", finished ? player.place === 1 : state.status === "playing" && index === state.turnIndex);
      row.classList.toggle("faded", away || openSeat(player) || (state.status === "playing" && player.passed));

      const digit = finished ? player.place : n + 1;
      // Two art px a pixel: 6 wide, so it sits half a pixel right of the line's middle.
      const coord = spriteImg(`small_K_${digit}`, G.textSprite(G.FONT_SMALL, String(digit), G.INDEX.K), 4);
      coord.classList.add("coord");
      coord.alt = coord.title = `${finished ? "Place: " : "Plays "}${ORDINALS[digit - 1] || digit}`;
      const coordPlate = document.createElement("span");
      coordPlate.className = "coord-plate";
      coordPlate.append(coord);

      const [baseName, otherName] = LOOK_NAMES[player.color] || LOOK_NAMES[1];
      const stones = document.createElement("span");
      stones.className = "stones";
      stones.title = `Left click: ${baseName}\nRight click: ${otherName}`;
      let base = stoneImg(player.color), other = stoneImg(player.color + 4);
      base.alt = `${baseName} stone`;
      other.alt = `${otherName} stone`;
      // What the seat did on its latest turn (P.lastTurn): a stone's point is written inside the stone it was
      // played with, and the stones it took ride on that stone's corner; a pass or an item are words (below).
      const last = finished ? null : P.lastTurn(player, state.size || 13, (id) => marketNames.get(id));
      if (last && last.place === "stone") {
        const second = last.stone === "pattern";
        const code = second ? player.color + 4 : player.color;
        const marked = spriteImg(`stone_text_${code}_${last.text}`, G.stoneWithText(code, last.text), 2);
        marked.alt = `${second ? otherName : baseName} stone, ${player.name} ${last.speak}`;
        marked.dataset.last = last.text;
        if (second) other = marked;
        else base = marked;
      }
      stones.append(base, other);
      if (last && last.place === "stone" && last.took) {
        const badge = document.createElement("span");
        badge.className = "cap-badge";
        badge.dataset.took = String(last.took);
        badge.title = `captured ${last.took}`;
        badge.style.left = `calc(${(last.stone === "pattern" ? 18 : 0) + 10} * var(--px))`;
        badge.append(lastWord(String(last.took)));
        stones.append(badge);
      }

      const plate = document.createElement("span");
      plate.className = "plate";
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = player.name;
      plate.append(name);
      if (player.bot) {
        const bot = document.createElement("span");
        bot.className = "bot";
        bot.title = "Bot";
        bot.textContent = "(B)";
        plate.append(bot);
      } else if (outsideBot(player)) {
        const bot = document.createElement("span");
        bot.className = "bot outside";
        bot.title = `Outside bot: ${player.name} plays this seat over the API`;
        bot.setAttribute("aria-label", "Outside bot");
        bot.textContent = "(API)";
        plate.append(bot);
      }
      if (canKick(state, player)) {
        const kick = document.createElement("button");
        kick.type = "button";
        kick.className = "kick";
        kick.textContent = "Kick";
        const then = state.status === "waiting" ? "the seat is free again" : "the seat opens up for a new player";
        kick.title = `Send ${player.name} away: ${then}${outsideBot(player) ? ", and it cannot sit down at this table again" : ""}`;
        kick.setAttribute("aria-label", `Kick ${player.name}`);
        kick.addEventListener("click", () => room && room.send("kickOutside", { color: player.color }));
        plate.append(kick);
      }
      if (me && player.sessionId === me) {
        const you = artImg("emberBig_1", G.ANIMS.emberBig.frames[1]);
        you.classList.add("you");
        you.alt = you.title = "You";
        plate.append(you);
      }
      if (away) {
        const stamp = document.createElement("span");
        stamp.className = "stamp";
        stamp.title = "Away: not connected";
        const word = artImg("big_K_AWAY", G.textSprite(G.FONT_BIG, "AWAY", G.INDEX.K));
        word.alt = "Away";
        stamp.append(word);
        plate.append(stamp);
      }
      const word = last && last.place !== "stone" ? lastNote(player, last) : null;
      if (word && last.place === "chip") plate.append(word);
      row.append(coordPlate, stones, plate);

      if (!finished) {
        const capt = document.createElement("span");
        capt.className = "capt";
        capt.title = "Stones captured";
        capt.append(artImg("capturedIcon", G.SPRITES.capturedIcon));
        row.append(capt);
      }
      // The count in the big pixel font at two art px a pixel, centred on the grid's fifth line down.
      const value = finished ? player.finalScore : player.score;
      const count = document.createElement("span");
      count.className = "count";
      count.dataset.color = String(player.color);
      count.tabIndex = 0; // its tip (showCaptureTip) on keyboard focus too
      count.setAttribute("role", "img");
      count.setAttribute("aria-label", finished ? `Final score ${value}` : `${value} stones captured`);
      count.title = finished ? "Final score: the lower of this player's two totals" : "Stones captured";
      let width = 2 * 2; // the plate's padding
      for (const d of String(value)) {
        const spr = G.textSprite(G.FONT_BIG, d, G.INDEX.K);
        count.append(spriteImg(`big_K_${d}`, spr, 4));
        width += 2 * spr.w + (width > 4 ? 2 : 0);
      }
      count.style.left = `calc(${Math.round(ISLAND_GRID.cols[4] + 0.5 - width / 2)} * var(--px))`;
      row.append(count);

      if (hasStoneCard(player)) {
        const cells = Array.from(player.card);
        const mini = artImg(`card_grid_small_${player.color}_${cells.join("")}`, G.cardGridSmall(cells, player.color));
        mini.classList.add("card-mini");
        mini.alt = mini.title = `${KATA_NAME}: ${cardStones(cells)} of ${CARD_CELLS} stones`;
        const kata = document.createElement("span");
        kata.className = "kata";
        kata.append(mini);
        row.append(kata);
        row.classList.add("has-kata");
      }
      if (word && last.place === "under") row.append(word);
      playersEl.appendChild(row);
    });
  });
  if (rebuilt) {
    fitPlayerNames();
    // An open tip follows its seat's new count, with the new numbers.
    const count = captureTipSeat && playersEl.querySelector(`.count[data-color="${captureTipSeat}"]`);
    if (count) showCaptureTip(count);
    else hideCaptureTip();
  }
}

let shownSeats = []; // the players renderPlayers last drew, in turn order: the tip reads them
let captureTipSeat = 0; // the color whose captures tip is open; 0 when none is

// Mirrors server/src/rules/goRules.ts: PlayerState.captures holds codes 1..8 at code - 1, then these two.
const CAPTURES_GREY = 8;
const CAPTURES_UNSEEN = 9;
// The board codes of each look (LOOK_NAMES): a colour is the same stone whoever's it is.
const CAPTURE_LOOKS = [["black", [1, 3]], ["white", [2, 4]], ["gray", [5, 6]], ["transparent", [7, 8]]];

/**
 * A seat's captured stones by colour, in a tip beside the seat's island while the
 * pointer rests on its count (or it has keyboard focus): a line for each colour
 * it took, whoever's stones they were, its stone with its count, then those
 * taken in the storm's grey and those taken unseen in a mist -- the server
 * books them by what everyone could see (findings B5). A server from before
 * the split sends no captures: the tip gives the total alone.
 */
function showCaptureTip(count) {
  hideCaptureTip();
  const player = shownSeats.find((p) => p.color === +count.dataset.color);
  if (!player || !count.isConnected) return;
  captureTipSeat = player.color;
  const tip = document.createElement("div");
  tip.className = "capture-tip";
  tip.id = "capture-tip";
  tip.setAttribute("role", "tooltip");
  const head = document.createElement("b");
  const taken = player.captures ? Array.from(player.captures) : null;
  const total = player.score; // the split adds up to it
  head.textContent = total ? `${player.name}: ${total} stone${total === 1 ? "" : "s"} captured` : player.name;
  tip.append(head);
  const line = (cls, imgs, counts, label) => {
    const el = document.createElement("div");
    el.className = cls;
    imgs.forEach((img, i) => {
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = String(counts[i]);
      el.append(img, n);
    });
    const name = document.createElement("span");
    name.className = "label";
    name.textContent = label;
    el.append(name);
    tip.append(el);
    return el;
  };
  if (!total) tip.append("Nothing captured yet");
  else if (taken) {
    for (const [look, codes] of CAPTURE_LOOKS) {
      const n = codes.reduce((sum, code) => sum + (taken[code - 1] || 0), 0);
      if (!n) continue;
      const stone = stoneImg(codes[0]);
      stone.alt = `${look} stone`;
      line("look", [stone], [n], look).dataset.look = look;
    }
    if (taken[CAPTURES_GREY]) {
      const grey = stoneImg(G.GREY_STONE);
      grey.alt = "grey stone";
      line("storm", [grey], [taken[CAPTURES_GREY]], "in the storm's grey");
    }
    if (taken[CAPTURES_UNSEEN]) {
      const mist = artImg("pu_mist", G.powerupIcon("mist"));
      mist.alt = "mist";
      line("unseen", [mist], [taken[CAPTURES_UNSEEN]], "unseen, in a mist");
    }
  }
  document.body.appendChild(tip);
  count.setAttribute("aria-describedby", tip.id);
  // Beside the seat's island, over the channel and the deck's edge; never off the stage.
  const r = count.getBoundingClientRect(), stage = gameEl.getBoundingClientRect();
  const isle = count.closest(".player-row").getBoundingClientRect();
  const gap = 6, margin = 8;
  const top = Math.max(margin, Math.min(r.top + r.height / 2 - tip.offsetHeight / 2, window.innerHeight - margin - tip.offsetHeight));
  Object.assign(tip.style, { left: `${Math.max(margin, Math.min(isle.right + gap, stage.right - gap - tip.offsetWidth))}px`, top: `${top}px` });
}

function hideCaptureTip() {
  captureTipSeat = 0;
  for (const el of document.querySelectorAll(".capture-tip")) el.remove();
  for (const el of playersEl.querySelectorAll(".count[aria-describedby]")) el.removeAttribute("aria-describedby");
}

// On the whole page, not just the panel: the panel is drawn again every turn, and a
// count swapped out under a resting pointer sends no pointerout of its own.
document.addEventListener("pointerover", (e) => {
  if (e.pointerType === "touch") return;
  const count = e.target.closest && e.target.closest("#players .count");
  if (count) {
    if (+count.dataset.color !== captureTipSeat) showCaptureTip(count);
  } else if (captureTipSeat) hideCaptureTip();
});
playersEl.addEventListener("pointerout", (e) => {
  const count = e.target.closest(".count");
  if (count && !count.contains(e.relatedTarget)) hideCaptureTip();
});
playersEl.addEventListener("focusin", (e) => {
  const count = e.target.closest(".count");
  if (count && count.matches(":focus-visible")) showCaptureTip(count);
});
playersEl.addEventListener("focusout", hideCaptureTip);

/**
 * A name too long for its plate shrinks (--fit) until the plate fits the island's
 * first line, so every name stays on one line: 24 code points at most
 * (server/src/util/usernames.ts). Where the seat's Kata stands at the line's end the
 * plate ends before it; a name that cannot shrink that far (the longest ones beside an
 * AWAY stamp) takes the whole line instead, over the Kata's corner (.wide-name). Again
 * on every resize: below 11 device px the font stops shrinking (--min-font) and the
 * plate cuts the name short instead.
 */
function fitPlayerNames() {
  for (const row of playersEl.querySelectorAll(".player-row")) {
    row.classList.remove("wide-name");
    if (fitPlayerName(row, NAME_PLATE_MAX) || !row.classList.contains("has-kata")) continue;
    row.classList.add("wide-name");
    fitPlayerName(row, NAME_PLATE_MAX);
  }
}

/** Shrinks a row's name until its plate is `max` art px wide at most (less before a Kata); true when the whole name shows. */
function fitPlayerName(row, max) {
  const narrow = row.classList.contains("has-kata") && !row.classList.contains("wide-name");
  const limit = (narrow ? NAME_PLATE_KATA : max) * artPx();
  row.style.removeProperty("--fit");
  const plate = row.querySelector(".plate"), name = plate.querySelector(".name"), bot = plate.querySelector(".bot");
  if (name.scrollWidth <= name.clientWidth) return true;
  const botW = bot ? bot.getBoundingClientRect().width : 0;
  const rest = plate.getBoundingClientRect().width - name.getBoundingClientRect().width - botW;
  let fit = Math.floor(((limit - rest) / (name.scrollWidth + botW)) * 100) / 100;
  row.style.setProperty("--fit", String(fit));
  for (let tries = 0; tries < 10 && name.scrollWidth > name.clientWidth; tries++) row.style.setProperty("--fit", String((fit -= 0.02)));
  return name.scrollWidth <= name.clientWidth;
}

// ---- the hand of item cards under the board ---------------------------------

let handBought = null; // my `bought` count at the last render; null until this room's first state
let armedCard = -1; // hand position of the card picked last (two copies of one item are two cards)
const incoming = new Set(); // hand positions whose card is still flying in from the market

/**
 * The hand of portrait cards under the board, one per item held and
 * a dotted place for each free one. A card bought since the last state flies
 * in from its Night Market stall first. Only the buyer sees that: every client
 * draws its own player's hand.
 */
/**
 * The hand stays under the board, left aligned: a row of cards wider than the
 * board overlaps them, evenly, just enough to fit (style.css --overlap).
 */
function fitHand() {
  handEl.style.removeProperty("--overlap");
  const cards = handEl.children.length;
  const room = document.getElementById("board-foot").clientWidth;
  const over = handEl.scrollWidth - room;
  if (cards > 1 && over > 0) handEl.style.setProperty("--overlap", `${over / (cards - 1)}px`);
}

function renderHand(state) {
  handEl.hidden = P.isPureGo(state.size); // pure Go: nothing to hold
  if (handEl.hidden) return;
  const owned = myPlayer ? Array.from(myPlayer.powerups) : [];
  const bought = myPlayer ? myPlayer.bought.length : 0;
  // A purchase appends to both `bought` and `powerups` (GoRoom.applyBuy), so the
  // last `fresh` cards are the ones just bought.
  const fresh = handBought === null ? 0 : Math.max(0, Math.min(owned.length, bought - handBought));
  handBought = myPlayer ? bought : null;
  for (let i = owned.length - fresh; i < owned.length; i++) incoming.add(i); // until flyCard lands it

  const allPlaces = Math.max(state.handLimit, owned.length);
  const places = allPlaces;
  const shown = selectedPowerup ? (owned[armedCard] === selectedPowerup ? armedCard : owned.indexOf(selectedPowerup)) : -1;
  handEl.title =
    `Hand: ${owned.filter((id) => !isHaikuCard(id)).length} of ${state.handLimit} cards (haiku cards don't count). ` +
    `Buy items at the Night Market, and on your turn pick a card to use it.`;
  const cardSig = myPlayer && hasStoneCard(myPlayer) ? [Array.from(myPlayer.card).join(""), cardUpgradable(myPlayer), state.status] : null;
  const haikuSig = myPlayer && myPlayer.haikuLines ? Array.from(myPlayer.haikuLines) : []; // a card's level, on its face
  const sig = JSON.stringify([owned, places, isMyTurn, shown, Array.from(incoming), cardSig, haikuSig]);
  const rebuilt = rebuild(handEl, sig, () => {
    for (let i = 0; i < places; i++) {
      if (i >= owned.length) {
        const place = document.createElement("span");
        place.className = "card-place";
        place.append(spriteImg("card_slot", G.cardSlot(), 1));
        handEl.appendChild(place);
        continue;
      }
      if (owned[i] === STONE_CARD) {
        const card = stoneCardEl(myPlayer, i === shown);
        card.dataset.index = String(i);
        handEl.appendChild(card);
        continue;
      }
      const card = itemCard(owned[i]);
      card.dataset.index = String(i);
      card.disabled = !isMyTurn;
      card.classList.toggle("active", i === shown);
      card.classList.toggle("incoming", incoming.has(i));
      card.addEventListener("click", () => pickCard(owned[i], i));
      handEl.appendChild(card);
    }
    if (owned.length === 0) {
      const empty = document.createElement("span");
      empty.className = "hand-empty";
      empty.textContent = "Items you buy land here";
      handEl.appendChild(empty);
    }
  });
  if (rebuilt) {
    fitHand();
    refreshCardZoom();
  }
  for (let i = owned.length - fresh; i < owned.length; i++) flyCard(i);
}

// ---- the lantern hunt (tasks/2026-11-08_issues/PLAN.md item 9) ------------------------
//
// A secret, and only for show. Click every floating lantern off, then the stone lantern as
// the thirteenth, and the whole table gets the Lantern Festival in the dark. The hunt stays
// in this browser; only the festival goes through the server, to reach everyone.

const LANTERNS = 12;
let outLanterns = []; // indices of the floating lanterns I've turned off (scene.floatersAt)
let stoneLanternOut = false; // I've turned the stone lantern off too: once a game
let festival = null; // {seed, start} while the Lantern Festival plays

/** Kept per tab, seat and room, as the seat's own key is: a new game starts the hunt afresh. */
function lanternStore() {
  return `${playerKeyStore()}.lanternHunt.${room.roomId}`;
}

function loadLanternHunt() {
  try {
    if (sessionStorage.getItem(lanternStore()) !== "done") return;
    stoneLanternOut = true;
    outLanterns = Array.from({ length: LANTERNS }, (_, i) => i);
  } catch (err) {
    console.warn(`Lantern hunt: storage is blocked, so it lasts until a reload (${err})`);
  }
}

function keepLanternHuntDone() {
  stoneLanternOut = true;
  try {
    sessionStorage.setItem(lanternStore(), "done");
  } catch (err) {
    console.warn(`Lantern hunt: storage is blocked, so it lasts until a reload (${err})`);
  }
}

/** A click on a floating lantern turns it off, and with all of them out the stone lantern. True when the click stops here. */
function clickLantern(evt) {
  if (!scene || !myPlayer) return false;
  const rect = boardEl.getBoundingClientRect();
  const nx = ((evt.clientX - rect.left) * scene.width) / rect.width;
  const ny = ((evt.clientY - rect.top) * scene.height) / rect.height;
  const reduced = reducedMotion(), t = reduced ? 0 : clock();
  const goal = scene.lanternGoal(reduced);
  if (!stoneLanternOut && goal.every((k) => outLanterns.includes(k)) && scene.stoneLanternAt(nx, ny)) {
    if (room) room.send("lanternFestival"); // it goes out when the server answers
    return true;
  }
  if (scene.lanternAt(nx, ny, t, []) === null) return false;
  const i = scene.lanternAt(nx, ny, t, outLanterns);
  if (i === null) return true; // already out: nothing happens
  outLanterns = outLanterns.concat(i);
  if (goal.every((k) => outLanterns.includes(k))) showNotice("Every lantern on the river is out. Only the stone lantern still burns.", 8000);
  return true;
}

function onLanternFestival({ by, name }) {
  festival = { seed: P.festivalSeed(room.roomId, by), start: clock() };
  showNotice(`${name} lit the Lantern Festival.`, 8000);
  if (myPlayer && by === myPlayer.color) keepLanternHuntDone();
}

// ---- the Kata (型), once the Stone Card: mirrors server/src/rules/stoneCard.ts --------------

const STONE_CARD = "stone_card"; // its id, as the server and saved games know it
const KATA_NAME = "Kata"; // what it is called (STONE_CARD_NAME there)
const KATA_KANJI = "型";
const CARD_CELLS = 9;
const CARD_SECOND_COST = 100;
const CARD_COST_STEP = 25;

/**
 * A rival's satchel isn't sent (findings B5), so for them the card alone tells:
 * the server clears it once it's played, so nine cells means it's still in hand.
 */
function hasStoneCard(player) {
  if (!player.card || player.card.length !== CARD_CELLS) return false;
  return !player.powerups || Array.from(player.powerups).includes(STONE_CARD);
}

function cardStones(cells) {
  return cells.filter((c) => c !== 0).length;
}

/** Fireflies the next stone costs: the first is free, then 100, 125 ... 275; null once all nine are taken. */
function nextCardCost(cells) {
  const n = cardStones(cells);
  if (n >= CARD_CELLS) return null;
  return n === 0 ? 0 : CARD_SECOND_COST + CARD_COST_STEP * (n - 1);
}

/** Whether `player` can put another stone on their card right now. */
function cardUpgradable(player) {
  if (!lastState || lastState.status === "finished" || !hasStoneCard(player)) return false;
  const cost = nextCardCost(Array.from(player.card));
  return cost !== null && player.fireflies >= cost;
}

/** The armed card's stones around the pointer, relative to its centre, for the board to draw see-through. */
function cardGhost() {
  if (selectedPowerup !== STONE_CARD || !myPlayer || !hasStoneCard(myPlayer)) return null;
  const out = [];
  Array.from(myPlayer.card).forEach((c, i) => {
    if (c) out.push({ dx: (i % 3) - 1, dy: Math.floor(i / 3) - 1, code: c === 2 ? myPlayer.color + 4 : myPlayer.color });
  });
  return out;
}

/**
 * The Kata: its face (sprites.js stoneCard) with a button on each point of
 * its grid that can be used. An empty point takes your solid stone on a click
 * and your pattern stone on a right click (the first free, then for fireflies),
 * with both shown see-through on hover. On a stone, the button of its own colour
 * takes it off (no refund) and the other one switches it (free). All of it any
 * time, turn or not.
 * A click anywhere else on the card arms it for play, on your turn. It glows
 * while the purse holds the next stone's price (review D6: the glow alone). The
 * hand's card and its enlarged copy (showCardZoom) are both built here, so the
 * copy can be clicked just the same.
 */
function stoneCardEl(player, armed) {
  const cells = Array.from(player.card);
  const [baseName, otherName] = LOOK_NAMES[player.color] || LOOK_NAMES[1];
  const stones = cardStones(cells);
  const cost = nextCardCost(cells);
  const upgradable = cardUpgradable(player);
  const playing = lastState && lastState.status === "playing";
  const editable = lastState && lastState.status !== "finished";

  const card = document.createElement("div");
  card.className = "card stone-card";
  card.dataset.id = STONE_CARD;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute(
    "aria-label",
    `${KATA_NAME}, ${stones} of ${CARD_CELLS} stones: one move that places all of them at once, once per game. ` +
      `Play it on your turn: its stones land around the point you pick. Takes your turn.`,
  );
  card.classList.toggle("active", armed);
  card.classList.toggle("upgradable", upgradable);

  const name = document.createElement("span");
  name.className = "card-name";
  const kanji = document.createElement("span");
  kanji.className = "kanji";
  kanji.lang = "ja";
  kanji.textContent = KATA_KANJI;
  name.append(kanji, ` ${KATA_NAME}`);
  // Numbers, not instructions (those are on its tooltips and in its help): stones
  // on it, the moves it saves over playing them one by one, the next stone's price.
  const text = document.createElement("span");
  text.className = "card-text";
  text.textContent =
    `${stones}/${CARD_CELLS} · +${Math.max(0, stones - 1)} · ` +
    (cost === null ? "full" : cost === 0 ? "next free" : `next ${cost}`);
  card.append(spriteImg(`stone_card_${player.color}_${cells.join("")}`, G.stoneCard(cells, player.color), 1), name, text);

  cells.forEach((c, i) => {
    if (!editable || (c === 0 && !upgradable)) return;
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = c === 0 ? "card-cell" : "card-cell set";
    cell.style.setProperty("--col", String(i % 3));
    cell.style.setProperty("--row", String(Math.floor(i / 3)));
    const onIt = c === 2 ? "pattern" : "base"; // the axis of the stone on this point, if any
    cell.title =
      c === 0
        ? `Click: your ${baseName} stone\nRight click: your ${otherName} stone (${cost === 0 ? "free" : `${cost} fireflies`})`
        : c === 1
          ? `Click: take it off (no refund)\nRight click: switch to your ${otherName} stone (free)`
          : `Right click: take it off (no refund)\nClick: switch to your ${baseName} stone (free)`;
    if (c === 0) {
      // Both stones it could take, see-through and split down the middle as on the board, shown on hover.
      const ghost = spriteImg(`card_ghost_${player.color}`, G.splitPreviewSprite(player.color, "mini"), 1);
      ghost.classList.add("card-ghost");
      cell.append(ghost);
    }
    // Fixed mapping, whatever the player's habits: left click is the solid stone, right
    // click the pattern one. The button of a stone's own colour takes it off, the other
    // button switches it; the axis rides along so a click sent twice does no harm.
    const press = (axis) => {
      if (!room) return;
      if (c === 0) room.send("upgradeCard", { cell: i, axis });
      else if (axis === onIt) room.send("removeCardStone", { cell: i, axis });
      else room.send("flipCardStone", { cell: i, axis });
    };
    cell.addEventListener("click", (e) => {
      e.stopPropagation();
      press("base");
    });
    cell.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      press("pattern");
    });
    card.append(cell);
  });

  const pick = () => {
    if (!playing) return;
    if (!isMyTurn) return showNotice(`Play the ${KATA_NAME} on your turn. Putting stones on it works any time.`);
    if (stones === 0) return showNotice(`Put a stone on your ${KATA_NAME} first: the first one is free.`);
    hideCardZoom();
    pickCard(STONE_CARD, Number(card.dataset.index));
  };
  card.addEventListener("click", pick);
  card.addEventListener("contextmenu", (e) => e.preventDefault()); // right click is the card's own, never the browser's
  card.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    pick();
  });
  return card;
}

/**
 * What the Kata is for and how it plays, beside its enlarged copy (showCardZoom), in
 * three short blocks: what it is, building it, playing it. The face only has its
 * numbers. Mirrors rules/stoneCard.ts and applyPlayCard in rooms/GoRoom.ts; the
 * numbers follow the card as it is now.
 */
function stoneCardHelp(player) {
  const cells = Array.from(player.card);
  const [baseName, otherName] = LOOK_NAMES[player.color] || LOOK_NAMES[1];
  const stones = cardStones(cells);
  const cost = nextCardCost(cells);

  const help = document.createElement("div");
  help.className = "card-help";
  help.setAttribute("aria-hidden", "true"); // the card's own aria-label says the same, shorter
  // A heading, then on a line of its own when it applies (review D4: a line break, not a middle dot).
  const block = (tag, title, when, text) => {
    const div = document.createElement("div");
    div.className = "help-block";
    const head = document.createElement(tag);
    head.textContent = title;
    const whenEl = document.createElement("span");
    whenEl.className = "help-when";
    whenEl.textContent = when;
    head.append(whenEl);
    const p = document.createElement("p");
    p.textContent = text;
    div.append(head, p);
    help.append(div);
  };

  block(
    "h4",
    `${KATA_KANJI} ${KATA_NAME}`,
    `${stones} of ${CARD_CELLS} stones`,
    `All its stones land in one move, once per game` +
      (stones > 1 ? `: ${stones - 1} more than a normal move. ` : ". ") +
      `Playing it takes your turn.`
  );
  const price =
    cost === null
      ? "Full."
      : cost === 0
        ? `First free, then ${CARD_SECOND_COST}, ${CARD_SECOND_COST + CARD_COST_STEP} … ${CARD_SECOND_COST + CARD_COST_STEP * 7} fireflies.`
        : `Next: ${cost} fireflies${player.fireflies < cost ? ` (you have ${player.fireflies})` : ""}.`;
  block(
    "h5",
    "Build",
    "any time",
    `Click a point: your ${baseName} stone. Right click: your ${otherName}. ${price} ` +
      `On a stone, its own button takes it off (no refund), the other switches it.`
  );
  block(
    "h5",
    "Play",
    "your turn",
    `Click the ${KATA_NAME}, then the centre point. Never rotated. Points taken, burning, fogged or under a rival's ` +
      `lily pad are skipped. If nothing lands, or it repeats a board (ko), you keep it.`
  );
  return help;
}

/** A card: the pixel card face (sprites.js itemCard) with the item's name and description in its panels. */
function itemCard(id) {
  if (isHaikuCard(id)) return haikuCard(id);
  const item = marketItem(id) || { name: id, description: "", tier: 1 };
  const card = document.createElement("button");
  card.type = "button";
  card.className = "card";
  card.dataset.id = id;
  // Using it takes the turn unless the item is `free`: the card wears the turn icon then.
  const turn = !item.free;
  card.dataset.turn = turn ? "1" : "0";
  card.setAttribute(
    "aria-label",
    `${item.name} (tier ${["", "I", "II", "III"][item.tier] || item.tier}): ${item.description} ` +
      (turn ? "Takes your turn." : "Doesn't take your turn.")
  );
  card.title = ""; // hovering shows the card enlarged instead; "" also keeps the hand's tooltip off it
  const name = document.createElement("span");
  name.className = "card-name";
  name.textContent = item.name;
  const text = document.createElement("span");
  text.className = "card-text";
  text.textContent = item.description;
  card.append(spriteImg(`card_${id}_${item.tier}_${turn ? 1 : 0}`, G.itemCard(id, item.tier, { turn }), 1), name, text);
  return card;
}

/**
 * A haiku's card (ideas.md §11.11): its kanji filled a third for each line I
 * collected, its level in pips, the turn icon unless its power keeps the turn;
 * the name, and what it does at this level. Enlarged, it shows the haiku itself.
 */
function haikuCard(id) {
  const item = haikuItem(id);
  const h = haikuOfCard(id);
  const card = document.createElement("button");
  card.type = "button";
  card.className = "card haiku-card";
  card.dataset.id = id;
  card.dataset.level = String(item.level);
  const turn = !item.free;
  card.dataset.turn = turn ? "1" : "0";
  card.setAttribute(
    "aria-label",
    `${h.kanji} ${h.name} haiku, level ${item.level} of 3: ${item.description} ` +
      (turn ? "Takes your turn." : "Doesn't take your turn.") + ` The haiku: ${h.lines.join(" / ")}.` +
      ` Its power comes from the ${haikuSource(id).name}, a Night Market item.`
  );
  card.title = "";
  const name = document.createElement("span");
  name.className = "card-name";
  name.textContent = item.name;
  // Lit: the lines of this haiku I collected; the others stay dim until a stone finds them.
  const me = myPlayer ? myPlayer.color : 0;
  const got = new Set(Array.from((lastState && lastState.haiku) || []).filter((p) => me && p.by === me && p.haiku === h.id).map((p) => p.line));
  const text = document.createElement("span");
  text.className = "card-text";
  h.lines.forEach((words, i) => {
    const line = document.createElement("span");
    line.className = "haiku-line" + (got.has(i + 1) ? " got" : "");
    line.dataset.line = String(i + 1);
    line.textContent = words;
    text.append(line, i < 2 ? " / " : "");
  });
  text.append(` -- ${item.description}`);
  card.append(spriteImg(`haiku_card_${h.id}_${item.level}_${turn ? 1 : 0}`, G.haikuCard(h.id, item.level, { turn }), 1), name, text);
  return card;
}

/**
 * The Night Market item a haiku card's power comes from, in a small box beside the
 * card's enlarged copy (showCardZoom): its art, name and tier, what the item does,
 * and whether a boat sells it tonight. The market stocks only some items a night,
 * so the haiku may speak of one the player has never seen (issues.md 2026-11-08).
 * Only to be read: the pointer passes through it.
 */
function haikuItemBox(id) {
  const item = haikuSource(id);
  const box = document.createElement("div");
  box.className = "card-help haiku-item";
  box.dataset.item = item.id;
  box.setAttribute("aria-hidden", "true"); // the hand card's label names the item
  const lead = document.createElement("span");
  lead.className = "help-when";
  lead.textContent = "This haiku's power comes from";
  const head = document.createElement("div");
  head.className = "haiku-item-head";
  const art = document.createElement("span");
  art.className = "haiku-item-art";
  art.append(spriteImg(`card_${item.id}_${item.tier}_0`, G.itemCard(item.id, item.tier, { turn: false }), 1)); // the picture alone: no turn stamp over its corner
  const name = document.createElement("h4");
  name.textContent = item.name;
  const tier = document.createElement("span");
  tier.className = "tier";
  tier.textContent = ` ${["", "I", "II", "III"][item.tier] || ""}`;
  name.append(tier);
  head.append(art, name);
  const text = document.createElement("p");
  text.textContent = item.description;
  const onSale = !!lastState && Array.from(lastState.market || []).some((m) => m.id === item.id);
  const sale = document.createElement("p");
  sale.className = "haiku-item-sale" + (onSale ? " on" : "");
  sale.textContent = onSale ? "On sale at the Night Market tonight." : "Not at the Night Market tonight.";
  box.append(lead, head, text, sale);
  return box;
}

/** The haiku lines that became mine with this state: [{x, y, haiku}], for flyHaiku. */
let haikuMine = null; // "x,y" of every line I had collected, or null before the first state
function nextHaikuCollected(state) {
  const me = myPlayer ? myPlayer.color : 0;
  const mine = Array.from(state.haiku || []).filter((h) => me && h.by === me);
  const before = haikuMine;
  haikuMine = new Set(mine.map((h) => `${h.x},${h.y}`));
  return before === null ? [] : mine.filter((h) => !before.has(`${h.x},${h.y}`)).map((h) => ({ x: h.x, y: h.y, haiku: h.haiku }));
}

/** A line just collected: its kanji lifts off the board point and flies into its card in the hand. */
function flyHaiku(line) {
  const card = handEl.querySelector(`.card.haiku-card[data-id="haiku_${line.haiku}"]`);
  if (!card || !scene || reducedMotion() || !card.animate) return;
  const b = boardEl.getBoundingClientRect(), to = card.getBoundingClientRect();
  const p = scene.pointToNative(line.x, line.y);
  const img = artImg(`haiku_fly_${line.haiku}`, G.haikuGlyph(line.haiku, 11, G.INDEX.C, 3, null));
  img.classList.add("haiku-flier");
  const x0 = b.left + ((p.x + 0.5) * b.width) / scene.width, y0 = b.top + ((p.y + 0.5) * b.height) / scene.height;
  Object.assign(img.style, { position: "fixed", left: `${x0}px`, top: `${y0}px`, zIndex: 60, pointerEvents: "none", transform: "translate(-50%, -50%)" });
  document.body.appendChild(img);
  const dx = to.left + to.width / 2 - x0, dy = to.top + to.height / 3 - y0;
  img
    .animate(
      [
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - 30}px)) scale(1.6)`, opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1)`, opacity: 0.2 },
      ],
      { duration: CARD_FLIGHT_MS, easing: "ease-in-out" }
    )
    .finished.then(() => img.remove(), () => img.remove());
}

// ---- a card shown enlarged over the board while the pointer rests on it (or it has keyboard focus)

const CARD_ZOOM = 4;
let zoomedCard = null; // the hand's card on show, or null

/**
 * Shows a copy of `card` at CARD_ZOOM times its size, centred over the board and
 * kept on screen, so its description can be read. It only looks: the pointer
 * passes through it to the hand below. The Kata is the exception: its
 * copy is a live card (stoneCardEl) standing on top of it, overlapping it, so
 * the pointer can move up onto the copy and put stones on it at that size.
 */
function showCardZoom(card) {
  if (zoomedCard === card) return;
  hideCardZoom();
  if (!card.isConnected || card.classList.contains("incoming")) return;
  const px = artPx();
  const b = boardEl.getBoundingClientRect();
  const margin = 8;
  // As large as asked, unless the window is too small for that; whole device pixels per card pixel.
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth, vh = window.innerHeight;
  const fit = Math.min(CARD_ZOOM * px, (vw - 2 * margin) / G.CARD_W, (vh - 2 * margin) / G.CARD_H);
  const zpx = Math.max(px, Math.floor(fit * dpr) / dpr);
  const w = G.CARD_W * zpx, h = G.CARD_H * zpx;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const live = card.dataset.id === STONE_CARD && !!myPlayer && hasStoneCard(myPlayer);
  let left = clamp(b.left + (b.width - w) / 2, margin, vw - margin - w);
  let top = clamp(b.top + (b.height - h) / 2, margin, vh - margin - h);
  if (live) {
    // Over the card, its lower edge a third of the way down the card: no gap for the pointer to fall through.
    const c = card.getBoundingClientRect();
    left = clamp(c.left + (c.width - w) / 2, margin, vw - margin - w);
    top = clamp(c.top + c.height / 3 - h, margin, vh - margin - h);
  }

  const zoom = live ? stoneCardEl(myPlayer, false) : card.cloneNode(true);
  zoom.classList.remove("active", "landed");
  zoom.classList.add("zoom");
  if (live) {
    zoom.classList.add("live");
    zoom.dataset.index = card.dataset.index;
    zoom.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "touch") return; // a finger lifts off it after every tap: a tap elsewhere lets it go
      if (!(zoomedCard && zoomedCard.contains(e.relatedTarget))) hideCardZoom();
    });
  } else {
    zoom.disabled = false; // shown bright even off-turn: it's there to be read
    zoom.removeAttribute("aria-label");
    zoom.setAttribute("aria-hidden", "true");
  }
  zoom.tabIndex = -1;
  zoom.style.setProperty("--px", `${zpx}px`);
  Object.assign(zoom.style, { left: `${left}px`, top: `${top}px` });
  document.body.appendChild(zoom);
  // Beside the copy, on its left (over the board) if it fits, else on its right: what the Kata is
  // for, or the item a haiku's power comes from.
  const help = live ? stoneCardHelp(myPlayer) : isHaikuCard(card.dataset.id) ? haikuItemBox(card.dataset.id) : null;
  if (help) {
    document.body.appendChild(help);
    const hw = help.offsetWidth, hh = help.offsetHeight, gap = 10;
    const hl = left - gap - hw >= margin ? left - gap - hw : clamp(left + w + gap, margin, vw - margin - hw);
    Object.assign(help.style, { left: `${hl}px`, top: `${clamp(top + h - hh, margin, vh - margin - hh)}px` });
  }
  zoomedCard = card;
}

function hideCardZoom() {
  zoomedCard = null;
  for (const el of document.querySelectorAll(".card.zoom, .card-help")) el.remove();
}

/** After the hand is rebuilt: show the new card under the pointer (or in focus, or its live copy), if any. */
function refreshCardZoom() {
  if (!zoomedCard) return;
  const onLive = !!document.querySelector(".card.zoom.live:hover");
  const under =
    handEl.querySelector(".card:hover") ||
    handEl.querySelector(".card:focus-visible") ||
    (onLive ? handEl.querySelector(`.card[data-id="${STONE_CARD}"]`) : null) ||
    (touchZoomIndex !== null ? handEl.querySelector(`.card[data-index="${touchZoomIndex}"]`) : null);
  hideCardZoom();
  if (under) showCardZoom(under);
  if (onLive) for (const el of document.querySelectorAll(".card.zoom.live, .card-help")) el.classList.add("again");
}

handEl.addEventListener("pointerover", (e) => {
  const card = e.target.closest(".card");
  if (card && e.pointerType !== "touch") showCardZoom(card);
});

// Touch (review U6): nothing hovers on a tablet, so a first tap on a card shows it
// enlarged (the Kata's live copy takes stones there) and goes no further; a tap on the
// card already shown is the click. It stays shown when the hand is drawn again, until
// a tap anywhere else lets it go.
let touchZoomIndex = null; // the hand position a tap enlarged
let swallowTap = null; // the card whose click that first tap would send
let lastPointerType = "mouse";
handEl.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch") return;
  const card = e.target.closest(".card");
  if (!card || card === zoomedCard) return;
  showCardZoom(card);
  touchZoomIndex = card.dataset.index;
  swallowTap = card;
});
handEl.addEventListener(
  "click",
  (e) => {
    const card = e.target.closest(".card");
    if (swallowTap && card === swallowTap) {
      e.stopPropagation();
      e.preventDefault();
    }
    swallowTap = null;
  },
  true
);
document.addEventListener(
  "pointerdown",
  (e) => {
    lastPointerType = e.pointerType;
    if (e.pointerType !== "touch" || !zoomedCard) return;
    const t = e.target;
    if (t.closest && (t.closest("#hand .card") || t.closest(".card.zoom") || t.closest(".card-help"))) return;
    touchZoomIndex = null;
    hideCardZoom();
  },
  true
);
handEl.addEventListener("pointerout", (e) => {
  if (e.pointerType === "touch") return; // a finger lifts off after every tap
  const card = e.target.closest(".card");
  const toZoom = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".card.zoom.live");
  if (card && card === zoomedCard && !card.contains(e.relatedTarget) && !toZoom) hideCardZoom();
});
handEl.addEventListener("focusin", (e) => {
  const card = e.target.closest(".card");
  if (card && card.matches(":focus-visible")) showCardZoom(card);
});
handEl.addEventListener("focusout", () => {
  if (lastPointerType === "touch") return; // a tap moves the focus; a tap elsewhere lets the card go
  if (zoomedCard && !zoomedCard.matches(":hover")) hideCardZoom();
});

/** Picking a second copy of the armed item only moves the highlight; picking the same card again disarms it. */
function pickCard(id, index) {
  const other = selectedPowerup === id && armedCard !== index;
  armedCard = index;
  if (other) renderSidebar(lastState);
  else pickPowerup(id);
}

const CARD_FLIGHT_MS = 650;

/**
 * Flies the card at hand position `index` in from its Night Market stall: from
 * the stall's icon, growing to full size and settling from a tilt. The card in
 * the hand stays hidden until it lands.
 */
function flyCard(index, fromRect) {
  const land = () => {
    incoming.delete(index);
    const card = handEl.querySelector(`.card[data-index="${index}"]`);
    if (card) {
      card.classList.remove("incoming");
      card.classList.add("landed");
    }
  };
  const target = handEl.querySelector(`.card[data-index="${index}"]`);
  // renderMarket builds one button per boat, marked with the stall's item.
  const source = target && !fromRect ? marketItemsEl.querySelector(`button.item[data-id="${target.dataset.id}"]`) : null;
  if (!target || (!source && !fromRect) || reducedMotion() || !target.animate) return land();

  const to = target.getBoundingClientRect();
  const from = fromRect || (source.querySelector(".goods") || source).getBoundingClientRect();
  if (!to.width || !from.width) return land();
  const flier = target.cloneNode(true);
  flier.classList.remove("incoming", "active");
  flier.classList.add("flying");
  flier.disabled = false; // the hand's cards are dimmed off-turn; the one in flight shouldn't be
  flier.removeAttribute("title");
  flier.setAttribute("aria-hidden", "true");
  flier.tabIndex = -1;
  Object.assign(flier.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
  document.body.appendChild(flier);

  // Centre to centre, never across the board: first straight down (or up) beside
  // it to the hand's height, then along under the board into its place, the two
  // legs overlapping a little for a rounded corner. The boats are always to the
  // right of the board, so the first leg runs over their water.
  // All relative to the card's place in the hand, as the transform is.
  const cx = to.left + to.width / 2, cy = to.top + to.height / 2;
  const x0 = from.left + from.width / 2 - cx;
  const y0 = from.top + from.height / 2 - cy;
  const s0 = Math.min(1, from.width / to.width);
  // The deck, not the canvas: the islands and the market's boats are on the canvas too.
  const b = boardEl.getBoundingClientRect(), L = scene.layout, px = artPx();
  const boardBox = { left: b.left + L.boardX * px - cx, right: b.left + L.boardRight * px - cx, top: b.top + L.boardY * px - cy, bottom: b.top + L.frontBottom * px - cy };
  const smooth = (a, z, v) => {
    const k = Math.min(1, Math.max(0, (v - a) / (z - a)));
    return k * k * (3 - 2 * k);
  };
  const frames = [];
  const STEPS = 24;
  for (let k = 0; k <= STEPS; k++) {
    const u = k / STEPS;
    const t = 1 - Math.pow(1 - u, 1.6); // ease out: quick off the stall, gentle into the hand
    const x = x0 * (1 - smooth(0.34, 1, t));
    let y = y0 * (1 - smooth(0, 0.45, t));
    const tilt = -16 * (1 - t) + 7 * Math.sin(Math.PI * t);
    // Half the card's box at a scale, a tilted card's corners included.
    const spread = 1 + Math.abs(Math.sin((tilt * Math.PI) / 180));
    const half = (sc) => (to.width / 2) * sc * spread + 1;
    let scale = s0 + (1 - s0) * smooth(0, 0.6, t);
    // Wherever it is, the card keeps clear of the board: it grows only as far as the
    // gap beside or below the board allows, and at its smallest drops below it.
    const clear = (sc) =>
      x - half(sc) >= boardBox.right || y - half(sc) >= boardBox.bottom ||
      x + half(sc) <= boardBox.left || y + half(sc) <= boardBox.top;
    if (!clear(scale)) {
      const room = Math.max((x - boardBox.right) / half(1), (y - boardBox.bottom) / half(1));
      scale = Math.max(s0, Math.min(scale, room));
      if (!clear(scale)) y = Math.max(y, boardBox.bottom + half(scale));
    }
    frames.push({
      offset: u,
      transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${tilt.toFixed(1)}deg) scale(${scale.toFixed(3)})`,
      opacity: Math.min(1, u * 6),
    });
  }
  const flight = flier.animate(frames, { duration: CARD_FLIGHT_MS, easing: "linear", fill: "forwards" });
  const finish = () => {
    flier.remove();
    land();
  };
  flight.onfinish = finish;
  flight.oncancel = finish;
}

/** What I can do at the market tonight, for stallStatus. */
function marketContext(state, me) {
  const seats = state.players ? state.players.length : 0;
  const rounds = seats ? Math.floor(state.turnCount / seats) : 0; // finished by the whole table
  const held = me ? Array.from(me.powerups).length : 0;
  return {
    rounds,
    open: !!me && state.status === "playing" && rounds >= state.shopAfter,
    bought: me ? Array.from(me.bought) : [],
    wallet: me ? me.fireflies : 0,
    full: held >= state.handLimit,
    handLimit: state.handLimit,
    shopAfter: state.shopAfter,
  };
}

/**
 * A stall to me. Each stall's copies are shared by the table and capped per player (stallCopies /
 * fairShare in server/src/powerups/definitions.ts). `state` is what its boat shows: open
 * (lit: buy), poor (half lit: for sale, not to me now), bought or sold (out), closed (out: not open for me).
 */
function stallStatus(m, c) {
  const counted = m.stock > 0;
  const mine = c.bought.filter((id) => id === m.id).length;
  const soldOut = counted && m.left <= 0;
  const hadShare = counted && mine >= m.share;
  const blocked = c.full;
  const state = !c.open ? "closed" : soldOut ? "sold" : hadShare ? "bought" : blocked || c.wallet < m.price ? "poor" : "open";
  return { counted, soldOut, hadShare, blocked, state };
}

/** One boat as the scene draws it. */
function stallView(m, c) {
  return { id: m.id, state: stallStatus(m, c).state, price: m.price, stock: m.stock, left: m.left, turn: !m.free };
}

/** The Night Market as the scene draws it (pixelScene.js render `market`). */
function marketView(state, me = myPlayer) {
  if (!state || P.isPureGo(state.size)) return null;
  const c = marketContext(state, me);
  const sign = c.open ? { text: "NIGHT MARKET", lit: true }
    : state.status === "finished" ? { text: "NIGHT MARKET", lit: false }
    : { text: `OPENS ${Math.min(c.rounds, c.shopAfter)}/${c.shopAfter}`, lit: false };
  return { sign, stalls: Array.from(state.market).map((m) => stallView(m, c)) };
}

/** Why I can or can't buy from a stall, in a sentence. */
function stallVerdict(m, s, c) {
  if (s.state === "closed") return `The market opens at the start of round ${c.shopAfter + 1} (${Math.min(c.rounds, c.shopAfter)}/${c.shopAfter} rounds done).`;
  if (s.soldOut) return `${m.name} is sold out tonight.`;
  if (s.hadShare) {
    if (!s.counted) return `${m.name} has already been bought this match.`;
    return m.share === 1 ? `${m.name} is one to a player, and you've had yours.` : `You've bought your share of ${m.name} (${m.share} to a player).`;
  }
  if (c.full) return `Your hand is full (${c.handLimit} cards).`;
  if (c.wallet < m.price) return `You have ${c.wallet} fireflies, ${m.price - c.wallet} short.`;
  return "Click to buy.";
}

/** A stall's copies in words: its tip, and its button for a screen reader. */
function stallStock(m, s) {
  if (!s.counted) return "";
  return s.soldOut ? `All ${m.stock} sold tonight.` : `${m.left} of ${m.stock} left tonight, ${m.share} to a player.`;
}

/**
 * The Night Market's boats are drawn in the scene (drawMarket); this builds one real button per
 * boat over the canvas, placed from the scene's layout: the hit area, the tip and what a screen
 * reader hears. The sign's words stay in #market-status for screen readers too.
 */
function renderMarket(state) {
  if (P.isPureGo(state.size)) {
    marketStatusEl.textContent = "";
    marketItemsEl.replaceChildren();
    return;
  }
  const c = marketContext(state, myPlayer);
  const items = Array.from(state.market);
  const drawn = items.filter((m) => m.id !== BAIT).length;
  marketStatusEl.textContent = c.open
    ? `${drawn} stalls tonight and the Bait's, shared by the table.`
    : `Opens at the start of round ${state.shopAfter + 1} (${Math.min(c.rounds, state.shopAfter)}/${state.shopAfter} rounds done).`;

  const layout = scene ? scene.layout : P.computeLayout(state.size || 13);
  const sig = JSON.stringify([layout.size, c.open, c.wallet, c.bought, c.full, items.map((m) => [m.id, m.left])]);
  rebuild(marketItemsEl, sig, () => {
    hideMarketTip(); // its boat is about to go
    items.slice(0, layout.stalls.length).forEach((m, i) => {
      const s = stallStatus(m, c);
      const box = P.marketBox(layout, i, stallView(m, c));
      const button = document.createElement("button");
      button.type = "button";
      button.className = "item";
      button.dataset.id = m.id;
      Object.assign(button.style, { left: `calc(${box.x} * var(--px))`, top: `calc(${box.y} * var(--px))`, width: `calc(${box.w} * var(--px))`, height: `calc(${box.h} * var(--px))` });
      button.title = stallVerdict(m, s, c);
      button.disabled = s.state !== "open";
      button.setAttribute("aria-label",
        s.state === "sold" ? `${m.name}, sold out`
        : s.state === "bought" ? `${m.name}, bought`
        : s.state === "closed" ? `${m.name}, not open yet`
        : s.blocked ? `${m.name}, no room`
        : `${m.name}, ${m.price} fireflies`);

      // Where its goods stand: a card bought here flies in from them.
      const goods = document.createElement("span");
      goods.className = "goods";
      Object.assign(goods.style, { left: `calc(${box.item.x - box.x} * var(--px))`, top: `calc(${box.item.y - box.y} * var(--px))` });

      // The stall in words: no text is drawn over the water, the tip carries it.
      const text = document.createElement("span");
      text.className = "text visually-hidden";
      const title = document.createElement("span");
      title.className = "title";
      const name = document.createElement("span");
      name.textContent = m.name;
      const tier = document.createElement("span");
      tier.className = "tier";
      tier.textContent = ["", "I", "II", "III"][m.tier] || "";
      tier.title = `Tier ${m.tier}`;
      name.append(" ", tier);
      title.append(name, s.soldOut ? tag("sold out") : s.hadShare ? tag("bought") : s.blocked ? tag("no room") : fireflies(m.price));
      text.append(title, ` ${stallStock(m, s)}`);

      button.append(goods, text);
      button.addEventListener("click", () => room && room.send("buy", { id: m.id }));
      marketItemsEl.appendChild(button);
    });
  });
}

/**
 * What a boat sells, beside the boat while the pointer rests on it (or it has keyboard focus):
 * the name, what it does, how many are left, whether it takes the turn and why you can or can't
 * buy it. A disabled boat explains itself too.
 */
function showMarketTip(button) {
  hideMarketTip();
  const m = lastState && Array.from(lastState.market).find((s) => s.id === button.dataset.id);
  if (!m || !button.isConnected) return;
  const c = marketContext(lastState, myPlayer), s = stallStatus(m, c);
  const tip = document.createElement("div");
  tip.className = "market-tip";
  const name = document.createElement("b");
  name.textContent = m.name;
  const tier = document.createElement("span");
  tier.className = "tier";
  tier.textContent = ` ${["", "I", "II", "III"][m.tier] || ""}`;
  name.append(tier);
  const facts = document.createElement("span");
  facts.className = "muted";
  facts.textContent = `${stallStock(m, s)} ${m.free ? "Doesn't take your turn." : "Takes your turn."}`.trim();
  const verdict = document.createElement("span");
  verdict.className = s.state === "open" ? "muted" : "amber";
  verdict.textContent = stallVerdict(m, s, c);
  tip.append(name, m.description, document.createElement("br"), facts, document.createElement("br"), verdict);
  document.body.appendChild(tip);
  const r = button.getBoundingClientRect();
  const gap = 6, margin = 8;
  const top = Math.max(margin, Math.min(r.top, window.innerHeight - margin - tip.offsetHeight));
  Object.assign(tip.style, { left: `${Math.max(margin, r.left - gap - tip.offsetWidth)}px`, top: `${top}px` });
}

function hideMarketTip() {
  for (const el of document.querySelectorAll(".market-tip")) el.remove();
}

marketItemsEl.addEventListener("pointerover", (e) => {
  const button = e.target.closest("button.item");
  if (button && e.pointerType !== "touch") showMarketTip(button);
});
marketItemsEl.addEventListener("pointerout", (e) => {
  const button = e.target.closest("button.item");
  if (button && !button.contains(e.relatedTarget)) hideMarketTip();
});
marketItemsEl.addEventListener("focusin", (e) => {
  const button = e.target.closest("button.item");
  if (button && button.matches(":focus-visible")) showMarketTip(button);
});
marketItemsEl.addEventListener("focusout", hideMarketTip);

/** The turn icon (sprites.js turnIcon): using this item takes your turn. */
function turnIcon() {
  const img = spriteImg("turn_icon", G.SPRITES.turnIcon, 2);
  img.classList.add("turn-icon");
  img.title = "Takes your turn";
  return img;
}

function tag(text) {
  const span = document.createElement("span");
  span.className = "tag";
  span.textContent = text;
  return span;
}

// The header's planks get their faces once the helpers above exist.
plank(document.getElementById("recall-back"), "<");
plank(document.getElementById("recall-fwd"), ">");
plank(document.getElementById("recall-live"), "LIVE");
plank(logButton, "LOG");
plank(passButton, "PASS");
plank(helpButton, "?");
plank(document.getElementById("leave-button"), G.SPRITES.leaveBoat);
plank(botsButton, "ADD BOTS");
plank(startButton, "START");
plank(tableButton, "TABLE");
startButton.addEventListener("click", () => room && room.send("start"));
plank(resultButton, "RESULTS");
plank(inviteButton, "INVITE");
plank(mailButton, "MAIL");
// The invitation link: shown to copy by hand, and put on the clipboard where the browser allows it.
inviteButton.addEventListener("click", () => {
  if (!room) return;
  const linkEl = document.getElementById("invite-link");
  linkEl.value = inviteLink(room.roomId);
  document.getElementById("invite-copied").textContent = "";
  if (!inviteDialogEl.open) inviteDialogEl.showModal();
  linkEl.select();
});
document.getElementById("invite-copy").addEventListener("click", async () => {
  const linkEl = document.getElementById("invite-link"), note = document.getElementById("invite-copied");
  linkEl.select();
  try {
    await navigator.clipboard.writeText(linkEl.value);
    note.textContent = "Copied.";
  } catch {
    note.textContent = "Select the link and copy it by hand.";
  }
});
document.getElementById("invite-close").addEventListener("click", () => inviteDialogEl.close());
inviteDialogEl.addEventListener("click", (evt) => {
  if (evt.target === inviteDialogEl && isOutside(inviteDialogEl, evt)) inviteDialogEl.close();
});

// GoCalypse lobby board: the home screen's bot menu and Join button, played as
// a Go board on a grassy island in the logo's lantern river. Each bot kind is a
// column, three on each side of a free middle one (and a free column at each edge), marked by its initial in the
// top frame like a board's coordinates (hover them for the bot's name and what it
// does), with its Night Market appetite as lanterns under them. Each row is a
// seat, P2 to P4, in the left frame (you are P1, on the nameplate): a black stone
// seats that column's bot there, a white stone captures it again. The board is
// 9 x 9, and Start is its tengen: a black stone there joins. The line under Start
// holds the scoring modes and the one under that the board sizes, 9, 13, 19 and
// 25, both mirrored round the centre column: a black stone on either picks one.
// Between 13 and 19, on the centre column, is "?": a table whose size the server
// draws, 14 to 18 lines. Under the sizes is the Table line: a door for a table
// anyone may join, a key for a private one reached by its invitation link.
// The points left over offer nothing (the free columns' seat points, the line over
// Start, the Start row beside Start, the Table line off its door and key, the last
// row): no stone can be played there, and the pointer
// finds nothing on them.
// Every point wears its own two-look stone, drawn from the tengen outwards by
// lobbyStones.js; an option's empty point shows it as the game's hover stone, a
// placed one shows nothing on hover. The
// name is written on a nameplate set into the frame above the kaya, over the bots.
//
// The island is drawn on its own transparent canvas at twice the logo's pixel
// size; logo.js lays it over the river, which it draws round the island's
// outline (window.GoLobbyIsland). Loaded after main.js and before logo.js.
//
// Drives main.js through its globals (BOT_OPTIONS, botPicks, changePick,
// pickedTotal, MAX_BOTS, joinButton, lobbyStatus, boardSizePick, setBoardSize),
// so the picks, the join flow and the welcome dialog's bot menu stay exactly as they were.
(function () {
  "use strict";
  const G = window.GoSprites;
  const PS = window.GoPixelScene;
  const LS = window.GoLobbyStones;
  const canvas = document.getElementById("lobby-board");
  const wrap = document.getElementById("lobby-board-wrap");
  const labelsEl = document.getElementById("lobby-board-labels");
  const plateEl = document.getElementById("name-plate");
  const captionEl = document.getElementById("lobby-caption");
  const announceEl = document.getElementById("lobby-announce"); // polite live region: seat changes and refusals
  const lobby = document.getElementById("lobby");
  if (!G || !PS || !LS || !canvas || typeof BOT_OPTIONS === "undefined") return;
  const { K, C, A, T, S } = G.INDEX;
  const NONE = G.TRANSPARENT;
  const ANIMS = G.ANIMS;

  function hash2(x, y, seed) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const frac = (v) => v - Math.floor(v);

  // ---------------------------------------------------------------------------
  // Layout (native px). Spacing matches the game board, so its stones and
  // placement / capture effects fit as they are.
  // ---------------------------------------------------------------------------
  const SP = PS.SPACING;
  // 9 x 9 (tasks/2026-11-28_lobby_modes): square, with Start on the tengen, and room for the Table line.
  const SEATS = MAX_BOTS; // one row per seat a bot can take: Player 2 to 4
  const HALF = BOT_OPTIONS.length >> 1; // bots on each side of the middle column
  const COLS = BOT_OPTIONS.length + 3; // one column per bot kind, a free one in the middle and one at each edge: as many as the rows
  const ROWS = SEATS + 6; // the seats, a free line, Start, the scoring modes, the board sizes, the table, then a free row
  const FREE_COL = COLS >> 1; // the middle column: three bots on each side of it
  const GAP_ROW = SEATS; // a free line between the seats and Start
  const START_ROW = SEATS + 1, START_COL = FREE_COL; // Start is the tengen
  const FREE_ROW = ROWS - 1; // plain points at the bottom
  const MODE_ROW = START_ROW + 1, SIZE_ROW = START_ROW + 2, TABLE_ROW = START_ROW + 3;
  /** A bot's column (its place in BOT_OPTIONS, past the edge column and stepping over the middle one), and a column's bot (-1 for a free one). */
  const colOf = (bot) => (bot < HALF ? bot + 1 : bot + 2);
  const botOf = (col) => (col >= 1 && col <= HALF ? col - 1 : col > FREE_COL && col < COLS - 1 ? col - 2 : -1);
  /** A point that offers nothing and takes no stone: the last row, the line over Start, the free columns' seat points, the Start row beside Start, the Table line off its door and key. */
  const isFree = (col, row) => row === FREE_ROW || row === GAP_ROW || (row === START_ROW && col !== START_COL) || (row < SEATS && botOf(col) < 0) || (row === TABLE_ROW && !tableAt(col));
  // One stone for every point, drawn once from the tengen outwards.
  const grown = LS.growStones({ cols: COLS, rows: ROWS });
  const stoneAt = (col, row) => grown.grid[row][col];
  const MODES = [
    { mode: "gocalypse", label: "GC", name: "GoCalypse", text: "territory plus the prisoners you took, never more prisoners than territory; whatever stands is alive" },
    { mode: "japanese", label: "JP", name: "Japanese", text: "territory plus the prisoners you took, never more prisoners than territory (on 9x9 every one counts); dead groups come off at the end" },
    { mode: "chinese", label: "CN", name: "Chinese", text: "territory plus your side's stones on the board, prisoners don't count; dead groups come off at the end" },
  ].map((m, i) => ({ ...m, col: Math.max(0, Math.min(COLS - 1, START_COL - 1 + i)), row: MODE_ROW }));
  const SIZES = [9, 13, 19, 25].map((size, i) => ({ size, col: Math.max(0, Math.min(COLS - 1, START_COL + [-2, -1, 1, 2][i])), row: SIZE_ROW })); // two on each side of the centre
  // "?" between 13 and 19: main.js's RANDOM_SIZE, a board the server draws (14 to 18 lines).
  const RANDOM = { size: RANDOM_SIZE, label: "?", col: START_COL, row: SIZE_ROW };
  const SIZE_POINTS = [...SIZES, RANDOM].sort((a, b) => a.col - b.col); // every point of the size line, left to right
  const sizeAt = (col) => SIZE_POINTS.find((s) => s.col === col);
  const sizeLabel = (s) => s.label || String(s.size);
  const sizeFont = (s) => (s.label ? G.FONT_BIG : G.FONT_SMALL); // the small font has digits only
  const sizeName = (s) => (s === RANDOM ? "Random board" : `${s.size}×${s.size} board`);
  const modeAt = (col) => MODES.find((m) => m.col === col);
  const SMALL_BOARD = 9; // the board that starts on Japanese scoring
  let scoringCameWithBoard = false; // Japanese was picked by picking 9x9, not by hand
  // The Table line (tasks/2026-11-28_lobby_modes): a door for a table anyone may join, a key for a
  // private one, right of the centre. main.js keeps the pick (privatePicked / setPrivatePick).
  const DOOR = [".#####.", "#.....#", "#.....#", "#.....#", "#...#.#", "#.....#", "#.....#", "#.....#", "#######"];
  const KEY = [".##........", "#..#.......", "#..########", "#..#...#.#.", ".##........"];
  const TABLE = [
    { key: "open", priv: false, icon: DOOR, name: "Open table", text: "it shows as an island on the river, and anyone may sit down" },
    { key: "private", priv: true, icon: KEY, name: "Private table", text: "off the river: you get a link to pass on, and only those who open it can sit down" },
  ].map((t, i) => ({ ...t, col: START_COL + 1 + i, row: TABLE_ROW }));
  // Left of the centre, mirrored to them: a hare for a live table, a turtle for a correspondence
  // one. main.js keeps that pick too (pacePicked / setPacePick).
  const HARE = ["........#.#.", "........#.#.", "........###.", "...####.##.#", "..##########", ".##########.", "#.########..", "..##...##...", "..#.....#..."];
  const TURTLE = ["...#####....", "..#######...", ".##.##.##.##", ".###########", "#.#######...", "..##...##..."];
  const PACE = [
    { key: "live", pace: "live", icon: HARE, name: "Live table", text: "everyone sits down now and plays it through; leave, and a lantern keeper takes your seat" },
    // text is a function here: what it says about e-mail depends on whether the server sends any (main.js mailOffered).
    { key: "correspondence", pace: "correspondence", icon: TURTLE, name: "Correspondence table", text: () => (typeof mailOffered === "function" && mailOffered()
      ? "no clock, and your seat is kept while you are away. Ask for an e-mail when it is your move, at the table or under Your tables"
      : "no clock, and your seat is kept while you are away. No e-mail is sent yet: look under Your tables to see when it is your move") },
  ].map((t, i) => ({ ...t, col: START_COL - 2 + i, row: TABLE_ROW }));
  const TABLE_LINE = [...PACE, ...TABLE]; // every point of the Table line, left to right
  const tableAt = (col) => TABLE_LINE.find((t) => t.col === col);
  const tablePicked = (t) => (t.pace ? t.pace === pacePicked() : t.priv === privatePicked());
  /** Draws a mark from rows of "#", centred on (cx, cy). */
  function drawMark(s, rows, cx, cy, color) {
    const x0 = cx - (rows[0].length >> 1), y0 = cy - (rows.length >> 1);
    rows.forEach((r, j) => { for (let i = 0; i < r.length; i++) if (r[i] === "#") s.set(x0 + i, y0 + j, color); });
  }
  const KAYA_MARGIN = 6;
  const FRAME_TOP = 38, FRAME_LEFT = 34, FRAME_RIGHT = 12, FRAME_BOTTOM = 2; // the top holds your nameplate, then the bot initials and lamps; the bottom is thin, to keep the island low
  const FRONT = 5; // the deck's front face
  const CLIFF = 3; // earth face under the island's near shore

  const kayaW = (COLS - 1) * SP + 2 * KAYA_MARGIN, kayaH = (ROWS - 1) * SP + 2 * KAYA_MARGIN;
  const boardW = FRAME_LEFT + kayaW + FRAME_RIGHT, boardH = FRAME_TOP + kayaH + FRAME_BOTTOM;
  const deckH = boardH + FRONT;

  // The island: every point within a wobbly, saw-toothed margin of the deck.
  // Low sines make the outline wonky, a headland (bottom left, with the stone
  // lantern) and a cove (top right) break the box; teeth of random height make
  // the shore jagged.
  // The nine-line board is bigger than the seven-line one was: the grass round the deck is this
  // much narrower, so the home screen keeps its scale on a big window and the narrowest river
  // still has water beside the island for the sign and a lobby islet.
  const SHORE_SQUASH = 2.2;
  const bump = (a, at, width) => { const d = Math.atan2(Math.sin(a - at), Math.cos(a - at)) / width; return Math.exp(-d * d); };
  function shoreMargin(x, y) {
    const a = Math.atan2(y - deckH / 2, x - boardW / 2);
    let m = 14 + 5 * Math.sin(2 * a + 0.7) + 3.4 * Math.sin(3 * a + 2.1) + 2 * Math.sin(7 * a + 4.2) + 1 * Math.sin(13 * a + 1);
    m += 16 * bump(a, 2.35, 0.2) - 4 * bump(a, -0.75, 0.16) + 6 * bump(a, -2.2, 0.22) + 5 * bump(a, 0.35, 0.3);
    const u = ((a + Math.PI) / (2 * Math.PI)) * 150, q = Math.floor(u);
    m += (1 - Math.abs(2 * (u - q) - 1)) * (0.8 + hash2(q % 150, 0, 3) * 3.4) - 1.6;
    return Math.max(8, m);
  }
  function landRel(x, y) {
    const dx = x < 0 ? -x : x >= boardW ? x - boardW + 1 : 0;
    const dy = y < 0 ? -y : y >= deckH ? y - deckH + 1 : 0;
    return Math.hypot(dx * SHORE_SQUASH, dy * SHORE_SQUASH) < shoreMargin(x, y);
  }
  // Canvas = the island's bounding box, cliff included.
  let minX = 0, minY = 0, maxX = boardW - 1, maxY = deckH - 1;
  for (let y = -40; y < deckH + 40; y++) {
    for (let x = -40; x < boardW + 40; x++) {
      if (!landRel(x, y)) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y + CLIFF > maxY) maxY = y + CLIFF;
    }
  }
  const boardX = -minX, boardY = -minY;
  const W = maxX - minX + 1, H = maxY - minY + 1;
  const kayaX = boardX + FRAME_LEFT, kayaY = boardY + FRAME_TOP;
  const gridX = kayaX + KAYA_MARGIN, gridY = kayaY + KAYA_MARGIN;
  const boardRight = boardX + boardW, boardBottom = boardY + boardH, frontBottom = boardBottom + FRONT;
  const PLATE = { x: kayaX, y: boardY + 6, w: kayaW, h: 13 }; // P1, at the top of the frame over the bots
  const LAMP_Y = kayaY - 5; // the lamps' row in the top frame, under the bot names
  const NAME_Y = kayaY - 9; // foot of the bot initials
  const px = (col) => gridX + col * SP, py = (row) => gridY + row * SP;
  const idx = (x, y) => y * W + x;
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;

  // ---------------------------------------------------------------------------
  // Static layer: island (grass, shore, cliff), the deck with its frame, kaya,
  // grid, lamps, plate. Everything off the island stays transparent.
  // ---------------------------------------------------------------------------
  const R_NONE = 0, R_LAND = 1, R_CLIFF = 2, R_DECK = 3;
  const GRASS_TALL = G.sprite("isleGrassTall", ["T...T", "T.T.T", ".TTT."]);
  const region = new Uint8Array(W * H);
  const base = new G.Surface(W, H);
  base.fill(NONE);
  const inDeck = (x, y) => x >= boardX && x < boardRight && y >= boardY && y < frontBottom;
  (function buildStatic() {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (inDeck(x, y)) region[idx(x, y)] = R_DECK;
        else if (landRel(x - boardX, y - boardY)) region[idx(x, y)] = R_LAND;
      }
    }
    // Cliff: the island's near shore shows its earth face down to the water.
    const cliff = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (region[idx(x, y)] !== R_NONE) continue;
        for (let d = 1; d <= CLIFF; d++) {
          if (y - d >= 0 && region[idx(x, y - d)] === R_LAND) { cliff[idx(x, y)] = d; break; }
        }
      }
    }
    for (let i = 0; i < W * H; i++) if (cliff[i]) region[i] = R_CLIFF;

    const isLand = (x, y) => inside(x, y) && region[idx(x, y)] >= R_LAND && region[idx(x, y)] !== R_CLIFF;
    function toShore(x, y, max) {
      for (let d = 1; d <= max; d++) {
        for (let k = -d; k <= d; k++) {
          if (!isLand(x + k, y - d) || !isLand(x + k, y + d) || !isLand(x - d, y + k) || !isLand(x + d, y + k)) return d;
        }
      }
      return max + 1;
    }
    // Grass: teal on the night earth, a lit rim along the shore, patches inland.
    const patch = (x, y) => Math.sin(x * 0.19 + Math.sin(y * 0.11) * 2.2) * Math.sin(y * 0.16 + Math.sin(x * 0.07) * 1.8 + 1.3);
    const shade = (x, y) => // the deck's shadow falls down and to the right
      (x >= boardRight && x < boardRight + 3 && y >= boardY + 3 && y < frontBottom + 3) ||
      (y >= frontBottom && y < frontBottom + 3 && x >= boardX + 3 && x < boardRight + 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const r = region[idx(x, y)];
        if (r === R_LAND) {
          const d = toShore(x, y, 3);
          let c = K;
          // a rocky slate lip on the water, then a band of grass, then lawn in patches
          if (d === 1) c = hash2(x, y, 7) < 0.7 ? S : K;
          else if (shade(x, y)) c = K;
          else if (d === 2) c = hash2(x, y, 8) < 0.25 ? S : G.ditherOn(x, y, 0.5) ? T : K;
          else if (d === 3) c = G.ditherOn(x, y, 0.5) ? T : K;
          else {
            const p = patch(x, y);
            if (p > 0.5 && G.ditherOn(x, y, 0.25)) c = T;
            else if (p > 0.1 && G.ditherOn(x, y, 0.125)) c = T;
          }
          base.px[idx(x, y)] = c;
        } else if (r === R_CLIFF) {
          // earth face, wet and catching the light at the waterline
          const d = cliff[idx(x, y)];
          base.px[idx(x, y)] = d === CLIFF || (d === CLIFF - 1 && G.ditherOn(x, y, 0.5)) ? S : d === 1 && hash2(x, 0, 9) < 0.3 ? T : K;
        }
      }
    }
    // Tufts, flowers and pebbles over the grass, clear of the deck and its shadow.
    const clear = (x0, y0, w, h) => {
      for (let y = y0 - 1; y <= y0 + h; y++) {
        for (let x = x0 - 1; x <= x0 + w; x++) {
          if (!inside(x, y) || region[idx(x, y)] !== R_LAND || shade(x, y)) return false;
        }
      }
      return true;
    };
    for (let gy = 0; gy * 4 < H; gy++) {
      for (let gx = 0; gx * 6 < W; gx++) {
        const x = gx * 6 + Math.floor(hash2(gx, gy, 21) * 4), y = gy * 4 + Math.floor(hash2(gx, gy, 22) * 3);
        const roll = hash2(gx, gy, 23);
        const spr = roll < 0.04 ? G.SPRITES.flower : roll < 0.07 ? G.SPRITES.pebble : roll < 0.32 ? GRASS_TALL
          : roll < 0.62 ? G.SPRITES.grassTuft : roll < 0.82 ? G.SPRITES.grassTuftSmall : null;
        if (spr && clear(x, y, spr.w, spr.h)) base.blit(spr, x, y);
      }
    }
    // A rock or two on the shore.
    for (const [x, y] of [[boardX - 9, boardY + 30], [boardRight + 4, frontBottom - 30], [boardX + 20, frontBottom + 5]]) {
      const rx = x + (G.SPRITES.rock.w >> 1), ry = y + G.SPRITES.rock.h - 1;
      if (inside(rx, ry) && region[idx(rx, ry)] === R_LAND) base.blit(G.SPRITES.rock, x, y);
    }

    // Deck: dark lacquer frame. Its top/left/right edge dissolves into the grass the way the
    // island's own shore does — speckled grit reaching out into the grass, moss reaching onto
    // the stone, denser near the edge and thinning with distance — instead of a rim-light line
    // or a ruler-straight boundary against the background.
    base.rect(boardX, boardY, boardW, boardH, K);
    const ringOut = (x, y) => { // ring distance outside the frame's top/left/right (not the front face)
      if (y >= boardBottom) return -1;
      const dx = x < boardX ? boardX - x : x >= boardRight ? x - boardRight + 1 : 0;
      const dy = y < boardY ? boardY - y : 0;
      return dx && dy ? Math.max(dx, dy) + 1 : dx || dy;
    };
    for (let y = boardY - 3; y < boardBottom; y++) {
      for (let x = boardX - 3; x < boardRight + 3; x++) {
        if (!inside(x, y) || region[idx(x, y)] !== R_LAND) continue;
        const d = ringOut(x, y);
        if (d < 1 || d > 3) continue;
        const p = (4 - d) * 0.22, speck = hash2(x, y, 41);
        if (speck < p * 0.5) base.px[idx(x, y)] = K;
        else if (speck < p) base.px[idx(x, y)] = S;
      }
    }
    const ringIn = (x, y) => y >= boardBottom - 2 ? 99 : Math.min(x - boardX, boardRight - 1 - x, y - boardY);
    for (let y = boardY; y < boardBottom - 2; y++) {
      for (let x = boardX; x < boardRight; x++) {
        const d = ringIn(x, y);
        if (d > 2) continue;
        const p = (3 - d) * 0.16, speck = hash2(x, y, 43);
        if (speck < p) base.px[idx(x, y)] = speck < p * 0.4 ? T : S;
      }
    }
    // Front face: shadowed planks with slate seams.
    for (let y = boardBottom; y < frontBottom; y++) {
      for (let x = boardX; x < boardRight; x++) {
        const fy = y - boardBottom;
        base.set(x, y, fy >= 1 && fy <= 3 && (x - boardX) % 19 === 9 ? S : fy === 2 && (x - boardX) % 19 === 0 ? T : K);
      }
    }
    // Kaya, grid, and a hoshi on Start.
    base.rect(kayaX, kayaY, kayaW, kayaH, A);
    for (let c = 0; c < COLS; c++) for (let y = py(0); y <= py(ROWS - 1); y++) base.set(px(c), y, K);
    for (let r = 0; r < ROWS; r++) for (let x = px(0); x <= px(COLS - 1); x++) base.set(x, py(r), K);
    base.blitCentered(G.SPRITES.hoshi, px(START_COL), py(START_ROW));
    // The sizes written on their points in the board's ink, on a patch of bare kaya.
    for (const s of SIZE_POINTS) {
      const font = sizeFont(s), big = font === G.FONT_BIG ? 1 : 0, w = G.textWidth(font, sizeLabel(s));
      base.rect(px(s.col) - (w >> 1) - 1, py(s.row) - 3 - big, w + 2, 7 + big, A);
      G.drawText(base, font, sizeLabel(s), px(s.col) - (w >> 1), py(s.row) - 2 - big, K);
    }
    for (const m of MODES) { // the small font has digits only
      const w = G.textWidth(G.FONT_BIG, m.label);
      base.rect(px(m.col) - (w >> 1) - 1, py(m.row) - 4, w + 2, 8, A);
      G.drawText(base, G.FONT_BIG, m.label, px(m.col) - (w >> 1), py(m.row) - 3, K);
    }
    for (const tb of TABLE_LINE) { // the hare, the turtle, the door and the key, in the board's ink on bare kaya
      const w = tb.icon[0].length, h = tb.icon.length;
      base.rect(px(tb.col) - (w >> 1) - 1, py(tb.row) - (h >> 1) - 1, w + 2, h + 2, A);
      drawMark(base, tb.icon, px(tb.col), py(tb.row), K);
    }
    // Lamps in the top frame, three under each bot's initials: how much of the Night Market it uses.
    BOT_OPTIONS.forEach((o, c) => {
      for (let i = 0; i < 3; i++) {
        const lx = px(colOf(c)) + (i - 1) * 4, ly = LAMP_Y;
        if (i < o.items) {
          base.set(lx, ly, C);
          base.set(lx - 1, ly, A); base.set(lx + 1, ly, A); base.set(lx, ly - 1, A); base.set(lx, ly + 1, A);
        } else base.set(lx, ly, S);
      }
    });
    // Nameplate: a kaya tag set into the frame, ink rim, a lit top edge.
    base.rect(PLATE.x, PLATE.y, PLATE.w, PLATE.h, K);
    base.rect(PLATE.x + 1, PLATE.y + 1, PLATE.w - 2, PLATE.h - 2, A);
    for (let x = PLATE.x + 2; x < PLATE.x + PLATE.w - 2; x++) if (G.ditherOn(x, PLATE.y + 1, 0.5)) base.set(x, PLATE.y + 1, C);
  })();
  const noLight = new Uint8Array(W * H);
  for (let y = kayaY; y < kayaY + kayaH; y++) for (let x = kayaX; x < kayaX + kayaW; x++) noLight[idx(x, y)] = 1;

  // ---------------------------------------------------------------------------
  // Ambient life on the island: reeds on the shore, fireflies over the grass
  // ---------------------------------------------------------------------------
  const r = rng(5);
  const shoreAt = (x, fromBottom) => { // the last land pixel of column x, from below or above
    if (fromBottom) { for (let y = H - 1; y >= 0; y--) if (region[idx(x, y)] === R_LAND) return y; }
    else { for (let y = 0; y < H; y++) if (region[idx(x, y)] === R_LAND) return y; }
    return -1;
  };
  const reeds = [];
  for (const [fx, bottom, anim] of [[0.08, true, "reedsTall"], [0.16, true, "reedsShort"], [0.9, true, "reedsTall"], [0.12, false, "reedsShort"], [0.86, false, "reedsShort"]]) {
    const x = Math.round(W * fx), y = shoreAt(x, bottom);
    if (y >= 0) reeds.push({ anim, x: x - 3, y: y - ANIMS[anim].frames[0].h + (bottom ? 1 : 4), phase: r() * 3 });
  }
  // The stone lantern on the headland: its tip is the land furthest out that way.
  const toro = (() => {
    const f0 = ANIMS.toro.frames[0], ux = Math.cos(2.35), uy = Math.sin(2.35);
    let best = -Infinity, tx = 0, ty = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const along = (x - W / 2) * ux + (y - H / 2) * uy;
        if (region[idx(x, y)] === R_LAND && along > best) { best = along; tx = x; ty = y; }
      }
    }
    return { x: Math.round(tx - ux * 12 - f0.w / 2), y: Math.round(ty - uy * 10 - f0.h) };
  })();
  const fireflies = [
    [boardX - 6, boardY + 50, 3, 20], [boardRight + 6, boardY + 70, 3, 24], [boardX + boardW * 0.35, frontBottom + 6, 22, 2], [boardX + boardW * 0.7, boardY - 6, 20, 2],
  ].map(([cx, cy, ax, ay]) => ({ cx, cy, ax, ay, fx: 0.25 + r() * 0.35, fy: 0.3 + r() * 0.4, p1: r() * 6.28, p2: r() * 6.28, period: 3 + r() * 3, phase: r() }));

  function animFrame(name, t, phase) {
    const a = ANIMS[name], n = a.frames.length;
    return a.frames[((Math.floor(t * a.fps + (phase || 0) * n) % n) + n) % n];
  }

  // ---------------------------------------------------------------------------
  // Play state: stones mirror main.js's bot picks, one stone per seat (row)
  // ---------------------------------------------------------------------------
  const seated = BOT_OPTIONS.map(() => []); // per bot (its place in BOT_OPTIONS): the seats (rows) holding its black stone, oldest first
  const ownerOf = (seat) => seated.findIndex((have) => have.includes(seat));
  let startStone = false, startAt = 0;
  let effects = [];
  let hover = null; // {col, row} under the pointer
  let cursor = { col: colOf(0), row: 0 }; // keyboard point, shown while the board has focus; the edge columns offer nothing, and it never goes there
  let homeCol = colOf(0); // the column the keyboard last chose: up and down keep to it, past the lines that have no point there
  let keyboard = false;
  let message = null, messageUntil = 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const now = () => performance.now() / 1000;

  /** Brings the stones in line with the picks (joining clears them; the welcome menu shares them). */
  function reconcile(time) {
    BOT_OPTIONS.forEach((o, bot) => {
      const want = botPicks.get(o.id) || 0, have = seated[bot];
      while (have.length > want) have.pop();
      for (let s = 0; have.length < want && s < SEATS; s++) if (ownerOf(s) < 0) have.push(s);
    });
    // The Start stone stays while the join is under way, and goes when it failed or we are back.
    if (startStone && !joinButton.disabled && time - startAt > 0.6) startStone = false;
  }

  function say(text) {
    message = text;
    messageUntil = now() + 4;
    updateCaption();
    announce(text);
  }
  /** Tells screen readers what just happened (the caption itself follows the pointer, so it stays quiet). */
  function announce(text) {
    if (!announceEl) return;
    announceEl.textContent = "";
    requestAnimationFrame(() => { announceEl.textContent = text; });
  }

  function capture(bot, row, time) {
    const have = seated[bot], col = colOf(bot);
    have.splice(have.indexOf(row), 1);
    changePick(BOT_OPTIONS[bot].id, -1);
    effects.push(PS.captureEffect(col, row, stoneAt(col, row), time));
  }

  function act(point, color) {
    if (!point) return;
    const time = now();
    if (isFree(point.col, point.row)) return announce(NOTHING); // only the keyboard comes by here: no stone
    if (point.row === MODE_ROW) {
      const m = modeAt(point.col);
      if (!m) return;
      if (color === "white") return say("Play a black stone on a mode to pick how the next table counts.");
      if (m.mode === scoringPick()) return say(`${m.name} scoring is picked already.`);
      setScoringPick(m.mode);
      scoringCameWithBoard = false; // picked by hand: it stays whatever board is picked next
      effects.push(PS.placeEffect(m.col, m.row, stoneAt(m.col, m.row), time));
      announce(`${m.name} scoring picked.`);
      return updateCaption();
    }
    if (point.row === SIZE_ROW) {
      const s = sizeAt(point.col);
      if (!s) return;
      if (color === "white") return say("Play a black stone on a size to pick the board for the next table.");
      if (s.size === boardSizePick()) return say(`${sizeName(s)} is picked already.`);
      setBoardSize(s.size);
      effects.push(PS.placeEffect(s.col, s.row, stoneAt(s.col, s.row), time));
      // A 9x9 table starts on Japanese scoring: on so small a board one colour is usually taken
      // off, and GoCalypse scoring's cap then leaves its two players on nothing. GoCalypse can
      // still be picked, and a scoring picked by hand is never changed.
      let also = "";
      const withBoard = (mode) => {
        const m = MODES.find((o) => o.mode === mode);
        setScoringPick(mode);
        effects.push(PS.placeEffect(m.col, m.row, stoneAt(m.col, m.row), time));
        return m.name;
      };
      if (s.size === SMALL_BOARD && scoringPick() === "gocalypse") {
        also = ` ${withBoard("japanese")} scoring picked with it: on a board this small it leaves fewer players on nothing. GoCalypse can still be picked.`;
        scoringCameWithBoard = true;
      } else if (s.size !== SMALL_BOARD && scoringCameWithBoard && scoringPick() === "japanese") {
        also = ` ${withBoard("gocalypse")} scoring is back.`;
        scoringCameWithBoard = false;
      }
      announce(`${sizeName(s)} picked.${also}`);
      return updateCaption();
    }
    if (point.row === TABLE_ROW) {
      const tb = tableAt(point.col);
      if (!tb) return;
      if (color === "white") return say(tb.pace ? "Play a black stone on the hare or the turtle to pick the next table's pace." : "Play a black stone on the door or the key to pick who may sit down at the next table.");
      if (tablePicked(tb)) return say(`${tb.name} is picked already.`);
      if (tb.pace) setPacePick(tb.pace);
      else setPrivatePick(tb.priv);
      effects.push(PS.placeEffect(tb.col, tb.row, stoneAt(tb.col, tb.row), time));
      announce(`${tb.name} picked.`);
      return updateCaption();
    }
    if (point.row === START_ROW) {
      if (color === "white") return say("A white stone takes a bot off. Play black on Start to begin.");
      if (joinButton.disabled || startStone) return say(lobbyStatus.textContent || "Hold on a moment...");
      startStone = true;
      startAt = time;
      effects.push(PS.placeEffect(START_COL, START_ROW, stoneAt(START_COL, START_ROW), time));
      setTimeout(() => joinButton.click(), reduced.matches ? 0 : 320);
      return updateCaption();
    }
    const bot = botOf(point.col), o = BOT_OPTIONS[bot], have = seated[bot];
    if (have.includes(point.row) || color === "white") {
      // White captures: the stone clicked, or the column's newest one.
      const seat = have.includes(point.row) ? point.row : have[have.length - 1];
      if (seat === undefined) return say(`No ${o.name} on the board to take off.`);
      capture(bot, seat, time);
      announce(`${o.name} taken off ${seatName(seat)}.`);
      return updateCaption();
    }
    // Black on a seat another bot holds: that bot is captured and this one takes the seat.
    const other = ownerOf(point.row);
    if (other >= 0) capture(other, point.row, time);
    const replaced = other >= 0 ? ` ${BOT_OPTIONS[other].name} taken off.` : "";
    if (pickedTotal() >= MAX_BOTS) return say(`${MAX_BOTS} bots at most. Capture one with a white stone first.`);
    have.push(point.row);
    changePick(o.id, 1);
    effects.push(PS.placeEffect(point.col, point.row, stoneAt(point.col, point.row), time));
    announce(`${o.name} seated as ${seatName(point.row)}.${replaced}`);
    updateCaption();
  }

  // ---------------------------------------------------------------------------
  // Caption under the scene: what the point under the pointer does
  // ---------------------------------------------------------------------------
  const touch = window.matchMedia("(pointer: coarse)");
  const seatName = (seat) => `Player ${seat + 2}`;
  function startText() {
    const n = pickedTotal(), size = boardSizePick();
    const board = size === 13 ? "" : size === RANDOM.size ? " on a board of a random size" : ` on a ${size}×${size} board`;
    const slow = pacePicked() === "correspondence";
    if (privatePicked()) return `Start: play a black stone here to open a private ${slow ? "correspondence " : ""}table${board}${n ? ` with ${n} bot${n === 1 ? "" : "s"}` : ""}. You get a link to pass on.`;
    if (n === 0 && slow) return `Start: play a black stone here to join a correspondence table with other players${board}. Your seat is kept while you are away.`;
    if (n === 0) return `Start: play a black stone here to join a table with other players${board}.`;
    const open = 3 - n; // four seats, one of them yours
    return `Start ${slow ? "a correspondence table " : ""}with ${n} bot${n === 1 ? "" : "s"}${board}: play a black stone here.` +
      (open > 0 ? ` ${open === 1 ? "One seat stays" : `${open} seats stay`} open for other players.` : "");
  }
  const SIZE_TEXT = {
    9: "pure Go for four, and quick: no Night Market, Kata, haiku, river creatures or storm",
    13: "the table GoCalypse is made for, about 60 moves each",
    19: "the full Go board: a longer night, about 130 moves each, and up to six bolts a storm",
    25: "a very long night, about 225 moves each, and up to eleven bolts a storm",
    [RANDOM.size]: "a surprise: the table draws its board when it opens, 14 to 18 lines, somewhere between 13×13 and 19×19",
  };
  function sizeText(s) {
    const picked = s.size === boardSizePick() ? " (picked)" : ": play a black stone here to pick it";
    return `${sizeName(s)}${picked}. ${SIZE_TEXT[s.size][0].toUpperCase()}${SIZE_TEXT[s.size].slice(1)}.`;
  }
  function tableText(tb) {
    const picked = tablePicked(tb) ? " (picked)" : ": play a black stone here to pick it";
    const text = typeof tb.text === "function" ? tb.text() : tb.text;
    return `${tb.name}${picked}. ${text[0].toUpperCase()}${text.slice(1)}.`;
  }
  function modeText(m) {
    const picked = m.mode === scoringPick() ? " (picked)" : ": play a black stone here to pick it";
    return `${m.name} scoring${picked}. ${m.text[0].toUpperCase()}${m.text.slice(1)}.`;
  }
  // The sign in the river (#lobby-sign): the caption's words for the eye. It stands while the pointer is on
  // the island, the keyboard is on the board, a message is being told, or a lobby islet holds it
  // (lobbyIslets.js holdSign); otherwise it is under water, keeping its last words as it sinks.
  const signEl = document.getElementById("lobby-sign");
  const signTextEl = document.getElementById("lobby-sign-text");
  let pointerOn = false, held = false;
  function refreshSign() {
    if (!signEl || !signTextEl) return;
    const up = pointerOn || keyboard || held || (!!message && now() < messageUntil);
    if (up && signTextEl.textContent !== captionEl.textContent) signTextEl.textContent = captionEl.textContent;
    signEl.classList.toggle("up", up);
  }
  wrap.addEventListener("pointerenter", () => { pointerOn = true; refreshSign(); });
  wrap.addEventListener("pointerleave", () => { pointerOn = false; refreshSign(); });
  new MutationObserver(refreshSign).observe(captionEl, { childList: true, characterData: true, subtree: true }); // an islet writes the caption itself

  const NOTHING = "Nothing to play on this point. Stones go on a bot's seat, Start, a scoring mode, a board size, or a mark of the Table line.";
  function updateCaption() {
    let text;
    const p = keyboard ? cursor : hover;
    if (message && now() < messageUntil) text = message;
    else if (p && p.row === START_ROW && p.col === START_COL) text = startText();
    else if (p && isFree(p.col, p.row)) text = NOTHING;
    else if (p && p.row === TABLE_ROW) text = tableText(tableAt(p.col));
    else if (p && p.row === SIZE_ROW) text = sizeText(sizeAt(p.col));
    else if (p && p.row === MODE_ROW) text = modeText(modeAt(p.col));
    else if (p) {
      const o = BOT_OPTIONS[botOf(p.col)];
      text = `${o.name} as ${seatName(p.row)}, ${o.kind.toLowerCase()} (${o.itemsLabel.toLowerCase()}): ${o.desc}`;
    } else {
      const n = pickedTotal();
      text = (touch.matches
        ? "You are Player 1. Tap a bot's column in a seat's row to put that bot there, tap its stone to take it off, then tap Start."
        : "You are Player 1. A black stone (left click) seats a column's bot as that row's player, a white stone (right click) takes it off. Then play on Start.");
      if (n) text = `${n} of ${MAX_BOTS} bots seated. ` + text;
    }
    if (captionEl.textContent !== text) captionEl.textContent = text;
    refreshSign();
    for (const el of labelsEl.children) {
      const row = el.dataset.row === undefined ? -1 : Number(el.dataset.row);
      const col = el.dataset.col === undefined ? -1 : Number(el.dataset.col);
      el.classList.toggle("hot", !!p && !isFree(p.col, p.row) && (p.row === row || (p.row < SEATS && p.col === col)));
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  const surf = new G.Surface(W, H);
  const ctx = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;
  const image = ctx.createImageData(W, H);

  function render(real) {
    const t = reduced.matches ? 0 : Math.floor(real * 10) / 10; // ambient at the scene's 10 fps
    surf.copyFrom(base);
    for (const rd of reeds) surf.blit(animFrame(rd.anim, t, rd.phase / 3), rd.x, rd.y);
    const toroFrame = Math.floor(t * ANIMS.toro.fps) % ANIMS.toro.frames.length;
    const toroSpr = ANIMS.toro.frames[toroFrame];
    surf.ramp(G.LIGHT, toro.x + (toroSpr.w >> 1), toro.y + 9, 15 + (toroFrame === 1 ? 2 : 0), 0.55, 1, noLight);
    surf.blit(G.SPRITES.rock, toro.x - 3, toro.y + toroSpr.h - 4);
    surf.blit(toroSpr, toro.x, toro.y);

    // stones: shadows first, then the stones, skipping any a placement is still dropping
    const busy = new Set(effects.filter((e) => e.kind === "place" && !PS.effectDone(e, real, reduced.matches)).map((e) => `${e.x},${e.y}`));
    const stones = [];
    seated.forEach((have, bot) => have.forEach((row) => stones.push({ col: colOf(bot), row })));
    if (startStone) stones.push({ col: START_COL, row: START_ROW });
    const picked = SIZE_POINTS.find((s) => s.size === boardSizePick());
    if (picked) stones.push({ col: picked.col, row: picked.row });
    const pickedMode = MODES.find((m) => m.mode === scoringPick());
    if (pickedMode) stones.push({ col: pickedMode.col, row: pickedMode.row });
    const pickedMarks = TABLE_LINE.filter(tablePicked); // one of the hare and the turtle, one of the door and the key
    for (const m of pickedMarks) stones.push({ col: m.col, row: m.row });
    for (const s of stones) {
      if (!busy.has(`${s.col},${s.row}`)) surf.blitCentered(G.stoneSprite(stoneAt(s.col, s.row)), px(s.col) + 1, py(s.row) + 1, { color: K, coverage: 0.5 });
    }
    for (const s of stones) if (!busy.has(`${s.col},${s.row}`)) surf.blitCentered(G.stoneSprite(stoneAt(s.col, s.row)), px(s.col), py(s.row));
    // The picked size and mode still read on their stones, in cream with an ink edge, so any stone carries them.
    const inkText = (font, text, x, y) => {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) G.drawText(surf, font, text, x + dx, y + dy, K);
      G.drawText(surf, font, text, x, y, C);
    };
    if (picked && !busy.has(`${picked.col},${picked.row}`)) {
      const font = sizeFont(picked), w = G.textWidth(font, sizeLabel(picked));
      inkText(font, sizeLabel(picked), px(picked.col) - (w >> 1), py(picked.row) - (font === G.FONT_BIG ? 3 : 2));
    }

    if (pickedMode && !busy.has(`${pickedMode.col},${pickedMode.row}`)) {
      const w = G.textWidth(G.FONT_BIG, pickedMode.label);
      inkText(G.FONT_BIG, pickedMode.label, px(pickedMode.col) - (w >> 1), py(pickedMode.row) - 3);
    }
    // A picked mark of the Table line keeps its size on its stone (no ink edge, which would make it a
    // pixel bigger all round): cream on the stone's dark parts, ink on its light ones.
    for (const pickedTable of pickedMarks) {
      if (busy.has(`${pickedTable.col},${pickedTable.row}`)) continue;
      const rows = pickedTable.icon, x0 = px(pickedTable.col) - (rows[0].length >> 1), y0 = py(pickedTable.row) - (rows.length >> 1);
      rows.forEach((r, j) => {
        for (let i = 0; i < r.length; i++) {
          if (r[i] !== "#" || !inside(x0 + i, y0 + j)) continue;
          const under = surf.px[idx(x0 + i, y0 + j)];
          surf.set(x0 + i, y0 + j, under === C || under === A ? K : C);
        }
      });
    }

    // the point under the pointer (or the keyboard cursor): its own stone as the game's hover stone over an
    // empty point; over a placed stone nothing at all
    const p = keyboard ? cursor : hover;
    if (p) {
      const col = p.col;
      const taken = isFree(col, p.row) ? true // nothing to play: no hover stone, only the keyboard's reticle
        : p.row < SEATS ? seated[botOf(col)].includes(p.row)
        : p.row === TABLE_ROW ? pickedMarks.some((m) => m.col === col)
        : p.row === MODE_ROW ? !!pickedMode && pickedMode.col === col
        : p.row === SIZE_ROW ? !!picked && picked.col === col
        : startStone;
      if (!taken) PS.drawHoverStone(surf, G.stoneSprite(stoneAt(col, p.row)), px(col), py(p.row), t, reduced.matches);
      if (keyboard) surf.blitCentered(animFrame("reticle", t), px(col), py(p.row));
    }
    // Start invites a stone: the game's target reticle breathing on the star point while it is free.
    if (!startStone && !keyboard) surf.blitCentered(animFrame("reticle", t), px(START_COL), py(START_ROW));

    // effects in flight: stones landing, captured stones floating off as lanterns
    effects = effects.filter((e) => !PS.effectDone(e, real, reduced.matches));
    for (const e of effects) {
      const glow = PS.drawEffect(surf, e, real - e.start, px(e.x), py(e.y), reduced.matches);
      if (glow) surf.ramp(G.LIGHT, glow.x, glow.y, glow.r, 0.6, 1, noLight);
    }

    // fireflies over the grass
    for (const ff of fireflies) {
      const u = frac(t / ff.period + ff.phase);
      const frame = u < 0.3 ? -1 : u < 0.55 ? 0 : u < 0.62 ? 1 : u < 0.8 ? 2 : u < 0.88 ? 1 : 3;
      if (frame < 0) continue;
      const x = Math.round(ff.cx + ff.ax * Math.sin(t * ff.fx + ff.p1)), y = Math.round(ff.cy + ff.ay * Math.sin(t * ff.fy + ff.p2));
      if (frame === 2) surf.ramp(G.LIGHT, x, y, 3.5, 0.7, 1, noLight);
      surf.blitCentered(ANIMS.firefly.frames[frame], x, y);
    }

    // off the island stays see-through, so the river shows
    surf.toRGBA(image.data);
    for (let i = 0; i < W * H; i++) if (surf.px[i] === NONE) image.data[i * 4 + 3] = 0;
    ctx.putImageData(image, 0, 0);
  }

  // ---------------------------------------------------------------------------
  // Labels over the frame (seats, names, market, Start, P1) and the nameplate's input
  // ---------------------------------------------------------------------------
  function addLabel(text, row, y, cls) {
    const el = document.createElement("span");
    el.className = "board-label" + (cls ? " " + cls : "");
    el.textContent = text;
    if (row !== null) el.dataset.row = String(row);
    el.style.top = `${(y / H) * 100}%`;
    el.style.right = `${((W - kayaX + 5) / W) * 100}%`;
    labelsEl.appendChild(el);
    return el;
  }
  /** A bot's initial over its column. Hovering them shows its name and what it does in a tip on the kaya. */
  function addBotLabel(o, col) {
    const el = document.createElement("span");
    el.className = "board-label bot" + (col === 0 ? " tip-start" : col === COLS - 1 ? " tip-end" : "");
    el.dataset.col = String(col);
    el.dataset.id = o.id;
    const tip = document.createElement("span");
    tip.className = "bot-tip";
    const name = document.createElement("b");
    name.textContent = o.name;
    const kind = document.createElement("span");
    kind.className = "kind";
    kind.textContent = o.kind;
    const items = document.createElement("span"); // its own line (review D4: a line break, not a middle dot)
    items.className = "items";
    items.textContent = o.itemsLabel;
    tip.append(name, kind, items, o.desc);
    el.append(o.name.slice(0, 1), tip); // the names are Go terms with distinct first letters
    el.style.left = `${((px(col) + 0.5) / W) * 100}%`;
    el.style.top = `${((NAME_Y + 1) / H) * 100}%`;
    labelsEl.appendChild(el);
    return el;
  }
  BOT_OPTIONS.forEach((o, bot) => addBotLabel(o, colOf(bot)));
  for (let s = 0; s < SEATS; s++) addLabel(`P${s + 2}`, s, py(s) + 0.5);
  addLabel("Bots", null, NAME_Y + 1, "bots-head");
  addLabel("Item buys", null, LAMP_Y + 0.5, "market").title = "How often each bot buys Night Market items: 0 to 3 lit lanterns";
  addLabel("Start", START_ROW, py(START_ROW) + 0.5, "start");
  addLabel("Scoring", MODE_ROW, py(MODE_ROW) + 0.5, "start");
  addLabel("Size", SIZE_ROW, py(SIZE_ROW) + 0.5, "start");
  addLabel("Table", TABLE_ROW, py(TABLE_ROW) + 0.5, "start");
  addLabel("P1", null, PLATE.y + PLATE.h / 2, "name");
  Object.assign(plateEl.style, {
    left: `${(PLATE.x / W) * 100}%`,
    top: `${(PLATE.y / H) * 100}%`,
    width: `${(PLATE.w / W) * 100}%`,
    height: `${(PLATE.h / H) * 100}%`,
  });

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  function pointAt(evt) {
    const rect = canvas.getBoundingClientRect();
    const nx = ((evt.clientX - rect.left) * W) / rect.width, ny = ((evt.clientY - rect.top) * H) / rect.height;
    const col = Math.round((nx - gridX) / SP), row = Math.round((ny - gridY) / SP);
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS || isFree(col, row) || (row === SIZE_ROW && !sizeAt(col)) || (row === MODE_ROW && !modeAt(col))) return null;
    if (Math.abs(nx - px(col)) > SP / 2 || Math.abs(ny - py(row)) > SP / 2) return null;
    return { col, row };
  }
  canvas.addEventListener("pointermove", (evt) => {
    keyboard = false;
    const next = pointAt(evt);
    if (!next || !hover || next.row !== hover.row || next.col !== hover.col) message = null; // a new point: its own caption
    hover = next;
    canvas.style.cursor = hover ? "pointer" : "";
    updateCaption();
  });
  canvas.addEventListener("pointerleave", () => {
    hover = null;
    updateCaption();
  });
  canvas.addEventListener("pointerdown", (evt) => {
    if (evt.button !== 0 && evt.button !== 2) return;
    keyboard = false;
    act(pointAt(evt), evt.button === 2 ? "white" : "black");
  });
  canvas.addEventListener("contextmenu", (evt) => evt.preventDefault());
  canvas.addEventListener("keydown", (evt) => {
    const k = evt.key;
    const move = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k];
    if (move) {
      evt.preventDefault();
      keyboard = true;
      const row = Math.max(0, Math.min(TABLE_ROW, cursor.row + move[1])); // the last row offers nothing: out of reach
      message = null; // a new point: its own caption, as under the pointer
      let col = move[0] ? Math.max(1, Math.min(COLS - 2, cursor.col + move[0])) : homeCol;
      const line = row === TABLE_ROW ? TABLE_LINE : row === SIZE_ROW ? SIZE_POINTS : row === MODE_ROW ? MODES : null;
      if (line) {
        // Only its own points are on this line: step along them, or come to the nearest.
        const at = line.findIndex((s) => s.col === cursor.col && cursor.row === row);
        const near = (c) => line.reduce((best, s) => (Math.abs(s.col - c) < Math.abs(best.col - c) ? s : best), line[0]);
        col = at >= 0 && move[0] ? line[Math.max(0, Math.min(line.length - 1, at + move[0]))].col : near(col).col;
      }
      if (move[0]) homeCol = col;
      cursor = { col, row };
      updateCaption();
      announce(captionEl.textContent); // the keyboard's point, read out as it moves
    } else if (k === "Enter" || k === " ") {
      evt.preventDefault();
      keyboard = true;
      act(cursor, "black");
    } else if (k === "Delete" || k === "Backspace" || k === "x") {
      evt.preventDefault();
      keyboard = true;
      act(cursor, "white");
    }
  });
  canvas.addEventListener("focus", () => { keyboard = canvas.matches(":focus-visible"); updateCaption(); });
  canvas.addEventListener("blur", () => { keyboard = false; updateCaption(); });

  // For logo.js, which lays the island in its river and sizes it (wrap's --np),
  // and for tests: the island's outline and the board's points in native px.
  // lobbyIslets.js hands the caption back with refreshCaption once the pointer leaves an islet;
  // main.js says with scoringByHand that a scoring was picked elsewhere (the waiting line), so no board size changes it.
  const solid = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) solid[i] = region[i] !== R_NONE ? 1 : 0;
  window.GoLobbyIsland = { modes: MODES, W, H, solid, wrap, point: (col, row) => ({ x: px(col), y: py(row) }), cols: COLS, rows: ROWS, startRow: START_ROW, startCol: START_COL, freeRow: FREE_ROW, freeCol: FREE_COL, colOf, tengen: grown.tengen, stoneAt, sizes: SIZES, random: RANDOM, table: TABLE, pace: PACE, tableRow: TABLE_ROW, refreshCaption: updateCaption, holdSign: (on) => { held = !!on; refreshSign(); }, scoringByHand: () => { scoringCameWithBoard = false; } };
  updateCaption();

  function tick() {
    requestAnimationFrame(tick);
    if (lobby.hidden || document.hidden) return;
    const time = now();
    reconcile(time);
    if (message && time >= messageUntil) { message = null; updateCaption(); }
    render(time);
  }
  requestAnimationFrame(tick);
})();

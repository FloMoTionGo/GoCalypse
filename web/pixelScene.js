// GoCalypse pixel scene: a lantern-festival riverbank with the Go board as a
// wooden deck. Renders the whole scene at native resolution into a palette
// surface (see sprites.js) and hands back RGBA for putImageData. Pure JS, no
// DOM access: runs unchanged in Node for verification renders.
//
// Browser: `window.GoPixelScene` (needs sprites.js loaded first).
// Node:    `require("./pixelScene.js")`.
(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const G = isNode ? require("./sprites.js") : root.GoSprites;
  const api = factory(G);
  if (isNode) module.exports = api;
  else root.GoPixelScene = api;
})(typeof self !== "undefined" ? self : this, function (G) {
  "use strict";

  const { K, C, A, T, S } = G.INDEX;
  const ANIMS = G.ANIMS;

  // A seed grows in three steps, one round each; mirrors server/src/rules/seed.ts.
  const SEED_ROUNDS = 3;
  const SEED_SPRITES = [() => G.SPRITES.seedBoard, () => G.SPRITES.sproutBoard, () => G.SPRITES.saplingBoard];
  /** A seed's step (1 seed, 2 sprout, 3 sapling) from the turns it has left; a ko-delayed one stays a sapling. */
  function seedStep(until, turnCount, seats) {
    const roundsLeft = Math.ceil((until - turnCount) / Math.max(1, seats));
    if (!Number.isFinite(roundsLeft)) return 1; // no timer known: draw it as planted
    return Math.min(SEED_ROUNDS, Math.max(1, SEED_ROUNDS + 1 - roundsLeft));
  }

  // ---------------------------------------------------------------------------
  // Layout (native pixels)
  // ---------------------------------------------------------------------------
  const SPACING = 16; // native px between grid lines (x2 = today's 32 CSS px)
  const FRAME = 12; // dark lacquer frame band around the kaya (holds the labels)
  const LABEL_GAP = 2; // px between the row letters / column numbers and the wooden board
  const KAYA_MARGIN = 6; // kaya between the outer grid line and the frame
  const FRONT = 5; // visible front face of the deck
  // The deck is a pier standing in the river: water runs all the way round it.
  const TOP_BANK = 10; // far bank at the very top (the lantern garland hangs here)
  const TOP_WATER = 13; // river above the deck
  const LEFT = 13; // river left of the deck, running off the left edge
  const STREAM = 13; // river right of the deck
  const RIGHT_BANK = 2; // bank sliver at the right edge (reeds)
  const RIVER = 30; // river below the deck (incl. the near bank strip)
  const FAR_BANK = 4; // near-camera bank at the very bottom
  // The landing (tasks/2026-11-07_turn_landing/PLAN.md): left of the deck, one island a
  // seat in turn order, water all round each, then the old left channel. An island is a
  // small deck of the deck's make; its top carries the players panel's row (main.js).
  const ISLAND_WATER = 12; // water left of the islands
  const ISLAND_W = 126, ISLAND_H = 42, ISLAND_FRONT = 3; // an island: its top (frame and kaya) and front face
  const ISLAND_FRAME = 2; // the lacquer band round an island's kaya
  const ISLAND_GAP = 8; // water between an island's tip and the old left channel
  const LANDING_W = ISLAND_WATER + ISLAND_W + ISLAND_GAP;
  const LANDING_LOOP = 120; // s: every drifting lantern's loop closes a whole number of times in it
  const AMBIENT_FPS = 10;
  const FESTIVAL_SECONDS = 34; // the Lantern Festival: from the first lantern's rise to the last one's sinking
  const FESTIVAL_DARK_FADE = 3; // seconds the night takes to fall, and to lift
  const FESTIVAL_DARKNESS = 0.5; // the night: a see-through black layer over the whole scene, this strong at its height
  const FESTIVAL_LIGHT_R = 24; // how far a festival lantern's glow reaches into the night, onto the board too
  const STONE_LANTERN_LIGHT_R = 19; // and the stone lantern's, while it burns
  /**
   * How dark the festival has made the scene `time` seconds on the clock, 0..1: in, held, out.
   * Times FESTIVAL_DARKNESS it is the share of its light a pixel loses (applyNight); the page
   * lays the same night over what it draws on the scene itself (main.js shadePlayers).
   */
  function festivalDark(fest, time, reduced) {
    const el = time - fest.start;
    if (el < 0 || el >= FESTIVAL_SECONDS) return 0;
    if (reduced) return 1;
    return Math.min(1, el / FESTIVAL_DARK_FADE, (FESTIVAL_SECONDS - el) / FESTIVAL_DARK_FADE);
  }

  /** The festival's layout seed: the same on every screen, different for each game and each seat that lights one. */
  function festivalSeed(roomId, by) {
    const key = `${roomId}:${by}`;
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  // The Night Market (tasks/2026-11-07_night_market_water/PLAN.md): a strip of water right of the
  // lantern channel, the bank moved out past it, and seven small boats loose in it, each held at
  // the bow by a pole fixed in the riverbed.
  const MARKET_W = 72;
  const MOOR_X = [16, 54, 14, 52, 16, 54, 18]; // each boat's middle, from the strip's left edge
  const MOOR_FLIP = [0, 1, 0, 1, 0, 1, 0]; // bow right: the string trails left, away from the bank
  const MOOR_DOWN = [0, 32, 80, 116, 164, 202, 258]; // how far down the strip each lies at 19x19 ...
  const MOOR_SPAN = 258, MOOR_FIRST = 42; // ... the span of those, and the first waterline below the deck's top
  const MOOR_SPAN_MIN = 212, MOOR_GAP = 32; // a small board's span runs on past the deck; the rows between two boats
  const MARKET_BOB_W = Math.PI / 2; // twice in 8 s
  const LANTERN_LAG = 0.6; // s: how late the hovering lantern answers its boat
  const MAST = 21; // the rows from the hull's top up to where the tag hangs, under the lantern
  // The PASS sign (drawPassSign): how long it holds, then how long it takes to dither away.
  const PASS_HOLD = 1.6, PASS_FADE = 0.7;
  const PASS_SIGN_SECONDS = PASS_HOLD + PASS_FADE;
  const BLINK_SECONDS = 0.5; // a picked stone's ember: on for BLINK_ON of every BLINK_SECONDS
  const BLINK_ON = 0.3;

  // Region codes for the static layer.
  const R_BANK = 0, R_WATER = 1, R_FRAME = 2, R_KAYA = 3, R_FRONT = 4, R_ISLAND = 5;

  /** The seven moorings of a scene: each boat's middle and waterline, its heading and its pole. */
  function marketMoorings(x0, boardY, board) {
    const span = Math.max(board - 66, MOOR_SPAN_MIN);
    let last = -MOOR_GAP;
    return MOOR_DOWN.map((down, i) => {
      last = Math.max(Math.round((down * span) / MOOR_SPAN), last + MOOR_GAP);
      const cx = x0 + MOOR_X[i], flip = !!MOOR_FLIP[i];
      return { i, cx, wl: boardY + MOOR_FIRST + last, flip, poleX: cx + (flip ? 14 : -14) };
    });
  }

  /** The smallest table is pure Go: no market on the water, no hand on the stage (server/src/rooms/sizes.ts). */
  const isPureGo = (size) => size === 9;

  function computeLayout(size) {
    const grid = (size - 1) * SPACING;
    const kaya = grid + 2 * KAYA_MARGIN;
    const board = kaya + 2 * FRAME;
    const boardX = LANDING_W + LEFT, boardY = TOP_BANK + TOP_WATER;
    const kayaX = boardX + FRAME, kayaY = boardY + FRAME;
    const gridX = kayaX + KAYA_MARGIN, gridY = kayaY + KAYA_MARGIN;
    const boardRight = boardX + board; // exclusive
    const boardBottom = boardY + board; // exclusive (top surface of the deck)
    const frontBottom = boardBottom + FRONT;
    const streamX0 = boardRight, streamX1 = streamX0 + STREAM;
    const marketX0 = streamX1, marketX1 = marketX0 + (isPureGo(size) ? 0 : MARKET_W); // the Night Market's water
    const width = marketX1 + RIGHT_BANK;
    const riverY0 = frontBottom;
    const topWaterY0 = TOP_BANK; // first water row above the deck
    const height = riverY0 + RIVER;
    // One island a seat, its middle on an eighth of the deck's height: the seats track the board at
    // every size, but a 9x9 deck is too short for four, so there they stand a little past it.
    const islandStep = Math.max(board / 4, ISLAND_H + ISLAND_FRONT + 4);
    const islands = [0, 1, 2, 3].map((i) => ({
      i, x: ISLAND_WATER, y: Math.round(boardY + board / 2 + (i - 1.5) * islandStep - (ISLAND_H + ISLAND_FRONT) / 2),
      w: ISLAND_W, h: ISLAND_H, front: ISLAND_FRONT, frame: ISLAND_FRAME,
    }));
    const channelX0 = ISLAND_WATER + ISLAND_W; // the first column of water past the islands' tips
    return {
      landingW: LANDING_W, islands, channelX0, channelCx: (channelX0 + boardX - 1) >> 1,
      size, spacing: SPACING, frame: FRAME, kayaMargin: KAYA_MARGIN,
      width, height,
      boardX, boardY, boardW: board, boardH: board, boardRight, boardBottom, frontBottom,
      kayaX, kayaY, kayaW: kaya, kayaH: kaya,
      gridX, gridY, gridSpan: grid,
      streamX0, streamX1, riverY0, topWaterY0, topBank: TOP_BANK, farBank: FAR_BANK,
      marketX0, marketX1, stalls: isPureGo(size) ? [] : marketMoorings(marketX0, boardY, board),
    };
  }

  const hullBob = (t, phase) => Math.round(Math.sin(t * MARKET_BOB_W + phase) * 0.9);
  /** How lit a boat's lantern is: 1 you can buy, 0.5 for sale but not to you now, 0 gone or not open yet. */
  const stallLevel = (s) => (s.state === "open" ? 1 : s.state === "poor" ? 0.5 : 0);
  /** Which way a boat's tag hangs: towards the strip's wider side from the boat; the turn marker takes the other. */
  const marketSide = (L, m) => (m.cx - L.marketX0 > L.marketX1 - m.cx ? -1 : 1);

  /** A boat's tag: its price in the small digits, or SOLD / BOUGHT; none before the market opens. */
  function marketTag(s) {
    if (s.state === "closed") return null;
    const word = s.state === "sold" ? "SOLD" : s.state === "bought" ? "BOUGHT" : null;
    const text = word || String(s.price), font = word ? G.FONT_BIG : G.FONT_SMALL;
    return { text, font, digits: !word, w: G.textWidth(font, text) + (word ? 4 : 9), h: font.height + 4 };
  }

  /**
   * A boat's hit area in art px, at rest: its hull, its turn marker and its hovering lantern at
   * their widest, and its tag as far as the strip's middle, so no boat's area reaches over the
   * boat across the strip. `item` is where its goods stand (a card flies in from there).
   */
  function marketBox(L, i, s) {
    const m = L.stalls[i], rest = m.wl - G.SPRITES.boatHull.h + 1, y0 = rest - MAST - 11;
    let x0 = m.cx - 14, x1 = m.cx + 15;
    const tag = marketTag(s);
    if (tag) {
      if (marketSide(L, m) < 0) x0 = Math.min(x0, Math.max(m.cx - 5 - tag.w, L.marketX0 + 28));
      else x1 = Math.max(x1, Math.min(m.cx + 6 + tag.w, L.marketX0 + 44));
    }
    return { x: x0, y: y0, w: x1 - x0, h: m.wl + 4 - y0, item: { x: m.cx - 7, y: rest - 14 } };
  }

  // ---------------------------------------------------------------------------
  // Deterministic noise helpers
  // ---------------------------------------------------------------------------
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

  function starPoints(size) {
    if (size < 9) return [];
    const edge = size >= 13 ? 3 : 2;
    const far = size - 1 - edge;
    if (edge >= far) return [];
    const mid = size % 2 === 1 ? (size - 1) / 2 : null;
    const full = size >= 17 && mid !== null;
    const coords = full ? [edge, mid, far] : [edge, far];
    const pts = [];
    for (const px of coords) for (const py of coords) pts.push({ x: px, y: py });
    if (mid !== null && !full) pts.push({ x: mid, y: mid });
    return pts;
  }

  /** The left edges of an island's three posts into the water. */
  function islandPosts(isl) {
    return [isl.x + 14, isl.x + 64, isl.x + isl.w - 13];
  }

  // ---------------------------------------------------------------------------
  // Static layer: bank, water base, the deck (frame, front face, kaya, grid)
  // ---------------------------------------------------------------------------
  function buildStatic(L) {
    const W = L.width, H = L.height;
    const s = new G.Surface(W, H);
    const region = new Uint8Array(W * H);
    const setR = (x, y, r) => { if (x >= 0 && y >= 0 && x < W && y < H) region[y * W + x] = r; };

    // Regions. The river is everything that isn't bank or deck: a channel
    // above the board, one down each side and the wide river below, so the
    // deck stands in the water on all four sides.
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        // Wavy bank lips, so no shoreline is a ruled line.
        const topLip = L.topBank + Math.round(Math.sin(x * 0.11) * 1.2 + Math.sin(x * 0.27 + 2) * 0.6);
        const nearLip = H - FAR_BANK + Math.round(Math.sin(x * 0.09 + 1) * 1.2 + Math.sin(x * 0.23) * 0.6);
        const rightLip = L.marketX1 + Math.round(Math.sin(y * 0.13 + 1) * 0.8);
        let r;
        if (y < topLip) r = R_BANK;
        else if (y >= nearLip) r = R_BANK;
        else if (x >= rightLip) r = R_BANK;
        else r = R_WATER;

        if (x >= L.boardX && x < L.boardRight && y >= L.boardY && y < L.boardBottom) {
          const inKaya = x >= L.kayaX && x < L.kayaX + L.kayaW && y >= L.kayaY && y < L.kayaY + L.kayaH;
          r = inKaya ? R_KAYA : R_FRAME;
        } else if (x >= L.boardX && x < L.boardRight && y >= L.boardBottom && y < L.frontBottom) {
          r = R_FRONT;
        }
        region[y * W + x] = r;
      }
    }

    // The landing's islands: top, front face and the posts under it.
    for (const isl of L.islands) {
      for (let y = isl.y; y < isl.y + isl.h + isl.front; y++) for (let x = isl.x; x < isl.x + isl.w; x++) setR(x, y, R_ISLAND);
      for (const px of islandPosts(isl)) for (let y = isl.y + isl.h + isl.front; y < isl.y + isl.h + isl.front + 2; y++) for (let d = 0; d < 3; d++) setR(px + d, y, R_ISLAND);
    }

    // Bank: night grass -- ink ground with a soft teal "lawn" dither along
    // every waterline, a few pebbles and tiny flowers. Kept sparse so it
    // stays calm.
    const isWaterAt = (x, y) => x >= 0 && y >= 0 && x < W && y < H && region[y * W + x] === R_WATER;
    /** Chebyshev distance from a bank pixel to the nearest water, capped at `max`. */
    function toWater(x, y, max) {
      for (let d = 1; d <= max; d++) {
        for (let k = -d; k <= d; k++) {
          if (isWaterAt(x + k, y - d) || isWaterAt(x + k, y + d) || isWaterAt(x - d, y + k) || isWaterAt(x + d, y + k)) {
            return d;
          }
        }
      }
      return max + 1;
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (region[y * W + x] !== R_BANK) continue;
        const d = toWater(x, y, 4);
        let c = K;
        if (d <= 2 && G.ditherOn(x, y, 0.25)) c = T;
        else if (d <= 4 && G.ditherOn(x, y, 0.125)) c = T;
        s.px[y * W + x] = c;
      }
    }
    /** First bank row above the water at column x (the top bank's lip). */
    function topLipAt(x) {
      let y = 0;
      while (y < H && !isWaterAt(x, y)) y++;
      return y - 1;
    }
    /** First bank row below the water at column x (the near bank's lip). */
    function nearLipAt(x) {
      let y = H - 1;
      while (y > 0 && !isWaterAt(x, y)) y--;
      return y + 1;
    }
    const rb = rng(1234);
    // Tufts, flowers and pebbles along the top bank.
    for (let x = 2 + Math.floor(rb() * 6); x < W - 8; x += 9 + Math.floor(rb() * 11)) {
      s.blit(rb() < 0.55 ? G.SPRITES.grassTuft : G.SPRITES.grassTuftSmall, x, topLipAt(x) - 1);
    }
    for (let i = 0; i < 4; i++) {
      const x = 16 + i * 56 + Math.floor(rb() * 20);
      s.blit(G.SPRITES.flower, x, Math.max(0, topLipAt(x) - 4));
    }
    for (let i = 0; i < 4; i++) {
      const x = 40 + i * 52 + Math.floor(rb() * 16);
      s.blit(G.SPRITES.pebble, x, topLipAt(x) - 1);
    }
    // Teal lip along the near bank at the bottom, and tufts standing on it.
    for (let x = 0; x < W; x++) {
      const y = nearLipAt(x);
      if (y < H && hash2(x, 0, 11) < 0.45) s.px[y * W + x] = T;
    }
    for (let x = 12 + Math.floor(rb() * 8); x < W - 6; x += 18 + Math.floor(rb() * 20)) {
      s.blit(G.SPRITES.grassTuft, x, nearLipAt(x) - 1);
    }
    for (let y = L.topBank + 8; y < L.riverY0 - 8; y += 14 + Math.floor(rb() * 16)) s.set(L.marketX1 + (y & 1), y, T);

    // Water base: teal, darkest in the deck's shadow (which now runs all the
    // way round the pier) and along the far lip of each bank.
    /** Chebyshev distance from a water pixel to the deck or an island, capped at `max`. */
    const shadowRects = [[L.boardX, L.boardY, L.boardRight, L.frontBottom]].concat(
      L.islands.map((isl) => [isl.x, isl.y, isl.x + isl.w, isl.y + isl.h + isl.front])
    );
    function toDeck(x, y, max) {
      let best = max + 1;
      for (const [x0, y0, x1, y1] of shadowRects) {
        const dx = x < x0 ? x0 - x : x >= x1 ? x - (x1 - 1) : 0;
        const dy = y < y0 ? y0 - y : y >= y1 ? y - (y1 - 1) : 0;
        best = Math.min(best, Math.max(dx, dy));
      }
      return best > max ? max + 1 : best;
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (region[y * W + x] !== R_WATER) continue;
        let c = T;
        const d = toDeck(x, y, 3);
        if (d <= 3 && G.ditherOn(x, y, d <= 1 ? 0.5 : d === 2 ? 0.25 : 0.125)) c = K;
        // shade along a bank's lip
        if (y + 1 < H && region[(y + 1) * W + x] === R_BANK && G.ditherOn(x, y, 0.5)) c = K;
        else if (y + 2 < H && region[(y + 2) * W + x] === R_BANK && G.ditherOn(x, y, 0.125)) c = K;
        s.px[y * W + x] = c;
      }
    }

    // Deck frame: dark lacquer with a slate rim light on the top/left edges
    // and on the front edge, mitred corners.
    const bx0 = L.boardX, by0 = L.boardY, bx1 = L.boardRight - 1, by1 = L.boardBottom - 1;
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) {
        if (region[y * W + x] !== R_FRAME) continue;
        let c = K;
        if (y === by0 + 1 && x > bx0 && x < bx1) c = S; // top rim light
        if (x === bx0 + 1 && y > by0 && y < by1) c = S; // left rim light
        if (y === by1 && x > bx0 && x < bx1) c = S; // front edge catching light
        // Mitre joints: 1px slate diagonal from the outer to the inner corner.
        const ix = x - bx0, iy = y - by0, jx = bx1 - x, jy = by1 - y;
        if ((ix === iy && ix < FRAME && iy < FRAME) || (jx === jy && jx < FRAME && jy < FRAME)) c = S;
        if ((jx === iy && jx < FRAME && iy < FRAME) || (ix === jy && ix < FRAME && jy < FRAME)) c = S;
        s.px[y * W + x] = c;
      }
    }
    // Inner lip: ink line around the kaya so the playing surface is framed crisply.
    // (Frame is already ink; the lip is the kaya's bevel below.)

    // Front face: shadowed planks, slate seams between them.
    for (let y = L.boardBottom; y < L.frontBottom; y++) {
      for (let x = bx0; x <= bx1; x++) {
        const fy = y - L.boardBottom;
        let c = K;
        if (fy >= 1 && fy <= 3 && (x - bx0) % 19 === 9) c = S;
        if (fy === 2 && (x - bx0) % 19 === 0) c = T; // peg heads
        s.px[y * W + x] = c;
      }
    }
    // Deck posts reaching into the water.
    for (const px of [bx0 + 12, bx1 - 14]) {
      for (let y = L.frontBottom; y < L.frontBottom + 3; y++) {
        s.set(px, y, K); s.set(px + 1, y, S); s.set(px + 2, y, K);
        region[y * W + px] = region[y * W + px + 1] = region[y * W + px + 2] = R_FRONT;
      }
    }

    // The islands: a lacquer frame like the deck's (slate rim light on the top and left
    // edges and the front edge, mitred corners), a kaya top (its grid and plates are the
    // players panel's row, laid over it by main.js), a front face with slate seams, and posts.
    // Whose turn it is shows on the row alone: nothing hangs by an island.
    for (const isl of L.islands) {
      const x0 = isl.x, y0 = isl.y, x1 = isl.x + isl.w - 1, y1 = isl.y + isl.h - 1, F = isl.frame;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const ix = x - x0, iy = y - y0, jx = x1 - x, jy = y1 - y;
          let c = A;
          if (ix < F || iy < F || jx < F || jy < F) {
            c = K;
            if (iy === 1 && ix > 0 && jx > 0) c = S;
            if (ix === 1 && iy > 0 && jy > 0) c = S;
            if (jy === 0 && ix > 0 && jx > 0) c = S;
            if ((ix === iy || jx === jy || jx === iy || ix === jy) && Math.min(ix, jx) < F && Math.min(iy, jy) < F) c = S;
          }
          s.px[y * W + x] = c;
        }
      }
      for (let y = y1 + 1; y <= y1 + isl.front; y++) {
        for (let x = x0; x <= x1; x++) {
          const fy = y - y1 - 1;
          let c = K;
          if (fy === 1 && (x - x0) % 19 === 9) c = S;
          if (fy === 1 && (x - x0) % 19 === 0) c = T; // peg heads
          s.px[y * W + x] = c;
        }
      }
      for (const px of islandPosts(isl)) {
        for (let y = y1 + isl.front + 1; y < y1 + isl.front + 3; y++) { s.set(px, y, K); s.set(px + 1, y, S); s.set(px + 2, y, K); }
      }
    }

    // Kaya: flat amber, no bevel, and nothing else on
    // it, no grain or specks: the stones and the grid own this surface.
    const kx0 = L.kayaX, ky0 = L.kayaY, kx1 = L.kayaX + L.kayaW - 1, ky1 = L.kayaY + L.kayaH - 1;
    for (let y = ky0; y <= ky1; y++) for (let x = kx0; x <= kx1; x++) s.px[y * W + x] = A;

    // Grid + hoshi (ink, crisp, 1px).
    const last = L.size - 1;
    for (let i = 0; i < L.size; i++) {
      const p = L.gridX + i * SPACING;
      for (let t = 0; t <= last * SPACING; t++) {
        s.set(p, L.gridY + t, K);
        s.set(L.gridX + t, L.gridY + i * SPACING, K);
      }
    }
    for (const pt of starPoints(L.size)) {
      s.blitCentered(G.SPRITES.hoshi, L.gridX + pt.x * SPACING, L.gridY + pt.y * SPACING);
    }

    // Light mask: lantern light never touches the playing surface.
    const noLight = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) noLight[i] = region[i] === R_KAYA ? 1 : 0;
    // Nor the islands' tops, where the players' rows are read.
    for (const isl of L.islands) {
      for (let y = isl.y + isl.frame; y < isl.y + isl.h - isl.frame; y++) for (let x = isl.x + isl.frame; x < isl.x + isl.w - isl.frame; x++) noLight[y * W + x] = 1;
    }

    return { surface: s, region, noLight };
  }

  // ---------------------------------------------------------------------------
  // Effects (placement / capture): frame timelines, snappy with anticipation
  // and follow-through. Durations in milliseconds.
  // ---------------------------------------------------------------------------
  // shadow: which silhouette marks the landing spot while the stone falls.
  const PLACE_TIMELINE = [
    { ms: 40, shape: "stretch", dy: -10, shadow: "icon" },
    { ms: 40, shape: "stretch", dy: -5, shadow: "small" },
    { ms: 60, shape: "squash", dy: 1, shadow: "normal", ripple: 0, rippleCov: 1, specks: 0 },
    { ms: 60, shape: "stretch", dy: -1, shadow: "normal", ripple: 1, rippleCov: 0.75, specks: 1 },
    { ms: 70, shape: "normal", dy: 0, shadow: "normal", ripple: 2, rippleCov: 0.45, specks: 2 },
    { ms: 80, shape: "normal", dy: 0, shadow: "normal", ripple: 2, rippleCov: 0.2 },
  ];
  const CAPTURE_TIMELINE = (() => {
    const t = [
      { ms: 55, kind: "stone", dx: -1 }, // anticipation: a little shiver...
      { ms: 55, kind: "stone", dx: 1 },
      { ms: 50, kind: "squish" }, // ...and a squish down
      { ms: 45, kind: "flash", look: "glow", shape: "big" }, // hit flash: burst of light
      { ms: 45, kind: "flash", look: "flash", shape: "normal" },
      { ms: 50, kind: "flash", look: "flash", shape: "small" },
      { ms: 60, kind: "pop", spark: 0, sparkR: 6 }, // pop into a lantern
    ];
    const RISE = 16;
    for (let k = 0; k < RISE; k++) {
      t.push({
        ms: 70,
        kind: "rise",
        dy: -Math.round(k * 1.6 + 1),
        dx: Math.round(Math.sin(k * 0.55) * 1.4),
        coverage: k < RISE - 6 ? 1 : (RISE - k) / 7,
        spark: k < 2 ? k + 1 : -1,
        sparkR: 8 + k * 2,
      });
    }
    return t;
  })();
  const REDUCED_CAPTURE_TIMELINE = [
    { ms: 120, kind: "flash", look: "flash", shape: "normal" },
    { ms: 120, kind: "fade", coverage: 0.66 },
    { ms: 120, kind: "fade", coverage: 0.33 },
  ];

  // --- powerup effects ------------------------------------------------------
  // Driftwood splashes down onto the deck (same beats as a stone landing).
  const DROP_TIMELINE = [
    { ms: 50, kind: "drop", dy: -9, cov: 0.5 },
    { ms: 50, kind: "drop", dy: -4, cov: 1 },
    { ms: 60, kind: "drop", dy: 1, cov: 1, ripple: 0, rippleCov: 1, splash: 0 },
    { ms: 60, kind: "drop", dy: 0, cov: 1, ripple: 1, rippleCov: 0.75, splash: 1 },
    { ms: 80, kind: "drop", dy: 0, cov: 1, ripple: 2, rippleCov: 0.45, splash: 2 },
    { ms: 80, kind: "drop", dy: 0, cov: 1, ripple: 2, rippleCov: 0.2 },
  ];
  // Expired driftwood bobs and drifts off downstream, fading out.
  const DRIFT_AWAY_TIMELINE = Array.from({ length: 12 }, (_, k) => ({
    ms: 80, kind: "driftAway", dx: Math.round(k * 1.4), dy: Math.round(Math.sin(k * 0.9)),
    cov: k < 5 ? 1 : (12 - k) / 8, splash: k < 3 ? k : -1,
  }));
  // A lily pad unfurls from a bud, sparkles, and shows its owner.
  const LILY_TIMELINE = [
    { ms: 70, kind: "lily", spr: "lilyBoardBud" },
    { ms: 70, kind: "lily", spr: "lilyBoardMid" },
    { ms: 60, kind: "lily", spr: "lilyBoard", spark: 0, sparkR: 8 },
    { ms: 70, kind: "lily", spr: "lilyBoard", spark: 1, sparkR: 10, mark: true },
    { ms: 80, kind: "lily", spr: "lilyBoard", spark: 2, sparkR: 11, mark: true },
  ];
  // Lantern Ward: a ring of light blooms outward and the lantern drops in with a bounce.
  const WARD_TIMELINE = [
    { ms: 60, kind: "ward", bloom: 0, lanternDy: -8 },
    { ms: 60, kind: "ward", bloom: 1, lanternDy: -5 },
    { ms: 60, kind: "ward", bloom: 2, lanternDy: 1 },
    { ms: 70, kind: "ward", ring: true, lanternDy: -1, spark: 0 },
    { ms: 80, kind: "ward", ring: true, lanternDy: 0, spark: 1 },
    { ms: 80, kind: "ward", ring: true, lanternDy: 0, spark: 2 },
  ];
  // Turn the Lantern: the stone lifts, turns edge-on, and lands showing its other face.
  const FLIP_TIMELINE = [
    { ms: 45, kind: "flip", side: "from", shape: "thin11", dy: -1 },
    { ms: 45, kind: "flip", side: "from", shape: "thin7", dy: -2 },
    { ms: 45, kind: "flip", side: "from", shape: "thin3", dy: -3 },
    { ms: 45, kind: "flip", side: "to", shape: "thin3", dy: -3 },
    { ms: 45, kind: "flip", side: "to", shape: "thin7", dy: -2 },
    { ms: 45, kind: "flip", side: "to", shape: "thin11", dy: -1 },
    { ms: 55, kind: "flip", side: "to", shape: "squash", dy: 1, spark: 0, sparkR: 8 },
    { ms: 60, kind: "flip", side: "to", shape: "normal", dy: 0, spark: 1, sparkR: 10 },
    { ms: 70, kind: "flip", side: "to", shape: "normal", dy: 0, spark: 2, sparkR: 11 },
  ];

  // A stone the lightning set alight, three rounds on: it shrivels in the
  // flame and goes up as smoke (nobody captured it, so no lantern rises).
  const BURN_AWAY_TIMELINE = [
    { ms: 70, kind: "burn", shape: "normal", cov: 1, flame: 0 },
    { ms: 70, kind: "burn", shape: "squash", cov: 0.75, flame: 1 },
    { ms: 70, kind: "burn", shape: "small", cov: 0.5, flame: 2, spark: 0, sparkR: 7 },
    { ms: 80, kind: "burn", shape: "icon", cov: 0.3, flame: 3, spark: 1, sparkR: 9 },
    { ms: 90, kind: "burn", cov: 0, smoke: 0 },
    { ms: 90, kind: "burn", cov: 0, smoke: 1 },
    { ms: 110, kind: "burn", cov: 0, smoke: 2 },
  ];

  // A river creature takes a stone (see the river creature notes below): the
  // crab's claw or the spirit's mist tendril runs out to it, and the stone is
  // drawn along it into the creature's hold. `u` is the take's progress, 0..1.
  const RIVER_CLIMB_SECONDS = 1.6; // out of the water and onto the frame
  const RIVER_TAKE_SECONDS = 1.4;
  const RIVER_FEED_SECONDS = 0.9; // a Bait drops into its hold
  const RIVER_LEAVE_SECONDS = 1.2; // off the frame and under the water
  const RIVER_TAKE_FRAMES = 14;
  const RIVER_TAKE_TIMELINE = Array.from({ length: RIVER_TAKE_FRAMES }, (_, k) => ({
    ms: (RIVER_TAKE_SECONDS * 1000) / RIVER_TAKE_FRAMES, kind: "riverTake", u: k / (RIVER_TAKE_FRAMES - 1),
  }));

  // Ferry, Skiff and the 川 haiku: the stone is carried, not lifted and dropped
  // (a stone vanishing here and appearing there read as a kill to a player
  // watching, room 8PvdrurpM). A raft slides out under the stone, the ferryman's
  // lantern lights, and the raft crosses the water from the old point to the new,
  // the stone bobbing on it and a wake of foam astern; on arrival the stone
  // settles with a ripple and the raft sinks away. p: the way along (0 = the old
  // point, 1 = the new); dy: the stone's bob; raft: how much of it shows.
  const FERRY_TIMELINE = [
    { ms: 60, kind: "ferry", p: 0, dy: 0, raft: 0.5, shape: "normal" },
    { ms: 60, kind: "ferry", p: 0, dy: -1, raft: 1, shape: "normal", ripple: 0, rippleCov: 0.6, lantern: true },
    { ms: 60, kind: "ferry", p: 0.12, dy: -2, raft: 1, shape: "normal", lantern: true, wake: 0 },
    { ms: 60, kind: "ferry", p: 0.3, dy: -3, raft: 1, shape: "normal", lantern: true, wake: 1 },
    { ms: 60, kind: "ferry", p: 0.5, dy: -2, raft: 1, shape: "normal", lantern: true, wake: 2 },
    { ms: 60, kind: "ferry", p: 0.7, dy: -3, raft: 1, shape: "normal", lantern: true, wake: 1 },
    { ms: 60, kind: "ferry", p: 0.88, dy: -2, raft: 1, shape: "normal", lantern: true, wake: 2 },
    { ms: 60, kind: "ferry", p: 1, dy: 1, raft: 1, shape: "squash", ripple: 0, rippleCov: 1, lantern: true },
    { ms: 70, kind: "ferry", p: 1, dy: 0, raft: 0.5, shape: "normal", ripple: 1, rippleCov: 0.7 },
    { ms: 80, kind: "ferry", p: 1, dy: 0, raft: 0, shape: "normal", ripple: 2, rippleCov: 0.4 },
  ];
  const REDUCED_FERRY_TIMELINE = [
    { ms: 120, kind: "ferry", p: 1, dy: 0, raft: 0, shape: "normal", cov: 0.5 },
    { ms: 120, kind: "ferry", p: 1, dy: 0, raft: 0, shape: "normal", ripple: 2, rippleCov: 0.4 },
  ];

  const TIMELINES = {
    place: [PLACE_TIMELINE, []],
    burnAway: [BURN_AWAY_TIMELINE, [
      { ms: 130, kind: "burn", shape: "small", cov: 0.5, flame: 1 },
      { ms: 130, kind: "burn", cov: 0, smoke: 1 },
    ]],
    capture: [CAPTURE_TIMELINE, REDUCED_CAPTURE_TIMELINE],
    drop: [DROP_TIMELINE, []],
    driftAway: [DRIFT_AWAY_TIMELINE, [
      { ms: 120, kind: "driftAway", dx: 0, dy: 0, cov: 0.66, splash: -1 },
      { ms: 120, kind: "driftAway", dx: 0, dy: 0, cov: 0.33, splash: -1 },
    ]],
    lily: [LILY_TIMELINE, []],
    ward: [WARD_TIMELINE, [{ ms: 150, kind: "ward", ring: true, lanternDy: 0 }]],
    flip: [FLIP_TIMELINE, []],
    ferry: [FERRY_TIMELINE, REDUCED_FERRY_TIMELINE],
    riverTake: [RIVER_TAKE_TIMELINE, [
      { ms: 150, kind: "riverTake", fade: 0.66 },
      { ms: 150, kind: "riverTake", fade: 0.33 },
    ]],
  };
  /** Effect kinds that draw their own piece at the cell while playing (the board already shows the end state). */
  const OWNS_CELL = new Set(["place", "drop", "flip", "ferry"]);

  function timelineFor(kind, reducedMotion) {
    const pair = TIMELINES[kind];
    return pair ? pair[reducedMotion ? 1 : 0] : [];
  }
  function timelineDuration(tl) {
    return tl.reduce((sum, f) => sum + f.ms, 0) / 1000;
  }
  /** Frame of a timeline at `elapsed` seconds, or null once finished. */
  function frameAt(tl, elapsed) {
    if (elapsed < 0) return null;
    let acc = 0;
    const ms = elapsed * 1000;
    for (let i = 0; i < tl.length; i++) {
      acc += tl[i].ms;
      if (ms < acc) return { index: i, frame: tl[i] };
    }
    return null;
  }

  /** Effect records passed to render() via state.effects. Times in seconds. */
  function placeEffect(x, y, code, start) {
    return { kind: "place", x, y, code, start };
  }
  function captureEffect(x, y, code, start) {
    return { kind: "capture", x, y, code, start };
  }
  /**
   * Any other effect kind (see TIMELINES), e.g.
   *   makeEffect("flip", x, y, { from: 1, code: 5 }, t)
   *   makeEffect("lily", x, y, { owner: 2 }, t)
   *   makeEffect("ferry", x, y, { code: 3, fx, fy }, t)   -- carried to (x, y) from (fx, fy)
   */
  function makeEffect(kind, x, y, props, start) {
    return Object.assign({ kind, x, y, start }, props);
  }
  function effectDuration(effect, reducedMotion) {
    return timelineDuration(timelineFor(effect.kind, reducedMotion));
  }
  function effectDone(effect, time, reducedMotion) {
    return time - effect.start >= effectDuration(effect, reducedMotion);
  }
  function pruneEffects(effects, time, reducedMotion) {
    return effects.filter((e) => !effectDone(e, time, reducedMotion));
  }

  /**
   * True when a point only went into or out of the storm's grey: the server
   * sends every player stone as GREY_STONE while the grey lasts, so the storm
   * breaking or passing turns every stone's code without anything happening.
   */
  function greyOnly(a, b) {
    return (a === G.GREY_STONE && G.isPlayerStoneCode(b)) || (b === G.GREY_STONE && G.isPlayerStoneCode(a));
  }

  /**
   * Compare two board snapshots and return effects for what changed:
   * a new stone -> "place", a stone that disappeared -> "capture".
   * `lastMove` is the single newly placed point (if exactly one).
   */
  function diffBoards(prev, next, size, time) {
    const effects = [];
    let placed = [];
    if (!prev || prev.length !== next.length) return { effects, lastMove: null };
    for (let i = 0; i < next.length; i++) {
      const a = prev[i], b = next[i];
      if (a === b || greyOnly(a, b)) continue;
      const x = i % size, y = (i / size) | 0;
      if (a !== 0) effects.push(captureEffect(x, y, a, time));
      if (b !== 0) {
        effects.push(placeEffect(x, y, b, time));
        placed.push({ x, y });
      }
    }
    return { effects, lastMove: placed.length === 1 ? placed[0] : null };
  }

  /**
   * Effects for one server update, powerup-aware. `action` is the room's
   * LastAction ({kind: "move"|"powerup", id, x, y}) if it changed in this
   * update, else null. `newOverlays` are lily/ward markers that just appeared.
   * Picks the matching animation per changed cell: driftwood drops in or
   * drifts away, a flipped stone turns over, everything else that vanished is captured.
   * `takes` ([{kind, took: [board indices], side, x, y}]) names the stones the
   * river creatures took in this update: they leave in the crab's claw or the
   * spirit's hands rather than as captures.
   */
  function diffTurn(prev, next, size, action, newOverlays, time, goneOverlays, takes) {
    const effects = [];
    if (!prev || prev.length !== next.length) return effects;
    const takenBy = new Map();
    for (const t of takes || []) for (const i of t.took || []) takenBy.set(i, t);
    const used = action && action.kind === "powerup" ? action.id : null;
    const isTarget = (x, y) => action && action.x === x && action.y === y;
    // A Ferry's, a Skiff's or the 川 haiku's stone lands on the action's point and leaves a
    // point in line with it: the two are one crossing (a "ferry" effect), not a capture and a placement.
    const ferried = new Set();
    if (used === "ferry" || used === "skiff" || used === "haiku_river") {
      const landed = next[action.y * size + action.x];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        // Nearest first: a Ferry steps once, a Skiff glides as far as the way is clear.
        for (let fx = action.x + dx, fy = action.y + dy; fx >= 0 && fy >= 0 && fx < size && fy < size; fx += dx, fy += dy) {
          const fi = fy * size + fx;
          if (prev[fi] === landed && next[fi] === 0) { ferried.add(fi); break; }
          if (prev[fi] !== 0) break; // something stood in the way: not this line
        }
        if (ferried.size) break;
      }
    }
    // Cells whose lightning fire just went out: whatever stood there burned up.
    const burntOut = new Set(
      (goneOverlays || []).filter((o) => o.kind === "fire").map((o) => o.y * size + o.x)
    );
    const from = ferried.size ? ferried.values().next().value : -1;
    for (let i = 0; i < next.length; i++) {
      const a = prev[i], b = next[i];
      if (a === b || greyOnly(a, b)) continue;
      const x = i % size, y = (i / size) | 0;
      if (a === 0) {
        if (b === G.DRIFTWOOD) effects.push(makeEffect("drop", x, y, { code: b }, time));
        else if (from >= 0 && isTarget(x, y)) effects.push(makeEffect("ferry", x, y, { code: b, fx: from % size, fy: (from / size) | 0 }, time));
        else effects.push(placeEffect(x, y, b, time));
      } else if (b === 0) {
        if (ferried.has(i)) continue;
        if (takenBy.has(i)) {
          const t = takenBy.get(i);
          effects.push(makeEffect("riverTake", x, y, { code: a, creature: t.kind, side: t.side, sx: t.x, sy: t.y }, time));
        } else if (burntOut.has(i)) effects.push(makeEffect("burnAway", x, y, { code: a }, time));
        else if (a === G.DRIFTWOOD) effects.push(makeEffect("driftAway", x, y, { code: a }, time));
        else effects.push(captureEffect(x, y, a, time));
      } else if (a <= 8 && b <= 8 && (a > 4 ? a - 4 : a + 4) === b) {
        effects.push(makeEffect("flip", x, y, { from: a, code: b }, time));
      } else {
        effects.push(captureEffect(x, y, a, time), placeEffect(x, y, b, time));
      }
    }
    for (const o of newOverlays || []) {
      if (o.kind === "lily" || o.kind === "ward") effects.push(makeEffect(o.kind, o.x, o.y, { owner: o.owner }, time));
    }
    return effects;
  }

  /**
   * A piece centred on (cx, cy), faded towards the storm's slate grey by `grey`
   * (0..1) if it's a player stone. The one grey ramp for stones at rest and
   * stones in flight, so nothing a storm hides shows its colour while it moves.
   * With opts.coverage (a fading piece) the grey never covers more than the
   * piece: at full grey the two land on the same dither pixels.
   */
  function blitPiece(surf, code, shape, cx, cy, grey, opts) {
    surf.blitCentered(G.pieceSprite(code, shape), cx, cy, opts);
    if (!(grey > 0) || !G.isPlayerStoneCode(code)) return;
    const cov = opts && opts.coverage !== undefined ? Math.min(opts.coverage, grey) : grey;
    surf.blitCentered(G.pieceSprite(6, shape), cx, cy, { coverage: cov });
  }
  /**
   * A piece's drop shadow. The transparent stones are rings, so their shadows
   * are too: under the storm's grey every player stone casts the grey stone's
   * solid one, or a stone in the air would still say which kind it is.
   */
  function blitShadow(surf, code, shape, cx, cy, grey) {
    const look = grey > 0 && G.isPlayerStoneCode(code) ? 6 : code;
    surf.blitCentered(G.pieceSprite(look, shape), cx, cy, { color: K, coverage: 0.5 });
  }

  /** Edge pixels of a sprite centred on (cx, cy), set to `color`: the glow's outline. */
  function outlineGlow(surf, spr, cx, cy, color = C) {
    const x0 = cx - ((spr.w - 1) >> 1), y0 = cy - ((spr.h - 1) >> 1);
    for (let y = 0; y < spr.h; y++) {
      for (let x = 0; x < spr.w; x++) {
        const v = spr.px[y * spr.w + x];
        if (v === G.TRANSPARENT) continue;
        const edge =
          x === 0 || y === 0 || x === spr.w - 1 || y === spr.h - 1 ||
          spr.px[y * spr.w + x - 1] === G.TRANSPARENT || spr.px[y * spr.w + x + 1] === G.TRANSPARENT ||
          spr.px[(y - 1) * spr.w + x] === G.TRANSPARENT || spr.px[(y + 1) * spr.w + x] === G.TRANSPARENT;
        if (edge) surf.set(x0 + x, y0 + y, color);
      }
    }
  }

  /**
   * The hover stone, in the game and on the lobby board: the stone floats 2 px over its point and bobs by one
   * with the clock (`time`, seconds), a soft shadow on the point and, on the up beat, a cream outline.
   * Reduced motion keeps it still, with no glow.
   */
  function drawHoverStone(surf, spr, x, y, time, reducedMotion) {
    const bob = reducedMotion ? 0 : Math.round(Math.sin(time * 3.2) * 1);
    const lift = 2 + bob;
    surf.blitCentered(spr, x + 1, y + 1, { color: K, coverage: 0.5 });
    surf.blitCentered(spr, x, y - lift);
    if (!reducedMotion && Math.sin(time * 3.2) > 0.55) outlineGlow(surf, spr, x, y - lift);
  }

  /**
   * Draw one effect frame centred on native pixel (cx, cy). Exposed so the
   * sprite-sheet preview can show effects in isolation. `grey` (0..1) is the
   * storm's grey: stones in flight wear it too, and owner marks stay hidden.
   * Returns a light source {x, y, r} if the frame glows, else null.
   */
  function drawEffect(surf, effect, elapsed, cx, cy, reducedMotion, grey = 0) {
    const tl = timelineFor(effect.kind, reducedMotion);
    const at = frameAt(tl, elapsed);
    if (!at) return null;
    const f = at.frame;
    const code = effect.code;
    if (effect.kind === "place") {
      blitShadow(surf, code, f.shadow, cx + 1, cy + 1, grey);
      if (f.ripple !== undefined) {
        surf.blitCentered(ANIMS.ripple.frames[f.ripple], cx, cy, { coverage: f.rippleCov });
      }
      blitPiece(surf, code, f.shape, cx, cy + f.dy, grey);
      if (f.specks !== undefined) {
        const d = 9 + f.specks * 2;
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          surf.set(cx + sx * d, cy + sy * (d - 3), C);
          if (f.specks === 0) surf.set(cx + sx * (d - 1), cy + sy * (d - 4), C);
        }
      }
      return null;
    }
    const powerup = drawPowerupFrame(surf, effect, f, at.index, cx, cy, grey);
    if (powerup !== undefined) return powerup;

    // capture (also the tail of the snipe timeline)
    const look = G.lookForCode(code);
    if (f.kind === "stone") {
      blitPiece(surf, code, "normal", cx + f.dx, cy, grey);
      return null;
    }
    if (f.kind === "squish") {
      blitPiece(surf, code, "squash", cx, cy + 1, grey);
      return null;
    }
    if (f.kind === "flash") {
      surf.blitCentered(G.STONES[f.look][f.shape], cx, cy);
      return { x: cx, y: cy, r: 9 };
    }
    if (f.kind === "fade") {
      blitPiece(surf, code, "normal", cx, cy, grey, { coverage: f.coverage });
      return null;
    }
    const wisp = ANIMS.wisp.frames[at.index & 1];
    if (f.kind === "pop") {
      surf.blitCentered(wisp, cx, cy - 1);
      drawSparkRing(surf, cx, cy, f.sparkR, f.spark);
      return { x: cx, y: cy - 1, r: 10 };
    }
    // rise
    const wx = cx + f.dx, wy = cy - 1 + f.dy;
    if (f.spark >= 0) drawSparkRing(surf, cx, cy, f.sparkR, f.spark);
    surf.blitCentered(wisp, wx, wy, { coverage: f.coverage });
    if (look && f.coverage >= 0.5) {
      // A trailing ember below the lantern.
      surf.set(wx, wy + 6 + (at.index & 1), A);
    }
    return f.coverage > 0.3 ? { x: wx, y: wy, r: 8 * f.coverage } : null;
  }

  /**
   * Frames of the powerup timelines. Returns a light source / null when it
   * drew the frame, or undefined if the frame kind isn't a powerup kind.
   */
  function drawPowerupFrame(surf, effect, f, index, cx, cy, grey) {
    switch (f.kind) {
      case "drop": {
        const log = G.SPRITES.driftwood;
        surf.blitCentered(log, cx + 1, cy + 1, { color: K, coverage: 0.5 * f.cov });
        if (f.ripple !== undefined) surf.blitCentered(ANIMS.ripple.frames[f.ripple], cx, cy, { coverage: f.rippleCov });
        surf.blitCentered(log, cx, cy + f.dy, { coverage: f.cov });
        if (f.splash !== undefined) drawSplash(surf, cx, cy, f.splash);
        return null;
      }
      case "driftAway": {
        surf.blitCentered(G.SPRITES.driftwood, cx + f.dx, cy + f.dy, { coverage: f.cov });
        if (f.splash >= 0) drawSplash(surf, cx, cy, f.splash);
        return null;
      }
      case "lily": {
        surf.blitCentered(G.SPRITES[f.spr], cx, cy + 1);
        if (f.mark && effect.owner && !(grey > 0)) surf.blitCentered(G.splitPreviewSprite(effect.owner, "mini"), cx, cy + 1);
        if (f.spark !== undefined) drawSparkRing(surf, cx, cy, f.sparkR, f.spark);
        return null;
      }
      case "ward": {
        if (f.bloom !== undefined) surf.blitCentered(ANIMS.wardBloom.frames[f.bloom], cx, cy);
        if (f.ring) surf.blitCentered(ANIMS.wardRing.frames[index & 3], cx, cy);
        surf.blitCentered(ANIMS.wardLantern.frames[0], cx + WARD_LANTERN_DX, cy + WARD_LANTERN_DY + f.lanternDy);
        if (f.spark !== undefined) drawSparkRing(surf, cx, cy, 10, f.spark);
        return { x: cx + WARD_LANTERN_DX, y: cy + WARD_LANTERN_DY, r: 6 };
      }
      case "flip": {
        const code = f.side === "from" ? effect.from : effect.code;
        blitShadow(surf, code, "icon", cx + 1, cy + 1, grey);
        blitPiece(surf, code, f.shape, cx, cy + f.dy, grey);
        if (f.spark !== undefined) drawSparkRing(surf, cx, cy, f.sparkR, f.spark);
        return null;
      }
      case "ferry": {
        // The old point's centre, and the raft's place on the way across.
        const fx = effect.fx === undefined ? effect.x : effect.fx, fy = effect.fy === undefined ? effect.y : effect.fy;
        const ox = cx + (fx - effect.x) * SPACING, oy = cy + (fy - effect.y) * SPACING;
        const px = Math.round(ox + (cx - ox) * f.p), py = Math.round(oy + (cy - oy) * f.p);
        const dx = Math.sign(cx - ox), dy = Math.sign(cy - oy); // the way it sails
        if (f.ripple !== undefined) {
          const at = f.p < 0.5 ? [ox, oy] : [cx, cy]; // casting off, then landing
          surf.blitCentered(ANIMS.ripple.frames[f.ripple], at[0], at[1], { coverage: f.rippleCov });
        }
        if (f.wake !== undefined) {
          // Foam astern: two trails spreading out behind the raft, slate as they fade.
          for (let k = 1; k <= 3; k++) {
            const d = 8 + k * 3 + f.wake, spread = k + (f.wake & 1);
            const bx = px - dx * d, by = py + 6 - dy * d;
            surf.set(bx + dy * spread, by + dx * spread, k < 3 ? C : S);
            surf.set(bx - dy * spread, by - dx * spread, k < 3 ? C : S);
          }
        }
        if (f.raft > 0) drawRaft(surf, px, py + 6, f.raft);
        else blitShadow(surf, effect.code, "normal", px + 1, py + 1, grey);
        blitPiece(surf, effect.code, f.shape, px, py + f.dy, grey, f.cov !== undefined ? { coverage: f.cov } : undefined);
        if (!f.lantern) return null;
        // The ferryman's lantern on a pole at the bow (the right end when the way is up or down).
        const lx = px + (dx < 0 ? -8 : 8), ly = py + 3;
        surf.set(lx, ly - 2, K);
        surf.set(lx, ly - 1, K);
        surf.set(lx, ly, A);
        surf.set(lx, ly + 1, A);
        surf.set(lx + 1, ly, C);
        return { x: lx, y: ly, r: 7 };
      }
      case "burn": {
        if (f.cov > 0 && effect.code) {
          blitPiece(surf, effect.code, f.shape, cx, cy, grey, { coverage: f.cov });
        }
        if (f.flame !== undefined) {
          surf.blitCentered(ANIMS.flame.frames[f.flame % ANIMS.flame.frames.length], cx, cy - 3);
        }
        if (f.spark !== undefined) drawSparkRing(surf, cx, cy, f.sparkR, f.spark);
        if (f.smoke !== undefined) {
          // Puffs lifting off the empty point.
          for (let k = 0; k <= f.smoke; k++) {
            const d = f.smoke - k;
            const y = cy - 2 - k * 4;
            const x = cx + Math.round(Math.sin(k * 1.7 + f.smoke) * 2);
            surf.set(x, y, d === 0 ? S : K);
            surf.set(x + 1, y, S);
            surf.set(x - 1, y + 1, K);
          }
        }
        return f.flame !== undefined ? { x: cx, y: cy - 3, r: 7 } : null;
      }
      default:
        return undefined;
    }
  }

  /**
   * The ferry's raft, centred on (x, y): a slab of planks 17 wide and 5 tall,
   * slate with ink seams and edges, its corners knocked off. `cov` dithers it
   * in and out of the water.
   */
  function drawRaft(surf, x, y, cov) {
    for (let a = -8; a <= 8; a++) {
      for (let b = -2; b <= 2; b++) {
        const end = Math.abs(a) === 8, side = Math.abs(b) === 2;
        if (end && side) continue;
        if (cov < 1 && !G.ditherOn(x + a, y + b, cov)) continue;
        const seam = !end && !side && (a + 8) % 6 === 0;
        surf.set(x + a, y + b, end || side || seam ? K : S);
      }
    }
  }

  const WARD_LANTERN_DX = 5, WARD_LANTERN_DY = -6;

  // ---------------------------------------------------------------------------
  // Thunderstorm. Every 20 turns the server rolls a D20 (plus a bonus for every
  // calm roll) and at 20 the sky opens (see server/src/rooms/GoRoom.ts). The
  // client plays it out in two layers. First a ~10 s cloudburst
  // (STORM_SECONDS): clouds roll over the scene, rain falls, and up to three
  // bolts come down on the points the server picked, each lighting a fire that
  // burns for three rounds. Behind it a much weaker copy of the same weather
  // (STORM_LINGER) stays for the storm's full three rounds, easing out through
  // the last. The board gets a lighter share of that weather, and every player
  // stone goes the same slate grey for the storm's three rounds (drawStones):
  // the rules still run on the real colours, the players just cannot see them.
  // ---------------------------------------------------------------------------
  const STORM_SECONDS = 10;
  const STORM_DARK_IN = 1.4; // dusk ramps up over this
  const STORM_DARK_OUT = 1.6; // ... and clears again at the end
  const STORM_DARKNESS = 0.32; // peak dither coverage of the shade ramp
  const STORM_LINGER = 0.35; // how much of that weather stays for the storm's three rounds
  const STORM_BOARD_SHARE = 0.6; // the lingering weather over the board, as a share of what the river gets
  const STORM_FIRST_BOLT = 2.4; // when the first bolt lands
  const STORM_BOLT_GAP = 2.0; // and how far apart the rest fall
  const BOLT_FLASH = 0.5; // how long one bolt's flash lasts

  /** When bolt `i` of a storm lands, in seconds from the storm's start. */
  function boltTime(i) {
    return STORM_FIRST_BOLT + i * STORM_BOLT_GAP;
  }

  /**
   * What the storm looks like right now. `elapsed` is seconds since it broke.
   * Returns null once it's over. `bolts[i]` is 0..1 through bolt i's flash, or
   * -1 if that bolt hasn't fallen yet; `landed[i]` says its fire is alight.
   */
  function stormPhase(elapsed, strikeCount, reduced) {
    if (elapsed < 0 || elapsed >= STORM_SECONDS) return null;
    const fadeIn = Math.min(1, elapsed / STORM_DARK_IN);
    const fadeOut = Math.min(1, (STORM_SECONDS - elapsed) / STORM_DARK_OUT);
    const weight = Math.min(fadeIn, fadeOut);
    const bolts = [];
    const landed = [];
    for (let i = 0; i < strikeCount; i++) {
      const dt = elapsed - boltTime(i);
      bolts.push(dt >= 0 && dt < BOLT_FLASH ? dt / BOLT_FLASH : -1);
      landed.push(dt >= 0);
    }
    return {
      weight,
      darkness: STORM_DARKNESS * weight,
      rain: reduced ? 0 : weight,
      clouds: weight,
      bolts,
      landed,
      elapsed,
    };
  }

  /**
   * How much of a storm's three rounds is left, 0..1: full for the first two
   * rounds, then easing out through the last. Worked out from the synced turn
   * counters alone, so a client that joins mid-storm sees the same weather.
   */
  function stormLinger(turnCount, until, roundLength) {
    if (turnCount === undefined || until === undefined || !(roundLength > 0) || turnCount >= until) return 0;
    return Math.min(1, (until - turnCount) / roundLength);
  }

  /** A bolt's jagged path from the top of the scene down to (x1, y1). */
  function boltPath(x1, y1, seed) {
    const steps = 7;
    const x0 = x1 + Math.round((hash2(seed, 3, 91) - 0.5) * 60);
    const pts = [{ x: x0, y: 0 }];
    for (let k = 1; k < steps; k++) {
      const u = k / steps;
      const jitter = (hash2(seed, k, 17) - 0.5) * 16 * (1 - u * 0.6);
      pts.push({ x: Math.round(x0 + (x1 - x0) * u + jitter), y: Math.round(y1 * u) });
    }
    pts.push({ x: x1, y: y1 });
    return pts;
  }

  function drawSegment(surf, x0, y0, x1, y1, color) {
    let dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    for (;;) {
      surf.set(x0, y0, color);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x0 += sx; }
      if (e2 < dx) { err += dx; y0 += sy; }
    }
  }

  /**
   * One lightning bolt, `u` (0..1) through its flash: a cream channel with an
   * ink edge so it reads over water, bank and board alike, plus a fork or two.
   */
  function drawBolt(surf, x1, y1, seed, u) {
    const pts = boltPath(x1, y1, seed);
    const flicker = u < 0.25 || (u > 0.4 && u < 0.5);
    if (!flicker) return;
    const fat = u < 0.25;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      if (fat) {
        drawSegment(surf, a.x - 1, a.y, b.x - 1, b.y, K);
        drawSegment(surf, a.x + 1, a.y, b.x + 1, b.y, K);
      }
      drawSegment(surf, a.x, a.y, b.x, b.y, C);
    }
    // A fork peeling off the middle of the bolt.
    const f = pts[Math.floor(pts.length / 2)];
    const fx = f.x + Math.round((hash2(seed, 5, 23) - 0.5) * 30);
    const fy = f.y + Math.round(y1 * 0.25);
    drawSegment(surf, f.x, f.y, fx, fy, C);
  }

  /** Rolling cloud cover: soft ink masses drifting right, lit along their tops. */
  function drawClouds(surf, W, H, t, weight, accept) {
    const count = 5;
    for (let i = 0; i < count; i++) {
      const speed = 9 + i * 2.5;
      const span = W + 120;
      const cx = (((i * 83 + t * speed) % span) + span) % span - 60;
      const cy = 4 + hash2(i, 1, 5) * (H * 0.75);
      const rx = 34 + hash2(i, 2, 5) * 26;
      const ry = 9 + hash2(i, 3, 5) * 6;
      const cov = (0.4 + 0.2 * hash2(i, 4, 5)) * weight;
      for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(H - 1, Math.ceil(cy + ry)); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(W - 1, Math.ceil(cx + rx)); x++) {
          const dx = (x - cx) / rx, dy = (y - cy) / ry;
          const d = dx * dx + dy * dy;
          if (d > 1) continue;
          // Lumpy edge: puffs rather than one smooth ellipse.
          const lump = 0.72 + 0.28 * Math.sin(x * 0.27 + i) * Math.sin(y * 0.4 + i * 2);
          if (d > lump) continue;
          if (accept && !accept(x, y)) continue;
          const i0 = y * W + x;
          // Painted, not shaded: over an already dusky scene a shade ramp
          // would do nothing, and a cloud you can't see isn't weather.
          if (d > lump - 0.14) {
            if (G.ditherOn(x, y, 0.5 * weight)) surf.px[i0] = dy < 0 ? S : K;
          } else if (G.ditherOn(x, y, cov)) {
            surf.px[i0] = K;
          }
        }
      }
    }
  }

  /** Slanting rain over the whole scene, with drops bouncing where they land. */
  function drawRain(surf, W, H, t, weight, accept) {
    const drops = Math.round(200 * weight);
    for (let i = 0; i < drops; i++) {
      const seedX = hash2(i, 0, 31), seedY = hash2(i, 1, 31);
      const speed = 150 + seedY * 90;
      const len = 4 + Math.floor(seedX * 3);
      const span = H + 40;
      const y = (((seedY * span + t * speed) % span) + span) % span - 20;
      const x = seedX * (W + 80) - 40 + y * 0.35; // the whole curtain slants
      for (let k = 0; k < len; k++) {
        const px = Math.round(x - k * 0.35), py = Math.round(y - k);
        if (accept && !accept(px, py)) continue;
        surf.set(px, py, k === 0 || G.ditherOn(px, py, 0.5) ? C : S);
      }
    }
  }

  const FIRE_LIGHT_R = 7;

  /** Little teal and cream droplets thrown up around a landing piece. */
  function drawSplash(surf, cx, cy, step) {
    const d = 6 + step * 2;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 0], [1, 0]]) {
      surf.set(cx + sx * (d + 2), cy + sy * (2 + step) - 1, step < 2 ? C : T);
      if (step === 0) surf.set(cx + sx * (d + 1), cy + sy * (2 + step), T);
    }
  }

  function drawSparkRing(surf, cx, cy, r, frame) {
    if (frame < 0) return;
    const spr = ANIMS.sparkle.frames[Math.min(frame, ANIMS.sparkle.frames.length - 1)];
    const d = Math.round(r * 0.7);
    surf.blitCentered(spr, cx - d, cy - d);
    surf.blitCentered(spr, cx + d, cy - d);
    surf.blitCentered(spr, cx - r, cy + 2);
    surf.blitCentered(spr, cx + r, cy + 2);
  }

  // ---------------------------------------------------------------------------
  // Scene
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // The river crab and the river spirit (server/src/rules/river.ts). main.js
  // hands render() what it knows of each one, with clock times for its moments:
  //   {kind, side, x, y, reach: [board indices], by, rise?, takeAt?, fedAt?, leave?, walkAt?, path?}
  // and its animations follow from those: it climbs out of the river onto the
  // board's frame (climb), idles there with its timer over its head until it
  // runs out (idle), takes its stones (take, with the "riverTake" board
  // effect) or a Bait (feed, from servers before the Bait lured), and goes
  // back into the water (leave). Lured by a Bait, it walks along the frame
  // (walk, along `path` from riverPath) and catches the bait where it ends up
  // (catch). No rise time: it was already up when the page joined.
  // ---------------------------------------------------------------------------
  function creaturePhase(c, time) {
    if (!c) return { phase: "gone", u: 1 };
    if (c.leave !== undefined && time >= c.leave) {
      const u = (time - c.leave) / RIVER_LEAVE_SECONDS;
      return u >= 1 ? { phase: "gone", u: 1 } : { phase: "leave", u };
    }
    if (c.fedAt !== undefined && time >= c.fedAt) {
      return { phase: "feed", u: Math.min(1, (time - c.fedAt) / RIVER_FEED_SECONDS) };
    }
    if (c.takeAt !== undefined && time >= c.takeAt) {
      return { phase: "take", u: Math.min(1, (time - c.takeAt) / RIVER_TAKE_SECONDS) };
    }
    if (c.walkAt !== undefined && time >= c.walkAt) {
      const walk = walkSeconds(c.path || []);
      if (time < c.walkAt + walk) return { phase: "walk", u: (time - c.walkAt) / walk };
      if (time < c.walkAt + walk + RIVER_FEED_SECONDS) return { phase: "catch", u: (time - c.walkAt - walk) / RIVER_FEED_SECONDS };
    }
    if (c.rise !== undefined && time - c.rise < RIVER_CLIMB_SECONDS) {
      return { phase: "climb", u: Math.max(0, (time - c.rise) / RIVER_CLIMB_SECONDS) };
    }
    return { phase: "idle", u: 0 };
  }

  // The board's outer ring, clockwise from the top-left corner (server: rules/river.ts outerRing).
  function outerRing(size) {
    if (size <= 1) return size === 1 ? [0] : [];
    const ring = [];
    const last = size - 1;
    for (let x = 0; x < last; x++) ring.push(x);
    for (let y = 0; y < last; y++) ring.push(y * size + last);
    for (let x = last; x > 0; x--) ring.push(last * size + x);
    for (let y = last; y > 0; y--) ring.push(y * size);
    return ring;
  }

  /** The side both edge points lie on, if they share one. */
  function sharedSide(size, a, b) {
    const last = size - 1;
    const [ax, ay, bx, by] = [a % size, (a / size) | 0, b % size, (b / size) | 0];
    if (ay === 0 && by === 0) return "top";
    if (ax === last && bx === last) return "right";
    if (ay === last && by === last) return "bottom";
    if (ax === 0 && bx === 0) return "left";
    return null;
  }

  /**
   * The spots a lured creature walks through on the frame, from where it stood
   * to where it faces now, the shorter way round the ring (clockwise on a tie,
   * as rules/river.ts ringPath): one spot per edge point, and at a corner one on
   * each side of it, so it turns the corner rather than cut across it.
   */
  function riverPath(size, from, to) {
    const ring = outerRing(size);
    const i = ring.indexOf(from.y * size + from.x), j = ring.indexOf(to.y * size + to.x);
    if (i === -1 || j === -1) return [to];
    const n = ring.length;
    const forward = (j - i + n) % n;
    const step = forward <= n - forward ? 1 : -1;
    const path = [{ side: from.side, x: from.x, y: from.y }];
    for (let k = i; k !== j; ) {
      const a = ring[k];
      k = (k + step + n) % n;
      const b = ring[k];
      const side = sharedSide(size, a, b) || to.side;
      if (path[path.length - 1].side !== side) path.push({ side, x: a % size, y: (a / size) | 0 });
      path.push({ side, x: b % size, y: (b / size) | 0 });
    }
    if (path[path.length - 1].side !== to.side) path.push({ side: to.side, x: to.x, y: to.y });
    return path;
  }

  /** How long the walk along `path` takes: a quarter of a second an edge point, at most 2 s. */
  function walkSeconds(path) {
    let steps = 0;
    for (let k = 1; k < path.length; k++) if (path[k].x !== path[k - 1].x || path[k].y !== path[k - 1].y) steps++;
    return Math.min(2, steps * 0.25);
  }

  /** The rounds left on a creature's timer that runs out on turn `by` (server: rules/river.ts roundsLeft). */
  function riverRoundsLeft(by, turnCount, roundLength) {
    if (by === undefined || turnCount === undefined || !(roundLength > 0)) return 0;
    return Math.max(0, Math.ceil((by - turnCount) / roundLength));
  }
  const easeOut = (u) => 1 - (1 - u) * (1 - u);

  /** The top `rows` rows of a sprite (what shows of it above the waterline). */
  function topRows(spr, rows) {
    const h = Math.max(0, Math.min(spr.h, rows));
    return G.makeSprite(spr.name + "_top" + h, spr.w, h, spr.px.slice(0, spr.w * h));
  }

  // The names on the main board's edges: rows lettered from A at the top, columns numbered from 1.
  const ROW_LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZ"; // no I, as on a Go board; as many as the largest table has rows
  const rowLabel = (y) => ROW_LETTERS[y];
  const columnLabel = (x) => String(x + 1);
  const pointLabel = (x, y) => rowLabel(y) + columnLabel(x);

  /** The server's lines and saved games say "(x, y)", counted from 0; on screen they say what the board's edges say. */
  function namePoints(text) {
    return text.replace(/\((\d+), (\d+)\)/g, (whole, x, y) => (+x < ROW_LETTERS.length && +y < ROW_LETTERS.length ? pointLabel(+x, +y) : whole));
  }

  // ---- The waiting room's host and Start (inbox 2026-12-13, P6a) -------------------------------------------------

  const TABLE_SEATS = 4; // MAX_PLAYERS in server/src/rooms/GoRoom.ts

  /**
   * A live table a person opened has a host (GoState.hasHost): the first person seated, the same one the server's
   * hostOf finds, since the synced array is join order. While the table waits, the host starts the game once all
   * four seats are taken, and seats the bots; a guest only waits. From the synced state alone, so every page agrees.
   * An outside bot's seat (session "api:") and a bot's are no one's host. A state from an older server has no
   * `hasHost`, which reads as no host: the table starts as it fills.
   *   { hosted, host, iAmHost, full, canStart, note }: `host` is the player (or null), `note` what to tell this
   *   player ("" when there is nothing to say).
   */
  function waitingRoom(state, sessionId) {
    const none = { hosted: false, host: null, iAmHost: false, full: false, canStart: false, note: "" };
    if (!state || state.hasHost !== true || state.status !== "waiting") return none;
    const players = Array.from(state.players);
    const host = players.find((p) => !p.bot && !(typeof p.sessionId === "string" && p.sessionId.startsWith("api:"))) || null;
    const iAmHost = !!host && host.sessionId === sessionId;
    const full = players.length >= TABLE_SEATS;
    const open = Math.max(0, TABLE_SEATS - players.length);
    let note;
    if (!host) note = "";
    else if (iAmHost) note = full ? "All four seats are taken: press Start." : `${open === 1 ? "1 seat is" : `${open} seats are`} still open: add bots, or wait for players.`;
    else note = full ? `Waiting for ${host.name} to start.` : `${host.name} starts the game once all four seats are taken.`;
    return { hosted: true, host, iAmHost, full, canStart: iAmHost && full, note };
  }

  const BOT_KINDS = { Honte: "pure", Atsumi: "careful", Moyo: "pattern", Seme: "balanced", Tenuki: "items", Ko: "shark" }; // a bot's name -> its recruit id (bots/styles.ts)

  /** Which recruit kind a seated bot is, from its name ("Honte 2" is a Honte), or null for a name no kind has. */
  function botKind(name) {
    return BOT_KINDS[String(name || "").replace(/ \d+$/, "")] || null;
  }

  /**
   * The waiting room's seat list: one row per colour, 1 to 4, which is the turn order. `{ color, kind, name, you, host }`
   * with kind "person", "bot" or "open". Empty unless the table is a hosted one that still waits (waitingRoom).
   */
  function roomSeats(state, sessionId) {
    const room = waitingRoom(state, sessionId);
    if (!room.hosted) return [];
    const players = Array.from(state.players);
    return [1, 2, 3, 4].map((color) => {
      const p = players.find((q) => q.color === color);
      if (!p) return { color, kind: "open", name: "", you: false, host: false };
      return { color, kind: p.bot ? "bot" : "person", name: p.name, you: !p.bot && p.sessionId === sessionId, host: p === room.host };
    });
  }

  // ---- "This table": the box at the top of How to play (inbox 2026-12-13, P4) ------------------------------------

  /** rules/endgame.ts JAPANESE_UNCAPPED_UP_TO: a Japanese table this size or smaller counts every prisoner. */
  const JAPANESE_UNCAPPED_UP_TO = 9;
  /** Whether this table counts prisoners only up to territory (capsPrisoners in server/src/rules/endgame.ts). */
  const capsPrisoners = (mode, size) => mode === "gocalypse" || (mode === "japanese" && !(size <= JAPANESE_UNCAPPED_UP_TO));
  const SCORING_WORDS = { gocalypse: "GoCalypse", japanese: "Japanese", chinese: "Chinese" };
  /** rooms/GoRoom.ts BOT_MOVE_MS: a bot's move takes this long, unless the creator made the table's bots instant (a debug table's take 0.7 to 1.4 s). */
  const BOT_MOVE_SECONDS = 10;

  /**
   * The table's fixed facts for the "This table" box, from the synced state alone so every client says the same.
   * `{ id, group, label, value }` rows in the order the box shows them; `group` is the column of the box a row stands
   * in: "game" (the board and how it is counted), "table" (who may sit, how fast it goes) or "night" (the extras).
   * A state from an older server lacks the newer fields: it reads as a live, open GoCalypse table with bots that
   * think. `debug`: a go_debug table, whose bots are quick unless the creator made them instant (state.botPace).
   */
  function tableFacts(state, { debug = false } = {}) {
    const size = state.size;
    const mode = SCORING_WORDS[state.scoring] ? state.scoring : "gocalypse";
    const rows = [
      { id: "board", group: "game", label: "Board", value: `${size}×${size}` },
      { id: "scoring", group: "game", label: "Scoring", value: SCORING_WORDS[mode] },
      {
        id: "prisoners",
        group: "game",
        label: "Prisoners",
        value: mode === "chinese" ? "don't count: the stones on the board do" : capsPrisoners(mode, size) ? "count up to the territory" : "every prisoner counts",
      },
      { id: "pace", group: "table", label: "Play", value: state.pace === "correspondence" ? "Correspondence: your seat is kept" : "Live" },
      { id: "access", group: "table", label: "Open to", value: state.private ? "Invited players, by the table's link" : "Anyone, by quick join" },
    ];
    if (Array.from(state.players || []).some((p) => p.bot)) {
      // GoState.botPace: the creator's switch, "instant" or (the default, and what an older server means) "think".
      const value = state.botPace === "instant" ? "instant moves" : debug ? "0.7 to 1.4 seconds a move" : `${BOT_MOVE_SECONDS} seconds a move`;
      rows.push({ id: "bots", group: "table", label: "Bots", value });
    }
    if (isPureGo(size)) {
      rows.push({ id: "extras", group: "night", label: "Extras", value: "none: pure Go, no Night Market, Kata, haiku, storm or river" });
    } else {
      rows.push(
        { id: "market", group: "night", label: "Night Market", value: `opens in round ${state.shopAfter + 1}` },
        { id: "storm", group: "night", label: "Storm", value: `a roll every ${state.storm.every} turns` },
        { id: "river", group: "night", label: "River", value: `a roll every ${state.river.every} turns` },
        { id: "hand", group: "night", label: "Hand", value: `${state.handLimit} cards` },
      );
    }
    return rows;
  }

  // The items' names the small pixel font can draw, short: the players panel's chip on a 9x9 table (lastTurn).
  const ITEM_SHORT = {
    driftwood: "DRIFT", lily_pad: "LILY", lantern_ward: "WARD", turn_lantern: "TURN", firefly_jar: "JAR", seedling: "SEED",
    mist: "MIST", fog: "FOG", bait: "BAIT", kite: "KITE", ferry: "FERRY", skiff: "SKIFF", twin_wick: "TWIN", echo_chime: "ECHO",
    stepping_stones: "STEPS", stone_card: "KATA", haiku_moon: "MOON", haiku_river: "RIVER", haiku_tree: "TREE",
  };
  const titleCase = (id) => id.split("_").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");

  /** An item's name for the panel: the market's (`nameOf`), else made from its id; the Kata and the haiku are named here. */
  function itemLabel(id, nameOf) {
    if (id === "stone_card") return "Kata";
    if (id.startsWith("haiku_")) return `${titleCase(id.slice(6))} haiku`; // the card's own name has a kanji the pixel font lacks
    return (nameOf && nameOf(id)) || titleCase(id);
  }

  /**
   * What the players panel says of a seat's latest turn (the server's PlayerState.last*), or null before its first turn
   * (and from a server that does not send it). `place` is where it is drawn: "stone" (a stone's point, written inside
   * the stone it was played with: `stone` says which), "chip" (a word on the name plate) or "under" (a tag under the
   * island, for an item's full name: it has room from 13x13 up, where the islands are far enough apart; a 9x9 table gets
   * the short word on the plate). `text` is what the pixel font draws, `speak` the same in words.
   */
  function lastTurn(p, size, nameOf) {
    const kind = p && p.lastKind;
    if (kind === "pass") return { kind, place: "chip", stone: null, text: "PASS", took: 0, speak: "passed" };
    if (kind === "move" && p.lastX >= 0 && p.lastY >= 0) {
      const text = pointLabel(p.lastX, p.lastY), took = p.lastTook || 0;
      const stone = p.lastStone === "base" || p.lastStone === "pattern" ? p.lastStone : null;
      return { kind, place: stone ? "stone" : "chip", stone, text, took, speak: `played ${text}${took ? `, captured ${took}` : ""}` };
    }
    if (kind === "item" && p.lastItem) {
      const name = itemLabel(p.lastItem, nameOf);
      const roomy = size >= 13;
      const short = ITEM_SHORT[p.lastItem] || name.split(" ")[0].slice(0, 5).toUpperCase();
      return { kind, place: roomy ? "under" : "chip", stone: null, text: roomy ? name.toUpperCase() : short, took: 0, speak: `used ${name}` };
    }
    return null;
  }

  function createScene(options) {
    const opts = options || {};
    const size = opts.size || 13;
    const L = computeLayout(size);
    const W = L.width, H = L.height;
    const base = buildStatic(L);
    const surf = new G.Surface(W, H);
    const rgba = new Uint8ClampedArray(W * H * 4);
    // The Lantern Festival's night (applyNight): how much of it each pixel is spared, and what is drawn over it.
    const nightGlow = new Float32Array(W * H);
    const nightTop = new Uint8Array(W * H);
    const region = base.region;
    // G.ditherOn's threshold per pixel, for the passes over the whole scene (the
    // storm's shade and the bolts' flash): `bayer[i] < coverage` is ditherOn(x, y, coverage)
    // without the division and modulo per pixel (findings P2).
    const bayer = new Float32Array(W * H);
    for (let i = 0; i < bayer.length; i++) bayer[i] = (G.BAYER4[((i / W) | 0) & 3][(i % W) & 3] + 0.5) / 16;
    const noLight = base.noLight;

    // The storm over the landing (2026-12-07): the players' rows are the page's, laid over
    // the islands' tops (main.js renderPlayers), so the weather drawn here fell under them
    // and the rows stayed bright. What the weather does to those tops (dusk, cloud, rain, a
    // bolt's flash) also goes onto a layer of its own, the scene's size and clear everywhere
    // else, which main.js lays over the rows. `changed`: this frame drew or cleared it;
    // `shown`: something is on it.
    const islandTops = L.islands.map((isl) => ({
      x0: isl.x + isl.frame, y0: isl.y + isl.frame, x1: isl.x + isl.w - isl.frame, y1: isl.y + isl.h - isl.frame,
    }));
    const topsX0 = Math.min(...islandTops.map((b) => b.x0)), topsY0 = Math.min(...islandTops.map((b) => b.y0));
    const weatherLayer = {
      rgba: new Uint8ClampedArray(W * H * 4),
      rect: {
        x: topsX0, y: topsY0,
        w: Math.max(...islandTops.map((b) => b.x1)) - topsX0, h: Math.max(...islandTops.map((b) => b.y1)) - topsY0,
      },
      changed: false,
      shown: false,
    };
    const weatherWords = new Uint32Array(weatherLayer.rgba.buffer);
    const beforeWeather = new Uint8Array(W * H); // the islands' tops just before the weather is drawn

    // --- ambient actors -----------------------------------------------------
    const r = rng(99);
    const streamCx = L.streamX0 + (STREAM >> 1);
    const topLaneY = L.topWaterY0 + (TOP_WATER >> 1);
    const laneY = L.riverY0 + 13;
    const CORNER = 8;
    // The lanterns ride the current all the way round the pier: in along the
    // top channel, down the right one, then out along the wide river below.
    const arcLen = (Math.PI / 2) * CORNER;
    const segTop = streamCx - CORNER + 12; // from off-screen left to the first bend
    const segSide = laneY - CORNER - (topLaneY + CORNER); // down the right channel
    const segRiver = streamCx - CORNER + 12; // back out to the left
    const pathLen = segTop + arcLen + segSide + arcLen + segRiver;
    function lanternPath(s) {
      if (s < segTop) return { x: -12 + s, y: topLaneY, river: 0 };
      s -= segTop;
      if (s < arcLen) {
        const a = s / CORNER - Math.PI / 2;
        return { x: streamCx - CORNER + Math.cos(a) * CORNER, y: topLaneY + CORNER + Math.sin(a) * CORNER, river: 0 };
      }
      s -= arcLen;
      if (s < segSide) return { x: streamCx, y: topLaneY + CORNER + s, river: 0 };
      s -= segSide;
      if (s < arcLen) {
        const a = s / CORNER;
        return { x: streamCx - CORNER + Math.cos(a) * CORNER, y: laneY - CORNER + Math.sin(a) * CORNER, river: 0 };
      }
      s -= arcLen;
      return { x: streamCx - CORNER - s, y: laneY, river: Math.min(1, s / 30) };
    }
    const floaters = [0, 1, 2, 3].map((i) => ({
      offset: (i / 4) * pathLen + r() * 20,
      lane: [-3, 4, -1, 6][i],
      phase: r() * 6.28,
    }));
    const LANTERN_SPEED = 6; // px per second

    const garland = [];
    for (let x = 10; x < W - 12; x += 25) garland.push({ x, phase: r() * 6.28, cream: garland.length % 2 === 1 });
    const countingGarlands = new Map();
    /** The garland as the forecast's dial: `every` lanterns along the rope, one a turn between rolls. With no count, the plain one. */
    function garlandAt(every) {
      if (!every) return garland;
      if (!countingGarlands.has(every)) {
        countingGarlands.set(every, Array.from({ length: every }, (_, i) => ({
          x: 10 + Math.round(every > 1 ? (i * (W - 23)) / (every - 1) : (W - 23) / 2),
          phase: garland[i % garland.length].phase,
          cream: i % 2 === 1,
        })));
      }
      return countingGarlands.get(every);
    }
    /** Which lanterns are out: those of the turns gone, from the left, and the next to go on its blink's off beat. */
    function garlandOut(count, length, t, reduced) {
      if (!count) return () => false;
      const gone = length - count.left, beat = count.left <= 1 ? 0.5 : 1.2;
      const blink = !reduced && (Math.floor(t / (beat / 2)) & 1) === 1;
      return (i) => i < gone || (i === gone && blink);
    }

    const fireflies = [];
    const addFly = (cx, cy, ax, ay) =>
      fireflies.push({ cx, cy, ax, ay, fx: 0.25 + r() * 0.35, fy: 0.3 + r() * 0.4, p1: r() * 6.28, p2: r() * 6.28, period: 3 + r() * 3, phase: r() });
    const rv = L.riverY0;
    addFly(40, 5, 26, 3); addFly(120, 4, 30, 3); addFly(196, 6, 20, 3);
    addFly(60, rv + 13, 24, 7); addFly(120, rv + 18, 30, 6); addFly(180, rv + 11, 22, 7); addFly(28, rv + 8, 10, 5);
    addFly(streamCx, 90, 3, 26); addFly(streamCx, 190, 3, 26);
    addFly(6, 110, 3, 24); addFly(6, 210, 3, 22);

    const reeds = [
      { anim: "reedsTall", x: L.marketX1 - 7, y: 60 - 15, phase: 0.3 },
      { anim: "reedsShort", x: L.marketX1 - 6, y: 140 - 15, phase: 1.3 },
      { anim: "reedsTall", x: L.marketX1 - 7, y: 220 - 15, phase: 2.1 },
      { anim: "reedsTall", x: 60, y: H - 18, phase: 0.8 },
      { anim: "reedsShort", x: 150, y: H - 17, phase: 1.9 },
      { anim: "reedsTall", x: 206, y: H - 17, phase: 2.7 },
      { anim: "reedsShort", x: 17, y: H - 17, phase: 0.1 },
      { anim: "reedsTall", x: 124, y: H - 17, phase: 1.1 },
      // Short reeds on the far bank at the top, their tips just clearing it.
      { anim: "reedsShort", x: 34, y: L.topBank - 15, phase: 2.3 },
      { anim: "reedsShort", x: 166, y: L.topBank - 15, phase: 0.6 },
    ];

    const pads = [
      { spr: G.SPRITES.lilyPad, x: 84, y: H - 11 },
      { spr: G.SPRITES.lilyPadSmall, x: 101, y: H - 7 },
      { spr: G.SPRITES.lilyPad, x: 164, y: L.riverY0 + 4 },
      { spr: G.SPRITES.lilyPadSmall, x: 40, y: L.riverY0 + 5 },
      // A couple more in the quieter side channels.
      { spr: G.SPRITES.lilyPadSmall, x: L.boardX - 9, y: L.boardY + 60 },
      { spr: G.SPRITES.lilyPadSmall, x: L.streamX0 + 3, y: L.boardY + 132 },
    ];
    const lotus = { x: 86, y: H - 14 };

    /**
     * Flow streaks, one set per channel of the river. `axis` is the direction
     * the water runs; `dir` which way along it. Positions are seeded inside
     * the channel's band and wrap around it.
     */
    function makeStreaks(count, axis, dir, x0, x1, y0, y1, speed, rand = r) {
      const out = [];
      for (let i = 0; i < count; i++) {
        out.push({
          axis, dir,
          x0, x1, y0, y1,
          across: axis === "h" ? y0 + Math.floor(rand() * Math.max(1, y1 - y0)) : x0 + Math.floor(rand() * Math.max(1, x1 - x0)),
          along: rand(),
          speed: speed * (0.7 + rand() * 0.6),
          period: 1.1 + rand() * 1.8,
          phase: rand(),
          len: 2 + Math.floor(rand() * 4),
        });
      }
      return out;
    }
    const currents = [
      // top channel: running right, into the bend
      ...makeStreaks(16, "h", 1, -6, W + 6, L.topWaterY0 + 1, L.boardY - 1, 7),
      // right channel: running down
      ...makeStreaks(14, "v", 1, L.streamX0 + 2, L.streamX1 - 2, -6, L.riverY0 + 6, 9),
      // left channel: running down
      ...makeStreaks(12, "v", 1, L.channelX0 + 1, L.boardX - 2, -6, L.riverY0 + 6, 8),
      // the wide river below: running left, back out of the scene
      ...makeStreaks(30, "h", -1, -6, W + 6, L.riverY0 + 4, H - FAR_BANK - 2, 6),
      // the market's backwater: slow, on its own seed so the rest of the river keeps its pattern
      ...makeStreaks(8, "v", 1, L.marketX0 + 2, L.marketX1 - 2, -6, L.riverY0 + 6, 4, rng(4242)),
    ];
    const foamSpecks = [];
    for (let i = 0; i < 14; i++) foamSpecks.push({ x0: r() * W, row: 1 + (i % 3), speed: 5 + r() * 4, period: 2 + r() * 2, phase: r() });
    // Glints of lantern light twinkling on the water, anywhere it runs.
    const twinkles = [];
    for (let i = 0; i < 12; i++) {
      twinkles.push({ x: 2 + Math.floor(r() * (W - 4)), y: L.topWaterY0 + Math.floor(r() * (H - L.topWaterY0 - FAR_BANK)), period: 2.5 + r() * 3, phase: r() });
    }

    // The stone lantern stands on the frame beside the board's bottom right corner, over the edge of
    // a stone on the corner point; it is drawn after the hover stone, so what is played there goes behind it.
    const toroFoot = L.gridY + L.gridSpan + 12;
    const toro = { x: L.gridX + L.gridSpan + 3, y: toroFoot - 21 };
    toro.lightX = toro.x + 6;
    toro.lightY = toro.y + 9;

    // --- helpers --------------------------------------------------------------
    const isWater = (x, y) => x >= 0 && y >= 0 && x < W && y < H && region[y * W + x] === R_WATER;
    const inKaya = (x, y) => x >= 0 && y >= 0 && x < W && y < H && region[y * W + x] === R_KAYA;
    function waterSet(x, y, c) {
      if (isWater(x, y)) surf.px[y * W + x] = c;
    }
    function animFrame(name, t, phase) {
      const a = ANIMS[name];
      const n = a.frames.length;
      return a.frames[((Math.floor(t * a.fps + (phase || 0) * n) % n) + n) % n];
    }

    function pointToNative(x, y) {
      return { x: L.gridX + x * SPACING, y: L.gridY + y * SPACING };
    }
    /**
     * Native pixel -> nearest intersection. Returns null outside the playing
     * area (more than half a cell beyond the outer lines) unless opts.clamp.
     */
    function nativeToPoint(nx, ny, o) {
      const fx = (nx - L.gridX) / SPACING, fy = (ny - L.gridY) / SPACING;
      let x = Math.round(fx), y = Math.round(fy);
      if (o && o.clamp) {
        return { x: Math.min(size - 1, Math.max(0, x)), y: Math.min(size - 1, Math.max(0, y)) };
      }
      if (fx < -0.5 || fy < -0.5 || fx > size - 0.5 || fy > size - 0.5) return null;
      x = Math.min(size - 1, Math.max(0, x));
      y = Math.min(size - 1, Math.max(0, y));
      return { x, y };
    }

    // --- ambient passes -------------------------------------------------------
    function drawWater(t) {
      for (const st of currents) {
        const life = frac(t / st.period + st.phase);
        const len = Math.round(st.len * Math.sin(Math.PI * life));
        if (len <= 0) continue;
        if (st.axis === "h") {
          const span = st.x1 - st.x0;
          const x = st.x0 + Math.floor(((((st.along * span + st.dir * st.speed * t) % span) + span) % span));
          for (let k = 0; k < len; k++) waterSet(x + k, st.across, S);
        } else {
          const span = st.y1 - st.y0;
          const y = st.y0 + Math.floor(((((st.along * span + st.dir * st.speed * t) % span) + span) % span));
          for (let k = 0; k < len; k++) waterSet(st.across, y + k, S);
        }
      }
    }

    /**
     * Water lapping against one edge of the deck. `deckDelta` points from the
     * first water pixel toward the deck, so the same code does all four sides.
     */
    function foamEdge(t, horizontal, fixed, from, to, deckDelta, speed) {
      const at = (i, off) => (horizontal ? { x: i, y: fixed + off } : { x: fixed + off, y: i });
      for (let i = from; i <= to; i++) {
        const w = Math.sin(i * 0.42 + t * speed) + 0.7 * Math.sin(i * 0.15 - t * 1.1 + 1);
        const p0 = at(i, 0);
        if (w > 1.05) {
          const onDeck = at(i, deckDelta), deeper = at(i, -deckDelta);
          surf.set(onDeck.x, onDeck.y, C);
          waterSet(p0.x, p0.y, C);
          if (G.ditherOn(deeper.x, deeper.y, 0.5)) waterSet(deeper.x, deeper.y, C);
        } else if (w > 0.1) {
          waterSet(p0.x, p0.y, C);
        } else if (w > -0.7 && (i + Math.floor(t * 4)) & 1) {
          waterSet(p0.x, p0.y, C);
        }
      }
    }

    function drawFoam(t) {
      const y0 = L.riverY0;
      // All four sides of the pier, each with its own rhythm.
      foamEdge(t, true, y0, L.boardX, L.boardRight, -1, 2.4); // below, river flowing left
      foamEdge(t, true, L.boardY - 1, L.boardX, L.boardRight - 1, 1, -2.1); // above
      foamEdge(t, false, L.streamX0, L.boardY, L.riverY0 - 1, -1, 3.0); // right channel
      foamEdge(t, false, L.boardX - 1, L.boardY, L.riverY0 - 1, 1, 2.7); // left channel
      // Foam around the deck posts.
      for (const px of [L.boardX + 12, L.boardRight - 15]) {
        const ph = Math.floor(t * 3) & 1;
        waterSet(px - 1, L.frontBottom + 2 + ph, C);
        waterSet(px + 3, L.frontBottom + 2 + (1 - ph), C);
        waterSet(px + 1, L.frontBottom + 3, ph ? C : S);
      }
      // Detached specks drifting away from the deck.
      for (const f of foamSpecks) {
        const life = frac(t / f.period + f.phase);
        if (life > 0.7) continue;
        const span = W + 8;
        const x = Math.floor(((((f.x0 - f.speed * t) % span) + span) % span) - 4);
        const y = y0 + f.row + Math.floor(life * 3);
        waterSet(x, y, life < 0.45 ? C : S);
      }
      // Bank edge ripples on the right bank and stream mouth.
      for (let y = 4; y < L.riverY0 - 3; y += 7) {
        if (((y >> 3) + Math.floor(t * 2)) & 1) waterSet(L.marketX1 - 1, y, S);
      }
      // Twinkling glints: dot, then a small cross, then gone.
      for (const tw of twinkles) {
        const u = frac(t / tw.period + tw.phase);
        if (u < 0.06 || (u >= 0.16 && u < 0.22)) {
          waterSet(tw.x, tw.y, C);
        } else if (u < 0.16) {
          waterSet(tw.x, tw.y, C);
          waterSet(tw.x - 1, tw.y, S); waterSet(tw.x + 1, tw.y, S);
          waterSet(tw.x, tw.y - 1, S); waterSet(tw.x, tw.y + 1, S);
        }
      }
    }

    function floaterPositions(t) {
      const out = [];
      for (let i = 0; i < floaters.length; i++) {
        const fl = floaters[i];
        const s = (fl.offset + t * LANTERN_SPEED) % pathLen;
        const p = lanternPath(s);
        const bob = Math.round(Math.sin(t * 2.1 + fl.phase) * 0.9);
        const sway = p.river ? 0 : Math.round(Math.sin(t * 1.3 + fl.phase) * 0.8);
        out.push({ x: Math.round(p.x) + sway, y: Math.round(p.y + fl.lane * p.river) + bob, i, fl });
      }
      return out.sort((a, b) => a.y - b.y);
    }

    // The landing's lanterns: each drifts round one, two or three islands on a loop of its
    // own (its own lanes, speed and start), down the channel with the current and back up
    // the far side, so no pattern repeats. A lane keeps a lantern clear of the islands
    // however little water there is between them (13x13), and every loop closes a whole
    // number of times in LANDING_LOOP, as the bob does.
    const LANDING_BOB = (Math.PI * 2 * 40) / LANDING_LOOP; // ~2.1 rad/s like the river's lanterns
    const landingLoops = (() => {
      const I = L.islands, rc = 4;
      const below = (b) => I[b].y + I[b].h + I[b].front; // the first water row under island b
      const roomBelow = (b) => (b < 3 ? Math.max(0, ((I[b + 1].y - below(b)) >> 1) - 7) : Math.max(0, L.riverY0 - 9 - below(b) - 4));
      const roomAbove = (a) => (a > 0 ? roomBelow(a - 1) : 2);
      return [
        { from: 0, to: 0, l: 0.75, r: 0.5, t: 0.3, b: 0.5, v: 5.5, at: 0.0, phase: 0.4 },
        { from: 0, to: 1, l: 0.25, r: 0.0, t: 0.8, b: 0.2, v: 6.5, at: 0.42, phase: 2.1 },
        { from: 2, to: 2, l: 1.0, r: 1.0, t: 0.0, b: 0.8, v: 4.5, at: 0.71, phase: 4.0 },
        { from: 1, to: 3, l: 0.5, r: 0.5, t: 0.5, b: 0.0, v: 7.0, at: 0.18, phase: 1.3 },
        { from: 3, to: 3, l: 0.0, r: 1.0, t: 0.3, b: 0.3, v: 5.0, at: 0.6, phase: 5.2 },
        { from: 1, to: 2, l: 1.0, r: 0.0, t: 1.0, b: 1.0, v: 6.0, at: 0.9, phase: 3.3 },
        { from: 1, to: 1, l: 0.0, r: 0.5, t: 0.0, b: 0.6, v: 5.0, at: 0.25, phase: 0.9 },
        { from: 2, to: 3, l: 0.5, r: 1.0, t: 0.7, b: 0.7, v: 6.2, at: 0.05, phase: 2.7 },
      ].map((sp) => {
        // A lantern is 7 x 8 and bobs a pixel; a corner of its loop cuts in by about one.
        const x0 = 3 + Math.round(sp.l * 3); // the far side: 3..6, so a lantern clears both the edge and the island
        const x1 = L.channelX0 + 5 + Math.round(sp.r * 2); // the channel, along the islands' tips
        const y0 = I[sp.from].y - 7 - Math.round(sp.t * roomAbove(sp.from));
        const y1 = below(sp.to) + 5 + Math.round(sp.b * roomBelow(sp.to));
        const per = 2 * (x1 - x0 + y1 - y0) - 8 * rc + 2 * Math.PI * rc;
        const laps = Math.max(1, Math.round((sp.v * LANDING_LOOP) / per));
        return { from: sp.from, to: sp.to, x0, y0, x1, y1, rc, per, laps, speed: (laps * per) / LANDING_LOOP, offset: sp.at * per, phase: sp.phase };
      });
    })();

    /** A point on a loop, `s` px along it: right along the top, down the channel, left along the bottom, up the far side. */
    function loopPoint(lp, s) {
      const { x0, y0, x1, y1, rc } = lp, q = (Math.PI * rc) / 2;
      const seg = [x1 - x0 - 2 * rc, q, y1 - y0 - 2 * rc, q, x1 - x0 - 2 * rc, q, y1 - y0 - 2 * rc, q];
      s = ((s % lp.per) + lp.per) % lp.per;
      let k = 0;
      while (k < 7 && s >= seg[k]) { s -= seg[k]; k++; }
      const arc = (cx, cy, a0) => ({ x: cx + Math.cos(a0 + s / rc) * rc, y: cy + Math.sin(a0 + s / rc) * rc });
      switch (k) {
        case 0: return { x: x0 + rc + s, y: y0 };
        case 1: return arc(x1 - rc, y0 + rc, -Math.PI / 2);
        case 2: return { x: x1, y: y0 + rc + s };
        case 3: return arc(x1 - rc, y1 - rc, 0);
        case 4: return { x: x1 - rc - s, y: y1 };
        case 5: return arc(x0 + rc, y1 - rc, Math.PI / 2);
        case 6: return { x: x0, y: y1 - rc - s };
        default: return arc(x0 + rc, y0 + rc, Math.PI);
      }
    }

    /** Where the landing's lanterns float at ambient time `t`, as floaterPositions gives the river's. */
    function landingFloaters(t) {
      const tt = ((t % LANDING_LOOP) + LANDING_LOOP) % LANDING_LOOP;
      return landingLoops.map((lp, i) => {
        const p = loopPoint(lp, lp.offset + tt * lp.speed);
        const bob = Math.round(Math.sin(tt * LANDING_BOB + lp.phase) * 0.9);
        return { x: Math.round(p.x), y: Math.round(p.y) + bob, i: floaters.length + i, fl: lp };
      });
    }

    // The lantern hunt (tasks/2026-11-08_issues/PLAN.md item 9): click every floating lantern off.
    const HUNT_REACH = 11; // art px each way a click still counts as on a lantern; 13 would touch a playable point

    /** The twelve floating lanterns as the frame at ambient time `t` draws them, in index order. */
    function floatersAt(t) {
      const tick = Math.floor(t * AMBIENT_FPS) / AMBIENT_FPS;
      return floaterPositions(tick).concat(landingFloaters(tick)).map(({ x, y, i }) => ({ x, y, i })).sort((a, b) => a.i - b.i);
    }
    const onScene = (f) => f.x >= 0 && f.y >= 0 && f.x < W && f.y < H;

    /** The index of the nearest lantern on screen and not in `out` within reach of a native point, or null. */
    function lanternAt(nx, ny, t, out) {
      let best = null, bestD = Infinity;
      for (const f of floatersAt(t)) {
        if (!onScene(f) || (out && out.includes(f.i))) continue;
        if (Math.abs(nx - f.x) > HUNT_REACH || Math.abs(ny - f.y) > HUNT_REACH) continue;
        const d = Math.hypot(nx - f.x, ny - f.y);
        if (d < bestD) {
          best = f.i;
          bestD = d;
        }
      }
      return best;
    }

    /** The lanterns to turn off: all of them, or with reduced motion those on screen while the clock stands at 0. */
    function lanternGoal(reduced) {
      const all = floatersAt(0);
      return (reduced ? all.filter(onScene) : all).map((f) => f.i);
    }

    // The stone lantern, the hunt's thirteenth: where a click counts as on it. It stands right of
    // the last grid line, so no playable point is on it.
    const stoneLantern = { x: toro.x, y: toro.y, w: ANIMS.toro.frames[0].w, h: toroFoot - toro.y };
    const stoneLanternAt = (nx, ny) => nx >= stoneLantern.x && nx < stoneLantern.x + stoneLantern.w && ny >= stoneLantern.y && ny < stoneLantern.y + stoneLantern.h;

    // The Lantern Festival: each lantern rises in the water beside the right or bottom side of
    // the deck (the two sides of the dark border with no numbers), floats onto the border and
    // rests there, irregularly: gaps of their own, and never as deep into the border as the
    // neighbour. It leaves the way it came.
    let festivalCache = null;
    function festivalLayout(seed) {
      const key = seed >>> 0;
      if (festivalCache && festivalCache.key === key) return festivalCache.spots;
      const r = rng(key), F = L.frame;
      const keep = pads.map((p) => ({ x: p.x, y: p.y, w: p.spr.w, h: p.spr.h }));
      keep.push({ x: lotus.x, y: lotus.y, w: G.SPRITES.lotus.w, h: G.SPRITES.lotus.h });
      for (const rd of reeds) keep.push({ x: rd.x, y: rd.y, w: ANIMS[rd.anim].frames[0].w, h: ANIMS[rd.anim].frames[0].h });
      const onWater = (p) => {
        for (let y = p.y - 5; y <= p.y + 4; y++) for (let x = p.x - 4; x <= p.x + 4; x++) if (region[y * W + x] !== R_WATER) return false;
        return !keep.some((b) => p.x + 5 > b.x && p.x - 5 < b.x + b.w && p.y + 6 > b.y && p.y - 6 < b.y + b.h);
      };
      // The stone lantern stands on the border at the bottom right corner, in front of whatever is there.
      const toroBox = { x: toro.x - 1, y: toro.y, w: 15, h: 26 };
      const clearOfStoneLantern = (p) => !(p.x + 5 > toroBox.x && p.x - 5 < toroBox.x + toroBox.w && p.y + 6 > toroBox.y && p.y - 6 < toroBox.y + toroBox.h);
      const sides = [
        {
          name: "right", len: L.boardBottom - L.boardY, lo: 3, hi: 8,
          rest: (s, c) => ({ x: L.boardRight - F + c, y: L.boardY + s }),
          start: (p, d, j) => ({ x: L.boardRight + d, y: p.y + j }), dLo: 4, dHi: 8,
        },
        {
          name: "bottom", len: L.boardRight - L.boardX, lo: 5, hi: 8,
          rest: (s, c) => ({ x: L.boardRight - s, y: L.boardBottom - F + c }),
          start: (p, d, j) => ({ x: p.x + j, y: L.frontBottom + d }), dLo: 5, dHi: H - L.riverY0 - 9,
        },
      ];
      const spots = [];
      for (const side of sides) {
        let s = 7 + r() * 16, prev = null;
        while (s < side.len - 4) {
          let placed = false;
          for (let tries = 0; tries < 24 && !placed; tries++) {
            const inset = Math.round(side.lo + (side.hi - side.lo) * r());
            if (prev !== null && Math.abs(inset - prev) < 2) continue;
            const rest = side.rest(Math.round(s), inset);
            if (!clearOfStoneLantern(rest) || spots.some((q) => Math.hypot(rest.x - q.x, rest.y - q.y) < 11)) continue;
            for (let k = 0; k < 12 && !placed; k++) {
              const d = Math.round(side.dLo + (side.dHi - side.dLo) * Math.pow(r(), 1.2));
              const start = side.start(rest, d, Math.round((r() - 0.5) * 22));
              if (!onWater(start) || spots.some((q) => Math.hypot(start.x - q.sx, start.y - q.sy) < 10)) continue;
              spots.push({ side: side.name, inset, ...rest, sx: start.x, sy: start.y });
              prev = inset;
              placed = true;
            }
          }
          if (!placed) prev = null;
          s += 11 + 34 * Math.pow(r(), 1.7); // mostly close, now and then a long stretch
        }
      }
      for (const q of spots) {
        Object.assign(q, {
          delay: r() * 6, rise: 1.3 + r() * 1.2, wait: 0.4 + r() * 1.3, glide: 2.2 + r() * 1.6, arc: 2 + r() * 4, back: r() * 2.5,
          phase: r() * 6.28, sway: 0.35 + r() * 0.5, swayPh: r() * 6.28,
        });
      }
      festivalCache = { key, spots };
      return spots;
    }

    const festivalEase = (v) => {
      const e = Math.max(0, Math.min(1, v));
      return e * e * (3 - 2 * e);
    };

    /** Where the festival's lanterns are `time` seconds on the scene's clock: [] outside it; `up` is how far out of the water. */
    function festivalFloats(fest, time, reduced) {
      const el = time - fest.start;
      if (el < 0 || el >= FESTIVAL_SECONDS) return [];
      return festivalLayout(fest.seed).map((q, i) => {
        if (reduced) return { festival: true, up: 1, x: q.x, y: q.y, i: 100 + i, fl: q };
        // Going home is the way out played backwards, each lantern on its own clock.
        const u = el <= FESTIVAL_SECONDS / 2 ? el : Math.max(0, FESTIVAL_SECONDS - el - q.back);
        const up = festivalEase((u - q.delay) / q.rise);
        const g = festivalEase((u - q.delay - q.rise - q.wait) / q.glide);
        const x = q.sx + (q.x - q.sx) * g + Math.sin(el * q.sway + q.swayPh) * 1.4 * (1 - g);
        let y = q.sy + (q.y - q.sy) * g - Math.sin(Math.PI * g) * q.arc;
        if (q.side === "bottom") y = Math.max(y, q.y); // the arc never carries it over the kaya
        y += Math.sin(el * (g < 0.5 ? 2.1 : 1.2) * q.sway + q.phase) * 0.9;
        return { festival: true, up, x: Math.round(x), y: Math.round(y), i: 100 + i, fl: q };
      });
    }

    const NIGHT_GLOW_CORE = 6; // px round a light that the night leaves alone altogether: the lantern itself
    /** A soft round glow in the night: all of it spared within the core of (cx, cy), none from `radius` on, eased both ways. Glows add up. */
    const glowStamps = new Map(); // radius -> the glow's falloff, worked out once: (2r + 1) squared, row by row
    function glowStamp(radius) {
      if (glowStamps.has(radius)) return glowStamps.get(radius);
      const side = 2 * radius + 1, stamp = new Float32Array(side * side);
      for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
          const u = Math.min(1, (radius - Math.hypot(x - radius, y - radius)) / (radius - NIGHT_GLOW_CORE));
          if (u > 0) stamp[y * side + x] = u * u * (3 - 2 * u);
        }
      }
      glowStamps.set(radius, stamp);
      return stamp;
    }
    function addNightGlow(cx, cy, radius, strength) {
      cx = Math.round(cx); cy = Math.round(cy);
      const side = 2 * radius + 1, stamp = glowStamp(radius);
      const x0 = Math.max(0, cx - radius), x1 = Math.min(W - 1, cx + radius);
      const y0 = Math.max(0, cy - radius), y1 = Math.min(H - 1, cy + radius);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const g = strength * stamp[(y - cy + radius) * side + (x - cx + radius)];
          if (g <= 0) continue;
          const i = y * W + x;
          nightGlow[i] = 1 - (1 - nightGlow[i]) * (1 - g);
        }
      }
    }

    /**
     * The Lantern Festival's night, laid over the finished frame: a black layer, FESTIVAL_DARKNESS
     * strong at `night` = 1, the same over every colour (no dither: the one place the scene leaves
     * its five colours). nightGlow thins it round the lights; what nightTop marks is not under it.
     */
    function applyNight(night) {
      const dark = FESTIVAL_DARKNESS * night;
      for (let i = 0, k = 0; i < nightGlow.length; i++, k += 4) {
        if (nightTop[i]) continue;
        const keep = 1 - dark * (1 - nightGlow[i]);
        if (keep >= 1) continue;
        rgba[k] *= keep;
        rgba[k + 1] *= keep;
        rgba[k + 2] *= keep;
      }
    }

    /** A festival lantern: rising or sinking it is cut off at its waterline, in a small ring of ripples. */
    function drawFestivalLantern(fl, t) {
      if (fl.up <= 0) return;
      const spr = animFrame("floatLantern", t, fl.fl.phase / 6.28);
      if (fl.up >= 1) {
        drawReflection(fl.x, fl.y + 3, t, 7, false);
        surf.blitCentered(spr, fl.x, fl.y);
        return;
      }
      const waterline = fl.y + 4, rr = 2 + fl.up * 5, cover = 1 - fl.up * 0.7;
      for (let a = 0; a < 6.28; a += 0.3) {
        const x = Math.round(fl.x + Math.cos(a) * rr), y = Math.round(waterline + Math.sin(a) * rr * 0.45);
        if (G.ditherOn(x, y, cover)) waterSet(x, y, C);
      }
      const k = Math.round(spr.h * fl.up);
      if (k > 0) surf.blit({ ...spr, h: k, px: spr.px.slice(0, spr.w * k) }, fl.x - (spr.w >> 1), waterline - k);
    }

    function drawReflection(x, y, t, len, strong) {
      for (let k = 0; k < len; k++) {
        const yy = y + k;
        const wob = Math.round(Math.sin(t * 5 + k * 1.4 + x) * (k > 1 ? 1 : 0));
        const cov = (strong ? 0.95 : 0.8) - k * (0.8 / len);
        if (G.ditherOn(x + wob, yy, cov)) waterSet(x + wob, yy, k < 2 && strong ? C : A);
        if (k < len - 2 && G.ditherOn(x + wob + 1, yy, cov * 0.6)) waterSet(x + wob + 1, yy, A);
        if (k < len - 2 && G.ditherOn(x + wob - 1, yy, cov * 0.6)) waterSet(x + wob - 1, yy, A);
      }
    }

    function fireflyState(ff, t) {
      const x = Math.round(ff.cx + ff.ax * Math.sin(t * ff.fx + ff.p1));
      const y = Math.round(ff.cy + ff.ay * Math.sin(t * ff.fy + ff.p2));
      const u = frac(t / ff.period + ff.phase);
      let frame = -1;
      if (u < 0.3) frame = -1;
      else if (u < 0.55) frame = 0;
      else if (u < 0.62) frame = 1;
      else if (u < 0.8) frame = 2;
      else if (u < 0.88) frame = 1;
      else frame = 3;
      return { x, y, frame };
    }

    // --- board passes ---------------------------------------------------------
    function drawLabels(hover) {
      const f = G.FONT_SMALL;
      for (let i = 0; i < size; i++) {
        if (!(hover && hover.x === i)) {
          const column = columnLabel(i);
          G.drawText(surf, f, column, L.gridX + i * SPACING - (G.textWidth(f, column) >> 1), L.boardY + FRAME - LABEL_GAP - 5, A);
        }
        if (!(hover && hover.y === i)) {
          const row = rowLabel(i);
          G.drawText(surf, f, row, L.kayaX - LABEL_GAP - G.textWidth(f, row), L.gridY + i * SPACING - 2, A);
        }
      }
    }

    function drawHighlightTag(text, cx, cy, pointer) {
      const f = G.FONT_BIG;
      const tw = G.textWidth(f, text);
      const w = tw + 3, h = f.height + 3;
      const x0 = cx - (w >> 1), y0 = cy - (h >> 1);
      surf.rect(x0, y0, w, h, C);
      // round the corners with ink so the tag reads as a paper slip
      surf.set(x0, y0, K); surf.set(x0 + w - 1, y0, K); surf.set(x0, y0 + h - 1, K); surf.set(x0 + w - 1, y0 + h - 1, K);
      G.drawText(surf, f, text, x0 + 2, y0 + 2, K);
      if (pointer === "down") {
        surf.set(cx - 1, y0 + h, C); surf.set(cx, y0 + h, C); surf.set(cx + 1, y0 + h, C);
        surf.set(cx, y0 + h + 1, C);
      } else if (pointer === "right") {
        surf.set(x0 + w, cy - 1, C); surf.set(x0 + w, cy, C); surf.set(x0 + w, cy + 1, C);
        surf.set(x0 + w + 1, cy, C);
      }
    }

    /**
     * Every stone in its own look -- except in a storm (`grey` 0..1), when the
     * rain and dark take the colour out of them all: each player stone fades to
     * the same slate grey, so nobody can tell whose is whose. The server plays on
     * the real colours, so captures and suicide work as ever; the players must
     * remember what they cannot see. Driftwood keeps its own look.
     */
    function drawStones(board, skip, grey) {
      // Shadows first so they never cover a neighbour.
      for (let i = 0; i < board.length; i++) {
        const code = board[i];
        if (!code || skip.has(i)) continue;
        const p = pointToNative(i % size, (i / size) | 0);
        blitShadow(surf, code, "normal", p.x + 1, p.y + 1, grey);
      }
      for (let i = 0; i < board.length; i++) {
        const code = board[i];
        if (!code || skip.has(i)) continue;
        const p = pointToNative(i % size, (i / size) | 0);
        blitPiece(surf, code, "normal", p.x, p.y, grey);
      }
    }

    /**
     * Lily pads (under stones) on empty cells, each showing its owner's split
     * stone (first colour | second colour) -- except while the storm greys the board
     * (`hideOwners`): no owner marks then, so nobody is told whose grey stones are whose.
     */
    function drawLilyPads(overlays, board, busy, hideOwners) {
      for (const o of overlays) {
        if (o.kind !== "lily") continue;
        const i = o.y * size + o.x;
        if (board[i] || busy.has("lily:" + i)) continue;
        const p = pointToNative(o.x, o.y);
        surf.blitCentered(G.SPRITES.lilyBoard, p.x, p.y + 1);
        if (o.owner && !hideOwners) surf.blitCentered(G.splitPreviewSprite(o.owner, "icon"), p.x, p.y + 1);
      }
    }

    /**
     * Seedlings sprout on empty points, drawn by their step (seedStep): a seed,
     * a sprout, a sapling. A mist puffs over the stone it hides: the
     * others see only the cloud (main.js takes the stone out of what it hands
     * over), its owner sees their stone through a thinner one.
     */
    /**
     * Haiku lines still to collect (ideas.md §11.11; main.js and replays hand them
     * over as overlays {kind: "haiku", x, y, until: line, axis: haiku id}): the
     * haiku's kanji carved small into the kaya on its point, the line's number in
     * dots under it. A stone on the point covers it all.
     */
    function drawHaiku(overlays, board) {
      for (const o of overlays) {
        if (o.kind !== "haiku" || board[o.y * size + o.x]) continue;
        const p = pointToNative(o.x, o.y);
        // A patch of bare kaya behind it, so the grid lines don't run through the character.
        for (let dy = -4; dy <= 6; dy++) for (let dx = -4; dx <= 4; dx++) surf.set(p.x + dx, p.y + dy, A);
        surf.blitCentered(G.haikuGlyph(o.axis, 7, K), p.x, p.y);
        const line = Math.max(1, Math.min(3, o.until | 0));
        for (let i = 0; i < line; i++) surf.set(p.x + (i - (line - 1) / 2) * 2, p.y + 5, T);
      }
    }

    function drawSeeds(overlays, board, busy, hideOwners, turnCount, roundLength) {
      for (const o of overlays) {
        if (o.kind !== "seed") continue;
        const i = o.y * size + o.x;
        if (board[i]) continue;
        const p = pointToNative(o.x, o.y);
        surf.blitCentered(SEED_SPRITES[seedStep(o.until, turnCount, roundLength) - 1](), p.x, p.y);
        // The stone it will grow into: the solid one, or the gray/transparent one for a right-click seed.
        const mark = o.owner && !hideOwners && G.stoneSprite(o.axis === "pattern" ? G.patternCode(o.owner) : o.owner, "mini");
        if (mark) blitHaloed(mark, p.x - 7, p.y - 7);
      }
    }
    /** A fog is a cloud over every point it covers; the stones under it are taken out by main.js. */
    function drawFogs(overlays) {
      for (const o of overlays) {
        if (o.kind !== "fog") continue;
        const p = pointToNative(o.x, o.y);
        // A grey wash over the whole square of the board that belongs to this point, then the cloud.
        const half = SPACING >> 1;
        for (let dy = -half; dy < half; dy++) {
          for (let dx = -half; dx < half; dx++) {
            if (inKaya(p.x + dx, p.y + dy) && G.ditherOn(p.x + dx, p.y + dy, 0.4)) surf.set(p.x + dx, p.y + dy, S);
          }
        }
        surf.blitCentered(G.SPRITES.mistPuff, p.x, p.y, { coverage: 0.7 });
      }
    }
    function drawMists(overlays, myColor) {
      for (const o of overlays) {
        if (o.kind !== "mist") continue;
        const p = pointToNative(o.x, o.y);
        surf.blitCentered(G.SPRITES.mistPuff, p.x, p.y, o.owner === myColor ? { coverage: 0.45 } : undefined);
      }
    }

    // --- timers and owner markers ------------------------------------------------
    /** Rounds an effect has left: 3, 2, 1. A 1 means it ends within the next round. */
    function roundsLeft(o, turnCount, roundLength) {
      if (o.until === undefined || turnCount === undefined || !(roundLength > 0)) return 0;
      return Math.max(0, Math.ceil((o.until - turnCount) / roundLength));
    }

    /** A small ink tag on the upper right of a point, showing the rounds left (amber on the last one). */
    function drawTimerTag(cx, cy, rounds) {
      if (rounds <= 0) return;
      const w = G.textWidth(G.FONT_SMALL, String(rounds)) + 2;
      drawTimerBox(cx + 9 - w, cy - 10, rounds);
    }

    /** The timer tag itself, its top-left at (x0, y0): 7 rows of ink, the digits in cream. */
    function drawTimerBox(x0, y0, rounds) {
      const font = G.FONT_SMALL, text = String(rounds), w = G.textWidth(font, text) + 2;
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < w; x++) {
          if ((x === 0 || x === w - 1) && (y === 0 || y === 6)) continue; // round the corners
          surf.set(x0 + x, y0 + y, K);
        }
      }
      G.drawText(surf, font, text, x0 + 1, y0 + 1, rounds === 1 ? A : C);
    }

    /** A sprite ringed in cream, so a black stone under it can't swallow it. */
    function blitHaloed(spr, cx, cy) {
      const x0 = cx - ((spr.w - 1) >> 1), y0 = cy - ((spr.h - 1) >> 1);
      const opaque = (x, y) => x >= 0 && y >= 0 && x < spr.w && y < spr.h && spr.px[y * spr.w + x] !== G.TRANSPARENT;
      for (let y = -1; y <= spr.h; y++) {
        for (let x = -1; x <= spr.w; x++) {
          if (opaque(x, y)) continue;
          let near = false;
          for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) if (opaque(x + dx, y + dy)) { near = true; break; }
          if (near) surf.set(x0 + x, y0 + y, C);
        }
      }
      surf.blit(spr, x0, y0);
    }

    /**
     * Everything timed on the board shows how long it has left, and whatever
     * belongs to a player carries that player's mark (their two stones side by
     * side, on the upper left of the point). Lily pads and wards are owned;
     * driftwood and fires are nobody's. A ward covers a whole group, one
     * overlay per stone, so only its first stone carries the mark and the tag.
     * (The lily pad's mark is the split stone drawn on the pad itself.) While
     * the storm greys the board (`hideOwners`) only the timers are left.
     */
    function drawTimers(overlays, board, busy, turnCount, roundLength, pendingFires, myColor, hideOwners) {
      const wardAnchor = new Map();
      for (const o of overlays) {
        if (o.kind !== "ward") continue;
        const i = o.y * size + o.x;
        if (!board[i] || busy.has("ward:" + i)) continue;
        const first = wardAnchor.get(o.owner);
        if (!first || i < first.y * size + first.x) wardAnchor.set(o.owner, o);
      }
      for (const o of wardAnchor.values()) {
        const p = pointToNative(o.x, o.y);
        if (o.owner && !hideOwners) blitHaloed(G.splitPreviewSprite(o.owner, "mini"), p.x - 7, p.y - 7);
        drawTimerTag(p.x, p.y, roundsLeft(o, turnCount, roundLength));
      }
      const fogs = new Map();
      for (const o of overlays) {
        if (o.kind !== "fog") continue;
        const key = o.owner + ":" + o.until;
        if (!fogs.has(key)) fogs.set(key, []);
        fogs.get(key).push(o);
      }
      for (const cells of fogs.values()) {
        // A fog is a 3x3 square clipped by the board: its tag sits on the point nearest the middle.
        const mx = cells.reduce((a, c) => a + c.x, 0) / cells.length;
        const my = cells.reduce((a, c) => a + c.y, 0) / cells.length;
        const mid = cells.reduce((best, c) => (Math.hypot(c.x - mx, c.y - my) < Math.hypot(best.x - mx, best.y - my) ? c : best));
        const p = pointToNative(mid.x, mid.y);
        drawTimerTag(p.x, p.y, roundsLeft(mid, turnCount, roundLength));
      }
      for (const o of overlays) {
        if (o.kind !== "lily" && o.kind !== "drift" && o.kind !== "fire" && o.kind !== "seed" && o.kind !== "mist") continue;
        const i = o.y * size + o.x;
        if (o.kind === "seed" && board[i]) continue;
        if (o.kind === "mist" && o.owner !== myColor) continue; // the others shouldn't be told whose it is
        if (o.kind === "lily" && (board[i] || busy.has("lily:" + i))) continue;
        if (o.kind === "drift" && (board[i] !== G.DRIFTWOOD || busy.has("drop:" + i) || busy.has("driftAway:" + i))) continue;
        if (o.kind === "fire" && (busy.has("burnAway:" + i) || pendingFires.has(i))) continue;
        const p = pointToNative(o.x, o.y);
        drawTimerTag(p.x, p.y, roundsLeft(o, turnCount, roundLength));
      }
    }

    // --- the boats on the wide river ---------------------------------------------------

    // A little boat drifting up and down the wide river, carrying the round number on a
    // signboard. It is scenery with one job: it moves on its own clock, not the game's, and
    // only the number on its sign follows the play.
    const BOAT_X0 = 34, BOAT_X1 = L.streamX1 - 32; // under the deck and the landing, never into the water right of the channel
    const ROUND_BOAT = { speed: 3.5, dir: 1, phase: 0, waterline: L.riverY0 + 21, bob: 0.9, sign: C, edge: K, text: K };
    // The firefly boat is the same craft going the other way: slower, lower in the water,
    // with a dark sign and the firefly icon, so the two never read as one.
    const FIREBOAT = { speed: 2.2, dir: -1, phase: 0.37, waterline: L.riverY0 + 27, bob: 1.3, sign: C, edge: K, text: K, icon: true };
    function drawBoat(t, label, o) {
      const span = BOAT_X1 - BOAT_X0;
      const u = frac(o.phase + o.dir * ((t * o.speed) / (2 * span)));
      const leg = u < 0.5 ? u * 2 : 2 - u * 2; // there and back
      const cx = Math.round(BOAT_X0 + (0.5 - 0.5 * Math.cos(Math.PI * leg)) * span); // slowing at each turn
      drawBoatAt(cx, o.waterline + Math.round(Math.sin(t * 1.6 + o.phase * 9) * o.bob), t, label, o);
    }

    /** A boat with its waterline at `wl`, its mast at `cx`, `label` on its sign. */
    function drawBoatAt(cx, wl, t, label, o) {
      const hull = G.SPRITES.boatHull;
      const hullTop = wl - hull.h + 1;
      const ripple = Math.floor(t * 2) & 1;
      for (const side of [-1, 1]) {
        waterSet(cx + side * (hull.w >> 1) + side * (1 + ripple), wl, S);
        waterSet(cx + side * ((hull.w >> 1) + 3 - ripple), wl + 1, C);
      }
      surf.blit(hull, cx - (hull.w >> 1), hullTop);

      const icon = o.icon ? G.SPRITES.fireflyIcon : null;
      const iconW = icon ? icon.w + 2 : 0;
      const sw = G.textWidth(G.FONT_BIG, label) + iconW + 4, sh = Math.max(10, icon ? icon.h + 4 : 0);
      const mastTop = hullTop - 4;
      for (let y = mastTop; y < hullTop; y++) surf.set(cx, y, K);
      const sx = cx - (sw >> 1), sy = mastTop - sh;
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const edge = x === 0 || y === 0 || x === sw - 1 || y === sh - 1;
          surf.set(sx + x, sy + y, edge ? o.edge : o.sign);
        }
      }
      if (icon) surf.blit(icon, sx + 2, sy + ((sh - icon.h) >> 1));
      G.drawText(surf, G.FONT_BIG, label, sx + 2 + iconW, sy + ((sh - G.FONT_BIG.height) >> 1), o.text);
    }

    // --- the Night Market ---------------------------------------------------------------
    // Drawn over the water and the props each frame. Two masks, reset per frame: what the market
    // has painted (the water's ripples and shade leave it alone) and what its lights leave alone
    // (the scene's noLight and everything of the market's but the hulls).
    const marketSolid = new Uint8Array(W * H), marketMask = new Uint8Array(W * H);
    const hullFlipped = G.flipX(G.SPRITES.boatHull);

    function mset(x, y, c, litOk) {
      if (x < 0 || y < 0 || x >= W || y >= H) return;
      const i = y * W + x;
      surf.px[i] = c;
      marketSolid[i] = 1;
      if (!litOk) marketMask[i] = 1;
    }
    const mwater = (x, y, c) => { if (isWater(x, y) && !marketSolid[y * W + x]) surf.px[y * W + x] = c; };
    function mblit(spr, x, y, dim, litOk) {
      for (let sy = 0; sy < spr.h; sy++) for (let sx = 0; sx < spr.w; sx++) {
        const v = spr.px[sy * spr.w + sx];
        if (v === G.TRANSPARENT || (dim && !G.ditherOn(x + sx, y + sy, dim))) continue;
        mset(x + sx, y + sy, litOk && v === C ? A : v, litOk);
      }
    }
    /** A plate with a 1 px edge, its corners knocked off. */
    function mplate(x, y, w, h, fill, edge) {
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        if ((xx === 0 || xx === w - 1) && (yy === 0 || yy === h - 1)) continue;
        mset(x + xx, y + yy, xx === 0 || yy === 0 || xx === w - 1 || yy === h - 1 ? edge : fill);
      }
    }
    /** A paper lantern at (x, y): lit, half lit (the paper dithered dark) or out. */
    function mlantern(x, y, level, t, phase) {
      const a = ANIMS.garlandAmber, spr = a.frames[Math.floor(t * a.fps + phase * a.frames.length) % a.frames.length];
      const clear = (sx, sy) => spr.px[sy * spr.w + sx] === G.TRANSPARENT;
      for (let sy = 0; sy < spr.h; sy++) for (let sx = 0; sx < spr.w; sx++) {
        const v = spr.px[sy * spr.w + sx];
        if (v === G.TRANSPARENT) continue;
        const edge = sx === 0 || sy === 0 || sx === spr.w - 1 || sy === spr.h - 1 || clear(sx - 1, sy) || clear(sx + 1, sy) || clear(sx, sy - 1) || clear(sx, sy + 1);
        let c = v;
        if (level === 0) c = edge ? S : K;
        else if (level < 1 && v !== K && !G.ditherOn(x + sx, y + sy, level)) c = K;
        mset(x + sx, y + sy, c);
      }
    }
    const mlight = (x, y, r, s) => surf.ramp(G.LIGHT, x, y, r, s, 1, marketMask);
    function mreflection(x, y, t, len) {
      for (let k = 0; k < len; k++) {
        const yy = y + k, wob = Math.round(Math.sin(t * 5 + k * 1.4 + x) * (k > 1 ? 1 : 0)), cov = 0.8 - k * (0.8 / len);
        if (G.ditherOn(x + wob, yy, cov)) mwater(x + wob, yy, A);
        if (k < len - 2 && G.ditherOn(x + wob + 1, yy, cov * 0.6)) mwater(x + wob + 1, yy, A);
        if (k < len - 2 && G.ditherOn(x + wob - 1, yy, cov * 0.6)) mwater(x + wob - 1, yy, A);
      }
    }
    function mripples(x0, x1, y, t) {
      const ph = Math.floor(t * 2) & 1;
      mwater(x0 - 1 - ph, y, S); mwater(x0 - 3 + ph, y + 1, C);
      mwater(x1 + 1 + ph, y, S); mwater(x1 + 3 - ph, y + 1, C);
    }

    /**
     * Where boat `i` selling `s` is at ambient time `t`: the hull rides the water; the lantern
     * over it replays the hull's bob LANTERN_LAG late, and sways as late while it is lit; the
     * stock's string is one piece with the hull.
     */
    function marketBoat(i, t, s) {
      const m = L.stalls[i], hull = G.SPRITES.boatHull, phase = i * 0.73, level = stallLevel(s);
      const y = m.wl + hullBob(t, phase), late = t - LANTERN_LAG, mastTop = m.wl - hull.h + 1 - MAST;
      const sway = level > 0 ? Math.round(Math.cos(late * MARKET_BOB_W + phase) * 1.4) : 0, lift = hullBob(late, phase);
      const hx0 = m.cx - (hull.w >> 1), dir = m.flip ? -1 : 1, stern = m.flip ? hx0 : hx0 + hull.w - 1;
      const string = [];
      for (let k = 0; k < (s.stock || 0); k++) string.push({ x: stern + dir * (5 + k * 4), y: y - 2 + ((k + i) & 1) });
      return { y, hullTop: y - hull.h + 1, hx0, phase, level, sway, lift, mastTop, dir, lantern: { x: m.cx - 3 + sway, y: mastTop - 9 + lift }, string };
    }

    function drawStall(s, i, t) {
      const m = L.stalls[i], hull = m.flip ? hullFlipped : G.SPRITES.boatHull;
      const { y, hullTop, hx0, phase, level, sway, lift, mastTop, dir, lantern, string } = marketBoat(i, t, s);
      const empty = s.state === "sold", side = marketSide(L, m);
      // The pole, fixed in the riverbed, and its short rope to the bow.
      for (let yy = m.wl - 5; yy <= m.wl; yy++) { mset(m.poleX - 1, yy, K); mset(m.poleX, yy, S); mset(m.poleX + 1, yy, K); }
      mset(m.poleX, m.wl - 6, C);
      const from = m.flip ? m.cx + 8 : m.cx - 8, to = m.flip ? m.poleX - 2 : m.poleX + 2;
      for (let x = Math.min(from, to); x <= Math.max(from, to); x++) mset(x, m.wl - 1 + ((x + from) & 1 ? 0 : 1), S);
      mripples(hx0 + 1, hx0 + hull.w - 2, y + 1, t + phase);
      // The goods standing in the boat, the turn marker on the side away from the tag, the hull in front.
      if (!empty) mblit(G.powerupIcon(s.id) || G.SPRITES.fireflyIcon, m.cx - 7, hullTop - 14, level === 0 ? 0.45 : 0);
      if (s.turn && !empty) mblit(G.SPRITES.turnIcon, side < 0 ? m.cx + 4 : m.cx - 12, hullTop - 17);
      mblit(hull, hx0, hullTop, 0, true);
      // The stock: a small lantern a copy on a string behind the stern, lit while it's for sale.
      string.forEach((b, k) => {
        const on = k < s.left && s.state !== "closed";
        for (let x = b.x - dir * 3; x !== b.x - dir; x += dir) mset(x, y - 1, S);
        mset(b.x, b.y - 1, on ? C : S); mset(b.x - 1, b.y, K); mset(b.x + 1, b.y, K); mset(b.x, b.y, on ? A : K);
        mset(b.x - 1, b.y + 1, K); mset(b.x + 1, b.y + 1, K); mset(b.x, b.y + 1, on ? A : K); mset(b.x, b.y + 2, K);
        if (on) mlight(b.x, b.y + 1, 4, 0.5);
      });
      // The hovering lantern, and the tag hanging from it.
      mlantern(lantern.x, lantern.y, level, t, phase);
      if (level > 0) mlight(m.cx + sway, mastTop - 5 + lift, 9, 0.55);
      const tag = marketTag(s);
      if (tag) {
        const tx0 = m.cx + sway + (side < 0 ? -4 - tag.w : 5), ty0 = mastTop + 1 + lift;
        mplate(tx0, ty0, tag.w, tag.h, C, K);
        mset(m.cx + sway + side * 3, ty0 - 1, S); mset(m.cx + sway + side * 2, ty0 - 2, S);
        const faded = s.state === "poor";
        if (tag.digits) {
          for (const [dx, dy] of [[0, -1], [-1, 0], [0, 0], [1, 0], [0, 1]]) mset(tx0 + 3 + dx, ty0 + 3 + dy, faded ? S : A);
          G.drawText(surf, tag.font, tag.text, tx0 + 7, ty0 + 2, faded ? S : K);
        } else G.drawText(surf, tag.font, tag.text, tx0 + 2, ty0 + 2, K);
      }
      if (level > 0) mreflection(m.cx, y + 2, t, 4);
    }

    /** A light shade on the water right beside a hull: a quarter dither, nothing round anything else. */
    function shadeBeside(i, t, s) {
      const { y, hullTop, hx0 } = marketBoat(i, t, s), hull = G.SPRITES.boatHull;
      for (let yy = hullTop - 1; yy <= y + 1; yy++) for (let x = hx0 - 1; x <= hx0 + hull.w; x++) {
        if (!isWater(x, yy) || marketSolid[yy * W + x] || !G.ditherOn(x, yy, 0.25)) continue;
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
          const c = (yy + dy) * W + x + dx;
          if (marketSolid[c] && !marketMask[c]) { near = true; break; }
        }
        if (near) surf.px[yy * W + x] = K;
      }
    }

    /** market = {sign: {text, lit}, stalls: [{id, state, price, stock, left, turn}]}, one boat a stall in mooring order. */
    function drawMarket(market, t) {
      marketSolid.fill(0);
      marketMask.set(noLight);
      // The sign, hanging from the garland's rope over the strip.
      const cx = L.marketX0 + (MARKET_W >> 1), { text, lit } = market.sign;
      const w = G.textWidth(G.FONT_BIG, text) + 7, x0 = cx - (w >> 1), y0 = L.topBank + 2;
      for (let y = 3; y < y0; y++) { mset(x0 + 3, y, S); mset(x0 + w - 4, y, S); }
      mplate(x0, y0, w, 10, K, lit ? A : S);
      G.drawText(surf, G.FONT_BIG, text, x0 + 4, y0 + 2, lit ? C : S);
      const stalls = market.stalls.slice(0, L.stalls.length);
      stalls.forEach((s, i) => drawStall(s, i, t));
      stalls.forEach((s, i) => shadeBeside(i, t, s));
    }

    /** "PASS" at triple size on an ink plate in the middle of the board; holds, then dithers away. */
    function drawPassSign(age) {
      if (age < 0 || age > PASS_HOLD + PASS_FADE) return;
      const fade = age > PASS_HOLD ? (age - PASS_HOLD) / PASS_FADE : 0;
      const label = "PASS", scale = 3, font = G.FONT_BIG;
      const tw = G.textWidth(font, label) * scale, th = font.height * scale;
      const pw = tw + 10, ph = th + 6;
      const px0 = L.boardX + ((L.boardW - pw) >> 1), py0 = L.boardY + ((L.boardH - ph) >> 1);
      const on = (x, y) => fade === 0 || G.ditherOn(x, y, 1 - fade);
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          const edge = x === 0 || y === 0 || x === pw - 1 || y === ph - 1;
          if (on(px0 + x, py0 + y)) surf.set(px0 + x, py0 + y, edge ? A : K);
        }
      }
      let cx = px0 + 5;
      for (const ch of label) {
        const g = font.glyphs[ch];
        for (let y = 0; y < g.h * scale; y++) {
          for (let x = 0; x < g.w * scale; x++) {
            if (g.bits[((y / scale) | 0) * g.w + ((x / scale) | 0)] && on(cx + x, py0 + 3 + y)) surf.set(cx + x, py0 + 3 + y, C);
          }
        }
        cx += (g.w + font.spacing) * scale;
      }
    }

    /**
     * Lightning fires: a flame on every burning point (guttering down to
     * embers in its last round), drawn over whatever stands there. A fire
     * whose bolt hasn't landed yet in the storm animation is held back, so
     * the flame never beats the lightning to the board.
     */
    function drawFires(overlays, busy, time, reduced, turnCount, roundLength, pending) {
      for (const o of overlays) {
        if (o.kind !== "fire") continue;
        const i = o.y * size + o.x;
        if (busy.has("burnAway:" + i) || pending.has(i)) continue;
        const p = pointToNative(o.x, o.y);
        // One round left: the fire has eaten what it can and is dying down.
        const lastRound =
          o.until !== undefined && turnCount !== undefined && roundLength > 0 && o.until - turnCount <= roundLength;
        const phase = (o.x * 7 + o.y * 3) / 16;
        const t = reduced ? 0 : time;
        // A bed of embers first: it is what marks the point as unplayable,
        // and it reads on the bare amber board as well as in the dark.
        drawEmberBed(p.x, p.y, t + phase, lastRound);
        surf.blitCentered(animFrame(lastRound ? "flameLow" : "flame", t, phase), p.x, p.y - (lastRound ? 1 : 3));
        if (!lastRound) {
          // A second, smaller tongue, out of step with the first.
          surf.blitCentered(animFrame("flameLow", t, phase + 0.5), p.x + 4, p.y + 1);
        }
      }
    }

    /** Scorched ground with embers glowing through it, under a fire. */
    function drawEmberBed(cx, cy, t, low) {
      const rx = low ? 5 : 7, ry = low ? 3 : 4;
      for (let dy = -ry; dy <= ry; dy++) {
        for (let dx = -rx; dx <= rx; dx++) {
          const d = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
          if (d > 1) continue;
          const x = cx + dx, y = cy + dy;
          if (G.ditherOn(x, y, 0.75 - d * 0.35)) surf.set(x, y, K);
        }
      }
      // Embers breathing in the ash.
      for (let k = 0; k < 5; k++) {
        const a = k * 1.3 + t * 1.6;
        const x = cx + Math.round(Math.cos(a) * (rx - 2));
        const y = cy + 1 + Math.round(Math.sin(a * 1.7) * (ry - 2));
        const hot = Math.sin(t * 3 + k * 2) > 0.2;
        surf.set(x, y, hot ? A : K);
        if (hot && k === 0) surf.set(x, y - 1, C);
      }
    }

    /** Lantern Ward: a turning ring of light and a hanging lantern on each warded stone. */
    function drawWards(overlays, board, busy, time, reduced) {
      const ring = animFrame("wardRing", reduced ? 0 : time);
      const lantern = animFrame("wardLantern", reduced ? 0 : time);
      const bob = reduced ? 0 : Math.round(Math.sin(time * 2.4) * 0.8);
      for (const o of overlays) {
        if (o.kind !== "ward") continue;
        const i = o.y * size + o.x;
        if (!board[i] || busy.has("ward:" + i)) continue;
        const p = pointToNative(o.x, o.y);
        surf.blitCentered(ring, p.x, p.y);
        surf.blitCentered(lantern, p.x + WARD_LANTERN_DX, p.y + WARD_LANTERN_DY + bob);
      }
    }

    // --- the river crab and the river spirit -------------------------------------------
    /**
     * Where a creature stands on the pier, in front of edge point (x, y) on
     * `side`: the point under its feet, on the board's wooden frame (between
     * the board's edge and the kaya), so it covers no point of the grid. Its
     * body rises from there. Null for a side it can't be on.
     */
    function creatureAnchor(side, x, y) {
      const p = pointToNative(x, y);
      if (side === "top") return { x: p.x, y: L.kayaY - 1 };
      if (side === "bottom") return { x: p.x, y: L.boardBottom - 1 };
      if (side === "left") return { x: L.boardX + (FRAME >> 1) - 1, y: p.y + 5 };
      if (side === "right") return { x: L.boardRight - (FRAME >> 1), y: p.y + 5 };
      return null;
    }

    /**
     * Where it comes out of the river and goes back in, in front of the same
     * point: its waterline. The top channel, the side streams and the wide
     * river below all have room for it.
     */
    function waterAnchor(side, x, y) {
      const p = pointToNative(x, y);
      if (side === "top") return { x: p.x, y: L.boardY - 3 };
      if (side === "bottom") return { x: p.x, y: L.riverY0 + 12 };
      if (side === "left") return { x: L.boardX - (LEFT >> 1), y: p.y + 5 }; // the channel, past the islands
      if (side === "right") return { x: L.streamX0 + (STREAM >> 1), y: p.y + 5 };
      return null;
    }

    /** The middle of its timer tag: on the water beside it, where the board leaves room. */
    function timerAnchor(side, x, y) {
      const a = creatureAnchor(side, x, y);
      if (!a) return null;
      if (side === "top") return { x: a.x, y: L.boardY - 6 };
      if (side === "bottom") return { x: a.x, y: L.frontBottom + 5 };
      if (side === "left") return { x: L.boardX - (LEFT >> 1), y: a.y - 4 };
      return { x: L.boardRight + (STREAM >> 1), y: a.y - 4 };
    }

    /** Rings opening (or closing) on the water around a waterline: a flat ellipse of radius r. */
    function riverRipple(w, r, coverage) {
      if (r <= 0 || coverage <= 0) return;
      const steps = Math.max(8, Math.round(r * 5));
      for (let k = 0; k < steps; k++) {
        const ang = (k / steps) * Math.PI * 2;
        const x = Math.round(w.x + Math.cos(ang) * r);
        const y = Math.round(w.y + 1 + Math.sin(ang) * r * 0.4);
        if (G.ditherOn(x, y, coverage)) waterSet(x, y, C);
      }
    }

    /** The creature's frame for a pose: "idle", "walk" (the crab scuttling) or "reach" (claws wide, arms up). */
    function creatureSprite(kind, pose, time, reduced) {
      const t = reduced ? 0 : time;
      if (kind === "crab") return animFrame(pose === "reach" ? "crabPinch" : pose === "walk" ? "crabWalk" : "crabIdle", t);
      return animFrame(pose === "reach" ? "spiritReach" : "spiritIdle", t);
    }

    /**
     * Its body standing on (f.x, f.y), `rows` of it showing above a waterline
     * (all of it on the pier), with the spirit's glow.
     */
    function creatureBody(kind, spr, f, rows, coverage, glow) {
      const shown = Math.round(rows);
      if (shown <= 0 || coverage <= 0) return;
      if (kind === "spirit" && glow > 0) surf.ramp(G.LIGHT, f.x, f.y - 6, 9, glow, 1, noLight);
      const part = shown >= spr.h ? spr : topRows(spr, shown);
      // Above a waterline the rows below it are under water: the shown rows end at f.y.
      surf.blit(part, f.x - ((spr.w - 1) >> 1), f.y - (shown >= spr.h ? spr.h : shown) + 1, coverage < 1 ? { coverage } : undefined);
    }

    /** Where it is on its way between the water and the frame, `s` 0 (water) .. 1 (frame), with a little hop. */
    function onTheWay(w, a, s) {
      const e = s * s * (3 - 2 * s);
      return { x: Math.round(w.x + (a.x - w.x) * e), y: Math.round(w.y + (a.y - w.y) * e - Math.sin(s * Math.PI) * 3) };
    }

    /**
     * A river creature on the pier, in whichever of its moments it is
     * (creaturePhase): climbing out of the river through opening rings and onto
     * the frame; idling there (the crab snapping its claws and shuffling, the
     * spirit bobbing with its wisps swaying) with its timer over its head;
     * reaching while the stones it takes come to it; catching a Bait; going
     * back over the edge and under the water as the rings close. With reduced
     * motion it simply stands on the frame while it is up, and is gone the
     * moment it leaves.
     */
    function drawCreature(c, time, reduced, turnCount, roundLength) {
      const { phase, u } = creaturePhase(c, time);
      if (phase === "gone" || (reduced && phase === "leave")) return;
      const a = creatureAnchor(c.side, c.x, c.y);
      const w = waterAnchor(c.side, c.x, c.y);
      if (!a || !w) return;
      const kind = c.kind === "crab" ? "crab" : "spirit";
      const idle = creatureSprite(kind, "idle", time, reduced);
      const full = idle.h;

      if (phase === "walk" && !reduced) {
        // Along the frame from spot to spot, round the corners, with a little hop to each step.
        const path = c.path;
        const along = u * (path.length - 1);
        const k = Math.min(path.length - 2, Math.floor(along));
        const p0 = creatureAnchor(path[k].side, path[k].x, path[k].y);
        const p1 = creatureAnchor(path[k + 1].side, path[k + 1].x, path[k + 1].y);
        const s = along - k;
        const at = { x: Math.round(p0.x + (p1.x - p0.x) * s), y: Math.round(p0.y + (p1.y - p0.y) * s - Math.sin(s * Math.PI) * 2) };
        const spr = creatureSprite(kind, kind === "crab" ? "walk" : "idle", time, reduced);
        creatureBody(kind, spr, at, spr.h, 1, 0.45);
        return;
      }
      const SURFACE = 0.4; // the part of the climb (and, backwards, of the leaving) spent in the water

      if (phase === "climb" && !reduced) {
        if (u < SURFACE) {
          const s = u / SURFACE;
          riverRipple(w, 2 + s * 6, 1 - s * 0.5);
          if (s < 0.6) {
            // Spray (the spirit) or bubbles (the crab) as it breaks the surface.
            for (let k = 0; k < 5; k++) {
              const sx = w.x + Math.round((k - 2) * (2 + s * 5));
              const sy = w.y - Math.round(Math.sin((s / 0.6) * Math.PI) * (3 + (k & 1) * 2));
              surf.set(sx, sy, kind === "crab" ? ((k & 1) ? C : S) : (k & 1) ? C : S);
            }
          }
          creatureBody(kind, idle, w, full * easeOut(s), Math.min(1, 0.3 + s), 0.45 * s);
          return;
        }
        const s = (u - SURFACE) / (1 - SURFACE);
        riverRipple(w, 8, 0.5 * (1 - s));
        const spr = creatureSprite(kind, kind === "crab" ? "walk" : "idle", time, reduced);
        creatureBody(kind, spr, onTheWay(w, a, s), spr.h, 1, 0.45);
        return;
      }
      if (phase === "leave") {
        if (u < 1 - SURFACE) {
          const s = u / (1 - SURFACE);
          const spr = creatureSprite(kind, kind === "crab" ? "walk" : "idle", time, reduced);
          creatureBody(kind, spr, onTheWay(w, a, 1 - s), spr.h, 1, 0.45);
          return;
        }
        const s = (u - (1 - SURFACE)) / SURFACE;
        riverRipple(w, 8 - s * 6, 0.4 + s * 0.5);
        creatureBody(kind, idle, w, full * (1 - easeOut(s)), 1 - s * 0.6, 0.45 * (1 - s));
        // Bubbles left where it went down.
        for (let k = 0; k < 3; k++) if (G.ditherOn(k, Math.floor(time * 8), 0.5)) waterSet(w.x - 3 + k * 3, w.y - 1 - ((k + Math.floor(s * 6)) % 3), C);
        return;
      }

      // On the frame: idling, reaching for its stones, or catching a Bait.
      const catching = phase === "feed" || phase === "catch";
      const reaching = phase === "take" || (catching && u >= 0.45);
      const bob = reduced || kind === "crab" ? 0 : Math.round(Math.sin(time * 2.2));
      const spr = reaching ? creatureSprite(kind, "reach", time, reduced) : idle;
      creatureBody(kind, spr, { x: a.x, y: a.y + bob }, spr.h, 1, reaching ? 0.7 : 0.45);
      if (catching) {
        // The Bait drops into its hold and is gone, with a little flash of thanks.
        if (u < 0.5) {
          const s = u / 0.5;
          const fish = G.SPRITES.baitFish;
          surf.blit(fish, a.x - (fish.w >> 1), Math.round(a.y - 24 + s * 14), undefined);
        } else if (u < 0.8) {
          for (const [dx, dy] of [[-4, -13], [4, -13], [0, -16], [-6, -9], [6, -9]]) surf.set(a.x + dx, a.y + dy, (Math.floor(u * 20) & 1) ? C : A);
        }
        return;
      }
      if (phase === "idle") {
        const rounds = riverRoundsLeft(c.by, turnCount, roundLength);
        const t = timerAnchor(c.side, c.x, c.y);
        // On the last round the tag blinks: it is about to act.
        if (rounds > 0 && t && (rounds > 1 || reduced || Math.floor(time * 3) % 3 !== 0)) {
          const tw = G.textWidth(G.FONT_SMALL, String(rounds)) + 2;
          drawTimerBox(t.x - (tw >> 1), t.y - 3, rounds);
        }
      }
    }

    /**
     * While a creature waits, the three points it can take a stone from are
     * ringed with turning dots: whatever stands there is in danger.
     */
    function drawCreatureReach(c, time, reduced) {
      const { phase, u } = creaturePhase(c, time);
      if (phase !== "idle" && phase !== "climb" && phase !== "walk" && phase !== "catch") return;
      const turn = reduced ? 0 : Math.floor(time * 6);
      let reach = c.reach || [];
      if (phase === "walk" && !reduced) {
        // The rings move along with it: around the edge point it is passing.
        const p = c.path[Math.round(u * (c.path.length - 1))];
        const ring = outerRing(size);
        const at = ring.indexOf(p.y * size + p.x);
        reach = [-1, 0, 1].map((d) => ring[(at + d + ring.length) % ring.length]);
      }
      for (const i of reach) {
        const p = pointToNative(i % size, (i / size) | 0);
        // Cream dots with an ink rim outside them, so they read on the kaya and
        // against a neighbour's stone, black or cream.
        for (let k = 0; k < 20; k++) {
          if ((k + turn) % 4 >= 2) continue;
          const ang = (k / 20) * Math.PI * 2;
          const cx = Math.cos(ang), cy = Math.sin(ang);
          surf.set(Math.round(p.x + cx * 10), Math.round(p.y + cy * 10), K);
          surf.set(Math.round(p.x + cx * 9), Math.round(p.y + cy * 9), C);
          surf.set(Math.round(p.x + cx * 8.5), Math.round(p.y + cy * 8.5), C);
        }
      }
    }

    /**
     * A stone a creature takes (effect "riverTake", drawn instead of the
     * board's piece, which is already gone): the spirit's tendril of mist, or
     * the crab's amber claw, runs out from it to the stone; the stone shivers
     * loose and is drawn back along it, shrinking as it goes, and vanishes into
     * the creature's hold with a glint.
     */
    function drawRiverTake(e, f, p, grey) {
      if (f.fade !== undefined) {
        blitPiece(surf, e.code, "normal", p.x, p.y, grey, { coverage: f.fade });
        return;
      }
      const u = f.u;
      const a = creatureAnchor(e.side, e.sx, e.sy);
      if (!a) {
        blitPiece(surf, e.code, "normal", p.x, p.y, grey, { coverage: 1 - u });
        return;
      }
      const crab = e.creature === "crab";
      const hold = { x: a.x, y: a.y - (crab ? 7 : 9) };
      const GROW = 0.3, PULL = 0.85;
      // Where the stone is now: at its point, then pulled along to the hold.
      const pull = u < GROW ? 0 : Math.min(1, (u - GROW) / (PULL - GROW));
      const ease = pull * pull * (3 - 2 * pull);
      const sx = Math.round(p.x + (hold.x - p.x) * ease), sy = Math.round(p.y + (hold.y - p.y) * ease);
      // The tendril or the claw, from the hold to the stone (growing out to it first).
      const reach = u < GROW ? u / GROW : 1;
      if (u < PULL) {
        const tx = hold.x + (sx - hold.x) * reach, ty = hold.y + (sy - hold.y) * reach;
        const len = Math.hypot(tx - hold.x, ty - hold.y);
        for (let d = 0; d <= len; d += 1) {
          const k = len === 0 ? 0 : d / len;
          const wave = crab ? 0 : Math.sin(d * 0.5 - u * 20) * 1.5;
          const nx = len === 0 ? 0 : -(ty - hold.y) / len, ny = len === 0 ? 0 : (tx - hold.x) / len;
          const x = Math.round(hold.x + (tx - hold.x) * k + nx * wave), y = Math.round(hold.y + (ty - hold.y) * k + ny * wave);
          if (crab) surf.set(x, y, (Math.floor(d) % 5) === 4 ? K : A);
          else if (G.ditherOn(x, y, 0.85)) surf.set(x, y, (Math.floor(d) & 3) === 0 ? S : C);
        }
        if (crab) {
          // The pincer, open on the way out and shut on the stone.
          const tip = { x: Math.round(tx), y: Math.round(ty) };
          const open = u < GROW ? 2 : 1;
          surf.set(tip.x - open, tip.y - 1, A); surf.set(tip.x + open, tip.y - 1, A);
          surf.set(tip.x - open, tip.y + 1, K); surf.set(tip.x + open, tip.y + 1, K);
        }
      }
      if (u < PULL) {
        const shiver = u < GROW ? (Math.floor(u * 40) & 1 ? 1 : -1) : 0;
        const shape = pull < 0.45 ? "normal" : pull < 0.8 ? "small" : "icon";
        if (!crab) surf.ramp(G.LIGHT, sx, sy, 8, 0.5, 1, noLight);
        blitPiece(surf, e.code, shape, sx + shiver, sy, grey, { coverage: pull > 0.85 ? 1 - (pull - 0.85) / 0.15 * 0.7 : 1 });
      } else {
        // The glint as the stone vanishes into its hold.
        const s = (u - PULL) / (1 - PULL);
        const r = Math.round(1 + s * 3);
        for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r]]) surf.set(hold.x + dx, hold.y + dy, s < 0.5 ? C : A);
      }
    }

    // --- main render ------------------------------------------------------------
    /**
     * state = {
     *   time:          seconds (drives effects and the hover bob),
     *   ambientTime:   seconds for ambient loops (defaults to time; freeze it for reduced motion),
     *   board:         flat array of codes, length size*size (row-major, y * size + x),
     *   hover:         {x, y} | null,
     *   hoverKind:     "stone" (split preview) | "target" (powerup reticle) | "card" (the Stone Card's
 *                  stones, see-through, around the hovered point) | "none" (labels only),
 *   cardGhost:     [{dx, dy, code}] -- the Stone Card's stones, relative to its centre (hoverKind "card"),
     *   myColor:       1..4, the viewing player (for the split preview),
     *   lastMove:      {x, y} | null,
     *   effects:       [placeEffect(...) | captureEffect(...) | makeEffect(kind, ...)],
     *   overlays:      [{kind: "lily" | "ward" | "drift" | "fire" | "seed" | "mist" | "fog", x, y, owner, until}] -- timed board
     *                  pieces; each shows its rounds left, and owned ones carry their owner's mark,
     *   market:        {sign: {text, lit}, stalls: [{id, state, price, stock, left, turn}]}: the Night Market's
     *                  boats (state: open | poor | bought | sold | closed); omit for none,
     *   round:         the number on the boat's signboard: the round being played (scenery: it drifts on its own clock),
     *   passFlash:     time (seconds) a pass happened, to show the PASS sign (omit for none),
     *   fireflies:     the viewing player's firefly count, on a second boat (omit for none),
     *   turnCount:     the room's turn counter (lets a fire show its last round, and every timer its rounds),
     *   roundLength:   players in the room (how many turns make one round),
     *   storm:         {start: seconds, seq, strikes: [{x, y}, ...]} while a storm plays,
     *   stormUntil:    turnCount when the storm's fires go out; while turnCount is below
     *                  this, a weak copy of the storm's weather lingers over the scene (see
     *                  stormLinger) -- for the full 3 rounds, not just the ~10s cloudburst,
     *   stormTurnCount: the turn counter the storm is judged by (defaults to turnCount); the live
     *                  one while an older board is recalled, so a storm on now greys the old boards too,
     *   outLanterns:   indices of the floating lanterns this player has turned off (floatersAt),
     *   stoneLanternOut: this player has turned the stone lantern off too,
     *   festival:      {seed, start: seconds} while the Lantern Festival plays,
     *   reducedMotion: boolean,
     * }
     * Returns the RGBA buffer (Uint8ClampedArray, width*height*4).
     */
    function render(state) {
      const st = state || {};
      const time = st.time || 0;
      const reduced = !!st.reducedMotion;
      const ambientRaw = st.ambientTime === undefined ? (reduced ? 0 : time) : st.ambientTime;
      const t = Math.floor(ambientRaw * AMBIENT_FPS) / AMBIENT_FPS;
      const board = st.board || [];
      const effects = st.effects || [];

      // The storm's weights, worked out first: the weather decides which lights
      // shine (fireflies sit it out) and the grey what the stones show.
      // Two layers of weather (see the Thunderstorm notes above): the ~10 s
      // cloudburst (`storm`, introW) over the whole scene, playing surface
      // included, and behind it a weak copy for the storm's full three rounds
      // (lingerW, from GoState.storm.until) that leaves the playing surface alone.
      const storm = st.storm
        ? stormPhase(time - st.storm.start, (st.storm.strikes || []).length, reduced)
        : null;
      const linger = stormLinger(
        st.stormTurnCount === undefined ? st.turnCount : st.stormTurnCount, st.stormUntil, st.roundLength || 0
      );
      const introW = storm ? storm.weight : 0;
      const lingerW = linger * STORM_LINGER;
      const outsideW = Math.max(introW, lingerW); // over water, banks and the frame
      const boardW = Math.max(introW, lingerW * STORM_BOARD_SHARE); // over the playing surface
      const weather = outsideW > 0;
      // The storm greys every stone for its full three rounds: it comes in with
      // the cloudburst and eases out through the last round (stormLinger).
      const stormElapsed = st.storm ? time - st.storm.start : STORM_DARK_IN;
      const greyW = Math.min(1, linger, stormElapsed / STORM_DARK_IN);
      const hideOwners = greyW > 0;

      surf.copyFrom(base.surface);

      // 1. water life
      drawWater(t);
      for (const p of pads) surf.blit(p.spr, p.x, p.y);
      surf.blit(G.SPRITES.lotus, lotus.x, lotus.y);
      drawFoam(t);

      // 2. light sources (applied before the sprites that emit them)
      const out = st.outLanterns || [];
      const floats = floaterPositions(t).concat(landingFloaters(t));
      for (const fl of floats) fl.out = out.includes(fl.i);
      // The festival's lanterns are drawn after the dark has fallen, so they alone stay bright (8c).
      const festivalLanterns = st.festival ? festivalFloats(st.festival, time, reduced) : [];
      floats.sort((a, b) => a.y - b.y);
      const lights = [];
      const toroFrame = Math.floor(t * ANIMS.toro.fps) % ANIMS.toro.frames.length;
      for (const fl of floats) if (!fl.out) lights.push({ x: fl.x, y: fl.y - 2, r: 9, s: 0.55 });
      const lanterns = garlandAt(st.garland && st.garland.every);
      const lanternOut = garlandOut(st.garland, lanterns.length, t, reduced);
      lanterns.forEach((g, i) => { if (!lanternOut(i)) lights.push({ x: g.x, y: 5, r: 7, s: 0.45 }); });
      const flies = fireflies.map((ff) => fireflyState(ff, t));
      if (!weather) for (const ff of flies) if (ff.frame === 2) lights.push({ x: ff.x, y: ff.y, r: 3.5, s: 0.7 });
      for (const lt of lights) surf.ramp(G.LIGHT, lt.x, lt.y, lt.r, lt.s, 1, noLight);

      // 3. floating lanterns + reflections
      for (const fl of floats) {
        const lantern = animFrame("floatLantern", t, fl.fl.phase / 6.28);
        if (!fl.out) drawReflection(fl.x, fl.y + 3, t, 7, false);
        surf.blitCentered(fl.out ? ANIMS.floatLantern.frames[0] : lantern, fl.x, fl.y); // out: the same lantern, still, its light and reflection gone
      }

      // 3b. the boats on the wide river
      drawBoat(t, "R" + (st.round === undefined ? 1 : st.round), ROUND_BOAT);
      if (st.fireflies !== undefined) drawBoat(t, String(st.fireflies), FIREBOAT);

      // 4. props: reeds, garland
      for (const rd of reeds) surf.blit(animFrame(rd.anim, t, rd.phase / 3), rd.x, rd.y);
      drawGarland(t, lanterns, lanternOut);

      // 4b. the Night Market, in its water right of the channel
      if (st.market) drawMarket(st.market, t);

      // 5. board labels (the hovered row/column label is drawn later as a tag)
      const hover = st.hover && st.hover.x >= 0 && st.hover.y >= 0 && st.hover.x < size && st.hover.y < size ? st.hover : null;
      drawLabels(hover);

      // 5b. the river crab and the river spirit, on the frame over the labels or on
      // their way in and out of the water (on the scene's own clock, like the
      // effects: their moments are timed by main.js)
      const river = st.river || [];
      for (const c of river) drawCreature(c, time, reduced, st.turnCount, st.roundLength || 0);

      // 6. lily pads, stones and wards (effects in flight draw their own piece/marker)
      const skip = new Set();
      const busy = new Set();
      const active = [];
      for (const e of effects) {
        const el = time - e.start;
        if (!frameAt(timelineFor(e.kind, reduced), el)) continue;
        active.push(e);
        if (OWNS_CELL.has(e.kind)) skip.add(e.y * size + e.x);
        busy.add(e.kind + ":" + (e.y * size + e.x));
      }
      const overlays = st.overlays || [];
      // A storm in flight: its bolts haven't all landed, so hold back the
      // fires that belong to bolts still on their way.
      const pendingFires = new Set();
      if (storm) {
        (st.storm.strikes || []).forEach((s, i) => {
          if (!storm.landed[i]) pendingFires.add(s.y * size + s.x);
        });
      }
      drawLilyPads(overlays, board, busy, hideOwners);
      drawHaiku(overlays, board);
      drawSeeds(overlays, board, busy, hideOwners, st.turnCount || 0, st.roundLength || 0);
      const dead = st.deadStones || [];
      drawStones(board, dead.length ? new Set([...skip, ...dead]) : skip, greyW);
      for (const at of dead) {
        if (skip.has(at) || !board[at]) continue;
        const p = pointToNative(at % size, (at / size) | 0);
        surf.blitCentered(G.stoneSprite(board[at]), p.x, p.y, { coverage: 0.5 }); // judged dead: see-through on the final board
      }
      drawWards(overlays, board, busy, time, reduced);
      drawMists(overlays, st.myColor);
      drawFogs(overlays);
      for (const c of river) drawCreatureReach(c, time, reduced);

      // 7. last-move ember
      if (st.lastMove && !skip.has(st.lastMove.y * size + st.lastMove.x) && board[st.lastMove.y * size + st.lastMove.x]) {
        const p = pointToNative(st.lastMove.x, st.lastMove.y);
        surf.blitCentered(animFrame("ember", reduced ? 0 : time), p.x, p.y);
      }

      // 8. effects in flight
      for (const e of active) {
        const p = pointToNative(e.x, e.y);
        if (e.kind === "riverTake") {
          drawRiverTake(e, frameAt(timelineFor(e.kind, reduced), time - e.start).frame, p, greyW);
          continue;
        }
        const glow = drawEffect(surf, e, time - e.start, p.x, p.y, reduced, greyW);
        if (glow) surf.ramp(G.LIGHT, glow.x, glow.y, glow.r, 0.6, 1, noLight);
      }

      // 8b. weather: dusk, cloud cover and rain (both layers, weighed at the
      // top), then the bolts themselves. Both sit under the hover UI, so you
      // can still see where you are about to play.
      const overRows = weather || !!storm;
      if (overRows) {
        for (const b of islandTops) {
          for (let y = b.y0; y < b.y1; y++) beforeWeather.set(surf.px.subarray(y * W + b.x0, y * W + b.x1), y * W + b.x0);
        }
      }
      if (weather) {
        const darkOut = STORM_DARKNESS * outsideW;
        const darkIn = STORM_DARKNESS * boardW;
        for (let i = 0; i < surf.px.length; i++) {
          // The playing surface and the islands' tops (noLight): the players' rows stay readable.
          const d = noLight[i] ? darkIn : darkOut;
          if (d > 0 && bayer[i] < d) surf.px[i] = G.SHADE[surf.px[i]];
        }
        if (!reduced) {
          const offBoard = (x, y) => !inKaya(x, y);
          drawClouds(surf, W, H, ambientRaw, outsideW, offBoard);
          drawRain(surf, W, H, time, outsideW, offBoard);
          if (boardW > 0) {
            drawClouds(surf, W, H, ambientRaw, boardW, inKaya);
            drawRain(surf, W, H, time, boardW, inKaya);
          }
        }
      }
      if (storm) {
        (st.storm.strikes || []).forEach((s, i) => {
          const u = storm.bolts[i];
          if (u < 0) return;
          const p = pointToNative(s.x, s.y);
          // The whole sky lights up for the first instant of each bolt.
          if (u < 0.12) {
            // Two passes of the light ramp take ink all the way to cream, so
            // the sky blows out white rather than merely turning warm.
            const passes = u < 0.06 ? 2 : 1;
            for (let n = 0; n < passes; n++) {
              const coverage = n === 0 ? 1 : 0.75;
              for (let k = 0; k < surf.px.length; k++) {
                if (bayer[k] < coverage) surf.px[k] = G.LIGHT[surf.px[k]];
              }
            }
          }
          drawBolt(surf, p.x, p.y, i + st.storm.seq * 7, u);
          if (u < 0.35) {
            surf.blitCentered(G.STONES.glow[u < 0.15 ? "big" : "normal"], p.x, p.y);
            surf.ramp(G.LIGHT, p.x, p.y, 16 * (1 - u), 0.8, 1, null);
          } else {
            drawSparkRing(surf, p.x, p.y, 8, Math.min(2, Math.floor((u - 0.35) * 8)));
          }
        });
      }
      // 8b'. what the weather did to the islands' tops, onto the layer over the players' rows.
      weatherLayer.changed = overRows || weatherLayer.shown;
      if (overRows) {
        for (const b of islandTops) {
          for (let y = b.y0; y < b.y1; y++) {
            for (let i = y * W + b.x0, end = y * W + b.x1; i < end; i++) {
              const c = surf.px[i];
              weatherWords[i] = c === beforeWeather[i] ? 0 : G.PALETTE_WORDS[c];
            }
          }
        }
      } else if (weatherLayer.shown) {
        weatherWords.fill(0);
      }
      weatherLayer.shown = overRows;

      // 8c. fires burn on top of the weather: they are the one thing the
      // storm doesn't dim, and they keep burning long after it has passed.
      drawFires(overlays, busy, time, reduced, st.turnCount, st.roundLength || 0, pendingFires);
      drawTimers(overlays, board, busy, st.turnCount, st.roundLength || 0, pendingFires, st.myColor, hideOwners);

      // 8d. a pass: a quick PASS sign over the board that fades out
      if (st.passFlash !== undefined) drawPassSign(time - st.passFlash);

      // 8e. an item armed that needs one of your own stones (Lantern Ward, Turn
      // the Lantern, Ferry, Skiff before its first target): the last-move ember,
      // enlarged, in the centre of every stone of yours on the board, so you
      // don't have to work out which ones are yours by memory. main.js decides
      // which points qualify (none while the storm greys the board); this just draws them.
      // Once a Ferry's or Skiff's stone is picked it is the only one, and it
      // blinks (`highlightBlink`; steady with reduced motion), while the points
      // it can go to (`landings`) show the reticle, faint.
      if (st.landings) {
        const mark = animFrame("reticle", reduced ? 0 : time);
        for (const i of st.landings) {
          const p = pointToNative(i % size, (i / size) | 0);
          surf.blitCentered(mark, p.x, p.y, { coverage: 0.5 });
        }
      }
      const emberOn = !st.highlightBlink || reduced || ((time % BLINK_SECONDS) + BLINK_SECONDS) % BLINK_SECONDS < BLINK_ON;
      if (st.highlightMine && emberOn) {
        const ember = animFrame("emberBig", reduced ? 0 : time);
        for (const i of st.highlightMine) {
          if (!board[i]) continue; // hidden under a fog, or no longer there
          const p = pointToNative(i % size, (i / size) | 0);
          surf.blitCentered(ember, p.x, p.y);
        }
      }

      // 8c. the Lantern Festival: its lanterns. The night itself is laid over the finished frame
      // (applyNight, at the end), thinned by a soft glow round each of them and round the stone
      // lantern: the only lights that reach the playing surface.
      const night = st.festival ? festivalDark(st.festival, time, reduced) : 0;
      if (st.festival) {
        for (const fl of festivalLanterns.sort((a, b) => a.y - b.y)) drawFestivalLantern(fl, t);
      }
      if (night > 0) {
        nightGlow.fill(0);
        for (const fl of festivalLanterns) if (fl.up > 0) addNightGlow(fl.x, fl.y - 1, FESTIVAL_LIGHT_R, Math.min(1, fl.up));
        if (!st.stoneLanternOut) addNightGlow(toro.lightX, toro.lightY, STONE_LANTERN_LIGHT_R, 1);
        // What is drawn over the night (the hover and its tags) is drawn once on a blank sheet
        // first, so the night knows every pixel of it, whatever lay under them.
        // The stone lantern stands in front of the hover, so its pixels come off the sheet again.
        const sheet = surf.px;
        nightTop.fill(G.TRANSPARENT);
        surf.px = nightTop;
        try {
          drawHover();
          surf.blit(G.SPRITES.rock, toro.x - 1, toroFoot - 2, { color: G.TRANSPARENT });
          surf.blit(ANIMS.toro.frames[st.stoneLanternOut ? 0 : toroFrame], toro.x, toro.y, { color: G.TRANSPARENT });
        } finally {
          surf.px = sheet;
        }
        for (let i = 0; i < nightTop.length; i++) nightTop[i] = nightTop[i] === G.TRANSPARENT ? 0 : 1;
      }

      // 9. hover: split preview or powerup reticle, then the highlighted labels
      drawHover();
      function drawHover() {
        if (!hover) return;
        const p = pointToNative(hover.x, hover.y);
        const kind = st.hoverKind || "none";
        const occupied = !!board[hover.y * size + hover.x];
        if (kind === "stone" && !occupied && st.myColor) {
          drawHoverStone(surf, G.splitPreviewSprite(st.myColor), p.x, p.y, time, reduced);
        } else if (kind === "target") {
          surf.blitCentered(animFrame("reticle", reduced ? 0 : time), p.x, p.y);
        } else if (kind === "card") {
          // Only where a stone would land: off the board and on a taken point, none is placed.
          for (const g of st.cardGhost || []) {
            const x = hover.x + g.dx, y = hover.y + g.dy;
            if (x < 0 || y < 0 || x >= size || y >= size || board[y * size + x]) continue;
            const q = pointToNative(x, y);
            surf.blitCentered(G.stoneSprite(g.code), q.x, q.y, { coverage: 0.5 });
          }
        }
        drawHighlightTag(columnLabel(hover.x), L.gridX + hover.x * SPACING, L.boardY + FRAME - LABEL_GAP - 3, "down");
        drawHighlightTag(rowLabel(hover.y), L.kayaX - LABEL_GAP - 4, L.gridY + hover.y * SPACING, "right");
      }

      // 9b. the stone lantern, in front of the stones and the hover stone in its corner, its
      // shine laid over them: unlike every other light, this one reaches the playing surface.
      // Turned off it is the same lantern, still, without its shine.
      if (!st.stoneLanternOut) surf.ramp(G.LIGHT, toro.lightX, toro.lightY, 17 + (toroFrame === 1 ? 2 : 0), 0.6);
      surf.blit(G.SPRITES.rock, toro.x - 1, toroFoot - 2);
      surf.blit(ANIMS.toro.frames[st.stoneLanternOut ? 0 : toroFrame], toro.x, toro.y);

      // 10. fireflies (never over the playing surface; they sit the storm out)
      if (!weather) {
        for (const ff of flies) {
          if (ff.frame < 0 || inKaya(ff.x, ff.y)) continue;
          surf.blitCentered(ANIMS.firefly.frames[ff.frame], ff.x, ff.y);
        }
      }

      surf.toRGBA(rgba);
      if (night > 0) applyNight(night);
      return rgba;
    }

    /** A colour rim traced around a sprite's outline (cream by default: the hover pulse). */
    function drawGarland(t, lanterns, lanternOut) {
      const ropeEnd = W - 5;
      // post on the far bank, at the right end of the rope
      for (let y = 0; y < L.topBank - 1; y++) { surf.set(ropeEnd, y, K); surf.set(ropeEnd + 1, y, S); surf.set(ropeEnd + 2, y, K); }
      surf.set(ropeEnd + 1, 0, C);
      // rope sagging between hooks
      const hooks = [-10].concat(lanterns.map((g) => g.x), [ropeEnd]);
      for (let h = 0; h < hooks.length - 1; h++) {
        const a = hooks[h], b = hooks[h + 1];
        for (let x = a; x <= b; x++) {
          const u = (x - a) / (b - a);
          surf.set(x, 1 + Math.round(2.6 * 4 * u * (1 - u)), S);
        }
      }
      lanterns.forEach((g, i) => {
        const sway = Math.round(Math.sin(t * 1.4 + g.phase) * 0.8);
        const spr = animFrame(g.cream ? "garlandCream" : "garlandAmber", t, g.phase / 6.28);
        surf.blit(lanternOut(i) ? G.unlitLantern(spr) : spr, g.x - 3 + sway, 1);
        surf.set(g.x, 1, K);
      });
    }

    return {
      layout: L,
      garlandAt,
      floatersAt,
      lanternAt,
      lanternGoal,
      festivalLayout,
      stoneLantern,
      stoneLanternAt,
      width: W,
      height: H,
      surface: surf,
      rgba,
      /** The weather over the players' rows: {rgba, rect: {x, y, w, h}, changed, shown}, as the last render left it. */
      weather: weatherLayer,
      render,
      pointToNative,
      nativeToPoint,
      creatureAnchor,
      waterAnchor,
      /** Where the landing's drifting lanterns float at ambient time `t`: [{x, y}], their middles. */
      landingLanterns: (t) => landingFloaters(t).map((p) => ({ x: p.x, y: p.y })),
      /** Their loops: [{from, to, speed, laps}], the islands each goes round. */
      landingLoops: landingLoops.map(({ from, to, speed, laps }) => ({ from, to, speed, laps })),
      /** Where boat `i`, selling `stall`, is at ambient time `t`: {y, hullTop, lantern: {x, y}, string: [{x, y}]}. */
      marketBoat,
      timerAnchor,
      /** Region code at a native pixel: 0 bank, 1 water, 2 frame, 3 kaya, 4 deck front. */
      regionAt: (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? region[(y | 0) * W + (x | 0)] : -1),
    };
  }

  // ---------------------------------------------------------------------------
  // The stage (ideas.md §11.9): the whole game screen in art pixels -- one art
  // pixel is one scene pixel -- and the number k (a multiple of a half) of device
  // pixels each one takes. The scene; above it the sky row, the header's planks in it; under it the
  // hand of cards, on every board size, and the hint, notice and
  // last-event lines. The header's art is drawn smaller and the hand's larger
  // than the rest (HEADER_SCALE, HAND_SCALE). main.js lays the page out to these
  // numbers (sizeCanvas, --px, --hdr-px and --hand-px in style.css).
  // ---------------------------------------------------------------------------
  const HEADER_SCALE = 0.85; // the header's art, against the stage's
  const HAND_SCALE = 1.5; // the hand's cards, against the stage's art
  const STAGE = {
    headerScale: HEADER_SCALE,
    handScale: HAND_SCALE,
    sky: G.SKY_H, // the sky row over the scene, the header's planks and the forecast's words in it
    hand: 3 + (52 + 6) * HAND_SCALE, // the hand row: 3 above the cards, 52 of card, 6 for the Kata's UPGRADABLE under it
    status: 22, // the hint, notice and last-event lines under it all
  };

  function stageSize(size) {
    const L = computeLayout(size);
    return {
      w: L.width,
      h: STAGE.sky + L.height + (isPureGo(size) ? 0 : STAGE.hand) + STAGE.status,
    };
  }

  // The three lines under the hand (style.css #game-foot) never go under this
  // many device px of text (--min-font), at this line height, with a margin of
  // one art px each: at a small k the words need more room than STAGE.status.
  const TEXT_FLOOR = { lines: 3, px: 11, lineHeight: 1.2 };

  /** The device px the stage needs down at scale k: its art, and the words under the hand at their floor. */
  function stageHeightAt(s, k) {
    const words = TEXT_FLOOR.lines * (TEXT_FLOOR.px * TEXT_FLOOR.lineHeight + k);
    return (s.h - STAGE.status) * k + Math.max(STAGE.status * k, words);
  }

  /** The steps of k, in device px per art px: halves (2.5 draws art pixels 2-3-2-3 device px wide). */
  const K_STEP = 0.5;

  /**
   * The largest k for which the stage fits the window in device pixels, so it
   * fills the window on any screen and Windows' display scaling doesn't
   * matter. The steps are halves all the way: whole steps left a 19x19 table in
   * a 1604x1312 window at k = 2, a fifth of its height empty, where one more
   * whole step needs 1545 px and 2.5 needs 1288. At least 1.
   */
  function pickScale(innerW, innerH, dpr, size) {
    const W = innerW * dpr, H = innerH * dpr;
    const s = stageSize(size);
    const fits = (k) => s.w * k <= W && stageHeightAt(s, k) <= H;
    let k = Math.floor(Math.min(W / s.w, H / s.h) / K_STEP) * K_STEP;
    while (k > 1 && !fits(k)) k -= K_STEP;
    return { k: Math.max(1, k) };
  }

  // The home screen is a stage too (logo.js): the logo's river scene, the word
  // and the bot board's island in it, and under it the text -- Play, status
  // line, who is waiting and footer -- all in art pixels, k device pixels each.
  const HOME = {
    share: 0.75, // of the window the home screen aims to take
    gap: 6, // between the scene and the text
    text: 58, // the text under the scene (the caption went onto the sign in the river, the tagline off the page)
  };

  /**
   * The home screen's k: the whole number that brings the stage nearest to
   * HOME.share of the window's physical pixels, but never more than fits; at
   * least 1. The river then spans HOME.share of the window's width at that k,
   * never narrower than the stage (the word and its banks).
   */
  function pickHomeScale(innerW, innerH, dpr, stage) {
    const W = innerW * dpr, H = innerH * dpr;
    const fits = Math.min(W / stage.w, H / stage.h);
    const k = Math.max(1, Math.min(Math.round(HOME.share * fits), Math.floor(fits)));
    return { k, sceneW: Math.max(stage.w, Math.floor((HOME.share * W) / k)) };
  }

  return {
    SPACING,
    AMBIENT_FPS,
    FESTIVAL_SECONDS,
    FESTIVAL_DARKNESS,
    festivalDark,
    festivalSeed,
    PASS_SIGN_SECONDS,
    pointLabel,
    namePoints,
    lastTurn,
    tableFacts,
    capsPrisoners,
    waitingRoom,
    roomSeats,
    botKind,
    LANDING_LOOP,
    STAGE,
    stageSize,
    pickScale,
    HOME,
    pickHomeScale,
    seedStep,
    STORM_SECONDS,
    RIVER_CLIMB_SECONDS,
    RIVER_TAKE_SECONDS,
    RIVER_FEED_SECONDS,
    RIVER_LEAVE_SECONDS,
    creaturePhase,
    riverPath,
    walkSeconds,
    roundsLeft: riverRoundsLeft,
    boltTime,
    stormPhase,
    stormLinger,
    REGION: { BANK: R_BANK, WATER: R_WATER, FRAME: R_FRAME, KAYA: R_KAYA, FRONT: R_FRONT, ISLAND: R_ISLAND },
    computeLayout,
    isPureGo,
    marketBox,
    createScene,
    starPoints,
    placeEffect,
    captureEffect,
    makeEffect,
    EFFECT_KINDS: Object.keys(TIMELINES),
    effectDuration,
    effectDone,
    pruneEffects,
    diffBoards,
    diffTurn,
    drawEffect,
    drawHoverStone,
    timelineFor,
    PLACE_TIMELINE,
    CAPTURE_TIMELINE,
  };
});

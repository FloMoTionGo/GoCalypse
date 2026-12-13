// GoCalypse pixel sprites: palette, sprite data, pixel fonts, animation
// frames and a tiny software rasterizer. Plain script, no dependencies:
// attaches to `window.GoSprites` in the browser and `module.exports` in Node,
// so the exact same pixels can be rendered (and checked) outside a browser.
//
// Everything is drawn into a palette-index buffer (one byte per pixel) and
// only turned into RGBA at the very end, which keeps the whole scene inside
// the 5-colour palette below. In-between tones come from ordered dithering.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GoSprites = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // PALETTE -- the only colours in the scene. Swap hex values here to re-theme.
  // Keys are the characters used in sprite rows below.
  // ---------------------------------------------------------------------------
  const PALETTE = [
    { key: "K", name: "ink", hex: "#1f1a24" }, //  outlines, grid, black stones, night bank
    { key: "C", name: "cream", hex: "#f4e8c8" }, // white stones, highlights, lantern light, foam
    { key: "A", name: "amber", hex: "#d49040" }, // kaya board, lantern paper, warm glow
    { key: "T", name: "teal", hex: "#2e6b73" }, //  river, grass on the night bank
    { key: "S", name: "slate", hex: "#767d88" }, // gray stones, stone lantern, ripples
  ];

  const TRANSPARENT = 255;
  const KEY_TO_INDEX = {};
  PALETTE.forEach((c, i) => (KEY_TO_INDEX[c.key] = i));
  const K = KEY_TO_INDEX.K, C = KEY_TO_INDEX.C, A = KEY_TO_INDEX.A, T = KEY_TO_INDEX.T, S = KEY_TO_INDEX.S;

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const PALETTE_RGB = PALETTE.map((c) => hexToRgb(c.hex));
  // Each palette index as one RGBA word in this machine's byte order, so toRGBA
  // writes a pixel per step (findings P1); an index outside the palette draws the first colour.
  const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const PALETTE_WORDS = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = PALETTE_RGB[i] || PALETTE_RGB[0];
    PALETTE_WORDS[i] = LITTLE_ENDIAN ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
  }

  /** 4x4 ordered-dither (Bayer) matrix, values 0..15. */
  const BAYER4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
  ];
  /** True if a pixel at (x, y) should be "on" for a coverage in 0..1. */
  function ditherOn(x, y, coverage) {
    if (coverage >= 1) return true;
    if (coverage <= 0) return false;
    return (BAYER4[y & 3][x & 3] + 0.5) / 16 < coverage;
  }

  // Light / shade ramps (palette index -> palette index). Warm light turns the
  // night bank and river amber, amber cream; shade goes the other way.
  const LIGHT = new Uint8Array(256).map((_, i) => i);
  LIGHT[K] = A; LIGHT[T] = A; LIGHT[S] = C; LIGHT[A] = C;
  const SHADE = new Uint8Array(256).map((_, i) => i);
  SHADE[C] = S; SHADE[A] = K; SHADE[T] = K; SHADE[S] = K;

  // ---------------------------------------------------------------------------
  // Sprites. Rows are strings, one char per pixel:
  //   K C A T S  -> palette colour
  //   k c a t s  -> that colour on a 50% checkerboard, transparent otherwise
  //   . or space -> transparent
  // ---------------------------------------------------------------------------
  function makeSprite(name, w, h, px) {
    return { name, w, h, px };
  }

  function sprite(name, rows) {
    const h = rows.length;
    const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
    const px = new Uint8Array(w * h).fill(TRANSPARENT);
    for (let y = 0; y < h; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch === "." || ch === " ") continue;
        const upper = ch.toUpperCase();
        const idx = KEY_TO_INDEX[upper];
        if (idx === undefined) throw new Error(`sprite ${name}: bad char '${ch}'`);
        if (ch !== upper && ((x + y) & 1)) continue; // lowercase = checker
        px[y * w + x] = idx;
      }
    }
    return makeSprite(name, w, h, px);
  }

  function flipX(spr, name) {
    const px = new Uint8Array(spr.w * spr.h);
    for (let y = 0; y < spr.h; y++)
      for (let x = 0; x < spr.w; x++) px[y * spr.w + x] = spr.px[y * spr.w + (spr.w - 1 - x)];
    return makeSprite(name || spr.name + "_flip", spr.w, spr.h, px);
  }

  /** Recolour every opaque pixel of a sprite with one palette index. */
  function silhouette(spr, colorIndex, name) {
    const px = spr.px.map((v) => (v === TRANSPARENT ? TRANSPARENT : colorIndex));
    return makeSprite(name || spr.name + "_sil", spr.w, spr.h, px);
  }

  // ---------------------------------------------------------------------------
  // Stones. A zone template (hand-tuned for the 15x15 game stone, generated
  // for squash/stretch frames) is coloured per look:
  //   o outline, m main, h rim light, g gloss, s shade, x shade transition.
  // ---------------------------------------------------------------------------
  const STONE_TEMPLATE_15 = [
    ".....ooooo.....",
    "...oommmmmoo...",
    "..omhhhmmmmmo..",
    ".omhhghmmmmmmo.",
    ".ohhghmmmmmmmo.",
    "ohhhhmmmmmmmmmo",
    "ohhmmmmmmmmmmxo",
    "ohmmmmmmmmmmmxo",
    "ommmmmmmmmmmxso",
    "ommmmmmmmmmxsso",
    ".ommmmmmmmxsso.",
    ".ommmmmmmxssso.",
    "..ommmmxsssso..",
    "...ooxssssoo...",
    ".....ooooo.....",
  ];

  /** Procedural zone template for an ellipse of w x h (squash/stretch/shrink frames). */
  function stoneZones(w, h) {
    const cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2, ry = h / 2;
    const inside = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return false;
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      return dx * dx + dy * dy <= 1.02;
    };
    const rows = [];
    for (let y = 0; y < h; y++) {
      let s = "";
      for (let x = 0; x < w; x++) {
        if (!inside(x, y)) { s += "."; continue; }
        if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) { s += "o"; continue; }
        const dx = (x - cx) / rx, dy = (y - cy) / ry;
        const lt = -(dx + dy) / Math.SQRT2;
        const r = Math.sqrt(dx * dx + dy * dy);
        const gx = x - (cx - rx * 0.38), gy = y - (cy - ry * 0.45);
        if (gx * gx + gy * gy <= 0.6) s += "g";
        else if (lt > 0.3 && r > 0.6) s += "h";
        else if (lt < -0.35 && r > 0.6) s += "s";
        else if (lt < -0.15 && r > 0.72) s += "x";
        else s += "m";
      }
      rows.push(s);
    }
    return rows;
  }

  // Zone -> colour per stone look. Two-letter values are a checkerboard, and a
  // zone with no colour is see-through, so the board shows through it. Four
  // stones, four colours you can tell apart at a glance:
  //   black, white   solid: the two first colours (left click)
  //   gray           solid slate: one of the two second colours (right click)
  //   transparent    an ink ring with a glint and a shaded edge, and nothing
  //                  inside it: the kaya and its grid lines read straight through
  const STONE_LOOKS = {
    black: { o: "K", m: "K", h: "S", g: "C", s: "K", x: "K" },
    white: { o: "K", m: "C", h: "C", g: "C", s: "S", x: "SC" },
    gray: { o: "K", m: "S", h: "SC", g: "C", s: "KS", x: "S" },
    transparent: { o: "K", m: null, h: "C", g: "C", s: "S", x: null },
    // Capture "hit flash": cream silhouette, ink outline.
    flash: { o: "K", m: "C", h: "C", g: "C", s: "C", x: "C" },
    // Brightest flash frame: pure cream, no outline, so it reads as light.
    glow: { o: "C", m: "C", h: "C", g: "C", s: "C", x: "C" },
  };

  /** Board code -> look. 1/3 black, 2/4 white, 5/6 gray, 7/8 transparent. */
  const CODE_LOOK = [null, "black", "white", "black", "white", "gray", "gray", "transparent", "transparent", null,
    "black", "white", "black", "white", // 10..13: twin stones, which flash like their solid side
    "gray"]; // 14: GREY_STONE, a stone in the storm's grey whose colour the server doesn't tell
  /** A player stone the server sends only as grey, during a storm (server/src/rules/goRules.ts GREY_STONE). */
  const GREY_STONE = 14;
  function lookForCode(code) {
    const lobby = lobbyStoneLooks(code);
    if (lobby) return lobby[0] === "transparent" ? lobby[1] : lobby[0]; // a lobby stone flashes like its solid side
    return CODE_LOOK[code] || null;
  }
  /** Player p's pattern-axis code is p + 4 (matches server/src/rules/goRules.ts). */
  function patternCode(playerColor) {
    return playerColor + 4;
  }

  function zoneColor(look, zone, x, y) {
    const v = look[zone];
    if (!v) return TRANSPARENT;
    if (v.length === 1) return KEY_TO_INDEX[v];
    return KEY_TO_INDEX[v[(x + y) & 1]];
  }

  function paintStone(name, template, lookName) {
    const look = STONE_LOOKS[lookName];
    const h = template.length, w = template[0].length;
    const px = new Uint8Array(w * h).fill(TRANSPARENT);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const z = template[y][x];
        if (z === ".") continue;
        px[y * w + x] = zoneColor(look, z, x, y);
      }
    }
    return makeSprite(name, w, h, px);
  }

  const LOOKS = ["black", "white", "gray", "transparent"];
  const TEMPLATES = {
    normal: STONE_TEMPLATE_15,
    squash: stoneZones(17, 13), // impact frame
    stretch: stoneZones(13, 17), // falling / rebound frames
    small: stoneZones(11, 11), // capture shrink
    icon: stoneZones(9, 9), // sidebar-size swatch / falling shadow
    big: stoneZones(17, 17), // capture flash burst
    thin11: stoneZones(11, 15), // "Turn the Lantern" flip: the stone turning edge-on...
    thin7: stoneZones(7, 15),
    thin3: stoneZones(3, 15), // ...until only its edge shows
    mini: stoneZones(7, 7), // owner mark sitting on a lily pad
  };
  const STONES = {};
  for (const look of LOOKS.concat(["flash", "glow"])) {
    STONES[look] = {};
    for (const shape of Object.keys(TEMPLATES)) {
      STONES[look][shape] = paintStone(`stone_${look}_${shape}`, TEMPLATES[shape], look);
    }
  }
  /** Stone sprite for a board code (1..8) and shape ("normal", "squash", ...). */
  function stoneSprite(code, shape = "normal") {
    if (code >= LOBBY_STONE_BASE) return lobbyStoneSprite(code, shape);
    // A twin stone (10..13, player + 9) is both of its owner's colours, so it wears both: the split stone.
    if (code >= 10 && code <= 13) return splitPreviewSprite(code - 9, shape);
    const look = lookForCode(code);
    return look ? STONES[look][shape] : null;
  }

  /**
   * A stone with a point written in it, in the small font (3x5) and centred: where a seat's last stone went,
   * on the players panel's island, written in the stone it was played with. Cream on a black stone, ink on a
   * white one. A gray stone has its shine and a see-through one the island's lines running through its glass,
   * neither a steady ground for letters, so their point sits on a small cream label.
   */
  function stoneWithText(code, text) {
    const base = stoneSprite(code);
    const look = lookForCode(code);
    if (!base || !look) return null;
    const label = look === "gray" || look === "transparent";
    const t = textSprite(FONT_SMALL, text, look === "black" ? C : K);
    const px = base.px.slice();
    const ox = Math.floor((base.w - t.w) / 2), oy = Math.floor((base.h - t.h) / 2);
    if (label) {
      const cx = (base.w - 1) / 2, cy = (base.h - 1) / 2;
      for (let y = -1; y <= t.h; y++) {
        for (let x = -1; x <= t.w; x++) {
          const gx = x + ox, gy = y + oy;
          if (Math.hypot(gx - cx, gy - cy) <= base.w / 2 - 1) px[gy * base.w + gx] = C;
        }
      }
    }
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const v = t.px[y * t.w + x];
        if (v !== TRANSPARENT) px[(y + oy) * base.w + x + ox] = v;
      }
    }
    return makeSprite(`stone_${look}_text_${text}`, base.w, base.h, px);
  }

  /**
   * Hover preview: left half = the player's solid (base-axis) stone, right
   * half = their gray or transparent stone, with an ink divider down the middle.
   */
  const splitCache = {};
  function splitPreviewSprite(playerColor, shape = "normal") {
    const key = `${playerColor}_${shape}`;
    if (splitCache[key]) return splitCache[key];
    const left = stoneSprite(playerColor, shape);
    const right = stoneSprite(patternCode(playerColor), shape);
    if (!left || !right) return null;
    const w = left.w, h = left.h, mid = (w - 1) >> 1;
    const px = new Uint8Array(w * h).fill(TRANSPARENT);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (left.px[i] === TRANSPARENT) continue;
        px[i] = x < mid ? left.px[i] : x > mid ? right.px[i] : K;
      }
    }
    const name = shape === "normal" ? `preview_p${playerColor}` : `preview_p${playerColor}_${shape}`;
    return (splitCache[key] = makeSprite(name, w, h, px));
  }

  // The lobby board's stones (web/lobbyStones.js): every combination of two looks, left | right, reverse
  // orders and plain stones included. Client-only codes from 100, clear of the board's 1..14: code 100 + 4 * left
  // look + right look, the looks in LOOKS order (black, white, gray, transparent).
  const LOBBY_STONE_BASE = 100;
  const LOBBY_STONE_CODES = [];
  for (let i = 0; i < LOOKS.length * LOOKS.length; i++) LOBBY_STONE_CODES.push(LOBBY_STONE_BASE + i);
  /** The code of the stone with look `left` on its left half and `right` on its right half. */
  function lobbyStoneCode(left, right) {
    const l = LOOKS.indexOf(left), r = LOOKS.indexOf(right);
    if (l < 0 || r < 0) throw new Error(`no such look: ${left} | ${right}`);
    return LOBBY_STONE_BASE + l * LOOKS.length + r;
  }
  /** [left look, right look] of a lobby stone's code, or null for any other code. */
  function lobbyStoneLooks(code) {
    const i = code - LOBBY_STONE_BASE;
    return i >= 0 && i < LOOKS.length * LOOKS.length ? [LOOKS[Math.floor(i / LOOKS.length)], LOOKS[i % LOOKS.length]] : null;
  }
  const lobbyCache = {};
  /**
   * A lobby stone in any shape. One look twice is that plain stone; two looks are split down the middle with
   * an ink divider. The outline comes from a solid stone, since a see-through half has no pixels of its own.
   */
  function lobbyStoneSprite(code, shape = "normal") {
    const looks = lobbyStoneLooks(code);
    if (!looks) return null;
    const key = `${code}_${shape}`;
    if (lobbyCache[key]) return lobbyCache[key];
    const [l, r] = looks;
    if (l === r) return (lobbyCache[key] = STONES[l][shape]);
    const left = STONES[l][shape], right = STONES[r][shape], outline = STONES.black[shape];
    const w = outline.w, h = outline.h, mid = (w - 1) >> 1;
    const px = new Uint8Array(w * h).fill(TRANSPARENT);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (outline.px[i] === TRANSPARENT) continue;
        px[i] = x < mid ? left.px[i] : x > mid ? right.px[i] : K;
      }
    }
    return (lobbyCache[key] = makeSprite(`lobby_${l}_${r}_${shape}`, w, h, px));
  }

  /** Board code 9 (matches DRIFTWOOD in server/src/rules/goRules.ts): a neutral log. */
  const DRIFTWOOD = 9;
  /** Sprite for any board code: stones 1..8, or the driftwood log (which has one shape). */
  function pieceSprite(code, shape = "normal") {
    if (code === DRIFTWOOD) return SPRITES.driftwood;
    return stoneSprite(code, shape);
  }

  /** True for a player stone's board code (1..8, or a twin 10..13); false for empty, driftwood or anything else. */
  function isPlayerStoneCode(code) {
    return (code >= 1 && code <= 8) || (code >= 10 && code <= 13);
  }

  // ---------------------------------------------------------------------------
  // Props & effect sprites
  // ---------------------------------------------------------------------------
  const SPRITES = {};
  const ANIMS = {};
  function anim(name, fps, frames, opts = {}) {
    return (ANIMS[name] = { name, fps, frames, loop: opts.loop !== false, durations: opts.durations || null });
  }

  SPRITES.hoshi = sprite("hoshi", ["KKK", "KKK", "KKK"]);

  // Last-move marker: a small glowing ember, flickering.
  anim("ember", 6, [
    sprite("ember_0", ["..K..", ".KAK.", "KACAK", ".KAK.", "..K.."]),
    sprite("ember_1", ["..K..", ".KCK.", "KCCCK", ".KCK.", "..K.."]),
    sprite("ember_2", ["..K..", ".KAK.", "KACAK", ".KAK.", "..K.."]),
    sprite("ember_3", [".....", "..K..", ".KAK.", "..K..", "....."]),
  ]);
  // The same ember, grown to fill a stone: marks each of your stones when an
  // item armed needs one of them as its target. Flickers like the small one.
  const EMBER_BIG = [
    "....K....", "...KAK...", "..KAAAK..", ".KAACAAK.", "KAACCCAAK", ".KAACAAK.", "..KAAAK..", "...KAK...", "....K....",
  ];
  anim("emberBig", 6, [
    sprite("emberBig_0", EMBER_BIG),
    sprite("emberBig_1", [
      "....K....", "...KCK...", "..KACAK..", ".KACCCAK.", "KACCCCCAK", ".KACCCAK.", "..KACAK..", "...KCK...", "....K....",
    ]),
    sprite("emberBig_2", EMBER_BIG),
    sprite("emberBig_3", [
      ".........", "....K....", "...KAK...", "..KAAAK..", ".KAACAAK.", "..KAAAK..", "...KAK...", "....K....", ".........",
    ]),
  ]);

  // Firefly blink cycle (scene decides when each firefly is lit).
  anim("firefly", 8, [
    sprite("firefly_0", ["...", ".A.", "..."]),
    sprite("firefly_1", [".a.", "aCa", ".a."]),
    sprite("firefly_2", [".A.", "ACA", ".A."]),
    sprite("firefly_3", ["...", ".C.", "..."]),
  ]);

  // Capture sparkle (four-point star shrinking).
  anim("sparkle", 12, [
    sprite("sparkle_0", ["..C..", "..C..", "CCCCC", "..C..", "..C.."]),
    sprite("sparkle_1", [".....", "..C..", ".CAC.", "..C..", "....."]),
    sprite("sparkle_2", [".....", ".....", "..A..", ".....", "....."]),
  ], { loop: false });

  // Captured stones turn into a little paper lantern that floats away.
  anim("wisp", 6, [
    sprite("wisp_0", [
      "...K...",
      "..KKK..",
      ".KAAAK.",
      "KACCCAK",
      "KACCCAK",
      ".KAAAK.",
      "..KKK..",
      "...A...",
      "...a...",
    ]),
    sprite("wisp_1", [
      "...K...",
      "..KKK..",
      ".KAAAK.",
      "KAACAAK",
      "KACCCAK",
      ".KAAAK.",
      "..KKK..",
      "...A...",
      "....a..",
    ]),
  ]);

  // Floating paper lantern (toro nagashi): glowing paper box on a little float.
  anim("floatLantern", 4, [
    sprite("floatLantern_0", [
      "..KKK..",
      ".KCCCK.",
      ".KCCCK.",
      ".KCACK.",
      ".KCACK.",
      "KKKKKKK",
      "KAAAAAK",
      ".KKKKK.",
    ]),
    sprite("floatLantern_1", [
      "..KKK..",
      ".KCCCK.",
      ".KCCCK.",
      ".KCCCK.",
      ".KCACK.",
      "KKKKKKK",
      "KAAAAAK",
      ".KKKKK.",
    ]),
  ]);

  // Hanging festival lanterns (chochin) for the garland, two paper colours.
  anim("garlandAmber", 3, [
    sprite("garlandAmber_0", [
      "...K...",
      "..KKK..",
      ".KAAAK.",
      "KAACAAK",
      "KACCCAK",
      "KAACAAK",
      ".KAAAK.",
      "..KKK..",
      "...A...",
    ]),
    sprite("garlandAmber_1", [
      "...K...",
      "..KKK..",
      ".KAAAK.",
      "KACCCAK",
      "KACCCAK",
      "KAACAAK",
      ".KAAAK.",
      "..KKK..",
      "...A...",
    ]),
  ]);
  anim("garlandCream", 3, [
    sprite("garlandCream_0", [
      "...K...",
      "..KKK..",
      ".KCCCK.",
      "KCCACCK",
      "KCAAACK",
      "KCCACCK",
      ".KCCCK.",
      "..KKK..",
      "...A...",
    ]),
    sprite("garlandCream_1", [
      "...K...",
      "..KKK..",
      ".KCCCK.",
      "KCCCCCK",
      "KCCACCK",
      "KCCCCCK",
      ".KCCCK.",
      "..KKK..",
      "...A...",
    ]),
  ]);

  // Stone lantern (toro) with a flickering fire box.
  const TORO_ROWS = [
    "......K......",
    ".....KCK.....",
    "....KSSSK....",
    "..KKCSSSSKK..",
    ".KCSSSSSSSSK.",
    "KCSSSSSSSSSTK",
    "KKKKKKKKKKKKK",
    "...KSSSSSK...",
    "...KS@@@SK...",
    "...KS@@@SK...",
    "...KS@@@SK...",
    "...KSSSSSK...",
    "..KKKKKKKKK..",
    "..KCSSSSSTK..",
    "...KKKKKKK...",
    "....KSSSK....",
    "....KSSTK....",
    "....KSSSK....",
    "....KSTSK....",
    "...KKKKKKK...",
    "..KCSSSSSTK..",
    ".KKKKKKKKKKK.",
  ];
  const TORO_FLAMES = [
    ["AAA", "ACA", "AAA"],
    ["ACA", "CCC", "ACA"],
    ["AAA", "ACA", "ACA"],
  ];
  anim("toro", 5, TORO_FLAMES.map((f, i) => {
    let k = 0;
    const rows = TORO_ROWS.map((r) => r.replace(/@@@/, () => f[k++]));
    return sprite(`toro_${i}`, rows);
  }));

  SPRITES.rock = sprite("rock", [
    "...KKKKKKKKK...",
    ".KKSSSCSSSSSKK.",
    "KSSSSSSSSSSSSTK",
    "KKSSSSSSSSSTTKK",
    ".KKKKKKKKKKKKK.",
  ]);

  // Lily pads: dark leaf silhouettes with a slate rim light and a notch.
  SPRITES.lilyPad = sprite("lilyPad", [
    "...KKKKK...",
    ".KKSSSKKKK.",
    "KKSKKKKT.KK",
    "KSKKKKKKT.K",
    "KKKKKKKKKKK",
    ".KKKKKKKKK.",
    "...KKKKK...",
  ]);
  SPRITES.lilyPadSmall = sprite("lilyPadSmall", [
    ".KKKKK.",
    "KSSKT.K",
    "KKKKKKK",
    ".KKKKK.",
  ]);
  SPRITES.lotus = sprite("lotus", [
    "...C...",
    ".C.C.C.",
    "CKCACKC",
    "KCCACCK",
    ".KCCCK.",
  ]);

  // Reeds / cattails: generated as sway frames (lean left, upright, lean right).
  function reedFrames(name, stalks) {
    const w = 11, h = 16;
    const frames = [];
    for (let f = 0; f < 4; f++) {
      const lean = [-1, 0, 1, 0][f];
      const px = new Uint8Array(w * h).fill(TRANSPARENT);
      const put = (x, y, c) => {
        if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = c;
      };
      for (const st of stalks) {
        for (let i = 0; i < st.len; i++) {
          const t = i / (st.len - 1); // 0 at the base, 1 at the tip
          const dx = Math.round(lean * t * t * st.bend);
          put(st.x + dx, h - 1 - i, st.color);
        }
        if (st.head) {
          const tipX = st.x + Math.round(lean * st.bend);
          const tipY = h - st.len;
          put(tipX, tipY - 1, K);
          put(tipX, tipY, K);
          put(tipX, tipY + 1, A);
          put(tipX + 1, tipY + 1, K);
          put(tipX, tipY + 2, A);
          put(tipX + 1, tipY + 2, K);
          put(tipX, tipY + 3, K);
        }
      }
      frames.push(makeSprite(`${name}_${f}`, w, h, px));
    }
    return frames;
  }
  anim("reedsTall", 3, reedFrames("reedsTall", [
    { x: 3, len: 14, bend: 2, color: K, head: true },
    { x: 5, len: 11, bend: 1.5, color: T },
    { x: 7, len: 15, bend: 2.5, color: K, head: true },
    { x: 8, len: 9, bend: 1, color: T },
  ]));
  anim("reedsShort", 3, reedFrames("reedsShort", [
    { x: 4, len: 9, bend: 1.5, color: K, head: true },
    { x: 6, len: 7, bend: 1, color: T },
    { x: 2, len: 6, bend: 1, color: T },
  ]));

  SPRITES.grassTuft = sprite("grassTuft", ["T.T.T", ".TTT."]);
  SPRITES.grassTuftSmall = sprite("grassTuftSmall", ["T.T", ".T."]);
  SPRITES.flower = sprite("flower", [".C.", "CAC", ".C."]);
  SPRITES.pebble = sprite("pebble", [".SS", "SSK"]);

  // Powerup targeting reticle (corner brackets), pulsing.
  anim("reticle", 4, [
    sprite("reticle_0", [
      "CCC.........CCC",
      "C.............C",
      "C.............C",
      "...............",
      "...............",
      "...............",
      "...............",
      ".......A.......",
      "...............",
      "...............",
      "...............",
      "...............",
      "C.............C",
      "C.............C",
      "CCC.........CCC",
    ]),
    sprite("reticle_1", [
      "...............",
      ".CCC.......CCC.",
      ".C...........C.",
      ".C...........C.",
      "...............",
      "...............",
      "...............",
      ".......C.......",
      "...............",
      "...............",
      "...............",
      ".C...........C.",
      ".C...........C.",
      ".CCC.......CCC.",
      "...............",
    ]),
  ]);

  /** Ring sprite of radius r (pixels at distance ~r), used for placement ripples. */
  function ringSprite(name, r, color) {
    const size = 2 * r + 1;
    const px = new Uint8Array(size * size).fill(TRANSPARENT);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x - r, y - r);
        if (Math.abs(d - r) < 0.5) px[y * size + x] = color;
      }
    }
    return makeSprite(name, size, size, px);
  }
  anim("ripple", 12, [9, 11, 13].map((r, i) => ringSprite(`ripple_${i}`, r, C)), { loop: false });

  // ---------------------------------------------------------------------------
  // Thunderstorm: lightning fires burning on a board point. The ink outline
  // and cream core are what make a flame read on the amber kaya -- amber alone
  // would vanish into the board.
  // ---------------------------------------------------------------------------
  anim("flame", 8, [
    sprite("flame_0", [
      "....K....",
      "...KCK...",
      "...KCK...",
      "..KCAK...",
      "..KCAAK..",
      ".KCAAAK..",
      ".KCAACAK.",
      "KCAACCAK.",
      "KAACCCAK.",
      ".KAAAAK..",
      "..KKKK...",
    ]),
    sprite("flame_1", [
      "...K.....",
      "..KCK....",
      "..KCK.K..",
      "..KCAKCK.",
      ".KCAAKAK.",
      ".KCAAAK..",
      "KCAACAK..",
      "KCAACCAK.",
      "KAACCCAK.",
      ".KAAAAK..",
      "..KKKK...",
    ]),
    sprite("flame_2", [
      ".....K...",
      "....KCK..",
      "...KCCK..",
      "...KCAK..",
      "..KCAAK..",
      "..KCAAAK.",
      ".KCAACAK.",
      ".KCACCAK.",
      "KAACCCAK.",
      ".KAAAAK..",
      "..KKKK...",
    ]),
    sprite("flame_3", [
      "....K....",
      "...KAK...",
      "...KCK...",
      "..KCCK...",
      "..KCAK.K.",
      ".KCAAKCK.",
      ".KCAACAK.",
      "KCAACCAK.",
      "KAACCCAK.",
      ".KAAAAK..",
      "..KKKK...",
    ]),
  ]);
  // The last round of a fire: guttering down to embers.
  anim("flameLow", 6, [
    sprite("flameLow_0", ["..K..", ".KCK.", ".KAK.", "KACAK", ".KAK.", "..K.."]),
    sprite("flameLow_1", ["..K..", ".KAK.", "KACAK", "KACAK", ".KAK.", "..K.."]),
    sprite("flameLow_2", ["..K..", ".KCK.", "KACAK", ".KAK.", "..K..", "....."]),
  ]);
  // A struck point once the fire is out: soot on the board.
  SPRITES.scorch = sprite("scorch", [
    "..K.K..",
    ".K.K.K.",
    "K.KKK.K",
    ".K.K.K.",
    "..K.K..",
  ]);

  // ---------------------------------------------------------------------------
  // Powerups: board pieces, markers and Night Market icons
  // ---------------------------------------------------------------------------

  // Driftwood: a weathered slate log with a cream cut face and a tuft of moss.
  SPRITES.driftwood = sprite("driftwood", [
    "...KKKKKKKKKK..",
    "..KCKSSSSSTTSKK",
    ".KCACKSSKSSSSSK",
    ".KAAAKSSSSSKSSK",
    ".KCACKSKSSSSSSK",
    "..KCKSSSSSKSSK.",
    "...KKKKKKKKKK..",
  ]);

  // A small wooden boat for the turn sign: an amber hull, ink outline, cream planks.
  SPRITES.boatHull = sprite("boatHull", [
    "KKKKKKKKKKKKKKKKK",
    "KAAAAAAAAAAAAAAAK",
    ".KACAACAACAACAAK.",
    "..KKAAAAAAAAAKK..",
    "....KKKKKKKKK....",
  ]);

  /** Lily pad: teal leaf with an ink outline, a cream rim light and a notch. */
  function lilyPadSprite(name, w, h, notch) {
    const cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2, ry = h / 2;
    const inside = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return false;
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy > 1.02) return false;
      if (notch && dx * dx + dy * dy > 0.05) {
        const a = Math.atan2(dy, dx); // notch cut toward the upper right
        if (Math.abs(a + Math.PI / 3) < 0.3) return false;
      }
      return true;
    };
    const px = new Uint8Array(w * h).fill(TRANSPARENT);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!inside(x, y)) continue;
        const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
        const dx = (x - cx) / rx, dy = (y - cy) / ry;
        const lt = -(dx + dy) / Math.SQRT2, r = Math.sqrt(dx * dx + dy * dy);
        px[y * w + x] = edge ? K : lt > 0.35 && r > 0.62 ? C : T;
      }
    }
    return makeSprite(name, w, h, px);
  }
  SPRITES.lilyBoard = lilyPadSprite("lilyBoard", 15, 13, true);
  SPRITES.lilyBoardMid = lilyPadSprite("lilyBoardMid", 9, 7, true);
  SPRITES.lilyBoardBud = lilyPadSprite("lilyBoardBud", 5, 4, false);

  // Lantern Ward: a dashed ring of lantern light turning around the stone,
  // plus a small paper lantern hanging above it.
  function dashedRing(name, r, phase) {
    const size = 2 * r + 1;
    const px = new Uint8Array(size * size).fill(TRANSPARENT);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (Math.abs(Math.hypot(x - r, y - r) - r) >= 0.5) continue;
        const a = (Math.atan2(y - r, x - r) + Math.PI) / (2 * Math.PI);
        px[y * size + x] = Math.floor(a * 12 + phase) % 2 ? A : C;
      }
    }
    return makeSprite(name, size, size, px);
  }
  anim("wardRing", 5, [0, 0.5, 1, 1.5].map((p, i) => dashedRing(`wardRing_${i}`, 8, p)));
  anim("wardBloom", 12, [4, 6, 8].map((r, i) => ringSprite(`wardBloom_${i}`, r, C)), { loop: false });
  anim("wardLantern", 4, [
    sprite("wardLantern_0", ["..K..", ".KKK.", "KACAK", "KCCCK", "KACAK", ".KKK.", "..A.."]),
    sprite("wardLantern_1", ["..K..", ".KKK.", "KAAAK", "KACAK", "KAAAK", ".KKK.", "..a.."]),
  ]);
  SPRITES.wardLanternBig = sprite("wardLanternBig", [
    "....K....",
    "...KKK...",
    "..KAAAK..",
    ".KACCCAK.",
    "KACCCCCAK",
    "KACCACCAK",
    "KACCCCCAK",
    ".KACCCAK.",
    "..KAAAK..",
    "...KKK...",
    "....A....",
    "....a....",
  ]);

  // Icons for the market's newer items, and the two board markers (a seed and a mist).
  const pad15 = (rows) => rows.map((r) => r.padEnd(15, "."));
  SPRITES.jarIcon = sprite("jarIcon", pad15([
    "....SSSSSSS....",
    "....SSSSSSS....",
    "...SSCCCCCSS...",
    "...S.......S...",
    "...S...A...S...",
    "...S..ACA..S...",
    "...S...A...S...",
    "...S.A.....S...",
    "...S.......S...",
    "...SSSSSSSSS...",
  ]));
  SPRITES.seedlingIcon = sprite("seedlingIcon", pad15([
    "...TT..........",
    "..TCTT....TT...",
    "..TTTT...TCTT..",
    "...TT....TTTT..",
    "....T.....TT...",
    ".....T...T.....",
    "......T.T......",
    ".......T.......",
    ".......A.......",
    "..AAAAAAAAAAA..",
    ".AAAAAAAAAAAAA.",
  ]));
  // The Bait: a fish on a line, dangling over ripples.
  SPRITES.baitIcon = sprite("baitIcon", pad15([
    ".......A.......",
    ".......A.......",
    ".......A.......",
    "......AA.......",
    "....TTTT..T....",
    "...TCTTTTTT....",
    "...TTTTTTTT....",
    "....TTTT..T....",
    "...............",
    "..S.S.....S.S..",
    "...S.......S...",
  ]));
  SPRITES.mistIcon = sprite("mistIcon", pad15([
    "......CCC......",
    ".....CSSSC.CC..",
    "..CCCSSSSSCSSC.",
    ".CSSSSSSSSSSSSC",
    "CSSSSSSSSSSSSSC",
    ".CCCCCCCCCCCCC.",
    "..S..S...S..S..",
    ".S..S..S...S...",
  ]));
  SPRITES.kiteIcon = sprite("kiteIcon", pad15([
    ".......A.......",
    "......ACA......",
    ".....ACCAA.....",
    "....ACCCAAA....",
    ".....ACAAA.....",
    "......AAA......",
    ".......A.......",
    ".......S.......",
    "......S........",
    ".......S.......",
    "......S.C......",
    ".......C.C.....",
  ]));
  SPRITES.ferryIcon = sprite("ferryIcon", pad15([
    ".......S.......",
    "......SCS......",
    ".....SCCCS.....",
    "....SCCCCCS....",
    ".......S.......",
    "SSSSSSSSSSSSSSS",
    ".SAAAAAAAAAAAS.",
    "..SAAAAAAAAAS..",
    "...SSSSSSSSS...",
    "TT.TTT..TT.TTT.",
  ]));
  SPRITES.twinWickIcon = sprite("twinWickIcon", pad15([
    "..A.....A......",
    ".ACA...ACA.....",
    ".ACA...ACA.....",
    "..A.....A......",
    "..S.....S......",
    ".SCS...SCS.....",
    ".SCS...SCS.....",
    ".SCS...SCS.....",
    "SSSSS.SSSSS....",
  ]));
  SPRITES.chimeIcon = sprite("chimeIcon", pad15([
    ".......S.......",
    "......SAS......",
    ".....SAAAS.....",
    "....SACAAAS....",
    "....SACAAAS....",
    "...SAACAAAAS...",
    "..SSSSSSSSSSS..",
    ".......C.......",
    "..C.........C..",
    ".C...........C.",
  ]));
  SPRITES.fogIcon = sprite("fogIcon", pad15([
    "..CC...CC......",
    ".CSSC.CSSC.....",
    "CSSSSCSSSSC....",
    ".CCCCCCCCCC....",
    "...............",
    ".S.S.S.S.S.S...",
    "..S.S.S.S.S....",
    ".S.S.S.S.S.S...",
  ]));
  SPRITES.seedBoard = sprite("seedBoard", [
    "..TT.....",
    ".TCTT.TT.",
    ".TTTT.TCT",
    "..TT..TTT",
    "...T.TT..",
    "....TT...",
    "....A....",
    "..AAAAA..",
  ]);
  // A seed past its first round (server/src/rules/seed.ts): a sprout, then a sapling.
  SPRITES.sproutBoard = sprite("sproutBoard", [
    "....T....",
    "...TCT...",
    "..TTCTT..",
    ".TT.T.TT.",
    "TCT.T.TCT",
    ".TT.T.TT.",
    "....T....",
    "..T.T.T..",
    "...TTT...",
    "....A....",
    "..AAAAA..",
  ]);
  SPRITES.saplingBoard = sprite("saplingBoard", [
    "...TTT...",
    ".TTCTTTT.",
    "TTCTTTTCT",
    "TCTTTTTTT",
    "TTTTTCTTT",
    ".TTTTTTT.",
    "...TKT...",
    "....K....",
    "....K....",
    "...AKA...",
    "..AAAAA..",
  ]);
  SPRITES.mistPuff = sprite("mistPuff", [
    "....CCCC.....",
    "..CCSSSSCC.C.",
    ".CSSSSSSSSCSC",
    "CSSSSSSSSSSSC",
    "CSSSSSSSSSSSC",
    ".CCSSSSSSSCC.",
    "...CCCCCCC...",
  ]);

  // The river spirit: a hooded wisp of river mist with ink eyes and an amber
  // heart, trailing off into the water at its last rows. Idling it sways its
  // wisps and blinks; reaching, it lifts its arms to call a stone to it.
  const SPIRIT_HEAD = ["....CCC....", "...CCCCC...", "..CCCCCCC.."];
  const SPIRIT_TAIL = ["...CSCSC...", "...SCSCS...", "....S.S....", "...s.s.s..."];
  anim("spiritIdle", 4, [
    sprite("spiritIdle_0", [...SPIRIT_HEAD, "..CKCCCKC..", "..CKCCCKC..", "..CCCACCC..", ".sCCCCCCCs.", "S.CSCCCSC.S", ...SPIRIT_TAIL]),
    sprite("spiritIdle_1", [...SPIRIT_HEAD, "..CKCCCKC..", "..CKCCCKC..", "..CCCACCC..", "S.CCCCCCC.S", ".sCSCCCSCs.", "....CSCSC..", "...SCSCS...", "....S.S....", "..s.s.s...."]),
    sprite("spiritIdle_2", [...SPIRIT_HEAD, "..CKCCCKC..", "..CKCCCKC..", "..CCCACCC..", ".sCCCCCCCs.", "S.CSCCCSC.S", "..CSCSC....", "...SCSCS...", "....S.S....", "....s.s.s.."]),
    // the blink
    sprite("spiritIdle_3", [...SPIRIT_HEAD, "..CCCCCCC..", "..KKCCCKK..", "..CCCACCC..", ".sCCCCCCCs.", "S.CSCCCSC.S", ...SPIRIT_TAIL]),
  ]);
  anim("spiritReach", 6, [
    sprite("spiritReach_0", [...SPIRIT_HEAD.slice(0, 2), "C.CCCCCCC.C", "CCCKCCCKCCC", ".CCKCCCKCC.", "..CCCACCC..", "..CCCCCCC..", "..CSCCCSC..", ...SPIRIT_TAIL]),
    sprite("spiritReach_1", ["C...CCC...C", "C..CCCCC..C", "CCCCCCCCCCC", "..CKCCCKC..", "..CKCCCKC..", "..CCAAACC..", "..CCCCCCC..", "..CSCCCSC..", ...SPIRIT_TAIL]),
  ]);

  // The river crab: an amber shell with cream glints, ink eyes on stalks and
  // ink legs. Idling it snaps its claws, looks about and shuffles sideways;
  // walking it scuttles; pinching it throws both claws wide. 11 x 8, like the
  // spirit's width, so both stand on the frame the same way.
  const CRAB_BODY = ["..AAAAAAA..", ".AACAAACAA.", "..AAAAAAA.."];
  const CRAB_LEGS_A = [".K.K...K.K.", "K.K.....K.K"];
  const CRAB_LEGS_B = ["K.K.....K.K", ".K.K...K.K."];
  anim("crabIdle", 4, [
    sprite("crabIdle_0", [".AA.....AA.", "A.A.K.K.A.A", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]),
    sprite("crabIdle_1", ["..A.....A..", ".AA.K.K.AA.", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]), // snap
    sprite("crabIdle_2", [".AA.....AA.", "A.A.K.K.A.A", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_B]), // a shuffle
    sprite("crabIdle_3", [".AA.....AA.", "A.AK.K..A.A", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]), // a look about
  ]);
  anim("crabWalk", 8, [
    sprite("crabWalk_0", ["..A.....A..", ".AA.K.K.AA.", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]),
    sprite("crabWalk_1", ["..A.....A..", ".AA.K.K.AA.", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_B]),
  ]);
  anim("crabPinch", 6, [
    sprite("crabPinch_0", ["AA.......AA", "A.A.K.K.A.A", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]),
    sprite("crabPinch_1", ["A.A.....A.A", "AA..K.K..AA", ".AA.K.K.AA.", ...CRAB_BODY, ...CRAB_LEGS_A]),
  ]);

  // The Bait: a little amber river fish in an ink outline with a cream eye,
  // tossed to a creature. The outline keeps it on the water and on the frame alike.
  SPRITES.baitFish = sprite("baitFish", ["..KKK.K", ".KAAAKA", "KACAAAK", ".KAAAKA", "..KKK.K"]);

  SPRITES.flipArrows = sprite("flipArrows", [
    "....AAAAA......",
    "..AA.....AA.A..",
    ".A.........AA..",
    ".A........AAA..",
    "...............",
    "...............",
    "...............",
    "...............",
    "...............",
    "...............",
    "..AAA........A.",
    "..AA.........A.",
    "..A.AA.....AA..",
    "......AAAAA....",
    "...............",
  ]);
  // Fireflies are the market currency: a little glowing light.
  SPRITES.fireflyIcon = sprite("fireflyIcon", [
    "...a...",
    "..aAa..",
    ".aACAa.",
    "aACCCAa",
    ".aACAa.",
    "..aAa..",
    "...a...",
  ]);

  // The turn icon: a cream ring around a 1, its arrowhead turning clockwise at
  // the top right, on an ink disc. It marks every item whose use takes the turn
  // (a card's top-right corner, its stall, How to play); free items go without.
  SPRITES.turnIcon = sprite("turnIcon", [
    "...CCCA..",
    ".CCKKKAA.",
    ".CKKCKAK.",
    "CKKCCKKKC",
    "CKKKCKKKC",
    "CKKKCKKKC",
    ".CKCCCKC.",
    ".CCKKKCC.",
    "...CCC...",
  ]);

  // A captured stone: an ink ring struck through. The players panel puts each
  // seat's count of captured stones beside it.
  SPRITES.capturedIcon = sprite("capturedIcon", [
    "..KKK..",
    ".K...K.",
    "K...K.K",
    "K..K..K",
    "K.K...K",
    ".K...K.",
    "..KKK..",
  ]);

  // ---------------------------------------------------------------------------
  // Pixel fonts: 3x5 for the board margin, 4x6 for the highlighted label.
  // ---------------------------------------------------------------------------
  const FONT_SMALL_ROWS = {
    0: ["###", "#.#", "#.#", "#.#", "###"],
    1: [".#.", "##.", ".#.", ".#.", "###"],
    2: ["##.", "..#", ".#.", "#..", "###"],
    3: ["##.", "..#", ".#.", "..#", "##."],
    4: ["#.#", "#.#", "###", "..#", "..#"],
    5: ["###", "#..", "##.", "..#", "##."],
    6: [".##", "#..", "###", "#.#", "###"],
    7: ["###", "..#", ".#.", ".#.", ".#."],
    8: ["###", "#.#", "###", "#.#", "###"],
    9: ["###", "#.#", "###", "..#", "##."],
    // A to Z: the board's row letters skip I, as on a Go board (one letter for each row of the largest table, 25x25);
    // the I is for words, the items' names on an island (stoneWithText, the players panel's chips).
    A: [".#.", "#.#", "###", "#.#", "#.#"],
    B: ["##.", "#.#", "##.", "#.#", "##."],
    C: [".##", "#..", "#..", "#..", ".##"],
    D: ["##.", "#.#", "#.#", "#.#", "##."],
    E: ["###", "#..", "##.", "#..", "###"],
    F: ["###", "#..", "##.", "#..", "#.."],
    G: [".##", "#..", "#.#", "#.#", ".##"],
    H: ["#.#", "#.#", "###", "#.#", "#.#"],
    I: ["###", ".#.", ".#.", ".#.", "###"],
    J: ["..#", "..#", "..#", "#.#", ".#."],
    K: ["#.#", "#.#", "##.", "#.#", "#.#"],
    L: ["#..", "#..", "#..", "#..", "###"],
    M: ["#.#", "###", "###", "#.#", "#.#"],
    N: ["##.", "#.#", "#.#", "#.#", "#.#"],
    O: [".#.", "#.#", "#.#", "#.#", ".#."],
    P: ["##.", "#.#", "##.", "#..", "#.."],
    Q: [".#.", "#.#", "#.#", "###", ".##"],
    R: ["##.", "#.#", "##.", "#.#", "#.#"],
    S: [".##", "#..", ".#.", "..#", "##."],
    T: ["###", ".#.", ".#.", ".#.", ".#."],
    U: ["#.#", "#.#", "#.#", "#.#", "###"],
    V: ["#.#", "#.#", "#.#", "#.#", ".#."],
    W: ["#.#", "#.#", "###", "###", "#.#"],
    X: ["#.#", "#.#", ".#.", "#.#", "#.#"],
    Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
    Z: ["###", "..#", ".#.", "#..", "###"],
  };
  const FONT_BIG_ROWS = {
    0: [".##.", "#..#", "#..#", "#..#", "#..#", ".##."],
    1: [".#.", "##.", ".#.", ".#.", ".#.", "###"],
    2: [".##.", "#..#", "..#.", ".#..", "#...", "####"],
    3: ["###.", "...#", ".##.", "...#", "...#", "###."],
    4: ["#..#", "#..#", "####", "...#", "...#", "...#"],
    5: ["####", "#...", "###.", "...#", "...#", "###."],
    6: [".##.", "#...", "###.", "#..#", "#..#", ".##."],
    7: ["####", "...#", "..#.", ".#..", ".#..", ".#.."],
    8: [".##.", "#..#", ".##.", "#..#", "#..#", ".##."],
    9: [".##.", "#..#", "#..#", ".###", "...#", ".##."],
    P: ["###.", "#..#", "###.", "#...", "#...", "#..."],
    A: [".##.", "#..#", "#..#", "####", "#..#", "#..#"],
    S: [".###", "#...", ".##.", "...#", "...#", "###."],
    R: ["###.", "#..#", "###.", "#.#.", "#..#", "#..#"], // the sign on the boat reads "R3": the round being played
    // The rest of the capitals and a few marks, for the header's labels (PASS, LIVE, YOUR TURN, ADD BOTS).
    B: ["###.", "#..#", "###.", "#..#", "#..#", "###."],
    C: [".###", "#...", "#...", "#...", "#...", ".###"],
    D: ["###.", "#..#", "#..#", "#..#", "#..#", "###."],
    E: ["####", "#...", "###.", "#...", "#...", "####"],
    F: ["####", "#...", "###.", "#...", "#...", "#..."],
    G: [".###", "#...", "#.##", "#..#", "#..#", ".###"],
    H: ["#..#", "#..#", "####", "#..#", "#..#", "#..#"],
    I: ["###", ".#.", ".#.", ".#.", ".#.", "###"],
    J: ["..##", "...#", "...#", "...#", "#..#", ".##."],
    K: ["#..#", "#.#.", "##..", "#.#.", "#..#", "#..#"],
    L: ["#...", "#...", "#...", "#...", "#...", "####"],
    M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#"],
    N: ["#..#", "##.#", "#.##", "#..#", "#..#", "#..#"],
    O: [".##.", "#..#", "#..#", "#..#", "#..#", ".##."],
    Q: [".##.", "#..#", "#..#", "#..#", "#.#.", ".#.#"],
    T: ["###", ".#.", ".#.", ".#.", ".#.", ".#."],
    U: ["#..#", "#..#", "#..#", "#..#", "#..#", ".##."],
    V: ["#...#", "#...#", "#...#", ".#.#.", ".#.#.", "..#.."],
    W: ["#...#", "#...#", "#...#", "#.#.#", "##.##", "#...#"],
    X: ["#..#", "#..#", ".##.", ".##.", "#..#", "#..#"],
    Y: ["#.#", "#.#", "#.#", ".#.", ".#.", ".#."],
    Z: ["####", "...#", "..#.", ".#..", "#...", "####"],
    "?": [".##.", "#..#", "..#.", ".#..", "....", ".#.."],
    "/": ["...#", "..#.", "..#.", ".#..", ".#..", "#..."],
    "-": ["...", "...", "###", "...", "...", "..."],
    "<": ["...#", "..##", ".###", "..##", "...#", "...."],
    ">": ["#...", "##..", "###.", "##..", "#...", "...."],
  };
  function buildFont(name, rowsByChar, height) {
    const glyphs = {};
    for (const ch of Object.keys(rowsByChar)) {
      const rows = rowsByChar[ch];
      const w = rows[0].length;
      const bits = new Uint8Array(w * height);
      rows.forEach((r, y) => {
        for (let x = 0; x < w; x++) bits[y * w + x] = r[x] === "#" ? 1 : 0;
      });
      glyphs[ch] = { w, h: height, bits };
    }
    return { name, height, spacing: 1, glyphs };
  }
  const FONT_SMALL = buildFont("small", FONT_SMALL_ROWS, 5);
  const FONT_BIG = buildFont("big", FONT_BIG_ROWS, 6);

  function textWidth(font, text) {
    let w = 0;
    for (let i = 0; i < text.length; i++) {
      const g = font.glyphs[text[i]];
      w += (g ? g.w : 3) + (i ? font.spacing : 0);
    }
    return w;
  }

  // ---------------------------------------------------------------------------
  // Rasterizer: a palette-index surface with sprite blits, dithered fades and
  // light/shade ramps. toRGBA() converts to an RGBA buffer (ImageData-ready).
  // ---------------------------------------------------------------------------
  class Surface {
    constructor(w, h) {
      this.w = w;
      this.h = h;
      this.px = new Uint8Array(w * h);
    }
    fill(c) {
      this.px.fill(c);
    }
    copyFrom(other) {
      this.px.set(other.px);
    }
    set(x, y, c) {
      x |= 0; y |= 0;
      if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.px[y * this.w + x] = c;
    }
    get(x, y) {
      x |= 0; y |= 0;
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return TRANSPARENT;
      return this.px[y * this.w + x];
    }
    rect(x, y, w, h, c) {
      const x0 = Math.max(0, x | 0), y0 = Math.max(0, y | 0);
      const x1 = Math.min(this.w, (x + w) | 0), y1 = Math.min(this.h, (y + h) | 0);
      for (let yy = y0; yy < y1; yy++) this.px.fill(c, yy * this.w + x0, yy * this.w + x1);
    }
    /** Rectangle filled on a checkerboard (50% dither) or Bayer coverage. */
    ditherRect(x, y, w, h, c, coverage = 0.5) {
      for (let yy = y; yy < y + h; yy++)
        for (let xx = x; xx < x + w; xx++) if (ditherOn(xx, yy, coverage)) this.set(xx, yy, c);
    }
    /**
     * Draw a sprite with its top-left at (x, y).
     * opts.coverage: 0..1 ordered-dither fade (screen-aligned).
     * opts.color:    draw every opaque pixel in this palette index (silhouette).
     * opts.map:      palette remap table (Uint8Array) applied to sprite pixels.
     * opts.mask:     Uint8Array(w*h) of this surface; pixels with mask set are skipped.
     * opts.clipX0/clipX1: horizontal clip in sprite space (for split drawing).
     */
    blit(spr, x, y, opts) {
      if (!spr) return;
      x |= 0; y |= 0;
      const o = opts || {};
      const cov = o.coverage === undefined ? 1 : o.coverage;
      if (cov <= 0) return;
      const W = this.w, H = this.h, px = this.px, sp = spr.px;
      const sx0 = Math.max(0, -x, o.clipX0 || 0), sy0 = Math.max(0, -y);
      const sx1 = Math.min(spr.w, W - x, o.clipX1 === undefined ? spr.w : o.clipX1);
      const sy1 = Math.min(spr.h, H - y);
      for (let sy = sy0; sy < sy1; sy++) {
        const dy = y + sy;
        for (let sx = sx0; sx < sx1; sx++) {
          const v = sp[sy * spr.w + sx];
          if (v === TRANSPARENT) continue;
          const dx = x + sx;
          if (cov < 1 && !ditherOn(dx, dy, cov)) continue;
          const di = dy * W + dx;
          if (o.mask && o.mask[di]) continue;
          px[di] = o.color !== undefined ? o.color : o.map ? o.map[v] : v;
        }
      }
    }
    /** Blit a sprite centred on (cx, cy) (centre pixel = floor((w-1)/2)). */
    blitCentered(spr, cx, cy, opts) {
      if (!spr) return;
      this.blit(spr, cx - ((spr.w - 1) >> 1), cy - ((spr.h - 1) >> 1), opts);
    }
    /**
     * Apply a palette ramp in a dithered disc: intensity falls off linearly
     * from `strength` at the centre to 0 at `radius`; `levels` > 1 applies the
     * ramp repeatedly near the centre. mask: Uint8Array of pixels to leave alone.
     */
    ramp(table, cx, cy, radius, strength = 1, levels = 1, mask = null) {
      const W = this.w, H = this.h, px = this.px;
      const r = Math.max(0.5, radius);
      const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r));
      const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * W + x;
          if (mask && mask[i]) continue;
          const d = Math.hypot(x - cx, y - cy);
          if (d >= r) continue;
          const amount = strength * (1 - d / r) * levels;
          let n = Math.floor(amount);
          // Quantise the remainder to clean ordered patterns (1/8, 1/4, 1/2)
          // so halos read as crisp concentric dither rings, not noise.
          const rest = amount - n;
          const q = rest >= 0.5 ? 0.5 : rest >= 0.25 ? 0.25 : rest >= 0.125 ? 0.125 : 0;
          if (q > 0 && ditherOn(x, y, q)) n++;
          let v = px[i];
          for (let k = 0; k < n; k++) v = table[v];
          px[i] = v;
        }
      }
    }
    /** Write this surface as RGBA into `out` (Uint8ClampedArray / Uint8Array of w*h*4). */
    toRGBA(out) {
      const n = this.w * this.h;
      const dst = out || new Uint8ClampedArray(n * 4);
      const words = new Uint32Array(dst.buffer, dst.byteOffset, n);
      const px = this.px;
      for (let i = 0; i < n; i++) words[i] = PALETTE_WORDS[px[i]];
      return dst;
    }
  }

  /** Draw text with its top-left at (x, y). Returns the drawn width. */
  function drawText(surface, font, text, x, y, color) {
    let cx = x;
    for (let i = 0; i < text.length; i++) {
      const g = font.glyphs[text[i]];
      if (!g) { cx += 3 + font.spacing; continue; }
      for (let gy = 0; gy < g.h; gy++)
        for (let gx = 0; gx < g.w; gx++) if (g.bits[gy * g.w + gx]) surface.set(cx + gx, y + gy, color);
      cx += g.w + font.spacing;
    }
    return cx - x - font.spacing;
  }

  /** 15x15 Night Market icon for a powerup id (matches server/src/powerups/definitions.ts), or null. */
  const iconCache = {};
  function powerupIcon(id) {
    if (id in iconCache) return iconCache[id];
    const s = new Surface(15, 15);
    s.fill(TRANSPARENT);
    const c = 7;
    switch (id) {
      case "driftwood":
        s.blitCentered(SPRITES.driftwood, c, c - 1);
        for (const x of [2, 3, 8, 9, 10]) s.set(x, c + 4, T);
        break;
      case "lily_pad":
        s.blitCentered(SPRITES.lilyBoard, c, c + 1);
        s.blitCentered(SPRITES.flower, c - 3, c - 3);
        break;
      case "lantern_ward":
        s.blitCentered(SPRITES.wardLanternBig, c, c);
        break;
      case "turn_lantern":
        s.blit(SPRITES.flipArrows, 0, 0);
        s.blitCentered(splitPreviewSprite(1, "icon"), c, c);
        break;
      case "firefly_jar":
        s.blitCentered(SPRITES.jarIcon, c, c);
        break;
      case "seedling":
        s.blitCentered(SPRITES.seedlingIcon, c, c);
        break;
      case "mist":
        s.blitCentered(SPRITES.mistIcon, c, c);
        break;
      case "kite":
        s.blitCentered(SPRITES.kiteIcon, c, c);
        break;
      case "ferry":
        s.blitCentered(SPRITES.ferryIcon, c, c);
        break;
      case "twin_wick":
        s.blitCentered(SPRITES.twinWickIcon, c, c);
        break;
      case "echo_chime":
        s.blitCentered(SPRITES.chimeIcon, c, c);
        break;
      case "fog":
        s.blitCentered(SPRITES.fogIcon, c, c);
        break;
      case "bait":
        s.blitCentered(SPRITES.baitIcon, c, c);
        break;
      case "skiff":
        // A stone gliding right, with its wake behind it.
        s.blitCentered(stoneSprite(2, "icon"), 10, 7);
        for (const x of [1, 2, 4, 5]) s.set(x, 7, A);
        for (const x of [2, 3]) s.set(x, 5, S);
        for (const x of [2, 3]) s.set(x, 9, S);
        break;
      case "stepping_stones":
        // Two stones and a dotted hop between them.
        s.blitCentered(stoneSprite(5, "icon"), 4, 10);
        s.blitCentered(stoneSprite(2, "icon"), 10, 4);
        for (const [x, y] of [[7, 8], [8, 7]]) s.set(x, y, A);
        break;
      default:
        return (iconCache[id] = null);
    }
    return (iconCache[id] = makeSprite(`icon_${id}`, 15, 15, s.px));
  }
  const POWERUP_ICON_IDS = [
    "driftwood", "lily_pad", "lantern_ward", "turn_lantern",
    "firefly_jar", "seedling", "mist", "kite", "ferry", "twin_wick", "echo_chime", "stepping_stones",
    "fog", "skiff", "bait",
  ];

  // ---------------------------------------------------------------------------
  // Item cards: a bought item is a portrait card in the player's hand under the
  // board. An ink card with a frame in its tier's colour (I teal, II amber, III
  // cream), one gem per tier on the top edge, the item's icon in a night-sky
  // window, then two empty ink panels where the page writes the text (the pixel
  // fonts only have digits): the item's name, and under a dotted rule its
  // description, small in the hand and read when the card is shown enlarged.
  // ---------------------------------------------------------------------------
  const CARD_W = 36;
  const CARD_H = 52;
  const CARD_ART = { x: 3, y: 5, w: 30, h: 14 }; // the icon's window
  const CARD_NAME_Y = 20; // first row of the name panel (rows 20..28)
  const CARD_RULE_Y = 29; // the dotted rule between name and description
  const CARD_TEXT_Y = 31; // first row of the description panel (rows 31..48)
  const CARD_FRAME = { 1: T, 2: A, 3: C };

  /** The card's silhouette: a rectangle with two pixels cut off each corner. */
  function inCard(x, y) {
    const w = CARD_W - 1, h = CARD_H - 1;
    if (x < 0 || y < 0 || x > w || y > h) return false;
    const cx = Math.min(x, w - x), cy = Math.min(y, h - y);
    return cx + cy >= 2;
  }

  /**
   * Card-face sprite for an item: CARD_W x CARD_H, tier 1..3 (anything else reads
   * as 1). With `turn`, the turn icon sits on its top-right corner: using the item
   * takes the turn.
   */
  const cardCache = {};
  function itemCard(id, tier, opts) {
    const t = tier === 2 || tier === 3 ? tier : 1;
    const turn = !!(opts && opts.turn);
    const key = `${id}:${t}${turn ? ":turn" : ""}`;
    if (key in cardCache) return cardCache[key];
    const W = CARD_W, H = CARD_H, frame = CARD_FRAME[t];
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!inCard(x, y)) continue;
        const edge = !inCard(x - 1, y) || !inCard(x + 1, y) || !inCard(x, y - 1) || !inCard(x, y + 1);
        const ring = !inCard(x - 2, y) || !inCard(x + 2, y) || !inCard(x, y - 2) || !inCard(x, y + 2);
        s.set(x, y, edge ? K : ring ? frame : K);
      }
    }
    // The art window: night sky over a strip of river, framed in slate.
    const a = CARD_ART;
    for (let y = a.y - 1; y <= a.y + a.h; y++) {
      for (let x = a.x - 1; x <= a.x + a.w; x++) {
        const border = y === a.y - 1 || y === a.y + a.h || x === a.x - 1 || x === a.x + a.w;
        const corner = (y === a.y - 1 || y === a.y + a.h) && (x === a.x - 1 || x === a.x + a.w);
        if (corner) continue;
        const water = y >= a.y + a.h - 3;
        s.set(x, y, border ? S : water && ditherOn(x, y, y === a.y + a.h - 3 ? 0.25 : 0.5) ? T : K);
      }
    }
    for (const [x, y] of [[a.x + 3, a.y + 2], [a.x + 24, a.y + 1], [a.x + 26, a.y + 6], [a.x + 1, a.y + 8]]) s.set(x, y, S);
    const icon = (opts && opts.icon) || powerupIcon(id) || SPRITES.fireflyIcon;
    s.blitCentered(icon, a.x + (a.w >> 1), a.y + (a.h >> 1));
    // The rule under the name: slate dots, fading out towards the frame.
    for (let x = 6; x < W - 6; x += 2) s.set(x, CARD_RULE_Y, S);
    // Tier gems on the top edge: amber diamonds set in ink, each with a cream glint.
    for (let i = 0; i < t; i++) {
      const gx = (W >> 1) + Math.round((i - (t - 1) / 2) * 6), gy = 2;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.abs(dx) + Math.abs(dy);
          if (d <= 2) s.set(gx + dx, gy + dy, d === 2 ? K : d === 0 ? C : A);
        }
      }
    }
    // Clear of the third gem (it reaches x = 26), over the cut corner like a stamp.
    if (turn) s.blit(SPRITES.turnIcon, W - SPRITES.turnIcon.w, 0);
    return (cardCache[key] = makeSprite(`card_${id}_${t}${turn ? "_turn" : ""}`, W, H, s.px));
  }


  // The Kata, once the Stone Card (server/src/rules/stoneCard.ts): a 3x3 go board on a card,
  // cells row by row, 0 empty, 1 the owner's base stone, 2 their other one.
  // The grid is also drawn on its own, smaller, on each seat's row of the players panel.
  const CARD_GRID_STEP = 9; // card pixels between two lines of the 3x3 grid
  const CARD_GRID_SIZE = 2 * CARD_GRID_STEP + 9; // the grid's kaya, a mini stone's reach past the outer lines
  const CARD_GRID_SMALL_STEP = 6; // the players panel's: the same mini stones, the lines closer
  const CARD_GRID_Y = 5; // top row of the grid's kaya on the Stone Card
  const STONE_CARD_NAME_Y = 34; // first row of the Stone Card's name panel (rows 34..40)
  const STONE_CARD_TEXT_Y = 43; // first row of its small text (rows 43..48)

  /** A player's card cell -> board code for the stone drawn there (base = color, pattern = color + 4). */
  function cardCellCode(cell, playerColor) {
    return cell === 1 ? playerColor : cell === 2 ? patternCode(playerColor) : 0;
  }

  const cardGridCache = {};
  /** The card's 3x3 board: amber kaya, ink lines, the owner's mini stones where the card has them. */
  function cardGrid(cells, playerColor) {
    return kataGrid(cells, playerColor, CARD_GRID_STEP, "card_grid");
  }

  /** The same board 21x21 for the players panel: two neighbouring stones overlap by a pixel. */
  function cardGridSmall(cells, playerColor) {
    return kataGrid(cells, playerColor, CARD_GRID_SMALL_STEP, "card_grid_small");
  }

  function kataGrid(cells, playerColor, step, name) {
    const key = `${name}_${playerColor}:${Array.from(cells).join("")}`;
    if (key in cardGridCache) return cardGridCache[key];
    const N = 2 * step + 9, o = (N - 1 - 2 * step) >> 1;
    const s = new Surface(N, N);
    s.fill(A);
    for (let i = 0; i < 3; i++) {
      const at = o + i * step;
      for (let k = o; k <= o + 2 * step; k++) {
        s.set(at, k, K);
        s.set(k, at, K);
      }
    }
    for (let i = 0; i < 9; i++) {
      const spr = stoneSprite(cardCellCode(cells[i], playerColor), "mini");
      if (spr) s.blitCentered(spr, o + (i % 3) * step, o + Math.floor(i / 3) * step);
    }
    return (cardGridCache[key] = makeSprite(key, N, N, s.px));
  }

  const stoneCardCache = {};
  /** The Kata's face: an amber-framed card, the grid where an item's art would be, two panels for the page's text, the turn icon. */
  function stoneCard(cells, playerColor) {
    const key = `${playerColor}:${Array.from(cells).join("")}`;
    if (key in stoneCardCache) return stoneCardCache[key];
    const W = CARD_W, H = CARD_H;
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!inCard(x, y)) continue;
        const edge = !inCard(x - 1, y) || !inCard(x + 1, y) || !inCard(x, y - 1) || !inCard(x, y + 1);
        const ring = !inCard(x - 2, y) || !inCard(x + 2, y) || !inCard(x, y - 2) || !inCard(x, y + 2);
        s.set(x, y, edge ? K : ring ? A : K);
      }
    }
    const grid = cardGrid(cells, playerColor);
    const gx = (W - grid.w) >> 1;
    // A slate frame around the kaya, as the item cards frame their art.
    for (let y = CARD_GRID_Y - 1; y <= CARD_GRID_Y + grid.h; y++) {
      for (let x = gx - 1; x <= gx + grid.w; x++) {
        const corner = (y === CARD_GRID_Y - 1 || y === CARD_GRID_Y + grid.h) && (x === gx - 1 || x === gx + grid.w);
        if (!corner) s.set(x, y, S);
      }
    }
    s.blit(grid, gx, CARD_GRID_Y);
    for (let x = 6; x < W - 6; x += 2) s.set(x, STONE_CARD_TEXT_Y - 2, S);
    s.blit(SPRITES.turnIcon, W - SPRITES.turnIcon.w, 0); // playing it takes the turn, as an item's would
    return (stoneCardCache[key] = makeSprite(`stone_card_${key}`, W, H, s.px));
  }

  // A stall's stock, one tiny card per copy: a quarter of a hand card (9 x 13, the
  // same 9:13 ratio), its corners cut. A copy still for sale is a card back in its
  // tier's colour around ink, with a gem; a sold one only its outline, dotted in slate.
  const MINI_W = 9, MINI_H = 13;
  const inMini = (x, y) => x >= 0 && y >= 0 && x < MINI_W && y < MINI_H &&
    Math.min(x, MINI_W - 1 - x) + Math.min(y, MINI_H - 1 - y) >= 1;
  const miniCache = {};
  function miniCard(tier, state) {
    const t = tier === 2 || tier === 3 ? tier : 1;
    const gone = state === "gone";
    const key = `${t}:${gone ? "gone" : "left"}`;
    if (key in miniCache) return miniCache[key];
    const s = new Surface(MINI_W, MINI_H);
    s.fill(TRANSPARENT);
    const frame = CARD_FRAME[t];
    for (let y = 0; y < MINI_H; y++) {
      for (let x = 0; x < MINI_W; x++) {
        if (!inMini(x, y)) continue;
        const edge = !inMini(x - 1, y) || !inMini(x + 1, y) || !inMini(x, y - 1) || !inMini(x, y + 1);
        if (gone) {
          if (edge && ((x + y) & 1) === 0) s.set(x, y, S);
        } else {
          s.set(x, y, edge ? frame : K);
        }
      }
    }
    if (!gone) {
      const cx = MINI_W >> 1, cy = MINI_H >> 1;
      for (const [dx, dy] of [[0, -1], [-1, 0], [0, 0], [1, 0], [0, 1]]) s.set(cx + dx, cy + dy, frame);
    }
    return (miniCache[key] = makeSprite(`mini_card_${key.replace(":", "_")}`, MINI_W, MINI_H, s.px));
  }

  /** An empty place in the hand: the card's outline, dotted in slate. */
  let cardSlotSprite = null;
  function cardSlot() {
    if (cardSlotSprite) return cardSlotSprite;
    const W = CARD_W, H = CARD_H;
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!inCard(x, y)) continue;
        const edge = !inCard(x - 1, y) || !inCard(x + 1, y) || !inCard(x, y - 1) || !inCard(x, y + 1);
        if (edge && ((x + y) & 3) < 2) s.set(x, y, S);
      }
    }
    return (cardSlotSprite = makeSprite("card_slot", W, H, s.px));
  }

  /** Every sprite and animation, for sprite sheets and previews. */
  function catalog() {
    const out = [];
    for (const look of Object.keys(STONES))
      for (const shape of Object.keys(TEMPLATES))
        out.push({ name: `stone_${look}_${shape}`, frames: [STONES[look][shape]], fps: 1, group: "stones" });
    for (let p = 1; p <= 4; p++)
      out.push({ name: `preview_p${p}`, frames: [splitPreviewSprite(p)], fps: 1, group: "stones" });
    for (const k of Object.keys(SPRITES)) out.push({ name: k, frames: [SPRITES[k]], fps: 1, group: "props" });
    for (const k of Object.keys(ANIMS)) out.push({ name: k, frames: ANIMS[k].frames, fps: ANIMS[k].fps, group: "anims" });
    for (const id of POWERUP_ICON_IDS) out.push({ name: `icon_${id}`, frames: [powerupIcon(id)], fps: 1, group: "icons" });
    return out;
  }

  /** Render a string as a standalone sprite (for sprite sheets). */
  // ---------------------------------------------------------------------------
  // The header (ideas.md §11.8): plank buttons and the turn lantern.
  // ---------------------------------------------------------------------------

  /**
   * A wooden plank button, `w` x `h` pixels, drawn to size (a 9-slice: the
   * corners, edges and face are the same at any size, so it never blurs): an
   * ink outline with cut corners, the face, a cream bevel along the top and a
   * slate shadow under it. "hover" lights the face cream; "disabled" is ink with
   * a slate rim and no shadow.
   */
  function plankButton(w, h, state = "normal") {
    const s = new Surface(w, h);
    s.fill(TRANSPARENT);
    const off = state === "disabled";
    const rim = off ? S : K, face = off ? K : state === "hover" ? C : A, bevel = off ? K : C;
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w; x++) {
        const edgeX = x === 0 || x === w - 1, edgeY = y === 0 || y === h - 2;
        if (edgeX && edgeY) continue; // the cut corners
        s.set(x, y, edgeX || edgeY ? rim : y === 1 ? bevel : face);
      }
    }
    for (let x = 1; x < w - 1; x++) s.set(x, h - 1, off ? TRANSPARENT : S); // the shadow it stands on
    return makeSprite(`plank_${w}x${h}_${state}`, w, h, s.px);
  }

  /** A plank with a label in the big pixel font (or an icon sprite) centred on its face. */
  function plankLabel(label, state = "normal", opts = {}) {
    const pad = opts.pad ?? 3;
    const icon = typeof label === "string" ? null : label;
    const lw = icon ? icon.w : textWidth(FONT_BIG, label), lh = icon ? icon.h : FONT_BIG.height;
    const w = opts.w || lw + 2 * pad + 2, h = opts.h || lh + 6;
    const s = new Surface(w, h);
    s.fill(TRANSPARENT);
    s.blit(plankButton(w, h, state), 0, 0);
    const x = (w - lw) >> 1, y = 2 + ((h - 4 - lh) >> 1);
    if (icon) s.blit(icon, x, y);
    else drawText(s, FONT_BIG, label, x, y, state === "disabled" ? S : K);
    return makeSprite(`plank_${typeof label === "string" ? label : label.name}_${w}x${h}_${state}`, w, h, s.px);
  }

  // Leave: a little boat pushing off, for the plank that takes you away from the table.
  SPRITES.leaveBoat = sprite("leaveBoat", [
    "....K....",
    "...KC....",
    "..KCC....",
    "....K....",
    "KKKKKKKKK",
    ".KKKKKKK.",
  ]);

  /**
   * The turn lantern: a hanging paper lantern holding the player's two stones,
   * their solid one and their gray or transparent one. Lit amber on their turn,
   * slate while someone else plays.
   */
  const lanternCache = {};
  function turnLantern(color, lit) {
    const key = `${color}_${lit ? 1 : 0}`;
    if (lanternCache[key]) return lanternCache[key];
    const W = 17, H = 16;
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    const paper = lit ? A : S;
    s.set(8, 0, K); // the hook
    for (let x = 5; x <= 11; x++) s.set(x, 1, K); // the cap
    for (let x = 2; x <= 14; x++) { s.set(x, 2, K); s.set(x, 13, K); } // the rims
    // The paper: round-bellied, narrower at the rims than across the middle, with its ribs.
    for (let y = 3; y <= 12; y++) {
      const inset = y === 3 || y === 12 ? 1 : 0;
      for (let x = inset; x < W - inset; x++) s.set(x, y, x === inset || x === W - 1 - inset ? K : paper);
    }
    if (lit) for (let y = 3; y <= 12; y += 3) s.set(14, y, C); // a glint down its side
    for (let x = 5; x <= 11; x++) s.set(x, 14, K); // the bottom cap
    s.set(8, 15, lit ? A : S); // the tassel
    const base = stoneSprite(color, "mini"), pattern = stoneSprite(patternCode(color), "mini");
    if (base) s.blit(base, 1, 4);
    if (pattern) s.blit(pattern, 9, 4);
    return (lanternCache[key] = makeSprite(`turnLantern_${key}`, W, H, s.px));
  }

  // ---------------------------------------------------------------------------
  // Haiku points (ideas.md §11.11): each haiku's kanji, 7x7 carved into the kaya
  // on its points, 11x11 on its card. On the card each pixel belongs to one of
  // three stroke groups ("1", "2", "3"): one line collected draws the first
  // third of the character, two lines two thirds, the whole haiku all of it.
  // ---------------------------------------------------------------------------
  const HAIKU_GLYPHS = {
    moon: {
      7: [
        "..####.",
        "..#..#.",
        "..####.",
        "..#..#.",
        "..####.",
        ".#...#.",
        "#...##.",
      ],
      11: [
        "..2222222..",
        "..1.....2..",
        "..1.....2..",
        "..1333332..",
        "..1.....2..",
        "..1.....2..",
        "..1333332..",
        "..1.....2..",
        ".1......2..",
        ".1......2..",
        "1.....222..",
      ],
    },
    river: {
      7: [
        ".#..#.#",
        ".#..#.#",
        ".#..#.#",
        ".#..#.#",
        ".#..#.#",
        "#...#.#",
        "#.....#",
      ],
      11: [
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        ".1...2...3.",
        "1....2...3.",
        "1....2...3.",
        "1........3.",
      ],
    },
    tree: {
      7: [
        "...#...",
        "#######",
        "...#...",
        "..###..",
        ".#.#.#.",
        "#..#..#",
        "...#...",
      ],
      11: [
        ".....2.....",
        ".....2.....",
        "11111111111",
        "....222....",
        "...3.2.3...",
        "..3..2..3..",
        ".3...2...3.",
        "3....2....3",
        ".....2.....",
        ".....2.....",
        ".....2.....",
      ],
    },
  };

  /**
   * A haiku's kanji at `size` (7 for the board, 11 for the card) in `color`, the
   * strokes up to `level` (1-3) drawn solid and the rest (if `ghost`) as a faint
   * dotted outline; at size 7 it is always whole.
   */
  const glyphCache = {};
  function haikuGlyph(id, size, color = K, level = 3, ghost = S) {
    const key = `${id}_${size}_${color}_${level}_${ghost}`;
    if (glyphCache[key]) return glyphCache[key];
    const rows = (HAIKU_GLYPHS[id] || HAIKU_GLYPHS.moon)[size === 11 ? 11 : 7];
    const n = rows.length;
    const px = new Uint8Array(n * n).fill(TRANSPARENT);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const ch = rows[y][x];
        if (ch === ".") continue;
        const group = ch === "#" ? 1 : Number(ch);
        if (group <= level) px[y * n + x] = color;
        else if (ghost !== null && (x + y) % 2 === 0) px[y * n + x] = ghost;
      }
    }
    return (glyphCache[key] = makeSprite(`haiku_${key}`, n, n, px));
  }

  /**
   * A haiku's card, `level` 1-3: the item card's frame with a teal rim, its kanji
   * in the art window filled to the level reached, three level pips on the top
   * edge in place of the tier gems (amber for each line collected), and the turn
   * icon when the level's power takes the turn.
   */
  function haikuCard(id, level, opts) {
    const lv = Math.max(1, Math.min(3, level | 0));
    const turn = !!(opts && opts.turn);
    const key = `haiku:${id}:${lv}${turn ? ":turn" : ""}`;
    if (key in cardCache) return cardCache[key];
    const W = CARD_W, H = CARD_H;
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!inCard(x, y)) continue;
        const edge = !inCard(x - 1, y) || !inCard(x + 1, y) || !inCard(x, y - 1) || !inCard(x, y + 1);
        const ring = !inCard(x - 2, y) || !inCard(x + 2, y) || !inCard(x, y - 2) || !inCard(x, y + 2);
        s.set(x, y, edge ? K : ring ? T : K);
      }
    }
    // The art window: a night sky, the kanji glowing in it, a slate frame.
    const a = CARD_ART;
    for (let y = a.y - 1; y <= a.y + a.h; y++) {
      for (let x = a.x - 1; x <= a.x + a.w; x++) {
        const border = y === a.y - 1 || y === a.y + a.h || x === a.x - 1 || x === a.x + a.w;
        const corner = (y === a.y - 1 || y === a.y + a.h) && (x === a.x - 1 || x === a.x + a.w);
        if (corner) continue;
        s.set(x, y, border ? S : K);
      }
    }
    const glyph = haikuGlyph(id, 11, C, lv, S);
    s.blitCentered(glyph, a.x + (a.w >> 1), a.y + (a.h >> 1));
    for (let x = 6; x < W - 6; x += 2) s.set(x, CARD_RULE_Y, S);
    // Level pips on the top edge: a lit amber bead for each line collected, a hollow ring for each still to find.
    for (let i = 0; i < 3; i++) {
      const gx = (W >> 1) + (i - 1) * 6, gy = 2;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const d = Math.abs(dx) + Math.abs(dy);
          if (d > 2) continue;
          s.set(gx + dx, gy + dy, d === 2 ? K : i < lv ? (d === 0 ? C : A) : d === 1 ? S : K);
        }
      }
    }
    if (turn) s.blit(SPRITES.turnIcon, W - SPRITES.turnIcon.w, 0);
    return (cardCache[key] = makeSprite(`haiku_card_${id}_${lv}${turn ? "_turn" : ""}`, W, H, s.px));
  }

  // ---------------------------------------------------------------------------
  // The storm forecast as small pictures: a dial of one dot
  // per turn between two rolls, and the sky the next roll's odds make. Each comes
  // in two frames that main.js swaps, for the blink, the drift and the rain.
  // ---------------------------------------------------------------------------

  /** The skies, calmest first, the chance (0..1) each one starts at, and its beat: seconds for its two frames. */
  const STORM_SKIES = [
    { id: "clear", name: "clear", from: 0, beat: 2.4 },
    { id: "wisps", name: "wisps", from: 0.1, beat: 2.4 },
    { id: "clouding", name: "clouding over", from: 0.15, beat: 1.8 },
    { id: "overcast", name: "overcast", from: 0.25, beat: 1.8 },
    { id: "rain", name: "rain coming", from: 0.35, beat: 0.6 },
    { id: "thunder", name: "thunder brewing", from: 0.5, beat: 0.4 },
  ];

  /** The sky for a chance of `chance` (0..1) that the next roll breaks a storm. */
  function stormSkyOf(chance) {
    let sky = STORM_SKIES[0];
    for (const s of STORM_SKIES) if (chance >= s.from - 1e-9) sky = s;
    return sky;
  }

  const STORM_DIAL = 25;
  /**
   * The roll's timer: `total` dots round a ring, one per turn between two rolls,
   * clockwise from the top. The turns gone are slate, the ones to come amber; a
   * cream hand points at the next to go, which goes cream on frame 1. On the
   * last turn before the roll every dot left lights cream on frame 1.
   */
  function stormDial(total, left, frame) {
    const n = Math.max(1, total | 0), rest = Math.max(0, Math.min(n, left | 0)), gone = n - rest;
    const f = frame ? 1 : 0;
    const key = `dial:${n}:${rest}:${f}`;
    if (key in cardCache) return cardCache[key];
    const W = STORM_DIAL, c = W >> 1, r = c - 2;
    const s = new Surface(W, W);
    s.fill(TRANSPARENT);
    // A faint track under the dots, and the hub.
    for (let i = 0; i < 64; i++) {
      const a = (2 * Math.PI * i) / 64;
      s.set(c + Math.round(r * Math.cos(a)), c + Math.round(r * Math.sin(a)), T);
    }
    const big = n <= 12;
    const urgent = rest <= 1 && f === 1;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      const x = c + Math.round(r * Math.cos(a)), y = c + Math.round(r * Math.sin(a));
      const col = i < gone ? S : (i === gone && f) || urgent ? C : A;
      if (big) {
        s.set(x, y, col);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) s.set(x + dx, y + dy, col);
      } else {
        s.rect(x - (x < c ? 1 : 0), y - (y < c ? 1 : 0), 2, 2, col);
      }
    }
    const a = -Math.PI / 2 + (2 * Math.PI * Math.min(gone, n - 1)) / n;
    for (let t = 2; t <= r - 4; t += 0.5) s.set(c + Math.round(t * Math.cos(a)), c + Math.round(t * Math.sin(a)), C);
    s.rect(c - 1, c - 1, 3, 3, A);
    s.set(c, c, C);
    return (cardCache[key] = makeSprite(`storm_dial_${n}_${rest}_${f}`, W, W, s.px));
  }

  const SKY_W = 48, SKY_H = 25;

  /** A cloud: a few round puffs on a flat bottom at `base`, `fill` inside, a rim of `edge`, `under` on its lowest rows. */
  function drawCloud(s, cx, base, scale, fill, edge, under) {
    const puffs = [[-7, 3], [-2, 5], [4, 4], [8, 2.5]].map(([dx, r]) => [cx + dx * scale, base - r * scale, r * scale]);
    const inside = (x, y) => y <= base && puffs.some(([px, py, r]) => (x - px) ** 2 + (y - py) ** 2 <= r * r + 0.5);
    const x0 = Math.floor(cx - 12 * scale), x1 = Math.ceil(cx + 12 * scale), y0 = Math.floor(base - 11 * scale);
    for (let y = y0 - 1; y <= base + 1; y++) {
      for (let x = x0 - 1; x <= x1 + 1; x++) {
        if (inside(x, y)) s.set(x, y, y >= base - 1 && under !== undefined ? under : fill);
        else if (inside(x + 1, y) || inside(x - 1, y) || inside(x, y + 1) || inside(x, y - 1)) s.set(x, y, edge);
      }
    }
  }
  function drawMoon(s, cx, cy) {
    for (let y = -5; y <= 5; y++) {
      for (let x = -5; x <= 5; x++) {
        if (x * x + y * y > 26) continue;
        if ((x - 3) ** 2 + (y + 1) ** 2 <= 20) continue;
        s.set(cx + x, cy + y, C);
      }
    }
  }

  /**
   * The sky for one of STORM_SKIES, in frame 0 or 1, in a night window framed in
   * slate like a card's art: a moon and twinkling stars; wisps drifting over the
   * moon; a cloud closing in; two heavy clouds; rain falling from them; and at
   * last heavier rain under an amber bolt that flickers.
   */
  function stormSky(id, frame) {
    const f = frame ? 1 : 0;
    const key = `sky:${id}:${f}`;
    if (key in cardCache) return cardCache[key];
    const W = SKY_W, H = SKY_H;
    const s = new Surface(W, H);
    s.fill(TRANSPARENT);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const border = y === 0 || y === H - 1 || x === 0 || x === W - 1;
        const corner = (y === 0 || y === H - 1) && (x === 0 || x === W - 1);
        if (!corner) s.set(x, y, border ? S : K);
      }
    }
    const inner = new Surface(W - 2, H - 2);
    inner.fill(TRANSPARENT);
    const star = (x, y, bright) => {
      inner.set(x, y, C);
      if (bright) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) inner.set(x + dx, y + dy, S);
    };
    const stars = [[22, 4], [30, 9], [38, 3], [42, 14], [27, 17], [34, 19]];
    if (id === "clear" || id === "wisps") {
      drawMoon(inner, 10, 10);
      stars.forEach(([x, y], i) => (id === "clear" || i % 2 === 0) && star(x, y, (i + f) % 3 === 0));
      if (id === "wisps") {
        for (let x = 0; x < 20; x++) if (x % 7 !== 6) inner.set(3 + f + x, 12, S);
        for (let x = 0; x < 16; x++) if (x % 6 !== 5) inner.set(20 - f + x, 7, S);
        for (let x = 0; x < 12; x++) if (x % 5 !== 4) inner.set(30 + f + x, 16, S);
      }
    } else if (id === "clouding") {
      drawMoon(inner, 10, 9);
      star(38, 3, f === 1);
      star(42, 12, f === 0);
      drawCloud(inner, 22 + f, 19, 1, C, S, S);
    } else {
      const rain = id === "rain" || id === "thunder";
      const heavy = id === "thunder";
      if (rain) {
        for (let x = 2; x < W - 4; x += heavy ? 3 : 4) {
          for (let k = 0; k < 2; k++) {
            const y = 13 + ((x * 3 + k * 5 + f * 3) % 9);
            inner.set(x, y, T);
            inner.set(x, y + 1, T);
            if (heavy) inner.set(x - 1, y + 2, T);
          }
        }
      }
      drawCloud(inner, 15 + f, 11, 1, S, C, T);
      drawCloud(inner, 31 - f, 13, 1, S, C, T);
      if (heavy && f === 0) {
        // The bolt, out of the clouds' seam: an amber zigzag with a cream core.
        const path = [[26, 13], [25, 14], [24, 15], [23, 16], [24, 16], [25, 16], [26, 16], [25, 17], [24, 18], [23, 19], [22, 20], [21, 21], [21, 22]];
        for (const [x, y] of path) inner.set(x + 1, y, A);
        for (const [x, y] of path) inner.set(x, y, C);
      }
    }
    s.blit(makeSprite("sky_inner", W - 2, H - 2, inner.px), 1, 1);
    return (cardCache[key] = makeSprite(`storm_sky_${id}_${f}`, W, H, s.px));
  }

  // ---------------------------------------------------------------------------
  // The sky over the far bank (main.js drawSky): the forecast itself, a night sky in
  // the row above the scene with the header's planks and the forecast's words in it.
  // The moon and the clouds keep to the room those leave, on every board size.
  // ---------------------------------------------------------------------------
  const BAND_H = 21; // the row: as tall as the header and the gap under it were
  const SKY_CLOUD_REACH = 11; // how far a cloud reaches either side of its middle
  const SKY_CLOUD_COUNTS = { clouding: [0, 2], overcast: [3, 2], rain: [4, 2], thunder: [5, 3] }; // [left of the turn, right of the words]
  const SKY_BOLT = [[0, 0], [-1, 1], [-2, 2], [-3, 3], [-2, 3], [-1, 3], [0, 3], [-1, 4], [-2, 5], [-3, 6], [-4, 7], [-5, 8], [-5, 9]];

  /** Where things go at scene width W; `guards` are the [from, to] columns no cloud may reach. */
  function skyPlan(W) {
    const mid = W >> 1, moonX = mid + 36, wordsX = moonX + 14, wordsW = 80;
    return {
      mid, moonX, wordsX, wordsW,
      guards: [[0, 86], [mid - 26, mid + 26], [wordsX - 3, wordsX + wordsW + 3], [W - 58, W]],
      left: [98, mid - 39], right: [wordsX + wordsW + 16, W - 71],
    };
  }

  /** Up to `n` middles spread over [x0, x1], 24 columns or more apart. */
  function skySpread([x0, x1], n) {
    if (!n || x1 < x0) return [];
    const room = Math.min(n, Math.floor((x1 - x0) / 24) + 1);
    return Array.from({ length: room }, (_, i) => Math.round(room === 1 ? (x0 + x1) / 2 : x0 + (i * (x1 - x0)) / (room - 1)));
  }

  /** The clouds of a sky at width W: [[middle, base], ...]. */
  function skyClouds(id, W) {
    const c = SKY_CLOUD_COUNTS[id];
    if (!c) return [];
    const plan = skyPlan(W);
    return skySpread(plan.left, c[0]).concat(skySpread(plan.right, c[1])).map((x, i) => [x, [11, 13, 10, 12][i % 4]]);
  }

  const unlitCache = new Map();
  /** A hanging lantern gone out: the same shape in ink with a slate edge. */
  function unlitLantern(spr) {
    if (unlitCache.has(spr.name)) return unlitCache.get(spr.name);
    const at = (x, y) => (x < 0 || y < 0 || x >= spr.w || y >= spr.h ? TRANSPARENT : spr.px[y * spr.w + x]);
    const s = new Surface(spr.w, spr.h);
    s.fill(TRANSPARENT);
    for (let y = 0; y < spr.h; y++) for (let x = 0; x < spr.w; x++) {
      if (at(x, y) === TRANSPARENT) continue;
      s.set(x, y, [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) => at(x + dx, y + dy) === TRANSPARENT) ? S : K);
    }
    const out = makeSprite(`${spr.name}_unlit`, spr.w, spr.h, s.px);
    unlitCache.set(spr.name, out);
    return out;
  }

  const skyCache = new Map();
  /**
   * One of STORM_SKIES as the band over a scene W wide, in frame 0 or 1: stars and the
   * moon, wisps, then more and heavier clouds, rain, and at last a flash. In the rain and
   * the thunder the clouds hold still and only the rain and the flash move.
   */
  function skyBand(W, id, frame) {
    const f = frame ? 1 : 0, key = `${W}:${id}:${f}`;
    if (skyCache.has(key)) return skyCache.get(key);
    const plan = skyPlan(W);
    const s = new Surface(W, BAND_H);
    s.fill(K);
    const open = (x) => !plan.guards.some(([a, b]) => x > a && x < b);
    // A teal glow along the horizon, far hills black against it: the sky ends at the far bank.
    for (const [y, coverage] of [[14, 0.06], [15, 0.125], [16, 0.25], [17, 0.35], [18, 0.5], [19, 0.6], [20, 0.7]]) {
      for (let x = 0; x < W; x++) if (ditherOn(x, y, coverage)) s.set(x, y, T);
    }
    for (let x = 0; x < W; x++) {
      const top = BAND_H - Math.round(3 + 1.7 * Math.sin(x * 0.031 + 1) + 1.2 * Math.sin(x * 0.083));
      for (let y = top; y < BAND_H; y++) s.set(x, y, K);
    }
    let seed = 91;
    const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const stars = Array.from({ length: 54 }, () => [Math.floor(r() * W), 1 + Math.floor(r() * (BAND_H - 9))]);
    const shown = { clear: 54, wisps: 30, clouding: 16, overcast: 6 }[id] || 0;
    stars.slice(0, shown).forEach(([x, y], i) => {
      if (!open(x)) return;
      s.set(x, y, C);
      if ((i + f) % 3 === 0) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) s.set(x + dx, y + dy, S);
    });
    if (id === "clear" || id === "wisps" || id === "clouding") drawMoon(s, plan.moonX, 7);
    if (id === "wisps") {
      for (const [x0, y, n] of [[100, 6, 46], [160, 11, 34], [plan.right[0], 5, 40], [plan.right[0] + 6, 11, 30]]) {
        for (let x = 0; x < n; x++) if (x % 7 !== 6 && open(x0 + x + f)) s.set(x0 + x + f, y, S);
      }
    }
    const clouds = skyClouds(id, W), wet = id === "rain" || id === "thunder";
    if (wet) {
      for (const [cx, base] of clouds) for (let x = cx - 9; x < cx + 10; x += id === "thunder" ? 3 : 4) for (let k = 0; k < 2; k++) {
        const y = base + 1 + ((x * 3 + k * 3 + f * 2) % Math.max(1, BAND_H - base - 2));
        s.set(x, y, T);
        if (y + 1 < BAND_H) s.set(x, y + 1, T);
      }
    }
    const drift = wet ? 0 : f;
    clouds.forEach(([cx, base], i) => {
      const heavy = id !== "clouding";
      drawCloud(s, cx + (i % 2 ? -drift : drift), base, 1, heavy ? S : C, heavy ? C : S, heavy ? T : S);
    });
    if (id === "thunder" && f === 0 && clouds.length) {
      const near = clouds[clouds.length - 2] || clouds[0];
      for (const [dx, dy] of SKY_BOLT) { s.set(near[0] + 15 + dx, 11 + dy, A); s.set(near[0] + 14 + dx, 11 + dy, C); }
    }
    skyCache.set(key, s);
    return s;
  }

  function textSprite(font, text, color) {
    const w = Math.max(1, textWidth(font, text)), h = font.height;
    const s = new Surface(w, h);
    s.fill(TRANSPARENT);
    drawText(s, font, text, 0, 0, color);
    return makeSprite(`text_${font.name}_${text}`, w, h, s.px);
  }

  return {
    PALETTE,
    PALETTE_RGB,
    PALETTE_WORDS,
    TRANSPARENT,
    INDEX: { K, C, A, T, S },
    BAYER4,
    ditherOn,
    LIGHT,
    SHADE,
    sprite,
    flipX,
    silhouette,
    makeSprite,
    STONES,
    STONE_LOOKS,
    STONE_TEMPLATE_15,
    TEMPLATES,
    LOOKS,
    lookForCode,
    patternCode,
    stoneSprite,
    stoneWithText,
    lobbyStoneCode,
    lobbyStoneLooks,
    LOBBY_STONE_CODES,
    splitPreviewSprite,
    DRIFTWOOD,
    pieceSprite,
    isPlayerStoneCode,
    GREY_STONE,
    powerupIcon,
    POWERUP_ICON_IDS,
    CARD_W,
    CARD_H,
    CARD_NAME_Y,
    CARD_TEXT_Y,
    itemCard,
    miniCard,
    cardSlot,
    cardGrid,
    cardGridSmall,
    stoneCard,
    CARD_GRID_STEP,
    CARD_GRID_SIZE,
    CARD_GRID_Y,
    STONE_CARD_NAME_Y,
    STONE_CARD_TEXT_Y,
    SPRITES,
    ANIMS,
    FONT_SMALL,
    FONT_BIG,
    plankButton,
    plankLabel,
    turnLantern,
    haikuGlyph,
    haikuCard,
    STORM_SKIES,
    stormSkyOf,
    stormDial,
    stormSky,
    SKY_H: BAND_H,
    SKY_CLOUD_REACH,
    skyPlan,
    skyClouds,
    skyBand,
    unlitLantern,
    textWidth,
    drawText,
    textSprite,
    Surface,
    catalog,
  };
});

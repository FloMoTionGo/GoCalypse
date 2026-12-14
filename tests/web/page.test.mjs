// web/index.html as shipped (security-and-hardening, tasks/security_fixes T3):
// every script comes from the site itself, the vendored colyseus.js is the
// version tests/package.json pins, and a Content Security Policy allows no
// inline script.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { TESTS, WEB } from "../lib/paths.mjs";

const html = () => fs.readFileSync(path.join(WEB, "index.html"), "utf8");

test("index.html loads every script from the site itself, none from another origin", () => {
  const srcs = [...html().matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map((m) => m[1]);
  assert.ok(srcs.length >= 5, `scripts: ${srcs.join(", ")}`);
  for (const src of srcs) assert.doesNotMatch(src, /^(https?:)?\/\//, `${src} is loaded from elsewhere`);
  assert.ok(srcs.some((s) => /colyseus\.js$/.test(s)), "colyseus.js is among them");
});

test("the vendored colyseus.js is the version tests/package.json pins", () => {
  const pinned = JSON.parse(fs.readFileSync(path.join(TESTS, "package.json"), "utf8")).devDependencies["colyseus.js"];
  const require = createRequire(path.join(TESTS, "package.json"));
  const dist = fs.readFileSync(path.join(path.dirname(require.resolve("colyseus.js/package.json")), "dist", "colyseus.js"));
  const vendored = fs.readFileSync(path.join(WEB, "vendor", "colyseus.js"));
  assert.ok(dist.equals(vendored), `web/vendor/colyseus.js is, byte for byte, colyseus.js ${pinned}'s dist/colyseus.js`);
});

test("index.html declares a Content Security Policy that allows no inline script", () => {
  const page = html();
  const m = page.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i); // the policy itself holds single quotes
  assert.ok(m, "a Content-Security-Policy meta tag");
  const directives = Object.fromEntries(
    m[1].split(";").map((d) => d.trim()).filter(Boolean).map((d) => { const [name, ...values] = d.split(/\s+/); return [name, values]; })
  );
  assert.deepEqual(directives["default-src"], ["'self'"]);
  assert.deepEqual(directives["script-src"], ["'self'"]);
  assert.ok(directives["img-src"]?.includes("data:"), "sprites become data: URLs");
  assert.ok(directives["connect-src"], "the Server field may point at any server");
  assert.doesNotMatch(m[1], /unsafe-inline|unsafe-eval/);
  assert.ok(page.indexOf("Content-Security-Policy") < page.indexOf("<script"), "the policy comes before the first script, or it would not cover it");
});

// The page says it is dark (REVIEW.md D1), so dialogs scroll with a dark
// scrollbar and the browser chrome matches the ink.
test("index.html names its theme colour, and style.css declares a dark colour scheme", () => {
  assert.match(html(), /<meta name="theme-color" content="#1f1a24"/);
  const css = fs.readFileSync(path.join(WEB, "style.css"), "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  assert.match(root, /color-scheme:\s*dark/, "color-scheme: dark on :root");
});

test("index.html makes the notice under the hand a live region, so a refusal is read out", () => {
  assert.match(html(), /<p id="notice"[^>]*role="status"/);
});

// Review U2: the welcome used to be a 550-word rules essay. The essentials
// (capture, left vs right click, four passes end it) stay in view; scoring and
// the four-colours detail sit folded under their own summaries.
test("index.html keeps the welcome's essentials under 110 static words and folds scoring under its own summary", () => {
  const h = html();
  const start = h.indexOf('<dialog id="welcome"');
  const dialog = h.slice(start, h.indexOf("</dialog>", start));
  const inView = dialog.replace(/<details[\s\S]*?<\/details>/g, "").replace(/<section[\s\S]*?<\/section>/g, "");
  const words = inView.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").split(/\s+/).filter(Boolean);
  assert.ok(words.length < 110, `${words.length} static words before the folds: ${words.join(" ")}`);
  assert.match(inView, /all four players pass/i, "the essentials still say how the game ends");
  const fold = dialog.match(/<details[^>]*id="welcome-scoring-fold"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(fold, "a details#welcome-scoring-fold");
  assert.match(fold[1], /<summary>[^<]*scoring/i, "its summary names scoring");
  assert.match(fold[1], /id="welcome-scoring"/, "the scoring paragraph is inside it");
});

// P4 (inbox 2026-12-13): the table's own facts sit in a box above the rules. main.js fills it from the state,
// so the page itself carries none of its words.
test("index.html has an empty, hidden \"This table\" box above How to play, outside every fold (P4)", () => {
  const h = html();
  const start = h.indexOf('<dialog id="welcome"');
  const dialog = h.slice(start, h.indexOf("</dialog>", start));
  const box = dialog.match(/<section[^>]*id="welcome-table"[^>]*hidden[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(box, "a hidden section#welcome-table");
  assert.match(box[1], /<h3>This table<\/h3>/);
  assert.match(box[1], /id="welcome-table-facts"/);
  assert.ok(dialog.indexOf('id="welcome-table"') < dialog.indexOf("<h3>How to play</h3>"), "above How to play");
  assert.ok(!/<details[^>]*>(?:(?!<\/details>)[\s\S])*id="welcome-table"/.test(dialog), "not inside a details");
});

// Inbox P6a: a hosted table's host starts the game from a START plank in the header, beside ADD BOTS, and a
// guest reads whom the table waits for in a note there. Both stay hidden until the page has a hosted, waiting table.
test("index.html has a hidden START plank in the header's turn area and a hidden note under the hand (P6a)", () => {
  const h = html();
  const start = h.indexOf('<div id="hdr-turn"');
  const turn = h.slice(start, h.indexOf("</header>", start));
  assert.match(turn, /<button[^>]*id="start-button"[^>]*class="plank"[^>]*hidden|<button[^>]*class="plank"[^>]*id="start-button"[^>]*hidden/, "a hidden plank#start-button");
  assert.ok(turn.indexOf('id="start-button"') < turn.indexOf('id="result-button"') && turn.indexOf('id="bots-button"') < turn.indexOf('id="start-button"'), "after ADD BOTS, before RESULTS");
  const foot = h.slice(h.indexOf('<div id="game-foot"'));
  assert.match(foot, /<p[^>]*id="start-note"[^>]*hidden/, "a hidden #start-note in the foot, under the hand");
  assert.ok(foot.indexOf('id="start-note"') < foot.indexOf('id="board-hint"'), "above the click hint");
});

// Inbox P6b to P6d: a hosted table's waiting room is a hidden section at the top of the welcome dialog (a seat list,
// the board and scoring menus, START), opened by a TABLE plank in the header.
test("index.html has a hidden waiting room above This table, and a hidden TABLE plank in the header (P6)", () => {
  const h = html();
  const turn = h.slice(h.indexOf('<div id="hdr-turn"'), h.indexOf("</header>"));
  assert.match(turn, /<button[^>]*id="table-button"[^>]*hidden|<button[^>]*class="plank"[^>]*id="table-button"[^>]*hidden/, "a hidden plank#table-button");
  const start = h.indexOf('<dialog id="welcome"');
  const dialog = h.slice(start, h.indexOf("</dialog>", start));
  const room = dialog.match(/<section[^>]*id="welcome-room"[^>]*hidden[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(room, "a hidden section#welcome-room");
  assert.match(room[1], /<ol[^>]*id="welcome-room-seats"/, "the seat list");
  assert.match(room[1], /<select[^>]*id="room-size"[\s\S]*?value="9"[\s\S]*?value="13"[\s\S]*?value="19"[\s\S]*?value="25"/, "the board menu, 9 to 25");
  assert.match(room[1], /<select[^>]*id="room-scoring"[\s\S]*?value="gocalypse"[\s\S]*?value="japanese"[\s\S]*?value="chinese"/, "the scoring menu");
  assert.match(room[1], /<button[^>]*id="welcome-room-start"[^>]*hidden/, "a hidden START");
  assert.ok(dialog.indexOf('id="welcome-room"') < dialog.indexOf('id="welcome-table"'), "above This table");
  assert.ok(!/<details[^>]*>(?:(?!<\/details>)[\s\S])*id="welcome-room"/.test(dialog), "not inside a details");
});

// Review U4: the error sentences live in web/errorCopy.js, which main.js and
// replayView.js both use, so it loads before them.
test("index.html loads errorCopy.js from the site before main.js and replayView.js", () => {
  const h = html();
  const at = (src) => h.indexOf(`<script src="${src}"></script>`);
  assert.ok(at("errorCopy.js") >= 0, "a script tag for errorCopy.js");
  assert.ok(at("errorCopy.js") < at("main.js"), "before main.js");
  assert.ok(at("errorCopy.js") < at("replayView.js"), "before replayView.js");
});

// Review U7, the small things: the Server field's keyboard, the heading levels,
// the keys listed in How to play, and Leave asking in the page's own dialog.
test("index.html's Server field asks for a URL keyboard and turns off autocomplete and autocapitalize (U7)", () => {
  const input = html().match(/<input id="server-input"[^>]*>/);
  assert.ok(input, "the Server field");
  assert.match(input[0], /autocomplete="off"/);
  assert.match(input[0], /autocapitalize="off"/);
  assert.match(input[0], /inputmode="url"/);
});

test("index.html's headings never skip a level outside the dialogs, so the game's panels sit under a heading for the table (U7)", () => {
  const page = html().replace(/<!--[\s\S]*?-->/g, "").replace(/<dialog[\s\S]*?<\/dialog>/g, "");
  const levels = [...page.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
  assert.ok(levels.length >= 2, `headings: ${levels.join(" ")}`);
  levels.reduce((prev, level) => {
    assert.ok(level <= prev + 1, `h${prev} is followed by h${level}: ${levels.join(" ")}`);
    return level;
  }, 0);
  const game = page.slice(page.indexOf('<section id="game"'));
  assert.match(game, /<h2\b[^>]*>[^<]+<\/h2>/, "the game section has its own h2");
});

test("How to play lists every key a button's title names, under Reading the board (U7)", () => {
  const h = html();
  const named = { "left arrow": "←", "right arrow": "→" };
  const keys = [...h.matchAll(/title="[^"]*\(([^)]+)\)"/g)].map((m) => named[m[1]] || m[1]);
  assert.ok(keys.length >= 5, `keys in titles: ${keys.join(", ")}`);
  const fold = h.match(/<summary>Reading the board<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(fold, "the Reading the board fold");
  const listed = new Set([...fold[1].matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((m) => m[1]));
  for (const key of keys) assert.ok(listed.has(key), `${key} is listed: ${[...listed].join(", ")}`);
});

test("index.html asks before leaving with the page's own dialog, Stay and Leave, and main.js never calls the browser's confirm (U7)", () => {
  const dialog = html().match(/<dialog id="leave-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(dialog, "a dialog#leave-dialog");
  assert.match(dialog[0], /aria-labelledby="leave-title"/);
  assert.match(dialog[0], /<button id="leave-stay"[^>]*>Stay<\/button>/);
  assert.match(dialog[0], /<button id="leave-confirm"[^>]*>Leave<\/button>/);
  const main = fs.readFileSync(path.join(WEB, "main.js"), "utf8");
  assert.doesNotMatch(main, /\bconfirm\(\s*[`'"]/, "no confirm(...) call");
});

// Review D3: the uppercase tracked label on every heading was the generic eyebrow
// pattern. Headings and labels show as they are written, sentence case, in amber.
test("style.css uppercases nothing: headings and labels show as written, the headings in amber (D3)", () => {
  const css = fs.readFileSync(path.join(WEB, "style.css"), "utf8");
  assert.doesNotMatch(css, /text-transform:\s*uppercase/, "no uppercase");
  for (const sel of [".panel h3", ".welcome-body h3", ".welcome-more > summary", "#weather .label"]) {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}"));
    assert.ok(rule, `a rule for ${sel}`);
    assert.match(rule[1], /color:\s*var\(--amber\)/, `${sel} in amber`);
  }
});

test("welcome: the six bots keep their ids and names, and Honte never visits the Night Market", () => {
  const main = fs.readFileSync(path.join(WEB, "main.js"), "utf8");
  const options = [...main.matchAll(/\{ id: "(\w+)", name: "(\w+)", kind: "([^"]+)", items: (\d), itemsLabel: "[^"]+",\s*desc: "([^"]+)" \}/g)].map((m) => ({ id: m[1], name: m[2], desc: m[5], items: Number(m[4]) }));
  assert.deepEqual(options.map((o) => `${o.id}:${o.name}`), ["pure:Honte", "careful:Atsumi", "pattern:Moyo", "balanced:Seme", "items:Tenuki", "shark:Ko"]);
  const honte = options[0];
  assert.match(honte.desc, /Never visits the Night Market/);
  assert.equal(honte.items, 0);
});

// All six bots read ahead (tasks/2026-11-29_all_read): the welcome screen says so once, for all of them.
test("welcome: the bots' intro says all six read ahead, and no single bot's line claims it", () => {
  const main = fs.readFileSync(path.join(WEB, "main.js"), "utf8");
  const intro = main.match(/welcomeBotsIntroEl\.textContent =([\s\S]*?);\r?\n/);
  assert.ok(intro, "the intro above the bot list");
  assert.match(intro[1], /All six read ahead/);
  const options = [...main.matchAll(/\{ id: "(\w+)", name: "(\w+)", kind: "([^"]+)", items: (\d), itemsLabel: "[^"]+",\s*desc: "([^"]+)" \}/g)].map((m) => ({ id: m[1], name: m[2], desc: m[5] }));
  assert.equal(options.length, 6);
  for (const o of options) assert.doesNotMatch(o.desc, /reads ahead/i, o.name);
});

// The storm over the islands (2026-12-07): the scene's weather layer comes after the
// players' rows, so it draws above them, and it takes no clicks.
test("index.html: the board's weather layer is a canvas after the players' rows, so the rain falls over them", () => {
  const page = html();
  const at = page.indexOf('<div id="players">');
  const layer = page.match(/<canvas id="board-weather"[^>]*>/);
  assert.ok(at > 0 && layer, "both are on the page");
  assert.ok(layer.index > at, "the layer comes after the rows");
  assert.match(layer[0], /aria-hidden="true"/);
  assert.match(layer[0], /class="px"/);
});

// E-mail notices (tasks/2026-12-06_correspondence_email): a plank at a correspondence table opens a dialog
// to give an address. Every control in it has a name a screen reader reads, and the plank begins hidden:
// main.js shows it only when the server says it sends mail.
test("index.html's mail dialog names itself, its address field and its status line, and the MAIL plank begins hidden with a name of its own", () => {
  const h = html();
  const dialog = h.match(/<dialog id="mail-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(dialog, "a dialog#mail-dialog");
  assert.match(dialog[0], /aria-labelledby="mail-title"/);
  assert.match(dialog[0], /<h2 id="mail-title">[^<]+<\/h2>/);
  const input = dialog[0].match(/<input id="mail-input"[^>]*>/);
  assert.ok(input, "the address field");
  assert.match(input[0], /type="email"/);
  assert.match(input[0], /autocomplete="email"/);
  assert.match(input[0], /aria-label="E-mail address"/);
  assert.match(input[0], /maxlength="254"/);
  assert.match(input[0], /spellcheck="false"/);
  assert.match(dialog[0], /<button id="mail-send"[^>]*>Send<\/button>/);
  assert.match(dialog[0], /<button id="mail-stop"[^>]*hidden[^>]*>[^<]+<\/button>/, "Stop starts hidden");
  assert.match(dialog[0], /<button id="mail-close"[^>]*aria-label="Close"/);
  assert.match(dialog[0], /<p id="mail-status"[^>]*role="status"/);
  assert.match(h, /<button id="mail-button" class="plank"[^>]*aria-label="E-mail me when it's my turn"[^>]*hidden/);
});

// The fingerpost in the river (tasks/2026-11-28_lobby_sign, mock B), in a real browser: one post
// right of the title carries two boards, Replays over How to play. They open what the footer's
// links open; the links stay, as the second way in and the one for the keyboard. Under the scene
// only Play, the status line and the links take room. Tests in this file share one page, in order.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { wait } from "../lib/harness.mjs";
import { guiRig } from "./page.mjs";

let rig, b;
const size = async (width, height) => {
  await b.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await wait(500);
};

before(async () => {
  rig = await guiRig();
  b = rig.browser;
  await b.load(rig.url({ name: "Walker", nowelcome: "1" }));
  await b.waitFor("joinButton.disabled === false", 15000, "the page-load rejoin to answer");
  await size(1920, 950);
});
after(async () => rig?.close());

const POST = `(() => {
  const el = document.getElementById("water-post");
  if (!el) return null;
  const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; };
  const logo = document.getElementById("logo"), l = box(logo), g = window.GoLogo.geometry();
  return {
    hidden: el.hidden, post: box(el), river: l, mid: l.left + l.w / 2, u: l.w / g.W, islandTop: l.top + (g.islandTop * l.h) / g.H,
    boards: Array.from(el.querySelectorAll("button")).map((x) => ({ id: x.id, text: x.textContent.trim(), tab: x.tabIndex, aria: x.getAttribute("aria-hidden"), box: box(x) })),
  };
})()`;

test("water post: a fingerpost stands in the river right of the title, Replays over How to play", async () => {
  const p = await b.ev(POST);
  assert.ok(p, "the post is on the page");
  assert.equal(p.hidden, false, "and on show in a 1920 wide window");
  assert.deepEqual(p.boards.map((x) => x.text), ["Replays", "How to play"]);
  const [rep, help] = p.boards;
  assert.ok(rep.box.h > 0 && help.box.h > 0 && rep.box.bottom <= help.box.top + 1, "Replays is the upper board");
  for (const x of p.boards) {
    assert.ok(x.box.left >= p.river.left && x.box.right <= p.river.right && x.box.top >= p.river.top, `${x.text} is inside the river`);
    assert.ok(x.box.left > p.mid + 229 * p.u, `${x.text} is right of the word: ${x.box.left} against ${p.mid + 229 * p.u}`);
    assert.ok(x.box.bottom < p.islandTop, `${x.text} is over the island's top line, clear of the lobby islets`);
  }
  rig.assertClean();
});

test("water post: its Replays board opens the replays, and its How to play board the rules", async () => {
  await rig.clickEl("#post-replays");
  await b.waitFor("document.getElementById('replays').open", 3000, "the replays");
  await b.key("Escape");
  await b.waitFor("!document.getElementById('replays').open", 3000, "the replays to close");
  await rig.clickEl("#post-help");
  await b.waitFor("welcomeEl.open", 3000, "How to play");
  await b.key("Escape");
  await b.waitFor("!welcomeEl.open", 3000, "the rules to close");
});

test("water post: the footer keeps its links, and the boards stay out of the tab order", async () => {
  const p = await b.ev(POST);
  for (const x of p.boards) {
    assert.equal(x.tab, -1, `${x.text} is not a tab stop`);
    assert.equal(x.aria, "true", `${x.text} is the mouse's way; the link is the named one`);
  }
  const links = await b.ev(`Array.from(document.querySelectorAll("#home-footer button, #home-footer a, #home-footer summary")).map((e) => e.textContent.trim().replace(/:.*/, ""))`);
  assert.deepEqual(links, ["How to play", "Replays", "Server", "GitHub"]);
});

test("water post: under the scene the tagline and the nobody-waiting line take no room", async () => {
  await b.waitFor("/Nobody is waiting/.test(document.getElementById('lobby-presence').textContent)", 12000, "the first answer of who is waiting");
  const r = await b.ev(`(() => {
    const t = document.querySelector("#lobby .tagline").getBoundingClientRect(), p = document.getElementById("lobby-presence").getBoundingClientRect();
    return { tag: [t.width, t.height], presence: [p.width, p.height], text: document.querySelector("#lobby .tagline").textContent.length };
  })()`);
  assert.ok(r.tag[0] <= 1 && r.tag[1] <= 1, `the tagline takes no room: ${r.tag}`);
  assert.ok(r.text > 0, "its words stay for screen readers");
  assert.deepEqual(r.presence, [0, 0], "nobody waiting: no line");
});

test("water post: on the narrowest river the post is away, and the links remain", async () => {
  await size(1280, 1340);
  try {
    const p = await b.ev(POST);
    assert.ok(p, "the post is on the page");
    assert.equal(p.hidden, true, `no water for it beside the word on a river ${Math.round(p.river.w / p.u)} wide`);
    assert.equal(await b.ev("document.getElementById('home-replays').getBoundingClientRect().height > 0"), true, "Replays is still a link");
  } finally {
    await b.cdp("Emulation.clearDeviceMetricsOverride", {});
    await wait(300);
  }
  rig.assertClean();
});

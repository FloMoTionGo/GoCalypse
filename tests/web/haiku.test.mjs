// The haiku's powers as players read them: web/main.js mirrors server/src/rules/haiku.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WEB } from "../lib/paths.mjs";

const powersIn = (file) =>
  [...fs.readFileSync(file, "utf8").matchAll(/powers:\s*(\[\s*"[\s\S]*?"\s*,?\s*\])/g)].map((m) => new Function(`return ${m[1]}`)());
const client = () => powersIn(path.join(WEB, "main.js"));
const server = () => powersIn(path.join(WEB, "..", "server", "src", "rules", "haiku.ts"));

test("haiku powers: the page says exactly what the server says", () => {
  assert.equal(server().length, 3);
  assert.deepEqual(client(), server());
});

test("haiku powers: none is explained by an item the player may never have seen", () => {
  for (const power of server().flat()) assert.doesNotMatch(power, /Ferry|Skiff|Seedling/, power);
});

test("haiku powers: a ward and a seed say what they do", () => {
  const [moon, , tree] = server();
  for (const power of moon) assert.match(power, /can't be captured or removed/, power);
  assert.match(tree[0], /trample/);
  for (const power of tree) assert.match(power, /grow/, power);
});

test("haiku powers: 川 at level 3 says it carries any stone of your two colours", () => {
  assert.match(server()[1][2], /any stone of your two colours/);
});

// The box beside an enlarged haiku card (main.js showHaikuItem) names the Night Market item the
// haiku's power comes from. The market sends only tonight's stalls, so the page keeps its own copy.
const itemsIn = (file) => {
  const text = fs.readFileSync(file, "utf8");
  return ["lantern_ward", "ferry", "skiff", "seedling"].map((id) => {
    const m = new RegExp(`id: "${id}",\\s*tier: (\\d),\\s*name: "([^"]+)",\\s*description:\\s*"([^"]+)"`).exec(text);
    return m ? { id, tier: Number(m[1]), name: m[2], description: m[3] } : { id, missing: true };
  });
};

test("haiku items: the page describes each item a haiku comes from exactly as the server's market does", () => {
  const onServer = itemsIn(path.join(WEB, "..", "server", "src", "powerups", "definitions.ts"));
  for (const item of onServer) assert.ok(!item.missing, `${item.id} on the server`);
  assert.deepEqual(itemsIn(path.join(WEB, "main.js")), onServer);
});

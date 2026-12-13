import { test } from "node:test";
import assert from "node:assert/strict";
// Read at run time: this module arrives with the feature, and the file has to compile before it.
const address = () => require("./address") as any;

// E-mail notices for correspondence tables (tasks/2026-12-06_correspondence_email): an address is
// taken strictly but simply, and never shown whole in a log.

test("mail: an address is taken only when it is plain: one @, ASCII, a dotted domain, nothing a header could be injected with", () => {
  const { parseAddress } = address();
  for (const good of ["florian@example.com", "a@b.co", "first.last+games@mail.example.org", "o'brien@example.ie", "x_y-z@sub.domain.example.co.uk", "NAME@EXAMPLE.COM"]) {
    assert.ok(parseAddress(good), `${good} is an address`);
  }
  const bad: unknown[] = [
    "", " ", "plainaddress", "@example.com", "florian@", "florian@@example.com", "fl@rian@example.com",
    "florian@example", "florian@.com", "florian@example..com", "florian@-example.com", "florian@example-.com", "florian@example.c",
    "florian@example.123", "florian@[127.0.0.1]", "florian@127.0.0.1",
    ".florian@example.com", "florian.@example.com", "flo..rian@example.com",
    "Florian <florian@example.com>", "florian@example.com>", "<florian@example.com>", "\"florian\"@example.com", "flo rian@example.com", "florian@exam ple.com",
    "florian@example.com\r\nBcc: victim@example.net", "florian@example.com\nBcc: victim@example.net", "flo\tn@example.com", "flo\u0000@example.com", "flo\u007f@example.com",
    "florian@example.com, other@example.com", "florian@example.com;other@example.com",
    "flörian@example.com", "florian@exämple.com", "florian@例え.jp",
    `${"a".repeat(65)}@example.com`, `a@${"b".repeat(64)}.com`, `a@${"b.".repeat(130)}com`,
    42, null, undefined, {}, ["a@b.co"],
  ];
  for (const b of bad) assert.equal(parseAddress(b), null, `${JSON.stringify(b)} is not taken`);
});

test("mail: an address is trimmed and its domain lowercased when taken, and nothing longer than 254 characters is", () => {
  const { parseAddress } = address();
  assert.equal(parseAddress("  Florian@Example.COM \n"), "Florian@example.com");
  const longest = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`; // 64 + 1 + 63 + 1 + 63 + 1 + 57 + 1 + 3 = 254
  assert.equal(longest.length, 254);
  assert.equal(parseAddress(longest)?.length, 254);
  assert.equal(parseAddress(`${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.com`), null, "255 characters is too many");
});

test("mail: a masked address keeps the first letter of each part and the ending, so a log can tell addresses apart without holding one", () => {
  const { maskAddress } = address();
  assert.equal(maskAddress("florian@outlook.com"), "f***@o***.com");
  assert.equal(maskAddress("a@b.co"), "a***@b***.co");
  assert.equal(maskAddress("first.last@mail.example.co.uk"), "f***@m***.uk");
  for (const full of ["florian@outlook.com", "first.last@mail.example.co.uk"]) {
    const masked = maskAddress(full);
    assert.ok(!masked.includes(full.slice(1, 4)) && !masked.includes("outlook") && !masked.includes("example"), masked);
  }
  assert.equal(maskAddress("not an address"), "***", "something that is not an address shows nothing of itself");
});

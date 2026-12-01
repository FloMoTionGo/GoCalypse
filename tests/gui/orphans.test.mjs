// No browser outlives its test file. A file that ends in after() closes its own;
// one that is killed mid-run (a timeout, a stopped run, Ctrl-C) never gets there,
// and its headless browser used to stay up for good.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TESTS } from "../lib/paths.mjs";
import { launchBrowser, until } from "../lib/harness.mjs";

const harness = pathToFileURL(path.join(TESTS, "lib", "harness.mjs")).href;

/** How many browser processes run on this profile folder. */
function browsersOn(profile) {
  const name = path.basename(profile);
  if (process.platform === "win32") {
    const out = execFileSync("powershell", [
      "-NoProfile",
      "-Command",
      `@(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${name}*' }).Count`,
    ]);
    return Number(String(out).trim());
  }
  return String(execFileSync("ps", ["-eo", "args"])).split("\n").filter((l) => l.includes(name)).length;
}

/** A stand-in test file: opens a browser, says where its profile is, then hangs. */
function hangingFile() {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", `import { launchBrowser } from ${JSON.stringify(harness)}; const b = await launchBrowser(); console.log(b.profile); setInterval(() => {}, 1000);`],
    { stdio: ["ignore", "pipe", "inherit"] }
  );
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  return { child, profile: () => out.trim() };
}

test("orphans: a test file killed mid-run leaves no browser and no profile behind", async () => {
  const file = hangingFile();
  let profile;
  try {
    profile = await until(() => file.profile(), 40000, "the stand-in file's browser");
    assert.ok(browsersOn(profile) > 0, "the browser is up before the kill");
  } finally {
    file.child.kill("SIGKILL"); // no after(), no exit handler: as a timeout or a stopped run ends it
  }
  try {
    await until(() => browsersOn(profile) === 0, 20000, "the killed file's browser to be closed");
    await until(() => !fs.existsSync(profile), 10000, "the killed file's profile folder to be removed");
  } finally {
    // Whatever the verdict, this test itself leaves nothing running.
    if (process.platform === "win32" && browsersOn(profile) > 0) {
      execFileSync("powershell", [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ]);
    }
  }
});

test("orphans: a browser that never gets its page is closed again", async () => {
  // A launch that fails after the process is up (here: no DevTools port in time)
  // must not leave that process behind either.
  const err = await launchBrowser({ attachTimeoutMs: 1 }).then(
    () => assert.fail("the launch should have timed out"),
    (e) => e
  );
  assert.match(err.message, /timed out/);
  assert.ok(err.profile, "the error names the profile it was launched on");
  await until(() => browsersOn(err.profile) === 0, 20000, "the half-launched browser to be closed");
  await until(() => !fs.existsSync(err.profile), 10000, "its profile folder to be removed");
});

// Closing a test browser, and the watcher that does it when the test file cannot.
//
// A test file closes its browser in after(). A file that is killed (a test
// timeout, a stopped run, Ctrl-C) never gets there, and no exit handler runs in
// a killed process. So every browser gets a watcher: this file run as a small
// process of its own, holding the read end of a pipe from the test file. The
// pipe ends when the test file does, however it ends; a file that closed its
// browser itself says "done" first. Anything else, and the watcher closes it.
//
//   node reaper.mjs <browser pid> <profile folder>
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Stops every process of the browser on this profile and removes the profile.
 * The launcher alone exits early on Windows and leaves the browser alive, so
 * there the processes are found by the profile folder they were started on.
 */
export function killBrowser(pid, profile) {
  if (process.platform === "win32") {
    try {
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ],
        { windowsHide: true }
      );
    } catch {
      /* best effort: the profile is unique, a straggler harms nothing */
    }
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  removeProfile(profile);
}

function removeProfile(profile) {
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* Windows may still hold a file for a moment */
  }
}

/**
 * Starts the watcher for one browser. Call `done()` once the browser is closed;
 * without it the watcher closes the browser as soon as this process is gone.
 */
export function watchBrowser(pid, profile) {
  const watcher = spawn(process.execPath, [fileURLToPath(import.meta.url), String(pid), profile], {
    stdio: ["pipe", "ignore", "ignore"],
    // Detached, or it dies with the test file it is there to outlive: on Windows
    // Node ends its ordinary children when it ends (the browser gets away only
    // because it restarts itself), elsewhere a signal to the group takes them along.
    detached: true,
    windowsHide: true,
  });
  watcher.on("error", () => {}); // no watcher is no reason to fail a test
  watcher.stdin.on("error", () => {});
  // Neither the watcher nor its pipe keeps a finished test file alive.
  watcher.unref();
  watcher.stdin.unref?.();
  return {
    done() {
      try {
        watcher.stdin.end("done\n");
      } catch {
        /* the watcher is gone already */
      }
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [pid, profile] = [Number(process.argv[2]), process.argv[3]];
  // Ctrl-C reaches every process on the console: the watcher has to outlive it.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    try {
      process.on(sig, () => {});
    } catch {
      /* not a signal of this platform */
    }
  }
  let said = "";
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (said.includes("done")) setTimeout(() => removeProfile(profile), 500); // closed by its file: only a held file may be left
    else killBrowser(pid, profile);
  };
  process.stdin.on("data", (d) => (said += d));
  process.stdin.on("end", end);
  process.stdin.on("close", end);
  process.stdin.on("error", end);
  process.stdin.resume();
}

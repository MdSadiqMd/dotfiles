import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { findBrowserEndpoint } from "./cdp-client.mjs";

const QUIT_LIMIT_MS = 60_000;
const LAUNCH_LIMIT_MS = 90_000;
const OPEN_LIMIT_MS = 20_000;
const REOPEN_AFTER_MS = 5_000;

/** T3 ships under more than one name (stable, beta), so prefer the one that is running. */
function findT3App() {
  const configured = process.env.T3_RECORDER_APP;
  const installed = configured ? [configured]
    : fs.readdirSync("/Applications").filter((name) => /^T3 Code.*\.app$/.test(name)).map((name) => path.join("/Applications", name));
  const running = installed.map((appPath) => ({ appPath, pid: findMainPid(appPath) }));
  return running.find(({ pid }) => pid) ?? running[0] ?? null;
}

function findMainPid(appPath) {
  const executables = path.join(appPath, "Contents/MacOS/");
  const processes = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  for (const line of processes.split("\n")) {
    const [, pid, parentPid, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/) ?? [];
    // Launched by launchd (PID 1). T3's server runs the same executable, but as a child of the app.
    if (command?.startsWith(executables) && parentPid === "1") return Number(pid);
  }
  return null;
}

/** Quits T3 normally (never by force) and reopens it with Chromium's DevTools port, which listens on localhost only. */
export async function ensureT3HasDevToolsPort(port) {
  if (await findBrowserEndpoint(port)) return;
  if (process.platform !== "darwin") throw new Error(`Restart T3 yourself with --remote-debugging-port=${port}, then run \`start\`.`);
  const app = findT3App();
  if (!app) throw new Error("T3 Code is not installed in /Applications.");
  if (app.pid) {
    execFileSync("/usr/bin/osascript", ["-e", `tell application "${app.appPath}" to quit`], { timeout: QUIT_LIMIT_MS });
    await waitFor(() => !findMainPid(app.appPath), QUIT_LIMIT_MS, "T3 did not quit. It was not forced; quit it yourself and retry.");
  }
  await openWithPort(app.appPath, port);
}

/** For a moment after an app quits, macOS still lists it as running and refuses to open it, so ask until it is up. */
async function openWithPort(appPath, port) {
  // T3's own variables must not leak into the new T3 when this runs from a T3 thread.
  const { HOME, USER, LOGNAME, PATH, SHELL, TMPDIR, LANG } = process.env;
  const env = { HOME, USER, LOGNAME, PATH, SHELL, TMPDIR, LANG };
  let retryAt = 0;
  let refusal = "";
  await waitFor(() => {
    if (Date.now() >= retryAt && !findMainPid(appPath)) {
      const opened = spawnSync("/usr/bin/open", ["-a", appPath, "--args", `--remote-debugging-port=${port}`], { env, encoding: "utf8", timeout: OPEN_LIMIT_MS });
      refusal = opened.stderr?.trim() || opened.error?.message || "";
      retryAt = Date.now() + (opened.status === 0 ? REOPEN_AFTER_MS : 0);
    }
    return findBrowserEndpoint(port);
  }, LAUNCH_LIMIT_MS, () => (findMainPid(appPath)
    ? "T3 reopened without its DevTools port, so it cannot be recorded."
    : `T3 quit but macOS would not reopen it; open it yourself. ${refusal}`));
}

async function waitFor(condition, limitMs, failureMessage) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(250);
  }
  throw new Error(typeof failureMessage === "function" ? failureMessage() : failureMessage);
}

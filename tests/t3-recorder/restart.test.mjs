// `--restart-t3` against a real macOS app bundle: quits it normally and reopens it with the DevTools port.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { BROWSER_APP, createWorkspace, ELECTRON_APP, waitUntil } from "./harness.mjs";
import { findBrowserEndpoint } from "../../agents/skills/t3-recorder/lib/cdp-client.mjs";

const PORT = 9427;
const isMac = process.platform === "darwin";
let workspace, bundle;

const mainProcesses = () => execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\n").filter((line) => line.includes(`${bundle}/Contents/MacOS/`));

before(async () => {
  if (!isMac) return;
  workspace = await createWorkspace(PORT);
  bundle = path.join(fs.realpathSync(workspace.folder), "Fake T3.app");
  execFileSync("/bin/cp", ["-Rc", ELECTRON_APP, bundle]);
  fs.cpSync(BROWSER_APP, path.join(bundle, "Contents/Resources/app"), { recursive: true });
  // Its own identity, so it cannot be confused with another Electron app that is running.
  execFileSync("/usr/bin/plutil", ["-replace", "CFBundleIdentifier", "-string", `t3-recorder.test.${process.pid}`, path.join(bundle, "Contents/Info.plist")]);
  execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });
});

after(async () => {
  for (const line of bundle ? mainProcesses() : []) process.kill(Number(line.trim().split(/\s+/)[0]), "SIGTERM");
  if (bundle) await waitUntil(() => mainProcesses().length === 0, "the app closes");
  await workspace?.cleanUp();
});

test("quits a running app, reopens it with the port, and records", { skip: !isMac, timeout: 120_000 }, async () => {
  const app = await createWorkspace(PORT, { environment: { T3_RECORDER_APP: bundle } });
  try {
    execFileSync("/usr/bin/open", ["-g", "-a", bundle]);
    await waitUntil(() => mainProcesses().length === 1, "the app opens");
    const [firstPid] = mainProcesses()[0].trim().split(/\s+/);
    await waitUntil(async () => !(await findBrowserEndpoint(PORT)), "the app has no port yet");

    assert.match(await app.cli("start", "--restart-t3"), /restarts in 5 seconds/);
    await waitUntil(async () => ["recording", "failed"].includes((await app.status().catch(() => ({}))).phase), "recording starts", 90_000);
    assert.equal((await app.status()).phase, "recording");
    const [reopened] = mainProcesses();
    assert.notEqual(reopened.trim().split(/\s+/)[0], firstPid);
    assert.match(reopened, new RegExp(`--remote-debugging-port=${PORT}`));
    assert.equal((await app.stop()).status.phase, "stopped");

    // The port is still open, so asking again must not restart it a second time.
    await app.cli("start", "--restart-t3");
    assert.equal(mainProcesses()[0], reopened);
    await app.stop();
  } finally {
    await app.cleanUp();
  }
});

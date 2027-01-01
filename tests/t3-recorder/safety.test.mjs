// The recorder must not harm the machine it runs on: other processes, or the last of the disk space.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, readRecording, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const MEGABYTE = 1024 * 1024;
const isMac = process.platform === "darwin";
const routes = { "/ticking": () => ({ body: page("let i = 0; setInterval(() => fetch('/tick?i=' + i++).then((r) => r.text()), 50)") }) };

let workspace, server, volume;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9428);
  const browser = await workspace.openBrowser();
  await browser.open(server.urlOf("shop", "/ticking"));
}, { timeout: 60_000 });

after(async () => {
  await workspace?.cli("stop").catch(() => {});
  if (volume) execFileSync("/usr/bin/hdiutil", ["detach", "-force", volume], { stdio: "ignore" });
  await workspace?.cleanUp();
  server?.close();
});

test("after a crash, a process that got the recorder's old ID is left alone", async () => {
  const bystander = spawn("/bin/sleep", ["60"]);
  try {
    const home = path.join(workspace.folder, "home");
    const crashed = path.join(home, "2020-01-01T00-00-00-000Z");
    fs.mkdirSync(crashed, { recursive: true });
    fs.writeFileSync(path.join(crashed, "status.json"), JSON.stringify({ phase: "recording", pid: bystander.pid }));
    fs.writeFileSync(path.join(home, "current.txt"), crashed);
    fs.writeFileSync(path.join(home, "start.lock"), String(bystander.pid));

    assert.equal((await workspace.status()).phase, "crashed");
    await assert.rejects(workspace.cli("stop"), /Nothing is recording/);
    await workspace.cli("start");
    assert.equal((await workspace.stop()).status.phase, "stopped");
    await delay(100);
    assert.equal(bystander.exitCode ?? bystander.signalCode, null);
  } finally {
    bystander.kill();
  }
});

test("stops and saves its files when less than 1 GB of disk is left", { skip: !isMac, timeout: 90_000 }, async () => {
  const image = path.join(workspace.folder, "disk.sparseimage");
  const mountPoint = path.join(workspace.folder, "disk");
  execFileSync("/usr/bin/hdiutil", ["create", "-size", "1300m", "-type", "SPARSE", "-fs", "APFS", "-volname", "t3-recorder-test", image], { stdio: "ignore" });
  execFileSync("/usr/bin/hdiutil", ["attach", "-nobrowse", "-mountpoint", mountPoint, image], { stdio: "ignore" });
  volume = mountPoint;

  await workspace.cli("start", "--out", mountPoint);
  await waitUntil(async () => (await workspace.status()).bodiesSaved >= 20, "it records");
  const { bavail, bsize } = fs.statfsSync(mountPoint);
  assert.ok(bavail * bsize > 1024 * MEGABYTE, "the disk starts with more than 1 GB free");
  fs.writeFileSync(path.join(mountPoint, "filler"), Buffer.alloc(bavail * bsize - 900 * MEGABYTE, 1));
  await waitUntil(async () => (await workspace.status()).phase === "stopped", "it stops by itself");

  const recording = readRecording(await workspace.status());
  assert.match(recording.status.stopReason, /less than 1 GB/);
  assert.ok(recording.entries.length >= 20);
});

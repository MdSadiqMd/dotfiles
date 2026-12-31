#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const USAGE = `Records everything the T3 Code browser does, in all of its tabs at once.

  t3-recorder start [options]   start recording in the background
    --restart-t3                quit T3 and reopen it with its DevTools port, if it is not open already
    --site <host>               only record tabs that visit this site (repeatable; includes subdomains)
    --network-only              only traffic: no console, clicks, screenshots or storage
    --out <folder>              where to put the recording (default: ~/.local/share/t3-recorder)
  t3-recorder status            what has been recorded so far
  t3-recorder stop              stop, and write one HAR file per tab
  t3-recorder export [folder]   rebuild the HAR files, for example after a crash`;

const HOME_FOLDER = process.env.T3_RECORDER_HOME ?? path.join(os.homedir(), ".local/share/t3-recorder");
const PORT = Number(process.env.T3_RECORDER_PORT ?? 9337);
const CURRENT = path.join(HOME_FOLDER, "current.txt");
const FINISHED_PHASES = ["stopped", "failed"];

async function main() {
  if (!Promise.withResolvers) throw new Error(`Node 22 or newer is needed; this is ${process.version}.`);
  process.umask(0o077);
  const { positionals: [command, folder], values: options } = parseArgs({ allowPositionals: true, options: {
    "restart-t3": { type: "boolean", default: false }, "network-only": { type: "boolean", default: false },
    site: { type: "string", multiple: true, default: [] }, out: { type: "string" }, help: { type: "boolean", short: "h" },
  } });
  if (options.help) return console.log(USAGE);
  if (command === "start") return start(options);
  if (command === "status") return printStatus();
  if (command === "stop") return stop();
  if (command === "export") return exportAgain(folder);
  if (command === "worker") return (await import("./lib/worker.mjs")).runWorker(JSON.parse(folder));
  if (command) throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  console.log(USAGE);
}

async function start(options) {
  const { findBrowserEndpoint } = await import("./lib/cdp-client.mjs");
  const { writeStatus } = await import("./lib/capture-files.mjs");
  const { parseSiteHost } = await import("./lib/tab-filter.mjs");
  const siteHosts = options.site.map(parseSiteHost);
  const releaseLock = lockStart();
  try {
    const current = await currentRecording();
    if (current?.isRunning) throw new Error(`Already recording to ${current.directory}\nRun \`t3-recorder stop\` first.`);
    const hasPort = Boolean(await findBrowserEndpoint(PORT));
    if (!hasPort && !options["restart-t3"]) {
      throw new Error("T3 is not open with its DevTools port. Run `t3-recorder start --restart-t3`.\nThat closes and reopens T3, which interrupts any thread that is running.");
    }
    const directory = path.join(path.resolve(options.out ?? HOME_FOLDER), new Date().toISOString().replace(/[:.]/g, "-"));
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const settings = { directory, port: PORT, siteHosts, isNetworkOnly: options["network-only"], shouldRestartT3: !hasPort };
    const output = fs.openSync(path.join(directory, "recorder.log"), "a", 0o600);
    // Detached, so it survives T3 quitting and this terminal closing.
    const worker = spawn(process.execPath, [import.meta.filename, "worker", JSON.stringify(settings)], { detached: true, cwd: directory, stdio: ["ignore", output, output] });
    writeStatus(directory, { phase: "starting", pid: worker.pid });
    fs.writeFileSync(CURRENT, directory, { mode: 0o600 });
    worker.unref();
    if (!hasPort) return console.log(`T3 restarts in 5 seconds, then recording starts.\nCheck with \`t3-recorder status\`. Saving to ${directory}`);
    await waitForPhase(directory, ["recording", ...FINISHED_PHASES]);
  } finally {
    releaseLock();
  }
  await printStatus();
}

/** Two threads can ask to start at the same moment; only one may win. */
function lockStart() {
  fs.mkdirSync(HOME_FOLDER, { recursive: true, mode: 0o700 });
  const lock = path.join(HOME_FOLDER, "start.lock");
  if (fs.existsSync(lock) && !isRecorderProcess(Number(fs.readFileSync(lock, "utf8")), "t3-recorder")) fs.rmSync(lock, { force: true });
  // Linking a finished file, so nobody can read the lock before it holds a process ID.
  const claim = `${lock}.${process.pid}`;
  fs.writeFileSync(claim, String(process.pid), { mode: 0o600 });
  try {
    fs.linkSync(claim, lock);
  } catch {
    throw new Error("Another `t3-recorder start` is in progress.");
  } finally {
    fs.rmSync(claim, { force: true });
  }
  return () => fs.rmSync(lock, { force: true });
}

async function currentRecording() {
  const { readStatus } = await import("./lib/capture-files.mjs");
  const directory = fs.existsSync(CURRENT) ? fs.readFileSync(CURRENT, "utf8") : null;
  let status = directory && readStatus(directory);
  if (!status) return null;
  const isRunning = !FINISHED_PHASES.includes(status.phase) && isWorkerOf(directory, status);
  if (!isRunning) status = readStatus(directory) ?? status; // It may have finished just now, which is not a crash.
  return { directory, status, isRunning };
}

const isWorkerOf = (directory, status) => isRecorderProcess(status?.pid, path.basename(directory));

/** After a crash the system can give the recorder's process ID to another program, which must never be signalled. */
function isRecorderProcess(pid, commandPart) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  return spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.includes(commandPart);
}

async function stop() {
  const current = await currentRecording();
  if (!current?.isRunning) throw new Error("Nothing is recording.");
  process.kill(current.status.pid, "SIGTERM");
  await waitForPhase(current.directory, FINISHED_PHASES);
  await printStatus();
}

async function exportAgain(folder) {
  const { exportHars } = await import("./lib/har.mjs");
  const directory = folder ? path.resolve(folder) : (await currentRecording())?.directory;
  if (!directory) throw new Error("Nothing has been recorded yet.");
  for (const { file, entries } of await exportHars(directory)) console.log(`${file} (${entries} requests)`);
}

async function waitForPhase(directory, phases) {
  const { readStatus } = await import("./lib/capture-files.mjs");
  while (true) {
    const status = readStatus(directory);
    if (phases.includes(status?.phase)) return;
    // It may have finished since that status was read, so look once more before calling it dead.
    if (!isWorkerOf(directory, status) && !phases.includes(readStatus(directory)?.phase)) throw new Error(`The recorder exited early. See ${path.join(directory, "recorder.log")}`);
    await delay(200);
  }
}

async function printStatus() {
  const current = await currentRecording();
  if (!current) return console.log("Nothing has been recorded yet.");
  const { status, directory, isRunning } = current;
  if (!isRunning && !FINISHED_PHASES.includes(status.phase)) {
    Object.assign(status, { phase: "crashed", advice: "The recorder is gone, but its data is safe. Run `t3-recorder export`." });
  }
  console.log(JSON.stringify({ ...status, directory }, null, 2));
  if (status.phase === "failed") process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

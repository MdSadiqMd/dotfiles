// Tests need an Electron binary, ideally the version T3 ships:
//   npm install --prefix ~/.cache/t3-recorder-tests electron@44.13.3 && node ~/.cache/t3-recorder-tests/node_modules/electron/install.js
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const CLI = path.join(import.meta.dirname, "../../agents/skills/t3-recorder/t3-recorder.mjs");
export const ELECTRON_APP = process.env.ELECTRON_APP
  ?? path.join(os.homedir(), ".cache/t3-recorder-tests/node_modules/electron/dist/Electron.app");
export const BROWSER_APP = path.join(import.meta.dirname, "browser-app");
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** An isolated recorder home and browser. `port` differs per test file, since node runs files in parallel. */
export async function createWorkspace(port, { recorderPort = port, environment = {} } = {}) {
  assert.ok(fs.existsSync(ELECTRON_APP), `No Electron at ${ELECTRON_APP}; see the top of harness.mjs.`);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "t3-recorder-test-"));
  const cliEnvironment = { ...process.env, T3_RECORDER_HOME: path.join(folder, "home"), T3_RECORDER_PORT: String(recorderPort), T3_RECORDER_RECONNECT_MS: "3000", ...environment };
  const cli = async (...args) => (await promisify(execFile)(CLI, args, { env: cliEnvironment })).stdout;
  let browser = null;

  return {
    folder, cli,
    status: async () => JSON.parse(await cli("status")),
    async stop() { return readRecording(JSON.parse(await cli("stop"))); },
    async openBrowser() { return browser = await launchBrowser(path.join(folder, "profile"), port); },
    async cleanUp() {
      await cli("stop").catch(() => {});
      await browser?.quit();
      if (!process.env.KEEP_TEST_RECORDINGS) fs.rmSync(folder, { recursive: true, force: true });
    },
  };
}

async function launchBrowser(profile, port) {
  const environment = { ...process.env, TEST_PROFILE: profile };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(path.join(ELECTRON_APP, "Contents/MacOS/Electron"), [BROWSER_APP, `--remote-debugging-port=${port}`], { env: environment, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map();
  let nextId = 0;
  const reply = (id) => new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  const ready = reply(0);
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith("@")) return;
    const { id, result, error } = JSON.parse(line.slice(1));
    if (error) waiting.get(id).reject(new Error(error)); else waiting.get(id).resolve(result);
  });
  await ready;
  const act = (action, options) => {
    const id = ++nextId;
    child.stdin.write(`${JSON.stringify({ id, action, ...options })}\n`);
    return reply(id);
  };
  return {
    open: (url) => act("open", { url }), navigate: (tab, url) => act("navigate", { tab, url }), run: (tab, script) => act("run", { tab, script }),
    close: (tab) => act("close", { tab }), openT3Window: () => act("openT3Window"),
    async quit() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(forced);
    },
  };
}

export function readRecording(status) {
  const { directory } = status;
  const rawLog = fs.readFileSync(path.join(directory, "events.jsonl"), "utf8");
  const events = rawLog.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const hars = (status.hars ?? []).map(({ tab, file }) => ({ tab, entries: JSON.parse(fs.readFileSync(file, "utf8")).log.entries }));
  const entries = hars.flatMap((har) => har.entries.map((entry) => ({ ...entry, tab: har.tab })));
  return { status, directory, rawLog, events, hars, entries,
    eventsOf: (method) => events.filter((event) => event.method === method).map(({ params, ...event }) => ({ ...event, ...params })),
    entryAt: (pathname) => entries.find(({ request }) => URL.canParse(request.url) && new URL(request.url).pathname === pathname),
    read: (file) => fs.readFileSync(path.join(directory, file)) };
}

export const bodyBytes = ({ response: { content } }) => Buffer.from(content.text ?? "", content.encoding ?? "utf8");
export const requestBytes = ({ request: { postData } }) => Buffer.from(postData?.text ?? "", postData?.encoding ?? "utf8");
export const headerValues = (headers, name) => headers.filter((header) => header.name.toLowerCase() === name).map(({ value }) => value);

/** Compares a recording with the server's own log: every request exactly once, same status, cookies and bytes. */
export function assertMatchesServer(recording, served) {
  for (const exchange of served) {
    const label = `${exchange.method} ${exchange.url}`;
    // A page controlled by a service worker shows the request twice; only one of them reached the server.
    const matches = recording.entries.filter(({ request }) => request.url === exchange.url && request.method === exchange.method);
    assert.equal(matches.length, 1, `${label} was recorded ${matches.length} times`);
    const [entry] = matches;
    assert.equal(entry.response.status, exchange.status, label);
    assert.equal(headerValues(entry.request.headers, "cookie")[0], exchange.cookie, `Cookie of ${label}`);
    if (exchange.requestBytes) assert.equal(sha256(requestBytes(entry)), exchange.requestSha, `request body of ${label}`);
    if (exchange.isStream || exchange.method === "OPTIONS") continue;
    const received = entry.response.content.comment ? recording.read(entry._bodyFile) : bodyBytes(entry);
    assert.equal(sha256(received), exchange.responseSha, `response body of ${label}`);
  }
}

export async function waitUntil(condition, description, limitMs = 45_000) {
  const deadline = Date.now() + limitMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${description}`);
    await delay(100);
  }
}

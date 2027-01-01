// What happens when something breaks: the recorder is killed, the connection drops, T3 quits, or two threads start at once.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, readRecording, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const BROWSER_PORT = 9424;
const PROXY_PORT = 9425;
const routes = { "/ticking": () => ({ body: page("let i = 0; setInterval(() => fetch('/tick?i=' + i++).then((r) => r.text()), 50)") }) };

let workspace, server, browser, proxy;

before(async () => {
  server = await startServer(routes);
  proxy = await startProxy();
  workspace = await createWorkspace(BROWSER_PORT, { recorderPort: PROXY_PORT });
  browser = await workspace.openBrowser();
  await browser.open(server.urlOf("shop", "/ticking"));
}, { timeout: 60_000 });

after(async () => { await workspace?.cleanUp(); proxy?.close(); server?.close(); });
beforeEach(() => { server.served.length = 0; });

/** Sits between the recorder and the browser so a test can cut the connection. */
async function startProxy() {
  const connections = new Set();
  const listener = net.createServer((incoming) => {
    const outgoing = net.connect(BROWSER_PORT, "127.0.0.1");
    for (const [from, to] of [[incoming, outgoing], [outgoing, incoming]]) {
      connections.add(from);
      from.pipe(to);
      from.on("error", () => to.destroy());
      from.on("close", () => { connections.delete(from); to.destroy(); });
    }
  });
  await new Promise((resolve) => listener.listen(PROXY_PORT, "127.0.0.1", resolve));
  const cut = () => { for (const connection of connections) connection.destroy(); };
  return { cut, close: () => { cut(); listener.close(); } };
}

const tickCount = () => server.served.filter(({ path: served }) => served === "/tick").length;
const waitForTicks = async (count) => { const target = tickCount() + count; await waitUntil(() => tickCount() >= target, "the page keeps sending requests"); };
const recordedTicks = (recording) => recording.entries.filter(({ request }) => request.url.includes("/tick?"));

test("reconnects after the connection drops, and keeps the tab's number", async () => {
  await workspace.cli("start");
  await waitForTicks(10);
  proxy.cut();
  await waitForTicks(10);
  await waitUntil(async () => (await workspace.status()).phase === "recording", "it reconnects");
  await waitForTicks(10);
  const recording = await workspace.stop();
  assert.equal(recording.status.phase, "stopped");
  assert.equal(recording.eventsOf("Recorder.targetAttached").length, 2);
  assert.deepEqual(recording.hars.map(({ tab }) => tab), [1]);
  assert.ok(recordedTicks(recording).length >= 18, `only ${recordedTicks(recording).length} requests recorded`);
});

test("only one of several simultaneous starts wins", async () => {
  const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => workspace.cli("start")));
  assert.equal(attempts.filter(({ status }) => status === "fulfilled").length, 1);
  for (const { reason } of attempts.filter(({ status }) => status === "rejected")) assert.match(reason.stderr, /in progress|Already recording/);
  await workspace.stop();
  await assert.rejects(workspace.cli("stop"), /Nothing is recording/);
});

test("a killed recorder leaves the page running and its data recoverable", async () => {
  await workspace.cli("start");
  await waitForTicks(20);
  const { pid, directory } = await workspace.status();
  process.kill(pid, "SIGKILL");
  await delay(200);
  fs.appendFileSync(path.join(directory, "events.jsonl"), '{"half":"written'); // What an interrupted write leaves behind.
  await waitForTicks(10);
  assert.equal((await workspace.status()).phase, "crashed");
  const newTab = await browser.open(server.urlOf("shop", "/ticking"));
  await waitForTicks(20);
  await browser.close(newTab);
  await workspace.cli("export");
  const [har] = fs.readdirSync(directory).filter((file) => file.endsWith(".har"));
  assert.ok(JSON.parse(fs.readFileSync(path.join(directory, har), "utf8")).log.entries.length >= 18);
  await workspace.cli("start"); // The dead recorder must not block the next one.
  await workspace.stop();
});

test("a wrong command or option is refused", async () => {
  await assert.rejects(workspace.cli("start", "--sites", "shop.localhost"), /Unknown option/);
  await assert.rejects(workspace.cli("start", "--site", "not a site"), /Not a site/);
  await assert.rejects(workspace.cli("record"), /Unknown command: record/);
});

test("saves everything when T3 quits, and says how to start again", async () => {
  await workspace.cli("start", "--network-only");
  await waitForTicks(10);
  await browser.quit();
  await waitUntil(async () => (await workspace.status()).phase === "stopped", "it notices T3 is gone");
  const recording = readRecording(await workspace.status());
  assert.equal(recording.status.stopReason, "T3 closed");
  assert.ok(recordedTicks(recording).length >= 9);
  assert.equal(recording.eventsOf("Recorder.snapshot").length, 0);
  assert.equal(recording.eventsOf("Runtime.consoleAPICalled").length, 0);
  await assert.rejects(workspace.cli("start"), /--restart-t3/);
});

// Run: node --test tests/web-sweep.test.mjs (needs Chrome and Playwright, see the web-sweep skill)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const SWEEP = new URL("../agents/skills/web-sweep/sweep.mjs", import.meta.url).pathname;
const PAGES = {
  "/late": `<p id=text>loading</p><script>
    fetch("/slow").then((r) => r.text()).then((t) => setTimeout(() => (text.textContent = t), 300))</script>`,
  "/ticker": `<p id=text></p><script>setInterval(() => (text.textContent = Date.now()), 100)</script>`,
  "/broken": `<script>throw new Error("boom")</script>`,
  "/stream": `<p id=text>open</p><script>new EventSource("/events")</script>`,
};
let server;
let origin;

before(async () => {
  server = createServer((request, response) => {
    if (request.url === "/slow") return setTimeout(() => response.end("arrived"), 1200);
    if (request.url === "/events") return response.writeHead(200, { "content-type": "text/event-stream" }).write(":\n\n");
    const body = PAGES[request.url];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html" }).end(`<!doctype html>${body ?? "gone"}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

function sweep(...args) {
  const out = mkdtempSync(join(tmpdir(), "web-sweep-"));
  return new Promise((resolve) => {
    const child = spawn("node", [SWEEP, "--out", out, ...args]);
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (exitCode) => resolve({ exitCode, output, files: readdirSync(out) }));
  });
}

test("waits for content that arrives after a slow request", async () => {
  const { exitCode, output, files } = await sweep("--widths", "800,390", "--eval", "text.textContent", `${origin}/late`);
  assert.equal(exitCode, 0, output);
  assert.equal(output.match(/= "arrived"/g)?.length, 2, output);
  assert.equal(files.length, 2);
});

test("captures a page that never settles, and says so", async () => {
  const { exitCode, output, files } = await sweep(`${origin}/ticker`);
  assert.equal(exitCode, 0, output);
  assert.match(output, /still changing after 5 s/);
  assert.equal(files.length, 1);
});

test("an open event stream does not count as loading", async () => {
  const { output } = await sweep(`${origin}/stream`);
  assert.doesNotMatch(output, /still changing/);
});

test("reports page errors and HTTP errors", async () => {
  const { output } = await sweep(`${origin}/broken`, `${origin}/missing`);
  assert.match(output, /page error: boom/);
  assert.match(output, /HTTP 404/);
});

test("fails when a page cannot be opened, and still captures the rest", async () => {
  const { exitCode, output, files } = await sweep("http://127.0.0.1:1/", `${origin}/stream`);
  assert.equal(exitCode, 1, output);
  assert.match(output, /1\/2 captured/);
  assert.equal(files.length, 1);
});

test("rejects missing or invalid arguments", async () => {
  assert.equal((await sweep()).exitCode, 2);
  assert.equal((await sweep("--widths", "wide", origin)).exitCode, 2);
  assert.equal((await sweep("--tabs", "0", origin)).exitCode, 2);
});

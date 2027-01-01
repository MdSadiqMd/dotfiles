// A login that crosses sites, popups, iframes and workers, limited to one site with --site.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertMatchesServer, bodyBytes, createWorkspace, headerValues, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const LARGE_BODY = randomBytes(40 * 1024 * 1024);
const html = (script) => ({ body: page(script) });
const json = (body, extra = {}) => ({ headers: { "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });

const dashboard = (port) => `
  const settle = (work) => work.catch(() => {});
  await settle(fetch('/api/json').then(r => r.json()));
  await settle(fetch('/api/large').then(r => r.arrayBuffer()));
  await settle(fetch('/api/error').then(r => r.text()));
  await settle(fetch('/api/empty', { method: 'DELETE' }));
  await settle(fetch('/api/patch', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ünï' }) }).then(r => r.text()));
  await settle(fetch('/api/upload', { method: 'POST', body: 'x'.repeat(2_000_000) }).then(r => r.text()));
  await settle(fetch('http://api.shop.localhost:${port}/cross-origin', { method: 'PUT', headers: { 'X-Custom': '1' } }).then(r => r.text()));
  await Promise.all(Array.from({ length: 200 }, (_, i) => settle(fetch('/api/burst?i=' + i).then(r => r.text()))));
  const xhr = new XMLHttpRequest(); xhr.open('GET', '/api/xhr'); xhr.send(); await new Promise(r => xhr.onloadend = r);
  const events = new EventSource('/api/events'); await new Promise(r => events.onmessage = r);
  const socket = new WebSocket('ws://app.shop.localhost:${port}/socket');
  await new Promise(r => { socket.onopen = () => socket.send('from-page'); socket.onmessage = r; });
  new Worker('/worker.js'); await new Promise(r => setTimeout(r, 300));
  const frame = document.createElement('iframe'); frame.src = 'http://embed.idp.localhost:${port}/frame'; document.body.append(frame);
  await new Promise(r => setTimeout(r, 500));
  window.open('http://accounts.idp.localhost:${port}/popup', '_blank', 'width=300,height=300');
  await new Promise(r => setTimeout(r, 1000));
  window.open('http://accounts.idp.localhost:${port}/endless-popup', '_blank', 'width=300,height=300');
  await new Promise(r => setTimeout(r, 1500));
  navigator.sendBeacon('/api/beacon', 'bye');
  fetch('/api/before-navigation').then(r => r.text()).then(() => { location.href = '/finished'; });`;

const routes = {
  "/unrelated": () => html("setInterval(() => fetch('/private?UNRELATED_MARKER'), 100)"),
  "/marketing": ({ port }) => html(`await fetch('/marketing-data'); location.href = 'http://app.shop.localhost:${port}/login'`),
  "/login": () => html(`
    const form = document.createElement('form'); form.method = 'POST'; form.action = '/api/login';
    form.innerHTML = '<input name=email value="dummy@shop.test"><input name=password value="pä55 word&1">';
    document.body.append(form); form.submit()`),
  "/api/login": ({ port }) => ({ status: 302, headers: { Location: `http://accounts.idp.localhost:${port}/authorize?state=abc`, "Set-Cookie": ["pre=1; Path=/", "csrf=tok; Path=/; HttpOnly"] } }),
  "/authorize": ({ port }) => ({ status: 302, headers: { Location: `http://app.shop.localhost:${port}/callback?code=xyz`, "Set-Cookie": "idp=9; Path=/" } }),
  "/callback": () => ({ status: 302, headers: { Location: "/dashboard", "Set-Cookie": "session=SECRET_SESSION; Path=/; HttpOnly" } }),
  "/dashboard": ({ port }) => html(dashboard(port)),
  "/api/json": () => json({ rows: Array(5000).fill("compressed ✓") }, { "Content-Encoding": "gzip" }),
  "/api/large": () => ({ headers: { "Content-Type": "application/octet-stream" }, body: LARGE_BODY }),
  "/api/error": () => ({ ...json({ error: "down" }), status: 503 }),
  "/api/empty": () => ({ status: 204 }),
  "/cross-origin": ({ method }) => ({ headers: { "Access-Control-Allow-Methods": "PUT", "Access-Control-Allow-Headers": "X-Custom" }, body: method }),
  "/api/events": ({ response }) => { response.writeHead(200, { "Content-Type": "text/event-stream" }); response.write("data: server-event\n\n"); return null; },
  "/worker.js": () => ({ headers: { "Content-Type": "text/javascript" }, body: "fetch('/api/from-worker')" }),
  "/frame": () => html("await fetch('/from-iframe')"),
  "/popup": ({ port }) => html(`await fetch('/from-popup'); location.href = 'http://app.shop.localhost:${port}/popup-callback?code=1'`),
  "/popup-callback": () => ({ headers: { "Set-Cookie": "popup=1; Path=/" }, body: "<!doctype html><script>window.close()</script>" }),
  "/endless-popup": ({ response }) => { response.writeHead(200, { "Content-Type": "text/html" }); response.write(`<!doctype html><script>fetch('/endless-popup-rendered')</script>${" ".repeat(4096)}`); return null; },
  "/finished": () => html("await fetch('/api/last')"),
};

let workspace, server, recording, unrelatedDuringRecording;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9421);
  const browser = await workspace.openBrowser();
  const loginTab = await browser.open(server.urlOf("unrelated", "/unrelated?tab=one"));
  await browser.open(server.urlOf("unrelated", "/unrelated?tab=two"));
  await waitUntil(() => server.hasServed("/private"), "the unrelated tabs are active");
  await workspace.cli("start", "--site", "https://shop.localhost/anything");
  const countUnrelated = () => server.served.filter(({ path: served }) => served === "/private").length;
  const unrelatedBefore = countUnrelated();
  await delay(300);
  await browser.navigate(loginTab, server.urlOf("www.shop", "/marketing"));
  await waitUntil(() => server.hasServed("/api/last"), "the login flow finishes");
  await delay(500);
  unrelatedDuringRecording = countUnrelated() - unrelatedBefore;
  recording = await workspace.stop();
}, { timeout: 90_000 });

after(async () => { await workspace?.cleanUp(); server?.close(); });

test("records every request once, with the server's status, cookies and bytes", () => {
  const siteTraffic = server.served.filter(({ host }) => host !== "unrelated.localhost");
  assert.ok(siteTraffic.length > 220, `only ${siteTraffic.length} requests were served`);
  assertMatchesServer(recording, siteTraffic);
  assert.equal(recording.eventsOf("Recorder.bodyNotExposed").length, 1); // The CORS preflight.
});

test("keeps the raw Set-Cookie headers of every login redirect", () => {
  const setCookies = (pathname) => headerValues(recording.entryAt(pathname).response.headers, "set-cookie");
  assert.deepEqual(setCookies("/api/login"), ["pre=1; Path=/", "csrf=tok; Path=/; HttpOnly"]);
  assert.deepEqual(setCookies("/authorize"), ["idp=9; Path=/"]);
  assert.deepEqual(setCookies("/callback"), ["session=SECRET_SESSION; Path=/; HttpOnly"]);
});

test("keeps a login and its popups together as one tab", () => {
  assert.deepEqual(recording.hars.map(({ tab }) => tab), [1]);
  assert.equal(recording.entryAt("/popup-callback").tab, 1);
});

test("records WebSocket messages and a still-open event stream", () => {
  assert.deepEqual(server.socketMessages, ["from-page"]);
  assert.deepEqual(recording.entryAt("/socket")._webSocketMessages.map(({ type, data }) => [type, data]), [["send", "from-page"], ["receive", "from-server"]]);
  assert.equal(bodyBytes(recording.entryAt("/api/events")).toString(), "data: server-event\n\n");
});

test("a popup page that never finishes loading is not held back", () => {
  const receivedAt = (pathname) => server.served.find(({ path: served }) => served === pathname)?.receivedAt;
  assert.ok(receivedAt("/endless-popup-rendered") - receivedAt("/endless-popup") < 1000);
});

test("with --site, other tabs and earlier pages of the same tab are not written", () => {
  assert.ok(unrelatedDuringRecording > 5, "the other tab must be active while recording");
  assert.ok(!recording.rawLog.includes("unrelated.localhost"));
  assert.ok(!recording.rawLog.includes("UNRELATED_MARKER"));
});

test("finishes cleanly, with files only the owner can read", () => {
  const { status, directory } = recording;
  assert.equal(status.phase, "stopped");
  assert.deepEqual(status.errors, {});
  assert.equal(status.bodiesUnavailable, 0);
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  const files = fs.readdirSync(directory, { recursive: true }).map((file) => fs.statSync(path.join(directory, file))).filter((file) => file.isFile());
  assert.ok(files.length > 200);
  for (const file of files) assert.equal(file.mode & 0o777, 0o600);
});

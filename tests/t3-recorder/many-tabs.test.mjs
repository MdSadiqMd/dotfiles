// Many tabs at once: open before recording, opened during it, and closed in the middle of it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertMatchesServer, createWorkspace, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const TAB_COUNT = 12;
const REQUESTS_PER_TAB = 150;
const routes = {
  "/idle": () => ({ body: page("document.title = 'idle'") }),
  "/busy": ({ searchParams }) => ({ body: page(`
    const tab = ${JSON.stringify(searchParams.get("tab"))}; document.title = 'Tab ' + tab; localStorage.setItem('tab', tab); console.log('hello from', tab);
    await Promise.all(Array.from({ length: ${REQUESTS_PER_TAB} }, (_, i) => fetch('/api/item?tab=' + tab + '&i=' + i, { method: 'POST', body: 'from ' + tab + ' ' + i }).then((r) => r.text())));
    await fetch('/tab-done?tab=' + tab);`) }),
  "/api/item": ({ searchParams }) => ({ body: `${searchParams.get("tab")}:${searchParams.get("i")}:${"x".repeat(5000)}` }),
  "/slow": ({ response }) => { response.writeHead(200, { "Content-Type": "text/plain" }); response.write("first half"); return null; },
  "/closing": () => ({ body: page("fetch('/slow').then((response) => response.text())") }),
};

let workspace, server, recording;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9423);
  const browser = await workspace.openBrowser();
  const half = TAB_COUNT / 2;
  // Every tab has its own site, so nothing is shared between them by accident.
  const siteOf = (tab) => `tab${tab}`;
  for (let tab = 0; tab < half; tab++) await browser.open(server.urlOf(siteOf(tab), "/idle"));
  await waitUntil(() => server.served.filter(({ path }) => path === "/idle").length === half, "the first tabs are open");
  await delay(300);
  await workspace.cli("start");
  server.served.length = 0;
  const working = [];
  for (let tab = 0; tab < half; tab++) working.push(browser.navigate(tab, server.urlOf(siteOf(tab), `/busy?tab=${tab}`)));
  for (let tab = half; tab < TAB_COUNT; tab++) working.push(browser.open(server.urlOf(siteOf(tab), `/busy?tab=${tab}`)));
  const closing = await browser.open(server.urlOf("closing", "/closing"));
  await Promise.all(working);
  await waitUntil(() => server.served.filter(({ path }) => path === "/tab-done").length === TAB_COUNT, "every tab finishes");
  await waitUntil(() => server.hasServed("/slow"), "the slow download starts");
  // The browser needs a moment to hand over 1,800 bodies that arrived at once. Not counted: "/tab-done"
  // and "/slow", which the browser never reports as finished.
  const finishedBodies = TAB_COUNT * (REQUESTS_PER_TAB + 1) + 1;
  await waitUntil(async () => (await workspace.status()).bodiesSaved >= finishedBodies, "the recorder catches up");
  await delay(500);
  await browser.close(closing);
  await delay(300);
  recording = await workspace.stop();
}, { timeout: 120_000 });

after(async () => { await workspace?.cleanUp(); server?.close(); });

test("records every request of every tab once, byte for byte", () => {
  assert.equal(server.served.filter(({ path }) => path === "/api/item").length, TAB_COUNT * REQUESTS_PER_TAB);
  assert.deepEqual(recording.status.errors, {});
  assert.equal(recording.status.bodiesUnavailable, 0);
  assertMatchesServer(recording, server.served);
});

test("keeps each tab's traffic, console and storage separate", () => {
  const busyTabs = recording.hars.filter(({ entries }) => entries.some(({ request }) => request.url.includes("/busy")));
  assert.equal(busyTabs.length, TAB_COUNT);
  for (const { tab, entries } of busyTabs) {
    const names = new Set(entries.filter(({ request }) => request.url.includes("/api/item")).map(({ request }) => new URL(request.url).searchParams.get("tab")));
    assert.equal(names.size, 1, `tab ${tab} contains traffic of ${[...names]}`);
    const [name] = names;
    const greetings = recording.eventsOf("Runtime.consoleAPICalled").filter((event) => event.tab === tab && event.args[0].value === "hello from").map(({ args }) => args[1].value);
    assert.deepEqual(greetings, [name]);
    const last = recording.eventsOf("Recorder.snapshot").filter((event) => event.tab === tab).at(-1);
    assert.equal(last.title, `Tab ${name}`);
    assert.deepEqual(JSON.parse(recording.read(last.storageFile)).localStorage, { tab: name });
  }
});

test("a tab closed in the middle of a download keeps what had arrived", () => {
  const closed = recording.status.tabs.find(({ url }) => url.includes("/closing"));
  assert.equal(closed.isOpen, false);
  assert.equal(recording.entryAt("/slow").response.content.text, "first half");
  assert.equal(recording.status.tabs.filter(({ isOpen }) => isOpen).length, TAB_COUNT);
});

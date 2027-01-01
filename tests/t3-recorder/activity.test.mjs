// What the page does besides plain requests: console, errors, storage, clicks, typing, uploads, downloads, service workers.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { assertMatchesServer, createWorkspace, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const DOWNLOAD = randomBytes(200_000);
const script = (body) => ({ headers: { "Content-Type": "text/javascript" }, body });
const routes = {
  "/app": () => ({ headers: { "Set-Cookie": "server=1; Path=/; HttpOnly" }, body: page(`
    console.log('order placed', { order: { id: 42, lines: [{ sku: 'A-1' }] } }, new Map([['key', 'value']]));
    console.error('payment failed');
    localStorage.setItem('theme', 'dark'); localStorage.setItem('theme', 'light'); sessionStorage.setItem('step', '2');
    document.cookie = 'fromScript=yes; path=/';
    const database = await new Promise((resolve) => { const open = indexedDB.open('shop', 3);
      open.onupgradeneeded = () => open.result.createObjectStore('cart', { keyPath: 'sku' }); open.onsuccess = () => resolve(open.result); });
    const saved = database.transaction('cart', 'readwrite'); saved.objectStore('cart').put({ sku: 'A-1', count: 3, addedAt: new Date(0) });
    await new Promise((resolve) => { saved.oncomplete = resolve; });
    await (await caches.open('assets-v1')).put('/cached', new Response('x'));
    document.body.insertAdjacentHTML('beforeend', '<button id=buy aria-label="Buy now">Buy</button><input id=email name=email><input id=secret type=password name=password><a id=download href="/file" download="report.bin">Get</a>');
    document.title = 'Shop';
    await fetch('/binary-upload', { method: 'POST', body: new Uint8Array(70_000).map((_, i) => i * 7) });
    const form = new FormData(); form.append('note', 'hello'); form.append('file', new File([new Uint8Array(90_000).map((_, i) => i * 3)], 'photo.png', { type: 'image/png' }));
    await fetch('/form-upload', { method: 'POST', body: form });
    history.pushState({}, '', '/app/orders?tab=open');
    alert('Saved!');
    await fetch('/ready');`) }),
  "/file": () => ({ headers: { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=report.bin" }, body: DOWNLOAD }),
  "/worker-page": () => ({ body: page(`
    await navigator.serviceWorker.register('/service-worker.js'); await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((resolve) => { navigator.serviceWorker.oncontrollerchange = resolve; });
    await fetch('/through-worker').then((response) => response.text()); await fetch('/worker-page-done');`) }),
  "/service-worker.js": () => script(`
    self.oninstall = () => self.skipWaiting(); self.onactivate = (event) => event.waitUntil(clients.claim());
    self.onfetch = (event) => { if (event.request.url.includes('/through-worker')) event.respondWith(fetch('/fetched-by-worker')); };
    console.log('worker started');`),
};

let workspace, server, recording;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9422);
  const browser = await workspace.openBrowser();
  await workspace.cli("start");
  const shop = await browser.open(server.urlOf("shop", "/app"));
  await waitUntil(() => server.hasServed("/ready"), "the page is ready");
  await browser.run(shop, `document.querySelector('#buy').click();
    for (const [id, value] of [['email', 'dummy@shop.test'], ['secret', 'hunter2']]) {
      const field = document.getElementById(id); field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); }
    setTimeout(() => { undefinedFunction(); }); Promise.reject(new Error('unhandled!')); void 0`);
  await delay(1500);
  await browser.run(shop, "document.querySelector('#download').click()");
  await delay(300);
  await browser.navigate(shop, server.urlOf("shop", "/file?by=navigation"));
  await waitUntil(() => server.served.some(({ url }) => url.endsWith("by=navigation")), "the second download starts");
  const workerTab = await browser.open(server.urlOf("worker", "/worker-page"));
  await waitUntil(() => server.hasServed("/worker-page-done"), "the service worker page finishes");
  await browser.openT3Window();
  await delay(1500);
  assert.equal(workerTab, 1);
  recording = await workspace.stop();
}, { timeout: 90_000 });

after(async () => { await workspace?.cleanUp(); server?.close(); });

const actionsOf = (type) => recording.eventsOf("Recorder.userAction").filter((action) => action.type === type);

test("records every request, including binary and file uploads byte for byte", () => {
  assert.deepEqual(recording.status.errors, {});
  const inPages = server.served.filter(({ path }) => path !== "/file");
  assertMatchesServer(recording, inPages);
});

test("records downloads: always the event, and the response when the page navigates to it", () => {
  assert.deepEqual(recording.eventsOf("Page.downloadWillBegin").map(({ url, suggestedFilename }) => [new URL(url).search, suggestedFilename]),
    [["", "report.bin"], ["?by=navigation", "report.bin"]]);
  assert.equal(recording.eventsOf("Page.downloadProgress").filter(({ state }) => state === "completed").length, 2);
  assert.equal(recording.entryAt("/file").response.status, 200);
});

test("records requests a service worker makes for a page", () => {
  assert.ok(recording.entryAt("/through-worker").response.status === 200);
  const workerTabs = recording.status.tabs.filter(({ kind }) => kind === "service_worker");
  assert.equal(workerTabs.length, 1);
  assert.equal(recording.entryAt("/fetched-by-worker").tab, workerTabs[0].tab);
});

test("records console output with the contents of objects", () => {
  const messages = recording.eventsOf("Runtime.consoleAPICalled").map(({ type, args }) => [type, args[0].value]);
  for (const expected of [["log", "order placed"], ["error", "payment failed"], ["log", "worker started"]]) {
    assert.ok(messages.some((message) => message.join() === expected.join()), `missing ${expected}`);
  }
  assert.match(JSON.stringify(recording.eventsOf("Recorder.consoleValues")), /"A-1"|"value":42/);
});

test("records uncaught errors and rejected promises", () => {
  const errors = recording.eventsOf("Runtime.exceptionThrown").map(({ exceptionDetails }) => exceptionDetails.exception.description).join("\n");
  assert.match(errors, /undefinedFunction is not defined/);
  assert.match(errors, /unhandled!/);
});

test("records clicks and typed values", () => {
  const [click] = actionsOf("click").filter(({ element }) => element.selector === "#buy");
  assert.equal(click.element.label, "Buy now");
  assert.deepEqual(actionsOf("input").map(({ element, value }) => [element.name, value]), [["email", "dummy@shop.test"], ["password", "hunter2"]]);
});

test("records storage writes, route changes and dialogs as they happen", () => {
  const writes = [...recording.eventsOf("DOMStorage.domStorageItemAdded"), ...recording.eventsOf("DOMStorage.domStorageItemUpdated")].map(({ key, newValue }) => `${key}=${newValue}`);
  for (const write of ["theme=dark", "theme=light", "step=2"]) assert.ok(writes.includes(write), `missing ${write}`);
  assert.ok(actionsOf("cookie-set").some(({ name, value }) => name === "fromScript" && value === "yes"));
  assert.ok(recording.eventsOf("Page.navigatedWithinDocument").some(({ url }) => url.endsWith("/app/orders?tab=open")));
  assert.equal(recording.eventsOf("Page.javascriptDialogOpening")[0].message, "Saved!");
});

test("snapshots hold the page, its cookies and everything it stored", () => {
  const snapshots = recording.eventsOf("Recorder.snapshot").filter(({ title }) => title === "Shop");
  const last = snapshots.at(-1);
  assert.equal(last.trigger, "stop");
  assert.match(recording.read(last.htmlFile).toString(), /aria-label="Buy now"/);
  const stored = JSON.parse(recording.read(last.storageFile));
  assert.deepEqual(stored.cookies.map(({ name, value }) => `${name}=${value}`).sort(), ["fromScript=yes", "server=1"]);
  assert.deepEqual([stored.localStorage, stored.sessionStorage], [{ theme: "light" }, { step: "2" }]);
  assert.deepEqual(stored.indexedDB, [{ name: "shop", version: 3, stores: { cart: { rowCount: 1, isTruncated: false,
    rows: [{ key: "A-1", value: { sku: "A-1", count: 3, addedAt: "1970-01-01T00:00:00.000Z" } }] } } }]);
  assert.deepEqual(Object.keys(stored.cacheStorage), ["assets-v1"]);
});

test("T3's own windows are never recorded", () => {
  assert.ok(!recording.rawLog.includes("t3code://"));
});

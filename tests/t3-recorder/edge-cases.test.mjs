// Small things that once lost data: quick form submits, unusual stored values, early hints, and `--help` on a live recording.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, headerValues, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const formPage = (title) => () => ({ body: page(`document.body.insertAdjacentHTML('beforeend', '<form action=/submitted method=post><input name=email><input name=password type=password></form>');
  document.title = '${title}'; await fetch('/form-ready')`) });
const routes = {
  "/submit": formPage("submit"), "/enter": formPage("enter"), "/leave": formPage("leave"),
  "/stored": () => ({ body: page(`
    document.title = 'stored'; localStorage.setItem('theme', 'dark');
    const database = await new Promise((resolve) => { const open = indexedDB.open('graph', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('nodes'); open.onsuccess = () => resolve(open.result); });
    const shared = { id: 7 }; const loop = { name: 'loop', first: shared, second: shared }; loop.self = loop; loop.children = [{ parent: loop }];
    const map = new Map(); map.set('me', map);
    const saved = database.transaction('nodes', 'readwrite'); saved.objectStore('nodes').put(loop, 'a'); saved.objectStore('nodes').put(map, 'b');
    await new Promise((resolve) => { saved.oncomplete = resolve; }); await fetch('/stored-ready')`) }),
  "/emptied": () => ({ body: page("localStorage.setItem('left', 'yes'); await fetch('/emptied-ready'); document.documentElement.remove()") }),
  "/early-hints": ({ response }) => { response.writeEarlyHints({ link: "</style.css>; rel=preload; as=style" }); return { headers: { "Set-Cookie": "real=1" }, body: page("await fetch('/hinted')") }; },
};
const typeInto = (values) => Object.entries(values).map(([name, value]) => `{ const field = document.querySelector('[name=${name}]'); field.value = '${value}'; field.dispatchEvent(new Event('input', { bubbles: true })); }`).join("\n");

let workspace, server, recording, helpTexts, phaseAfterHelp;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9429);
  const browser = await workspace.openBrowser();
  await workspace.cli("start");
  const served = (pathname) => server.served.filter(({ path }) => path === pathname).length;

  const [submit, enter, leave] = [await browser.open(server.urlOf("submit", "/submit")), await browser.open(server.urlOf("enter", "/enter")), await browser.open(server.urlOf("leave", "/leave"))];
  await waitUntil(() => served("/form-ready") === 3, "the forms are ready");
  await delay(300);
  await browser.run(submit, `${typeInto({ email: "submit@shop.test", password: "submit-pass" })} document.forms[0].requestSubmit(); void 0`);
  await browser.run(enter, `${typeInto({ password: "enter-pass" })} document.querySelector('[name=password]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); document.querySelector('[name=password]').value = ''; void 0`);
  await browser.run(leave, `${typeInto({ password: "leave-pass" })} location.href = '/left'; void 0`);
  await waitUntil(() => served("/submitted") === 1 && served("/left") === 1, "both pages are left");

  await browser.open(server.urlOf("stored", "/stored"));
  await browser.open(server.urlOf("emptied", "/emptied"));
  await browser.open(server.urlOf("hints", "/early-hints"));
  await waitUntil(() => ["/stored-ready", "/emptied-ready", "/hinted"].every((pathname) => served(pathname) === 1), "the other pages are ready");

  helpTexts = [];
  for (const args of [["stop", "--help"], ["start", "--restart-t3", "-h"], ["export", "--help"], ["status", "-h"]]) helpTexts.push(await workspace.cli(...args));
  phaseAfterHelp = (await workspace.status()).phase;
  await delay(1000);
  recording = await workspace.stop();
}, { timeout: 90_000 });

after(async () => { await workspace?.cleanUp(); server?.close(); });

const actionsOn = (host) => recording.eventsOf("Recorder.userAction").filter(({ url }) => new URL(url).hostname === `${host}.localhost`)
  .map(({ type, key, value }) => [type, key ?? value]);
const lastSnapshotOf = (host) => recording.eventsOf("Recorder.snapshot").filter(({ trigger, url }) => trigger === "stop" && new URL(url).hostname === `${host}.localhost`).at(-1);

test("--help explains a command without running it", () => {
  for (const text of helpTexts) assert.match(text, /^Records everything the T3 Code browser does/);
  assert.equal(phaseAfterHelp, "recording");
});

test("keeps values typed just before a submit, Enter or leaving the page, once and in order", () => {
  assert.deepEqual(actionsOn("submit"), [["input", "submit@shop.test"], ["input", "submit-pass"], ["submit", undefined]]);
  assert.deepEqual(actionsOn("enter"), [["input", "enter-pass"], ["key", "Enter"]]);
  assert.deepEqual(actionsOn("leave"), [["input", "leave-pass"]]);
});

test("a snapshot survives stored values that contain themselves", () => {
  const stored = JSON.parse(recording.read(lastSnapshotOf("stored").storageFile));
  assert.deepEqual(stored.localStorage, { theme: "dark" });
  assert.deepEqual(stored.indexedDB[0].stores.nodes.rows, [
    { key: "a", value: { name: "loop", first: { id: 7 }, second: { id: 7 }, self: "[Circular]", children: [{ parent: "[Circular]" }] } },
    { key: "b", value: { Map: [["me", "[Circular]"]] } },
  ]);
});

test("a snapshot survives a page that removed its own document", () => {
  assert.equal(JSON.parse(recording.read(lastSnapshotOf("emptied").storageFile)).localStorage.left, "yes");
  assert.deepEqual(recording.status.errors, {});
});

test("records the real response after early hints", () => {
  const { response } = recording.entryAt("/early-hints");
  assert.equal(response.status, 200);
  assert.deepEqual(headerValues(response.headers, "set-cookie"), ["real=1"]);
});

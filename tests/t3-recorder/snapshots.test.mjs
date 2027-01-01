// Snapshot order and failures, with a stand-in page whose answers are timed exactly.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createPageSnapshots } from "../../agents/skills/t3-recorder/lib/page-snapshots.mjs";

const PAGE_STATE = JSON.stringify({ url: "http://shop.test/", title: "Shop", visibility: "visible", html: "", storage: {} });

function createSnapshots() {
  const logged = [];
  const snapshots = createPageSnapshots({ counts: { snapshots: 0 }, files: { saveSnapshot: () => "file" }, track: () => {},
    log: (_session, method, { trigger, reason }) => logged.push([method, trigger, reason]) });
  return { logged, snapshots };
}

function createPage(replies) {
  const answers = { "Page.createIsolatedWorld": async () => ({ executionContextId: 1 }), "Runtime.evaluate": async () => ({ result: { value: PAGE_STATE } }),
    "Network.getCookies": async () => ({ cookies: [] }), "Page.captureScreenshot": async () => ({ data: "" }), ...replies };
  return { type: "webview", targetId: "page", tab: {}, send: (method) => answers[method]() };
}

test("the last snapshot is written last, even when an earlier screenshot is slow", async () => {
  const { logged, snapshots } = createSnapshots();
  const delaysMs = [80, 0];
  const page = createPage({ "Page.captureScreenshot": async () => { await delay(delaysMs.shift()); return { data: "" }; } });
  await Promise.all([snapshots.take(page, "click"), snapshots.take(page, "stop")]);
  assert.deepEqual(logged.map(([, trigger]) => trigger), ["click", "stop"]);
});

test("a failed snapshot is written down, and does not block the next one", async () => {
  const { logged, snapshots } = createSnapshots();
  const outcomes = [new Error("Target closed"), null];
  const page = createPage({ "Page.createIsolatedWorld": async () => { const error = outcomes.shift(); if (error) throw error; return { executionContextId: 1 }; } });
  const results = await Promise.allSettled([snapshots.take(page, "click"), snapshots.take(page, "stop")]);
  assert.deepEqual(results.map(({ status }) => status), ["rejected", "fulfilled"]);
  assert.deepEqual(logged, [["Recorder.snapshotFailed", "click", "Target closed"], ["Recorder.snapshot", "stop", undefined]]);
});

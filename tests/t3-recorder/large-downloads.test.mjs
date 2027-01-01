// Several tabs downloading large files at the same moment: far more data than the debugger connection can queue.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { assertMatchesServer, createWorkspace, waitUntil } from "./harness.mjs";
import { page, startServer } from "./test-server.mjs";

const TAB_COUNT = 5;
const FILES_PER_TAB = 5;
const FILE = randomBytes(25 * 1024 * 1024);
const routes = {
  "/files": () => ({ body: page(`for (let i = 0; i < ${FILES_PER_TAB}; i++) await fetch('/file?i=' + i).then((r) => r.arrayBuffer()); await fetch('/done')`) }),
  "/file": () => ({ headers: { "Content-Type": "application/octet-stream" }, body: FILE }),
};

let workspace, server, recording;

before(async () => {
  server = await startServer(routes);
  workspace = await createWorkspace(9426);
  const browser = await workspace.openBrowser();
  await workspace.cli("start");
  for (let tab = 0; tab < TAB_COUNT; tab++) await browser.open(server.urlOf(`files${tab}`, "/files"));
  await waitUntil(() => server.served.filter(({ path }) => path === "/done").length === TAB_COUNT, "every download finishes");
  recording = await workspace.stop();
}, { timeout: 180_000 });

after(async () => { await workspace?.cleanUp(); server?.close(); });

test("saves every byte without losing the connection", () => {
  assert.equal(server.served.filter(({ path }) => path === "/file").length, TAB_COUNT * FILES_PER_TAB);
  assert.equal(recording.status.bodiesUnavailable, 0);
  assert.deepEqual(recording.status.errors, {});
  assert.equal(recording.eventsOf("Recorder.targetDetached").length, 0);
  assertMatchesServer(recording, server.served);
});

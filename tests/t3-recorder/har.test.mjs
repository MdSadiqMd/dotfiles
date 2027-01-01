// HAR export from hand-written events: the odd recordings a browser or a crash can leave behind.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { exportHars } from "../../agents/skills/t3-recorder/lib/har.mjs";

const URL_OF_PAGE = "http://shop.test/";
const RECORDED_AT = "2026-01-02T03:04:05.000Z";
const response = (status) => ({ url: URL_OF_PAGE, status, headers: {}, mimeType: "text/plain" });
const requestSent = (more) => ["Network.requestWillBeSent", { timestamp: 1, wallTime: 1_700_000_000, type: "Document", request: { url: URL_OF_PAGE, method: "GET", headers: {} }, ...more }];
const rawResponse = (statusCode, headers) => ["Network.responseReceivedExtraInfo", { statusCode, headers }];
const responseReceived = (hasExtraInfo) => ["Network.responseReceived", { timestamp: 2, type: "Document", hasExtraInfo, response: response(200) }];

async function exportEntries(events) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "t3-recorder-test-"));
  try {
    const lines = events.map(([method, params]) => JSON.stringify({ recordedAt: RECORDED_AT, tab: 1, method, params: { requestId: "1", ...params } }));
    fs.writeFileSync(path.join(directory, "events.jsonl"), lines.join("\n"));
    const [{ file }] = await exportHars(directory);
    assert.deepEqual(fs.readdirSync(directory).sort(), ["events.jsonl", path.basename(file)]);
    return JSON.parse(fs.readFileSync(file, "utf8")).log.entries;
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
}

test("a response without a request or a time uses the time it was recorded", async () => {
  const [entry] = await exportEntries([responseReceived(false)]);
  assert.equal(entry.startedDateTime, RECORDED_AT);
  assert.equal(entry._isRequestMissing, true);
});

test("early hints do not replace the real response, or shift the redirect after it", async () => {
  const entries = await exportEntries([
    requestSent(), rawResponse(103, { link: "</a.css>" }), rawResponse(302, { "set-cookie": "first=1", location: "/next" }),
    requestSent({ timestamp: 2, redirectHasExtraInfo: true, redirectResponse: response(302) }),
    rawResponse(100, {}), rawResponse(103, { link: "</b.css>" }), rawResponse(200, { "set-cookie": "second=2" }), responseReceived(true),
  ]);
  assert.deepEqual(entries.map(({ response: { status, headers } }) => [status, headers.find(({ name }) => name === "set-cookie")?.value]),
    [[302, "first=1"], [200, "second=2"]]);
});

test("a lost body file marks its own entry and keeps the others", async () => {
  const entries = await exportEntries([
    requestSent(), ["Recorder.requestBody", { file: "bodies/000001-request.bin" }], responseReceived(false), ["Recorder.responseBody", { file: "bodies/000002.txt" }],
    requestSent({ requestId: "2" }), ["Network.responseReceived", { requestId: "2", timestamp: 2, hasExtraInfo: false, response: response(204) }],
  ]);
  assert.deepEqual(entries.map((entry) => [entry.response.status, entry._bodyIncomplete]), [[200, "bodies/000002.txt is missing"], [204, undefined]]);
  assert.equal(entries[0].request.postData.comment, "bodies/000001-request.bin is missing");
});

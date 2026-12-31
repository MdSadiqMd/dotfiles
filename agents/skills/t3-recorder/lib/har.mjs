import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { EVENTS_FILE } from "./capture-files.mjs";
import { toHarEntry } from "./har-entry.mjs";

/** Writes one HAR file per tab, which DevTools, Charles and Proxyman can open. */
export async function exportHars(directory) {
  const exchangesByTab = await readExchanges(directory);
  return [...exchangesByTab].sort(([a], [b]) => a - b).map(([tab, exchanges]) => {
    const file = path.join(directory, `tab-${tab}-${hostOf(exchanges)}.har`);
    // Renamed when complete, so a failed export never leaves half a HAR under the real name.
    const unfinished = `${file}.tmp`;
    const har = fs.openSync(unfinished, "w", 0o600);
    try {
      // Written entry by entry: a long session's bodies can exceed the maximum string size.
      fs.writeSync(har, '{"log":{"version":"1.2","creator":{"name":"t3-recorder","version":"1"},"pages":[],"entries":[\n');
      exchanges.forEach((exchange, index) => fs.writeSync(har, (index ? ",\n" : "") + JSON.stringify(toHarEntry(exchange, directory))));
      fs.writeSync(har, "\n]}}\n");
    } finally {
      fs.closeSync(har);
    }
    fs.renameSync(unfinished, file);
    return { tab, file, entries: exchanges.length };
  });
}

function hostOf(exchanges) {
  const { url } = (exchanges.find(({ resourceType }) => resourceType === "Document") ?? exchanges[0]).request;
  return (URL.canParse(url) && new URL(url).hostname.replace(/[^\w.-]/g, "_")) || "page";
}

async function readExchanges(directory) {
  const exchangesByTab = new Map();
  const requests = new Map();
  const lines = readline.createInterface({ input: fs.createReadStream(path.join(directory, EVENTS_FILE)) });
  for await (const line of lines) {
    let event;
    // A recorder that was killed can leave its last line half written.
    try { event = JSON.parse(line); } catch { continue; }
    const { tab, method, params, recordedAt } = event;
    if (!params?.requestId) continue;
    // Not keyed by session: a worker's request and its raw headers arrive on different sessions.
    if (!requests.has(params.requestId)) requests.set(params.requestId, { hops: [], requestExtras: [], responseExtras: [] });
    const newHop = applyEvent(requests.get(params.requestId), method, params);
    if (!newHop) continue;
    newHop.recordedAt = recordedAt;
    if (!exchangesByTab.has(tab)) exchangesByTab.set(tab, []);
    exchangesByTab.get(tab).push(newHop);
  }
  for (const request of requests.values()) attachRawHeaders(request);
  return exchangesByTab;
}

/** Folds one event into its request. Returns the new hop when the event starts one (a request or a redirect). */
function applyEvent(request, method, params) {
  const { requestId, timestamp } = params;
  const hop = request.hops.at(-1);
  const startHop = (newHop) => { request.hops.push(newHop); return newHop; };
  if (method === "Network.requestWillBeSent") {
    if (hop && params.redirectResponse) Object.assign(hop, { response: params.redirectResponse, hasExtraInfo: params.redirectHasExtraInfo, endedAt: timestamp });
    const started = { requestId, request: params.request, startedAt: timestamp, wallTime: params.wallTime, resourceType: params.type };
    if (!hop?.isRequestMissing) return startHop(started);
    Object.assign(hop, started, { isRequestMissing: false });
    return null;
  }
  if (method === "Network.responseReceived" && !hop) {
    // A service worker's own script, or a page that was already loading when the recording started.
    return startHop({ requestId, request: { method: "GET", url: params.response.url, headers: params.response.requestHeaders ?? {} }, isRequestMissing: true,
      startedAt: timestamp, wallTime: params.response.responseTime / 1000, resourceType: params.type, response: params.response, hasExtraInfo: params.hasExtraInfo });
  }
  if (method === "Network.webSocketCreated") {
    return startHop({ requestId, request: { method: "GET", url: params.url, headers: {} }, resourceType: "WebSocket", messages: [] });
  }
  if (method === "Network.requestWillBeSentExtraInfo") request.requestExtras.push(params);
  // Early hints (103) and other interim replies come before the real one, which is the only one the response describes.
  else if (method === "Network.responseReceivedExtraInfo" && !isInterim(params.statusCode)) request.responseExtras.push(params);
  if (!hop) return null;
  switch (method) {
    case "Network.responseReceived": Object.assign(hop, { response: params.response, hasExtraInfo: params.hasExtraInfo }); break;
    case "Network.loadingFinished": hop.endedAt = timestamp; break;
    case "Network.loadingFailed": Object.assign(hop, { endedAt: timestamp, failure: params.errorText }); break;
    case "Recorder.responseBody": hop.bodyFile = params.file; break;
    case "Recorder.bodyUnavailable": Object.assign(hop, { bodyFile: params.savedBytes ? params.file : undefined, bodyProblem: params.reason }); break;
    case "Recorder.requestBody": hop.requestBodyFile = params.file; break;
    case "Network.webSocketWillSendHandshakeRequest": Object.assign(hop, { startedAt: timestamp, wallTime: params.wallTime, rawRequestHeaders: params.request.headers }); break;
    case "Network.webSocketHandshakeResponseReceived": Object.assign(hop, { response: params.response, endedAt: timestamp }); break;
    case "Network.webSocketFrameSent": hop.messages?.push(toMessage("send", params)); break;
    case "Network.webSocketFrameReceived": hop.messages?.push(toMessage("receive", params)); break;
  }
  return null;
}

const isInterim = (statusCode) => statusCode >= 100 && statusCode < 200 && statusCode !== 101;

/** Raw headers (Cookie, Set-Cookie) arrive as separate events, in redirect order, only for hops that reached the network. */
function attachRawHeaders({ hops, requestExtras, responseExtras }) {
  for (const hop of hops) {
    if (hop.response && hop.hasExtraInfo === false) continue;
    hop.rawRequestHeaders ??= requestExtras.shift()?.headers;
    const responseExtra = responseExtras.shift();
    hop.rawResponseHeaders = responseExtra?.headers;
    hop.rawStatusCode = responseExtra?.statusCode;
  }
}

function toMessage(type, { timestamp, response }) {
  return { type, time: timestamp, opcode: response.opcode, data: response.payloadData };
}

import { createResponseBodies } from "./response-bodies.mjs";

const MEGABYTE = 1024 * 1024;
const INLINE_REQUEST_BODY_BYTES = 64 * 1024;

/** Requests, responses, raw headers, bodies, WebSockets and event streams. */
export function createNetworkRecorder({ files, counts, log, track }) {
  const bodies = createResponseBodies({ files, counts, log });

  function enable(session) {
    // Durable messages keep bodies outside the page's process, so they survive it navigating away.
    // The limits are per target and only fill while a body is unread, since bodies stream to disk.
    track(session.send("Network.enable", { maxTotalBufferSize: 256 * MEGABYTE, maxResourceBufferSize: 128 * MEGABYTE,
      maxPostDataSize: 64 * MEGABYTE, enableDurableMessages: true, reportDirectSocketTraffic: true }));
  }

  function record(session, method, params) {
    if (method === "Network.requestWillBeSent") return recordRequest(session, params);
    // Chunks go to the body file; repeating them in the log would double its size.
    const { data: chunk, ...withoutChunk } = params;
    log(session, method, method === "Network.dataReceived" ? withoutChunk : params);

    if (method === "Network.responseReceived") {
      counts.responses++;
      bodies.begin(session, params);
    } else if (method === "Network.dataReceived") {
      bodies.addChunk(params);
    } else if (method === "Network.loadingFinished") {
      track(bodies.finish(params.requestId, false, session));
    } else if (method === "Network.loadingFailed") {
      counts.failedRequests++;
      track(bodies.finish(params.requestId, true, session));
    } else if (method === "Network.webSocketFrameSent" || method === "Network.webSocketFrameReceived") {
      counts.webSocketMessages++;
    }
  }

  function recordRequest(session, params) {
    counts.requests++;
    session.tab.requests++;
    const { postData, postDataEntries, ...request } = params.request;
    const body = readInlineBody(postData, postDataEntries);
    const isLarge = body !== null && body.length > INLINE_REQUEST_BODY_BYTES;
    log(session, "Network.requestWillBeSent", isLarge ? { ...params, request } : params);
    if (body) return saveRequestBody(session, params.requestId, body);
    if (!request.hasPostData) return;
    // File uploads are not included in the event, so ask for them.
    track(session.send("Network.getRequestPostData", { requestId: params.requestId }).then(
      (post) => saveRequestBody(session, params.requestId, Buffer.from(post.postData, post.base64Encoded ? "base64" : "utf8")),
      (error) => log(session, "Recorder.requestBodyUnavailable", { requestId: params.requestId, reason: error.message }),
    ));
  }

  /** `postData` is text and corrupts binary uploads, so prefer the raw entries when they are complete. */
  function readInlineBody(postData, entries) {
    if (entries?.length && entries.every(({ bytes }) => bytes !== undefined)) {
      return Buffer.concat(entries.map(({ bytes }) => Buffer.from(bytes, "base64")));
    }
    return postData === undefined ? null : Buffer.from(postData, "utf8");
  }

  function saveRequestBody(session, requestId, bytes) {
    const file = files.createBody("", "-request");
    files.replaceBody(file, bytes);
    log(session, "Recorder.requestBody", { requestId, file, sizeBytes: bytes.length });
  }

  return { enable, record, finishUnread: bodies.finishUnread, closeUnfinished: bodies.closeUnfinished };
}

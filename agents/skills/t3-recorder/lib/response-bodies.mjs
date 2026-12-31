import { createByteBudget } from "./byte-budget.mjs";

const STREAM_AFTER_MS = 150;
// Chromium drops a debugger connection with 256 MB queued, and bodies grow by a third in transit.
const READ_BUDGET_BYTES = 64 * 1024 * 1024;

/**
 * Saves every response body. A short one is read once it has finished. A long one is streamed to
 * disk while it downloads, so an endless stream or a tab closed halfway still leaves what arrived.
 */
export function createResponseBodies({ files, counts, log }) {
  // Keyed by request ID, which is unique across the browser: a cross-site iframe's response
  // is announced on the page's session, but its data and completion arrive on the iframe's.
  const openBodies = new Map();
  const withinReadBudget = createByteBudget(READ_BUDGET_BYTES);

  function begin(session, params) {
    if (params.type === "Preflight") {
      return log(session, "Recorder.bodyNotExposed", { requestId: params.requestId, reason: "browsers discard CORS preflight bodies" });
    }
    const body = { session, requestId: params.requestId, file: files.createBody(params.response.mimeType),
      isStreaming: false, isFinishing: false, queuedChunks: [], receivedBytes: 0 };
    body.streamTimer = setTimeout(() => stream(body), STREAM_AFTER_MS);
    openBodies.set(params.requestId, body);
  }

  async function stream(body) {
    try {
      const { bufferedData } = await body.session.send("Network.streamResourceContent", { requestId: body.requestId });
      if (body.isFinishing) return;
      for (const chunk of [bufferedData, ...body.queuedChunks]) if (chunk) files.appendBody(body.file, Buffer.from(chunk, "base64"));
      body.isStreaming = true;
    } catch { /* Already finished or not streamable: finish() asks for the whole body instead. */ } finally {
      body.queuedChunks = [];
    }
  }

  function addChunk(params) {
    const body = openBodies.get(params.requestId);
    if (!body) return;
    body.receivedBytes += params.dataLength;
    if (!params.data) return;
    if (body.isStreaming) files.appendBody(body.file, Buffer.from(params.data, "base64"));
    else body.queuedChunks.push(params.data);
  }

  async function finish(requestId, isPartial, finishingSession) {
    const body = openBodies.get(requestId);
    if (!body || body.isFinishing) return;
    body.isFinishing = true;
    clearTimeout(body.streamTimer);
    try {
      // Never wait for the stream to start: the browser leaves that command unanswered during a navigation.
      if (!body.isStreaming || isShort(body)) {
        await withinReadBudget(body.receivedBytes, async () => {
          const whole = await finishingSession.send("Network.getResponseBody", { requestId })
            .catch(() => body.session.send("Network.getResponseBody", { requestId }));
          files.replaceBody(body.file, Buffer.from(whole.body, whole.base64Encoded ? "base64" : "utf8"));
        });
      }
      saved(body, isPartial);
    } catch (error) {
      markUnavailable(body, error.message);
    } finally {
      openBodies.delete(requestId);
    }
  }

  const isShort = (body) => files.bodySizeBytes(body.file) < body.receivedBytes;

  function saved(body, isPartial) {
    if (isShort(body)) return markUnavailable(body, "the browser discarded part of this body");
    counts.bodiesSaved++;
    log(body.session, "Recorder.responseBody", { requestId: body.requestId, file: body.file,
      sizeBytes: files.bodySizeBytes(body.file), isPartial });
  }

  function markUnavailable(body, reason) {
    counts.bodiesUnavailable++;
    log(body.session, "Recorder.bodyUnavailable", { requestId: body.requestId, file: body.file,
      savedBytes: files.bodySizeBytes(body.file), receivedBytes: body.receivedBytes, reason });
  }

  /** Long-lived streams and tabs closed mid-download keep whatever arrived. */
  function closeUnfinished(session) {
    for (const [requestId, body] of openBodies) {
      if (body.isFinishing || (session && body.session !== session)) continue;
      openBodies.delete(requestId);
      clearTimeout(body.streamTimer);
      saved(body, true);
    }
  }

  /** A page that leaves without reading a response never reports it finished; the browser still holds it. */
  function finishUnread(session) {
    const unread = [...openBodies.values()].filter((body) => (!session || body.session === session) && isShort(body));
    return Promise.all(unread.map((body) => finish(body.requestId, true, body.session)));
  }

  return { begin, addChunk, finish, finishUnread, closeUnfinished };
}

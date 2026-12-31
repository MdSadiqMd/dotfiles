import { collectPageStateExpression } from "./page-state.mjs";
import { ISOLATED_WORLD } from "./user-actions.mjs";

const SETTLE_MS = 700;
const PAGE_READ_LIMIT_MS = 8_000;
// A covered or minimised window never draws the frame a screenshot waits for.
const SCREENSHOT_LIMIT_MS = 2_500;
const DATABASE_ROW_LIMIT = 2_000;

/** What the user saw and what the page stored: a screenshot, the rendered HTML, cookies and storage. */
export function createPageSnapshots({ files, counts, log, track }) {
  const waiting = new Map();
  const lastTurns = new WeakMap();

  /** At most one snapshot per settle period, so a burst of clicks or route changes stays cheap. */
  function request(session, trigger) {
    if (waiting.has(session)) return;
    waiting.set(session, setTimeout(() => {
      waiting.delete(session);
      track(take(session, trigger));
    }, SETTLE_MS));
  }

  function cancel(session) {
    clearTimeout(waiting.get(session));
    waiting.delete(session);
  }

  /** One at a time per page: a slow screenshot must not put an older snapshot after the final one. */
  function take(session, trigger) {
    const turn = (lastTurns.get(session) ?? Promise.resolve()).then(() => read(session, trigger));
    lastTurns.set(session, turn.catch((error) => log(session, "Recorder.snapshotFailed", { trigger, reason: error.message })));
    return turn;
  }

  async function read(session, trigger) {
    const send = (method, params) => session.send(method, params, PAGE_READ_LIMIT_MS);
    const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: session.targetId, worldName: ISOLATED_WORLD });
    const includesDatabases = trigger !== "click"; // Reading databases is too heavy to repeat on every click.
    const { result, exceptionDetails } = await send("Runtime.evaluate", { contextId: executionContextId, awaitPromise: true, returnByValue: true,
      expression: collectPageStateExpression({ includesDatabases, rowLimit: DATABASE_ROW_LIMIT }) });
    if (exceptionDetails) throw new Error(`snapshot: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    const { url, title, visibility, html, storage } = JSON.parse(result.value);
    const { cookies } = await send("Network.getCookies", {});
    if (session.type !== "iframe") session.tab.title = title;
    counts.snapshots++;
    log(session, "Recorder.snapshot", { trigger, url, title, visibility,
      htmlFile: files.saveSnapshot("html", html),
      storageFile: files.saveSnapshot("json", JSON.stringify({ cookies, ...storage }, null, 2)),
      screenshotFile: await takeScreenshot(session, visibility) });
  }

  async function takeScreenshot(session, visibility) {
    // A background tab has nothing drawn, and asking for a picture would wake it up.
    if (session.type === "iframe" || visibility !== "visible") return null;
    // WebP keeps transparency; a page without its own background would be black in a JPEG.
    const screenshot = await session.send("Page.captureScreenshot", { format: "webp", quality: 80 }, SCREENSHOT_LIMIT_MS).catch(() => null);
    return screenshot && files.saveSnapshot("webp", Buffer.from(screenshot.data, "base64"));
  }

  return { request, cancel, take };
}

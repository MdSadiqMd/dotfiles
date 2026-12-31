import { ACTION_BINDING, ISOLATED_WORLD, WATCH_ACTIONS_SOURCE } from "./user-actions.mjs";

/** OAuth popups close themselves within milliseconds of loading, before their last page can be read. */
const DELAY_POPUP_CLOSE = "{ const close = window.close.bind(window); window.close = () => { setTimeout(close, 300); }; }";
const CONSOLE_DEPTH = 3;
const CONSOLE_READ_LIMIT = 50;
const UNREADABLE_CONSOLE_CLASSES = new Set(["Window", "Document", "HTMLDocument", "global"]);
const RECORDED_EVENTS = new Set([
  "Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Log.entryAdded", "Audits.issueAdded",
  "Page.frameNavigated", "Page.navigatedWithinDocument", "Page.domContentEventFired", "Page.loadEventFired", "Page.windowOpen",
  "Page.javascriptDialogOpening", "Page.javascriptDialogClosed", "Page.downloadWillBegin", "Page.downloadProgress",
  "DOMStorage.domStorageItemAdded", "DOMStorage.domStorageItemUpdated", "DOMStorage.domStorageItemRemoved", "DOMStorage.domStorageItemsCleared",
  "PerformanceTimeline.timelineEventAdded",
]);

/** Everything that is not network traffic: console, errors, navigation, dialogs, storage writes, user actions. */
export function createPageActivity({ counts, log, track, snapshots }) {
  let consoleReads = 0;

  function enable(session, { isPopup }) {
    // A target type that lacks one of these domains answers with an error, which is expected.
    const enableDomain = (method, params) => track(session.send(method, params).catch((error) => {
      if (!/wasn't found|not supported|not allowed/i.test(error.message)) throw error;
    }));
    enableDomain("Runtime.enable");
    enableDomain("Log.enable");
    if (!session.isPage) return;
    enableDomain("Page.enable");
    enableDomain("DOMStorage.enable");
    enableDomain("Audits.enable");
    enableDomain("Network.enableReportingApi", { enable: true });
    enableDomain("PerformanceTimeline.enable", { eventTypes: ["largest-contentful-paint", "layout-shift"] });
    enableDomain("Runtime.addBinding", { name: ACTION_BINDING, executionContextName: ISOLATED_WORLD });
    enableDomain("Page.addScriptToEvaluateOnNewDocument", { source: WATCH_ACTIONS_SOURCE, worldName: ISOLATED_WORLD, runImmediately: true });
    if (isPopup) enableDomain("Page.addScriptToEvaluateOnNewDocument", { source: DELAY_POPUP_CLOSE });
    snapshots.request(session, "recording-started");
  }

  function record(session, method, params) {
    if (method === "Runtime.bindingCalled") return recordUserAction(session, params);
    if (!RECORDED_EVENTS.has(method)) return;
    log(session, method, params);
    if (method === "Runtime.consoleAPICalled") {
      counts.consoleMessages++;
      track(recordConsoleValues(session, params));
    } else if (method === "Runtime.exceptionThrown") counts.pageErrors++;
    else if (method === "Page.loadEventFired") snapshots.request(session, "load");
    else if (method === "Page.navigatedWithinDocument") {
      if (params.frameId === session.targetId && session.type !== "iframe") session.tab.url = params.url;
      snapshots.request(session, "navigation");
    }
  }

  function recordUserAction(session, { name, payload }) {
    if (name !== ACTION_BINDING) return; // Another tool's binding, such as T3's own.
    const action = JSON.parse(payload);
    counts.userActions++;
    log(session, "Recorder.userAction", action);
    if (action.type === "click" || action.type === "submit") snapshots.request(session, "click");
  }

  /** The console event only carries a short preview of an object, so read its contents as well. */
  async function recordConsoleValues(session, { args, timestamp }) {
    const objects = args.filter(({ objectId, subtype, className }) => objectId && subtype !== "node" && !UNREADABLE_CONSOLE_CLASSES.has(className));
    if (!objects.length || consoleReads >= CONSOLE_READ_LIMIT) return;
    consoleReads++;
    try {
      const values = await Promise.all(objects.map(async ({ objectId }) => {
        const { result } = await session.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function () { return this; }",
          serializationOptions: { serialization: "deep", maxDepth: CONSOLE_DEPTH } });
        return result.deepSerializedValue;
      }));
      log(session, "Recorder.consoleValues", { timestamp, values });
    } catch { /* The page moved on; the preview is already logged. */ } finally {
      consoleReads--;
      for (const { objectId } of objects) session.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }

  return { enable, record };
}

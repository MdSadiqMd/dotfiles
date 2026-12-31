import { setTimeout as delay } from "node:timers/promises";
import { createNetworkRecorder } from "./network.mjs";
import { createPageActivity } from "./page-activity.mjs";
import { createPageSnapshots } from "./page-snapshots.mjs";
import { createTabs } from "./tabs.mjs";

const STALL_LIMIT_MS = 5_000;
const STOP_LIMIT_MS = 120_000;
const ERROR_LIMIT = 50;
const WORKER_TARGETS = [{ type: "service_worker" }, { type: "shared_worker" }];
const TOP_LEVEL_TARGETS = [{ type: "webview" }, { type: "page" }, ...WORKER_TARGETS];
const CHILD_TARGETS = [{ type: "iframe" }, { type: "worker" }];
const PAGE_TYPES = new Set(["webview", "page", "iframe"]);
// A tab, worker or page closing under a command is normal; unfinished bodies are logged on detach.
const EXPECTED_ERRORS = /connection closed|Session with given id not found|Target closed|Cannot find context|context was destroyed|No frame for given id|Not attached to an active page|Inspected target navigated/i;

/**
 * Records every T3 browser tab at once, plus its popups, iframes and workers. With `siteHosts`, a tab
 * is recorded from the moment it visits one of them; before that, nothing about it is written.
 * The recorder outlives a connection: `attachTo` can be called again after T3 comes back.
 */
export function createRecorder({ files, siteHosts, isNetworkOnly }) {
  const counts = { requests: 0, responses: 0, failedRequests: 0, bodiesSaved: 0, bodiesUnavailable: 0, webSocketMessages: 0,
    consoleMessages: 0, pageErrors: 0, userActions: 0, snapshots: 0 };
  const errors = new Map();
  const pendingWork = new Set();
  const tabs = createTabs({ siteHosts });
  let sessions = new Map();
  let client = null;

  const snapshots = createPageSnapshots({ files, counts, log, track });
  const network = createNetworkRecorder({ files, counts, log, track });
  const activity = createPageActivity({ counts, log, track, snapshots });

  function log(session, method, params) {
    files.appendEvent({ tab: tabs.numberOf(session.tab), targetType: session.type, targetId: session.targetId, sessionId: session.id, method, params });
  }

  function noteError(error) {
    const message = error?.message ?? String(error);
    if (EXPECTED_ERRORS.test(message)) return;
    if (errors.has(message) || errors.size < ERROR_LIMIT) errors.set(message, (errors.get(message) ?? 0) + 1);
  }

  function track(work) {
    const settled = work.catch(noteError).finally(() => pendingWork.delete(settled));
    pendingWork.add(settled);
  }

  function attach({ sessionId, targetInfo, waitingForDebugger }, parent) {
    const { type, targetId, url } = targetInfo;
    const send = (method, params, timeoutMs) => client.send(method, params, sessionId, timeoutMs);
    // T3's own windows are pages at t3code://. They are released untouched.
    const isT3Window = !parent && type === "page" && url !== "" && !/^(https?:|about:blank)/.test(url);
    if (!isT3Window) {
      const { tab, isPopup } = parent ? { tab: parent.tab, isPopup: false } : tabs.forTarget(targetInfo);
      if (parent) tabs.addChild(targetId, tab);
      const session = { id: sessionId, type, targetId, tab, isPopup, isActive: false, isPage: PAGE_TYPES.has(type), send };
      sessions.set(sessionId, session);
      network.enable(session);
      if (session.isPage) track(send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: CHILD_TARGETS }));
      activateWhenRecording(session);
    }
    // Commands above are queued before this, so a new page is fully watched before its first line runs.
    if (waitingForDebugger) track(send("Runtime.runIfWaitingForDebugger"));
    if (isT3Window) track(client.send("Target.detachFromTarget", { sessionId }));
  }

  function activateWhenRecording(session) {
    if (session.isActive || !session.tab.filter.isRecording()) return;
    session.isActive = true;
    log(session, "Recorder.targetAttached", { url: session.tab.url, isPopup: session.isPopup });
    if (!isNetworkOnly) activity.enable(session, { isPopup: session.isPopup });
  }

  function detach(sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    snapshots.cancel(session);
    network.closeUnfinished(session);
    if (!session.isPopup && TOP_LEVEL_TARGETS.some(({ type }) => type === session.type)) session.tab.isOpen = false;
    if (session.isActive) log(session, "Recorder.targetDetached", {});
  }

  function recordNetworkEvent(session, method, params) {
    const isTabDocument = params.type === "Document" && params.frameId === session.targetId && session.type !== "iframe";
    const isTabNavigation = isTabDocument && method === "Network.requestWillBeSent";
    for (const accepted of session.tab.filter.accept({ method, params }, isTabNavigation)) network.record(session, accepted.method, accepted.params);
    // A new T3 window looks like any blank page until it loads T3's own address.
    if (isTabNavigation && session.type === "page" && !/^https?:/.test(params.request.url)) {
      detach(session.id);
      return track(client.send("Target.detachFromTarget", { sessionId: session.id }));
    }
    if (isTabNavigation && !session.isPopup) session.tab.url = params.request.url;
    if (isTabDocument) track(network.finishUnread(session));
  }

  function onEvent({ method, params, sessionId }) {
    try {
      if (method === "Target.attachedToTarget") return attach(params, sessions.get(sessionId));
      if (method === "Target.detachedFromTarget") return detach(params.sessionId);
      const session = sessions.get(sessionId);
      if (!session) return;
      if (method.startsWith("Network.") && params.requestId !== undefined) recordNetworkEvent(session, method, params);
      else if (session.tab.filter.isRecording()) {
        if (method.startsWith("Network.")) log(session, method, params);
        else activity.record(session, method, params);
      }
      activateWhenRecording(session);
    } catch (error) {
      noteError(error);
    }
  }

  function connectionLost() {
    for (const sessionId of [...sessions.keys()]) detach(sessionId);
    client = null;
  }

  /** Waits for work in progress for as long as it keeps getting somewhere; one stuck page cannot hold up `stop`. */
  async function finishPendingWork() {
    const deadline = Date.now() + STOP_LIMIT_MS;
    let lastSize = pendingWork.size;
    let lastProgressAt = Date.now();
    while (pendingWork.size && Date.now() < deadline && Date.now() - lastProgressAt < STALL_LIMIT_MS) {
      await delay(50);
      if (pendingWork.size !== lastSize) lastProgressAt = Date.now();
      lastSize = pendingWork.size;
    }
  }

  return {
    async attachTo(newClient) {
      client = newClient;
      sessions = new Map();
      client.setEventListener(onEvent);
      await client.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: TOP_LEVEL_TARGETS });
    },
    connectionLost,
    noteError,
    status: () => ({ tabs: tabs.summary(), ...counts, sizeBytes: files.sizeBytes(), errors: Object.fromEntries(errors) }),
    async stop() {
      if (client) {
        if (!isNetworkOnly) {
          const livePages = [...sessions.values()].filter((session) => session.isActive && session.isPage);
          for (const session of livePages) {
            snapshots.cancel(session);
            track(snapshots.take(session, "stop"));
          }
          await finishPendingWork();
        }
        client.setEventListener(() => {});
        track(network.finishUnread());
        await finishPendingWork();
      }
      network.closeUnfinished();
      // Closing answers every command still waiting, so the last work ends here, before the log closes.
      client?.close();
      while (pendingWork.size) await Promise.allSettled([...pendingWork]);
    },
  };
}

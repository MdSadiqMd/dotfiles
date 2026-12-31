import { createTabFilter, isUrlInScope } from "./tab-filter.mjs";

/**
 * The browser tabs seen so far, numbered in the order they were first recorded. A popup shares its
 * opener's number, so a login that hops through a popup stays in one place. Tabs are remembered by
 * target ID, so they keep their number if the connection to T3 drops and returns.
 */
export function createTabs({ siteHosts }) {
  const tabsByTarget = new Map();
  const recordedTabs = [];

  function forTarget({ targetId: id, type, url, openerId }) {
    // Browsers stop and restart workers under new target IDs; their script identifies them.
    const targetId = type.endsWith("_worker") ? `${type}:${url}` : id;
    const known = tabsByTarget.get(targetId);
    if (known) {
      known.isOpen = true;
      return { tab: known, isPopup: known.targetId !== targetId };
    }
    const openerTab = tabsByTarget.get(openerId);
    if (openerTab?.filter.isFollowed()) {
      tabsByTarget.set(targetId, openerTab);
      return { tab: openerTab, isPopup: true };
    }
    // A new tab is still blank. Record it from its very first request unless specific sites were asked for.
    const isRecording = isUrlInScope(url, siteHosts) || (type === "webview" && siteHosts.length === 0);
    const tab = { targetId, kind: type, number: null, url, title: "", requests: 0, isOpen: true,
      filter: createTabFilter({ siteHosts, isRecording }) };
    tabsByTarget.set(targetId, tab);
    return { tab, isPopup: false };
  }

  return {
    forTarget,
    addChild: (targetId, tab) => tabsByTarget.set(targetId, tab),
    numberOf(tab) {
      if (tab.number === null) tab.number = recordedTabs.push(tab);
      return tab.number;
    },
    summary: () => recordedTabs.map(({ number, kind, url, title, requests, isOpen }) => ({ tab: number, kind, url, title, requests, isOpen })),
  };
}

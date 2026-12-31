const HELD_EVENT_LIMIT = 500;

/** Turns `shop.test`, `*.shop.test` or a full address into a host name. Refuses what could never match, which would record nothing. */
export function parseSiteHost(site) {
  const address = site.trim();
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`;
  const { protocol, hostname } = URL.canParse(url) ? new URL(url) : {};
  const host = hostname?.replace(/^\*?\./, ""); // Subdomains are always included.
  const isHost = /^([a-z0-9_-]+(\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/.test(host);
  if (!isHost || !/^https?:$/.test(protocol)) throw new Error(`Not a site: ${site}`);
  return host;
}

/** With no sites chosen, every web page is in scope; T3's own windows (t3code://) never are. */
export function isUrlInScope(url, siteHosts) {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") return false;
  return siteHosts.length === 0 || siteHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

/**
 * Decides which of a tab's events are written.
 *   unrelated: the tab has not visited a page in scope. Events are held briefly in memory, never written.
 *   arriving:  a navigation to a page in scope is in flight. Only it is written, because the previous
 *              page is still alive and can still send requests.
 *   recording: everything is written, on any host, until the tab closes.
 */
export function createTabFilter({ siteHosts, isRecording }) {
  let phase = isRecording ? "recording" : "unrelated";
  let arrival = null;
  let heldEvents = [];
  const unrelatedRequestIds = new Set();

  function hold(event) {
    heldEvents.push(event);
    if (heldEvents.length > HELD_EVENT_LIMIT) heldEvents.shift();
    return [];
  }

  /** Raw headers and earlier redirects can arrive before we know a request is in scope. */
  function releaseHeld(requestId) {
    const released = heldEvents.filter(({ params }) => params.requestId === requestId);
    heldEvents = heldEvents.filter(({ params }) => params.requestId !== requestId);
    return released;
  }

  function accept(event, isTabNavigation) {
    const { method, params } = event;
    const { requestId } = params;
    if (phase === "recording") return unrelatedRequestIds.has(requestId) ? [] : [event];

    const isRequest = method === "Network.requestWillBeSent";
    if (isRequest && isTabNavigation && isUrlInScope(params.request.url, siteHosts)) {
      phase = "arriving";
      arrival = { navigationId: requestId, loaderId: params.loaderId, requestIds: new Set([requestId]) };
      unrelatedRequestIds.delete(requestId);
      return [...releaseHeld(requestId), event];
    }
    if (arrival && isRequest && params.loaderId === arrival.loaderId) arrival.requestIds.add(requestId);
    if (arrival?.requestIds.has(requestId)) {
      const released = [...releaseHeld(requestId), event];
      if (requestId === arrival.navigationId) finishArrival(method);
      return released;
    }
    if (isRequest) unrelatedRequestIds.add(requestId);
    else if (phase === "unrelated" && /loadingFinished|loadingFailed/.test(method)) unrelatedRequestIds.delete(requestId);
    return hold(event);
  }

  function finishArrival(method) {
    if (method === "Network.responseReceived") phase = "recording";
    else if (method === "Network.loadingFailed") phase = "unrelated"; // The previous page stays open.
    else return;
    arrival = null;
    heldEvents = [];
  }

  return { accept, isRecording: () => phase === "recording", isFollowed: () => phase !== "unrelated" };
}

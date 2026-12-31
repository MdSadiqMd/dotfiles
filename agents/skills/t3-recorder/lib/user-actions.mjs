/** Runs in an isolated world: the page can neither see it nor be changed by it. */
export const ISOLATED_WORLD = "T3 Recorder";
export const ACTION_BINDING = "recordUserAction";

function watchUserActions(binding) {
  if (globalThis.isRecorderWatching) return;
  globalThis.isRecorderWatching = true;
  const INPUT_PAUSE_MS = 400;
  const send = globalThis[binding];
  const report = (type, details) => send(JSON.stringify({ type, url: location.href, atMs: Date.now(), ...details }));

  const selectorOf = (element) => {
    const steps = [];
    for (let node = element; node?.nodeType === Node.ELEMENT_NODE && steps.length < 6; node = node.parentElement) {
      if (node.id) { steps.unshift(`#${CSS.escape(node.id)}`); break; }
      const twins = [...(node.parentElement?.children ?? [])].filter(({ tagName }) => tagName === node.tagName);
      steps.unshift(node.localName + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ""));
    }
    return steps.join(" > ");
  };
  const describe = (element) => element?.nodeType === Node.ELEMENT_NODE ? {
    selector: selectorOf(element), tag: element.localName, text: (element.innerText ?? "").trim().slice(0, 200),
    name: element.getAttribute("name") ?? undefined, type: element.getAttribute("type") ?? undefined,
    label: element.getAttribute("aria-label") ?? undefined, href: element.closest("a")?.href,
  } : { tag: element?.nodeName ?? "window" };
  const watch = (type, listener) => addEventListener(type, (event) => {
    try { listener(event, event.composedPath()[0]); } catch { /* Never disturb the page. */ }
  }, { capture: true, passive: true });

  const lastValues = new WeakMap();
  const inputTimers = new Map();
  const valueOf = (element) => {
    if (element.type === "file") return [...element.files].map(({ name, size, type }) => ({ name, sizeBytes: size, type }));
    if (element.type === "checkbox" || element.type === "radio") return element.checked;
    return element.value ?? element.innerText;
  };
  const reportValue = (element) => {
    clearTimeout(inputTimers.get(element));
    inputTimers.delete(element);
    const value = valueOf(element);
    if (JSON.stringify(value) === lastValues.get(element)) return;
    lastValues.set(element, JSON.stringify(value));
    report("input", { value, element: { ...describe(element), text: undefined } });
  };
  // A submit or navigation can come before the typing pause ends, and would take the typed text with it.
  const reportWaitingValues = () => { for (const element of [...inputTimers.keys()]) reportValue(element); };

  for (const type of ["click", "auxclick", "dblclick"]) {
    watch(type, (event, element) => { reportWaitingValues(); report(type, { x: event.clientX, y: event.clientY, isTrusted: event.isTrusted, element: describe(element) }); });
  }
  watch("submit", (event, form) => { reportWaitingValues(); report("submit", { action: form.action, method: form.method, element: describe(form) }); });
  watch("keydown", (event, element) => {
    const isShortcut = event.metaKey || event.ctrlKey || event.altKey;
    // Typed text is reported once per field by the input listener below.
    if (event.key.length === 1 && !isShortcut) return;
    if (event.key === "Enter") reportWaitingValues();
    report("key", { key: event.key, code: event.code, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, element: describe(element) });
  });

  watch("input", (event, element) => {
    clearTimeout(inputTimers.get(element));
    inputTimers.set(element, setTimeout(() => reportValue(element), INPUT_PAUSE_MS));
  });
  watch("beforeunload", reportWaitingValues); // By "pagehide", messages no longer leave the page.
  watch("change", (event, element) => reportValue(element));
  globalThis.cookieStore?.addEventListener("change", ({ changed, deleted }) => {
    for (const { name, value } of changed) report("cookie-set", { name, value });
    for (const { name } of deleted) report("cookie-deleted", { name });
  });
}

export const WATCH_ACTIONS_SOURCE = `(${watchUserActions})(${JSON.stringify(ACTION_BINDING)})`;

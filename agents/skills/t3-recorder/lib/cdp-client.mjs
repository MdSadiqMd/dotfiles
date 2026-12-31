/** Minimal Chrome DevTools Protocol client over one browser-level WebSocket. */
import { openWebSocket } from "./web-socket.mjs";

const COMMAND_TIMEOUT_MS = 30_000;

export async function findBrowserEndpoint(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
    return (await response.json()).webSocketDebuggerUrl ?? null;
  } catch {
    return null;
  }
}

export async function connect(endpoint) {
  const pendingCommands = new Map();
  const closed = Promise.withResolvers();
  let nextCommandId = 0;
  let onEvent = () => {};

  function settle(id, error, result) {
    const command = pendingCommands.get(id);
    if (!command) return;
    pendingCommands.delete(id);
    clearTimeout(command.timeout);
    if (error) command.reject(new Error(`${command.method}: ${error}`));
    else command.resolve(result);
  }

  const socket = await openWebSocket(endpoint, {
    onMessage(bytes) {
      const message = JSON.parse(bytes.toString("utf8"));
      if (message.id === undefined) onEvent(message);
      else settle(message.id, message.error?.message, message.result);
    },
    onClose() {
      for (const id of [...pendingCommands.keys()]) settle(id, "browser connection closed");
      closed.resolve();
    },
  });

  return {
    closed: closed.promise,
    close: socket.close,
    setEventListener: (listener) => { onEvent = listener; },
    send(method, params = {}, sessionId, timeoutMs = COMMAND_TIMEOUT_MS) {
      return new Promise((resolve, reject) => {
        if (!socket.isOpen()) return reject(new Error(`${method}: browser connection closed`));
        const id = ++nextCommandId;
        const timeout = setTimeout(() => settle(id, "timed out"), timeoutMs);
        pendingCommands.set(id, { method, resolve, reject, timeout });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
  };
}

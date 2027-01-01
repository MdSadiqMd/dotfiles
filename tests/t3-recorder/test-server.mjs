import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { sha256 } from "./harness.mjs";

export const page = (script) => `<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><body><script type=module>${script}</script>`;

/**
 * A server that keeps its own record of all traffic (`served`), used as the ground truth.
 * Hosts end in .localhost, which browsers resolve themselves and treat as secure.
 * `routes` maps a path to a function returning { status, headers, body }, or null to leave the response open.
 */
export async function startServer(routes) {
  const served = [];
  const socketMessages = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const requestBody = Buffer.concat(chunks);
    const { pathname, searchParams } = new URL(request.url, "http://x");
    const exchange = { host: request.headers.host.split(":")[0], method: request.method, path: pathname, url: `http://${request.headers.host}${request.url}`,
      cookie: request.headers.cookie, requestSha: sha256(requestBody), requestBytes: requestBody.length, receivedAt: Date.now() };
    served.push(exchange);
    const route = routes[pathname] ?? (() => ({ body: `body of ${request.url}` }));
    const reply = route({ port: server.address().port, method: request.method, host: exchange.host, searchParams, response, requestBody });
    if (reply === null) return Object.assign(exchange, { status: 200, isStream: true });
    const { status = 200, headers = {}, body = "" } = reply;
    Object.assign(exchange, { status, responseSha: sha256(body) });
    const type = String(body).startsWith("<!doctype") ? "text/html" : "text/plain";
    response.writeHead(status, { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "Content-Type": type, ...headers });
    response.end(headers["Content-Encoding"] === "gzip" ? gzipSync(body) : body);
  });
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.once("data", (frame) => {
      const length = frame[1] & 0x7f;
      socketMessages.push(Buffer.from(frame.subarray(6, 6 + length)).map((byte, index) => byte ^ frame[2 + (index % 4)]).toString());
      socket.write(Buffer.concat([Buffer.from([0x81, 11]), Buffer.from("from-server")]));
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { served, socketMessages, port, urlOf: (host, pathname = "/") => `http://${host}.localhost:${port}${pathname}`,
    hasServed: (pathname) => served.some(({ path }) => path === pathname),
    close: () => { server.closeAllConnections(); server.close(); } };
}

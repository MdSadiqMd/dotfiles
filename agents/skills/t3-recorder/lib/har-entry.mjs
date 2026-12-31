import fs from "node:fs";
import path from "node:path";

// Larger bodies stay in their own file: DevTools cannot open a HAR of several hundred megabytes.
const EMBEDDED_BODY_BYTES = 10 * 1024 * 1024;

/** Turns one recorded exchange into a HAR 1.2 entry, with bodies read back from the capture directory. */
export function toHarEntry(exchange, directory) {
  const { request, response, startedAt, endedAt, messages } = exchange;
  const durationMs = startedAt && endedAt ? Math.max(0, (endedAt - startedAt) * 1000) : 0;
  const requestHeaders = toHeaderList(exchange.rawRequestHeaders ?? request.headers);
  const responseHeaders = toHeaderList(exchange.rawResponseHeaders ?? response?.headers);
  // Some responses, and sockets that never connected, carry no time of their own.
  const startedAtMs = Number.isFinite(exchange.wallTime) ? exchange.wallTime * 1000 : Date.parse(exchange.recordedAt);
  const isBodyLost = exchange.bodyFile && !fs.existsSync(path.join(directory, exchange.bodyFile));
  const bodyProblem = isBodyLost ? `${exchange.bodyFile} is missing` : exchange.bodyProblem;
  const url = URL.canParse(request.url) ? new URL(request.url) : null;
  return {
    startedDateTime: new Date(startedAtMs).toISOString(),
    time: durationMs,
    request: {
      method: request.method, url: request.url, httpVersion: response?.protocol ?? "", headers: requestHeaders, cookies: [],
      queryString: [...(url?.searchParams ?? [])].map(([name, value]) => ({ name, value })), headersSize: -1,
      ...toRequestBody(exchange, requestHeaders, directory),
    },
    response: {
      status: exchange.rawStatusCode ?? response?.status ?? 0, statusText: response?.statusText ?? "",
      httpVersion: response?.protocol ?? "", headers: responseHeaders, cookies: [], content: toContent(exchange, directory),
      redirectURL: headerValue(responseHeaders, "location"), headersSize: -1, bodySize: response?.encodedDataLength ?? -1,
    },
    cache: {},
    timings: { send: 0, wait: durationMs, receive: 0 },
    serverIPAddress: response?.remoteIPAddress ?? "",
    _resourceType: exchange.resourceType?.toLowerCase(),
    _requestId: exchange.requestId,
    ...(exchange.bodyFile ? { _bodyFile: exchange.bodyFile } : {}),
    ...(bodyProblem ? { _bodyIncomplete: bodyProblem } : {}),
    ...(exchange.requestBodyFile ? { _requestBodyFile: exchange.requestBodyFile } : {}),
    ...(exchange.isRequestMissing ? { _isRequestMissing: true } : {}),
    ...(exchange.failure ? { _error: exchange.failure } : {}),
    ...(messages ? { _webSocketMessages: messages } : {}),
  };
}

function toHeaderList(headers = {}) {
  // DevTools joins repeated headers such as Set-Cookie with a newline.
  return Object.entries(headers).flatMap(([name, joined]) => String(joined).split("\n").map((value) => ({ name, value })));
}

const headerValue = (headers, name) => headers.find((header) => header.name.toLowerCase() === name)?.value ?? "";

function toRequestBody({ requestBodyFile }, headers, directory) {
  if (!requestBodyFile) return { bodySize: 0 };
  const { sizeBytes, ...body } = readBody(requestBodyFile, directory);
  return { bodySize: sizeBytes, postData: { mimeType: headerValue(headers, "content-type"), ...body } };
}

function toContent({ response, bodyFile }, directory) {
  const mimeType = response?.mimeType ?? "";
  if (!bodyFile) return { size: 0, mimeType };
  const { sizeBytes, ...body } = readBody(bodyFile, directory);
  return { size: sizeBytes, mimeType, ...body };
}

/** Binary bodies are base64, marked as such, because JSON text would corrupt them. */
function readBody(file, directory) {
  const bodyPath = path.join(directory, file);
  if (!fs.existsSync(bodyPath)) return { sizeBytes: 0, comment: `${file} is missing` };
  const sizeBytes = fs.statSync(bodyPath).size;
  if (sizeBytes > EMBEDDED_BODY_BYTES) return { sizeBytes, comment: `Too large to embed; see ${file}` };
  const bytes = fs.readFileSync(bodyPath);
  const text = bytes.toString("utf8");
  const isText = Buffer.from(text, "utf8").equals(bytes);
  return { sizeBytes, ...(isText ? { text } : { text: bytes.toString("base64"), encoding: "base64" }) };
}

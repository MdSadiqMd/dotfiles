/**
 * A WebSocket client for the local debugger. Node's own client drops the connection on any
 * message over 128 MB, which a few large downloads reach, and offers no way to raise that.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";

const OPCODE = { continuation: 0x0, text: 0x1, close: 0x8, ping: 0x9, pong: 0xa };
const CONNECT_TIMEOUT_MS = 5_000;

export function openWebSocket(endpoint, { onMessage, onClose }) {
  const { hostname, port, pathname } = new URL(endpoint);
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname, port, path: pathname, timeout: CONNECT_TIMEOUT_MS, headers: { Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64") } });
    request.on("timeout", () => request.destroy(new Error("The T3 browser did not answer.")));
    request.on("error", reject);
    request.on("response", (response) => { response.resume(); reject(new Error(`The T3 browser refused the connection (HTTP ${response.statusCode}).`)); });
    request.on("upgrade", (_response, socket, firstBytes) => {
      socket.setTimeout(0);
      socket.setNoDelay(true);
      const send = (opcode, payload) => { if (socket.writable) socket.write(encodeFrame(opcode, payload)); };
      const readFrames = createFrameReader({ onMessage, onPing: (payload) => send(OPCODE.pong, payload), onCloseFrame: () => socket.end() });
      socket.on("data", readFrames);
      socket.on("error", () => {}); // Always followed by "close".
      socket.on("close", onClose);
      resolve({ isOpen: () => socket.writable, send: (text) => send(OPCODE.text, Buffer.from(text, "utf8")),
        close: () => { send(OPCODE.close, Buffer.alloc(0)); socket.end(); socket.destroySoon(); } });
      if (firstBytes.length) readFrames(firstBytes);
    });
  });
}

function createFrameReader({ onMessage, onPing, onCloseFrame }) {
  const received = createByteQueue();
  let messageParts = [];
  let frame = null;
  return (chunk) => {
    received.push(chunk);
    while (true) {
      frame ??= readHeader(received);
      if (!frame || received.length() < frame.payloadBytes) return;
      const payload = received.take(frame.payloadBytes);
      const { opcode, isFinal } = frame;
      frame = null;
      if (opcode === OPCODE.ping) onPing(payload);
      else if (opcode === OPCODE.close) onCloseFrame();
      else if (opcode !== OPCODE.pong) {
        messageParts.push(payload);
        if (!isFinal) continue;
        const message = messageParts.length === 1 ? messageParts[0] : Buffer.concat(messageParts);
        messageParts = [];
        onMessage(message);
      }
    }
  };
}

function readHeader(received) {
  const start = received.peek(2);
  if (!start) return null;
  const shortLength = start[1] & 0x7f;
  const headerBytes = shortLength === 127 ? 10 : shortLength === 126 ? 4 : 2;
  const header = received.peek(headerBytes);
  if (!header) return null;
  received.take(headerBytes);
  const payloadBytes = shortLength === 127 ? Number(header.readBigUInt64BE(2)) : shortLength === 126 ? header.readUInt16BE(2) : shortLength;
  return { isFinal: (header[0] & 0x80) !== 0, opcode: header[0] & 0x0f, payloadBytes };
}

/** Client frames must be masked, as the WebSocket standard requires. */
function encodeFrame(opcode, payload) {
  const lengthBytes = payload.length < 126 ? 0 : payload.length < 65_536 ? 2 : 8;
  const frame = Buffer.alloc(2 + lengthBytes + 4 + payload.length);
  frame[0] = 0x80 | opcode;
  frame[1] = 0x80 | (lengthBytes === 0 ? payload.length : lengthBytes === 2 ? 126 : 127);
  if (lengthBytes === 2) frame.writeUInt16BE(payload.length, 2);
  if (lengthBytes === 8) frame.writeBigUInt64BE(BigInt(payload.length), 2);
  const mask = randomBytes(4);
  mask.copy(frame, 2 + lengthBytes);
  const bodyStart = 2 + lengthBytes + 4;
  for (let index = 0; index < payload.length; index++) frame[bodyStart + index] = payload[index] ^ mask[index & 3];
  return frame;
}

/** Joins chunks only when a whole piece is taken, so a large message is copied once. */
function createByteQueue() {
  let chunks = [];
  let byteCount = 0;
  function peek(count) {
    if (byteCount < count) return null;
    if (chunks[0].length < count) chunks = [Buffer.concat(chunks)];
    return chunks[0].subarray(0, count);
  }
  function take(count) {
    if (count === 0) return Buffer.alloc(0);
    const parts = [];
    let needed = count;
    while (needed > 0) {
      const chunk = chunks[0];
      if (chunk.length <= needed) { parts.push(chunks.shift()); needed -= chunk.length; }
      else { parts.push(chunk.subarray(0, needed)); chunks[0] = chunk.subarray(needed); needed = 0; }
    }
    byteCount -= count;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, count);
  }
  return { peek, take, length: () => byteCount, push: (chunk) => { chunks.push(chunk); byteCount += chunk.length; } };
}

// The recorder's own WebSocket client, against raw frames written by hand from the standard (RFC 6455).
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { waitUntil } from "./harness.mjs";
import { openWebSocket } from "../../agents/skills/t3-recorder/lib/web-socket.mjs";

const LARGE_BYTES = 200 * 1024 * 1024; // Node's own client gives up at 128 MB.
let server, socket, connection, onClosed;
const messages = [];
const received = [];

const nextOf = async (queue) => { await waitUntil(() => queue.length > 0, "something arrives", 10_000); return queue.shift(); };
const nextMessage = () => nextOf(messages);
const nextFrame = () => nextOf(received);

before(async () => {
  server = http.createServer();
  server.on("upgrade", (_request, upgraded) => {
    socket = upgraded;
    socket.on("data", (bytes) => received.push(bytes));
    // The first message shares a packet with the handshake.
    socket.write(Buffer.concat([Buffer.from("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"), Buffer.from([0x81, 2]), Buffer.from("hi")]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const closed = new Promise((resolve) => { onClosed = resolve; });
  connection = await openWebSocket(`ws://127.0.0.1:${server.address().port}/`, { onMessage: (message) => messages.push(String(message)), onClose: onClosed });
  connection.closed = closed;
});

after(() => { socket?.destroy(); server?.close(); });

test("reads a message that arrives together with the handshake", async () => {
  assert.equal(await nextMessage(), "hi");
});

test("joins a message split into fragments, answering a ping in the middle", async () => {
  socket.write(Buffer.concat([Buffer.from([0x01, 3]), Buffer.from("one"), Buffer.from([0x89, 1, 0x41]), Buffer.from([0x80, 3]), Buffer.from("two")]));
  assert.equal(await nextMessage(), "onetwo");
  const pong = await nextFrame();
  assert.deepEqual([pong[0], pong[1], pong[6] ^ pong[2]], [0x8a, 0x81, 0x41]);
});

test("reads a character cut in half between two packets", async () => {
  const text = Buffer.from("é");
  socket.write(Buffer.concat([Buffer.from([0x81, 2]), text.subarray(0, 1)]));
  await new Promise((resolve) => setTimeout(resolve, 20));
  socket.write(text.subarray(1));
  assert.equal(await nextMessage(), "é");
});

test("reads one message of 200 MB", async () => {
  const header = Buffer.alloc(10);
  header.set([0x81, 127]);
  header.writeBigUInt64BE(BigInt(LARGE_BYTES), 2);
  socket.write(header);
  socket.write(Buffer.alloc(LARGE_BYTES, "x"));
  const message = await nextMessage();
  assert.equal(message.length, LARGE_BYTES);
  assert.equal(message.at(-1), "x");
});

test("reports when the other side goes away", async () => {
  socket.destroy();
  await connection.closed;
  assert.equal(connection.isOpen(), false);
});

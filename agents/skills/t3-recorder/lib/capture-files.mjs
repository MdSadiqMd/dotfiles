import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const EVENTS_FILE = "events.jsonl";
const BODY_EXTENSIONS = [
  [/json/, "json"], [/html/, "html"], [/javascript|ecmascript/, "js"], [/css/, "css"], [/svg/, "svg"], [/xml/, "xml"],
  [/^text\//, "txt"], [/png/, "png"], [/jpe?g/, "jpg"], [/webp/, "webp"], [/gif/, "gif"], [/woff2/, "woff2"], [/pdf/, "pdf"],
];

/** One capture directory. Everything is owner-only because it holds live sessions. */
export function createCaptureFiles(directory) {
  for (const folder of ["bodies", "snapshots"]) fs.mkdirSync(path.join(directory, folder), { recursive: true, mode: 0o700 });
  const eventLog = fs.openSync(path.join(directory, EVENTS_FILE), "a", 0o600);
  const savedSnapshots = new Map();
  let bodyCount = 0;
  let sizeBytes = 0;
  let writeFailure = null;

  function write(action, byteCount) {
    try {
      action();
      sizeBytes += byteCount;
    } catch (error) {
      writeFailure ??= error.message;
      throw error;
    }
  }

  return {
    directory,
    sizeBytes: () => sizeBytes,
    /** Set once the disk refuses a write; the recording must stop rather than continue with holes. */
    writeFailure: () => writeFailure,
    appendEvent(event) {
      const line = JSON.stringify({ recordedAt: new Date().toISOString(), ...event }) + "\n";
      write(() => fs.writeSync(eventLog, line), Buffer.byteLength(line));
    },
    createBody(mimeType = "", label = "") {
      const extension = BODY_EXTENSIONS.find(([pattern]) => pattern.test(mimeType))?.[1] ?? "bin";
      const file = `bodies/${String(++bodyCount).padStart(6, "0")}${label}.${extension}`;
      write(() => fs.writeFileSync(path.join(directory, file), "", { mode: 0o600 }), 0);
      return file;
    },
    appendBody(file, bytes) {
      write(() => fs.appendFileSync(path.join(directory, file), bytes), bytes.length);
    },
    replaceBody(file, bytes) {
      write(() => fs.writeFileSync(path.join(directory, file), bytes, { mode: 0o600 }), bytes.length);
    },
    bodySizeBytes: (file) => fs.statSync(path.join(directory, file)).size,
    /** Saves content once: a page that did not change points at the file already written. */
    saveSnapshot(extension, content) {
      const hash = createHash("sha256").update(content).digest("hex");
      if (!savedSnapshots.has(hash)) {
        const file = `snapshots/${String(savedSnapshots.size + 1).padStart(6, "0")}.${extension}`;
        write(() => fs.writeFileSync(path.join(directory, file), content, { mode: 0o600 }), Buffer.byteLength(content));
        savedSnapshots.set(hash, file);
      }
      return savedSnapshots.get(hash);
    },
    close: () => fs.closeSync(eventLog),
  };
}

export function writeStatus(directory, status) {
  const file = path.join(directory, "status.json");
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(status, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

export function readStatus(directory) {
  try {
    return JSON.parse(fs.readFileSync(path.join(directory, "status.json"), "utf8"));
  } catch {
    return null;
  }
}

import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createRecorder } from "./capture.mjs";
import { createCaptureFiles, writeStatus } from "./capture-files.mjs";
import { connect, findBrowserEndpoint } from "./cdp-client.mjs";
import { exportHars } from "./har.mjs";
import { ensureT3HasDevToolsPort } from "./t3-app.mjs";

const HEARTBEAT_MS = 1_000;
const RESTART_NOTICE_MS = 5_000;
const RECONNECT_LIMIT_MS = Number(process.env.T3_RECORDER_RECONNECT_MS ?? 30_000);
const MINIMUM_FREE_BYTES = 1024 ** 3;

/** The background process behind `start`. It records until it is stopped, T3 closes, or the disk is nearly full. */
export async function runWorker({ directory, port, siteHosts, isNetworkOnly, shouldRestartT3 }) {
  let phase = shouldRestartT3 ? "restarting-t3" : "starting";
  let recorder;
  const publish = (extra = {}) => writeStatus(directory, { phase, pid: process.pid, port, siteHosts, isNetworkOnly, ...recorder?.status(), ...extra });
  const stopRequest = Promise.withResolvers();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stopRequest.resolve("stopped by user"));
  process.on("SIGHUP", () => {}); // The terminal that started it may close.
  // A surprise in one tab must not end the recording of the others; it is reported in the status.
  for (const surprise of ["uncaughtException", "unhandledRejection"]) process.on(surprise, (error) => { console.error(error); recorder?.noteError(error); });

  try {
    publish();
    if (shouldRestartT3) {
      await delay(RESTART_NOTICE_MS); // Lets the reply that launched this reach the screen first.
      await ensureT3HasDevToolsPort(port);
    }
    const files = createCaptureFiles(directory);
    recorder = createRecorder({ files, siteHosts, isNetworkOnly });
    const heartbeat = setInterval(() => {
      const problem = findDiskProblem(files);
      if (problem) stopRequest.resolve(problem);
      publish();
    }, HEARTBEAT_MS);

    const stopReason = await recordUntilStopped({ port, recorder, stopRequested: stopRequest.promise, setPhase: (next) => { phase = next; publish(); } });
    clearInterval(heartbeat);
    phase = "saving";
    publish();
    await recorder.stop();
    files.close();
    const hars = await exportHars(directory);
    phase = "stopped";
    publish({ stopReason, hars });
  } catch (error) {
    console.error(error);
    phase = "failed";
    publish({ failure: error.message });
    process.exitCode = 1;
  }
  process.exit();
}

async function recordUntilStopped({ port, recorder, stopRequested, setPhase }) {
  let hasConnected = false;
  while (true) {
    const client = await Promise.race([connectWithRetries(port), stopRequested]);
    if (typeof client === "string") return client;
    if (!client) {
      if (hasConnected) return "T3 closed";
      throw new Error("Could not connect to T3's DevTools port.");
    }
    try {
      await recorder.attachTo(client);
      hasConnected = true;
      setPhase("recording");
      const outcome = await Promise.race([client.closed, stopRequested]);
      if (outcome) return outcome;
    } catch (error) {
      recorder.noteError(error);
      client.close();
      await delay(500);
    }
    recorder.connectionLost();
    setPhase("reconnecting");
  }
}

async function connectWithRetries(port) {
  const deadline = Date.now() + RECONNECT_LIMIT_MS;
  do {
    try {
      const endpoint = await findBrowserEndpoint(port);
      if (endpoint) return await connect(endpoint);
    } catch { /* T3 may be halfway through closing or opening. */ }
    await delay(250);
  } while (Date.now() < deadline);
  return null;
}

function findDiskProblem(files) {
  if (files.writeFailure()) return `could not write to disk: ${files.writeFailure()}`;
  const { bavail, bsize } = fs.statfsSync(files.directory);
  return bavail * bsize < MINIMUM_FREE_BYTES ? "less than 1 GB of disk space left" : null;
}

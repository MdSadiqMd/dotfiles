#!/usr/bin/env node
// Screenshots many pages at once, each as soon as it is ready instead of after a fixed sleep.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const USAGE = `usage: sweep.mjs --out DIR [--widths 1440,390] [--tabs 8] [--dark] [--eval JS] URL...
  --eval JS   expression run in each page once it is ready; its value is printed`;
const QUIET_MS = 500;
const READY_CAP_MS = 5000;
const POLL_MS = 50;
// These stay open for as long as the page does.
const ENDLESS_REQUESTS = new Set(["eventsource", "websocket", "media"]);

function fail(message) {
  console.error(message);
  process.exit(2);
}

function loadPlaywright() {
  const cacheDir = join(homedir(), ".cache/web-sweep");
  for (const folder of [process.cwd(), cacheDir]) {
    const require = createRequire(join(folder, "index.js"));
    for (const name of ["playwright-core", "playwright"]) {
      try {
        return require(name);
      } catch (error) {
        if (error.code !== "MODULE_NOT_FOUND") throw error;
      }
    }
  }
  return fail(`Playwright not found. Run once: npm install --prefix ${cacheDir} playwright-core`);
}

const watchDom = () => {
  window.__lastDomChangeAt = performance.now();
  new MutationObserver(() => {
    window.__lastDomChangeAt = performance.now();
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
};

const isPageStill = (quietMs) => {
  // A full-page shot shows images that never scrolled into view.
  for (const image of document.querySelectorAll('img[loading="lazy"]')) image.loading = "eager";
  const isAnimating = document
    .getAnimations()
    .some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
  return (
    document.readyState === "complete" &&
    document.fonts.status === "loaded" &&
    [...document.images].every((image) => image.complete) &&
    !isAnimating &&
    performance.now() - window.__lastDomChangeAt >= quietMs
  );
};

function trackRequests(page) {
  const open = new Set();
  // A page renders a response after it arrives, so the quiet time also counts from here.
  let lastEndedAt = Date.now();
  const end = (request) => {
    if (open.delete(request)) lastEndedAt = Date.now();
  };
  page.on("request", (request) => ENDLESS_REQUESTS.has(request.resourceType()) || open.add(request));
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  return { areQuiet: () => open.size === 0 && Date.now() - lastEndedAt >= QUIET_MS };
}

async function waitUntilReady(page, requests) {
  const deadline = Date.now() + READY_CAP_MS;
  while (Date.now() < deadline) {
    if (requests.areQuiet() && (await page.evaluate(isPageStill, QUIET_MS))) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

async function capture(browser, shot, options) {
  const context = await browser.newContext({
    viewport: { width: shot.width, height: 900 },
    colorScheme: options.dark ? "dark" : "light",
  });
  context.setDefaultTimeout(READY_CAP_MS);
  const problems = [];
  try {
    await context.addInitScript(watchDom);
    const page = await context.newPage();
    const requests = trackRequests(page);
    page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
    page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));

    const response = await page.goto(shot.url, { waitUntil: "domcontentloaded", timeout: 15000 });
    if (response && !response.ok()) problems.push(`HTTP ${response.status()}`);
    if (!(await waitUntilReady(page, requests))) {
      problems.push(`still changing after ${READY_CAP_MS / 1000} s, captured anyway`);
    }
    const value = options.eval ? await page.evaluate(options.eval) : undefined;
    await page.screenshot({ path: shot.path, fullPage: true, animations: "disabled" });
    return { ...shot, isCaptured: true, value, problems };
  } catch (error) {
    problems.push(error.message.split("\n")[0]);
    return { ...shot, isCaptured: false, problems };
  } finally {
    await context.close();
  }
}

function planShots(urls, widths, outDir) {
  return urls.flatMap((url, index) =>
    widths.map((width) => {
      const slug = url.replace(/^\w+:\/+/, "").replace(/[^\w.-]+/g, "_").slice(0, 80);
      const number = String(index + 1).padStart(2, "0");
      return { url, width, path: join(outDir, `${number}-${slug}-${width}.png`) };
    }),
  );
}

const { values, positionals: urls } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    widths: { type: "string", default: "1440" },
    tabs: { type: "string", default: "8" },
    dark: { type: "boolean", default: false },
    eval: { type: "string" },
  },
});
const widths = values.widths.split(",").map(Number);
const tabCount = Number(values.tabs);
const isPositive = (n) => Number.isInteger(n) && n > 0;
if (!values.out || urls.length === 0 || !widths.every(isPositive) || !isPositive(tabCount)) fail(USAGE);

mkdirSync(values.out, { recursive: true });
const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: "chrome" });
const queue = planShots(urls, widths, values.out);
const total = queue.length;
const startedAt = Date.now();
let failedCount = 0;
async function runTab() {
  for (let shot = queue.shift(); shot; shot = queue.shift()) {
    const result = await capture(browser, shot, values);
    if (!result.isCaptured) failedCount++;
    console.log(`${result.isCaptured ? result.path : "FAILED"}  ${shot.url} @${shot.width}`);
    if (result.value !== undefined) console.log(`  = ${JSON.stringify(result.value)}`);
    for (const problem of result.problems) console.log(`  ! ${problem}`);
  }
}
await Promise.all(Array.from({ length: Math.min(tabCount, total) }, runTab));
await browser.close();
console.log(`${total - failedCount}/${total} captured in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
process.exit(failedCount ? 1 : 0);

#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { parseShotList, ShotListError } from "./shot_list.mjs";
import { installAnnotations } from "./annotations.mjs";

// Turbo restores the scroll position just after load, which undoes an
// earlier scrollIntoView.
const SETTLE_AFTER_LOAD_MS = 800;
const CLICK_GRACE_MS = 300;
const ELEMENT_TIMEOUT_MS = 10_000;
// A cold dev page loads a few hundred unbundled assets through Puma's few
// request slots, which can take well over 10 seconds.
const NAVIGATION_TIMEOUT_MS = 60_000;

const usage = "Usage: pr-media <shot-list.json>";
const validate = process.argv[2] === "--validate";
const listPath = process.argv[validate ? 3 : 2];
if (listPath === "--help" || listPath === "-h") {
  console.log(usage + "\n       pr-media --validate <shot-list.json>");
  process.exit(0);
}

if (!listPath) {
  console.error(usage);
  process.exit(1);
}

let list;
try {
  list = parseShotList(JSON.parse(await readFile(listPath, "utf8")));
} catch (error) {
  console.error(error instanceof ShotListError ? error.message : "Cannot read shot list. Check the file and JSON syntax.");
  process.exit(1);
}

if (validate) {
  console.log(`Valid shot list (${list.shots.length} shots, ${list.clips.length} clips).`);
  process.exit(0);
}

const { chromium } = await import("playwright");
const outDir = path.join("tmp", "pr_media", branchSlug());
await mkdir(outDir, { recursive: true });

class StepError extends Error {}
let navigationError;

let browser;
try {
  browser = await chromium.launch();
} catch (error) {
  if (/Executable doesn't exist|install/i.test(error.message)) {
    console.error(
      "Playwright has no Chromium yet. Run once:\n" +
        "  macOS:      npx playwright install chromium\n" +
        "  Linux:      npx playwright install --with-deps chromium",
    );
    process.exit(1);
  }
  throw error;
}

const files = [];
try {
  const context = await newContext(browser);
  await context.addCookies(
    list.cookies.map((cookie) => ({ ...cookie, url: list.baseUrl })),
  );
  const cookies = await signIn(context);

  for (const entry of [...list.shots, ...list.clips]) {
    const page = await openPage(context, cookies);
    await page.setViewportSize(entry.viewport);
    const video = entry.pauseMs !== undefined;
    const file = path.join(outDir, entry.name + (video ? ".webm" : ".png"));
    try {
      const legend = video ? await record(page, entry, file) : await photograph(page, entry, file);
      assertLocal();
      files.push({ ...entry, file, legend });
    } catch (error) {
      await rm(file, { force: true });
      if (error instanceof StepError) throw error;
      throw new StepError(`${entry.name}: capture failed. Check the crop, viewport and output directory.`);
    } finally {
      await page.close();
    }
  }
} catch (error) {
  if (!(error instanceof StepError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}

if (!process.exitCode) printMarkdown(files);

async function signIn(context) {
  if (list.signIn.length === 0) return context.cookies();

  const page = await context.newPage();
  await runSteps(page, list.signIn, 0, "signIn");
  await page.close();
  return context.cookies();
}

async function openPage(context, cookies) {
  await context.clearCookies();
  await context.addCookies(cookies);
  return context.newPage();
}

// Records any off-site main-frame navigation, including redirect targets, so
// runSteps fails the step before a file is written. Routing requests instead
// turns off the HTTP cache, which makes dev pages time out.
async function newContext(browser) {
  const context = await browser.newContext({ viewport: list.viewport });
  await context.addInitScript(installAnnotations);
  context.on("response", response => {
    if (response.status() < 400) return;
    const request = response.request();
    const html = response.headers()["content-type"]?.includes("text/html");
    if (!request.serviceWorker() && (request.isNavigationRequest() || (request.resourceType() === "fetch" && html)) &&
        !response.frame().parentFrame()) navigationError = `navigation returned HTTP ${response.status()}`;
  });
  context.setDefaultTimeout(ELEMENT_TIMEOUT_MS);
  context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
  context.on("page", (page) =>
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (url !== "about:blank" && new URL(url).origin !== list.baseUrl) {
        navigationError = "navigation left the selected local origin";
      }
    }),
  );
  return context;
}

async function photograph(page, shot, file) {
  await runSteps(page, shot.steps, 0, shot.name);
  const target = shot.element && page.locator(shot.element).first();
  if (target) await target.scrollIntoViewIfNeeded();
  await ready(page, shot.name, shot.fullPage || !!target);
  const { outside, legend, clip } = target
    ? await target.evaluate(el => window.__prMedia.finish(el, true))
    : await page.evaluate(full => window.__prMedia.finish(null, full), shot.fullPage);
  if (outside) throw new StepError(`${shot.name}: highlight outside the selected crop. Adjust element or highlight.`);
  await page.screenshot({
    path: file, clip, fullPage: !!target || shot.fullPage, animations: "disabled", caret: "hide",
  });
  return legend;
}

async function record(page, clip, file) {
  const { steps, name, pauseMs } = clip;
  const first = steps.findIndex(step => step.type !== "goto");
  const start = first === -1 ? steps.length - 1 : first;
  const highlights = steps.filter(step => step.type === "highlight");
  const legend = [];
  for (const step of highlights) {
    if (!step.label) continue;
    if (highlights.length > 1) step.number = legend.length + 1;
    legend.push(step.number ? `${step.number}. ${step.label}` : `Arrow: ${step.label}`);
  }
  await runSteps(page, steps.slice(0, start), 0, name);
  if (start) await ready(page, name);
  await page.screencast.start({ path: file, size: clip.viewport });
  try {
    await page.screencast.showActions({
      cursor: "pointer", duration: 600,
      style: {
        title: "display:none",
        point: "background:#d62029b0;width:20px;height:20px;border:2px solid white;border-radius:50%",
      },
    });
    await page.waitForTimeout(pauseMs);
    await runSteps(page, steps.slice(start), pauseMs, name, start, true);
    await ready(page, name);
    await page.waitForTimeout(Math.max(150, pauseMs));
  } finally {
    await page.screencast.stop();
  }
  return legend;
}

async function ready(page, name, entire = false) {
  try {
    await page.waitForFunction(full => {
      if (document.fonts.status !== "loaded") return false;
      return [...document.images].every(image => {
        if (!image.currentSrc && !image.src && !image.srcset) return true;
        const rect = image.getBoundingClientRect();
        if (!image.checkVisibility() || !image.getClientRects().length) return true;
        if (!full && (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth)) return true;
        if (image.loading === "lazy") image.loading = "eager";
        return image.complete && image.naturalWidth > 0;
      });
    }, entire, { timeout: ELEMENT_TIMEOUT_MS });
  } catch {
    throw new StepError(`${name}: check for missing images or fonts that did not load within 10 seconds.`);
  }
  assertLocal();
}

async function runSteps(page, steps, pauseMs, name, offset = 0, recording = false) {
  for (const [index, step] of steps.entries()) {
    try {
      await runStep(page, step, recording);
      if (pauseMs && step.type !== "wait") await page.waitForTimeout(pauseMs);
      assertLocal();
    } catch (error) {
      // Playwright call logs can include form values, selectors and token-bearing URLs.
      const detail = error instanceof StepError ? error.message :
        error.name === "TimeoutError" ? "timed out. Check the expected page state and target visibility." :
        "check the server, selector and action arguments.";
      throw new StepError(`${name} step ${offset + index + 1} (${step.type}): ${detail}`);
    }
  }
}

async function runStep(page, step, recording) {
  const { type, value, text } = step;
  const target = typeof value === "string" && page.locator(value).first();
  if (["goto", "click", "press"].includes(type)) await page.evaluate(() => window.__prMedia.clear());
  if (recording && ["fill", "select"].includes(type)) {
    await target.waitFor();
    await target.hover({ force: true });
  }
  switch (type) {
    case "goto":
      await page.goto(new URL(value, list.baseUrl).href);
      await settle(page);
      break;
    case "click":
    case "press":
      if (type === "click") await target.click();
      else await page.keyboard.press(value);
      await page.waitForTimeout(CLICK_GRACE_MS);
      await settle(page);
      break;
    case "fill":
      await target.fill(text);
      break;
    case "select":
      await target.selectOption(text);
      break;
    case "hover":
      await target.hover();
      break;
    case "waitFor":
    case "waitForHidden":
      await target.waitFor({ state: type === "waitFor" ? "visible" : "hidden" });
      break;
    case "scrollTo":
      await target.evaluate(async el => {
        el.scrollIntoView({ block: "center", behavior: "instant" });
        let previous;
        for (let i = 0, stable = 0; i < 120; i++) {
          await new Promise(requestAnimationFrame);
          const { x, y } = el.getBoundingClientRect();
          stable = x === previous?.x && y === previous?.y ? stable + 1 : 0;
          if (stable === 3) return;
          previous = { x, y };
        }
        throw new Error("Unstable position");
      });
      break;
    case "highlight":
      await target.waitFor();
      await target.evaluate((el, options) => window.__prMedia.add(el, options), step);
      break;
    case "wait":
      await page.waitForTimeout(value);
      break;
    case "waitForLoad":
      await settle(page);
      break;
  }
}

function assertLocal() {
  if (navigationError) throw new StepError(navigationError);
}

async function settle(page) {
  // waitForLoadState follows the element timeout, not the navigation one.
  await page.waitForLoadState("load", { timeout: NAVIGATION_TIMEOUT_MS });
  // Turbo navigates within the already-loaded document.
  await page
    .locator('html[aria-busy="true"], form[aria-busy="true"], turbo-frame[busy]')
    .first()
    .waitFor({ state: "detached", timeout: NAVIGATION_TIMEOUT_MS });
  await page.waitForTimeout(SETTLE_AFTER_LOAD_MS);
}

function branchSlug() {
  return execFileSync("git", ["branch", "--show-current"], {
    encoding: "utf8",
  })
    .trim()
    .replace(/[^a-zA-Z0-9-]+/g, "-") || "detached";
}

function printMarkdown(entries) {
  console.log(`Saved ${entries.length} file(s) to ${outDir}\n`);
  console.log("Paste under ## Screenshots, then pass each file to --attach:\n");
  for (const entry of entries) {
    if (entry.caption) console.log(entry.caption + "\n");
    if (entry.legend.length) console.log(entry.legend.join("\n") + "\n");
    // gh --attach rewrites only ![alt](path) references. It turns a video's
    // reference into a bare URL that GitHub plays inline.
    console.log(`![${entry.name}](${entry.file})\n`);
  }
  console.log(
    "gh pr edit <number> --body-file <body.md> " +
      entries.map((entry) => `--attach ${entry.file}`).join(" "),
  );
}

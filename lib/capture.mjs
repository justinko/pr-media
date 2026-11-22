#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { parseShotList, ShotListError } from "./shot_list.mjs";

const VIEWPORT = { width: 1600, height: 1000 };
// Turbo restores the scroll position just after load, which undoes an
// earlier scrollIntoView.
const SETTLE_AFTER_LOAD_MS = 800;
const CLICK_GRACE_MS = 300;
const ELEMENT_TIMEOUT_MS = 10_000;
// A cold dev page loads a few hundred unbundled assets through Puma's few
// request slots, which can take well over 10 seconds.
const NAVIGATION_TIMEOUT_MS = 60_000;

const usage = "Usage: pr-media <shot-list.json>";
const listPath = process.argv[2];
if (listPath === "--help" || listPath === "-h") {
  console.log(usage);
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
  console.error(error instanceof ShotListError ? error.message : error);
  process.exit(1);
}

const { chromium } = await import("playwright");
const outDir = path.join("tmp", "pr_media", branchSlug());
await mkdir(outDir, { recursive: true });

class StepError extends Error {}
let offSiteNavigation = null;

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

  for (const shot of list.shots) {
    const page = await openPage(context, cookies);
    await runSteps(page, shot.steps, 0, shot.name);
    const file = path.join(outDir, `${shot.name}.png`);
    await (shot.element
      ? page.locator(shot.element).first().screenshot({ path: file })
      : page.screenshot({ path: file, fullPage: shot.fullPage }));
    await page.close();
    files.push({ ...shot, file });
  }

  for (const clip of list.clips) {
    const page = await openPage(context, cookies);
    const file = path.join(outDir, `${clip.name}.webm`);
    // Leading page loads run before recording, so the clip opens on a loaded
    // page. The last step is always recorded.
    const firstAction = clip.steps.findIndex((step) => step.type !== "goto");
    const leadIn = firstAction === -1 ? clip.steps.length - 1 : firstAction;
    await runSteps(page, clip.steps.slice(0, leadIn), 0, clip.name);
    await page.screencast.start({ path: file, size: VIEWPORT });
    try {
      await page.waitForTimeout(clip.pauseMs);
      await runSteps(
        page,
        clip.steps.slice(leadIn),
        clip.pauseMs,
        clip.name,
        leadIn,
      );
    } catch (error) {
      await page.screencast.stop();
      await rm(file, { force: true });
      throw error;
    }
    await page.screencast.stop();
    await page.close();
    files.push({ ...clip, file });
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
  const context = await browser.newContext({ viewport: VIEWPORT });
  context.setDefaultTimeout(ELEMENT_TIMEOUT_MS);
  context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
  context.on("page", (page) =>
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (url !== "about:blank" && new URL(url).origin !== list.baseUrl) {
        offSiteNavigation ??= url;
      }
    }),
  );
  return context;
}

async function runSteps(page, steps, pauseMs, label, offset = 0) {
  for (const [index, step] of steps.entries()) {
    try {
      await runStep(page, step);
      const hold =
        (step.type === "wait" ? 0 : pauseMs) +
        (index === steps.length - 1 ? pauseMs : 0);
      if (hold > 0) await page.waitForTimeout(hold);
      assertLocal();
    } catch (error) {
      throw new StepError(
        `${label} step ${offset + index + 1} (${step.type} ${step.value}): ${error.message.split("\n")[0]}`,
        { cause: error },
      );
    }
  }
}

async function runStep(page, { type, value, text }) {
  switch (type) {
    case "goto":
      await page.goto(new URL(value, list.baseUrl).href);
      await settle(page);
      break;
    case "click":
      await click(page, value);
      break;
    case "fill":
      await page.locator(value).first().fill(text);
      break;
    case "select":
      await page.locator(value).first().selectOption(text);
      break;
    case "scrollTo":
      await page
        .locator(value)
        .first()
        .evaluate((el) => el.scrollIntoView({ block: "center" }));
      break;
    case "highlight":
      await page
        .locator(value)
        .first()
        .evaluate((el) => {
          el.style.outline = "3px solid #f0ad4e";
          el.style.outlineOffset = "2px";
        });
      break;
    case "wait":
      await page.waitForTimeout(value);
      break;
    case "waitForLoad":
      await settle(page);
      break;
  }
}

async function click(page, selector) {
  await page.locator(selector).first().click();
  // A form submit can redirect back to the same URL, so a URL check alone
  // misses the reload. Give any navigation time to start, then settle.
  await page.waitForTimeout(CLICK_GRACE_MS);
  await settle(page);
}

function assertLocal() {
  const url = offSiteNavigation;
  offSiteNavigation = null;
  if (url) throw new Error(`left ${list.baseUrl} for ${url}`);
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
    // gh --attach rewrites only ![alt](path) references. It turns a video's
    // reference into a bare URL that GitHub plays inline.
    console.log(`![${entry.name}](${entry.file})\n`);
  }
  console.log(
    "gh pr edit <number> --body-file <body.md> " +
      entries.map((entry) => `--attach ${entry.file}`).join(" "),
  );
}

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { glob, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";

const exec = promisify(execFile);
const captureScript = path.resolve("lib/capture.mjs");
const turbo = await readFile(new URL(import.meta.resolve("@hotwired/turbo")));
let server, browser, baseUrl;

function html(content) {
  return `<!doctype html><html><head>
    <meta name="turbo-prefetch" content="false">
    <script src="/turbo.js"></script>
    <style>#result { position: fixed; left: 0; top: 100px; width: 100px; height: 100px; }</style>
    </head><body>${content}</body></html>`;
}

const pending = '<div id="result" style="background: red"></div>';
const complete = '<div id="result" style="background: lime"></div>';

before(async () => {
  server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "text/html");
    switch (request.url) {
      case "/turbo.js":
        response.setHeader("Content-Type", "text/javascript");
        response.end(turbo);
        break;
      case "/":
        response.end(html(`${pending}<a id="next" href="/slow">Continue</a>`));
        break;
      case "/slow":
        await setTimeout(3500);
        response.end(html(complete));
        break;
      case "/frame":
        response.end(html(`<turbo-frame id="details">${pending}<a id="next" href="/slow-frame">Continue</a></turbo-frame>`));
        break;
      case "/slow-frame":
        await setTimeout(3500);
        response.end(html(`<turbo-frame id="details">${complete}</turbo-frame>`));
        break;
      case "/session":
        if (request.method === "POST") {
          await setTimeout(3500);
          response.writeHead(303, { Location: "/session", "Set-Cookie": "signed_in=true; Path=/" });
          response.end();
        } else if (request.headers.cookie?.includes("signed_in=true")) {
          response.end(html(complete));
        } else {
          response.end(html(`${pending}<form method="post" action="/session"><button id="sign-in">Sign in</button></form>`));
        }
        break;
      case "/cookie":
        response.end(html(request.headers.cookie?.includes("preset=yes") ? complete : pending));
        break;
      default:
        response.writeHead(404);
        response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
});

async function capture(t, list, extension = "png") {
  await mkdir("tmp/pr_media", { recursive: true });
  const directory = await mkdtemp(path.resolve("tmp/pr_media/capture-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const shotList = path.join(directory, "shots.json");
  await writeFile(shotList, JSON.stringify({ baseUrl, ...list }));
  const { stdout } = await exec(process.execPath, [captureScript, shotList], {
    cwd: directory,
    timeout: 30_000,
  });
  assert.match(stdout, /Saved 1 file/);
  const files = await Array.fromAsync(glob(`tmp/pr_media/*/result.${extension}`, { cwd: directory }));
  assert.equal(files.length, 1);
  return readFile(path.join(directory, files[0]));
}

async function assertCompletedCapture(bytes, video = false) {
  const page = await browser.newPage();
  try {
    const pixel = await page.evaluate(async ({ data, video }) => {
      const media = document.createElement(video ? "video" : "img");
      const ready = new Promise((resolve, reject) => {
        media[video ? "onended" : "onload"] = resolve;
        media.onerror = reject;
      });
      media.src = data;
      if (video) {
        media.muted = true;
        await media.play();
      }
      await ready;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      context.drawImage(media, 20, 120, 1, 1, 0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    }, { data: `data:${video ? "video/webm" : "image/png"};base64,${bytes.toString("base64")}`, video });
    assert.ok(pixel[0] < 10 && pixel[1] > 245 && pixel[2] < 10,
      `Expected the green completed state, got RGBA ${pixel}`);
  } finally {
    await page.close();
  }
}

for (const explicitWait of [false, true]) {
  test(`captures a slow Turbo visit${explicitWait ? " with waitForLoad" : " after clicking"}`, async (t) => {
    const steps = [{ goto: "/" }, { click: "#next" }];
    if (explicitWait) steps.push({ waitForLoad: true });
    await assertCompletedCapture(await capture(t, { shots: [{ name: "result", steps }] }));
  });
}

test("captures a slow Turbo frame navigation", async (t) => {
  await assertCompletedCapture(await capture(t, {
    shots: [{ name: "result", steps: [{ goto: "/frame" }, { click: "#next" }] }],
  }));
});

test("keeps the sign-in page open until a slow form submission redirects to the same URL", async (t) => {
  await assertCompletedCapture(await capture(t, {
    signIn: [{ goto: "/session" }, { click: "#sign-in" }],
    shots: [{ name: "result", steps: [{ goto: "/session" }] }],
  }));
});

test("sends preset cookies with every capture", async (t) => {
  await assertCompletedCapture(await capture(t, {
    cookies: [{ name: "preset", value: "yes" }],
    shots: [{ name: "result", steps: [{ goto: "/cookie" }] }],
  }));
});

test("records the completed Turbo visit before stopping a clip", async (t) => {
  await assertCompletedCapture(await capture(t, {
    clips: [{ name: "result", pauseMs: 0, steps: [{ goto: "/" }, { click: "#next" }] }],
  }, "webm"), true);
});

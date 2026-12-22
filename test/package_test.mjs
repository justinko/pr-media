import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);

test("installs the packed CLI and reads shot lists from the consuming checkout", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "pr-media-consumer-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { stdout } = await exec("npm", ["pack", "--pack-destination", cwd, "--json"]);
  const [{ filename }] = JSON.parse(stdout);
  await writeFile(path.join(cwd, "package.json"), JSON.stringify({
    private: true,
    scripts: { "pr-media": "pr-media" },
    devDependencies: { "pr-media": "file:" + filename },
  }));
  // Use the same locked Playwright artifacts as the browser regressions.
  await copyFile("package-lock.json", path.join(cwd, "package-lock.json"));
  await exec("npm", ["install", "--offline", "--no-audit", "--no-fund"], { cwd });
  const run = (...args) => exec("npm", ["run", "--silent", "pr-media", "--", ...args], { cwd });
  assert.match((await run("--help")).stdout, /Usage: pr-media <shot-list.json>/);

  await writeFile(path.join(cwd, "invalid.json"), JSON.stringify({ baseUrl: "https://example.com" }));
  await assert.rejects(run("invalid.json"), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /baseUrl must be a local server/);
    return true;
  });

  await t.test("writes media in the consumer's branch directory", async () => {
    await exec("git", ["init", "--initial-branch", "feature/demo"], { cwd });
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "text/html");
      response.end("<h1>Example project</h1>");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const steps = [{ goto: "/" }];
      await writeFile(path.join(cwd, "demo.json"), JSON.stringify({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        shots: [{ name: "project", steps }],
        clips: [{ name: "visit", pauseMs: 100, steps }],
      }));
      const result = await exec("npm", ["run", "--silent", "pr-media", "--", "--validate", "demo.json"], {
        cwd, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(cwd, "no-browsers") },
      });
      assert.match(result.stdout, /Valid shot list/);
      const { stdout } = await run("demo.json");
      for (const name of ["project.png", "visit.webm"]) {
        const file = `tmp/pr_media/feature-demo/${name}`;
        assert.ok(stdout.includes(`--attach ${file}`));
        assert.ok((await readFile(path.join(cwd, file))).length > 0);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

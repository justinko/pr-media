import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CLIP_PAUSE_MS,
  parseShotList,
  ShotListError,
} from "../lib/shot_list.mjs";

const baseUrl = "https://screenshots.example.localhost";
const shot = { name: "1-assessment", steps: [{ goto: "/assessments/1" }] };

test("normalizes paths, login actions, screenshot options, and clip defaults", () => {
  const list = parseShotList({
    baseUrl: `${baseUrl}/ignored`,
    signIn: [{ fill: "#email_address", text: "staff@example.com" }],
    shots: [shot, { ...shot, name: "2-card", element: ".card", fullPage: true }],
    clips: [{
      name: "3-setup",
      caption: "Switch assessment tabs.",
      steps: [
        { goto: `${baseUrl}/assessments/1?tab=setup#title` },
        { fill: "#title", text: 9 },
        { select: "#toolchain", text: "rails" },
        { scrollTo: "#save" },
        { highlight: "#save" },
        { click: "#save" },
        { wait: "500" },
        { waitForLoad: true },
      ],
    }],
  });

  assert.equal(list.baseUrl, baseUrl);
  assert.deepEqual(list.signIn, [
    { type: "fill", value: "#email_address", text: "staff@example.com" },
  ]);
  assert.deepEqual(list.shots[0], {
    name: shot.name,
    caption: "",
    viewport: { width: 1600, height: 1000 },
    fullPage: false,
    element: null,
    steps: [{ type: "goto", value: "/assessments/1" }],
  });
  assert.equal(list.shots[1].element, ".card");
  assert.equal(list.shots[1].fullPage, true);
  assert.equal(list.clips[0].pauseMs, DEFAULT_CLIP_PAUSE_MS);
  assert.deepEqual(list.clips[0].steps, [
    { type: "goto", value: "/assessments/1?tab=setup#title" },
    { type: "fill", value: "#title", text: "9" },
    { type: "select", value: "#toolchain", text: "rails" },
    { type: "scrollTo", value: "#save" },
    { type: "highlight", value: "#save" },
    { type: "click", value: "#save" },
    { type: "wait", value: 500 },
    { type: "waitForLoad", value: true },
  ]);
});

test("requires an explicit local HTTP URL", () => {
  for (const url of [undefined, "", "invalid", "file://localhost/tmp",
    "https://example.com", "https://localhost.example.com", "https://example.localhost.example.com"]) {
    assert.throws(() => parseShotList({ baseUrl: url, shots: [shot] }), ShotListError);
  }
  for (const url of [baseUrl, "http://localhost:3002", "http://127.0.0.1:3002"]) {
    assert.equal(parseShotList({ baseUrl: url, shots: [shot] }).baseUrl, url);
  }
});

test("rejects navigation outside the selected origin, including scheme-relative paths", () => {
  for (const goto of ["https://example.com", "//example.com/path",
    "http://localhost:3002", `${baseUrl}//example.com/path`, "javascript:alert(1)"]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, steps: [{ goto }] }] }), /goto leaves/);
  }
  assert.throws(() => parseShotList({
    baseUrl, signIn: [{ goto: "https://example.com" }], shots: [shot],
  }), /goto leaves/);
});

test("requires safe unique filenames across screenshots and clips", () => {
  for (const name of ["../escape", "Uppercase", "has spaces", "", "file.png"]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, name }] }), /lowercase letters/);
  }
  assert.throws(() => parseShotList({ baseUrl, shots: [shot], clips: [shot] }), /reuses the name/);
});

test("reports invalid step shapes and empty captures", () => {
  assert.throws(() => parseShotList({ baseUrl }), /at least one entry/);
  assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, steps: [] }] }), /at least one step/);
  for (const step of [{ unknown: "#x" }, { goto: "/", click: "#x" }]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, steps: [step] }] }), /exactly one of/);
  }
  for (const element of [5, ""]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, element }] }), /selector string/);
  }
});

test("accepts zero pauses and rejects invalid wait durations", () => {
  assert.equal(parseShotList({ baseUrl, clips: [{ ...shot, pauseMs: 0 }] }).clips[0].pauseMs, 0);
  for (const value of [-1, "not a number", Infinity]) {
    assert.throws(() => parseShotList({ baseUrl, clips: [{ ...shot, pauseMs: value }] }), /pauseMs/);
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, steps: [{ wait: value }] }] }), /wait must/);
  }
});

test("accepts named cookies and rejects incomplete ones", () => {
  assert.deepEqual(parseShotList({ baseUrl, shots: [shot] }).cookies, []);
  assert.deepEqual(
    parseShotList({ baseUrl, cookies: [{ name: "session", value: "signed", domain: "ignored" }], shots: [shot] }).cookies,
    [{ name: "session", value: "signed" }],
  );
  for (const cookies of [{ name: "session" }, [{ name: "session" }], [{ name: "", value: "x" }], [{ name: "x", value: 1 }], [null]]) {
    assert.throws(() => parseShotList({ baseUrl, cookies, shots: [shot] }), /cookies/);
  }
});

test("inherits a viewport, overrides it per entry and accepts custom sizes", () => {
  const custom = { width: 800, height: 600 };
  const list = parseShotList({
    baseUrl, viewport: "mobile", shots: [
      shot, { ...shot, name: "pad", viewport: "tablet" },
      { ...shot, name: "custom", viewport: custom },
    ], clips: [{ ...shot, name: "laptop", viewport: "laptop" }],
  });
  assert.deepEqual(list.shots.map(s => s.viewport), [
    { width: 390, height: 844 }, { width: 768, height: 1024 }, custom,
  ]);
  assert.deepEqual(list.clips[0].viewport, { width: 1280, height: 800 });
  for (const viewport of ["tiny", {}, { width: -1, height: 5 }, { width: 1.2, height: 3 }]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, viewport }] }), /viewport/);
  }
});

test("only a highlight can carry a single-line label", () => {
  for (const step of [
    { click: "#menu", label: "Menu" }, { highlight: "#menu", label: " " },
    { highlight: "#menu", label: "Menu\nitem" }, { highlight: "#menu", label: false },
  ]) {
    assert.throws(() => parseShotList({ baseUrl, shots: [{ ...shot, steps: [step] }] }), /label/);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { HIDDEN_PAUSE_MS, pauseWhileHidden } from "./hiddenPause.js";

function harness(t, visibilityState = "visible") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = new EventTarget();
  doc.visibilityState = visibilityState;
  const calls = [];
  const stop = pauseWhileHidden({
    doc,
    onPause: () => calls.push("pause"),
    onVisible: (wasPaused) => calls.push(wasPaused ? "visible after pause" : "visible"),
  });
  const show = (state) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return { calls, show, stop, tick: (ms) => t.mock.timers.tick(ms) };
}

test("a tab that stays hidden pauses once, and says so when it is shown again", (t) => {
  const { calls, show, tick } = harness(t);
  show("hidden");
  tick(HIDDEN_PAUSE_MS - 1);
  assert.deepEqual(calls, []);
  tick(1);
  assert.deepEqual(calls, ["pause"]);
  show("hidden");
  tick(HIDDEN_PAUSE_MS * 3);
  assert.deepEqual(calls, ["pause"]);
  show("visible");
  assert.deepEqual(calls, ["pause", "visible after pause"]);
});

test("a short look elsewhere does not pause, and does not count towards the next one", (t) => {
  const { calls, show, tick } = harness(t);
  show("hidden");
  tick(HIDDEN_PAUSE_MS - 1);
  show("visible");
  tick(HIDDEN_PAUSE_MS);
  show("hidden");
  tick(HIDDEN_PAUSE_MS - 1);
  assert.deepEqual(calls, ["visible"]);
});

test("a page opened in a background tab pauses too", (t) => {
  const { calls, tick } = harness(t, "hidden");
  tick(HIDDEN_PAUSE_MS);
  assert.deepEqual(calls, ["pause"]);
});

test("nothing happens after stop", (t) => {
  const { calls, show, stop, tick } = harness(t);
  show("hidden");
  stop();
  tick(HIDDEN_PAUSE_MS);
  show("visible");
  assert.deepEqual(calls, []);
});

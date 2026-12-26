import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fetchWithTimeout } from "./fetch.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stubs fetch and records the signal it was given. */
function stub(answer) {
  const seen = {};
  globalThis.fetch = async (input, init) => {
    Object.assign(seen, { input, init });
    return answer(init.signal);
  };
  return seen;
}

test("the answer comes through, and no timer is left behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = stub(() => Response.json({ ok: 1 }, {
    status: 429,
    statusText: "Slow down",
    headers: { "Retry-After": "2", "Content-Encoding": "gzip", "Content-Length": "999" },
  }));
  const res = await fetchWithTimeout(50, "https://x.test/", { method: "POST" });
  assert.deepEqual([res.status, res.statusText, res.ok], [429, "Slow down", false]);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(res.headers.get("retry-after"), "2");
  assert.equal(res.headers.get("content-encoding"), null);
  assert.equal(res.headers.get("content-length"), null);
  assert.deepEqual(await res.json(), { ok: 1 });
  assert.equal(seen.init.method, "POST");
  t.mock.timers.tick(60);
  assert.equal(seen.init.signal.aborted, false);
});

test("an answer without a body comes through", async () => {
  stub(() => new Response(null, { status: 204 }));
  assert.equal((await fetchWithTimeout(50, "https://x.test/")).status, 204);
});

test("a server that never answers is given up on", async () => {
  stub((signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  await assert.rejects(fetchWithTimeout(5, "https://x.test/"), { name: "TimeoutError" });
});

test("a body that never ends is given up on", async () => {
  stub((signal) => new Response(new ReadableStream({
    start(c) { signal.addEventListener("abort", () => c.error(signal.reason)); },
  })));
  await assert.rejects(fetchWithTimeout(5, "https://x.test/"), { name: "TimeoutError" });
});

test("a failed request rejects as fetch does, and leaves no timer behind", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = stub(() => { throw new TypeError("network"); });
  await assert.rejects(fetchWithTimeout(50, "https://x.test/"), TypeError);
  t.mock.timers.tick(60);
  assert.equal(seen.init.signal.aborted, false);
});

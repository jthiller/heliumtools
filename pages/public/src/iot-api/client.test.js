import test from "node:test";
import assert from "node:assert/strict";
import { cellToParent, getResolution, latLngToCell } from "h3-js";
import { ENDPOINTS, buildPath } from "./reference.js";
import { fetchHexHotspots, trimForDisplay } from "./client.js";
import { iotApiTools } from "./webmcpTools.js";

const tool = (name) => iotApiTools.find((t) => t.name === name);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Swap global fetch for `handler(url)` for one test; returns the URLs asked. */
function stubFetch(t, handler) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return handler(String(url), asked.length);
  };
  t.after(() => {
    globalThis.fetch = real;
  });
  return asked;
}

test("fetchHexHotspots retries a 500 and a dropped connection, then succeeds", async (t) => {
  const asked = stubFetch(t, (_, n) => {
    if (n === 1) return json({ error: "boom" }, 500);
    if (n === 2) throw new TypeError("fetch failed");
    return json([{ address: "a" }]);
  });
  assert.deepEqual(await fetchHexHotspots("85194ad3fffffff"), [{ address: "a" }]);
  assert.equal(asked.length, 3);
});

test("fetchHexHotspots gives up after three tries, and does not retry a 4xx", async (t) => {
  const asked = stubFetch(t, () => json({ error: "boom" }, 503));
  await assert.rejects(fetchHexHotspots("85194ad3fffffff"), /HTTP 503 for 85194ad3fffffff/);
  assert.equal(asked.length, 3);
  asked.length = 0;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return json({ error: "nope" }, 404);
  };
  await assert.rejects(fetchHexHotspots("85194ad3fffffff"), /HTTP 404/);
  assert.equal(asked.length, 1);
});

test("fetchHexHotspots stops at once when its caller cancels", async (t) => {
  const controller = new AbortController();
  const asked = stubFetch(t, () => {
    controller.abort();
    return json({ error: "boom" }, 500);
  });
  await assert.rejects(fetchHexHotspots("85194ad3fffffff", { signal: controller.signal }), { name: "AbortError" });
  assert.equal(asked.length, 1);
});

test("call-iot-api requests the documented path and pages a long array", async (t) => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ address: `a${i}` }));
  const asked = stubFetch(t, () => json(rows));
  const { execute } = tool("call-iot-api");
  const out = await execute({ endpoint: "hex", params: { h3Index: "87195da49ffffff" } });
  assert.deepEqual(asked, ["https://api-iot.heliumtools.org/v1/gateways/hex/87195da49ffffff"]);
  assert.equal(out.status, 200);
  assert.deepEqual(out.data, rows.slice(0, 50));
  assert.deepEqual(out.pagination, { offset: 0, limit: 50, lists: { items: { total: 120, returned: 50 } }, nextOffset: 50 });
  const last = await execute({ endpoint: "hex", params: { h3Index: "87195da49ffffff" }, offset: 100 });
  assert.deepEqual(last.data, rows.slice(100));
  assert.deepEqual(last.pagination, { offset: 100, limit: 50, lists: { items: { total: 120, returned: 20 } }, nextOffset: null });
});

test("call-iot-api pages a list the API wraps in an object, and leaves short ones whole", async (t) => {
  // An operator's history: `days` is the long list, inside an object.
  const days = Array.from({ length: 111 }, (_, i) => ({ day: `d${i}`, packets: i }));
  stubFetch(t, () => json({ oui: 691, days, tags: ["a", "b"] }));
  const { execute } = tool("call-iot-api");
  const pages = [];
  for (let offset = 0; offset !== null; ) {
    const out = await execute({ endpoint: "oui-daily", params: { oui: 691, days: 365 }, offset });
    assert.equal(out.data.oui, 691);
    assert.deepEqual(out.data.tags, ["a", "b"], "a short list is returned as sent on every page");
    assert.ok(out.data.days.length <= 50);
    assert.equal(out.pagination.lists.days.total, 111);
    pages.push(...out.data.days);
    offset = out.pagination.nextOffset;
  }
  assert.deepEqual(pages, days, "the pages hold every row once, in order");
});

test("call-iot-api pages GeoJSON features", async (t) => {
  const features = Array.from({ length: 70 }, (_, i) => ({ type: "Feature", properties: { address: `a${i}` } }));
  stubFetch(t, () => new Response(JSON.stringify({ type: "FeatureCollection", features }), { headers: { "content-type": "application/geo+json" } }));
  const out = await tool("call-iot-api").execute({ endpoint: "utilization-geojson", params: { oui: 3000 } });
  assert.equal(out.data.type, "FeatureCollection");
  assert.equal(out.data.features.length, 50);
  assert.deepEqual(out.pagination.lists, { features: { total: 70, returned: 50 } });
});

test("call-iot-api leaves a short body as the API sent it", async (t) => {
  stubFetch(t, () => json({ count: 3, history: [{ date: "2026-12-10", value: 3 }] }));
  const out = await tool("call-iot-api").execute({ endpoint: "active-hotspots" });
  assert.deepEqual(out.data, { count: 3, history: [{ date: "2026-12-10", value: 3 }] });
  assert.equal(out.pagination, undefined);
});

test("find-active-hotspots-in-area scans a box once for all of its pages", async (t) => {
  // 450 active Hotspots, all reported by every cell of the box.
  const rows = Array.from({ length: 450 }, (_, i) => ({
    address: `addr${String(i).padStart(3, "0")}`,
    name: `Name ${i}`,
    status: 0,
    location: { hex: "8c195da494733ff", lat: 48.85, lng: 2.35 },
  }));
  const asked = stubFetch(t, () => json(rows));
  const { execute } = tool("find-active-hotspots-in-area");
  const first = await execute({ area: "paris" });
  const scanned = asked.length;
  assert.equal(first.requests, scanned);
  assert.deepEqual(first.pagination, { offset: 0, limit: 200, total: 450, returned: 200, nextOffset: 200 });
  const second = await execute({ area: "paris", offset: 200 });
  const last = await execute({ area: "paris", offset: 400 });
  assert.equal(asked.length, scanned, "later pages must reuse the first page's scan");
  assert.deepEqual(last.pagination, { offset: 400, limit: 200, total: 450, returned: 50, nextOffset: null });
  const all = [...first.hotspots, ...second.hotspots, ...last.hotspots].map((h) => h.address);
  assert.deepEqual(all, rows.map((r) => r.address), "pages are in one stable order with nothing repeated");
  assert.equal("incomplete" in first, false, "a scan that read every cell in full says nothing about it");
});

test("find-active-hotspots-in-area says when its count is a lower bound", async (t) => {
  // One res-12 cell holds more active Hotspots than a response carries, so it
  // and every cell above it answer full, and no finer cell can be asked for.
  const hot = latLngToCell(40.7, -74, 12);
  const full = Array.from({ length: 1000 }, (_, i) => ({
    address: `full${String(i).padStart(4, "0")}`,
    name: `Name ${i}`,
    status: 0,
    location: { hex: hot, lat: 40.7, lng: -74 },
  }));
  stubFetch(t, (url) => {
    const cell = url.split("/").pop();
    return json(cellToParent(hot, getResolution(cell)) === cell ? full : []);
  });
  const out = await tool("find-active-hotspots-in-area").execute({ bbox: [-74.01, 40.69, -73.99, 40.71] });
  assert.deepEqual(out.incomplete, [hot]);
  assert.equal(out.pagination.total, 1000);
});

test("trimForDisplay shortens long arrays and says so", () => {
  const { value, trimmed } = trimForDisplay({ features: [{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }, { a: 5 }], ouis: [1, 2, 3] });
  assert.equal(trimmed, true);
  assert.deepEqual(value.features, [{ a: 1 }, { a: 2 }, { a: 3 }, "… 2 more"]);
  assert.deepEqual(value.ouis, [1, 2, 3]);
  assert.equal(trimForDisplay([1, 2]).trimmed, false);
});

test("every endpoint's default request is a path under the public surface", () => {
  for (const e of ENDPOINTS) {
    const path = buildPath(e, Object.fromEntries(e.params.map((p) => [p.name, p.default ?? ""])));
    assert.match(path, /^\/(v1\/|health$)/, e.id);
  }
});

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { registerWebMcpTools } from "../webmcp/webmcp.js";
import { TOOL_CATALOG } from "../webmcp/catalog.js";
import { decodeMakersMap } from "../lib/iotStatusApi.js";
import { buildRows, buildScene, countDots, flagMask, readUrlState, showPlan, visibleArea } from "./data.js";
import { HOTSPOTS, makeBuild } from "./fixture.js";
import { makeManufacturerTools } from "./webmcpTools.js";

// The client shares an index for 30 s and a file for the session. The clock is
// moved on between tests and every build has an id of its own, so each test
// reads its own data.
const LATER = 60_000;
const originalFetch = globalThis.fetch;
let now = Date.now();
let builds = 0;
let build;
let requests;
let registered;
let cleanups;

function publish(options = {}) {
  build = makeBuild({ buildId: `tools-${++builds}`, ...options });
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: (now += LATER) });
  publish();
  requests = [];
  cleanups = [];
  registered = new Map();
  globalThis.document = {
    modelContext: {
      registerTool(tool, { signal }) {
        registered.set(tool.name, tool);
        signal.addEventListener("abort", () => registered.delete(tool.name), { once: true });
        return Promise.resolve();
      },
    },
  };
  globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input));
    requests.push(pathname);
    if (build && pathname === "/v1/iot/makers/map") return new Response(JSON.stringify(build.index), { headers: { "Content-Type": "application/json" } });
    if (build && pathname === build.index.files.active[0].url) return new Response(build.bytes);
    return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
  };
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  mock.timers.reset();
  delete globalThis.document;
  globalThis.fetch = originalFetch;
});

/** The page's setter without the page: the same plan over the same build. */
const INSETS = { width: 1440, height: 888, left: 412, bottom: 0 };
const calls = [];
async function showManufacturers(request) {
  calls.push(request);
  const rows = buildRows(build.index);
  return { index: build.index, rows, ...showPlan({ index: build.index, rows, scene: buildScene(decodeMakersMap(build.bytes), rows) }, request, INSETS) };
}

function expose(name) {
  cleanups.push(registerWebMcpTools(makeManufacturerTools({ showManufacturers })));
  const found = registered.get(name);
  assert.ok(found, `Missing tool ${name}`);
  return found;
}
const read = (result) => {
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
};
const refused = (result, pattern) => {
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, pattern);
};
const EVERYWHERE = [-180, -90, 180, 90];
const located = HOTSPOTS.filter((h) => h.lat);

test("the page's tools are the ones the catalog promises", () => {
  const names = makeManufacturerTools({ showManufacturers }).map((t) => t.name);
  assert.deepEqual(TOOL_CATALOG.find((t) => t.path === "/hotspot-manufacturers")?.tools, names);
});

test("the summary lists manufacturers most active first, from the index alone", async () => {
  const out = read(await expose("get-hotspot-manufacturers").execute({}));
  assert.equal(out.connectedOn, "2026-12-23");
  assert.match(out.meaning, /not a live status/);
  assert.deepEqual(out.trafficWindow, { dataThrough: "2026-12-23", windowDays: 30 });
  assert.deepEqual(out.totals, build.index.totals);
  assert.deepEqual(out.unresolved, build.index.unresolved);
  const active = (id) => build.index.makers.find((m) => m.id === id).active;
  const folded = { 4: 3, 17: 20 }; // a manufacturer's own collection -> the one counted with it
  assert.deepEqual(
    out.manufacturers.map((m) => [m.id, m.active]),
    build.index.makers
      .filter((m) => ![3, 20].includes(m.id))
      .map((m) => [m.id, m.active + (folded[m.id] ? active(folded[m.id]) : 0)])
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]),
  );
  assert.equal(out.manufacturerCount, build.index.makers.length - 2);
  assert.equal(out.manufacturers.reduce((n, m) => n + m.active, out.unresolved.active), out.totals.known);
  for (const m of out.manufacturers) {
    assert.deepEqual(
      m.collections,
      folded[m.id] &&
        [m.id, folded[m.id]].map((id) => {
          const { name, collection, active: n, located: dots } = build.index.makers.find((x) => x.id === id);
          return { id, onChainName: name, collection, active: n, located: dots };
        }),
      m.name,
    );
  }
  const dataOnly = out.manufacturers.find((m) => m.id === 35);
  assert.equal(dataOnly.name, "Data-only");
  assert.equal(dataOnly.onChainName, "DATAONLY");
  assert.deepEqual(requests, ["/v1/iot/makers/map"]);
});

test("a long list of manufacturers is cut at 100 and says so", async () => {
  const makers = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, collection: `c${i + 1}`, name: `Maker ${i + 1}` }));
  publish({ makers, hotspots: makers.map((m, i) => ({ address: `a${i}`, lat: 10, lng: i, maker: m.id })) });
  const out = read(await expose("get-hotspot-manufacturers").execute({}));
  assert.equal(out.manufacturers.length, 100);
  assert.equal(out.manufacturerCount, 130);
  assert.equal(out.truncated, "showing 100 of 130 manufacturers");
  const area = read(await expose("count-manufacturers-in-area").execute({ area: EVERYWHERE }));
  assert.equal(area.hotspots, 130);
  assert.equal(area.manufacturers.length, 100);
});

test("an area's manufacturers are counted most first, and Unknown has no id", async () => {
  const count = expose("count-manufacturers-in-area");
  const all = read(await count.execute({ area: EVERYWHERE }));
  assert.equal(all.hotspots, located.length);
  assert.equal(all.manufacturers.reduce((n, m) => n + m.hotspots, 0), located.length);
  assert.ok(all.manufacturers.every((m, i, list) => m.hotspots > 0 && (i === 0 || list[i - 1].hotspots >= m.hotspots)));
  assert.equal(all.manufacturers[0].share, Number((all.manufacturers[0].hotspots / located.length).toFixed(4)));
  const unknown = all.manufacturers.find((m) => m.name === "Unknown");
  assert.deepEqual([unknown.id, unknown.onChainName, unknown.collection, unknown.hotspots], [null, null, null, 2]);

  const london = [-0.3, 51.4, 0.1, 51.6];
  const inLondon = located.filter((h) => h.lng > -0.3 && h.lng < 0.1 && h.lat > 51.4 && h.lat < 51.6);
  assert.equal(read(await count.execute({ area: london })).hotspots, inLondon.length);
  const some = read(await count.execute({ area: london, type: "full", traffic: "none" }));
  assert.equal(some.hotspots, inLondon.filter((h) => !h.dataOnly && !h.delivered).length);
  // One index and one file serve every call.
  assert.equal(requests.length, 2);

  const empty = read(await count.execute({ area: [-40, 0, -30, 10] }));
  assert.equal(empty.hotspots, 0);
  assert.deepEqual(empty.manufacturers, []);
});

test("an area across the 180th meridian counts both sides", async () => {
  const count = expose("count-manufacturers-in-area");
  const both = read(await count.execute({ area: [179, -17, -179, -16] }));
  assert.deepEqual(both.manufacturers.map((m) => m.id).sort(), [1, 13]);
  assert.equal(read(await count.execute({ area: [179, -17, 180, -16] })).hotspots, 1);
  assert.equal(read(await count.execute({ area: [-180, -17, -179, -16] })).hotspots, 1);
});

test("show sets every filter on every call, and an omitted one is its default", async () => {
  const show = expose("show-hotspot-manufacturers");
  calls.length = 0;
  const all = read(await show.execute({}));
  assert.deepEqual(calls[0], { others: false, unknown: false, type: "all", traffic: "any", scope: "network" });
  assert.equal(all.hotspotsShown, located.length);
  assert.equal(all.url, "/hotspot-manufacturers");

  const two = read(await show.execute({ manufacturers: [2, 5, 2], unknown: true, type: "full", traffic: "delivered" }));
  const expected = (id) => located.filter((h) => h.maker === id && !h.dataOnly && h.delivered).length;
  assert.deepEqual(Object.fromEntries(two.manufacturers.map((m) => [m.id, m.hotspots])), { 2: expected(2), 5: expected(5), null: 0 });
  assert.equal(two.hotspotsShown, expected(2) + expected(5));
  assert.match(two.url, /^\/hotspot-manufacturers\?makers=2,5,unknown&type=full&traffic=delivered&at=/);

  // The group stands for its members.
  const group = read(await show.execute({ manufacturers: [18, 2], others: true }));
  assert.match(group.url, /\?makers=2,other&at=/);
  assert.equal(group.hotspotsShown, located.filter((h) => [2, 5, 9, 17, 18, 20, 35].includes(h.maker)).length);

  // Any collection's id is its manufacturer's.
  const rak = read(await show.execute({ manufacturers: [3] }));
  assert.deepEqual(rak.manufacturers.map((m) => [m.id, m.name, m.hotspots]), [[4, "RAKwireless", located.filter((h) => [3, 4].includes(h.maker)).length]]);
  assert.match(rak.url, /\?makers=4&at=/);
});

test("an area is counted by manufacturer, not by collection", async () => {
  const rome = read(await expose("count-manufacturers-in-area").execute({ area: [12, 41, 13, 42] }));
  assert.deepEqual(rome.manufacturers.map((m) => [m.id, m.name, m.hotspots, m.share]), [[4, "RAKwireless", 2, 1]]);
});

test("show frames the area and, in view, counts what that camera shows clear of the panels", async () => {
  const out = read(await expose("show-hotspot-manufacturers").execute({ area: [2.2, 48.8, 2.5, 48.9], scope: "view" }));
  const { camera, scope } = readUrlState(new URLSearchParams(out.url.split("?")[1]));
  assert.equal(scope, "view");
  assert.ok(Math.abs(camera.latitude - 48.85) < 0.1);
  assert.ok(camera.longitude < 2.35, "Paris sits right of the middle, clear of the sidebar");
  const rows = buildRows(build.index);
  const seen = countDots(buildScene(decodeMakersMap(build.bytes), rows), flagMask({ type: "all", traffic: "any" }), visibleArea(camera, INSETS), rows.length);
  assert.equal(out.hotspotsShown, seen.total);
  assert.equal(seen.total, located.filter((h) => h.lat > 48 && h.lat < 49).length);
  assert.ok(out.manufacturers.every((m) => m.hotspots > 0));
});

test("an unknown manufacturer, a bad box and missing traffic data are errors", async () => {
  const show = expose("show-hotspot-manufacturers");
  const count = registered.get("count-manufacturers-in-area");
  refused(await show.execute({ manufacturers: [2, 999] }), /no manufacturer with id 999 .*get-hotspot-manufacturers/);
  calls.length = 0;
  for (const tool of [show, count]) {
    refused(await tool.execute({ area: [0, 10, 5, 5] }), /south must be below north/);
    refused(await tool.execute({ area: [3, 0, 3, 5] }), /must differ/);
    refused(await tool.execute({ area: [-181, 0, 3, 5] }), /-180 to 180/);
    refused(await tool.execute({ area: [0, -91, 3, 5] }), /-90 to 90/);
    refused(await tool.execute({ area: [0, 1, 2] }), /at least 4 items/);
    refused(await tool.execute({ area: EVERYWHERE, traffic: "some" }), /must be one of/);
  }
  refused(await count.execute({}), /area: required/);
  assert.equal(calls.length, 0, "a refused argument never reaches the page");

  publish({ traffic: null });
  mock.timers.setTime((now += LATER));
  refused(await show.execute({ traffic: "delivered" }), /traffic data is not available/);
  refused(await count.execute({ area: EVERYWHERE, traffic: "none" }), /traffic data is not available/);
  const plain = read(await count.execute({ area: EVERYWHERE }));
  assert.equal(plain.trafficWindow, null);
  const summary = read(await registered.get("get-hotspot-manufacturers").execute({}));
  assert.ok(summary.manufacturers.every((m) => m.withTraffic === null));
});

test("with no build published, both reads say so", async () => {
  build = null;
  refused(await expose("get-hotspot-manufacturers").execute({}), /no manufacturer map is published yet/);
  refused(await expose("count-manufacturers-in-area").execute({ area: EVERYWHERE }), /no manufacturer map is published yet/);
});

test("cancelling a read aborts its request and stays an abort", async () => {
  for (const [name, input] of [["get-hotspot-manufacturers", {}], ["count-manufacturers-in-area", { area: EVERYWHERE }]]) {
    mock.timers.setTime((now += LATER));
    let requestSignal;
    const started = new Promise((begin) => {
      globalThis.fetch = (_url, { signal } = {}) => {
        requestSignal = signal;
        begin();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      };
    });
    const controller = new AbortController();
    const execution = expose(name).execute(input, { signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(execution, { name: "AbortError" });
    assert.equal(requestSignal.aborted, true);
  }
});

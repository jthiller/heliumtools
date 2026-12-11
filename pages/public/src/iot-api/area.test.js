import test from "node:test";
import assert from "node:assert/strict";
import { cellToLatLng, cellToParent, getResolution, latLngToCell } from "h3-js";
import { AREA_PRESETS, HEX_ROW_CAP, coverCells, flattenHotspots, isBbox, isTruncated, scanArea, scanPlan, toCsv, toGeoJson } from "./area.js";

const LONDON = AREA_PRESETS.find((p) => p.id === "london").bbox;

function hotspot(address, lat, lng, status = 0) {
  return { address, name: `Name ${address}`, status, statusString: status ? "inactive" : "active", location: { hex: latLngToCell(lat, lng, 12), lat, lng } };
}

test("isBbox accepts ordered boxes only", () => {
  assert.equal(isBbox(LONDON), true);
  assert.equal(isBbox([0.34, 51.28, -0.51, 51.7]), false);
  assert.equal(isBbox([-0.51, 51.28, 0.34]), false);
  assert.equal(isBbox([-0.51, 51.28, 0.34, Number.NaN]), false);
  assert.equal(isBbox([-200, 51.28, 0.34, 51.7]), false);
});

test("coverCells asks for the cell the API files every point in the box under", () => {
  // The endpoint's rule is ancestry, not outlines: a point belongs to the res-5
  // ancestor of its own res-12 cell. A grid of points across each preset, edges
  // included, must all have their ancestor in the cover. (Covering with res-5
  // outlines alone misses 32 of these points in the New York box.)
  const N = 120;
  for (const { id, bbox } of AREA_PRESETS) {
    const [w, s, e, n] = bbox;
    const cover = new Set(coverCells(bbox, 5));
    let missed = 0;
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const lat = s + ((n - s) * i) / N;
        const lng = w + ((e - w) * j) / N;
        if (!cover.has(cellToParent(latLngToCell(lat, lng, 12), 5))) missed += 1;
      }
    }
    assert.equal(missed, 0, id);
    assert.ok([...cover].every((cell) => getResolution(cell) === 5), id);
  }
});

test("scanPlan starts coarser and gentler for a box wider than a city", () => {
  assert.deepEqual(scanPlan(LONDON), { res: 5, concurrency: 4 });
  assert.deepEqual(scanPlan([-1.5, 50, 1.5, 53]), { res: 4, concurrency: 2 });
  assert.ok(coverCells([0, 0, 3, 3], 4).length < 150);
});

test("scanArea keeps active, located Hotspots inside the box, once each", async () => {
  const inside = { ...hotspot("in", 51.5, -0.12), antenna: { gainDbi: 2.8, elevationM: 1, readAt: "2026-12-10T07:07:22.000Z" } };
  const inactive = hotspot("off", 51.51, -0.13, 1);
  const outside = hotspot("out", 52.4, -0.12);
  const unlocated = { address: "nowhere", name: "Nowhere", status: 0 };
  const calls = [];
  const progress = [];
  const result = await scanArea({
    bbox: LONDON,
    onProgress: (p) => progress.push(p),
    fetchHex: async (cell) => {
      calls.push(cell);
      // Every cell answers with the same rows: the scan must not double count.
      return [inside, unlocated, outside, inactive];
    },
  });
  assert.deepEqual(result.hotspots.map((h) => h.address), ["in"]);
  assert.deepEqual(Object.keys(result.hotspots[0]), ["address", "name", "lat", "lng", "hex", "gain_dbi", "elevation_m", "antenna_read_at"]);
  assert.deepEqual(
    [result.hotspots[0].gain_dbi, result.hotspots[0].elevation_m, result.hotspots[0].antenna_read_at],
    [2.8, 1, "2026-12-10T07:07:22.000Z"],
  );
  assert.equal(result.requests, calls.length);
  assert.equal(new Set(calls).size, calls.length);
  assert.deepEqual(progress.at(-1), { done: calls.length, total: calls.length, hotspots: 1 });
});

test("scanArea never has more requests in flight than its plan allows", async () => {
  let inFlight = 0;
  let peak = 0;
  await scanArea({
    bbox: LONDON,
    concurrency: 3,
    fetchHex: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return [];
    },
  });
  assert.equal(peak, 3);
});

test("scanArea splits a cell whose answer was truncated, and still asks every child", async () => {
  const [lng, lat] = [-0.12, 51.5];
  const busy = cellToParent(latLngToCell(lat, lng, 12), 5);
  const full = Array.from({ length: HEX_ROW_CAP }, (_, i) => hotspot(`a${i}`, lat, lng));
  const asked = [];
  const result = await scanArea({
    bbox: LONDON,
    // The truncated answer arrives after the rest of its round, when the queue
    // is already empty: the children must be asked all the same.
    fetchHex: async (cell) => {
      asked.push(cell);
      if (cell === busy) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return full;
      }
      // One extra Hotspot only the children can report.
      const [clat, clng] = cellToLatLng(cell);
      return getResolution(cell) === 6 ? [hotspot(`child-${cell}`, clat, clng)] : [];
    },
  });
  const children = asked.filter((cell) => getResolution(cell) === 6);
  assert.equal(children.length, 7);
  assert.ok(children.every((cell) => cellToParent(cell, 5) === busy));
  assert.ok(result.hotspots.some((h) => h.address.startsWith("child-")));
  assert.equal(result.requests, asked.length);
  assert.deepEqual(result.incomplete, [], "the children answered in full");
});

test("scanArea splits to the finest cell the API has, and names one that is still full", async () => {
  const [lng, lat] = [-0.12, 51.5];
  const hot = latLngToCell(lat, lng, 12);
  const full = Array.from({ length: HEX_ROW_CAP }, (_, i) => hotspot(`a${i}`, lat, lng));
  const asked = [];
  const result = await scanArea({
    bbox: LONDON,
    // Every cell on the way down to one res-12 cell answers full.
    fetchHex: async (cell) => {
      asked.push(cell);
      return cellToParent(hot, getResolution(cell)) === cell ? full : [];
    },
  });
  // Seven levels of seven children under the one res-5 cell, and no deeper:
  // a res-13 cell would be read as its res-12 parent and split forever.
  assert.equal(asked.filter((cell) => getResolution(cell) > 5).length, 7 * 7);
  assert.equal(Math.max(...asked.map(getResolution)), 12);
  assert.deepEqual(result.incomplete, [hot]);
  assert.equal(result.hotspots.length, HEX_ROW_CAP);
  assert.equal(result.requests, asked.length);
});

test("isTruncated needs a full page that is active to the end", () => {
  const active = Array.from({ length: HEX_ROW_CAP }, () => ({ status: 0 }));
  assert.equal(isTruncated(active), true);
  assert.equal(isTruncated([...active.slice(1), { status: 1 }]), false);
  assert.equal(isTruncated(active.slice(1)), false);
});

test("scanArea stops when aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scanArea({ bbox: LONDON, fetchHex: async () => [], signal: controller.signal }));
});

test("toCsv writes the rows' own columns and quotes what needs quoting", () => {
  const csv = toCsv([{ address: "a1", name: 'Odd, "Name"', lat: 51.5, lng: -0.12, hex: "8c195da494733ff" }]);
  assert.equal(csv, 'address,name,lat,lng,hex\na1,"Odd, ""Name""",51.5,-0.12,8c195da494733ff\n');
  assert.equal(toCsv([]), "");
});

test("the area's GeoJSON holds every column its CSV holds, the coordinates as geometry", async () => {
  const read = { ...hotspot("in", 51.5, -0.12), antenna: { gainDbi: 2.8, elevationM: 0, readAt: "2026-12-10T07:07:22.000Z" } };
  const { hotspots } = await scanArea({ bbox: LONDON, fetchHex: async () => [read] });
  const [feature] = toGeoJson(hotspots).features;
  assert.deepEqual(feature.geometry, { type: "Point", coordinates: [-0.12, 51.5] });
  const csvColumns = toCsv(hotspots).split("\n")[0].split(",");
  assert.deepEqual([...Object.keys(feature.properties), "lat", "lng"].sort(), [...csvColumns].sort());
  // The read time says how old the antenna values are; a height of 0 is a value.
  assert.equal(feature.properties.antenna_read_at, "2026-12-10T07:07:22.000Z");
  assert.equal(feature.properties.elevation_m, 0);
});

test("a hex's CSV says which Hotspots are active, and what antenna each asserts", () => {
  const rows = flattenHotspots([
    { ...hotspot("on", 51.5, -0.12), antenna: { gainDbi: 4, elevationM: 0, readAt: "2026-12-10T07:07:22.000Z" } },
    // Read, and the chain holds no gain; then not read yet; then an answer from before the field existed.
    { ...hotspot("off", 51.51, -0.13, 1), antenna: { gainDbi: null, elevationM: 12, readAt: "2026-12-09T05:07:19.000Z" } },
    { address: "a", name: "N", statusString: "inactive", antenna: null },
    { address: "b", name: "Old", statusString: "active" },
  ]);
  assert.deepEqual(rows[2], { address: "a", name: "N", status: "inactive", lat: null, lng: null, hex: null, gain_dbi: null, elevation_m: null, antenna_read_at: null });
  const lines = toCsv(rows).trim().split("\n");
  assert.equal(lines[0], "address,name,status,lat,lng,hex,gain_dbi,elevation_m,antenna_read_at");
  assert.match(lines[1], /^on,Name on,active,.*,4,0,2026-12-10T07:07:22\.000Z$/, "a height of 0 is a value, not a blank");
  assert.match(lines[2], /^off,Name off,inactive,.*,,12,2026-12-09T05:07:19\.000Z$/);
  assert.equal(lines[3], "a,N,inactive,,,,,,");
  assert.equal(lines[4], "b,Old,active,,,,,,");
});

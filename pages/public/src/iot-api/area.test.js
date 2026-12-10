import test from "node:test";
import assert from "node:assert/strict";
import { cellToLatLng, cellToParent, latLngToCell } from "h3-js";
import { AREA_PRESETS, HEX_ROW_CAP, coverCells, flattenHotspots, isBbox, isTruncated, scanArea, toCsv } from "./area.js";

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

test("coverCells includes the cells along the box's edges", () => {
  const cells = new Set(coverCells(LONDON, 5));
  // Each corner's own cell touches the box, though its centre may be outside.
  for (const [lng, lat] of [[LONDON[0], LONDON[1]], [LONDON[2], LONDON[3]], [LONDON[0], LONDON[3]], [LONDON[2], LONDON[1]]]) {
    assert.ok(cells.has(latLngToCell(lat, lng, 5)), `corner ${lng},${lat}`);
  }
});

test("scanArea keeps active, located Hotspots inside the box, once each", async () => {
  const inside = hotspot("in", 51.5, -0.12);
  const inactive = hotspot("off", 51.51, -0.13, 1);
  const outside = hotspot("out", 52.4, -0.12);
  const unlocated = { address: "nowhere", name: "Nowhere", status: 0 };
  const calls = [];
  const result = await scanArea({
    bbox: LONDON,
    fetchHex: async (cell) => {
      calls.push(cell);
      // Every cell answers with the same rows: the scan must not double count.
      return [inside, unlocated, outside, inactive];
    },
  });
  assert.deepEqual(result.hotspots.map((h) => h.address), ["in"]);
  assert.deepEqual(Object.keys(result.hotspots[0]), ["address", "name", "lat", "lng", "hex"]);
  assert.equal(result.requests, calls.length);
  assert.equal(new Set(calls).size, calls.length);
});

test("scanArea splits a cell whose answer was truncated", async () => {
  const [lng, lat] = [-0.12, 51.5];
  const busy = latLngToCell(lat, lng, 5);
  const full = Array.from({ length: HEX_ROW_CAP }, (_, i) => hotspot(`a${i}`, lat, lng));
  const asked = [];
  const result = await scanArea({
    bbox: LONDON,
    concurrency: 1,
    fetchHex: async (cell) => {
      asked.push(cell);
      if (cell === busy) return full;
      // One extra Hotspot only the children can report.
      const [clat, clng] = cellToLatLng(cell);
      return cellToParent(cell, 5) === busy && cell !== busy ? [hotspot(`child-${cell}`, clat, clng)] : [];
    },
  });
  const children = asked.filter((cell) => cell !== busy && cellToParent(cell, 5) === busy);
  assert.equal(children.length, 7);
  assert.ok(result.hotspots.some((h) => h.address.startsWith("child-")));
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

test("toCsv quotes what needs quoting", () => {
  const csv = toCsv([{ address: "a1", name: 'Odd, "Name"', lat: 51.5, lng: -0.12, hex: "8c195da494733ff" }]);
  assert.equal(csv, 'address,name,lat,lng,hex\na1,"Odd, ""Name""",51.5,-0.12,8c195da494733ff\n');
});

test("flattenHotspots tolerates a missing location", () => {
  assert.deepEqual(flattenHotspots([{ address: "a", name: "N", statusString: "inactive" }]), [
    { address: "a", name: "N", status: "inactive", lat: null, lng: null, hex: null },
  ]);
});

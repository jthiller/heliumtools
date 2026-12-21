import test from "node:test";
import assert from "node:assert/strict";
import { fetchNetworkTraffic, normalizeTrafficPoints } from "./iotStatusApi.js";

const INDEX = {
  dataThrough: "2026-11-09",
  version: "build-1",
  windows: {
    "1d": { start: "2026-11-09", end: "2026-11-09" },
    "7d": { start: "2026-11-03", end: "2026-11-09" },
    "30d": { start: "2026-10-11", end: "2026-11-09" },
  },
  window: { days: 30, daysComplete: 30, missingDays: [] },
  totals: { gateways: { "1d": 3, "7d": 4, "30d": 5 }, packets: { "1d": 16, "7d": 115, "30d": 911 } },
  maxPackets: { "1d": 9, "7d": 60, "30d": 500 },
  ouis: [{ oui: 12, gateways1d: 3, gateways7d: 4, gateways30d: 5, packets1d: 16, packets7d: 115, packets30d: 911 }],
  files: { oui: "/v1/iot/utilization/oui/{oui}.geojson", ouis: [12] },
};
const counts = (g, p) => ({ gateways1d: g, gateways7d: g, gateways30d: g, packets1d: p, packets7d: p, packets30d: p });

const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

// The index is shared for 30 s per argument set; each read passes its own
// `case` so it reaches the stubbed fetch rather than an earlier answer.
async function readIndex(body, label) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  return fetchNetworkTraffic({ case: label });
}

test("a build without makers reads as makers: null, with zeros for the unresolved", async () => {
  const index = await readIndex(INDEX, "no makers");
  assert.equal(index.makers, null);
  assert.deepEqual(index.makersUnresolved, { hotspots: { "1d": 0, "7d": 0, "30d": 0 }, packets: { "1d": 0, "7d": 0, "30d": 0 } });
  // Anything but an array is the same "no makers" answer.
  assert.equal((await readIndex({ ...INDEX, makers: { 3: "Bobcat" } }, "not an array")).makers, null);
});

test("makers keep whole positive ids once, with names trimmed and absent fields as null or 0", async () => {
  const index = await readIndex(
    {
      ...INDEX,
      makers: [
        { id: 3, name: " Bobcat ", collection: "Coll3", ...counts(2, 10) },
        { id: 3, name: "duplicate", collection: "Coll3b", ...counts(9, 9) },
        { id: 5, name: "", collection: 42, gateways30d: 1 },
        { id: 0, name: "zero" },
        { id: -2, name: "negative" },
        { id: 1.5, name: "fraction" },
        null,
      ],
      makersUnresolved: counts(1, 6),
    },
    "makers",
  );
  assert.deepEqual(index.makers, [
    { id: 3, name: "Bobcat", collection: "Coll3", hotspots: { "1d": 2, "7d": 2, "30d": 2 }, packets: { "1d": 10, "7d": 10, "30d": 10 } },
    { id: 5, name: null, collection: null, hotspots: { "1d": 0, "7d": 0, "30d": 1 }, packets: { "1d": 0, "7d": 0, "30d": 0 } },
  ]);
  assert.deepEqual(index.makersUnresolved, { hotspots: { "1d": 1, "7d": 1, "30d": 1 }, packets: { "1d": 6, "7d": 6, "30d": 6 } });
  // An empty list is a build with makers and none resolved, not "no makers".
  assert.deepEqual((await readIndex({ ...INDEX, makers: [] }, "empty")).makers, []);
});

test("a point keeps a whole positive maker id; anything else is 0, unknown", () => {
  const feature = (maker) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [1, 2] },
    properties: { address: "a", packets1d: 1, packets7d: 1, packets30d: 1, ...(maker === undefined ? null : { maker }) },
  });
  const makers = normalizeTrafficPoints({ features: [7, undefined, 0, -3, 2.5, "7", null].map(feature) }).map((p) => p.maker);
  assert.deepEqual(makers, [7, 0, 0, 0, 0, 0, 0]);
});

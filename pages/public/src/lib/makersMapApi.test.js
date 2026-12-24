import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, test } from "node:test";
import { latLngToCell } from "h3-js";
import { decodeMakersMap, fetchHexGateways, fetchMakersMapFile, makersMapFileUrl } from "./iotStatusApi.js";
import {
  SHARED_CELL_HEX,
  SHARED_CELL_RECORDS,
  VECTOR_HEX,
  VECTOR_RECORDS,
  encodeMakersMap,
  hexToBytes,
  indexProblems,
  makeBuild,
} from "../hotspot-manufacturers/fixture.js";

const originalFetch = globalThis.fetch;
let requests;
let respond;
beforeEach(() => {
  requests = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return respond(String(input), init);
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const json = (data, init) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" }, ...init });

// The index is shared for 30 s, so each case reads it through a client of its own.
let cases = 0;
async function readIndex(response) {
  respond = () => response;
  const client = await import(`./iotStatusApi.js?index=${++cases}`);
  return client.fetchMakersMapIndex();
}

const VECTORS = [
  ["the API's worked example", VECTOR_HEX, VECTOR_RECORDS],
  ["two in one cell, one by the 180th meridian", SHARED_CELL_HEX, SHARED_CELL_RECORDS],
];
const e5 = (v) => Math.round(v * 1e5);

for (const [name, hex, records] of VECTORS) {
  test(`decodes and encodes byte for byte: ${name}`, () => {
    const bytes = hexToBytes(hex);
    assert.equal(bytes.length, 41);
    const d = decodeMakersMap(bytes);
    assert.equal(d.length, 3);
    assert.deepEqual([...d.lng], records.map((r) => e5(r.lng)));
    assert.deepEqual([...d.lat], records.map((r) => e5(r.lat)));
    assert.deepEqual([...d.maker], records.map((r) => r.maker));
    assert.deepEqual([...d.flags], records.map((r) => r.flags));
    assert.deepEqual(decodeMakersMap(bytes.buffer), d, "an ArrayBuffer decodes the same");
    assert.equal(Buffer.from(encodeMakersMap(records)).toString("hex"), hex);
  });

  test(`coordinates give back their res-12 cells: ${name}`, () => {
    const d = decodeMakersMap(hexToBytes(hex));
    records.forEach((r, i) => assert.equal(latLngToCell(d.lat[i] / 1e5, d.lng[i] / 1e5, 12), r.cell));
  });
}

test("the encoder sorts by cell, then by address in byte order", () => {
  const [a, b, c] = VECTOR_RECORDS;
  assert.equal(Buffer.from(encodeMakersMap([c, a, b])).toString("hex"), VECTOR_HEX);
  const [x, y] = SHARED_CELL_RECORDS;
  const d = decodeMakersMap(encodeMakersMap([{ ...x, address: "1a" }, { ...y, address: "1Z" }]));
  assert.deepEqual([...d.maker], [y.maker, x.maker], "uppercase sorts before lowercase");
});

test("rejects anything that is not a whole file", () => {
  const good = hexToBytes(VECTOR_HEX);
  const bad = (bytes) => assert.throws(() => decodeMakersMap(bytes), /Malformed manufacturer map file/);
  const edit = (i, v) => { const b = good.slice(); b[i] = v; return b; };
  bad(new Uint8Array(0));
  bad(good.slice(0, 7));
  bad(edit(3, 0x32)); // magic
  bad(good.slice(0, -1));
  bad(Uint8Array.from([...good, 0]));
  bad(edit(4, 2)); // N
  bad(edit(7, 0xff)); // a huge N
  bad(encodeMakersMap([{ cell: "a", lat: 0, lng: 180.00001, maker: 1, flags: 0 }]));
  bad(encodeMakersMap([{ cell: "a", lat: -90.00001, lng: 0, maker: 1, flags: 0 }]));
  assert.equal(decodeMakersMap(encodeMakersMap([])).length, 0, "an empty file is whole");
});

test("a delta that wraps int32 decodes", () => {
  // Valid coordinates never need one, so write it: 100, then a delta of 2^32 - 200, which is -200.
  const bytes = encodeMakersMap([{ cell: "a", lat: 0, lng: 0.001, maker: 1, flags: 0 }, { cell: "b", lat: 0, lng: -0.001, maker: 1, flags: 0 }]);
  assert.deepEqual([9, 11, 13, 15].map((i) => bytes[i]), [0x38, 0xff, 0xff, 0xff]);
  assert.deepEqual([...decodeMakersMap(bytes).lng], [100, -100]);
  // A running sum past 2^31 comes back out of range, never as a float.
  const over = encodeMakersMap([{ cell: "a", lat: 0, lng: 180, maker: 1, flags: 0 }, { cell: "b", lat: 0, lng: 0, maker: 1, flags: 0 }]);
  for (const [i, v] of [[9, 0xff], [11, 0xff], [13, 0xff], [15, 0x7f]]) over[i] = v;
  assert.throws(() => decodeMakersMap(over), /Malformed/);
});

test("the fixture build satisfies every sum in the contract", () => {
  for (const traffic of [undefined, null]) {
    const { index, bytes } = makeBuild({ traffic });
    assert.deepEqual(indexProblems(index, decodeMakersMap(bytes)), []);
  }
  const { index, bytes } = makeBuild();
  index.makers[0].located++;
  assert.notDeepEqual(indexProblems(index, decodeMakersMap(bytes)), [], "the check can fail");
});

test("index: a valid one is kept as sent and read past the browser's cache", async () => {
  const { index } = makeBuild();
  assert.deepEqual(await readIndex(json(index)), { published: true, ...index });
  assert.equal(requests[0].url, "https://api-iot.heliumtools.org/v1/iot/makers/map");
  assert.equal(requests[0].init.cache, "no-store");
});

test("index: tidies what it can", async () => {
  const { index } = makeBuild();
  const [first] = index.makers;
  index.makers = [{ ...first, name: " " }, { ...first, name: "again" }, { ...first, id: 0 }, { ...first, id: 65536 }, { id: 9, active: -4, located: "7" }];
  index.totals.unlocated = null;
  const got = await readIndex(json(index));
  assert.deepEqual(got.makers.map((m) => [m.id, m.name, m.active, m.located]), [[first.id, null, first.active, first.located], [9, null, 0, 0]]);
  assert.equal(got.totals.unlocated, 0);
});

test("index: without traffic data every withTraffic is null", async () => {
  for (const traffic of [null, { dataThrough: "yesterday", windowDays: 30 }, { dataThrough: "2026-12-23", windowDays: 0 }]) {
    const { index } = makeBuild();
    const got = await readIndex(json({ ...index, traffic }));
    assert.equal(got.traffic, null);
    for (const row of [got.totals, got.unresolved, ...got.makers]) assert.equal(row.withTraffic, null);
  }
});

test("index: unpublished, another format, malformed and failing", async () => {
  assert.deepEqual(await readIndex(json({ error: "Not found" }, { status: 404 })), { published: false });
  const { index } = makeBuild();
  await assert.rejects(readIndex(json({ ...index, format: 2 })), { code: "format", message: /format has changed/ });
  const malformed = [[], null, {}, { ...index, buildId: "" }, { ...index, day: "Dec 23" }, { ...index, totals: null }, { ...index, makers: {} }, { ...index, files: { active: [] } }, { ...index, files: { active: [{ count: 1 }] } }];
  for (const data of malformed) await assert.rejects(readIndex(json(data)), /Malformed manufacturer map index/);
  await assert.rejects(readIndex(json({ error: "x" }, { status: 503, headers: { "Content-Type": "application/json" } })), { status: 503 });
});

test("a file URL must be a manufacturer map file on the API's origin", () => {
  assert.equal(makersMapFileUrl("/v1/iot/makers/map/b1/active.bin"), "https://api-iot.heliumtools.org/v1/iot/makers/map/b1/active.bin");
  for (const bad of ["https://example.com/v1/iot/makers/map/b/active.bin", "//example.com/v1/iot/makers/map/b", "/v1/gateways/x", "/v1/iot/makers/map/../../../x"]) {
    assert.throws(() => makersMapFileUrl(bad), /Unexpected manufacturer map file location/);
  }
});

test("a file that arrives still gzipped is unpacked", async () => {
  respond = () => new Response(gzipSync(hexToBytes(VECTOR_HEX)));
  const d = await fetchMakersMapFile("/v1/iot/makers/map/gzipped/active.bin");
  assert.deepEqual(d, decodeMakersMap(hexToBytes(VECTOR_HEX)));
});

test("a file is asked for again after a network failure, never after a 4xx or a bad body", async () => {
  let n = 0;
  respond = () => {
    if (n++ === 0) throw new TypeError("Failed to fetch");
    return new Response(hexToBytes(VECTOR_HEX));
  };
  assert.equal((await fetchMakersMapFile("/v1/iot/makers/map/flaky/active.bin")).length, 3);
  assert.equal(requests.length, 2);

  requests = [];
  respond = () => json({}, { status: 404 });
  await assert.rejects(fetchMakersMapFile("/v1/iot/makers/map/gone/active.bin"), { name: "ApiError", status: 404 });
  respond = () => new Response("not a map");
  await assert.rejects(fetchMakersMapFile("/v1/iot/makers/map/bad/active.bin"), /Malformed/);
  assert.equal(requests.length, 2);
});

test("hex rows keep active Hotspots only", async () => {
  const { hexRows } = makeBuild();
  const [cell, rows] = Object.entries(hexRows).find(([, r]) => r.length === 3);
  respond = () => json([...rows, { ...rows[0], address: "off", status: 1 }, { ...rows[0], address: null }]);
  const got = await fetchHexGateways(cell);
  assert.equal(requests[0].url, `https://api-iot.heliumtools.org/v1/gateways/hex/${cell}`);
  assert.equal(requests[0].init.cache, "no-cache");
  assert.equal(got.truncated, false);
  assert.deepEqual(got.rows.map((r) => r.address), rows.map((r) => r.address));
  assert.deepEqual(got.rows[2], { address: rows[2].address, name: rows[2].name, makerId: 5, makerName: "Linxdot", dataOnly: true, gainDbi: 4, elevationM: 6 });
});

test("hex rows: no maker is 0, no antenna is null, a full page is flagged", async () => {
  const row = { address: "a", name: "A", status: 0, maker: null, antenna: null };
  respond = () => json([row]);
  assert.deepEqual((await fetchHexGateways("bare")).rows, [{ address: "a", name: "A", makerId: 0, makerName: null, dataOnly: false, gainDbi: null, elevationM: null }]);
  respond = () => json(Array.from({ length: 1000 }, () => row));
  assert.equal((await fetchHexGateways("full")).truncated, true);
  respond = () => json([...Array.from({ length: 999 }, () => row), { ...row, status: 1 }]);
  assert.equal((await fetchHexGateways("every-active-one")).truncated, false);
  respond = () => json({ rows: [] });
  await assert.rejects(fetchHexGateways("odd"), /Malformed Hotspot list/);
});

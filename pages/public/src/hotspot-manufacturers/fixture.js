// Fixtures for the manufacturer map: the encoder that mirrors the API's file
// format (decoded by decodeMakersMap in lib/iotStatusApi.js), a small synthetic
// build and a check of the index's sums. For tests and scripts/tool-previews
// only: page code never imports this file.
import { cellToLatLng, latLngToCell } from "h3-js";

// ---- the file format ----

/** The res-12 cell of a coordinate and the cell's center as the API stores it (rounded to 1e-6). */
export function snapToCell(lat, lng) {
  const cell = latLngToCell(lat, lng, 12);
  const [clat, clng] = cellToLatLng(cell);
  return { cell, lat: Math.round(clat * 1e6) / 1e6, lng: Math.round(clng * 1e6) / 1e6 };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Encode [{ lat, lng, maker, flags, address?, cell? }] (degrees) as the API
 * does: sorted by res-12 cell string, then address in byte order.
 */
export function encodeMakersMap(records) {
  const sorted = records
    .map((r) => ({ ...r, cell: r.cell ?? latLngToCell(r.lat, r.lng, 12), address: r.address ?? "" }))
    .sort((a, b) => cmp(a.cell, b.cell) || cmp(a.address, b.address));
  const n = sorted.length;
  const out = new Uint8Array(8 + 11 * n);
  out.set([0x48, 0x4d, 0x4d, 0x31]); // "HMM1"
  new DataView(out.buffer).setUint32(4, n, true);
  const deltas = (key, at) => {
    let prev = 0;
    sorted.forEach((r, i) => {
      const v = Math.round(r[key] * 1e5);
      const d = (v - prev) | 0;
      prev = v;
      for (let plane = 0; plane < 4; plane++) out[at + plane * n + i] = (d >>> (8 * plane)) & 255;
    });
  };
  deltas("lng", 8);
  deltas("lat", 8 + 4 * n);
  sorted.forEach((r, i) => {
    out[8 + 8 * n + i] = r.maker & 255;
    out[8 + 9 * n + i] = r.maker >>> 8;
    out[8 + 10 * n + i] = r.flags;
  });
  return out;
}

/** The worked example in the API's docs: three records, 41 bytes. */
export const VECTOR_HEX = "484d4d31030000006e0ea61300a68f0057ff00016e028e1f00323e008e0000ff022c00000100020103";
export const VECTOR_RECORDS = [
  { cell: "8c2a107289061ff", lat: 40.71278, lng: -74.00594, maker: 2, flags: 2 },
  { cell: "8c2a107289069ff", lat: 40.7128, lng: -74.0058, maker: 300, flags: 1 },
  { cell: "8cbe0e35cbad1ff", lat: -33.86882, lng: 151.2093, maker: 0, flags: 3 },
];

/** A second one: two records in one cell, and one close to the 180th meridian. */
export const SHARED_CELL_HEX = "484d4d3103000000cb00cbcd0079ff0010ff00017f00f59800b84e00950000ff022c00000100020100";
export const SHARED_CELL_RECORDS = [
  { cell: "8c195da49a251ff", lat: 51.50847, lng: -0.12853, maker: 2, flags: 2 },
  { cell: "8c195da49a251ff", lat: 51.50847, lng: -0.12853, maker: 300, flags: 1 },
  { cell: "8c9b41b2b02b7ff", lat: -18.14156, lng: 178.44118, maker: 0, flags: 0 },
];

export const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));

// ---- a build ----

/** Manufacturers as GET /v1/iot/makers listed them on Dec 24, 2026: the seven with a color of their own and the collection folded into one of them, then some others, the two that make up Helium Inc among them. */
export const MAKERS = [
  { id: 1, collection: "ACe5VywkVxwcx32eUL5cwKjZ58xAbUhWYo6tx4MpfKsV", name: "SenseCAP" },
  { id: 2, collection: "3hCnRKCDDwjrjT9xSKnUf6wQW1k5CwiHwVs57Syh4LPc", name: "Bobcat" },
  { id: 3, collection: "8ckXtbcXATAwk5kz4aMBaxWreyHZ26pHtLkNhzE9NPMz", name: "CalChip Connect" },
  { id: 4, collection: "FC2daoG1bnBPHGBypxPLb8hU8dtQdx7cYYsU9RR4eYmf", name: "RAKwireless" },
  { id: 6, collection: "9BE9a2QhgYcX14yvo7UJhR1p9uyxFTQckjtrCMpjmPoW", name: "Heltec Automation" },
  { id: 7, collection: "8pdh3u21xeH8ckcr6UJ8aUcUMQN3TxNao6REE4247B5d", name: "PantherX" },
  { id: 11, collection: "Ds6X17RFTwg9DjPZgcg1FTCsrBpH42tqHpjrAzrUq3mq", name: "Browan/MerryIoT" },
  { id: 13, collection: "4AXVcPkJ2ihztrJaYmaBPw6vZvQtnhog48us4gApwoh8", name: "Nebra Ltd" },
  { id: 5, collection: "HLAXbtQBhg3SqhhA1RKi3xYfUcXFSRgkPgsthCY5mNbS", name: "Linxdot" },
  { id: 9, collection: "8ajV5vxmLSq7gj43DyAxPQ1TUSHZjHGmhASPg7z32rtB", name: "Mimiq" },
  { id: 18, collection: "6A3cDb6VNr2y4eThxsD6aidVV4pz3Uj3yehRbGN6btdB", name: "Kerlink" },
  { id: 17, collection: "DPQoDabxRpSkEghEzABHgGnrsE28jsLJPPndnMJPcqub", name: "Helium Inc" },
  { id: 20, collection: "9MaWh59en5ibhtKnF66ti57bEy8TAMjqrP2fYg9LqPuL", name: "Migrated Helium Hotspot" },
  { id: 35, collection: "GQ8CN2jaNaBfqddfJoSTmT5VhrbhezbjvaFb7etVfjsj", name: "DATAONLY" },
];

/**
 * One build from [{ address, name, lat, lng, maker, dataOnly, delivered,
 * gainDbi, elevationM }]. `lat: null` is a Hotspot with no asserted location
 * and 0, 0 one asserted at null island: counted, not drawn. Returns
 *   index    the API's index, its counts taken from the Hotspots
 *   bytes    the decoded file
 *   hexRows  res-12 cell -> that cell's rows as GET /v1/gateways/hex/{h3} sends them
 * `traffic: null` builds what the API publishes when the traffic join failed.
 */
export function makeBuild({
  hotspots = HOTSPOTS,
  makers = MAKERS,
  buildId = "fixture-1",
  day = "2026-12-23",
  traffic = { dataThrough: "2026-12-23", windowDays: 30 },
  noRecord = 2,
} = {}) {
  const zero = () => ({ active: 0, located: 0, dataOnly: 0, withTraffic: traffic ? 0 : null });
  const byMaker = new Map(makers.map((m) => [m.id, zero()]));
  const unresolved = zero();
  const totals = { active: hotspots.length + noRecord, known: hotspots.length, located: 0, unlocated: 0, nullIsland: 0, noRecord, dataOnly: 0, withTraffic: traffic ? 0 : null };
  const records = [];
  const hexRows = {};
  for (const h of hotspots) {
    const own = byMaker.get(h.maker) ?? unresolved;
    own.active++;
    if (h.lat == null) {
      totals.unlocated++;
      continue;
    }
    if (h.lat === 0 && h.lng === 0) {
      totals.nullIsland++;
      continue;
    }
    const at = snapToCell(h.lat, h.lng);
    const delivered = !!(traffic && h.delivered);
    for (const c of [own, totals]) {
      c.located++;
      if (h.dataOnly) c.dataOnly++;
      if (delivered) c.withTraffic++;
    }
    records.push({ ...at, address: h.address, maker: byMaker.has(h.maker) ? h.maker : 0, flags: (h.dataOnly ? 1 : 0) | (delivered ? 2 : 0) });
    (hexRows[at.cell] ??= []).push(apiRow(h, at, makers));
  }
  const bytes = encodeMakersMap(records);
  const index = {
    format: 1,
    buildId,
    builtAt: "2026-12-24T01:52:10.000Z",
    day,
    livenessDataThrough: "2026-12-24T00:00:00.100Z",
    traffic,
    totals,
    makers: makers
      .map((m) => ({ ...m, ...byMaker.get(m.id) }))
      .filter((m) => m.active > 0)
      .sort((a, b) => b.active - a.active || a.id - b.id),
    unresolved,
    files: { active: [{ url: `/v1/iot/makers/map/${buildId}/active.bin`, count: records.length, bytes: bytes.length }] },
  };
  return { index, bytes, hexRows };
}

/** A Hotspot as the API's gateway routes send it. */
function apiRow(h, at, makers) {
  return {
    address: h.address,
    name: h.name,
    capabilities: { iot: true, fullHotspot: !h.dataOnly },
    status: 0,
    statusString: "active",
    recent: {},
    location: { hex: at.cell, lat: at.lat, lng: at.lng },
    antenna: h.gainDbi == null && h.elevationM == null ? null : { gainDbi: h.gainDbi, elevationM: h.elevationM, readAt: "2026-12-24T04:07:18.000Z" },
    maker: makers.find((m) => m.id === h.maker) ?? null,
  };
}

/**
 * Every sum the API guarantees, checked over an index and its decoded records.
 * Returns the ones that fail, in words ([] = all hold).
 */
export function indexProblems(index, records) {
  const problems = [];
  const same = (what, a, b) => a !== b && problems.push(`${what}: ${a} is not ${b}`);
  const { totals, makers, unresolved, traffic } = index;
  const sum = (key) => makers.reduce((n, m) => n + m[key], unresolved[key]);
  same("known = located + nullIsland + unlocated", totals.known, totals.located + totals.nullIsland + totals.unlocated);
  same("noRecord = max(0, active - known)", totals.noRecord, Math.max(0, totals.active - totals.known));
  same("active over manufacturers = known", sum("active"), totals.known);
  for (const key of ["located", "dataOnly", ...(traffic ? ["withTraffic"] : [])]) same(`${key} over manufacturers`, sum(key), totals[key]);
  if (!traffic) {
    for (const row of [totals, unresolved, ...makers]) same("withTraffic without traffic data", row.withTraffic, null);
  }
  same("dots in the files", index.files.active.reduce((n, f) => n + f.count, 0), totals.located);
  same("bytes in the files", index.files.active.reduce((n, f) => n + f.bytes, 0), 8 * index.files.active.length + 11 * totals.located);
  makers.forEach((m, i) => {
    if (m.active <= 0) problems.push(`manufacturer ${m.id} is listed with nothing active`);
    const prev = makers[i - 1];
    if (prev && (prev.active < m.active || (prev.active === m.active && prev.id > m.id))) problems.push(`manufacturer ${m.id} is out of order`);
  });
  // The records themselves, per manufacturer.
  same("records", records.length, totals.located);
  const seen = new Map([[0, [0, 0, 0]], ...makers.map((m) => [m.id, [0, 0, 0]])]);
  for (let i = 0; i < records.length; i++) {
    const c = seen.get(records.maker[i]);
    if (!c) {
      problems.push(`record ${i} names manufacturer ${records.maker[i]}, which the index does not list`);
      break;
    }
    c[0]++;
    c[1] += records.flags[i] & 1;
    c[2] += (records.flags[i] >> 1) & 1;
  }
  for (const [id, [located, dataOnly, delivered]] of seen) {
    const row = id ? makers.find((m) => m.id === id) : unresolved;
    same(`manufacturer ${id} located`, located, row.located);
    same(`manufacturer ${id} dataOnly`, dataOnly, row.dataOnly);
    same(`manufacturer ${id} withTraffic`, delivered, row.withTraffic ?? 0);
  }
  return problems;
}

// ---- a small network, written by hand ----

const NAMES = ["Amber Oak Finch", "Brave Tin Otter", "Calm Fern Heron", "Dusty Plum Lynx", "Early Moss Crane", "Fancy Slate Mole"];
const at = (lat, lng, maker, dataOnly, delivered, extra) => ({ lat, lng, maker, dataOnly: !!dataOnly, delivered: !!delivered, gainDbi: 4, elevationM: 6, ...extra });
const LONDON = [51.508468, -0.128533];
const PARIS = [48.8566, 2.3522];
const ROME = [41.8902, 12.4922];
const LISBON = [38.7223, -9.1393];

/**
 * All seven colored manufacturers, four small ones, DATAONLY and no maker; both
 * collections of RAKwireless in one cell in Rome and both of Helium Inc in one in
 * Lisbon; shared cells in London and Paris too; both sides of the 180th meridian; all four
 * flag pairs; one unlocated Hotspot and one at null island.
 */
export const HOTSPOTS = [
  at(...LONDON, 2, 0, 1),
  at(...LONDON, 1, 0, 0),
  at(...LONDON, 5, 1, 1),
  at(51.5155, -0.0922, 2, 0, 1),
  at(51.4975, -0.1357, 3, 0, 1),
  at(51.5033, -0.1196, 4, 0, 0),
  at(...PARIS, 2, 0, 1),
  at(...PARIS, 13, 0, 1, { gainDbi: null }),
  at(48.8606, 2.3376, 11, 0, 0, { elevationM: 0 }),
  at(48.8738, 2.295, 6, 1, 0),
  at(52.52, 13.405, 7, 0, 1),
  at(52.5163, 13.3777, 2, 0, 0),
  at(40.7128, -74.006, 1, 0, 1),
  at(40.7484, -73.9857, 2, 0, 1),
  at(40.758, -73.9855, 9, 0, 1),
  at(34.0522, -118.2437, 1, 0, 1),
  at(37.7749, -122.4194, 3, 0, 0),
  at(41.8781, -87.6298, 4, 0, 1),
  at(-23.5505, -46.6333, 18, 0, 1),
  at(-22.9068, -43.1729, 35, 1, 1),
  at(-33.8688, 151.2093, 2, 0, 1),
  at(35.6762, 139.6503, 1, 0, 0),
  at(1.3521, 103.8198, 35, 1, 0),
  at(-18.1416, 178.4419, 2, 0, 1),
  at(-16.8, 179.95, 1, 0, 1),
  at(-16.8, -179.95, 13, 0, 1),
  at(-13.8333, -171.7667, 0, 0, 0, { gainDbi: null, elevationM: null }),
  at(28.6139, 77.209, 0, 1, 1),
  at(-1.2921, 36.8219, 5, 0, 1),
  at(64.1466, -21.9426, 3, 0, 1),
  at(null, null, 2, 0, 0),
  at(0, 0, 1, 0, 0),
  at(...ROME, 3, 0, 1),
  at(...ROME, 4, 0, 0),
  at(...LISBON, 20, 1, 1),
  at(...LISBON, 17, 0, 0),
  at(38.7369, -9.1427, 20, 0, 0),
].map((h, i) => ({ address: `11fixture${String(i).padStart(3, "0")}`, name: NAMES[i % NAMES.length], ...h }));

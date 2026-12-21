import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAKER_TAIL_COLOR,
  MAKER_UNKNOWN_COLOR,
  PALETTE,
  UNKNOWN_MAKER,
  SLIDER_MAX,
  assignHotspotIds,
  boundsOf,
  buildMakerRows,
  buildMakerScene,
  buildOuiRows,
  buildScene,
  clampRange,
  countShown,
  fmtWindow,
  groupHits,
  hasMakerData,
  hitsNear,
  inRange,
  isShown,
  makerLookup,
  makerName,
  ouiLabel,
  radiusFor,
  rangeLabel,
  readMakerUrlState,
  readUrlState,
  sceneSizes,
  showTrafficError,
  shownHits,
  sliderToThreshold,
  thresholdToSlider,
  topDotAt,
  writeUrlState,
} from "./data.js";

const w = (d1, d7, d30) => ({ "1d": d1, "7d": d7, "30d": d30 });
const INDEX = {
  ouis: [
    { oui: 44, hotspots: w(1, 2, 3), packets: w(10, 70, 300) },
    { oui: 12, hotspots: w(5, 8, 9), packets: w(100, 700, 3000) },
    { oui: 492, hotspots: w(0, 1, 1), packets: w(0, 5, 300) },
  ],
};
const NAMES = new Map([[12, "LoneStar Tracking"], [492, "LoneStar Tracking"]]);
const point = (address, lng, lat, p1, p7, p30) => ({ address, lng, lat, p1, p7, p30 });

function fixture() {
  const rows = buildOuiRows(INDEX, NAMES);
  const registry = new Map();
  const layers = new Map();
  const add = (oui, points) => layers.set(oui, { points, ids: assignHotspotIds(points, registry) });
  add(12, [point("a", 0, 0, 5, 50, 500), point("b", 10, 10, 0, 0, 20), point("c", 0, 0, 1, 2, 3)]);
  add(44, [point("a", 0, 0, 0, 9, 90), point("d", -20, 5, 2, 4, 8)]);
  add(492, []);
  return { rows, layers, scratch: { seen: new Uint32Array(registry.size), epoch: 0 } };
}

test("operators are ordered by 30-day packets, ties by OUI, and colored by that rank", () => {
  const rows = buildOuiRows(INDEX, NAMES);
  assert.deepEqual(rows.map((r) => r.oui), [12, 44, 492]);
  assert.deepEqual(rows.map((r) => r.color), PALETTE.slice(0, 3));
  assert.deepEqual(rows[0].rgb, [0xe7, 0x40, 0x40]);
  assert.deepEqual(rows.map((r) => r.rank), [0, 1, 2]);
});

test("an operator is named from the well-known list and keeps its OUI number", () => {
  const rows = buildOuiRows(INDEX, NAMES);
  assert.deepEqual(rows.map((r) => r.name), ["LoneStar Tracking", null, "LoneStar Tracking"]);
  assert.equal(ouiLabel(rows[0]), "LoneStar Tracking (OUI 12)");
  assert.equal(ouiLabel(rows[1]), "OUI 44");
  assert.ok(rows[0].search.includes("lonestar") && rows[0].search.includes("oui 12"));
});

test("without the well-known list every operator reads by OUI number", () => {
  assert.deepEqual(buildOuiRows(INDEX, null).map((r) => r.name), [null, null, null]);
});

test("an open range has no upper bound", () => {
  assert.equal(inRange(5000, 10, 100, true), true);
  assert.equal(inRange(5000, 10, 100, false), false);
  assert.equal(inRange(9, 10, 100, true), false);
});

test("the slider is a log scale from 1 to the busiest count", () => {
  const max = 7_902_167;
  assert.equal(sliderToThreshold(0, max), 1);
  assert.equal(sliderToThreshold(SLIDER_MAX, max), max);
  assert.equal(thresholdToSlider(1, max), 0);
  assert.equal(thresholdToSlider(max, max), SLIDER_MAX);
  for (const t of [10, 1000, 250_000]) {
    const back = sliderToThreshold(thresholdToSlider(t, max), max);
    assert.ok(Math.abs(back - t) / t < 0.02, `${t} came back as ${back}`);
  }
  assert.equal(thresholdToSlider(5, 1), 0);
});

test("a stored range is fitted to the window's maximum", () => {
  assert.deepEqual(clampRange({ lo: 1, hi: 1, open: true }, 500), { lo: 1, hi: 500, open: true });
  assert.deepEqual(clampRange({ lo: 900, hi: 2000, open: false }, 500), { lo: 500, hi: 500, open: true });
  assert.deepEqual(clampRange({ lo: 10, hi: 5, open: false }, 500), { lo: 10, hi: 10, open: false });
  assert.deepEqual(clampRange({ lo: 0, hi: 40, open: false }, 500), { lo: 1, hi: 40, open: false });
});

test("the range reads in plain words", () => {
  assert.equal(rangeLabel({ lo: 1, hi: 9, open: true }), "any number of packets");
  assert.equal(rangeLabel({ lo: 1000, hi: 9, open: true }), "at least 1,000 packets");
  assert.equal(rangeLabel({ lo: 1000, hi: 50000, open: false }), "1,000 to 50,000 packets");
});

test("dot radius follows the log of the packet count between its stops", () => {
  assert.equal(radiusFor(0), 2.5);
  assert.equal(radiusFor(1), 2.5);
  assert.equal(radiusFor(100), 4);
  assert.equal(radiusFor(10_000), 7);
  assert.equal(radiusFor(1_000_000), 11);
  assert.equal(radiusFor(50_000_000), 11);
  assert.ok(radiusFor(1000) > 4 && radiusFor(1000) < 7);
});

test("shown counts: per operator in range, unique Hotspots across the enabled ones", () => {
  const { rows, layers, scratch } = fixture();
  const all = new Set([12, 44, 492]);
  const full = countShown({ rows, layers, enabled: all, win: "30d", range: { lo: 1, hi: 1, open: true }, scratch });
  assert.deepEqual(full.perOui.get(12), { pass: 3, passPackets: 523, loaded: true });
  assert.deepEqual(full.perOui.get(44), { pass: 2, passPackets: 98, loaded: true });
  // "a" delivers for both operators and counts once.
  assert.equal(full.unique, 4);
  assert.equal(full.packets, 621);

  // The same scratch is reused: a fresh epoch, not stale marks.
  const day = countShown({ rows, layers, enabled: new Set([12]), win: "1d", range: { lo: 1, hi: 1, open: true }, scratch });
  assert.equal(day.unique, 2); // "b" delivered nothing that day
  assert.equal(day.packets, 6);
  assert.equal(day.perOui.get(44).pass, 1, "a switched-off operator still gets its own counts");

  const ranged = countShown({ rows, layers, enabled: all, win: "30d", range: { lo: 10, hi: 100, open: false }, scratch });
  assert.equal(ranged.unique, 2); // b (20) and a via OUI 44 (90)
  assert.equal(ranged.packets, 110);
});

test("an operator whose file hasn't arrived reads as not loaded", () => {
  const { rows, scratch } = fixture();
  const counts = countShown({ rows, layers: new Map(), enabled: new Set([12]), win: "30d", range: { lo: 1, hi: 1, open: true }, scratch });
  assert.deepEqual(counts.perOui.get(12), { pass: 0, passPackets: 0, loaded: false });
});

test("bounds cover the given operators' points", () => {
  const { layers } = fixture();
  assert.deepEqual(boundsOf(layers, [12, 44]), [-20, 0, 10, 10]);
  assert.deepEqual(boundsOf(layers, [44]), [-20, 0, 0, 5]);
  assert.equal(boundsOf(layers, [492]), null);
});

// 10 px per degree, north up.
const project = ([lng, lat]) => [lng * 10, -lat * 10];
const unproject = ([x, y]) => [x / 10, -y / 10];
const ANY = { lo: 1, hi: 1, open: true };

// The fixture as the map draws it: OUI 12 first (more Hotspots), OUI 44 on top.
function drawn(filters = {}) {
  const { rows, layers } = fixture();
  const scene = buildScene(rows, layers, 184);
  const { radius, lineWidth } = sceneSizes(scene, { enabled: new Set([12, 44]), win: "30d", range: ANY, ...filters });
  return { layers, scene, radius, lineWidth };
}
const label = (h) => `${h.oui}:${h.point.address}`;

test("the scene is every loaded dot in draw order, colored by operator", () => {
  const { rows, layers } = fixture();
  const scene = buildScene(rows, layers, 184);
  assert.equal(scene.length, 5);
  assert.deepEqual(scene.points.map((p) => p.address), ["a", "b", "c", "a", "d"]);
  assert.deepEqual([...scene.positions], [0, 0, 10, 10, 0, 0, 0, 0, -20, 5]);
  // OUI 492 has no located Hotspots, so it has no place in the scene.
  assert.deepEqual(scene.rows.map((r) => r.oui), [12, 44]);
  assert.deepEqual([...scene.rowIndex], [0, 0, 0, 1, 1]);
  assert.deepEqual([...scene.colors.slice(0, 4)], [...rows[0].rgb, 184]);
  assert.deepEqual([...scene.colors.slice(12, 16)], [...rows[1].rgb, 184]);
  // An operator whose file hasn't arrived is simply not there yet.
  assert.equal(buildScene(rows, new Map([[44, layers.get(44)]]), 184).length, 2);
  assert.equal(buildScene(rows, new Map()).length, 0);
});

test("a dot the filters hide has no radius and no outline", () => {
  const sized = (filters) => {
    const { radius, lineWidth } = drawn(filters);
    assert.deepEqual([...lineWidth].map((w) => w > 0), [...radius].map((r) => r > 0), "outline and radius go together");
    return [...radius].map((r) => +r.toFixed(2));
  };
  assert.deepEqual(sized(), [500, 20, 3, 90, 8].map((p) => +radiusFor(p).toFixed(2)));
  // No packets in the window, operator switched off, outside the range.
  assert.deepEqual(sized({ win: "1d" }).map((r) => r > 0), [true, false, true, false, true]);
  assert.deepEqual(sized({ enabled: new Set([44]) }).map((r) => r > 0), [false, false, false, true, true]);
  assert.deepEqual(sized({ range: { lo: 10, hi: 100, open: false } }).map((r) => r > 0), [false, true, false, true, false]);
});

test("hovering names the dot drawn on top", () => {
  const top = (x, y, filters) => {
    const { scene, radius } = drawn(filters);
    const i = topDotAt(scene, radius, { x, y, project, unproject });
    return i < 0 ? null : label({ oui: scene.rows[scene.rowIndex[i]].oui, point: scene.points[i] });
  };
  // Three dots share (0, 0): OUI 44's is drawn last, so it is on top.
  assert.equal(top(0, 0), "44:a");
  assert.equal(top(0, 0, { enabled: new Set([12]) }), "12:c");
  assert.equal(top(0, 0, { enabled: new Set([12]), range: { lo: 100, hi: 1, open: true } }), "12:a");
  assert.equal(top(50, -50), null, "empty map");
  // "b" is a 20-packet dot (~3.5 px) at (100, -100): the pointer has to be on it, with no click pad.
  assert.equal(top(103, -100), "12:b");
  assert.equal(top(106, -100), null);
  assert.equal(top(100, -100, { win: "7d" }), null, "no packets in that window, no dot");
});

test("a click lists every shown dot under it, across operators", () => {
  const at = (x, y, filters) => {
    const { scene, radius } = drawn(filters);
    return hitsNear(scene, radius, { x, y, project, unproject });
  };

  const stack = at(0, 0);
  assert.deepEqual(stack.map(label), ["12:a", "12:c", "44:a"], "in draw order");
  assert.equal(at(50, -50).length, 0, "empty map");
  // "b" has a 20-packet dot (~3.5 px) at (100, -100): 9 px away is within the click pad, 12 is not.
  assert.equal(at(109, -100).length, 1);
  assert.equal(at(112, -100).length, 0);
  // Switched-off operators and out-of-range dots can't be clicked.
  assert.deepEqual(at(0, 0, { enabled: new Set([44]) }).map((h) => h.oui), [44]);
  assert.deepEqual(at(0, 0, { range: { lo: 100, hi: 1, open: true } }).map((h) => h.point.address), ["a"]);
  assert.equal(at(100, -100, { win: "7d" }).length, 0, "no packets in that window, no dot");
});

test("clicked dots group into one row per Hotspot, busiest first", () => {
  const { layers, scene, radius } = drawn();
  const hits = hitsNear(scene, radius, { x: 0, y: 0, project, unproject });
  const { rows, sameSpot } = groupHits(hits, "30d");
  assert.equal(sameSpot, true);
  assert.deepEqual(rows.map((r) => [r.address, r.total]), [["a", 590], ["c", 3]]);
  assert.deepEqual(rows[0].per, [{ oui: 12, packets: 500 }, { oui: 44, packets: 90 }]);
  // The same dots read in another window.
  assert.deepEqual(groupHits(hits, "7d").rows[0].per, [{ oui: 12, packets: 50 }, { oui: 44, packets: 9 }]);
  const spread = groupHits([...hits, { oui: 12, point: layers.get(12).points[1] }], "30d");
  assert.equal(spread.sameSpot, false);
});

test("a clicked spot lists only the dots the current filters still show", () => {
  const { layers, scene, radius } = drawn();
  const any = ANY;
  const all = new Set([12, 44]);
  const hits = hitsNear(scene, radius, { x: 0, y: 0, project, unproject });
  const left = (filters) => shownHits(hits, { enabled: all, win: "30d", range: any, ...filters }).map((h) => `${h.oui}:${h.point.address}`).sort();

  assert.deepEqual(left({}), ["12:a", "12:c", "44:a"]);
  // "a" delivered nothing for OUI 44 that day: it leaves the list, not a zero row.
  assert.deepEqual(left({ win: "1d" }), ["12:a", "12:c"]);
  assert.deepEqual(groupHits(shownHits(hits, { enabled: all, win: "1d", range: any }), "1d").rows.map((r) => [r.address, r.total]), [["a", 5], ["c", 1]]);
  // A switched-off operator and an out-of-range dot go too.
  assert.deepEqual(left({ enabled: new Set([44]) }), ["44:a"]);
  assert.deepEqual(left({ range: { lo: 100, hi: 1, open: true } }), ["12:a"]);
  assert.deepEqual(left({ range: { lo: 4, hi: 100, open: false } }), ["44:a"]);
  // Every operator off: nothing is left, so there is no card.
  assert.deepEqual(left({ enabled: new Set() }), []);

  const dot = layers.get(12).points[1]; // 20 packets in 30d, none in 7d
  assert.equal(isShown(dot, "30d", any), true);
  assert.equal(isShown(dot, "7d", any), false);
  assert.equal(isShown(dot, "30d", { lo: 21, hi: 1, open: true }), false);
});

test("URL filters round-trip and fall back to defaults", () => {
  const read = (qs) => readUrlState(new URLSearchParams(qs));
  assert.deepEqual(read(""), { win: "30d", ouis: null, min: null, max: null });
  assert.deepEqual(read("window=7d&ouis=12,492,12&min=100&max=5000"), { win: "7d", ouis: [12, 492], min: 100, max: 5000 });
  assert.deepEqual(read("window=2y&ouis=abc,-4&min=-3&max=1e9"), { win: "30d", ouis: null, min: null, max: null });
  assert.deepEqual(read("ouis=none").ouis, []);

  const allOuis = [12, 44, 492];
  const open = { lo: 1, hi: 900, open: true };
  assert.equal(writeUrlState({ win: "30d", enabled: new Set(allOuis), allOuis, range: open }), "");
  assert.equal(
    writeUrlState({ win: "7d", enabled: new Set([492, 12]), allOuis, range: { lo: 100, hi: 5000, open: false } }),
    "window=7d&ouis=12,492&min=100&max=5000",
  );
  assert.equal(writeUrlState({ win: "30d", enabled: new Set(), allOuis, range: open }), "ouis=none");
});

test("a window reads as one day or a span, in UTC", () => {
  assert.equal(fmtWindow({ start: "2026-11-09", end: "2026-11-09" }), "Nov 9");
  assert.equal(fmtWindow({ start: "2026-10-11", end: "2026-11-09" }), "Oct 11 to Nov 9");
});

// ---- makers ----

const MAKER_INDEX = {
  ...INDEX,
  makers: [
    { id: 9, name: null, collection: "Coll9", hotspots: w(0, 1, 1), packets: w(0, 1, 1) },
    { id: 3, name: "Bobcat", collection: "Coll3", hotspots: w(1, 3, 3), packets: w(5, 59, 590) },
    { id: 7, name: "DATAONLY", collection: "Coll7", hotspots: w(0, 0, 1), packets: w(0, 0, 20) },
  ],
  makersUnresolved: { hotspots: w(2, 2, 2), packets: w(3, 6, 11) },
};
const made = (maker, ...args) => ({ ...point(...args), maker });

// The operator fixture again, with makers: "a" is a Bobcat on both operators,
// "b" data-only, "c" unresolved (0), and "d" carries an id the index doesn't
// list (a file from the build beside it), which reads as unknown.
function makerFixture() {
  const rows = buildOuiRows(INDEX, NAMES);
  const makerRows = buildMakerRows(MAKER_INDEX);
  const registry = new Map();
  const layers = new Map();
  const add = (oui, points) => layers.set(oui, { points, ids: assignHotspotIds(points, registry) });
  add(12, [made(3, "a", 0, 0, 5, 50, 500), made(7, "b", 10, 10, 0, 0, 20), made(0, "c", 0, 0, 1, 2, 3)]);
  add(44, [made(3, "a", 0, 0, 0, 9, 90), made(42, "d", -20, 5, 2, 4, 8)]);
  add(492, []);
  return { rows, makerRows, layers, scratch: { seen: new Uint32Array(registry.size), epoch: 0 } };
}

test("makers are ordered by 30-day Hotspots, ties by id, then one Unknown row", () => {
  const rows = buildMakerRows(MAKER_INDEX);
  assert.deepEqual(rows.map((r) => r.id), [3, 7, 9, UNKNOWN_MAKER]);
  assert.deepEqual(rows.map((r) => r.rank), [0, 1, 2, 3]);
  assert.deepEqual(rows.map((r) => r.color), [...PALETTE.slice(0, 3), MAKER_UNKNOWN_COLOR]);
  assert.deepEqual(rows[0].rgb, [0xe7, 0x40, 0x40]);
  // The Unknown row's counts are what no maker row holds.
  assert.deepEqual(rows[3].hotspots, w(2, 2, 2));
  assert.deepEqual(rows[3].packets, w(3, 6, 11));
  assert.equal(rows[3].collection, null);
});

test("a maker reads by its collection's name, with data-only and unnamed ones spelled out", () => {
  const rows = buildMakerRows(MAKER_INDEX);
  assert.deepEqual(rows.map((r) => r.name), ["Bobcat", "Data-only Hotspots", "Unnamed collection", "Unknown manufacturer"]);
  assert.equal(makerName({ id: 5, name: "SenseCAP" }), "SenseCAP");
  assert.ok(rows[1].search.includes("data-only") && rows[1].search.includes("dataonly"));
  assert.ok(rows.every((r) => !/undefined|NaN/.test(`${r.name} ${r.search}`)));
});

test("makers past the 19th share one gray rather than cycling the palette", () => {
  const makers = Array.from({ length: 22 }, (_, i) => ({ id: i + 1, name: `M${i + 1}`, collection: `C${i + 1}`, hotspots: w(0, 0, 100 - i), packets: w(0, 0, 1) }));
  const rows = buildMakerRows({ makers, makersUnresolved: { hotspots: w(0, 0, 0), packets: w(0, 0, 0) } });
  assert.deepEqual(rows.slice(0, 19).map((r) => r.color), PALETTE.slice(0, 19));
  assert.deepEqual(rows.slice(19, 22).map((r) => r.color), [MAKER_TAIL_COLOR, MAKER_TAIL_COLOR, MAKER_TAIL_COLOR]);
  assert.equal(rows[22].id, UNKNOWN_MAKER);
  assert.equal(rows[22].color, MAKER_UNKNOWN_COLOR);
  assert.notEqual(MAKER_TAIL_COLOR, MAKER_UNKNOWN_COLOR);
});

test("a build with no makers has no maker rows", () => {
  assert.equal(buildMakerRows({ ...INDEX, makers: null }), null);
  assert.equal(buildMakerRows({ ...INDEX, makers: [] }), null);
});

test("the maker scene draws Unknown at the bottom, then the largest maker first, colored by maker", () => {
  const { rows, makerRows, layers } = makerFixture();
  const scene = buildMakerScene(makerRows, rows, layers, 184);
  assert.deepEqual(scene.points.map((p) => p.address), ["c", "d", "a", "a", "b"]);
  // rows and rowIndex still name operators, so hover and click read it unchanged.
  assert.deepEqual(scene.rows.map((r) => r.oui), [12, 44]);
  assert.deepEqual([...scene.rowIndex], [0, 1, 0, 1, 0]);
  assert.deepEqual([...scene.positions], [0, 0, -20, 5, 0, 0, 0, 0, 10, 10]);
  const color = (i) => [...scene.colors.slice(i * 4, i * 4 + 4)];
  assert.deepEqual(color(0), [...makerRows[3].rgb, 184]);
  assert.deepEqual(color(1), [...makerRows[3].rgb, 184], "an id no row lists is drawn as unknown");
  assert.deepEqual(color(2), [...makerRows[0].rgb, 184]);
  assert.deepEqual(color(4), [...makerRows[1].rgb, 184]);
  // The same dots as the operator scene, only reordered.
  const operator = buildScene(rows, layers, 184);
  assert.equal(scene.length, operator.length);
  const dots = (s) => s.points.map((p, i) => `${s.rows[s.rowIndex[i]].oui}:${p.address}:${s.positions[i * 2]},${s.positions[i * 2 + 1]}`).sort();
  assert.deepEqual(dots(scene), dots(operator));
  assert.equal(buildMakerScene(makerRows, rows, new Map()).length, 0);
});

test("the gray tail draws under the colored makers, above Unknown, the smallest colored maker on top", () => {
  // 21 makers: ranks 0-18 colored, 19 and 20 the gray tail.
  const makers = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `M${i + 1}`, collection: `C${i + 1}`, hotspots: w(0, 0, 100 - i), packets: w(0, 0, 1) }));
  const makerRows = buildMakerRows({ makers, makersUnresolved: { hotspots: w(0, 0, 1), packets: w(0, 0, 1) } });
  assert.equal(makerRows[19].color, MAKER_TAIL_COLOR);
  const rows = buildOuiRows(INDEX, NAMES);
  // One dot per maker id, listed smallest first so the order can only come from the sort.
  const ids = [21, 20, 19, 2, 1, 0];
  const layers = new Map([[12, { points: ids.map((id) => made(id, `m${id}`, 0, 0, 1, 1, 1)) }], [44, { points: [] }], [492, { points: [] }]]);
  const scene = buildMakerScene(makerRows, rows, layers, 184);
  // Unknown, then the tail largest first (ids 20, 21), then the colors largest
  // first (ids 1, 2), so the smallest colored maker is drawn last.
  assert.deepEqual(scene.points.map((p) => p.maker), [0, 20, 21, 1, 2, 19]);
  const color = (i) => [...scene.colors.slice(i * 4, i * 4 + 3)];
  assert.deepEqual(color(1), makerRows[19].rgb, "the tail is gray");
  assert.deepEqual(color(5), makerRows[18].rgb, "rank 18 (id 19) is the last colored maker, on top");
  assert.equal(scene.length, ids.length);
});

test("the operator scene is the same with or without makers on the points", () => {
  const plain = fixture();
  const withMakers = makerFixture();
  const a = buildScene(plain.rows, plain.layers, 184);
  const b = buildScene(withMakers.rows, withMakers.layers, 184);
  assert.deepEqual(Object.keys(b), ["length", "positions", "colors", "points", "rowIndex", "rows"]);
  assert.deepEqual([...b.positions], [...a.positions]);
  assert.deepEqual([...b.colors], [...a.colors]);
  assert.deepEqual([...b.rowIndex], [...a.rowIndex]);
});

test("a dot whose maker is off has no radius; no maker filter changes nothing", () => {
  const { rows, makerRows, layers } = makerFixture();
  const scene = buildMakerScene(makerRows, rows, layers, 184);
  const base = { enabled: new Set([12, 44]), win: "30d", range: ANY };
  const plain = sceneSizes(scene, base);
  for (const makers of [null, { rows: makerRows, on: null }]) {
    const same = sceneSizes(scene, { ...base, makers });
    assert.deepEqual([...same.radius], [...plain.radius]);
    assert.deepEqual([...same.lineWidth], [...plain.lineWidth]);
  }
  const shown = (on) => [...sceneSizes(scene, { ...base, makers: { rows: makerRows, on: new Set(on) } }).radius].map((r) => r > 0);
  // Draw order: c(unknown), d(42, unknown), a, a (Bobcat), b (data-only).
  assert.deepEqual(shown([3]), [false, false, true, true, false]);
  assert.deepEqual(shown([UNKNOWN_MAKER]), [true, true, false, false, false]);
  assert.deepEqual(shown([]), [false, false, false, false, false]);
  const lines = sceneSizes(scene, { ...base, makers: { rows: makerRows, on: new Set([7]) } });
  assert.deepEqual([...lines.lineWidth].map((x) => x > 0), [false, false, false, false, true], "the outline goes with the radius");
});

test("per-maker counts take each Hotspot once, under the operator filter", () => {
  const { rows, makerRows, layers, scratch } = makerFixture();
  const count = (enabled, on, extra = {}) =>
    countShown({ rows, layers, enabled: new Set(enabled), win: "30d", range: ANY, scratch, makers: { rows: makerRows, on: on && new Set(on) }, perMaker: true, ...extra });

  const full = count([12, 44], null);
  // "a" delivered for both operators: one Bobcat, with the packets of both.
  assert.deepEqual(full.perMaker.get(3), { pass: 1, passPackets: 590 });
  assert.deepEqual(full.perMaker.get(7), { pass: 1, passPackets: 20 });
  assert.deepEqual(full.perMaker.get(9), { pass: 0, passPackets: 0 });
  // "c" (no maker) and "d" (an id no row lists) are both unknown.
  assert.deepEqual(full.perMaker.get(UNKNOWN_MAKER), { pass: 2, passPackets: 11 });
  assert.deepEqual([...full.perMaker.keys()], [3, 7, 9, UNKNOWN_MAKER]);
  assert.equal(full.unique, 4);
  assert.equal(full.packets, 621);

  // A maker's count follows the operators that are on.
  const one = count([44], null);
  assert.deepEqual(one.perMaker.get(3), { pass: 1, passPackets: 90 });
  assert.deepEqual(one.perMaker.get(7), { pass: 0, passPackets: 0 });
  assert.deepEqual(one.perMaker.get(UNKNOWN_MAKER), { pass: 1, passPackets: 8 });

  // An operator's count follows the makers that are on; a maker's own count
  // is what it would show if switched on, so switching it off leaves it.
  const bobcat = count([12, 44], [3]);
  assert.deepEqual(bobcat.perOui.get(12), { pass: 1, passPackets: 500, loaded: true });
  assert.deepEqual(bobcat.perOui.get(44), { pass: 1, passPackets: 90, loaded: true });
  assert.equal(bobcat.unique, 1);
  assert.equal(bobcat.packets, 590);
  assert.deepEqual(bobcat.perMaker.get(7), { pass: 1, passPackets: 20 });

  // The packet range applies per dot: only "a" via OUI 44 (90) and "b" (20) pass 10..100.
  const ranged = count([12, 44], null, { range: { lo: 10, hi: 100, open: false } });
  assert.deepEqual(ranged.perMaker.get(3), { pass: 1, passPackets: 90 });
  assert.deepEqual(ranged.perMaker.get(7), { pass: 1, passPackets: 20 });
});

test("shown counts without makers are exactly what they were", () => {
  const { rows, makerRows, layers, scratch } = makerFixture();
  const args = { rows, layers, enabled: new Set([12, 44]), win: "7d", range: ANY, scratch };
  const plain = countShown(args);
  assert.deepEqual(Object.keys(plain), ["perOui", "unique", "packets"]);
  const all = countShown({ ...args, makers: { rows: makerRows, on: null }, perMaker: true });
  assert.deepEqual(all.perOui, plain.perOui);
  assert.equal(all.unique, plain.unique);
  assert.equal(all.packets, plain.packets);
  // The scratch made without a maker array gets one, and is reused after.
  assert.ok(scratch.seenMaker instanceof Uint32Array);
  const again = countShown({ ...args, makers: { rows: makerRows, on: null }, perMaker: true });
  assert.ok(all.perMaker instanceof Map);
  assert.deepEqual(again.perMaker, all.perMaker);
});

test("the maker filter counts the same without the per-maker tallies, which come only when asked", () => {
  // The operator view with a maker filter passes no perMaker: its counts must
  // be the ones the tallying call gives, and no perMaker is built.
  const { rows, makerRows, layers, scratch } = makerFixture();
  for (const on of [null, [3], [UNKNOWN_MAKER], [7, 0], []]) {
    for (const enabled of [[12, 44], [44], []]) {
      for (const range of [ANY, { lo: 10, hi: 100, open: false }]) {
        const args = { rows, layers, enabled: new Set(enabled), win: "30d", range, scratch, makers: { rows: makerRows, on: on && new Set(on) } };
        const tallied = countShown({ ...args, perMaker: true });
        const plain = countShown(args);
        assert.deepEqual(Object.keys(plain), ["perOui", "unique", "packets"]);
        assert.deepEqual(plain.perOui, tallied.perOui);
        assert.equal(plain.unique, tallied.unique);
        assert.equal(plain.packets, tallied.packets);
      }
    }
  }
});

test("one maker lookup: an id no row lists, or none, is Unknown", () => {
  const makerRows = buildMakerRows(MAKER_INDEX);
  const lookup = makerLookup(makerRows);
  assert.equal(lookup(3), makerRows[0]);
  assert.equal(lookup(7), makerRows[1]);
  for (const id of [0, 42, 1e6, undefined, -1]) assert.equal(lookup(id).id, UNKNOWN_MAKER);
  assert.equal(hasMakerData(MAKER_INDEX), true);
  assert.equal(hasMakerData({ makers: [] }), false);
  assert.equal(hasMakerData({ makers: null }), false);
  assert.equal(hasMakerData({}), false);
});

test("a click, the bounds and a clicked spot's rows follow the maker filter", () => {
  const { rows, makerRows, layers } = makerFixture();
  const scene = buildScene(rows, layers, 184);
  const { radius } = sceneSizes(scene, { enabled: new Set([12, 44]), win: "30d", range: ANY });
  const hits = hitsNear(scene, radius, { x: 0, y: 0, project, unproject });
  const filters = { enabled: new Set([12, 44]), win: "30d", range: ANY };
  const left = (on) => shownHits(hits, { ...filters, makers: on && { rows: makerRows, on: new Set(on) } }).map(label);
  assert.deepEqual(left(null), ["12:a", "12:c", "44:a"]);
  assert.deepEqual(left([3]), ["12:a", "44:a"]);
  assert.deepEqual(left([UNKNOWN_MAKER]), ["12:c"]);

  const group = groupHits(hits, "30d");
  assert.deepEqual(group.rows.map((r) => [r.address, r.maker]), [["a", 3], ["c", 0]]);
  assert.equal(groupHits([{ oui: 12, point: point("x", 0, 0, 1, 1, 1) }], "30d").rows[0].maker, UNKNOWN_MAKER);

  const bounds = (on) => boundsOf(layers, [12, 44], on && { rows: makerRows, on: new Set(on) });
  assert.deepEqual(bounds(null), [-20, 0, 10, 10]);
  assert.deepEqual(bounds([7]), [10, 10, 10, 10]);
  assert.deepEqual(bounds([UNKNOWN_MAKER]), [-20, 0, 0, 5], "an id no row lists frames as unknown");
  assert.equal(bounds([9]), null);
});

test("the view and the maker filter round-trip in the URL, after the other filters", () => {
  const read = (qs) => readMakerUrlState(new URLSearchParams(qs));
  assert.deepEqual(read(""), { by: "operator", makers: null });
  assert.deepEqual(read("by=maker&makers=7,0,7,3"), { by: "maker", makers: [7, 0, 3] });
  assert.deepEqual(read("by=oui&makers=x,-1"), { by: "operator", makers: null });
  assert.deepEqual(read("makers=none"), { by: "operator", makers: [] });
  // The operator filters read as they always did beside them.
  assert.deepEqual(readUrlState(new URLSearchParams("window=7d&by=maker&makers=3")), { win: "7d", ouis: null, min: null, max: null });

  const allOuis = [12, 44, 492];
  const allMakers = [3, 7, 9, 0];
  const open = { lo: 1, hi: 900, open: true };
  const base = { win: "30d", enabled: new Set(allOuis), allOuis, range: open, allMakers };
  assert.equal(writeUrlState({ ...base, by: "operator", enabledMakers: new Set(allMakers) }), "");
  assert.equal(writeUrlState({ ...base, by: "maker", enabledMakers: new Set(allMakers) }), "by=maker");
  assert.equal(writeUrlState({ ...base, by: "maker", enabledMakers: new Set([7, 0]) }), "by=maker&makers=0,7");
  assert.equal(writeUrlState({ ...base, enabledMakers: new Set() }), "makers=none");
  // No makers in the build: nothing about makers is written, whether the
  // caller passes null (the agent tool) or the page's empty Set beside an
  // empty allMakers, for every other filter and either view.
  assert.equal(writeUrlState({ ...base, enabledMakers: null, allMakers: [] }), "");
  for (const win of ["30d", "7d"]) {
    for (const enabled of [new Set(allOuis), new Set([12]), new Set()]) {
      for (const range of [open, { lo: 100, hi: 5000, open: false }]) {
        for (const by of ["operator", "maker"]) {
          const rest = { win, enabled, allOuis, range, by };
          const withNull = writeUrlState({ ...rest, enabledMakers: null, allMakers: [] });
          assert.equal(writeUrlState({ ...rest, enabledMakers: new Set(), allMakers: [] }), withNull);
          assert.equal(writeUrlState(rest), withNull);
          assert.ok(!withNull.includes("makers="));
        }
      }
    }
  }
  assert.equal(
    writeUrlState({ win: "7d", enabled: new Set([12]), allOuis, range: { lo: 100, hi: 5000, open: false }, by: "maker", enabledMakers: new Set([3]), allMakers }),
    "window=7d&ouis=12&min=100&max=5000&by=maker&makers=3",
  );
  const back = read("window=7d&ouis=12&min=100&max=5000&by=maker&makers=3");
  assert.deepEqual(back, { by: "maker", makers: [3] });
});

test("an agent's request names only operators and makers this load has", () => {
  const index = { ...MAKER_INDEX, dataThrough: "2026-11-09" };
  const load = { index, rows: buildOuiRows(INDEX, NAMES), makerRows: buildMakerRows(MAKER_INDEX) };
  assert.equal(showTrafficError(load, {}), null);
  assert.equal(showTrafficError(load, { ouis: [12], by: "maker", makers: [3, UNKNOWN_MAKER] }), null);
  assert.match(showTrafficError(load, { ouis: [12, 999] }), /no operator with OUI 999 delivered packets in the 30 days to 2026-11-09/);
  assert.match(showTrafficError(load, { makers: [3, 42] }), /no manufacturer with maker id 42/);
  // Without maker rows there is no manufacturer view and no maker filter to set.
  const plain = { ...load, makerRows: null };
  assert.equal(showTrafficError(plain, { ouis: [44] }), null);
  assert.match(showTrafficError(plain, { by: "maker" }), /has no manufacturer data yet/);
  assert.match(showTrafficError(plain, { makers: [3] }), /has no manufacturer data yet/);
});

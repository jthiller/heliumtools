import assert from "node:assert/strict";
import { test } from "node:test";
import { WebMercatorViewport } from "@deck.gl/core";
import { decodeMakersMap } from "../lib/iotStatusApi.js";
import * as theme from "./theme.js";
import {
  CLICK_PAD,
  FOLDS,
  MAX_PICKS,
  MAX_ZOOM,
  areaOfBounds,
  buildRows,
  buildScene,
  cameraForBounds,
  cellAt,
  contextDrawable,
  contextShown,
  countDots,
  countable,
  daysSince,
  defaultCamera,
  dotHash,
  drawable,
  fitCamera,
  fitPicks,
  flagMask,
  fmtCount,
  fmtDay,
  fmtShare,
  groupCount,
  groupHex,
  hexToRgb,
  hitsUnder,
  joinCell,
  lentSlots,
  minZoomFor,
  nextPicked,
  projectAt,
  readUrlState,
  recordsAt,
  sceneBounds,
  sceneColors,
  sceneShown,
  searchRows,
  showPlan,
  slotHex,
  slotLookup,
  slotMask,
  slotRgba,
  spotAt,
  spotCamera,
  spotCells,
  spotNote,
  spotRows,
  spotSummary,
  subScene,
  sumSlots,
  swatchHex,
  togglePick,
  topHit,
  unprojectAt,
  visibleArea,
  writeUrlState,
} from "./data.js";
import { HOTSPOTS, MAKERS, SHARED_CELL_RECORDS, encodeMakersMap, makeBuild } from "./fixture.js";

const { index, bytes, hexRows } = makeBuild();
const records = decodeMakersMap(bytes);
const rows = buildRows(index);
const scene = buildScene(records, rows);
const slotOf = slotLookup(rows);
const ALL = slotMask(rows, []);
const ANY = flagMask({ type: "all", traffic: "any" });
const SIZE = { width: 1440, height: 900 };
const row = (name) => rows.find((r) => r.name === name);

/** Records from bare dots [lng, lat, maker, flags], in the order given. */
const dots = (list) => ({
  length: list.length,
  lng: Int32Array.from(list, (d) => Math.round(d[0] * 1e5)),
  lat: Int32Array.from(list, (d) => Math.round(d[1] * 1e5)),
  maker: Uint16Array.from(list, (d) => d[2]),
  flags: Uint8Array.from(list, (d) => d[3] ?? 0),
});
const drawAll = (s, on = ALL, flags = ANY) => drawable(s, null, sceneShown(s, on, flags));
const close = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what ?? ""} ${a} is not within ${eps} of ${b}`);

// ---- rows ----

test("rows: the colored manufacturers, the others, then Unknown, each most dots first", () => {
  const groups = rows.map((r) => r.group).join(" ");
  assert.match(groups, /^(colored ){7}(other ){5}unknown$/);
  assert.deepEqual(rows.map((r) => r.slot), rows.map((_, i) => i));
  for (const g of ["colored", "other"]) {
    const list = rows.filter((r) => r.group === g);
    const sorted = [...list].sort((a, b) => b.located - a.located || a.id - b.id);
    assert.deepEqual(list, sorted);
  }
  const reversed = buildRows({ ...index, makers: [...index.makers].reverse() });
  assert.deepEqual(reversed, rows, "whatever order the index lists them in");
  const last = rows[rows.length - 1];
  assert.deepEqual([last.name, last.key, last.located], ["Unknown", 0, 2]);
});

test("rows: the order goes by dots, not by the active count", () => {
  const maker = (id, active, located) => ({ id, collection: `c${id}`, name: `M${id}`, active, located, dataOnly: 0, withTraffic: 0 });
  const some = buildRows({ ...index, makers: [maker(1, 90, 5), maker(2, 80, 7), maker(3, 70, 7)] });
  assert.deepEqual(some.map((r) => r.id), [2, 3, 1, 0]);
});

test("rows: names, search and an id the index does not list", () => {
  assert.equal(row("Data-only").chainName, "DATAONLY");
  assert.equal(row("Data-only").group, "other");
  const unnamed = buildRows({ ...index, makers: [{ ...index.makers[0], name: null }] });
  assert.equal(unnamed[0].name, "Unnamed collection");
  assert.deepEqual(searchRows(rows, " dataONLY ").map((r) => r.name), ["Data-only"]);
  assert.deepEqual(searchRows(rows, "data-").map((r) => r.name), ["Data-only"]);
  assert.deepEqual(searchRows(rows, "ne").map((r) => r.name).sort(), ["Nebra Ltd", "RAKwireless"], "CalChip Connect's name finds the row it is in");
  assert.equal(searchRows(rows, "  "), rows);
  assert.deepEqual(searchRows(rows, "zzz"), []);
  for (const r of rows) assert.equal(slotOf[r.id], r.slot);
  assert.equal(rows[slotOf[40000]].name, "Unknown");
});

// ---- manufacturers with several collections ----

const RAK = "FC2daoG1bnBPHGBypxPLb8hU8dtQdx7cYYsU9RR4eYmf";
const CALCHIP = "8ckXtbcXATAwk5kz4aMBaxWreyHZ26pHtLkNhzE9NPMz";
const MNTD = { id: 40, collection: "mntd-collection", name: "MNTD." };
const maker = (id) => index.makers.find((m) => m.id === id);
/** The same build with an MNTD collection of two Hotspots, or with some collections gone. */
const withMntd = () => makeBuild({ makers: [...MAKERS, MNTD], hotspots: [...HOTSPOTS, ...[0, 1].map((i) => ({ address: `mntd${i}`, lat: 10 + i, lng: 10, maker: 40, dataOnly: i === 1, delivered: true }))] }).index;
const without = (...ids) => ({ ...index, makers: index.makers.filter((m) => !ids.includes(m.id)) });

test("folds: the table names each collection once, with the manufacturer's own first", () => {
  const all = FOLDS.flatMap((f) => f.collections.map((c) => c.collection));
  assert.equal(new Set(all).size, all.length);
  for (const { name, collections } of FOLDS) {
    assert.equal(collections[0].name, name);
    for (const c of collections) assert.equal(MAKERS.find((m) => m.collection === c.collection).name, c.name);
  }
});

test("folds: a row's counts are the sums of its collections, and it carries them", () => {
  for (const [name, own, other] of [["RAKwireless", 4, 3], ["Helium Inc", 17, 20]]) {
    const r = row(name);
    assert.deepEqual([r.id, r.key, r.chainName, r.collection], [own, own, name, maker(own).collection]);
    for (const key of ["active", "located", "dataOnly", "withTraffic"]) assert.equal(r[key], maker(own)[key] + maker(other)[key], `${name} ${key}`);
    assert.deepEqual(r.members.map((m) => [m.id, m.chainName, m.collection, m.active, m.located, m.dataOnly, m.withTraffic]), [own, other].map((id) => {
      const m = maker(id);
      return [id, m.name, m.collection, m.active, m.located, m.dataOnly, m.withTraffic];
    }));
    assert.deepEqual(r.foldedIn.map((m) => m.id), [other]);
  }
  for (const gone of ["CalChip Connect", "Migrated Helium Hotspot"]) assert.equal(row(gone), undefined);
  assert.deepEqual([row("RAKwireless").group, row("Helium Inc").group], ["colored", "other"]);
  assert.ok(rows.filter((r) => !["RAKwireless", "Helium Inc"].includes(r.name)).every((r) => r.foldedIn.length === 0));
  assert.equal(rows.reduce((n, r) => n + r.located, 0), index.totals.located, "nothing is counted twice or lost");
});

test("folds: without traffic data a folded row has none either", () => {
  const quiet = buildRows(makeBuild({ traffic: null }).index);
  assert.ok(quiet.every((r) => r.withTraffic === null));
  assert.equal(quiet.find((r) => r.name === "RAKwireless").located, row("RAKwireless").located);
});

test("folds: the row stands under its own name and color whichever of its collections is listed", () => {
  const one = buildRows(without(4));
  const r = one.find((x) => x.name === "RAKwireless");
  assert.deepEqual([r.id, r.key, r.chainName, r.collection, r.located], [3, 3, "CalChip Connect", CALCHIP, maker(3).located]);
  assert.equal(r.group, "colored");
  assert.equal(slotHex(one, new Map(), false)[r.slot], theme.COLORED_MAKERS.find((m) => m.collection === RAK).light);
  assert.deepEqual(r.foldedIn.map((m) => m.id), [3]);
  assert.equal(slotLookup(one)[3], r.slot);
  const alone = buildRows(without(3)).find((x) => x.name === "RAKwireless");
  assert.deepEqual([alone.id, alone.located, alone.foldedIn], [4, maker(4).located, []]);
  assert.equal(buildRows(without(3, 4)).some((x) => x.name === "RAKwireless"), false);
});

test("folds: a collection named MNTD is RAKwireless, by name because its address isn't known", () => {
  const rowOf = (name) => buildRows({ ...index, makers: [...index.makers, { ...MNTD, name, active: 3, located: 2, dataOnly: 0, withTraffic: 1 }] }).find((r) => r.members.some((m) => m.id === 40));
  for (const name of ["MNTD", "mntd", "MNTD.", " Mntd ", "MNTD Goldspot"]) {
    const r = rowOf(name);
    assert.deepEqual([r.name, r.id, r.located, r.foldedIn.map((m) => m.name)], ["RAKwireless", 4, row("RAKwireless").located + 2, ["CalChip Connect", name]], name);
  }
  for (const name of ["Mountaineer", "MNTDX", "The MNTD", null]) assert.notEqual(rowOf(name).name, "RAKwireless", String(name));
  const only = buildRows({ ...without(3, 4), makers: [...without(3, 4).makers, { ...MNTD, active: 1, located: 1, dataOnly: 0, withTraffic: 0 }] });
  assert.deepEqual(only.filter((r) => r.name === "RAKwireless").map((r) => [r.id, r.group]), [[40, "colored"]]);
});

test("folds: a search finds the row by any of its collections' names", () => {
  const mntd = buildRows(withMntd());
  const find = (q) => searchRows(mntd, q).map((r) => r.name);
  assert.deepEqual([find("calchip"), find("rak"), find("MNTD"), find("migrated")], [["RAKwireless"], ["RAKwireless"], ["RAKwireless"], ["Helium Inc"]]);
});

test("folds: a collection whose name hasn't been read is called what the table calls it", () => {
  const r = buildRows({ ...index, makers: index.makers.map((m) => ({ ...m, name: null })) }).find((x) => x.name === "RAKwireless");
  assert.deepEqual(r.members.map((m) => [m.chainName, m.name]), [[null, "RAKwireless"], [null, "CalChip Connect"]]);
});

test("folds: every collection's id leads to the row's slot, and only the draw order knows them apart", () => {
  for (const r of rows) for (const m of r.members) assert.equal(slotOf[m.id], r.slot);
  assert.equal(slotOf[3], slotOf[4]);
  assert.equal(slotOf[20], slotOf[17]);
  // The order as it was with every collection a row of its own: CalChip Connect
  // had a color then, so it was in the same layer as it is now.
  const colored = new Set([1, 2, 3, 4, 6, 7, 11, 13]);
  const layer = (id) => (id === 0 ? 0 : colored.has(id) ? 2 : 1);
  const before = Array.from({ length: records.length }, (_, i) => [layer(records.maker[i]), dotHash(records.lng[i], records.lat[i], records.maker[i]) >>> 2, i])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    .map(([, , i]) => i);
  assert.deepEqual([...scene.source], before);
});

test("folds: picks and links take any collection's id and settle on the row's", () => {
  assert.deepEqual(fitPicks([3], rows), [4]);
  assert.deepEqual(fitPicks([3, 2, 4], rows), [4, 2], "two collections of one row are one pick");
  assert.deepEqual(fitPicks([20, "other", 3], rows), ["other", 4]);
  assert.deepEqual(fitPicks([40], rows), []);
  assert.equal(writeUrlState({ picks: fitPicks(readUrlState(new URLSearchParams("makers=3,20,2")).picks, rows) }), "makers=4,17,2");
  const p = nextPicked(null, fitPicks([20], rows), rows);
  assert.deepEqual([...p.accents], [[17, 0]]);
});

test("folds: an agent may ask for any collection, and only an unlisted id is missing", () => {
  const ask = (manufacturers) => showPlan({ index, rows, scene }, { manufacturers, type: "all", traffic: "any", scope: "network" }, { ...SIZE, left: 412, bottom: 0 });
  const plan = ask([3]);
  assert.deepEqual(plan.picks, [4]);
  assert.equal(sumSlots(plan.counts.bySlot, plan.slotOn), row("RAKwireless").located);
  assert.deepEqual(ask([20, 17]).picks, [17]);
  assert.throws(() => ask([3, 999]), /no manufacturer with id 999 has/);
});

test("folds: a cell with a Hotspot of each collection joins exactly, and each keeps its own", () => {
  for (const [ids, delivered] of [[[3, 4], [true, false]], [[20, 17], [true, false]]]) {
    const h3 = Object.keys(hexRows).find((h) => hexRows[h].some((g) => g.maker?.id === ids[0]) && hexRows[h].length === 2);
    const all = Uint32Array.from({ length: scene.length }, (_, i) => i).filter((i) => cellAt({ lng: scene.position.value[i * 2], lat: scene.position.value[i * 2 + 1] }) === h3);
    const [list] = recordsAt(scene, spotCells(scene, all), all);
    const joined = joinCell(list, live(h3).reverse(), slotOf);
    assert.equal(joined.exact, true);
    assert.deepEqual(joined.rows.map((r) => [r.makerId, r.delivered]), ids.map((id, i) => [id, delivered[i]]));
    const named = spotRows([joined], slotMask(rows, fitPicks([ids[0]], rows)), { type: "all", traffic: "any" }, slotOf);
    assert.equal(named.length, 2);
    assert.deepEqual(named.map((h) => rows[h.slot].foldedIn.some((m) => m.id === h.makerId)).sort(), [false, true]);
    assert.equal(spotSummary(scene, all, ALL, ANY, rows.length).bySlot[slotOf[ids[0]]], 2);
  }
});

// ---- colors ----

test("colors go by collection, not by order or count", () => {
  const byCollection = (list) => new Map(slotHex(list, new Map(), false).map((hex, i) => [list[i].collection, hex]));
  const flipped = buildRows({ ...index, makers: index.makers.map((m, i) => ({ ...m, located: i * 100 })) });
  assert.notDeepEqual(flipped.map((r) => r.id), rows.map((r) => r.id));
  assert.deepEqual([...byCollection(flipped)].sort(), [...byCollection(rows)].sort());
  assert.equal(byCollection(rows).get(row("Bobcat").collection), "#3d6af0");
  assert.equal(slotHex(rows, new Map(), true)[row("RAKwireless").slot], "#8afdd3");
});

const HEXES = [...theme.COLORED_MAKERS, theme.OTHER, theme.UNKNOWN, ...theme.ACCENTS, theme.FADED];

test("theme: seven distinct collections that exist, and a hex everywhere", () => {
  assert.equal(new Set(theme.COLORED_MAKERS.map((m) => m.collection)).size, 7);
  const names = theme.COLORED_MAKERS.map((m) => MAKERS.find((x) => x.collection === m.collection)?.name);
  assert.deepEqual(names, ["Bobcat", "SenseCAP", "RAKwireless", "Nebra Ltd", "Browan/MerryIoT", "Heltec Automation", "PantherX"]);
  assert.equal(theme.ACCENTS.length, 4);
  for (const c of HEXES) for (const t of ["light", "dark"]) assert.match(c[t], /^#[0-9a-f]{6}$/);
  for (const { collections } of FOLDS) {
    for (const { collection } of collections.slice(1)) assert.ok(!theme.COLORED_MAKERS.some((m) => m.collection === collection), "a folded collection has its row's color");
  }
  assert.deepEqual(hexToRgb("#0a10ff"), [10, 16, 255]);
});

// WCAG contrast, and OKLab distance x 100 with color-vision deficiency simulated
// by Machado 2009 (severity 1.0) on linear RGB.
const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const rgb = (hex) => hexToRgb(hex).map(lin);
const luma = (hex) => rgb(hex).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => (Math.max(luma(a), luma(b)) + 0.05) / (Math.min(luma(a), luma(b)) + 0.05);
const lab = ([r, g, b]) => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const SIGHT = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
};
const seen = (hex, sight) => {
  const c = rgb(hex);
  return lab(SIGHT[sight].map((w) => Math.min(1, Math.max(0, w[0] * c[0] + w[1] * c[1] + w[2] * c[2]))));
};
const apart = (a, b, sight) => 100 * Math.hypot(...seen(a, sight).map((v, i) => v - seen(b, sight)[i]));
// Land and water of the basemaps MapCanvas.jsx draws: positron and dark-matter.
const BASEMAP = { light: { land: "#fafaf8", water: "#d4dadc" }, dark: { land: "#0e0e0e", water: "#2c353c" } };

test("theme: the seven, the other gray and the accents stand out 3:1 from both basemaps", () => {
  for (const t of ["light", "dark"]) {
    for (const c of [...theme.COLORED_MAKERS, theme.OTHER, ...theme.ACCENTS]) {
      for (const [where, ground] of Object.entries(BASEMAP[t])) {
        const ratio = contrast(c[t], ground);
        assert.ok(ratio >= 3, `${c[t]} on ${t} ${where} is ${ratio.toFixed(2)}`);
      }
    }
    for (const ground of Object.values(BASEMAP[t])) {
      assert.ok(contrast(theme.UNKNOWN[t], ground) < contrast(theme.OTHER[t], ground), "Unknown sits behind Other");
      assert.ok(contrast(theme.FADED[t], ground) < contrast(theme.UNKNOWN[t], ground), "and Faded behind both");
    }
  }
});

test("theme: no two of the seven come closer than the floor in any kind of vision", () => {
  for (const [t, floor] of [["light", 7], ["dark", 9]]) {
    theme.COLORED_MAKERS.forEach((a, i) => {
      for (const b of theme.COLORED_MAKERS.slice(i + 1)) {
        for (const sight of Object.keys(SIGHT)) {
          const d = apart(a[t], b[t], sight);
          assert.ok(d >= floor, `${a[t]} and ${b[t]} are ${d.toFixed(1)} apart (${t}, ${sight})`);
        }
      }
    });
  }
  // One cell of the published table, so the measure itself can't drift.
  close(apart("#006648", "#1a8c3a", "normal"), 13.0, 0.05);
  close(apart("#d35000", "#1a8c3a", "deuteranopia"), 7.4, 0.05);
});

test("theme: dot, outline and ring sizes by zoom", () => {
  const at = (f, zooms) => zooms.map((z) => Number(f(z).toFixed(3)));
  assert.deepEqual(at(theme.dotRadius, [-1, 0, 1.5, 3, 6, 9, 10.5, 12, 15, 18]), [1.4, 1.4, 1.575, 1.75, 2.5, 3.75, 4.625, 5.5, 8, 8]);
  assert.deepEqual(at(theme.dotStroke, [0, 6, 7.5, 9, 18]), [0, 0, 0.375, 0.75, 0.75]);
  assert.deepEqual(at(theme.ringRadius, [0, 12, 15]), [12, 12, 14]);
});

test("swatches fade with a selection; a picked Unknown takes the other gray", () => {
  const swatches = ({ picks, accents }) => swatchHex(slotHex(rows, accents, false, { unknownPicked: picks.includes(0) }), slotMask(rows, picks), false);
  assert.deepEqual(swatches({ picks: [], accents: new Map() }), slotHex(rows, new Map(), false));
  const hex = swatches(nextPicked(null, [5, 0], rows));
  assert.equal(hex[row("Linxdot").slot], theme.ACCENTS[0].light);
  assert.equal(hex[row("Unknown").slot], theme.OTHER.light);
  assert.equal(hex[row("Bobcat").slot], theme.FADED.light);
  assert.equal(slotHex(rows, new Map(), false)[row("Unknown").slot], theme.UNKNOWN.light);
  assert.deepEqual([groupHex([], true), groupHex(["other"], true), groupHex([2], true)], [theme.OTHER.dark, theme.OTHER.dark, theme.FADED.dark]);
});

// ---- the scene ----

test("dotHash matches its vector", () => {
  const hashes = SHARED_CELL_RECORDS.map((r) => dotHash(Math.round(r.lng * 1e5), Math.round(r.lat * 1e5), r.maker));
  assert.deepEqual(hashes, [777191767, 122960072, 2012712494]);
});

/** A scene's dots as comparable strings, in draw order. */
const drawn = (s, list) => Array.from({ length: s.length }, (_, i) => `${s.position.value[i * 2]},${s.position.value[i * 2 + 1]},${list[s.slot[i]].id},${s.flags[i]}`);

test("the scene draws Unknown, then the others, then the colored ones, and keeps every record", () => {
  const layers = Array.from(scene.slot, (s) => ({ unknown: 0, other: 1, colored: 2 })[rows[s].group]);
  assert.deepEqual(layers, [...layers].sort());
  assert.equal(scene.length, records.length);
  assert.deepEqual([...scene.source].sort((a, b) => a - b), Array.from(records.lng, (_, i) => i));
  scene.source.forEach((src, i) => {
    assert.equal(scene.position.value[i * 2], records.lng[src] / 1e5);
    assert.equal(scene.position.value[i * 2 + 1], records.lat[src] / 1e5);
    assert.equal(scene.slot[i], slotOf[records.maker[src]]);
    assert.equal(scene.flags[i], records.flags[src]);
  });
});

test("the draw order depends on neither the slots nor the file's order", () => {
  const flippedRows = buildRows({ ...index, makers: index.makers.map((m, i) => ({ ...m, located: i * 100 })) });
  assert.deepEqual(drawn(buildScene(records, flippedRows), flippedRows), drawn(scene, rows));
  const order = Array.from({ length: records.length }, (_, i) => records.length - 1 - i);
  const backwards = { length: records.length };
  for (const key of ["lng", "lat", "maker", "flags"]) backwards[key] = records[key].slice().map((_, i) => records[key][order[i]]);
  assert.deepEqual(drawn(buildScene(backwards, rows), rows), drawn(scene, rows));
});

test("which of two manufacturers is on top at a shared spot is an even draw", () => {
  const N = 1000;
  const list = [];
  for (let i = 0; i < N; i++) for (const maker of [2, 1]) list.push([(i * 7.13) % 180, (i * 3.77) % 80, maker]);
  const s = buildScene(dots(list), rows);
  const top = new Map(); // position -> the manufacturer drawn last
  for (let i = 0; i < s.length; i++) top.set(`${s.position.value[i * 2]},${s.position.value[i * 2 + 1]}`, rows[s.slot[i]].id);
  assert.equal(top.size, N);
  const first = [...top.values()].filter((id) => id === 2).length / N;
  assert.ok(first >= 0.4 && first <= 0.6, `on top ${first}`);
});

test("scene colors are the slots' colors", () => {
  const rgba = slotRgba(slotHex(rows, new Map(), false));
  const colors = sceneColors(scene, rgba);
  assert.equal(colors.size, 4);
  assert.equal(colors.value.length, scene.length * 4);
  for (let i = 0; i < scene.length; i++) assert.deepEqual([...colors.value.slice(i * 4, i * 4 + 4)], rgba[scene.slot[i]]);
  assert.equal(rgba[0][3], 255);
});

test("a scene too large for its sort key is refused", () => {
  assert.throws(() => buildScene({ ...dots([]), length: 2 ** 21 + 1 }, rows), /Too many/);
  assert.equal(buildScene(dots([]), rows).length, 0);
});

// ---- picks ----

test("picks: isolate, compare, remove, and the group against its members", () => {
  let picks = togglePick([], 2, rows);
  assert.deepEqual(picks, [2]);
  picks = togglePick(picks, 5, rows);
  picks = togglePick(picks, 9, rows);
  assert.deepEqual(picks, [2, 5, 9]);
  picks = togglePick(picks, "other", rows);
  assert.deepEqual(picks, [2, "other"], "the group replaces its members");
  picks = togglePick(picks, 0, rows);
  picks = togglePick(picks, 9, rows);
  assert.deepEqual(picks, [2, 0, 9], "a member replaces the group; Unknown is not a member");
  assert.deepEqual(togglePick([2], 2, rows), []);
});

test("picks from outside are fitted to the index", () => {
  assert.deepEqual(fitPicks([5, 999, 2, 5, 0], rows), [5, 2, 0]);
  assert.deepEqual(fitPicks([5, 2, "other", 9], rows), [2, "other"]);
  const many = buildRows({ ...index, makers: Array.from({ length: 80 }, (_, i) => ({ id: i + 1, collection: `c${i}`, name: `M${i}`, active: 1, located: 1 })) });
  assert.equal(fitPicks(many.map((r) => r.key), many).length, MAX_PICKS);
});

test("the slot mask follows the picks", () => {
  const on = (picks) => rows.filter((r) => slotMask(rows, picks)[r.slot]).map((r) => r.key);
  assert.deepEqual(on([]), rows.map((r) => r.key));
  assert.deepEqual(on([2]), [2]);
  assert.deepEqual(on(["other"]).sort(), [17, 18, 35, 5, 9]);
  assert.deepEqual(on([0, 13]), [13, 0]);
});

test("accents stay put, reuse the lowest free and run out into gray", () => {
  const map = (p) => Object.fromEntries(p.accents);
  let p = nextPicked({ picks: [], accents: new Map() }, [9], rows, 2);
  assert.deepEqual(map(p), { 9: 0 });
  p = nextPicked(p, [9, 5, 2], rows, 2);
  assert.deepEqual(map(p), { 9: 0, 5: 1 }, "a colored manufacturer needs none");
  p = nextPicked(p, [9, 5, 2, 18], rows, 2);
  assert.deepEqual(map(p), { 9: 0, 5: 1 }, "none left");
  assert.equal(slotHex(rows, p.accents, false)[row("Kerlink").slot], theme.OTHER.light);
  p = nextPicked(p, [5, 2], rows, 2);
  assert.deepEqual(map(p), { 5: 1 }, "the other one doesn't shift");
  p = nextPicked(p, [5, 2, 35], rows, 2);
  assert.deepEqual(map(p), { 5: 1, 35: 0 });
  const same = nextPicked(p, [5, 35, 13], rows, 2);
  assert.equal(same.accents, p.accents, "unchanged accents are the same object");
  assert.deepEqual(map(nextPicked(p, ["other", 0], rows, 2)), {}, "neither the group nor Unknown is lent one");
});

test("dropping a manufacturer recolors no other, not even one that had to go without", () => {
  const four = rows.filter((r) => r.group === "other").map((r) => r.key);
  const [first, second, third] = four;
  let p = { picks: [], accents: new Map() };
  for (const key of [first, second, third]) p = nextPicked(p, togglePick(p.picks, key, rows), rows, 2);
  assert.deepEqual([...p.accents], [[first, 0], [second, 1]]);
  p = nextPicked(p, togglePick(p.picks, first, rows), rows, 2);
  assert.deepEqual(p.picks, [second, third]);
  assert.deepEqual([...p.accents], [[second, 1]], "the freed accent goes to nobody");
  p = nextPicked(p, togglePick(p.picks, four[3], rows), rows, 2);
  assert.deepEqual([...p.accents], [[second, 1], [four[3], 0]], "until someone new is picked");
  p = nextPicked(p, togglePick(p.picks, four[3], rows), rows, 2);
  for (let i = 0; i < 2; i++) p = nextPicked(p, togglePick(p.picks, third, rows), rows, 2);
  assert.deepEqual([...p.accents], [[second, 1], [third, 0]], "or the gray one is dropped and picked again");
});

test("on load accents go out in list order, later in pick order", () => {
  const others = rows.filter((r) => r.group === "other").map((r) => r.key).slice(0, 4);
  const backwards = [...others].reverse();
  const onLoad = nextPicked(null, backwards, rows);
  assert.deepEqual(onLoad.picks, backwards);
  assert.deepEqual(others.map((k) => onLoad.accents.get(k)), [0, 1, 2, 3]);
  const later = nextPicked({ picks: [], accents: new Map() }, backwards, rows);
  assert.deepEqual(backwards.map((k) => later.accents.get(k)), [0, 1, 2, 3]);
});

// ---- filters and counts ----

test("type and traffic masks, all nine combinations", () => {
  // Indexed by flags: plain, data-only, delivered, both.
  const expected = {
    all: { any: [1, 1, 1, 1], delivered: [0, 0, 1, 1], none: [1, 1, 0, 0] },
    full: { any: [1, 0, 1, 0], delivered: [0, 0, 1, 0], none: [1, 0, 0, 0] },
    "data-only": { any: [0, 1, 0, 1], delivered: [0, 0, 0, 1], none: [0, 1, 0, 0] },
  };
  for (const [type, byTraffic] of Object.entries(expected)) {
    for (const [traffic, mask] of Object.entries(byTraffic)) assert.deepEqual([...flagMask({ type, traffic })], mask, `${type} ${traffic}`);
  }
});

test("network counts are the index's, under each filter it counts", () => {
  const counts = (filters) => countDots(scene, flagMask(filters), null, rows.length);
  const everyone = counts({ type: "all", traffic: "any" });
  assert.equal(everyone.total, index.totals.located);
  assert.deepEqual([...everyone.bySlot], rows.map((r) => r.located));
  assert.deepEqual([...counts({ type: "data-only", traffic: "any" }).bySlot], rows.map((r) => r.dataOnly));
  assert.deepEqual([...counts({ type: "all", traffic: "delivered" }).bySlot], rows.map((r) => r.withTraffic));
  assert.equal(counts({ type: "full", traffic: "any" }).total + counts({ type: "data-only", traffic: "any" }).total, everyone.total);
  assert.equal(groupCount(rows, everyone.bySlot), rows.filter((r) => r.group === "other").reduce((n, r) => n + r.located, 0));
  // Picks change what is summed as shown, never the counts themselves.
  assert.equal(sumSlots(everyone.bySlot, slotMask(rows, [2, 0])), row("Bobcat").located + row("Unknown").located);
  assert.equal(sumSlots(everyone.bySlot, ALL), everyone.total);
});

test("a file is counted the same without its scene", () => {
  for (const area of [null, areaOfBounds([-1, 51, 1, 52]), areaOfBounds([179, -17, -179, -16])]) {
    for (const filters of [{ type: "all", traffic: "any" }, { type: "full", traffic: "none" }]) {
      const count = (from) => countDots(from, flagMask(filters), area, rows.length);
      assert.deepEqual(count(countable(records, rows)), count(scene));
    }
  }
});

test("a selection splits the shown dots into colored and faded, losing none", () => {
  const flags = flagMask({ type: "all", traffic: "delivered" });
  const on = slotMask(rows, [2, 5]);
  const shown = sceneShown(scene, on, flags);
  const faded = contextShown(scene, on, flags);
  const every = sceneShown(scene, ALL, flags);
  every.forEach((v, i) => {
    assert.equal(shown[i] + faded[i], v);
    if (shown[i]) assert.ok([2, 5].includes(rows[scene.slot[i]].id));
  });
  const layer = contextDrawable(scene, faded);
  assert.equal(layer.data.attributes.getPosition, scene.position, "positions are shared, never copied");
  assert.equal(layer.context, true);
});

const layoutOf = (over = {}) => ({ ...SIZE, left: 0, bottom: 0, ...over });

test("visible area: what the sidebar and the sheet leave open", () => {
  const camera = { longitude: 0, latitude: 0, zoom: 3 };
  const whole = visibleArea(camera, layoutOf());
  close(whole.west, (-720 / (512 * 8)) * 360, 1e-9);
  close(whole.span, (1440 / (512 * 8)) * 360, 1e-9);
  close(whole.north, -whole.south, 1e-9);
  const side = visibleArea(camera, layoutOf({ left: 412 }));
  close(side.west + side.span, whole.west + whole.span, 1e-9, "the east edge stays");
  close(side.west - whole.west, (412 / (512 * 8)) * 360, 1e-9);
  const sheet = visibleArea(camera, layoutOf({ bottom: 450 }));
  close(sheet.south, 0, 1e-9);
  assert.equal(sheet.north, whole.north);
  assert.equal(visibleArea(camera, layoutOf({ left: 1440 })), null);
  assert.equal(visibleArea(camera, layoutOf({ bottom: 900 })), null);
  const far = visibleArea({ ...camera, zoom: 0 }, layoutOf());
  assert.equal(far.span, 360);
  assert.equal(countDots(scene, ANY, { ...far, south: -90, north: 90 }, rows.length).total, scene.length, "each dot once, however often the world repeats");
});

test("in view: both sides of the 180th meridian, from either side", () => {
  const near = (s, area) => countDots(s, ANY, area, rows.length).total;
  for (const longitude of [179.99, -179.99]) {
    const area = visibleArea({ longitude, latitude: -16.8, zoom: 9 }, layoutOf());
    assert.equal(near(scene, area), 2, `from ${longitude}`);
  }
  assert.equal(near(scene, areaOfBounds([179, -17, -179, -16])), 2);
  assert.equal(near(scene, areaOfBounds([-180, -90, 180, 90])), scene.length);
  assert.equal(near(scene, areaOfBounds([-1, 51, 1, 52])), 6, "London");
  // A dot under the sidebar isn't in view.
  const camera = { longitude: 0, latitude: 0, zoom: 5 };
  const s = buildScene(dots([[...unprojectAt(camera, SIZE, 400, 300), 2], [...unprojectAt(camera, SIZE, 420, 300), 2]]), rows);
  assert.equal(near(s, visibleArea(camera, layoutOf())), 2);
  assert.equal(near(s, visibleArea(camera, layoutOf({ left: 412 }))), 1);
});

// ---- projection and camera ----

test("the projection agrees with deck.gl's viewport", () => {
  const views = [
    [0, 0, 1], [5, 40, 1.6], [-0.13, 51.5, 12], [179, -16.8, 6], [-179.5, 10, 4.2],
    [151.2, -33.9, 15.7], [-122.4, 37.8, 18], [24, 69, 9.3], [-46.6, -23.5, 10.1], [77.2, 28.6, 3.3],
  ];
  for (const [longitude, latitude, zoom] of views) {
    const camera = { longitude, latitude, zoom };
    const deck = new WebMercatorViewport({ ...SIZE, ...camera });
    for (const [x, y] of [[0, 0], [1440, 900], [720, 450], [333, 777]]) {
      const [lng, lat] = unprojectAt(camera, SIZE, x, y);
      const theirs = deck.unproject([x, y]);
      close(lng, theirs[0], 1e-6, `lng at zoom ${zoom}`);
      close(lat, theirs[1], 1e-6, `lat at zoom ${zoom}`);
      const [px, py] = projectAt(camera, SIZE, lng, lat);
      const [dx, dy] = deck.project([lng, lat]);
      close(px, dx, 1e-5);
      close(py, dy, 1e-5);
      close(px, x, 1e-5);
      close(py, y, 1e-5);
    }
  }
});

test("every camera shows only the world: zoom floor, latitude, no tilt", () => {
  close(minZoomFor(400), 0.02, 1e-12);
  close(minZoomFor(1024), 1.02, 1e-12);
  // The case that parted the dots from the coastlines: 390 x 844 at zoom 0.6.
  for (const [camera, size] of [
    [{ longitude: 0, latitude: 30, zoom: 0.6 }, { width: 390, height: 844 }],
    [{ longitude: 0, latitude: 84, zoom: 2 }, SIZE],
    [{ longitude: 0, latitude: -89, zoom: 5 }, SIZE],
  ]) {
    const fitted = fitCamera(camera, size);
    assert.ok(fitted.zoom >= minZoomFor(size.height));
    const [, top] = projectAt(fitted, size, 0, 85.051129);
    const [, bottom] = projectAt(fitted, size, 0, -85.051129);
    assert.ok(top <= 1e-6 && bottom >= size.height - 1e-6, `${top} ${bottom}`);
    const again = fitCamera(fitted, size);
    close(again.latitude, fitted.latitude, 1e-9, "a fitted camera is left alone");
  }
  const kept = fitCamera({ longitude: 190, latitude: 40, zoom: 25, pitch: 30, bearing: 12 }, SIZE);
  assert.deepEqual(kept, { longitude: -170, latitude: 40, zoom: MAX_ZOOM, pitch: 0, bearing: 0 });
});

test("bounds are framed in the clear part of the map", () => {
  const insets = { left: 412, bottom: 0 };
  const box = [-10, 40, 20, 55];
  const camera = cameraForBounds(box, SIZE, insets, { margin: 48 });
  const [x0, y0] = projectAt(camera, SIZE, box[0], box[3]);
  const [x1, y1] = projectAt(camera, SIZE, box[2], box[1]);
  close((x0 + x1) / 2, (412 + 1440) / 2, 1e-6, "centered across");
  close((y0 + y1) / 2, 450, 1e-6, "centered down");
  assert.ok(x0 >= 460 - 1e-6 && x1 <= 1392 + 1e-6 && y0 >= 48 - 1e-6 && y1 <= 852 + 1e-6);
  assert.ok(Math.abs(x1 - x0 - 932) < 1e-6 || Math.abs(y1 - y0 - 804) < 1e-6, "and as large as fits");
  // Above a phone's sheet.
  const phone = { width: 390, height: 844 };
  const low = cameraForBounds([-1, 51, 1, 52], phone, { left: 0, bottom: 400 });
  const [, a] = projectAt(low, phone, 0, 52);
  const [, b] = projectAt(low, phone, 0, 51);
  close((a + b) / 2, (24 + 844 - 424) / 2, 1e-6);
});

test("bounds: one point, across the 180th meridian, a box with no room", () => {
  const point = cameraForBounds([2.35, 48.85, 2.35, 48.85], SIZE, { left: 412, bottom: 0 }, { margin: 48 });
  assert.equal(point.zoom, 10);
  close(projectAt(point, SIZE, 2.35, 48.85)[0], 926, 1e-6);
  assert.equal(cameraForBounds([2, 48, 2, 48], SIZE, null, { maxZoom: 14 }).zoom, 14);

  const fiji = cameraForBounds([177, -19, -179, -16], SIZE, { left: 0, bottom: 0 }, { margin: 48 });
  close(fiji.longitude, 179, 1e-9);
  assert.ok(fiji.zoom > 7, "the short way around");

  const tiny = { width: 200, height: 150 };
  const camera = cameraForBounds([0, 0, 10, 10], tiny, { left: 180, bottom: 140 });
  close(camera.longitude, 5, 1e-9, "the insets are dropped");
  assert.ok(Object.values(cameraForBounds([0, 0, 10, 10], { width: 10, height: 10 }, null)).every(Number.isFinite));
});

test("the default framing", () => {
  const desktop = defaultCamera(SIZE, { left: 412, bottom: 0 });
  close(desktop.zoom, 1.25, 0.05);
  const phone = defaultCamera({ width: 390, height: 844 }, { left: 0, bottom: 72 });
  assert.deepEqual([phone.longitude, phone.zoom], [-40, 0.95]);
  const spot = { lng: 2, lat: 48 };
  assert.deepEqual([4, 14.5, 17].map((zoom) => spotCamera(spot, { zoom }, SIZE).zoom), [7, 16, 17]);
});

test("the bounds of what is shown", () => {
  assert.equal(sceneBounds(scene, new Uint8Array(rows.length), ANY), null);
  const [w, s, e, n] = sceneBounds(scene, slotMask(rows, [11]), ANY);
  assert.deepEqual([w, s], [e, n]);
  close(w, 2.3376, 1e-3);
  const all = sceneBounds(scene, ALL, ANY);
  close(all[0], -179.95, 1e-3);
  close(all[3], 64.1466, 1e-3);
});

// ---- hits ----

test("hits: the edge of a dot and the pad around a click", () => {
  const camera = { longitude: 0, latitude: 0, zoom: 15 };
  const s = buildScene(dots([[0, 0, 2]]), rows);
  const layers = [drawAll(s)];
  const edge = theme.dotRadius(15) + theme.dotStroke(15);
  const at = (x, y) => ({ camera, size: SIZE, x: 720 + x, y: 450 + y });
  assert.equal(topHit(layers, at(0, 0)).i, 0);
  assert.ok(topHit(layers, at(edge - 0.01, 0)));
  assert.equal(topHit(layers, at(edge + 0.01, 0)), null);
  assert.equal(topHit(layers, at(edge * 0.8, edge * 0.8)), null, "a circle, not a square");
  assert.ok(hitsUnder(layers, at(edge + CLICK_PAD - 0.01, 0)).has("active"));
  assert.equal(hitsUnder(layers, at(edge + CLICK_PAD + 0.01, 0)).size, 0);
  assert.equal(hitsUnder(layers, { ...at(edge + 13, 0), pad: 14 }).size, 1, "a finger reaches farther");
  // Smaller dots at world zoom, and nothing under a filter.
  const far = { camera: { ...camera, zoom: 1.3 }, size: SIZE, y: 450 };
  assert.ok(topHit(layers, { ...far, x: 721.5 }));
  assert.equal(topHit(layers, { ...far, x: 722 }), null);
  assert.equal(topHit([drawAll(s, slotMask(rows, [1]))], at(0, 0)), null, "a hidden dot");
});

test("hits: across the 180th meridian and on a repeated world", () => {
  const s = buildScene(dots([[179.999, 0, 2], [-179.999, 0, 1]]), rows);
  const layers = [drawAll(s)];
  const camera = { longitude: 179.999, latitude: 0, zoom: 12 };
  const names = (longitude, lng) => {
    const view = { ...camera, longitude };
    const [x, y] = projectAt(view, SIZE, lng, 0);
    const hit = topHit(layers, { camera: view, size: SIZE, x, y });
    return hit && rows[s.slot[hit.i]].name;
  };
  assert.equal(names(179.999, 179.999), "Bobcat");
  assert.equal(names(179.999, 180.001), "SenseCAP");
  assert.equal(names(-179.999, -180.001), "Bobcat");
  assert.equal(names(-179.999, -179.999), "SenseCAP");
  const world = { longitude: 0, latitude: 0, zoom: 0.8 };
  const [x, y] = projectAt(world, { width: 2400, height: 512 }, 179.999 - 360, 0);
  assert.equal(topHit(layers, { camera: world, size: { width: 2400, height: 512 }, x, y }) !== null, true);
});

test("hits: the topmost dot is the last drawn, and faded dots are passed through", () => {
  const spot = [10, 10];
  const s = buildScene(dots([[...spot, 5], [...spot, 2], [...spot, 0]]), rows);
  const query = { camera: { longitude: 10, latitude: 10, zoom: 12 }, size: SIZE, x: 720, y: 450 };
  const name = (hit) => rows[hit.drawable.scene.slot[hit.i]].name;
  assert.equal(name(topHit([drawAll(s)], query)), "Bobcat");
  const on = slotMask(rows, [0]);
  const layers = [contextDrawable(s, contextShown(s, on, ANY)), drawAll(s, on)];
  assert.equal(name(topHit(layers, query)), "Unknown");
  assert.deepEqual([...hitsUnder(layers, query)].map(([id, list]) => [id, list.length]), [["active", 1]]);
  assert.equal(topHit([contextDrawable(s, contextShown(s, slotMask(rows, [1]), ANY))], query), null);
});

test("lent dots leave the base, come back in their own scene on top, and are hit as themselves", () => {
  const picked = nextPicked(null, [5, 2], rows);
  const lent = lentSlots(rows, picked.accents);
  assert.deepEqual(lent, [row("Linxdot").slot]);
  const on = slotMask(rows, picked.picks);
  const baseShown = sceneShown(scene, on, ANY, lent);
  const top = subScene(scene, lent, "lent");
  assert.equal(top.length, row("Linxdot").located);
  top.base.forEach((i, k) => {
    assert.equal(baseShown[i], 0);
    assert.equal(scene.slot[i], top.slot[k]);
    assert.equal(scene.flags[i], top.flags[k]);
    assert.equal(scene.source[i], top.source[k]);
    assert.equal(scene.position.value[i * 2], top.position.value[k * 2]);
    if (k) assert.ok(top.base[k - 1] < i, "in the same order");
  });
  const rgba = slotRgba(slotHex(rows, picked.accents, false));
  assert.deepEqual([...sceneColors(top, rgba).value.slice(0, 3)], hexToRgb(theme.ACCENTS[0].light));
  // London has a Bobcat, a SenseCAP (not picked) and a Linxdot in one cell.
  const drawables = [contextDrawable(scene, contextShown(scene, on, ANY)), drawable(scene, null, baseShown), drawAll(top, on)];
  const query = { camera: { longitude: -0.12853, latitude: 51.50847, zoom: 15 }, size: SIZE, x: 720, y: 450 };
  const hit = topHit(drawables, query);
  assert.equal(hit.drawable.id, "lent");
  const hits = hitsUnder(drawables, query);
  assert.deepEqual([...hits.keys()], ["active"], "filed under the scene they came from");
  const indices = [...hits.get("active")];
  assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  assert.deepEqual(indices.map((i) => rows[scene.slot[i]].id).sort(), [2, 5]);
});

// ---- a clicked spot ----

test("places under a click: one, ten, and too many", () => {
  const spread = (n) => buildScene(dots(Array.from({ length: n * 2 }, (_, i) => [(i % n) / 100, 1, 2])), rows);
  const all = (s) => Uint32Array.from({ length: s.length }, (_, i) => i);
  for (const n of [1, 10]) assert.equal(spotCells(spread(n), all(spread(n)), 10).length, n);
  assert.equal(spotCells(spread(11), all(spread(11)), 10), null);
  const query = { camera: { longitude: 180, latitude: 0, zoom: 4 }, size: SIZE, x: 800, y: 450 };
  const one = spotAt(spread(1), all(spread(1)), query);
  assert.deepEqual([one.lng, one.lat], [0, 1], "one place centers the spot");
  const two = spotAt(spread(2), all(spread(2)), query);
  assert.ok(two.lng < -175 && two.lng >= -180, "several leave it where the click was, wrapped");
  assert.equal(spotAt(spread(11), all(spread(11)), query).cells, null);
});

const LONDON = Object.keys(hexRows).find((h) => hexRows[h].length === 3);
const londonIndices = () => {
  const list = [];
  for (let i = 0; i < scene.length; i++) if (cellAt({ lng: scene.position.value[i * 2], lat: scene.position.value[i * 2 + 1] }) === LONDON) list.push(i);
  return Uint32Array.from(list);
};
/** API rows as fetchHexGateways returns them. */
const live = (h3) => hexRows[h3].map((g) => ({ address: g.address, name: g.name, makerId: g.maker?.id ?? 0, makerName: g.maker?.name ?? null, dataOnly: !g.capabilities.fullHotspot, gainDbi: null, elevationM: null }));

test("a spot's summary follows picks and filters", () => {
  const indices = londonIndices();
  const count = (picks, filters) => spotSummary(scene, indices, slotMask(rows, picks), flagMask(filters), rows.length);
  const all = count([], { type: "all", traffic: "any" });
  assert.equal(all.total, 3);
  assert.equal(all.bySlot[row("Bobcat").slot], 1);
  assert.equal(count([], { type: "full", traffic: "delivered" }).total, 1);
  assert.equal(count([5], { type: "full", traffic: "any" }).total, 0);
});

test("a spot's count and its named list agree however the filters move after the click", () => {
  const [lng, lat] = [scene.position.value[londonIndices()[0] * 2], scene.position.value[londonIndices()[0] * 2 + 1]];
  const query = { camera: { longitude: lng, latitude: lat, zoom: 16 }, size: SIZE, x: SIZE.width / 2, y: SIZE.height / 2 };
  const states = [];
  for (const picks of [[], [2], [2, 1], [5]]) {
    for (const type of ["all", "full", "data-only"]) for (const traffic of ["any", "delivered", "none"]) states.push({ picks, filters: { type, traffic } });
  }
  let opened = 0;
  for (const at of states) {
    const shown = sceneShown(scene, slotMask(rows, at.picks), flagMask(at.filters));
    const hits = hitsUnder([drawable(scene, null, shown)], query).get(scene.id);
    if (!hits) continue;
    opened++;
    const spot = spotAt(scene, hits, query);
    const cells = recordsAt(scene, spot.cells, spot.indices).map((list) => joinCell(list, live(LONDON), slotOf));
    for (const { picks, filters } of states) {
      const on = slotMask(rows, picks);
      const summary = spotSummary(scene, spot.indices, on, flagMask(filters), rows.length);
      const names = spotRows(cells, on, filters, slotOf);
      const what = JSON.stringify([at, { picks, filters }]);
      assert.equal(summary.total, names.length, what);
      for (const r of rows) assert.equal(summary.bySlot[r.slot], names.filter((n) => n.slot === r.slot).length, what);
    }
    assert.equal(spotSummary(scene, spot.indices, slotMask(rows, at.picks), flagMask(at.filters), rows.length).total, hits.length, "as clicked");
  }
  assert.equal(opened, 22, "every state that shows a Hotspot there opens the spot");
});

test("the file's records and the live rows are joined by order", () => {
  const cells = spotCells(scene, londonIndices());
  assert.equal(cells.length, 1);
  assert.equal(cellAt(cells[0]), LONDON);
  const [list] = recordsAt(scene, cells, londonIndices());
  assert.deepEqual(list.map((r) => rows[r.slot].id), [2, 1, 5], "address order");
  assert.ok(list[0].source < list[1].source && list[1].source < list[2].source);

  const shuffled = live(LONDON).reverse();
  const joined = joinCell(list, shuffled, slotOf);
  assert.equal(joined.exact, true);
  assert.deepEqual(joined.rows.map((r) => [r.makerId, r.delivered]), [[2, true], [1, false], [5, true]]);

  const differs = (what, change) => {
    const got = joinCell(list, change(live(LONDON)), slotOf);
    assert.equal(got.exact, false, what);
    assert.ok(got.rows.every((r) => r.delivered === null), what);
  };
  differs("a row gone", (r) => r.slice(1));
  differs("a row more", (r) => [...r, { ...r[0], address: "zz" }]);
  differs("another manufacturer", (r) => r.map((x, i) => (i ? x : { ...x, makerId: 3 })));
  differs("another type", (r) => r.map((x, i) => (i ? x : { ...x, dataOnly: true })));
  differs("nobody left", () => []);
});

test("a spot's rows honor the traffic filter only where it is known", () => {
  const [list] = recordsAt(scene, spotCells(scene, londonIndices()), londonIndices());
  const exact = joinCell(list, live(LONDON), slotOf);
  const stale = joinCell(list, live(LONDON).slice(0, 2), slotOf);
  const ids = (cells, picks, filters) => spotRows(cells, slotMask(rows, picks), filters, slotOf).map((r) => r.makerId);
  const any = { type: "all", traffic: "any" };
  assert.deepEqual(ids([exact], [], any), rows.filter((r) => [1, 2, 5].includes(r.id)).map((r) => r.id), "by manufacturer in list order");
  assert.deepEqual(ids([exact], [], { type: "all", traffic: "none" }), [1]);
  assert.deepEqual(ids([exact], [5], any), [5]);
  assert.deepEqual(ids([exact], [], { type: "data-only", traffic: "any" }), [5]);
  assert.equal(ids([stale], [], { type: "all", traffic: "none" }).length, 2, "unknown, so not filtered");
  assert.deepEqual(ids([{ error: new Error("x") }, exact], [5], any), [5], "a failed place has no rows");
  const named = (name, address) => ({ address, name, makerId: 2, dataOnly: false, delivered: null });
  const sorted = spotRows([{ rows: [named("B", "1"), named("A", "3"), named("A", "2")] }], ALL, any, slotOf);
  assert.deepEqual(sorted.map((r) => r.address), ["2", "3", "1"], "then name, then address");

  assert.equal(spotNote([exact], "none"), null);
  assert.equal(spotNote([exact, stale], "any"), "difference");
  assert.equal(spotNote([exact, stale], "none"), "traffic");
  assert.equal(spotNote([{ ...exact, truncated: true }], "any"), "difference");
  assert.equal(spotNote([exact, { error: new Error("x") }], "any"), null);
});

// ---- URL ----

const DEFAULTS = { picks: [], type: "all", traffic: "any", scope: "network", camera: null };
const parse = (search) => readUrlState(new URLSearchParams(search));

test("URL: defaults are an empty query, and a full state makes the round trip", () => {
  assert.equal(writeUrlState(DEFAULTS), "");
  assert.deepEqual(parse(""), DEFAULTS);
  const state = { picks: [17, 2, "other", 0], type: "full", traffic: "delivered", scope: "view", camera: { latitude: 51.5074, longitude: -0.1278, zoom: 9.5 } };
  const query = writeUrlState(state);
  assert.equal(query, "makers=17,2,other,unknown&type=full&traffic=delivered&scope=view&at=51.5074,-0.1278,9.5");
  assert.deepEqual(parse(query), state);
});

test("URL: the camera is written short, and only when it is given", () => {
  const at = (latitude, longitude, zoom) => writeUrlState({ camera: { latitude, longitude, zoom } });
  assert.equal(at(51.50000001, -0.12345678, 9.499), "at=51.5,-0.1235,9.5");
  assert.equal(at(-0.00001, 0.00004, 3), "at=0,0,3");
  assert.equal(writeUrlState({ scope: "view" }), "scope=view");
});

test("URL: malformed values fall back, each on its own", () => {
  assert.deepEqual(parse("makers=2,x,-1,0,65536,123456,2,1.5,,other&type=huge&traffic=&scope=world").picks, [2, "other"]);
  assert.deepEqual({ ...parse("type=huge&traffic=yes&scope=world") }, DEFAULTS);
  assert.equal(parse(`makers=${Array.from({ length: 70 }, (_, i) => i + 1)}`).picks.length, MAX_PICKS);
  for (const bad of ["1,2", "1,2,3,4", "91,0,3", "0,181,3", "0,0,-1", "a,0,3", "1e1,0,3", "0,0,", "0, 0,3", "+1,0,3", "0,0,.5", "0,0,1.123456789"]) {
    assert.equal(readUrlState(new URLSearchParams({ at: bad })).camera, null, bad);
  }
  assert.deepEqual(parse("at=-85,180,0.5").camera, { latitude: -85, longitude: 180, zoom: 0.5 });
});

test("URL: every camera the map can be at is read back as itself", () => {
  for (const height of [300, 540, 600, 700, 900, 1400]) {
    const size = { width: 1280, height };
    for (const latitude of [-90, 0, 90]) {
      for (const longitude of [-180, 10, 180]) {
        for (const zoom of [0, 0.4, 14, 99]) {
          const camera = fitCamera({ longitude, latitude, zoom }, size);
          const read = parse(writeUrlState({ camera })).camera;
          assert.ok(read, JSON.stringify([height, camera]));
          const again = fitCamera(read, size);
          close(again.zoom, camera.zoom, 0.005 + 1e-9);
          close(again.longitude, camera.longitude, 1e-4);
          // Four decimals, or where the rounded zoom moves the farthest latitude: a few pixels.
          const px = Math.abs(projectAt(camera, size, 0, again.latitude)[1] - height / 2);
          assert.ok(Math.abs(again.latitude - camera.latitude) <= 1e-4 || px < 6, `${JSON.stringify([height, camera, again])} ${px}`);
        }
      }
    }
  }
  assert.equal(fitCamera(parse("at=0,0,40").camera, SIZE).zoom, MAX_ZOOM);
});

// ---- formatting ----

test("numbers and dates", () => {
  assert.equal(fmtCount(119881), "119,881");
  assert.deepEqual(
    [[0, 10], [0, 0], [1, 100000], [5, 10000], [441, 1000], [99999, 100000], [7, 7]].map(([n, t]) => fmtShare(n, t)),
    ["0%", "0%", "<0.1%", "0.1%", "44.1%", "99.9%", "100%"],
  );
  assert.equal(fmtDay("2026-12-23"), "Dec 23");
  assert.equal(fmtDay("2026-12-23", { year: true }), "Dec 23, 2026");
  assert.equal(fmtDay("soon"), "soon");
  assert.equal(daysSince("2026-12-23", Date.parse("2026-12-24T00:00:00Z")), 1);
  assert.equal(daysSince("2026-12-23", Date.parse("2026-12-26T23:59:00Z")), 3);
});

test("the encoder round-trips a build's own coordinates", () => {
  const again = Array.from({ length: records.length }, (_, i) => ({ lng: records.lng[i] / 1e5, lat: records.lat[i] / 1e5, maker: records.maker[i], flags: records.flags[i], address: String(i).padStart(4, "0") }));
  assert.deepEqual(encodeMakersMap(again), bytes);
});

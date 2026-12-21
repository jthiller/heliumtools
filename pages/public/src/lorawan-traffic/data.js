// View model for the LoRaWAN Traffic Map. Pure: no DOM, no fetch, no React, no map
// library, so it runs in the browser and in the Node test runner. The reads it
// works on come from lib/iotStatusApi.js (fetchNetworkTraffic, fetchOuiTraffic).
import { labelOuis } from "../lib/wellKnownOuis.js";

export const WINDOWS = ["1d", "7d", "30d"];
export const DEFAULT_WINDOW = "30d";
/** A point's packet count field per window. */
export const PROP = { "1d": "p1", "7d": "p7", "30d": "p30" };

// ---- palette ----
// Twenty colors on a golden-angle hue ramp (hue i * 137.508°, alternating
// saturation and lightness), handed out by rank (busiest OUI first) and cycled
// past twenty. Neighbouring ranks land far apart on the wheel.
export const PALETTE = [
  "#e74040", "#2dbe57", "#851ad1", "#d6c651", "#1ab2d1", "#be2d7b", "#6ae740", "#332dbe",
  "#d1571a", "#51d6a5", "#c21ad1", "#a0be2d", "#4094e7", "#be2d4b", "#1ad129", "#8451d6",
  "#d1941a", "#2dbeb8", "#e740bd", "#6fbe2d",
];
export const palette = (i) => PALETTE[i % PALETTE.length];
export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// ---- OUI rows ----

/**
 * The index's OUIs (one per LoRaWAN network operator) as the page shows them:
 * busiest first by 30-day packets (ties by id), colored by that rank, and named
 * from Helium's well-known list where it has them. `names` is the Map from fetchWellKnownOuiNames, or null
 * when the list didn't load (every OUI then reads "OUI <n>").
 */
export function buildOuiRows(index, names) {
  const sorted = [...index.ouis].sort((a, b) => b.packets["30d"] - a.packets["30d"] || a.oui - b.oui);
  const labels = labelOuis(sorted.map((o) => o.oui), names);
  return sorted.map((o, i) => ({
    oui: o.oui,
    name: labels[i].fullName,
    color: palette(i),
    rgb: hexToRgb(palette(i)),
    rank: i,
    hotspots: o.hotspots,
    packets: o.packets,
    search: `${o.oui} oui ${o.oui} ${labels[i].fullName ?? ""}`.toLowerCase(),
  }));
}

/** An operator in words: its well-known name with its OUI number, or the number alone. */
export const ouiLabel = (row) => (row.name ? `${row.name} (OUI ${row.oui})` : `OUI ${row.oui}`);

// ---- maker rows ----
// A Hotspot's manufacturer is its maker on Helium: the NFT collection it was
// issued into. The index lists each maker with its Hotspots and packets per
// window; a per-OUI file tags each point with the maker's id.

/** The maker id a point carries when the API has none for it. Also the Unknown row's id. */
export const UNKNOWN_MAKER = 0;
/** Makers ranked past the palette's first 19 colors share this one. */
export const MAKER_TAIL_COLOR = "#8b9099";
/**
 * "Unknown manufacturer": a neutral gray, set apart by having no hue and by
 * drawing first, at the bottom of the manufacturer scene. Being lighter than
 * the tail makes it recede only on the light basemap; on the dark one it is
 * among the brighter marks, and the draw order is what keeps it under.
 */
export const MAKER_UNKNOWN_COLOR = "#c3c7cd";
/**
 * How many makers get their own color. One short of the palette, not all of
 * it and not cycled: a cycled palette paints rank 20 in rank 0's red, and a
 * small maker drawn on top of the biggest one in the same color disappears.
 */
const MAKER_COLORS = PALETTE.length - 1;

/** A maker in words: its collection's on-chain name, with the two names that need translating. */
export function makerName(row) {
  if (row.id === UNKNOWN_MAKER) return "Unknown manufacturer";
  if (row.name === "DATAONLY") return "Data-only Hotspots";
  return row.name ?? "Unnamed collection";
}

/**
 * Whether a build carries maker data. One rule for the page and every agent
 * tool: a build with `makers: []` (the API resolved none yet) has none, not
 * zero rows with everything unknown, so the manufacturer view, the summary
 * and the per-Hotspot maker field all say "no manufacturer data" together.
 */
export const hasMakerData = (index) => !!index.makers?.length;

/**
 * The index's makers as the page shows them: most 30-day Hotspots first (ties
 * by id), colored by that rank with a gray tail, then one "Unknown
 * manufacturer" row (id UNKNOWN_MAKER) holding what no maker row does. Ranked
 * by Hotspots, not packets as operators are: this is a fleet breakdown, and it
 * makes rank the draw order. `name` is the display name (makerName). Null when
 * the build has no maker data, or lists none: the page then has no
 * manufacturer view.
 */
export function buildMakerRows(index) {
  if (!hasMakerData(index)) return null;
  const sorted = [...index.makers].sort((a, b) => b.hotspots["30d"] - a.hotspots["30d"] || a.id - b.id);
  // What no maker holds, as one more maker, last.
  sorted.push({ id: UNKNOWN_MAKER, name: null, collection: null, ...index.makersUnresolved });
  return sorted.map((m, i) => {
    const color = m.id === UNKNOWN_MAKER ? MAKER_UNKNOWN_COLOR : i < MAKER_COLORS ? palette(i) : MAKER_TAIL_COLOR;
    const name = makerName(m);
    return {
      id: m.id,
      name,
      collection: m.collection,
      color,
      rgb: hexToRgb(color),
      rank: i,
      hotspots: m.hotspots,
      packets: m.packets,
      search: `${name} ${m.name ?? ""}`.toLowerCase(),
    };
  });
}

/**
 * A dense lookup from maker id to the row's slot in `makerRows`, read through
 * atId. This and atId are the one place the rule "an id no row lists reads as
 * Unknown" lives (the index and a file from builds either side of a publish):
 * the Unknown row is id 0, so `slots[0]` is its slot.
 */
function makerSlots(makerRows) {
  let maxId = 0;
  for (const row of makerRows) if (row.id > maxId) maxId = row.id;
  const unknown = makerRows.findIndex((row) => row.id === UNKNOWN_MAKER);
  const slots = new Uint16Array(maxId + 1).fill(unknown);
  makerRows.forEach((row, i) => {
    slots[row.id] = i;
  });
  return slots;
}
/** A dense by-id array's entry for `id`; an id past it, or none, reads as id 0's. */
const atId = (dense, id) => (id > 0 && id < dense.length ? dense[id] : dense[0]);

/**
 * The maker row for a maker id, "Unknown manufacturer" for an id no row lists
 * or none: makerRows' one lookup, for the page's tooltip and clicked spot and
 * the agent tools.
 */
export function makerLookup(makerRows) {
  const slots = makerSlots(makerRows);
  return (id) => makerRows[atId(slots, id)];
}

/**
 * The maker filter as a dense pass/fail by maker id (1 = shown, read through
 * atId), or null when it filters nothing. `makers` is { rows, on }: the maker
 * rows and the Set of ids switched on, `on` null for every maker. Derived from
 * makerSlots, so the Unknown rule is the same; `slots` is passed by a caller
 * that already has them.
 */
function makerPass(makers, slots = null) {
  if (!makers?.rows || !makers.on) return null;
  const { rows, on } = makers;
  return (slots ?? makerSlots(rows)).map((slot) => (on.has(rows[slot].id) ? 1 : 0));
}
const passes = (pass, id) => atId(pass, id) === 1;

// ---- packet range ----

export const SLIDER_MAX = 1000;

/**
 * Whether a count passes the packet range. With the upper handle at the end of
 * the track (`open`) there is no upper bound: the index and a per-OUI file can
 * come from different builds around a nightly publish, and a point above the
 * index's maxPackets must still show at full range.
 */
export const inRange = (p, lo, hi, open) => p >= lo && (open || p <= hi);

/** Slider position (0..SLIDER_MAX, log scale) to a packet threshold in 1..max. */
export function sliderToThreshold(pos, max) {
  if (pos <= 0) return 1;
  if (pos >= SLIDER_MAX) return max;
  return Math.min(max, Math.max(1, Math.round(10 ** ((pos / SLIDER_MAX) * Math.log10(max)))));
}

export function thresholdToSlider(threshold, max) {
  if (threshold <= 1 || max <= 1) return 0;
  if (threshold >= max) return SLIDER_MAX;
  return Math.round(Math.min(1, Math.log10(threshold) / Math.log10(max)) * SLIDER_MAX);
}

/**
 * A stored range fitted to a window whose busiest count is `max`: the lower
 * bound is clamped into [1, max]; an open upper bound sits at `max`, and a set
 * one is clamped into [lo, max] and counts as open once it reaches `max`.
 */
export function clampRange({ lo, hi, open }, max) {
  const nextLo = Math.min(Math.max(1, lo), max);
  const nextHi = open ? max : Math.min(Math.max(hi, nextLo), max);
  return { lo: nextLo, hi: nextHi, open: open || nextHi >= max };
}

const fmt = (n) => n.toLocaleString("en-US");

export function rangeLabel({ lo, hi, open }) {
  if (open) return lo <= 1 ? "any number of packets" : `at least ${fmt(lo)} packets`;
  return `${fmt(lo)} to ${fmt(hi)} packets`;
}

// ---- dots ----

/** Largest dot radius (px), at a million packets and beyond. */
export const MAX_RADIUS = 11;
const RADIUS_STOPS = [[0, 2.5], [2, 4], [4, 7], [6, MAX_RADIUS]];

/** Dot radius in px: linear between stops on log10(packets). */
export function radiusFor(packets) {
  const x = Math.log10(Math.max(1, packets));
  for (let i = 1; i < RADIUS_STOPS.length; i++) {
    const [x1, r1] = RADIUS_STOPS[i];
    if (x <= x1) {
      const [x0, r0] = RADIUS_STOPS[i - 1];
      return r0 + ((x - x0) / (x1 - x0)) * (r1 - r0);
    }
  }
  return MAX_RADIUS;
}

// ---- what is shown ----

/**
 * Small integer ids for a layer's Hotspots, index-aligned with its points, from
 * a registry shared by every layer of one load. They let countShown() count
 * unique Hotspots with a typed-array check instead of a Set of 51-character
 * keys on every slider move.
 */
export function assignHotspotIds(points, registry) {
  const ids = new Uint32Array(points.length);
  for (let i = 0; i < points.length; i++) {
    let id = registry.get(points[i].address);
    if (id === undefined) registry.set(points[i].address, (id = registry.size));
    ids[i] = id;
  }
  return ids;
}

/**
 * Counts for the current filters. `layers` is Map oui -> { points, ids }.
 * Per OUI: `pass`, its located Hotspots inside the packet range, and
 * `passPackets`, their packets. Across the OUIs in `enabled`: `unique`
 * Hotspots (one delivering for two OUIs counts once) and `packets`.
 * `scratch` is { seen: Uint32Array, epoch } and is reused between calls: a
 * fresh epoch empties `seen` without clearing it.
 *
 * `makers` (optional, { rows, on }: the maker rows and the ids switched on,
 * `on` null for all) adds the maker filter. `perMaker: true` (it needs
 * `makers`) also returns `perMaker`, which only the manufacturer picker and
 * the agent read, so the operator view doesn't tally it for every dot on
 * every filter move. Each row's count is
 * what it would show if switched on, under the OTHER dimension's filter: an
 * operator's `pass` counts its dots whose maker is on, and a maker's counts
 * the dots of its Hotspots on the operators that are on. `perMaker` is Map id
 * -> { pass, passPackets }, and its `pass` counts UNIQUE Hotspots: a per-OUI
 * file holds a Hotspot once, so an operator's count is unique by construction,
 * but a maker's Hotspot is in every file it delivered for, so it takes a
 * second epoch array over the same ids (`scratch.seenMaker`, made here when
 * missing). `unique` and `packets` are then the dots that draw: operator on
 * and maker on. Without `makers` the result is exactly as before.
 */
export function countShown({ rows, layers, enabled, win, range, scratch, makers = null, perMaker: tally = false }) {
  const key = PROP[win];
  const { lo, hi, open } = range;
  const epoch = ++scratch.epoch;
  const { seen } = scratch;
  const perOui = new Map();
  const slots = tally && makers?.rows ? makerSlots(makers.rows) : null;
  const makerOn = makerPass(makers, slots);
  let seenMaker = null;
  let makerHotspots = null;
  let makerPackets = null;
  if (slots) {
    if (scratch.seenMaker?.length !== seen.length) scratch.seenMaker = new Uint32Array(seen.length);
    seenMaker = scratch.seenMaker;
    makerHotspots = new Uint32Array(makers.rows.length);
    makerPackets = new Float64Array(makers.rows.length);
  }
  let unique = 0;
  let packets = 0;
  for (const row of rows) {
    const layer = layers.get(row.oui);
    const on = enabled.has(row.oui);
    let pass = 0;
    let passPackets = 0;
    if (layer) {
      const { points, ids } = layer;
      for (let i = 0; i < points.length; i++) {
        const p = points[i][key];
        if (p <= 0 || !inRange(p, lo, hi, open)) continue;
        if (slots && on) {
          const slot = atId(slots, points[i].maker);
          makerPackets[slot] += p;
          if (seenMaker[ids[i]] !== epoch) {
            seenMaker[ids[i]] = epoch;
            makerHotspots[slot]++;
          }
        }
        if (makerOn && !passes(makerOn, points[i].maker)) continue;
        pass++;
        passPackets += p;
        if (on && seen[ids[i]] !== epoch) {
          seen[ids[i]] = epoch;
          unique++;
        }
      }
    }
    if (on) packets += passPackets;
    perOui.set(row.oui, { pass, passPackets, loaded: !!layer });
  }
  if (!slots) return { perOui, unique, packets };
  const perMaker = new Map(makers.rows.map((row, i) => [row.id, { pass: makerHotspots[i], passPackets: makerPackets[i] }]));
  return { perOui, perMaker, unique, packets };
}

/**
 * [west, south, east, north] over the given OUIs' points, or null if none.
 * `makers` ({ rows, on }, optional) keeps only the points whose maker is on.
 */
export function boundsOf(layers, ouis, makers = null) {
  const pass = makerPass(makers);
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const oui of ouis) {
    const points = layers.get(oui)?.points;
    if (!points) continue;
    for (const { lng, lat, maker } of points) {
      if (pass && !passes(pass, maker)) continue;
      if (lng < w) w = lng;
      if (lng > e) e = lng;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

// ---- the drawn scene ----

/** Outline width (px) around every dot. */
export const STROKE_WIDTH = 0.6;

/**
 * Every loaded dot as flat arrays, in the order the map draws them: operator
 * by operator along `order` (a later one on top), each in its file's order.
 * One layer draws the whole network from these in a single call, and the
 * page's own hit test reads the same arrays, so what is drawn and what can be
 * hovered or clicked can't drift apart.
 *   positions  Float64Array, [lng, lat] per dot
 *   colors     Uint8Array, [r, g, b, alpha] per dot: its operator's color
 *   points     the point objects, for what a hit names
 *   rowIndex   Uint16Array, each dot's operator as an index into `rows`
 */
export function buildScene(order, layers, alpha = 255) {
  let length = 0;
  for (const row of order) length += layers.get(row.oui)?.points.length ?? 0;
  const positions = new Float64Array(length * 2);
  const colors = new Uint8Array(length * 4);
  const points = new Array(length);
  const rowIndex = new Uint16Array(length);
  const rows = [];
  let i = 0;
  for (const row of order) {
    const list = layers.get(row.oui)?.points;
    if (!list?.length) continue;
    const r = rows.push(row) - 1;
    const [red, green, blue] = row.rgb;
    for (const point of list) {
      positions[i * 2] = point.lng;
      positions[i * 2 + 1] = point.lat;
      colors[i * 4] = red;
      colors[i * 4 + 1] = green;
      colors[i * 4 + 2] = blue;
      colors[i * 4 + 3] = alpha;
      points[i] = point;
      rowIndex[i] = r;
      i++;
    }
  }
  return { length, positions, colors, points, rowIndex, rows };
}

/**
 * The manufacturer view's scene: the same dots and the same shape as
 * buildScene (`rows` and `rowIndex` are still OPERATOR rows, so the hit tests,
 * the tooltip and the click list read it unchanged), drawn maker by maker and
 * colored by maker. Bottom to top: "Unknown manufacturer", then the gray
 * tail (makers ranked past the palette, largest first), then the colored
 * makers largest first, so the smallest COLORED maker sits on top; within a
 * maker, the operator draw order. The tail goes under the colors, not on top
 * by rank: one gray cannot tell seventeen makers apart, and drawn last it only
 * hides, in every dense area, the colors that can. The tail is still listed,
 * counted and filterable in the picker. Recoloring buildScene's arrays would
 * be cheaper but would leave the small colored makers buried under the three
 * biggest, whichever operator they delivered for. A counting sort: one pass
 * to size each maker's run, one to fill it. `makerOrder` is buildMakerRows'
 * rows, whose index is the rank.
 */
export function buildMakerScene(makerOrder, order, layers, alpha = 255) {
  const slots = makerSlots(makerOrder);
  const unknown = slots[0];
  const sizes = new Uint32Array(makerOrder.length);
  let length = 0;
  for (const row of order) {
    const list = layers.get(row.oui)?.points;
    if (!list) continue;
    for (const point of list) sizes[atId(slots, point.maker)]++;
    length += list.length;
  }
  // Each maker's first dot: Unknown's run, then the gray tail by rank, then
  // the colored makers by rank.
  const runs = [unknown];
  for (let k = MAKER_COLORS; k < makerOrder.length; k++) if (k !== unknown) runs.push(k);
  for (let k = 0; k < Math.min(MAKER_COLORS, makerOrder.length); k++) if (k !== unknown) runs.push(k);
  const next = new Uint32Array(makerOrder.length);
  let at = 0;
  for (const k of runs) {
    next[k] = at;
    at += sizes[k];
  }
  const positions = new Float64Array(length * 2);
  const colors = new Uint8Array(length * 4);
  const points = new Array(length);
  const rowIndex = new Uint16Array(length);
  const rows = [];
  for (const row of order) {
    const list = layers.get(row.oui)?.points;
    if (!list?.length) continue;
    const r = rows.push(row) - 1;
    for (const point of list) {
      const slot = atId(slots, point.maker);
      const i = next[slot]++;
      const [red, green, blue] = makerOrder[slot].rgb;
      positions[i * 2] = point.lng;
      positions[i * 2 + 1] = point.lat;
      colors[i * 4] = red;
      colors[i * 4 + 1] = green;
      colors[i * 4 + 2] = blue;
      colors[i * 4 + 3] = alpha;
      points[i] = point;
      rowIndex[i] = r;
    }
  }
  return { length, positions, colors, points, rowIndex, rows };
}

/**
 * Each dot's drawn size under the filters, index-aligned with the scene:
 * `radius` (px, by its packets in the window) and `lineWidth` (its outline).
 * Both are 0 for a dot the filters hide (operator switched off, maker switched
 * off, no packets in the window, outside the packet range), so it draws
 * nothing and can't be hit. These two arrays are all that is rebuilt when a
 * filter moves. `makers` ({ rows, on }, optional) is the maker filter.
 */
export function sceneSizes(scene, { enabled, win, range, makers = null }) {
  const key = PROP[win];
  const { lo, hi, open } = range;
  const { length, points, rowIndex } = scene;
  const on = scene.rows.map((row) => enabled.has(row.oui));
  const pass = makerPass(makers);
  const radius = new Float32Array(length);
  const lineWidth = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    if (!on[rowIndex[i]]) continue;
    if (pass && !passes(pass, points[i].maker)) continue;
    const p = points[i][key];
    if (p <= 0 || !inRange(p, lo, hi, open)) continue;
    radius[i] = radiusFor(p);
    lineWidth[i] = STROKE_WIDTH;
  }
  return { radius, lineWidth };
}

// ---- hovering and clicking the map ----

/** How far (px) around the click a dot still counts as clicked. */
export const CLICK_PAD = 6;

/**
 * A test for "does dot i's drawn circle come within `pad` px of (x, y)".
 * `project` maps [lng, lat] to screen px and `unproject` the reverse (a
 * deck.gl viewport's). Only dots inside the lng/lat box that can reach the
 * spot are projected; the rest are skipped on two comparisons.
 */
function reachTest(scene, radius, { x, y, pad, project, unproject }) {
  const reach = pad + MAX_RADIUS + STROKE_WIDTH;
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => unproject([x + sx * reach, y + sy * reach]));
  const west = Math.min(...corners.map((c) => c[0]));
  const east = Math.max(...corners.map((c) => c[0]));
  const south = Math.min(...corners.map((c) => c[1]));
  const north = Math.max(...corners.map((c) => c[1]));
  const { positions } = scene;
  return (i) => {
    const size = radius[i];
    if (size === 0) return false;
    const lng = positions[i * 2];
    if (lng < west || lng > east) return false;
    const lat = positions[i * 2 + 1];
    if (lat < south || lat > north) return false;
    const [px, py] = project([lng, lat]);
    const dx = Math.max(Math.abs(px - x) - pad, 0);
    const dy = Math.max(Math.abs(py - y) - pad, 0);
    const r = size + STROKE_WIDTH;
    return dx * dx + dy * dy <= r * r;
  };
}

/**
 * The dot drawn on top at (x, y): the index of the last drawn dot whose circle
 * covers that spot, or -1 over empty map. `radius` is sceneSizes().radius. The
 * map's hover reads this instead of a GPU picking pass.
 */
export function topDotAt(scene, radius, { x, y, project, unproject }) {
  const touches = reachTest(scene, radius, { x, y, pad: 0, project, unproject });
  for (let i = scene.length - 1; i >= 0; i--) if (touches(i)) return i;
  return -1;
}

/**
 * Every shown dot under a click: the dots whose drawn circle comes within
 * CLICK_PAD px of (x, y), as [{ oui, point }] in draw order.
 */
export function hitsNear(scene, radius, { x, y, project, unproject }) {
  const touches = reachTest(scene, radius, { x, y, pad: CLICK_PAD, project, unproject });
  const hits = [];
  for (let i = 0; i < scene.length; i++) {
    if (touches(i)) hits.push({ oui: scene.rows[scene.rowIndex[i]].oui, point: scene.points[i] });
  }
  return hits;
}

/** Whether a point draws a dot under the filters: packets in the window, inside the packet range. */
export function isShown(point, win, { lo, hi, open }) {
  const p = point[PROP[win]];
  return p > 0 && inRange(p, lo, hi, open);
}

/**
 * The clicked dots the map still shows under the current filters: operator
 * switched on, maker switched on (`makers`, { rows, on }, optional), packets
 * in the window, inside the packet range. A clicked spot's list is built from
 * these, so it never names a Hotspot whose dot is gone. Returns [] when
 * nothing at the spot is shown any more.
 */
export function shownHits(hits, { enabled, win, range, makers = null }) {
  const pass = makerPass(makers);
  return hits.filter(({ oui, point }) => enabled.has(oui) && (!pass || passes(pass, point.maker)) && isShown(point, win, range));
}

/**
 * Clicked dots grouped into one row per Hotspot, busiest first: { address,
 * lng, lat, maker, total, per: [{ oui, packets }] } with `per` busiest first
 * too. `maker` is the Hotspot's maker id (one per Hotspot, so its first dot
 * says it), UNKNOWN_MAKER when the point carries none.
 * `sameSpot` says whether every row shares one coordinate.
 */
export function groupHits(hits, win) {
  const key = PROP[win];
  const byAddress = new Map();
  for (const { oui, point } of hits) {
    let row = byAddress.get(point.address);
    if (!row) byAddress.set(point.address, (row = { address: point.address, lng: point.lng, lat: point.lat, maker: point.maker ?? UNKNOWN_MAKER, total: 0, per: [] }));
    if (row.per.some((x) => x.oui === oui)) continue;
    row.per.push({ oui, packets: point[key] });
    row.total += point[key];
  }
  const rows = [...byAddress.values()].sort((a, b) => b.total - a.total || (a.address < b.address ? -1 : 1));
  for (const row of rows) row.per.sort((a, b) => b.packets - a.packets || a.oui - b.oui);
  const sameSpot = rows.every((r) => r.lng === rows[0].lng && r.lat === rows[0].lat);
  return { rows, sameSpot };
}

// ---- agent requests ----

/**
 * Why a show-lorawan-traffic request can't be applied to this load, or null.
 * `ouis` and `makers` are id lists or null (every one); `by` is "operator" or
 * "maker". An unknown OUI or maker id is an error, not a silent no-op, and so
 * is asking a build without maker data (`makerRows` null) for the manufacturer
 * view or a maker filter: falling back to operators would hand the agent
 * counts for a map it didn't ask for. The page's showTraffic throws this.
 */
export function showTrafficError({ index, rows, makerRows }, { ouis = null, by = "operator", makers = null }) {
  const knownOuis = new Set(rows.map((r) => r.oui));
  const unknownOuis = (ouis || []).filter((oui) => !knownOuis.has(oui));
  if (unknownOuis.length) {
    return `no operator with OUI ${unknownOuis.join(", ")} delivered packets in the 30 days to ${index.dataThrough}. get-lorawan-traffic-summary lists the ones that did.`;
  }
  if (!makerRows && (by === "maker" || makers)) {
    return `this build of the traffic data (through ${index.dataThrough}) has no manufacturer data yet, so the map can only be colored and filtered by operator.`;
  }
  const knownMakers = new Set((makerRows ?? []).map((r) => r.id));
  const unknownMakers = (makers || []).filter((id) => !knownMakers.has(id));
  if (unknownMakers.length) {
    return `no manufacturer with maker id ${unknownMakers.join(", ")} is in the build through ${index.dataThrough}. get-lorawan-traffic-summary lists the ones that are.`;
  }
  return null;
}

// ---- URL state ----
// ?window=7d&ouis=12,691&min=100&max=5000&by=maker&makers=3,7. Every
// parameter is optional: the defaults are the 30-day window, every OUI, the
// full packet range, the operator view and every maker.

/** An id-list parameter: null when absent or with no valid id (every one), [] for "none", else the ids deduped. */
function readIdList(params, name) {
  const raw = params.get(name);
  if (raw === "none") return [];
  if (!raw) return null;
  const ids = raw.split(",").map((s) => (/^\d{1,9}$/.test(s) ? Number(s) : NaN)).filter(Number.isInteger);
  return ids.length ? [...new Set(ids)] : null;
}

/** Parse the URL's filters. Unknown or malformed values fall back to defaults. */
export function readUrlState(params) {
  const win = WINDOWS.includes(params.get("window")) ? params.get("window") : DEFAULT_WINDOW;
  const ouis = readIdList(params, "ouis"); // null = every OUI
  const whole = (name) => (/^\d{1,12}$/.test(params.get(name) || "") ? Math.max(1, Number(params.get(name))) : null);
  return { win, ouis, min: whole("min"), max: whole("max") };
}

/**
 * Parse the URL's view and maker filter: `by` ("operator", or "maker" for
 * by=maker) and `makers` (null = every maker, [] for makers=none, else ids;
 * 0 is "Unknown manufacturer"). Kept apart from readUrlState so its result,
 * which the page and tests read whole, keeps its shape. An id no maker row
 * lists is dropped by the page, as an unknown OUI is.
 */
export function readMakerUrlState(params) {
  const by = params.get("by") === "maker" ? "maker" : "operator";
  return { by, makers: readIdList(params, "makers") };
}

/**
 * The query string for the current filters ("" at the defaults). `by`,
 * `enabledMakers` and `allMakers` (ids) are optional and written after the
 * rest, so a URL without them reads as it always did. A build with no makers
 * writes nothing about them whether `enabledMakers` is null or an empty Set
 * beside an empty `allMakers`.
 */
export function writeUrlState({ win, enabled, allOuis, range, by = "operator", enabledMakers = null, allMakers = [] }) {
  const params = new URLSearchParams();
  if (win !== DEFAULT_WINDOW) params.set("window", win);
  if (enabled.size !== allOuis.length) {
    params.set("ouis", enabled.size ? allOuis.filter((oui) => enabled.has(oui)).sort((a, b) => a - b).join(",") : "none");
  }
  if (range.lo > 1) params.set("min", String(range.lo));
  if (!range.open) params.set("max", String(range.hi));
  if (by === "maker") params.set("by", "maker");
  if (enabledMakers && enabledMakers.size !== allMakers.length) {
    params.set("makers", enabledMakers.size ? allMakers.filter((id) => enabledMakers.has(id)).sort((a, b) => a - b).join(",") : "none");
  }
  // Commas are legal in a query string; keep them readable.
  return params.toString().replace(/%2C/g, ",");
}

// ---- dates ----

/** "2026-11-09" as "Nov 9" (the data days are UTC calendar days). */
export function fmtDay(day, { year = false } = {}) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(year ? { year: "numeric" } : null) });
}

/** A window's dates: "Nov 9", or "Oct 11 to Nov 9". */
export function fmtWindow({ start, end }) {
  return start === end ? fmtDay(end) : `${fmtDay(start)} to ${fmtDay(end)}`;
}

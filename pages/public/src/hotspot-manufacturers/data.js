// View model for the manufacturer map. Pure: no DOM, no fetch, no React, no map
// library, so it runs in the browser and in the Node test runner. The reads it
// works on come from lib/iotStatusApi.js by way of load.js. Colors and dot sizes
// live in theme.js, sentences in copy.js.
import { latLngToCell } from "h3-js";
import { numberFormatter } from "../lib/utils.js";
import {
  ACCENTS,
  COLORED_MAKERS,
  DOT_ALPHA,
  FADED,
  OTHER,
  UNKNOWN,
  dotRadius,
  dotStroke,
} from "./theme.js";

// ---- manufacturer rows ----

/** The key of the whole "other manufacturers" group. Every other key is a manufacturer's id, 0 for Unknown. */
export const OTHER_KEY = "other";
export const UNKNOWN_KEY = 0;

/**
 * The manufacturers counted over several on-chain collections, and the only
 * place that says so: rows, names, colors, picks, notes and the agent tools all
 * follow from this. By collection address. The first collection is the
 * manufacturer's own, whose color the row has and whose id is its key; the others
 * are folded into it, each with its name on chain (used only until the API has
 * read it) and, when there is more to say in the notes, `about`: a whole sentence
 * about that collection, never one built from a pattern. `alsoNamed` folds a
 * collection whose address isn't known yet by its name on chain.
 */
export const FOLDS = [
  {
    name: "RAKwireless",
    collections: [
      { collection: "FC2daoG1bnBPHGBypxPLb8hU8dtQdx7cYYsU9RR4eYmf", name: "RAKwireless" },
      {
        collection: "8ckXtbcXATAwk5kz4aMBaxWreyHZ26pHtLkNhzE9NPMz",
        name: "CalChip Connect",
        about: "CalChip Connect was a distributor of RAKwireless Hotspots.",
      },
    ],
    alsoNamed: /^mntd\b/i, // MNTD is RAKwireless too. No such collection as of December 2026.
  },
  {
    name: "Helium Inc",
    collections: [
      { collection: "DPQoDabxRpSkEghEzABHgGnrsE28jsLJPPndnMJPcqub", name: "Helium Inc" },
      { collection: "9MaWh59en5ibhtKnF66ti57bEy8TAMjqrP2fYg9LqPuL", name: "Migrated Helium Hotspot" },
    ],
  },
];

const listedIn = (fold, m) => fold.collections.findIndex((c) => c.collection === m.collection);
const foldOf = (m) => FOLDS.find((fold) => listedIn(fold, m) >= 0 || fold.alsoNamed?.test((m.name ?? "").trim()));

const COLOR_INDEX = new Map(COLORED_MAKERS.map((m, i) => [m.collection, i]));
const GROUP_ORDER = { colored: 0, other: 1, unknown: 2 };

/** A collection's name as the page writes it: the chain's, but for the one that is a code. */
function displayName(chainName) {
  if (chainName == null) return "Unnamed collection";
  return chainName === "DATAONLY" ? "Data-only" : chainName;
}

/** One count over a row's collections, null when the index doesn't have it (`withTraffic` without traffic data). */
const total = (members, key) => members.reduce((n, m) => (n === null || m[key] === null ? null : n + m[key]), 0);

/** One manufacturer's row from the collections the index lists for it. `fold` is its FOLDS entry, if it has one. */
function makerRow(fold, makers) {
  const rank = (m) => (listedIn(fold, m) + 1 || Infinity);
  const listed = fold ? [...makers].sort((a, b) => (rank(a) === rank(b) ? a.id - b.id : rank(a) - rank(b))) : makers;
  const members = listed.map((m) => {
    const entry = fold?.collections[listedIn(fold, m)];
    return {
      id: m.id,
      chainName: m.name,
      name: m.name === null && entry ? entry.name : displayName(m.name),
      collection: m.collection,
      active: m.active,
      located: m.located,
      dataOnly: m.dataOnly,
      withTraffic: m.withTraffic,
      about: entry?.about ?? null,
      byName: !!fold && !entry, // folded by alsoNamed, not by address
    };
  });
  const [first] = members;
  const own = fold?.collections[0].collection ?? first.collection;
  const name = fold?.name ?? first.name;
  const colorIndex = COLOR_INDEX.get(own) ?? null;
  return {
    id: first.id,
    key: first.id,
    chainName: first.chainName,
    name,
    collection: first.collection,
    group: colorIndex === null ? "other" : "colored",
    colorIndex,
    active: total(members, "active"),
    located: total(members, "located"),
    dataOnly: total(members, "dataOnly"),
    withTraffic: total(members, "withTraffic"),
    members,
    foldedIn: members.filter((m) => m.collection !== own),
    search: [name, ...members.map((m) => m.chainName ?? m.name)].join("\n").toLowerCase(),
  };
}

/**
 * One row per manufacturer in list order: those with a color of their own, then
 * the others, each most dots first (ties by id), then Unknown, always last and
 * present even at zero. `slot` is the row's position and what every per-dot
 * array and count is keyed by. The order is fixed for as long as the index is:
 * no filter or scope moves a row.
 *
 * `members` are the on-chain collections counted in the row, usually one, and
 * `foldedIn` those besides the manufacturer's own (FOLDS). A folded row is there
 * when the index lists any of its collections, and always under its own name.
 */
export function buildRows(index) {
  const folded = FOLDS.map((fold) => [fold, index.makers.filter((m) => foldOf(m) === fold)]).filter(([, makers]) => makers.length > 0);
  const alone = index.makers.filter((m) => !foldOf(m)).map((m) => [null, [m]]);
  const rows = [...folded, ...alone].map(([fold, makers]) => makerRow(fold, makers));
  rows.sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || b.located - a.located || a.id - b.id);
  rows.push({
    id: UNKNOWN_KEY,
    key: UNKNOWN_KEY,
    chainName: null,
    name: "Unknown",
    collection: null,
    group: "unknown",
    colorIndex: null,
    ...index.unresolved,
    members: [],
    foldedIn: [],
    search: "unknown",
  });
  return rows.map((row, slot) => ({ slot, ...row }));
}

/** Maker id to slot, for every collection of every row. An id the index doesn't list reads as Unknown. */
export function slotLookup(rows) {
  const slotOf = new Uint16Array(65536).fill(rows.length - 1);
  for (const row of rows) for (const m of row.members) slotOf[m.id] = row.slot;
  return slotOf;
}

/** The rows a search finds, in list order: any part of the row's name or of a collection's in it. */
export function searchRows(rows, query) {
  const q = query.trim().toLowerCase();
  return q ? rows.filter((row) => row.search.includes(q)) : rows;
}

// ---- picks: which manufacturers are selected ----
// An ordered list of keys, in the order they were picked. [] means everyone.

export const MAX_PICKS = 50;

const membersOfOther = (rows) => new Set(rows.filter((r) => r.group === "other").map((r) => r.key));

/**
 * A row was clicked. The first pick isolates, later ones compare, and removing
 * the last brings everyone back. The group and its members don't mix: picking
 * one drops the other.
 */
export function togglePick(picks, key, rows) {
  if (picks.includes(key)) return picks.filter((k) => k !== key);
  const members = membersOfOther(rows);
  if (key === OTHER_KEY) return [...picks.filter((k) => !members.has(k)), key];
  return [...(members.has(key) ? picks.filter((k) => k !== OTHER_KEY) : picks), key];
}

/**
 * Picks from a URL or an agent, fitted to the index: the id of any collection in
 * a row picks that row, unknown keys and repeats are dropped, and the group wins
 * over its members.
 */
export function fitPicks(picks, rows) {
  const members = membersOfOther(rows);
  const keyOf = new Map([[OTHER_KEY, OTHER_KEY], ...rows.flatMap((r) => [[r.key, r.key], ...r.members.map((m) => [m.id, r.key])])]);
  const group = picks.includes(OTHER_KEY);
  return [...new Set(picks.map((k) => keyOf.get(k)))].filter((k) => k !== undefined && !(group && members.has(k))).slice(0, MAX_PICKS);
}

/** Per slot, whether the picks include it. "other" covers the group, not Unknown. */
export function slotMask(rows, picks) {
  if (!picks.length) return new Uint8Array(rows.length).fill(1);
  const on = new Set(picks);
  return Uint8Array.from(rows, (r) => (on.has(r.key) || (r.group === "other" && on.has(OTHER_KEY)) ? 1 : 0));
}

/**
 * The picks with the accents lent to them: { picks, accents: Map key -> accent
 * index }. Only members of the group picked one by one get an accent, and a key
 * keeps what it got until it is dropped. A new one takes the lowest free, in pick
 * order, or in list order when there is no `prev` (the page's first load). With
 * none free it has no entry and is gray, and stays gray when one is freed later:
 * dropping one manufacturer never recolors another. `accents` stays the same
 * object while nothing in it changes, so it can key a memo.
 */
export function nextPicked(prev, picks, rows, accentCount = ACCENTS.length) {
  const slotOf = new Map(rows.filter((r) => r.group === "other").map((r) => [r.key, r.slot]));
  const wanting = picks.filter((k) => slotOf.has(k));
  if (!prev) wanting.sort((a, b) => slotOf.get(a) - slotOf.get(b));
  const held = prev?.accents ?? new Map();
  const accents = new Map(wanting.filter((k) => held.has(k)).map((k) => [k, held.get(k)]));
  const taken = new Set(accents.values());
  for (const key of wanting) {
    if (accents.has(key) || prev?.picks.includes(key)) continue;
    let i = 0;
    while (taken.has(i)) i++;
    if (i >= accentCount) break;
    taken.add(i);
    accents.set(key, i);
  }
  const same = accents.size === held.size && [...accents].every(([k, i]) => held.get(k) === i);
  return { picks, accents: same && prev ? held : accents };
}

/** The slots drawn in a lent accent, from their own small scene on top. */
export const lentSlots = (rows, accents) => rows.filter((r) => accents.has(r.key)).map((r) => r.slot);

// ---- colors ----

export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * Each slot's dot color as a hex. Unknown takes the other manufacturers' gray
 * while it is picked itself: its own is too faint to stand in front.
 */
export function slotHex(rows, accents, isDark, { unknownPicked = false } = {}) {
  const theme = isDark ? "dark" : "light";
  return rows.map((row) => {
    if (row.group === "colored") return COLORED_MAKERS[row.colorIndex][theme];
    if (row.group === "unknown" && !unknownPicked) return UNKNOWN[theme];
    return (accents.has(row.key) ? ACCENTS[accents.get(row.key)] : OTHER)[theme];
  });
}

/** slotHex's colors as the dots take them, [r, g, b, a] per slot. */
export const slotRgba = (slotColors) => slotColors.map((hex) => [...hexToRgb(hex), DOT_ALPHA]);

/** Each row's swatch: its dots' color (slotHex), which is Faded for whatever a selection leaves out (slotMask). */
export const swatchHex = (slotColors, slotOn, isDark) => slotColors.map((hex, slot) => (slotOn[slot] ? hex : FADED[isDark ? "dark" : "light"]));

/** The group row's swatch. */
export const groupHex = (picks, isDark) => (!picks.length || picks.includes(OTHER_KEY) ? OTHER : FADED)[isDark ? "dark" : "light"];

// ---- type and traffic ----

export const TYPES = ["all", "full", "data-only"];
export const TRAFFICS = ["any", "delivered", "none"];
export const SCOPES = ["network", "view"];

const DATA_ONLY = 1;
const DELIVERED = 2;

const typePasses = (type, dataOnly) => type === "all" || dataOnly === (type === "data-only");
const trafficPasses = (traffic, delivered) => traffic === "any" || delivered === (traffic === "delivered");

/** Per value of a record's low two flag bits, whether it passes both filters. */
export const flagMask = ({ type, traffic }) =>
  Uint8Array.from([0, 1, 2, 3], (f) => (typePasses(type, !!(f & DATA_ONLY)) && trafficPasses(traffic, !!(f & DELIVERED)) ? 1 : 0));

// ---- the drawn scene ----

// A dot's sort key packs its layer, 30 bits of hash and its index into one exact
// integer below 2^53.
const INDEX_SPAN = 2 ** 21;
const LAYER = { unknown: 0, other: 1, colored: 2 };

/**
 * A dot's place in the shuffle, from its position and its manufacturer's id
 * alone. So the color on top where dots pile up is a fair draw, and the same one
 * tomorrow, whatever the file's order or the manufacturers' ranks.
 */
export function dotHash(lngE5, latE5, makerId) {
  let h = Math.imul(lngE5, 0x9e3779b1) ^ Math.imul(latE5, 0x85ebca77) ^ Math.imul(makerId, 0xc2b2ae3d);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Every dot of a file as flat arrays in draw order, back to front: Unknown, the
 * other manufacturers, then the colored ones, each shuffled by dotHash.
 *   position  { value: Float64Array [lng, lat] per dot, size: 2 }, degrees
 *   slot      Uint16Array, the manufacturer's row
 *   flags     Uint8Array, as in the file
 *   source    Uint32Array, the record's index in the file, whose order within a
 *             cell is address order (what joinCell relies on)
 *   base, baseId   set on a subScene: its dots' indices in the scene it came from
 * Built once per load. Nothing here depends on a filter, a pick or the theme.
 */
export function buildScene(records, rows, id = "active") {
  const { length, lng, lat, maker, flags } = records;
  if (length > INDEX_SPAN) throw new Error("Too many Hotspots for one map scene");
  const slotOf = slotLookup(rows);
  const layerOf = Uint8Array.from(rows, (r) => LAYER[r.group]);
  const keys = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    keys[i] = (layerOf[slotOf[maker[i]]] * 2 ** 30 + (dotHash(lng[i], lat[i], maker[i]) >>> 2)) * INDEX_SPAN + i;
  }
  keys.sort();
  const position = new Float64Array(length * 2); // Float32 would drift at street zoom
  const slot = new Uint16Array(length);
  const sceneFlags = new Uint8Array(length);
  const source = new Uint32Array(length);
  for (let k = 0; k < length; k++) {
    const i = keys[k] % INDEX_SPAN;
    position[k * 2] = lng[i] / 1e5;
    position[k * 2 + 1] = lat[i] / 1e5;
    slot[k] = slotOf[maker[i]];
    sceneFlags[k] = flags[i];
    source[k] = i;
  }
  return { id, length, position: { value: position, size: 2 }, slot, flags: sceneFlags, source, base: null, baseId: null };
}

/** Just those slots' dots, in the same order, each knowing its index in `scene`. */
export function subScene(scene, slots, id) {
  const wanted = new Set(slots);
  const base = [];
  for (let i = 0; i < scene.length; i++) if (wanted.has(scene.slot[i])) base.push(i);
  const position = new Float64Array(base.length * 2);
  base.forEach((i, k) => {
    position[k * 2] = scene.position.value[i * 2];
    position[k * 2 + 1] = scene.position.value[i * 2 + 1];
  });
  return {
    id,
    length: base.length,
    position: { value: position, size: 2 },
    slot: Uint16Array.from(base, (i) => scene.slot[i]),
    flags: Uint8Array.from(base, (i) => scene.flags[i]),
    source: Uint32Array.from(base, (i) => scene.source[i]),
    base: Uint32Array.from(base),
    baseId: scene.id,
  };
}

/** Each dot's color, from its slot's [r, g, b, a]. */
export function sceneColors(scene, rgba) {
  const bySlot = new Uint32Array(Uint8Array.from(rgba.flat()).buffer);
  const packed = new Uint32Array(scene.length);
  for (let i = 0; i < scene.length; i++) packed[i] = bySlot[scene.slot[i]];
  return { value: new Uint8Array(packed.buffer), size: 4, normalized: true };
}

/**
 * Per dot, 1 when it is shown and 0 when it is hidden: its slot is on, its flags
 * pass, and its slot isn't in `skipSlots` (drawn by another scene). The layers
 * scale this by the zoom's radius and outline, so it is all a filter rebuilds.
 */
export function sceneShown(scene, slotOn, flagOn, skipSlots = []) {
  const on = slotOn.slice();
  for (const s of skipSlots) on[s] = 0;
  const shown = new Float32Array(scene.length);
  for (let i = 0; i < scene.length; i++) shown[i] = on[scene.slot[i]] & flagOn[scene.flags[i] & 3];
  return shown;
}

/** The dots a selection leaves out: those that pass type and traffic but whose slot is off. */
export const contextShown = (scene, slotOn, flagOn) => sceneShown(scene, slotOn.map((v) => 1 - v), flagOn);

/** What a layer draws: a scene, its colors and which of its dots show. */
export function drawable(scene, colors, shown) {
  const size = { value: shown, size: 1 };
  return {
    id: scene.id,
    scene,
    shown,
    context: false,
    data: { length: scene.length, attributes: { getPosition: scene.position, getFillColor: colors, getRadius: size, getLineWidth: size } },
  };
}

/**
 * The faded dots under a selection. They share the scene's positions and carry
 * no colors: the layer paints them all FADED at FADED_SCALE, without an outline.
 * Hovering and clicking pass through them.
 */
export function contextDrawable(scene, shown) {
  return {
    id: `${scene.id}-context`,
    scene,
    shown,
    context: true,
    data: { length: scene.length, attributes: { getPosition: scene.position, getRadius: { value: shown, size: 1 } } },
  };
}

/** [west, south, east, north] over the shown dots, or null if there are none. */
export function sceneBounds(scene, slotOn, flagOn) {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const at = scene.position.value;
  for (let i = 0; i < scene.length; i++) {
    if (!(slotOn[scene.slot[i]] & flagOn[scene.flags[i] & 3])) continue;
    const lng = at[i * 2];
    const lat = at[i * 2 + 1];
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return w <= e ? [w, s, e, n] : null;
}

// ---- projection ----
// Web Mercator with no pitch and no bearing, which the page never allows. It
// matches deck.gl's viewport, so the page can measure without one.

const TILE = 512;
const MAX_LAT = 85.051129;
const worldX = (lng) => (lng + 180) / 360;
const worldY = (lat) => {
  const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const latOfWorldY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const scaleOf = (zoom) => TILE * 2 ** zoom;
/** A longitude brought into [-180, 180]. */
export const wrapLng = (lng) => (lng >= -180 && lng <= 180 ? lng : lng - 360 * Math.floor((lng + 180) / 360));

/** Screen px of a coordinate. The longitude is not wrapped: 181 is right of 180. */
export function projectAt({ longitude, latitude, zoom }, { width, height }, lng, lat) {
  const s = scaleOf(zoom);
  return [width / 2 + (worldX(lng) - worldX(longitude)) * s, height / 2 + (worldY(lat) - worldY(latitude)) * s];
}

/** The [lng, lat] at a screen position. The longitude is not wrapped. */
export function unprojectAt({ longitude, latitude, zoom }, { width, height }, x, y) {
  const s = scaleOf(zoom);
  const wx = worldX(longitude) + (x - width / 2) / s;
  const wy = worldY(latitude) + (y - height / 2) / s;
  return [wx * 360 - 180, latOfWorldY(wy)];
}

// ---- camera ----

export const MAX_ZOOM = 18;
/** The farthest zoom at which the world still fills a map of this height. */
export const minZoomFor = (height) => Math.log2(Math.max(height, TILE) / TILE) + 0.02;

const PHONE_WIDTH = 768;
const WORLD_BOUNDS = [-125, -45, 155, 65];
const PHONE_CAMERA = { longitude: -40, latitude: 32, zoom: 0.95 };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * A camera the basemap will accept. MapLibre refuses to show past the top or
 * bottom of the world and moves such a camera on its own, which leaves deck.gl's
 * dots on other coastlines. So EVERY camera goes through here first: the default,
 * a URL's, a fit and each gesture.
 */
export function fitCamera({ longitude, latitude, zoom }, { height }) {
  const z = clamp(zoom, minZoomFor(height), MAX_ZOOM);
  const half = Math.min(0.5, height / (2 * scaleOf(z)));
  const y = worldY(latitude);
  const held = clamp(y, half, 1 - half);
  return { longitude: wrapLng(longitude), latitude: held === y ? latitude : latOfWorldY(held), zoom: z, pitch: 0, bearing: 0 };
}

/**
 * The camera that frames [west, south, east, north] in the part of the map the
 * sidebar or sheet leaves open. East below west crosses the 180th meridian.
 * `insets` is { left, bottom } in px; `margin` the clear space around the data,
 * a number or one per side. When the open part is too small to frame anything,
 * the insets are ignored.
 */
export function cameraForBounds([w, s, e, n], size, insets, { margin, maxZoom = 10 } = {}) {
  const { width, height } = size;
  const m = margin ?? (width < PHONE_WIDTH ? 24 : { top: 48, bottom: 48, left: 24, right: 56 });
  const side = typeof m === "number" ? { top: m, bottom: m, left: m, right: m } : m;
  let left = side.left + (insets?.left ?? 0);
  let bottom = side.bottom + (insets?.bottom ?? 0);
  if (width - left - side.right < 120 || height - side.top - bottom < 120) ({ left, bottom } = side);
  const clearW = Math.max(1, width - left - side.right);
  const clearH = Math.max(1, height - side.top - bottom);
  const [x0, x1] = [worldX(w), worldX(e < w ? e + 360 : e)];
  const [y0, y1] = [worldY(n), worldY(s)];
  // A single point divides by zero: Infinity, then the maximum zoom.
  const zoom = clamp(Math.log2(Math.min(clearW / (x1 - x0), clearH / (y1 - y0)) / TILE), minZoomFor(height), maxZoom);
  const scale = scaleOf(zoom);
  return fitCamera(
    {
      longitude: ((x0 + x1) / 2 - (left - side.right) / 2 / scale) * 360 - 180,
      latitude: latOfWorldY((y0 + y1) / 2 - (side.top - bottom) / 2 / scale),
      zoom,
    },
    size,
  );
}

/** The framing the page opens on: the populated world, or on a phone North America to central Europe. */
export const defaultCamera = (size, insets) =>
  size.width < PHONE_WIDTH ? fitCamera(PHONE_CAMERA, size) : cameraForBounds(WORLD_BOUNDS, size, insets);

/** Three zoom levels closer on a clicked spot, up to street level, and never farther out. */
export const spotCamera = ({ lng, lat }, { zoom }, size) =>
  fitCamera({ longitude: lng, latitude: lat, zoom: Math.max(zoom, Math.min(16, zoom + 3)) }, size);

// ---- in view ----

/**
 * The area the open part of the map shows: { west, span, south, north } in
 * degrees, `west` unwrapped and `span` eastward from it. `layout` is { width,
 * height, left, bottom }, the box and what covers it. Null when nothing is open.
 */
export function visibleArea(camera, layout) {
  const { width, height, left, bottom } = layout;
  if (width - left <= 0 || height - bottom <= 0) return null;
  const [west, north] = unprojectAt(camera, layout, left, 0);
  const [east, south] = unprojectAt(camera, layout, width, height - bottom);
  return { west, span: Math.min(360, east - west), south, north };
}

/** The same shape for [west, south, east, north]; west above east crosses the 180th meridian. */
export const areaOfBounds = ([west, south, east, north]) => ({ west, span: east < west ? east - west + 360 : east - west, south, north });

/**
 * How many dots pass type and traffic: { bySlot, total }, over the whole network
 * (`area` null) or inside an area. Picks play no part, so an unselected row still
 * says how many it has. A dot counts once even where the map repeats the world.
 */
export function countDots(scene, flagOn, area, rowCount) {
  const bySlot = new Uint32Array(rowCount);
  const at = scene.position.value;
  let total = 0;
  for (let i = 0; i < scene.length; i++) {
    if (!flagOn[scene.flags[i] & 3]) continue;
    if (area) {
      const lat = at[i * 2 + 1];
      if (lat < area.south || lat > area.north) continue;
      let d = (at[i * 2] - area.west) % 360;
      if (d < 0) d += 360;
      if (d > area.span) continue;
    }
    bySlot[scene.slot[i]]++;
    total++;
  }
  return { bySlot, total };
}

/** A file's records as countDots reads them, for a count with no map to draw: a scene without its draw order. */
export function countable({ length, lng, lat, maker, flags }, rows) {
  const slotOf = slotLookup(rows);
  const position = new Float64Array(length * 2);
  for (let i = 0; i < length; i++) {
    position[i * 2] = lng[i] / 1e5;
    position[i * 2 + 1] = lat[i] / 1e5;
  }
  return { length, position: { value: position, size: 2 }, slot: maker.map((id) => slotOf[id]), flags };
}

/** The counts of the slots that are on, summed. */
export const sumSlots = (bySlot, slotOn) => bySlot.reduce((n, c, slot) => n + (slotOn[slot] ? c : 0), 0);

/** The other manufacturers' group row: its members' counts, summed. */
export const groupCount = (rows, bySlot) => rows.reduce((n, r) => n + (r.group === "other" ? bySlot[r.slot] : 0), 0);

// ---- hovering and clicking the map ----

/** How far (px) around a click a dot still counts as clicked, by pointer and by finger. */
export const CLICK_PAD = 6;
export const TOUCH_PAD = 14;

/**
 * A test for "is dot i shown, and does its circle come within `pad` px of (x,
 * y)", as (scene, shown, i). `radius` is the drawn circle with its outline. A dot
 * is measured on the copy of the world nearest the pointer, and most are ruled
 * out by two comparisons in degrees.
 */
export function reach({ camera, size, x, y, pad, radius }) {
  const scale = scaleOf(camera.zoom);
  const far = pad + radius;
  const [lng0, lat0] = unprojectAt(camera, size, x, y);
  const wy0 = worldY(lat0);
  const halfLng = (far / scale) * 360;
  const north = unprojectAt(camera, size, x, y - far)[1];
  const south = unprojectAt(camera, size, x, y + far)[1];
  return (scene, shown, i) => {
    if (shown[i] === 0) return false;
    let dl = scene.position.value[i * 2] - lng0;
    dl -= 360 * Math.round(dl / 360);
    if (dl > halfLng || dl < -halfLng) return false;
    const lat = scene.position.value[i * 2 + 1];
    if (lat < south || lat > north) return false;
    const dx = Math.max((Math.abs(dl) / 360) * scale - pad, 0);
    const dy = Math.max(Math.abs(worldY(lat) - wy0) * scale - pad, 0);
    return dx * dx + dy * dy <= radius * radius;
  };
}

const drawnRadius = (zoom) => dotRadius(zoom) + dotStroke(zoom);

/** The dot drawn on top at (x, y): { drawable, i }, or null over empty map or faded dots. */
export function topHit(drawables, { camera, size, x, y }) {
  const touches = reach({ camera, size, x, y, pad: 0, radius: drawnRadius(camera.zoom) });
  for (let d = drawables.length - 1; d >= 0; d--) {
    const { scene, shown, context } = drawables[d];
    if (context) continue;
    for (let i = scene.length - 1; i >= 0; i--) if (touches(scene, shown, i)) return { drawable: drawables[d], i };
  }
  return null;
}

/**
 * Every shown dot under a click, as Map scene id -> ascending indices. Dots of a
 * subScene are reported as the ones they are in the scene it came from.
 */
export function hitsUnder(drawables, { camera, size, x, y, pad = CLICK_PAD }) {
  const touches = reach({ camera, size, x, y, pad, radius: drawnRadius(camera.zoom) });
  const found = new Map();
  for (const { scene, shown, context } of drawables) {
    if (context) continue;
    for (let i = 0; i < scene.length; i++) {
      if (!touches(scene, shown, i)) continue;
      const id = scene.baseId ?? scene.id;
      if (!found.has(id)) found.set(id, []);
      found.get(id).push(scene.base ? scene.base[i] : i);
    }
  }
  return new Map([...found].map(([id, list]) => [id, Uint32Array.from(list).sort()]));
}

// ---- a clicked spot ----

/** A click on more places than this gets counts only: listing names takes a request per place. */
export const MAX_SPOT_CELLS = 10;

/**
 * The distinct places among these dots, [{ lng, lat }] in order, or null as soon
 * as there are more than `max`. Dots of one res-12 cell share one coordinate and
 * no two cells do, so no H3 call is needed.
 */
export function spotCells(scene, indices, max = MAX_SPOT_CELLS) {
  const at = scene.position.value;
  const cells = new Map();
  for (const i of indices) {
    const lng = at[i * 2];
    const lat = at[i * 2 + 1];
    const key = `${lng},${lat}`;
    if (cells.has(key)) continue;
    if (cells.size === max) return null;
    cells.set(key, { lng, lat });
  }
  return [...cells.values()];
}

/** The res-12 cell a dot's coordinate stands for. */
export const cellAt = ({ lng, lat }) => latLngToCell(lat, lng, 12);

/** Every dot at these places, shown or not, as ascending indices. */
export function indicesAt(scene, cells) {
  const at = scene.position.value;
  const found = [];
  for (let i = 0; i < scene.length; i++) {
    if (cells.some(({ lng, lat }) => at[i * 2] === lng && at[i * 2 + 1] === lat)) found.push(i);
  }
  return Uint32Array.from(found);
}

/**
 * A click that touched dots: { indices, cells, lng, lat }, centered on the place
 * when there is only one. With `cells`, `indices` is every dot at those places,
 * hidden ones included: the spot's names are listed by place under whatever
 * filters are set later, and its count has to follow the same set. Without, there
 * is no list, and `indices` is the dots the click touched.
 */
export function spotAt(scene, indices, { camera, size, x, y }) {
  const cells = spotCells(scene, indices);
  const all = cells ? indicesAt(scene, cells) : indices;
  if (cells?.length === 1) return { indices: all, cells, ...cells[0] };
  const [lng, lat] = unprojectAt(camera, size, x, y);
  return { indices: all, cells, lng: wrapLng(lng), lat };
}

/** How many of a spot's dots the filters and picks show: { total, bySlot }. */
export function spotSummary(scene, indices, slotOn, flagOn, rowCount) {
  const bySlot = new Uint32Array(rowCount);
  let total = 0;
  for (const i of indices) {
    const s = scene.slot[i];
    if (!(slotOn[s] & flagOn[scene.flags[i] & 3])) continue;
    bySlot[s]++;
    total++;
  }
  return { total, bySlot };
}

/**
 * Every record of each cell, shown or not, as [{ source, slot, flags }] in file
 * order, which is address order. `indices` is every dot at those cells: a spot's own.
 */
export function recordsAt(scene, cells, indices) {
  const out = cells.map(() => []);
  const at = scene.position.value;
  for (const i of indices) {
    for (let c = 0; c < cells.length; c++) {
      if (at[i * 2] === cells[c].lng && at[i * 2 + 1] === cells[c].lat) {
        out[c].push({ source: scene.source[i], slot: scene.slot[i], flags: scene.flags[i] });
      }
    }
  }
  for (const list of out) list.sort((a, b) => a.source - b.source);
  return out;
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A cell's named rows (live, from the API) matched to its records (from the
 * daily file, which holds no address). Both are in address order, so the nth is
 * the same Hotspot as long as the number, the manufacturers and the types all
 * agree. Then the cell is `exact` and each row learns from its record whether it
 * `delivered` packets; otherwise that is null, because it can't be known.
 */
export function joinCell(records, apiRows, slotOf) {
  const sorted = [...apiRows].sort((a, b) => byText(a.address, b.address));
  const exact =
    records.length === sorted.length &&
    records.every((r, i) => slotOf[sorted[i].makerId] === r.slot && sorted[i].dataOnly === !!(r.flags & DATA_ONLY));
  return { exact, rows: sorted.map((row, i) => ({ ...row, delivered: exact ? !!(records[i].flags & DELIVERED) : null })) };
}

/**
 * A spot's named Hotspots under the current picks and filters, by manufacturer
 * in list order, then name. The traffic filter applies where `delivered` is
 * known. `cells` are joinCell results; one still loading or failed has no rows.
 */
export function spotRows(cells, slotOn, { type, traffic }, slotOf) {
  return cells
    .flatMap((cell) => cell.rows ?? [])
    .map((row) => ({ ...row, slot: slotOf[row.makerId] }))
    .filter((row) => slotOn[row.slot] && typePasses(type, row.dataOnly) && (row.delivered === null || trafficPasses(traffic, row.delivered)))
    .sort((a, b) => a.slot - b.slot || byText(a.name ?? "", b.name ?? "") || byText(a.address, b.address));
}

/**
 * Which line, if any, belongs under a spot's list once it has loaded:
 * "traffic" (a traffic filter is set and some rows can't be checked against it),
 * "difference" (the live list isn't the day's list) or null. Cells that failed
 * to load have a message of their own.
 */
export function spotNote(cells, traffic) {
  if (!cells.some((cell) => !cell.error && (!cell.exact || cell.truncated))) return null;
  return traffic === "any" ? "difference" : "traffic";
}

// ---- URL state ----
// ?makers=2,17,other&type=full&traffic=delivered&scope=view&at=51.5074,-0.1278,9.5
// Every parameter is optional; what is missing or malformed is the default.

/** Parse the URL's filters: { picks, type, traffic, scope, camera }, camera null without a valid `at`. Fit the picks to the index (fitPicks) and the camera to the map (fitCamera) next. */
export function readUrlState(params) {
  const one = (name, allowed) => (allowed.includes(params.get(name)) ? params.get(name) : allowed[0]);
  const picks = [];
  for (const token of (params.get("makers") || "").split(",")) {
    const id = /^\d{1,5}$/.test(token) ? Number(token) : 0;
    const key = token === OTHER_KEY ? OTHER_KEY : token === "unknown" ? UNKNOWN_KEY : id >= 1 && id <= 65535 ? id : null;
    if (key !== null && !picks.includes(key) && picks.length < MAX_PICKS) picks.push(key);
  }
  return { picks, type: one("type", TYPES), traffic: one("traffic", TRAFFICS), scope: one("scope", SCOPES), camera: readCamera(params.get("at")) };
}

/**
 * A place on Earth and a zoom, or null. How far out, in or toward a pole the map
 * goes is fitCamera's to say, and depends on the window: a second limit here
 * once dropped cameras the page itself had written.
 */
function readCamera(at) {
  const parts = (at || "").split(",");
  if (parts.length !== 3 || !parts.every((p) => /^-?\d{1,3}(\.\d{1,8})?$/.test(p))) return null;
  const [latitude, longitude, zoom] = parts.map(Number);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || zoom < 0) return null;
  return { longitude, latitude, zoom };
}

/** The query string for a state ("" at the defaults). Pass `camera` only once it was set, not when the page framed itself. */
export function writeUrlState({ picks = [], type = TYPES[0], traffic = TRAFFICS[0], scope = SCOPES[0], camera = null }) {
  const params = new URLSearchParams();
  if (picks.length) params.set("makers", picks.map((k) => (k === UNKNOWN_KEY ? "unknown" : k)).join(","));
  if (type !== TYPES[0]) params.set("type", type);
  if (traffic !== TRAFFICS[0]) params.set("traffic", traffic);
  if (scope !== SCOPES[0]) params.set("scope", scope);
  if (camera) {
    const short = (v, places) => String(Number(v.toFixed(places)));
    params.set("at", [short(camera.latitude, 4), short(camera.longitude, 4), short(camera.zoom, 2)].join(","));
  }
  // Commas are legal in a query string; keep them readable.
  return params.toString().replace(/%2C/g, ",");
}

// ---- an agent's request ----

/**
 * What the map shows for a full set of filters asked for at once
 * (show-hotspot-manufacturers): { picks, slotOn, type, traffic, scope, camera,
 * placed, counts }. It moves nothing; the page applies it. The camera frames
 * `area` ([west, south, east, north]), else the picked manufacturers' dots that
 * pass the filters, else everything (`placed` false, as when the page frames
 * itself). The counts are the ones the list will show once that camera rests, so
 * nobody has to wait for the move. `insets` is { width, height, left, bottom }.
 */
export function showPlan({ index, rows, scene }, { manufacturers = [], others, unknown, type, traffic, scope, area }, insets) {
  const missing = manufacturers.filter((id) => !rows.some((r) => r.members.some((m) => m.id === id)));
  if (missing.length) {
    throw new Error(`no manufacturer with id ${missing.join(", ")} has an active Hotspot in this build; get-hotspot-manufacturers lists the ones that do`);
  }
  if (traffic !== TRAFFICS[0] && !index.traffic) throw new Error(NO_TRAFFIC_DATA);
  const picks = fitPicks([...manufacturers, ...(others ? [OTHER_KEY] : []), ...(unknown ? [UNKNOWN_KEY] : [])], rows);
  const slotOn = slotMask(rows, picks);
  const flagOn = flagMask({ type, traffic });
  const bounds = area ?? (picks.length ? sceneBounds(scene, slotOn, flagOn) : null);
  const camera = bounds ? cameraForBounds(bounds, insets, insets) : defaultCamera(insets, insets);
  const counts = countDots(scene, flagOn, scope === "view" ? visibleArea(camera, insets) : null, rows.length);
  return { picks, slotOn, type, traffic, scope, camera, placed: bounds !== null, counts };
}

/** Why a traffic filter was refused. */
export const NO_TRAFFIC_DATA = "traffic data is not available for this build, so traffic must be \"any\"";

// ---- numbers and dates ----

export const fmtCount = (n) => numberFormatter.format(n);

/** A share of a total: "44.1%". "100%" only for all of it and "0%" only for none. */
export function fmtShare(n, total) {
  if (!(n > 0) || !(total > 0)) return "0%";
  if (n >= total) return "100%";
  const percent = (100 * n) / total;
  if (percent < 0.05) return "<0.1%";
  return `${Math.min(99.9, percent).toFixed(1)}%`;
}

/** "2026-12-23" as "Dec 23", or "Dec 23, 2026" with `year` (the data days are UTC calendar days). */
export function fmtDay(day, { year = false } = {}) {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(year ? { year: "numeric" } : null) });
}

/** Whole UTC days from a data day to now: 1 on the day after it. */
export const daysSince = (day, now = Date.now()) => Math.floor(now / 86_400_000) - Date.parse(`${day}T00:00:00Z`) / 86_400_000;

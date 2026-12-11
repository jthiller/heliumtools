import { cellToChildren, cellToParent, getResolution, polygonToCellsExperimental, POLYGON_TO_CELLS_FLAGS } from "h3-js";
import { throwIfAborted } from "../lib/abort.js";

// "Which Hotspots are active in this area?" answered with the one endpoint that
// lists Hotspots by place: /v1/gateways/hex/{h3Index}. Pure (the fetcher is
// passed in), so it runs under `npm test` and is shared by the page's worked
// example and its WebMCP tool.

/** /v1/gateways/hex returns at most this many rows, active Hotspots first. */
export const HEX_ROW_CAP = 1000;

/**
 * A full cell is split no finer than this. It is the finest the endpoint tells
 * cells apart (a finer cell is read as its res-12 parent), so a res-12 cell
 * that still answers full cannot be read in full by any request.
 */
const MAX_SPLIT_RES = 12;

/** The box is covered at this resolution, then rolled up (see coverCells). */
const COVER_RES = 8;

/** Areas the worked example offers. bbox is [west, south, east, north]. */
export const AREA_PRESETS = [
  { id: "london", label: "London", bbox: [-0.51, 51.28, 0.34, 51.7] },
  { id: "new-york", label: "New York City", bbox: [-74.26, 40.49, -73.69, 40.92] },
  { id: "paris", label: "Paris", bbox: [2.08, 48.7, 2.64, 49.02] },
  { id: "bay-area", label: "San Francisco Bay", bbox: [-122.6, 37.2, -121.7, 38.05] },
];

/** True for a [west, south, east, north] box of finite, ordered degrees. */
export function isBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return false;
  const [w, s, e, n] = bbox;
  return w < e && s < n && w >= -180 && e <= 180 && s >= -90 && n <= 90;
}

/**
 * The H3 cells of `res` to ask for, so that every Hotspot in the box comes back.
 *
 * The endpoint decides membership by ancestry: a Hotspot is "in" the res-5 cell
 * that is the ancestor of its own res-12 cell. A cell's descendants do not stay
 * inside its drawn outline, though. Along an edge they spill a few hundred
 * metres into the neighbour, so covering the box with res-5 outlines misses
 * Hotspots near the box's edge whose ancestor reaches the box only by that
 * spill (a strip up to 250 m deep in the New York box). Covering finely and
 * asking for each fine cell's ancestor follows the same rule the endpoint
 * does, down to a res-8 cell's own spill (tens of metres).
 *
 * "Overlapping" keeps the fine cells along the box's edges; the default keeps
 * only cells whose centre is inside.
 */
export function coverCells(bbox, res) {
  const [w, s, e, n] = bbox;
  const ring = [
    [s, w],
    [s, e],
    [n, e],
    [n, w],
  ];
  const fineRes = Math.max(res, COVER_RES);
  const fine = polygonToCellsExperimental(ring, fineRes, POLYGON_TO_CELLS_FLAGS.containmentOverlapping);
  return fineRes === res ? fine : [...new Set(fine.map((cell) => cellToParent(cell, res)))];
}

function inBbox(bbox, lng, lat) {
  return lng >= bbox[0] && lng <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

/**
 * A full response whose last row is still active means the cell holds more
 * active Hotspots than one response can carry (active rows come first).
 */
export function isTruncated(rows) {
  return rows.length >= HEX_ROW_CAP && rows[rows.length - 1]?.status === 0;
}

/**
 * Where a scan starts and how many requests it keeps in flight, by the box's
 * size. A city is a couple of dozen res-5 cells. A region would be hundreds,
 * so it starts one resolution coarser (a seventh as many requests; any cell
 * that answers full is split) and, since a coarse cell is a heavier query for
 * the API, asks for fewer at once.
 */
export function scanPlan(bbox) {
  const span = Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1]);
  return span <= 1 ? { res: 5, concurrency: 4 } : { res: 4, concurrency: 2 };
}

/**
 * Collect the active Hotspots inside a box.
 *
 * Covers the box with H3 cells, asks `fetchHex(cell)` for each (a few at a
 * time), splits any cell whose answer was truncated into its children, and
 * keeps the active, located Hotspots that fall inside the box, once each.
 * `res` and `concurrency` default to scanPlan(bbox).
 *
 * `incomplete` lists the cells that still answered full at the finest
 * resolution the endpoint has: their first 1,000 Hotspots are in the result
 * and the rest cannot be asked for. It is empty for every real area today
 * (it takes 1,000 active Hotspots asserted in one 300 m² cell), but a scan
 * that hit it must say so, not pass a lower bound off as the whole answer.
 *
 * `onProgress({ done, total, hotspots })` runs after every round.
 * @returns {Promise<{hotspots: object[], requests: number, incomplete: string[]}>}
 */
export async function scanArea({ bbox, fetchHex, onProgress, signal, ...plan }) {
  const { res, concurrency } = { ...scanPlan(bbox), ...plan };
  const queue = coverCells(bbox, res);
  const seen = new Map();
  const incomplete = [];
  let done = 0;
  let total = queue.length;

  // In rounds, not a pool of workers: a cell that answers truncated adds its
  // children to the queue, and workers that had already found the queue empty
  // would leave them to whichever worker was still running.
  while (queue.length > 0) {
    throwIfAborted(signal);
    const round = queue.splice(0, concurrency);
    const answers = await Promise.all(round.map((cell) => fetchHex(cell, { signal })));
    answers.forEach((rows, i) => {
      const cell = round[i];
      if (isTruncated(rows)) {
        if (getResolution(cell) < MAX_SPLIT_RES) {
          const children = cellToChildren(cell, getResolution(cell) + 1);
          queue.push(...children);
          total += children.length;
        } else {
          incomplete.push(cell);
        }
      }
      for (const row of rows) {
        const loc = row?.location;
        if (row?.status !== 0 || !loc || seen.has(row.address)) continue;
        if (!inBbox(bbox, loc.lng, loc.lat)) continue;
        seen.set(row.address, {
          address: row.address,
          name: row.name,
          lat: loc.lat,
          lng: loc.lng,
          hex: loc.hex,
          ...antennaColumns(row.antenna),
        });
      }
    });
    done += round.length;
    onProgress?.({ done, total, hotspots: seen.size });
  }

  return { hotspots: [...seen.values()], requests: done, incomplete };
}

/**
 * A Hotspot's `antenna` block as flat columns. Empty when the API returned
 * null (not read at the Hotspot's current location) or no key at all.
 */
function antennaColumns(antenna) {
  return {
    gain_dbi: antenna?.gainDbi ?? null,
    elevation_m: antenna?.elevationM ?? null,
    antenna_read_at: antenna?.readAt ?? null,
  };
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Rows of one shape as CSV with a header line. The columns are the first row's
 * keys, in order, so a row builder decides what the file holds.
 */
export function toCsv(rows) {
  if (rows.length === 0) return "";
  const columns = Object.keys(rows[0]);
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((column) => csvCell(row[column])).join(","));
  return `${lines.join("\n")}\n`;
}

/**
 * Rows with `lat` and `lng` as a GeoJSON FeatureCollection of points. Every
 * other column becomes a property, so the GeoJSON holds what `toCsv` of the
 * same rows holds and the two downloads cannot drift apart.
 */
export function toGeoJson(rows) {
  return {
    type: "FeatureCollection",
    features: rows.map(({ lat, lng, ...properties }) => ({
      type: "Feature",
      properties,
      geometry: { type: "Point", coordinates: [lng, lat] },
    })),
  };
}

/**
 * API Hotspot objects (nested location) as flat rows. Unlike a scan's rows,
 * these keep `status`: a hex lists active and inactive Hotspots together.
 */
export function flattenHotspots(gateways) {
  return gateways.map((g) => ({
    address: g.address,
    name: g.name,
    status: g.statusString,
    lat: g.location?.lat ?? null,
    lng: g.location?.lng ?? null,
    hex: g.location?.hex ?? null,
    ...antennaColumns(g.antenna),
  }));
}

import { cellToChildren, getResolution, polygonToCellsExperimental, POLYGON_TO_CELLS_FLAGS } from "h3-js";

// "Which Hotspots are active in this area?" answered with the one endpoint that
// lists Hotspots by place: /v1/gateways/hex/{h3Index}. Pure (the fetcher is
// passed in), so it runs under `npm test` and is shared by the page's worked
// example and its WebMCP tool.

/** /v1/gateways/hex returns at most this many rows, active Hotspots first. */
export const HEX_ROW_CAP = 1000;

/** Cells are never split finer than this: a res-8 cell is about 0.7 km². */
const MAX_SPLIT_RES = 8;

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
 * Every H3 cell of `res` that touches the box. The "overlapping" mode matters:
 * the default keeps only cells whose centre is inside, which drops the cells
 * along the edges and the Hotspots in them.
 */
export function coverCells(bbox, res) {
  const [w, s, e, n] = bbox;
  const ring = [
    [s, w],
    [s, e],
    [n, e],
    [n, w],
  ];
  return polygonToCellsExperimental(ring, res, POLYGON_TO_CELLS_FLAGS.containmentOverlapping);
}

export function inBbox(bbox, lng, lat) {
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
 * Collect the active Hotspots inside a box.
 *
 * Covers the box with cells of `res`, asks `fetchHex(cell)` for each (a few at
 * a time), splits any cell whose answer was truncated into its children, and
 * keeps the active, located Hotspots that fall inside the box, once each.
 *
 * `onProgress({ done, total, hotspots })` runs after every response.
 * @returns {Promise<{hotspots: object[], requests: number, cells: string[]}>}
 */
export async function scanArea({ bbox, res = 5, fetchHex, onProgress, signal, concurrency = 4 }) {
  const queue = coverCells(bbox, res);
  const cells = [...queue];
  const seen = new Map();
  let done = 0;
  let total = queue.length;

  async function worker() {
    while (queue.length > 0) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      const cell = queue.shift();
      const rows = await fetchHex(cell, { signal });
      done += 1;
      if (isTruncated(rows) && getResolution(cell) < MAX_SPLIT_RES) {
        const children = cellToChildren(cell, getResolution(cell) + 1);
        queue.push(...children);
        cells.push(...children);
        total += children.length;
      }
      for (const row of rows) {
        const loc = row?.location;
        if (row?.status !== 0 || !loc || seen.has(row.address)) continue;
        if (!inBbox(bbox, loc.lng, loc.lat)) continue;
        seen.set(row.address, { address: row.address, name: row.name, lat: loc.lat, lng: loc.lng, hex: loc.hex });
      }
      onProgress?.({ done, total, hotspots: seen.size });
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
  return { hotspots: [...seen.values()], requests: done, cells };
}

const CSV_COLUMNS = ["address", "name", "lat", "lng", "hex"];

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Hotspot rows ({address, name, lat, lng, hex}) as CSV with a header line. */
export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) lines.push(CSV_COLUMNS.map((column) => csvCell(row[column])).join(","));
  return `${lines.join("\n")}\n`;
}

/** Flatten API Hotspot objects (nested location) to the CSV's row shape. */
export function flattenHotspots(gateways) {
  return gateways.map((g) => ({
    address: g.address,
    name: g.name,
    status: g.statusString,
    lat: g.location?.lat ?? null,
    lng: g.location?.lng ?? null,
    hex: g.location?.hex ?? null,
  }));
}

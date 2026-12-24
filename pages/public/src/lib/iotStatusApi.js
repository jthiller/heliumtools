import { ApiError, parseJson, throwIfApiError } from "./api.js";
import { dedupeAsync } from "./requestDedupe.js";
import { abortableDelay, withTimeout, throwIfAborted } from "./abort.js";

// Client for api-iot.heliumtools.org (helium-iot-service): per-Hotspot IoT
// connectivity, delivered-message traffic (utilization) and modeled coverage.
// Keyless and CORS-open by design, so the browser calls it directly (no worker
// proxy); the service edge-caches REST responses ~5 min.
//
// Request budget: ONLY `/v1/gateways/{a}` is built for one-request-per-row
// dashboard bursts. Everything else here is per wallet (the utilization index)
// or per opened Hotspot (detail, coverage) — never fan those out across a fleet.
// The network-wide reads at the end are per page load, never per Hotspot: the
// full index and one file per OUI for /lorawan-traffic, the manufacturer map's
// index and file for /hotspot-manufacturers. fetchHexGateways is per clicked
// spot on that page, at most ten cells a click.
//
// Semantics (see the service's docs/API.md):
//   - `status: 0` = active = "connected to the Helium Packet Router during the
//     most recent reported day". Liveness lands once per UTC day and is
//     anchored to `dataThrough` (an ISO timestamp marking the END of a 24h
//     window), never wall-clock — it is NOT an "online right now" flag.
//   - `utilization` = delivered LoRaWAN messages over the 30 data days ending
//     its own `dataThrough` (a YYYY-MM-DD data day — a different field and
//     format from the liveness anchor).
export const IOT_STATUS_API_BASE = "https://api-iot.heliumtools.org";

/** A utilization data day, "YYYY-MM-DD". */
export const DATA_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Lookups are cached for the service's own edge-cache window, so remounts
// (wallet A → B → back to A) cost zero requests; in-flight requests are shared
// by concurrent callers (StrictMode, the WebMCP tool alongside the page).
const CACHE_TTL_MS = 5 * 60 * 1000;

function apiFetch(path, signal) {
  return fetch(`${IOT_STATUS_API_BASE}${path}`, { signal: withTimeout(signal, 15_000) });
}

// ── Per-Hotspot gateway record (status + 30-day utilization summary) ─────────

/**
 * Normalize the gateway response's `utilization` block.
 *   ok          — a well-formed block (packets30d may be a real 0)
 *   unavailable — `null` sent `no-store` (a transient read failure on the
 *                 service; a retry gets the real block) or a malformed block
 *   unpublished — `null` sent cacheable: the utilization layer isn't published
 * `Cache-Control` is a CORS-safelisted response header, so it's readable here.
 */
function normalizeUtilization(raw, cacheControl) {
  if (raw == null) {
    const transient = /no-store/i.test(cacheControl || "");
    return { utilization: null, utilizationState: transient ? "unavailable" : "unpublished" };
  }
  const packets30d = Number(raw.packets30d);
  if (
    !Number.isFinite(packets30d) ||
    packets30d < 0 ||
    typeof raw.dataThrough !== "string" ||
    !DATA_DAY_RE.test(raw.dataThrough)
  ) {
    return { utilization: null, utilizationState: "unavailable" };
  }
  const ouis = Array.isArray(raw.ouis) ? raw.ouis.filter((o) => Number.isInteger(o) && o >= 0) : [];
  // Built once per record and stored by reference, so memoized consumers can
  // compare it by identity across scan flushes.
  return {
    utilization: Object.freeze({ packets30d, ouis: Object.freeze(ouis), dataThrough: raw.dataThrough }),
    utilizationState: "ok",
  };
}

async function requestGatewayStatus(address, { signal } = {}) {
  const res = await apiFetch(`/v1/gateways/${encodeURIComponent(address)}`, signal);
  if (res.status === 404) return { notFound: true };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  if (typeof data?.status !== "number") throw new Error("Malformed status response");
  return {
    status: data.status,
    dataThrough: data.dataThrough ?? null,
    // The service's own asserted res-12 cell (used to spot a footprint built
    // from a previous assertion). Absent when unasserted.
    hex: typeof data.location?.hex === "string" ? data.location.hex : null,
    ...normalizeUtilization(data.utilization, res.headers.get("cache-control")),
  };
}

/**
 * Look up one IoT Hotspot's record by its Helium public key (the fleet row's
 * entityKey). Returns:
 *   - { status: 0|1, dataThrough: string|null, hex: string|null,
 *       utilization: {packets30d, ouis, dataThrough}|null,
 *       utilizationState: "ok"|"unavailable"|"unpublished" } on 200
 *   - { notFound: true } on 404 (unknown to the service's inventory)
 * and throws on transport errors / other statuses so callers can mark the
 * Hotspot "unknown" rather than mislabeling it inactive. Only records with a
 * usable utilization block (or a definitive 404) are cached: a transient or
 * unpublished block must be re-asked on the next scan, not pinned.
 */
export const fetchGatewayStatus = dedupeAsync(requestGatewayStatus, CACHE_TTL_MS, {
  signalIndex: 1,
  max: 2000, // a couple of large fleets
  keep: (v) => v.notFound || v.utilizationState === "ok",
});

/** Bounded fan-out for a fleet scan (the service collapses per-row bursts at
 * its edge cache, but there's no batch endpoint). */
const SCAN_CONCURRENCY = 8;

/**
 * Look up every address with `fetchGatewayStatus`, SCAN_CONCURRENCY at a
 * time — the one per-row fan-out, shared by the dashboard's progressive scan
 * and its WebMCP tool. A failed lookup records `null` (→ "unknown", never
 * inactive). `dataThrough` keeps the NEWEST liveness anchor seen (ISO strings
 * order lexicographically): first-wins would be nondeterministic under
 * concurrency and could pin a stale day when cached and fresh records mix.
 *
 * `onProgress(result)` runs after each lookup with the live accumulator;
 * `isCancelled()` stops the workers early.
 * @returns {Promise<{statusByKey: Record<string, object|null>, dataThrough: string|null}>}
 */
export async function scanGatewayStatuses(addresses, { onProgress, isCancelled = () => false, signal } = {}) {
  throwIfAborted(signal);
  const result = { statusByKey: {}, dataThrough: null };
  let cursor = 0;
  async function worker() {
    while (!isCancelled() && cursor < addresses.length) {
      throwIfAborted(signal);
      const address = addresses[cursor++];
      let entry = null;
      try {
        entry = await fetchGatewayStatus(address, { signal });
      } catch {
        throwIfAborted(signal);
        // Transport failure / 5xx — stays null.
      }
      if (isCancelled()) return;
      result.statusByKey[address] = entry;
      if (entry?.dataThrough && (!result.dataThrough || entry.dataThrough > result.dataThrough)) {
        result.dataThrough = entry.dataThrough;
      }
      onProgress?.(result);
    }
  }
  await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, addresses.length) }, worker));
  throwIfAborted(signal);
  return result;
}

// ── Network utilization index (one request per page, not per Hotspot) ────────

async function requestUtilizationIndex({ signal } = {}) {
  const res = await apiFetch("/v1/iot/utilization", signal);
  if (res.status === 404) return { published: false };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  if (typeof data?.dataThrough !== "string" || !data.window) throw new Error("Malformed utilization index");
  const ouiStats = new Map();
  for (const o of Array.isArray(data.ouis) ? data.ouis : []) {
    if (Number.isInteger(o?.oui)) {
      ouiStats.set(o.oui, { gateways1d: o.gateways1d ?? null, gateways7d: o.gateways7d ?? null, gateways30d: o.gateways30d ?? null });
    }
  }
  return {
    published: true,
    dataThrough: data.dataThrough,
    days: Number(data.window.days) || 30,
    daysComplete: Number(data.window.daysComplete),
    missingDays: Array.isArray(data.window.missingDays) ? data.window.missingDays.filter((d) => DATA_DAY_RE.test(d)) : [],
    ouiStats,
  };
}

/**
 * The published utilization build's anchor and completeness, plus per-OUI
 * network totals. Used for the "lower bound" note (daysComplete < days), to
 * mark missing days in a Hotspot's daily chart, and for the per-OUI
 * "quiet network-wide" hint. Returns `{ published: false }` on 404 (no build
 * published); throws on failure (callers treat that as "completeness unknown").
 */
export const fetchUtilizationIndex = dedupeAsync(requestUtilizationIndex, CACHE_TTL_MS, { signalIndex: 0 });

// ── Per-Hotspot daily detail (lazy: only for a Hotspot the user opens) ───────

function normalizeOuiDetail(o) {
  return {
    oui: o.oui,
    packets30d: Number(o.packets30d) || 0,
    packets7d: Number(o.packets7d) || 0,
    packets1d: Number(o.packets1d) || 0,
    daysActive30d: Number.isFinite(Number(o.daysActive30d)) ? Number(o.daysActive30d) : null,
    firstDay: DATA_DAY_RE.test(o.firstDay || "") ? o.firstDay : null,
    lastDay: DATA_DAY_RE.test(o.lastDay || "") ? o.lastDay : null,
  };
}

async function requestUtilizationDetail(address, { signal } = {}) {
  const res = await apiFetch(`/v1/gateways/${encodeURIComponent(address)}/iot/utilization?series=1`, signal);
  if (res.status === 404) return { notFound: true };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  // 200 with dataThrough/window null = the layer is unpublished (the Hotspot
  // exists; there's no build to read).
  if (data?.dataThrough == null || data?.window == null) return { unpublished: true };
  if (!DATA_DAY_RE.test(data.dataThrough) || !DATA_DAY_RE.test(data.window.start || "")) {
    throw new Error("Malformed utilization detail");
  }
  return {
    detail: {
      dataThrough: data.dataThrough,
      window: {
        start: data.window.start,
        end: data.window.end,
        days: Number(data.window.days) || 30,
        daysComplete: Number(data.window.daysComplete),
      },
      packets30d: Number(data.packets30d) || 0,
      packets7d: Number(data.packets7d) || 0,
      packets1d: Number(data.packets1d) || 0,
      ouis: (Array.isArray(data.ouis) ? data.ouis : []).filter((o) => Number.isInteger(o?.oui)).map(normalizeOuiDetail),
      // Sparse: only days with rows are present. Incomplete days are dropped
      // by the service without saying which — completeness comes from the
      // index's missingDays.
      daily: (Array.isArray(data.daily) ? data.daily : [])
        .filter((r) => Number.isInteger(r?.oui) && DATA_DAY_RE.test(r?.day || ""))
        .map((r) => ({ day: r.day, oui: r.oui, packets: Number(r.packets) || 0 })),
    },
  };
}

/**
 * One Hotspot's delivered messages per OUI, per day, over the 30-day window
 * (`/v1/gateways/{a}/iot/utilization?series=1`, ~2 KB). Returns
 * `{ detail }` | `{ unpublished: true }` | `{ notFound: true }`; throws on
 * transport errors. Call only for a Hotspot the user opened.
 */
export const fetchGatewayUtilizationDetail = dedupeAsync(requestUtilizationDetail, CACHE_TTL_MS, {
  signalIndex: 1,
  max: 200,
  keep: (v) => !v.unpublished,
});

// ── Per-Hotspot modeled coverage footprint (lazy: one opened Hotspot) ────────

async function requestCoverage(address, { signal } = {}) {
  const res = await apiFetch(`/v1/gateways/${encodeURIComponent(address)}/iot/coverage`, signal);
  if (res.status === 404) return { notFound: true };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  if (!Array.isArray(data)) throw new Error("Malformed coverage response");
  return {
    cells: data
      .filter((c) => typeof c?.hex === "string" && Number.isFinite(Number(c?.rssi)))
      .map((c) => ({ hex: c.hex, rssi: Number(c.rssi) })),
  };
}

/**
 * The res-8 cells a Hotspot's MODELED coverage reaches, with modeled RSSI
 * (dBm). `{ cells: [] }` means not modeled (inactive, unasserted, not yet
 * built, or the layer is unpublished); `{ notFound: true }` on 404. A model,
 * not a measurement — callers must say so and show the terrain attribution.
 * Only one footprint is shown at a time, so a few are kept for back-and-forth.
 */
export const fetchGatewayCoverage = dedupeAsync(requestCoverage, CACHE_TTL_MS, { max: 10, signalIndex: 1 });

// ── Network-wide traffic (/lorawan-traffic: the index + one file per OUI) ────

/** The utilization layer's time windows, shortest first. */
export const TRAFFIC_WINDOWS = ["1d", "7d", "30d"];

const count = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const perWindow = (read) => Object.fromEntries(TRAFFIC_WINDOWS.map((w) => [w, count(read(w))]));

async function requestNetworkTraffic({ signal } = {}) {
  // `no-cache` revalidates every time: the edge can hand the browser a max-age
  // of hours, and a stale index beside fresh per-OUI files would describe
  // another day. (fetchUtilizationIndex above reads only completeness and can
  // live with the browser's copy.)
  const res = await fetch(`${IOT_STATUS_API_BASE}/v1/iot/utilization`, {
    cache: "no-cache",
    signal: withTimeout(signal, 15_000),
  });
  if (res.status === 404) return { published: false };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  const windows = data?.windows;
  if (
    !DATA_DAY_RE.test(data?.dataThrough || "") ||
    !data.window ||
    typeof data.files?.oui !== "string" ||
    !TRAFFIC_WINDOWS.every((w) => DATA_DAY_RE.test(windows?.[w]?.start || "") && DATA_DAY_RE.test(windows?.[w]?.end || ""))
  ) {
    throw new Error("Malformed utilization index");
  }
  const ouis = (Array.isArray(data.ouis) ? data.ouis : [])
    .filter((o) => Number.isInteger(o?.oui) && o.oui >= 0)
    .map((o) => ({
      oui: o.oui,
      hotspots: perWindow((w) => o[`gateways${w}`]),
      packets: perWindow((w) => o[`packets${w}`]),
    }));
  const listed = new Set(ouis.map((o) => o.oui));
  return {
    published: true,
    dataThrough: data.dataThrough,
    // The build's id. Goes into every per-OUI file URL (below).
    version: typeof data.version === "string" ? data.version : "",
    windows: Object.fromEntries(TRAFFIC_WINDOWS.map((w) => [w, { start: windows[w].start, end: windows[w].end }])),
    days: Number(data.window.days) || 30,
    daysComplete: Number(data.window.daysComplete),
    missingDays: Array.isArray(data.window.missingDays) ? data.window.missingDays.filter((d) => DATA_DAY_RE.test(d)) : [],
    totals: {
      hotspots: perWindow((w) => data.totals?.gateways?.[w]),
      packets: perWindow((w) => data.totals?.packets?.[w]),
    },
    // The busiest single Hotspot-on-one-OUI count per window (the top of the
    // map's packet slider).
    maxPackets: perWindow((w) => data.maxPackets?.[w]),
    ouis,
    files: {
      oui: data.files.oui,
      // The OUIs that have a file. Kept to the listed ones, so a file can never
      // arrive for an OUI the index has no row for.
      ouis: (Array.isArray(data.files.ouis) ? data.files.ouis : []).filter((id) => listed.has(id)),
    },
  };
}

/**
 * The network-wide utilization index: the data-through day, each window's
 * dates, network totals, and one row per OUI ({ oui, hotspots, packets }, each
 * keyed by window), plus where the per-OUI files live. The API says "gateways";
 * this site says Hotspots. Returns `{ published: false }` on 404 (no build
 * published); throws on any other failure. Shared for 30 s so the page and its
 * WebMCP tools make one request between them.
 */
export const fetchNetworkTraffic = dedupeAsync(requestNetworkTraffic, 30_000, { signalIndex: 0 });

/**
 * A per-OUI FeatureCollection as plain point records: { address, lng, lat,
 * p1, p7, p30 } (packets delivered in the 1/7/30-day windows). Anything
 * malformed yields []; features without a Point geometry, finite coordinates
 * or an address are skipped.
 */
export function normalizeTrafficPoints(geojson) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const out = [];
  for (const f of features) {
    const g = f?.geometry;
    const p = f?.properties;
    if (!g || g.type !== "Point" || !Array.isArray(g.coordinates) || g.coordinates.length < 2) continue;
    const [lng, lat] = g.coordinates;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    if (!p || typeof p.address !== "string" || !p.address) continue;
    out.push({ address: p.address, lng, lat, p1: count(p.packets1d), p7: count(p.packets7d), p30: count(p.packets30d) });
  }
  return out;
}

/**
 * A per-OUI file's URL. `template` is the index's `files.oui`
 * ("/v1/iot/utilization/oui/{oui}.geojson"), a path on the API's origin.
 * `version` goes in as `?v=`: the API ignores it, but it gives every build its
 * own URL, so the browser's cache (max-age=300 + stale-while-revalidate) can
 * never pair a file from an older build with a newer index.
 */
export function ouiTrafficUrl(template, oui, version) {
  const url = new URL(template.replace("{oui}", String(oui)), IOT_STATUS_API_BASE);
  if (url.origin !== IOT_STATUS_API_BASE) throw new Error("Unexpected utilization file location");
  if (version) url.searchParams.set("v", version);
  return url.toString();
}

async function requestOuiTraffic(oui, template, version, { signal } = {}) {
  // The files are application/geo+json, so not api.js's parseJson. The largest
  // is ~1.5 MB on the wire (~8 MB of JSON), hence the longer deadline.
  const res = await fetch(ouiTrafficUrl(template, oui, version), { signal: withTimeout(signal, 45_000) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return normalizeTrafficPoints(await res.json());
}

/**
 * One OUI's located Hotspots with their packet counts, from the per-OUI file
 * the index names (`index.files.oui`, `index.version`). `[]` on 404: the OUI
 * has no located Hotspots. Throws on any other failure. Results are immutable
 * per build, so they are kept for the session and shared by the map and its
 * WebMCP tools (the bound covers two builds' worth of OUIs across a nightly
 * publish). One request per OUI per page load (~60 files, a few at a time):
 * never per Hotspot.
 */
export const fetchOuiTraffic = dedupeAsync(requestOuiTraffic, Infinity, { signalIndex: 3, max: 160 });

// ── Manufacturer map (/hotspot-manufacturers: one index + one binary file) ───

const isMakerId = (id) => Number.isInteger(id) && id >= 1 && id <= 0xffff;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const TOTAL_KEYS = ["active", "known", "located", "unlocated", "nullIsland", "noRecord", "dataOnly", "withTraffic"];
const MAKER_KEYS = ["active", "located", "dataOnly", "withTraffic"];

function normalizeMakersMapIndex(data) {
  if (isObject(data) && "format" in data && data.format !== 1) {
    throw Object.assign(new Error("The manufacturer map's format has changed. Reload the page."), { code: "format" });
  }
  if (
    !isObject(data) ||
    data.format !== 1 ||
    typeof data.buildId !== "string" ||
    !data.buildId ||
    !DATA_DAY_RE.test(data.day || "") ||
    !isObject(data.totals) ||
    !Array.isArray(data.makers) ||
    !Array.isArray(data.files?.active) ||
    !data.files.active.length ||
    !data.files.active.every((f) => typeof f?.url === "string")
  ) {
    throw new Error("Malformed manufacturer map index");
  }
  const { dataThrough, windowDays } = data.traffic ?? {};
  const traffic =
    DATA_DAY_RE.test(dataThrough || "") && Number.isInteger(windowDays) && windowDays > 0 ? { dataThrough, windowDays } : null;
  // Without the traffic join there is no such number: null, never a real 0.
  const counts = (raw, keys) =>
    Object.fromEntries(keys.map((k) => [k, k === "withTraffic" && !traffic ? null : count(raw?.[k])]));
  const seen = new Set();
  const makers = [];
  for (const m of data.makers) {
    if (!isMakerId(m?.id) || seen.has(m.id)) continue;
    seen.add(m.id);
    makers.push({
      id: m.id,
      collection: typeof m.collection === "string" ? m.collection : null,
      name: typeof m.name === "string" && m.name.trim() ? m.name : null,
      ...counts(m, MAKER_KEYS),
    });
  }
  return {
    published: true,
    format: 1,
    buildId: data.buildId,
    builtAt: typeof data.builtAt === "string" ? data.builtAt : null,
    day: data.day,
    livenessDataThrough: typeof data.livenessDataThrough === "string" ? data.livenessDataThrough : null,
    traffic,
    totals: counts(data.totals, TOTAL_KEYS),
    makers,
    unresolved: counts(data.unresolved, MAKER_KEYS),
    files: { active: data.files.active.map((f) => ({ url: f.url, count: count(f.count), bytes: count(f.bytes) })) },
  };
}

async function requestMakersMapIndex({ signal } = {}) {
  // `no-store`: the edge can hand the browser a max-age of hours, and an old
  // index names a file that is eventually retired.
  const res = await fetch(`${IOT_STATUS_API_BASE}/v1/iot/makers/map`, {
    cache: "no-store",
    signal: withTimeout(signal, 15_000),
  });
  if (res.status === 404) return { published: false };
  const data = await parseJson(res);
  throwIfApiError(res, data);
  return normalizeMakersMapIndex(data);
}

/**
 * The manufacturer map's index: the day it describes, network totals, counts
 * per manufacturer and the files holding the dots. `{ published: false }` on
 * 404; throws otherwise (`code: "format"` when the page is too old to read it).
 * Shared for 30 s. The option `notBuild` is not sent: it only makes a different
 * cache key, so re-reading after a retired file's 404 (`{ notBuild: buildId }`)
 * can't be answered by the copy that named that file.
 */
export const fetchMakersMapIndex = dedupeAsync(requestMakersMapIndex, 30_000, { signalIndex: 0 });

/** A file named by the index, as an absolute URL. Throws unless it is a manufacturer map file on the API's origin. */
export function makersMapFileUrl(path) {
  const url = new URL(path, IOT_STATUS_API_BASE);
  if (url.origin !== IOT_STATUS_API_BASE || !url.pathname.startsWith("/v1/iot/makers/map/")) {
    throw new Error("Unexpected manufacturer map file location");
  }
  return url.toString();
}

/**
 * Decode a manufacturer map file (already gunzipped) into columns:
 *   { length, lng, lat: Int32Array (degrees x 1e5), maker: Uint16Array (0 =
 *     none resolved), flags: Uint8Array (bit 0 data-only, bit 1 delivered) }
 * Layout, little-endian: "HMM1", u32 N, then lng and lat as wrapping int32
 * deltas in four byte planes each, maker in two byte planes, one flags byte:
 * 8 + 11N bytes. Records are in res-12 cell order, by address within a cell.
 * Throws on anything else, so a damaged file is never drawn in part.
 */
export function decodeMakersMap(buffer) {
  const malformed = () => new Error("Malformed manufacturer map file");
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (b.length < 8 || b[0] !== 0x48 || b[1] !== 0x4d || b[2] !== 0x4d || b[3] !== 0x31) throw malformed();
  const n = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  if (b.length !== 8 + 11 * n) throw malformed();
  const deltas = (at, limit) => {
    const out = new Int32Array(n);
    let v = 0;
    for (let i = 0; i < n; i++) {
      v = (v + (b[at + i] | (b[at + n + i] << 8) | (b[at + 2 * n + i] << 16) | (b[at + 3 * n + i] << 24))) | 0;
      if (v > limit || v < -limit) throw malformed();
      out[i] = v;
    }
    return out;
  };
  const lng = deltas(8, 18_000_000);
  const lat = deltas(8 + 4 * n, 9_000_000);
  const maker = new Uint16Array(n);
  for (let i = 0; i < n; i++) maker[i] = b[8 + 8 * n + i] | (b[8 + 9 * n + i] << 8);
  return { length: n, lng, lat, maker, flags: b.slice(8 + 10 * n) };
}

/**
 * The browser undoes the file's gzip encoding, unless something on the way
 * dropped the Content-Encoding header and the body arrives still compressed.
 */
async function gunzipIfNeeded(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer;
  return new Response(new Response(buffer).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

async function requestMakersMapFile(path, { signal } = {}) {
  const url = makersMapFileUrl(path);
  const read = async () => {
    const res = await fetch(url, { signal: withTimeout(signal, 45_000) });
    if (!res.ok) throw new ApiError(`Request failed (${res.status})`, { status: res.status });
    return res.arrayBuffer();
  };
  let body;
  try {
    body = await read();
  } catch (err) {
    throwIfAborted(signal);
    // Once more for a dropped connection, a timeout or a 5xx. A 4xx is an answer.
    if (err?.status && err.status < 500) throw err;
    await abortableDelay(500, signal);
    body = await read();
  }
  return decodeMakersMap(await gunzipIfNeeded(body));
}

/**
 * One of the index's files, decoded (`path` is its `files.active[].url`).
 * Throws an ApiError with `.status` on an HTTP failure; 404 means the build was
 * retired and the index must be read again. A URL's content never changes, so
 * results are kept for the session.
 */
export const fetchMakersMapFile = dedupeAsync(requestMakersMapFile, Infinity, { signalIndex: 1, max: 2 });

// The endpoint answers at most this many rows, active ones first.
const HEX_GATEWAYS_MAX = 1000;

async function requestHexGateways(h3, { signal } = {}) {
  // `no-cache` revalidates: the default lets the browser keep an answer for hours.
  const res = await fetch(`${IOT_STATUS_API_BASE}/v1/gateways/hex/${encodeURIComponent(h3)}`, {
    cache: "no-cache",
    signal: withTimeout(signal, 15_000),
  });
  const data = await parseJson(res);
  throwIfApiError(res, data);
  if (!Array.isArray(data)) throw new Error("Malformed Hotspot list");
  const number = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    truncated: data.length >= HEX_GATEWAYS_MAX && data[data.length - 1]?.status === 0,
    rows: data
      .filter((g) => g?.status === 0 && typeof g.address === "string" && g.address)
      .map((g) => ({
        address: g.address,
        name: typeof g.name === "string" ? g.name : null,
        makerId: isMakerId(g.maker?.id) ? g.maker.id : 0,
        makerName: typeof g.maker?.name === "string" ? g.maker.name : null,
        dataOnly: g.capabilities?.fullHotspot === false,
        gainDbi: number(g.antenna?.gainDbi),
        elevationM: number(g.antenna?.elevationM),
      })),
  };
}

/**
 * The ACTIVE Hotspots asserted in one H3 cell: `{ rows, truncated }`. For a
 * clicked spot of the manufacturer map, at most ten cells a click.
 */
export const fetchHexGateways = dedupeAsync(requestHexGateways, CACHE_TTL_MS, { signalIndex: 1, max: 200 });

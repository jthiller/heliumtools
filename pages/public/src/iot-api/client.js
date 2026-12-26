import { abortableDelay, throwIfAborted, withTimeout } from "../lib/abort.js";
import { IOT_API_BASE } from "./reference.js";

// The docs page's own caller. Unlike lib/iotStatusApi.js (which normalizes
// responses for the tools that consume them), this returns what came back as it
// came back, with the facts a reader of API docs wants beside it: the status,
// how long it took, and the caching headers.

/** Headers shown beside a response. All are CORS-safelisted, so readable here. */
const SHOWN_HEADERS = ["content-type", "cache-control"];

/**
 * GET a path on the IoT API.
 * @returns {Promise<{url, status, ok, ms, headers, data, bytes}>} `data` is the
 *   parsed JSON (GeoJSON included), or null for an empty or non-JSON body.
 */
export async function callApi(path, { signal } = {}) {
  const url = `${IOT_API_BASE}${path}`;
  const started = performance.now();
  const res = await fetch(url, { signal: withTimeout(signal, 30_000) });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  const headers = {};
  for (const name of SHOWN_HEADERS) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  let data = null;
  if (text && /json/i.test(headers["content-type"] || "")) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { url, status: res.status, ok: res.ok, ms, headers, data, bytes: text.length };
}

/** Waits before a second and a third try of a request that failed. */
const RETRY_DELAYS_MS = [400, 1200];

/**
 * The Hotspots in one H3 cell (the area scan's fetcher).
 *
 * A scan is dozens of requests and one failure would discard all of it, so a
 * 5xx or a dropped connection is tried again: the API's 500s are transient. A
 * 4xx is not retried (it will not change), and neither is the caller's own
 * cancellation.
 */
export async function fetchHexHotspots(cell, { signal } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    let res = null;
    try {
      res = await callApi(`/v1/gateways/hex/${cell}`, { signal });
    } catch (err) {
      throwIfAborted(signal);
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
    }
    if (res?.ok && Array.isArray(res.data)) return res.data;
    if (res && (res.status < 500 || attempt >= RETRY_DELAYS_MS.length)) {
      throw new Error(`HTTP ${res.status} for ${cell}`);
    }
    await abortableDelay(RETRY_DELAYS_MS[attempt], signal);
  }
}

const MAX_ARRAY = 3;

/**
 * A copy of a response trimmed for reading: arrays longer than a few entries
 * keep their first ones and say how many were left out. Returns
 * `{ value, trimmed }`.
 */
export function trimForDisplay(value) {
  let trimmed = false;
  function walk(node) {
    if (Array.isArray(node)) {
      const flat = node.every((item) => item === null || typeof item !== "object");
      const limit = flat ? 12 : MAX_ARRAY;
      if (node.length > limit) {
        trimmed = true;
        return [...node.slice(0, limit).map(walk), `… ${node.length - limit} more`];
      }
      return node.map(walk);
    }
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
    }
    return node;
  }
  return { value: walk(value), trimmed };
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

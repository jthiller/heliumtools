// Reads one build of the manufacturer map: its index, then its dots. No React:
// the page's hook (useMakersMap.js) and the agent tools (webmcpTools.js) share it
// and, through the client's caches, each other's requests.
import { throwIfAborted } from "../lib/abort.js";
import { fetchMakersMapFile, fetchMakersMapIndex } from "../lib/iotStatusApi.js";

/** A state of the map's data the page explains in words: `code` is "unpublished". */
export class MakersMapError extends Error {
  constructor(code) {
    super(`Manufacturer map: ${code}`);
    this.name = "MakersMapError";
    this.code = code;
  }
}

/** Several files' records as one set, in the index's order. */
export function concatRecords(parts) {
  if (parts.length === 1) return parts[0];
  const length = parts.reduce((n, p) => n + p.length, 0);
  const out = {
    length,
    lng: new Int32Array(length),
    lat: new Int32Array(length),
    maker: new Uint16Array(length),
    flags: new Uint8Array(length),
  };
  let at = 0;
  for (const p of parts) {
    for (const key of ["lng", "lat", "maker", "flags"]) out[key].set(p[key], at);
    at += p.length;
  }
  return out;
}

/**
 * { index, records }. `onIndex(index)` runs before the dots are read, and again
 * if the build changed underneath: a file's 404 means its build was retired, so
 * the index is read once more, and a newer build is followed once.
 */
export async function loadMakersMap({ signal, onIndex } = {}) {
  let index = await fetchMakersMapIndex({ signal });
  for (let reread = false; ; reread = true) {
    if (!index.published) throw new MakersMapError("unpublished");
    onIndex?.(index);
    try {
      const parts = await Promise.all(
        index.files.active.map(async ({ url, count }) => {
          const records = await fetchMakersMapFile(url, { signal });
          if (records.length !== count) throw new Error("Manufacturer map file does not match its index");
          return records;
        }),
      );
      return { index, records: concatRecords(parts) };
    } catch (err) {
      throwIfAborted(signal);
      if (err?.status !== 404 || reread) throw err;
      const next = await fetchMakersMapIndex({ signal, notBuild: index.buildId });
      if (next.published && next.buildId === index.buildId) throw err; // the same build: a real fault
      index = next;
    }
  }
}

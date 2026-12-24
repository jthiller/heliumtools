import { useCallback, useEffect, useMemo, useState } from "react";
import { abortableDelay, throwIfAborted } from "../lib/abort.js";
import { fetchHexGateways } from "../lib/iotStatusApi.js";
import { cellAt, joinCell, recordsAt, slotLookup } from "./data.js";

/** Cells read at once. A spot has ten at most. */
const CONCURRENCY = 4;
const IDLE = { id: null, attempt: 0, cells: null };

/** One cell's rows, tried once more after a dropped connection or a 5xx. */
async function readCell(h3, signal) {
  try {
    return await fetchHexGateways(h3, { signal });
  } catch (err) {
    throwIfAborted(signal);
    if (err?.status && err.status < 500) throw err;
    await abortableDelay(400, signal);
    return fetchHexGateways(h3, { signal });
  }
}

/**
 * The named Hotspots at a clicked spot, read live and matched to the day's
 * records (data.js joinCell): { status, cells, retry }. `status` is "idle" (no
 * spot), "far" (too many places: nothing is requested), "loading" or "ready".
 * Each cell is { h3, lng, lat, rows, exact, truncated, error }; one that failed
 * has `error` and no rows, and the others still list theirs. Filters don't
 * refetch. A new spot, a close, a retry or an unmount cancels what is in flight.
 */
export default function useSpotRows(spot, scene, rows) {
  const [done, setDone] = useState(IDLE);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const slotOf = useMemo(() => slotLookup(rows), [rows]);

  useEffect(() => {
    if (!spot?.cells || !scene) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const records = recordsAt(scene, spot.cells);
    const cells = new Array(spot.cells.length);
    let next = 0;
    const worker = async () => {
      while (next < cells.length && !signal.aborted) {
        const i = next++;
        const place = spot.cells[i];
        const h3 = cellAt(place);
        try {
          const { rows: live, truncated } = await readCell(h3, signal);
          cells[i] = { h3, ...place, ...joinCell(records[i], live, slotOf), truncated, error: null };
        } catch (error) {
          cells[i] = { h3, ...place, rows: [], exact: false, truncated: false, error };
        }
      }
    };
    Promise.all(Array.from({ length: Math.min(CONCURRENCY, cells.length) }, worker)).then(() => {
      if (!signal.aborted) setDone({ id: spot.id, attempt, cells });
    });
    return () => controller.abort();
  }, [spot, scene, slotOf, attempt]);

  const cells = spot?.cells && done.id === spot.id && done.attempt === attempt ? done.cells : null;
  const status = !spot ? "idle" : !spot.cells ? "far" : cells ? "ready" : "loading";
  return { status, cells, retry };
}

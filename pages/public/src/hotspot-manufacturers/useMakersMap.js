import { useCallback, useEffect, useState } from "react";
import { loadMakersMap } from "./load.js";

// "index" (reading the latest day) -> "file" (index in, dots loading) -> "ready" | "error"
const INITIAL = { status: "index", error: null, index: null, records: null };

/**
 * The map's data: { status, error, index, records, reload }. `error` is
 * "unpublished", "format" (this page is too old for the data) or "failed". An
 * error that keeps its `index` means only the dots failed, and the counts still
 * stand. `reload()` tries again, keeping what it has.
 */
export default function useMakersMap() {
  const [state, setState] = useState(INITIAL);
  const [run, setRun] = useState(0);
  const reload = useCallback(() => setRun((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState(({ index }) => (index ? { ...INITIAL, status: "file", index } : INITIAL));
    loadMakersMap({
      signal,
      onIndex: (index) => {
        if (!signal.aborted) setState({ ...INITIAL, status: "file", index });
      },
    }).then(
      ({ index, records }) => {
        if (!signal.aborted) setState({ status: "ready", error: null, index, records });
      },
      (err) => {
        if (signal.aborted) return;
        const known = err?.code === "unpublished" || err?.code === "format";
        if (!known) console.error("[hotspot-manufacturers] load failed:", err);
        // Counts from a build that is gone, or in a format this page can't read, don't stand.
        setState(({ index }) => ({ ...INITIAL, status: "error", error: known ? err.code : "failed", index: known ? null : index }));
      },
    );
    return () => controller.abort();
  }, [run]);

  return { ...state, reload };
}

// LoRaWAN Traffic Map (/lorawan-traffic): every IoT Hotspot that delivered
// LoRaWAN packets, colored by the network operator (OUI) that received them,
// or by the Hotspot's manufacturer.
// Docs: ./CLAUDE.md.
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeftIcon, ChevronUpIcon } from "@heroicons/react/24/outline";
import useDarkMode from "../lib/useDarkMode.js";
import useMediaQuery from "../lib/useMediaQuery.js";
import { abortableDelay } from "../lib/abort.js";
import { numberFormatter } from "../lib/utils.js";
import { useWebMcpTools } from "../webmcp/useWebMcpTools.js";
import { makeLorawanTrafficTools } from "./webmcpTools.js";
import useTraffic from "./useTraffic.js";
import MapCanvas from "./MapCanvas.jsx";
import {
  boundsOf,
  buildMakerScene,
  buildScene,
  clampRange,
  countShown,
  groupHits,
  hitsNear,
  makerLookup,
  readMakerUrlState,
  readUrlState,
  sceneSizes,
  showTrafficError,
  shownHits,
  writeUrlState,
} from "./data.js";
import { AboutData, FiltersPanel, LocationCard, LocationRows, MakerPicker, OperatorPicker, Spinner, locationTitle } from "./panels.jsx";
import "./lorawan-traffic.css";

const FILL_ALPHA = 184; // 72%
const fmt = (n) => numberFormatter.format(n);
const ouiOf = (row) => row.oui;
const makerIdOf = (row) => row.id;

/**
 * A picker's switched-on set, the same for operators and makers. `picked` is
 * the Set the user chose, or null for every id (the default, and what keeps a
 * reload's new ids on); `enabled` resolves it against `allIds`. `toggle(id,
 * on)` flips one id; `setMany(want)` sets exactly the `rows` that pass `want`.
 * `idOf` must be stable (module-level), so the callbacks keep their identity.
 */
function usePickedSet(seedIds, allIds, rows, idOf) {
  const [picked, setPicked] = useState(() => (seedIds ? new Set(seedIds) : null));
  const enabled = useMemo(() => new Set(picked === null ? allIds : allIds.filter((id) => picked.has(id))), [picked, allIds]);
  const toggle = useCallback(
    (id, on) =>
      setPicked((prev) => {
        const next = new Set(prev === null ? allIds : prev);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [allIds],
  );
  const setMany = useCallback((want) => setPicked(new Set((rows ?? []).filter(want).map(idOf))), [rows, idOf]);
  return { setPicked, enabled, toggle, setMany };
}

export default function LorawanTrafficMap() {
  const isDark = useDarkMode();
  const isMobile = useMediaQuery("(max-width: 767px)");
  const traffic = useTraffic();
  const { index, rows, layers, makerRows } = traffic;

  // Filters, seeded once from the URL and written back to it (below).
  const [seed] = useState(() => readUrlState(new URLSearchParams(window.location.search)));
  const [win, setWin] = useState(seed.win);
  const [storedRange, setStoredRange] = useState({ lo: seed.min ?? 1, hi: seed.max ?? 1, open: seed.max == null });
  const [makerSeed] = useState(() => readMakerUrlState(new URLSearchParams(window.location.search)));
  const [by, setBy] = useState(makerSeed.by); // "operator" | "maker": what the map is colored by

  // The camera and the hover live in MapCanvas, so neither re-renders this page.
  const [selection, setSelection] = useState(null); // { lng, lat, hits } for a clicked spot
  const [sheetOpen, setSheetOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const mapRef = useRef(null);
  const mapBoxRef = useRef(null);
  const userMoved = useRef(false);
  const noteUserMove = useCallback(() => {
    userMoved.current = true;
  }, []);

  const allOuis = useMemo(() => rows.map((r) => r.oui), [rows]);
  const rowsByOui = useMemo(() => new Map(rows.map((r) => [r.oui, r])), [rows]);
  const { setPicked, enabled, toggle: toggleOui, setMany } = usePickedSet(seed.ouis, allOuis, rows, ouiOf);
  // A build without maker data has the operator view only, whatever the URL
  // asked for; the URL is then rewritten without it.
  const view = makerRows ? by : "operator";
  const allMakers = useMemo(() => (makerRows ? makerRows.map((r) => r.id) : []), [makerRows]);
  const {
    setPicked: setPickedMakers,
    enabled: enabledMakers,
    toggle: toggleMaker,
    setMany: setManyMakers,
  } = usePickedSet(makerSeed.makers, allMakers, makerRows, makerIdOf);
  // The maker filter ({ rows, on }), or null while it shows every maker. Null
  // is what keeps the operator view's sizes, counts and framing on the exact
  // path they took before makers existed.
  const makerFilter = useMemo(
    () => (makerRows && enabledMakers.size !== allMakers.length ? { rows: makerRows, on: enabledMakers } : null),
    [makerRows, enabledMakers, allMakers],
  );
  // The counts also need the maker rows, and the per-maker tallies, whenever
  // the manufacturer picker shows them; the operator view reads neither.
  const countMakers = useMemo(
    () => (view === "maker" ? makerFilter ?? { rows: makerRows, on: null } : makerFilter),
    [view, makerFilter, makerRows],
  );
  // The tooltip's and the clicked spot's maker lookup: one per load, so the
  // memo'd MapCanvas keeps its props between filter moves. An id no row lists
  // reads as "Unknown manufacturer", as everywhere else.
  const makerOf = useMemo(() => {
    if (!makerRows) return null;
    const lookup = makerLookup(makerRows);
    return (x) => lookup(x.maker);
  }, [makerRows]);
  const max = index ? Math.max(1, index.maxPackets[win]) : 1;
  const range = useMemo(() => clampRange(storedRange, max), [storedRange, max]);
  // The slider stays live while the map and the counts catch up.
  const drawnRange = useDeferredValue(range);

  const scratch = useMemo(() => ({ seen: new Uint32Array(traffic.hotspotIds), epoch: 0 }), [traffic.hotspotIds]);
  const shown = useMemo(
    () => countShown({ rows, layers, enabled, win, range: drawnRange, scratch, makers: countMakers, perMaker: view === "maker" }),
    [rows, layers, enabled, win, drawnRange, scratch, countMakers, view],
  );

  // ---- URL ----
  const navigate = useNavigate();
  const { search } = useLocation();
  useEffect(() => {
    if (!index) return undefined;
    const next = writeUrlState({ win, enabled, allOuis, range, by: view, enabledMakers, allMakers });
    if (next === search.replace(/^\?/, "")) return undefined;
    // Debounced: a slider drag would otherwise rewrite the URL on every step,
    // and browsers throttle history updates.
    const timer = setTimeout(() => navigate({ search: next ? `?${next}` : "" }, { replace: true }), 400);
    return () => clearTimeout(timer);
  }, [index, win, enabled, allOuis, range, view, enabledMakers, allMakers, search, navigate]);

  // ---- camera ----
  // Frames the given operators' dots whose maker is on: what the filters show.
  // `makers` defaults to the rendered maker filter; showTraffic passes the one
  // it is about to set, since its state update hasn't rendered yet.
  const fitTo = useCallback(
    (ouis, makers = makerFilter) => {
      const bounds = boundsOf(layers, ouis.length ? ouis : allOuis, makers);
      if (bounds) mapRef.current?.fitBounds(bounds);
    },
    [layers, allOuis, makerFilter],
  );
  const fitRef = useRef(fitTo);
  fitRef.current = fitTo;

  // Frame the data once, when the last layer lands, unless the user already moved the map.
  const framed = useRef(false);
  useEffect(() => {
    if (traffic.status !== "ready" || framed.current) return;
    framed.current = true;
    if (!userMoved.current) fitRef.current([...enabled]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [traffic.status]);

  // ---- the map's dots ----
  const drawOrder = useMemo(
    // Largest operators first, so smaller ones draw on top.
    () => [...rows].sort((a, b) => b.hotspots["30d"] - a.hotspots["30d"] || a.oui - b.oui),
    [rows],
  );
  // Every loaded dot as flat arrays (rebuilt as files arrive, and when the
  // view switches: the manufacturer view draws maker by maker), and each dot's
  // size under the filters (rebuilt when a filter moves). MapCanvas draws them
  // and hit-tests hovers against them; clicks are hit-tested here.
  const scene = useMemo(
    () => (view === "maker" ? buildMakerScene(makerRows, drawOrder, layers, FILL_ALPHA) : buildScene(drawOrder, layers, FILL_ALPHA)),
    [view, makerRows, drawOrder, layers],
  );
  const sizes = useMemo(
    () => sceneSizes(scene, { enabled, win, range: drawnRange, makers: makerFilter }),
    [scene, enabled, win, drawnRange, makerFilter],
  );

  // A clicked spot keeps the dots that were under the click, and lists the ones
  // the map still shows: change the window, the range or the operators and the
  // list follows. With none left there is no card and no ring.
  const group = useMemo(() => {
    if (!selection) return null;
    const hits = shownHits(selection.hits, { enabled, win, range: drawnRange, makers: makerFilter });
    return hits.length ? groupHits(hits, win) : null;
  }, [selection, enabled, win, drawnRange, makerFilter]);
  // A reload replaces every point, so what was clicked is gone.
  useEffect(() => {
    setSelection(null);
  }, [index]);

  // A click lists every shown Hotspot under it, not just the top dot.
  const handlePick = useCallback(
    ({ x, y, viewport }) => {
      const hits = hitsNear(scene, sizes.radius, {
        x,
        y,
        project: (c) => viewport.project(c),
        unproject: (c) => viewport.unproject(c),
      });
      if (!hits.length) {
        setSelection(null);
        return;
      }
      const found = groupHits(hits, win);
      const [lng, lat] = found.sameSpot ? [found.rows[0].lng, found.rows[0].lat] : viewport.unproject([x, y]);
      setSelection({ lng, lat, hits });
      setSheetOpen(true);
    },
    [scene, sizes, win],
  );

  // ---- WebMCP ----
  const live = useRef(null);
  live.current = traffic;
  const showTraffic = useCallback(async ({ ouis, window: nextWin, minPackets, maxPackets, by: nextBy = "operator", makers = null }, { signal } = {}) => {
    // Wait for every layer: the counts returned below need them all.
    for (;;) {
      const { status, error } = live.current;
      if (status === "ready") break;
      if (status === "error") throw new Error(error);
      await abortableDelay(250, signal);
    }
    const data = live.current;
    // An unknown OUI or maker id, or the manufacturer view on a build without
    // maker data, is an error rather than a silent no-op.
    const problem = showTrafficError(data, { ouis, by: nextBy, makers });
    if (problem) throw new Error(problem);
    const { makerRows } = data;
    const nextMakers = makerRows ? new Set(makers || makerRows.map((r) => r.id)) : null;
    const nextMakerFilter = makers ? { rows: makerRows, on: nextMakers } : null;
    const nextEnabled = new Set(ouis || data.rows.map((r) => r.oui));
    const nextMax = Math.max(1, data.index.maxPackets[nextWin]);
    const nextRange = clampRange({ lo: minPackets, hi: maxPackets ?? 1, open: maxPackets == null }, nextMax);
    setWin(nextWin);
    setStoredRange(nextRange);
    setPicked(ouis ? nextEnabled : null);
    setBy(nextBy);
    setPickedMakers(makers ? nextMakers : null);
    setSelection(null);
    userMoved.current = true; // the agent placed the camera; don't re-frame over it
    fitRef.current([...nextEnabled], nextMakerFilter);
    const counts = countShown({
      rows: data.rows,
      layers: data.layers,
      enabled: nextEnabled,
      win: nextWin,
      range: nextRange,
      scratch: { seen: new Uint32Array(data.hotspotIds), epoch: 0 },
      // With maker rows the counts carry perMaker (`on` null counts every
      // maker without filtering), and the maker filter when one is set.
      makers: makerRows ? { rows: makerRows, on: makers ? nextMakers : null } : null,
      perMaker: !!makerRows,
    });
    return {
      index: data.index,
      rows: data.rows,
      enabled: nextEnabled,
      win: nextWin,
      range: nextRange,
      counts,
      failed: data.failed,
      by: nextBy,
      makerRows,
      enabledMakers: nextMakers,
    };
  }, [setPicked, setPickedMakers]); // both stable: useState setters
  useWebMcpTools(() => makeLorawanTrafficTools({ showTraffic }), []);

  // ---- panels ----
  const loadingLayers = traffic.status === "layers";

  const statusBlock =
    traffic.status === "index" ? (
      <div className="flex items-center gap-2.5 px-4 py-4 text-sm text-content-secondary" role="status">
        <Spinner />
        Loading the network summary
      </div>
    ) : traffic.status === "error" ? (
      <div className="space-y-2.5 px-4 py-4">
        <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/40 dark:text-rose-300">
          {traffic.error}
        </p>
        <button
          type="button"
          onClick={traffic.reload}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
        >
          Try again
        </button>
      </div>
    ) : null;

  const filters = index && (
    <FiltersPanel
      index={index}
      view={view}
      win={win}
      onWin={setWin}
      range={range}
      max={max}
      onRange={setStoredRange}
      shown={shown}
      loading={loadingLayers}
      open={filtersOpen}
      onToggle={() => setFiltersOpen((v) => !v)}
    />
  );

  // Both filters always apply; the one the picker isn't listing is said under it.
  const viewSwitch = { view, onView: setBy, makersAvailable: !!makerRows };
  const pickerProps = (listClassName) => ({ traffic, shown, win, onFit: () => fitTo([...enabled]), viewSwitch, listClassName });
  const picker = (listClassName) =>
    index && (
      <>
        {view === "maker" ? (
          <MakerPicker
            {...pickerProps(listClassName)}
            enabled={enabledMakers}
            onToggle={toggleMaker}
            onSetMany={setManyMakers}
            alsoFiltered={
              enabled.size !== allOuis.length ? { on: enabled.size, of: allOuis.length, noun: "operators", onReset: () => setPicked(null) } : null
            }
          />
        ) : (
          <OperatorPicker
            {...pickerProps(listClassName)}
            enabled={enabled}
            onToggle={toggleOui}
            onSetMany={setMany}
            alsoFiltered={
              makerFilter ? { on: enabledMakers.size, of: allMakers.length, noun: "manufacturers", onReset: () => setPickedMakers(null) } : null
            }
          />
        )}
        <AboutData index={index} namesLoaded={traffic.namesLoaded} makersAvailable={!!makerRows} />
      </>
    );

  return (
    <div className="flex h-screen flex-col bg-surface-inset">
      <header className="shrink-0 border-b border-border bg-surface-raised">
        <div className="flex items-center justify-between px-4 py-3 md:px-6 md:py-4">
          <a href="/" className="flex items-center gap-2 text-content hover:opacity-80 md:gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-accent text-xs font-semibold text-white md:h-10 md:w-10 md:text-sm">
              HT
            </div>
            <span className="font-display text-sm font-semibold tracking-[-0.02em] md:text-[17px]">Helium Tools</span>
            <span className="hidden text-[13px] text-content-tertiary md:inline">Operator utilities</span>
          </a>
          <span className="text-sm font-semibold text-content">LoRaWAN Traffic Map</span>
        </div>
      </header>

      <div ref={mapBoxRef} className="relative flex-1 overflow-hidden">
        <MapCanvas
          ref={mapRef}
          boxRef={mapBoxRef}
          scene={scene}
          sizes={sizes}
          ring={group ? selection : null}
          win={win}
          view={view}
          makerOf={makerOf}
          isDark={isDark}
          isMobile={isMobile}
          onPick={handlePick}
          onUserMove={noteUserMove}
        />

        {/* Desktop: filters and the operator picker float on the left, a clicked spot on the right. */}
        <div className="pointer-events-none absolute bottom-0 left-0 top-0 z-10 hidden w-[412px] flex-col gap-3 overflow-y-auto p-4 md:flex">
          <div className="pointer-events-auto shrink-0 rounded-xl bg-surface-raised shadow-soft">{statusBlock || filters}</div>
          {index && (
            // No overflow-hidden and no fixed minimum: the card's minimum is its
            // content (the picker with a three-row list, plus the notes when they
            // are open), so opening the notes in a short window makes the card
            // taller and the sidebar scroll.
            <div className="pointer-events-auto flex flex-1 flex-col rounded-xl bg-surface-raised shadow-soft">
              {picker("min-h-[132px] flex-1")}
            </div>
          )}
        </div>
        {group && (
          // A flex column with a definite height (top and bottom are set), so the
          // card can shrink to it and scroll its rows. An auto-height wrapper in
          // between would leave the card's max-height unresolved and a long list
          // would run off the map.
          <div className="pointer-events-none absolute bottom-16 right-4 top-4 z-10 hidden w-[360px] flex-col md:flex">
            <LocationCard group={group} rowsByOui={rowsByOui} makerOf={makerOf} view={view} win={win} onClose={() => setSelection(null)} />
          </div>
        )}

        {/* Phones: one bottom sheet for everything. */}
        <div className="absolute bottom-0 left-0 right-0 z-10 md:hidden">
          <div className="rounded-t-2xl bg-surface-raised shadow-[0_-4px_20px_rgba(0,0,0,0.08)]">
            <button
              type="button"
              onClick={() => setSheetOpen((v) => !v)}
              aria-label={sheetOpen ? "Collapse panel" : "Expand panel"}
              aria-expanded={sheetOpen}
              className="flex w-full justify-center py-2"
            >
              <span className="h-1 w-9 rounded-full bg-content-tertiary/40" />
            </button>

            {statusBlock}

            {index && group && sheetOpen && (
              <div className="flex max-h-[55vh] flex-col">
                <div className="flex items-center justify-between gap-3 px-4 pb-2">
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-content-secondary transition hover:text-content"
                  >
                    <ArrowLeftIcon className="h-3.5 w-3.5" />
                    Filters
                  </button>
                  <span className="text-xs font-medium text-content">
                    {locationTitle(group)}, {win}
                  </span>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto border-t border-border-muted">
                  <LocationRows group={group} rowsByOui={rowsByOui} makerOf={makerOf} view={view} />
                </div>
              </div>
            )}

            {index && !sheetOpen && (
              <button type="button" onClick={() => setSheetOpen(true)} className="flex w-full items-center gap-2 px-4 pb-3 text-left">
                <span className="text-sm font-semibold text-content">
                  {loadingLayers
                    ? `Loading operators, ${fmt(traffic.loaded)} of ${fmt(traffic.total)}`
                    : group
                      ? locationTitle(group)
                      : `${fmt(shown.unique)} Hotspots shown, ${win}`}
                </span>
                <span className="ml-auto flex items-center gap-1 text-xs text-content-tertiary">
                  {group ? "Details" : "Filters"}
                  <ChevronUpIcon className="h-3.5 w-3.5" />
                </span>
              </button>
            )}

            {index && sheetOpen && !group && (
              <div className="max-h-[60vh] overflow-y-auto">
                {filters}
                <div className="flex flex-col border-t border-border-muted">{picker("h-64")}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

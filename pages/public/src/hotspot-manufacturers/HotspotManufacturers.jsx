// Hotspot Manufacturers (/hotspot-manufacturers): every active, located Hotspot
// as one dot, colored by the on-chain collection it was issued into.
// Docs: ./CLAUDE.md.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeftIcon } from "@heroicons/react/24/outline";
import { abortableDelay } from "../lib/abort.js";
import useDarkMode from "../lib/useDarkMode.js";
import useMediaQuery from "../lib/useMediaQuery.js";
import { useWebMcpTools } from "../webmcp/useWebMcpTools.js";
import { COPY } from "./copy.js";
import {
  CLICK_PAD,
  OTHER_KEY,
  SCOPES,
  TOUCH_PAD,
  TRAFFICS,
  TYPES,
  UNKNOWN_KEY,
  buildRows,
  buildScene,
  contextDrawable,
  contextShown,
  countDots,
  defaultCamera,
  drawable,
  fitCamera,
  fitPicks,
  flagMask,
  hitsUnder,
  lentSlots,
  nextPicked,
  readUrlState,
  sceneBounds,
  sceneColors,
  sceneShown,
  showPlan,
  slotHex,
  slotLookup,
  slotMask,
  slotRgba,
  spotAt,
  spotCamera,
  spotNote,
  spotRows,
  spotSummary,
  subScene,
  sumSlots,
  togglePick,
  visibleArea,
  writeUrlState,
} from "./data.js";
import MapCanvas from "./MapCanvas.jsx";
import { AboutData, FiltersFold, ManufacturerPanel, PageIntro, SheetSummary, SpotBody, SpotCard } from "./panels.jsx";
import useMakersMap from "./useMakersMap.js";
import useMapInsets from "./useMapInsets.js";
import useSpotRows from "./useSpotRows.js";
import { makeManufacturerTools } from "./webmcpTools.js";

const NO_ROWS = [];
const NO_DRAWABLES = [];

/** The collapsed sheet's line: the scope wins over a selection, which wins over the filters. */
function sheetText({ status, error, rows, picks, slotOn, scope, counts, networkCounts, filtered }) {
  if (status === "error") return error === "unpublished" ? COPY.sheet.unpublished : COPY.sheet.failed;
  if (status !== "ready") return COPY.loadingDots;
  if (scope === "view") return COPY.sheet.inView(counts.total);
  if (picks.length) {
    const n = sumSlots(networkCounts.bySlot, slotOn);
    if (picks.length > 1) return COPY.sheet.picked(COPY.sheet.manufacturers(slotOn.reduce((sum, on) => sum + on, 0)), n);
    const name = picks[0] === OTHER_KEY ? COPY.others(rows.filter((r) => r.group === "other").length) : rows.find((r) => r.key === picks[0]).name;
    return COPY.sheet.picked(name, n);
  }
  return filtered ? COPY.sheet.filtered(networkCounts.total) : COPY.sheet.active(networkCounts.total);
}

export default function HotspotManufacturers() {
  const isDark = useDarkMode();
  const isMobile = useMediaQuery("(max-width: 767px)");
  const { status, error, index, records, reload } = useMakersMap();

  useEffect(() => {
    const before = document.title;
    document.title = COPY.title;
    return () => {
      document.title = before;
    };
  }, []);

  // Filters, picks and camera: seeded once from the URL, written back below.
  const [seed] = useState(() => readUrlState(new URLSearchParams(window.location.search)));
  const [type, setType] = useState(seed.type);
  const [askedTraffic, setTraffic] = useState(seed.traffic);
  const [askedScope, setScope] = useState(seed.scope);
  const [storedPicked, setStoredPicked] = useState(null); // null until a row is clicked: the URL's picks
  const [camera, setCamera] = useState(null); // where the map last came to rest
  const [placed, setPlaced] = useState(seed.camera !== null); // the camera is someone's choice, not the page's framing
  const [spot, setSpot] = useState(null); // a clicked spot: { id, indices, cells, lng, lat }
  const [sheetOpen, setSheetOpen] = useState(false);

  const traffic = index && !index.traffic ? TRAFFICS[0] : askedTraffic;
  const filtered = type !== TYPES[0] || traffic !== TRAFFICS[0];

  const boxRef = useRef(null);
  const sidebarRef = useRef(null);
  const sheetRef = useRef(null);
  const handleRef = useRef(null); // the phone sheet's handle
  const mapRef = useRef(null);
  const { layout, read: readInsets } = useMapInsets(boxRef, sidebarRef, sheetRef, isMobile);
  const [initialCamera, setInitialCamera] = useState(null);
  if (layout && !initialCamera) setInitialCamera(seed.camera ? fitCamera(seed.camera, layout) : defaultCamera(layout, layout));

  // ---- manufacturers, picks and dots ----
  // Each step depends only on what is listed, so a filter rebuilds one small
  // array per scene, never positions, order or colors.
  const rows = useMemo(() => (index ? buildRows(index) : NO_ROWS), [index]);
  const slotOf = useMemo(() => slotLookup(rows), [rows]);
  const picked = useMemo(() => {
    const fitted = fitPicks(storedPicked?.picks ?? seed.picks, rows);
    return storedPicked && fitted.length === storedPicked.picks.length ? storedPicked : nextPicked(storedPicked, fitted, rows);
  }, [storedPicked, seed, rows]);
  const { picks, accents } = picked;
  const unknownPicked = picks.includes(UNKNOWN_KEY);

  const scene = useMemo(() => (records ? buildScene(records, rows) : null), [records, rows]);
  const slotOn = useMemo(() => slotMask(rows, picks), [rows, picks]);
  const flagOn = useMemo(() => flagMask({ type, traffic }), [type, traffic]);
  const slotColors = useMemo(() => slotHex(rows, accents, isDark, { unknownPicked }), [rows, accents, isDark, unknownPicked]);
  const rgba = useMemo(() => slotRgba(slotColors), [slotColors]);
  const lentTo = useMemo(() => lentSlots(rows, accents), [rows, accents]);

  const colors = useMemo(() => scene && sceneColors(scene, rgba), [scene, rgba]);
  const lentScene = useMemo(() => (scene && lentTo.length ? subScene(scene, lentTo, "lent") : null), [scene, lentTo]);
  const lentColors = useMemo(() => lentScene && sceneColors(lentScene, rgba), [lentScene, rgba]);
  const isolating = picks.length > 0;
  const drawables = useMemo(() => {
    if (!scene) return NO_DRAWABLES;
    const out = [drawable(scene, colors, sceneShown(scene, slotOn, flagOn, lentTo))];
    if (isolating) out.unshift(contextDrawable(scene, contextShown(scene, slotOn, flagOn)));
    if (lentScene) out.push(drawable(lentScene, lentColors, sceneShown(lentScene, slotOn, flagOn)));
    return out;
  }, [scene, colors, lentScene, lentColors, lentTo, slotOn, flagOn, isolating]);

  // ---- counts ----
  // Picks never change them. Before the dots, and when they failed, the index's
  // own counts stand in: exact with no filter set. With one there are none,
  // rather than counts that ignore the filter the page states.
  const scope = scene ? askedScope : SCOPES[0];
  const networkCounts = useMemo(() => {
    if (scene) return countDots(scene, flagOn, null, rows.length);
    if (!index || filtered) return null;
    return { bySlot: Uint32Array.from(rows, (r) => r.located), total: index.totals.located };
  }, [scene, flagOn, rows, index, filtered]);
  const viewCounts = useMemo(() => {
    if (scope !== "view") return null;
    const area = camera && layout && visibleArea(camera, layout);
    return area ? countDots(scene, flagOn, area, rows.length) : { bySlot: new Uint32Array(rows.length), total: 0 };
  }, [scope, scene, flagOn, camera, layout, rows]);
  const counts = scope === "view" ? viewCounts : networkCounts;

  // Read by handlers that outlive a render.
  const live = useRef(null);
  live.current = { status, error, index, scene, rows, picked, slotOn, flagOn, drawables, spot, isMobile };

  // ---- picks ----
  const applyPicks = useCallback((picksOf) => {
    const { picked: now, rows: known } = live.current;
    setStoredPicked(nextPicked(now, picksOf(now.picks, known), known));
  }, []);
  const onToggle = useCallback((key) => applyPicks((now, known) => togglePick(now, key, known)), [applyPicks]);
  const onClear = useCallback(() => applyPicks(() => []), [applyPicks]);

  // ---- camera ----
  const onSettle = useCallback((next) => setCamera(next), []);
  const onUserMove = useCallback(() => setPlaced(true), []);
  /** Frame the picked manufacturers' dots that pass the filters, or everything. */
  const frame = useCallback(() => {
    const { scene: s, slotOn: on, flagOn: flags, picked: now } = live.current;
    const bounds = s && now.picks.length ? sceneBounds(s, on, flags) : null;
    if (bounds) mapRef.current?.fitBounds(bounds);
    else {
      const insets = readInsets();
      mapRef.current?.setCamera(defaultCamera(insets, insets));
    }
    return bounds !== null;
  }, [readInsets]);
  const onFit = useCallback(() => setPlaced(frame()), [frame]);

  // A link that names manufacturers but no place opens on their dots, once,
  // unless the user has already moved the map or clicked a row: a click never
  // moves the map, whether or not the dots are in yet.
  const framed = useRef(false);
  useEffect(() => {
    if (!scene || framed.current) return;
    framed.current = true;
    if (!placed && storedPicked === null && picks.length) frame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, frame]);

  // ---- URL ----
  const navigate = useNavigate();
  const { search } = useLocation();
  useEffect(() => {
    if (!index) return undefined;
    const next = writeUrlState({ picks, type, traffic, scope: askedScope, camera: placed ? camera ?? seed.camera : null });
    if (next === search.replace(/^\?/, "")) return undefined;
    // Debounced: browsers throttle history updates.
    const timer = setTimeout(() => navigate({ search: next ? `?${next}` : "" }, { replace: true }), 300);
    return () => clearTimeout(timer);
  }, [index, picks, type, traffic, askedScope, camera, placed, seed, search, navigate]);

  // ---- a clicked spot ----
  const spotId = useRef(0);
  const onPick = useCallback(({ x, y, camera: at, size }) => {
    const { scene: s, drawables: list, isMobile: touch } = live.current;
    const query = { camera: at, size, x, y };
    const indices = s && hitsUnder(list, { ...query, pad: touch ? TOUCH_PAD : CLICK_PAD }).get(s.id);
    if (!indices) {
      setSpot(null);
      return;
    }
    setSpot({ id: ++spotId.current, ...spotAt(s, indices, query) });
    setSheetOpen(true);
  }, []);
  // Whatever had the focus in the card goes with it: hand it to the map, or on a
  // phone to the sheet the spot gives way to.
  const closeSpot = useCallback(() => {
    setSpot(null);
    if (live.current.isMobile) handleRef.current?.focus({ preventScroll: true });
    else mapRef.current?.focus();
  }, []);
  // New dots make the clicked ones meaningless.
  useEffect(() => setSpot(null), [scene]);

  // The count under the click follows the filters, as the names do, narrower or
  // wider; with none left there is no card and no ring until they widen again.
  const summary = useMemo(() => {
    if (!spot || !scene) return null;
    const found = spotSummary(scene, spot.indices, slotOn, flagOn, rows.length);
    return found.total ? found : null;
  }, [spot, scene, slotOn, flagOn, rows]);
  const shownSpot = summary ? spot : null;
  const spotNames = useSpotRows(shownSpot, scene, slotOf);
  const names = useMemo(() => {
    const cells = spotNames.cells ?? [];
    const failed = cells.filter((c) => c.error).length;
    return {
      status: spotNames.status,
      rows: spotRows(cells, slotOn, { type, traffic }, slotOf),
      failed: failed === 0 ? null : failed === cells.length ? "all" : "some",
      note: spotNote(cells, traffic),
    };
  }, [spotNames.cells, spotNames.status, slotOn, type, traffic, slotOf]);

  const onSpotZoom = useCallback(() => {
    const { spot: at } = live.current;
    if (!at) return;
    setPlaced(true);
    setSpot(null);
    setSheetOpen(false); // the sheet would cover the place it zooms to
    const insets = readInsets();
    mapRef.current?.setCamera(spotCamera(at, mapRef.current.camera(), insets));
    mapRef.current?.focus();
  }, [readInsets]);

  const spotShown = shownSpot !== null;
  useEffect(() => {
    if (!spotShown) return undefined;
    // In a field, Escape is the field's: it clears the search.
    const onKey = (e) => e.key === "Escape" && !e.target.closest?.("input") && closeSpot();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spotShown, closeSpot]);

  // ---- agent tool ----
  // Sets every filter and the camera at once, once the dots are in, and returns
  // the plan it applied. The counts come from the plan, not from a later render.
  const showManufacturers = useCallback(
    async (request, { signal } = {}) => {
      while (live.current.status !== "ready") {
        const { status: now, error: why } = live.current;
        if (now === "error") throw new Error(why === "unpublished" ? COPY.unpublished : why === "format" ? COPY.outdated : COPY.indexFailed);
        await abortableDelay(250, signal);
      }
      const { index: build, rows: known, scene: dots, picked: now } = live.current;
      const plan = showPlan({ index: build, rows: known, scene: dots }, request, readInsets());
      setStoredPicked(nextPicked(now, plan.picks, known));
      setType(plan.type);
      setTraffic(plan.traffic);
      setScope(plan.scope);
      setPlaced(plan.placed);
      setSpot(null);
      framed.current = true; // the agent placed the camera
      mapRef.current?.setCamera(plan.camera);
      return { index: build, rows: known, ...plan };
    },
    [readInsets],
  );
  useWebMcpTools(() => makeManufacturerTools({ showManufacturers }), []);

  // ---- the phone's sheet ----
  const backRef = useRef(null);
  const sheetScroll = useRef(null);
  const scrolledTo = useRef(0);
  const listShown = isMobile && sheetOpen && !spotShown;
  useEffect(() => {
    if (!isMobile || !spotShown) return undefined;
    // After the tap's own mouse events, which hand the focus to the map.
    const timer = setTimeout(() => backRef.current?.focus({ preventScroll: true }), 50);
    return () => clearTimeout(timer);
  }, [isMobile, spotShown, spot]);
  useLayoutEffect(() => {
    if (listShown && sheetScroll.current) sheetScroll.current.scrollTop = scrolledTo.current;
  }, [listShown]);
  // With no index there is nothing to open the sheet for but the reason why.
  useEffect(() => {
    if (status === "error" && !index) setSheetOpen(true);
  }, [status, index]);

  // ---- panels ----
  const intro = <PageIntro status={status} error={error} index={index} onRetry={reload} compact={isMobile} />;
  const filters = index && (
    <FiltersFold
      type={type}
      onType={setType}
      traffic={traffic}
      onTraffic={setTraffic}
      trafficData={index.traffic}
      disabled={!scene}
      onReset={() => {
        setType(TYPES[0]);
        setTraffic(TRAFFICS[0]);
      }}
    />
  );
  const manufacturers = index && (
    <ManufacturerPanel
      index={index}
      rows={rows}
      slotColors={slotColors}
      slotOn={slotOn}
      picks={picks}
      isDark={isDark}
      onToggle={onToggle}
      onClear={onClear}
      onFit={onFit}
      counts={counts}
      networkCounts={networkCounts}
      scope={scope}
      onScope={setScope}
      filtered={filtered}
      state={status === "ready" ? "ready" : status === "error" ? "failed" : "loading"}
      onRetry={reload}
      listClassName={isMobile ? undefined : "min-h-[200px] flex-1"}
    />
  );
  const spotBody = summary && { summary, day: index.day, rows, slotColors, names, onRetry: spotNames.retry, onZoomIn: onSpotZoom };

  return (
    <div data-map-status={status} className="flex h-screen flex-col bg-surface-inset">
      <header className="shrink-0 border-b border-border bg-surface-raised">
        <div className="flex items-center justify-between gap-3 px-4 py-3 md:px-6 md:py-4">
          <a href="/" className="flex items-center gap-2 text-content hover:opacity-80 md:gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-accent text-xs font-semibold text-white md:h-10 md:w-10 md:text-sm">
              HT
            </div>
            <span className="font-display text-sm font-semibold tracking-[-0.02em] md:text-[17px]">Helium Tools</span>
            <span className="hidden text-[13px] text-content-secondary md:inline">Operator utilities</span>
          </a>
          <span className="text-sm font-semibold text-content">{COPY.title}</span>
        </div>
      </header>

      <div
        ref={boxRef}
        className="relative flex-1 overflow-hidden"
      >
        {isMobile ? (
          // Phones: one bottom sheet for everything.
          <div ref={sheetRef} className="absolute bottom-0 left-0 right-0 z-10 rounded-t-2xl bg-surface-raised shadow-[0_-4px_20px_rgba(0,0,0,0.08)]">
            <button
              ref={handleRef}
              type="button"
              onClick={() => setSheetOpen((v) => !v)}
              aria-label={sheetOpen ? COPY.sheet.collapse : COPY.sheet.expand}
              aria-expanded={sheetOpen}
              className="flex w-full justify-center py-2.5"
            >
              <span className="h-1 w-9 rounded-full bg-content-tertiary/40" />
            </button>
            {!sheetOpen && (
              <SheetSummary
                text={summary ? COPY.spotTitle(summary.total) : sheetText({ status, error, rows, picks, slotOn, scope, counts, networkCounts, filtered })}
                action={summary || !index ? COPY.sheet.details : COPY.manufacturers}
                onOpen={() => setSheetOpen(true)}
              />
            )}
            {sheetOpen && spotBody && (
              <section data-spot aria-label={COPY.spotTitle(summary.total)} className="flex max-h-[55vh] flex-col">
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-muted px-4 pb-2">
                  <button
                    ref={backRef}
                    type="button"
                    onClick={closeSpot}
                    className="-my-1 flex items-center gap-1.5 rounded py-2 text-xs font-medium text-content-secondary transition hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <ArrowLeftIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    {COPY.backToManufacturers}
                  </button>
                  <div className="text-right">
                    <h2 className="text-sm font-semibold text-content">{COPY.spotTitle(summary.total)}</h2>
                    <p className="text-[11px] text-content-secondary">{COPY.spotDay(index.day)}</p>
                  </div>
                </div>
                <SpotBody {...spotBody} />
              </section>
            )}
            {/* Kept while hidden, so the search, the opened group and the scroll position survive. With the list in
                it the height is fixed: a search that shortens the list must not move what In view counts. */}
            <div
              ref={sheetScroll}
              onScroll={(e) => {
                if (listShown) scrolledTo.current = e.currentTarget.scrollTop;
              }}
              hidden={!listShown}
              className={index ? "h-[60vh] overflow-y-auto" : "max-h-[60vh] overflow-y-auto"}
            >
              <div className="px-4 pb-3">{intro}</div>
              {index && (
                <>
                  <div className="border-t border-border-muted">{manufacturers}</div>
                  <div className="border-t border-border-muted px-4 py-3">{filters}</div>
                  <AboutData index={index} />
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Desktop: the intro and the manufacturers float on the left, a clicked spot on the right. */}
            <div ref={sidebarRef} className="pointer-events-none absolute bottom-0 left-0 top-0 z-10 flex w-[412px] flex-col gap-3 overflow-y-auto p-4">
              <div className="pointer-events-auto shrink-0 rounded-xl bg-surface-raised px-4 py-3.5 shadow-soft">
                {intro}
                {filters && <div className="mt-2.5 border-t border-border-muted pt-2.5">{filters}</div>}
              </div>
              {index && (
                // No overflow-hidden and no fixed minimum: the card's minimum is its
                // content, so opening the notes in a short window makes the card
                // taller and the sidebar scroll.
                <div className="pointer-events-auto flex flex-1 flex-col rounded-xl bg-surface-raised shadow-soft">
                  {manufacturers}
                  <AboutData index={index} />
                </div>
              )}
            </div>
            {spotBody && (
              // A definite height (top and bottom are set), so the card can shrink to it and scroll its rows.
              <div className="pointer-events-none absolute bottom-16 right-4 top-4 z-10 flex w-[360px] flex-col">
                <SpotCard {...spotBody} onClose={closeSpot} />
              </div>
            )}
          </>
        )}

        {/* After the panels, so the keyboard reaches them first. */}
        {initialCamera && (
          <MapCanvas
            ref={mapRef}
            boxRef={boxRef}
            drawables={drawables}
            ring={shownSpot}
            rows={rows}
            slotColors={slotColors}
            isDark={isDark}
            isMobile={isMobile}
            readInsets={readInsets}
            initialCamera={initialCamera}
            onPick={onPick}
            onSettle={onSettle}
            onUserMove={onUserMove}
          />
        )}

        {/* Says a clicked spot's title. Always here, because a screen reader only
            announces changes to a region it already knows; keyed by the click, so
            two spots with the same count are both announced. */}
        <p role="status" data-spot-status className="sr-only">
          {summary && <span key={spot.id}>{COPY.spotTitle(summary.total)}</span>}
        </p>
      </div>
    </div>
  );
}

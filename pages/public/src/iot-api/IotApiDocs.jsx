import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Source, Layer } from "react-map-gl/maplibre";
import { ArrowPathIcon, PlayIcon } from "@heroicons/react/24/outline";
import Header from "../components/Header.jsx";
import CopyButton from "../components/CopyButton.jsx";
import StatusBanner from "../components/StatusBanner.jsx";
import { prefersReducedMotion } from "../lib/useReducedMotion.js";
import { useWebMcpTools } from "../webmcp/useWebMcpTools.js";
import { iotApiTools } from "./webmcpTools.js";
import SampleMap, { useInView } from "./SampleMap.jsx";
import { AREA_PRESETS, scanArea, toCsv } from "./area.js";
import { callApi, fetchHexHotspots, formatBytes, trimForDisplay } from "./client.js";
import { BASICS, CADENCE, GROUPS, IOT_API_BASE, STATUS_CODES, VOCABULARY, buildPath, defaultValues } from "./reference.js";
import { ACCENT, ACTIVE, BUTTON_CLASS, DownloadButton, Figure, Note, VISUALS, fmt, formatDay, formatStamp } from "./visuals.jsx";

// Living documentation for api-iot.heliumtools.org. Every sample on the page is
// a real request made from the reader's browser, drawn as what it means (a map,
// a chart) beside the JSON it came from. reference.js holds the content; this
// file is the page around it.

// ─── Sending a value from one sample to another ───────────────────────────────

// "Look up" on a search result, a click on a tile hex: each sample registers
// how it takes values, and `send(id, values)` calls the one named. A registry
// and not state, because sending is an event: only the sample that receives it
// has anything to render.
const SamplesContext = createContext(null);

function useSamplesRegistry() {
  const handlers = useRef(new Map());
  return useMemo(
    () => ({
      register(id, handler) {
        handlers.current.set(id, handler);
        return () => {
          if (handlers.current.get(id) === handler) handlers.current.delete(id);
        };
      },
      send(id, values) {
        handlers.current.get(id)?.(values);
      },
    }),
    [],
  );
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

/** Runs `callback` once, the first time the element comes near the screen. */
function useFirstSight(callback) {
  const [ref, inView] = useInView("200px 0px");
  const seen = useRef(false);
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    if (!inView || seen.current) return;
    seen.current = true;
    latest.current();
  }, [inView]);
  return ref;
}

/**
 * `begin()` returns the signal for a new request and aborts the one before it;
 * the last is aborted on unmount. A request checks its own signal before it
 * touches state, so only the newest answer lands.
 */
function useLatestRequest() {
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);
  return useCallback(() => {
    controller.current?.abort();
    controller.current = new AbortController();
    return controller.current.signal;
  }, []);
}

// ─── Shared pieces ────────────────────────────────────────────────────────────

function Card({ className = "", children }) {
  return <div className={`rounded-2xl bg-surface-raised shadow-soft ${className}`}>{children}</div>;
}

function Pill({ children }) {
  return (
    <span className="inline-flex items-center rounded-full border border-accent/30 bg-accent-surface px-2.5 py-0.5 text-[11px] font-medium text-accent-text">
      {children}
    </span>
  );
}

/** Recessed code panel. Recessed surfaces keep their border; raised cards do not. */
function CodeBlock({ code, preClass = "overflow-x-auto" }) {
  return (
    <div className="relative rounded-lg border border-border bg-surface-inset">
      <div className="absolute right-2.5 top-2.5">
        <CopyButton text={code} />
      </div>
      <pre className={`${preClass} px-4 py-3.5 pr-12 font-mono text-[12px] leading-relaxed text-content-secondary`}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const HEADING = "font-display text-[26px] font-semibold tracking-[-0.025em] text-content";
const LEDE = "max-w-2xl text-[15px] leading-relaxed text-content-secondary";

/** A section's h2 and, as children, the paragraph under it. `id` is its anchor. */
function SectionHeading({ id, title, children }) {
  return (
    <div id={id} className="scroll-mt-6">
      <h2 className={HEADING}>{title}</h2>
      {children && <p className={`mt-2 ${LEDE}`}>{children}</p>}
    </div>
  );
}

/** A table of rows as wide as `head`: the first cell is a name, the last a sentence. */
function FieldTable({ rows, head = ["Field", "Type", "Meaning"] }) {
  const last = head.length - 1;
  const cellClass = (i) =>
    i === 0
      ? "whitespace-nowrap px-5 py-2.5 align-top font-mono text-[12px] text-content"
      : i === last
        ? "px-5 py-2.5 text-[13px] leading-relaxed text-content-secondary"
        : "whitespace-nowrap px-5 py-2.5 align-top text-xs text-content-tertiary";
  return (
    <div className="overflow-x-auto">
      <table className={`w-full text-left text-sm ${head.length > 2 ? "min-w-[560px]" : ""}`}>
        <thead>
          <tr className="border-b border-border">
            {head.map((h) => (
              <th key={h} className="px-5 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-content-tertiary">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-muted">
          {rows.map((cells) => (
            <tr key={cells[0]}>
              {cells.map((cell, i) => (
                <td key={head[i]} className={cellClass(i)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Renders `fallback` in place of children that throw while rendering, until
 * `watch` changes. A renderer draws whatever the live API sent; if a response
 * ever has a shape it does not expect, that sample falls back and the rest of
 * the page stays up.
 */
class RenderGuard extends Component {
  state = { failed: false, watch: this.props.watch };

  static getDerivedStateFromProps(props, state) {
    return props.watch === state.watch ? null : { failed: false, watch: props.watch };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function statusTone(status) {
  if (status >= 500) return "bg-rose-500";
  if (status >= 400) return "bg-amber-500";
  return "bg-emerald-500";
}

// ─── A live sample ────────────────────────────────────────────────────────────

function ResponseMeta({ result }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-content-tertiary">
      <span className="inline-flex items-center gap-1.5 text-content">
        <span className={`h-1.5 w-1.5 rounded-full ${statusTone(result.status)}`} />
        {result.status}
      </span>
      <span>{result.ms} ms</span>
      <span>{formatBytes(result.bytes)}</span>
      {result.headers["content-type"] && <span>{result.headers["content-type"].split(";")[0]}</span>}
      {result.headers["cache-control"] && <span className="truncate">cache-control: {result.headers["cache-control"]}</span>}
    </div>
  );
}

function Playground({ endpoint }) {
  const { register, send } = useContext(SamplesContext);
  const [values, setValues] = useState(() => defaultValues(endpoint));
  // { phase: "idle" | "loading" | "done" | "error", result?, ran?, message? }.
  // `ran` is the values `result` answers; the inputs may have moved on since.
  const [state, setState] = useState({ phase: "idle" });
  const begin = useLatestRequest();
  const started = useRef(false);
  const Visual = VISUALS[endpoint.visual];

  const run = async (next) => {
    started.current = true;
    const signal = begin();
    setState((prev) => ({ ...prev, phase: "loading" }));
    try {
      const result = await callApi(buildPath(endpoint, next), { signal });
      if (!signal.aborted) setState({ phase: "done", result, ran: next });
    } catch (err) {
      if (!signal.aborted) setState({ phase: "error", message: err?.message || "The request failed." });
    }
  };
  const rerun = (patch) => {
    const next = { ...values, ...patch };
    setValues(next);
    run(next);
  };

  // A sample runs when it first comes near the screen, unless a value sent
  // from another sample already ran it (the scroll to it would run it twice).
  const holderRef = useFirstSight(() => {
    if (!started.current) run(values);
  });

  // No dependency list: registered again after every render, so the handler
  // always closes over the values on screen.
  useEffect(() =>
    register(endpoint.id, (incoming) => {
      rerun(incoming);
      holderRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    }),
  );

  const path = buildPath(endpoint, values);
  const { result, ran } = state;
  const failed = Boolean(result) && result.status >= 400;
  const body = useMemo(() => (result?.data == null ? null : trimForDisplay(result.data)), [result]);

  return (
    <div ref={holderRef} className="scroll-mt-6">
      <Card className="overflow-hidden">
        <form
          className="space-y-3 border-b border-border-muted px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            run(values);
          }}
        >
          {endpoint.params.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {endpoint.params.map((param) => (
                <label key={param.name} className={`block min-w-0 ${param.wide ? "w-full" : "w-full sm:w-56"}`}>
                  <span className="mb-1 flex items-baseline gap-2 font-mono text-[11px] text-content-secondary">
                    {param.name}
                    <span className="font-sans text-content-tertiary">
                      {param.hint}
                      {param.optional ? " (optional)" : ""}
                    </span>
                  </span>
                  <input
                    type="text"
                    value={values[param.name]}
                    onChange={(event) => setValues((prev) => ({ ...prev, [param.name]: event.target.value }))}
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-[13px] text-content focus:border-accent focus:ring-accent"
                  />
                </label>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={state.phase === "loading"} className={BUTTON_CLASS}>
              {state.phase === "loading" ? (
                <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <PlayIcon className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {state.phase === "loading" ? "Calling" : "Run"}
            </button>
            <div className="flex min-w-0 flex-1 items-center gap-2 font-mono text-[12px]">
              <span className="shrink-0 text-content-tertiary">GET</span>
              <span className="truncate text-content">{path}</span>
              <CopyButton text={`${IOT_API_BASE}${path}`} label="Copy the full URL" />
            </div>
          </div>
          {result && <ResponseMeta result={result} />}
        </form>

        <div className="space-y-4 px-5 py-5">
          {state.phase === "idle" && <Note>Waiting to run.</Note>}
          {state.phase === "loading" && !result && <Note>Calling the API from your browser.</Note>}
          {state.phase === "error" && <StatusBanner tone="warning" message={state.message} />}
          {/* An error status is explained here, once, from the reference: a
              renderer only ever sees the body of a successful response. */}
          {failed && (
            <StatusBanner
              tone="warning"
              message={`${result.status}: ${endpoint.answers?.[result.status] ?? "The API answered with an error. Its body is below."}`}
            />
          )}
          {result && !failed && Visual && (
            <RenderGuard
              watch={result}
              fallback={<Note>This response could not be drawn. Open the JSON below to see what the API sent.</Note>}
            >
              <Visual data={result.data} values={ran} endpoint={endpoint} send={send} rerun={rerun} />
            </RenderGuard>
          )}
          {body && (
            <details open={failed || !Visual}>
              <summary className="cursor-pointer select-none text-xs font-medium text-accent-text hover:opacity-80">
                The JSON behind it
              </summary>
              <div className="mt-2 space-y-1.5">
                <CodeBlock code={JSON.stringify(body.value, null, 2)} preClass="max-h-72 overflow-auto" />
                {body.trimmed && <Note>Long arrays are shortened here. The request above returns all of it.</Note>}
              </div>
            </details>
          )}
          {result && !body && !failed && result.status !== 200 && <Note>The response had no JSON body.</Note>}
        </div>
      </Card>
    </div>
  );
}

function EndpointSection({ endpoint }) {
  const curl = `curl ${endpoint.visual === "geojson" ? "--compressed " : ""}"${IOT_API_BASE}${buildPath(endpoint, defaultValues(endpoint))}"`;
  return (
    <section id={endpoint.id} className="scroll-mt-6 space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="rounded-md border border-border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-content-secondary">
            GET
          </span>
          <span className="break-all font-mono text-sm font-medium text-content">{endpoint.tilePath || endpoint.path}</span>
        </div>
        <h3 className="mt-2 font-display text-xl font-semibold tracking-[-0.02em] text-content">{endpoint.title}</h3>
        <p className={`mt-1 ${LEDE}`}>{endpoint.use}</p>
      </div>

      <Playground endpoint={endpoint} />

      <Card className="divide-y divide-border-muted">
        <ul className="list-disc space-y-1.5 py-4 pl-9 pr-5 text-[14px] leading-relaxed text-content-secondary marker:text-content-tertiary">
          {endpoint.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        <div>
          <p className="px-5 pt-4 text-[13px] font-medium text-content">{endpoint.returns}</p>
          <FieldTable rows={endpoint.fields} />
        </div>
        <div className="p-4">
          <CodeBlock code={curl} />
        </div>
      </Card>
    </section>
  );
}

// ─── Worked example: active Hotspots in an area ───────────────────────────────

/** The worked example's anchor and title, and the group it is shown under. */
const AREA_SECTION = { id: "area", title: "Active Hotspots in an area" };
const AREA_AFTER_GROUP = "hotspots";

const AREA_SNIPPET = `import { cellToParent, polygonToCellsExperimental, POLYGON_TO_CELLS_FLAGS } from "h3-js";

const API = "${IOT_API_BASE}";
const [west, south, east, north] = [-0.51, 51.28, 0.34, 51.70]; // London

// 1. Which resolution 5 cells (about 250 km² each) to ask for. The API files a
//    Hotspot under the resolution 5 ancestor of its own cell, which is not
//    always the cell whose outline it sits in. So cover the box finely and take
//    each fine cell's ancestor.
const ring = [[south, west], [south, east], [north, east], [north, west]];
const fine = polygonToCellsExperimental(ring, 8, POLYGON_TO_CELLS_FLAGS.containmentOverlapping);
const cells = [...new Set(fine.map((cell) => cellToParent(cell, 5)))];

// 2. Ask for the Hotspots in each cell, one request at a time.
const active = new Map();
for (const cell of cells) {
  const res = await fetch(\`\${API}/v1/gateways/hex/\${cell}\`);
  if (!res.ok) throw new Error(\`HTTP \${res.status} for \${cell}\`); // a 500 is transient: try it again
  for (const h of await res.json()) {
    // 3. Keep the active ones (status 0) that fall inside the box.
    if (h.status !== 0 || !h.location) continue;
    const { lat, lng } = h.location;
    if (lng < west || lng > east || lat < south || lat > north) continue;
    // antenna is the gain (dBi) and height (m) its owner asserted, or null.
    active.set(h.address, { address: h.address, name: h.name, lat, lng, antenna: h.antenna });
  }
}

console.log([...active.values()]);
// A response holds at most 1,000 Hotspots, active ones first. If one comes back
// full and its last row is still active, ask for that cell's children instead.`;

function AreaExample() {
  const [preset, setPreset] = useState(AREA_PRESETS[0]);
  // { phase: "idle" | "loading" | "done" | "error" }, with the scan's progress
  // (done, total, found) while loading and its result (hotspots, requests,
  // incomplete, ms) when done.
  const [state, setState] = useState({ phase: "idle" });
  const begin = useLatestRequest();

  const run = async (area) => {
    const signal = begin();
    setState({ phase: "loading", done: 0, total: 0, found: 0 });
    const started = performance.now();
    try {
      const result = await scanArea({
        bbox: area.bbox,
        fetchHex: fetchHexHotspots,
        signal,
        onProgress: ({ done, total, hotspots }) => !signal.aborted && setState({ phase: "loading", done, total, found: hotspots }),
      });
      if (!signal.aborted) setState({ phase: "done", ...result, ms: Math.round(performance.now() - started) });
    } catch (err) {
      if (!signal.aborted) setState({ phase: "error", message: err?.message || "The scan failed." });
    }
  };
  const holderRef = useFirstSight(() => run(preset));
  const choose = (area) => {
    setPreset(area);
    run(area);
  };

  const [w, s, e, n] = preset.bbox;
  const box = useMemo(
    () => ({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    }),
    [w, s, e, n],
  );
  const points = useMemo(
    () => ({
      type: "FeatureCollection",
      features: (state.hotspots || []).map((h) => ({
        type: "Feature",
        properties: { address: h.address, name: h.name, gain_dbi: h.gain_dbi, elevation_m: h.elevation_m },
        geometry: { type: "Point", coordinates: [h.lng, h.lat] },
      })),
    }),
    [state.hotspots],
  );

  return (
    <section id={AREA_SECTION.id} ref={holderRef} className="scroll-mt-6 space-y-4">
      <div>
        <p className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-content-tertiary">Worked example</p>
        <h3 className="font-display text-xl font-semibold tracking-[-0.02em] text-content">{AREA_SECTION.title}</h3>
        <p className={`mt-1 ${LEDE}`}>
          The most common question: where are the active Hotspots in a city or a region? There is no bounding-box
          endpoint. Cover the area with H3 cells, ask for the Hotspots in each one, and keep the active ones. This runs
          that loop in your browser and hands you the result.
        </p>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-border-muted px-5 py-4">
          {AREA_PRESETS.map((area) => (
            <button
              key={area.id}
              type="button"
              onClick={() => choose(area)}
              aria-pressed={area.id === preset.id}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                area.id === preset.id
                  ? "border-accent/40 bg-accent-surface text-accent-text"
                  : "border-border text-content-secondary hover:bg-surface-inset"
              }`}
            >
              {area.label}
            </button>
          ))}
          <span className="ml-auto font-mono text-[11px] text-content-tertiary">
            bbox {w}, {s}, {e}, {n}
          </span>
        </div>

        <div className="space-y-4 px-5 py-5">
          {state.phase === "error" && <StatusBanner tone="warning" message={state.message} />}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <Figure
              label={`Active Hotspots in ${preset.label}`}
              value={state.phase === "done" ? fmt(state.hotspots.length) : state.phase === "loading" ? fmt(state.found) : "n/a"}
              sub={
                state.phase === "loading"
                  ? `asked ${state.done} of ${state.total || "…"} cells`
                  : state.phase === "done"
                    ? `${state.requests} requests, ${(state.ms / 1000).toFixed(1)} s`
                    : ""
              }
            />
            {state.phase === "done" && state.hotspots.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <DownloadButton filename={`active-hotspots-${preset.id}.csv`} text={() => toCsv(state.hotspots)} mime="text/csv">
                  CSV
                </DownloadButton>
                <DownloadButton
                  filename={`active-hotspots-${preset.id}.geojson`}
                  text={() => JSON.stringify(points)}
                  mime="application/geo+json"
                >
                  GeoJSON
                </DownloadButton>
              </div>
            )}
          </div>

          {state.phase === "done" && state.incomplete.length > 0 && (
            <StatusBanner
              tone="warning"
              message={`This count is a lower bound. ${fmt(state.incomplete.length)} of the cells asked for hold more active Hotspots than one response carries, even at the finest cell the API has (${state.incomplete.slice(0, 3).join(", ")}${state.incomplete.length > 3 ? ", …" : ""}).`}
            />
          )}

          <SampleMap bounds={[[w, s], [e, n]]} height="h-96">
            <Source id="box" type="geojson" data={box}>
              <Layer id="box" type="line" paint={{ "line-color": ACCENT, "line-width": 1.5, "line-dasharray": [3, 2] }} />
            </Source>
            <Source id="area-hotspots" type="geojson" data={points}>
              <Layer
                id="area-hotspots"
                type="circle"
                paint={{ "circle-radius": 4, "circle-color": ACTIVE, "circle-stroke-color": "#ffffff", "circle-stroke-width": 0.75, "circle-opacity": 0.9 }}
              />
            </Source>
          </SampleMap>

          <Note>
            Active means connected to the Helium Packet Router during the most recent reported day. Each row carries the
            Hotspot&apos;s exact asserted latitude and longitude, and the antenna gain (dBi) and height above ground
            (m) its owner asserted. For a whole country, use coarser cells (resolution 4,
            about 1,800 km² each), the same loop, and no more than a couple of requests at a time.
          </Note>
          <CodeBlock code={AREA_SNIPPET} preClass="max-h-96 overflow-auto" />
        </div>
      </Card>
    </section>
  );
}

// ─── Page chrome ──────────────────────────────────────────────────────────────

const NAV = [
  { id: "basics", title: "Basics", items: [{ id: "basics", title: "Base URL" }, { id: "freshness", title: "How fresh the data is" }] },
  ...GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    items: [...group.endpoints.map((e) => ({ id: e.id, title: e.title })), ...(group.id === AREA_AFTER_GROUP ? [AREA_SECTION] : [])],
  })),
  { id: "errors", title: "Errors", items: [{ id: "errors", title: "Status codes and CORS" }] },
];

function SideNav() {
  return (
    <nav className="sticky top-6 hidden max-h-[calc(100vh-3rem)] w-52 shrink-0 space-y-5 overflow-y-auto pr-2 text-[13px] lg:block">
      {NAV.map((group) => (
        <div key={group.id}>
          <div className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-content-tertiary">
            {group.title}
          </div>
          <ul className="space-y-1">
            {group.items.map((item) => (
              <li key={item.id}>
                <a href={`#${item.id}`} className="block truncate text-content-secondary hover:text-content">
                  {item.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** The network right now, from two of the endpoints documented below. */
function LiveStrip() {
  const [live, setLive] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      callApi("/v1/stats/active-hotspots", { signal: controller.signal }),
      callApi("/v1/stats/utilized-hotspots", { signal: controller.signal }),
    ])
      .then(([active, utilized]) => setLive({ active: active.data, utilized: utilized.data }))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return (
    <Card className="grid gap-6 px-6 py-6 sm:grid-cols-3">
      <Figure
        label="Active Hotspots"
        value={live?.active ? fmt(live.active.count) : "…"}
        sub={live?.active ? `day ending ${formatStamp(live.active.dataThrough)}` : "GET /v1/stats/active-hotspots"}
      />
      <Figure
        label="Delivered LoRaWAN traffic"
        value={live?.utilized ? fmt(live.utilized.count) : "…"}
        sub={live?.utilized ? `Hotspots, 30 days to ${formatDay(live.utilized.dataThrough)}` : "GET /v1/stats/utilized-hotspots"}
      />
      <div className="text-xs leading-relaxed text-content-tertiary sm:border-l sm:border-border-muted sm:pl-6">
        These two numbers were just fetched by your browser from the API this page documents. So is every map and chart
        below: nothing here is a screenshot.
      </div>
    </Card>
  );
}

export default function IotApiDocs() {
  useWebMcpTools(() => iotApiTools, []);
  const samples = useSamplesRegistry();

  // The route is a lazy chunk, so a link to a section arrives before the
  // section exists and the browser's own jump to the anchor finds nothing.
  useEffect(() => {
    let id = "";
    try {
      id = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      // A malformed hash names no section.
    }
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <SamplesContext.Provider value={samples}>
      <div className="min-h-screen bg-surface">
        <Header breadcrumb="IoT API" />

        <main className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-12">
          <div className="mb-10 max-w-3xl">
            <p className="mb-2 font-mono text-[12px] font-medium uppercase tracking-[0.14em] text-accent-text">
              Public API · No key required
            </p>
            <h1 className="mb-3 font-display text-4xl font-bold leading-[1.05] tracking-[-0.035em] text-content sm:text-[44px]">
              Helium IoT API
            </h1>
            <p className="text-[15px] leading-relaxed text-content-secondary">
              Where Helium&apos;s IoT Hotspots are, which ones are active, how much LoRaWAN traffic they carry, and how
              far their coverage is modeled to reach. Read-only JSON and map tiles over plain HTTP. Every endpoint on
              this page runs live as you scroll, and shows what its answer means before it shows the JSON.
            </p>
          </div>

          <div className="flex gap-10">
            <SideNav />

            <div className="min-w-0 flex-1 space-y-16">
              <LiveStrip />

              <section className="space-y-4">
                <SectionHeading id="basics" title="Basics" />
                <Card className="space-y-4 p-6">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-mono text-sm text-content">{IOT_API_BASE}</span>
                    <CopyButton text={IOT_API_BASE} />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Pill>No API key</Pill>
                    <Pill>No registration</Pill>
                    <Pill>CORS open</Pill>
                    <Pill>GET only</Pill>
                  </div>
                  <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
                    {BASICS.map(([term, text]) => (
                      <div key={term}>
                        <dt className="text-sm font-medium text-content">{term}</dt>
                        <dd className="mt-0.5 text-[14px] leading-relaxed text-content-secondary">{text}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
                <Card className="space-y-3 p-6">
                  <h3 className="font-display text-lg font-semibold text-content">Words used throughout</h3>
                  <dl className="space-y-3 text-[14px] leading-relaxed text-content-secondary">
                    {VOCABULARY.map(([term, meaning, href]) => (
                      <div key={term}>
                        <dt className="inline font-medium text-content">{term}. </dt>
                        <dd className="inline">
                          {meaning}
                          {href && (
                            <>
                              {" "}
                              <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent-text hover:opacity-80">
                                {new URL(href).hostname}
                              </a>
                            </>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              </section>

              <section className="space-y-4">
                <SectionHeading id="freshness" title="How fresh the data is">
                  Nothing here is live to the second. Each kind of data carries a{" "}
                  <span className="font-mono text-content">dataThrough</span> field that says exactly what it covers,
                  and that field, not the clock, is what to show your users.
                </SectionHeading>
                <Card className="overflow-hidden py-1">
                  <FieldTable rows={CADENCE} head={["Data", "Updates", "What that means"]} />
                </Card>
              </section>

              {GROUPS.map((group) => (
                <div key={group.id} className="space-y-10">
                  <SectionHeading id={group.id} title={group.title}>
                    {group.blurb}
                  </SectionHeading>
                  {group.endpoints.map((endpoint) => (
                    <EndpointSection key={endpoint.id} endpoint={endpoint} />
                  ))}
                  {group.id === AREA_AFTER_GROUP && <AreaExample />}
                </div>
              ))}

              <section className="space-y-4">
                <SectionHeading id="errors" title="Status codes and CORS" />
                <Card className="overflow-hidden py-1">
                  <FieldTable rows={STATUS_CODES} head={["Status", "When"]} />
                </Card>
                <Card className="space-y-3 p-6 text-[14px] leading-relaxed text-content-secondary">
                  <p>
                    Errors are JSON, <span className="font-mono text-content">{'{"error": "..."}'}</span>. Tile errors
                    have an empty body.
                  </p>
                  <p>
                    Every response carries <span className="font-mono text-content">Access-Control-Allow-Origin: *</span>
                    , including 404s and 500s, and preflights are cacheable for a day. A browser can call any endpoint
                    directly, which is what this page does.
                  </p>
                  <p>
                    The API publishes no rate limit, but there is a budget to respect: the single-Hotspot lookup is the
                    only endpoint meant to be called once per row. Call everything else once per page or per thing a
                    person opens, and when you do fan out (the worked example above), keep it to a few requests at a
                    time and retry a 500.
                  </p>
                </Card>
              </section>
            </div>
          </div>
        </main>
      </div>
    </SamplesContext.Provider>
  );
}

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Source, Layer } from "react-map-gl/maplibre";
import { ArrowDownTrayIcon, ArrowPathIcon, PlayIcon } from "@heroicons/react/24/outline";
import Header from "../components/Header.jsx";
import CopyButton from "../components/CopyButton.jsx";
import StatusBanner from "../components/StatusBanner.jsx";
import { downloadTextFile } from "../lib/download.js";
import { useWebMcpTools } from "../webmcp/useWebMcpTools.js";
import { iotApiTools } from "./webmcpTools.js";
import SampleMap from "./SampleMap.jsx";
import { AREA_PRESETS, scanArea, toCsv } from "./area.js";
import { callApi, fetchHexHotspots, formatBytes, trimForDisplay } from "./client.js";
import { BASICS, CADENCE, GROUPS, IOT_API_BASE, STATUS_CODES, buildPath, defaultValues } from "./reference.js";
import { ACTIVE, Figure, Note, VISUALS, fmt, formatDay, formatStamp } from "./visuals.jsx";

// Living documentation for api-iot.heliumtools.org. Every sample on the page is
// a real request made from the reader's browser, drawn as what it means (a map,
// a chart) beside the JSON it came from. reference.js holds the content; this
// file is the page around it.

// ─── Sending a value from one sample to another ───────────────────────────────

const SamplesContext = createContext({ inbox: null, send: () => {} });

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

const BUTTON_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-content transition hover:bg-surface-inset disabled:cursor-not-allowed disabled:opacity-60";

const TH_CLASS = "px-5 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-content-tertiary";

function FieldTable({ rows, head = ["Field", "Type", "Meaning"] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            {head.map((h) => (
              <th key={h} className={TH_CLASS}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-muted">
          {rows.map(([field, type, meaning]) => (
            <tr key={field}>
              <td className="whitespace-nowrap px-5 py-2.5 align-top font-mono text-[12px] text-content">{field}</td>
              <td className="whitespace-nowrap px-5 py-2.5 align-top text-xs text-content-tertiary">{type}</td>
              <td className="px-5 py-2.5 text-[13px] leading-relaxed text-content-secondary">{meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Runs `callback` once, the first time the element comes near the screen. */
function useFirstSight(callback) {
  const ref = useRef(null);
  const saved = useRef(callback);
  saved.current = callback;
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      saved.current();
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        saved.current();
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return ref;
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
  const { inbox, send } = useContext(SamplesContext);
  const [values, setValues] = useState(() => defaultValues(endpoint));
  const [state, setState] = useState({ phase: "idle" });
  const [ran, setRan] = useState(values);
  const abortRef = useRef(null);
  const Visual = VISUALS[endpoint.visual];

  const run = useCallback(
    async (next) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setState((prev) => ({ ...prev, phase: "loading" }));
      try {
        const result = await callApi(buildPath(endpoint, next), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setRan(next);
        setState({ phase: "done", result });
      } catch (err) {
        if (controller.signal.aborted) return;
        setState({ phase: "error", message: err?.message || "The request failed." });
      }
    },
    [endpoint],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  const holderRef = useFirstSight(() => run(values));

  const rerun = useCallback(
    (patch) => {
      setValues((prev) => {
        const next = { ...prev, ...patch };
        run(next);
        return next;
      });
    },
    [run],
  );

  // Another sample sent values here ("Look up" on a search result, say).
  useEffect(() => {
    if (!inbox || inbox.id !== endpoint.id) return;
    rerun(inbox.values);
    holderRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // Only a new message should fire this, not a new `rerun` identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbox]);

  const path = buildPath(endpoint, values);
  const result = state.result;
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
                    {param.label}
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
          {result && Visual && (
            <Visual data={result.data} status={result.status} values={ran} endpoint={endpoint} send={send} rerun={rerun} />
          )}
          {result && body && (
            <details className="group" open={!Visual}>
              <summary className="cursor-pointer select-none text-xs font-medium text-accent-text hover:opacity-80">
                The JSON behind it
              </summary>
              <div className="mt-2 space-y-1.5">
                <CodeBlock code={JSON.stringify(body.value, null, 2)} preClass="max-h-72 overflow-auto" />
                {body.trimmed && <Note>Long arrays are shortened here. The request above returns all of it.</Note>}
              </div>
            </details>
          )}
          {result && !body && result.status !== 200 && <Note>The response had no JSON body.</Note>}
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
        <p className="mt-1 max-w-2xl text-[15px] leading-relaxed text-content-secondary">{endpoint.use}</p>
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

const AREA_SNIPPET = `import { polygonToCellsExperimental, POLYGON_TO_CELLS_FLAGS } from "h3-js";

const API = "${IOT_API_BASE}";
const [west, south, east, north] = [-0.51, 51.28, 0.34, 51.70]; // London

// 1. Cover the box with coarse H3 cells (resolution 5 is about 250 km² each).
const ring = [[south, west], [south, east], [north, east], [north, west]];
const cells = polygonToCellsExperimental(ring, 5, POLYGON_TO_CELLS_FLAGS.containmentOverlapping);

// 2. Ask for the Hotspots in each cell.
const active = new Map();
for (const cell of cells) {
  const hotspots = await fetch(\`\${API}/v1/gateways/hex/\${cell}\`).then((r) => r.json());
  for (const h of hotspots) {
    // 3. Keep the active ones (status 0) that fall inside the box.
    if (h.status !== 0 || !h.location) continue;
    const { lat, lng } = h.location;
    if (lng < west || lng > east || lat < south || lat > north) continue;
    active.set(h.address, { address: h.address, name: h.name, lat, lng });
  }
}

console.log([...active.values()]);
// A response holds at most 1,000 Hotspots, active ones first. If one comes back
// full and its last row is still active, ask for that cell's children instead.`;

function AreaExample() {
  const [preset, setPreset] = useState(AREA_PRESETS[0]);
  const [state, setState] = useState({ phase: "idle" });
  const abortRef = useRef(null);

  const run = useCallback(async (area) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ phase: "loading", done: 0, total: 0, found: 0 });
    const started = performance.now();
    try {
      const result = await scanArea({
        bbox: area.bbox,
        fetchHex: fetchHexHotspots,
        signal: controller.signal,
        onProgress: ({ done, total, hotspots }) =>
          !controller.signal.aborted && setState({ phase: "loading", done, total, found: hotspots }),
      });
      if (controller.signal.aborted) return;
      setState({ phase: "done", area, ...result, ms: Math.round(performance.now() - started) });
    } catch (err) {
      if (controller.signal.aborted) return;
      setState({ phase: "error", message: err?.message || "The scan failed." });
    }
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);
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
        properties: { address: h.address, name: h.name },
        geometry: { type: "Point", coordinates: [h.lng, h.lat] },
      })),
    }),
    [state.hotspots],
  );
  const slug = preset.id;

  return (
    <section id="area" ref={holderRef} className="scroll-mt-6 space-y-4">
      <div>
        <p className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-content-tertiary">Worked example</p>
        <h3 className="font-display text-xl font-semibold tracking-[-0.02em] text-content">Active Hotspots in an area</h3>
        <p className="mt-1 max-w-2xl text-[15px] leading-relaxed text-content-secondary">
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
            <div className="flex flex-wrap gap-x-10 gap-y-3">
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
            </div>
            {state.phase === "done" && state.hotspots.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={BUTTON_CLASS}
                  onClick={() => downloadTextFile(`active-hotspots-${slug}.csv`, toCsv(state.hotspots), "text/csv")}
                >
                  <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  CSV
                </button>
                <button
                  type="button"
                  className={BUTTON_CLASS}
                  onClick={() => downloadTextFile(`active-hotspots-${slug}.geojson`, JSON.stringify(points), "application/geo+json")}
                >
                  <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  GeoJSON
                </button>
              </div>
            )}
          </div>

          <SampleMap key={preset.id} bounds={[[w, s], [e, n]]} height="h-96">
            <Source id="box" type="geojson" data={box}>
              <Layer id="box" type="line" paint={{ "line-color": "#0e7490", "line-width": 1.5, "line-dasharray": [3, 2] }} />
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
            Hotspot&apos;s exact asserted latitude and longitude. For a whole country, use coarser cells (resolution 4,
            about 1,800 km² each) and the same loop.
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
    items: [
      ...group.endpoints.map((e) => ({ id: e.id, title: e.title })),
      ...(group.id === "hotspots" ? [{ id: "area", title: "Active Hotspots in an area" }] : []),
    ],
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

function GroupHeading({ group }) {
  return (
    <div id={group.id} className="scroll-mt-6">
      <h2 className="font-display text-[26px] font-semibold tracking-[-0.025em] text-content">{group.title}</h2>
      <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-content-secondary">{group.blurb}</p>
    </div>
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
  const [inbox, setInbox] = useState(null);
  const send = useCallback((id, values) => setInbox({ id, values, nonce: Math.random() }), []);
  const samples = useMemo(() => ({ inbox, send }), [inbox, send]);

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

              <section id="basics" className="scroll-mt-6 space-y-4">
                <h2 className="font-display text-[26px] font-semibold tracking-[-0.025em] text-content">Basics</h2>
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
                  <h3 className="font-display text-lg font-semibold text-content">Three words used throughout</h3>
                  <dl className="space-y-3 text-[14px] leading-relaxed text-content-secondary">
                    <div>
                      <dt className="inline font-medium text-content">Gateway. </dt>
                      <dd className="inline">
                        The API&apos;s word for a Hotspot. Each has an address (its public key) and a three-word name.
                      </dd>
                    </div>
                    <div>
                      <dt className="inline font-medium text-content">H3 cell. </dt>
                      <dd className="inline">
                        Places are hexagons from the{" "}
                        <a href="https://h3geo.org" target="_blank" rel="noopener noreferrer" className="text-accent-text hover:opacity-80">
                          H3 grid
                        </a>
                        , written as 15 hex characters. Higher resolution means smaller: a resolution 5 cell is about
                        250 km², resolution 8 about 0.7 km², resolution 12 about 300 m².
                      </dd>
                    </div>
                    <div>
                      <dt className="inline font-medium text-content">OUI. </dt>
                      <dd className="inline">
                        The id a network operator registers on Helium to receive its devices&apos; traffic. Traffic is
                        counted per Hotspot per OUI.
                      </dd>
                    </div>
                  </dl>
                </Card>
              </section>

              <section id="freshness" className="scroll-mt-6 space-y-4">
                <div>
                  <h2 className="font-display text-[26px] font-semibold tracking-[-0.025em] text-content">
                    How fresh the data is
                  </h2>
                  <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-content-secondary">
                    Nothing here is live to the second. Each kind of data carries a{" "}
                    <span className="font-mono text-content">dataThrough</span> field that says exactly what it covers,
                    and that field, not the clock, is what to show your users.
                  </p>
                </div>
                <Card className="overflow-hidden py-1">
                  <FieldTable rows={CADENCE} head={["Data", "Updates", "What that means"]} />
                </Card>
              </section>

              {GROUPS.map((group) => (
                <div key={group.id} className="space-y-10">
                  <GroupHeading group={group} />
                  {group.endpoints.map((endpoint) => (
                    <EndpointSection key={endpoint.id} endpoint={endpoint} />
                  ))}
                  {group.id === "hotspots" && <AreaExample />}
                </div>
              ))}

              <section id="errors" className="scroll-mt-6 space-y-4">
                <h2 className="font-display text-[26px] font-semibold tracking-[-0.025em] text-content">
                  Status codes and CORS
                </h2>
                <Card className="overflow-hidden py-1">
                  <FieldTable rows={STATUS_CODES.map(([code, text]) => [code, "", text])} head={["Status", "", "When"]} />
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
                    The API publishes no rate limit, but there is a budget to respect: the single-Hotspot lookup
                    is the only endpoint meant to be called once per row. Call everything else once per page or per
                    thing a person opens.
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

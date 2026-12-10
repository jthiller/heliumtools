import { useEffect, useMemo, useState } from "react";
import { Source, Layer } from "react-map-gl/maplibre";
import { cellToBoundary, cellToLatLng, cellToParent, getResolution, isValidCell, latLngToCell } from "h3-js";
import { ArrowDownTrayIcon, ArrowRightIcon } from "@heroicons/react/24/outline";
import { numberFormatter, truncateString } from "../lib/utils.js";
import { downloadTextFile } from "../lib/download.js";
import { fetchWellKnownOuiNames } from "../lib/wellKnownOuis.js";
import SampleMap, { boundsOf } from "./SampleMap.jsx";
import { flattenHotspots, isTruncated, toCsv } from "./area.js";
import { IOT_API_BASE, SAMPLE } from "./reference.js";

// One renderer per endpoint: each takes the parsed response and draws what the
// numbers mean, so a reader sees the data before reading a field table. Every
// renderer is handed `send(endpointId, values)` (run another sample with these
// values and scroll to it) and `rerun(values)` (re-run this one).

const fmt = (n) => (Number.isFinite(Number(n)) ? numberFormatter.format(Number(n)) : "n/a");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const fmtCompact = (n) => (Number.isFinite(Number(n)) ? compact.format(Number(n)) : "n/a");

const ACTIVE = "#059669";
const INACTIVE = "#a8a29e";
const ACCENT = "#0e7490";

// Weak to strong signal. Viridis: readable on both basemaps and to most forms
// of color blindness.
const RSSI_STOPS = [
  [-140, "#440154"],
  [-125, "#3b528b"],
  [-110, "#21918c"],
  [-97, "#5ec962"],
  [-85, "#fde725"],
];
const rssiRamp = (property) => ["interpolate", ["linear"], ["get", property], ...RSSI_STOPS.flat()];

function formatDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(day)) return day ?? "n/a";
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Parses both the ISO form and the feed's "2026-12-10 00:00:00.136000 UTC". */
function formatStamp(value) {
  if (typeof value !== "string") return "n/a";
  const iso = value.includes("T") ? value : value.replace(" UTC", "Z").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false })} UTC`;
}

function cellPolygon(cell, properties = {}) {
  return { type: "Feature", properties, geometry: { type: "Polygon", coordinates: [cellToBoundary(cell, true)] } };
}

const collection = (features) => ({ type: "FeatureCollection", features });

function hotspotPoints(gateways) {
  return collection(
    gateways
      .filter((g) => g.location)
      .map((g) => ({
        type: "Feature",
        properties: { address: g.address, name: g.name, status: g.status ?? 0, rssi: g.rssi ?? null },
        geometry: { type: "Point", coordinates: [g.location.lng, g.location.lat] },
      })),
  );
}

const STATUS_CIRCLE = {
  "circle-radius": 5,
  "circle-color": ["case", ["==", ["get", "status"], 0], ACTIVE, INACTIVE],
  "circle-stroke-color": "#ffffff",
  "circle-stroke-width": 1,
};

// ─── Small shared pieces ──────────────────────────────────────────────────────

function Figure({ label, value, sub }) {
  return (
    <div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-content-tertiary">{label}</div>
      <div className="mt-1 font-display text-2xl font-semibold tabular-nums text-content">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-content-tertiary">{sub}</div>}
    </div>
  );
}

function Dot({ color }) {
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

function StatusPill({ status }) {
  const active = status === 0;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-content-secondary">
      <Dot color={active ? ACTIVE : INACTIVE} />
      {active ? "Active" : "Inactive"}
    </span>
  );
}

function Legend({ children }) {
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 flex flex-col gap-1 rounded-lg bg-surface-raised/90 px-2.5 py-1.5 text-[11px] text-content-secondary shadow-soft backdrop-blur">
      {children}
    </div>
  );
}

function StatusLegend() {
  return (
    <Legend>
      <span className="flex items-center gap-1.5"><Dot color={ACTIVE} /> Active</span>
      <span className="flex items-center gap-1.5"><Dot color={INACTIVE} /> Inactive</span>
    </Legend>
  );
}

function RssiLegend() {
  return (
    <Legend>
      <span>Modeled signal (dBm)</span>
      <span
        className="h-1.5 w-36 rounded-full"
        style={{ background: `linear-gradient(to right, ${RSSI_STOPS.map(([, color]) => color).join(", ")})` }}
      />
      <span className="flex w-36 justify-between tabular-nums"><span>-140</span><span>weak to strong</span><span>-85</span></span>
    </Legend>
  );
}

function LinkButton({ onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:opacity-80"
    >
      {children}
      <ArrowRightIcon className="h-3 w-3" aria-hidden="true" />
    </button>
  );
}

function Note({ children }) {
  return <p className="text-[13px] leading-relaxed text-content-tertiary">{children}</p>;
}

/**
 * Vertical bars for a short series. `items` are { label, value }, oldest first.
 *
 * `zoomed` is for counts that move by a percent or two a month: drawn from
 * zero every bar is the same height, so the bars start just under the lowest
 * value instead, and the caption says so.
 */
function Bars({ items, unit = "", height = "h-24", zoomed = false }) {
  const values = items.map((item) => item.value || 0);
  const max = Math.max(1, ...values);
  const min = Math.min(...values);
  const floor = zoomed && max > min ? Math.max(0, min - (max - min) * 0.25) : 0;
  return (
    <div>
      <div className={`flex ${height} items-end gap-px`}>
        {items.map((item) => (
          <div
            key={item.label}
            title={`${item.label}: ${fmt(item.value)}${unit}`}
            className="min-w-0 flex-1 rounded-t-sm bg-accent/70 transition-colors hover:bg-accent"
            style={{ height: `${Math.max(2, (((item.value || 0) - floor) / (max - floor)) * 100)}%` }}
          />
        ))}
      </div>
      {items.length > 1 && (
        <div className="mt-1 flex justify-between gap-3 text-[11px] tabular-nums text-content-tertiary">
          <span>{items[0].label}</span>
          {floor > 0 && (
            <span className="truncate">
              low {fmt(min)}, high {fmt(max)}. Bars start at {fmt(Math.round(floor))}, not zero.
            </span>
          )}
          <span>{items[items.length - 1].label}</span>
        </div>
      )}
    </div>
  );
}

/** A horizontal bar behind a row's number, as a share of the list's largest. */
function ShareBar({ value, max, color = ACCENT }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
      <div className="h-full rounded-full" style={{ width: `${Math.max(1, (value / Math.max(1, max)) * 100)}%`, backgroundColor: color }} />
    </div>
  );
}

function useOuiNames() {
  const [names, setNames] = useState(null);
  useEffect(() => {
    let live = true;
    fetchWellKnownOuiNames()
      .then((map) => live && setNames(map))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return names;
}

function OperatorName({ oui, names }) {
  const name = names?.get?.(oui);
  return (
    <span className="min-w-0 truncate">
      {name ? (
        <>
          <span className="text-content">{name}</span> <span className="text-content-tertiary">OUI {oui}</span>
        </>
      ) : (
        <span className="text-content">OUI {oui}</span>
      )}
    </span>
  );
}

function HotspotRows({ gateways, send, limit = 5, right }) {
  const shown = gateways.slice(0, limit);
  return (
    <ul className="divide-y divide-border-muted">
      {shown.map((g) => (
        <li key={g.address} className="flex items-center gap-3 py-2">
          <Dot color={g.status === 1 ? INACTIVE : ACTIVE} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-content">{g.name}</div>
            <div className="truncate font-mono text-[11px] text-content-tertiary">
              {truncateString(g.address, 10, 8)}
              {g.location ? ` · ${g.location.lat.toFixed(4)}, ${g.location.lng.toFixed(4)}` : " · no location"}
            </div>
          </div>
          {right?.(g)}
          <LinkButton onClick={() => send("gateway", { address: g.address })}>Look up</LinkButton>
        </li>
      ))}
      {gateways.length > shown.length && (
        <li className="py-2 text-xs text-content-tertiary">and {fmt(gateways.length - shown.length)} more in the response</li>
      )}
    </ul>
  );
}

// ─── Hotspots ─────────────────────────────────────────────────────────────────

function HotspotsOnMap({ gateways, cell, send, height }) {
  const points = useMemo(() => hotspotPoints(gateways), [gateways]);
  const outline = useMemo(() => (cell && isValidCell(cell) ? collection([cellPolygon(cell)]) : null), [cell]);
  const bounds = useMemo(() => {
    const coords = points.features.map((f) => f.geometry.coordinates);
    if (outline) coords.push(...outline.features[0].geometry.coordinates[0]);
    return boundsOf(coords);
  }, [points, outline]);
  if (!bounds) return null;
  return (
    <SampleMap
      bounds={bounds}
      height={height}
      interactiveLayerIds={["hotspots"]}
      onMapClick={(_, features) => features[0] && send("gateway", { address: features[0].properties.address })}
      overlay={<StatusLegend />}
    >
      {outline && (
        <Source id="cell" type="geojson" data={outline}>
          <Layer id="cell-fill" type="fill" paint={{ "fill-color": ACCENT, "fill-opacity": 0.06 }} />
          <Layer id="cell-line" type="line" paint={{ "line-color": ACCENT, "line-width": 1.5 }} />
        </Source>
      )}
      <Source id="hotspots" type="geojson" data={points}>
        <Layer id="hotspots" type="circle" paint={STATUS_CIRCLE} />
      </Source>
    </SampleMap>
  );
}

function countActive(gateways) {
  return gateways.filter((g) => g.status === 0).length;
}

export function HotspotList({ data, values, send }) {
  if (!Array.isArray(data)) return null;
  if (data.length === 0) {
    return <Note>No Hotspot matches &quot;{values.name}&quot;. The API answers 200 with an empty array.</Note>;
  }
  const active = countActive(data);
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        <span className="font-medium text-content">{data.length} Hotspots</span> match, best first. {active} active,{" "}
        {data.length - active} inactive. They share a name, not a place:
      </p>
      <HotspotsOnMap gateways={data} send={send} />
      <HotspotRows gateways={data} send={send} />
    </div>
  );
}

export function HexList({ data, values, send }) {
  if (!Array.isArray(data)) return null;
  const cell = String(values.h3Index || "").toLowerCase();
  const valid = isValidCell(cell);
  const active = countActive(data);
  const located = data.filter((g) => g.location);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          <Figure label="Hotspots in the cell" value={fmt(data.length)} sub={valid ? `H3 resolution ${getResolution(cell)}` : "not a valid H3 cell"} />
          <Figure label="Active" value={fmt(active)} sub="connected in the last reported day" />
          <Figure label="Inactive" value={fmt(data.length - active)} />
        </div>
        {located.length > 0 && (
          <button
            type="button"
            onClick={() => downloadTextFile(`hotspots-${cell}.csv`, toCsv(flattenHotspots(located)), "text/csv")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-content transition hover:bg-surface-inset"
          >
            <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
            Download CSV
          </button>
        )}
      </div>
      {isTruncated(data) && (
        <Note>
          This response is full (1,000 rows, all active), so the cell holds more. Ask for a finer cell, or use the worked
          example below, which splits full cells for you.
        </Note>
      )}
      {data.length >= 1000 && !isTruncated(data) && (
        <Note>
          The response is capped at 1,000 rows. Active Hotspots come first and all {fmt(active)} of them are here; only
          inactive ones were left out.
        </Note>
      )}
      <HotspotsOnMap gateways={data} cell={valid ? cell : null} send={send} height="h-80" />
      <HotspotRows gateways={data} send={send} limit={4} />
    </div>
  );
}

export function HotspotCard({ data, send }) {
  const names = useOuiNames();
  if (!data || typeof data !== "object" || !data.address) return null;
  const util = data.utilization;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="font-display text-xl font-semibold tracking-[-0.01em] text-content">{data.name}</h4>
        <StatusPill status={data.status} />
      </div>
      <p className="text-sm leading-relaxed text-content-secondary">
        {data.status === 0 ? "It connected" : "It did not connect"} to the Helium Packet Router during the 24 hours ending{" "}
        <span className="font-medium text-content">{formatStamp(data.dataThrough)}</span>. That window is the newest the
        network has reported, and it moves once a day.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {data.location ? (
          <div className="space-y-1.5">
            <HotspotsOnMap gateways={[data]} cell={cellToParent(data.location.hex, 8)} send={send} height="h-56" />
            <Note>The outline is its resolution 8 cell, the unit the map tiles count in.</Note>
          </div>
        ) : (
          <div className="flex h-56 items-center justify-center rounded-lg border border-border bg-surface-inset text-sm text-content-tertiary">
            No asserted location, so no location key.
          </div>
        )}
        <div className="space-y-4">
          {data.location && (
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-content-tertiary">Asserted location</div>
              <div className="mt-1 font-mono text-sm text-content">
                {data.location.lat}, {data.location.lng}
              </div>
              <div className="font-mono text-[11px] text-content-tertiary">hex {data.location.hex}</div>
            </div>
          )}
          {util ? (
            <div className="space-y-2">
              <Figure
                label="LoRaWAN uplinks delivered"
                value={fmt(util.packets30d)}
                sub={`in the 30 days ending ${formatDay(util.dataThrough)}`}
              />
              {util.ouis.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {util.ouis.map((oui) => (
                    <span key={oui} className="inline-flex max-w-full rounded-full border border-border px-2 py-0.5 text-[11px]">
                      <OperatorName oui={oui} names={names} />
                    </span>
                  ))}
                </div>
              )}
              <LinkButton onClick={() => send("gateway-utilization", { address: data.address, series: "1" })}>
                Break it down by operator and day
              </LinkButton>
            </div>
          ) : (
            <Note>utilization is null: the traffic layer is unpublished, or the read failed and a retry will fill it in.</Note>
          )}
          <LinkButton onClick={() => send("gateway-coverage", { address: data.address })}>See its modeled coverage</LinkButton>
        </div>
      </div>
    </div>
  );
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export function StatTrend({ data, endpoint }) {
  if (!data || typeof data.count !== "number") return null;
  const traffic = endpoint.id === "utilized-hotspots";
  const history = [...(data.history || [])].reverse().map((h) => ({ label: h.date, value: h.value }));
  const change = data.sevenDayChange;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <Figure
          label={traffic ? "Delivered traffic, 30 days" : "Active Hotspots"}
          value={fmt(data.count)}
          sub={traffic ? `as of ${formatDay(data.dataThrough)}` : `day ending ${formatStamp(data.dataThrough)}`}
        />
        {traffic && <Figure label="7 days" value={fmt(data.count7d)} />}
        {traffic && <Figure label="1 day" value={fmt(data.count1d)} />}
        <Figure
          label="Change over 7 days"
          value={change == null ? "n/a" : `${change > 0 ? "+" : ""}${fmt(change)}`}
          sub={change == null ? "null: no snapshot to compare with" : "sevenDayChange"}
        />
      </div>
      {history.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-content-tertiary">
            history, {history.length} daily snapshots
          </div>
          <Bars items={history} zoomed />
        </div>
      )}
    </div>
  );
}

// ─── Tiles ────────────────────────────────────────────────────────────────────

const tileUrl = (layer) => `${IOT_API_BASE}/v1/${layer}/{z}/{x}/{y}.pbf`;
const logOf = (property) => ["log10", ["max", ["get", property], 1]];
const COUNT_FILL = ["interpolate", ["linear"], logOf("count"), 0, "#a5f3fc", 1, "#0891b2", 2, "#164e63"];
const PACKET_FILL = ["interpolate", ["linear"], logOf("packets30d"), 0, "#fde68a", 3, "#f97316", 6, "#9f1239"];

const TILESETS = {
  density: {
    view: { longitude: 4, latitude: 50, zoom: 4 },
    hint: "Zoom past 8 and the points give way to hexes. Click a hex to list its Hotspots.",
    sources: [
      {
        layer: "hg.gateways-rewarded-r8.points",
        minzoom: 0,
        maxzoom: 8,
        type: "circle",
        layerMaxzoom: 8,
        paint: {
          "circle-color": "#0891b2",
          "circle-opacity": 0.75,
          "circle-radius": ["interpolate", ["linear"], logOf("count"), 0, 2, 1, 4, 2, 8, 3, 14],
        },
      },
      {
        layer: "hg.gateways-rewarded-r8.hexes",
        minzoom: 8,
        maxzoom: 11,
        type: "fill",
        layerMinzoom: 8,
        paint: { "fill-color": COUNT_FILL, "fill-opacity": 0.6, "fill-outline-color": "#0e7490" },
      },
    ],
    click: (properties) => (properties.id && isValidCell(properties.id) ? ["hex", { h3Index: properties.id }] : null),
  },
  coverage: {
    view: { longitude: SAMPLE.center.lng, latitude: SAMPLE.center.lat, zoom: 9 },
    hint: "From zoom 10 each hex carries its id. Click one to see which Hotspots reach it.",
    legend: <RssiLegend />,
    sources: [
      {
        layer: "hg.iot-modeled-coverage.hexes",
        minzoom: 0,
        maxzoom: 11,
        type: "fill",
        paint: { "fill-color": rssiRamp("best_rssi"), "fill-opacity": 0.55 },
      },
    ],
    click: (properties) => (properties.id && isValidCell(properties.id) ? ["coverage-hex", { h3Index: properties.id }] : null),
  },
  utilization: {
    view: { longitude: 4, latitude: 50, zoom: 4 },
    hint: "Each point is a Hotspot, sized by the uplinks it delivered. Zoom past 8 for hexes.",
    sources: [
      {
        layer: "hg.iot-oui-utilization.points",
        minzoom: 0,
        maxzoom: 8,
        type: "circle",
        layerMaxzoom: 8,
        paint: {
          "circle-color": PACKET_FILL,
          "circle-opacity": 0.8,
          "circle-radius": ["interpolate", ["linear"], logOf("packets30d"), 0, 1.5, 3, 4, 6, 10],
        },
      },
      {
        layer: "hg.iot-oui-utilization.hexes",
        minzoom: 8,
        maxzoom: 11,
        type: "fill",
        layerMinzoom: 8,
        paint: { "fill-color": PACKET_FILL, "fill-opacity": 0.6 },
      },
    ],
    click: () => null,
  },
};

export function TileMap({ data, status, endpoint, send }) {
  const config = TILESETS[endpoint.tileset];
  const [hovered, setHovered] = useState(null);
  const [zoom, setZoom] = useState(config.view.zoom);
  if (status === 404) {
    return <Note>The TileJSON answered 404: this layer is not published right now, so its tiles answer 204.</Note>;
  }
  if (!data?.tiles) return null;
  const ids = config.sources.map((s) => s.layer);
  const drawn = config.sources.find((s) => zoom >= (s.layerMinzoom ?? 0) && zoom < (s.layerMaxzoom ?? 99)) ?? config.sources[0];
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        Build <span className="font-mono text-content">{data.version}</span>, drawn here straight from the tile URL in
        the TileJSON. {config.hint}
      </p>
      <SampleMap
        view={config.view}
        height="h-96"
        interactiveLayerIds={ids}
        onHover={(feature) => setHovered(feature ? { layer: feature.layer.id, properties: feature.properties } : null)}
        onZoom={setZoom}
        onMapClick={(_, features) => {
          const target = features[0] && config.click(features[0].properties);
          if (target) send(...target);
        }}
        overlay={
          <>
            {config.legend}
            <div className="pointer-events-none absolute left-2 top-2 max-w-[70%] rounded-lg bg-surface-raised/90 px-2.5 py-1.5 font-mono text-[11px] text-content-secondary shadow-soft backdrop-blur">
              <div className="text-content-tertiary">
                zoom {zoom.toFixed(1)} · {drawn.layer.split(".").pop()}
              </div>
              {hovered ? (
                Object.entries(hovered.properties).map(([key, value]) => (
                  <div key={key} className="truncate">
                    <span className="text-content-tertiary">{key}:</span> <span className="text-content">{String(value)}</span>
                  </div>
                ))
              ) : (
                <div>Hover a feature to read its fields</div>
              )}
            </div>
          </>
        }
      >
        {config.sources.map((s) => (
          <Source key={s.layer} id={s.layer} type="vector" tiles={[tileUrl(s.layer)]} minzoom={s.minzoom} maxzoom={s.maxzoom}>
            <Layer
              id={s.layer}
              type={s.type}
              source-layer={s.layer}
              minzoom={s.layerMinzoom ?? 0}
              maxzoom={s.layerMaxzoom ?? 24}
              paint={s.paint}
            />
          </Source>
        ))}
      </SampleMap>
    </div>
  );
}

// ─── Modeled coverage ─────────────────────────────────────────────────────────

/** The cell a coverage lookup actually answers for (finer than 8 folds up). */
function coverageCell(input) {
  const cell = String(input || "").toLowerCase();
  if (!isValidCell(cell)) return null;
  return getResolution(cell) > 8 ? cellToParent(cell, 8) : cell;
}

export function CoverageHex({ data, values, send, rerun }) {
  const cell = coverageCell(values.h3Index);
  const rows = Array.isArray(data) ? data : [];
  const geo = useMemo(() => {
    if (!cell) return null;
    const [lat, lng] = cellToLatLng(cell);
    const located = rows.filter((r) => r.location);
    return {
      outline: collection([cellPolygon(cell)]),
      points: hotspotPoints(located),
      lines: collection(
        located.map((r) => ({
          type: "Feature",
          properties: { rssi: r.rssi },
          geometry: { type: "LineString", coordinates: [[r.location.lng, r.location.lat], [lng, lat]] },
        })),
      ),
    };
  }, [cell, rows]);
  if (!Array.isArray(data)) return null;
  if (!geo) return <Note>Not a valid H3 cell. The API answers 200 with an empty array.</Note>;
  const bounds = boundsOf([
    ...geo.outline.features[0].geometry.coordinates[0],
    ...geo.points.features.map((f) => f.geometry.coordinates),
  ]);
  const strongest = rows[0]?.rssi;
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        {rows.length === 0 ? (
          <>No Hotspot&apos;s modeled coverage reaches this hex. Click somewhere else on the map to ask again.</>
        ) : (
          <>
            <span className="font-medium text-content">{rows.length} Hotspots</span> are modeled to reach the outlined hex.
            The strongest arrives at <span className="font-medium text-content">{strongest} dBm</span>. Each line runs
            from a Hotspot to the hex, colored by its signal there. Click anywhere on the map to ask about that hex.
          </>
        )}
      </p>
      <SampleMap
        bounds={bounds}
        height="h-80"
        onMapClick={(lngLat) => rerun({ h3Index: latLngToCell(lngLat.lat, lngLat.lng, 8) })}
        overlay={<RssiLegend />}
      >
        <Source id="lines" type="geojson" data={geo.lines}>
          <Layer id="lines" type="line" paint={{ "line-color": rssiRamp("rssi"), "line-width": 1.5, "line-opacity": 0.8 }} />
        </Source>
        <Source id="cell" type="geojson" data={geo.outline}>
          <Layer id="cell-fill" type="fill" paint={{ "fill-color": ACCENT, "fill-opacity": 0.15 }} />
          <Layer id="cell-line" type="line" paint={{ "line-color": ACCENT, "line-width": 2 }} />
        </Source>
        <Source id="points" type="geojson" data={geo.points}>
          <Layer
            id="points"
            type="circle"
            paint={{ "circle-radius": 5, "circle-color": rssiRamp("rssi"), "circle-stroke-color": "#ffffff", "circle-stroke-width": 1 }}
          />
        </Source>
      </SampleMap>
      <HotspotRows
        gateways={rows}
        send={send}
        limit={4}
        right={(g) => <span className="shrink-0 font-mono text-xs tabular-nums text-content-secondary">{g.rssi} dBm</span>}
      />
    </div>
  );
}

export function Footprint({ data, status }) {
  const cells = useMemo(
    () => (Array.isArray(data) ? data.filter((c) => isValidCell(c.hex)) : []),
    [data],
  );
  const polygons = useMemo(() => collection(cells.map((c) => cellPolygon(c.hex, { rssi: c.rssi }))), [cells]);
  const [hovered, setHovered] = useState(null);
  if (status === 404) return <Note>404: no Hotspot has this address.</Note>;
  if (!Array.isArray(data)) return null;
  if (cells.length === 0) {
    return (
      <Note>
        An empty array: this Hotspot exists but has no modeled footprint. It is inactive, has no asserted location, or
        has not been reached by a build yet.
      </Note>
    );
  }
  const bounds = boundsOf(polygons.features.flatMap((f) => f.geometry.coordinates[0]));
  const best = Math.max(...cells.map((c) => c.rssi));
  const weakest = Math.min(...cells.map((c) => c.rssi));
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        <span className="font-medium text-content">{fmt(cells.length)} cells</span>, each about 0.7 km², from{" "}
        {best} dBm where it is strongest down to {weakest} dBm at the edge. The shape follows the terrain around the Hotspot.
      </p>
      <SampleMap
        bounds={bounds}
        height="h-80"
        interactiveLayerIds={["footprint"]}
        onHover={(feature) => setHovered(feature ? feature.properties.rssi : null)}
        overlay={
          <>
            <RssiLegend />
            {hovered != null && (
              <div className="pointer-events-none absolute left-2 top-2 rounded-lg bg-surface-raised/90 px-2.5 py-1.5 font-mono text-[11px] text-content shadow-soft backdrop-blur">
                rssi: {hovered} dBm
              </div>
            )}
          </>
        }
      >
        <Source id="footprint" type="geojson" data={polygons}>
          <Layer id="footprint" type="fill" paint={{ "fill-color": rssiRamp("rssi"), "fill-opacity": 0.6 }} />
        </Source>
      </SampleMap>
      <Note>A model, not a measurement. Terrain data © Tilezen / Mapzen Terrain Tiles on AWS Open Data.</Note>
    </div>
  );
}

// ─── LoRaWAN traffic ──────────────────────────────────────────────────────────

export function HotspotTraffic({ data, status }) {
  const names = useOuiNames();
  if (status === 404) return <Note>404: no Hotspot has this address.</Note>;
  if (!data || typeof data.packets30d !== "number") return null;
  if (!data.window) {
    return <Note>dataThrough and window are null: the traffic layer is unpublished, so every count is 0.</Note>;
  }
  const byDay = new Map();
  for (const row of data.daily || []) byDay.set(row.day, (byDay.get(row.day) || 0) + row.packets);
  const days = [];
  if (data.daily) {
    for (let t = Date.parse(`${data.window.start}T00:00:00Z`); t <= Date.parse(`${data.window.end}T00:00:00Z`); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      days.push({ label: day, value: byDay.get(day) || 0 });
    }
  }
  const max = Math.max(1, ...data.ouis.map((o) => o.packets30d));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <Figure label="30 days" value={fmt(data.packets30d)} sub={`${formatDay(data.window.start)} to ${formatDay(data.window.end)}`} />
        <Figure label="7 days" value={fmt(data.packets7d)} />
        <Figure label="1 day" value={fmt(data.packets1d)} sub={formatDay(data.dataThrough)} />
        <Figure label="Days with full data" value={`${data.window.daysComplete} / ${data.window.days}`} sub="window.daysComplete" />
      </div>
      {days.length > 0 ? (
        <div>
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-content-tertiary">
            daily[], uplinks per day, all operators
          </div>
          <Bars items={days} unit=" uplinks" />
        </div>
      ) : (
        <Note>Set series to 1 to get the daily rows and this chart.</Note>
      )}
      {data.ouis.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-medium uppercase tracking-wide text-content-tertiary">ouis[], by operator</div>
          {data.ouis.map((o) => (
            <div key={o.oui} className="space-y-1">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <OperatorName oui={o.oui} names={names} />
                <span className="shrink-0 tabular-nums text-content-secondary">
                  {fmt(o.packets30d)} uplinks · active {o.daysActive30d} of 30 days
                </span>
              </div>
              <ShareBar value={o.packets30d} max={max} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function OuiRows({ ouis, send, limit = 8 }) {
  const names = useOuiNames();
  const shown = ouis.slice(0, limit);
  const max = Math.max(1, ...ouis.map((o) => o.packets30d));
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-medium uppercase tracking-wide text-content-tertiary">
        ouis[], {ouis.length} operators, busiest first
      </div>
      {shown.map((o) => (
        <div key={o.oui} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <OperatorName oui={o.oui} names={names} />
            <span className="flex shrink-0 items-baseline gap-3 tabular-nums text-content-secondary">
              <span>{fmtCompact(o.packets30d)} uplinks</span>
              <span>{fmt(o.gateways30d)} Hotspots</span>
              <LinkButton onClick={() => send("oui-daily", { oui: String(o.oui) })}>History</LinkButton>
            </span>
          </div>
          <ShareBar value={o.packets30d} max={max} />
        </div>
      ))}
      {ouis.length > shown.length && <Note>and {ouis.length - shown.length} more operators in the response.</Note>}
      <Note>
        The API returns OUI numbers only. The names here come from Helium&apos;s public{" "}
        <a href="https://github.com/helium/well-known" target="_blank" rel="noopener noreferrer" className="underline">
          well-known list
        </a>
        .
      </Note>
    </div>
  );
}

export function TrafficIndex({ data, status, send }) {
  if (status === 404) return <Note>404 not published: no traffic build is live right now.</Note>;
  if (!data?.totals) return null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-content-secondary">
        This build runs through <span className="font-medium text-content">{formatDay(data.dataThrough)}</span>.{" "}
        {data.window.daysComplete} of its {data.window.days} days arrived in full
        {data.window.missingDays.length > 0 ? `; missing: ${data.window.missingDays.join(", ")}` : ""}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-sm">
          <thead>
            <tr className="border-b border-border text-[11px] uppercase tracking-wide text-content-tertiary">
              <th className="py-2 pr-4 font-medium">Window</th>
              <th className="py-2 pr-4 font-medium">Dates</th>
              <th className="py-2 pr-4 text-right font-medium">Hotspots</th>
              <th className="py-2 text-right font-medium">Uplinks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-muted tabular-nums">
            {["1d", "7d", "30d"].map((w) => (
              <tr key={w}>
                <td className="py-2 pr-4 font-mono text-[12px] text-content">{w}</td>
                <td className="py-2 pr-4 text-content-secondary">
                  {formatDay(data.windows[w].start)}
                  {data.windows[w].start !== data.windows[w].end ? ` to ${formatDay(data.windows[w].end)}` : ""}
                </td>
                <td className="py-2 pr-4 text-right text-content">{fmt(data.totals.gateways[w])}</td>
                <td className="py-2 text-right text-content">{fmt(data.totals.packets[w])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <OuiRows ouis={data.ouis || []} send={send} limit={5} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-content-secondary">
        <span>
          files.ouis: <span className="font-medium text-content">{data.files.ouis.length}</span> operators have a GeoJSON
          file.
        </span>
        <LinkButton onClick={() => send("utilization-geojson", { oui: String(data.ouis?.[0]?.oui ?? SAMPLE.oui) })}>
          Draw the busiest one
        </LinkButton>
      </div>
    </div>
  );
}

export function OuiTable({ data, send }) {
  if (!data || !Array.isArray(data.ouis)) return null;
  if (data.ouis.length === 0) return <Note>An empty list: the traffic layer is unpublished.</Note>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        Totals for the 30 days ending <span className="font-medium text-content">{formatDay(data.dataThrough)}</span>.
      </p>
      <OuiRows ouis={data.ouis} send={send} />
    </div>
  );
}

export function GeoJsonMap({ data, status, values }) {
  const names = useOuiNames();
  const features = useMemo(
    () => (data?.features || []).filter((f) => f?.geometry?.type === "Point"),
    [data],
  );
  const [hovered, setHovered] = useState(null);
  if (status === 404) {
    return <Note>404: this operator has no file (no located Hotspots), or the layer is unpublished. Treat it as an empty collection.</Note>;
  }
  if (!data?.features) return null;
  const bounds = boundsOf(features.map((f) => f.geometry.coordinates));
  const total = features.reduce((sum, f) => sum + (f.properties.packets30d || 0), 0);
  const oui = Number(values.oui);
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        <span className="font-medium text-content">{fmt(features.length)} Hotspots</span> delivered{" "}
        <span className="font-medium text-content">{fmt(total)} uplinks</span> to{" "}
        {names?.get?.(oui) ? `${names.get(oui)} (OUI ${oui})` : `OUI ${values.oui}`} in 30 days. Each dot is one
        feature, sized by its packets30d.
      </p>
      {bounds && (
        <SampleMap
          bounds={bounds}
          height="h-80"
          interactiveLayerIds={["traffic"]}
          onHover={(feature) => setHovered(feature ? feature.properties : null)}
          overlay={
            hovered && (
              <div className="pointer-events-none absolute left-2 top-2 max-w-[80%] rounded-lg bg-surface-raised/90 px-2.5 py-1.5 font-mono text-[11px] text-content-secondary shadow-soft backdrop-blur">
                <div className="truncate text-content">{truncateString(hovered.address, 10, 8)}</div>
                <div>packets1d: {fmt(hovered.packets1d)}</div>
                <div>packets7d: {fmt(hovered.packets7d)}</div>
                <div>packets30d: {fmt(hovered.packets30d)}</div>
              </div>
            )
          }
        >
          <Source id="traffic" type="geojson" data={data}>
            <Layer
              id="traffic"
              type="circle"
              paint={{
                "circle-color": PACKET_FILL,
                "circle-opacity": 0.8,
                "circle-stroke-color": "#ffffff",
                "circle-stroke-width": 0.5,
                "circle-radius": ["interpolate", ["linear"], logOf("packets30d"), 0, 2.5, 3, 5, 6, 11],
              }}
            />
          </Source>
        </SampleMap>
      )}
    </div>
  );
}

export function OuiDaily({ data, status, values }) {
  const names = useOuiNames();
  if (status === 404) return <Note>404: the OUI must be a number.</Note>;
  if (!data || !Array.isArray(data.days)) return null;
  if (data.days.length === 0) return <Note>An empty list: nothing was ever delivered for OUI {values.oui}.</Note>;
  const days = [...data.days].reverse();
  const latest = data.days[0];
  return (
    <div className="space-y-4">
      <p className="text-sm text-content-secondary">
        {names?.get?.(data.oui) ? `${names.get(data.oui)} (OUI ${data.oui})` : `OUI ${data.oui}`}, {days.length} days,{" "}
        {formatDay(days[0].day)} to {formatDay(latest.day)}.
      </p>
      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <Figure label="Uplinks, latest day" value={fmt(latest.packets)} sub={formatDay(latest.day)} />
        <Figure label="Hotspots, latest day" value={fmt(latest.gateways)} />
        <Figure label="Uplinks, 30 days" value={latest.packets30d == null ? "n/a" : fmt(latest.packets30d)} sub="packets30d" />
      </div>
      <div>
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-content-tertiary">packets per day</div>
        <Bars items={days.map((d) => ({ label: d.day, value: d.packets }))} unit=" uplinks" zoomed />
      </div>
      <div>
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-content-tertiary">
          gateways per day (Hotspots that delivered)
        </div>
        <Bars items={days.map((d) => ({ label: d.day, value: d.gateways }))} unit=" Hotspots" height="h-16" zoomed />
      </div>
    </div>
  );
}

// ─── Health ───────────────────────────────────────────────────────────────────

function HealthTile({ title, good, lines }) {
  return (
    <div className="rounded-lg border border-border bg-surface-inset p-4">
      <div className="flex items-center gap-2 text-sm font-medium text-content">
        <Dot color={good ? ACTIVE : "#d97706"} />
        {title}
      </div>
      <dl className="mt-2 space-y-1 text-xs">
        {lines.map(([key, value]) => (
          <div key={key} className="flex justify-between gap-3">
            <dt className="font-mono text-content-tertiary">{key}</dt>
            <dd className="truncate text-right tabular-nums text-content-secondary">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function Health({ data }) {
  if (!data || typeof data.ok !== "boolean") return null;
  const cov = data.coverage || {};
  const util = data.utilization || {};
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <HealthTile
        title="Hourly sync"
        good={!data.syncStale && !data.lastError}
        lines={[
          ["lastSyncAt", formatStamp(data.lastSyncAt)],
          ["syncStale", String(data.syncStale)],
          ["lastError", String(data.lastError)],
        ]}
      />
      <HealthTile
        title="Connectivity feed"
        good={!data.livenessStale}
        lines={[
          ["livenessDataThrough", formatStamp(data.livenessDataThrough)],
          ["livenessStale", String(data.livenessStale)],
          ["activeGateways", fmt(data.activeGateways)],
        ]}
      />
      <HealthTile
        title="Modeled coverage layer"
        good={Boolean(cov.published) && !cov.lastError && !cov.gateRefusal}
        lines={[
          ["published", String(cov.published)],
          ["builtAt", formatStamp(cov.builtAt)],
          ["cells", fmt(cov.cells)],
          ["activeCovered", `${fmt(cov.activeCovered)} of ${fmt(cov.activeTotal)}`],
          ["gateRefusal", String(cov.gateRefusal ?? null)],
        ]}
      />
      <HealthTile
        title="LoRaWAN traffic layer"
        good={Boolean(util.published) && !util.lastError && !util.gateRefusal}
        lines={[
          ["published", String(util.published)],
          ["dataThrough", formatDay(util.dataThrough)],
          ["daysComplete", `${util.daysComplete} of 30`],
          ["gateways", fmt(util.gateways)],
          ["ouis", fmt(util.ouis)],
        ]}
      />
    </div>
  );
}

export const VISUALS = {
  hotspotList: HotspotList,
  hotspotCard: HotspotCard,
  hexList: HexList,
  statTrend: StatTrend,
  tiles: TileMap,
  coverageHex: CoverageHex,
  footprint: Footprint,
  hotspotTraffic: HotspotTraffic,
  trafficIndex: TrafficIndex,
  geojson: GeoJsonMap,
  ouiTable: OuiTable,
  ouiDaily: OuiDaily,
  health: Health,
};

export { Bars, Figure, Note, StatusLegend, ACTIVE, fmt, formatStamp, formatDay };

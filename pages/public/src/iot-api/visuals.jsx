import { useEffect, useMemo, useState } from "react";
import { Source, Layer } from "react-map-gl/maplibre";
import { cellToBoundary, cellToLatLng, cellToParent, getResolution, isValidCell, latLngToCell } from "h3-js";
import { ArrowDownTrayIcon, ArrowRightIcon } from "@heroicons/react/24/outline";
import { numberFormatter, truncateString } from "../lib/utils.js";
import { downloadTextFile } from "../lib/download.js";
import { TRAFFIC_WINDOWS } from "../lib/iotStatusApi.js";
import { WELL_KNOWN_REPO_URL, fetchWellKnownOuiNames } from "../lib/wellKnownOuis.js";
import SampleMap, { boundsOf } from "./SampleMap.jsx";
import { HEX_ROW_CAP, flattenHotspots, isTruncated, toCsv } from "./area.js";
import { IOT_API_BASE, SAMPLE } from "./reference.js";

// One renderer per endpoint: each takes the parsed body of a successful
// response and draws what the numbers mean, so a reader sees the data before
// reading a field table. A renderer never sees an error response (the page
// shows those itself, from the reference's `answers`); what it does own is the
// endpoint's empty answers, which are documented behavior too. Every renderer
// is handed `send(endpointId, values)` (run another sample with these values
// and scroll to it) and `rerun(values)` (re-run this one).

export const fmt = (n) => (Number.isFinite(Number(n)) ? numberFormatter.format(Number(n)) : "n/a");
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const fmtCompact = (n) => (Number.isFinite(Number(n)) ? compact.format(Number(n)) : "n/a");

export const ACTIVE = "#059669";
export const ACCENT = "#0e7490";
const INACTIVE = "#a8a29e";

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

export function formatDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(day)) return day ?? "n/a";
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Parses both the ISO form and the feed's "2026-12-10 00:00:00.136000 UTC". */
export function formatStamp(value) {
  if (typeof value !== "string") return "n/a";
  const iso = value.includes("T") ? value : value.replace(" UTC", "Z").replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hourCycle: "h23" })} UTC`;
}

/** "2.8 dBi at 1 m" for a Hotspot's antenna block. null when there is nothing to say. */
function antennaLabel(antenna) {
  if (!antenna) return null;
  const parts = [];
  if (antenna.gainDbi != null) parts.push(`${antenna.gainDbi} dBi`);
  if (antenna.elevationM != null) parts.push(`${antenna.elevationM} m`);
  return parts.length ? parts.join(" at ") : null;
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

const CAPTION = "text-[11px] font-medium uppercase tracking-wide text-content-tertiary";

export const BUTTON_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-content transition hover:bg-surface-inset disabled:cursor-not-allowed disabled:opacity-60";

export function Figure({ label, value, sub }) {
  return (
    <div>
      <div className={CAPTION}>{label}</div>
      <div className="mt-1 font-display text-2xl font-semibold tabular-nums text-content">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-content-tertiary">{sub}</div>}
    </div>
  );
}

export function Note({ children }) {
  return <p className="text-[13px] leading-relaxed text-content-tertiary">{children}</p>;
}

/** Saves `text()` as a file. The text is built on the click, not on render. */
export function DownloadButton({ filename, text, mime, children }) {
  return (
    <button type="button" className={BUTTON_CLASS} onClick={() => downloadTextFile(filename, text(), mime)}>
      <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />
      {children}
    </button>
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

// The two boxes laid over a map: a legend bottom left, what is under the
// pointer top left. Neither takes pointer events from the map.
const OVERLAY =
  "pointer-events-none absolute left-2 rounded-lg bg-surface-raised/90 px-2.5 py-1.5 text-[11px] text-content-secondary shadow-soft backdrop-blur";

function Legend({ children }) {
  return <div className={`${OVERLAY} bottom-2 flex flex-col gap-1`}>{children}</div>;
}

function Readout({ children }) {
  return <div className={`${OVERLAY} top-2 max-w-[80%] font-mono`}>{children}</div>;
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

/**
 * Vertical bars for a short series, under an optional caption. `items` are
 * { label, value }, oldest first.
 *
 * `zoomed` is for counts that move by a percent or two a month: drawn from
 * zero every bar is the same height, so the bars start just under the lowest
 * value instead, and the line beneath says so.
 */
function Bars({ items, label, unit = "", height = "h-24", zoomed = false }) {
  const values = items.map((item) => item.value || 0);
  const max = Math.max(1, ...values);
  const min = Math.min(...values);
  const floor = zoomed && max > min ? Math.max(0, min - (max - min) * 0.25) : 0;
  return (
    <div>
      {label && <div className={`mb-1.5 ${CAPTION}`}>{label}</div>}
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

// ─── Operators ────────────────────────────────────────────────────────────────

// The API returns OUI numbers only. Names come from Helium's well-known list,
// and the number is never dropped (two OUIs can carry one name).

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

/** "LoneStar Tracking (OUI 12)", or "OUI 691" for an operator with no listed name. */
function operatorLabel(names, oui) {
  const name = names?.get(oui);
  return name ? `${name} (OUI ${oui})` : `OUI ${oui}`;
}

function OperatorName({ oui, names }) {
  const name = names?.get(oui);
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

/** One operator: its name, `children` on the right, and a bar for its share of `max`. */
function OperatorRow({ oui, names, value, max, children }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <OperatorName oui={oui} names={names} />
        <span className="flex shrink-0 items-baseline gap-3 tabular-nums text-content-secondary">{children}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-inset">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(1, (value / Math.max(1, max)) * 100)}%` }} />
      </div>
    </div>
  );
}

// ─── Hotspots ─────────────────────────────────────────────────────────────────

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
              {antennaLabel(g.antenna) && ` · ${antennaLabel(g.antenna)}`}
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

function HotspotList({ data, values, send }) {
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

function HexList({ data, values, send }) {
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
          <DownloadButton filename={`hotspots-${cell}.csv`} text={() => toCsv(flattenHotspots(located))} mime="text/csv">
            Download CSV
          </DownloadButton>
        )}
      </div>
      {isTruncated(data) && (
        <Note>
          This response is full ({fmt(HEX_ROW_CAP)} rows, all active), so the cell holds more. Ask for a finer cell, or
          use the worked example below, which splits full cells for you.
        </Note>
      )}
      {data.length >= HEX_ROW_CAP && !isTruncated(data) && (
        <Note>
          The response is capped at {fmt(HEX_ROW_CAP)} rows. Active Hotspots come first and all {fmt(active)} of them
          are here; only inactive ones were left out.
        </Note>
      )}
      <HotspotsOnMap gateways={data} cell={valid ? cell : null} send={send} height="h-80" />
      <HotspotRows gateways={data} send={send} limit={4} />
    </div>
  );
}

/**
 * The `antenna` block of one Hotspot. Not drawn at all for an answer with no
 * such key (a cached response from before the API served it).
 */
function AssertedAntenna({ antenna, located }) {
  if (antenna === undefined) return null;
  if (antenna === null) {
    return (
      <Note>
        antenna is null:{" "}
        {located
          ? "the service has not read this Hotspot's antenna at its current location yet."
          : "the Hotspot has no asserted location, and the service reads located Hotspots only."}
      </Note>
    );
  }
  return (
    <div>
      <div className={CAPTION}>Asserted antenna</div>
      <div className="mt-1 font-mono text-sm text-content">
        {antenna.gainDbi == null ? "no gain asserted" : `${antenna.gainDbi} dBi`},{" "}
        {antenna.elevationM == null ? "no height asserted" : `${antenna.elevationM} m above ground`}
      </div>
      <div className="text-[11px] text-content-tertiary">
        Set by its owner, not measured. Read from chain {formatStamp(antenna.readAt)}.
      </div>
    </div>
  );
}

function HotspotCard({ data, send }) {
  const names = useOuiNames();
  const one = useMemo(() => [data], [data]);
  if (!data?.address) return null;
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
            <HotspotsOnMap gateways={one} cell={cellToParent(data.location.hex, 8)} send={send} height="h-56" />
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
              <div className={CAPTION}>Asserted location</div>
              <div className="mt-1 font-mono text-sm text-content">
                {data.location.lat}, {data.location.lng}
              </div>
              <div className="font-mono text-[11px] text-content-tertiary">hex {data.location.hex}</div>
            </div>
          )}
          <AssertedAntenna antenna={data.antenna} located={Boolean(data.location)} />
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

function StatTrend({ data, endpoint }) {
  if (typeof data?.count !== "number") return null;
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
      {history.length > 0 && <Bars items={history} label={`history, ${history.length} daily snapshots`} zoomed />}
    </div>
  );
}

// ─── Tiles ────────────────────────────────────────────────────────────────────

const tileUrl = (layer) => `${IOT_API_BASE}/v1/${layer}/{z}/{x}/{y}.pbf`;
const logOf = (property) => ["log10", ["max", ["get", property], 1]];
const COUNT_FILL = ["interpolate", ["linear"], logOf("count"), 0, "#a5f3fc", 1, "#0891b2", 2, "#164e63"];
const PACKET_FILL = ["interpolate", ["linear"], logOf("packets30d"), 0, "#fde68a", 3, "#f97316", 6, "#9f1239"];

// Each tileset's layers as the TileJSON advertises them. `minzoom`/`maxzoom` are
// the tiles that exist (MapLibre overzooms past maxzoom); `hideFrom` is the zoom
// at which a points layer gives way to the hexes. `clickTo` names the sample a
// clicked feature's `id` (an H3 cell) is sent to.
const TILESETS = {
  density: {
    view: { longitude: 4, latitude: 50, zoom: 4 },
    hint: "Zoom past 8 and the points give way to hexes. Click a hex to list its Hotspots.",
    clickTo: "hex",
    sources: [
      {
        layer: "hg.gateways-rewarded-r8.points",
        minzoom: 0,
        maxzoom: 8,
        hideFrom: 8,
        type: "circle",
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
        paint: { "fill-color": COUNT_FILL, "fill-opacity": 0.6, "fill-outline-color": ACCENT },
      },
    ],
  },
  coverage: {
    view: { longitude: SAMPLE.center.lng, latitude: SAMPLE.center.lat, zoom: 9 },
    hint: "From zoom 10 each hex carries its id. Click one to see which Hotspots reach it.",
    clickTo: "coverage-hex",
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
  },
  utilization: {
    view: { longitude: 4, latitude: 50, zoom: 4 },
    hint: "Each point is a Hotspot, sized by the uplinks it delivered. Zoom past 8 for hexes.",
    sources: [
      {
        layer: "hg.iot-oui-utilization.points",
        minzoom: 0,
        maxzoom: 8,
        hideFrom: 8,
        type: "circle",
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
        paint: { "fill-color": PACKET_FILL, "fill-opacity": 0.6 },
      },
    ],
  },
};

function TileMap({ data, endpoint, send }) {
  const config = TILESETS[endpoint.tileset];
  const [hovered, setHovered] = useState(null);
  const [zoom, setZoom] = useState(config.view.zoom);
  if (!data?.tiles) return null;
  const drawn = config.sources.find((s) => zoom >= s.minzoom && zoom < (s.hideFrom ?? Infinity)) ?? config.sources[0];
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        Build <span className="font-mono text-content">{data.version}</span>, drawn here straight from the tile URL in
        the TileJSON. {config.hint}
      </p>
      <SampleMap
        view={config.view}
        height="h-96"
        interactiveLayerIds={config.sources.map((s) => s.layer)}
        onHover={(feature) => setHovered(feature ? feature.properties : null)}
        onZoom={setZoom}
        onMapClick={(_, features) => {
          const id = features[0]?.properties.id;
          if (config.clickTo && id && isValidCell(id)) send(config.clickTo, { h3Index: id });
        }}
        overlay={
          <>
            {config.legend}
            <Readout>
              <div className="text-content-tertiary">
                zoom {zoom.toFixed(1)} · {drawn.layer.split(".").pop()}
              </div>
              {hovered ? (
                Object.entries(hovered).map(([key, value]) => (
                  <div key={key} className="truncate">
                    <span className="text-content-tertiary">{key}:</span> <span className="text-content">{String(value)}</span>
                  </div>
                ))
              ) : (
                <div>Hover a feature to read its fields</div>
              )}
            </Readout>
          </>
        }
      >
        {config.sources.map((s) => (
          <Source key={s.layer} id={s.layer} type="vector" tiles={[tileUrl(s.layer)]} minzoom={s.minzoom} maxzoom={s.maxzoom}>
            <Layer id={s.layer} type={s.type} source-layer={s.layer} minzoom={s.minzoom} maxzoom={s.hideFrom ?? 24} paint={s.paint} />
          </Source>
        ))}
      </SampleMap>
    </div>
  );
}

// ─── Modeled coverage ─────────────────────────────────────────────────────────

/** The finest cell a coverage lookup answers for, and the coarsest it accepts. */
const COVERAGE_RES = 8;
const COVERAGE_MIN_RES = 5;

/** The cell a coverage lookup actually answers for (finer than 8 folds up). */
function coverageCell(input) {
  const cell = String(input || "").toLowerCase();
  if (!isValidCell(cell)) return null;
  return getResolution(cell) > COVERAGE_RES ? cellToParent(cell, COVERAGE_RES) : cell;
}

function CoverageHex({ data, values, send, rerun }) {
  const cell = coverageCell(values.h3Index);
  const geo = useMemo(() => {
    if (!cell || !Array.isArray(data)) return null;
    const [lat, lng] = cellToLatLng(cell);
    const located = data.filter((r) => r.location);
    const outline = cellPolygon(cell);
    return {
      outline: collection([outline]),
      points: hotspotPoints(located),
      lines: collection(
        located.map((r) => ({
          type: "Feature",
          properties: { rssi: r.rssi },
          geometry: { type: "LineString", coordinates: [[r.location.lng, r.location.lat], [lng, lat]] },
        })),
      ),
      bounds: boundsOf([...outline.geometry.coordinates[0], ...located.map((r) => [r.location.lng, r.location.lat])]),
    };
  }, [cell, data]);
  if (!Array.isArray(data)) return null;
  if (!geo) return <Note>Not a valid H3 cell. The API answers 200 with an empty array.</Note>;
  if (getResolution(cell) < COVERAGE_MIN_RES) {
    return (
      <Note>
        This cell is coarser than resolution {COVERAGE_MIN_RES}, and the API answers an empty array for anything that
        large. Ask for resolution {COVERAGE_MIN_RES} or finer.
      </Note>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        {data.length === 0 ? (
          <>No Hotspot&apos;s modeled coverage reaches this hex. Click somewhere else on the map to ask again.</>
        ) : (
          <>
            <span className="font-medium text-content">{data.length} Hotspots</span> are modeled to reach the outlined hex.
            The strongest arrives at <span className="font-medium text-content">{data[0].rssi} dBm</span>. Each line runs
            from a Hotspot to the hex, colored by its signal there. Click anywhere on the map to ask about that hex.
          </>
        )}
      </p>
      <SampleMap
        bounds={geo.bounds}
        height="h-80"
        onMapClick={(lngLat) => rerun({ h3Index: latLngToCell(lngLat.lat, lngLat.lng, COVERAGE_RES) })}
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
        gateways={data}
        send={send}
        limit={4}
        right={(g) => <span className="shrink-0 font-mono text-xs tabular-nums text-content-secondary">{g.rssi} dBm</span>}
      />
    </div>
  );
}

function Footprint({ data }) {
  const [hovered, setHovered] = useState(null);
  const shape = useMemo(() => {
    const cells = Array.isArray(data) ? data.filter((c) => isValidCell(c.hex)) : [];
    if (cells.length === 0) return null;
    const polygons = collection(cells.map((c) => cellPolygon(c.hex, { rssi: c.rssi })));
    const signals = cells.map((c) => c.rssi);
    return {
      count: cells.length,
      polygons,
      bounds: boundsOf(polygons.features.flatMap((f) => f.geometry.coordinates[0])),
      best: Math.max(...signals),
      weakest: Math.min(...signals),
    };
  }, [data]);
  if (!Array.isArray(data)) return null;
  if (!shape) {
    return (
      <Note>
        An empty array: this Hotspot exists but has no modeled footprint. It is inactive, has no asserted location, or
        has not been reached by a build yet.
      </Note>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        <span className="font-medium text-content">{fmt(shape.count)} cells</span>, each about 0.7 km², from {shape.best}{" "}
        dBm where it is strongest down to {shape.weakest} dBm at the edge. The shape follows the terrain around the
        Hotspot.
      </p>
      <SampleMap
        bounds={shape.bounds}
        height="h-80"
        interactiveLayerIds={["footprint"]}
        onHover={(feature) => setHovered(feature ? feature.properties.rssi : null)}
        overlay={
          <>
            <RssiLegend />
            {hovered != null && <Readout>rssi: {hovered} dBm</Readout>}
          </>
        }
      >
        <Source id="footprint" type="geojson" data={shape.polygons}>
          <Layer id="footprint" type="fill" paint={{ "fill-color": rssiRamp("rssi"), "fill-opacity": 0.6 }} />
        </Source>
      </SampleMap>
      <Note>A model, not a measurement. Terrain data © Tilezen / Mapzen Terrain Tiles on AWS Open Data.</Note>
    </div>
  );
}

/** The ten makers with the most active Hotspots; the response has them all. */
function MakersMap({ data }) {
  if (!data?.totals || !Array.isArray(data.makers)) return null;
  const { active, located, unlocated, nullIsland, noRecord } = data.totals;
  const shown = data.makers.slice(0, 10);
  const files = data.files?.active || [];
  return (
    <div className="space-y-4">
      <p className="text-sm text-content-secondary">
        Hotspots that connected on <span className="font-medium text-content">{formatDay(data.day)}</span> (UTC).
      </p>
      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <Figure label="Active" value={fmt(active)} sub="totals.active" />
        <Figure label="With a location" value={fmt(located)} sub="totals.located" />
        <Figure label="Not in the file" value={fmt(unlocated + nullIsland + noRecord)} sub="unlocated + nullIsland + noRecord" />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] text-left text-sm">
          <thead>
            <tr className="border-b border-border text-[11px] uppercase tracking-wide text-content-tertiary">
              <th className="py-2 pr-4 font-medium">Maker</th>
              <th className="py-2 pr-4 text-right font-medium">Active</th>
              <th className="py-2 pr-4 text-right font-medium">Located</th>
              <th className="py-2 text-right font-medium">Data-only</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-muted tabular-nums">
            {shown.map((m) => (
              <tr key={m.id}>
                <td className="py-2 pr-4 text-content">{m.name ?? `Not named yet (id ${m.id})`}</td>
                <td className="py-2 pr-4 text-right text-content">{fmt(m.active)}</td>
                <td className="py-2 pr-4 text-right text-content-secondary">{fmt(m.located)}</td>
                <td className="py-2 text-right text-content-secondary">{fmt(m.dataOnly)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.makers.length > shown.length && <Note>and {data.makers.length - shown.length} more makers in the response.</Note>}
      <Note>
        files.active: {files.length === 1 ? "one file" : `${files.length} files`}, {fmt(files.reduce((n, f) => n + f.count, 0))} records. The{" "}
        <a href="/hotspot-manufacturers" className="underline">
          Hotspot Manufacturer Map
        </a>{" "}
        draws them.
      </Note>
    </div>
  );
}

// ─── LoRaWAN traffic ──────────────────────────────────────────────────────────

function HotspotTraffic({ data }) {
  const names = useOuiNames();
  if (typeof data?.packets30d !== "number") return null;
  if (!data.window) {
    return <Note>dataThrough and window are null: the traffic layer is unpublished, so every count is 0.</Note>;
  }
  const days = [];
  if (data.daily) {
    const byDay = new Map();
    for (const row of data.daily) byDay.set(row.day, (byDay.get(row.day) || 0) + row.packets);
    // Days with no rows are absent from daily[]; the chart still gives them a slot.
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
        <Bars items={days} label="daily[], uplinks per day, all operators" unit=" uplinks" />
      ) : (
        <Note>Set series to 1 to get the daily rows and this chart.</Note>
      )}
      {data.ouis.length > 0 && (
        <div className="space-y-2">
          <div className={CAPTION}>ouis[], by operator</div>
          {data.ouis.map((o) => (
            <OperatorRow key={o.oui} oui={o.oui} names={names} value={o.packets30d} max={max}>
              <span>
                {fmt(o.packets30d)} uplinks · active {o.daysActive30d} of 30 days
              </span>
            </OperatorRow>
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
      <div className={CAPTION}>
        ouis[], {ouis.length} operators, busiest first
      </div>
      {shown.map((o) => (
        <OperatorRow key={o.oui} oui={o.oui} names={names} value={o.packets30d} max={max}>
          <span>{fmtCompact(o.packets30d)} uplinks</span>
          <span>{fmt(o.gateways30d)} Hotspots</span>
          <LinkButton onClick={() => send("oui-daily", { oui: String(o.oui) })}>History</LinkButton>
        </OperatorRow>
      ))}
      {ouis.length > shown.length && <Note>and {ouis.length - shown.length} more operators in the response.</Note>}
      <Note>
        The API returns OUI numbers only. The names here come from Helium&apos;s public{" "}
        <a href={WELL_KNOWN_REPO_URL} target="_blank" rel="noopener noreferrer" className="underline">
          well-known list
        </a>
        .
      </Note>
    </div>
  );
}

function TrafficIndex({ data, send }) {
  if (!data?.totals) return null;
  // An operator can be in ouis[] with no file (none of its Hotspots is located).
  const withFile = new Set(data.files.ouis);
  const busiest = (data.ouis || []).find((o) => withFile.has(o.oui));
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
            {TRAFFIC_WINDOWS.map((w) => (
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
        {busiest && (
          <LinkButton onClick={() => send("utilization-geojson", { oui: String(busiest.oui) })}>Draw the busiest one</LinkButton>
        )}
      </div>
    </div>
  );
}

function OuiTable({ data, send }) {
  if (!Array.isArray(data?.ouis)) return null;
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

function GeoJsonMap({ data, values }) {
  const names = useOuiNames();
  const [hovered, setHovered] = useState(null);
  // A large operator's file is tens of thousands of features: summed and framed
  // once per response, not on every hover.
  const summary = useMemo(() => {
    const points = (data?.features || []).filter((f) => f?.geometry?.type === "Point");
    return {
      count: points.length,
      packets: points.reduce((sum, f) => sum + (f.properties.packets30d || 0), 0),
      bounds: boundsOf(points.map((f) => f.geometry.coordinates)),
    };
  }, [data]);
  if (!data?.features) return null;
  return (
    <div className="space-y-3">
      <p className="text-sm text-content-secondary">
        <span className="font-medium text-content">{fmt(summary.count)} Hotspots</span> delivered{" "}
        <span className="font-medium text-content">{fmt(summary.packets)} uplinks</span> to{" "}
        {operatorLabel(names, Number(values.oui))} in 30 days. Each dot is one feature, sized by its packets30d.
      </p>
      {summary.bounds && (
        <SampleMap
          bounds={summary.bounds}
          height="h-80"
          interactiveLayerIds={["traffic"]}
          onHover={(feature) => setHovered(feature ? feature.properties : null)}
          overlay={
            hovered && (
              <Readout>
                <div className="truncate text-content">{truncateString(hovered.address, 10, 8)}</div>
                <div>packets1d: {fmt(hovered.packets1d)}</div>
                <div>packets7d: {fmt(hovered.packets7d)}</div>
                <div>packets30d: {fmt(hovered.packets30d)}</div>
              </Readout>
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

function OuiDaily({ data, values }) {
  const names = useOuiNames();
  if (!Array.isArray(data?.days)) return null;
  if (data.days.length === 0) return <Note>An empty list: nothing was ever delivered for OUI {values.oui}.</Note>;
  const days = [...data.days].reverse();
  const latest = data.days[0];
  return (
    <div className="space-y-4">
      <p className="text-sm text-content-secondary">
        {operatorLabel(names, data.oui)}, {days.length} days, {formatDay(days[0].day)} to {formatDay(latest.day)}.
      </p>
      <div className="flex flex-wrap gap-x-10 gap-y-4">
        <Figure label="Uplinks, latest day" value={fmt(latest.packets)} sub={formatDay(latest.day)} />
        <Figure label="Hotspots, latest day" value={fmt(latest.gateways)} />
        <Figure label="Uplinks, 30 days" value={latest.packets30d == null ? "n/a" : fmt(latest.packets30d)} sub="packets30d" />
      </div>
      <Bars items={days.map((d) => ({ label: d.day, value: d.packets }))} label="packets per day" unit=" uplinks" zoomed />
      <Bars
        items={days.map((d) => ({ label: d.day, value: d.gateways }))}
        label="gateways per day (Hotspots that delivered)"
        unit=" Hotspots"
        height="h-16"
        zoomed
      />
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

function Health({ data }) {
  if (typeof data?.ok !== "boolean") return null;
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

/** Renderer by an endpoint's `visual` key (reference.js). */
export const VISUALS = {
  hotspotList: HotspotList,
  hotspotCard: HotspotCard,
  hexList: HexList,
  makersMap: MakersMap,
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

import { useCallback, useEffect, useRef, useState } from "react";
import MapGL, { NavigationControl } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import useDarkMode from "../lib/useDarkMode.js";

const BASEMAP_LIGHT = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const BASEMAP_DARK = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

const FIT = { padding: 36, maxZoom: 13, duration: 0 };

/** True while the element is on screen or within a screen of it. */
function useNearViewport() {
  const ref = useRef(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: "600px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, near];
}

/**
 * A small MapLibre map for one sample. `children` are react-map-gl Sources and
 * Layers.
 *
 * The page has a map in most sections and a browser allows only a handful of
 * WebGL contexts, so a map exists only while its section is near the screen;
 * scrolled away it is a same-sized placeholder and its context is released.
 *
 * `bounds` ([[west, south], [east, north]]) frames the data, and re-frames when
 * it changes. `view` ({ longitude, latitude, zoom }) is the alternative for
 * maps with no data of their own to frame. `onMapClick(lngLat, features)` and
 * `onHover(feature | null)` report against `interactiveLayerIds`.
 */
export default function SampleMap({
  bounds,
  view,
  children,
  height = "h-72",
  interactiveLayerIds,
  onMapClick,
  onHover,
  onZoom,
  overlay,
}) {
  const dark = useDarkMode();
  const [holderRef, near] = useNearViewport();
  const mapRef = useRef(null);
  const [cursor, setCursor] = useState("grab");
  const boundsKey = bounds ? bounds.flat().map((n) => n.toFixed(5)).join(",") : "";

  useEffect(() => {
    if (!bounds || !mapRef.current) return;
    mapRef.current.fitBounds(bounds, FIT);
    // Re-frame only when the framed data changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey]);

  const handleMove = useCallback(
    (event) => {
      const feature = event.features?.[0] ?? null;
      setCursor(feature || onMapClick ? "pointer" : "grab");
      onHover?.(feature);
    },
    [onHover, onMapClick],
  );

  const initialViewState = bounds
    ? { bounds, fitBoundsOptions: FIT }
    : view ?? { longitude: 0, latitude: 25, zoom: 1 };

  return (
    <div ref={holderRef} className={`relative ${height} overflow-hidden rounded-lg border border-border bg-surface-inset`}>
      {near && (
        <MapGL
          ref={mapRef}
          initialViewState={initialViewState}
          mapStyle={dark ? BASEMAP_DARK : BASEMAP_LIGHT}
          interactiveLayerIds={interactiveLayerIds}
          cursor={cursor}
          attributionControl={{ compact: true }}
          // A page of maps must not trap the scroll wheel: zoom with the
          // buttons, a pinch, or a double click.
          scrollZoom={false}
          onClick={onMapClick ? (event) => onMapClick(event.lngLat, event.features ?? []) : undefined}
          onMouseMove={interactiveLayerIds ? handleMove : undefined}
          onMouseLeave={onHover ? () => onHover(null) : undefined}
          onZoom={onZoom ? (event) => onZoom(event.viewState.zoom) : undefined}
          onLoad={onZoom ? (event) => onZoom(event.target.getZoom()) : undefined}
        >
          <NavigationControl position="top-right" showCompass={false} />
          {children}
        </MapGL>
      )}
      {overlay}
    </div>
  );
}

/** [[west, south], [east, north]] around [lng, lat] pairs, or null for none. */
export function boundsOf(points) {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lng, lat] of points) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  if (w === Infinity) return null;
  // A single point still needs an area to frame.
  if (w === e && s === n) return [[w - 0.02, s - 0.012], [e + 0.02, n + 0.012]];
  return [[w, s], [e, n]];
}

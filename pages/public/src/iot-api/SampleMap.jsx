import { useEffect, useRef, useState } from "react";
import MapGL, { NavigationControl } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import useDarkMode from "../lib/useDarkMode.js";

const BASEMAP_LIGHT = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const BASEMAP_DARK = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

const FIT = { padding: 36, maxZoom: 13, duration: 0 };

/**
 * `[ref, inView]`: whether the element is on screen or within `rootMargin` of
 * it. True where IntersectionObserver is missing, so nothing waits forever.
 */
export function useInView(rootMargin) {
  const ref = useRef(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin });
    observer.observe(node);
    return () => observer.disconnect();
  }, [rootMargin]);
  return [ref, inView];
}

/** What is under the pointer, as a string that changes only when it does. */
function hoverKey(feature) {
  return feature ? `${feature.layer.id}|${feature.id ?? ""}|${JSON.stringify(feature.properties)}` : null;
}

/**
 * A small MapLibre map for one sample. `children` are react-map-gl Sources and
 * Layers.
 *
 * The page has a map in most sections and a browser allows only a handful of
 * WebGL contexts, so a map exists only while its section is near the screen;
 * scrolled away it is a same-sized placeholder and its context is released.
 * The camera the reader left it at is kept, so coming back to a map (after a
 * click sent them to another sample, say) does not start it over.
 *
 * `bounds` ([[west, south], [east, north]]) frames the data, and re-frames when
 * it changes. `view` ({ longitude, latitude, zoom }) is the alternative for
 * maps with no data of their own to frame. `onMapClick(lngLat, features)` and
 * `onHover(feature | null)` report against `interactiveLayerIds`; `onHover`
 * and `onZoom` are called only when what they report changes, not per frame.
 */
export default function SampleMap({ bounds, view, children, height = "h-72", interactiveLayerIds, onMapClick, onHover, onZoom, overlay }) {
  const dark = useDarkMode();
  const [holderRef, near] = useInView("600px 0px");
  const mapRef = useRef(null);
  const camera = useRef(null); // { boundsKey, longitude, latitude, zoom } as last left
  const hovered = useRef(null);
  const zoomShown = useRef(null);
  const [overFeature, setOverFeature] = useState(false);
  const boundsKey = bounds ? bounds.flat().map((n) => n.toFixed(5)).join(",") : "";

  useEffect(() => {
    if (!bounds || !mapRef.current) return;
    mapRef.current.fitBounds(bounds, FIT);
    // Re-frame only when the framed data changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey]);

  const hover = (feature) => {
    const key = hoverKey(feature);
    if (key === hovered.current) return;
    hovered.current = key;
    setOverFeature(Boolean(feature));
    onHover?.(feature);
  };
  const reportZoom = (zoom) => {
    const rounded = Math.round(zoom * 10) / 10;
    if (rounded === zoomShown.current) return;
    zoomShown.current = rounded;
    onZoom(rounded);
  };

  const left = camera.current?.boundsKey === boundsKey ? camera.current : null;
  const initialViewState = left
    ? { longitude: left.longitude, latitude: left.latitude, zoom: left.zoom }
    : bounds
      ? { bounds, fitBoundsOptions: FIT }
      : view;
  // A pointer where a click does something: over a feature, or anywhere on a
  // map whose click is not tied to features.
  const clickAnywhere = Boolean(onMapClick) && !interactiveLayerIds;

  return (
    <div ref={holderRef} className={`relative ${height} overflow-hidden rounded-lg border border-border bg-surface-inset`}>
      {near && (
        <MapGL
          ref={mapRef}
          initialViewState={initialViewState}
          mapStyle={dark ? BASEMAP_DARK : BASEMAP_LIGHT}
          interactiveLayerIds={interactiveLayerIds}
          cursor={overFeature || clickAnywhere ? "pointer" : "grab"}
          attributionControl={{ compact: true }}
          // A page of maps must not trap scrolling: the wheel and a one-finger
          // drag scroll the page, and zooming takes ctrl or cmd with the wheel
          // (which is also what a trackpad pinch sends), two fingers on a
          // touch screen, the buttons or a double click.
          cooperativeGestures
          onClick={onMapClick ? (event) => onMapClick(event.lngLat, event.features ?? []) : undefined}
          onMouseMove={interactiveLayerIds ? (event) => hover(event.features?.[0] ?? null) : undefined}
          onMouseLeave={interactiveLayerIds ? () => hover(null) : undefined}
          onMoveEnd={(event) => {
            const { longitude, latitude, zoom } = event.viewState;
            camera.current = { boundsKey, longitude, latitude, zoom };
          }}
          onZoom={onZoom ? (event) => reportZoom(event.viewState.zoom) : undefined}
          onLoad={onZoom ? (event) => reportZoom(event.target.getZoom()) : undefined}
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

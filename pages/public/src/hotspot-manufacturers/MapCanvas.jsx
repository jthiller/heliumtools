// The map itself: the basemap, the dots, the ring around a clicked spot, the
// hover tooltip, the zoom buttons and the basemap's credits. It owns the camera and the hover, so a pan,
// a zoom or a pointer move re-renders this component (or only its tooltip) and
// never the page around it. Docs: ./CLAUDE.md.
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import MapGL from "react-map-gl/maplibre";
import { DeckGL } from "@deck.gl/react";
import { MapView } from "@deck.gl/core";
import { ScatterplotLayer } from "@deck.gl/layers";
import "maplibre-gl/dist/maplibre-gl.css";
import { isTransitionFrame } from "../lib/mapZoom.js";
import { prefersReducedMotion } from "../lib/useReducedMotion.js";
import MapZoomControl from "../components/MapZoomControl.jsx";
import { COPY } from "./copy.js";
import { MAX_ZOOM, cameraForBounds, fitCamera, hexToRgb, minZoomFor, topHit } from "./data.js";
import { MapCredits, MapTooltip } from "./panels.jsx";
import { FADED, FADED_SCALE, RING_RGBA, STROKE_RGBA, dotRadius, dotStroke, ringRadius } from "./theme.js";

const BASEMAP_LIGHT = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
const BASEMAP_DARK = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
// `repeat` draws the dots on every copy of the world the basemap shows; without
// it they stop at the 180th meridian. The capture scripts use the view's id.
const VIEW = new MapView({ id: "default-view", repeat: true });
const CONTROLLER = { dragRotate: false, touchRotate: false, keyboard: true };
// The dots smooth their own edges in the fragment shader, so the canvas gets no
// multisampling, and nothing reads the canvas back.
const DEVICE_PROPS = { webgl: { antialias: false, preserveDrawingBuffer: false } };
/** How long (ms) the map must rest before the page hears of its camera. */
const SETTLE_MS = 150;
const TIP_GAP = 12;

/**
 * The tooltip beside the pointer. It holds its own state, so moving from one dot
 * to the next renders this and nothing else.
 */
const HoverTip = forwardRef(function HoverTip({ boxRef }, ref) {
  const [hover, setHover] = useState(null); // { row, color }
  const el = useRef(null);
  const at = useRef({ x: 0, y: 0 });
  // Through the DOM: only a change of manufacturer renders. Right of the pointer,
  // or left of it where that would cross the map's edge.
  const place = useCallback(() => {
    const tip = el.current;
    if (!tip) return;
    const { x, y } = at.current;
    const right = x + TIP_GAP;
    tip.style.left = `${right + tip.offsetWidth > (boxRef.current?.clientWidth ?? Infinity) ? x - TIP_GAP - tip.offsetWidth : right}px`;
    tip.style.top = `${Math.max(0, y - TIP_GAP)}px`;
  }, [boxRef]);
  useLayoutEffect(place, [hover, place]);
  useImperativeHandle(
    ref,
    () => ({
      show(row, color, x, y) {
        at.current = { x, y };
        place();
        setHover((prev) => (prev && prev.row === row && prev.color === color ? prev : { row, color }));
      },
      hide() {
        setHover(null);
      },
    }),
    [place],
  );
  if (!hover) return null;
  return <MapTooltip row={hover.row} color={hover.color} tooltipRef={el} initialPos={at.current} />;
});

const cameraOf = ({ longitude, latitude, zoom }) => ({ longitude, latitude, zoom });

/**
 * Props, all stable between filter changes: `drawables` (data.js drawable and
 * contextDrawable, back to front), `ring` ({ lng, lat } or null), `rows`,
 * `slotColors` (hex per slot), `isDark`, `isMobile`, `boxRef` (the element the
 * map fills), `readInsets()`, `initialCamera`, `onPick({ x, y, camera, size })`
 * for a click, `onSettle(camera)` once the map rests, and `onUserMove()` when the
 * user moves it. The ref exposes `fitBounds([west, south, east, north])`,
 * `setCamera(camera)`, `camera()`, `zoomBy(delta)` and `focus()`.
 */
const MapCanvas = forwardRef(function MapCanvas(
  { drawables, ring, rows, slotColors, isDark, isMobile, boxRef, readInsets, initialCamera, onPick, onSettle, onUserMove },
  ref,
) {
  const [viewState, setViewState] = useState(initialCamera);
  const wrapper = useRef(null);
  const tip = useRef(null);
  const pointer = useRef(null); // where the pointer last was over the map: { x, y }
  const overDot = useRef(false);
  // Read by handlers that outlive a render.
  const live = useRef(null);
  live.current = { drawables, viewState, rows, slotColors };

  const sizeOf = useCallback(() => ({ width: boxRef.current?.clientWidth || 1, height: boxRef.current?.clientHeight || 1 }), [boxRef]);

  // ---- camera ----
  // Every camera goes through data.js fitCamera, or the basemap would refuse it
  // and part from the dots. A transition's own frames are the exception: they lie
  // between two fitted cameras, and changing one would end the transition.
  const zoomGoal = useRef(null); // where the zoom buttons are taking the map, until it rests or something else moves it
  const moveTo = useCallback(
    (camera, duration) => {
      zoomGoal.current = null;
      setViewState({ ...fitCamera(camera, sizeOf()), transitionDuration: prefersReducedMotion() ? 0 : duration });
    },
    [sizeOf],
  );

  const handleViewStateChange = useCallback(
    (change) => {
      const { viewState: next, interactionState } = change;
      // The controller can still turn the map from the keyboard (a modifier and an
      // arrow). The page's measurements assume north up and no tilt.
      if (next.pitch || next.bearing) return;
      const byUser = interactionState?.isDragging || interactionState?.isZooming || interactionState?.isPanning;
      // deck.gl can leave those flags set through a button's own transition.
      if (byUser && !isTransitionFrame(change)) zoomGoal.current = null;
      if (interactionState?.inTransition) {
        setViewState(next);
        return;
      }
      if (interactionState?.isDragging) pointer.current = null; // it moves without telling onHover
      if (byUser) onUserMove();
      // deck.gl eases the keyboard's moves and a double-click's by itself.
      setViewState({ ...next, ...fitCamera(next, sizeOf()), ...(prefersReducedMotion() && { transitionDuration: 0 }) });
    },
    [onUserMove, sizeOf],
  );

  // A taller window needs a closer minimum zoom.
  const handleResize = useCallback(() => {
    zoomGoal.current = null;
    setViewState((prev) => fitCamera(prev, sizeOf()));
  }, [sizeOf]);

  // Quick clicks add up: each counts from where the last one is going, not from
  // the frame its transition happens to be on.
  const zoomBy = useCallback(
    (delta) => {
      const from = zoomGoal.current ?? cameraOf(live.current.viewState);
      const goal = cameraOf(fitCamera({ ...from, zoom: from.zoom + delta }, sizeOf()));
      onUserMove();
      moveTo(goal, 200);
      zoomGoal.current = goal;
    },
    [moveTo, onUserMove, sizeOf],
  );

  useImperativeHandle(
    ref,
    () => ({
      fitBounds: (bounds) => moveTo(cameraForBounds(bounds, sizeOf(), readInsets()), 600),
      setCamera: (camera) => moveTo(camera, 600),
      camera: () => cameraOf(live.current.viewState),
      zoomBy,
      focus: () => wrapper.current?.focus({ preventScroll: true }),
    }),
    [moveTo, readInsets, sizeOf, zoomBy],
  );

  // ---- hover ----
  // The page's own hit test over the scenes' arrays, not a deck.gl picking pass:
  // no layer is pickable, so a pointer move costs a loop over typed arrays
  // instead of a second render and a GPU readback.
  const hoverAt = useCallback(
    (x, y) => {
      const { drawables: list, viewState: view, rows: known, slotColors: colors } = live.current;
      const hit = topHit(list, { camera: cameraOf(view), size: sizeOf(), x, y });
      overDot.current = hit !== null;
      if (hit) {
        const slot = hit.drawable.scene.slot[hit.i];
        tip.current?.show(known[slot], colors[slot], x, y);
      } else tip.current?.hide();
    },
    [sizeOf],
  );

  // deck.gl calls this once per frame while the pointer moves over the map (not
  // during a drag), and with x = y = -1 when it leaves.
  const handleHover = useCallback(
    ({ x, y }) => {
      if (isMobile) return;
      if (!(x >= 0) || !(y >= 0)) {
        pointer.current = null;
        overDot.current = false;
        tip.current?.hide();
        return;
      }
      pointer.current = { x, y };
      hoverAt(x, y);
    },
    [hoverAt, isMobile],
  );

  // The dots changed under a resting pointer: look again, so the tooltip never
  // names a dot that is gone.
  useEffect(() => {
    if (pointer.current) hoverAt(pointer.current.x, pointer.current.y);
  }, [drawables, slotColors, hoverAt]);

  // While the map moves under a resting pointer there is no tooltip; once it
  // rests, the page hears of the camera and the dot now there is named.
  const { longitude, latitude, zoom } = viewState;
  useEffect(() => {
    overDot.current = false;
    tip.current?.hide();
    const timer = setTimeout(() => {
      zoomGoal.current = null;
      onSettle({ longitude, latitude, zoom });
      if (pointer.current) hoverAt(pointer.current.x, pointer.current.y);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [longitude, latitude, zoom, onSettle, hoverAt]);

  const handleClick = useCallback(
    ({ x, y }) => {
      if (x == null) return;
      onPick({ x, y, camera: cameraOf(live.current.viewState), size: sizeOf() });
    },
    [onPick, sizeOf],
  );

  const getCursor = useCallback(({ isDragging }) => (isDragging ? "grabbing" : overDot.current ? "pointer" : "grab"), []);

  // deck.gl makes its wrapper the focusable, keyboard-driven element, with an
  // inline `outline: none`. Name it, and show when the keyboard is on it.
  const handleLoad = useCallback(() => {
    const el = boxRef.current?.querySelector("#deckgl-wrapper");
    if (!el) return;
    wrapper.current = el;
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", COPY.mapLabel);
    el.classList.add("focus-visible:!outline", "focus-visible:!outline-[3px]", "focus-visible:!-outline-offset-[3px]", "focus-visible:!outline-accent");
  }, [boxRef]);

  // ---- layers ----
  // Every size is an attribute of 0 or 1 times a uniform, so a zoom uploads nothing.
  const theme = isDark ? "dark" : "light";
  const radius = dotRadius(zoom);
  const stroke = dotStroke(zoom);
  const layers = useMemo(() => {
    const out = drawables.map(
      ({ id, data, context }) =>
        new ScatterplotLayer({
          id: `dots-${id}`,
          data,
          radiusUnits: "pixels",
          radiusScale: context ? radius * FADED_SCALE : radius,
          ...(context
            ? { getFillColor: hexToRgb(FADED[theme]), stroked: false }
            : { stroked: stroke > 0, lineWidthUnits: "pixels", lineWidthScale: stroke, getLineColor: STROKE_RGBA[theme] }),
        }),
    );
    if (ring) {
      out.push(
        new ScatterplotLayer({
          id: "selection",
          data: [ring],
          getPosition: (d) => [d.lng, d.lat],
          getRadius: 1,
          radiusUnits: "pixels",
          radiusScale: ringRadius(zoom),
          filled: false,
          stroked: true,
          getLineWidth: 2,
          lineWidthUnits: "pixels",
          getLineColor: RING_RGBA[theme],
        }),
      );
    }
    return out;
  }, [drawables, ring, theme, radius, stroke, zoom]);

  const limits = useMemo(() => ({ ...viewState, minZoom: minZoomFor(sizeOf().height), maxZoom: MAX_ZOOM }), [viewState, sizeOf]);

  return (
    <>
      <DeckGL
        views={VIEW}
        viewState={limits}
        onViewStateChange={handleViewStateChange}
        onResize={handleResize}
        onLoad={handleLoad}
        layers={layers}
        onHover={handleHover}
        onClick={handleClick}
        controller={CONTROLLER}
        deviceProps={DEVICE_PROPS}
        getCursor={getCursor}
      >
        {/* Not interactive: deck.gl handles every gesture, and the basemap's own canvas would be a dead tab stop. */}
        <MapGL mapStyle={isDark ? BASEMAP_DARK : BASEMAP_LIGHT} interactive={false} attributionControl={false} />
      </DeckGL>
      {!isMobile && <HoverTip ref={tip} boxRef={boxRef} />}
      {/* Clear of a clicked spot's card at the right, and of a phone's sheet. */}
      <MapZoomControl
        onZoomIn={() => zoomBy(1)}
        onZoomOut={() => zoomBy(-1)}
        layout={isMobile ? "column" : "row"}
        touch={isMobile}
        className={isMobile ? "left-3 top-3" : "bottom-9 right-4"}
      />
      <MapCredits isMobile={isMobile} />
    </>
  );
});

export default memo(MapCanvas);

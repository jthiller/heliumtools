// The view state of a deck.gl map whose page keeps it in React state, with working
// zoom buttons. deck.gl owns such a map's camera, so MapLibre's NavigationControl
// does nothing there; the buttons are components/MapZoomControl.jsx.
import { useCallback, useRef, useState } from "react";
import { MAX_ZOOM, northUp, setByDeck, setByPage, zoomedBy } from "./mapZoom.js";
import { prefersReducedMotion } from "./useReducedMotion.js";

const EASE_MS = 200;
const easeMs = () => (prefersReducedMotion() ? 0 : EASE_MS);

/**
 * `initial`: the first view state, or a function returning it. `heightOf()`: the
 * map's height in px, read at each click. `maxZoom`: where the buttons stop; give
 * it only if the map's controller stops there too.
 *
 * Every function returned is stable, so none needs to re-run an effect.
 * - `viewState`, `onViewStateChange`: for <DeckGL>. A page with more to do on a
 *   user's move wraps the second and passes the whole argument on.
 * - `setViewState(next | (prev) => next)`: every camera the page sets itself, used
 *   as React's own setter is. The next click on a button starts from there.
 * - `zoomBy(delta)`: one click on a zoom button. Quick clicks add up: each counts
 *   from where the last is taking the map, not from the frame it is on. Only this
 *   clamps; cameras set by the page or the user are left as they are.
 * - `resetNorth()`: bearing and pitch back to 0.
 */
export default function useMapCamera(initial, { heightOf, maxZoom = MAX_ZOOM } = {}) {
  const [state, setState] = useState(() => ({ viewState: typeof initial === "function" ? initial() : initial, goal: null }));
  const options = useRef(null);
  options.current = { heightOf, maxZoom };

  const setViewState = useCallback((next) => setState((s) => setByPage(s, next)), []);
  const onViewStateChange = useCallback((change) => setState((s) => setByDeck(s, change)), []);
  const zoomBy = useCallback((delta) => {
    const { heightOf: measure, maxZoom: max } = options.current;
    const how = { height: measure?.() || 1, maxZoom: max, duration: easeMs() };
    setState((s) => zoomedBy(s, delta, how));
  }, []);
  const resetNorth = useCallback(() => {
    const how = { duration: easeMs() };
    setState((s) => northUp(s, how));
  }, []);

  return { viewState: state.viewState, setViewState, onViewStateChange, zoomBy, resetNorth };
}

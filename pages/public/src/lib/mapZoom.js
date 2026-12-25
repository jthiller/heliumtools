// The camera arithmetic behind a deck.gl map's zoom buttons, as pure functions.
// React wiring: useMapCamera.js. The buttons: components/MapZoomControl.jsx.

const TILE = 512; // px of the world at zoom 0, in deck.gl and MapLibre alike
/** deck.gl's own closest zoom, which the wheel and a pinch stop at. */
export const MAX_ZOOM = 20;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * `camera` ({ longitude, latitude, zoom }) zoomed by `delta` levels about its
 * center, on a map `height` px tall. It stops where deck.gl's controller stops a
 * gesture: at `maxZoom`, and where the world just fills the map's height, with the
 * center moved off a pole when the view would run past it. MapLibre holds the
 * basemap to the same edges, so a camera past them would part the dots from it.
 * A camera already past an end counts from that end, which is what the map draws.
 */
export function zoomCamera({ longitude, latitude, zoom }, delta, height, { maxZoom = MAX_ZOOM } = {}) {
  const min = Math.max(0, Math.log2(height / TILE));
  const next = clamp(clamp(zoom, min, maxZoom) + delta, min, maxZoom);
  const half = Math.min(0.5, height / (2 * TILE * 2 ** next)); // of the world's height
  const edge = (Math.atan(Math.sinh(Math.PI * (1 - 2 * half))) * 180) / Math.PI;
  return { longitude, latitude: clamp(latitude, -edge, edge), zoom: next };
}

// ---- what a map's buttons are doing ----
// State: { viewState, goal }. `viewState` is what deck.gl is given. `goal` is the
// camera the buttons are taking the map to, or null once anything else has moved
// it. The two live in one object so that no camera can be set without deciding
// what becomes of the goal.

const cameraOf = ({ longitude, latitude, zoom, bearing = 0, pitch = 0 }) => ({ longitude, latitude, zoom, bearing, pitch });
const sameCamera = (a, b) => Object.keys(a).every((key) => Math.abs(a[key] - b[key]) < 1e-9);

/** A camera set by the page (`next`, or an updater of the current view state). The buttons' goal is forgotten, unless the updater left the camera alone. */
export function setByPage(state, next) {
  const viewState = typeof next === "function" ? next(state.viewState) : next;
  return viewState === state.viewState ? state : { viewState, goal: null };
}

/**
 * Whether what deck.gl's `onViewStateChange` was called with is a frame of a
 * transition under way, rather than the user's own move. A gesture says how it is to
 * be eased (`transitionDuration`, 0 for at once) and a frame does not.
 * `interactionState`'s flags can't tell them apart: a double-click at the closest
 * zoom leaves `isZooming` set for the whole of the next transition.
 */
export const isTransitionFrame = ({ viewState, interactionState }) =>
  Boolean(interactionState?.inTransition) && viewState.transitionDuration === undefined;

/**
 * A camera from deck.gl's `onViewStateChange`, taken exactly as given: returns the
 * updater to hand to React. Only a frame of a transition leaves the goal standing.
 * Without an `interactionState` it is somebody placing the map, not a frame.
 * deck.gl goes on writing to that object once the call returns, so it is read here
 * and never inside the updater, which React may run later.
 */
export function setByDeck(change) {
  const { viewState } = change;
  const keep = isTransitionFrame(change);
  return (state) => ({ viewState, goal: keep ? state.goal : null });
}

// Ease to `goal`. The rest of the view state stays, less how some earlier move was
// to be eased: a double-click's interpolator would hold the wrong point still.
function easeTo(state, goal, duration) {
  // Already there, or on the way. A transition with nothing to do would never
  // start, and leave its duration behind for the page's next move to inherit.
  if (sameCamera(state.goal ?? cameraOf(state.viewState), goal)) return state;
  const rest = Object.fromEntries(Object.entries(state.viewState).filter(([key]) => !/^(on)?transition/i.test(key)));
  return { viewState: { ...rest, ...goal, transitionDuration: duration }, goal };
}

/** A click on a zoom button: `delta` levels on from where the last click is taking the map, or from where it is. */
export function zoomedBy(state, delta, { height, maxZoom, duration }) {
  const from = state.goal ?? cameraOf(state.viewState);
  return easeTo(state, { ...from, ...zoomCamera(from, delta, height, { maxZoom }) }, duration);
}

/** A click on "Reset north": upright and flat, the rest as it is or as a zoom button is making it. */
export function northUp(state, { duration }) {
  return easeTo(state, { ...(state.goal ?? cameraOf(state.viewState)), bearing: 0, pitch: 0 }, duration);
}

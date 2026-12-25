import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ZOOM, northUp, setByDeck, setByPage, zoomCamera, zoomedBy } from "./mapZoom.js";

test("a zoom button moves one level about the same center, and clicks add up", () => {
  const from = { longitude: 8, latitude: 48, zoom: 5.25 };
  assert.deepEqual(zoomCamera(from, 1, 860), { ...from, zoom: 6.25 });
  assert.deepEqual(zoomCamera(from, -1, 860), { ...from, zoom: 4.25 });
  let at = from;
  for (let i = 0; i < 4; i++) at = zoomCamera(at, 1, 860);
  assert.deepEqual(at, { ...from, zoom: 9.25 });
});

test("the zoom buttons stop at the map's ends, and clicks past one are not saved up", () => {
  const near = zoomCamera({ longitude: 8, latitude: 48, zoom: MAX_ZOOM - 0.5 }, 1, 860);
  assert.equal(near.zoom, MAX_ZOOM);
  assert.equal(zoomCamera(zoomCamera(near, 1, 860), -1, 860).zoom, MAX_ZOOM - 1);
  // Out: the world still fills the map's height, and never below zoom 0.
  assert.equal(zoomCamera({ longitude: 8, latitude: 0, zoom: 1.2 }, -1, 1024).zoom, 1);
  assert.equal(zoomCamera({ longitude: 8, latitude: 0, zoom: 0.4 }, -1, 300).zoom, 0);
});

test("zooming out near a pole keeps the map inside the world, as deck.gl's controller does", () => {
  const height = 860;
  const top = (c) => (0.5 - Math.asinh(Math.tan((c.latitude * Math.PI) / 180)) / (2 * Math.PI)) * 512 * 2 ** c.zoom - height / 2;
  const out = zoomCamera({ longitude: 8, latitude: 78, zoom: 3 }, -1, height);
  assert.equal(out.zoom, 2);
  assert.ok(out.latitude < 78);
  assert.ok(Math.abs(top(out)) < 1e-6);
  assert.equal(zoomCamera({ longitude: 8, latitude: -78, zoom: 3 }, -1, height).latitude, -out.latitude);
  assert.ok(Math.abs(zoomCamera({ longitude: 8, latitude: 78, zoom: 1 }, -3, height).latitude) < 1e-9);
});

test("a map's own closest zoom holds the buttons, and a camera past an end counts from that end", () => {
  const from = { longitude: 8, latitude: 48, zoom: 17.5 };
  assert.equal(zoomCamera(from, 1, 860, { maxZoom: 18 }).zoom, 18);
  assert.equal(zoomCamera({ ...from, zoom: 19 }, -1, 860, { maxZoom: 18 }).zoom, 17);
  // The page set zoom 0.5 on a map deck.gl draws no farther out than 1.
  assert.equal(zoomCamera({ longitude: 8, latitude: 0, zoom: 0.5 }, 1, 1024).zoom, 2);
});

// ---- the buttons' bookkeeping ----

const HOW = { height: 860, maxZoom: 20, duration: 200 };
const START = { longitude: 8, latitude: 48, zoom: 5, bearing: -24, pitch: 52 };
const at = (viewState) => ({ viewState, goal: null });
/** A frame of a transition, as deck.gl reports it: props of its own, and no transition fields. */
const frame = (viewState, interaction = {}) => ({
  viewState: { ...START, width: 900, height: 860, maxZoom: 20, ...viewState },
  interactionState: { inTransition: true, ...interaction },
});

test("quick clicks add up from the goal, not from the frame the map is on", () => {
  let s = zoomedBy(at(START), 1, HOW);
  assert.deepEqual(s.viewState, { ...START, zoom: 6, transitionDuration: 200 });
  s = setByDeck(s, frame({ zoom: 5.3 }));
  s = zoomedBy(s, 1, HOW);
  s = zoomedBy(s, 1, HOW); // no frame in between
  s = setByDeck(s, frame({ zoom: 6.1 }));
  s = zoomedBy(s, -1, HOW);
  assert.equal(s.viewState.zoom, 7);
  assert.deepEqual([s.viewState.bearing, s.viewState.pitch], [-24, 52]);
});

test("any move of the user's forgets the goal, in a transition or not", () => {
  const going = zoomedBy(at(START), 1, HOW);
  for (const by of ["isDragging", "isPanning", "isZooming", "isRotating"]) {
    const s = setByDeck(going, frame({ zoom: 5.4 }, { [by]: true }));
    assert.equal(zoomedBy(s, 1, HOW).viewState.zoom, 6.4, by);
  }
  const still = setByDeck(going, { viewState: { ...START, zoom: 5.4 }, interactionState: { inTransition: false } });
  assert.equal(zoomedBy(still, 1, HOW).viewState.zoom, 6.4);
});

test("a camera with no interaction state is set exactly as given", () => {
  const going = zoomedBy(at(START), 1, HOW);
  const view = { longitude: -70, latitude: 10, zoom: 12.5, bearing: 30, pitch: 45, transitionDuration: 0 };
  for (const change of [{ viewState: view }, { viewState: view, interactionState: {} }]) {
    const s = setByDeck(going, change);
    assert.equal(s.viewState, view);
    assert.equal(zoomedBy(s, 1, HOW).viewState.zoom, 13.5);
  }
});

test("the page's own move forgets the goal, while it runs and after", () => {
  const going = zoomedBy(zoomedBy(at(START), 1, HOW), 1, HOW);
  const flown = setByPage(going, (v) => ({ ...v, longitude: 2, latitude: 41, zoom: 14, transitionDuration: 800 }));
  assert.deepEqual(flown.viewState, { ...START, longitude: 2, latitude: 41, zoom: 14, transitionDuration: 800 });
  const during = zoomedBy(setByDeck(flown, frame({ longitude: 5, latitude: 45, zoom: 9 })), 1, HOW);
  assert.deepEqual([during.viewState.longitude, during.viewState.latitude, during.viewState.zoom, during.viewState.transitionDuration], [5, 45, 10, 200]);
  const after = zoomedBy(setByDeck(flown, frame({ longitude: 2, latitude: 41, zoom: 14 })), 1, HOW);
  assert.deepEqual([after.viewState.longitude, after.viewState.zoom], [2, 15]);
  // Handed an object rather than an updater.
  assert.deepEqual(setByPage(going, START), at(START));
});

test("an updater that leaves the camera alone changes nothing, the goal included", () => {
  const going = zoomedBy(at(START), 1, HOW);
  assert.equal(setByPage(going, (v) => v), going);
});

test("a click takes no easing over from an earlier move, and leaves none behind when there is nowhere to go", () => {
  const left = { ...START, position: [0, 0, 0], transitionDuration: 300, transitionInterpolator: {}, transitionEasing: () => 0, onTransitionEnd: () => {} };
  assert.deepEqual(zoomedBy(at(left), 1, HOW).viewState, { ...START, position: [0, 0, 0], zoom: 6, transitionDuration: 200 });
  const closest = at({ ...START, zoom: 20 });
  assert.equal(zoomedBy(closest, 1, HOW), closest);
  assert.equal(zoomedBy(closest, -1, HOW).viewState.zoom, 19);
});

test("north goes up without stopping a zoom, and a zoom goes on without stopping north", () => {
  let s = northUp(at(START), HOW);
  assert.deepEqual(s.viewState, { ...START, bearing: 0, pitch: 0, transitionDuration: 200 });
  s = zoomedBy(setByDeck(s, frame({ bearing: -10, pitch: 20 })), 1, HOW);
  assert.deepEqual([s.viewState.bearing, s.viewState.pitch, s.viewState.zoom], [0, 0, 6]);
  s = northUp(setByDeck(zoomedBy(at(START), 1, HOW), frame({ zoom: 5.2 })), HOW);
  assert.deepEqual([s.viewState.bearing, s.viewState.pitch, s.viewState.zoom], [0, 0, 6]);
  // A map that never named its bearing and pitch is upright already.
  const flat = at({ longitude: 8, latitude: 48, zoom: 5 });
  assert.equal(northUp(flat, HOW), flat);
});

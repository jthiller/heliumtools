// Hotspot Manufacturer Map: Europe's dots as the poster (the anchor), each in
// its manufacturer's color, running off the bottom and left edges. Laid over its
// top is the manufacturer list's first rows at dpr 3, whose swatches are the
// map's legend: a manufacturer with its Hotspots and share. The traffic card in
// the same section leans the other way.
// Schema: ./index.js.
import { TONES } from "./tones.js";

export default {
  tone: TONES.hotspot[7],
  prints: [
    { id: "map", src: { file: "map-europe.png", rect: { x: 200, y: 110, w: 640, h: 500 } }, out: 640, x: 44, y: 62, w: 98, r: 3, z: 1, q: 36 },
    { id: "makers", src: { file: "makers.png", rect: { x: 0, y: 0, w: 380, h: 120 } }, out: 620, x: 60, y: 26, w: 78, r: -3, z: 2 },
  ],
};

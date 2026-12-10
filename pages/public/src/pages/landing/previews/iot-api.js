// Helium IoT API — a request, its answer on a map, and the number it adds up to.
// The worked example's map lies at the back (London inside the dashed bounding
// box, one green dot per active Hotspot, the anchor); the "Hotspots in a hex"
// request line (Run, GET /v1/gateways/hex/…, 200 and its timing) is laid across
// its top, tilted the other way; the count that scan returns ("Active Hotspots
// in London", the card's number) sits on its lower right. On hover the request
// and the map fan apart while the count lifts and straightens. Schema: ./index.js.
import { TONES } from "./tones.js";

export default {
  tone: TONES.developers[1],
  prints: [
    { id: "map", src: { file: "area-map.png", rect: { x: 66, y: 24, w: 420, h: 326 } }, out: 520, q: 66, x: 49, y: 64, w: 88, r: -3, z: 1 },
    { id: "request", src: { file: "hex-request.png", rect: { x: 12, y: 80, w: 380, h: 70 } }, out: 560, x: 45, y: 19, w: 82, r: 2, z: 2 },
    { id: "count", src: { file: "area-figure.png", rect: { x: 8, y: 96, w: 300, h: 83 } }, out: 380, x: 67, y: 77, w: 56, r: -2.5, z: 3 },
  ],
};

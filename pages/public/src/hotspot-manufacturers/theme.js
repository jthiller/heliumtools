// Every color and dot measure of the manufacturer map, for both basemaps. Dots
// and swatches read the same entries, so a swatch is always its dot's exact color.
//
// The values were chosen together: data.test.js checks each against the land and
// water of both basemaps and against each other under color-vision deficiency.
// Changing one hex means passing those checks again.

/**
 * The manufacturers with a color of their own, by collection address: never by
 * rank, name or id, so a color can't move when the counts do. The order here
 * means nothing; rows are ordered by data.js.
 */
export const COLORED_MAKERS = [
  { collection: "3hCnRKCDDwjrjT9xSKnUf6wQW1k5CwiHwVs57Syh4LPc", light: "#3d6af0", dark: "#3a8ef8" }, // Bobcat: blue
  { collection: "ACe5VywkVxwcx32eUL5cwKjZ58xAbUhWYo6tx4MpfKsV", light: "#d35000", dark: "#fa8a12" }, // SenseCAP: orange
  { collection: "8ckXtbcXATAwk5kz4aMBaxWreyHZ26pHtLkNhzE9NPMz", light: "#006648", dark: "#2ac276" }, // CalChip Connect: deep green
  { collection: "FC2daoG1bnBPHGBypxPLb8hU8dtQdx7cYYsU9RR4eYmf", light: "#1a8c3a", dark: "#8afdd3" }, // RAKwireless: bright green / mint
  { collection: "4AXVcPkJ2ihztrJaYmaBPw6vZvQtnhog48us4gApwoh8", light: "#b43eb2", dark: "#ba58bf" }, // Nebra Ltd: magenta
  { collection: "Ds6X17RFTwg9DjPZgcg1FTCsrBpH42tqHpjrAzrUq3mq", light: "#6b4a00", dark: "#efd015" }, // Browan/MerryIoT: brown / yellow
  { collection: "9BE9a2QhgYcX14yvo7UJhR1p9uyxFTQckjtrCMpjmPoW", light: "#780627", dark: "#da4b51" }, // Heltec Automation: crimson
  { collection: "8pdh3u21xeH8ckcr6UJ8aUcUMQN3TxNao6REE4247B5d", light: "#430596", dark: "#caa9fc" }, // PantherX: violet
];

/** Every other manufacturer. */
export const OTHER = { light: "#747a82", dark: "#8b9097" };
/** No manufacturer on record. Fainter than OTHER on both maps, so darker on the dark one. */
export const UNKNOWN = { light: "#9aa1a9", dark: "#6a717a" };
/** Lent to other manufacturers while they are selected. Weaker apart than the eight: never promote one to a fixed color. */
export const ACCENTS = [
  { light: "#00789d", dark: "#8bddfd" }, // cyan
  { light: "#1c1917", dark: "#ffffff" }, // ink
  { light: "#c02070", dark: "#fe949c" }, // pink
  { light: "#6a45d0", dark: "#f172cd" }, // purple / pink
];
/** Dots (and swatches) left out of a selection. */
export const FADED = { light: "#c4cacd", dark: "#454d54" };
/** A faded dot's radius, as a share of a full one's. */
export const FADED_SCALE = 0.8;

// Dots are opaque: overlapping translucent colors would mix into hues no swatch has.
export const DOT_ALPHA = 255;
export const STROKE_RGBA = { light: [255, 255, 255, 255], dark: [14, 14, 14, 255] };
/** The ring around a clicked spot. */
export const RING_RGBA = { light: [28, 25, 23, 235], dark: [255, 255, 255, 235] };

// Sizes in CSS px by zoom: linear between stops, flat past the ends. The same
// for every dot, because size carries no data.
const RADIUS_STOPS = [[0, 1.4], [3, 1.75], [6, 2.5], [9, 3.75], [12, 5.5], [15, 8]];
const STROKE_STOPS = [[6, 0], [9, 0.75]]; // an outline at world zoom would cover the color

function alongStops(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, y1] = stops[i];
    if (x > x1) continue;
    const [x0, y0] = stops[i - 1];
    return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return stops[stops.length - 1][1];
}

export const dotRadius = (zoom) => alongStops(RADIUS_STOPS, zoom);
export const dotStroke = (zoom) => alongStops(STROKE_STOPS, zoom);
/** The clicked spot's ring: clear of the dot it circles at every zoom. */
export const ringRadius = (zoom) => Math.max(12, dotRadius(zoom) + 6);

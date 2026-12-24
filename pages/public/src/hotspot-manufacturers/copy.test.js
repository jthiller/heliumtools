import assert from "node:assert/strict";
import test from "node:test";
import { COPY } from "./copy.js";
import { makeBuild } from "./fixture.js";

const { index } = makeBuild();
const NEVER = /\b(best|top|leading|leader|winner|popular|worst|reliable|quality|smaller|market share|maker|online|gateway)\b|\u2014/i;

/** Every sentence, with values that reach each branch. */
function everySentence() {
  const said = [];
  const walk = (value) => {
    if (typeof value === "string") said.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(COPY);
  const { traffic } = index;
  for (const type of ["all", "full", "data-only"]) {
    for (const t of ["any", "delivered", "none"]) said.push(COPY.filters({ type, traffic: t }, traffic), COPY.filters({ type, traffic: t }, null));
  }
  for (const n of [0, 1, 1204]) {
    said.push(COPY.others(n), COPY.othersPicked(n), COPY.spotTitle(n), COPY.more(n));
    said.push(COPY.sheet.active(n), COPY.sheet.filtered(n), COPY.sheet.inView(n), COPY.sheet.picked("Nebra Ltd", n), COPY.sheet.manufacturers(n));
    for (const scope of ["network", "view"]) for (const filtered of [true, false]) said.push(COPY.scopeSentence({ scope, count: n, total: 5000, located: 9000, filtered }));
    said.push(COPY.row({ name: "Bobcat", count: n, share: "3.3%", networkShare: "4%" }), COPY.row({ name: "Bobcat", count: n, share: "3.3%", networkShare: null }));
  }
  said.push(COPY.day(index.day, true), COPY.day(index.day, false), COPY.coverage(index.totals).join(""), COPY.trafficWindow(traffic), COPY.spotDay(index.day));
  said.push(...COPY.aboutNotes(index), ...COPY.aboutNotes({ ...index, traffic: null }));
  said.push(COPY.spotNotes.difference(index.day), COPY.spotNotes.traffic());
  return said;
}

test("no sentence rates a manufacturer, calls one a maker, or uses an em dash", () => {
  for (const s of everySentence()) assert.doesNotMatch(s, NEVER, s);
});

test("a failed map claims whole-network counts only where it shows them", () => {
  assert.match(COPY.dotsFailed, /counts below/);
  assert.doesNotMatch(COPY.dotsFailedFiltered, /counts below|whole network/);
});

test("counts of one are singular and larger ones have separators", () => {
  assert.equal(COPY.spotTitle(1), "1 Hotspot here");
  assert.equal(COPY.spotTitle(2579), "2,579 Hotspots here");
  assert.equal(COPY.others(1), "1 other manufacturer");
  assert.equal(COPY.scopeSentence({ scope: "network", count: 1, total: 1, located: 1, filtered: false }), "1 Hotspot on the map.");
  assert.equal(COPY.scopeSentence({ scope: "view", count: 1, total: 1000, located: 1000, filtered: false }), "1 Hotspot in view, 0.1% of the map's 1,000.");
});

test("the scope sentence explains an empty map before an empty view", () => {
  const sentence = (over) => COPY.scopeSentence({ scope: "view", count: 0, total: 10, located: 20, filtered: true, ...over });
  assert.equal(sentence(), "No Hotspots in view. Move or zoom the map.");
  assert.equal(sentence({ total: 0 }), "No Hotspots match the filters.");
  assert.equal(sentence({ scope: "network", count: 10 }), "10 of 20 Hotspots match the filters.");
});

test("the notes account for every active Hotspot and leave out what is zero", () => {
  const { totals } = index;
  assert.equal(totals.located + totals.unlocated + totals.nullIsland + totals.noRecord, totals.active);
  const notes = COPY.aboutNotes(index);
  assert.ok(notes.some((n) => n.startsWith("1 active Hotspot has no asserted location")));
  assert.ok(notes.some((n) => n.startsWith("2 active Hotspots have no matching on-chain record")));
  const none = COPY.aboutNotes({
    ...index,
    totals: { ...totals, unlocated: 0, nullIsland: 0, noRecord: 0 },
    unresolved: { ...index.unresolved, located: 0 },
  });
  assert.equal(none.length, notes.length - 3);
  assert.ok(none.includes("Every Hotspot on the map has a manufacturer on record."));
});

test("a Hotspot's line says what the chain has, and what it hasn't", () => {
  const line = (gainDbi, elevationM, dataOnly = false) => COPY.spotDetail({ dataOnly, gainDbi, elevationM }).replaceAll("\u00a0", "_");
  assert.equal(line(4, 4), "Full Hotspot. Antenna 4_dBi, 4_m");
  assert.equal(line(1.2, 0, true), "Data-only Hotspot. Antenna 1.2_dBi, 0_m (chain default)");
  assert.equal(line(null, 4), "Full Hotspot. Antenna gain not recorded, 4_m");
  assert.equal(line(4, null), "Full Hotspot. Antenna 4_dBi, height not recorded");
  assert.equal(line(null, null), "Full Hotspot. Antenna not recorded");
});

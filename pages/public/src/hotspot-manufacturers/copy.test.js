import assert from "node:assert/strict";
import test from "node:test";
import { COPY } from "./copy.js";
import { buildRows } from "./data.js";
import { MAKERS, makeBuild } from "./fixture.js";

const { index } = makeBuild();
const notesOf = (from) => COPY.aboutNotes(from, buildRows(from));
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
  said.push(...notesOf(index), ...notesOf({ ...index, traffic: null }));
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
  const notes = notesOf(index);
  assert.ok(notes.some((n) => n.startsWith("1 active Hotspot has no asserted location")));
  assert.ok(notes.some((n) => n.startsWith("2 active Hotspots have no matching on-chain record")));
  const none = notesOf({
    ...index,
    totals: { ...totals, unlocated: 0, nullIsland: 0, noRecord: 0 },
    unresolved: { ...index.unresolved, located: 0 },
  });
  assert.equal(none.length, notes.length - 3);
  assert.ok(none.includes("Every Hotspot on the map has a manufacturer on record."));
});

test("the notes say what each manufacturer with several collections includes, by count", () => {
  const RAK = "RAKwireless includes the CalChip Connect collection: 10,979 of its 20,925 Hotspots on the map. CalChip Connect was a distributor of RAKwireless Hotspots.";
  const HELIUM = "Helium Inc includes the Migrated Helium Hotspot collection: 785 of its 852 Hotspots on the map.";
  const REST = "Other names are the collections' names on chain, and no other collections are counted together, so related companies can have separate rows.";
  const located = { 3: 10979, 4: 9946, 17: 67, 20: 785, 40: 12 };
  const counts = (id) => ({ active: located[id], located: located[id], dataOnly: 0, withTraffic: 0 });
  const mntd = { id: 40, collection: "x", name: "MNTD" };
  const listing = (...ids) => ({ ...index, makers: [...MAKERS, mntd].filter((m) => ids.includes(m.id)).map((m) => ({ ...m, ...counts(m.id) })) });
  const said = (...ids) => notesOf(listing(...ids)).filter((n) => /^\S+( \S+)? includes the |^Other names/.test(n));
  assert.deepEqual(said(3, 4, 17, 20), [RAK, HELIUM, REST], "as on Dec 23, 2026");
  assert.deepEqual(said(4, 17, 20), [HELIUM, REST]);
  assert.deepEqual(said(3, 17), [REST], "nothing to split when only one collection is there");
  assert.deepEqual(said(3, 4, 40)[0], RAK.replace("20,925", "20,937").replace("map. ", "map. It also includes the MNTD collection: 12 of the 20,937. "));
  assert.deepEqual(said(4, 40)[0], "RAKwireless includes the MNTD collection: 12 of its 9,958 Hotspots on the map.", "and nothing about a distributor that isn't there");
});

test("the help names an MNTD collection once there is one", () => {
  const helpFor = (...more) => {
    const from = { ...index, makers: [...index.makers, ...more.map((m) => ({ active: 2, located: 2, dataOnly: 0, withTraffic: 0, ...m }))] };
    const said = COPY.help(buildRows(from));
    assert.ok(notesOf(from).includes(said), "the notes say the same");
    return said;
  };
  const today = helpFor();
  assert.match(today, /Two collections are counted with the manufacturer behind them: CalChip Connect, .* and Migrated Helium Hotspot with Helium Inc\./);
  assert.doesNotMatch(today, /MNTD/);
  assert.equal(helpFor({ id: 41, collection: "y", name: "Mountaineer" }), today);
  const later = helpFor({ id: 40, collection: "x", name: "MNTD" });
  assert.match(later, /Some collections are counted .* and MNTD with RAKwireless, and Migrated Helium Hotspot with Helium Inc\./);
  assert.doesNotMatch(later, /Two collections/);
  assert.doesNotMatch(later, NEVER);
});

test("a row and a clicked Hotspot name the collections they include", () => {
  assert.equal(COPY.foldedIn(["CalChip Connect"]), "with CalChip Connect");
  assert.equal(COPY.foldedIn(["CalChip Connect", "MNTD"]), "with CalChip Connect and MNTD");
  assert.equal(COPY.foldedIn(["A", "B", "C"]), "with A, B and C");
  assert.equal(COPY.spotManufacturer("RAKwireless", "CalChip Connect"), "RAKwireless (CalChip Connect collection)");
  assert.equal(COPY.spotManufacturer("RAKwireless", undefined), "RAKwireless");
});

test("a Hotspot's line says what the chain has, and what it hasn't", () => {
  const line = (gainDbi, elevationM, dataOnly = false) => COPY.spotDetail({ dataOnly, gainDbi, elevationM }).replaceAll("\u00a0", "_");
  assert.equal(line(4, 4), "Full Hotspot. Antenna 4_dBi, 4_m");
  assert.equal(line(1.2, 0, true), "Data-only Hotspot. Antenna 1.2_dBi, 0_m (chain default)");
  assert.equal(line(null, 4), "Full Hotspot. Antenna gain not recorded, 4_m");
  assert.equal(line(4, null), "Full Hotspot. Antenna 4_dBi, height not recorded");
  assert.equal(line(null, null), "Full Hotspot. Antenna not recorded");
});

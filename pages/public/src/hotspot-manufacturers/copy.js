// Every sentence the manufacturer map shows. Counts arrive as numbers and are
// written here, with their singular forms, so no component builds a phrase.
import { fmtCount, fmtDay, fmtShare } from "./data.js";

const NBSP = "\u00a0";
const longDay = (day) => fmtDay(day, { year: true });
const hotspots = (n) => `${fmtCount(n)} ${n === 1 ? "Hotspot" : "Hotspots"}`;
const FILTER_TYPES = { all: "Full and data-only", full: "Full only", "data-only": "Data-only" };
/** What a manufacturer is here. The second is for an index with a collection folded in by name (FOLDS' alsoNamed), so today an MNTD one. */
const HELP =
  "Here, a Hotspot's manufacturer comes from the on-chain collection it was issued into. Two collections are counted with the manufacturer behind them: CalChip Connect, a distributor of RAKwireless Hotspots, with RAKwireless, and Migrated Helium Hotspot with Helium Inc. Any other collection is listed under its own name, which can be a company, a distributor or a program.";
const HELP_WITH_MNTD =
  "Here, a Hotspot's manufacturer comes from the on-chain collection it was issued into. Some collections are counted with the manufacturer behind them: CalChip Connect, a distributor of RAKwireless Hotspots, and MNTD with RAKwireless, and Migrated Helium Hotspot with Helium Inc. Any other collection is listed under its own name, which can be a company, a distributor or a program.";
const help = (rows) => (rows.some((r) => r.foldedIn.some((m) => m.byName)) ? HELP_WITH_MNTD : HELP);

/** What a row that covers several collections includes, or null for one that doesn't. */
const foldNote = ({ name, located, members, foldedIn }) => {
  if (members.length < 2) return null;
  const counts = foldedIn.map((m, i) =>
    i === 0
      ? `${name} includes the ${m.name} collection: ${fmtCount(m.located)} of its ${hotspots(located)} on the map.`
      : `It also includes the ${m.name} collection: ${fmtCount(m.located)} of the ${fmtCount(located)}.`,
  );
  return [...counts, ...foldedIn.map((m) => m.about)].filter(Boolean).join(" ");
};

export const COPY = {
  title: "Hotspot Manufacturers",
  subtitle: "Active LoRaWAN Hotspots on Helium, one dot each, colored by manufacturer.",
  definition: "Active means the Hotspot connected to a Helium packet router during that UTC day. It is not a live status.",
  day: (day, stale) => `Connected on ${longDay(day)} (UTC). ${stale ? "No newer day has been published yet." : "Updated daily."}`,
  /** In parts: the numbers are set apart from the words. */
  coverage: ({ active, located }) =>
    located === active ? ["All ", active, " active Hotspots are on the map."] : [located, " of ", active, " active Hotspots are on the map."],

  showFilters: "Show filters",
  hideFilters: "Hide filters",
  reset: "Reset",
  type: "Type",
  types: { all: "All", full: "Full", "data-only": "Data-only" },
  traffic: "Traffic",
  traffics: { any: "Any", delivered: "Delivered packets", none: "None" },
  trafficWindow: ({ windowDays, dataThrough }) => `Last ${windowDays} days, through ${longDay(dataThrough)}`,
  /** The filters in words. `trafficData` is the index's `traffic`; without it only the type is named. */
  filters: ({ type, traffic }, trafficData) => {
    if (!trafficData) return `${FILTER_TYPES[type]}.`;
    if (traffic === "any") return `${FILTER_TYPES[type]}, any traffic.`;
    return `${FILTER_TYPES[type]}, ${traffic === "delivered" ? "delivered" : "no"} packets in the last ${trafficData.windowDays} days.`;
  },

  manufacturers: "Manufacturers",
  helpTrigger: "What is a manufacturer?",
  /** `rows` is buildRows(index). */
  help,
  scope: "Count Hotspots in",
  scopes: { network: "Network", view: "In view" },
  /** The line above the share bar. `total` is every dot that passes the filters, `located` every dot. */
  scopeSentence: ({ scope, count, total, located, filtered }) => {
    if (total === 0) return "No Hotspots match the filters.";
    if (scope === "view") {
      if (count === 0) return "No Hotspots in view. Move or zoom the map.";
      return `${hotspots(count)} in view, ${fmtShare(count, total)} of the map's ${fmtCount(total)}.`;
    }
    return filtered ? `${fmtCount(total)} of ${fmtCount(located)} Hotspots match the filters.` : `${hotspots(total)} on the map.`;
  },
  shareBar: (parts) => `Share of Hotspots by manufacturer: ${parts.map(({ name, share }) => `${name} ${share}`).join(", ")}`,
  search: "Search manufacturers",
  searchEmpty: (query) => `No manufacturer matches \u201c${query}\u201d.`,
  others: (n) => `${fmtCount(n)} other ${n === 1 ? "manufacturer" : "manufacturers"}`,
  othersPicked: (k) => `, ${fmtCount(k)} selected`,
  showOthers: "Show other manufacturers",
  hideOthers: "Hide other manufacturers",
  networkShare: (share) => `network ${share}`,
  /** After a manufacturer's name, the collections counted in it besides its own: "with CalChip Connect". */
  foldedIn: (names) => `with ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ` : ""}${names.at(-1)}`,
  /** A row as one sentence, for a screen reader. */
  row: ({ name, count, share, networkShare }) => {
    if (count === null) return name;
    if (networkShare === null) return `${name}, ${hotspots(count)}, ${share}`;
    return `${name}, ${hotspots(count)} in view, ${share}, ${networkShare} across the network`;
  },
  unknownCount: "\u2026",
  showAll: "Show all",
  fitMap: "Fit map",

  about: "About this data",
  /** The notes, less those whose count is zero. `rows` is buildRows(index). The last one's source is linked by the component. */
  aboutNotes: (index, rows) => {
    const { active, located, unlocated, nullIsland, noRecord } = index.totals;
    const unknown = index.unresolved.located;
    const one = (n, singular, plural) => (n === 0 ? null : n === 1 ? singular : `${fmtCount(n)} ${plural}`);
    return [
      `Each dot is one Hotspot that connected to a Helium packet router on ${longDay(index.day)} (UTC), at the location its owner asserted on chain. The dot's size has no meaning.`,
      `${hotspots(located)} ${located === 1 ? "is" : "are"} drawn. ${fmtCount(active)} ${active === 1 ? "was" : "were"} active that day.`,
      one(unlocated, "1 active Hotspot has no asserted location, so it has no dot.", "active Hotspots have no asserted location, so they have no dot."),
      one(nullIsland, "1 active Hotspot is asserted at latitude 0, longitude 0, and is not drawn.", "active Hotspots are asserted at latitude 0, longitude 0, and are not drawn."),
      one(
        noRecord,
        "1 active Hotspot has no matching on-chain record, so its location and manufacturer are not known.",
        "active Hotspots have no matching on-chain record, so their location and manufacturer are not known.",
      ),
      one(
        unknown,
        "1 Hotspot on the map has no manufacturer on record and is listed as Unknown.",
        "Hotspots on the map have no manufacturer on record and are listed as Unknown.",
      ) ?? "Every Hotspot on the map has a manufacturer on record.",
      help(rows),
      ...rows.map(foldNote),
      "Other names are the collections' names on chain, and no other collections are counted together, so related companies can have separate rows.",
      "Data-only in the list is an on-chain collection. The Type filter uses each Hotspot's own record, so the two counts can differ.",
      index.traffic
        ? `The Traffic filter covers the ${index.traffic.windowDays} days through ${longDay(index.traffic.dataThrough)} (UTC). Delivered means at least one packet reached a network operator.`
        : "Traffic data is not available for this day, so the Traffic filter is hidden.",
      "Hotspots can overlap on the map. Click a spot to see how many are there.",
    ].filter(Boolean);
  },
  source: { before: "Source: ", link: "Helium IoT API", after: " (api-iot.heliumtools.org), updated daily." },

  spotTitle: (n) => `${hotspots(n)} here`,
  spotDay: (day) => `Active on ${longDay(day)}`,
  spotFar: "Zoom in to list them.",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  spotLoading: "Loading names",
  spotFailed: "The names did not load.",
  spotPartlyFailed: "Some names did not load.",
  /** The line under a list that can't be squared with the day's file, by spotNote's reason. */
  spotNotes: {
    difference: (day) => `This list is live and the map is from ${longDay(day)}, so they can differ.`,
    traffic: () => "This list includes Hotspots with and without traffic.",
  },
  /** A Hotspot's manufacturer, with its own collection when that is one folded into the manufacturer's row. */
  spotManufacturer: (name, collection) => (collection ? `${name} (${collection} collection)` : name),
  /** "Full Hotspot. Antenna 4 dBi, 4 m" */
  spotDetail: ({ dataOnly, gainDbi, elevationM }) => {
    const kind = dataOnly ? "Data-only Hotspot." : "Full Hotspot.";
    const gain = gainDbi === null ? null : `${gainDbi}${NBSP}dBi`;
    const height = elevationM === null ? null : elevationM === 0 ? `0${NBSP}m (chain default)` : `${elevationM}${NBSP}m`;
    if (!gain && !height) return `${kind} Antenna not recorded`;
    if (!gain) return `${kind} Antenna gain not recorded, ${height}`;
    return `${kind} Antenna ${gain}, ${height ?? "height not recorded"}`;
  },
  explorer: "Helium World",
  more: (n) => `and ${fmtCount(n)} more`,
  close: "Close",
  backToManufacturers: "Manufacturers",

  loadingIndex: "Loading the latest day",
  loadingDots: "Loading Hotspots",
  unpublished: "No data has been published yet. Check back later.",
  indexFailed: "The Hotspot data did not load. Check your connection and try again.",
  dotsFailed: "The map data did not load. The counts below cover the whole network.",
  /** With a type or traffic filter set, which only the dots can be counted by. */
  dotsFailedFiltered: "The map data did not load, so the Hotspots that match the filters can't be counted.",
  outdated: "This page is out of date. Reload it to see the latest data.",
  reload: "Reload",
  tryAgain: "Try again",

  sheet: {
    failed: "Map data did not load",
    unpublished: "No data has been published yet.",
    active: (n) => `${fmtCount(n)} active ${n === 1 ? "Hotspot" : "Hotspots"}`,
    filtered: (n) => `${hotspots(n)} ${n === 1 ? "matches" : "match"} the filters`,
    inView: (n) => `${hotspots(n)} in view`,
    picked: (name, n) => `${name}, ${hotspots(n)}`,
    manufacturers: (n) => `${fmtCount(n)} manufacturers`,
    details: "Details",
    expand: "Expand panel",
    collapse: "Collapse panel",
  },
  mapLabel: "Map of active Hotspots by manufacturer",
  /** The basemap's credits, as its style asks for them. */
  credits: [
    { before: "\u00a9 ", link: "OpenStreetMap", href: "https://www.openstreetmap.org/copyright", after: " contributors" },
    { before: "\u00a9 ", link: "CARTO", href: "https://carto.com/about-carto/", after: "" },
  ],
};

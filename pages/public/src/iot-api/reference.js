import { IOT_STATUS_API_BASE } from "../lib/iotStatusApi.js";

// The Helium IoT API reference, as plain data: rendered by IotApiDocs.jsx and
// returned to agents by the page's `get-iot-api-reference` WebMCP tool, so the
// page and the tool can never describe two different APIs. No React.
//
// The service is helium-iot-service (a private repo); its docs/API.md is the
// source this file is kept true to. Every sample on the page is a real call,
// so a claim here that the live API contradicts shows up on the page itself.
//
// Copy rules (the site's): the API says "gateways", prose says Hotspots. No em
// dashes.

/** The one host: the same constant the site's own client of this API uses. */
export const IOT_API_BASE = IOT_STATUS_API_BASE;

// Defaults for the samples. Central London, chosen because the question this
// page most often answers is "which Hotspots are active in this area".
export const SAMPLE = {
  name: "happy stone",
  address: "11mAcURPvyJjaXxWQAPKCYdBf4z58iX4XECPiqUV4feEFYuAG8E",
  hexRes7: "87195da49ffffff",
  hexRes8: "88195da49bfffff",
  oui: "3000",
  ouiDaily: "691",
  center: { lng: -0.1278, lat: 51.5074 },
};

/** The shape every Hotspot-returning endpoint shares. */
const GATEWAY_FIELDS = [
  ["address", "string", "The Hotspot's public key (base58). The id every other endpoint takes."],
  ["name", "string", "Its three-word animal name, title case."],
  ["capabilities", "object", "iot and fullHotspot booleans."],
  ["status", "0 or 1", "0 is active: the Hotspot connected to the Helium Packet Router during the most recent reported day. 1 is inactive."],
  ["statusString", "string", '"active" or "inactive". Mirrors status.'],
  ["recent", "object", "Always {}. Kept for backward compatibility."],
  [
    "location",
    "object, optional",
    "hex (the asserted H3 res-12 cell, 15 lowercase hex characters), lat and lng. Left out entirely when the Hotspot has no asserted location, so do not require the key.",
  ],
  [
    "antenna",
    "object or null",
    "The antenna as the Hotspot's owner asserted it on chain. The key is always present. null when the service has not read it at the Hotspot's current location, and always null for a Hotspot with no location.",
  ],
  ["antenna.gainDbi", "number or null", "Asserted antenna gain in dBi, to one decimal. null when the chain holds no value."],
  [
    "antenna.elevationM",
    "number or null",
    "Asserted antenna height above the ground in whole metres, not altitude above sea level. null when the chain holds no value.",
  ],
  ["antenna.readAt", "string", "When the service last read the antenna from chain (ISO 8601)."],
  [
    "maker",
    "object or null",
    "The Hotspot's maker: the company that issued it on chain, identified by the NFT collection it was minted into. Always present once the service carries makers (new in December 2026); read a missing key as null. null when the Hotspot has no resolved maker: not read yet, or read and found no IoT info account or no (verified) collection. Also null on a transient read failure, and that response is sent no-store; a null with the normal caching is the real answer.",
  ],
  ["maker.id", "number", "The service's own number for the maker: the id the traffic index's makers[] and the GeoJSON's maker use. Append-only, never renumbered or reused."],
  ["maker.name", "string or null", 'The collection\'s on-chain name, as it is ("DATAONLY" for data-only Hotspots, which are issued without a maker). null only in the rare case the service has not read the collection\'s name yet.'],
  ["maker.collection", "string", "The collection's mint address (base58)."],
];

const UNPUBLISHED_TILES =
  "The TileJSON answers 404 and tiles 204 while the layer is unpublished (before its first build, or after a rollback). Read that as layer unavailable.";

export const GROUPS = [
  {
    id: "hotspots",
    title: "Hotspots",
    blurb: "Find Hotspots by name, by public key, or by where they are.",
    endpoints: [
      {
        id: "search",
        path: "/v1/gateways",
        title: "Search by name",
        use: "Find Hotspots by their three-word name.",
        params: [{ name: "name", in: "query", default: SAMPLE.name, hint: "Up to three words" }],
        notes: [
          "Each word is spell-corrected, so a near miss still matches. Up to three words are read.",
          "Returns at most 20 Hotspots, best match first, then active ones first.",
          "An empty or unmatchable query answers 200 with []. It is never an error.",
        ],
        returns: "An array of Hotspot objects.",
        fields: GATEWAY_FIELDS,
        visual: "hotspotList",
      },
      {
        id: "gateway",
        answers: { 404: "No Hotspot has this address, or the address is malformed." },
        path: "/v1/gateways/{address}",
        title: "One Hotspot",
        use: "Look up a single Hotspot by its public key: where it is, what antenna it asserts, whether it is active, and how much LoRaWAN traffic it delivered.",
        params: [{ name: "address", in: "path", default: SAMPLE.address, hint: "Base58 public key", wide: true }],
        notes: [
          "status 0 means the Hotspot connected during the most recent reported day. It is not an online-right-now flag: the source lands once per UTC day.",
          "dataThrough is the newest timestamp in that daily feed (ISO 8601). A Hotspot created after it has not been reported on yet, so treat it as still setting up, not inactive. It can be null when the freshness record is unavailable.",
          "utilization is null while the LoRaWAN traffic layer is unpublished, and null on a transient read failure (that response is sent no-store, so a retry gets the real block). A Hotspot that delivered nothing gets zeros, which is a different answer.",
          "antenna is an assertion, not a measurement: the Hotspot's owner set the gain and height on chain and nothing verifies them. elevationM 0 is the default, so it means not stated at least as often as on the ground. The values are as asserted. The modeled coverage layer clamps them to 1.0 to 15.0 dBi and 0 to 50 m before it uses them.",
          "A move sets antenna back to null until the service reads it again, normally within minutes, so a response does not pair a new location with the previous site's antenna. A change of gain or height alone can take up to 7 days to appear: check antenna.readAt.",
          "404 for an unknown or malformed address (base58, 40 to 60 characters).",
          "This is the one endpoint built for a request per row, such as a table of a wallet's Hotspots.",
        ],
        returns: "The Hotspot object, plus dataThrough and utilization.",
        fields: [
          ...GATEWAY_FIELDS,
          ["dataThrough", "string or null", "Newest timestamp in the daily connectivity feed. The end of the 24 hour window status describes."],
          ["utilization", "object or null", "Delivered LoRaWAN uplinks over the trailing 30 days."],
          ["utilization.packets30d", "number", "Uplinks delivered over the 30 days ending utilization.dataThrough, all operators."],
          ["utilization.ouiCount", "number", "How many distinct operators (OUIs) it delivered for."],
          ["utilization.ouis", "number[]", "Those OUI ids, ascending. Numbers only, no organisation names."],
          ["utilization.dataThrough", "string", "The data day (YYYY-MM-DD) the 30 day window ends on. A different field and format from the one above."],
        ],
        visual: "hotspotCard",
      },
      {
        id: "hex",
        path: "/v1/gateways/hex/{h3Index}",
        title: "Hotspots in a hex",
        use: "List every Hotspot inside an H3 cell. This is the way to ask for the Hotspots in an area.",
        params: [{ name: "h3Index", in: "path", default: SAMPLE.hexRes7, hint: "Any H3 cell" }],
        notes: [
          "Takes a cell of any resolution, in either case. Resolution 12 or coarser returns everything inside it; 13 to 15 is read as its resolution 12 parent.",
          "At most 1,000 Hotspots, active ones first. If a response has 1,000 rows and the last one is still active, the cell holds more: ask for its children instead.",
          "An invalid or empty cell answers 200 with [].",
          "Every Hotspot carries its antenna block, so an area's asserted gains and heights come with its locations, with no request per Hotspot.",
          "To cover a city or a country, tile it with coarse cells and call this once per cell. The worked example below does exactly that.",
        ],
        returns: "An array of Hotspot objects.",
        fields: GATEWAY_FIELDS,
        visual: "hexList",
      },
      {
        id: "makers-map",
        answers: {
          404: "No manufacturer map is published right now.",
          503: "The service can't tell right now whether a map is published. Try again.",
        },
        path: "/v1/iot/makers/map",
        title: "Active Hotspots by manufacturer",
        use: "One day's active Hotspots counted per manufacturer, and the file that places every one of them on a map.",
        params: [],
        notes: [
          "day is the UTC day the connections happened on. A Hotspot is counted when it connected to a Helium packet router during that day.",
          "Updated about daily. Usually two builds land each night: one when the day's connectivity feed arrives, one when the LoRaWAN traffic build publishes. Both can describe the same day, so tell builds apart by buildId, not by day.",
          "A manufacturer is a maker: the on-chain collection a Hotspot was issued into. That can be the company that built it, a distributor or a program.",
          "known = located + nullIsland + unlocated. The active counts over makers[] plus unresolved add up to known, and the located counts add up to totals.located, which is also the number of records in the files.",
          "dataOnly and withTraffic count among the located Hotspots, so they match the flags in the file.",
          "traffic is null when the day's traffic could not be matched exactly. Every withTraffic is then null, and no record carries the traffic flag.",
          "Load the files named in files.active, all of them. There is one today and there can be more. A file's content never changes, so it can be cached for good, and it answers 304 to If-None-Match. A replaced build's files are removed after a while and then answer 404: read this index again, bypassing caches, and use the new URL.",
          "A file is binary, served gzip-compressed, little-endian once decompressed: the four bytes HMM1, a 32-bit record count N, then longitude (4N bytes), latitude (4N bytes), maker id (2N bytes) and flags (N bytes). That is 8 + 11N bytes.",
          "Longitude and latitude are degrees times 100,000 as 32-bit integers, each stored as the difference from the record before (wrapping at 32 bits) and split into byte planes: the N lowest bytes first, then the N next, up to the N highest. Maker ids are 16-bit in two byte planes, not differences, and 0 means no maker on record.",
          "In flags, bit 0 is a data-only Hotspot and bit 1 one that delivered packets in the traffic window. Ignore the other bits.",
          "Records carry no address or name. They are sorted by H3 resolution 12 cell, then by address, and a coordinate is its cell's center: latLngToCell(lat, lng, 12) gives the cell back, and /v1/gateways/hex/{h3Index} lists the Hotspots in it. This holds for locations asserted at resolution 12, which is how they are asserted. A coarser one is still drawn at its stored coordinates, but the cell computed from them is not the asserted one.",
        ],
        returns: "An object.",
        fields: [
          ["format", "number", "The version of the index and file layout described here: 1. Stop on any other."],
          ["buildId / builtAt", "string", "The build's id, and when it was made (ISO 8601)."],
          ["day", "string", "The UTC day (YYYY-MM-DD) the Hotspots connected on."],
          ["livenessDataThrough", "string", "The newest timestamp in the connectivity feed the build read: the end of that day."],
          ["traffic", "object or null", "dataThrough and windowDays of the traffic window behind withTraffic. dataThrough can trail day in the first hours of a UTC day."],
          ["totals.active", "number", "Hotspots active that day."],
          ["totals.known / noRecord", "number", "Of those, how many the service has an on-chain record for, and how many it does not."],
          ["totals.located", "number", "Known Hotspots with an asserted location: one record each in the files."],
          ["totals.nullIsland / unlocated", "number", "Known Hotspots asserted at latitude 0, longitude 0, and those with no asserted location. Neither is in the files."],
          ["totals.dataOnly / withTraffic", "number", "Located Hotspots that are data-only, and that delivered packets in the traffic window (null without traffic)."],
          ["makers[]", "array", "One row per maker, most active first: id, collection, name, active, located, dataOnly and withTraffic. name is null until the service has read the collection's name."],
          ["unresolved", "object", "The same four counts for known Hotspots with no maker on record."],
          ["files.active[]", "array", "url (a path on this origin), count (records) and bytes (decompressed)."],
        ],
        visual: "makersMap",
      },
    ],
  },
  {
    id: "stats",
    title: "Network stats",
    blurb: "One number for the whole network, with a month of history behind it.",
    endpoints: [
      {
        id: "active-hotspots",
        path: "/v1/stats/active-hotspots",
        title: "Active Hotspots",
        use: "How many Hotspots connected during the most recent reported day, with the change over a week and 30 days of history.",
        params: [],
        notes: [
          "Updates once a day. Present it as a daily figure, not hourly or live; the value does not move within a day.",
          "sevenDayChange compares count with the snapshot from exactly seven days before the data's own day. It is null when that day has no snapshot, and null when the data is more than 48 hours old. Hide the delta on null; do not show 0.",
          "history has one entry per daily batch that was ingested. A missed day has no entry, so expect gaps and never a repeated value standing in for one.",
          'dataThrough is in the source\'s own format here ("2026-12-10 00:00:00.136000 UTC"), where the single-Hotspot endpoint returns ISO 8601.',
        ],
        returns: "An object.",
        fields: [
          ["count", "number", "Hotspots seen during the most recent reported day. The same test as a Hotspot's status."],
          ["windowHours", "number", "Width of that window: 24."],
          ["updatedAt", "string or null", "When the service last ingested the feed (ISO 8601)."],
          ["dataThrough", "string or null", "Newest timestamp in the feed: the end of the window."],
          ["sevenDayChange", "number or null", "count minus the snapshot seven days earlier, or null. Never bridged across a gap."],
          ["history", "array", "Up to 30 {date, value} snapshots, newest first."],
        ],
        visual: "statTrend",
      },
      {
        id: "utilized-hotspots",
        path: "/v1/stats/utilized-hotspots",
        title: "Hotspots carrying traffic",
        use: "How many Hotspots delivered at least one LoRaWAN uplink in the last 30, 7 and 1 days.",
        params: [],
        notes: [
          "Keyed by data day: date is the day a build's window ended on, and sevenDayChange looks seven data days back. Say \"as of\" that day, not \"today\".",
          "Updates once a night. count equals totals.gateways[\"30d\"] in the traffic index.",
          "While the traffic layer is unpublished this answers 200 with zeros, dataThrough null and an empty history.",
        ],
        returns: "An object.",
        fields: [
          ["count", "number", "Hotspots with at least one delivered uplink in the 30 days ending dataThrough, located or not."],
          ["count7d / count1d", "number", "The same over 7 days and over the single day dataThrough."],
          ["windowDays", "number", "Width of the window behind count: 30."],
          ["dataThrough", "string or null", "The data day (YYYY-MM-DD) the windows end on."],
          ["updatedAt", "string or null", "When the published build was made (ISO 8601)."],
          ["sevenDayChange", "number or null", "count minus the snapshot at least seven data days earlier; null until one exists."],
          ["history", "array", "Up to 30 daily {date, value} snapshots of count, newest first."],
        ],
        visual: "statTrend",
      },
    ],
  },
  {
    id: "tiles",
    title: "Map tiles",
    blurb:
      "Three vector tilesets for Mapbox GL or MapLibre. Each has a TileJSON document that names its tile URL, zoom range and fields. Tiles are raw Mapbox Vector Tiles, need no key, and answer 204 when empty.",
    endpoints: [
      {
        id: "tiles-density",
        answers: { 404: "This layer is not published right now, so its tiles answer 204." },
        path: "/v1/hg.gateways-rewarded-r8.points.json",
        tilePath: "/v1/hg.gateways-rewarded-r8.{points|hexes}/{z}/{x}/{y}.pbf",
        title: "Hotspot density",
        use: "Where active Hotspots are, counted per H3 resolution 8 cell. Points for zoomed-out views, hexes up close.",
        params: [],
        notes: [
          "Two layers over the same counts: points at zoom 0 to 8, hexes from zoom 8. Hexes are stored to zoom 11 and served to zoom 20.",
          "Rebuilt once a day. The TileJSON's version changes with each build.",
          "The TileJSON for the hex layer is at /v1/hg.gateways-rewarded-r8.hexes.json.",
        ],
        returns: "A TileJSON 3.0.0 document. Each tile feature carries:",
        fields: [
          ["id", "string", "The resolution 8 H3 cell this feature counts."],
          ["count", "number", "Active Hotspots in that cell."],
          ["iot_count", "number", "The same number. Kept for compatibility."],
        ],
        visual: "tiles",
        tileset: "density",
      },
      {
        id: "tiles-coverage",
        answers: { 404: "This layer is not published right now, so its tiles answer 204." },
        path: "/v1/hg.iot-modeled-coverage.hexes.json",
        tilePath: "/v1/hg.iot-modeled-coverage.hexes/{z}/{x}/{y}.pbf",
        title: "Modeled coverage",
        use: "How well a LoRaWAN device could be heard, estimated for every active Hotspot from terrain and its asserted antenna.",
        params: [],
        notes: [
          "This is a model, not a measurement. Each value is a median-time estimate (NTIA ITM / Longley-Rice over 3 arcsecond terrain) from the Hotspot's asserted location, antenna gain and elevation, calibrated against Helium Mappers readings for a device at street level.",
          "One layer of hexes at every zoom. The cells get finer as you zoom in: H3 resolution 5 at zoom 0 to 1, 6 at zoom 2 to 4, 7 at zoom 5 to 6 and 8 (the model's own resolution) from zoom 7.",
          "At zoom 7 and below, neighbouring cells in the same 5 dB band are merged into one shape and best_rssi is the band's lower bound, so a tile never claims more signal than the model produced.",
          "These tiles are large on purpose (the busiest is about 0.9 MB before compression): the layer is meant for analysis.",
          UNPUBLISHED_TILES,
          "Attribution is required when you display this layer: terrain data © Tilezen / Mapzen Terrain Tiles on AWS Open Data, from NASA SRTM, USGS 3DEP/NED, GEBCO and other public sources.",
        ],
        returns: "A TileJSON 3.0.0 document. Each tile feature carries:",
        fields: [
          ["best_rssi", "number", "The strongest modeled signal any active Hotspot produces in the cell, in dBm. An integer from about -140 to -85."],
          ["id", "string", "The resolution 8 H3 cell. Present from zoom 10 only, where a cell is big enough to click."],
        ],
        visual: "tiles",
        tileset: "coverage",
      },
      {
        id: "tiles-utilization",
        answers: { 404: "This layer is not published right now, so its tiles answer 204." },
        path: "/v1/hg.iot-oui-utilization.points.json",
        tilePath: "/v1/hg.iot-oui-utilization.{points|hexes}/{z}/{x}/{y}.pbf",
        title: "LoRaWAN traffic",
        use: "Which Hotspots delivered LoRaWAN uplinks over the trailing 30 days, how many, and for which operators.",
        params: [],
        notes: [
          "Points at zoom 0 to 8, one per Hotspot at its asserted location. Zoomed out, Hotspots that land on the same pixel are merged: packets30d is their sum, gateways their count, ouis the union.",
          'ouis is a string like ",63,658,": the OUI ids in ascending order, each wrapped in commas, so a style can pick out one operator with ["in", ",63,", ["get", "ouis"]].',
          "Hexes (resolution 8) from zoom 8, with totals only. Stored to zoom 11 and served to zoom 20.",
          "Every Hotspot with at least one delivered uplink in the window is drawn, whatever its active status.",
          "Rebuilt every night, and the rolling window moves every count, so every tile changes with each build.",
          UNPUBLISHED_TILES,
        ],
        returns: "A TileJSON 3.0.0 document. Point features carry packets30d, gateways and ouis; hex features carry:",
        fields: [
          ["id", "string", "The resolution 8 H3 cell."],
          ["gateways", "number", "Hotspots in the cell that delivered uplinks."],
          ["packets30d", "number", "Uplinks they delivered over the 30 days."],
          ["ouiCount", "number", "Distinct operators they delivered for."],
        ],
        visual: "tiles",
        tileset: "utilization",
      },
    ],
  },
  {
    id: "coverage",
    title: "Modeled coverage",
    blurb: "The lookups behind the coverage layer: who reaches a place, and how far one Hotspot reaches.",
    endpoints: [
      {
        id: "coverage-hex",
        path: "/v1/coverage/iot/hex/{h3Index}",
        title: "Who covers a hex",
        use: "The Hotspots whose modeled coverage reaches a cell, strongest first.",
        params: [{ name: "h3Index", in: "path", default: SAMPLE.hexRes8, hint: "H3 cell, resolution 5 to 15" }],
        notes: [
          "rssi is the modeled signal, in dBm, that Hotspot produces in this cell: the number the tiles' best_rssi takes the maximum of.",
          "Takes any resolution from 5 to 15. Finer than 8 is read as its resolution 8 parent; 5 to 7 folds every resolution 8 cell inside it and keeps each Hotspot's strongest. Coarser than 5 answers [].",
          "At most 200 entries, and at most 32 Hotspots are kept per resolution 8 cell.",
          "Always 200. A hex outside coverage, a malformed index and an unpublished layer all answer [].",
        ],
        returns: "An array, strongest first.",
        fields: [
          ["address", "string", "The Hotspot's public key."],
          ["name", "string", "Its three-word name."],
          ["rssi", "number", "Modeled signal in this cell, dBm."],
          ["location", "object, optional", "The Hotspot's own asserted cell and its centre. Absent when it has none."],
        ],
        visual: "coverageHex",
      },
      {
        id: "gateway-coverage",
        answers: { 404: "No Hotspot has this address." },
        path: "/v1/gateways/{address}/iot/coverage",
        title: "One Hotspot's footprint",
        use: "Every cell a Hotspot's modeled coverage reaches.",
        params: [{ name: "address", in: "path", default: SAMPLE.address, hint: "Base58 public key", wide: true }],
        notes: [
          "Resolution 8 cells in ascending H3 order. Typically 30 to 400 of them; the Hotspot's own cell is always present.",
          "200 with [] when the Hotspot exists but has no model: it is inactive, has no asserted location, or has not been reached by a build yet.",
          "404 when no such Hotspot exists. While the layer is unpublished every address answers 200 with [].",
          "A model, not a measurement. Show the terrain attribution above wherever you draw it.",
        ],
        returns: "An array.",
        fields: [
          ["hex", "string", "A resolution 8 H3 cell the footprint reaches."],
          ["rssi", "number", "Modeled signal in that cell, dBm."],
        ],
        visual: "footprint",
      },
    ],
  },
  {
    id: "traffic",
    title: "LoRaWAN traffic",
    blurb:
      "Delivered LoRaWAN uplinks per Hotspot per operator, from the previous UTC day's oracle packet reports. An operator is identified by its OUI, the id it registers on Helium; the API returns the numbers only.",
    endpoints: [
      {
        id: "gateway-utilization",
        answers: { 404: "No Hotspot has this address, or the address is malformed." },
        path: "/v1/gateways/{address}/iot/utilization",
        title: "One Hotspot's traffic",
        use: "A Hotspot's delivered uplinks by operator over 1, 7 and 30 days, and optionally day by day.",
        params: [
          { name: "address", in: "path", default: SAMPLE.address, hint: "Base58 public key", wide: true },
          { name: "series", in: "query", default: "1", hint: "1 adds the daily rows", optional: true },
        ],
        notes: [
          "Every window ends on dataThrough, a data day. 1d is that day alone, 7d the seven days ending on it.",
          "window.daysComplete says how many of the 30 days were delivered in full. Below 30, the totals are lower bounds.",
          "404 for an unknown or malformed address. A known Hotspot gets 200 with zeros, and with dataThrough and window null while the layer is unpublished.",
          "The numbers agree with the tiles, the GeoJSON and the Hotspot object's utilization block: all are read from the same published build.",
        ],
        returns: "An object.",
        fields: [
          ["dataThrough", "string or null", "The data day every window ends on."],
          ["window", "object or null", "The 30 day window: start, end, days and daysComplete."],
          ["packets30d / packets7d / packets1d", "number", "Delivered uplinks per window, all operators."],
          ["freePackets30d", "number", "Of packets30d, the uplinks delivered free of charge."],
          ["ouiCount", "number", "Operators with traffic in the window."],
          ["ouis[]", "array", "One entry per operator, busiest first: the same four counts, daysActive30d, firstDay and lastDay."],
          ["daily[]", "array, with series=1", "Every {day, oui, packets, freePackets} row in the window, oldest first."],
        ],
        visual: "hotspotTraffic",
      },
      {
        id: "utilization-index",
        answers: { 404: "No traffic build is published right now." },
        path: "/v1/iot/utilization",
        title: "The traffic index",
        use: "One call that describes the published build: its dates, the network totals, every operator's totals, and where the GeoJSON files are.",
        params: [],
        notes: [
          "Load this first. It tells you which day the data runs through and which per-operator files exist.",
          "window.missingDays lists days that were not delivered. While it is not empty every total is a lower bound.",
          "files.ouis is the operators that have a file. An operator whose traffic all came through Hotspots with no location is in ouis[] but has no file.",
          "makers[] and makersUnresolved break totals down by maker: every Hotspot with a delivered uplink in the window, located or not, counts once under its maker however many operators it delivered for, so the rows plus makersUnresolved equal totals in every window. Names are the collections' on-chain names as of when the build was published, so a name the service had not read yet stays null for that build's life and appears with the next one.",
          "Both maker keys are left out entirely by a build made before the service carried makers (new in December 2026), so do not require them. A build where no maker was resolved yet has makers: [] and everything in makersUnresolved.",
          '404 {"error":"not published"}, never cached, while no build is published.',
        ],
        returns: "An object.",
        fields: [
          ["dataThrough", "string", "The data day (YYYY-MM-DD) every window and file of this build ends on."],
          ["builtAt / version", "string", "When the build was published, and its id. The traffic TileJSON carries the same version."],
          ["windows", "object", "start and end (inclusive data days) of the 1d, 7d and 30d windows."],
          ["window", "object", "days (30), daysComplete and missingDays."],
          ["totals.gateways", "object", "Distinct Hotspots with at least one delivered uplink, per window."],
          ["totals.packets", "object", "Delivered uplinks per window."],
          ["maxPackets", "object", "The largest single Hotspot-and-operator count per window. The top of a packet slider."],
          ["ouis[]", "array", "One row per operator, busiest first. The same rows as /v1/iot/ouis."],
          [
            "makers[]",
            "array, optional",
            "One row per maker, most gateways30d first, ties by id: id, name, collection, gateways1d / 7d / 30d and packets1d / 7d / 30d. id, name and collection read as in the Hotspot object's maker block.",
          ],
          [
            "makersUnresolved",
            "object, optional",
            "The same six counts for the Hotspots with no resolved maker: not read yet, read and found no IoT info account or collection, or a Hotspot the service does not know. Present exactly when makers[] is.",
          ],
          ["files", "object", "gateways and oui are paths on this origin (put an OUI id in place of {oui}); ouis lists the ids that have a file."],
        ],
        visual: "trafficIndex",
      },
      {
        id: "utilization-geojson",
        answers: { 404: "This operator has no file (none of its Hotspots has a location), or the layer is unpublished. Treat it as an empty collection." },
        path: "/v1/iot/utilization/oui/{oui}.geojson",
        title: "GeoJSON per operator",
        use: "One operator's Hotspots as GeoJSON points with their packet counts, for drawing your own map.",
        params: [{ name: "oui", in: "path", default: SAMPLE.oui, hint: "An id from files.ouis" }],
        notes: [
          "Each point is a located Hotspot with address, packets1d, packets7d and packets30d, so one file serves a 1, 7 or 30 day selector, and maker when the service has resolved it. The per-operator files are the only ones that carry maker.",
          "/v1/iot/utilization/gateways.geojson is the whole network in one file (about 4 MB compressed, 15 MB of JSON): address, packets30d, ouiCount and ouis, and no maker.",
          "Coordinates are [lng, lat] from the asserted location. There are no names; join on address.",
          "Served gzip-compressed. Browsers and curl --compressed decode it; a raw HTTP client has to gunzip. ETags are honoured, so If-None-Match answers 304.",
          "404, never cached, for an operator with no file and while the layer is unpublished. Treat it as an empty collection.",
          "The largest operator's file is about 2 MB compressed. Ask per operator, never per Hotspot.",
        ],
        returns: "A GeoJSON FeatureCollection of Points.",
        fields: [
          ["geometry.coordinates", "[lng, lat]", "The Hotspot's asserted location."],
          ["properties.address", "string", "The Hotspot's public key."],
          ["properties.packets1d / 7d / 30d", "number", "Uplinks delivered for this operator per window."],
          [
            "properties.maker",
            "number, optional",
            "The Hotspot's maker id, as in the index's makers[]. Left out when its maker is not resolved, and from every point of a build made before the service carried makers: read a missing key as unresolved. Read an id the index does not list (a file from the build beside it) as unresolved too.",
          ],
        ],
        visual: "geojson",
      },
      {
        id: "ouis",
        path: "/v1/iot/ouis",
        title: "Every operator",
        use: "Each operator with traffic in the 30 day window, with its Hotspot and packet totals.",
        params: [],
        notes: [
          "Sorted by packets30d, busiest first.",
          "200 with an empty list while the layer is unpublished. Never a 404.",
        ],
        returns: "An object with dataThrough, builtAt and ouis[]. Each row:",
        fields: [
          ["oui", "number", "The operator's numeric id. No organisation name."],
          ["gateways1d / 7d / 30d", "number", "Distinct Hotspots that delivered for it in the window, located or not."],
          ["packets1d / 7d / 30d", "number", "Uplinks delivered in the window."],
          ["freePackets30d", "number", "Of packets30d, the uplinks delivered free of charge."],
        ],
        visual: "ouiTable",
      },
      {
        id: "oui-daily",
        answers: { 404: "The OUI must be a number." },
        path: "/v1/iot/ouis/{oui}/daily",
        title: "One operator, day by day",
        use: "An operator's history: one row per day of data, newest first.",
        params: [
          { name: "oui", in: "path", default: SAMPLE.ouiDaily, hint: "Numeric OUI id" },
          { name: "days", in: "query", default: "60", hint: "Default 90, at most 365", optional: true },
        ],
        notes: [
          "gateways, packets and freePackets are the day's own figures.",
          "gateways7d, packets7d, gateways30d and packets30d are the totals of the windows ending on that day. They are null for a day no build ran for.",
          "Served whatever the publish state: this is history as it was delivered. An operator with no data answers 200 with an empty list; a non-numeric id is 404.",
        ],
        returns: "An object with oui and days[]. Each row:",
        fields: [
          ["day", "string", "The data day (YYYY-MM-DD)."],
          ["gateways", "number", "Hotspots that delivered for the operator that day."],
          ["packets / freePackets", "number", "Uplinks delivered that day, and how many of them were free."],
          ["gateways7d / packets7d", "number or null", "Totals for the 7 days ending that day."],
          ["gateways30d / packets30d", "number or null", "Totals for the 30 days ending that day."],
        ],
        visual: "ouiDaily",
      },
    ],
  },
  {
    id: "operations",
    title: "Service health",
    blurb: "Whether the data behind everything above is current.",
    endpoints: [
      {
        id: "health",
        path: "/health",
        title: "Health",
        use: "When the service last synced, how fresh each layer is, and whether a nightly build was held back.",
        params: [],
        notes: [
          "ok means the service answered, and nothing more. Read syncStale and livenessStale for freshness: both are worked out when you ask.",
          "syncStale is true when no hourly sync has completed in 3 hours. livenessStale is true when the connectivity feed is more than 48 hours old, which means a whole daily batch is missing.",
          "coverage and utilization describe those two layers: published says whether the layer is being served; a gateRefusal with a null lastError means last night's build was held back by a sanity check and the previous one is still serving.",
          "To monitor it, alert on syncStale or livenessStale being true, or on any non-null lastError.",
        ],
        returns: "An object.",
        fields: [
          ["ok", "boolean", "The service answered."],
          ["lastSyncAt", "string", "When the hourly sync last completed."],
          ["syncStale / livenessStale", "boolean", "Freshness, judged at request time."],
          ["lastError", "string or null", "The last sync error, if any."],
          ["activeGateways", "number", "The active Hotspot count."],
          ["livenessDataThrough", "string", "Newest timestamp in the connectivity feed."],
          ["tilesVersion", "string", "The density tiles' build id."],
          ["coverage", "object", "The modeled coverage layer: published, builtAt, cells, activeCovered, lastStage, lastError, gateRefusal, paused."],
          ["utilization", "object", "The traffic layer: published, dataThrough, builtDataThrough, lastPushAt, daysComplete, gateways, ouis, lastError, gateRefusal, paused."],
        ],
        visual: "health",
      },
    ],
  },
];

/** The words the reference leans on. [term, meaning, link?]. */
export const VOCABULARY = [
  ["Gateway", "The API's word for a Hotspot. Each has an address (its public key) and a three-word name."],
  [
    "Active",
    "status 0: the Hotspot connected to the Helium Packet Router during the most recent reported day. It is not an online-right-now flag; the source lands once per UTC day.",
  ],
  [
    "H3 cell",
    "Places are hexagons from the H3 grid, written as 15 hex characters. Higher resolution means smaller: a resolution 5 cell is about 250 km², resolution 8 about 0.7 km², resolution 12 about 300 m².",
    "https://h3geo.org",
  ],
  [
    "OUI",
    "The id a network operator registers on Helium to receive its devices' traffic. Traffic is counted per Hotspot per OUI, and the API returns the numbers only, never organisation names.",
  ],
  [
    "Maker",
    "The company that issued a Hotspot on chain: its manufacturer, or a distributor that issued Hotspots under its own name. Each maker mints its Hotspots into its own NFT collection, and the API names a maker by that collection's on-chain name.",
  ],
];

/** Things that are true of every endpoint. */
export const BASICS = [
  ["Read only", "Every endpoint is a GET. There is nothing to write to."],
  ["No key", "No sign-up and no API key. /v1/gateways accepts an x-api-key header that may be required one day; everything else stays open."],
  ["CORS open", "Every response carries Access-Control-Allow-Origin, errors included, so a browser can call it directly."],
  ["JSON", "Everything is JSON except map tiles (Mapbox Vector Tiles), the traffic GeoJSON and the manufacturer map's binary file."],
  ["Cached", "Responses are cached at the edge for 5 minutes and tiles for an hour. The data underneath changes once a day, so polling faster gains nothing."],
];

export const STATUS_CODES = [
  ["200", "Success. Lookups that find nothing answer 200 with an empty array."],
  ["204", "An empty map tile, or a CORS preflight."],
  ["304", "GeoJSON or manufacturer map file not modified (If-None-Match)."],
  ["404", "Unknown Hotspot, or a layer that is not published."],
  ["401", "Bad API key, if keys are ever enforced."],
  ["500", "Transient. Retry."],
  ["503", "Tile storage unavailable (carries Retry-After), or the manufacturer map's state can't be read. Retry."],
];

/** How the data moves, which explains most of the fields above. */
export const CADENCE = [
  ["Hotspot list", "Hourly", "New Hotspots and location changes are picked up within the hour."],
  ["Active status", "Daily", "One batch per UTC day, covering the previous 24 hours. Anchored to dataThrough, never to the clock."],
  [
    "Antenna gain and height",
    "Weekly",
    "Each located Hotspot is re-read from chain about once every 7 days, and straight away when its location changes. A change of gain or height alone can take that long to appear. antenna.readAt says when each was read.",
  ],
  [
    "Maker",
    "Once",
    "Read from chain once per Hotspot by the hourly sync; a Hotspot's maker never changes after it is issued. One the service could not resolve is looked at again after 30 days. The traffic index and GeoJSON pick makers up with the next nightly build.",
  ],
  ["Hotspots by manufacturer", "Daily", "Usually built twice a night: when the day's connectivity feed arrives, and when the LoRaWAN traffic build publishes. day names the UTC day it describes."],
  ["Density tiles", "Daily", "Rebuilt from the day's active Hotspots."],
  ["Modeled coverage", "Daily", "A Hotspot is re-modeled only when its location, antenna gain or elevation changes."],
  ["LoRaWAN traffic", "Daily", "From the previous UTC day's packet reports. Windows end on a data day (YYYY-MM-DD)."],
];

export const ENDPOINTS = GROUPS.flatMap((group) => group.endpoints);

/** The request path for an endpoint with these parameter values. */
export function buildPath(endpoint, values = {}) {
  let path = endpoint.path;
  const query = new URLSearchParams();
  for (const param of endpoint.params) {
    const value = String(values[param.name] ?? "").trim();
    if (param.in === "path") {
      path = path.replace(`{${param.name}}`, encodeURIComponent(value));
    } else if (value !== "") {
      query.set(param.name, value);
    }
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

export function defaultValues(endpoint) {
  return Object.fromEntries(endpoint.params.map((p) => [p.name, p.default ?? ""]));
}

import { fetchMakersMapIndex } from "../lib/iotStatusApi.js";
import { capListField } from "../webmcp/helpers.js";
import { NO_TRAFFIC_DATA, TRAFFICS, TYPES, SCOPES, areaOfBounds, buildRows, countDots, countable, flagMask, writeUrlState } from "./data.js";
import { loadMakersMap } from "./load.js";

/** Manufacturers returned by one call. */
const MANUFACTURER_CAP = 100;

const MEANING = "connected to a Helium packet router during that UTC day; not a live status";
const MANUFACTURER_NOTE =
  "A manufacturer comes from the on-chain collection a Hotspot was issued into. Some collections are counted with the manufacturer behind them: CalChip Connect (a distributor of RAKwireless Hotspots), and any collection named MNTD, with RAKwireless; Migrated Helium Hotspot with Helium Inc. No other collections are counted together, so related companies can be separate; each has its own name, which can be a company, a distributor or a program. name is the page's name for the manufacturer; id, onChainName and collection are its own collection's (onChainName is null when the service has not read it yet).";
const COLLECTIONS_NOTE = "A manufacturer that counts more than its own collection has collections: every one in it, with its own id and counts.";
const ACTIVE_NOTE = "Active means the Hotspot connected to a Helium packet router during connectedOn, the most recent reported UTC day; it is not a live status. Updated daily.";
const TRAFFIC_NOTE = "Delivered means at least one packet reached a network operator in trafficWindow; none means no packet did.";

const TYPE_SCHEMA = {
  type: "string",
  enum: TYPES,
  default: TYPES[0],
  description: "Which Hotspots by their own on-chain record: full, data-only, or all.",
};
const TRAFFIC_SCHEMA = {
  type: "string",
  enum: TRAFFICS,
  default: TRAFFICS[0],
  description: `Which Hotspots by delivered LoRaWAN packets. ${TRAFFIC_NOTE} Anything but any is an error while trafficWindow is null.`,
};
const AREA_SCHEMA = {
  type: "array",
  minItems: 4,
  maxItems: 4,
  items: { type: "number" },
  description: "Bounding box [west, south, east, north] in degrees. A west greater than east crosses the 180th meridian.",
};

/** What is wrong with a box, or null. */
function areaProblem([west, south, east, north]) {
  if (Math.abs(west) > 180 || Math.abs(east) > 180) return "area: west and east must be from -180 to 180";
  if (Math.abs(south) > 90 || Math.abs(north) > 90) return "area: south and north must be from -90 to 90";
  if (south >= north) return "area: south must be below north; the order is [west, south, east, north]";
  return west === east ? "area: west and east must differ" : null;
}

const head = (index) => ({ connectedOn: index.day, meaning: MEANING, trafficWindow: index.traffic });

/** A manufacturer as every tool names it. `id` is null for Unknown, the Hotspots with no manufacturer on record. */
const named = (row) => ({ id: row.id || null, name: row.name, onChainName: row.chainName, collection: row.collection });

/** The collections in a row, for one that includes more than the manufacturer's own. */
const collections = (row) =>
  row.foldedIn.length > 0 && {
    collections: row.members.map(({ id, chainName, collection, active, located }) => ({ id, onChainName: chainName, collection, active, located })),
  };

const unpublished = () => new Error("no manufacturer map is published yet; try again later");

/**
 * WebMCP tools for /hotspot-manufacturers. `showManufacturers(request, { signal
 * })` is the page's own setter: it waits for the dots, applies every filter and
 * the camera, and returns data.js showPlan's result with `index` and `rows`. The
 * other two are plain reads through the page's client, so what the map already
 * loaded is not fetched again.
 */
export function makeManufacturerTools({ showManufacturers }) {
  return [
    {
      name: "get-hotspot-manufacturers",
      title: "Get active Hotspots by manufacturer",
      description: `Active Helium IoT (LoRaWAN) Hotspots per manufacturer across the whole network, most active first. Per manufacturer: active (every active Hotspot), and of those located (it has a usable asserted location, so it is a dot on the map); dataOnly and withTraffic count among the located ones (withTraffic is null while trafficWindow is null). totals: located + nullIsland (asserted at 0,0) + unlocated = known, and noRecord is the active Hotspots with no matching on-chain record. unresolved is the known Hotspots with no manufacturer on record, shown as Unknown on the page. ${MANUFACTURER_NOTE} ${COLLECTIONS_NOTE} ${ACTIVE_NOTE} The ids are what show-hotspot-manufacturers takes.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async execute(_input, { signal } = {}) {
        const index = await fetchMakersMapIndex({ signal });
        if (!index.published) throw unpublished();
        const manufacturers = buildRows(index)
          .filter((r) => r.group !== "unknown")
          .sort((a, b) => b.active - a.active || a.id - b.id)
          .map((r) => ({ ...named(r), active: r.active, located: r.located, dataOnly: r.dataOnly, withTraffic: r.withTraffic, ...collections(r) }));
        return capListField(
          { ...head(index), totals: index.totals, manufacturerCount: manufacturers.length, manufacturers, unresolved: index.unresolved },
          "manufacturers",
          MANUFACTURER_CAP,
        );
      },
    },
    {
      name: "show-hotspot-manufacturers",
      title: "Show manufacturers on the map",
      description:
        "Set the map: which manufacturers are in color (the rest are faded, or everyone is in color when none is named), the Hotspot type and traffic filters, whether counts cover the network or the view, and the area framed. Every call sets all of them; an omitted field goes back to its default. Without an area the map frames the named manufacturers' Hotspots, or the whole network. Returns how many Hotspots are then in color, per manufacturer, and a link to that view. With scope view the counts cover everything visible, which is usually more than the area asked for: use count-manufacturers-in-area for the counts inside an exact box. Waits for the map's data to finish loading first.",
      inputSchema: {
        type: "object",
        properties: {
          manufacturers: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: { type: "integer", minimum: 1, maximum: 65535 },
            description: "Manufacturer ids to show in color (get-hotspot-manufacturers lists them). The id of any collection counted in a manufacturer shows all of it. Omit for everyone.",
          },
          others: {
            type: "boolean",
            default: false,
            description: "Also show, as one group, every manufacturer without a color of its own on this map. It replaces any of them named in manufacturers.",
          },
          unknown: { type: "boolean", default: false, description: "Also show the Hotspots with no manufacturer on record." },
          type: TYPE_SCHEMA,
          traffic: TRAFFIC_SCHEMA,
          scope: { type: "string", enum: SCOPES, default: SCOPES[0], description: "Count the whole network, or only what the map shows." },
          area: { ...AREA_SCHEMA, description: `${AREA_SCHEMA.description} The map frames it.` },
        },
        additionalProperties: false,
      },
      validate: ({ area }) => (area ? areaProblem(area) : null),
      async execute(request, { signal } = {}) {
        const { index, rows, picks, slotOn, type, traffic, scope, camera, placed, counts } = await showManufacturers(request, { signal });
        const query = writeUrlState({ picks, type, traffic, scope, camera: placed ? camera : null });
        const shown = rows
          .filter((r) => slotOn[r.slot] && (picks.length > 0 || counts.bySlot[r.slot] > 0))
          .map((r) => ({ ...named(r), hotspots: counts.bySlot[r.slot] }))
          .sort((a, b) => b.hotspots - a.hotspots);
        return capListField(
          {
            ...head(index),
            type,
            traffic,
            scope,
            hotspotsShown: shown.reduce((n, m) => n + m.hotspots, 0),
            manufacturers: shown,
            url: `/hotspot-manufacturers${query ? `?${query}` : ""}`,
          },
          "manufacturers",
          MANUFACTURER_CAP,
        );
      },
    },
    {
      name: "count-manufacturers-in-area",
      title: "Count manufacturers in an area",
      description: `Active, located Hotspots inside a bounding box, per manufacturer, most first, by asserted location. share is of the Hotspots counted, from 0 to 1. Does not move the map. Counts only: to list the Hotspots themselves by name, use find-active-hotspots-in-area on /iot-api. ${MANUFACTURER_NOTE} ${ACTIVE_NOTE}`,
      inputSchema: {
        type: "object",
        properties: { area: AREA_SCHEMA, type: TYPE_SCHEMA, traffic: TRAFFIC_SCHEMA },
        required: ["area"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      validate: ({ area }) => areaProblem(area),
      async execute({ area, type, traffic }, { signal } = {}) {
        const { index, records } = await loadMakersMap({ signal }).catch((err) => {
          throw err?.code === "unpublished" ? unpublished() : err;
        });
        if (traffic !== TRAFFICS[0] && !index.traffic) throw new Error(NO_TRAFFIC_DATA);
        const rows = buildRows(index);
        const { bySlot, total } = countDots(countable(records, rows), flagMask({ type, traffic }), areaOfBounds(area), rows.length);
        const manufacturers = rows
          .filter((r) => bySlot[r.slot] > 0)
          .map((r) => ({ ...named(r), hotspots: bySlot[r.slot], share: Number((bySlot[r.slot] / total).toFixed(4)) }))
          .sort((a, b) => b.hotspots - a.hotspots);
        return capListField({ ...head(index), area, type, traffic, hotspots: total, manufacturers }, "manufacturers", MANUFACTURER_CAP);
      },
    },
  ];
}

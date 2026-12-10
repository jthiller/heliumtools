import { dedupeAsync } from "../lib/requestDedupe.js";
import { capListField } from "../webmcp/helpers.js";
import { AREA_PRESETS, isBbox, scanArea } from "./area.js";
import { callApi, fetchHexHotspots } from "./client.js";
import { BASICS, CADENCE, ENDPOINTS, GROUPS, IOT_API_BASE, STATUS_CODES, VOCABULARY, buildPath, defaultValues } from "./reference.js";

/**
 * WebMCP tools for the /iot-api page: the reference itself as data, a read of
 * any documented endpoint, and the page's worked example (active Hotspots in a
 * bounding box). All read-only; the API has no writes.
 */

/** Largest box the area tool accepts, in degrees per side (about a region). */
const MAX_BBOX_SPAN = 3;
const AREA_PAGE = 200;
const LIST_CAP = 50;

/**
 * A response body with long lists cut to LIST_CAP, as `{ data, truncated? }`.
 * `data` keeps the API's own shape (a top-level array stays an array).
 */
function capBody(data) {
  if (Array.isArray(data)) {
    const { items, truncated } = capListField({ items: data }, "items", LIST_CAP);
    return { data: items, truncated };
  }
  if (Array.isArray(data?.features)) {
    const { truncated, ...rest } = capListField(data, "features", LIST_CAP);
    return { data: rest, truncated };
  }
  return { data };
}

const byAddress = (a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0);

/**
 * One scan per box, kept for five minutes (the API's own edge-cache window),
 * so the pages of one answer share a single scan. Sorted here, once: a stable
 * order is what makes an offset mean the same thing on every call.
 */
const scanBox = dedupeAsync(
  async (bbox, { signal } = {}) => {
    const { hotspots, requests } = await scanArea({ bbox, fetchHex: fetchHexHotspots, signal });
    return { hotspots: hotspots.sort(byAddress), requests };
  },
  5 * 60_000,
  { signalIndex: 1, max: 8 },
);

const endpointById = (id) => ENDPOINTS.find((e) => e.id === id);

export const iotApiTools = [
  {
    name: "get-iot-api-reference",
    title: "Get the Helium IoT API reference",
    description:
      "Get the full reference for the public, keyless Helium IoT API at api-iot.heliumtools.org: every endpoint with its id, path, parameters, behavior notes, what its error statuses mean, response fields and an example URL, plus authentication, caching, status codes and how often each kind of data updates. Use it before calling the API or when explaining how to integrate it. Covers Hotspot search and lookup, Hotspots in an H3 cell, network stats, vector map tiles, modeled coverage and LoRaWAN traffic by operator (OUI).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    execute() {
      return {
        baseUrl: IOT_API_BASE,
        basics: Object.fromEntries(BASICS),
        statusCodes: Object.fromEntries(STATUS_CODES),
        dataCadence: CADENCE.map(([data, updates, meaning]) => ({ data, updates, meaning })),
        vocabulary: Object.fromEntries(VOCABULARY.map(([term, meaning]) => [term, meaning])),
        groups: GROUPS.map((group) => ({
          title: group.title,
          about: group.blurb,
          endpoints: group.endpoints.map((e) => ({
            id: e.id,
            method: "GET",
            path: e.path,
            ...(e.tilePath ? { tilePath: e.tilePath } : {}),
            title: e.title,
            use: e.use,
            parameters: e.params.map((p) => ({ name: p.name, in: p.in, required: !p.optional, hint: p.hint })),
            notes: e.notes,
            ...(e.answers ? { answers: e.answers } : {}),
            returns: e.returns,
            fields: e.fields.map(([field, type, meaning]) => ({ field, type, meaning })),
            example: `${IOT_API_BASE}${buildPath(e, defaultValues(e))}`,
          })),
        })),
        recipes: {
          activeHotspotsInAnArea:
            "There is no bounding-box endpoint. Cover the area with H3 cells (resolution 5 for a city, 4 for a region), GET /v1/gateways/hex/{cell} for each, and keep rows with status 0 whose location falls inside the area. Membership is by H3 ancestry, so cover the area at resolution 8 and ask for each cell's coarser parent. A response holds at most 1,000 rows, active first: if it is full and its last row is active, ask for the cell's children. Keep only a few requests in flight. The find-active-hotspots-in-area tool does all of this.",
        },
      };
    },
  },
  {
    name: "call-iot-api",
    title: "Call a Helium IoT API endpoint",
    description:
      'Make one read-only GET to a documented endpoint of the public Helium IoT API and return its status and JSON. `endpoint` is an id from get-iot-api-reference; `params` holds that endpoint\'s parameters by name. Examples: { endpoint: "search", params: { name: "happy stone" } }, { endpoint: "hex", params: { h3Index: "87195da49ffffff" } }, { endpoint: "gateway", params: { address } }, { endpoint: "active-hotspots" }, { endpoint: "oui-daily", params: { oui: 691, days: 30 } }. The three tile endpoints return their TileJSON. Arrays and GeoJSON features are capped at 50 in the result, with a `truncated` note.',
    inputSchema: {
      type: "object",
      properties: {
        endpoint: {
          type: "string",
          enum: ENDPOINTS.map((e) => e.id),
          description: "The endpoint's id.",
        },
        params: {
          type: "object",
          description: "The endpoint's parameters by name. Omit for an endpoint that takes none.",
        },
      },
      required: ["endpoint"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    validate({ endpoint, params = {} }) {
      const spec = endpointById(endpoint);
      const known = spec.params.map((p) => p.name);
      for (const [name, value] of Object.entries(params)) {
        if (!known.includes(name)) {
          return `${endpoint} takes ${known.length ? known.join(", ") : "no parameters"}; "${name}" is not one of them.`;
        }
        if (typeof value !== "string" && typeof value !== "number") return `${name} must be a string or a number.`;
        // Percent-encoding cannot disarm these two: a URL parser reads "." and
        // ".." (encoded or not) as "this segment" and "the parent".
        if (/^\.{1,2}$/.test(String(value).trim())) return `${name} cannot be "." or "..".`;
      }
      const missing = spec.params.filter((p) => !p.optional && String(params[p.name] ?? "").trim() === "");
      return missing.length ? `${endpoint} needs ${missing.map((p) => p.name).join(", ")}.` : null;
    },
    async execute({ endpoint, params = {} }, { signal } = {}) {
      // The path is built from the reference, which percent-encodes each
      // parameter, and validate() turned away the bare dot segments encoding
      // cannot disarm, so a parameter cannot steer the request to another path.
      const res = await callApi(buildPath(endpointById(endpoint), params), { signal });
      return {
        url: res.url,
        status: res.status,
        contentType: res.headers["content-type"] ?? null,
        cacheControl: res.headers["cache-control"] ?? null,
        ...capBody(res.data),
      };
    },
  },
  {
    name: "find-active-hotspots-in-area",
    title: "Find active IoT Hotspots in an area",
    description: `List the active Helium IoT Hotspots inside a bounding box, with each one's exact asserted latitude and longitude. Give either a named area (${AREA_PRESETS.map((p) => p.id).join(", ")}) or a bbox of [west, south, east, north] degrees no more than ${MAX_BBOX_SPAN} degrees per side. Active means connected to the Helium Packet Router during the most recent reported day; the source updates once a day. Results page with offset and limit (at most ${AREA_PAGE}); follow pagination.nextOffset for the rest. The area is scanned once and its pages share that scan for five minutes; a large box is a few dozen requests and can take several seconds.`,
    inputSchema: {
      type: "object",
      properties: {
        area: { type: "string", enum: AREA_PRESETS.map((p) => p.id), description: "A named area." },
        bbox: {
          type: "array",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
          description: "[west, south, east, north] in degrees.",
        },
        offset: { type: "integer", minimum: 0, default: 0, description: "Start at this offset; use pagination.nextOffset for the next page." },
        limit: { type: "integer", minimum: 1, maximum: AREA_PAGE, default: AREA_PAGE, description: "Maximum Hotspots on this page." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    validate({ area, bbox }) {
      if (!area && !bbox) return "Give an area or a bbox.";
      if (area && bbox) return "Give an area or a bbox, not both.";
      if (bbox) {
        if (!isBbox(bbox)) return "bbox must be [west, south, east, north] in degrees, with west < east and south < north.";
        if (bbox[2] - bbox[0] > MAX_BBOX_SPAN || bbox[3] - bbox[1] > MAX_BBOX_SPAN) {
          return `bbox may span at most ${MAX_BBOX_SPAN} degrees per side. Split a larger area into several calls.`;
        }
      }
      return null;
    },
    async execute({ area, bbox, offset = 0, limit = AREA_PAGE }, { signal } = {}) {
      const box = bbox ?? AREA_PRESETS.find((p) => p.id === area).bbox;
      const { hotspots, requests } = await scanBox(box, { signal });
      const page = hotspots.slice(offset, offset + limit);
      const returned = page.length;
      return {
        bbox: box,
        requests,
        hotspots: page,
        pagination: { offset, limit, total: hotspots.length, returned, nextOffset: offset + returned < hotspots.length ? offset + returned : null },
      };
    },
  },
];

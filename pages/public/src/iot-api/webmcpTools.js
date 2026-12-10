import { AREA_PRESETS, isBbox, scanArea } from "./area.js";
import { callApi, fetchHexHotspots } from "./client.js";
import { BASICS, CADENCE, GROUPS, IOT_API_BASE, STATUS_CODES, buildPath, defaultValues } from "./reference.js";

/**
 * WebMCP tools for the /iot-api page: the reference itself as data, a generic
 * read of any documented endpoint, and the page's worked example (active
 * Hotspots in a bounding box). All read-only; the API has no writes.
 */

/** Paths an agent may read: the public surface, never /internal. */
const PUBLIC_PATH = /^\/(?:v1\/[A-Za-z0-9._~%/-]+|health)(?:\?[A-Za-z0-9._~%&=+-]*)?$/;

/** Largest box the area tool accepts, in degrees per side (about a region). */
const MAX_BBOX_SPAN = 3;
const AREA_PAGE = 200;
const LIST_CAP = 50;

function capArray(data) {
  if (Array.isArray(data) && data.length > LIST_CAP) {
    return { items: data.slice(0, LIST_CAP), truncated: `showing ${LIST_CAP} of ${data.length} items` };
  }
  if (data && Array.isArray(data.features) && data.features.length > LIST_CAP) {
    return { ...data, features: data.features.slice(0, LIST_CAP), truncated: `showing ${LIST_CAP} of ${data.features.length} features` };
  }
  return data;
}

export const iotApiTools = [
  {
    name: "get-iot-api-reference",
    title: "Get the Helium IoT API reference",
    description:
      "Get the full reference for the public, keyless Helium IoT API at api-iot.heliumtools.org: every endpoint with its path, parameters, behavior notes, response fields and an example URL, plus authentication, caching, status codes and how often each kind of data updates. Use it before calling the API or when explaining how to integrate it. Covers Hotspot search and lookup, Hotspots in an H3 cell, network stats, vector map tiles, modeled coverage and LoRaWAN traffic by operator (OUI).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    execute() {
      return {
        baseUrl: IOT_API_BASE,
        basics: Object.fromEntries(BASICS),
        statusCodes: Object.fromEntries(STATUS_CODES),
        dataCadence: CADENCE.map(([data, updates, meaning]) => ({ data, updates, meaning })),
        vocabulary: {
          gateway: "The API's word for a Hotspot.",
          status: "0 is active (connected to the Helium Packet Router during the most recent reported day), 1 is inactive. Not an online-right-now flag.",
          h3: "Places are H3 cells, 15 lowercase hex characters. Resolution 5 is about 250 km², 8 about 0.7 km², 12 about 300 m².",
          oui: "The numeric id a network operator registers on Helium. The API returns ids only, never organisation names.",
        },
        groups: GROUPS.map((group) => ({
          title: group.title,
          about: group.blurb,
          endpoints: group.endpoints.map((e) => ({
            method: "GET",
            path: e.path,
            ...(e.tilePath ? { tilePath: e.tilePath } : {}),
            title: e.title,
            use: e.use,
            parameters: e.params.map((p) => ({ name: p.name, in: p.in, required: !p.optional, hint: p.hint })),
            notes: e.notes,
            returns: e.returns,
            fields: e.fields.map(([field, type, meaning]) => ({ field, type, meaning })),
            example: `${IOT_API_BASE}${buildPath(e, defaultValues(e))}`,
          })),
        })),
        recipes: {
          activeHotspotsInAnArea:
            "There is no bounding-box endpoint. Cover the area with H3 cells (resolution 5 for a city, 4 for a country), GET /v1/gateways/hex/{cell} for each, and keep rows with status 0 whose location falls inside the area. A response holds at most 1,000 rows, active first: if it is full and its last row is active, ask for the cell's children. The find-active-hotspots-in-area tool does this.",
        },
      };
    },
  },
  {
    name: "call-iot-api",
    title: "Call a Helium IoT API endpoint",
    description:
      'Make one read-only GET to the public Helium IoT API and return its status and JSON. `path` starts with /v1/ or is /health, with any query string, e.g. "/v1/gateways?name=happy%20stone", "/v1/gateways/hex/87195da49ffffff", "/v1/stats/active-hotspots", "/v1/iot/ouis". Arrays and GeoJSON features are capped at 50 items in the result. Map tiles (.pbf) are binary and return no body. See get-iot-api-reference for every path.',
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 7,
          maxLength: 300,
          description: "Path and optional query string on api-iot.heliumtools.org, starting with /v1/ or equal to /health.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    validate({ path }) {
      if (!PUBLIC_PATH.test(path) || path.includes("..")) {
        return "path must start with /v1/ or be /health, and use only URL-safe characters.";
      }
      return null;
    },
    async execute({ path }, { signal } = {}) {
      const res = await callApi(path, { signal });
      return {
        url: res.url,
        status: res.status,
        contentType: res.headers["content-type"] ?? null,
        cacheControl: res.headers["cache-control"] ?? null,
        data: capArray(res.data),
      };
    },
  },
  {
    name: "find-active-hotspots-in-area",
    title: "Find active IoT Hotspots in an area",
    description: `List the active Helium IoT Hotspots inside a bounding box, with each one's exact asserted latitude and longitude. Give either a named area (${AREA_PRESETS.map((p) => p.id).join(", ")}) or a bbox of [west, south, east, north] degrees no more than ${MAX_BBOX_SPAN} degrees per side. Active means connected to the Helium Packet Router during the most recent reported day; the source updates once a day. Results page with offset and limit (at most ${AREA_PAGE}); follow pagination.nextOffset for the rest. total is the count for the whole area.`,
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
        offset: { type: "integer", minimum: 0, default: 0 },
        limit: { type: "integer", minimum: 1, maximum: AREA_PAGE, default: AREA_PAGE },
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
      const result = await scanArea({ bbox: box, fetchHex: fetchHexHotspots, signal });
      // A stable order, so offsets mean the same thing on every call.
      const sorted = result.hotspots.sort((a, b) => (a.address < b.address ? -1 : 1));
      const page = sorted.slice(offset, offset + limit);
      const nextOffset = offset + page.length < sorted.length ? offset + page.length : null;
      return {
        bbox: box,
        total: sorted.length,
        requests: result.requests,
        hotspots: page,
        pagination: { offset, limit, nextOffset },
      };
    },
  },
];

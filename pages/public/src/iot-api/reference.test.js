import test from "node:test";
import assert from "node:assert/strict";
import { ENDPOINTS, GROUPS, STATUS_CODES, buildPath, defaultValues } from "./reference.js";
import { iotApiTools } from "./webmcpTools.js";

const byId = (id) => ENDPOINTS.find((e) => e.id === id);
const tool = (name) => iotApiTools.find((t) => t.name === name);

test("every endpoint has a unique id, a renderer key and its own content", () => {
  const ids = ENDPOINTS.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set([...ids, ...GROUPS.map((g) => g.id)]).size, ids.length + GROUPS.length, "anchors collide");
  const documented = new Set(STATUS_CODES.map(([code]) => code));
  for (const e of ENDPOINTS) {
    assert.ok(e.visual, `${e.id} has no visual`);
    assert.ok(e.notes.length > 0 && e.fields.length > 0, `${e.id} is missing notes or fields`);
    assert.ok(!/—/.test(JSON.stringify(e)), `${e.id} uses an em dash`);
    // Every {placeholder} in the path is a declared path parameter.
    for (const [, name] of e.path.matchAll(/\{(\w+)\}/g)) {
      assert.ok(e.params.some((p) => p.in === "path" && p.name === name), `${e.id}: {${name}} undeclared`);
    }
    for (const status of Object.keys(e.answers ?? {})) assert.ok(documented.has(status), `${e.id}: ${status} is not in STATUS_CODES`);
  }
});

test("the manufacturer map's answers and limits are the API's", () => {
  const map = byId("makers-map");
  const codes = Object.fromEntries(STATUS_CODES);
  assert.deepEqual(Object.keys(map.answers), ["404", "503"]);
  assert.match(codes[503], /manufacturer map/);
  assert.match(codes[304], /manufacturer map file/);
  const notes = map.notes.join(" ");
  assert.match(notes, /two builds land each night/);
  assert.match(notes, /asserted at resolution 12/);
});

test("buildPath fills path parameters and adds only non-empty query ones", () => {
  assert.equal(buildPath(byId("search"), { name: "happy stone" }), "/v1/gateways?name=happy+stone");
  assert.equal(buildPath(byId("search"), { name: "  " }), "/v1/gateways");
  assert.equal(buildPath(byId("hex"), { h3Index: "87195da49ffffff" }), "/v1/gateways/hex/87195da49ffffff");
  assert.equal(buildPath(byId("gateway"), { address: "a/b?c" }), "/v1/gateways/a%2Fb%3Fc");
  assert.equal(buildPath(byId("oui-daily"), { oui: "691", days: "" }), "/v1/iot/ouis/691/daily");
  assert.equal(buildPath(byId("oui-daily"), defaultValues(byId("oui-daily"))), "/v1/iot/ouis/691/daily?days=60");
});

test("no parameter value call-iot-api accepts can steer a request off its endpoint's path", () => {
  const base = "https://api-iot.heliumtools.org";
  const { validate } = tool("call-iot-api");
  // The URL parser resolves "." and "..", and their percent-encoded spellings,
  // as path segments. buildPath encodes "/" and "%", which disarms every
  // spelling but the two bare ones, and validate turns those away.
  const values = ["../../internal/anything", "%2e%2e/%2e%2e/internal/anything", "..%2f..%2finternal", "%2e%2e", ".%2e", ".", "..", " .. "];
  for (const value of values) {
    for (const [id, name] of [["hex", "h3Index"], ["gateway", "address"], ["gateway-coverage", "address"], ["oui-daily", "oui"], ["utilization-geojson", "oui"]]) {
      if (validate({ endpoint: id, params: { [name]: value } }) !== null) continue;
      const { pathname } = new URL(base + buildPath(byId(id), { [name]: value }));
      const prefix = byId(id).path.split("{")[0];
      assert.ok(pathname.startsWith(prefix) && pathname !== prefix, `${id} ${JSON.stringify(value)} -> ${pathname}`);
    }
  }
  for (const value of [".", "..", " .. "]) assert.match(validate({ endpoint: "hex", params: { h3Index: value } }), /cannot be/);
  assert.equal(validate({ endpoint: "hex", params: { h3Index: "%2e%2e/%2e%2e/internal/anything" } }), null);
});

test("call-iot-api takes a documented endpoint and only its own parameters", () => {
  const { validate, inputSchema } = tool("call-iot-api");
  assert.deepEqual(inputSchema.properties.endpoint.enum, ENDPOINTS.map((e) => e.id));
  assert.equal(validate({ endpoint: "health" }), null);
  assert.equal(validate({ endpoint: "search", params: { name: "happy stone" } }), null);
  assert.equal(validate({ endpoint: "oui-daily", params: { oui: 691 } }), null);
  assert.match(validate({ endpoint: "hex" }), /needs h3Index/);
  assert.match(validate({ endpoint: "hex", params: { h3Index: " " } }), /needs h3Index/);
  assert.match(validate({ endpoint: "health", params: { path: "/internal/anything" } }), /no parameters/);
  assert.match(validate({ endpoint: "hex", params: { h3Index: "87195da49ffffff", extra: 1 } }), /"extra" is not one of them/);
  assert.match(validate({ endpoint: "hex", params: { h3Index: ["87195da49ffffff"] } }), /string or a number/);
});

test("find-active-hotspots-in-area validates its area", () => {
  const { validate } = tool("find-active-hotspots-in-area");
  assert.equal(validate({ area: "london" }), null);
  assert.equal(validate({ bbox: [-0.51, 51.28, 0.34, 51.7] }), null);
  assert.notEqual(validate({}), null);
  assert.notEqual(validate({ area: "london", bbox: [-0.51, 51.28, 0.34, 51.7] }), null);
  assert.notEqual(validate({ bbox: [0.34, 51.28, -0.51, 51.7] }), null);
  assert.notEqual(validate({ bbox: [-10, 49, 2, 59] }), null);
});

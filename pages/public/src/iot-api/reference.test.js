import test from "node:test";
import assert from "node:assert/strict";
import { ENDPOINTS, GROUPS, buildPath, defaultValues } from "./reference.js";
import { iotApiTools } from "./webmcpTools.js";

const byId = (id) => ENDPOINTS.find((e) => e.id === id);

test("every endpoint has a unique id, a renderer key and its own content", () => {
  const ids = ENDPOINTS.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set([...ids, ...GROUPS.map((g) => g.id)]).size, ids.length + GROUPS.length, "anchors collide");
  for (const e of ENDPOINTS) {
    assert.ok(e.visual, `${e.id} has no visual`);
    assert.ok(e.notes.length > 0 && e.fields.length > 0, `${e.id} is missing notes or fields`);
    assert.ok(!/—/.test(JSON.stringify(e)), `${e.id} uses an em dash`);
    // Every {placeholder} in the path is a declared path parameter.
    for (const [, name] of e.path.matchAll(/\{(\w+)\}/g)) {
      assert.ok(e.params.some((p) => p.in === "path" && p.name === name), `${e.id}: {${name}} undeclared`);
    }
  }
});

test("buildPath fills path parameters and adds only non-empty query ones", () => {
  assert.equal(buildPath(byId("search"), { name: "happy stone" }), "/v1/gateways?name=happy+stone");
  assert.equal(buildPath(byId("search"), { name: "  " }), "/v1/gateways");
  assert.equal(buildPath(byId("hex"), { h3Index: "87195da49ffffff" }), "/v1/gateways/hex/87195da49ffffff");
  assert.equal(buildPath(byId("gateway"), { address: "a/b?c" }), "/v1/gateways/a%2Fb%3Fc");
  assert.equal(buildPath(byId("oui-daily"), { oui: "691", days: "" }), "/v1/iot/ouis/691/daily");
  assert.equal(buildPath(byId("oui-daily"), defaultValues(byId("oui-daily"))), "/v1/iot/ouis/691/daily?days=60");
});

test("call-iot-api only accepts the public surface", () => {
  const { validate } = iotApiTools.find((t) => t.name === "call-iot-api");
  for (const path of ["/health", "/v1/gateways?name=happy%20stone", "/v1/iot/utilization/oui/63.geojson", "/v1/gateways/hex/87195da49ffffff"]) {
    assert.equal(validate({ path }), null, path);
  }
  for (const path of ["/internal/anything", "/v1/../internal/anything", "https://example.com/v1/x", "/v1/", "/healthz", "/v1/a b"]) {
    assert.notEqual(validate({ path }), null, path);
  }
});

test("find-active-hotspots-in-area validates its area", () => {
  const { validate } = iotApiTools.find((t) => t.name === "find-active-hotspots-in-area");
  assert.equal(validate({ area: "london" }), null);
  assert.equal(validate({ bbox: [-0.51, 51.28, 0.34, 51.7] }), null);
  assert.notEqual(validate({}), null);
  assert.notEqual(validate({ area: "london", bbox: [-0.51, 51.28, 0.34, 51.7] }), null);
  assert.notEqual(validate({ bbox: [0.34, 51.28, -0.51, 51.7] }), null);
  assert.notEqual(validate({ bbox: [-10, 49, 2, 59] }), null);
});

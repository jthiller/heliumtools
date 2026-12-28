import test from "node:test";
import assert from "node:assert/strict";
import { handleMultiGatewayRequest } from "./index.js";

// Documentation addresses (RFC 5737, RFC 3849).
const BOUND = "192.0.2.10:1700";
const REJECTED_V4 = "198.51.100.7:40312";
const REJECTED_V6 = "[2001:db8::7]:40312";

const ROW = {
  mac: "AABBCCDDEEFF0011",
  public_key: "gateway-key",
  region: "US915",
  connected: true,
  connected_seconds: 120,
  last_uplink_seconds_ago: 3,
  uplink_count: 42,
  downlink_count: 7,
  latitude: 1.5,
  longitude: -2.5,
  altitude: 30,
};

const env = { MULTI_GATEWAY_API_KEY: "test-key", MULTI_GATEWAY_HOST: "aggregator.test" };

/**
 * GET /gateways, with `rows` as the US915 region's list and the others down.
 * The Worker's router strips the /multi-gateway prefix before the handler.
 */
async function listGateways(t, rows) {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (new URL(url).port !== "4468") throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify({ gateways: rows }));
  });
  const res = await handleMultiGatewayRequest(
    new Request("https://api.heliumtools.org/gateways"),
    env,
  );
  assert.equal(res.status, 200);
  return res.text();
}

test("/gateways passes on the fields the page reads, and no network address", async (t) => {
  const body = await listGateways(t, [
    {
      ...ROW,
      current_source: BOUND,
      duplicate_sources: [
        { addr: REJECTED_V4, count: 3, seconds_ago: 12 },
        { addr: REJECTED_V6, count: 1, seconds_ago: 90 },
      ],
    },
  ]);

  assert.deepEqual(JSON.parse(body), {
    gateways: [
      {
        ...ROW,
        duplicate_sources: [
          { count: 3, seconds_ago: 12 },
          { count: 1, seconds_ago: 90 },
        ],
      },
    ],
    total: 1,
    connected: 1,
  });
  for (const address of [BOUND, REJECTED_V4, REJECTED_V6]) {
    assert.ok(!body.includes(address), address);
  }
});

test("/gateways leaves out a field it doesn't know", async (t) => {
  const body = await listGateways(t, [{ ...ROW, previous_source: BOUND }]);
  assert.deepEqual(JSON.parse(body).gateways, [ROW]);
});

test("/gateways adds nothing the aggregator left out", async (t) => {
  const { latitude, longitude, altitude, ...noFix } = ROW;
  const row = { ...noFix, connected: false, connected_seconds: null };
  const body = await listGateways(t, [row]);
  assert.deepEqual(JSON.parse(body), { gateways: [row], total: 1, connected: 0 });
});

import test from "node:test";
import assert from "node:assert/strict";
import { handleLookup } from "./lookup.js";
import { keyToAssetKey, iotInfoKey, DATA_ONLY_CONFIG_KEY } from "../../../lib/helium-solana.js";
import {
  ADD_GATEWAY, env, mockFetch, json, FEES, keyToAsset, dataOnlyConfig, dasAsset, MAKER_COLLECTION, MAKER_TREE,
} from "../test/fixtures.js";

// A throwaway key, not a real Hotspot.
const GATEWAY = ADD_GATEWAY.withFees.gateway;

const lookup = () =>
  handleLookup(new Request("https://api.heliumtools.org/iot-onboard/lookup", {
    method: "POST",
    body: JSON.stringify({ onboarding_key: GATEWAY, gateway_pubkey: GATEWAY }),
  }), env);

/**
 * The chain by account address (anything else, e.g. the maker's DC account,
 * doesn't exist), the asset index, and an onboarding server that knows no maker.
 */
function mockLookup(t, { kta = null, iot = null, asset, assetError } = {}) {
  const byAddress = {
    [keyToAssetKey(GATEWAY).toBase58()]: kta,
    [iotInfoKey(GATEWAY).toBase58()]: iot,
    [DATA_ONLY_CONFIG_KEY.toBase58()]: dataOnlyConfig(),
  };
  let assetReads = 0;
  mockFetch(t, {
    rpc: {
      getAccountInfo: ([address]) => {
        const buf = byAddress[address];
        return { context: { slot: 1 }, value: buf ? { data: [buf.toString("base64"), "base64"] } : null };
      },
      getAsset: () => { assetReads++; return assetError ? new Error(assetError) : asset; },
    },
    other: () => json({}, 404),
  });
  return { assetReads: () => assetReads };
}

test("the modes the worker builds are advertised", async (t) => {
  mockLookup(t);
  const body = await (await lookup()).json();
  assert.deepEqual(body.modes, ["full", "data_only"]);
  assert.deepEqual(body.fees, FEES);
});

test("a Hotspot that isn't issued has no issue path, and the asset index isn't read", async (t) => {
  const chain = mockLookup(t);
  const { onchain } = await (await lookup()).json();
  assert.deepEqual(onchain, { issued: false, onboarded: false, has_location: false, issued_via: null });
  assert.equal(chain.assetReads(), 0);
});

test("an asset in a maker's collection was issued through the maker", async (t) => {
  mockLookup(t, { kta: keyToAsset(), asset: dasAsset({ collection: MAKER_COLLECTION, tree: MAKER_TREE }) });
  const { onchain } = await (await lookup()).json();
  assert.deepEqual(onchain, { issued: true, onboarded: false, has_location: false, issued_via: "maker" });
});

test("an asset in the data-only collection was issued data-only", async (t) => {
  mockLookup(t, { kta: keyToAsset(), asset: dasAsset() });
  const { onchain } = await (await lookup()).json();
  assert.equal(onchain.issued_via, "data_only");
});

test("an asset the index can't return leaves the issue path unknown, not the lookup failed", async (t) => {
  mockLookup(t, { kta: keyToAsset(), assetError: "Asset Not Found" });
  const res = await lookup();
  assert.equal(res.status, 200);
  const { onchain } = await res.json();
  assert.equal(onchain.issued, true);
  assert.equal(onchain.issued_via, null);
});

test("an onboarded Hotspot's issue path isn't looked up", async (t) => {
  const iot = Buffer.alloc(64);
  iot[41] = 1; // location is Some
  const chain = mockLookup(t, { kta: keyToAsset(), iot, asset: dasAsset() });
  const { onchain } = await (await lookup()).json();
  assert.deepEqual(onchain, { issued: true, onboarded: true, has_location: true, issued_via: null });
  assert.equal(chain.assetReads(), 0);
});

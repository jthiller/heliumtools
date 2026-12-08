import test from "node:test";
import assert from "node:assert/strict";
import { handleLookup } from "./lookup.js";
import { keyToAssetKey, iotInfoKey, DATA_ONLY_CONFIG_KEY } from "../../../lib/helium-solana.js";
import {
  ADD_GATEWAY, env, mockFetch, accounts, json, FEES, keyToAsset, dataOnlyConfig, iotInfo, dasAsset,
  MAKER_COLLECTION, MAKER_TREE,
} from "../test/fixtures.js";

// A throwaway key, not a real Hotspot.
const GATEWAY = ADD_GATEWAY.withFees.gateway;

const lookup = (body = { onboarding_key: GATEWAY, gateway_pubkey: GATEWAY }) =>
  handleLookup(new Request("https://api.heliumtools.org/iot-onboard/lookup", { method: "POST", body: JSON.stringify(body) }), env);

/**
 * The chain by account address, the asset index, and an onboarding server that
 * knows no maker. Returns how many times the asset index was read.
 */
function mockLookup(t, { kta = null, iot = null, asset, assetError, rpcError, makerServer = () => json({}, 404) } = {}) {
  const byAddress = {
    [keyToAssetKey(GATEWAY).toBase58()]: kta,
    [iotInfoKey(GATEWAY).toBase58()]: iot,
    [DATA_ONLY_CONFIG_KEY.toBase58()]: dataOnlyConfig(),
  };
  const reads = { asset: 0 };
  mockFetch(t, {
    rpc: {
      getMultipleAccounts: ([addresses]) =>
        rpcError ? new Error("rate limited") : accounts(addresses.map((a) => byAddress[a] ?? null)),
      getAsset: () => { reads.asset++; return assetError ? new Error(assetError) : asset; },
    },
    other: makerServer,
  });
  return reads;
}

const modesOf = async (mock, t) => {
  mockLookup(t, mock);
  return (await (await lookup()).json()).modes;
};

test("a Hotspot that isn't issued can still go either way, and the asset index isn't read", async (t) => {
  const reads = mockLookup(t);
  const body = await (await lookup()).json();
  assert.deepEqual(body.onchain, { issued: false, onboarded: false, has_location: false });
  assert.deepEqual(body.modes, ["full", "data_only"]);
  assert.deepEqual(body.fees, FEES);
  assert.equal(reads.asset, 0);
});

test("an issued Hotspot is locked to the mode its asset was minted for", async (t) => {
  assert.deepEqual(
    await modesOf({ kta: keyToAsset(), asset: dasAsset({ collection: MAKER_COLLECTION, tree: MAKER_TREE }) }, t),
    ["full"],
  );
  assert.deepEqual(await modesOf({ kta: keyToAsset(), asset: dasAsset() }, t), ["data_only"]);
});

test("an issued Hotspot the asset index can't describe has no mode, rather than a guessed one", async (t) => {
  for (const mock of [{ assetError: "Asset Not Found" }, { assetError: "upstream timeout" }, { asset: null }]) {
    mockLookup(t, { kta: keyToAsset(), ...mock });
    const res = await lookup();
    assert.equal(res.status, 200, JSON.stringify(mock));
    const body = await res.json();
    assert.equal(body.onchain.issued, true);
    assert.deepEqual(body.modes, [], JSON.stringify(mock));
  }
});

test("an onboarded Hotspot's mode comes from its IoT info, without the asset index", async (t) => {
  const reads = mockLookup(t, { kta: keyToAsset(), iot: iotInfo({ location: true, full: true }) });
  const full = await (await lookup()).json();
  assert.deepEqual(full.onchain, { issued: true, onboarded: true, has_location: true });
  assert.deepEqual(full.modes, ["full"]);
  assert.equal(reads.asset, 0);

  mockLookup(t, { kta: keyToAsset(), iot: iotInfo({ location: false, full: false }) });
  const dataOnly = await (await lookup()).json();
  assert.deepEqual(dataOnly.onchain, { issued: true, onboarded: true, has_location: false });
  assert.deepEqual(dataOnly.modes, ["data_only"]);
});

test("without the Hotspot's key nothing on chain is known, so no mode is offered", async (t) => {
  mockLookup(t);
  const body = await (await lookup({ onboarding_key: GATEWAY })).json();
  assert.deepEqual(body.modes, []);
});

test("a Hotspot the onboarding server doesn't know has no maker", async (t) => {
  mockLookup(t);
  const res = await lookup();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).maker, null);
});

test("a maker that couldn't be asked fails the lookup, rather than reading as a maker with no DC", async (t) => {
  const timeout = () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); };
  for (const makerServer of [timeout, () => json({}, 503)]) {
    mockLookup(t, { makerServer });
    assert.equal((await lookup()).status, 500);
  }
});

test("an RPC error fails the lookup instead of reading as a Hotspot that was never issued", async (t) => {
  mockLookup(t, { rpcError: true });
  assert.equal((await lookup()).status, 500);
});

import test from "node:test";
import assert from "node:assert/strict";
import { VersionedTransaction } from "@solana/web3.js";
import { handleOnboard } from "./onboard.js";
import { ENTITY_MANAGER, anchorDiscriminator } from "../../../lib/helium-solana.js";
import {
  ADD_GATEWAY, env, mockFetch, accounts, accountInfo, json, tokenAccount, keyToAsset, dataOnlyConfig,
  iotInfo, merkleTreeAccount, dasAsset, DAS_PROOF, LATEST_BLOCKHASH, MAKER_COLLECTION, MAKER_TREE, key,
} from "../test/fixtures.js";

// Throwaway keys: nobody's wallet, and no real Hotspot.
const OWNER = key(60).toBase58();
const GATEWAY = ADD_GATEWAY.withFees.gateway;
const LOCATION = "8c283082aa5b1ff";

const onboard = (body) =>
  handleOnboard(new Request("https://api.heliumtools.org/iot-onboard/onboard", { method: "POST", body: JSON.stringify(body) }), env);

// ---------------------------------------------------------------- full mode

/**
 * `list` answers the handler's batched read in its order: [keyToAsset, iotInfo,
 * owner's DC account]. Returns the calls made to the onboarding server.
 */
function mockFull(t, list, { rpcError } = {}) {
  return mockFetch(t, {
    rpc: { getMultipleAccounts: rpcError ? new Error("rate limited") : accounts(list) },
    other: () => json({ data: { solanaTransactions: [[1, 2, 3]] } }),
  });
}

const ISSUED = keyToAsset();

test("a wallet short on DC is refused with the numbers, and no transaction is built", async (t) => {
  const built = mockFull(t, [ISSUED, null, tokenAccount(368_655)]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION, elevation: 5, gain: 12 });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), {
    error: "Your wallet has 368,655 DC. This onboard burns 1,100,000 DC.",
    code: "insufficient_dc",
    required_dc: 1_100_000,
    balance_dc: "368655",
  });
  assert.equal(built.length, 0);
});

test("a wallet with no DC account reads as zero DC", async (t) => {
  const built = mockFull(t, [ISSUED, null, null]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.code, "insufficient_dc");
  assert.equal(body.balance_dc, "0");
  assert.equal(built.length, 0);
});

test("a wallet holding exactly the fee goes through, as the payer", async (t) => {
  const built = mockFull(t, [ISSUED, null, tokenAccount(1_100_000)]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION, elevation: 5, gain: 12 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { already_onboarded: false, mode: "full", transactions: ["AQID"] });
  assert.deepEqual(built.map((c) => c.body), [{
    entityKey: GATEWAY,
    payer: OWNER,
    location: BigInt("0x" + LOCATION).toString(),
    elevation: 5,
    gain: 12,
  }]);
});

test("the DC balance is read at confirmed, where a top-up lands first", async (t) => {
  let commitment;
  mockFetch(t, {
    rpc: {
      getMultipleAccounts: ([, config]) => {
        commitment = config?.commitment;
        return accounts([ISSUED, null, tokenAccount(1_100_000)]);
      },
    },
    other: () => json({ data: { solanaTransactions: [[1, 2, 3]] } }),
  });
  await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION });
  assert.equal(commitment, "confirmed");
});

test("without a location only the base fee is needed", async (t) => {
  mockFull(t, [ISSUED, null, tokenAccount(999_999)]);
  const short = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true });
  assert.equal(short.status, 400);
  assert.equal((await short.json()).required_dc, 1_000_000);

  const built = mockFull(t, [ISSUED, null, tokenAccount(1_000_000)]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true });
  assert.equal(res.status, 200);
  assert.deepEqual(built.map((c) => c.body), [{ entityKey: GATEWAY, payer: OWNER }]);
});

test("when the maker pays, the owner's DC balance isn't checked and no payer is sent", async (t) => {
  const built = mockFull(t, [ISSUED, null, null]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, location: LOCATION, elevation: 5, gain: 12 });
  assert.equal(res.status, 200);
  assert.equal(built.length, 1);
  assert.equal("payer" in built[0].body, false);
});

test("an RPC error fails the request instead of reading as an empty wallet", async (t) => {
  const built = mockFull(t, [], { rpcError: true });
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, undefined);
  assert.equal(built.length, 0);
});

test("a Hotspot that isn't issued yet is still refused first", async (t) => {
  mockFull(t, [null, null, tokenAccount(5_000_000)]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, user_pays: true, location: LOCATION });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not yet issued/);
});

test("an onboarded Hotspot never gets another onboard, whatever is asked", async (t) => {
  // Both onboard instructions create the IoT info account, so a second one can
  // only fail on chain. Neither a location nor a short wallet changes the answer.
  for (const body of [
    { location: LOCATION, elevation: 5, gain: 12 },
    { user_pays: true, location: LOCATION },
    { mode: "data_only", location: LOCATION },
    {},
  ]) {
    const built = mockFull(t, [ISSUED, iotInfo(), null, dataOnlyConfig()]);
    const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, ...body });
    assert.deepEqual(await res.json(), { already_onboarded: true, has_location: false }, JSON.stringify(body));
    assert.equal(built.length, 0, JSON.stringify(body));
  }

  mockFull(t, [ISSUED, iotInfo({ location: true }), null]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, location: LOCATION });
  assert.deepEqual(await res.json(), { already_onboarded: true, has_location: true });
});

test("an unknown mode is refused", async (t) => {
  const built = mockFull(t, [ISSUED, null, tokenAccount(5_000_000)]);
  const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, mode: "cheap", location: LOCATION });
  assert.equal(res.status, 400);
  assert.equal(built.length, 0);
});

test("a gain the network would reject, or a fractional elevation, is refused before anything is built", async (t) => {
  // gain is dBi x 10: the network takes 10 to 150.
  for (const [bad, message] of [
    [{ gain: 9 }, /between 1 and 15 dBi/],
    [{ gain: 151 }, /between 1 and 15 dBi/],
    [{ gain: 12.5 }, /between 1 and 15 dBi/],
    [{ gain: "12" }, /between 1 and 15 dBi/],
    [{ elevation: 5.5 }, /whole number/],
  ]) {
    for (const mode of ["full", "data_only"]) {
      const built = mockFetch(t, { other: () => json({ data: { solanaTransactions: [[1, 2, 3]] } }) }); // any RPC call errors
      const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, mode, location: LOCATION, elevation: 5, gain: 12, ...bad });
      assert.equal(res.status, 400, JSON.stringify({ bad, mode }));
      assert.match((await res.json()).error, message);
      assert.equal(built.length, 0);
    }
  }

  // The ends of the range, and no gain or elevation at all, go through.
  for (const ok of [{ gain: 10 }, { gain: 150 }, { gain: undefined, elevation: undefined }, { elevation: 0 }, { elevation: -3 }]) {
    mockFull(t, [ISSUED, null, null]);
    const res = await onboard({ owner: OWNER, gateway_pubkey: GATEWAY, location: LOCATION, elevation: 5, gain: 12, ...ok });
    assert.equal(res.status, 200, JSON.stringify(ok));
  }
});

// ----------------------------------------------------------- data-only mode

/**
 * The chain for a data-only onboard: the batched read [keyToAsset, iotInfo,
 * DC account, DataOnlyConfig], the asset index, and the merkle tree. Nothing
 * but the RPC is mocked, so a call to the onboarding server fails the test.
 * Returns how many times the proof and the tree account were read.
 */
function mockDataOnly(t, { dc = 100_000, tree, asset = dasAsset({ owner: OWNER, tree }), assetError, proofError } = {}) {
  const reads = { proof: 0, tree: 0 };
  mockFetch(t, {
    rpc: {
      getMultipleAccounts: accounts([keyToAsset(), null, tokenAccount(dc), dataOnlyConfig(tree)]),
      getAsset: assetError ? new Error(assetError) : asset,
      getAssetProof: () => { reads.proof++; return proofError ? new Error(proofError) : DAS_PROOF; },
      getLatestBlockhash: LATEST_BLOCKHASH,
      getAccountInfo: () => { reads.tree++; return accountInfo(merkleTreeAccount()); },
    },
  });
  return reads;
}

const dataOnlyBody = (over = {}) => ({
  owner: OWNER, gateway_pubkey: GATEWAY, mode: "data_only", location: LOCATION, elevation: 5, gain: 12, ...over,
});

test("data-only: builds the data-only onboard here, paid and signed by the owner alone", async (t) => {
  mockDataOnly(t);
  const res = await onboard(dataOnlyBody());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.already_onboarded, false);
  assert.equal(body.mode, "data_only");
  assert.equal(body.transactions.length, 1);

  const tx = VersionedTransaction.deserialize(Buffer.from(body.transactions[0], "base64"));
  const keys = tx.message.staticAccountKeys;
  const ixs = tx.message.compiledInstructions;
  assert.equal(keys[0].toBase58(), OWNER);
  assert.equal(tx.message.header.numRequiredSignatures, 1);
  assert.equal(ixs.length, 3);
  assert.ok(keys[ixs[2].programIdIndex].equals(ENTITY_MANAGER));
  assert.deepEqual(Buffer.from(ixs[2].data.subarray(0, 8)), anchorDiscriminator("onboard_data_only_iot_hotspot_v0"));
  // 19 fixed accounts, then the three proof nodes (the tree has no canopy).
  assert.equal(ixs[2].accountKeyIndexes.length, 19 + 3);
  // The instruction ends with Some(location), Some(elevation), Some(gain).
  const tail = Buffer.from(ixs[2].data.subarray(ixs[2].data.length - 19));
  assert.equal(tail[0], 1);
  assert.equal(tail.readBigUInt64LE(1), BigInt("0x" + LOCATION));
  assert.equal(tail.readInt32LE(10), 5);
  assert.equal(tail.readInt32LE(15), 12);
});

test("data-only: the owner always pays, at the data-only fee", async (t) => {
  const reads = mockDataOnly(t, { dc: 99_999 });
  const res = await onboard(dataOnlyBody({ user_pays: false }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), {
    error: "Your wallet has 99,999 DC. This onboard burns 100,000 DC.",
    code: "insufficient_dc",
    required_dc: 100_000,
    balance_dc: "99999",
  });
  assert.equal(reads.proof, 0);
});

test("data-only: a maker-issued Hotspot is refused, before its proof is fetched", async (t) => {
  const reads = mockDataOnly(t, { asset: dasAsset({ owner: OWNER, collection: MAKER_COLLECTION, tree: MAKER_TREE }) });
  const res = await onboard(dataOnlyBody());
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, "not_data_only");
  assert.equal(body.transactions, undefined);
  assert.equal(reads.proof, 0);
});

test("data-only: a Hotspot in an earlier data-only tree is refused", async (t) => {
  mockDataOnly(t, { asset: dasAsset({ owner: OWNER, tree: key(77) }) });
  const res = await onboard(dataOnlyBody());
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "stale_data_only_tree");
});

test("data-only: a Hotspot the wallet doesn't own is refused", async (t) => {
  mockDataOnly(t, { asset: dasAsset({ owner: key(78).toBase58() }) });
  const res = await onboard(dataOnlyBody());
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, "not_owner");
});

test("data-only: an asset the index doesn't have yet is a retryable 409", async (t) => {
  for (const mock of [
    { assetError: "Asset Not Found" },
    { assetError: "Database Error: RecordNotFound" },
    { asset: null },
    { asset: { id: "x", ownership: {} } }, // indexed, owner not filled in yet
    { proofError: "Asset Proof Not Found" },
  ]) {
    const reads = mockDataOnly(t, mock);
    const res = await onboard(dataOnlyBody());
    assert.equal(res.status, 409, JSON.stringify(mock));
    assert.equal((await res.json()).code, "asset_not_indexed", JSON.stringify(mock));
    assert.equal(reads.proof, mock.proofError ? 1 : 0, JSON.stringify(mock));
  }
});

test("data-only: any other asset index failure is a 500", async (t) => {
  // "Method not found" is the RPC not serving the asset index: waiting won't help.
  for (const assetError of ["upstream timeout", "Method not found"]) {
    mockDataOnly(t, { assetError });
    const res = await onboard(dataOnlyBody());
    assert.equal(res.status, 500, assetError);
    assert.equal((await res.json()).code, undefined, assetError);
  }
});

test("data-only: a tree's account is downloaded once, then its canopy depth is remembered", async (t) => {
  const tree = key(90); // a tree no other test has built for
  const first = mockDataOnly(t, { tree });
  assert.equal((await onboard(dataOnlyBody())).status, 200);
  assert.equal(first.tree, 1);

  const second = mockDataOnly(t, { tree });
  assert.equal((await onboard(dataOnlyBody())).status, 200);
  assert.equal(second.tree, 0);
});

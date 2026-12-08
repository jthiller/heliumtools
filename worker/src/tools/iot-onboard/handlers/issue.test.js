import test from "node:test";
import assert from "node:assert/strict";
import { VersionedTransaction, ComputeBudgetProgram } from "@solana/web3.js";
import { handleIssue } from "./issue.js";
import { ECC_VERIFIER, ECC_VERIFIER_URL, ENTITY_MANAGER, anchorDiscriminator } from "../../../lib/helium-solana.js";
import {
  ADD_GATEWAY, env, mockFetch, accounts, json, dataOnlyConfig, keyToAsset, LATEST_BLOCKHASH,
} from "../test/fixtures.js";

const FX = ADD_GATEWAY.withFees;

const issue = (body) =>
  handleIssue(new Request("https://api.heliumtools.org/iot-onboard/issue", { method: "POST", body: JSON.stringify(body) }), env);

const dataOnlyBody = (over = {}) => ({
  owner: FX.owner, gateway_pubkey: FX.gateway, add_gateway_txn: FX.base64, mode: "data_only", ...over,
});

/**
 * The chain as a not-yet-issued Hotspot sees it, and a verifier that signs what
 * it is sent. Returns the calls that left the RPC: only the verifier is
 * expected, so anything else fails the test.
 */
function mockUnissued(t, { kta = null, verifier } = {}) {
  return mockFetch(t, {
    rpc: { getMultipleAccounts: accounts([kta, dataOnlyConfig()]), getLatestBlockhash: LATEST_BLOCKHASH },
    other: (url, init) => {
      assert.equal(url, `${ECC_VERIFIER_URL}/verify`);
      return verifier ? verifier() : json({ transaction: JSON.parse(init.body).transaction });
    },
  });
}

test("data-only: the verifier gets the Hotspot's signature over the unsigned message", async (t) => {
  const calls = mockUnissued(t);
  const res = await issue(dataOnlyBody());
  assert.equal(res.status, 200);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.msg, FX.unsignedMsgHex);
  assert.equal(calls[0].body.signature, FX.signatureHex);

  // What it is asked to sign: compute limit, compute price, then the data-only
  // issue for this Hotspot, paid by the owner. The verifier refuses any other shape.
  const tx = VersionedTransaction.deserialize(Buffer.from(calls[0].body.transaction, "hex"));
  const keys = tx.message.staticAccountKeys;
  const ixs = tx.message.compiledInstructions;
  assert.equal(ixs.length, 3);
  assert.ok(keys[ixs[0].programIdIndex].equals(ComputeBudgetProgram.programId));
  assert.ok(keys[ixs[1].programIdIndex].equals(ComputeBudgetProgram.programId));
  assert.ok(keys[ixs[2].programIdIndex].equals(ENTITY_MANAGER));
  assert.deepEqual(Buffer.from(ixs[2].data.subarray(0, 8)), anchorDiscriminator("issue_data_only_entity_v0"));
  assert.equal(keys[0].toBase58(), FX.owner);
  assert.equal(tx.message.recentBlockhash, LATEST_BLOCKHASH.value.blockhash);

  // Two signers: the owner (fee payer, writable) and the verifier (read-only).
  const { numRequiredSignatures, numReadonlySignedAccounts } = tx.message.header;
  assert.equal(numRequiredSignatures, 2);
  assert.equal(numReadonlySignedAccounts, 1);
  assert.ok(keys[1].equals(ECC_VERIFIER));

  // The page receives what the verifier returned, and which mode it is.
  assert.deepEqual(await res.json(), {
    already_issued: false,
    mode: "data_only",
    transactions: [Buffer.from(calls[0].body.transaction, "hex").toString("base64")],
  });
});

test("data-only: a signature for another Hotspot is refused before the verifier is asked", async (t) => {
  const calls = mockUnissued(t);
  const res = await issue(dataOnlyBody({ gateway_pubkey: ADD_GATEWAY.withPlaceholders.gateway }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /different Hotspot/);
  assert.equal(calls.length, 0);
});

test("data-only: a signature made for another wallet is refused", async (t) => {
  const calls = mockUnissued(t);
  const res = await issue(dataOnlyBody({ owner: ADD_GATEWAY.withPlaceholders.owner }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /different wallet/);
  assert.equal(calls.length, 0);
});

test("data-only: bytes that aren't a signed add gateway are refused", async (t) => {
  const calls = mockUnissued(t);
  const res = await issue(dataOnlyBody({ add_gateway_txn: Buffer.from("processing").toString("base64") }));
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test("data-only: an already issued Hotspot short-circuits", async (t) => {
  const calls = mockUnissued(t, { kta: keyToAsset() });
  const res = await issue(dataOnlyBody());
  assert.deepEqual(await res.json(), { already_issued: true });
  assert.equal(calls.length, 0);
});

test("data-only: the verifier rejecting the signature is a 400 with a code", async (t) => {
  mockUnissued(t, { verifier: () => new Response("", { status: 400 }) });
  const res = await issue(dataOnlyBody());
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "bad_gateway_signature");
});

test("data-only: a verifier outage is a 500, not a signature problem", async (t) => {
  mockUnissued(t, { verifier: () => new Response("", { status: 503 }) });
  const res = await issue(dataOnlyBody());
  assert.equal(res.status, 500);
  assert.equal((await res.json()).code, undefined);
});

test("data-only: an RPC error is a 500, and the verifier isn't asked", async (t) => {
  const calls = mockFetch(t, { rpc: { getLatestBlockhash: LATEST_BLOCKHASH } }); // getMultipleAccounts errors
  const res = await issue(dataOnlyBody());
  assert.equal(res.status, 500);
  assert.equal(calls.length, 0);
});

test("an unknown mode is refused", async (t) => {
  const calls = mockUnissued(t);
  const res = await issue(dataOnlyBody({ mode: "cheap" }));
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test("a request with no mode is refused, not taken for a maker issue", async (t) => {
  // What a page from before data-only existed sends. Issuing is permanent, so
  // the mode is never guessed for it.
  const calls = mockFetch(t, { other: () => json({ data: { solanaTransactions: [[1, 2, 3]] } }) });
  const res = await issue({ owner: FX.owner, gateway_pubkey: FX.gateway, add_gateway_txn: FX.base64 });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.code, "mode_required");
  assert.match(body.error, /Reload/);
  assert.equal(calls.length, 0);
});

test("full: the issue goes to the onboarding server, and says it built full", async (t) => {
  const calls = mockFetch(t, {
    rpc: { getAccountInfo: { context: { slot: 1 }, value: null } },
    other: () => json({ data: { solanaTransactions: [[1, 2, 3]] } }),
  });
  const res = await issue({ owner: FX.owner, gateway_pubkey: FX.gateway, add_gateway_txn: FX.base64, mode: "full" });
  assert.deepEqual(await res.json(), { already_issued: false, mode: "full", transactions: ["AQID"] });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /onboarding\.dewi\.org\/api\/v3\/transactions\/create-hotspot$/);
  assert.deepEqual(calls[0].body, { transaction: FX.base64 });
});

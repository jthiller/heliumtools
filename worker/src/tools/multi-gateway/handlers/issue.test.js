import test from "node:test";
import assert from "node:assert/strict";

// web3.js reads globalThis.fetch once, when it is first imported, and a
// `new Connection(url)` keeps calling that function. So a fetch mock installed
// later never sees the handler's RPC calls. Put a forwarder in place before
// anything imports web3.js: it calls whatever globalThis.fetch is at call time.
// That is why the imports below are dynamic.
const nativeFetch = globalThis.fetch;
const forward = (...args) => (globalThis.fetch === forward ? nativeFetch : globalThis.fetch)(...args);
globalThis.fetch = forward;

const { default: bs58 } = await import("bs58");
const { handleIssueAndOnboard } = await import("./issue.js");
const { ECC_VERIFIER_URL, DATA_ONLY_CONFIG_KEY, heliumWalletKey } = await import("../../../lib/helium-solana.js");
const {
  ADD_GATEWAY, env, key, mockFetch, json, accountInfo, dataOnlyConfig, keyToAsset, LATEST_BLOCKHASH,
} = await import("../../iot-onboard/test/fixtures.js");

const MAC = "647FDAFFFE02E8A7";
const AGGREGATOR = "http://hotspot.heliumtools.org:4468";
const GATEWAY = ADD_GATEWAY.withFees.gateway;
// The 33-byte key inside the base58check address: version byte and checksum dropped.
const GATEWAY_BIN = Buffer.from(bs58.decode(GATEWAY)).subarray(1, -4);
const WALLET = key(7);
const SIGNATURE_HEX = "ab".repeat(64);
const mgEnv = { ...env, MULTI_GATEWAY_API_KEY: "read-key", MULTI_GATEWAY_WRITE_API_KEY: "write-key" };

const issue = () =>
  handleIssueAndOnboard(
    MAC,
    new Request(`https://api.heliumtools.org/multi-gateway/gateways/${MAC}/issue`, {
      method: "POST",
      body: JSON.stringify({ owner: WALLET.toBase58() }),
    }),
    mgEnv,
  );

/** One length-delimited protobuf field. */
const field = (number, bytes) => Buffer.concat([Buffer.from([(number << 3) | 2, bytes.length]), bytes]);

/**
 * The aggregator's add-gateway message as its `create_add_gateway_txn` builds
 * it: the base58-decoded `owner` and `payer` written as given, around its own
 * gateway key (fields 1, 2 and 5).
 */
const addGatewayMsg = ({ owner, payer }) =>
  Buffer.concat([field(1, Buffer.from(bs58.decode(owner))), field(2, GATEWAY_BIN), field(5, Buffer.from(bs58.decode(payer)))]);

/**
 * The aggregator (one region has the gateway), the chain and a verifier that
 * signs what it is sent. `message` turns the aggregator's `/add` request body
 * into the message it answers with. Returns the calls that left the RPC.
 */
function mockAll(t, { kta = null, message = addGatewayMsg } = {}) {
  return mockFetch(t, {
    rpc: {
      getAccountInfo: ([address]) => accountInfo(address === DATA_ONLY_CONFIG_KEY.toBase58() ? dataOnlyConfig() : kta),
      getLatestBlockhash: LATEST_BLOCKHASH,
    },
    other: (url, init) => {
      if (url === `${AGGREGATOR}/gateways/${MAC}`) return json({ mac: MAC, public_key: GATEWAY });
      if (url === `${AGGREGATOR}/gateways/${MAC}/add`) {
        assert.equal(init.headers["X-API-Key"], "write-key");
        return json({ unsigned_msg: message(JSON.parse(init.body)).toString("hex"), gateway_signature: SIGNATURE_HEX });
      }
      if (url === `${ECC_VERIFIER_URL}/verify`) return json({ transaction: JSON.parse(init.body).transaction });
      return json({ error: "not found" }, 404); // the regions that don't have the gateway
    },
  });
}

const callsTo = (calls, url) => calls.filter((c) => c.url === url);

test("the aggregator is sent the wallet as a Helium key, and the verifier gets a message that names it", async (t) => {
  const calls = mockAll(t);
  const res = await issue();
  assert.equal(res.status, 200);

  // Owner and payer: 0x01 then the 32 wallet bytes, base58. Not the Solana address.
  const heliumOwner = bs58.encode(Buffer.concat([Buffer.from([1]), WALLET.toBuffer()]));
  assert.notEqual(heliumOwner, WALLET.toBase58());
  const [add] = callsTo(calls, `${AGGREGATOR}/gateways/${MAC}/add`);
  assert.deepEqual(add.body, { owner: heliumOwner, payer: heliumOwner });

  const [verify] = callsTo(calls, `${ECC_VERIFIER_URL}/verify`);
  assert.ok(verify.body.msg.startsWith(`0a21${heliumWalletKey(WALLET).toString("hex")}`));
  assert.equal(verify.body.signature, SIGNATURE_HEX);

  assert.deepEqual(await res.json(), {
    gateway: GATEWAY,
    already_issued: false,
    transactions: [{ type: "issue", transaction: Buffer.from(verify.body.transaction, "hex").toString("base64") }],
  });
});

test("a message that names the wallet as 32 raw bytes is refused before the verifier is asked", async (t) => {
  // An aggregator that writes the bare Solana key, whatever it was sent.
  const rawOwner = () => addGatewayMsg({ owner: WALLET.toBase58(), payer: WALLET.toBase58() });
  const calls = mockAll(t, { message: rawOwner });
  const res = await issue();
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /does not name this wallet as its owner/);
  assert.equal(callsTo(calls, `${ECC_VERIFIER_URL}/verify`).length, 0);
});

test("an issued gateway is reported as issued, with no verifier call", async (t) => {
  const calls = mockAll(t, { kta: keyToAsset() });
  const res = await issue();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { gateway: GATEWAY, already_issued: true, transactions: [] });
  assert.equal(callsTo(calls, `${ECC_VERIFIER_URL}/verify`).length, 0);
});

/**
 * Shared fixtures and fetch mocks for the iot-onboard tests.
 *
 * The two ADD_GATEWAY fixtures were produced with Helium's own
 * `@helium/transactions` (AddGatewayV1, gateway-signed, `toString()`), from
 * throwaway keys. `unsignedMsgHex` is what the onboarding server hands the ECC
 * verifier for the same transaction: `blockchain_txn_add_gateway_v1.encode(
 * txn.toProto(true))`. The decoder has to reproduce it byte for byte.
 */
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import {
  CONFIG_COLLECTION_OFFSET, CONFIG_MERKLE_OFFSET, KTA_ASSET_OFFSET, IOT_INFO_LOCATION_OFFSET,
} from "../../../lib/helium-solana.js";

export const ADD_GATEWAY = {
  // Carries 64-byte placeholder owner and payer signatures, which must be dropped.
  withPlaceholders: {
    base64: "CrECCiEBiyN9eI6Oqu9VDG0SWCP6RfH9X8KbLIi9+HERlHH8ExISIQH9FyQ4WqDHW2T7eM1gL6HZkf3r92sTxY7XAurINen2GBpAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACJA6ZR5Am8N7nA+zb2AHRzq6pfeGiyXj4y416sXc+IISsQq/ZOpqbXQiLIroLYnKQZIkVacvY5+QucKvD/Ze0C7DyohAYsjfXiOjqrvVQxtElgj+kXx/V/CmyyIvfhxEZRx/BMSMkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOAE=",
    gateway: "14sD2nxxY2Kn6bkDseZbTJkHVYATt5r6JhEqYgcjELiDgoEcPpk",
    owner: "AN94LscMkJKdyDJi7kwjeE6NNz6guR56zDnsPmx25pe5",
    unsignedMsgHex: "0a21018b237d788e8eaaef550c6d125823fa45f1fd5fc29b2c88bdf871119471fc1312122101fd1724385aa0c75b64fb78cd602fa1d991fdebf76b13c58ed702eac835e9f6182a21018b237d788e8eaaef550c6d125823fa45f1fd5fc29b2c88bdf871119471fc13123801",
    signatureHex: "e99479026f0dee703ecdbd801d1ceaea97de1a2c978f8cb8d7ab1773e2084ac42afd93a9a9b5d088b22ba0b62729064891569cbd8e7e42e70abc3fd97b40bb0f",
  },
  // Only the gateway signature, plus non-zero staking fee and fee varints.
  withFees: {
    base64: "CrQBCiEBAU5NkixZajgK38nu1yLoNYIvEjZ2FpPkurth4a+7BPESIQFDpy5xRAF2LfZraMJt+98mgqrsnyR07KRhPkJKD7r9PCJAR1pfGda0vMGaTcoURThqjNeOdgVqgsPrBnhFg160EdRqajwJ4ZJx4111Xbo7/Wr2rizJz5mu5UA9u6EnrnJ2AiohAQFOTZIsWWo4Ct/J7tci6DWCLxI2dhaT5Lq7YeGvuwTxOICS9AFA6PsD",
    gateway: "13TYHQTaCeiXX8V9mvBXTechJ6eqJPDK8fqfxu3ycdwL74VjkxN",
    owner: "66fEp6X3QADW85WJ5CLDFzJvMrC44xUjPdanizFxJSC",
    unsignedMsgHex: "0a2101014e4d922c596a380adfc9eed722e835822f1236761693e4babb61e1afbb04f112210143a72e714401762df66b68c26dfbdf2682aaec9f2474eca4613e424a0fbafd3c2a2101014e4d922c596a380adfc9eed722e835822f1236761693e4babb61e1afbb04f1388092f40140e8fb03",
    signatureHex: "475a5f19d6b4bcc19a4dca1445386a8cd78e76056a82c3eb067845835eb411d46a6a3c09e19271e35d755dba3bfd6af6ae2cc9cf99aee5403dbba127ae727602",
  },
};

const RPC_URL = "https://rpc.example/?api-key=SECRET-KEY";
export const FEES = { full: { base: 1_000_000, location: 100_000 }, data_only: { base: 50_000, location: 50_000 } };
export const env = { SOLANA_RPC_URL: RPC_URL, KV: { get: async () => FEES, put: async () => {} } };

/** A deterministic, valid public key for a one-byte seed. */
export const key = (seed) => new PublicKey(Buffer.alloc(32, seed));

const DATA_ONLY_COLLECTION = key(21);
export const DATA_ONLY_TREE = key(22);
export const MAKER_COLLECTION = key(23);
export const MAKER_TREE = key(24);
const ASSET_ID = key(25);

/** DataOnlyConfigV0 bytes naming the data-only collection and `tree` as its current tree. */
export function dataOnlyConfig(tree = DATA_ONLY_TREE) {
  const buf = Buffer.alloc(CONFIG_MERKLE_OFFSET + 32 + 16);
  DATA_ONLY_COLLECTION.toBuffer().copy(buf, CONFIG_COLLECTION_OFFSET);
  tree.toBuffer().copy(buf, CONFIG_MERKLE_OFFSET);
  return buf;
}

/** IotHotspotInfoV0 bytes: an optional location, no elevation or gain, then is_full_hotspot. */
export function iotInfo({ location = false, full = true } = {}) {
  const head = Buffer.alloc(IOT_INFO_LOCATION_OFFSET);
  const loc = location ? Buffer.concat([Buffer.from([1]), Buffer.alloc(8, 7)]) : Buffer.from([0]);
  return Buffer.concat([head, loc, Buffer.from([0, 0, full ? 1 : 0, 0, 0])]);
}

/** KeyToAssetV0 bytes pointing at ASSET_ID. */
export function keyToAsset() {
  const buf = Buffer.alloc(KTA_ASSET_OFFSET + 32 + 8);
  ASSET_ID.toBuffer().copy(buf, KTA_ASSET_OFFSET);
  return buf;
}

/** An SPL token account's bytes holding `amount` (a u64 at offset 64). */
export function tokenAccount(amount) {
  const buf = Buffer.alloc(165);
  buf.writeBigUInt64LE(BigInt(amount), 64);
  return buf;
}

/** A concurrent merkle tree account with depth 3, buffer 8 and no canopy. */
export function merkleTreeAccount() {
  const buf = Buffer.alloc(56 + 24 + 8 * (32 + 3 * 32 + 8) + 3 * 32);
  buf.writeUInt32LE(8, 2);
  buf.writeUInt32LE(3, 6);
  return buf;
}

/** A DAS asset as getAsset returns it. */
export function dasAsset({ collection = DATA_ONLY_COLLECTION, tree = DATA_ONLY_TREE, owner } = {}) {
  return {
    id: ASSET_ID.toBase58(),
    grouping: [{ group_key: "collection", group_value: collection.toBase58() }],
    ownership: { owner },
    compression: {
      tree: tree.toBase58(),
      data_hash: bs58.encode(Buffer.alloc(32, 31)),
      creator_hash: bs58.encode(Buffer.alloc(32, 32)),
      leaf_id: 5,
    },
  };
}

export const DAS_PROOF = {
  root: bs58.encode(Buffer.alloc(32, 33)),
  proof: [key(41), key(42), key(43)].map((k) => k.toBase58()),
};

const realFetch = globalThis.fetch;

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Replace global fetch for one test. JSON-RPC calls to RPC_URL are answered
 * from `rpc`, a map of method name to a result or to `(params) => result`; a
 * method missing from the map answers with a JSON-RPC error. Everything else
 * goes to `other(url, init)`. Returns the calls made to non-RPC URLs.
 */
export function mockFetch(t, { rpc = {}, other } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === RPC_URL) {
      const req = JSON.parse(init.body);
      const handler = rpc[req.method];
      if (handler === undefined) {
        return json({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: `unmocked ${req.method}` } });
      }
      const result = typeof handler === "function" ? handler(req.params) : handler;
      if (result instanceof Error) return json({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: result.message } });
      return json({ jsonrpc: "2.0", id: req.id, result });
    }
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    if (!other) throw new Error(`unexpected fetch ${url}`);
    return other(String(url), init);
  };
  // The real one, not whatever was installed: a test may mock more than once.
  t.after(() => { globalThis.fetch = realFetch; });
  return calls;
}

const rpcAccount = (buf) =>
  buf
    ? { data: [buf.toString("base64"), "base64"], executable: false, lamports: 1, owner: key(1).toBase58(), rentEpoch: 0, space: buf.length }
    : null;

/** getMultipleAccounts result for a list of Buffer | null. */
export const accounts = (list) => ({ context: { slot: 1 }, value: list.map(rpcAccount) });

/** getAccountInfo result for a Buffer | null. */
export const accountInfo = (buf) => ({ context: { slot: 1 }, value: rpcAccount(buf) });

export const LATEST_BLOCKHASH = {
  context: { slot: 1 },
  value: { blockhash: key(50).toBase58(), lastValidBlockHeight: 100 },
};

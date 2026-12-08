/**
 * Data-only issue + onboard, built here rather than by the onboarding server
 * (which only knows the maker path).
 *
 * A data-only Hotspot is minted into the DAO's data-only collection with
 * issue_data_only_entity_v0 and registered with
 * onboard_data_only_iot_hotspot_v0. The wallet pays for both; no maker is
 * involved. The transaction shapes mirror multi-gateway/handlers/issue.js,
 * which runs the same two instructions for gateways that sign through an
 * aggregator; here the signature comes from the Hotspot over Bluetooth.
 */
import { PublicKey, ComputeBudgetProgram, VersionedTransaction, TransactionMessage } from "@solana/web3.js";
import {
  ECC_VERIFIER_URL,
  CONFIG_COLLECTION_OFFSET,
  CONFIG_MERKLE_OFFSET,
  KTA_ASSET_OFFSET,
  buildIssueInstruction,
  buildOnboardInstruction,
  fetchAsset,
  fetchAssetProof,
  getCanopyDepth,
  isDasNotFound,
} from "../../../lib/helium-solana.js";

/** A refusal the caller should pass on as-is: HTTP status, stable code, message. */
export class DataOnlyError extends Error {
  constructor(message, { status, code }) {
    super(message);
    this.name = "DataOnlyError";
    this.status = status;
    this.code = code;
  }
}

/** The collection and current merkle tree out of a DataOnlyConfigV0 account. */
export function parseDataOnlyConfig(data) {
  return {
    collection: new PublicKey(data.subarray(CONFIG_COLLECTION_OFFSET, CONFIG_COLLECTION_OFFSET + 32)),
    merkleTree: new PublicKey(data.subarray(CONFIG_MERKLE_OFFSET, CONFIG_MERKLE_OFFSET + 32)),
  };
}

/** The asset id a KeyToAssetV0 account points at, base58. */
export function assetIdOf(keyToAssetData) {
  return new PublicKey(keyToAssetData.subarray(KTA_ASSET_OFFSET, KTA_ASSET_OFFSET + 32)).toBase58();
}

/** Whether a DAS asset was minted into the data-only collection. */
export function isDataOnlyAsset(asset, config) {
  const collection = asset?.grouping?.find((g) => g.group_key === "collection")?.group_value;
  return collection === config.collection.toBase58();
}

function serialize(owner, blockhash, instruction) {
  const message = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: blockhash,
    // The ECC verifier signs exactly [compute unit limit, compute unit price,
    // issue] and nothing else, so this prefix is part of the contract, not tuning.
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
      instruction,
    ],
  }).compileToLegacyMessage();
  return Buffer.from(new VersionedTransaction(message).serialize());
}

/**
 * The issue transaction, co-signed by the ECC verifier, as base64. The wallet
 * (`owner`) is fee payer and recipient, and still has to sign.
 *
 * @param {object} args
 * @param {PublicKey} args.owner
 * @param {string} args.gateway Hotspot's Helium address (base58)
 * @param {Buffer} args.unsignedMsg bytes the Hotspot signed (decodeAddGateway)
 * @param {Buffer} args.gatewaySignature
 * @param {{collection: PublicKey, merkleTree: PublicKey}} args.config
 * @param {string} args.blockhash a recent blockhash
 */
export async function buildDataOnlyIssueTransaction({ owner, gateway, unsignedMsg, gatewaySignature, config, blockhash }) {
  const wire = serialize(owner, blockhash, buildIssueInstruction(owner, gateway, config.merkleTree, config.collection));

  const res = await fetch(`${ECC_VERIFIER_URL}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction: wire.toString("hex"),
      msg: unsignedMsg.toString("hex"),
      signature: gatewaySignature.toString("hex"),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 400) {
    // The verifier answers 400 for a signature that doesn't match the Hotspot's key.
    throw new DataOnlyError("The Hotspot's signature didn't verify. Reconnect to the Hotspot and try again.", {
      status: 400,
      code: "bad_gateway_signature",
    });
  }
  if (!res.ok) throw new Error(`ECC verifier returned ${res.status}`);

  const signedHex = (await res.json())?.transaction;
  if (!signedHex) throw new Error("ECC verifier returned no transaction");
  return Buffer.from(signedHex, "hex").toString("base64");
}

const notIndexed = () =>
  new DataOnlyError("The new Hotspot isn't indexed yet. Wait a few seconds and try again.", {
    status: 409,
    code: "asset_not_indexed",
  });

/** A Hotspot issued seconds ago exists on chain before the asset index has it. */
const asNotIndexed = (err) => {
  throw isDasNotFound(err) ? notIndexed() : err;
};

// A tree's depth, buffer size and account size are fixed when it is created,
// and a rotated tree is a new address, so its canopy depth never goes stale.
// Remembering it spares downloading the whole tree account (about 160 KB for
// today's tree: depth 14, canopy 11) on every onboard.
const canopyDepthByTree = new Map();

async function canopyDepthOf(connection, merkleTree) {
  const key = merkleTree.toBase58();
  if (!canopyDepthByTree.has(key)) {
    const account = await connection.getAccountInfo(merkleTree);
    if (!account) throw new Error("Merkle tree account not found");
    canopyDepthByTree.set(key, getCanopyDepth(account.data));
  }
  return canopyDepthByTree.get(key);
}

/**
 * The data-only onboard transaction, unsigned, as base64. The wallet (`owner`)
 * is fee payer, DC payer and Hotspot owner.
 *
 * Refuses, before building, the states the program would reject: an asset DAS
 * hasn't indexed yet, one that isn't in the data-only tree, and one the wallet
 * doesn't own. The proof is only fetched once those have passed.
 *
 * @param {import("@solana/web3.js").Connection} connection
 * @param {string} rpcUrl the same RPC, for the DAS calls
 */
export async function buildDataOnlyOnboardTransaction(connection, rpcUrl, { owner, gateway, assetId, config, location, elevation, gain }) {
  const asset = await fetchAsset(rpcUrl, assetId).catch(asNotIndexed);
  // A null or ownerless result is the same not-yet-indexed window.
  if (!asset?.ownership?.owner) throw notIndexed();

  if (!isDataOnlyAsset(asset, config)) {
    throw new DataOnlyError("This Hotspot was issued through its maker, so it can only be onboarded in full.", {
      status: 409,
      code: "not_data_only",
    });
  }
  // onboard_data_only_iot_hotspot_v0 only accepts the config's current tree.
  if (asset.compression?.tree !== config.merkleTree.toBase58()) {
    throw new DataOnlyError(
      "This Hotspot was issued into an earlier data-only tree, which the network no longer onboards from.",
      { status: 409, code: "stale_data_only_tree" },
    );
  }
  if (asset.ownership.owner !== owner.toBase58()) {
    throw new DataOnlyError("The connected wallet doesn't own this Hotspot.", { status: 403, code: "not_owner" });
  }

  const [proof, { blockhash }, canopyDepth] = await Promise.all([
    fetchAssetProof(rpcUrl, assetId).catch(asNotIndexed),
    connection.getLatestBlockhash(),
    canopyDepthOf(connection, config.merkleTree),
  ]);

  const instruction = buildOnboardInstruction(
    owner, gateway, config.merkleTree, asset, proof, canopyDepth,
    { location, elevation, gain },
  );
  return serialize(owner, blockhash, instruction).toString("base64");
}

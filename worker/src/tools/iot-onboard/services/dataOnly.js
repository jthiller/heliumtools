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
  buildIssueInstruction,
  buildOnboardInstruction,
  fetchAsset,
  fetchAssetProof,
  getCanopyDepth,
  rpcConnection,
} from "../../../lib/helium-solana.js";

/** A refusal the caller should pass on as-is: HTTP status, stable code, message. */
export class DataOnlyError extends Error {
  constructor(message, { status = 400, code } = {}) {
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

/** Whether a DAS asset was minted into the data-only collection. */
export function isDataOnlyAsset(asset, config) {
  const collection = asset?.grouping?.find((g) => g.group_key === "collection")?.group_value;
  return collection === config.collection.toBase58();
}

// The ECC verifier signs exactly [compute unit limit, compute unit price, issue]
// and nothing else, so this prefix is part of the contract, not tuning.
const computeBudget = () => [
  ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
];

function serialize(owner, blockhash, instruction) {
  const message = new TransactionMessage({
    payerKey: owner,
    recentBlockhash: blockhash,
    instructions: [...computeBudget(), instruction],
  }).compileToLegacyMessage();
  return Buffer.from(new VersionedTransaction(message).serialize());
}

/**
 * The issue transaction, co-signed by the ECC verifier, as base64. The wallet
 * (`owner`) is fee payer and recipient, and still has to sign.
 *
 * @param {object} env
 * @param {object} args
 * @param {PublicKey} args.owner
 * @param {string} args.gateway Hotspot's Helium address (base58)
 * @param {Buffer} args.unsignedMsg bytes the Hotspot signed (decodeAddGateway)
 * @param {Buffer} args.gatewaySignature
 * @param {{collection: PublicKey, merkleTree: PublicKey}} args.config
 */
export async function buildDataOnlyIssueTransaction(env, { owner, gateway, unsignedMsg, gatewaySignature, config }) {
  const { blockhash } = await rpcConnection(env.SOLANA_RPC_URL).getLatestBlockhash();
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

/**
 * The data-only onboard transaction, unsigned, as base64. The wallet (`owner`)
 * is fee payer, DC payer and Hotspot owner.
 *
 * Refuses, before building, the three states the program would reject: an
 * asset DAS hasn't indexed yet, one that isn't in the data-only tree, and one
 * the wallet doesn't own.
 */
export async function buildDataOnlyOnboardTransaction(env, { owner, gateway, assetId, config, location, elevation, gain }) {
  const rpcUrl = env.SOLANA_RPC_URL;
  const connection = rpcConnection(rpcUrl);

  let asset;
  let proof;
  try {
    [asset, proof] = await Promise.all([fetchAsset(rpcUrl, assetId), fetchAssetProof(rpcUrl, assetId)]);
  } catch (err) {
    // A Hotspot issued seconds ago exists on chain before the asset index has it.
    if (/not found/i.test(err.message)) {
      throw new DataOnlyError("The new Hotspot isn't indexed yet. Wait a few seconds and try again.", {
        status: 409,
        code: "asset_not_indexed",
      });
    }
    throw err;
  }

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
  if (asset.ownership?.owner !== owner.toBase58()) {
    throw new DataOnlyError("The connected wallet doesn't own this Hotspot.", { status: 403, code: "not_owner" });
  }

  const [{ blockhash }, treeAccount] = await Promise.all([
    connection.getLatestBlockhash(),
    connection.getAccountInfo(config.merkleTree),
  ]);
  if (!treeAccount) throw new Error("Merkle tree account not found");

  const instruction = buildOnboardInstruction(
    owner, gateway, config.merkleTree, asset, proof, getCanopyDepth(treeAccount.data),
    { location, elevation, gain },
  );
  return serialize(owner, blockhash, instruction).toString("base64");
}

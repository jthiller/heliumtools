import { PublicKey } from "@solana/web3.js";
import { jsonResponse } from "../../../lib/response.js";
import { keyToAssetKey, DATA_ONLY_CONFIG_KEY, rpcConnection } from "../../../lib/helium-solana.js";
import { fetchAccount } from "../../hotspot-claimer/services/common.js";
import { ONBOARDING_API_BASE, ONBOARD_MODES } from "../config.js";
import { decodeAddGateway } from "../services/addGateway.js";
import { DataOnlyError, parseDataOnlyConfig, buildDataOnlyIssueTransaction } from "../services/dataOnly.js";

/**
 * POST /issue
 * Body: { owner, gateway_pubkey, add_gateway_txn, mode }
 *   mode: "full" or "data_only", required. The choice is permanent for the
 *     Hotspot (the two modes mint it into different collections), so a request
 *     without one is refused rather than guessed: a page from before data-only
 *     existed sends none, and would otherwise get a maker issue for a user it
 *     had shown a Data-Only option.
 *
 * "full" forwards the BLE-signed add_gateway transaction to the Helium
 * onboarding server, which returns a maker-signed transaction issuing the
 * Hotspot into its maker's collection. "data_only" builds the issue here
 * (issue_data_only_entity_v0, paid by the owner) and has the ECC verifier
 * co-sign it against the same BLE signature; the owner still has to sign.
 *
 * A response that carries transactions also carries the `mode` they were built
 * for, so a page can tell it got what it asked for before anyone signs.
 */
export async function handleIssue(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const { owner: ownerStr, gateway_pubkey, add_gateway_txn, mode } = body;
  if (mode === undefined) {
    return jsonResponse({ error: "This page is out of date. Reload it and try again.", code: "mode_required" }, 400);
  }
  if (!ONBOARD_MODES.includes(mode)) return jsonResponse({ error: "Invalid mode" }, 400);
  if (!ownerStr) return jsonResponse({ error: "Missing owner address" }, 400);
  if (!gateway_pubkey) return jsonResponse({ error: "Missing gateway_pubkey" }, 400);
  if (!add_gateway_txn) {
    return jsonResponse({ error: "Missing add_gateway_txn (base64-encoded BLE response)" }, 400);
  }

  let ownerPubkey;
  try {
    ownerPubkey = new PublicKey(ownerStr);
  } catch {
    return jsonResponse({ error: "Invalid owner address" }, 400);
  }

  try {
    if (mode === "data_only") return await issueDataOnly(env, { ownerPubkey, gateway_pubkey, add_gateway_txn });

    // Short-circuit if already issued
    const ktaAccount = await fetchAccount(env, keyToAssetKey(gateway_pubkey));
    if (ktaAccount) {
      return jsonResponse({ already_issued: true });
    }

    // The BLE returns a base64-encoded signed AddGatewayV1 protobuf.
    // Pass it through to the onboarding server as-is.
    const res = await fetch(`${ONBOARDING_API_BASE}/transactions/create-hotspot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transaction: add_gateway_txn }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("Onboarding server error:", res.status, errText);
      return jsonResponse({
        error: `Onboarding server rejected the Hotspot signature (${res.status})`,
      }, 500);
    }

    const data = await res.json();
    if (data?.errorMessage) {
      console.error("Onboarding server errorMessage:", data.errorMessage);
      return jsonResponse({ error: data.errorMessage }, 500);
    }

    const solanaTransactions = data?.data?.solanaTransactions;
    if (!Array.isArray(solanaTransactions) || solanaTransactions.length === 0) {
      return jsonResponse({ error: "Onboarding server returned no transactions" }, 500);
    }

    // Return the transactions as base64 strings for the frontend to sign
    const transactions = solanaTransactions.map((txBytes) =>
      Buffer.from(txBytes).toString("base64")
    );

    return jsonResponse({
      already_issued: false,
      mode: "full",
      transactions,
    });
  } catch (err) {
    if (err instanceof DataOnlyError) return jsonResponse({ error: err.message, code: err.code }, err.status);
    console.error("Issue error:", err.message, err.stack);
    return jsonResponse({ error: "Failed to build issue transaction" }, 500);
  }
}

/**
 * The data-only issue. The Hotspot's signature names the Hotspot and the owner
 * it was made for; both have to be the ones in the request, so a signature
 * can't be replayed to mint someone else's Hotspot into this wallet or this
 * Hotspot into another one.
 */
async function issueDataOnly(env, { ownerPubkey, gateway_pubkey, add_gateway_txn }) {
  let signed;
  try {
    signed = decodeAddGateway(add_gateway_txn);
  } catch {
    return jsonResponse({ error: "The Hotspot's response isn't a signed add gateway transaction" }, 400);
  }
  if (signed.gateway !== gateway_pubkey) {
    return jsonResponse({ error: "The Hotspot's signature is for a different Hotspot" }, 400);
  }
  if (signed.owner !== ownerPubkey.toBase58()) {
    return jsonResponse({ error: "The Hotspot signed for a different wallet. Issue again with the connected wallet." }, 400);
  }

  const connection = rpcConnection(env.SOLANA_RPC_URL);
  const [[ktaAccount, configAccount], { blockhash }] = await Promise.all([
    connection.getMultipleAccountsInfo([keyToAssetKey(gateway_pubkey), DATA_ONLY_CONFIG_KEY]),
    connection.getLatestBlockhash(),
  ]);
  if (ktaAccount) return jsonResponse({ already_issued: true });
  if (!configAccount) throw new Error("DataOnlyConfig account not found");

  const transaction = await buildDataOnlyIssueTransaction({
    owner: ownerPubkey,
    gateway: gateway_pubkey,
    unsignedMsg: signed.unsignedMsg,
    gatewaySignature: signed.gatewaySignature,
    config: parseDataOnlyConfig(configAccount.data),
    blockhash,
  });
  return jsonResponse({ already_issued: false, mode: "data_only", transactions: [transaction] });
}

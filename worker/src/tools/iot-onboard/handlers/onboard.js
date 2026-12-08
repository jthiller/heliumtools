import { PublicKey } from "@solana/web3.js";
import { jsonResponse } from "../../../lib/response.js";
import {
  keyToAssetKey, iotInfoKey, ataAddress, DC_MINT, DATA_ONLY_CONFIG_KEY, IOT_INFO_LOCATION_OFFSET,
  IOT_MIN_GAIN, IOT_MAX_GAIN, rpcConnection,
} from "../../../lib/helium-solana.js";
import { getOnboardFees } from "../services/fees.js";
import { ONBOARDING_API_BASE, ONBOARD_MODES } from "../config.js";
import {
  DataOnlyError, parseDataOnlyConfig, assetIdOf, buildDataOnlyOnboardTransaction,
} from "../services/dataOnly.js";

/**
 * POST /onboard
 * Body: { owner, gateway_pubkey, mode?, user_pays?, location?, elevation?, gain? }
 *   mode?: "full" (default) or "data_only". It has to match how the Hotspot
 *     was issued; a maker-issued Hotspot asked for data_only is refused (409).
 *   user_pays?: full mode only. When true, owner pays DC; otherwise the maker
 *     covers DC and SOL. In data_only mode the owner always pays.
 *   location?: H3 resolution-12 cell index as hex string
 *   elevation?: altitude in meters
 *   gain?: antenna gain in dBi × 10
 *
 * A Hotspot that is already onboarded gets { already_onboarded, has_location }
 * and no transaction, whatever was asked: both onboard instructions create the
 * IoT info account, so neither can follow one. Its location is set with
 * update_iot_info_v0, which is the update-location tool's job.
 *
 * Whenever the owner pays, their DC balance is checked first: a short wallet
 * gets a 400 with code "insufficient_dc" plus required_dc / balance_dc, and no
 * transaction.
 *
 * "full" forwards to the Helium onboarding server, which builds
 * onboard_iot_hotspot_v0: it burns the full base fee, plus the full location
 * fee when a location is asserted, from the payer's DC account. "data_only"
 * builds onboard_data_only_iot_hotspot_v0 here, at the data-only fees. Either
 * way the response names the `mode` its transactions were built for.
 */
export async function handleOnboard(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const { owner: ownerStr, gateway_pubkey, location, elevation, gain, user_pays, mode = "full" } = body;
  if (!ONBOARD_MODES.includes(mode)) return jsonResponse({ error: "Invalid mode" }, 400);
  const dataOnly = mode === "data_only";
  const ownerPaysDc = dataOnly || !!user_pays;
  if (!ownerStr) return jsonResponse({ error: "Missing owner address" }, 400);
  if (!gateway_pubkey) return jsonResponse({ error: "Missing gateway_pubkey" }, 400);
  if (location !== undefined && location !== null && !/^[0-9a-fA-F]+$/.test(location)) {
    return jsonResponse({ error: "Invalid location (must be hex H3 cell index)" }, 400);
  }
  // Both onboard instructions reject a gain outside the network's range, and a
  // rejected transaction costs whoever pays its fee. Refuse it here instead.
  if (gain != null && (!Number.isInteger(gain) || gain < IOT_MIN_GAIN || gain > IOT_MAX_GAIN)) {
    return jsonResponse({ error: `Antenna gain must be between ${IOT_MIN_GAIN / 10} and ${IOT_MAX_GAIN / 10} dBi` }, 400);
  }
  if (elevation != null && !Number.isInteger(elevation)) {
    return jsonResponse({ error: "Elevation must be a whole number of meters" }, 400);
  }

  let ownerPubkey;
  try {
    ownerPubkey = new PublicKey(ownerStr);
  } catch {
    return jsonResponse({ error: "Invalid owner address" }, 400);
  }

  try {
    // One batched read, so an RPC error fails the request instead of reading
    // as a missing account (and, for the DC account, as a zero balance). The
    // connection reads at "confirmed", which is where a top-up through the DC
    // mint dialog lands first; at "finalized" a wallet topped up seconds ago
    // would still read short.
    const connection = rpcConnection(env.SOLANA_RPC_URL);
    const [[ktaAccount, iotAccount, dcAccount, configAccount], feeTable] = await Promise.all([
      connection.getMultipleAccountsInfo([
        keyToAssetKey(gateway_pubkey),
        iotInfoKey(gateway_pubkey),
        ataAddress(ownerPubkey, DC_MINT),
        ...(dataOnly ? [DATA_ONLY_CONFIG_KEY] : []),
      ]),
      ownerPaysDc ? getOnboardFees(env) : null,
    ]);

    if (!ktaAccount) {
      return jsonResponse({ error: "Gateway not yet issued on-chain. Run issue step first." }, 400);
    }
    if (iotAccount) {
      return jsonResponse({
        already_onboarded: true,
        has_location: iotAccount.data[IOT_INFO_LOCATION_OFFSET] === 1,
      });
    }

    // The burn fails on chain as a bare "custom program error: 0x1" when the
    // payer is short (in full mode, after the maker has paid the transaction
    // fee). Refuse here instead, with the numbers.
    if (ownerPaysDc) {
      const fees = feeTable[mode];
      const requiredDc = fees.base + (location ? fees.location : 0);
      // SPL token account: amount is a u64 at byte 64.
      const balanceDc = dcAccount ? dcAccount.data.readBigUInt64LE(64) : 0n;
      if (balanceDc < BigInt(requiredDc)) {
        return jsonResponse({
          error: `Your wallet has ${Number(balanceDc).toLocaleString("en-US")} DC. This onboard burns ${requiredDc.toLocaleString("en-US")} DC.`,
          code: "insufficient_dc",
          required_dc: requiredDc,
          balance_dc: balanceDc.toString(),
        }, 400);
      }
    }

    if (dataOnly) {
      if (!configAccount) throw new Error("DataOnlyConfig account not found");
      const transaction = await buildDataOnlyOnboardTransaction(connection, env.SOLANA_RPC_URL, {
        owner: ownerPubkey,
        gateway: gateway_pubkey,
        assetId: assetIdOf(ktaAccount.data),
        config: parseDataOnlyConfig(configAccount.data),
        location,
        elevation,
        gain,
      });
      return jsonResponse({ already_onboarded: false, mode, transactions: [transaction] });
    }

    // Convert H3 hex string to decimal (onboarding server expects decimal u64)
    const locationDecimal = location ? BigInt("0x" + location).toString() : undefined;

    // Only set `payer` when the user is paying DC (the maker doesn't hold enough).
    // Omitting `payer` makes the maker cover both DC and SOL fees.
    const payload = { entityKey: gateway_pubkey };
    if (user_pays) payload.payer = ownerStr;
    if (locationDecimal !== undefined) payload.location = locationDecimal;
    if (elevation !== undefined && elevation !== null) payload.elevation = elevation;
    if (gain !== undefined && gain !== null) payload.gain = gain;

    const res = await fetch(`${ONBOARDING_API_BASE}/transactions/iot/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error("Onboarding server error:", res.status, errText);
      return jsonResponse({
        error: `Onboarding server error (${res.status})`,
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

    const transactions = solanaTransactions.map((txBytes) =>
      Buffer.from(txBytes).toString("base64")
    );

    return jsonResponse({
      already_onboarded: false,
      mode,
      transactions,
    });
  } catch (err) {
    if (err instanceof DataOnlyError) return jsonResponse({ error: err.message, code: err.code }, err.status);
    console.error("Onboard error:", err.message, err.stack);
    return jsonResponse({ error: "Failed to build onboard transaction" }, 500);
  }
}

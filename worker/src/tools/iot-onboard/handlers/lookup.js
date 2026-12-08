import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import { jsonResponse } from "../../../lib/response.js";
import {
  keyToAssetKey, iotInfoKey, ataAddress, DC_MINT, DATA_ONLY_CONFIG_KEY, IOT_INFO_LOCATION_OFFSET,
  fetchAsset, parseIotInfo, rpcConnection,
} from "../../../lib/helium-solana.js";
import { fetchAccount } from "../../hotspot-claimer/services/common.js";
import { getOnboardFees } from "../services/fees.js";
import { ONBOARDING_API_BASE, ONBOARD_MODES } from "../config.js";
import { parseDataOnlyConfig, isDataOnlyAsset, assetIdOf } from "../services/dataOnly.js";

/**
 * POST /lookup
 * Body: { onboarding_key, gateway_pubkey }
 *
 * 1. Query the Helium onboarding server for maker info
 * 2. Check maker DC balance on-chain
 * 3. Check keyToAsset + iotInfo for on-chain status, and from it which onboard
 *    modes are still open to this Hotspot
 * 4. Return combined result: { maker, onchain, modes, fees }
 */
export async function handleLookup(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const { onboarding_key, gateway_pubkey } = body;
  if (!onboarding_key && !gateway_pubkey) {
    return jsonResponse({ error: "Missing onboarding_key or gateway_pubkey" }, 400);
  }

  try {
    // Run onboarding server lookup, on-chain checks, and fee fetch in parallel
    const [makerResult, status, fees] = await Promise.all([
      onboarding_key ? fetchMakerInfo(onboarding_key, env) : null,
      // Without the Hotspot's key nothing on chain can be read, so no mode is known.
      gateway_pubkey
        ? fetchOnchainStatus(gateway_pubkey, env)
        : { onchain: { issued: false, onboarded: false, has_location: false }, modes: [] },
      getOnboardFees(env),
    ]);

    // Compare maker DC balance against full onboarding cost (base + location).
    // When it falls short the owner pays that same full cost: the onboarding
    // server builds a full onboard either way (see handlers/onboard.js).
    if (makerResult) {
      const fullCost = fees.full.base + fees.full.location;
      makerResult.dc_sufficient = BigInt(makerResult.dc_balance) >= BigInt(fullCost);
    }

    return jsonResponse({
      maker: makerResult,
      onchain: status.onchain,
      // The page offers only what is listed here. A Worker from before data-only
      // existed sends no list at all, which the page reads as full only: it
      // would take a data-only request for a full, maker issue.
      modes: status.modes,
      fees,
    });
  } catch (err) {
    console.error("Lookup error:", err.message, err.stack);
    return jsonResponse({ error: "Lookup failed" }, 500);
  }
}

async function fetchMakerInfo(onboardingKey, env) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(`${ONBOARDING_API_BASE}/hotspots/${onboardingKey}`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      if (res.status === 404) return null;
      throw new Error(`Onboarding server returned ${res.status}`);
    }

    const data = await res.json();
    const hotspot = data?.data;
    if (!hotspot) return null;

    const maker = hotspot.maker;
    if (!maker) return { name: null, address: null, dc_balance: 0, dc_sufficient: false };

    // Convert Helium address to Solana pubkey
    // Helium format: [version(1), net_type(1), ed25519_pubkey(32), checksum(4)]
    let dcBalance = 0n;
    try {
      const heliumAddrBytes = bs58.decode(maker.address);
      const solanaKeyBytes = heliumAddrBytes.slice(2, 34);
      const makerSolanaPubkey = new PublicKey(solanaKeyBytes);
      const makerDcAta = ataAddress(makerSolanaPubkey, DC_MINT);
      const ataAccount = await fetchAccount(env, makerDcAta);
      if (ataAccount) {
        dcBalance = ataAccount.readBigUInt64LE(64);
      }
    } catch {
      // If we can't read maker balance, proceed with 0
    }

    return {
      name: maker.name || null,
      address: maker.address || null,
      dc_balance: dcBalance.toString(),
      dc_sufficient: false, // set dynamically in handleLookup using on-chain fees
    };
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === "AbortError") {
      return { name: null, address: null, dc_balance: 0, dc_sufficient: false };
    }
    throw err;
  }
}

/**
 * The Hotspot's on-chain state, and the onboard modes still open to it.
 *
 * How a Hotspot is issued fixes how it can be onboarded, for good, so the
 * modes are: both before it is issued, one after, and none when that one
 * can't be read (an asset minted seconds ago that the asset index doesn't
 * have yet, or the index failing). "None" means "ask again", never "full".
 */
async function fetchOnchainStatus(gatewayPubkey, env) {
  // One batched read: an RPC error fails the lookup rather than reading as a
  // Hotspot that was never issued.
  const [ktaAccount, iotAccount, configAccount] = await rpcConnection(env.SOLANA_RPC_URL).getMultipleAccountsInfo([
    keyToAssetKey(gatewayPubkey),
    iotInfoKey(gatewayPubkey),
    DATA_ONLY_CONFIG_KEY,
  ]);

  const issued = !!ktaAccount;
  const onboarded = !!iotAccount;
  const has_location = onboarded && iotAccount.data[IOT_INFO_LOCATION_OFFSET] === 1;

  let modes;
  if (!issued) {
    modes = ONBOARD_MODES;
  } else if (onboarded) {
    modes = [parseIotInfo(iotAccount.data).is_full_hotspot ? "full" : "data_only"];
  } else {
    modes = await issuedMode(ktaAccount.data, configAccount?.data, env);
  }

  return { onchain: { issued, onboarded, has_location }, modes };
}

/** ["data_only"] for an asset in the DAO's data-only collection, ["full"] for one in any other (a maker's), [] when it can't be read. */
async function issuedMode(keyToAssetData, configData, env) {
  if (!configData) return [];
  try {
    const asset = await fetchAsset(env.SOLANA_RPC_URL, assetIdOf(keyToAssetData));
    if (!asset) return [];
    return [isDataOnlyAsset(asset, parseDataOnlyConfig(configData)) ? "data_only" : "full"];
  } catch {
    return [];
  }
}

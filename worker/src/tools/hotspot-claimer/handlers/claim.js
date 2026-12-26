import { jsonResponse } from "../../../lib/response.js";
import { resolveEntityKey } from "../services/entity.js";
import { getPendingRewards } from "../services/oracle.js";
import { claimRewardsForToken } from "../services/transaction.js";
import { checkIpRateLimit } from "../services/rateLimit.js";
import {
  MAX_CLAIMS_PER_HOTSPOT_HOURS,
  MAX_CLAIMS_PER_DAY_GLOBAL,
  MAX_RECIPIENT_INITS_PER_DAY,
  MAX_CLAIMS_PER_IP_HOUR,
} from "../config.js";
import { isValidEntityKey, todayUTC } from "../utils.js";

/**
 * Check and enforce rate limits. Returns null if OK, or an error response if limited.
 */
async function checkRateLimits(env, entityKey) {
  // Check per-hotspot limit
  const hotspotKey = `claim:hotspot:${entityKey}`;
  const lastClaim = await env.KV.get(hotspotKey);
  if (lastClaim) {
    return jsonResponse(
      {
        error: "This hotspot was already claimed recently. Try again later.",
        rateLimited: true,
        type: "hotspot",
      },
      429
    );
  }

  // Check global daily limit
  const dailyKey = `claims:daily:${todayUTC()}`;
  const dailyCount = parseInt((await env.KV.get(dailyKey)) || "0", 10);
  if (dailyCount >= MAX_CLAIMS_PER_DAY_GLOBAL) {
    return jsonResponse(
      {
        error:
          "Daily claim limit reached. The allotment of claims for today has been used up. Try again tomorrow.",
        rateLimited: true,
        type: "global",
      },
      429
    );
  }

  return null;
}

/**
 * Record a successful claim in rate-limit KV: start the per-Hotspot cooldown
 * and count it toward the global daily limit. Returns the record (when the
 * claim was made, when the write finished, how many results it holds), or
 * null when the cooldown couldn't be written. Never throws: by now a
 * transaction is on chain, and a KV failure must neither stop the remaining
 * tokens nor turn the claim into an error response.
 */
async function recordClaim(env, entityKey, claims) {
  const claimedAt = new Date().toISOString();
  try {
    await storeClaimResults(env, entityKey, claimedAt, claims);
  } catch (err) {
    console.error("Claim cooldown write failed:", err.message);
    return null;
  }

  // Global daily: increment counter, expires at end of day
  try {
    const dailyKey = `claims:daily:${todayUTC()}`;
    const currentCount = parseInt((await env.KV.get(dailyKey)) || "0", 10);
    await env.KV.put(dailyKey, String(currentCount + 1), {
      expirationTtl: 86400,
    });
  } catch (err) {
    console.error("Daily claim count write failed:", err.message);
  }
  return { claimedAt, at: Date.now(), count: claims.length };
}

/**
 * The per-Hotspot cooldown entry. Stores the claim results so they can be
 * shown when the Hotspot is looked up.
 */
function storeClaimResults(env, entityKey, claimedAt, claims) {
  return env.KV.put(
    `claim:hotspot:${entityKey}`,
    JSON.stringify({ claimedAt, claims }),
    { expirationTtl: MAX_CLAIMS_PER_HOTSPOT_HOURS * 3600 }
  );
}

/**
 * Write today's count of recipient setups, the budget MAX_RECIPIENT_INITS_PER_DAY
 * caps. Returns whether it was written. Never throws: the setup it counts is
 * already on chain, so a KV failure must not report that token as failed.
 */
async function storeInitCount(env, initKey, initsToday) {
  try {
    await env.KV.put(initKey, String(initsToday), { expirationTtl: 86400 });
    return true;
  } catch (err) {
    console.error("Recipient init count write failed:", err.message);
    return false;
  }
}

// Workers KV refuses a second write to one key within a second ("KV PUT
// failed: 429 Too Many Requests").
const KV_SAME_KEY_WRITE_GAP_MS = 1000;

/**
 * Replace the results recorded with the first broadcast by the full list,
 * once later tokens added to it. Best effort: the cooldown and the daily
 * count are already in place, so a failure here is logged and never turns a
 * sent claim into an error response. The write waits out the rest of KV's
 * same-key gap since the record.
 */
async function refreshClaimResults(env, entityKey, claims, recorded) {
  try {
    const wait = recorded.at + KV_SAME_KEY_WRITE_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    await storeClaimResults(env, entityKey, recorded.claimedAt, claims);
  } catch (err) {
    console.error("Claim results refresh failed:", err.message);
  }
}

/**
 * POST /claim
 * Body: { entityKey: "<base58>" }
 *
 * Claims pending rewards for a hotspot. Builds, signs, and broadcasts
 * claim transactions funded by the treasury wallet.
 */
export async function handleClaim(request, env, ctx) {
  // IP-based rate limit
  const ipRateLimitError = await checkIpRateLimit(env, request, {
    prefix: "rl:claim",
    maxRequests: MAX_CLAIMS_PER_IP_HOUR,
    windowSeconds: 3600,
  });
  if (ipRateLimitError) return ipRateLimitError;

  // Parse body
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  const { entityKey } = body;
  if (!isValidEntityKey(entityKey)) {
    return jsonResponse(
      { error: "Invalid entity key. Must be a base58-encoded hotspot key." },
      400
    );
  }

  // Check rate limits
  const rateLimitError = await checkRateLimits(env, entityKey);
  if (rateLimitError) return rateLimitError;

  // Verify payer wallet is configured
  if (!env.HOTSPOT_CLAIM_PAYER_WALLET_PRIVATE_KEY) {
    return jsonResponse(
      { error: "Claim service is not configured. Contact the administrator." },
      503
    );
  }

  // Broadcasting runs under waitUntil. When the client disconnects (a closed
  // tab, an aborted request), Cloudflare may cancel a request's remaining
  // work, which could stop the loop between tokens; waitUntil keeps it going
  // (up to 30 s after a disconnect) while the response still waits for it.
  const claimed = claimHotspot(env, entityKey);
  ctx?.waitUntil(claimed);
  return claimed;
}

/** Resolve the Hotspot, claim each token, record the claim, respond. Never rejects. */
async function claimHotspot(env, entityKey) {
  try {
    // Resolve hotspot
    const hotspot = await resolveEntityKey(env, entityKey);
    if (!hotspot) {
      return jsonResponse(
        { error: "Hotspot not found for the given entity key." },
        404
      );
    }

    // Get pending rewards
    const rewards = await getPendingRewards(
      env,
      hotspot.assetId,
      hotspot.owner
    );

    // Find claimable tokens
    const claimableTokens = Object.entries(rewards).filter(
      ([, r]) => r.claimable && r.pending !== "0"
    );

    if (claimableTokens.length === 0) {
      return jsonResponse({
        success: false,
        error: "No claimable rewards found for this hotspot.",
        claims: [],
      });
    }

    // Check recipient init budget
    const initKey = `claims:inits:${todayUTC()}`;
    let initsToday = parseInt((await env.KV.get(initKey)) || "0", 10);

    // Claim each token. The claim is recorded as soon as the first token is
    // broadcast, not after the loop, so a request cut off between tokens
    // still leaves the cooldown and the daily count. If that write fails, the
    // next broadcast (or the end of the loop) tries again.
    const claims = [];
    let recorded = null;
    let initCountStored = true;
    for (const [tokenKey, rewardData] of claimableTokens) {
      try {
        // If recipient needs init, check daily limit
        const needsInit = rewardData.recipientExists === false;
        if (needsInit && initsToday >= MAX_RECIPIENT_INITS_PER_DAY) {
          claims.push({
            token: rewardData.label || tokenKey.toUpperCase(),
            error:
              "Recipient account initialization limit reached for today. Try again tomorrow, or claim via the Helium wallet app.",
          });
          continue;
        }

        const result = await claimRewardsForToken(
          env,
          tokenKey,
          hotspot.assetId,
          hotspot.owner,
          hotspot.keyToAssetKey,
          rewardData.oracleRewards,
          rewardData.destination,
          rewardData.recipientExists !== false
        );

        claims.push({
          token: result.token,
          amount: rewardData.pending,
          decimals: result.decimals,
          recipient: rewardData.destination || hotspot.owner,
          txSignature: result.txSignature,
          explorerUrl: `https://solscan.io/tx/${result.txSignature}`,
        });
        recorded ??= await recordClaim(env, entityKey, claims);

        // Count the setup this broadcast paid for. The rest of this request
        // goes by initsToday even when the write fails.
        if (needsInit) {
          initsToday++;
          initCountStored = await storeInitCount(env, initKey, initsToday);
        }
      } catch (err) {
        console.error(`Claim failed for ${tokenKey}:`, err.message, err.stack);
        claims.push({
          token: rewardData.label || tokenKey.toUpperCase(),
          error: err.message,
        });
      }
    }

    // Retry a record that failed, or store the results later tokens added.
    const anySuccess = claims.some((c) => c.txSignature);
    if (anySuccess && !recorded) {
      await recordClaim(env, entityKey, claims);
    } else if (recorded && claims.length > recorded.count) {
      await refreshClaimResults(env, entityKey, claims, recorded);
    }
    // A setup count that couldn't be written gets one more try, so the daily
    // budget isn't left short of a setup that was paid for.
    if (!initCountStored) await storeInitCount(env, initKey, initsToday);

    console.log(JSON.stringify({
      event: "claim",
      entityKey,
      owner: hotspot.owner,
      network: hotspot.network,
      name: hotspot.name,
      success: anySuccess,
      tokens: claims.map((c) => ({
        token: c.token,
        amount: c.amount || null,
        tx: c.txSignature || null,
        error: c.error || null,
      })),
    }));

    return jsonResponse({
      success: anySuccess,
      claims,
    });
  } catch (err) {
    console.error("Claim error:", err.message, err.stack);
    return jsonResponse({ error: "Failed to process claim." }, 500);
  }
}

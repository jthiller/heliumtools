# Hotspot Reward Claimer

Permissionless tool that lets anyone look up a Helium Hotspot's pending rewards (IOT, MOBILE, HNT) and claim them to the designated recipient. The treasury wallet pays transaction fees; rewards go to the hotspot owner (or their custom rewards destination).

## Architecture

### Worker (API)

Entry point: `index.js` → routes to handlers under `handlers/`.

**Endpoints:**
- `GET /lookup?entityKey=<base58>` — Resolve entity key to hotspot metadata (name, network, location, owner)
- `GET /rewards?entityKey=<base58>` — Fetch pending rewards across IOT/MOBILE/HNT via Helium Rewards Oracle
- `GET /wallet?address=<solana-address>` — List all hotspots for a wallet via Helium Entity API
- `POST /claim { entityKey }` — Build, sign, and broadcast claim transaction(s)

**Services:**
- `entity.js` — Derives on-chain keyToAsset PDA, fetches metadata from Entity API + DAS, merges into hotspot info. `extractEntityApiInfo()` shared between single-hotspot and wallet lookups.
- `oracle.js` — Queries Helium Rewards Oracle (`lazy_distributor` program) for each token's pending rewards. Parses on-chain `RecipientV0` account for custom destination. Walks oracle URLs to get current reward amounts.
- `transaction.js` — Builds Solana transactions for `distributeCompressionRewardsV0` instruction. Handles compressed NFT proof, Address Lookup Tables, oracle signatures, and transaction broadcasting.
- `common.js` — Shared Solana RPC helpers (`fetchAccount`, `fetchAsset` via DAS `getAsset`).
- `rateLimit.js` — IP-based rate limiting via KV with sliding window counters.

### Frontend

- `pages/public/src/hotspot-claimer/HotspotClaimer.jsx` — Single-file React component with Hotspot and Wallet tabs
- `pages/public/src/lib/hotspotClaimerApi.js` — API client for all worker endpoints

## Key Concepts

### Entity Key Resolution Flow
1. Base58-decode entity key → SHA-256 hash
2. Derive `keyToAsset` PDA: seeds `["key_to_asset", dao, hash]` under Entity Manager program
3. Fetch on-chain account → extract asset pubkey
4. Parallel fetch: DAS `getAsset` (owner, compression) + Entity API `/v2/hotspot/<keyToAssetKey>` (name, network, location)
5. Entity API is authoritative for metadata; DAS is fallback

### Rewards Oracle
- Each token (IOT, MOBILE, HNT) has a `lazy_distributor` account with oracle URLs
- Oracles are queried via HTTP with the asset ID to get `currentRewards`
- On-chain `RecipientV0` account tracks claimed amounts and optional custom `destination`
- `oracleIndex` must match the oracle's position in the lazy distributor's oracle array — preserved through filtering

### Claim Transaction
- Instruction: `distributeCompressionRewardsV0` (Anchor discriminator from `global:distribute_compression_rewards_v0`)
- Args: `data_hash`, `creator_hash`, `root`, `index` (from compressed NFT proof) — no reward amounts. Each oracle's `currentRewards` is set by a separate `setCurrentRewardsWrapperV1` instruction (one per oracle, on the Rewards Oracle program), encoded as `{ oracle_index: u16, current_rewards: u64 }`, prepended before `distributeCompressionRewardsV0` in the transaction.
- Oracle accounts are `isSigner: true, isWritable: true` (required by `#[account(mut)]` on-chain)
- Uses Address Lookup Table (`HELIUM_COMMON_LUT`) to compress account list
- Payer wallet signs and pays SOL fees; rewards go to recipient's ATA

### Rate Limits (config.js)
| Limit | Value | Scope |
|-------|-------|-------|
| `MAX_LOOKUPS_PER_MINUTE` | 30 | Per IP, lookup/rewards endpoints |
| `MAX_CLAIMS_PER_IP_HOUR` | 10 | Per IP, claim endpoint |
| `MAX_CLAIMS_PER_HOTSPOT_HOURS` | 24 | Per hotspot, cooldown after claim |
| `MAX_CLAIMS_PER_DAY_GLOBAL` | 100 | Total claims across all users |
| `MAX_RECIPIENT_INITS_PER_DAY` | 1 | ATA creation budget (costs ~0.002 SOL each) |

### Claims and client disconnects
When a client disconnects, Cloudflare may cancel a request's remaining work unless it is passed to `ctx.waitUntil()` (Workers limits docs). A claim broadcasts one transaction per token, so a closed tab or an aborted request could otherwise stop the loop after a token's claim was sent and skip the bookkeeping. `handleClaim` therefore runs the broadcasting (`claimHotspot`) under `ctx.waitUntil`, which keeps it going up to 30 s after a disconnect while the response still waits for it. It also records the claim (the per-Hotspot cooldown key and the global daily count) as soon as the first token is broadcast, then stores the full per-token results once the loop ends, so even a request cut off past those 30 s keeps its cooldown. That second write to the cooldown key is best effort (`refreshClaimResults`): Workers KV refuses a second write to one key within a second, so it waits out that gap, and a failure is logged and never turns a sent claim into an error response. The same holds for the first record (`recordClaim` never throws): a cooldown write that fails is tried again with the next token broadcast or once the loop ends, and a daily count that can't be written is logged, so a KV error can't stop the remaining tokens. The recipient-setup count (`claims:inits:<date>`, `storeInitCount`) follows the same rule: it is written after the token is reported as sent, and a failed write is logged and tried once more when the loop ends, while the request keeps to the budget in memory. If both writes fail, that request's setup goes uncounted (about 0.002 SOL), and while KV writes keep failing each later request can pay for one more, because every request reads the count afresh. The count isn't reserved before the broadcast, because one failed broadcast would then use up the day's only setup. `handlers/claim.test.js` covers these (`cd worker && npm test`, Node.js 24.15+; the services are mocked, nothing is sent).

## Environment / Secrets

- `SOLANA_RPC_URL` — Helius staked endpoint (never log or expose)
- `HOTSPOT_CLAIM_PAYER_WALLET_PRIVATE_KEY` — Treasury wallet base58 private key (never log or expose)
- `KV` binding — Cloudflare KV namespace for rate limit counters and claim cooldowns

## On-Chain Programs

| Program | ID |
|---------|----|
| Lazy Distributor | `1azyuavdMyvsivtNxPoz6SucD18eDHeXzFCUPq5XU7w` |
| Rewards Oracle | `rorcfdX4h9m9swCKgcypaHJ8NGYVANBpmV9EHn3cYrF` |
| Entity Manager | `hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8` |
| Sub-DAOs | `hdaoVTCqhfHHo75XdAMxBKdUqvq1i5bF23sisBqVgGR` |
| Circuit Breaker | `circAbx64bbsscPbQzZAUvuXpHqrCe6fLMzc2uKXz9g` |
| SPL Account Compression | `cmtDvXumGCrqC1Age74AVPhSRVXJMd8PJS91L8KbNCK` |

## Past Bugs

- **Buffer.from hex encoding**: `Buffer.from(hexString)` defaults to UTF-8. Must pass `"hex"` as second arg for hex-encoded `data_hash`/`creator_hash`.
- **Oracle isWritable**: The Helium rewards oracle program declares oracle accounts with `#[account(mut)]`. Setting `isWritable: false` causes Anchor error `0x7d0` (ConstraintMut). Must be `true`.
- **Oracle index mismatch**: After filtering null oracle results, array indices no longer match the on-chain oracle positions. Fix: preserve `oracleIndex` from the original `Promise.all` mapping.

## Structured Logging

All events are `console.log(JSON.stringify({...}))`, viewable via `wrangler tail`:
- `event: "reward_lookup"` — entityKey, owner, network, name, per-token pending amounts
- `event: "wallet_lookup"` — wallet address, hotspots_count
- `event: "claim"` — entityKey, owner, network, name, success flag, per-token results (amount, tx, error)

```bash
# Tail all production logs
cd worker && npx wrangler tail --env production --format json

# Filter to claims only
cd worker && npx wrangler tail --env production --format json | grep '"event":"claim"'
```

## WebMCP

The /hotspot-claimer page registers agent tools `lookup-hotspot` and `list-wallet-hotspots` (both also drive the ?mode=&key=/wallet= URL so the UI follows), `get-hotspot-rewards`, and `claim-hotspot-rewards` (the permissionless treasury-subsidized claim — the tool description tells agents to check pending rewards first) from `pages/public/src/hotspot-claimer/webmcpTools.js`. Framework: `pages/public/src/webmcp/CLAUDE.md`.

`claim-hotspot-rewards` declares `consequentialHint: true`. A `success: false` response becomes an agent error with the full per-token claim results retained; partial successes keep their transaction signatures and token errors. Agent reads forward the execution signal; lookup and wallet reads share requests with the page while allowing each consumer to cancel independently. The claim POST deliberately doesn't take the signal: cancelling before it starts prevents the broadcast, but once sent it runs to completion, because when a client disconnects Cloudflare may cancel a Worker's remaining work, which could cut a claim off between tokens.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/hotspot-claimer.js`) lays Polite Burlap Crocodile's "14.61 Claimable" HNT row (`RewardRow` in the Hotspot-mode Pending Rewards card, `HotspotClaimer.jsx`; the anchor, dpr 4) over the HNT and Action columns of Wallet mode's desktop rewards table (amounts with their Claim links, dpr 3), closed by the "Total HNT 23.67" band from Wallet mode's phone-width list (dpr 3). They come from the macro pass of `scripts/tool-previews/capture/hotspot-claimer.mjs` (`node capture/hotspot-claimer.mjs macros`) for the `main` wallet, opened by URL with no wallet connect (`?mode=hotspot&key=` at 320px, `?mode=wallet&wallet=` at 320px then 1440px) and nothing clicked; `lib.mjs`'s guard aborts the bulk `POST /hotspot-claimer/wallet/rewards`, so the table fills through the page's own per-Hotspot `GET /rewards` fallback. The amounts are live, so re-check the crop rects after any re-shoot. Re-capture and re-bake when the Pending Rewards card or its Claimable pill, `WalletMode`'s desktop table or phone list (amount cells, Claim links, Total row), the `mode`/`key`/`wallet` URL params, that fallback, or the text the script waits for ("Pending Rewards", "Rewards Recipient", "Claimable", "N Hotspots", "Total", "Claim All") change (`pages/public/src/pages/landing/CLAUDE.md`).

# veHNT Positions Analyzer

Analyzes veHNT (vote-escrowed HNT) positions for any Solana wallet. Shows
each position's locked HNT, veHNT voting power, lockup kind/remaining,
landrush status, delegation, pending delegation rewards, and recent voting
activity.

## Architecture

### Worker (API)

Entry: `index.js` → `handlers/`.

**Endpoints:**
- `GET /positions?wallet=<solana-base58>` — return decoded positions + totals
- `POST /claim { positionMint, wallet }` — build unsigned `claim_rewards_v1`
  transactions. User signs via connected wallet adapter and broadcasts
  client-side. **No treasury subsidy** — see "Claim signer" below.

**Services:**
- `decode.js` — Manual Borsh decoders for PositionV0, DelegatedPositionV0,
  RegistrarV0, DaoEpochInfoV0, SubDaoEpochInfoV0. No Anchor dependency in
  worker; offsets verified against helium-program-library (re-checked
  2026-12-10 on `develop`, the deployed branch: the fields that release added
  to `Registrar` and `DaoEpochInfoV0` come after everything decoded here).
- `discovery.js` — Helius DAS `searchAssets` with `tokenType: "fungible"`
  and a server-side `grouping` filter on the HNT position collection PDA.
  Position NFTs are SPL tokens (decimals=0, supply=1), so Helius
  classifies them as fungible; `getAssetsByOwner` with default
  `showFungible:false` would miss them.
- `compute.js` — veHNT formula (baseline + locked) × genesis_multiplier
  with landrush detection; `resolveEpochReward` classifies each unclaimed
  epoch (v1_hnt / v0_dnt / v0_blocked / position_vehnt_zero / …);
  `computePendingRewards` sums across unclaimed epochs.
  **Cross-tool consumer:** the Vote tool's `services/circulating.js` imports
  `computeVeHnt` (and `decodeRegistrar` / `LOCKUP_KIND` from `decode.js`) to sum
  total network veHNT for its participation denominator — keep these pure and
  in sync with voter-stake-registry; if a third consumer appears, hoist them to
  a shared lib.
- `cache.js` — KV read-through for registrar (24h), DAO (24h), past-epoch
  DaoEpochInfoV0 (30d: the fields decoded here are fixed once the epoch
  closes, but claims keep writing its last field,
  `delegation_rewards_claimed`, which must never be read from this cache).
  `batchCachedAccounts` avoids
  per-account fan-out by collapsing N-sequential RPCs into one
  getMultipleAccounts call.

## Key Concepts

### Position discovery
Every HNT position is an NFT in the registrar's collection PDA, derived as
`["collection", registrar]` under the VSR program. We call Helius DAS
`searchAssets` with `tokenType: "fungible"` and a server-side `grouping`
filter on that collection. For each matching mint we derive
`positionKey = ["position", mint]` under VSR.

**Why fungible?** veHNT position NFTs are SPL tokens with decimals=0 and
supply=1. Helius DAS classifies anything with SPL Token metadata as
"fungible", so `getAssetsByOwner` with default `showFungible:false`
excludes them. Matches helium-program-library's
`getPositionKeysForOwner` in voter-stake-registry-sdk.

### veHNT formula
Mirrors `PositionV0::voting_power` in `voter-stake-registry`:

```
baseline   = amount * baseline_factor / 1e9
max_locked = amount * max_extra_factor / 1e9
locked =
  None:    0
  Cliff:    max_locked * min(end_ts - curr_ts, saturation) / saturation
  Constant: max_locked * min(end_ts - start_ts, saturation) / saturation
genesis_multiplier = (curr_ts < genesis_end && mult > 0) ? mult : 1
veHNT = (baseline + locked) * genesis_multiplier
```

A position is "landrush" when `curr_ts < position.genesis_end` and the
voting-mint-config's multiplier is > 1. For HNT the multiplier is 3 during
the first ~10 days after Solana migration.

### Pending delegation rewards (post HIP-138/141)
`claim_rewards_v1` reads `DaoEpochInfoV0` (not `SubDaoEpochInfoV0`) and
pays in HNT (not DNT). Since helium-sub-daos 0.2.53 (on mainnet 2026-12-10) it
also writes it: each claim adds the position's reward for the epoch to the
account's `delegation_rewards_claimed`, after capping it at what is left of
`delegation_rewards_issued`. So the program takes `dao_epoch_info` as `mut`,
and `txBuilder.js` must pass it writable: a read-only key fails with Anchor
`ConstraintMut` (2000). For each unclaimed epoch `e`:

```
share = position_vehnt(epoch_start_ts) * dao_epoch_info[e].delegation_rewards_issued
        / dao_epoch_info[e].vehnt_at_epoch_start
```

Unclaimed epochs are `(last_claimed_epoch, current_epoch)` minus bits set
in `claimed_epochs_bitmap`. v1 response flags `pendingRewardsApprox:
"current-vehnt"` — for Cliff lockups we approximate historical veHNT with
the current value. Error is usually < 1% for recent epochs.

`computePendingRewards` does not apply the `delegation_rewards_claimed` cap.
The shares of an epoch normally sum to no more than what was issued, so the
cap only trims rounding dust for an epoch's last claimers. The same release
replaced the account constraint `delegation_rewards_issued > 0` with
`epoch >= HNT_EPOCH` (20117, the first epoch paid through `claim_rewards_v1`;
`EpochTooEarly` below it). An epoch that issued no delegation rewards is
therefore claimable now and pays zero, and a claim whose payout is zero
returns before the circuit breaker. `claim.js` does not filter by epoch, so a
transaction that includes an epoch below `HNT_EPOCH` fails as a whole, as it
did under the old constraint.

Checked 2026-12-10 on mainnet by simulation, for a position with two unclaimed
epochs: the transaction `/claim` built with `dao_epoch_info` read-only failed
with `ConstraintMut`; the same transaction with it writable succeeded, and
what it paid equalled `/positions`' pending figure to the bone.

**Two gates zero a v1 epoch's payout** — `claim_rewards_v1` enforces both,
so an estimate that ignores them over-reports (the estimate must match what
the claim actually transfers, not what the position's veHNT alone implies).
Neither exists in `claim_rewards_v0`, so both apply only to the `v1_hnt`
branch of `resolveEpochReward`:

1. **Expiration** — `delegated_vehnt_at_epoch = expiration_ts > epoch_start_ts
   ? voting_power : 0`. A delegation's `expiration_ts` is pinned to the
   proxy-season end at delegate time; once an epoch starts at/after it the
   share is 0. Epochs past expiry surface as reason `v1_expired`.
2. **Vote-participation forfeit** — after sizing the reward the chain BURNS
   it (instead of transferring) when the epoch's DAO `recent_proposals`
   snapshot holds four real proposals and the position was eligible on fewer
   than two (voted on it within the snapshot window, or the proposal was
   still in progress — created < 1 week before the epoch start). See
   `epochIsForfeit` in `compute.js`, mirrored verbatim from the Rust. Epochs
   that would burn surface as reason `v1_forfeit`.

Both gates fail open on missing *decode* data: a DAO snapshot without four
real proposals can't forfeit, and an absent/undecodable `expiration_ts`
(i.e. `null` — the only case the gate skips) is treated as not-expired. This
is not about the on-chain value: `expiration_ts` is an always-present `i64`,
and a decoded **0** pays **0** for every epoch, exactly as the chain's
`expiration_ts > epoch_start_ts` gate does (0 is never > a positive epoch
start). The forfeit rule reads `DaoEpochInfoV0.recent_proposals` (a fixed
`[RecentProposal; 4]`, newest-first) and `PositionV0.recent_proposals` —
both now decoded in `decode.js`. Claiming a forfeited/expired epoch is still
valid on-chain (it marks the epoch claimed and unblocks undelegate/withdraw),
so `claim.js` still builds txns for every unclaimed epoch off the bitmap.

### Claim signer
`claim_rewards_v1` requires `position_authority` (NFT owner) to sign OR
the TUKTUK signer (`8m6iyXwcu8obaXdqKwzBqHE5HM2tRZZfSXV5qNALiPk4`), which
is not open to us. Therefore:

- Worker **builds unsigned** `VersionedTransaction`s with the user's
  wallet as both `position_authority` and `payer`.
- Frontend signs and sends via `@solana/wallet-adapter-react`'s
  `useWallet().sendTransaction` (the wallet's own sign-and-send, or
  `Connection.sendRawTransaction` through the Worker's `/shared/solana-rpc`
  relay for wallets without one), then `confirmAndVerify` from
  `dc-mint/solanaUtils.js`, which throws with the failing log line if a claim
  failed on-chain.
- If the queried wallet ≠ connected wallet, the UI hides Claim and shows
  a helium.vote deep-link instead.

## On-Chain Programs

| Program | ID |
|---|---|
| Voter Stake Registry | `hvsrNC3NKbcryqDs2DocYHZ9yPKEVzdSjQG6RVtK1s8` |
| Helium Sub-DAOs | `hdaoVTCqhfHHo75XdAMxBKdUqvq1i5bF23sisBqVgGR` |
| SPL Governance | `hgovkRU6Ghe1Qoyb54HdSLdqN7VtxaifBzRmh9jtd3S` |
| Circuit Breaker | `circAbx64bbsscPbQzZAUvuXpHqrCe6fLMzc2uKXz9g` |

## References

In helium-program-library, read on `develop`: it is the deployed branch, and
`master` trails it until a release PR merges.

- `programs/voter-stake-registry/src/state/{position,voting_mint_config}.rs`
- `programs/helium-sub-daos/src/state.rs`
- `programs/helium-sub-daos/src/instructions/delegation/claim_rewards_v1.rs`
- `packages/voter-stake-registry-sdk/src/pdas.ts`

## WebMCP

The /ve-hnt page registers the agent tool `get-vehnt-positions` (fetches positions and drives the page input so the UI shows the same analysis) from `pages/public/src/ve-hnt/webmcpTools.js`; claiming stays wallet-signed. Framework: `pages/public/src/webmcp/CLAUDE.md`.

The agent analysis callback shares the page's own load, so one positions fetch serves both the UI and the result. Its execution signal ends only the agent's wait (`raceAbort` in `lib/abort.js`): a cancelled call rejects at once while the page's load finishes and renders, so an agent cancel never leaves the page on an abort error. An already-cancelled invocation does not change the wallet input.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/ve-hnt.js`) is two prints from `pages/public/src/ve-hnt/VeHnt.jsx`, both dpr-3 macros at a 412px phone viewport: the anchor on top is `SummaryHeader`'s headline pair (HNT locked across N positions | total voting power in veHNT, with the epoch), and under it the first `PositionCard` (`01/02`, `StatusPill` Delegated · MOBILE, HNT locked with Cliff, voting power, the "Unlocks in" line and its `CliffProgress` bar), cut above the pending-reward strip. `scripts/tool-previews/capture/ve-hnt.mjs` loads `/ve-hnt?wallet=` with `WALLETS.empty` (two active Cliff positions, one delegated to MOBILE, one undelegated; no wallet connect, no mocks, nothing clicked) and shoots light then dark from that one page state; the figures are live (voting power decays, the countdown moves), so the crops frame the layout, not the digits. Re-capture and re-bake when a change touches `SummaryHeader`'s headline, `PositionCard`'s header, stat pair or lockup line, `StatusPill`, `CliffProgress` or `BigNumber`, or what the script finds them by (the "Total voting power" label, the cards' `<article>` element); see `pages/public/src/pages/landing/CLAUDE.md`.

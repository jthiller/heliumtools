# CLAUDE.md

## Project Overview

heliumtools.org — operator utilities for the Helium network. Two deployable units:

- **`pages/`** — Cloudflare Pages static site (Vite + React). Landing page at `pages/public/src/pages/Landing.jsx`; its tool list is `pages/public/src/pages/landing/sections.js`.
- **`worker/`** — Cloudflare Worker API + cron (api.heliumtools.org). D1 (SQLite) database, Resend for email, Solana RPC for on-chain balances.

## Architecture

### Frontend (`pages/public/`)
- React + Vite, Tailwind CSS
- Routes defined in `src/main.jsx` (React Router)
- Tool listing hardcoded in `src/pages/landing/sections.js` (`SECTIONS`, plain data: each section has its `tools`; rendered by `Landing.jsx`, and read by the preview bake's palette check). The page opens on a compact text header (no shader band) and every card flows through one shared grid, each section's heading over its first card. A Cards / List switch in that header swaps the cards for a text-only list of the same `SECTIONS` (the visitor's choice is kept in `localStorage`; cards are the default, and the list needs nothing per tool). Each tool card is a tinted ground with framed, tilted snapshots of the real tool: the composition lives in `src/pages/landing/previews/<slug>.js` (keyed by the tool's `slug`; palette in `previews/tones.js`), the baked WebP prints in `src/assets/previews/<slug>/`, rendered by `ToolPreview.jsx` + `landing.css`. See `src/pages/landing/CLAUDE.md`. **Adding a tool means adding its preview** (config + baked prints). The capture/bake/shoot kit is `scripts/tool-previews/` (see its README). Its source captures are git-ignored and local only, so re-baking a card first means re-running that tool's capture script
- Each tool has its own directory, e.g. `src/oui-notifier/`, `src/dc-purchase/`, `src/l1-migration/`, `src/iot-onboard/`, `src/multi-gateway/`, `src/hnt-price/`, `src/lorawan-traffic/`, `src/hotspot-manufacturers/`, `src/iot-api/`
- Tools needing Solana wallets are wrapped in `SolanaProvider` in `main.jsx`
- **The browser never talks to a Solana RPC provider.** `SolanaProvider`'s `Connection` points at the Worker's relay, `POST /shared/solana-rpc` (`SOLANA_RPC_ENDPOINT` in `src/lib/sharedApi.js`), which forwards only the methods the wallet tools call to `SOLANA_RPC_URL`, from heliumtools.org origins, under per-IP limits. Never put an RPC URL or key in frontend code or a `VITE_*` variable (Vite inlines those into the public bundle). Anything else the browser needs from chain goes through a Worker endpoint. The relay is HTTP only, so confirm sends with `confirmAndVerify` (`src/dc-mint/solanaUtils.js`), never `connection.confirmTransaction` (WebSocket). A new RPC method the pages need is added to the relay's `METHODS` allowlist (see `worker/src/tools/shared/CLAUDE.md`)
- **A deck.gl map's zoom buttons are `components/MapZoomControl.jsx`, never MapLibre's `NavigationControl`.** deck.gl owns the camera, so MapLibre's buttons do nothing there (they are fine on a MapLibre-only map, such as `iot-api/SampleMap.jsx`). Render the control beside `<DeckGL>`, not inside `<MapGL>`. When the view state is React state, take it from `lib/useMapCamera.js` and set every camera through its `setViewState`: quick clicks then add up, and a click after a drag, a wheel zoom, a fit or a fly-to counts from where that left the map. `scripts/tool-previews/check-map-zoom.mjs` checks this headlessly on Hotspot Map, the fleet map and Multi-Gateway's map window
- Static, directly-linkable files live in `pages/public/public/` (Vite copies it to the site root). The Helium logo set under `public/brand/` is the one such asset library; `public/_headers` makes `/brand/*` CORS-open. Never rename a file there — its URL is embedded on other sites.
- **WebMCP (AI agent tools)**: every page registers validated agent tools via the W3C Web Model Context API. Core + site-wide tools live in `src/webmcp/` (mounted router-level in `main.jsx` and from `oui-notifier/Home.jsx` for that separate entry); each tool page has a colocated `webmcpTools.js`. See `pages/public/src/webmcp/CLAUDE.md`. **Keep `src/webmcp/catalog.js` in sync** when adding a tool page or renaming a page's agent tools.
- **Boxes use shadow, not borders.** Raised content cards/panels/modals/popovers are defined by the layered `shadow-soft` utility (and `shadow-soft-lg` for hover/floating elevation), not a `border border-border`. The shadow is a dark-mode-aware CSS variable (`--shadow-card` / `--shadow-card-lg` in `index.css`). Borders still belong on non-box elements: inputs, buttons, pills/tags, internal dividers (`border-b`, `divide-*`), and recessed `bg-surface-inset` panels.

### Worker (`worker/`)
- Cloudflare Worker with D1 binding (`DB`), KV binding (`KV`), two Durable Object bindings: `MULTI_GATEWAY_HUB` (`MultiGatewayHub`, used by Multi-Gateway) and `HNT_PRICE_HUB` (`HntPriceHub`, used by HNT Price), and three Rate Limiting bindings: `WORKER_CALLER_CEILING` (the combined per-prefix cap on cross-zone Worker callers in `lib/rateLimit.js`) and `SOLANA_RPC_READ_LIMIT` / `SOLANA_RPC_SEND_LIMIT` (per-IP limits on the browser's Solana relay, `/shared/solana-rpc`). No R2 binding — IoT-onboard recovery firmware images live in a public R2 bucket referenced by a hard-coded `*.r2.dev` URL in the frontend
- Entry point: `src/index.js` (HTTP routes + `scheduled()` handler)
- Tools organized under `src/tools/` (e.g., `src/tools/oui-notifier/`)
- Schema: `worker/schema.sql` (D1 tables include `mobile_onboard_artifacts` — short-lived capability blobs for mobile-onboard's "Configure with AI" brief; see that tool's doc)
- Shared Helium × Solana library: `src/lib/helium-solana.js` (program IDs, PDAs, instruction builders, plus `rpcConnection()` — the timeout-guarded `Connection` factory) — used by `multi-gateway`, and by `dc-mint` / `dc-purchase` / `hnt-price` for `resolveHntPriceOracle()` (the one implementation of the DataCreditsV0 oracle read)
- Other shared libs in `src/lib/`: `jupiter.js` (Jupiter Price v3 client on the keyed `api.jup.ag` host, `JUPITER_API_KEY` when set with a keyless fallback — the only token-USD source, shared by `hnt-price` and `wallet-dashboard`), `kv.js` (best-effort KV JSON helpers + `withKvLock`), `async.js` (`mapLimit`, bounded-concurrency map — used by vote and the onboard-date lookups), `rateLimit.js` (KV fixed-window limiter keyed per client IP, or per calling zone via `CF-Worker` for Workers on other zones, which all share one Cloudflare egress IP; those Workers combined also hit a per-prefix ceiling on the `WORKER_CALLER_CEILING` binding), `fetch.js` (`fetchWithTimeout`, a deadline whose timer ends with the request; use it instead of `AbortSignal.timeout` in code a Durable Object runs, where a pending timer keeps the object awake and billed), `response.js`, `solanaRpc.js`, `helius.js` (`getHeliusApiKey`: the Helius REST key parsed from `SOLANA_RPC_URL`, shared by `wallet-dashboard` and `council-emissions`)
- Cross-tool utility endpoints live under `src/tools/shared/` (prefix `/shared`), e.g. `/shared/geo` for CF-derived requester location and `/shared/solana-rpc`, the browser's only route to Solana (an allowlisted JSON-RPC relay to `SOLANA_RPC_URL`). Frontend clients for these live in `pages/public/src/lib/sharedApi.js`.
- Cron: a **6-hourly** trigger (`0 0,6,12,18 * * *`) plus a **15-min** trigger (`*/15 * * * *`). `scheduled()` in `src/index.js` branches on `event.cron` against the `FAST_CRON` constant it owns: the 15-min tick drives the Vote snapshot/history poll, the mobile-onboard agent-artifact purge, the hnt-price snapshot refresh (the backstop keeping `/hnt-price/current` warm when nobody is on its WebSocket), and the council-emissions indexer (budgeted, single-flight); the 6-hourly tick runs the heavier tasks — OUI notifier, DC purchase, IoT fees, Mobile fees and the multi-gateway last-seen record at `hour % 6 === 0` (00/06/12/18 UTC), the multi-gateway OUI cache at `hour === 0`.

### When to put something in `shared/` vs a specific tool
Default to the tool's own directory. Hoist to `shared/` only when:
1. **The code is not tool-specific** — it has no knowledge of any one tool's domain (e.g., gateways, OUIs, L1 migration). Reading `request.cf` or validating a Solana address qualifies; fetching gateway packets does not.
2. **Two tools are actually consuming it, or one has a concrete imminent need.** Speculative "might reuse this someday" doesn't count. One caller isn't enough — leave the utility with that caller until a second tool has code that wants it. Hoisting on a hunch creates a "shared" bucket that accumulates dead code.
3. **The shape is stable.** If the API is still being iterated on, let it bake inside the tool first. Hoisting signals "don't change this casually."

When hoisting, mirror the path on both sides: `worker/src/tools/shared/<handler>` ↔ `pages/public/src/lib/sharedApi.js` ↔ route prefix `/shared`. Don't create an ad-hoc top-level worker route outside `tools/` — the prefix router in `src/index.js` is the single dispatch point.

### Environments
- **Dev**: D1 `heliumtools-dev`, email from `alerts-dev@heliumtools.org`
- **Production**: D1 `heliumtools-prod`, email from `alerts@heliumtools.org`, routes to `api.heliumtools.org`
- Secrets (`RESEND_API_KEY`, `SOLANA_RPC_URL`, `ADMIN_TOKEN`) set via `wrangler secret put` — **never commit or log these values**
- **Always keep `worker/.dev.vars.example` in sync** — when you add, rename, or remove any env var the Worker reads (in `.dev.vars`, `wrangler.jsonc` `vars`, or code via `env.X`), update `worker/.dev.vars.example` in the same change. It is the committed, source-of-truth list of every variable, and must contain only placeholders — never real values.
- **Solana RPC**: Helius staked endpoint (Business plan, 200 RPS limit). Batch rate constants tuned in `worker/src/tools/oui-notifier/services/solana.js`

## Per-tool documentation

Each tool has its own `CLAUDE.md` next to its code, documenting both its worker and
frontend halves, cross-tool relationships, on-chain programs, and gotchas. The file
lives at the tool's logic center-of-gravity (worker dir for worker-heavy tools, the
frontend dir for frontend-heavy ones). Read the per-tool doc before working on a tool,
and keep it current: when a change alters a tool's endpoints, constants, on-chain
program IDs, cross-tool wiring, or documented behavior, update its `CLAUDE.md` in the
same commit (and add a row to the table below when you add a tool). The sections below
in this root file are a higher-level overview.

**A tool's WebMCP surface is part of its documented behavior.** Any change to a tool's
endpoints, parameters, response shapes, or user flows — and any new or removed tool
page — must update, in the same commit: the tool's `webmcpTools.js` (schemas and
descriptions are the agent-facing API docs), `pages/public/src/webmcp/catalog.js`, and
the `## WebMCP` section of the tool's `CLAUDE.md`. Follow the checklist in
`pages/public/src/webmcp/CLAUDE.md`.

**A tool's landing card is part of its documented behavior too.** Each card on `/` shows
framed snapshots cropped from the real tool, so it goes stale when the tool's UI does. A
new tool page ships with its card preview in the same commit: a `slug` in `landing/sections.js`, a
capture script, a composition in `pages/public/src/pages/landing/previews/<slug>.js`
(registered in `previews/index.js`), baked prints, and a `## Landing preview` section in
the tool's `CLAUDE.md`. A change to anything a tool's card shows (the components and states
listed in that `## Landing preview` section, or site-wide tokens, fonts and shared
components they include) re-captures and re-bakes that card in the same commit. Renaming
or removing a tool updates or removes its card. Follow the checklists in
`pages/public/src/pages/landing/CLAUDE.md`.

| Tool | Doc | Notes |
|---|---|---|
| Wallet Dashboard | `worker/src/tools/wallet-dashboard/CLAUDE.md` | Read-only aggregation over other tools; Mobile activity read browser-side from Helium's public Iceberg tables |
| OUI Notifier | `worker/src/tools/oui-notifier/CLAUDE.md` | + `README.md` (full endpoint/API reference) |
| DC Mint | `worker/src/tools/dc-mint/CLAUDE.md` | HNT→DC burn; `DcMintModal` reused by other tools |
| Buy Data Credits | `worker/src/tools/dc-purchase/CLAUDE.md` | Fiat→DC; **hidden from the landing page** (not fully working) |
| IoT Hotspot Onboarding | `worker/src/tools/iot-onboard/CLAUDE.md` | Web Bluetooth + dewi.org onboarding proxy |
| Mobile WiFi Onboarding | `worker/src/tools/mobile-onboard/CLAUDE.md` | Self-serve converted WiFi networks → Mobile data-only Hotspots; locally-built txns + RadSec cert proxy |
| Update Hotspot Location | `worker/src/tools/update-location/CLAUDE.md` | Wallet-driven re-assert of `update_iot_info_v0` (location/elevation/gain) on onboarded IoT Hotspots |
| Multi-Gateway | `worker/src/tools/multi-gateway/CLAUDE.md` | Live packet dashboard; runs the `jthiller/multi-gateway` fork |
| Hotspot Reward Claimer | `worker/src/tools/hotspot-claimer/CLAUDE.md` | Treasury-subsidized reward claims |
| L1 Migration | `worker/src/tools/l1-migration/CLAUDE.md` | Broadcasts pre-signed migration txns |
| veHNT Positions | `worker/src/tools/ve-hnt/CLAUDE.md` | Governance lockup analyzer |
| HNT Price | `worker/src/tools/hnt-price/CLAUDE.md` | **Worker-heavy** — public HNT price API for other teams (replaces unauthenticated Pyth Hermes): KV snapshot (`/current`), live chain read (`/instant`), and WebSocket (`/ws`) and SSE (`/sse`) streams from the `HntPriceHub` DO, which sleeps between its polls (`/sse` is served by the Worker, because a stream that ends in the DO would keep it awake). `README.md` next to it is the external API reference; the `/hnt-price` page is a live SSE-driven demo of it plus human-readable endpoint docs |
| Vote (Proposal Viewer) | `worker/src/tools/vote/CLAUDE.md` | **Blind pages** — live vote activity, outcomes + trend chart (`/vote`, election-aware), plus a current/past-votes index (`/votes`). Worker cron-polls the RPC and serves all viewers from a KV snapshot + D1 history (no per-viewer RPC); resolved votes freeze and rebuild their roster from D1 |
| Council Emissions | `worker/src/tools/council-emissions/CLAUDE.md` | `/council-emissions`, the landing page's Governance section — every HIP-149 Advisory Council emission from the `hip149-council` mini-fanout to each seat wallet, and where that HNT went (FIFO, followed wallet to wallet until swapped, locked, burned or on an exchange). FAST_CRON indexer stores parsed txs in D1 and replays a pure tracer into KV views; no per-viewer RPC |
| Hotspot Map | `pages/public/src/hotspot-map/CLAUDE.md` | Frontend-heavy; deck.gl/MapLibre map |
| LoRaWAN Traffic Map | `pages/public/src/lorawan-traffic/CLAUDE.md` | Frontend-only (no worker); `/lorawan-traffic`, a network-wide deck.gl/MapLibre map of every Hotspot that delivered LoRaWAN packets in the last 1/7/30 days, colored by the network operator (OUI) that received them. Read browser-side from `api-iot.heliumtools.org` (`lib/iotStatusApi.js`), operators named from `helium/well-known` |
| Hotspot Manufacturers | `pages/public/src/hotspot-manufacturers/CLAUDE.md` | Frontend-only (no worker); `/hotspot-manufacturers`, one deck.gl dot per active, located IoT Hotspot, colored by manufacturer (the on-chain collection it was issued into; two rows count a second collection with it, `FOLDS` in its `data.js`). One index and one binary file a day from `api-iot.heliumtools.org` (`lib/iotStatusApi.js`); seven colors pinned by collection address; counts for the network or the open part of the map. Checked headlessly from disk by `scripts/tool-previews/check-hotspot-manufacturers.mjs` |
| Helium IoT API | `pages/public/src/iot-api/CLAUDE.md` | Frontend-only (no worker); `/iot-api`, live documentation for `api-iot.heliumtools.org` (helium-iot-service, a separate private repo). Every sample is a real browser request drawn as a map or chart beside its JSON; includes a worked "active Hotspots in an area" scan with CSV/GeoJSON export. On the landing page's Developers section with the HNT Price API |
| Brand Guidelines | `pages/public/src/brand/CLAUDE.md` | Frontend-only; Helium logo files hosted at stable `/brand/*` direct-link URLs (`pages/public/public/brand/`, CORS via `_headers`) + usage rules |
| Shared utilities | `worker/src/tools/shared/CLAUDE.md` | Tool-agnostic `/shared` endpoints, incl. the browser's Solana RPC relay |
| Landing tool cards | `pages/public/src/pages/landing/CLAUDE.md` | Cross-cutting frontend — the "paper stack" card previews on `/`: page header and shared card grid, per-tool compositions, palette (neighbour rule checked by the bake); kit in `scripts/tool-previews/` |
| WebMCP agent tools | `pages/public/src/webmcp/CLAUDE.md` | Cross-cutting frontend — W3C Web Model Context API: site-wide + per-page agent tools with input validation |

## Common Commands

```bash
# Frontend dev
cd pages/public && npm run dev

# Frontend regression checks (Node.js 24+; mocked APIs, no on-chain writes)
cd pages/public && npm test

# Worker dev
cd worker && wrangler dev

# Worker tests (Node.js 24.15+; services mocked, nothing broadcast)
cd worker && npm test

# Query production D1
cd worker && npx wrangler d1 execute heliumtools-prod --env production --remote --command "SELECT ..."

# Force-deploy worker (production) — normally not needed; main pushes auto-deploy
cd worker && wrangler deploy --env production

# Tail production logs
cd worker && npx wrangler tail --env production
```

## OUI Notifier — Key Concepts

### Notification Escalation
Alert thresholds fire at **14, 7, and 1 days remaining**. The `last_notified_level` field on subscriptions tracks which threshold was last sent. Escalation order: 0 (none) → 14 → 7 → 1. A 20% balance increase resets `last_notified_level` to 0 (top-up detection).

### Burn Rate
- **1-day**: most recent segment between consecutive balance snapshots, normalized to per-day
- **30-day**: total burn across all data / total time span
- Days remaining uses `Math.max(burn30d, burn1d)` — whichever is higher (more conservative)
- Effective balance = `balance - ZERO_BALANCE_DC` (3,500,000 DC / $35 floor)

### Database Tables
- `users` — email, verified flag, uuid
- `subscriptions` — links user to escrow_account, tracks `last_notified_level`, `last_balance_dc`
- `ouis` — catalog of all OUIs (oui, owner, payer, escrow, delegate_keys)
- `oui_balances` — daily DC balance snapshots per OUI (used for burn rate + charts)

## IoT Hotspot Onboarding — Key Concepts

### BLE Connection
- Uses Web Bluetooth API to connect to Helium IoT Hotspots running `gateway-config` firmware
- GATT service UUID: `0fda92b2-44a2-4af2-84f5-fa682baa2b8d`
- Characteristics defined in `src/iot-onboard/bleTypes.js`, protobuf in `bleProto.js`
- **BLE reads must be sequential** — parallel reads cause "GATT operation failed" errors
- Not all characteristics exist on all firmware variants — each read is wrapped in try/catch (`safeRead`)
- Some Hotspots have time-limited BLE sessions — liveness polling detects silent disconnects
- ADD_GATEWAY uses write+poll-read (not notify): write encoded protobuf, then poll `readValue()` every 500ms; firmware returns `init`/`processing` ASCII strings during ECC signing, then the signed AddGatewayV1 binary

### On-Chain Onboarding
- Two-step process: **Issue** (create compressed NFT entity) → **Onboard** (register on IoT network)
- Two modes, settled at Issue and permanent: **full** (through the maker, PoC eligible, base 1M + 100k location DC) and **data-only** (base 50k + 50k location DC, no maker). A maker-issued Hotspot can't be onboarded data-only, or the reverse
- Full: the worker forwards both steps to `onboarding.dewi.org/api/v3` (`/transactions/create-hotspot`, `/transactions/iot/onboard`) — that service handles ECC verification and returns ready-to-broadcast txns. Data-only: the worker builds both txns itself (`services/dataOnly.js`), decoding the BLE-signed `AddGatewayV1` (`services/addGateway.js`) for the ECC verifier
- Some returned txns are fully pre-signed (maker + ECC verifier); others need the user's wallet. `signAndBroadcast` in `IotOnboard.jsx` inspects `header.numRequiredSignatures` to decide.
- Maker lookup proxied through worker: queries `onboarding.dewi.org`, checks maker DC balance on-chain. Pass `user_pays: true` to onboard endpoint only when maker DC is insufficient — otherwise omit `payer` so the maker covers SOL fees too.
- Helium → Solana address conversion: bs58 decode, slice bytes `[2, 34)` (skip version + net_type, drop checksum)
- When the wallet pays the DC (maker short in full mode, always in data-only), the panel and `/onboard` (`code: "insufficient_dc"`) both refuse a wallet that holds less than the mode's fee
- Stale-firmware Hotspots return short ASCII error strings instead of signed binary; surfaced as `StaleFirmwareError` with a link to a recovery firmware image (a hard-coded public `*.r2.dev` URL in the frontend, not served by the worker)
- Location assertion uses H3 resolution-12 cells; on-chain fees cached in KV with 6h cron refresh (`services/fees.js`)

### Helium-Solana Shared Library (`worker/src/lib/helium-solana.js`)
- All Helium program IDs, token mints, and static PDAs (computed once at module load)
- `buildIssueInstruction()` — used by `multi-gateway`, `mobile-onboard` and `iot-onboard`'s data-only mode; `buildOnboardInstruction()` — `multi-gateway` and `iot-onboard`'s data-only mode (`mobile-onboard` has its own `buildOnboardMobileInstruction`/`buildUpdateMobileInfoInstruction`); `iot-onboard`'s full mode delegates to the Helium onboarding server
- `heliumWalletKey(wallet)` / `addGatewayNamesOwner(unsignedMsgHex, wallet)` — a wallet as the Helium key an add-gateway message carries as its owner (`0x01`, then the 32 key bytes), and the test that a message names it. The ECC verifier co-signs a data-only issue only when that owner is the transaction's recipient. Used by `mobile-onboard` (checks the browser's token) and `multi-gateway` (the owner it sends its aggregator); `iot-onboard` decodes the owner a Hotspot signed instead
- DAS helpers: `fetchAsset()`, `fetchAssetProof()`, `getCanopyDepth()`, `isDasNotFound()` (the one test for "the asset index doesn't have this cNFT yet", used by `iot-onboard` and `mobile-onboard`)
- Onboard dates — `hotspotInfoCreatedAt(env, address)`: a Hotspot's on-chain onboard time on one network, the block time of the oldest successful signature on its IoT/Mobile info account (one `getSignaturesForAddress`; returns `{ createdAt, final }` — a full page is a final null). The one definition of "onboard date". Callers go through `onboardedAtFor(env, addresses, { beforeMiss })`: the one `onb:<address>` KV cache shared by `wallet-dashboard` and `hotspot-map`, then a batched existence check (accounts that don't exist read null, uncached, with no signature lookup), then lookups; `beforeMiss` is where callers rate-limit. Addresses come from `hotspotInfoAccounts(entityKey, networks)` / `hotspotInfoKey(network, entityKey)` — `iotInfoKey`/`mobileInfoKey`'s seeds, but accepting keys up to `MAX_HOTSPOT_ENTITY_KEY_LEN` (500, also `isValidEntityKey`'s cap; Mobile WiFi keys run ~366). Never substitute the Entity API's `created_at`
- `rpcConnection(url)` — the timeout-guarded `Connection` factory (10s timeout on every RPC round trip via `fetchWithTimeout`, commitment "confirmed"). web3.js has no timeout of its own, so a hung RPC would otherwise hold the request open until the isolate is killed. Used by `hnt-price` and `dc-mint`'s build handlers
- `resolveHntPriceOracle(connection)` — reads the governance-rotated HNT price oracle out of the DataCreditsV0 singleton (`DC_KEY`, byte offset 104), the only account `mint_data_credits_v0` accepts. One implementation for three consumers: `dc-mint` (re-exports it from its own `lib/solana.js`), `dc-purchase`, and `hnt-price`. No cache, no fallback constant — never hardcode a feed account
- Anchor discriminators, Borsh Option encoding

## L1 Migration

- Server-side transaction handling at `worker/src/tools/l1-migration/`
- Fetches pre-signed transactions from `migration.web.helium.io`, broadcasts via worker's `SOLANA_RPC_URL`
- Supports both Helium B58 and Solana base58 address formats (manual checksum verification, no `@helium/address` dependency in worker)
- Polls `getSignatureStatuses` in batches of 256, sends in batches of 50

## Multi-Gateway — Key Concepts

### Architecture
- Live operator dashboard for a fleet of Hotspots: page header (with the "Add a Hotspot" setup button), fleet totals, gateway list, per-Hotspot inspector card on selection.
- The gateway list and its totals leave out gateways that have been offline for 30 days. The worker filters `GET /multi-gateway/gateways` against its own last-seen record in KV (`last-seen.js`, written by the 6-hourly cron), because the aggregator forgets last-uplink times on restart. Keys stay on the aggregator, and a gateway is listed again when it reconnects.
- Inspector card stacks: header (name + region pill) → unified filter row → canvas RSSI scatter chart (with a floating NetID legend whose entries switch NetIDs on and off; the top seven non-Helium NetIDs of the gateway's network batch get distinct colors, busiest first) → SVG events bar (joins/downlinks) → packet table. All four share the same hover state so a chart hover highlights the corresponding row in the table and the matching event marker, and vice versa.
- The packet table runs full height in the page (no inner scroll box) and is virtualized against the window's scroll.
- Live packet ingestion via SSE (`worker/src/tools/multi-gateway/`). Each packet gets `_id` (monotonic, parent-assigned) and `_new: true` for SSE-delivered vs `false` for initial fetch.

### Client-side segmentation (`segmentation.js`)
- Two devices can share a DevAddr, so the chart groups packets into "tracks" by frame-counter continuity (`FCNT_GAP_MAX = 64`, with wrap support near the 16-bit top). RSSI is a tie-breaker only (`RSSI_HARD_LIMIT_DBM = 15`).
- Joins/downlinks aren't track-correlatable (joins have no dev_addr; downlinks use a separate counter), so they're bucketed into synthetic `joins` / `downlinks` track ids and rendered in the events bar instead of the scatter chart.
- Pure module — no React deps; callers hold state in a ref and call `ingest()` / `ingestBatch()`.

### Canvas chart (`PacketScatter.jsx`)
- Hand-rolled `<canvas>` (replaced recharts; PR #53). Single rAF loop reads from a `stateRef` so prop churn doesn't tear it down.
- xMax anchored to `Date.now()` per frame for smooth live-time scrolling; xMin stays at the earliest visible packet.
- Hover band uses a proportionally-damped Catmull-Rom interpolation — both x and y tangent components scale by the same factor when the natural offset would extend past the next point, preventing overshoot/loops on irregular timing without flattening normal curves.
- Sticky-band hover: `pointInBand()` keeps the highlight while the cursor is inside the band envelope; tooltip anchors to the closest dot in the hovered track.
- New-packet pulse keys off the parent's `_new` flag; first non-empty load is snapshotted as "already seen" so initial render and Hotspot switches don't pulse en masse.
- `plotLeftFor`, `PLOT_RIGHT`, and `PULSE_DURATION_MS` are exported and consumed by `EventsBar` so the two surfaces' time axes line up to the pixel.

### Layout invariants
- Chart and events bar share the same `px-2` horizontal inset and the same xDomain prop. Don't change one without checking both.
- Sibling components rendered with `key={mac}` need *unique* keys among siblings (use `scatter-${mac}`, `events-${mac}`) — duplicate keys leak old DOM on Hotspot switch.
- `GatewayDetail` is `memo`'d. Hover-induced re-renders still pass through (the table needs hover for row highlighting), but other parent state changes (the 1Hz `nowTick` heartbeat) skip it.

## Wallet Dashboard — Key Concepts

Read-only, full-screen bento overview of any wallet (`/wallet-dashboard/:address`, with `?wallet=` accepted and redirected to the canonical path). No wallet connect. It's a thin **aggregation layer** that reuses other tools' primitives rather than re-implementing on-chain logic.

- **Worker** (`worker/src/tools/wallet-dashboard/`, prefix `/wallet-dashboard`): `GET /summary` (balances + USD prices + fleet stats, KV-cached ~60s), `GET /fleet` (full per-Hotspot list, KV-cached ~120s, shared with /summary), `GET /transactions` (categorized via Helius enhanced API, `getSignaturesForAddress` fallback), `POST /rewards` (batched ≤50 pending+lifetime rewards; reuses the claimer's `getBulkPendingRewards` but KV-caches per-batch ~15min and is cache-first — rewards distribute ~daily), `POST /onboarded` (batched ≤50 on-chain onboard dates, KV-cached per Hotspot ~90d). The client also calls `/ve-hnt/positions` directly. The dashboard does NOT use the shared `/hotspot-claimer/wallet/rewards` (that must stay live/uncached for claims).
- **Onboard dates come from chain, never Entity API `created_at`** (an indexer row-insert time; its IoT table's 2025-08-05 re-index stamped nearly every IoT Hotspot with that date) — via lib's onboard-date helpers above. L1-era Hotspots show their 2023 migration date.
- **Prices** (`services/prices.js`): **Jupiter Price API v3** by mint for HNT/MOBILE/SOL/IOT + DC fixed (100,000 DC = $1). **CoinGecko is intentionally avoided — it blocks Worker egress IPs.**
- **Rewarded/never-rewarded is rewards-derived, never `is_active`** (the Entity API field is always false — see memory). A Hotspot with zero lifetime rewards is "Never rewarded" (labelled "Idle" before 2026-10). Lifetime/claimed come from the additive fields in `hotspot-claimer/services/oracle.js` `computeTokenResult`.
- **IoT connectivity + traffic** come from `https://api-iot.heliumtools.org` (helium-iot-service), fetched **directly from the browser** (`lib/iotStatusApi.js`) — keyless, CORS-open, edge-cached upstream; no worker proxy. `useFleetIotStatus.js` makes the ONE per-row fan-out (`/v1/gateways/{address}`): Active/Inactive per UTC data day (`livenessDay` — the liveness `dataThrough` marks the END of a 24h window, so `…10-04T00:00Z` = Oct 3; never "online right now") plus the same response's 30-day `utilization` block (delivered LoRaWAN messages + OUI ids; "messages" in the UI, not reward amounts — multi-buy counts a device message at every Hotspot that delivered it). Connectivity × traffic = the four health states in `format.js` (`iotHealthOf`); the shell's `aggregateIotStatus` derives every row's verdicts once per scan flush and every IoT surface reads it. Wallets with IoT Hotspots also make one `/v1/iot/utilization` index request per page (5-min memo) for window completeness. Per-Hotspot daily traffic by OUI (`/iot/utilization?series=1`) and the modeled coverage footprint (`/iot/coverage`) are fetched lazily for an OPENED Hotspot only; OUI names come from `helium/well-known` (raw.githubusercontent.com, browser-direct, `lib/wellKnownOuis.js`, ported from World Explorer).
- **Mobile activity** is read **directly in the browser** from Helium's public Mobile Apache Iceberg tables (REST catalog `catalog.mobile.helium.io` + bucket `mobileoracles-mainnet.helium.io`, both anonymous and CORS-open; no worker proxy), in a Web Worker (`wallet-dashboard/mobile/`, icebird + hyparquet, ZSTD + GZIP decompressors via a regex alias in `vite.config.js`): daily data-transfer HNT for the last 7 UTC days with the rewarded bytes it paid for, users served for the latest usage day, bans, and for WiFi indoor/outdoor Hotspots (366-char RSA keys; data-only Hotspots don't heartbeat) heartbeats and rejected heartbeats in a 60-min window plus speedtest averages in 24 h. Only for fleets with a Mobile Hotspot (ecc_compact `11…` keys, e.g. CBRS radios, never appear in these tables and aren't counted). A sliding window ends now only while its table is fresh (checked ok within 5 min); otherwise it freezes at the last good check and every surface names it by its end ("in the 60 min to 3:42 PM"), so an outage never reads as "no heartbeat". Heartbeats, location trust and speedtests are WiFi health signals: data-transfer HNT is paid per rewarded byte and doesn't depend on them. Files are read whole once for every key, so the cost is per page, not per Hotspot (~53 MB on a cold first load with WiFi Hotspots, ~23 MB data-only, then ~4.4 MB per ~16-min heartbeats commit while visible), cached in Cache Storage (bytes), IndexedDB (per-wallet extracts) and a localStorage paint. Kept live: a check every 2 min while visible (a wallet switch cancels the running one, downloads included), a file-set diff per table, and arrivals (a row-id diff, so compactions never count) drive the arrival motion. `aggregateMobile` (`mobileFormat.js`) is the one derivation every Mobile surface reads. The PoC reward tables are stale since 2026-07-06 (HNT shown is data transfer only), and the path depends on the bucket keeping CORS (no fallback).
- IoT data-only vs full is inferred from the onboarding fee (`< IOT_DATA_ONLY_FEE_MAX`, 500,000 DC, ⇒ data-only — sits between the ~50k data-only and ~1M full fees). Coordinates are decoded client-side from each row's H3 `location` (the Entity API lat/long is sparsely populated).
- **Frontend** (`pages/public/src/wallet-dashboard/`): `WalletDashboard.jsx` (bento shell + URL-as-source-of-truth), `recentWallets.js` (the lookup screen's Recent wallets: last 8 viewed, this browser's localStorage only), `FleetMap.jsx` (deck.gl/MapLibre, adapted from Hotspot Map; traffic-sized dots + selected-Hotspot coverage footprint and, for a selected WiFi Mobile Hotspot, its heartbeat positions vs its asserted cell), `useFleetRewards.js` (progressive 50-batch reward fan-out to the cached `/rewards`, concurrency 3), `useFleetIotStatus.js` (per-IoT-Hotspot api-iot fan-out, concurrency 8), `useIotLookups.js` (lazy per-wallet/per-Hotspot api-iot + well-known lookups), `IotTrafficDetail.jsx` + `IotTrafficChart.jsx` (one Hotspot's daily messages as a stacked bar per OUI), `mobile/` (the Mobile activity engine and its `useMobileActivity` hook; one lazy worker per page), `mobileFormat.js` (`aggregateMobile`), `arrivalMotion.jsx` (live-arrival motion, off under reduced motion), `cards/*.jsx` (incl. `IotStatusCard.jsx`, `MobileActivityCard.jsx`), `format.js`. No SolanaProvider (read-only).

## Deployment

Both Pages and Worker auto-deploy from the `main` branch — any merge or direct push to `main` ships to production. There is no staging gate between commit and prod, so treat every commit to `main` as a production release. `wrangler deploy --env production` is only needed for out-of-band force deploys (e.g., config rollbacks).

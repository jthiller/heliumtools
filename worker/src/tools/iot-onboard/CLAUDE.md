# IoT Hotspot Onboarding

Connect to a Helium IoT Hotspot over Web Bluetooth, configure it, and register
it on Solana. The browser pairs with the Hotspot's `gateway-config` firmware,
reads diagnostics / configures WiFi, then asks the on-board ECC chip to sign an
`AddGatewayV1` transaction. That signature drives the two-step **Issue** (create
the compressed-NFT entity) → **Onboard** (register on the IoT network + assert
location) flow, in one of two modes:

- **Full**: the worker forwards the signature to the Helium onboarding server
  (`onboarding.dewi.org`), which returns transactions issuing and onboarding the
  Hotspot through its maker. PoC-eligible; 1,100,000 DC, paid by the maker when
  it holds enough and by the wallet otherwise.
- **Data-only**: the worker builds both transactions itself and the wallet pays
  for them; no maker is involved. 100,000 DC.

The mode is settled by the Issue step and can't be changed afterwards (see
**Full vs data-only**). Requires a connected Solana wallet (the tool is wrapped
in `SolanaProvider`); no other account is used.

## Architecture

This tool has two halves: a **BLE layer** that lives entirely in the browser, and
an **on-chain layer** in the worker. The worker never touches Bluetooth. For the
full mode it is a proxy to the onboarding server plus an on-chain status reader;
for the data-only mode it builds the transactions itself.

### Worker (API) — prefix `/iot-onboard`

Entry point: `index.js` → handlers under `handlers/`. Registered in
`worker/src/index.js` (`{ prefix: "/iot-onboard", handler: handleIotOnboardRequest }`),
which also wires the cron export `refreshOnboardFees`.

**Endpoints:**
- `GET /fees` — current on-chain onboarding fees (`full` / `data_only`, each
  `{ base, location }` in DC), KV-cached. Served straight from `getOnboardFees`.
- `POST /lookup { onboarding_key?, gateway_pubkey? }` — runs three things in
  parallel: (1) maker info from the onboarding server + maker DC balance on-chain,
  (2) on-chain status, (3) fee fetch. Returns `{ maker, onchain, modes, fees }`.
  - `maker.dc_sufficient` is true when the maker's DC covers the full cost
    (`fees.full.base + fees.full.location`); when it is false the owner pays.
  - `onchain` is `{ issued, onboarded, has_location }`.
  - `modes` is the onboard modes still open to this Hotspot, read from the
    chain: `["full", "data_only"]` before it is issued; one of them after
    (from its asset's collection, or from `is_full_hotspot` once onboarded);
    `[]` when that can't be read (the asset index hasn't caught up, or failed)
    or when no `gateway_pubkey` was sent. `[]` means "ask again", never "full".
    The page offers only what is listed.
  - An RPC error on the status read fails the lookup (500) rather than reading
    as "not issued".
- `POST /issue { owner, gateway_pubkey, add_gateway_txn, mode }` — `mode` is
  `"full"` or `"data_only"` (`ONBOARD_MODES` in `config.js`) and is **required**:
  a request without one gets **400** `code: "mode_required"` ("This page is out
  of date…"), because the choice is permanent and a page from before data-only
  existed would otherwise get a maker issue. Short-circuits with `{ already_issued: true }` if the keyToAsset PDA already
  exists. Returns `{ already_issued: false, mode, transactions: [base64] }`;
  `mode` is the one the transactions were built for.
  - full: forwards the base64 BLE-signed `AddGatewayV1` to
    `onboarding.dewi.org/api/v3/transactions/create-hotspot` and returns its
    maker-signed `solanaTransactions`.
  - data_only: decodes the `AddGatewayV1`, requires it to name this Hotspot and
    this owner (400 otherwise), builds `issue_data_only_entity_v0` paid by the
    owner, and has the ECC verifier co-sign it. The owner still has to sign.
    A signature the verifier rejects is **400** `code: "bad_gateway_signature"`.
- `POST /onboard { owner, gateway_pubkey, mode?, user_pays?, location?, elevation?, gain? }`
  — requires the entity to already be issued (keyToAsset present). `location` is
  an H3 res-12 cell as a **hex** string. Returns `{ already_onboarded: false,
  mode, transactions: [base64] }`.
  - A Hotspot that already has an IoT info account gets
    `{ already_onboarded: true, has_location }` and no transaction, in either
    mode and whatever else was sent: both onboard instructions create that
    account (`init`), so a second onboard can only fail on chain. Setting its
    location is `update_iot_info_v0`, the update-location tool's job.
  - `mode` defaults to `"full"` here (unlike `/issue`): a missing mode on an
    already-issued Hotspot can't change what it is. `gain` must be an integer
    from 10 to 150 (dBi × 10) and `elevation` an integer, else **400**; the
    program rejects anything else, at the fee payer's expense.
  - Whenever the owner pays the DC (`user_pays` in full mode, always in
    data-only), their balance is checked first, at `confirmed`: below the
    mode's base fee (plus its location fee when `location` is sent) it returns
    **400** `{ error, code: "insufficient_dc", required_dc, balance_dc }` and
    builds nothing.
  - full: forwards to `onboarding.dewi.org/api/v3/transactions/iot/onboard`,
    converting `location` to **decimal** (the onboarding server wants decimal u64).
  - data_only: builds `onboard_data_only_iot_hotspot_v0` with the owner as payer,
    DC payer and Hotspot owner. Refuses with **409** `code: "not_data_only"` (a
    maker-issued Hotspot), **409** `"stale_data_only_tree"` (issued into an earlier
    data-only tree), **409** `"asset_not_indexed"` (issued seconds ago; retryable)
    and **403** `"not_owner"`.

**Full mode is a pass-through; data-only mode is built here.** In full mode
`/issue` and `/onboard` forward to `onboarding.dewi.org/api/v3`, which performs
ECC verification and constructs the Solana instructions. In data-only mode the
worker assembles the transactions from the shared instruction builders and calls
the ECC verifier itself, the way `multi-gateway` does (see **Related tools**).

**Handlers / services:**
- `handlers/lookup.js` — `fetchMakerInfo()` hits `GET /hotspots/<onboarding_key>`
  (404 ⇒ no maker; a 5s timeout or a server error fails the lookup), converts the maker's Helium
  address to a Solana pubkey, reads its DC ATA balance directly off the SPL token
  account (`readBigUInt64LE(64)`). `fetchOnchainStatus()` reads the `keyToAsset` and
  `iotInfo` PDAs and the DataOnlyConfig in one `getMultipleAccountsInfo`:
  account-exists ⇒ `issued` / `onboarded`; `has_location` is byte 41 of
  `IotHotspotInfoV0` (`disc(8)+asset(32)+bump(1)+Option<u64> tag`) being `1`. It
  also derives `modes` (see `/lookup`); only an issued, not-yet-onboarded Hotspot
  costs a DAS `getAsset`.
- `handlers/issue.js` — full: pass-through to `/transactions/create-hotspot`;
  surfaces the server's `errorMessage`. 15s request timeout. data-only:
  `issueDataOnly()`.
- `handlers/onboard.js` — full: pass-through to `/transactions/iot/onboard`,
  building the payload conditionally (see `user_pays` logic below), 15s request
  timeout. data-only: `buildDataOnlyOnboardTransaction()`. Either way it first
  reads keyToAsset, iotInfo and the owner's DC account (plus the DataOnlyConfig
  for data-only) in one `getMultipleAccountsInfo` on `rpcConnection()`, so an RPC
  error fails the request instead of reading as a missing account (which, for
  the DC account, would read as a zero balance), and the read is at `confirmed`.
- `handlers/fees.js` — trivial wrapper returning `getOnboardFees(env)`.
- `services/addGateway.js` — `decodeAddGateway(base64)`: a small hand-rolled
  protobuf reader for the Hotspot's response (a `blockchain_txn` envelope whose
  field 1 is `blockchain_txn_add_gateway_v1`). Returns the Hotspot's address, the
  owner's Solana address, the gateway signature, and the **unsigned message**:
  the wire bytes with the three signature fields (3, 4, 6) dropped and every
  other field kept as sent, which is what the Hotspot signed and what the ECC
  verifier checks. `addGateway.test.js` holds it equal to what the onboarding
  server sends the verifier (`@helium/transactions` `toProto(true)` re-encoded).
- `services/dataOnly.js` — `buildDataOnlyIssueTransaction()` (issue + ECC
  verifier co-sign; no RPC of its own, the handler passes the blockhash) and
  `buildDataOnlyOnboardTransaction()` (DAS asset, the refusals, then proof +
  blockhash + canopy depth together), plus `parseDataOnlyConfig()` /
  `isDataOnlyAsset()` / `assetIdOf()`. Expected refusals are thrown as
  `DataOnlyError { status, code }`. Both transactions are legacy messages of
  exactly `[compute unit limit, compute unit price, instruction]`; the verifier
  signs nothing else. A tree's canopy depth is remembered per tree address for
  the isolate's life: it can't change, and reading it means downloading the
  whole tree account.
- `test/fixtures.js` — the signed `AddGatewayV1` fixtures and the fetch mocks the
  handler tests share (not a test file itself).
- `services/fees.js` — reads onboarding fees by decoding two on-chain Solana
  accounts directly (no fee HTTP API): `SubDaoV0` (for `onboarding_dc_fee` at byte offset 304, and
  `onboarding_data_only_dc_fee` found by skipping the `emission_schedule` Vec) and
  `RewardableEntityConfigV0` (IoT config location fees, located by scanning for the
  `min_gain=10`/`max_gain=150` marker). KV-cached under `iot-onboard:fees:v1` with a
  **7h TTL** (deliberately longer than the 6h cron so the cache never gaps). Falls
  back to hard-coded HIP defaults (`full {1M, 100k}`, `data_only {50k, 50k}`,
  `stale: true`) when RPC is unavailable. `refreshOnboardFees()` is the cron entry —
  the worker runs it 4×/day (00/06/12/18 UTC, per `wrangler.jsonc`).

### Frontend (`pages/public/src/iot-onboard/`)

- `IotOnboard.jsx` — single-page component. `StartPage` → pair → connected view
  with three panels: `DiagnosticsPanel`, `WifiPanel`, `OnboardPanel`. The onboard
  panel is a step machine seeded from the `/lookup` on-chain status (e.g.
  already-issued jumps straight to `location`). Location step uses a MapLibre map + H3 res-12 hex overlay (`h3-js latLngToCell`),
  auto-fetches ground elevation from `api.open-elevation.com`, and supports browser
  geolocation.
  - **Steps.** `lookup → issue → location → done`, seeded from `/lookup`. A
    Hotspot that is onboarded without a location goes to `no_location`, which
    only links to `/update-location`. A failed lookup stays on `lookup` with a
    "Try again" button: nothing can be issued without one, since issuing blind
    would settle the mode without the owner having seen the choice.
  - **Mode.** `openModes` is the worker's `modes` (a response without the field
    means full only; the mode this session issued as stands in right after an
    issue). One open mode is the mode. With both open it is the user's pick, and
    Issue is disabled until there is one, unless the maker pays, which makes
    full the mode. No open modes shows "Check again". The mode cards show when
    the wallet pays (maker short on DC, or a data-only Hotspot); a closed card
    is disabled with the reason and no price.
  - **Sending.** `sendAll()` first checks the response's `mode` is the one
    asked for, then sends each transaction with `signAndBroadcast`, with
    `preflight: true` for data-only (the wallet pays those fees).
  - **DC.** When the wallet is about to pay an onboard, the panel reads its DC
    balance (`getParsedTokenAccountsByOwner`, re-read after a top-up) as a
    hint: a shortfall shows in the cost card and turns the button into "Top up
    Data Credits", which opens dc-mint's `DcMintModal` preset to the missing
    amount. The worker's `insufficient_dc` is the verdict: the panel takes its
    `required_dc` / `balance_dc` and opens the same dialog.
  - `signAndBroadcast()` inspects `message.header.numRequiredSignatures`: if the
    user's wallet is among the required signers it signs via the wallet adapter,
    otherwise the txn is broadcast raw via `sendRawTransaction` (a maker-signed
    transaction).
- `useHotspotBle.js` — the entire Web Bluetooth state machine (status, pubkey,
  onboarding key, diagnostics, WiFi, `writeAddGateway`). Pure hook; no worker calls.
- `bleProto.js` — protobufjs (`light` build) message definitions for the BLE
  characteristics: `diagnostics_v1`, `wifi_services_v1`, `wifi_connect_v1`,
  `wifi_remove_v1`, `add_gateway_v1`. Also defines `StaleFirmwareError`.
- `bleTypes.js` — the GATT `SERVICE_UUID` and the characteristic UUID map.
- `pages/public/src/lib/iotOnboardApi.js` — API client (`fetchOnboardFees`,
  `lookupHotspot`, `requestIssue`, `requestOnboard`). Dev proxies `/api/iot-onboard`,
  prod hits `https://api.heliumtools.org/iot-onboard`.

## Key Concepts

### BLE layer (Web Bluetooth)

- **GATT service UUID:** `0fda92b2-44a2-4af2-84f5-fa682baa2b8d`. All characteristic
  UUIDs are in `bleTypes.js` (`PUBKEY`, `ONBOARDING_KEY`, `DIAGNOSTICS`,
  `ETHERNET_ONLINE`, `WIFI_*`, `ADD_GATEWAY`, `ASSERT_LOC`, `LIGHTS`).
- **Reads must be sequential.** Parallel `readValue()` calls cause
  "GATT operation failed for unknown reason". The connect path reads pubkey →
  onboarding key → diagnostics → ethernet → SSID one at a time (`safeRead`).
- **Not all characteristics exist on every firmware variant.** Each read is wrapped
  in try/catch (`safeRead` logs `"<label>: not available"` and returns `null`) so a
  missing characteristic doesn't abort the whole connect.
- **Silent-disconnect detection.** `gattserverdisconnected` doesn't always fire on a
  session timeout, so a 3s interval polls `device.gatt.connected` as a backup. A ref
  flag (`intentionalDisconnectRef`) distinguishes a user-initiated disconnect (which
  also triggers the event) from an unexpected drop.
- **WiFi connect uses notifications.** `connectWifi` subscribes to the
  `WIFI_CONNECT` characteristic, writes the encoded credentials, then listens for
  status notifications (it sets `connecting`, then each notification value, stopping on a terminal state: `connected` / `failed` / `timeout` / `invalid`) until
  a terminal state or 60s timeout.
- **`DataView` slicing.** Bytes are extracted as
  `new Uint8Array(view.buffer, view.byteOffset, view.byteLength)` — never the raw
  `.buffer`, which includes the full backing ArrayBuffer.

### ADD_GATEWAY write+poll-read (the crux of issue)

`useHotspotBle.writeAddGateway(owner, payer)` is NOT a notify flow — it's
**write, then poll-read**:
1. Encode `add_gateway_v1 { owner, amount:0, fee:0, payer }` (protobuf). `owner`
   and `payer` are **Helium-format** base58 strings — the firmware runs
   `libp2p_crypto:b58_to_bin` on them. `IotOnboard.handleIssue` builds the Helium
   address from the connected Solana wallet via `new Address(0,0,1, walletPubkey.toBytes()).b58`
   (`@helium/address`), using it for both owner and payer.
2. `char.writeValue(payload)`, then poll `char.readValue()` every 500ms for up to 60s.
3. ECC signing takes seconds; the firmware returns ASCII `init` / `processing`
   intermediate strings (skipped) before writing the signed binary `AddGatewayV1`.
4. The signed bytes are returned base64-encoded (what the onboarding server expects)
   and passed to `POST /issue`.

### StaleFirmwareError + firmware recovery image

If the polled response is a short (`< 20 byte`) ASCII alpha/underscore string
(regex `/^[a-z_]+$/i`) that isn't `init`/`processing` (e.g. an error token), the
firmware predates the Helium→Solana migration and can't produce a Solana-valid
signature. `writeAddGateway` throws `StaleFirmwareError` (carrying the raw
response). `IotOnboard.jsx` renders a `StaleFirmwareBanner` with recovery steps;
for known re-flashable makers (`RAKwireless`, `CalChip Connect`) it links a
recovery firmware image plus a balenaEtcher link. That image lives in a public
Cloudflare R2 bucket but is referenced by a **hard-coded public `*.r2.dev` URL in
the frontend** (`MNTD_FIRMWARE_URL` in `IotOnboard.jsx`) — the worker is not
involved (it has no R2 binding); the browser fetches the `.img` directly.

### On-chain layer (issue + onboard)

- **External service.** In full mode both transaction-building steps are proxied to
  **`https://onboarding.dewi.org/api/v3`** (`ONBOARDING_API_BASE` in `config.js`):
  `/hotspots/<onboarding_key>` (maker lookup), `/transactions/create-hotspot`
  (issue), `/transactions/iot/onboard` (onboard). That service does the ECC
  verification and returns ready-to-broadcast `solanaTransactions`.
- **Maker DC + `user_pays` logic.** `/lookup` checks the maker's on-chain DC against
  the **full** PoC cost (`fees.full.base + fees.full.location`). When the maker has
  enough DC, the client omits `payer` on `/onboard` so the maker covers **both DC
  and SOL fees**. When the maker is short, the client sets `user_pays: true`, the
  worker adds `payer: owner`, and the user's wallet covers DC (and SOL). The frontend
  sends `user_pays: walletPaysDc` (`mode === 'data_only' || !makerPays`). The maker stays the
  transaction's fee payer either way (the server signs for it), so a transaction
  that fails on chain costs the maker its fee.
- **Full vs data-only.** Two different mints, so two different onboards:
  - *Full* issues the Hotspot into its **maker's** collection (`issue_entity_v0`,
    signed by the maker) and onboards it with `onboard_iot_hotspot_v0`, which burns
    `fees.full.base` plus, with a location, `fees.full.location` (1,000,000 +
    100,000 DC today). PoC-eligible. Only the onboarding server can build these:
    they need the maker's signature.
  - *Data-only* issues it into the DAO's **data-only** collection
    (`issue_data_only_entity_v0`, paid by the owner, ~0.0015 SOL) and onboards it
    with `onboard_data_only_iot_hotspot_v0` (50,000 + 50,000 DC, ~0.0013 SOL rent).
    Data transfer rewards only. No maker involved, so it also works when the
    maker has no DC.
  - **The issue is the commitment.** `onboard_data_only_iot_hotspot_v0` requires
    the asset to sit in the data-only config's merkle tree (`data_only_config`
    `has_one = merkle_tree`), so a maker-issued Hotspot fails it with
    `ConstraintHasOne` (2001), and `issue_data_only_entity_v0` can't re-issue one
    (`key_to_asset` is `init`). The reverse holds too. Nothing moves a Hotspot
    between the two, which is why the worker reports the modes still open, and
    the panel makes the user pick before Issue and locks the cards afterwards.
- **Data-only issue and the ECC verifier.** `issue_data_only_entity_v0` needs the
  ECC verifier's signature. The verifier (`ECC_VERIFIER_URL` `/verify`, source in
  `helium-program-library/utils/ecc-sig-verifier`, on its `develop` branch)
  takes the hex transaction, a message and a signature, and signs when (a) the
  transaction is exactly `[SetComputeUnitLimit, SetComputeUnitPrice, issue]`
  with itself as a read-only signer, (b) the signature verifies against the
  entity key in the issue instruction, and, for a data-only issue since
  verifier 0.1.3, (c) the message is the `AddGatewayV1` for this issue: its
  three signature fields empty, its `gateway` that entity key, its `owner` an
  ed25519 MainNet Helium key (`0x01`, then the 32 key bytes) equal to the
  instruction's `recipient`, and the instruction's `dao` the HNT DAO. A maker
  issue (`issue_entity_v0`) is still signed for any message its gateway
  signed. Every refusal is a bare 400, so `issueDataOnly()` still requires the
  signed `AddGatewayV1` to name the requesting owner and Hotspot before it
  asks, to say which is wrong. A Hotspot writes its owner in that form itself;
  the two tools that write the owner (mobile-onboard, multi-gateway) take it
  from `heliumWalletKey()` in the shared lib. Checked 2026-12-10, the day the
  rule was first seen live: both fixtures in `test/fixtures.js`, sent through
  the production `/issue` in data-only mode, were co-signed.
- **DC shortfall.** A payer short on DC fails the burn on chain as a bare
  `custom program error: 0x1` (SPL Token `InsufficientFunds`, surfaced through
  data-credits and helium-entity-manager). `/onboard`'s `insufficient_dc`
  refusal keeps that from being signed; the panel's own balance read is an
  earlier hint of the same thing. The worker reads the balance at `confirmed`
  because that is where a top-up through `DcMintModal` lands first: at the RPC
  default (`finalized`) a wallet topped up seconds ago still reads short.
- **Helium → Solana address conversion.** Helium addresses are
  `[version(1), net_type(1), ed25519_pubkey(32), checksum(4)]`; the Solana pubkey is
  bytes `[2, 34)` — `bs58.decode(addr).slice(2, 34)`. Used in `lookup.js` to resolve
  the maker's DC ATA.
- **On-chain status PDAs.** `keyToAssetKey(gateway_pubkey)` present ⇒ issued;
  `iotInfoKey(gateway_pubkey)` present ⇒ onboarded; both derived in
  `worker/src/lib/helium-solana.js`.

## Gotchas

- **Deploy order.** Pages and Worker deploy separately. A page that asked an
  older worker for `mode: "data_only"` would get a full, maker issue, which is
  irreversible. Two guards: the page offers data-only only when `/lookup` lists it
  in `modes` (an older worker sends no list), and `sendAll()` refuses to sign
  when the response's `mode` isn't the one it asked for (an older worker names
  none, which reads as full).
- **Asset index lag.** A data-only onboard needs the asset and its proof from DAS,
  which trails the issue by a few seconds. `/onboard` answers 409
  `asset_not_indexed` and the page retries for ~15 s. `/lookup` reports
  `modes: []` in the same window; the page then offers "Check again" instead of
  guessing a mode. `isDasNotFound()` in the shared lib is the one test for
  "not indexed yet", shared with mobile-onboard.
- **Already onboarded.** Neither mode can onboard a Hotspot twice. `/onboard`
  answers `already_onboarded` and the page re-runs the lookup, which lands on
  `done` or, without a location, on the link to Update Hotspot Location.
- **`/issue` and `/onboard` are NOT idempotent on the dewi side** — the worker
  guards them with on-chain pre-checks (keyToAsset / iotInfo) and returns
  `already_issued` / `already_onboarded` so a re-run doesn't double-submit.
- **`location` encoding mismatch** — the client sends H3 as hex, the onboarding
  server wants decimal. `onboard.js` does `BigInt("0x" + location).toString()`. Don't
  forward the hex string raw.
- **`gain` units** — the UI takes dBi (e.g. `1.2`) and sends `Math.round(gain * 10)`
  (dBi × 10) to the worker, matching the on-chain integer representation.
- **Maker lookup: unknown is not zero.** A 404 from the onboarding server
  yields no maker and the UI treats the wallet as the payer. A timeout or a
  server error fails the whole lookup instead: reporting "0 DC" for a maker
  that couldn't be asked would have the owner pay for an onboard the maker may
  cover. The cost is that an onboarding-server outage blocks data-only too,
  though data-only needs nothing from it; the page offers "Try again".
- **Old tabs.** A page opened before a deploy keeps running old code. `/issue`
  refuses it (no `mode`). `/onboard` still serves it in full mode; the one
  artifact is that it shows "onboarded successfully" for `already_onboarded`
  even when `has_location` is false.
- **Fee cache TTL > cron interval on purpose** — 7h TTL vs 6h cron. Shrinking the TTL
  below the cron interval would create windows where `/fees` falls back to defaults
  (`stale: true`).

## Environment / Secrets

- `SOLANA_RPC_URL` — Helius staked endpoint, used for maker DC reads, PDA status
  reads, and on-chain fee decoding (never log or expose).
- `KV` binding — onboarding-fee cache (`iot-onboard:fees:v1`).
- No R2 binding. The recovery firmware image is a hard-coded public `*.r2.dev`
  URL in the frontend (see "StaleFirmwareError" above), not served by the worker.
- No secrets are sent to `onboarding.dewi.org` or the ECC verifier — both are
  unauthenticated public APIs.

## External Dependencies

- **Helium onboarding server** — `https://onboarding.dewi.org/api/v3`. Builds and
  ECC-verifies the full-mode issue + onboard Solana transactions. We do not run
  or fork this.
- **ECC verifier** — `https://ecc-verifier.web.helium.io/verify` (`ECC_VERIFIER_URL`
  in the shared lib). Co-signs the data-only issue. Also used by multi-gateway.
- **DAS (asset index)** on the Helius RPC — `getAsset` / `getAssetProof`, for
  an issued Hotspot's `modes` and the data-only onboard's merkle proof.
- **`api.open-elevation.com`** — client-side ground-elevation autofill on the
  location step (best-effort, failure is silently ignored).
- **CARTO basemaps** (`basemaps.cartocdn.com`) — MapLibre tile styles for the
  location map.
- **balenaEtcher** (`https://etcher.balena.io/`) — linked for SD-card firmware
  reflashing in the stale-firmware recovery path.

## Related tools

- **multi-gateway** (`worker/src/tools/multi-gateway/handlers/issue.js`) — runs the
  same two data-only instructions (`buildIssueInstruction()` /
  `buildOnboardInstruction()` in `worker/src/lib/helium-solana.js`) for gateways
  that sign through its aggregator. `services/dataOnly.js` here mirrors its
  transaction shapes; the difference is the signature's source (the aggregator
  hands multi-gateway the unsigned message and signature, this tool decodes them
  from the Hotspot's Bluetooth response).
- **mobile-onboard** (`worker/src/tools/mobile-onboard/handlers/issue.js`) — a
  third copy of the ECC-verifier issue transaction (same compute-budget prefix,
  legacy message, `/verify` POST). The three copies are separate on purpose (no
  shared builder yet); a change to the shape the verifier accepts has to reach
  all three.
- **hotspot-claimer** (`worker/src/tools/hotspot-claimer/services/common.js`) —
  iot-onboard reuses its `fetchAccount()` RPC helper for the maker's DC balance
  and the full-mode issue check (the other reads go through `rpcConnection()`). The
  "Done" step also deep-links into the claimer (`/hotspot-claimer?mode=hotspot&key=`).
- **dc-mint** (`pages/public/src/dc-mint/`) — `DcMintModal` (the DC top-up when
  the paying wallet is short), the `DC_MINT` constant, and `signAndBroadcast`
  (with its `preflight` option), whose `failureReason` turns a failed
  transaction's logs into the message the panel shows.
- **update-location** (`/update-location`) — where a Hotspot that is onboarded
  without a location is sent; this tool never builds a second onboard.
- **hotspot-map** (`pages/public/src/hotspot-map/`) — the "Done" step deep-links to
  it (`/hotspot-map?keys=`) to show the freshly onboarded Hotspot on the map.
- **Shared Helium×Solana library** (`worker/src/lib/helium-solana.js`) —
  `keyToAssetKey`, `iotInfoKey`, `ataAddress`, `DC_MINT`, `IOT_SUB_DAO_KEY`,
  `REWARDABLE_ENTITY_CONFIG_KEY`.

## References

- gateway-config firmware (the BLE GATT peer): the protobuf field shapes in
  `bleProto.js` mirror its `add_gateway_v1` / `wifi_*` messages.
- Helium onboarding server API: `https://onboarding.dewi.org/api/v3`.
- `@helium/address` — Helium B58 address construction for the `add_gateway` owner/payer.

## WebMCP

The /iot-onboard page registers the read-only agent tool `get-iot-onboard-fees` from `pages/public/src/iot-onboard/webmcpTools.js` (the `full` and `data_only` fee pairs from `GET /fees`). The BLE steps, the choice of mode and the wallet steps stay human-only: `/lookup`, `/issue` and `/onboard` have no agent tools, since the mode is permanent once issued. Framework: `pages/public/src/webmcp/CLAUDE.md`.

Fee reads forward the WebMCP execution signal to fetch. Cancellation remains an abort rather than becoming an upstream-fee failure.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/iot-onboard.js`) lays the paired Hotspot's identity bar (Bluetooth signal icon, animal name Electric Pewter Perch, device name Helium Hotspot 3C72; the connected header in `IotOnboard.jsx`, the anchor) across the WiFi panel's Available Networks chips with Rooftop-Mesh-5G selected (`WifiPanel`). Both are dpr-3 macros from the macro pass of `scripts/tool-previews/capture/iot-onboard.mjs` (`node capture/iot-onboard.mjs macros`): `/iot-onboard` with the `single` wallet fake-connected read-only, Web Bluetooth mocked by `capture/iot-onboard.ble-mock.mjs` (a fake gateway-config Hotspot serving values in the `bleTypes.js`/`bleProto.js` formats) and `POST /iot-onboard/lookup` fulfilled locally (a maker-issued Hotspot, so the Full card is selected without a click); it clicks Pair Hotspot, Scan, the Rooftop-Mesh-5G chip and the Full Onboard (PoC) mode card, and never Connect, Identify, Issue or Onboard. Re-capture and re-bake when the connected identity bar, `WifiPanel`'s network chips, the BLE characteristics or encodings the mock emulates, or what the script clicks and waits on (those button labels, the Diagnostics heading, "Available Networks", "Step 3: Assert Location") change (`pages/public/src/pages/landing/CLAUDE.md`).

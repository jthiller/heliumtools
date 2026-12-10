# Mobile WiFi Onboarding

Onboards **self-serve converted WiFi networks as Mobile data-only Hotspots**
(docs.helium.com/mobile/wifi-conversion-onboarding), replicating the
`helium-wallet hotspots add mobile {token|onboard|cert}` CLI flow in the
browser, plus a **Manage** surface for previously onboarded networks (retrieve
RadSec certificates, update location) and vendor-specific AP configuration
guidance. The connected wallet pays (200,000 DC ≈ $2 + SOL fees), owns the
Hotspot cNFT, and signs everything after the one-shot gateway token.

**Carrier nuance / Helium Plus on-ramp (must stay prominent + honest in the
UI):** networks onboarded here serve **Helium Mobile / Noble Mobile, Google Fi,
and WeFi** subscribers. The larger carriers (**T-Mobile, AT&T, Telefonica**) are
enabled later, on the *same* deployment, through the **Helium Plus** enterprise
program (**https://helium.plus**). This tool is framed as the self-serve
**on-ramp** to Helium Plus, **not a gate**: everyone runs the full setup here,
validates a real deployment cheaply (~$2), then may apply to Helium Plus to add
the big carriers. Honesty guardrails (do not regress): this tool alone does NOT
enable T-Mobile/AT&T/Telefonica; the big carriers are **eligible, not
guaranteed** (deployments apply to Helium Plus, subject to review) — never
phrase them as automatic/"added later"; the self-serve carriers are
**activatable here**, not auto-live (they require configuring the AP with each
carrier's NAI realm, not just onboarding). The intro presents this as a status
**timeline** (a filled "Available now, in this tool" node over the self-serve
carriers, a hollow "Later, if eligible for Helium Plus" node over the partner
carriers, connected by a rail) — deliberately NOT two equal boxes, which read
as a pick-one control. Helium Plus is optional (self-serve carriers are a fine
permanent home); the
Hotspot/certs/AP config carry forward (not throwaway). The messaging lives at three touchpoints, escalating in warmth:
`IntroStep` (one informational "Carrier coverage" timeline + a start-here-anyway
note, no dead-end, always-enabled Start button), `ConfigureStep` (the earned
"When you're ready to expand" card, future-tense since the AP isn't validated
yet), and ambient reference lines in `VendorGuide`'s `CarrierBanner` and each
brownfield `ManageDetail`. Steps 2–5 stay silent about Helium Plus by design.

## Where it sits among the onboarding tools
- **iot-onboard** — IoT initial onboard, txns proxied to `onboarding.dewi.org`.
- **multi-gateway** — IoT issue + onboard, txns built **locally**.
- **update-location** — IoT re-assert, txn built locally.
- **mobile-onboard (this tool)** — Mobile issue + onboard + re-assert, all
  built **locally** via the shared lib (there is no dewi endpoint for mobile
  data-only onboarding), plus the cert-service proxy.

## The three CLI steps this replicates

1. **Token** (`hotspots add mobile token`) — fully client-side. Key
   primitives live in the lean `gatewayKey.js` (`@noble/curves` ed25519 +
   `@helium/address` + `angry-purple-tiger`, NO protobuf) so the key-grind
   worker can reuse them; `gatewayToken.js` builds the signed token on top:
   protobuf `blockchain_txn_add_gateway_v1 { owner: <0x01 + 32-byte connected
   wallet key>, gateway: <33-byte helium bin address> }`, sign the encoded message with the gateway key, wrap in a
   `blockchain_txn` envelope, base64. **Verified field numbers** (helium/proto):
   owner=1, gateway=2, owner_signature=3, gateway_signature=4, payer=5,
   payer_signature=6, staking_fee=7, fee=8; envelope oneof `add_gateway = 1`.
   `buildTokenFromPrivateKey(priv, walletBytes)` signs a chosen key and returns the token
   (the wizard generates keys via the grind worker and passes the chosen one
   in). The ECC verifier co-signs only when `owner` is the wallet that
   receives the Hotspot, so a token is bound to the wallet that made it;
   `parseGatewayToken(token, walletBytes)` refuses a token with no owner or
   another wallet's owner (drafts made before the owner field must start over). The private key is
   used once and discarded — certificates are later signed by the *wallet*, so
   the gateway secret is never needed again. Do NOT reuse
   `iot-onboard/bleProto.js`'s `add_gateway_v1` — that is the BLE
   gateway-config *request* message (string owner/payer, no gateway field).
   `parseGatewayToken` (round-trip validated against a real `helium-wallet`
   token) is retained for the **resume** path only — `OnboardWizard` re-derives
   the issue payload from the draft's stored token when resuming a
   not-yet-issued Hotspot. There is no user-facing "paste a CLI token" entry
   (removed); keys are always generated in-browser here.

   **Key grinding** (`TokenStep.jsx` + `keygenWorker.js` + `animalWords.js`):
   users can reroll random keys or grind toward an `angry-purple-tiger` name.
   The name is strictly positional — `adjective color animal`, each an
   independent draw from a 256-word list — so grinding is a **per-slot
   typeahead**, NOT a free substring search (e.g. "tiger" is in both the color
   and animal lists; picking `animal: tiger` matches only names whose third
   word is tiger). `animalWords.js` imports the three real dictionaries from
   `angry-purple-tiger/lib/{adjectives,colors,animals}.js` (deduped/sorted) to
   populate the `<datalist>` pickers and validate typed words; the worker
   matches each constrained slot by exact word after splitting the name on its
   space separator. Difficulty scales per constrained slot: 1 slot ≈ 1/256
   (instant at ~4k keys/sec), 2 ≈ 1/65k (seconds), 3 ≈ 1/16.7M (many minutes) —
   the UI shows this. The grind runs in a Vite `?worker` module (`import
   KeygenWorker from "./keygenWorker.js?worker"`, mirroring multi-gateway's
   `packetWorker`): it generates identities in time-sliced batches (yielding so
   `stop`/`reroll` stay responsive), streams matches plus `progress`, and posts
   each candidate's 32-byte private key so the main thread can build the token
   for the chosen one. Match cap: **1 when all three slots are pinned** (a full
   name has exactly one possible result, so stop at the first hit), otherwise
   12 (looser targets stream a variety to pick from). A monotonic `session`
   counter halts superseded loops (fast stop→grind can't run two loops over
   shared state); `done` fires on reaching the cap, `stop` halts silently (the
   UI flips `grinding` off itself). A candidate is auto-selected as soon as it
   streams in, so **Use this key** is enabled mid-grind — clicking it stops any
   in-flight grind and proceeds (no need to wait for the cap or Stop first).
   The token is only built (key signed) when the user clicks Use this key;
   candidate private keys live only in TokenStep's transient state and are
   never persisted (the draft holds only the finished token, which contains no
   private key). TokenStep also **pre-rolls** a key when the step opens so a
   name is ready immediately (guarded by a ref so a dev StrictMode remount
   doesn't clobber the selection).

   **The token is never shown to the operator.** It is built, held in wizard
   state, mirrored into the draft, and consumed by the issue transaction
   entirely in-app — they never have to supply it. The commit screen shows only
   the Hotspot name and its public b58 address. Don't reintroduce a token
   textarea/copy/download: it implied a custody duty the operator doesn't have.
2. **Onboard** (`hotspots add mobile onboard <token> --lat --lon`) — two
   wallet-signed Solana txns: `/issue` (issue_data_only_entity_v0, ECC-verifier
   co-signed) then `/onboard` (onboard_data_only_mobile_hotspot_v0).
3. **Cert** (`hotspots add mobile cert <key> --nas-id --address`) — a signed
   JSON POST to the Nova cert service, proxied by `/cert` (no CORS upstream).

## Worker (API) — prefix `/mobile-onboard`

Entry point: `index.js` → handlers under `handlers/`. Registered in
`worker/src/index.js`. Two cron cadences: the fee refresh
(`refreshMobileOnboardFees`) runs on the 6-hourly branch next to the
iot-onboard one, while the artifact purge (`purgeExpiredArtifacts`) runs on the
**15-min `FAST_CRON` branch** — a spent 2h cert link left in D1 until the next
6-hourly tick could outlive its disclosed window by hours. Bindings:
`SOLANA_RPC_URL` + `KV`, plus **`DB` (D1)** for the agent-brief artifacts below.

**Endpoints:**
- `GET /fees` — per-device-type `DeviceFeesV1` schedule from the MOBILE
  `RewardableEntityConfigV0`, KV-cached (`mobile-onboard:fees:v1`, 7h TTL).
  Live values (2026-07): wifiDataOnly `{ dc_onboarding_fee: 200_000,
  location_staking_fee: 0 }` — the $2 is all onboarding fee; **location asserts
  are free for wifiDataOnly** (and wifiIndoor/Outdoor; cbrs pays 1M DC).
- `POST /status { gateway }` — keyToAsset + mobileInfo PDA reads →
  `{ issued, indexed, onboarded, has_location, location_dec/hex, device_type,
  num_location_asserts, fees }`. `issued` (raw kta read) flips as soon as the
  issue txn confirms; `indexed` (a DAS getAsset probe, null until issued) can
  lag it by tens of seconds and is what /onboard's asset+proof reads need —
  the wizard's post-issue poll waits for `issued && indexed`, and /onboard
  maps DAS not-found to the retryable `{ not_indexed }` as a backstop. Resume
  derives the true step from this endpoint.
- `POST /issue { owner, gateway, unsigned_msg, gateway_signature }` — mirror
  of multi-gateway's issue handler with the add-gateway material arriving from
  the client token instead of the fork's `/add`. kta exists ⇒
  `{ already_issued }`. Builds the issue ix (legacy message — the ECC verifier
  bincode-decodes it), POSTs hex tx + msg + sig to
  `https://ecc-verifier.web.helium.io/verify`, returns the co-signed txn as
  base64 for the wallet to sign + send. Input sanity: the gateway's **33-byte
  bin form** (b58check decode minus version byte and 4-byte checksum) must
  appear in `unsigned_msg` — the full b58 decode does NOT (version+checksum are
  not in the protobuf field). `unsigned_msg` must also start with the owner
  field `0a2101<owner wallet hex>`, else 400 (`addGatewayNamesOwner()` in the
  shared lib, the same check multi-gateway's issue makes).
- `POST /onboard { owner, gateway, location }` — kta must exist (else 400
  `{ not_indexed }` — the frontend keeps polling /status), mobileInfo must not
  (`{ already_onboarded }`), DAS ownership gate (403), proactive DC check
  (`{ dc_needed, required_dc, current_dc }` → DcMintModal), then
  `buildOnboardMobileInstruction` in a v0 message + `HELIUM_COMMON_LUT`.
  `location` is an H3 res-12 cell **hex** string (required — the CLI's
  --lat/--lon are mandatory too).
- `POST /update { owner, gateway, location }` — Manage-tab re-assert via
  `buildUpdateMobileInfoInstruction`; requires mobileInfo to exist
  (`{ not_onboarded }`). The DC pre-check uses the fee entry for the Hotspot's
  **actual device type** (`feesForDeviceType` — the Manage tab lists all of a
  wallet's Mobile Hotspots, not only wifiDataOnly).
- `POST /cert { location_data, signature, dry_run? }` — pure proxy to
  `https://api.prod.ims.nova.xyz/api/wifi/brownfield/inventory/v1/locations/residential`
  (constants in `config.js`). **The response carries the network's RadSec
  PRIVATE KEY: never log request/response bodies, never persist them.** The
  service returns an empty body on bare 4xx (krakend gateway), so the handler
  substitutes an ownership hint. Upstream 5xx maps to 502.
- `/onboard` and `/update` honor a localhost-gated `?simulate=1` (same dev aid
  as update-location's build handler).

## On-chain instructions (in `worker/src/lib/helium-solana.js`)

Both builders were written from the **helium_entity_manager IDL** (in
helium-wallet-rs `helium-lib/idls/`), whose account order deviates from the
Rust client's struct-literal order in two places — don't "fix" against
helium-wallet-rs source:

- **`buildOnboardMobileInstruction`** (onboard_data_only_mobile_hotspot_v0):
  args after the discriminator are `data_hash[32], creator_hash[32], root[32],
  index u32, location Option<u64>` (no elevation/gain). Accounts: like the IoT
  data-only onboard but **dnt_burner (owner MOBILE ATA) directly after
  dc_burner**, dnt_mint + dnt_price (`MOBILE_PRICE_KEY`,
  `DQ4C1tzvu28cwo1roN1Wm6TW35sfJEjLh517k3ZeWevx` — a deprecated fixed-address
  slot the program never reads, see the note below) between dc_mint and dc, and
  **helium_sub_daos_program last**. Burns DC only (onboarding + location fee);
  the dnt accounts are required but no MOBILE is burned for wifiDataOnly;
  device_type is forced wifiDataOnly on-chain.
- **`buildUpdateMobileInfoInstruction`** (update_mobile_info_v0): args are
  `location Option<u64>` FIRST, then hashes/root/index, then a trailing
  `deployment_info Option = None` byte (None leaves any existing
  deployment_info unchanged, matching the CLI). Account order matches
  `buildUpdateIotInfoInstruction` with mobile_info / MOBILE config / MOBILE
  sub_dao swapped in.
- Shared additions: `MOBILE_REWARDABLE_ENTITY_CONFIG_KEY`,
  `mobileInfoKey()`, `MOBILE_PRICE_KEY`, `MOBILE_DEVICE_TYPES`,
  `parseMobileInfo()` (promoted from hotspot-map, which now imports it via a
  thin adapter in `hotspot-map/services/location.js`), and
  `parseMobileConfigFees()` (walks the MobileConfigV2 enum: variant u8 = 3,
  vec of 89-byte DeviceFeesV1 entries).

**`MOBILE_PRICE_KEY` is a fixed program constant, not a price feed. Never change
it.** `MOBILE_PRICE_KEY` (`worker/src/lib/helium-solana.js`,
`DQ4C1tzvu28cwo1roN1Wm6TW35sfJEjLh517k3ZeWevx`) is a vestigial account slot.
helium-entity-manager declares it as `pub dnt_price: AccountInfo<'info>` carrying
the comment `/// CHECK: Deprecated account, not used anymore.` plus a hard
`address = Pubkey::from_str("DQ4C…")` constraint (verified against
helium-program-library master, Sept 2026, in both
`onboard_data_only_mobile_hotspot_v0.rs` and `onboard_mobile_hotspot_v0.rs`; the
account is absent from `update_mobile_info_v0.rs` entirely). The program never
deserializes it, never checks its publish time, and burns no MOBILE on the
wifiDataOnly path — `mobile_burn_ctx()` is defined but never invoked, and the
only burn is DC.

Because the literal is pinned **inside the program**, substituting any other
account — including a "current" pro-receiver feed — would fail the Anchor address
check on every onboard. So this is not merely safe to leave alone during a Pyth
migration; it is required. Do **not** apply the `resolveHntPriceOracle` treatment
here: there is no oracle to resolve. It changes only if upstream changes the
constraint, and then the fix is to copy their new literal.

Its staleness is permanently irrelevant, and that is measured rather than
assumed: the feed last received a crank post on **2025-09-02**, and onboard
transactions referencing it were still succeeding a year later (checked
2026-09-04, most recent success 2026-09-03, no error). An earlier version of this
note predicted that the post-2026-08-18 Pyth crank shutdown might break onboards
here. That prediction was wrong and is retained only as a caution against
re-deriving it.

**Verification that was actually run** (July 2026): `/issue` with a real
CLI-generated token → the live ECC verifier co-signed it and the returned txn
**simulated clean** (err null). `/update` against a real converted network
(wifiDataOnly, from the hotspot inventory) **simulated clean**. The onboard
builder simulated against an already-onboarded Hotspot fails exactly at
`Allocate: … already in use` on the derived mobile_info PDA — proving args,
account order, and PDA seeds against the real account.

**Re-run 2026-12-10**, after ECC verifier 0.1.3 and helium-entity-manager
0.3.14 went live, through the production endpoints with throwaway gateway
keys. A token with no owner, which is what the page built until then: the
verifier refuses it (a bare 400, our 502). A token whose owner is the
requesting wallet: co-signed, and the returned txn **simulated clean**
(`IssueDataOnlyEntityV0` → `MintToCollectionV1`). The same token issued to
another wallet: refused. `/update` for a converted network of the `nyc`
showcase wallet **simulated clean**. Onboard was not re-run; that release did
not change its instruction. The verifier's full rule is in iot-onboard's doc
("Data-only issue and the ECC verifier").

## Certificate request format (`pages/public/src/mobile-onboard/certRequest.js`)

`location_data` = base64(JSON `{ location_address?, nas_ids?, wallet: <solana
b58>, blockchain_pubkey: <helium b58>, timestamp: ISO8601 }`) — address +
nas_ids only on first-time creation; omit both to re-fetch existing certs.
The service supports **one** NAS ID per Hotspot (`nas_ids` is an array but
documented "only one supported"), so the UI takes a single NAS ID and sends
`[nasId]`. `signature` = base64(wallet ed25519 signature over the **base64
string's bytes**, not the raw JSON) — that's wallet-adapter `signMessage`.
Uses UTF-8-safe base64 (bare `btoa` throws on non-Latin-1 street addresses).
Hardware wallets (Ledger) have no `signMessage` — both cert surfaces
feature-detect and tell the user to connect a software wallet. Files download
client-side as `<animal-name>.pk` / `<animal-name>.cer` / `data-only.ca`
(matching the CLI), one button per file (a triple auto-download trips Chrome's
multiple-download blocker). Cert validity ≈ 6 years.

**Reading the NAS ID back.** The NAS ID is **not on-chain** for a converted
network (`mobile_info.deployment_info` is None), so it can't be derived from
Solana. The cert service's response flattens the `LocationInfo`
(`location_address`, `nas_ids`) alongside the cert material, so `CertDownloads`
shows the NAS ID + address from any cert fetch. On the Manage tab that is how
an operator retrieves the NAS ID a Hotspot was issued for (via the same
wallet-signed "Retrieve certificates" action).

## Configure with AI — the agent brief

The final wizard step (and a Manage panel) mints two short-lived **capability
links** the operator hands to an LLM or coding agent, which then configures
their access point with them.

**Endpoints**
- `POST /agent-brief { location_data, signature, vendor }` — relays the
  signed payload to Nova exactly as `/cert` does; **a 2xx from Nova is the
  ownership proof**, so the worker verifies no signatures itself and anonymous
  callers cannot write to D1. Then stores the cert bundle (single-use, 2h) and a
  rendered markdown brief embedding that cert URL (re-readable, 24h), returning
  both URLs + expiries. IP rate-limited (`rl:mo:brief`, 20/10min).
- `GET /agent-brief/:id` → `text/markdown`; `GET /agent-certs/:id` → the bundle
  **once**. Both send `Cache-Control: no-store` + `X-Robots-Tag: noindex`.
- Missing / expired / consumed / wrong-kind all collapse to the **same 410 with
  markdown recovery instructions** telling the agent to have the operator
  regenerate. An agent must never be able to distinguish those cases, or be left
  guessing. The **brief's** footer carries the
  `…/mobile-onboard?tab=manage&hotspot=<b58>` deep link (ManageTab auto-opens
  that Hotspot); the **410 body cannot** — a dead artifact leaves no row to read
  the Hotspot from — so it names the bare Manage tab and tells the agent to
  prefer the brief's link if it still has it.

**Storage** — `mobile_onboard_artifacts` in D1 (`services/artifacts.js`, self-provisioning
+ mirrored in `worker/schema.sql`). Ids are 192 bits of CSPRNG and are the only
authorization. Our own event log truncates them to 8 chars, but **the id rides in
the URL path and this Worker runs `observability.logs` with `invocation_logs`, so
Cloudflare's invocation logs (and `wrangler tail`) record it in full** — do not
claim ids are never logged. Single-use reads are **one atomic statement**
(`DELETE … WHERE id AND expires_at > now AND one_time AND kind RETURNING …`) —
verified: 6 concurrent fetches deliver the payload exactly once. **`kind` is
matched inside the query**, not after the read: checking it afterwards let a
request to the wrong route consume and destroy a single-use artifact without
delivering it. Expiry is enforced in every WHERE, so a logically-expired row the
cron hasn't purged is never served, and the purge runs on the **15-min** tick
(on the 6-hourly one a spent 2h link could sit in D1 for ~8h). Malformed,
truncated, and empty ids all fall through to the same 410 as expired ones, so a
prober learns nothing from the status code. Minting is a **single
`DB.batch()`** (delete-this-Hotspot's-rows + both inserts): ids are minted up
front so the brief can embed the cert URL, and the batch's atomicity is what
guarantees a half-failed write can't strand a live private key with no brief to
consume it. TTLs and the `one_time` flag live together in `ARTIFACT_KINDS`, so
the mint and read paths cannot disagree about whether a kind is single-use.

> **Accepted risk.** The `certs` artifact holds the RadSec **private key** in
> the clear — the one deliberate exception to the tool's otherwise
> nothing-is-persisted posture. Bounded by: single-use, 2h, unguessable id,
> Nova-verified ownership, 15-min purge, regenerate-invalidates-prior, a
> signature freshness check (a captured `{location_data, signature}` pair
> would otherwise mint artifacts forever), and never logging payloads.
> `CertDownloads` copy is scoped to the download path accordingly, and the
> generate step discloses the storage. Describe *application* behavior only —
> do not claim irrecoverable destruction.
>
> **Named retention/exposure surfaces** (the bounding list is only honest if
> these are stated): D1 Time Travel keeps deleted rows ~30 days — accepted as
> platform behavior; **Cloudflare invocation logs record the full capability id**
> from the URL path; and **the 24h brief embeds the cert URL**, so possession of
> the brief link is equivalent to possession of the key until that link is used
> — which is why the UI labels the brief link as a secret. Anything that fetches
> a URL out of the brief (link scanners, unfurlers, a prefetching agent) both
> burns the single-use link and receives the key, which is why the brief tells
> the agent to treat an unexpectedly-consumed link as a compromise and reissue
> rather than reuse.

**The brief** (`services/brief.js`) is rendered server-side and deliberately
shaped so an agent can't fake success:
- Values come from the **certificate record** (NAS ID, address), not client
  input, so "this must match your certificate" is true by construction. The
  Hotspot's name and key are deliberately **absent**: the agent never enters
  either, so they were noise it could mistake for a value to configure, and
  dropping the name removed the last unsigned client input in the document.
- Framed as a **controller plus the access point(s) it manages**, never a
  singular AP — the operator scopes which APs inherit the config.
- It tells the agent to fetch `docs.helium.com/mobile/helium-plus-<slug>.md`
  (raw markdown) for click-paths, with a **scope line** — that doc is an
  injection surface for a credentialed agent, so it governs click-paths only.
  Operator-typed fields are likewise framed as data, never instructions, and
  are flattened/stripped by `clean()` so they cannot open a markdown block.
- **Only executable asks.** No "export the config" (impossible on Meraki /
  Aruba Central / Mist — record touched settings + a rollback list instead), and
  verification is split into **agent-verifiable / operator-verifiable /
  wait-for-data** tiers. Demanding a synthetic EAP-TLS association or ANQP
  capture just produces an agent that claims it ran them.
- **Additive-only safety rules, stated precisely.** Never edit existing SSIDs,
  VLAN interfaces, or firewall rules; adding a VLAN *and tagging it onto trunks*
  is allowed only after every affected port is in the approval diff (a bad trunk
  edit can sever the controller from its APs); confirm out-of-band access first;
  client isolation on the new SSID only.
- Staged protocol: discover → record rollback → propose → **wait for typed
  approval** → apply → verify, with no credentials requested before approval.
- Per-vendor: `surface: "gui"` platforms get browser-control + file-upload
  guidance (a PEM fetched into context can't satisfy an upload dialog);
  MikroTik gets Safe Mode + `/export`.
- **`other` (unlisted platforms)** — `OTHER_VENDOR` in `apConfig.js`, selectable
  as "Other / not listed" for OpenWRT, Alta Labs, or an operator who isn't sure.
  `docUrl: null` is the flag `brief.js` branches on (`isUnlisted`), and it
  changes three places: the heading and Platform line drop the vendor name;
  §1 becomes **identify the platform** — read the vendor-agnostic + RadSecProxy
  guides, then confirm the platform can actually do Passpoint/ANQP and RadSec
  and say so honestly, because a plain WPA2-Enterprise SSID looks right and
  serves nobody; §3 splits the certificate path by *how this controller
  installs certs* (file upload ⇒ operator downloads, pasted PEM or CLI/API ⇒
  agent may fetch) and says to ask rather than spend the single-use link on a
  guess. `surface: "unknown"` so no GUI/CLI claim is made. Deliberately **not**
  in `VENDORS`, on both sides: an "Other" entry there would link to a page that
  doesn't exist. The slug allowlist stays closed — `other` is accepted,
  `openwrt` is not.
- **`VENDORS` is a subset of what docs.helium.com publishes, and can lag it.**
  Do not write copy that asserts a guide count, or that "no guide exists," on
  Helium's behalf — a review caught exactly that. The unlisted brief instead
  sends the agent to `DOCS_INDEX_URL` (`docs.helium.com/llms.txt`, ~13 KB) to
  look for a `helium-plus-<platform>` guide before falling back to the generic
  one, so the brief self-corrects as Helium adds guides. Verify with:
  `curl -s https://docs.helium.com/llms.txt | grep -oE 'helium-plus-[A-Za-z0-9-]+' | sort -u`
  Note **two Meraki guides exist and are not interchangeable** (`meraki` =
  RadSecProxy, `meraki-plus` = native RadSec); the labels say which.

`services/apConfig.js` duplicates the realms/servers/constants from
`pages/public/src/mobile-onboard/vendors.js` — the two deployables can't share a
module, and contradicting the guide UI would be worse than the duplication.
**Change both or neither.** That includes `OTHER_VENDOR`: its `slug` is the wire
value, so it must exist on both sides or the option is unselectable.

## Frontend (`pages/public/src/mobile-onboard/`)

`MobileOnboard.jsx` — shell with three `?tab=`-synced tabs: **Onboard**
(wizard), **Manage**, **AP Setup Guide** (works without a wallet).

- `OnboardWizard.jsx` — step machine `intro → token → issue → onboard → cert
  → configure → agent`; owns state + localStorage drafts
  (`usePersistedDrafts.js`, key `heliumtools:mobile-onboard:drafts:v1`, one
  draft per gateway). The draft's token is public data (no private key) and is
  dropped once /status reports issued. **Resume re-derives the step from
  /status — chain wins over the stored step.** Keygen happens only in a click
  handler (StrictMode double-mount would double-generate in an effect).
- `IssueStep.jsx` — sign + confirm, then a poll-until-indexed sub-state
  (5s × 24) before auto-advancing; timeout keeps the draft resumable.
- `OnboardStep.jsx` — **address-first location**: a street-address input on
  top (`geocode.js`, OpenStreetMap Nominatim called browser-direct; see
  External Dependencies) whose hit sets the pin value, zoomed by match
  precision via the picker's `recenterZoom` hint (a city-level hit must not
  zoom to rooftops). The address lives in the wizard's `certForm.address`, so
  it **pre-fills the certificate step** and is asked for once; it stays
  optional here (map-only still works), and a failed geocode falls back to
  the CF-geo-seeded viewport + manual pin. Then `LocationPicker.jsx` (map pin
  + H3 res-12 overlay, copy-adapted from update-location's UpdatePanel
  *minus* elevation/gain; seeds its viewport from `shared/geo` without
  counting as a chosen location) + fee card + `DcMintModal` gate.
  **The picker owns programmatic recentering**: values it produced (drag,
  geolocate, typed input) echo back down as props without moving the camera,
  while any OTHER lat/lng change recenters. Only the geocode exercises that
  live today — chain load and draft resume both land before the picker mounts
  — but callers no longer have to know which case they are. Callers never need remount keys — this replaced both the `flyTo`
  prop and `ManageDetail`'s `key={location_hex}` hack. See the component's
  docblock for the mechanism, the `recenterZoom` timing contract, and the one
  documented gap (a value-identical re-assert is a no-op).
- `CertStep.jsx` / `CertDownloads.jsx` — cert creation + downloads; "Later"
  skips to AP setup (certs retrievable from Manage).
- `useSignedHotspotRequest.js` — **the** wallet-signature flow for all three
  ownership-gated requests (create certs, re-fetch certs, mint agent links).
  Takes the endpoint call as a parameter and owns
  `idle | signing | requesting | done`, decline detection, and the `canSign`
  (`signMessage`) capability check. Use it rather than re-implementing: the one
  call site that rolled its own copy left its button enabled without `canSign`,
  making it a silent no-op on wallets that can't sign offchain.
- `AgentBriefPanel.jsx` / `AgentBriefStep.jsx` — "Configure with AI"; the panel
  is shared by the wizard's final step and `ManageDetail`. It has **no
  did-they-create-certs gate**: generation reads the certificate record, and
  Nova answers "no record" and "wrong wallet" identically, so the panel names
  the recoverable cause under the error instead. A wizard-local flag would also
  have been invisible to Manage, which shows the same panel.
- `ManageTab.jsx` / `ManageDetail.jsx` — wallet's Mobile Hotspots via
  `fetchFleet` filtered `networks.includes("mobile")` (update-location's exact
  pattern for "iot"). **Only brownfield (converted WiFi, on-chain device_type
  `wifiDataOnly`) Hotspots have retrievable RadSec certificates** — the cert
  service is the brownfield inventory. Helium Indoor/Outdoor
  (`wifiIndoor`/`wifiOutdoor`, greenfield HMH hardware), CBRS, and IoT have no
  keys to retrieve. `deviceTypes.js` (`isBrownfield` / `mobileDeviceLabel`) is
  the single source of that distinction: the list sorts brownfield first and
  **mutes** the rest (opacity + "No retrievable certificates"), and the detail
  replaces the cert-retrieval card with an explanation for non-brownfield
  Hotspots (using the authoritative `status.device_type` once loaded, the
  fleet row's `deviceType` before). Location update stays available for any
  Mobile Hotspot the wallet owns. Cert retrieval is **explicit retrieve-only**
  — never auto-fetched, because every fetch returns the private key.
- `VendorGuide.jsx` / `vendors.js` — vendor guide links
  (docs.helium.com/mobile/helium-plus-<slug>) + copyable RadSec/Passpoint
  constants (3 RadSec servers :2083, secret `radsec`, WPA3-Enterprise, interim
  300s) + the per-carrier Passpoint config (`NAI_REALMS`; every realm EAP-TLS):
  Helium Mobile / Noble Mobile = realms `freedomfi.com` + `hellohelium.com`
  (with `freedomfi.com` also set as a Domain), WeFi = `premnet.wefi.com`, Google
  Fi = realm `wifi.fi.google.com` plus Domain `orionwifi.com` (Orion Wifi). The
  guide groups these by carrier (`CARRIER_GROUPS`, derived from `NAI_REALMS`)
  with typed, indented Realm/Domain sub-rows; RadSec servers render numbered
  with the shared secret in its own panel; the fixed SSID values are a separate
  "Network settings" subgroup. A `domain` equal to the realm (Helium Mobile) is
  intentional. + the carrier banner.
- `gatewayKey.js` — lean keygen/identity primitives (no protobuf), shared by
  `gatewayToken.js` and `keygenWorker.js`. Holds the `@helium/address` interop
  shim (`AddressDefault.default ?? AddressDefault`) because that package is
  transpiled CJS: Vite resolves the default import to the class, Node-style
  interop (used by the esbuild round-trip test) resolves it to module.exports.
- `gatewayToken.js` — protobuf token build/parse on top of `gatewayKey.js`; see
  "Token" above.
- `keygenWorker.js` — the key-grind Web Worker; see "Key grinding" above.
- `animalWords.js` — the three positional dictionaries (from
  `angry-purple-tiger/lib`); powers the grind typeahead.
- `pages/public/src/lib/mobileOnboardApi.js` — the seven-endpoint client.

## Reused from other tools
- `worker/src/lib/helium-solana.js` — everything on-chain (see above).
- `iot-onboard/services/fees.js` pattern — mirrored, not shared (different
  account + shape).
- `hotspot-claimer/services/common.js` — `fetchAccount` (status handler).
- `wallet-dashboard` `/fleet` — the Manage tab's Hotspot list.
- `dc-mint` — `DcMintModal`, `signAndBroadcast`/`confirmAndVerify`.
- `shared/geo` — LocationPicker viewport seed.
- `components/CopyButton.jsx`.

## Gotchas
- **Entity key vs bin form.** The on-chain entity key (kta / mobile_info PDA
  hashing) is the FULL b58check decode (version + tag + pubkey + checksum);
  the protobuf `gateway` field is the 33-byte bin form (tag + pubkey, no
  version/checksum). Mixing them breaks the /issue sanity check or the PDA.
- **wifiDataOnly location fee is 0** — the dc_needed gate on /update
  effectively never trips for converted networks; it exists for the other
  device types (cbrs location = 1M DC).
- **Cert service errors are opaque** — bare `{}` 400s from the krakend
  gateway; the handler's hint text is the best available signal.
- **Fee cache TTL (7h) > cron interval (6h) on purpose** — same reasoning as
  iot-onboard.
- **DC-balance read must be "confirmed", not the connection default.** `new
  Connection(rpcUrl)` defaults to `finalized`, so a wallet that just topped up
  via `DcMintModal` (which confirms at `confirmed`) reads stale-zero for ~13s
  and the `dc_needed` gate bounces the user back to the top-up modal on every
  retry. `/onboard` and `/update` therefore read the DC ATA with
  `getAccountInfo(ata, "confirmed")`. (Only bites device types with a nonzero
  fee — onboarding always, and non-wifiDataOnly location updates.)

## Environment / Secrets
- `SOLANA_RPC_URL` — on-chain reads, DAS, LUT (never log or expose).
- `KV` — fee cache (`mobile-onboard:fees:v1`), and the POST rate limiters.
- `DB` (D1) — the `mobile_onboard_artifacts` table only (see "Configure with AI").
- No new env vars or secrets. Nothing sent to the ECC verifier or cert service
  is secret, but cert *responses* contain the user's RadSec private key
  (see /cert).

## External Dependencies
- **ECC verifier** — `https://ecc-verifier.web.helium.io/verify` (shared with
  multi-gateway).
- **Nova cert service** —
  `https://api.prod.ims.nova.xyz/api/wifi/brownfield/inventory` (no CORS; the
  reason /cert exists).
- **CARTO basemaps** — LocationPicker map tiles.
- **OpenStreetMap Nominatim** — address → coordinates for the onboard step
  (`geocode.js`), called **browser-direct on purpose**: Nominatim throttles
  shared cloud egress IPs (same reason wallet-dashboard avoids CoinGecko), so
  a worker proxy would concentrate all users behind Cloudflare's; per-user IPs
  are trivially inside the 1 req/s policy. Policy compliance: lookups fire
  only on explicit action (button/Enter, never autocomplete-per-keystroke),
  the browser Referer identifies the app, and the UI carries the
  "© OpenStreetMap contributors" attribution. Do not add a worker proxy or
  per-keystroke search without re-reading their usage policy.
- **docs.helium.com** — vendor guides (linked, not fetched).
- **helium.plus** — the enterprise-carrier path linked from the intro/banner.

## WebMCP

The /mobile-onboard page registers agent tools `get-mobile-onboard-fees` and `open-mobile-onboard-tab` from `pages/public/src/mobile-onboard/webmcpTools.js` — complementary to (not replacing) the existing agent-brief link-handoff flow. Framework: `pages/public/src/webmcp/CLAUDE.md`.

Fee reads forward the WebMCP execution signal to fetch. An already-cancelled invocation does not switch tabs.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/mobile-onboard.js`) runs three rows of the Manage tab's converted-network list off the bottom edge (`ManageTab.jsx`: animal names with their "Converted WiFi" pills from `deviceTypes.js` and New York locations, third row hovered; the anchor) with the AP Setup Guide's three RadSec server rows (`VendorGuide.jsx`, `RADSEC_SERVERS` in `vendors.js`) tucked behind its top-right corner. Both are dpr-2 crops from `scripts/tool-previews/capture/mobile-onboard.mjs`: the `nyc` wallet fake-connected read-only, `/mobile-onboard?tab=manage` with the wallet-adapter button hidden, then the AP Setup Guide tab. On the way the same run shoots the Manage detail, a Token-step name grind and the Location step (with `POST /mobile-onboard/status` mocked locally for the freshly ground key), none of which is on the card, so a broken step there stops the run before the RadSec shot. Re-capture and re-bake when the Manage list rows or pills, the RadSec server block, or what the script clicks and types into (the tab strip, Update location, Start onboarding, Grind, the match chips, Use "<name>", the address search and Find on map) change (`pages/public/src/pages/landing/CLAUDE.md`).

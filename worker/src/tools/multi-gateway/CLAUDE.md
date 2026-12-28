# Multi-Gateway

Frontend dashboard that lists gateways and renders a per-gateway packet
inspector — an RSSI-over-time scatter chart, a spectrum waterfall, an events bar
(joins/downlinks), and a packet table, all driven by an SSE feed fanned out
through a Durable Object. It also builds the on-chain issue and onboard
transactions (`handlers/issue.js`) to register a gateway to a Solana wallet.

Packet data comes from an upstream LoRaWAN aggregator host (default
`hotspot.heliumtools.org`, `lib/host.js`); see "Upstream / Fork". It shares the
IoT onboard builder (`buildOnboardInstruction`) in
`worker/src/lib/helium-solana.js` with iot-onboard's data-only mode
(`buildIssueInstruction` with that and mobile-onboard).

## Upstream / Fork

The packet data comes from a **self-hosted instance of an open-source LoRaWAN
aggregator**, not from heliumtools-owned code. The deployment runs a fork:

- **Upstream**: [`helium/multi-gateway`](https://github.com/helium/multi-gateway).
  Per its README: "A multi-gateway aggregator for the Helium LoRaWAN network. It
  accepts connections from multiple LoRaWAN gateways via the Semtech UDP protocol,
  manages per-gateway keypairs, and routes packets to the Helium packet router
  over gRPC." Written in Rust. Its README documents a REST API (`GET /gateways`,
  `GET /gateways/{mac}`, `POST /gateways/{mac}/sign`, `GET /metrics`) with optional
  `X-API-Key` auth (separate read/write keys) and states one region runs per
  instance. The README does not document an SSE/events stream.
- **Fork (what this deployment runs)**:
  [`jthiller/multi-gateway`](https://github.com/jthiller/multi-gateway), a fork of
  the above; its README documents the same endpoints and does not state what was
  changed (verified 2026-08-27 — **still the outstanding gap**: the divergence is
  documented here and in the site copy, not in the fork's own README). The
  frontend footer links upstream as "Built on helium/multi-gateway" and the fork
  as "Source"; the setup panel (opened by the header's "Add a Hotspot" button)
  names the fork as what this demo runs and warns that the live stream, packet
  history, and onboarding need the fork's added endpoints (`MultiGateway.jsx`).

### What the worker actually calls

The worker injects `X-API-Key` (from `env.MULTI_GATEWAY_API_KEY`) on every
upstream call and does not forward it to clients:
- `GET /gateways` (`lib/upstream.js`, for the `/gateways` handler and the
  last-seen cron) and `GET /gateways/:mac` (`lib/findGateway.js`)
- `GET /gateways/:mac/packets` (`lib/upstream.js`, for the `/packets` handler) —
  initial backfill the chart paints before the live stream takes over
- the per-region `/events` SSE stream (`hub.js`) — `data:` envelopes of the form
  `{ type: "uplink" | "downlink" | "gateway_connect" | "gateway_disconnect", ... }`;
  for uplink/downlink the client spreads `data.metadata` into the packet
  (`packetWorker.js`), reading `rssi`, `spreading_factor`, `dev_addr`, `fcnt`,
  `frame_type`, `frequency`, `timestamp`
- `POST /gateways/:mac/add` (`handlers/issue.js`, with the write key), body
  `{ owner, payer }`, both the wallet as a Helium key in base58 and not its
  Solana address (see "Issue" under On-Chain Onboarding) — the response is
  parsed for `unsigned_msg` + `gateway_signature`

`/events`, `/gateways/:mac/packets`, and `/gateways/:mac/add` are not in the
upstream README's endpoint list. Code comments in `hub.js` / `index.js` state the
upstream caps each region at `MAX_SSE_CONNECTIONS=20`; that is the in-code
rationale for the Durable Object fan-out below (the cap lives in the upstream, not
in this repo).

### Region / port map

`regions.js` maps six regions to distinct ports on one host (the upstream runs one
region per instance, so each port is a separate instance):

| Region   | Port |
|----------|------|
| US915    | 4468 |
| EU868    | 4469 |
| AU915    | 4470 |
| AS923_1  | 4471 |
| KR920    | 4472 |
| IN865    | 4473 |

`lib/host.js` resolves the host (`MULTI_GATEWAY_HOST` env override, default
`hotspot.heliumtools.org`). All region calls fan out in parallel and merge
(`/gateways` concatenates the regions' lists; `findGateway` / `/packets` returns
the first region that has the mac). Region calls use plain `http://` (`lib/upstream.js`,
`lib/findGateway.js`, `hub.js`).

## Architecture

### Worker (API) — prefix `/multi-gateway`

Entry point: `index.js` (prefix-routed from `worker/src/index.js`). All requests
require `MULTI_GATEWAY_API_KEY`; the worker injects it as `X-API-Key` on every
upstream call and never forwards it to clients.

**Endpoints:**
- `GET /gateways` — fan out to all regions, concat `gateways[]`, drop the
  gateways that have been offline for 30 days (see "Unlisted gateways" below),
  and count `total`/`connected` over what's left. Each row carries only the
  fields listed in `lib/publicGateway.js` (see "Public fields" below).
- `GET /gateways/:mac/packets` — 16-hex-char mac; first region with the gateway
  wins, else 404. Initial backfill the chart paints before SSE takes over.
- `GET /events` — **WebSocket** upgrade (not raw SSE). Forwarded to the
  `MultiGatewayHub` Durable Object's `/ws` path. See "Durable Object" below.
- `POST /onchain { pubkeys: string[] }` — batch (≤50) on-chain status. For each
  gateway pubkey derives `keyToAsset` + `iotInfo` PDAs and reports
  `{ onchain, iot_onboarded, has_location }`. `has_location` reads byte 41 of the
  IotInfo account (the location Option discriminant). Uses `fetchAccount` from
  the **hotspot-claimer** tool (`../hotspot-claimer/services/common.js`).
- `POST /gateways/:mac/issue { owner }` — build the issue transaction (see
  On-Chain flow). `owner` is the wallet's Solana address. Returns
  `already_issued` if the keyToAsset PDA already exists, and 500 with the
  reason when the aggregator's add-gateway message does not name that wallet as
  its owner.
- `POST /gateways/:mac/onboard { owner, location, elevation, gain }` — build the
  onboard transaction. `location` is an H3 res-12 cell hex string; `gain` is dBi
  × 10; `elevation` is meters. Returns `already_onboarded` if IotInfo exists.
- `GET /ouis` — Helium OUI → DevAddr-range catalog (KV cached, see `oui-cache.js`).
  Lets the table label which operator a DevAddr belongs to.

**Cron** (scheduled in `worker/src/index.js`): `oui-cache.js` `refreshOuiCache`
runs once daily at 00:00 UTC; `last-seen.js` `recordGatewayLastSeen` runs on
every 6-hourly tick.

**Files:**
- `index.js` — prefix router + the `/gateways` and `/packets` handlers.
- `lib/upstream.js` — `fetchRegions(env, path)`, the one per-region GET
  fan-out: the parsed bodies of the regions that answered ok, in `REGIONS`
  order (non-JSON counts as a failure, and a region that fails contributes
  nothing). `/packets` takes its first hit; `fetchAllGateways` concatenates
  every region's `/gateways`, for the `/gateways` handler and the last-seen
  cron.
- `lib/publicGateway.js` — the fields of a gateway that `/gateways` returns
  (below). Tested through the route in `index.test.js`.
- `last-seen.js` — which gateways `/gateways` lists, and the KV record behind
  that (below). Unit-tested in `last-seen.test.js` (`cd worker && npm test`).
- `hub.js` — the `MultiGatewayHub` Durable Object (see below).
- `regions.js` — the region→port table above (single source of truth).
- `oui-cache.js` — calls the Helium IoT config service over **gRPC-web**
  (hand-rolled varint + gRPC framing, no protobuf lib) to list OUIs and their
  DevAddr constraints, merges human names from the `helium/well-known`
  `ouis.json` list, caches in KV (`oui-devaddr-map`, 24h TTL). Note: gRPC-web
  needs HTTP/2 and **fails in `wrangler dev`** (Miniflare is HTTP/1.1) — works in
  production where Cloudflare negotiates HTTP/2.
- `lib/host.js` — upstream host resolver.
- `lib/findGateway.js` — parallel per-region `GET /gateways/:mac` probe; returns
  `{ port, data }` of the first hit. Used by issue/onboard to locate the gateway
  and read its `public_key`.
- `handlers/onchain.js` — batch on-chain status (above).
- `handlers/issue.js` — issue + onboard transaction builders (below).

### Public fields (`lib/publicGateway.js`)

Every endpoint here is public, and **no response may carry a gateway's network
address**. The aggregator's gateway rows are written for its operator and
include addresses, so `/gateways` picks the fields it passes on
(`PUBLIC_FIELDS`) instead of dropping the ones it shouldn't: a field the fork
adds later stays private until it is listed. `duplicate_sources` (other senders
using the gateway's MAC, present only when there are any) is reduced to
`{ count, seconds_ago }`, enough for the ⚠ beside the MAC in the gateway list.

The packet backfill and the `/events` stream are passed on as they come. The
fork puts only `mac`, `region` and the radio metadata in them (`PacketMetadata`
and `GatewayEvent` in its `gateway_table.rs`, checked 2026-12-28). If it ever
adds an address there, strip it in `index.js` / `hub.js`. `findGateway` returns
the aggregator's full row to the issue and onboard handlers, which read only its
`public_key`.

Downlinks don't depend on any of this: the aggregator routes them from its own
table, and the worker never sends it an address.

### Unlisted gateways (`last-seen.js`)

The aggregator keeps a key for every gateway that ever connected and lists them
all. `GET /gateways` leaves out the ones that have been **offline for 30 days**
(`STALE_AFTER_MS`), from the list and from `total`/`connected`; the page's fleet
totals, map and agent tools all read that list, so they follow. Nothing is
removed upstream: the keys stay on the server (the fork has no delete endpoint),
and a gateway is listed again as soon as it reconnects. The per-mac endpoints
(`/gateways/:mac/packets`, `/issue`, `/onboard`) are not filtered, so
`/multi-gateway?mac=…` still opens an unlisted gateway's inspector.

- **Rule** (`isStale`): a connected gateway is always listed. An offline one is
  measured from its last-seen time, the later of the worker's record and
  `now − last_uplink_seconds_ago`; at 30 days or more it is left out. An offline
  gateway with neither a record nor a reported uplink has nothing to measure
  from and is left out too.
- **Why the worker keeps a record**: the aggregator holds `last_uplink` and its
  packet counters in memory (`Instant`s in the fork's `gateway_table.rs`) and
  never records a disconnect time. A restart of a region's instance resets every
  gateway there to `last_uplink_seconds_ago: null` and zero counts. Without a
  record, a gateway hidden for being 40 days offline would come back after a
  restart, and one that went offline yesterday would be indistinguishable from it.
- **Record**: KV key `multi-gateway:last-seen`, `{ ["REGION:MAC"]: lastSeenMs }`,
  no TTL. It is keyed by region and MAC, not MAC alone: each region is its own
  aggregator instance with its own keypair per MAC, so a gateway that moved
  from one region's port to another's is two gateways, and the one left behind
  must age out on its own. `recordGatewayLastSeen` (6-hourly cron, the only
  writer) folds one fetch of the fleet into it with `mergeLastSeen`: connected
  ⇒ now, else the reported uplink time, never moving a time back, and leaving
  alone any gateway missing from the fetch (its region was unreachable). It
  reads KV directly, not through `kvGetJson`: a failed read must throw, since
  merging into an empty record would write away what the aggregator no longer
  remembers. The merge drops times past the 30-day window: an offline gateway
  that old is stale with or without an entry, so the record holds only what
  can change a verdict and stays bounded by the gateways seen in the last 30
  days.
- **Request path** (`fetchListedGateways`) reads the record best-effort, in
  parallel with the fan-out; if KV can't be read, the rule runs on the
  aggregator's report alone.
- **Limits**: last-seen is "connected at a poll, or last uplink", so it is
  accurate to the 6-hour poll. A gateway that connects for the first time and
  drops again with no uplink and no poll in between has no last-seen and goes
  unlisted until it reconnects.
- **Frontend** (`gatewayList.js`, `useMultiGateway`): the page's list is a
  `/gateways` snapshot that stream events then patch, so it is read again
  whenever the stream may have said something the page can't act on: a
  `gateway_connect` for a mac the list doesn't have (a new gateway, or an
  unlisted one coming back; the event carries no public key or counts), and
  every time the stream reports `connected` (what it sent before opening or
  during a gap never arrives). Those reloads go through `refreshSoon()`: one
  request `REFRESH_DELAY_MS` (1 s) after the first ask, however many events ask.
  Every load, the visibility one included, is latest-wins: an answer that lands
  after a newer request started is dropped, so an older snapshot can't undo a
  newer one. Not covered: one region's upstream dropping while others stay up
  (the hub reports only all-or-nothing status), and stream events that arrive
  between the worker reading the aggregator and the page applying the answer.

### Durable Object: `MultiGatewayHub` (`hub.js`)

One DO instance globally (addressed by the fixed name `"hub"`) holds **at most
one upstream SSE per region** and fans every event out to all connected browser
WebSockets. Without it, each browser tab opened 6 outbound SSE fetches (one per
region) and ~4 dashboards saturated the fork's per-region cap of 20.

- **Bindings/migration**: `MULTI_GATEWAY_HUB` binding + `new_sqlite_classes`
  migration in `worker/wrangler.jsonc` (declared in both top-level and
  `env.production`); re-exported from `worker/src/index.js`.
- **Wire protocol (client ↔ DO)**: client connects to `/multi-gateway/events`
  (upgraded to `/ws`). The DO re-emits each upstream SSE `data:` payload verbatim
  as one WS text frame (`{type:"uplink"|"downlink"|"gateway_connect"|...}`), plus
  `{type:"sse_status", status:"connected"|"unavailable"}` health frames. The
  client treats the WS as an EventSource-shaped object (`SseLikeSocket` in
  `pages/public/src/lib/multiGatewayApi.js`) so the worker change was invisible to
  the rest of the client.
- **Hibernation model**: client sockets use the WebSocket Hibernation API
  (`acceptWebSocket`), so Cloudflare may evict the DO while sockets stay attached.
  On wake the constructor re-inits empty `upstreams`/`lastBroadcastStatus` Maps;
  `setTimeout` handles are lost but `storage.setAlarm` survives. Every wake
  signal (`webSocketMessage/Close/Error`, `alarm`, inbound fetch) re-calls
  `ensureUpstreams()` so any client activity heals the DO.
- **Alarm heartbeat**: `armHeartbeat()` sets an alarm `ALARM_HEARTBEAT_MS=15000`
  out while subscribers exist; `alarm()` re-ensures upstreams (retrying any region
  that died on an upstream bounce/EOF). With no subscribers, `armTeardown()` sets a
  short `IDLE_TEARDOWN_MS=2000` alarm and `alarm()` then closes all upstreams to
  free the per-region cap slot. A quick reconnect during nav pushes the alarm back
  out so upstreams stay warm.
- **Subscriber accounting** is `state.getWebSockets().length` — no persisted
  subscriber state.
- `broadcastStatusIfChanged()` surfaces "connected" once any region is open and
  "unavailable" only when every region is down. On "unavailable" the client keeps
  the WebSocket open and clears its stale-reconnect watchdog (`packetWorker.js`),
  relying on the DO's heartbeat to push a "connected" frame when a region recovers
  — it does not close the socket or back off.

### Frontend (`pages/public/src/multi-gateway/`)

`MultiGateway.jsx` is the shell: the page header, fleet totals, gateway list,
inspector card, on-chain onboarding wizard, fleet map (deck.gl/MapLibre), and the
upstream/fork footer links.

- **Header**: the eyebrow / title / lede pattern of the newer tool pages (titled
  "Add a Hotspot", the landing card's name; the breadcrumb stays "Multi-Gateway"),
  then an accent pill button that discloses the setup panel (`SetupPanel`): the
  aggregator's `server_address` beside a grid of region pills and their ports,
  then the public-demo note. The button carries `aria-expanded`/`aria-controls`;
  the panel stays mounted with `hidden` while closed.
- **Fleet totals** (`FleetStats`): four figures set on the page itself, not in
  cards, split by hairlines (two columns on phones, four from `lg`), then a
  "Gateways" section label over the gateway list. The figures size in `cqi` of
  the `<dl>` (capped at 40px), so an eight-digit uplink count never crosses a
  hairline at any width.
- **Map window** (`GatewayMapModal`): every located gateway on a deck.gl map, with
  the list beside it (under it below 768px). The M key opens and closes it, and it
  has no button on the page; Escape, the X and a click on the backdrop close it
  too. A row's click jumps the map to that gateway. The camera is the shared
  `lib/useMapCamera.js` and the zoom buttons `components/MapZoomControl.jsx`, at the
  map's top right, with "Reset north" while the map is turned or tilted: deck.gl
  owns the camera, so MapLibre's own control does nothing here. Checked headlessly
  by `scripts/tool-previews/check-map-zoom.mjs`. The location picker in the
  onboarding wizard is a MapLibre-only map.
- **Inspector header**: gateway name, its region pill (the same `RegionBadge` as
  its row in the list, which ties the two together), MAC, device count and span.
- **Packet table** (`GatewayDetail`, the `memo`'d component — it skips
  re-rendering on the ~60Hz hover churn) runs at its full height in the page; it
  has no scroll box of its own, so the window's scroll reaches every row. It is
  still virtualized: spacer rows stand in for the unmounted ones, and the
  mounted slice follows the window (scroll, resize, and a `ResizeObserver` on
  `document.body` for layout shifts above it, all coalesced per frame).
  **The spacers must equal the rows they replace**, or the browser's scroll
  anchoring compensates for the shift, crosses the row boundary back, swaps the
  row again and loops (the page flickers a few pixels at ~30Hz). So: every row
  is one line (`whitespace-nowrap`; operator and OUI names truncate at a fixed
  width, full text in their tooltips), the row height is measured from the
  mounted rows on every update (never assumed; it differs by breakpoint),
  spacer rows carry `overflow-anchor: none`, and the mounted range only moves
  once the viewport leaves a two-row margin. Column headers stick to the top of
  the window whenever the table fits its card (measured; at 1440 it does, at
  1024 and on phones it scrolls sideways in its own box, where sticky can't
  reach the window). New packets prepend rows; where the browser has CSS scroll
  anchoring (Chrome, Firefox, current Safari) it keeps the reader's row in
  place, elsewhere the table scrolls the window by the inserted rows, except
  while a pin's smooth scroll is still running (an instant scroll would cut it
  short). Clicking a chart dot scrolls the window to center that packet's row,
  once per pin.

The 1Hz `nowTick` heartbeat lives in the chart subtree and is rate-limited (not
memo-gated) to avoid a re-render cascade.

- `gatewayList.js` — `createListRefresher`, the gateway list's REST loads:
  latest-wins `refresh()` and the coalesced `refreshSoon()` (see "Unlisted
  gateways" above). Pure module, no React; unit-tested in `gatewayList.test.js`.
- `packetWorkerClient.js` — main-thread API for the packet Web Worker.
  Request/response calls (`subscribePackets`/`unsubscribePackets`) are matched by
  `requestId`; broadcasts (`subscribed_packet`, `cached_packets`, `missed_packets`, `sse_uplink`,
  `gateway_connect`, …) go to every `onWorkerEvent` listener. The worker is
  spawned lazily and lives until the tab is closed, also after the visitor has
  gone on to another tool, so the page has to close the stream itself
  (`disconnectSse`): when it unmounts, and once the tab has been hidden for 5
  minutes (`lib/hiddenPause.js`). When the tab is shown again the stream is
  rebuilt, and the worker fetches the backfill for each open inspector and
  broadcasts the packets it doesn't have yet as `missed_packets` (`catchUp` in
  `packetWorker.js`). The page adds them to what it shows: the packets it has
  collected (up to `MAX_PACKETS`), the tracks, and so the NetID and Device
  filters all stay. The backfill is a gateway's last 200 packets (under 4
  minutes on the busiest one, 2026-12), so a pause longer than that leaves a gap
  in the chart. One stream left open keeps the hub Durable Object awake, which
  is about 11,000 GB-s a day.
- `packetWorker.js` — the Web Worker that owns the **entire ingest pipeline** off
  the main thread: the SSE/WebSocket EventSource, one `segmentation.js` segmenter
  per subscribed mac, and the IDB cache. A backgrounded tab still absorbs SSE
  until the pause above, segmentation never jams the UI, and reload hydrates
  from IDB before the network fetch lands. While `catchUp` fetches, live packets
  for that mac are held back and go out after the missed ones, because the
  segmenter needs each device's packets in order. Handles its own reconnect (EventSource gives up after a non-2xx;
  mobile tab suspension can silently stall it — `reconnectSse` rebuilds; a
  `STALE_RECONNECT_MS=15000` watchdog covers stuck states).
- `packetCache.js` — IndexedDB cache (one record per mac, ≤500 packets), run
  inside the worker. On subscribe it emits `cached_packets` before the fetch
  resolves so the chart paints instantly, then the authoritative batch overwrites
  it. Every IDB op is bounded by `IDB_TIMEOUT_MS=1000` because Safari has a
  long-standing bug where IDB transactions inside a Worker stall silently — the
  cache is best-effort, never load-bearing.
- `segmentation.js` — pure module (no React) that groups uplinks into **tracks**
  approximating individual physical devices (below).
- `airtime.js` — LoRa time-on-air per Semtech AN1200.13 (mirrors
  avbentem/airtime-calculator); pure visualization, no duty-cycle enforcement.
  Parses Helium's `SF10BW125`-style `spreading_factor` field.
- `filters.js` — single `packetMatchesFilters(pkt, {visibleTypes, netIdFilter,
  netIdSwitches, trackFilter})` predicate shared by the scatter, spectrum, and
  table so all three gate the stream identically, plus `switchedOn(netIdSwitches,
  netId)` for the legend's switches (below).
- `PacketScatter.jsx` — hand-rolled `<canvas>` RSSI-over-time scatter (below).
  Exports `PLOT_RIGHT`, `plotLeftFor(width)`, `PULSE_DURATION_MS`,
  `formatTimeTick`, `colorForNetIdShade`, `assignNetIdFamilies`, `ColoredSelect`,
  `swatchColorForNetId`.
- `EventsBar.jsx` — SVG bar of joins (violet) / downlinks (sky) that aren't
  track-correlatable. **Imports `plotLeftFor`, `PLOT_RIGHT`, `PULSE_DURATION_MS`,
  `formatTimeTick` from `PacketScatter.jsx`** and takes the same `xDomain` prop, so
  its time axis lines up to the pixel with the scatter above it.
- `SpectrumChart.jsx` — SVG waterfall: X = frequency (MHz, packets drawn at
  `[freq − bw/2, freq + bw/2]` so a 500 kHz tx physically overlaps neighboring 125
  kHz channels), Y = wall-clock time, newest at bottom. X axis is piecewise:
  widely-separated bands (e.g. US915 uplinks ~902–915 vs downlinks ~923–928) get a
  fixed-width visual break (`CLUSTER_GAP_MHZ=5`). RSSI maps to opacity.
- `SolanaProvider.jsx` — wallet-adapter (`Phantom`, `Solflare`) + `ConnectionProvider`
  for the on-chain onboarding steps; shared by every wallet tool (`main.jsx`). Its
  `Connection` points at the Worker's Solana relay (`SOLANA_RPC_ENDPOINT` in
  `lib/sharedApi.js`, `POST /shared/solana-rpc`), never at an RPC provider, so no
  provider URL or key is in the bundle. See `worker/src/tools/shared/CLAUDE.md`.

All three time-series surfaces (scatter, events bar, table) share one `hover`
state so hovering a dot highlights the matching table row and event marker.
Sibling components rendered per-mac use unique keys (`scatter-${mac}`,
`events-${mac}`) to avoid leaking old DOM on Hotspot switch.

## Key Concepts

### Client-side segmentation (`segmentation.js`)
Two devices can share a DevAddr, so identity is inferred from **frame-counter
(fcnt) continuity**, not DevAddr alone:
- `FCNT_GAP_MAX=64` — max forward fcnt jump to stay on the same track; wrap near
  the 16-bit top is accepted within `FCNT_WRAP_WINDOW=16`.
- RSSI is a **tie-breaker only** — a candidate is rejected outright if it differs
  by more than `RSSI_HARD_LIMIT_DBM=15` from the track mean; otherwise it nudges
  the score by `RSSI_WEIGHT=0.1` (10 dB ≈ one fcnt slot).
- `DUP_WINDOW_MS=2000` dedups multi-channel copies of the same `(dev_addr, fcnt)`;
  the stronger-RSSI copy is kept. `MAX_TRACKS_PER_DEVADDR=4` (lowest-count track
  evicted). `DEDUPE_CAP=500`.
- **Joins and downlinks aren't track-correlatable** (joins have no dev_addr;
  downlinks use a separate counter) so they're bucketed into synthetic `joins` /
  `downlinks` tracks and rendered in the EventsBar, never the scatter.
- Each ingested packet is tagged with `_trackId`; `_netId` is cached on the packet
  (resolved via `devAddrToNetId`) so downstream render doesn't re-parse.

### `_id` / `_new` packet flags
The parent assigns a monotonic `_id`; `_new: true` marks SSE-delivered packets
(they pulse on the chart), `_new: false` marks initial-fetch and cached packets.
`PULSE_DURATION_MS=700` is shared between scatter and events bar.

### Canvas scatter (`PacketScatter.jsx`)
Single `requestAnimationFrame` loop reads from a `stateRef` so prop churn doesn't
tear it down. `xMax` is anchored to `Date.now()` each frame for smooth live-time
scrolling; `xMin` is the earliest visible packet. Dot color: NetID picks the hue
family, frame type picks the shade (confirmed darker). All Helium NetIDs share
one emerald family. Other NetIDs get a family **per gateway**:
`assignNetIdFamilies` hands the seven non-Helium families (`NON_HELIUM_FAMILIES`:
amber, fuchsia, sky, rose, indigo, lime, cyan) out busiest-first by uplink
count. The inspector holds that map per `mac` (reset on a Hotspot switch) and
builds it from the network batch when `subscribePackets` resolves, starting
over then: the IDB replay before it can be any age and only paints
"Loading...", so it must not decide the ranking. So the top seven non-Helium
NetIDs of the batch get distinct colors. After that the map is only added to: a
NetID keeps its color for as long as the gateway is open, even if another
overtakes it, and NetIDs first seen live take the families still free. NetIDs
past the seventh, and any caller without the map, fall back to the djb2 hash of
the NetID. The same map colors the scatter, the
legend, the NetID dropdown's swatches and the spectrum. Hover uses a
proportionally-damped Catmull-Rom band with sticky `pointInBand()` tracking.

A NetID legend floats over the plot's top-left (mirroring the spectrum's `1m/max`
pill at its top-right): each NetID with uplinks on this gateway, busiest first,
in its dot colour and labelled as in the NetID filter, up to `LEGEND_MAX` (6;
`LEGEND_MAX_NARROW` 3 under 640px) then a "+N more" button that lists them all.
Each entry is a toggle button (`aria-pressed`) that switches its NetID on or off
everywhere the NetID filter applies (scatter, spectrum, packet table, the
Device list); an off entry shows a hollow swatch and struck-through label.

The inspector keeps the switches as `netIdSwitches` beside `netIdFilter`: null
when none are set, else `{ only, ids }`. Switching from All lists what's off
(`only: false`), so NetIDs first seen later come in on. Switching from a NetID
picked in the dropdown lists what's on (`only: true`: the pick plus the clicked
NetID), so later arrivals stay off. Switching the last NetID off also becomes
`only: true` with no ids, so "None" stays none, and every NetID back on is plain
All again. Picking in the dropdown (All included) clears the switches. While
any are set the dropdown reads "N of M" or "None" (`ColoredSelect`'s
`buttonLabel`) and gets no value, so no option reads as selected. Switches
never govern packets without a DevAddr, and so without a NetID (the joins),
unlike picking one NetID, which drops them; downlinks with a DevAddr switch
with their NetID. A switch or a dropdown pick clears the highlighted track,
which may belong to a NetID that's now off.

The list is `pointer-events-none` and only its buttons take the pointer: the
gaps between entries pass through to the dots, and a dot under a button is
reached once a track is highlighted. While one is, the legend fades out (so the
band and its FCnt labels, which can reach the top of the plot, show) and its
buttons go inert; keyboard focus (`:focus-visible`, not a mouse click's focus)
brings it back. The canvas ignores touch pointerleave (it fires on every lift,
and would cancel a tap), so a tap on empty chart is what clears a tapped
highlight. While the pointer is over the legend's box (gaps included) or
keyboard focus is in it, its order holds still, so live re-ranking can't slide
another NetID under the cursor or drop the focused entry into "+N more"; a hold
whose target unmounts is released on the next render. Entries that are on but
have no dots after the other filters (Device, frame types) dim their swatch and
label, not the button, so the focus ring keeps its contrast. The legend shows
whenever the gateway has uplinks and isn't loading, dots or not, so a toggle
never removes the legend from under the pointer or focus. With no dots because
NetIDs are off the chart says so; with no dots for other reasons it says "No
uplinks to chart yet."

### NetID / operator decode (`pages/public/src/lib/lorawan.js`)
`devAddrToNetId(devAddr)` counts leading 1-bits for the LoRaWAN type, extracts
NwkID per a fixed bit-width table, assembles the 24-bit NetID.
`netIdToOperator(netId)` maps to a hard-coded operator table (`KNOWN_NET_IDS` in
`lorawan.js`, attributed in-file to the LoRa Alliance NetID allocations). The four Helium NetIDs are `000024`, `00003C`, `60002D`,
`C00053`.

## On-Chain Onboarding

Two-step Solana flow, both built server-side in `handlers/issue.js` using
`worker/src/lib/helium-solana.js` (`buildOnboardInstruction` is shared with
iot-onboard's data-only mode; `buildIssueInstruction` with that and
mobile-onboard — iot-onboard's full mode delegates to
the Helium onboarding server instead). Note both steps register the gateway as a
**data-only IoT Hotspot** (no PoC): 50,000 DC base + 50,000 DC location =
100,000 DC, which is what `ONBOARD_DC_COST` below uses. The 1,000,000 DC base is
the **full** tier, which this tool never builds — `buildOnboardInstruction`
supports a `full` mode but this tool always builds data-only. Live tier costs:
`GET https://api.heliumtools.org/iot-onboard/fees`.

**Issue** (`POST /issue`):
1. `findGateway` locates the gateway and its `public_key`.
2. The worker calls the fork's `POST /gateways/:mac/add` (with the **write**
   key `MULTI_GATEWAY_WRITE_API_KEY`, falling back to `MULTI_GATEWAY_API_KEY`) to
   get `{ unsigned_msg, gateway_signature }`. It sends `owner` and `payer` as
   the wallet's **Helium key**: base58 of `0x01` then the 32 wallet bytes
   (`heliumWalletKey()` in the shared lib), not the Solana address. The fork
   base58-decodes both and writes the bytes into the add-gateway message as
   given (`create_add_gateway_txn` in its `gateway_table.rs`), and the verifier
   accepts only that form of owner (step 5).
3. If the `keyToAsset` PDA already exists ⇒ `already_issued: true`, nothing to do.
4. Build `issue_data_only_entity_v0` (Entity Manager program) reading
   `collection`/`merkleTree` from the on-chain `DataOnlyConfig` account at
   `CONFIG_COLLECTION_OFFSET`/`CONFIG_MERKLE_OFFSET`.
5. Serialize and POST to the Helium **ECC verifier**
   (`https://ecc-verifier.web.helium.io/verify`) with the add-txn's
   `unsigned_msg` + `gateway_signature`; the verifier returns the partially-signed
   wire txn (the ECC keypair lives on the gateway, off-chain). Returns base64 for
   the wallet to sign. Since verifier 0.1.3 it co-signs a data-only issue only
   when the message's owner is the instruction's recipient as a Helium key (the
   full rule is in iot-onboard's doc, "Data-only issue and the ECC verifier"),
   and answers anything else with a bare 400. So the worker first checks that
   the fork's message names the wallet (`addGatewayNamesOwner()`), and answers
   500 with the reason when it does not.

Checked 2026-12-10 against the live verifier, with the fork's message rebuilt
from its source: the 32-byte owner the worker sent until then is refused, and
the Helium-key form (owner and payer) is co-signed. After that change
deployed the same day, the deployed fork took the Helium-key `owner`:
`POST /gateways/<mac>/issue` for a listed gateway in each region that had one
(US915, EU868) answered `already_issued`, which the worker reaches only after
the fork's `/add` has answered. A 500 "Failed to get gateway add transaction"
there would have meant the fork refused it. Still **not** run in production: a
full issue for a gateway that is not issued yet, the only path that puts the
fork's own message in front of the verifier. Every listed gateway was already
issued.

**Onboard** (`POST /onboard`):
1. Read `keyToAsset` (must exist), `iotInfo` (must NOT exist), `DataOnlyConfig`.
2. DAS `getAsset` + `getAssetProof` (the cNFT proof), latest blockhash, and the
   merkle tree account (for `getCanopyDepth`) in parallel.
3. Build `onboard_data_only_iot_hotspot_v0` with the H3 `location` (Option<u64>),
   `elevation` (Option<i32>, m), `gain` (Option<i32>, dBi×10). Returns base64 for
   the wallet to sign + pay (DC fee payer = owner).

**Frontend signing** (`MultiGateway.jsx`): `sendTransaction` via wallet-adapter,
then `confirmAndVerify` from the **dc-mint** tool. `handleOnboardWithWallet`
converts the entered lat/lng to an H3 res-12 cell via `latLngToCell(..., 12)` and multiplies the
entered antenna gain by 10. The DC balance check uses `ONBOARD_DC_COST=100000`
(100,000 DC / $1); when short, the user mints DC through `DcMintModal`.

## Related tools

- **dc-mint** — `MultiGateway.jsx` imports `DcMintModal`
  (`../dc-mint/DcMintModal.jsx`), `DC_MINT` (`../dc-mint/constants.js`), and
  `confirmAndVerify` (`../dc-mint/solanaUtils.js`) for the on-chain steps (confirm
  tx, top up DC before onboard).
- **hotspot-claimer** — the worker's `handlers/onchain.js` reuses `fetchAccount`
  from `worker/src/tools/hotspot-claimer/services/common.js`. See
  `worker/src/tools/hotspot-claimer/CLAUDE.md`.
- **shared/geo** — `MultiGateway.jsx` calls `fetchGeo()` from
  `pages/public/src/lib/sharedApi.js` (worker `GET /shared/geo`) to seed the
  location-assertion form with the requester's CF-derived lat/lng.
- **iot-onboard** — solves the same on-chain problem (issue → onboard). Its full
  mode delegates txn building to `onboarding.dewi.org`; its data-only mode
  (`worker/src/tools/iot-onboard/services/dataOnly.js`) builds the same two
  transactions as `handlers/issue.js` here, from a Bluetooth signature instead of
  the aggregator's. mobile-onboard's `handlers/issue.js` is a third copy of the
  ECC-verifier issue transaction. The copies are independent; do not converge
  them without care, but a change to what the ECC verifier accepts has to reach
  all three.
- **`worker/src/lib/helium-solana.js`** — `buildOnboardInstruction` is shared
  with **iot-onboard**; `buildIssueInstruction` and the related PDA/offset
  exports with **iot-onboard** and **mobile-onboard**. Changes there affect all
  three tools.

## On-Chain Programs

Used by the issue/onboard instruction builders in `helium-solana.js`:

| Program | ID |
|---------|----|
| Entity Manager | `hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8` |
| Helium Sub-DAOs | `hdaoVTCqhfHHo75XdAMxBKdUqvq1i5bF23sisBqVgGR` |
| Bubblegum (cNFT) | `BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY` |
| SPL Account Compression | `cmtDvXumGCrqC1Age74AVPhSRVXJMd8PJS91L8KbNCK` |
| Data Credits | `credMBJhYFzfn7NxBMdU4aUqFggAjgztaCcv2Fo6fPT` |
| Token Metadata | `metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s` |
| SPL Noop (log wrapper) | `noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV` |
| ECC Verifier (signer) | `eccSAJM3tq7nQSpQTm8roxv4FPoipCkMsGizW2KBhqZ` |

ECC verification HTTP endpoint: `https://ecc-verifier.web.helium.io`.

## Environment / Secrets

- `MULTI_GATEWAY_API_KEY` — read-side key for the fork's REST + SSE surface
  (never log or expose). Absent ⇒ the API returns 500.
- `MULTI_GATEWAY_WRITE_API_KEY` — write-side key for `POST /gateways/:mac/add`
  during issue; falls back to `MULTI_GATEWAY_API_KEY` if unset (never log or
  expose).
- `MULTI_GATEWAY_HOST` — upstream host override; default `hotspot.heliumtools.org`
  (a public hostname, not a secret).
- `SOLANA_RPC_URL` — Helius staked endpoint for on-chain reads and DAS (never log
  or expose).
- `MULTI_GATEWAY_HUB` — Durable Object binding (`MultiGatewayHub`).
- `KV` binding — OUI/DevAddr catalog cache (`oui-devaddr-map`, 24h TTL) and the
  gateway last-seen record (`multi-gateway:last-seen`, no TTL).
- Frontend: none. The wallet-adapter connection uses the Worker's
  `/shared/solana-rpc` relay (the old `VITE_SOLANA_URL`, which inlined a provider
  key into the bundle, is gone).

## Gotchas

- **The `/add` owner form is a contract between the worker and the fork.** The
  worker sends the wallet's Helium key and the fork writes the bytes it is
  sent. If the fork ever adds the tag byte itself, or starts requiring a
  32-byte Solana address, change `handlers/issue.js` in the same step: the
  verifier refuses an owner with a doubled or missing tag byte (the worker's
  own check reports it first).
- **gRPC-web OUI fetch fails in `wrangler dev`** (Miniflare is HTTP/1.1; the
  Helium config service needs HTTP/2). `getOuiCache` falls back to a live fetch on
  a KV miss, so a cold dev cache yields an empty OUI catalog locally.
- **`/events` is a WebSocket, not SSE.** The client wraps it in an
  EventSource-shaped `SseLikeSocket`; the DO emits both SSE-style data frames and
  `sse_status` control frames on the same socket. Don't reintroduce per-tab SSE —
  it re-saturates the fork's per-region cap of 20.
- **DO state is wiped on hibernation.** Anything that must survive must be an
  alarm (`storage.setAlarm`), not a `setTimeout`. Any new wake path must
  `ensureUpstreams()`.
- **Scatter and events bar must keep the same `px-2` inset and the same `xDomain`
  prop**; EventsBar imports the scatter's `plotLeftFor`/`PLOT_RIGHT` so the axes
  align. Changing one without the other tears the alignment.
- **IDB cache is best-effort** (Safari worker-transaction stall bug). Never treat
  `cached_packets` as authoritative — the network batch always overwrites it,
  and the NetID color map is rebuilt from the batch, not the replay. When the
  fetch fails the worker resolves with no packets and no tracks (it drops the
  replay's segmenter too), so stale tracks can't rank the colors or the Device
  list.
- **A superseded subscribe must leave the mac alone.** React StrictMode mounts
  the inspector twice in dev (subscribe, unsubscribe, subscribe), and a user can
  close and reopen a gateway while its fetch is pending, so `subscribePackets`
  can still be awaiting IDB or the fetch when a newer call for the same mac has
  taken over. Each call owns its segmenter (`own`) and checks `stale()` after
  every await: a stale call resolves `{ packets: [], tracks: [] }` without
  touching `segmenters`, broadcasting or writing IDB (nobody awaits it; the
  page's effect has been cancelled). Without that, its cache replay landed in
  the newer call's segmenter and its batch replaced the live one, so live
  packets got track ids that collided with the page's (one id spanning two
  DevAddrs). Any new await in `subscribePackets` needs the same check. In dev
  the first of the double mount now stops before fetching, so a load makes
  one packets request.
- **Don't wrap a `ColoredSelect` in a `<label>`.** A click on one of its options
  bubbles to the label, which re-clicks the trigger button and reopens the list
  (picking an option with the mouse left it open). The filter row uses `<div>`s;
  the button's `aria-label` names it.

## WebMCP

The /multi-gateway page registers agent tools `list-gateways` (live page state, no refetch; like the page, it leaves out gateways offline for 30 days, and its description says so), `select-gateway` (drives the inspector via `selectMac`), and `get-gateway-packets` (capped, default 25) from `pages/public/src/multi-gateway/webmcpTools.js`. Framework: `pages/public/src/webmcp/CLAUDE.md`.

Packet reads forward the WebMCP execution signal to fetch. An already-cancelled invocation does not change the selected gateway or affect the page's independent live stream.

## Landing preview

The `/` card ("Add a Hotspot", `pages/public/src/pages/landing/previews/multi-gateway.js`) stacks three prints of one frozen inspector state for gateway `647FDAFFFE02E8A7`: one device track's hovered RSSI band with its FCnt-labelled dots over the dimmed scatter (`PacketScatter.jsx`, tooltip hidden; the anchor), the top of the live packet table (Time, Type and NetID columns of `GatewayDetail` in `MultiGateway.jsx`), and that hovered packet's tooltip (`HoverTooltip` in `PacketScatter.jsx`). The card is featured (two columns wide on desktop): its wide stage lays the band large across the top, the packet table's signal columns (RSSI, SNR, frequency, spreading factor; from `packet-table.png`) across the lower right, and the tooltip at the lower left. `scripts/tool-previews/capture/multi-gateway.mjs` opens `/multi-gateway?mac=647FDAFFFE02E8A7` with no wallet and no mocks, lets the live stream fill the chart for about 10 minutes, then freezes the page (an init script pins `Date.now` and drops the packet worker's `requestId`-less broadcasts) and hovers an automatically ranked track; the band and tooltip are dpr-3 macros, the table a dpr-2 crop, and nothing is clicked (`ONLY=detail,tooltip,packet-table` shoots just these). Re-capture and re-bake when the scatter's band, dots or tooltip, track grouping (`segmentation.js`), the packet table's columns, or what the script hooks into (the `[data-chart-host]` wrapper, the packet table's `[data-packet-table]` box, the `main > dl` fleet totals and the inspector classes it selects, the `packets`/`tracksById`/`xDomain` props it reads off `PacketScatter`, the scatter's `ul[aria-label="NetIDs on the chart"]` legend, whose buttons it makes pointer-transparent so a hover can reach a dot under them, the worker's `requestId` message shape) change (`pages/public/src/pages/landing/CLAUDE.md`).

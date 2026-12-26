# HNT Price

A public, keyless HNT price API for third-party consumers (Helium Docs first).
**Worker-heavy**: the API is the product, and the frontend is one page at
`/hnt-price` that demos and documents it (see [Frontend](#frontend-pagespublicsrchnt-price)).
`README.md` next to this file is the external product documentation; keep it
accurate, it is what integrators read, and the page has to stay consistent with
it.

Built because Pyth's unauthenticated `hermes.pyth.network` stopped serving public
traffic on **2026-08-18** and now returns 401 to a keyless request. Anything in
the ecosystem that had been reading HNT prices from Hermes without a key needed a
replacement, and we already had the pieces: our own
staked RPC, a KV snapshot pattern, and a WebSocket fan-out Durable Object.

Four surfaces, in increasing cost per call:

| Surface | Cost | Use for |
|---|---|---|
| `GET /current` | KV read | polling, dashboards, docs pages |
| `GET /ws` | one poll shared across all subscribers | live displays |
| `GET /sse` | the same shared poll | live displays where an `EventSource` one-liner beats a WebSocket client |
| `GET /instant` | one chain read + one Jupiter fetch, per call | one-off display, transaction construction |

## Two prices, both surfaced

The payload deliberately carries both, because conflating them is the mistake
this tool exists to prevent:

- **`spot`** — Jupiter aggregated market price for the HNT mint. Fresh. Nothing
  on-chain reads it. Display only.
- **`oracle`** — decoded from the Pyth `PriceUpdateV2` account that the Data
  Credits program's `mint_data_credits_v0` instruction is `has_one`-pinned to.
  `oracle.mint_price_usd` is the conservative figure the program actually pays
  with: `(ema_price − 2 × ema_conf) × 10^exponent`. `dc_per_hnt` is derived from
  it, not from `spot`.

A crank posts to the oracle feed roughly every 5 minutes, so `oracle` is never a
live market price — not even on `/instant`. That caveat is documented in the
README because integrators will otherwise read "instant" as "sub-second".

## Architecture

### Worker (API) — prefix `/hnt-price`

Entry point: `index.js` (prefix-routed from `worker/src/index.js`, which strips
`/hnt-price` before this router sees the path). Also re-exports `refreshSnapshot`
for the cron.

**Endpoints:**
- `GET /current` — a thin wrapper over `getSnapshotSwr(env, ctx)` (services):
  fresh (< 30s) ⇒ return as-is; stale ⇒ return it anyway and `ctx.waitUntil` a
  background `refreshSnapshot`; cold (nothing stored) ⇒ inline live build, 500
  on failure. Error bodies are a canned message (never `err.message` — upstream
  errors could carry RPC endpoint detail). 60 req/min/IP (`rl:hntprice`).
- `GET /instant` — `await buildSnapshot` unconditionally: lock-free, genuinely
  live on every call, and write-through-freshens the shared snapshot. 502 when
  both sources fail (`PriceUnavailableError`), 500 otherwise (canned message).
  15 req/min/IP (`rl:hntprice-instant`).
- `GET /ws` and `GET /sse` — the two streaming surfaces, both fed by the
  `HntPriceHub` Durable Object (`idFromName("hub")`). `/ws` is forwarded to it
  **as-is**: the top-level router already rebased the request onto `/ws`, the
  path the DO matches, with the `Upgrade`/`Sec-WebSocket-Key` headers carried
  over. `/sse` is answered by the Worker itself (`handlers/sse.js`, below). Both
  are guarded on the binding existing (500 if missing). `/sse` is a plain
  cross-origin fetch and therefore IS subject to CORS, unlike the WebSocket
  upgrade: its 200 and its 503 both carry `corsHeaders`.

`OPTIONS` short-circuits 204 with `corsHeaders`; anything unmatched is a 404
`jsonResponse`. Note the top-level router only matches `prefix + "/"`, so a bare
`/hnt-price` never reaches this handler — it returns the top-level plain-text 404.
The README tells consumers to always include a path segment.

**`services/price.js`** — the only place a price is read.
- `fetchOraclePrice(connection)` — `resolveHntPriceOracle(connection)` (imported
  from the shared `worker/src/lib/helium-solana.js`) →
  `getAccountInfo(oracle, "confirmed")` → decode
  `PriceUpdateV2` → `{ usd, conf_usd, mint_price_usd, publish_time, account }`.
- `fetchSpotPrice(env)` — a thin wrapper over
  `fetchJupiterUsdPrices(env, [HNT mint])` from the shared
  `worker/src/lib/jupiter.js` (Jupiter Price v3 on the keyed `api.jup.ag` host,
  `JUPITER_API_KEY` when set, a 10s timeout, response keyed by mint
  with `usdPrice`). That lib
  is the single Jupiter client, shared with wallet-dashboard's
  `services/prices.js`; the difference is only posture — a missing quote is a
  failed source here, a null row there. CoinGecko is intentionally avoided
  (blocks Worker egress IPs).
- `buildSnapshot(env)` — the actual work: fetches both sources with
  `Promise.allSettled` (each with a 10s timeout, including the
  chain reads via `rpcConnection`'s `fetch` override), assembles the payload,
  `kvPutJson`s it, returns it. Always live; no lock. Used by `/instant` and the
  hub's alarm poll (the singleton DO serializes its own polls, so a lock there
  would only add KV writes).
- `refreshSnapshot(env)` — `buildSnapshot` behind the best-effort KV
  single-flight lock (`withKvLock` from `worker/src/lib/kv.js`, key
  `hntprice:lock`, 60s), for callers that can race each other (the SWR
  `waitUntil` refreshes and the cron). **Never resolves undefined** (see the
  lock note below) — on contention it returns the stored snapshot.
- `getStoredSnapshot(env)` — the read side. (`isFresh` and `SNAPSHOT_KEY` are
  module-private; everything outside this file goes through `getStoredSnapshot`
  or `getSnapshotSwr`.)
- `getSnapshotSwr(env, ctx)` — the stale-while-revalidate read policy, defined
  once here; `/current` and dc-mint's `/price` are both thin wrappers over it.
  Its background refresh is deduped **per isolate** by a module-level
  `inflightRefresh` promise, so a request burst hitting the staleness edge
  schedules one refresh instead of one per request (the KV lock only dedupes
  *between* isolates, and charges KV ops to do it).
- `dcPerHnt(usd)` — `Math.round(usd * DC_PER_USD)`, the one derivation of that
  figure. Used for the snapshot's `dc_per_hnt` and by dc-mint's spot fallback.
- `PUBLIC_PRICE_ERROR` — the canned public error body, imported by both
  handlers, documented verbatim in `README.md`.
- Exports `DC_PER_USD` (100,000), `PriceUnavailableError`, `PUBLIC_PRICE_ERROR`,
  `dcPerHnt`, `buildSnapshot`, `refreshSnapshot`, `getStoredSnapshot`, and
  `getSnapshotSwr`. (`SNAPSHOT_KEY`, `SNAPSHOT_STALE_MS`, `isFresh` and the two
  fetchers are deliberately module-private.)

The `Connection` comes from `rpcConnection(env.SOLANA_RPC_URL)` in the shared
`worker/src/lib/helium-solana.js` — a 10s timeout on every RPC
round trip (`fetchWithTimeout`), at "confirmed". `oracleRead` is `async`, so a
missing/malformed URL rejects the oracle read only and degrades to a spot-only
snapshot rather than killing the refresh.

### `PriceUpdateV2` layout (little-endian throughout)

```
0    anchor discriminator     (8)
8    write_authority          (32)
40   verification_level       (1-byte borsh enum tag)
       0 = Partial { num_signatures: u8 }  → message starts at 42
       1 = Full                            → message starts at 41
..   price_message:
       +0   feed_id           (32)
       +32  price             (i64)
       +40  conf              (u64)
       +48  exponent          (i32)
       +52  publish_time      (i64)
       +60  prev_publish_time (i64)
       +68  ema_price         (i64)
       +76  ema_conf          (u64)
..   posted_slot              (u64)
```

Read with Buffer (`readBigInt64LE` / `readBigUInt64LE` / `readInt32LE`) — same
approach as `dc-mint/handlers/resolvePayer.js`. `nodejs_compat` makes Buffer
available. The decoder validates length for the resolved `messageStart`, rejects
an unknown verification-level tag, rejects an exponent outside `[-18, 0]` (a
layout-drift tripwire), and rejects a non-positive price.

BigInt → Number conversion happens **after** the arithmetic that must be exact
(`ema_price − 2 × ema_conf` in BigInt) and before the decimal scaling by
`10^exponent`. Realistic HNT mantissas sit far inside Number's exact-integer
range.

### Durable Object: `HntPriceHub` (`hub.js`)

One instance globally (fixed name `"hub"`) polls the price and fans it out, so N
streaming subscribers cost one poll rather than N. It speaks WebSocket only: a
`/ws` client is connected to it directly, a `/sse` client through the Worker.
(Its `fetch` still answers `/sse` with an empty event stream. That is only for
the deploy of 2026-12-26 that moved `/sse` into the Worker, when a Worker still
on the old code could forward a reconnecting client to the new hub, and a 404
would have ended that `EventSource` for good. Remove it afterwards.)

**It has to be able to sleep between polls.** Cloudflare bills a DO for all the
time it is awake or can't hibernate. One 128 MB DO kept awake around the clock is
≈ 11,000 GB-s a day, ≈ 330k a month, against the 400k a month the plan includes
for the whole account; going over by any amount costs **$12.50**, because the
overage is rounded up to a full million GB-s. One client is enough to cause that:
in the week to 2026-12-26 a single browser tab on docs.helium.com held 88% of the
`/sse` connection time, and the hub was awake all day.

Three things keep a DO awake, and the hub must have none of them between two
polls:

- **An open response stream.** That is why `/sse` ends in the Worker.
- **A pending timer**, `AbortSignal.timeout()` included: it lives until it fires,
  also when the answer came long before. The poll's requests therefore go through
  `fetchWithTimeout` (`worker/src/lib/fetch.js`), whose timer ends with the
  request.
- **An unfinished outgoing request or connection.**

Checked in local workerd on 2026-12-26 with one client connected: the hub was
evicted between two polls for a `/ws` and for a `/sse` client, and stayed
resident when only the request timers were put back to `AbortSignal.timeout`. On
Cloudflare, the hub's Metrics tab shows it as duration.

- **Bindings/migration**: `HNT_PRICE_HUB` binding + a `new_sqlite_classes`
  migration (`v2-hnt-price-hub`) in `worker/wrangler.jsonc`, declared in **both**
  the top-level block and `env.production`; class re-exported from
  `worker/src/index.js`.
- **No upstream pump.** Unlike `MultiGatewayHub` there is nothing long-lived to
  hold open — the poll lives entirely inside `alarm()`. That makes the alarm the
  only moving part.
- **WS connect** (`handleWebSocket`): 426 unless `Upgrade: websocket`; 503 before
  upgrading once `countSubscribers() >= MAX_SUBSCRIBERS` (500). Then
  `state.acceptWebSocket`, `armHeartbeat()`, and an immediate snapshot frame from
  `replaySnapshotJson()` — the `server.send` is wrapped in try/catch, so a
  failed send just means the client waits for the next change.
- **The 503 refusal** carries `corsHeaders`: the Worker
  hands it to `/sse` clients as it is, and without them a browser would report an
  opaque CORS failure. They are inert on a WebSocket handshake.
- **The ceiling is soft**, by however many connects are in flight across those
  awaits. It is a fan-out comfort limit, not an invariant.
- **`replaySnapshotJson()`** is the connect-time replay: the last broadcast from
  DO storage (`LAST_KEY`) first, `getStoredSnapshot(env)` second. An alarm tick can
  broadcast during the KV read, and its newer frame then wins. For the first
  client of a roster the replay is stored as the last broadcast, so the next tick
  doesn't repeat it; not when others are connected, who haven't had it. Don't
  replay from KV while a last broadcast exists: KV reads can be a minute old, and
  a client that got an old price would keep it until the price changes again.
- **Alarm (`ALARM_HEARTBEAT_MS` = 15s)**: with subscribers, `buildSnapshot`
  (lock-free — the singleton DO serializes its own polls) + `broadcastIfChanged`,
  then re-arm (re-checking the count, since a client can leave mid-refresh); with
  none, delete `LAST_KEY` and do **not** reschedule. A refresh
  failure is logged and nothing is broadcast — clients keep their last price.
- **Alarm arming is ensure-style, through one chokepoint.** `ensureScheduled()`
  is the only place the heartbeat-vs-teardown decision is made
  (`countSubscribers() > 0 ? armHeartbeat() : armTeardown()`); `webSocketClose`,
  `webSocketError`, `webSocketMessage` and the tail of `alarm()` all call it. A
  connect arms the heartbeat directly. A DO has ONE alarm and
  `setAlarm` REPLACES it, so `armHeartbeat()` first checks `storage.getAlarm()`
  and only sets when nothing is pending or the pending alarm is later. An
  unconditional set from every wake path would let steady client churn postpone
  the poll forever. Keeping an EARLIER pending alarm (e.g. a teardown) is always
  safe: `alarm()` decides what to do from the live subscriber count when it
  fires. Both arming methods return their `setAlarm` promise so callers can await
  it — for error observability, not lifetime: per Cloudflare's docs, pending
  storage I/O keeps a DO active by itself, and `state.waitUntil` is a no-op in
  Durable Objects.
- **`webSocketMessage` only re-ensures the alarm.** The protocol is
  broadcast-only — clients send nothing, an inbound frame carries no meaning —
  but the hook keeps `ensureScheduled()` as a self-heal backstop: if a storage
  failure ever exhausted the alarm retries, the roster would be live with no
  alarm and no other wake signal until a connect or close. Ensure-style arming
  means a junk frame costs at most one storage read.
- **Teardown**: `armTeardown()` sets a short `IDLE_TEARDOWN_MS` (2s) alarm when
  the last socket goes — unconditionally, since pulling the alarm earlier is
  always safe. A reconnect within the grace doesn't cancel it; the alarm fires,
  sees a live subscriber, polls, and re-arms the heartbeat.
- **Edge-triggered broadcast**: `broadcastIfChanged` compares a cheap change key,
  `${spot.usd}|${oracle.publish_time}`. `snapshot_at` is deliberately **not** in
  the key — including it would turn the stream into an unconditional 15s ping.
  The last broadcast is in DO storage (`LAST_KEY`), not in memory: the hub
  hibernates between most ticks, and would otherwise send an unchanged price again
  on every one.
- **Fan-out**: `broadcast()` sends the JSON to every socket, with a per-socket
  `try/catch` that swallows errors — Cloudflare fires `webSocketClose` for a dead
  socket.
- **Hibernation**: sockets use the Hibernation API, so the DO is evicted between
  alarms and its memory is wiped. Storage and the alarm survive, `setTimeout`
  doesn't. Every wake path that changes the roster (`webSocketClose`/`Error`,
  `alarm`, an inbound fetch) re-arms the alarm while subscribers remain.
- **Subscriber accounting** is `state.getWebSockets().length`: every `/ws` client
  and one socket for each `/sse` client. Nothing is persisted. It decides the
  shared connect ceiling and the alarm's heartbeat-vs-teardown branch.

### SSE (`handlers/sse.js`)

The Worker holds the client's stream and listens to the hub over one WebSocket.
A Worker is billed for CPU time, not for how long a response stays open, so an
open stream costs next to nothing here, whereas in the DO it cost all of the
above.

- **Connect**: ask the hub for `/ws`. If that throws (the hub restarting for a
  deploy), answer with an event stream that holds only `retry: 3000` and ends,
  because an error status would end an `EventSource` for good. No socket in the
  answer means the hub refused, and its 503 is returned as it is. Otherwise write `retry: 3000`, then
  `accept()` the socket, which delivers the hub's replay as the first event.
- **Each hub frame** becomes `data: <json>\n\n`. The hub sends `JSON.stringify`
  output, which never contains a raw newline.
- **Keepalive**: `: ping\n\n` whenever `PING_MS` (20s) pass without a frame. The
  timer starts over with every write, so the README's promise holds: something at
  least every 20 seconds. It is longer than the hub's 15s between polls on
  purpose: at 15s the ping fired a moment before nearly every snapshot. The timer
  is in the Worker, never in the hub.
- **Stale streams end**: after `STALE_MS` (10 min) without a hub frame the stream
  is closed like any other end. The pings come from the Worker, so they don't
  show that the hub still polls; the oracle alone changes the price about every 5
  minutes, so 10 silent minutes mean a lost hub (an alarm that ran out of
  retries, a socket that died without a close) or both sources down. The
  reconnect is a new connect, which arms the hub's alarm if it had none.
- **The end**: the client's abort signal, a rejected write, the hub's socket
  closing, or the stale timer. All of them close both the socket, which takes the client off the hub's
  roster, and the stream, so that `EventSource` reconnects. The signal needs
  `enable_request_signal` in `worker/wrangler.jsonc`. In local workerd
  (2026-12-26) it fired with the next write, so a departed client was gone after
  10 to 14 s; without the flag it was still on the roster after 40 s.
- **Writes are not awaited**; a writer queues its chunks in order. Per the
  Streams spec `write()` and `close()` never throw synchronously, they return a
  rejected promise, so a `.catch` is enough.

### Cron

`worker/src/index.js` runs `refreshHntPriceSnapshot(env)` inside the `FAST_CRON`
(`*/15 * * * *`) branch. It is the backstop for GET consumers: while anyone is
streaming, the hub refreshes every 15s, but with an idle hub the snapshot would
otherwise only be rebuilt by a cold `/current`. 15 min keeps the KV entry alive
and warm well inside its safety TTL.

### Frontend (`pages/public/src/hnt-price/`)

One page, `HntPriceTool.jsx`, routed at `/hnt-price` **outside** `SolanaProvider`
in `pages/public/src/main.jsx` — it is read-only and connects no wallet. Linked
from the landing page's "Developers" section (beside the Helium IoT API). Client module is
`pages/public/src/lib/hntPriceApi.js` (the usual `API_BASE` split: `/api/hnt-price`
through the vite proxy in dev, `https://api.heliumtools.org/hnt-price` in prod),
which also exports `PUBLIC_API_BASE`/`PUBLIC_WS_BASE` — the always-absolute
origins the rendered code snippets use, since those are meant to be copied into
someone else's project.

It is two things at once:

- **A live demo.** The hero ticker is a real `EventSource` on `/sse`, not a
  mock: spot price, `oracle.mint_price_usd`, `dc_per_hnt`, a connect/live/
  reconnect/offline status pill off `readyState`, and a client-ticked "last
  frame" age. Reconnect is left entirely to `EventSource` (the server's
  `retry: 3000` hint drives it); the `useEffect` cleanup **must** keep calling
  `close()`: a leaked stream holds one of the 500 places and keeps the hub
  polling. Both payload halves are null-checked and render a placeholder rather
  than `NaN`.
- **Human-readable docs.** One card per endpoint (path, rate limit, "use for",
  copyable snippet), live "Try it" buttons on `/current` and `/instant` that
  print the real JSON response (429s surface `retryAfterSeconds`), the two-prices
  explainer with the three live values side by side, and the payload schema
  table.

**The README stays canonical.** The page links to it as the full reference and
must never contradict it: rate limits, the ~5-minute crank caveat on `/instant`,
the shared 500-subscriber ceiling, and the mixed timestamp units are all repeated
on the page, so a README change means a page change in the same commit.

## Storage (KV)

| Key | Contents | TTL |
|---|---|---|
| `hntprice:snap` | the assembled snapshot payload — the single thing every surface serves | 4h (safety net only; refreshed every ≤15 min) |
| `hntprice:lock` | single-flight refresh lock | 60s (Cloudflare KV's `expirationTtl` floor) |
| `rl:hntprice:<ip>` | `/current` rate-limit window record `{n, ts}` | 120s (2× the 60s window; the window itself is anchored by `ts`) |
| `rl:hntprice-instant:<ip>` | `/instant` rate-limit window record `{n, ts}` | 120s |

`<ip>` is `worker:<zone>` for a Worker on another Cloudflare zone. Cloudflare
stamps all of those with one egress address in CF-Connecting-IP
(`2a06:98c0:3600::103`), which would put every Worker integrator in one shared
bucket, so `worker/src/lib/rateLimit.js` keys them on the `CF-Worker` header
(the calling zone) instead. `CF-Worker` is trusted only alongside that egress
address. Worker callers also count against a combined ceiling per prefix (300/min
per Cloudflare location, the `WORKER_CALLER_CEILING` Rate Limiting binding — not
KV, whose 1-write/sec/key limit can't count that high). The README's 429 section
tells integrators both.

The lock is `withKvLock` from the shared `worker/src/lib/kv.js`: best-effort (KV
has no atomic put-if-absent), released in a `finally`, and **fails open** — a
KV error allows the refresh rather than blocking it. When the lock IS held,
`refreshSnapshot` serves the stored snapshot instead of duplicating the chain
read, and only if there is nothing stored does it do the work anyway. That is why
it never returns undefined (a deliberate difference from vote's `refreshSnapshot`,
whose callers can tolerate a skipped refresh).

## Cross-tool relationships

- **shared libs** — `worker/src/lib/helium-solana.js` supplies
  `resolveHntPriceOracle` (reads the oracle pubkey from the DataCreditsV0
  singleton, byte offset 104 — the only correct way to find the feed),
  `rpcConnection` (the timeout-guarded `Connection` factory, also used by
  dc-mint's build handlers), and the `HNT_MINT` `PublicKey` this tool prices.
  **Do not duplicate any of them here.** `worker/src/lib/jupiter.js` is the
  Jupiter client, and `worker/src/lib/kv.js` the KV helpers plus `withKvLock`.
- **dc-mint** — the coupling is **one-way**: dc-mint's `GET /price` is a thin
  wrapper over this tool's `getSnapshotSwr(env, ctx)`, mapping the snapshot onto
  its own long-standing
  `{ hnt_usd, confidence, dc_per_hnt, dc_per_usd, timestamp }` shape (`hnt_usd`
  from `oracle.mint_price_usd`, the same conservative basis as `dc_per_hnt`).
  Nothing here imports from dc-mint. This tool is therefore the single price
  source for the repo, and a change to the snapshot payload breaks dc-mint's
  simulator as well as external consumers.
- **dc-purchase** — nothing is imported from it. `HNT_MINT` comes from the
  shared `worker/src/lib/helium-solana.js` as a `PublicKey` (`.toBase58()` where
  a string is needed); dc-purchase's `lib/constants.js` holds a separate string
  copy that other tools use, but it is not this tool's source.
- **wallet-dashboard** — `services/prices.js` there calls the same
  `worker/src/lib/jupiter.js` client, so a Jupiter contract change is a one-file
  fix rather than two drifting copies.
- **multi-gateway** — `hub.js` here is modelled on `MultiGatewayHub`. They are
  independent DOs with different jobs; keep the lifecycle patterns in sync when
  you learn something about hibernation from either one.

## Gotchas

- **Never hardcode a price feed account.** Not `4DdmDswskDxXGpwHrXUfn2CNUm9rt21ac79GHNTN3J33`
  (legacy), not `He5mhwVQQNvjFxqjEjFDb7enJWFwFJ7Rq7zknqBz89A5` (pro receiver,
  post helium-program-library #1207). The program pins whatever DataCreditsV0
  stores, governance rotates it, and a hardcoded constant is a time bomb that
  produces a wrong price rather than an error. Always resolve via
  `resolveHntPriceOracle`.
- **`oracle` cannot be fresher than the crank**, even on `/instant`. The crank
  posts ~every 5 minutes. Don't "fix" this by blending `spot` into the oracle
  block — the whole point is that `mint_price_usd` matches what the program reads.
- **WS clients get no pings and no heartbeat frames.** The stream is
  edge-triggered on price change, so silence is normal. Clients must reconnect on
  close (and optionally on prolonged silence); the README's example shows the
  backoff. **SSE is the opposite** — a data frame or a `: ping` comment at least
  every 20s, so a quiet `/sse` stream past ~20s really is broken. Don't
  "unify" the two by adding pings to WS (it would waste a frame per socket per
  tick on a transport the runtime already keeps alive) or by dropping them from
  SSE (idle HTTP responses get culled and `EventSource` cannot tell).
- **Nothing may keep the hub awake between polls**: no response stream, no timer,
  no `AbortSignal.timeout()`, no open connection (see the DO section). It fails
  silently, as a bill. The duration pool is shared with `MultiGatewayHub`, which
  is awake for as long as anyone is connected, because it holds its upstream
  streams.
- **`wrangler.jsonc` DO config must exist in BOTH the top-level block and
  `env.production`.** Wrangler envs do not inherit top-level keys, and migrations
  are cumulative — keep the full ordered list in both places and only append.
  Omitting the production copy deploys a worker whose `/ws` and `/sse` 500 on the
  missing binding. Adding a transport to the existing `HntPriceHub` class needs
  **no** wrangler change and specifically **no new migration** — a migration is
  per DO class, not per route, and branch builds fail on a new one.
- **A partial snapshot is a success.** `spot` or `oracle` may be `null` and the
  response is still 200 — only a double failure throws. Any consumer (including
  future internal ones) must null-check both blocks. `dc_per_hnt` is null
  whenever `oracle` is.
- **Timestamp units are mixed**: `spot.updated_at` and `oracle.publish_time` are
  Unix seconds (matching their sources), `snapshot_at` is Unix milliseconds
  (`Date.now()`). Documented in the README; don't silently normalize one, it is a
  published wire format now.
- **`README.md` is the product.** The `/hnt-price` page is a tour of it, not a
  substitute: a behavior change that is not reflected in the README is an
  undocumented breaking change for external consumers. Change both together, and
  never let the page state a limit or a guarantee the README does not.

## Environment

- `SOLANA_RPC_URL` — Helius staked endpoint, for the DataCreditsV0 and feed
  account reads (never log or expose).
- `KV` binding — snapshot, lock, rate-limit counters.
- `WORKER_CALLER_CEILING` — Rate Limiting binding behind the shared limiter's
  combined per-prefix cap on cross-zone Worker callers (not hnt-price-specific).
- `HNT_PRICE_HUB` — Durable Object binding (`HntPriceHub`).
- No new env vars, and no D1.

## WebMCP

WebMCP agents get `get-hnt-price` (the cached `/current` snapshot) site-wide via
`pages/public/src/webmcp/siteTools.js`. On `/hnt-price`,
`pages/public/src/hnt-price/webmcpTools.js` also registers:

- `get-hnt-price-instant` — calls `/instant` for a fresh RPC account read and
  Jupiter quote; its description makes clear that the oracle account itself only
  advances when its crank posts, roughly every 5 minutes.
- `get-hnt-price-api-reference` — returns the URLs, selection guidance, limits,
  stream behavior, payload semantics, nullability, and timestamp units for all
  four API surfaces (`/current`, `/instant`, `/sse`, and `/ws`). Streaming is
  documented rather than held open inside a tool invocation.

Framework: `pages/public/src/webmcp/CLAUDE.md`.

Snapshot and instant-price tools forward the WebMCP execution signal to their fetches; cancellation stops the agent request without changing the page's independent price stream.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/hnt-price.js`) lays the live ticker's market-price column (`LiveTicker` in `pages/public/src/hnt-price/HntPriceTool.jsx`: Live pill, "Last frame 3s ago" and the big market price, the anchor) on the lower-right corner of the `/current` `EndpointCard` (curl line, Try /current button and the real JSON response in its `TryItPanel`). `scripts/tool-previews/capture/hnt-price.mjs` loads `/hnt-price` with no wallet and no mocked responses: an init script freezes `EventSource` on one real SSE frame and pins `Date.now`, the Try /current and Try /instant buttons (plain GETs) are clicked once, and it shoots the endpoint card as a transparent dpr-2 crop and the ticker column as a dpr-3 macro from a second load. Re-capture and re-bake when the ticker's layout or labels, the endpoint card or Try-it panel, the `/current` snapshot's JSON shape, or what the script locates and clicks (the ticker `section`, the `/hnt-price/current` path label, the Try buttons) change (`pages/public/src/pages/landing/CLAUDE.md`).

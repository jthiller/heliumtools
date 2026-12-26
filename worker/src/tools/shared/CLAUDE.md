# Shared

Cross-tool worker utilities under the `/shared` route prefix. It holds
tool-agnostic endpoints:
- `/shared/geo` returns the requester's coarse Cloudflare-derived location
  (multi-gateway, mobile-onboard).
- `/shared/solana-rpc` is the browser's only route to Solana: a JSON-RPC relay
  to `SOLANA_RPC_URL` for the wallet tools, so no RPC provider URL or key ever
  ships in the frontend bundle.

## Architecture

### Worker (API) — prefix `/shared`

Entry point: `index.js`. The shared router is registered in the top-level
prefix router (`worker/src/index.js`, `{ prefix: "/shared", handler: handleSharedRequest }`)
like any other tool — there is no ad-hoc top-level route. `handleSharedRequest`
dispatches `/solana-rpc` first (it has its own origin-restricted CORS and
preflight), then short-circuits `OPTIONS` with the open `corsHeaders` and
dispatches the rest by exact pathname, returning `404` for anything unmatched.

**Endpoints:**
- `GET /geo` — returns `{ latitude, longitude, city }` derived from `request.cf`
  (Cloudflare's geo-IP on the incoming request). Returns `{ latitude: null,
  longitude: null, city: null }` when CF didn't populate usable coordinates.
  Sent with `Cache-Control: no-store` — the response is keyed to the requester's
  IP, so caching it at any intermediary would risk serving one user another
  user's coarse location.
- `POST /solana-rpc` — one JSON-RPC 2.0 request in, the RPC's answer out
  (`Cache-Control: no-store`). The wallet tools' web3.js `Connection` points here
  (see "Frontend client"). It is a narrow relay, not an open RPC:
  - **Methods** (`METHODS` in `handlers/solanaRpc.js`), only what the pages call:
    `sendTransaction`, `getSignatureStatuses` (≤16 signatures), `getTransaction`,
    `getLatestBlockhash` (the wallet adapter, for a legacy transaction without
    one), `getBalance`, and `getTokenAccountsByOwner` with a `{ mint }` filter only
    (an unscoped `programId` filter on a big wallet is an expensive read). Each
    method's params shape is checked; anything else is `-32601`/`-32602`.
  - **One request per POST**: batches (arrays) are refused, the body is capped at
    8 KB, and the upstream request is rebuilt from the checked
    `{ id, method, params }` rather than forwarded as sent.
  - **Origins**: `https://heliumtools.org`, `https://www.heliumtools.org`, the
    Pages project's previews (`https://heliumtools.pages.dev` and
    `https://*.heliumtools.pages.dev`) and `http://localhost|127.0.0.1|[::1]:<port>`.
    Anything else, or no `Origin`, is a `403` before any RPC call, so another site
    can't point its visitors' wallets at it. A script can forge `Origin`; the rate
    limits bound that.
  - **Rate limits**, per `CF-Connecting-IP`, on Rate Limiting bindings declared in
    `worker/wrangler.jsonc` (both envs): reads on `SOLANA_RPC_READ_LIMIT`
    (120/60 s), `sendTransaction` on `SOLANA_RPC_SEND_LIMIT` (20/60 s). Over the
    limit is a `429` with JSON-RPC code `-32005`, which web3.js backs off on and
    retries. Like `lib/rateLimit.js`, they fail open (a missing binding or a
    binding error allows the request).
  - **Errors never carry the RPC URL**: an upstream fetch failure is a `502` and
    logs only the error's name (a fetch error message can include the URL and its
    key); a provider `429` is passed through as a `429`, other upstream statuses
    are a `502`; a missing `SOLANA_RPC_URL` is a `503`.

**Handlers:**
- `handlers/geo.js` — `handleGeo(request)`. Reads `request.cf.latitude` /
  `.longitude` / `.city`, coerces lat/lng with `parseFloat`, and only emits them
  when both are finite. No external calls, no bindings — pure read off the request
  object Cloudflare populates at the edge.
- `handlers/solanaRpc.js` — `handleSolanaRpc(request, env)` and
  `handleSolanaRpcPreflight(request)`, plus the pure pieces the tests use:
  `isAllowedOrigin(origin)`, `parseRpcRequest(text)`, and the `METHODS`
  allowlist. Tests: `handlers/solanaRpc.test.js`.

### Frontend client

`pages/public/src/lib/sharedApi.js` mirrors the `/shared` prefix on the client:
- `API_BASE` is `/api/shared` in dev (Vite proxies `/api/*` to the local worker,
  see `pages/public/vite.config.js`) and `https://api.heliumtools.org/shared` in
  production.
- `fetchGeo()` — calls `GET /geo`, returns `{ latitude, longitude }` or `null`
  (it intentionally drops the `city` field the worker returns, keeping only
  lat/lng). The promise is **memoized only on success**: a failed/null result clears the
  cached promise (guarded by an identity check so a later successful retry isn't
  clobbered), so transient failures don't permanently poison the call for the
  page session. Network errors and non-OK responses resolve to `null` rather than
  throwing, so callers can treat geo as best-effort.
- `SOLANA_RPC_ENDPOINT` / `SOLANA_RPC_FETCH` — what `SolanaProvider`
  (`pages/public/src/multi-gateway/SolanaProvider.jsx`) builds its `Connection`
  from. The endpoint is always the production URL
  (`https://api.heliumtools.org/shared/solana-rpc`), even in dev, because wallet
  adapters pick the Solana chain from the endpoint string: a localhost URL reads
  as localnet, which Phantom and Solflare refuse to sign for. In dev,
  `SOLANA_RPC_FETCH` (the `Connection`'s custom `fetch`) sends the requests to
  `/api/shared/solana-rpc` instead, i.e. the local Worker through the Vite proxy;
  in production it is `undefined` and web3.js uses the global `fetch`.

## Related tools

- **The wallet tools** — dc-mint (and its `DcMintModal`, used by multi-gateway),
  iot-onboard, mobile-onboard, update-location, multi-gateway and ve-hnt — reach
  Solana only through `/solana-rpc`, via `SolanaProvider`'s `Connection`. They
  confirm every send with `confirmAndVerify` (`pages/public/src/dc-mint/solanaUtils.js`),
  which polls `getSignatureStatuses`: `connection.confirmTransaction` subscribes
  over a WebSocket, which the relay doesn't serve.
- **multi-gateway** (`pages/public/src/multi-gateway/MultiGateway.jsx`) — calls
  `fetchGeo()` to seed a default map center / requester location. See
  `pages/public/src/multi-gateway/` and the root `CLAUDE.md` Multi-Gateway
  section.
- **mobile-onboard** (`pages/public/src/mobile-onboard/LocationPicker.jsx`) —
  calls `fetchGeo()` to seed the location picker's viewport (never the picked
  value) when no location is set yet.

## When to put something in `shared/` vs a tool

Restated from the root `CLAUDE.md` so contributors apply the same bar before
hoisting anything new here. Default to the consuming tool's own directory. Hoist
to `shared/` only when **all three** hold:

1. **The code is not tool-specific** — it has no knowledge of any one tool's
   domain (gateways, OUIs, L1 migration, etc.). Reading `request.cf` or validating
   a Solana address qualifies; fetching gateway packets does not.
2. **Two tools actually consume it** (or one has a concrete imminent need).
   Speculative "might reuse this someday" doesn't count — one caller isn't enough.
   Leave the utility with its single caller until a second tool has code that
   wants it. Hoisting on a hunch creates a bucket that accumulates dead code.
3. **The shape is stable.** If the API is still being iterated on, let it bake
   inside the tool first. Hoisting signals "don't change this casually."

When hoisting, mirror the path on both sides:
`worker/src/tools/shared/handlers/<handler>` ↔ `pages/public/src/lib/sharedApi.js`
↔ route prefix `/shared`. Don't add a top-level worker route outside `tools/` —
the prefix router in `worker/src/index.js` is the single dispatch point.

## Gotchas

- `/geo` is **never cached** (`Cache-Control: no-store`). Don't add edge/KV
  caching here — the response is per-requester by design.
- When `request.cf` is absent or lacks usable coordinates, `/geo` returns nulls
  and `fetchGeo()` resolves to `null` — callers must tolerate a missing location.
- `/geo` uses no bindings and no secrets. `/solana-rpc` uses the
  `SOLANA_RPC_URL` secret and the two `SOLANA_RPC_*_LIMIT` Rate Limiting
  bindings, and nothing else. Keep it that way unless a genuinely tool-agnostic
  utility needs more.
- **A page needs a new RPC method**: add it to `METHODS` in
  `handlers/solanaRpc.js` with a `valid` check of the params shape web3.js
  sends, plus a case in `solanaRpc.test.js`. Prefer a tool endpoint that does
  the read on the Worker when the read is tool-specific or heavy
  (`getProgramAccounts`, DAS, anything unbounded): the relay is for what the
  wallet adapter and `confirmAndVerify` need, and the connected wallet's own
  balances.
- **Never put an RPC URL or key in frontend code**, a `VITE_*` variable
  included: Vite inlines those into the public bundle. Until 2026-12 a Helius
  key sat in `SolanaProvider.jsx` as the `VITE_SOLANA_URL` fallback, so that key
  is in git history and old bundles and must be treated as public. It was
  rotated out of `SOLANA_RPC_URL` on 2026-12-03.
- `SOLANA_RPC_ENDPOINT` must not contain `localhost`, `127.0.0.1`, `devnet` or
  `testnet` (see "Frontend client"), or wallets will try to sign for the wrong
  chain.

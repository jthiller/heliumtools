// POST /shared/solana-rpc: the browser's only route to Solana.
//
// The wallet tools hand the wallet adapter a web3.js `Connection` pointed here
// rather than at an RPC provider, so SOLANA_RPC_URL and its API key stay on the
// Worker. This is a narrow relay, not an open RPC:
//   - one JSON-RPC request per POST (no batches), rebuilt from checked fields
//     rather than forwarded as sent;
//   - only the methods the site's own pages call (METHODS), with each one's
//     params shape checked;
//   - only from the site's own origins, so another website can't point its
//     visitors' wallets at it (a script can forge Origin; the rate limits bound
//     that);
//   - per-IP rate limits, with sends counted apart from reads and much lower.

/** Production site, its Pages previews, and local dev (Vite, any port). */
const SITE_ORIGINS = new Set(["https://heliumtools.org", "https://www.heliumtools.org"]);
const PREVIEW_ORIGIN_RE = /^https:\/\/(?:[a-z0-9-]+\.)?heliumtools\.pages\.dev$/;
const LOCAL_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

export function isAllowedOrigin(origin) {
  if (!origin) return false;
  return SITE_ORIGINS.has(origin) || PREVIEW_ORIGIN_RE.test(origin) || LOCAL_ORIGIN_RE.test(origin);
}

// A Solana transaction is at most 1232 bytes: 1644 chars of base64, ~1700 of
// base58. Everything else the pages send is a few hundred bytes.
const MAX_BODY_BYTES = 8 * 1024;
const MAX_ENCODED_TX_CHARS = 2048;
// The pages poll one signature at a time; the RPC itself allows 256.
const MAX_SIGNATURES = 16;
const UPSTREAM_TIMEOUT_MS = 15_000;

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;
const isPubkey = (v) => typeof v === "string" && v.length >= 32 && v.length <= 44 && BASE58_RE.test(v);
const isSignature = (v) => typeof v === "string" && v.length >= 64 && v.length <= 88 && BASE58_RE.test(v);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isOptionalConfig = (v) => v === undefined || isPlainObject(v);
// getTokenAccountsByOwner must be scoped to one mint: an unscoped programId
// filter on a large wallet is an expensive read.
const isMintFilter = (v) => isPlainObject(v) && Object.keys(v).length === 1 && isPubkey(v.mint);

/**
 * The methods the pages need, by what calls them:
 *  - sendTransaction: `Connection.sendRawTransaction` (maker-paid transactions,
 *    and wallets without their own sign-and-send);
 *  - getSignatureStatuses, getTransaction: confirming a send
 *    (`confirmAndVerify` in pages/public/src/dc-mint/solanaUtils.js);
 *  - getLatestBlockhash: the wallet adapter, for a legacy transaction without one;
 *  - getBalance, getTokenAccountsByOwner: the connected wallet's SOL, HNT and DC
 *    (`getParsedTokenAccountsByOwner` sends the latter).
 * Each `valid` takes the params array; extra positional params are refused.
 */
export const METHODS = {
  sendTransaction: {
    send: true,
    valid: ([tx, config, ...rest]) =>
      rest.length === 0 &&
      typeof tx === "string" &&
      tx.length > 0 &&
      tx.length <= MAX_ENCODED_TX_CHARS &&
      isOptionalConfig(config),
  },
  getSignatureStatuses: {
    valid: ([signatures, config, ...rest]) =>
      rest.length === 0 &&
      Array.isArray(signatures) &&
      signatures.length >= 1 &&
      signatures.length <= MAX_SIGNATURES &&
      signatures.every(isSignature) &&
      isOptionalConfig(config),
  },
  getTransaction: {
    valid: ([signature, config, ...rest]) =>
      rest.length === 0 && isSignature(signature) && isOptionalConfig(config),
  },
  getLatestBlockhash: {
    valid: ([config, ...rest]) => rest.length === 0 && isOptionalConfig(config),
  },
  getBalance: {
    valid: ([pubkey, config, ...rest]) => rest.length === 0 && isPubkey(pubkey) && isOptionalConfig(config),
  },
  getTokenAccountsByOwner: {
    valid: ([owner, filter, config, ...rest]) =>
      rest.length === 0 && isPubkey(owner) && isMintFilter(filter) && isOptionalConfig(config),
  },
};

const isValidId = (id) =>
  id === null || (typeof id === "number" && Number.isFinite(id)) || (typeof id === "string" && id.length <= 64);

/**
 * Check one request body. Returns `{ id, method, params, send }` or
 * `{ error: { status, code, message }, id }`.
 */
export function parseRpcRequest(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { id: null, error: { status: 400, code: -32700, message: "Parse error" } };
  }
  if (!isPlainObject(body)) {
    // Arrays are JSON-RPC batches, which this relay doesn't take.
    return { id: null, error: { status: 400, code: -32600, message: "One JSON-RPC request per call; batches are not accepted" } };
  }
  const id = body.id === undefined ? null : body.id;
  if (body.jsonrpc !== "2.0" || !isValidId(id) || typeof body.method !== "string") {
    return { id: null, error: { status: 400, code: -32600, message: "Invalid request" } };
  }
  const spec = Object.hasOwn(METHODS, body.method) ? METHODS[body.method] : null;
  if (!spec) {
    return { id, error: { status: 400, code: -32601, message: `Method not available: ${body.method.slice(0, 64)}` } };
  }
  const params = body.params === undefined ? [] : body.params;
  if (!Array.isArray(params) || !spec.valid(params)) {
    return { id, error: { status: 400, code: -32602, message: `Invalid params for ${body.method}` } };
  }
  return { id, method: body.method, params, send: spec.send === true };
}

function corsHeadersFor(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    // web3.js adds `solana-client` to every request.
    "Access-Control-Allow-Headers": "Content-Type, solana-client",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function rpcError(id, status, code, message, origin) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...(origin ? corsHeadersFor(origin) : { Vary: "Origin" }),
    },
  });
}

/** Rate Limiting binding check; fails open (missing binding or an error). */
async function underLimit(limiter, key) {
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({ key });
    return success;
  } catch {
    return true;
  }
}

export function handleSolanaRpcPreflight(request) {
  const origin = request.headers.get("Origin");
  if (!isAllowedOrigin(origin)) return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  return new Response(null, { status: 204, headers: corsHeadersFor(origin) });
}

export async function handleSolanaRpc(request, env) {
  const origin = request.headers.get("Origin");
  if (!isAllowedOrigin(origin)) {
    return rpcError(null, 403, -32600, "This relay serves heliumtools.org only", null);
  }

  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return rpcError(null, 413, -32600, "Request too large", origin);
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return rpcError(null, 413, -32600, "Request too large", origin);
  }

  const parsed = parseRpcRequest(text);
  if (parsed.error) {
    const { status, code, message } = parsed.error;
    return rpcError(parsed.id, status, code, message, origin);
  }
  const { id, method, params, send } = parsed;

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const limiter = send ? env.SOLANA_RPC_SEND_LIMIT : env.SOLANA_RPC_READ_LIMIT;
  if (!(await underLimit(limiter, ip))) {
    return rpcError(id, 429, -32005, "Too many requests. Please try again shortly.", origin);
  }

  if (!env.SOLANA_RPC_URL) {
    return rpcError(id, 503, -32603, "Solana RPC is not configured", origin);
  }

  let upstream;
  try {
    upstream = await fetch(env.SOLANA_RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    // err.message can carry the upstream URL (and its key): log the name only.
    console.warn(JSON.stringify({ event: "solana_rpc_upstream_error", method, error: err?.name || "Error" }));
    return rpcError(id, 502, -32603, "Solana RPC unavailable", origin);
  }

  if (!upstream.ok) {
    console.warn(JSON.stringify({ event: "solana_rpc_upstream_status", method, status: upstream.status }));
    // Pass a provider 429 through as one, so web3.js backs off and retries.
    return upstream.status === 429
      ? rpcError(id, 429, -32005, "Solana RPC is busy. Please try again shortly.", origin)
      : rpcError(id, 502, -32603, "Solana RPC unavailable", origin);
  }

  return new Response(await upstream.text(), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeadersFor(origin),
    },
  });
}

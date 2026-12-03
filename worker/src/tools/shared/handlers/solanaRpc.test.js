import test from "node:test";
import assert from "node:assert/strict";
import { handleSharedRequest } from "../index.js";
import { isAllowedOrigin, parseRpcRequest } from "./solanaRpc.js";

const RPC_URL = "https://rpc.example/?api-key=SECRET-KEY";
const ORIGIN = "https://heliumtools.org";
const SIG = "5".repeat(87);
const PUBKEY = "9".repeat(44);

/** A limiter that allows `n` calls, recording each key. */
const limiter = (n = Infinity) => {
  const keys = [];
  return { keys, limit: async ({ key }) => (keys.push(key), { success: keys.length <= n }) };
};

const envWith = (over = {}) => ({
  SOLANA_RPC_URL: RPC_URL,
  SOLANA_RPC_READ_LIMIT: limiter(),
  SOLANA_RPC_SEND_LIMIT: limiter(),
  ...over,
});

const rpcRequest = (body, { origin = ORIGIN, method = "POST", ip = "203.0.113.7" } = {}) =>
  new Request("https://api.heliumtools.org/solana-rpc", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
      "CF-Connecting-IP": ip,
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });

const call = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });

/** Replace global fetch for one test; returns the recorded calls. */
function mockFetch(t, impl) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return impl(url, init);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

const okUpstream = (result) => async (_url, init) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(init.body).id, result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

// --- origins -----------------------------------------------------------------

test("only the site, its Pages previews and local dev are allowed origins", () => {
  for (const o of [
    "https://heliumtools.org",
    "https://www.heliumtools.org",
    "https://heliumtools.pages.dev",
    "https://abc123.heliumtools.pages.dev",
    "http://localhost:5173",
    "http://127.0.0.1:4173",
  ]) {
    assert.equal(isAllowedOrigin(o), true, o);
  }
  for (const o of [
    null,
    "",
    "https://evil.example",
    "https://heliumtools.org.evil.example",
    "https://evilheliumtools.pages.dev",
    "https://other.pages.dev",
    "http://heliumtools.org",
    "https://localhost:5173",
  ]) {
    assert.equal(isAllowedOrigin(o), false, String(o));
  }
});

test("a request from another origin, or none, is refused before any RPC call", async (t) => {
  const calls = mockFetch(t, okUpstream(null));
  for (const origin of ["https://evil.example", null]) {
    const res = await handleSharedRequest(rpcRequest(call("getBalance", [PUBKEY]), { origin }), envWith());
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  }
  assert.equal(calls.length, 0);
});

test("preflight answers allowed origins with the web3.js header, and refuses others", async () => {
  const ok = await handleSharedRequest(rpcRequest(null, { method: "OPTIONS" }), envWith());
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.match(ok.headers.get("Access-Control-Allow-Headers"), /solana-client/);

  const bad = await handleSharedRequest(rpcRequest(null, { method: "OPTIONS", origin: "https://evil.example" }), envWith());
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get("Access-Control-Allow-Origin"), null);
});

// --- request checks ----------------------------------------------------------

test("each method the pages call is accepted in the shape web3.js sends it", () => {
  const valid = [
    call("sendTransaction", ["AQID", { encoding: "base64", skipPreflight: true }]),
    call("getSignatureStatuses", [[SIG]]),
    call("getSignatureStatuses", [[SIG], { searchTransactionHistory: false }]),
    call("getTransaction", [SIG, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]),
    call("getLatestBlockhash", [{ commitment: "confirmed" }]),
    call("getLatestBlockhash", []),
    call("getBalance", [PUBKEY, { commitment: "confirmed" }]),
    call("getTokenAccountsByOwner", [PUBKEY, { mint: PUBKEY }, { encoding: "jsonParsed", commitment: "confirmed" }]),
  ];
  for (const body of valid) {
    const parsed = parseRpcRequest(JSON.stringify(body));
    assert.equal(parsed.error, undefined, `${body.method}: ${JSON.stringify(parsed.error)}`);
    assert.equal(parsed.send, body.method === "sendTransaction");
  }
});

test("batches, other methods and off-shape params are refused", () => {
  const cases = [
    ["not json", -32700],
    [JSON.stringify([call("getBalance", [PUBKEY])]), -32600],
    [JSON.stringify({ id: 1, method: "getBalance", params: [PUBKEY] }), -32600],
    [JSON.stringify(call("getProgramAccounts", [PUBKEY])), -32601],
    [JSON.stringify(call("requestAirdrop", [PUBKEY, 1])), -32601],
    [JSON.stringify(call("toString", [])), -32601],
    [JSON.stringify(call("getBalance", ["not-a-key"])), -32602],
    [JSON.stringify(call("getBalance", [PUBKEY, {}, "extra"])), -32602],
    [JSON.stringify(call("getTokenAccountsByOwner", [PUBKEY, { programId: PUBKEY }])), -32602],
    [JSON.stringify(call("getTokenAccountsByOwner", [PUBKEY, { mint: PUBKEY, programId: PUBKEY }])), -32602],
    [JSON.stringify(call("getSignatureStatuses", [Array(17).fill(SIG)])), -32602],
    [JSON.stringify(call("getSignatureStatuses", [[]])), -32602],
    [JSON.stringify(call("sendTransaction", ["A".repeat(2049)])), -32602],
    [JSON.stringify(call("getTransaction", [SIG], { nested: true })), -32600],
  ];
  for (const [text, code] of cases) {
    const parsed = parseRpcRequest(text);
    assert.equal(parsed.error?.code, code, text.slice(0, 80));
  }
});

test("an oversized body is refused without reading it into an RPC call", async (t) => {
  const calls = mockFetch(t, okUpstream(null));
  const res = await handleSharedRequest(
    rpcRequest(call("getBalance", [PUBKEY, { pad: "x".repeat(9000) }])),
    envWith(),
  );
  assert.equal(res.status, 413);
  assert.equal(calls.length, 0);
});

// --- relaying ----------------------------------------------------------------

test("a valid call is rebuilt and sent to SOLANA_RPC_URL, and the answer relayed", async (t) => {
  const calls = mockFetch(t, okUpstream({ value: 42 }));
  const env = envWith();
  const res = await handleSharedRequest(
    rpcRequest({ ...call("getBalance", [PUBKEY], "abc"), extra: "dropped" }),
    env,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { jsonrpc: "2.0", id: "abc", result: { value: 42 } });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, RPC_URL);
  assert.deepEqual(JSON.parse(calls[0].init.body), { jsonrpc: "2.0", id: "abc", method: "getBalance", params: [PUBKEY] });
  assert.deepEqual(env.SOLANA_RPC_READ_LIMIT.keys, ["203.0.113.7"]);
  assert.deepEqual(env.SOLANA_RPC_SEND_LIMIT.keys, []);
});

test("sends count against the send limit, reads against the read limit", async (t) => {
  mockFetch(t, okUpstream("sig"));
  const env = envWith({ SOLANA_RPC_SEND_LIMIT: limiter(1) });

  const first = await handleSharedRequest(rpcRequest(call("sendTransaction", ["AQID", { encoding: "base64" }])), env);
  assert.equal(first.status, 200);
  const second = await handleSharedRequest(rpcRequest(call("sendTransaction", ["AQID", { encoding: "base64" }])), env);
  assert.equal(second.status, 429);
  assert.equal((await second.json()).error.code, -32005);

  // Reads still go through while sends are limited.
  const read = await handleSharedRequest(rpcRequest(call("getSignatureStatuses", [[SIG]])), env);
  assert.equal(read.status, 200);
});

test("an upstream failure never reveals the RPC URL", async (t) => {
  mockFetch(t, async () => {
    throw new TypeError(`fetch failed for ${RPC_URL}`);
  });
  const res = await handleSharedRequest(rpcRequest(call("getBalance", [PUBKEY])), envWith());
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.doesNotMatch(text, /SECRET-KEY|rpc\.example/);
});

test("a provider 429 reaches the browser as a 429, other upstream errors as a 502", async (t) => {
  let status = 429;
  mockFetch(t, async () => new Response(`limited ${RPC_URL}`, { status }));
  const limited = await handleSharedRequest(rpcRequest(call("getBalance", [PUBKEY])), envWith());
  assert.equal(limited.status, 429);
  assert.doesNotMatch(await limited.text(), /SECRET-KEY/);

  status = 500;
  const failed = await handleSharedRequest(rpcRequest(call("getBalance", [PUBKEY])), envWith());
  assert.equal(failed.status, 502);
});

test("a missing SOLANA_RPC_URL is a 503, not a crash", async (t) => {
  const calls = mockFetch(t, okUpstream(null));
  const res = await handleSharedRequest(rpcRequest(call("getBalance", [PUBKEY])), envWith({ SOLANA_RPC_URL: undefined }));
  assert.equal(res.status, 503);
  assert.equal(calls.length, 0);
});

test("other HTTP methods on the relay path are refused", async () => {
  const res = await handleSharedRequest(
    new Request("https://api.heliumtools.org/solana-rpc", { method: "GET", headers: { Origin: ORIGIN } }),
    envWith(),
  );
  assert.equal(res.status, 405);
});

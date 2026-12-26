import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

// The handler's services reach Solana, the reward oracles and the Entity API;
// these tests replace them at the module boundary and keep KV in memory. No
// transaction is built or sent.
let pendingRewards;
let claimToken;
mock.module("../../../lib/helium-solana.js", { exports: { MAX_HOTSPOT_ENTITY_KEY_LEN: 500 } });
mock.module("../services/rateLimit.js", { exports: { checkIpRateLimit: async () => null } });
mock.module("../services/entity.js", {
  exports: {
    resolveEntityKey: async () => ({ assetId: "asset", owner: "owner", keyToAssetKey: "kta", network: "iot", name: "Test Hotspot" }),
  },
});
mock.module("../services/oracle.js", { exports: { getPendingRewards: async () => pendingRewards } });
mock.module("../services/transaction.js", {
  exports: { claimRewardsForToken: (_env, tokenKey) => claimToken(tokenKey) },
});
mock.method(console, "log", () => {}); // the structured claim event
const { handleClaim } = await import("./claim.js");

const ENTITY_KEY = "11111111111111111111111111111111111111111111";
const today = new Date().toISOString().slice(0, 10);
const COOLDOWN_KEY = `claim:hotspot:${ENTITY_KEY}`;
const DAILY_KEY = `claims:daily:${today}`;
const INITS_KEY = `claims:inits:${today}`;
const KV_429 = "KV PUT failed: 429 Too Many Requests";
const reward = (label) => ({ claimable: true, pending: "100", label, oracleRewards: [], destination: null, recipientExists: true });
const needsSetup = (label) => ({ ...reward(label), recipientExists: false });
const sent = (tokenKey) => ({ token: tokenKey.toUpperCase(), decimals: 6, txSignature: `sig-${tokenKey}` });
const signatures = (claims) => claims.map((c) => c.txSignature);
const claimRequest = () => new Request("https://worker.test/claim", { method: "POST", body: JSON.stringify({ entityKey: ENTITY_KEY }) });
let env;
let waited;
const ctx = { waitUntil: (promise) => waited.push(promise) };
const storedCooldown = () => JSON.parse(env.KV.store.get(COOLDOWN_KEY));

// The handler waits out KV's same-key write gap with setTimeout. The tests run
// on a mocked clock, and `settled` ticks it until the claim answers.
async function settled(pending) {
  let done = false;
  pending.finally(() => { done = true; });
  for (let i = 0; !done && i < 50; i++) {
    await new Promise(setImmediate);
    mock.timers.tick(1000);
  }
  return pending;
}
const claim = () => settled(handleClaim(claimRequest(), env, ctx));

/** KV.put throws when refuses(key, n) is true; n counts the puts to that key, from 1. Mutes the handler's error log. */
function refusePuts(t, refuses, message = KV_429) {
  t.mock.method(console, "error", () => {});
  const { put } = env.KV;
  const puts = new Map();
  env.KV.put = async (key, value) => {
    const n = (puts.get(key) ?? 0) + 1;
    puts.set(key, n);
    if (refuses(key, n)) throw new Error(message);
    return put(key, value);
  };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const store = new Map();
  env = {
    HOTSPOT_CLAIM_PAYER_WALLET_PRIVATE_KEY: "test-payer",
    KV: { store, get: async (key) => store.get(key) ?? null, put: async (key, value) => { store.set(key, value); } },
  };
  waited = [];
  pendingRewards = { hnt: reward("HNT"), iot: reward("IOT") };
  claimToken = async (tokenKey) => sent(tokenKey);
});
afterEach(() => mock.timers.reset());

test("the claim runs under waitUntil, so a client disconnect can't cut it short", async () => {
  const response = await claim();
  assert.equal(waited.length, 1);
  assert.equal(await waited[0], response);
  assert.equal((await response.json()).success, true);
});

test("the cooldown and daily count are recorded once the first token is broadcast", async () => {
  const secondStarted = Promise.withResolvers();
  const second = Promise.withResolvers();
  claimToken = (tokenKey) => {
    if (tokenKey === "hnt") return Promise.resolve(sent(tokenKey));
    secondStarted.resolve();
    return second.promise;
  };
  const pending = handleClaim(claimRequest(), env, ctx);
  await secondStarted.promise;
  // A request cut off here, between tokens, has already started the cooldown.
  const early = storedCooldown();
  assert.deepEqual(signatures(early.claims), ["sig-hnt"]);
  assert.equal(env.KV.store.get(DAILY_KEY), "1");
  second.resolve(sent("iot"));
  assert.equal((await (await settled(pending)).json()).success, true);
  const final = storedCooldown();
  assert.deepEqual(signatures(final.claims), ["sig-hnt", "sig-iot"]);
  assert.equal(final.claimedAt, early.claimedAt);
  assert.equal(env.KV.store.get(DAILY_KEY), "1");
});

test("a later token refused at once still answers with the sent claim", async () => {
  // Workers KV refuses a second write to one key within a second.
  const lastWrite = new Map();
  const { put } = env.KV;
  env.KV.put = async (key, value) => {
    const now = Date.now();
    if (now - (lastWrite.get(key) ?? -Infinity) < 1000) throw new Error(KV_429);
    lastWrite.set(key, now);
    return put(key, value);
  };
  // HNT needs its recipient set up, and today's setup budget is spent.
  pendingRewards = { iot: reward("IOT"), hnt: needsSetup("HNT") };
  env.KV.store.set(INITS_KEY, "1");
  const response = await claim();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.claims[0].txSignature, "sig-iot");
  assert.match(body.claims[1].error, /initialization limit/);
  assert.equal(storedCooldown().claims.length, 2);
});

test("a failed results refresh doesn't turn a sent claim into an error", async (t) => {
  refusePuts(t, (key, n) => key === COOLDOWN_KEY && n > 1);
  const response = await claim();
  assert.equal(response.status, 200);
  assert.deepEqual(signatures((await response.json()).claims), ["sig-hnt", "sig-iot"]);
  // The cooldown from the first broadcast stands, with the results it had.
  assert.deepEqual(signatures(storedCooldown().claims), ["sig-hnt"]);
  assert.equal(env.KV.store.get(DAILY_KEY), "1");
});

test("a cooldown write that fails is retried with the next token, and stops nothing", async (t) => {
  refusePuts(t, (key, n) => key === COOLDOWN_KEY && n === 1, "KV PUT failed: 500");
  const response = await claim();
  assert.equal(response.status, 200);
  assert.deepEqual(signatures((await response.json()).claims), ["sig-hnt", "sig-iot"]);
  assert.deepEqual(signatures(storedCooldown().claims), ["sig-hnt", "sig-iot"]);
  assert.equal(env.KV.store.get(DAILY_KEY), "1");
});

test("a daily count that can't be written keeps the cooldown and the response", async (t) => {
  refusePuts(t, (key) => key === DAILY_KEY);
  const response = await claim();
  assert.equal(response.status, 200);
  assert.deepEqual(signatures((await response.json()).claims), ["sig-hnt", "sig-iot"]);
  assert.equal(env.KV.store.has(COOLDOWN_KEY), true);
});

test("a setup count that can't be written still reports the token as sent", async (t) => {
  refusePuts(t, (key) => key === INITS_KEY);
  pendingRewards = { hnt: needsSetup("HNT"), iot: needsSetup("IOT") };
  const response = await claim();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.claims[0].txSignature, "sig-hnt");
  // The request still holds itself to the budget the count would have shown.
  assert.match(body.claims[1].error, /initialization limit/);
  assert.equal(storedCooldown().claims[0].txSignature, "sig-hnt");
  assert.equal(env.KV.store.has(INITS_KEY), false);
});

test("a setup count that fails is written once the loop ends", async (t) => {
  refusePuts(t, (key, n) => key === INITS_KEY && n === 1);
  pendingRewards = { hnt: needsSetup("HNT"), iot: reward("IOT") };
  const response = await claim();
  assert.deepEqual(signatures((await response.json()).claims), ["sig-hnt", "sig-iot"]);
  assert.equal(env.KV.store.get(INITS_KEY), "1");
});

test("a claim where every token fails records nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  claimToken = async () => { throw new Error("oracle unavailable"); };
  const body = await (await claim()).json();
  assert.equal(body.success, false);
  assert.equal(env.KV.store.has(COOLDOWN_KEY), false);
  assert.equal(env.KV.store.has(DAILY_KEY), false);
});

test("a recorded claim blocks the next one for the cooldown", async () => {
  await claim();
  const again = await claim();
  assert.equal(again.status, 429);
  assert.equal((await again.json()).type, "hotspot");
});

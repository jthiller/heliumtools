import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { HNT_MINT } from "../../lib/helium-solana.js";
import { HntPriceHub } from "./hub.js";

// With no SOLANA_RPC_URL a snapshot is spot-only, so the stubbed quote is all
// that decides whether the price changed.
let price;
const realFetch = globalThis.fetch;
const realError = console.error;
beforeEach(() => {
  price = 1;
  globalThis.fetch = async () => Response.json({ [HNT_MINT.toBase58()]: { usdPrice: price } });
  console.error = () => {};
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

/** What outlives hibernation: storage, the alarm, the attached sockets, and KV. */
function world() {
  const stored = new Map();
  const kv = new Map();
  let alarm = null;
  const sockets = [];
  const state = {
    getWebSockets: () => sockets,
    storage: {
      get: async (k) => stored.get(k),
      put: async (k, v) => void stored.set(k, v),
      delete: async (k) => stored.delete(k),
      getAlarm: async () => alarm,
      setAlarm: async (at) => void (alarm = at),
    },
  };
  const env = {
    KV: { get: async (k) => kv.get(k) && JSON.parse(kv.get(k)), put: async (k, v) => void kv.set(k, v) },
  };
  const connect = async (hub) => {
    const got = [];
    sockets.push({ send: (json) => got.push(JSON.parse(json).spot.usd) });
    const replay = await hub.replaySnapshotJson(); // as handleWebSocket does
    if (replay) sockets.at(-1).send(replay);
    return got;
  };
  return { wake: () => new HntPriceHub(state, env), connect, sockets, stored, kv };
}

test("an unchanged price is sent once, however often the hub hibernates between ticks", async () => {
  const w = world();
  const got = await w.connect(w.wake());
  for (let tick = 0; tick < 3; tick++) await w.wake().alarm();
  assert.deepEqual(got, [1]);
  price = 2;
  for (let tick = 0; tick < 3; tick++) await w.wake().alarm();
  assert.deepEqual(got, [1, 2]);
});

test("the first client's replay counts as sent", async () => {
  const w = world();
  await w.connect(w.wake());
  await w.wake().alarm(); // fills KV
  w.sockets.length = 0;
  await w.wake().alarm(); // teardown
  assert.equal(w.stored.size, 0);

  const got = await w.connect(w.wake());
  await w.wake().alarm();
  assert.deepEqual(got, [1]);
});

test("a client that joins later gets the last broadcast, not an older price from KV", async () => {
  const w = world();
  await w.connect(w.wake());
  await w.wake().alarm();
  price = 2;
  await w.wake().alarm();
  w.kv.set("hntprice:snap", JSON.stringify({ spot: { usd: 1 } })); // a stale KV read

  const late = await w.connect(w.wake());
  await w.wake().alarm();
  assert.deepEqual(late, [2]);
});

test("a price from KV that only the newcomer was sent still reaches the others", async () => {
  const w = world();
  const first = await w.connect(w.wake()); // KV is cold: nothing to send
  w.kv.set("hntprice:snap", JSON.stringify({ spot: { usd: 1 } })); // e.g. written by /instant
  await w.connect(w.wake());
  await w.wake().alarm();
  assert.deepEqual(first, [1]);
});

test("a /sse request from a Worker still on the old code is told to try again", async () => {
  const res = await world().wake().fetch(new Request("https://hub/sse"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(await res.text(), "retry: 3000\n\n");
});

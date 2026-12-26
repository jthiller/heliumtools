import assert from "node:assert/strict";
import { mock, test } from "node:test";

const MAC = "647FDAFFFE02E8A7";
let respond; // what the next packets request gets
let stream; // the open stream
mock.module("../lib/multiGatewayApi.js", {
  namedExports: {
    fetchGatewayPackets: () => respond(),
    createEventSource: () => (stream = { close() {}, readyState: 1 }),
  },
});
mock.module("./packetCache.js", {
  namedExports: {
    hydrateCache: async () => {},
    readPackets: async () => [],
    writePackets: async () => {},
  },
});

const sent = [];
globalThis.self = { postMessage: (m) => sent.push(m) };
await import("./packetWorker.js");

const ask = async (type) => {
  const requestId = Math.random();
  await self.onmessage({ data: { type, mac: MAC, requestId } });
  return sent.find((m) => m.requestId === requestId);
};
const uplink = (dev_addr, fcnt) => ({
  type: "uplink", frame_type: "UnconfirmedUp", dev_addr, fcnt, rssi: -90, snr: 5, timestamp: 1000 + fcnt,
});
/** The track a live packet of this device ends up in, or undefined. */
const liveTrack = (dev_addr, fcnt) => {
  sent.length = 0;
  stream.onmessage({ data: JSON.stringify({ type: "uplink", mac: MAC, metadata: uplink(dev_addr, fcnt) }) });
  return sent.find((m) => m.type === "subscribed_packet")?.packet._trackId;
};

test("a failed refresh changes nothing: live packets keep joining the tracks on screen", async () => {
  respond = async () => [uplink("48000001", 1), uplink("48000002", 1)];
  await self.onmessage({ data: { type: "connect_sse" } });
  const first = await ask("subscribe_packets");
  const before = first.packets.find((p) => p.dev_addr === "48000002")._trackId;

  respond = async () => { throw new Error("offline"); };
  assert.equal((await ask("refresh_packets")).batch, null);
  assert.equal(liveTrack("48000002", 2), before);
});

test("a refresh brings the new batch, and no track id is used for another device", async () => {
  respond = async () => [uplink("48000001", 1), uplink("48000002", 1)];
  const first = await ask("subscribe_packets");
  const used = new Set(first.packets.map((p) => p._trackId));

  respond = async () => [uplink("48000003", 7), uplink("48000004", 7)];
  const { batch } = await ask("refresh_packets");
  assert.deepEqual(batch.packets.map((p) => p.dev_addr), ["48000003", "48000004"]);
  assert.ok(batch.packets.every((p) => p._new === false && !used.has(p._trackId)));
  assert.equal(liveTrack("48000004", 8), batch.packets[1]._trackId);
});

test("a gateway closed or reopened during a refresh is left alone", async () => {
  respond = async () => [uplink("48000001", 1)];
  await ask("subscribe_packets");

  let settle;
  respond = () => new Promise((resolve) => { settle = resolve; });
  const refresh = ask("refresh_packets");
  respond = async () => [uplink("48000005", 1)];
  const reopened = await ask("subscribe_packets");
  settle([uplink("48000001", 2)]);
  assert.equal((await refresh).batch, null);
  assert.equal(liveTrack("48000005", 2), reopened.packets[0]._trackId);

  await ask("unsubscribe_packets");
  assert.equal((await ask("refresh_packets")).batch, null);
});

test("after disconnect_sse the old stream delivers nothing and nothing reopens it", async () => {
  const old = stream;
  await self.onmessage({ data: { type: "disconnect_sse" } });
  assert.equal(old.onmessage, null);
  assert.equal(stream, old);
  await self.onmessage({ data: { type: "connect_sse" } });
  assert.notEqual(stream, old);
  await self.onmessage({ data: { type: "disconnect_sse" } }); // lets the test process end
});

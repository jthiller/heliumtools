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

/** Close the stream as the page does when it pauses, then open it again. */
const pauseAndReturn = async () => {
  await self.onmessage({ data: { type: "disconnect_sse" } });
  sent.length = 0;
  await self.onmessage({ data: { type: "reconnect_sse" } });
};
/** Let the catch-up's fetch and what follows it finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const missed = () => sent.filter((m) => m.type === "missed_packets");

test("after a pause only the packets the page doesn't have are added, on the tracks it shows", async () => {
  respond = async () => [uplink("48000001", 1), uplink("48000002", 1)];
  await self.onmessage({ data: { type: "connect_sse" } });
  const first = await ask("subscribe_packets");
  const trackOf = Object.fromEntries(first.packets.map((p) => [p.dev_addr, p._trackId]));
  assert.equal(liveTrack("48000002", 2), trackOf["48000002"]);

  // The backfill overlaps what the page has, and holds two packets it missed.
  respond = async () => [uplink("48000002", 1), uplink("48000002", 2), uplink("48000002", 3), uplink("48000001", 4)];
  await pauseAndReturn();
  await settled();
  const [event, ...more] = missed();
  assert.equal(more.length, 0);
  assert.deepEqual(event.packets.map((p) => [p.dev_addr, p.fcnt]), [["48000002", 3], ["48000001", 4]]);
  assert.deepEqual(event.packets.map((p) => p._trackId), [trackOf["48000002"], trackOf["48000001"]]);
  assert.ok(event.packets.every((p) => p._new === false));
  assert.deepEqual(event.tracks.map((t) => t.id).sort(), Object.values(trackOf).sort());
  assert.equal(liveTrack("48000002", 4), trackOf["48000002"]);
});

test("live packets wait for the missed ones, and come once", async () => {
  respond = async () => [uplink("48000001", 1)];
  const first = await ask("subscribe_packets");
  const track = first.packets[0]._trackId;

  let settle;
  respond = () => new Promise((resolve) => { settle = resolve; });
  await pauseAndReturn();
  const live = (fcnt) => stream.onmessage({ data: JSON.stringify({ type: "uplink", mac: MAC, metadata: uplink("48000001", fcnt) }) });
  live(3);
  live(4);
  assert.deepEqual(sent.filter((m) => m.type === "subscribed_packet"), []);
  settle([uplink("48000001", 1), uplink("48000001", 2), uplink("48000001", 3)]);
  await settled();
  const [event] = missed();
  assert.deepEqual(event.packets.map((p) => p.fcnt), [2, 3, 4]);
  assert.ok(event.packets.every((p) => p._trackId === track));
  assert.equal(liveTrack("48000001", 5), track);
});

test("a failed fetch after a pause changes nothing: live packets keep joining the tracks on screen", async () => {
  respond = async () => [uplink("48000001", 1), uplink("48000002", 1)];
  const first = await ask("subscribe_packets");
  const before = first.packets.find((p) => p.dev_addr === "48000002")._trackId;

  respond = async () => { throw new Error("offline"); };
  await pauseAndReturn();
  await settled();
  assert.deepEqual(missed(), []);
  assert.equal(liveTrack("48000002", 2), before);
});

test("a gateway closed or reopened during the catch-up starts from its own load", async () => {
  respond = async () => [uplink("48000001", 1)];
  await ask("subscribe_packets");

  let settle;
  respond = () => new Promise((resolve) => { settle = resolve; });
  await pauseAndReturn();
  respond = async () => [uplink("48000005", 1)];
  const reopened = await ask("subscribe_packets");
  settle([uplink("48000001", 2)]);
  await settled();
  assert.deepEqual(missed(), []);
  assert.equal(liveTrack("48000005", 2), reopened.packets[0]._trackId);

  await ask("unsubscribe_packets");
  await pauseAndReturn();
  await settled();
  assert.deepEqual(missed(), []);
});

test("a gateway whose first load is still under way is not caught up", async () => {
  let settle;
  let asked = 0;
  respond = () => { asked++; return new Promise((resolve) => { settle = resolve; }); };
  const loading = ask("subscribe_packets");
  await settled();
  await pauseAndReturn();
  await settled();
  assert.equal(asked, 1);
  settle([uplink("48000001", 1)]);
  assert.equal((await loading).packets.length, 1);
  await ask("unsubscribe_packets");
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

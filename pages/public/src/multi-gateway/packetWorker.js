// Web Worker that owns the multi-gateway tool's entire ingest pipeline:
// the SSE EventSource, the per-mac LoRaWAN segmenters, and (phase 3) an
// IndexedDB cache of recent packets. Pulling all of this off the main
// thread means a backgrounded tab still absorbs SSE; segmentation never
// jams the UI; and reload hydrates from IDB before the network fetch lands.

import { createSegmenter, ingest, ingestBatch, listTracks } from "./segmentation.js";
import { fetchGatewayPackets, createEventSource } from "../lib/multiGatewayApi.js";
import { hydrateCache, writePackets, readPackets } from "./packetCache.js";

const segmenters = new Map();      // mac -> segmenter state, only for subscribed macs
const subscribedMacs = new Set();  // chart-active macs we ingest into
// mac -> timestamp of the newest packet the page has been given. The catch-up
// after a pause adds only what is newer.
const newestTs = new Map();
// mac -> live packets held back while the packets missed during a pause are
// fetched, so the page gets those before the ones that follow them.
const held = new Map();
// macs whose first load has finished. Only these are caught up after a pause:
// a load still under way brings the missed packets itself.
const loaded = new Set();
// Set when the page closes the stream. The next stream then starts by catching
// up the macs that are still open.
let catchUpOnOpen = false;
let eventSource = null;
let sseStatus = "disconnected";

function summarizeTrack(t) {
  return {
    id: t.id,
    devAddr: t.devAddr,
    netId: t.netId,
    count: t.count,
    firstTs: t.firstTs,
    lastTs: t.lastTs,
    rssiMean: t.rssiMean,
  };
}

function summariesFor(mac) {
  const seg = segmenters.get(mac);
  return seg ? listTracks(seg).map(summarizeTrack) : [];
}

function getOrCreateSegmenter(mac) {
  let seg = segmenters.get(mac);
  if (!seg) {
    seg = createSegmenter();
    segmenters.set(mac, seg);
  }
  return seg;
}

function noteNewest(mac, packets) {
  let newest = newestTs.get(mac) ?? -Infinity;
  for (const p of packets) if (p.timestamp > newest) newest = p.timestamp;
  newestTs.set(mac, newest);
}

// Tells a held live packet from its own copy in a batch. Joins and downlinks
// have no dev_addr or fcnt, and the segmenter doesn't dedupe them.
function packetKey(p) {
  return `${p.frame_type ?? ""}:${p.dev_addr ?? ""}:${p.fcnt ?? ""}:${p.timestamp}:${p.frequency ?? ""}`;
}

// Segment one live packet. Returns it tagged, or null for a duplicate.
function ingestLive(mac, metadata) {
  const packet = { ...metadata, _new: true };
  const result = ingest(getOrCreateSegmenter(mac), packet);
  if (result.duplicate) return null;
  packet._trackId = result.trackId;
  return packet;
}

function broadcast(event) {
  self.postMessage(event); // requestId-less ⇒ broadcast on the client side
}

function setSseStatus(status) {
  if (sseStatus === status) return;
  sseStatus = status;
  broadcast({ type: "sse_status", status });
}

function handleSseMessage(data) {
  // The DO-backed WebSocket sends `{type:"sse_status", status:"unavailable"}`
  // while keeping the socket open — the DO retries upstreams in the
  // background and pushes a "connected" status frame when traffic resumes,
  // so we don't tear down our own socket here.
  if (data?.type === "sse_status") {
    if (data.status === "unavailable") {
      setSseStatus("unavailable");
      clearStaleTimer();
      return;
    }
    if (data.status === "connected") {
      setSseStatus("connected");
      clearStaleTimer();
      return;
    }
    return;
  }
  switch (data.type) {
    case "gateway_connect":
    case "gateway_disconnect":
      // Forward verbatim — main thread maintains the gateways[] list.
      broadcast(data);
      return;
    case "uplink":
    case "downlink": {
      broadcast({ type: data.type === "uplink" ? "sse_uplink" : "sse_downlink", mac: data.mac });
      if (!subscribedMacs.has(data.mac) || !data.metadata) return;
      const waiting = held.get(data.mac);
      if (waiting) {
        waiting.push(data.metadata);
        return;
      }
      const packet = ingestLive(data.mac, data.metadata);
      if (!packet) return;
      noteNewest(data.mac, [packet]);
      broadcast({
        type: "subscribed_packet",
        mac: data.mac,
        packet,
        tracks: summariesFor(data.mac),
      });
      writePackets(data.mac, [packet]).catch(() => {});
      return;
    }
  }
}

// Once EventSource enters CLOSED (server returned non-2xx, e.g. a CF gateway
// timeout) it stops auto-retrying. We rebuild manually after a short delay so
// status doesn't stick at "reconnecting" forever. Also covers the case where
// a transient blip keeps firing onerror without ever firing onopen — we
// schedule an unconditional rebuild as a safety net while still letting the
// EventSource's own retry win first.
const RECONNECT_AFTER_CLOSED_MS = 2000;
const STALE_RECONNECT_MS = 15000;
let staleTimer = null;

function clearStaleTimer() {
  if (staleTimer) {
    clearTimeout(staleTimer);
    staleTimer = null;
  }
}

function armStaleTimer() {
  clearStaleTimer();
  staleTimer = setTimeout(() => {
    // If we've been stuck in not-connected this long, the built-in retry
    // isn't going to recover. Rebuild from scratch.
    if (sseStatus !== "connected") reconnectSse();
  }, STALE_RECONNECT_MS);
}

function ensureSse() {
  if (eventSource) return;
  if (catchUpOnOpen) {
    catchUpOnOpen = false;
    // Before the socket exists, so no live packet can get ahead of the hold.
    for (const mac of loaded) catchUp(mac);
  }
  setSseStatus("connecting");
  armStaleTimer();
  const es = createEventSource();
  eventSource = es;
  es.onopen = () => {
    clearStaleTimer();
    setSseStatus("connected");
  };
  es.onerror = () => {
    setSseStatus("reconnecting");
    if (es.readyState === es.constructor.CLOSED) {
      // Auto-retry has given up. Schedule a manual rebuild.
      clearStaleTimer();
      setTimeout(() => {
        if (eventSource === es) reconnectSse();
      }, RECONNECT_AFTER_CLOSED_MS);
    } else {
      armStaleTimer();
    }
  };
  es.onmessage = (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    handleSseMessage(data);
  };
}

// Force a fresh SSE connection. Called from the page's visibility listener
// and from our own CLOSED/stale-retry recovery paths — EventSource's
// built-in auto-reconnect gives up once the server returns a non-2xx, and
// can also silently stall after a tab suspension on mobile.
function reconnectSse() {
  closeSse();
  ensureSse();
}

function closeSse() {
  clearStaleTimer();
  if (!eventSource) return;
  // A closing socket can still deliver what was already on its way.
  eventSource.onmessage = null;
  eventSource.close();
  eventSource = null;
}

// The page went away or stayed hidden. Nothing reopens the stream until the
// page asks: the stale timer is cleared, and the rebuild after CLOSED only runs
// for the current eventSource.
function disconnectSse() {
  closeSse();
  catchUpOnOpen = true;
  setSseStatus("disconnected");
}

async function subscribePackets(mac) {
  // Replace any stale state for this mac so a switch can't bleed across.
  // `own` is this call's segmenter. A newer subscribe for the mac (the page
  // reopening it mid-load; StrictMode does that on every dev mount) or an
  // unsubscribe replaces or removes it, and from then on this call is stale:
  // it leaves the mac's state alone and resolves empty, since nobody is
  // waiting on it any more.
  let own = createSegmenter();
  segmenters.set(mac, own);
  subscribedMacs.add(mac);
  newestTs.delete(mac);
  held.delete(mac);
  loaded.delete(mac);
  const stale = () => segmenters.get(mac) !== own;

  // Hydrate from IDB cache first so the chart can show something instant
  // while the network fetch is in flight. Cached packets are ingested into
  // the fresh segmenter, then we send a `cached` event with the result.
  const cached = await readPackets(mac).catch(() => []);
  if (stale()) return { packets: [], tracks: [] };
  if (cached.length > 0) {
    const kept = ingestBatch(own, cached.map((p) => ({ ...p, _new: false })));
    broadcast({ type: "cached_packets", mac, packets: kept, tracks: summariesFor(mac) });
  }

  let packets = [];
  try {
    packets = await fetchGatewayPackets(mac);
  } catch (err) {
    if (stale()) return { packets: [], tracks: [] };
    broadcast({ type: "subscribe_error", mac, message: err?.message ?? "fetch failed" });
    // The page drops the cached packets when the batch resolves, so drop
    // their tracks too: the replay can be any age, and its tracks would
    // otherwise rank the NetID colours and the Device list from packets that
    // are no longer shown.
    own = createSegmenter();
    segmenters.set(mac, own);
    loaded.add(mac);
    return { packets: [], tracks: [] };
  }
  if (stale()) return { packets: [], tracks: [] };

  // Reset segmenter again before the authoritative ingest so any SSE packet
  // delivered during the fetch window doesn't get mixed in.
  own = createSegmenter();
  segmenters.set(mac, own);
  const tagged = packets.map((p) => ({ ...p, _new: false }));
  const kept = ingestBatch(own, tagged);
  // The page replaces what it shows with this batch, live packets from the
  // fetch window included, so start over from it.
  newestTs.delete(mac);
  noteNewest(mac, kept);
  loaded.add(mac);
  writePackets(mac, kept).catch(() => {});
  return { packets: kept, tracks: summariesFor(mac) };
}

// Load what an open gateway missed while the stream was closed, and hand it to
// the page as one `missed_packets` broadcast. Nothing is replaced: the page
// keeps the packets it has collected, the segmenter keeps its tracks (so a
// Device filter still names the same device), and only packets newer than the
// newest one already given go out. The backfill is the gateway's last 200
// packets, so after a long pause, or a shorter one on a busy gateway, a gap
// stays between the two.
//
// Live packets that arrive during the fetch are held back and follow the batch,
// because the segmenter needs each device's packets in order. When the fetch
// fails they are all that goes out. If the mac is closed or reopened meanwhile,
// nothing goes out: its new load starts from scratch.
async function catchUp(mac) {
  const seg = segmenters.get(mac);
  if (!seg || held.has(mac)) return;
  const since = newestTs.get(mac) ?? -Infinity;
  const waiting = [];
  held.set(mac, waiting);
  let batch = [];
  try {
    batch = await fetchGatewayPackets(mac);
  } catch {
    // Keep what's there. The held packets below still go out.
  }
  // A subscribe or unsubscribe drops `held`, and starts the mac over.
  if (segmenters.get(mac) !== seg || held.get(mac) !== waiting) return;
  held.delete(mac);

  const missed = batch.filter((p) => p.timestamp > since).map((p) => ({ ...p, _new: false }));
  const added = ingestBatch(seg, missed);
  const inBatch = new Set(missed.map(packetKey));
  for (const metadata of waiting) {
    if (inBatch.has(packetKey(metadata))) continue;
    const packet = ingestLive(mac, metadata);
    if (packet) added.push(packet);
  }
  if (added.length === 0) return;
  noteNewest(mac, added);
  broadcast({ type: "missed_packets", mac, packets: added, tracks: summariesFor(mac) });
  writePackets(mac, added).catch(() => {});
}

function unsubscribePackets(mac) {
  subscribedMacs.delete(mac);
  segmenters.delete(mac);
  newestTs.delete(mac);
  held.delete(mac);
  loaded.delete(mac);
}

self.onmessage = async (e) => {
  const msg = e.data;
  switch (msg.type) {
    case "connect_sse":
      ensureSse();
      break;
    case "subscribe_packets": {
      const result = await subscribePackets(msg.mac);
      self.postMessage({
        type: "subscribe_packets_done",
        requestId: msg.requestId,
        mac: msg.mac,
        packets: result.packets,
        tracks: result.tracks,
      });
      break;
    }
    case "unsubscribe_packets":
      unsubscribePackets(msg.mac);
      self.postMessage({ type: "unsubscribe_packets_done", requestId: msg.requestId, mac: msg.mac });
      break;
    case "reconnect_sse":
      reconnectSse();
      break;
    case "disconnect_sse":
      disconnectSse();
      break;
  }
};

// Warm the IDB cache early so the first subscribe_packets doesn't pay
// connection-open cost in line with the user's first chart render.
hydrateCache().catch(() => {});

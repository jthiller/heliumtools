// HntPriceHub — Durable Object that polls the HNT price once and fans the
// result out to every connected client over WebSocket. /sse clients are
// connected through the Worker (handlers/sse.js), one WebSocket each.
//
// Why this exists:
//   Each price poll is a chain read (DataCreditsV0 → the Pyth feed account) plus
//   a Jupiter request. Letting every streaming client poll on its own would
//   multiply that by the subscriber count against our own RPC quota. This DO
//   collapses it: one poll every ALARM_HEARTBEAT_MS, broadcast to all.
//
// Single-instance contract:
//   The DO is addressed with a fixed name ("hub") so all clients land on the
//   same instance. Subscriber state is not persisted: the runtime tracks
//   attached websockets via the Hibernation API (`state.getWebSockets()`).
//
// No upstream pump:
//   Unlike multi-gateway's hub there is nothing to hold open — the poll is
//   entirely self-contained inside `alarm()`. That makes the alarm the only
//   moving part, and it does double duty: heartbeat while subscribers exist,
//   teardown once the last one leaves.
//
// Hibernation:
//   Client websockets use the WebSocket Hibernation API (acceptWebSocket), so
//   Cloudflare may evict the DO between alarms even while sockets stay attached.
//   On hibernation:
//     - In-memory state is wiped, and that happens between most ticks. The last
//       broadcast is therefore kept in storage (LAST_KEY): it decides whether a
//       price is new, and it is what a connecting client is sent first.
//     - JS `setTimeout` handles are dropped — only `state.storage.setAlarm`
//       survives, which is why the poll cadence is an alarm and not a timer.
//   The hibernation entry points that signal a roster change (`webSocketClose`/
//   `webSocketError`) each ENSURE the alarm matches the live subscriber count
//   (see ensureScheduled/armHeartbeat — a DO has one alarm and setAlarm replaces
//   it, so "ensure", never "reset"), so a departing client can neither strand a
//   live roster unpolled nor, through churn, postpone the poll.
//
//   Nothing else may hold this DO open. An open response stream, a timer or an
//   unfinished fetch keeps it awake, and it is billed for all of that time: that
//   is why /sse is served by the Worker and not from here.
//
// Wire protocol (client ↔ DO):
//   A client is sent the last broadcast (or else the snapshot in KV) the moment it
//   attaches, so nobody waits a full poll interval for a first price.
//   After that, one text frame with the snapshot JSON each time the price
//   actually CHANGED (edge-triggered on `spot.usd` + `oracle.publish_time`), and
//   nothing else: no pings, no envelopes, no message ids. A quiet socket means a
//   stable price, not a broken stream — the runtime keeps the connection live
//   underneath it. Client messages carry no meaning; an inbound frame only
//   re-ensures the poll alarm (see webSocketMessage).

import { corsHeaders } from "../../lib/response.js";
import { buildSnapshot, getStoredSnapshot } from "./services/price.js";

// Poll/broadcast cadence while subscribers exist. Matches the perceived
// "pseudo-realtime" promise without out-running the ~5-minute oracle crank or
// hammering Jupiter.
const ALARM_HEARTBEAT_MS = 15_000;

// Idle window before we stop polling after the last client leaves. Short —
// clients reconnect within a couple of seconds during a nav, and there is no
// reason to keep spending RPC reads with nobody listening.
const IDLE_TEARDOWN_MS = 2_000;

// Ceiling on concurrent subscribers for one DO instance, /ws and /sse clients
// together. A single instance fans out serially, so an unbounded roster would
// make each broadcast slower for everyone. Past this we refuse the connection
// instead of degrading the stream.
const MAX_SUBSCRIBERS = 500;

// Storage key: { key, json } of the last snapshot broadcast to this roster.
const LAST_KEY = "lastBroadcast";

export class HntPriceHub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  // ---------------------------------------------------------------------------
  // HTTP entry point
  // ---------------------------------------------------------------------------

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      return this.handleWebSocket(request);
    }
    // Only for the deploy that moved /sse into the Worker. Worker and DO don't
    // change code at the same moment, so a Worker still on the old code can
    // forward a reconnecting /sse client here. A 404 would end its EventSource
    // for good. A stream that ends at once makes it try again 3 seconds later,
    // until it reaches the new Worker. Remove once that deploy is out.
    if (url.pathname === "/sse") {
      return new Response("retry: 3000\n\n", {
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", ...corsHeaders },
      });
    }
    return new Response("Not found", { status: 404 });
  }

  async handleWebSocket(request) {
    const upgrade = request.headers.get("Upgrade");
    if (upgrade !== "websocket") {
      return new Response("Expected websocket upgrade", { status: 426 });
    }
    // Before upgrading: a 503 the client can read beats an accepted socket.
    if (this.countSubscribers() >= MAX_SUBSCRIBERS) return this.refuseOverCeiling();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Hibernation API — Cloudflare may evict the DO between alarms but the
    // websockets stay attached. Every hibernation handler ensures the alarm
    // matches the live roster (see webSocketClose/Error and alarm()).
    this.state.acceptWebSocket(server);
    await this.armHeartbeat();

    const json = await this.replaySnapshotJson();
    if (json) {
      try {
        server.send(json);
      } catch {
        // ignore — the client will get the next poll's frame
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  // It carries `corsHeaders` because the Worker hands it to /sse clients as it
  // is: without them a browser reports an opaque CORS failure instead of the 503
  // that explains itself. On a WebSocket handshake they are simply inert.
  refuseOverCeiling() {
    return new Response("Too many subscribers", { status: 503, headers: corsHeaders });
  }

  // The snapshot a connecting client is sent first: the last broadcast, or for the
  // first client of a roster the one in KV. Null when KV is cold too — then the
  // client simply waits for the next tick.
  async replaySnapshotJson() {
    const { storage } = this.state;
    const last = await storage.get(LAST_KEY);
    if (last) return last.json;

    const stored = await getStoredSnapshot(this.env);
    // An alarm tick can broadcast while the KV read is in flight. Its frame is
    // newer than what we just read, so it wins.
    const newer = await storage.get(LAST_KEY);
    if (newer) return newer.json;
    if (!stored) return null;

    const json = JSON.stringify(stored);
    // Counts as broadcast, so the next tick doesn't send this client an unchanged
    // price again — unless somebody else is connected, who hasn't had it.
    if (this.countSubscribers() === 1) {
      await storage.put(LAST_KEY, { key: changeKey(stored), json });
    }
    return json;
  }

  // ---------------------------------------------------------------------------
  // WebSocket lifecycle (Hibernation API)
  //
  // A close or an error is a roster change; together with `alarm()`, an inbound
  // fetch, and an inbound frame these are the signals that wake the DO from
  // hibernation — so each re-points the alarm at whatever the roster now is.
  // Each returns its arming call and the async entry points await it — not for
  // lifetime (pending storage I/O keeps a DO active on its own; state.waitUntil
  // is documented as a no-op here), but so a storage failure surfaces at the
  // call site that can act on it instead of vanishing into a floating promise.
  // ---------------------------------------------------------------------------

  // The wire protocol is broadcast-only — clients send nothing — so an inbound
  // frame carries no meaning. It still re-ensures the alarm as a self-heal
  // backstop: if a storage failure ever exhausted the alarm retries, the roster
  // would be live with no alarm and no other wake signal until a connect or
  // close, and the protocol's "silence means a stable price" makes stranded
  // clients unable to tell. ensureScheduled is ensure-style (one read, write
  // only when nothing suitable is pending), so a junk frame costs at most one
  // storage read.
  async webSocketMessage(_ws, _message) {
    await this.ensureScheduled();
  }

  async webSocketClose(_ws, _code, _reason, _wasClean) {
    // `getWebSockets()` already excludes the closing socket by the time this
    // fires, so ensureScheduled sees the post-close roster: if others remain,
    // keep polling; otherwise schedule teardown after a short grace window so a
    // quick reconnect doesn't churn.
    return this.ensureScheduled();
  }

  async webSocketError(_ws, _err) {
    return this.ensureScheduled();
  }

  // The alarm is the only timer that survives hibernation. It serves two jobs:
  //   1. Heartbeat — while subscribers remain, refresh the snapshot, broadcast
  //      it if the price changed, then re-arm.
  //   2. Teardown — if no subscribers remain, stop polling and forget the last
  //      broadcast, so the next client starts from KV.
  async alarm() {
    if (this.countSubscribers() === 0) {
      await this.state.storage.delete(LAST_KEY);
      // No reschedule — the DO can hibernate cleanly until the next client
      // fetch lands.
      return;
    }

    try {
      // buildSnapshot, not refreshSnapshot: this singleton DO already
      // serializes its own polls, so the KV single-flight lock would only add
      // three KV writes per tick for nothing.
      const payload = await buildSnapshot(this.env);
      await this.broadcastIfChanged(payload);
    } catch (err) {
      // Both price sources were down. Say nothing on the wire (clients keep
      // their last price and their own staleness check) and try again next
      // tick.
      console.error("hnt-price hub: snapshot refresh failed", err?.message);
    }

    // Re-check: a client may have left while the refresh was in flight.
    await this.ensureScheduled();
  }

  // ---------------------------------------------------------------------------
  // Subscriber accounting
  // ---------------------------------------------------------------------------

  // Every /ws client, and one socket for each /sse client.
  countSubscribers() {
    return this.state.getWebSockets().length;
  }

  // Point the alarm at whatever the live roster is: heartbeat while anyone is
  // listening, teardown once the last client is gone. The single place that
  // decision is made, so close/error/alarm can't drift apart.
  async ensureScheduled() {
    return this.countSubscribers() > 0 ? this.armHeartbeat() : this.armTeardown();
  }

  // Ensure a heartbeat poll is scheduled. A DO has ONE alarm and setAlarm()
  // REPLACES it, so an unconditional set from every wake path (connect, close,
  // error) would let steady client churn postpone the poll forever. Only arm
  // when nothing is pending or the pending alarm is later than our target —
  // keeping an earlier alarm (e.g. a pending teardown) is always safe, because
  // alarm() re-checks the live subscriber count when it fires.
  async armHeartbeat() {
    const target = Date.now() + ALARM_HEARTBEAT_MS;
    const pending = await this.state.storage.getAlarm();
    if (pending === null || pending > target) {
      return this.state.storage.setAlarm(target);
    }
  }

  // Schedule a teardown pass after the idle grace. Unlike armHeartbeat this
  // sets unconditionally: pulling the alarm EARLIER is always safe (alarm()
  // decides by live subscriber count), and teardown only runs when the last
  // client just left, so there is no churn path through here.
  armTeardown() {
    return this.state.storage.setAlarm(Date.now() + IDLE_TEARDOWN_MS);
  }

  // ---------------------------------------------------------------------------
  // Fan-out
  // ---------------------------------------------------------------------------

  broadcast(payloadString) {
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(payloadString);
      } catch {
        // The socket is dead; Cloudflare will fire webSocketClose for it.
      }
    }
  }

  // Edge-triggered: only send when the price actually moved. `snapshot_at`
  // changes on every poll and is deliberately NOT part of the change key —
  // keying on it would turn this into an unconditional 15s ping.
  async broadcastIfChanged(payload) {
    const key = changeKey(payload);
    const last = await this.state.storage.get(LAST_KEY);
    if (last?.key === key) return;
    const json = JSON.stringify(payload);
    await this.state.storage.put(LAST_KEY, { key, json });
    this.broadcast(json);
  }
}

// Cheap identity for "the price as far as a consumer is concerned": the spot
// quote, and the oracle's own publish timestamp (which advances only when the
// crank posts a new price, ~every 5 minutes).
function changeKey(payload) {
  const spot = payload?.spot?.usd ?? "";
  const publishTime = payload?.oracle?.publish_time ?? "";
  return `${spot}|${publishTime}`;
}

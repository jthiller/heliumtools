// GET /sse — the HntPriceHub stream as Server-Sent Events.
//
// The Worker holds the client's stream and listens to the hub over one
// WebSocket. It must not be the hub itself that answers: an open response stream
// keeps a Durable Object awake, and Cloudflare bills it for all of that time. A
// WebSocket accepted with the Hibernation API doesn't, and a Worker is billed
// for CPU time only, so here an open stream costs next to nothing.

import { corsHeaders } from "../../../lib/response.js";

// A stream that has been silent this long gets a comment line. Idle HTTP
// responses are culled by proxies and mobile networks, and EventSource has no
// ping of its own to notice. It is longer than the hub's 15 seconds between two
// polls, so while the price moves the snapshots keep the stream alive and a
// ping only fills a gap.
export const PING_MS = 20_000;

// A stream that got no snapshot for this long is ended, and EventSource
// reconnects. The oracle alone moves the price about every 5 minutes, so this
// much silence means the stream has lost its hub, or both price sources are
// down. The pings can't show that: they come from here, not from the hub. A new
// connection arms the hub's alarm again if it had none.
export const STALE_MS = 10 * 60_000;

const encoder = new TextEncoder();
// `retry:` tells EventSource how long to wait before reconnecting. A line that
// opens with ":" is a comment, which every EventSource ignores.
const RETRY_HINT = encoder.encode("retry: 3000\n\n");
const PING = encoder.encode(": ping\n\n");

const HEADERS = {
  "Content-Type": "text/event-stream",
  // The stream is live: nothing in it may be replayed from a cache.
  "Cache-Control": "no-store",
  ...corsHeaders,
};

export async function handleSse(request, hub) {
  let upstream;
  try {
    upstream = await hub.fetch("https://hub/ws", { headers: { Upgrade: "websocket" } });
  } catch (err) {
    // The hub couldn't be reached, as when it restarts for a deploy. An error
    // status would end an EventSource for good. A stream that ends at once
    // makes it try again.
    console.error("hnt-price sse: hub unreachable", err?.message);
    return new Response(RETRY_HINT, { headers: HEADERS });
  }
  const ws = upstream.webSocket;
  // The hub refused (503 at the subscriber ceiling). Its answer carries the CORS
  // headers a cross-origin EventSource needs.
  if (!ws) return upstream;

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  let pingTimer;
  let staleTimer;
  let ended = false;

  // The client left, the hub went away, or no snapshot came for too long.
  // Closing the socket takes this client off the hub's roster; closing the
  // stream makes EventSource reconnect.
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(pingTimer);
    clearTimeout(staleTimer);
    try {
      ws.close(1000);
    } catch {
      // already closed
    }
    writer.close().catch(() => {});
  };

  // Not awaited: a writer queues its chunks in order. It rejects when the
  // client is gone.
  const send = (chunk) => {
    writer.write(chunk).catch(end);
    clearTimeout(pingTimer);
    pingTimer = setTimeout(() => send(PING), PING_MS);
  };

  const awaitSnapshot = () => {
    clearTimeout(staleTimer);
    staleTimer = setTimeout(end, STALE_MS);
  };

  // One `data:` line per frame is enough: the hub sends JSON.stringify output,
  // which never contains a raw newline.
  ws.addEventListener("message", (event) => {
    if (ended) return;
    send(encoder.encode(`data: ${event.data}\n\n`));
    awaitSnapshot();
  });
  ws.addEventListener("close", end);
  ws.addEventListener("error", end);
  request.signal?.addEventListener("abort", end);

  send(RETRY_HINT);
  awaitSnapshot();
  // Only now does the socket deliver, the hub's replayed snapshot first.
  ws.accept();
  // A signal that fired during the await above never calls the listener.
  if (request.signal?.aborted) end();

  return new Response(readable, { headers: HEADERS });
}

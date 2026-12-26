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
// ping of its own to notice.
export const PING_MS = 15_000;

const encoder = new TextEncoder();
// `retry:` tells EventSource how long to wait before reconnecting. A line that
// opens with ":" is a comment, which every EventSource ignores.
const RETRY_HINT = encoder.encode("retry: 3000\n\n");
const PING = encoder.encode(": ping\n\n");

export async function handleSse(request, hub) {
  const upstream = await hub.fetch("https://hub/ws", { headers: { Upgrade: "websocket" } });
  const ws = upstream.webSocket;
  // The hub refused (503 at the subscriber ceiling). Its answer carries the CORS
  // headers a cross-origin EventSource needs.
  if (!ws) return upstream;

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  let timer;
  let ended = false;

  // The client left or the hub went away. Closing the socket takes this client
  // off the hub's roster; closing the stream makes EventSource reconnect.
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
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
    clearTimeout(timer);
    timer = setTimeout(() => send(PING), PING_MS);
  };

  // One `data:` line per frame is enough: the hub sends JSON.stringify output,
  // which never contains a raw newline.
  ws.addEventListener("message", (event) => {
    if (!ended) send(encoder.encode(`data: ${event.data}\n\n`));
  });
  ws.addEventListener("close", end);
  ws.addEventListener("error", end);
  request.signal?.addEventListener("abort", end);

  send(RETRY_HINT);
  // Only now does the socket deliver, the hub's replayed snapshot first.
  ws.accept();
  // A signal that fired during the await above never calls the listener.
  if (request.signal?.aborted) end();

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      // The stream is live: nothing in it may be replayed from a cache.
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });
}

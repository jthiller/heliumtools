import assert from "node:assert/strict";
import { test } from "node:test";
import { PING_MS, STALE_MS, handleSse } from "./sse.js";

class HubSocket extends EventTarget {
  accepted = false;
  closed = false;
  accept() { this.accepted = true; }
  close() { this.closed = true; }
  message(data) { this.dispatchEvent(Object.assign(new Event("message"), { data })); }
}

/** An open stream, with the hub's end of the socket and what the client has read. */
async function open(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ws = new HubSocket();
  const asked = [];
  const hub = { fetch: async (url, init) => { asked.push([url, init.headers.Upgrade]); return { status: 101, webSocket: ws }; } };
  const client = new AbortController();
  const res = await handleSse({ signal: client.signal }, hub);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const next = async () => {
    const { done, value } = await reader.read();
    return done ? "end" : decoder.decode(value);
  };
  return { ws, asked, client, res, reader, next };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("the hub's snapshots reach the client as events, after the retry hint", async (t) => {
  const { ws, asked, res, next } = await open(t);
  assert.deepEqual(asked, [["https://hub/ws", "websocket"]]);
  assert.ok(ws.accepted);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(await next(), "retry: 3000\n\n");
  ws.message('{"spot":1}');
  assert.equal(await next(), 'data: {"spot":1}\n\n');
});

test("a stream is never silent for longer than the ping interval", async (t) => {
  const { ws, next } = await open(t);
  await next();
  t.mock.timers.tick(PING_MS - 1);
  ws.message("1"); // starts the interval over
  assert.equal(await next(), "data: 1\n\n");
  const waiting = next();
  t.mock.timers.tick(PING_MS - 1);
  await flush();
  t.mock.timers.tick(1);
  assert.equal(await waiting, ": ping\n\n");
  t.mock.timers.tick(PING_MS);
  assert.equal(await next(), ": ping\n\n");
});

test("a client that leaves is taken off the hub", async (t) => {
  const { ws, client } = await open(t);
  client.abort();
  assert.ok(ws.closed);
});

test("a client that leaves without the abort signal is noticed by the next write", async (t) => {
  const { ws, reader } = await open(t);
  await reader.cancel();
  t.mock.timers.tick(PING_MS);
  await flush();
  assert.ok(ws.closed);
});

test("when the hub goes away the stream ends, so that EventSource reconnects", async (t) => {
  const { ws, next } = await open(t);
  await next();
  ws.dispatchEvent(new Event("close"));
  assert.equal(await next(), "end");
});

test("a stream that gets no snapshot for too long is ended, so that EventSource reconnects", async (t) => {
  const { ws, next } = await open(t);
  await next();
  t.mock.timers.tick(STALE_MS - 1);
  ws.message("1"); // starts the wait over
  t.mock.timers.tick(STALE_MS - 1);
  assert.equal(ws.closed, false);
  t.mock.timers.tick(1);
  assert.ok(ws.closed);
  const read = [];
  for (let chunk = await next(); chunk !== "end"; chunk = await next()) read.push(chunk);
  assert.ok(read.includes("data: 1\n\n"));
});

test("a hub that can't be reached makes EventSource try again, not give up", async (t) => {
  t.mock.method(console, "error", () => {});
  const res = await handleSse({}, { fetch: async () => { throw new Error("reset"); } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(await res.text(), "retry: 3000\n\n");
});

test("the hub's refusal is passed on as it is", async () => {
  const refusal = new Response("Too many subscribers", { status: 503 });
  assert.equal(await handleSse({}, { fetch: async () => refusal }), refusal);
});

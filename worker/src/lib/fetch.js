// Outbound requests with a deadline.

/**
 * `fetch` that gives up after `ms`, the response body included.
 *
 * Use it instead of `AbortSignal.timeout(ms)` in anything a Durable Object runs.
 * That signal's timer lives until it fires, also when the answer came long
 * before, and a pending timer keeps the object awake and billed: HntPriceHub
 * would never sleep between two polls. Here the timer ends with the request.
 *
 * The body is read in full before this returns, so it suits small answers, not
 * streams. The headers are kept, except the two that describe the body as it
 * came over the wire.
 *
 * @param {number} ms
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init] — `signal` is overwritten
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeout(ms, input, init) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException(`No answer within ${ms} ms`, "TimeoutError")),
    ms,
  );
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    const body = await res.arrayBuffer();
    const headers = new Headers(res.headers);
    headers.delete("Content-Encoding");
    headers.delete("Content-Length");
    return new Response(body.byteLength ? body : null, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  } finally {
    clearTimeout(timer);
  }
}

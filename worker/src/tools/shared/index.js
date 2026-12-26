import { corsHeaders, jsonResponse } from "../../lib/response.js";
import { handleGeo } from "./handlers/geo.js";
import { handleSolanaRpc, handleSolanaRpcPreflight } from "./handlers/solanaRpc.js";

export async function handleSharedRequest(request, env, ctx) {
  const { pathname } = new URL(request.url);

  // The Solana relay answers only the site's own origins, so it has its own
  // CORS (and preflight) rather than the open `corsHeaders`.
  if (pathname === "/solana-rpc") {
    if (request.method === "OPTIONS") return handleSolanaRpcPreflight(request);
    if (request.method === "POST") return handleSolanaRpc(request, env);
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (pathname === "/geo" && request.method === "GET") {
    return handleGeo(request);
  }

  return jsonResponse({ error: "Not found" }, 404);
}

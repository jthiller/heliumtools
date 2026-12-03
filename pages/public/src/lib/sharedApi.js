import { parseJson } from "./api.js";

const API_BASE = import.meta.env.DEV
  ? "/api/shared"
  : "https://api.heliumtools.org/shared";

/**
 * The Worker's Solana JSON-RPC relay (/shared/solana-rpc): the only Solana
 * endpoint the browser talks to, so no RPC provider URL or key ships in the
 * bundle. It takes just the methods the wallet tools use.
 *
 * Always the production URL, even in dev: wallet adapters pick the Solana chain
 * from the endpoint string, and a localhost URL reads as localnet, which
 * Phantom and Solflare refuse to sign for. In dev, `SOLANA_RPC_FETCH` sends the
 * requests to the local Worker instead (through the Vite /api proxy).
 */
export const SOLANA_RPC_ENDPOINT = "https://api.heliumtools.org/shared/solana-rpc";
export const SOLANA_RPC_FETCH = import.meta.env.DEV
  ? (_url, init) => fetch(`${API_BASE}/solana-rpc`, init)
  : undefined;

let geoPromise = null;
export function fetchGeo() {
  if (geoPromise) return geoPromise;
  const thisFetch = (async () => {
    try {
      const res = await fetch(`${API_BASE}/geo`);
      if (!res.ok) return null;
      const data = await parseJson(res);
      if (data?.latitude == null || data?.longitude == null) return null;
      return { latitude: data.latitude, longitude: data.longitude };
    } catch {
      return null;
    }
  })();
  geoPromise = thisFetch;
  // Don't memoize failure — identity check prevents clobbering a successful retry.
  thisFetch.then((result) => {
    if (result == null && geoPromise === thisFetch) geoPromise = null;
  });
  return thisFetch;
}

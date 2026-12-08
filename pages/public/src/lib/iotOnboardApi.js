import { throwIfAborted } from "./abort.js";
import { parseJson } from "./api.js";

const API_BASE = import.meta.env?.DEV
  ? "/api/iot-onboard"
  : "https://api.heliumtools.org/iot-onboard";

export async function fetchOnboardFees({ signal } = {}) {
  throwIfAborted(signal);
  const res = await fetch(`${API_BASE}/fees`, { signal });
  const data = await parseJson(res);
  if (!res.ok) return null;
  return data;
}

export async function lookupHotspot(onboardingKey, gatewayPubkey) {
  const res = await fetch(`${API_BASE}/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ onboarding_key: onboardingKey, gateway_pubkey: gatewayPubkey }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(data?.error || "Lookup failed");
  return data;
}

/**
 * An Error carrying the worker's `code` (e.g. "insufficient_dc",
 * "asset_not_indexed") and the response body as `data`.
 */
function apiError(res, data) {
  const err = new Error(data?.error || `Server returned ${res.status}`);
  err.code = data?.code;
  err.data = data;
  return err;
}

/** @param {"full"|"data_only"} mode how to issue; permanent for the Hotspot */
export async function requestIssue(owner, gatewayPubkey, addGatewayTxn, mode) {
  const res = await fetch(`${API_BASE}/issue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      owner,
      gateway_pubkey: gatewayPubkey,
      add_gateway_txn: addGatewayTxn,
      mode,
    }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw apiError(res, data);
  return data;
}

/** `mode` has to match how the Hotspot was issued. */
export async function requestOnboard(owner, gatewayPubkey, { mode, location, elevation, gain, user_pays }) {
  const res = await fetch(`${API_BASE}/onboard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, gateway_pubkey: gatewayPubkey, mode, location, elevation, gain, user_pays }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw apiError(res, data);
  return data;
}

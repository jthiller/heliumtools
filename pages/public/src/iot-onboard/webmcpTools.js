import { fetchOnboardFees } from "../lib/iotOnboardApi.js";

/**
 * WebMCP tools for /iot-onboard. Onboarding itself runs over Web
 * Bluetooth plus a wallet signature, and choosing between a full and a
 * data-only onboard is permanent for the Hotspot — all of it needs a human
 * at the machine — so agents get the read side: current on-chain fee schedule.
 */
export const iotOnboardTools = [
  {
    name: "get-iot-onboard-fees",
    title: "Get IoT onboarding fees",
    description:
      "Current on-chain fees for onboarding a Helium IoT Hotspot, in Data Credits: `full` (PoC-eligible, through the maker) and `data_only`, each as { base, location }, where base is the onboard fee and location the location assert fee. The page onboards in either mode; which one is fixed when the Hotspot is issued. Cached ~6h server-side.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    async execute(_input, { signal } = {}) {
      // fetchOnboardFees returns null on upstream failure rather than throwing.
      const fees = await fetchOnboardFees({ signal });
      if (!fees) throw new Error("fee lookup failed upstream — try again shortly");
      return fees;
    },
  },
];

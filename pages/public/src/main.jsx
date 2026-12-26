import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import Landing from "./pages/Landing.jsx";
import WebMcpSiteTools from "./webmcp/SiteTools.jsx";
import { registerSW } from "./lib/registerSW.js";
import "../fonts/inter.css";
import "./index.css";

registerSW();

// Lazy-imported chunks can fail after a deploy purges old hashed files —
// the user gets "Failed to fetch dynamically imported module" or, if Pages
// rewrites the missing asset to index.html, "'text/html' is not a valid
// JavaScript MIME type". Reload once to pick up the fresh index.html and
// its new chunk URLs. The retry is keyed by pathname and only attempted
// once per tab session for that path, so a persistent error doesn't trap
// us in a reload loop; later failures fall back to the manual prompt.
function isChunkLoadError(error) {
  const msg = String(error?.message ?? "");
  return (
    error?.name === "ChunkLoadError" ||
    /Loading chunk/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /is not a valid JavaScript MIME type/i.test(msg)
  );
}

// Returns true if we haven't tried reloading this path yet. Marks the
// attempt in sessionStorage so a persistent error doesn't loop. Fails
// closed if storage isn't available (private mode, embedded WebView) —
// we'd rather render the recovery UI than risk an infinite reload.
function shouldAttemptChunkReload() {
  const key = `ht-chunk-reload:${window.location.pathname}`;
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

function ChunkReloadPrompt() {
  return (
    <div style={{
      minHeight: "100vh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "1rem",
      padding: "2rem",
      fontFamily: "system-ui, sans-serif",
      textAlign: "center",
    }}>
      <h2 style={{ margin: 0 }}>Couldn't load the page</h2>
      <p style={{ margin: 0, color: "#666", maxWidth: "32rem" }}>
        The site may have just updated. Reloading usually fixes this.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          padding: "0.5rem 1.25rem",
          fontSize: "1rem",
          cursor: "pointer",
          border: "1px solid #ccc",
          borderRadius: "0.375rem",
          background: "white",
        }}
      >
        Reload
      </button>
    </div>
  );
}

class ChunkLoadBoundary extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    if (!isChunkLoadError(error)) return;
    if (!shouldAttemptChunkReload()) return;
    window.location.reload();
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!isChunkLoadError(error)) throw error;
    // Chunk-load error. componentDidCatch may be about to reload us; if it
    // can't (already tried, or storage unavailable), this UI lets the user
    // trigger the reload manually instead of staring at a blank page.
    return <ChunkReloadPrompt />;
  }
}

// Lazy-load tool pages — each becomes its own chunk
const L1MigrationTool = lazy(() => import("./l1-migration/L1MigrationTool.jsx"));
const DcPurchaseTool = lazy(() => import("./dc-purchase/DcPurchaseTool.jsx"));
const OrderStatus = lazy(() => import("./dc-purchase/OrderStatus.jsx"));
const HotspotClaimer = lazy(() => import("./hotspot-claimer/HotspotClaimer.jsx"));
const HotspotMap = lazy(() => import("./hotspot-map/HotspotMap.jsx"));
const LorawanTrafficMap = lazy(() => import("./lorawan-traffic/LorawanTrafficMap.jsx"));
const HotspotManufacturers = lazy(() => import("./hotspot-manufacturers/HotspotManufacturers.jsx"));
const HntPriceTool = lazy(() => import("./hnt-price/HntPriceTool.jsx"));
const IotApiDocs = lazy(() => import("./iot-api/IotApiDocs.jsx"));
const MultiGateway = lazy(() => import("./multi-gateway/MultiGateway.jsx"));
const DcMintTool = lazy(() => import("./dc-mint/DcMintTool.jsx"));
const IotOnboard = lazy(() => import("./iot-onboard/IotOnboard.jsx"));
const MobileOnboard = lazy(() => import("./mobile-onboard/MobileOnboard.jsx"));
const UpdateLocation = lazy(() => import("./update-location/UpdateLocation.jsx"));
const VeHnt = lazy(() => import("./ve-hnt/VeHnt.jsx"));
const Vote = lazy(() => import("./vote/Vote.jsx"));
const VotesIndex = lazy(() => import("./vote/VotesIndex.jsx"));
const CouncilEmissions = lazy(() => import("./council-emissions/CouncilEmissions.jsx"));
const WalletDashboard = lazy(() => import("./wallet-dashboard/WalletDashboard.jsx"));
const BrandGuidelines = lazy(() => import("./brand/BrandGuidelines.jsx"));
const SolanaProvider = lazy(() => import("./multi-gateway/SolanaProvider.jsx"));

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter>
      {/* Site-wide WebMCP tools (agent discovery + navigation) on every route */}
      <WebMcpSiteTools />
      <ChunkLoadBoundary>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/l1-migration" element={<L1MigrationTool />} />
            <Route path="/dc-purchase" element={<DcPurchaseTool />} />
            <Route path="/dc-purchase/order/:orderId" element={<OrderStatus />} />
            <Route path="/hotspot-claimer" element={<HotspotClaimer />} />
            <Route path="/hotspot-map" element={<HotspotMap />} />
            {/* Network-wide LoRaWAN traffic by operator (OUI), read browser-side
                from api-iot.heliumtools.org. No worker, no wallet. */}
            <Route path="/lorawan-traffic" element={<LorawanTrafficMap />} />
            {/* Active IoT Hotspots by manufacturer, one dot each, read
                browser-side from api-iot.heliumtools.org. No worker, no wallet. */}
            <Route path="/hotspot-manufacturers" element={<HotspotManufacturers />} />
            {/* Read-only API demo + docs. No wallet, so no SolanaProvider. */}
            <Route path="/hnt-price" element={<HntPriceTool />} />
            {/* Live documentation for api-iot.heliumtools.org: every sample is a
                real request from the browser. No worker, no wallet. */}
            <Route path="/iot-api" element={<IotApiDocs />} />
            {/* HIP-149 council emissions and where that HNT goes, served from
                the worker's cron-built snapshot. Read-only, no wallet. */}
            <Route path="/council-emissions" element={<CouncilEmissions />} />
            <Route path="/multi-gateway" element={<SolanaProvider><MultiGateway /></SolanaProvider>} />
            <Route path="/dc-mint" element={<SolanaProvider><DcMintTool /></SolanaProvider>} />
            <Route path="/iot-onboard" element={<SolanaProvider><IotOnboard /></SolanaProvider>} />
            <Route path="/mobile-onboard" element={<SolanaProvider><MobileOnboard /></SolanaProvider>} />
            <Route path="/update-location" element={<SolanaProvider><UpdateLocation /></SolanaProvider>} />
            <Route path="/ve-hnt" element={<SolanaProvider><VeHnt /></SolanaProvider>} />
            {/* Blind pages (intentionally not linked from the landing page):
                live governance vote activity + outcomes, read via our worker
                RPC. /vote shows the current featured vote; /votes indexes
                every tracked current + past vote. */}
            <Route path="/vote" element={<Vote />} />
            <Route path="/vote/:proposalId" element={<Vote />} />
            <Route path="/votes" element={<VotesIndex />} />
            <Route path="/wallet-dashboard" element={<WalletDashboard />} />
            <Route path="/wallet-dashboard/:address" element={<WalletDashboard />} />
            {/* Static brand guidelines + direct-link logo assets (served from
                public/brand/). No worker, no wallet. */}
            <Route path="/brand" element={<BrandGuidelines />} />
          </Routes>
        </Suspense>
      </ChunkLoadBoundary>
    </BrowserRouter>
  </React.StrictMode>
);

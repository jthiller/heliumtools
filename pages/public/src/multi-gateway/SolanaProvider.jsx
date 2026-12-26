import { useMemo } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import "@solana/wallet-adapter-react-ui/styles.css";
import { SOLANA_RPC_ENDPOINT, SOLANA_RPC_FETCH } from "../lib/sharedApi.js";

// Every RPC call goes through the Worker's relay; the provider key stays
// server-side. `commitment` restates ConnectionProvider's default, which a
// `config` prop replaces. Nothing may subscribe over WebSocket (the relay is
// HTTP only): confirm sends with `confirmAndVerify` in dc-mint/solanaUtils.js,
// never `connection.confirmTransaction`.
const CONNECTION_CONFIG = { commitment: "confirmed", fetch: SOLANA_RPC_FETCH };

export default function SolanaProvider({ children }) {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    [],
  );

  return (
    <ConnectionProvider endpoint={SOLANA_RPC_ENDPOINT} config={CONNECTION_CONFIG}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

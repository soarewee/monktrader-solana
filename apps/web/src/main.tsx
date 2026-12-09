import "./polyfills";
import { PrivyProvider, getAccessToken } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import { createSolanaRpcFromTransport, createSolanaRpcSubscriptions } from "@solana/kit";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { API_URL, PRIVY_APP_ID } from "./lib/api";
import { SOLANA_WALLETS } from "./lib/auth";
import { DevAuthProvider, NoAuthProvider, PrivyAuthProvider } from "./lib/auth";
import { applySkin } from "./lib/skin";
import "./style.css";
import "./skin-solana.css";

const skin = applySkin();
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;

// Privy's signing screen (the user signs every order in the browser) reads the chain: simulate, blockhash,
// balances. Those reads go through our backend's read-only proxy with the user's login, so no RPC key is in the page.
const backendRpc = createSolanaRpcFromTransport(async <T,>({ payload, signal }: { payload: unknown; signal?: AbortSignal }): Promise<T> => {
  const res = await fetch(`${API_URL}/v1/solana/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${(await getAccessToken()) ?? ""}` },
    body: JSON.stringify(payload),
    signal,
  });
  return (await res.json()) as T;
});
const solanaRpcs = {
  // Subscriptions are only used for send-and-confirm in Privy; we sign in Privy and send from the backend.
  "solana:mainnet": { rpc: backendRpc, rpcSubscriptions: createSolanaRpcSubscriptions("wss://api.mainnet-beta.solana.com") },
};

const root = createRoot(document.getElementById("root")!);
/** Local development only: log in as this user against a backend with AUTH_MODE=dev (see DevAuthProvider). */
const DEV_USER = ((import.meta.env.VITE_DEV_USER as string | undefined) ?? "").trim();

// A user without their own wallet gets a Privy wallet made for them; a user who connects one (Phantom, Solflare,
// Backpack, MetaMask's Solana account) trades from it. Either way they sign every order themselves.
root.render(
  <StrictMode>
    {PRIVY_APP_ID ? (
      <PrivyProvider
        appId={PRIVY_APP_ID}
        config={{
          // The account comes first: log in with Google or email, and takes and practice money stay with that account.
          // A wallet is connected to the account later, on the Wallet screen (linkWallet), so one person keeps one
          // account. Logging in with a wallet still works for people who prefer it.
          loginMethodsAndOrder: {
            primary: ["google", "email"],
            overflow: ["phantom", "solflare", "backpack", "metamask", "detected_solana_wallets"],
          },
          appearance: {
            ...(skin === "solana"
              ? { theme: prefersDark ? "dark" : "light", accentColor: "#9945FF", logo: prefersDark ? "/brand/logo-dark.png" : "/logo.png" }
              : { theme: "light", accentColor: "#874A26", logo: "/logo.png" }),
            walletChainType: "solana-only",
            walletList: SOLANA_WALLETS,
          },
          externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
          // No Privy wallet is made: real money only comes from a wallet the user connected.
          embeddedWallets: { solana: { createOnLogin: "off" }, ethereum: { createOnLogin: "off" } },
          solana: { rpcs: solanaRpcs },
        }}
      >
        <PrivyAuthProvider>
          <App />
        </PrivyAuthProvider>
      </PrivyProvider>
    ) : DEV_USER ? (
      <DevAuthProvider user={DEV_USER}>
        <App />
      </DevAuthProvider>
    ) : (
      <NoAuthProvider>
        <App />
      </NoAuthProvider>
    )}
  </StrictMode>,
);

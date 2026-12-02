import { PrivyProvider } from "@privy-io/react-auth";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { PRIVY_APP_ID } from "./lib/api";
import { NoAuthProvider, PrivyAuthProvider } from "./lib/auth";
import "./style.css";

const root = createRoot(document.getElementById("root")!);

// The backend finds the user's embedded EVM and Solana wallets, so both are created on login (frontend-guide.md §2).
root.render(
  <StrictMode>
    {PRIVY_APP_ID ? (
      <PrivyProvider
        appId={PRIVY_APP_ID}
        config={{
          loginMethods: ["email", "google"],
          appearance: { theme: "light", accentColor: "#874A26", logo: "/logo.png" },
          embeddedWallets: { ethereum: { createOnLogin: "all-users" }, solana: { createOnLogin: "all-users" } },
        }}
      >
        <PrivyAuthProvider>
          <App />
        </PrivyAuthProvider>
      </PrivyProvider>
    ) : (
      <NoAuthProvider>
        <App />
      </NoAuthProvider>
    )}
  </StrictMode>,
);

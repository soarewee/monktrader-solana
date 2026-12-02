import { usePrivy, useWallets } from "@privy-io/react-auth";
import { createContext, useContext, useMemo } from "react";

/**
 * One shape for "who is logged in", whether or not Privy is configured. Without VITE_PRIVY_APP_ID the app still runs
 * (home, chat with the demo agent, explore), and anything that needs a token says login is off.
 */
export interface Auth {
  configured: boolean;
  ready: boolean;
  authenticated: boolean;
  label: string;
  /** The user's embedded Solana wallet (where every order is placed from). */
  solAddress?: string;
  login(): void;
  logout(): Promise<void>;
  getToken(): Promise<string | null>;
}

const NoAuth: Auth = {
  configured: false,
  ready: true,
  authenticated: false,
  label: "",
  login: () => {},
  logout: async () => {},
  getToken: async () => null,
};

const Ctx = createContext<Auth>(NoAuth);
export const useAuth = () => useContext(Ctx);

export function NoAuthProvider({ children }: { children: React.ReactNode }) {
  return <Ctx.Provider value={NoAuth}>{children}</Ctx.Provider>;
}

export function PrivyAuthProvider({ children }: { children: React.ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const value = useMemo<Auth>(() => {
    const embedded = wallets.find((w) => w.walletClientType === "privy");
    const sol = user?.linkedAccounts.find(
      (a) => a.type === "wallet" && (a as { chainType?: string }).chainType === "solana" && (a as { walletClientType?: string }).walletClientType === "privy",
    ) as { address?: string } | undefined;
    const label = user?.email?.address ?? user?.google?.email ?? (embedded ? `${embedded.address.slice(0, 6)}…${embedded.address.slice(-4)}` : "Account");
    return { configured: true, ready, authenticated, label, solAddress: sol?.address, login: () => login(), logout, getToken: getAccessToken };
  }, [ready, authenticated, user, wallets, login, logout, getAccessToken]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

import { usePrivy } from "@privy-io/react-auth";
import { useWallets } from "@privy-io/react-auth/solana";
import type { WalletListEntry } from "@privy-io/react-auth";
import { createContext, useCallback, useContext, useMemo, useRef } from "react";

/**
 * One shape for "who is logged in", whether or not Privy is configured. Without VITE_PRIVY_APP_ID the app still runs
 * (home, chat with the demo agent, explore), and anything that needs a token says login is off.
 */
export interface Auth {
  accountId?: string;
  configured: boolean;
  ready: boolean;
  authenticated: boolean;
  label: string;
  /** The Solana wallet the user trades from: one they connected (solanaWalletOf). Unset until they connect one. */
  solAddress?: string;
  /** Which wallet app that is (e.g. "phantom"). */
  solClient?: string;
  /** Privy has finished loading the user's wallets. Wallet-dependent screens wait for it before their first fetch. */
  walletsReady: boolean;
  login(): void;
  logout(): Promise<void>;
  getToken(): Promise<string | null>;
}

const NoAuth: Auth = {
  configured: false,
  ready: true,
  authenticated: false,
  label: "",
  walletsReady: true,
  login: () => {},
  logout: async () => {},
  getToken: async () => null,
};

const Ctx = createContext<Auth>(NoAuth);
export const useAuth = () => useContext(Ctx);

export function NoAuthProvider({ children }: { children: React.ReactNode }) {
  return <Ctx.Provider value={NoAuth}>{children}</Ctx.Provider>;
}

/**
 * Local development only (VITE_DEV_USER, and no VITE_PRIVY_APP_ID): logged in as `user` against a backend run with
 * AUTH_MODE=dev, which takes `Bearer dev:<user>` and refuses to start in production. Practice money only: there is
 * no wallet.
 */
export function DevAuthProvider({ user, children }: { user: string; children: React.ReactNode }) {
  const value = useMemo<Auth>(
    () => ({ ...NoAuth, configured: true, authenticated: true, accountId: user, label: `${user} (local)`, getToken: async () => `dev:${user}` }),
    [user],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Solana wallets offered at login and when connecting a wallet to an account. MetaMask connects its Solana account. */
export const SOLANA_WALLETS: WalletListEntry[] = ["phantom", "solflare", "backpack", "metamask", "detected_solana_wallets"];

type LinkedWallet = { type: string; address?: string; chainType?: string; walletClientType?: string; connectorType?: string; latestVerifiedAt?: Date | null };
const isEmbedded = (a: LinkedWallet) => a.walletClientType === "privy" || a.connectorType === "embedded";

/**
 * Same rule as the backend (apps/backend/src/signers/privy.ts, pickSolanaWallet): the Solana wallet the user connected,
 * the latest one they signed in with. A Privy wallet left over from earlier is never used.
 */
export function solanaWalletOf(accounts: readonly { type: string }[]): { address: string; client?: string } | undefined {
  const time = (a: LinkedWallet) => (a.latestVerifiedAt ? new Date(a.latestVerifiedAt).getTime() : 0);
  const own = (accounts as LinkedWallet[])
    .filter((a) => a.type === "wallet" && a.chainType === "solana" && a.address && !isEmbedded(a))
    .sort((a, b) => time(b) - time(a))[0];
  return own ? { address: own.address!, client: own.walletClientType } : undefined;
}

export function PrivyAuthProvider({ children }: { children: React.ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { ready: walletsReady } = useWallets();
  // Stable across renders: Privy loads wallets in several steps, and screens that load data on `getToken` must not
  // refetch each time (the Wallet page sent /v1/onboarding 5× and /v1/live/positions 3× on open). Screens whose data
  // depends on the wallet existing also list `solAddress`, which changes once, when a new user's wallet is created.
  const tokenRef = useRef(getAccessToken);
  tokenRef.current = getAccessToken;
  const getToken = useCallback(() => tokenRef.current(), []);
  const value = useMemo<Auth>(() => {
    const sol = user ? solanaWalletOf(user.linkedAccounts) : undefined;
    const label = user?.email?.address ?? user?.google?.email ?? (sol ? `${sol.address.slice(0, 6)}…${sol.address.slice(-4)}` : "Account");
    return { configured: true, ready, authenticated, accountId: user?.id, label, solAddress: sol?.address, solClient: sol?.client, walletsReady, login: () => login(), logout, getToken };
  }, [ready, authenticated, user, walletsReady, login, logout, getToken]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

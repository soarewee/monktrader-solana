import type { PrivyClient } from "@privy-io/node";

export interface UserWallet {
  address: string;
  /** A wallet the user connected (Phantom, Solflare, …) rather than the Privy wallet made for them on login. */
  external: boolean;
}

interface LinkedAccount {
  type: string;
  chain_type?: string;
  address?: string;
  connector_type?: string;
  wallet_client_type?: string;
  latest_verified_at?: number | null;
}

const isEmbedded = (x: LinkedAccount) => x.connector_type === "embedded" && x.wallet_client_type === "privy";

/**
 * The Solana wallet the user trades from. A wallet they connected themselves wins (the latest one they signed in with,
 * if they connected several); a user who logged in with Google or email uses the Privy wallet made for them.
 * apps/web/src/lib/auth.tsx (`solanaWalletOf`) applies the same rule, so the browser signs with this wallet.
 */
export function pickSolanaWallet(accounts: LinkedAccount[]): UserWallet | undefined {
  const sol = accounts.filter((x) => x.type === "wallet" && x.chain_type === "solana" && x.address);
  const external = sol.filter((x) => !isEmbedded(x)).sort((a, b) => (b.latest_verified_at ?? 0) - (a.latest_verified_at ?? 0))[0];
  if (external) return { address: external.address!, external: true };
  const embedded = sol.find(isEmbedded);
  return embedded ? { address: embedded.address!, external: false } : undefined;
}

/** The Privy wallet made on login, whether or not the user also connected their own. */
export function privySolanaWallet(accounts: LinkedAccount[]): string | undefined {
  return accounts.find((x) => x.type === "wallet" && x.chain_type === "solana" && x.address && isEmbedded(x))?.address;
}

export async function userWallets(privy: PrivyClient, userId: string): Promise<{ solana?: UserWallet; privy?: string }> {
  const user = (await privy.users()._get(userId)) as unknown as { linked_accounts: LinkedAccount[] };
  const solana = pickSolanaWallet(user.linked_accounts);
  const made = privySolanaWallet(user.linked_accounts);
  return { ...(solana ? { solana } : {}), ...(made ? { privy: made } : {}) };
}

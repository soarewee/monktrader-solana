import type { PrivyClient } from "@privy-io/node";

export interface UserWallet {
  address: string;
}

interface LinkedAccount {
  type: string;
  chain_type?: string;
  address?: string;
  connector_type?: string;
  wallet_client_type?: string;
  latest_verified_at?: number | null;
}

const isEmbedded = (x: LinkedAccount) => x.connector_type === "embedded" || x.wallet_client_type === "privy";

/**
 * The Solana wallet the user trades from: one they connected themselves (Phantom, Solflare, MetaMask, …), the latest
 * one they signed in with if they connected several. Privy embedded wallets are never used: nobody should have to send
 * money to a wallet a trading site they just met made for them. apps/web/src/lib/auth.tsx (`solanaWalletOf`) applies
 * the same rule, so the browser signs with this wallet.
 */
export function pickSolanaWallet(accounts: LinkedAccount[]): UserWallet | undefined {
  const external = accounts
    .filter((x) => x.type === "wallet" && x.chain_type === "solana" && x.address && !isEmbedded(x))
    .sort((a, b) => (b.latest_verified_at ?? 0) - (a.latest_verified_at ?? 0))[0];
  return external ? { address: external.address! } : undefined;
}

export async function userWallets(privy: PrivyClient, userId: string): Promise<{ solana?: UserWallet }> {
  const user = (await privy.users()._get(userId)) as unknown as { linked_accounts: LinkedAccount[] };
  const solana = pickSolanaWallet(user.linked_accounts);
  return solana ? { solana } : {};
}

import type { PrivyClient } from "@privy-io/node";

export interface UserWallet {
  id: string;
  address: string;
  delegated: boolean;
}

interface LinkedAccount {
  type: string;
  id?: string;
  chain_type?: string;
  address?: string;
  connector_type?: string;
  wallet_client_type?: string;
  delegated?: boolean;
}

/** The user's Privy embedded Solana wallet (a wallet that once delegated a server signer is still preferred). */
export async function userWallets(privy: PrivyClient, userId: string): Promise<{ solana?: UserWallet }> {
  const user = (await privy.users()._get(userId)) as unknown as { linked_accounts: LinkedAccount[] };
  const pick = (chain: string): UserWallet | undefined => {
    const embedded = user.linked_accounts.filter(
      (x) => x.type === "wallet" && x.chain_type === chain && x.connector_type === "embedded" && x.wallet_client_type === "privy" && x.id,
    );
    const a = embedded.find((x) => x.delegated === true) ?? embedded[0];
    return a ? { id: a.id!, address: a.address!, delegated: a.delegated === true } : undefined;
  };
  const solana = pick("solana");
  return solana ? { solana } : {};
}

import type { PrivyClient } from "@privy-io/node";
import { createViemAccount } from "@privy-io/node/viem";
import type { PreparedTx } from "../domain/types.js";
import type { EvmWalletSigner, SolanaTxSigner } from "../rails/RailAdapter.js";
import { assertSolanaTxSafe, type SolanaGuardPolicy } from "./solanaGuard.js";

export interface PrivyWalletRef {
  walletId: string;
  address: string;
  /** Authorization private key of the server key quorum (wallet-auth:… or base64 PKCS8). */
  authKey: string;
  /** Solana only: deterministic pre-sign checks (fee payer = this wallet is implied). */
  guard?: Omit<SolanaGuardPolicy, "owner">;
}

const ctx = (authKey: string) => ({ authorization_private_keys: [authKey] });

/** EVM signer backed by a Privy wallet; `wallet` is a viem account the HL SDK signs with. */
export class PrivyEvmSigner implements EvmWalletSigner {
  readonly kind = "evm" as const;
  readonly address: string;
  readonly wallet: unknown;

  constructor(privy: PrivyClient, ref: PrivyWalletRef) {
    this.address = ref.address;
    this.wallet = createViemAccount(privy, {
      walletId: ref.walletId,
      address: ref.address as `0x${string}`,
      authorizationContext: ctx(ref.authKey),
    });
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    throw new Error(`PrivyEvmSigner.sign not supported for ${prepared.rail}; HL signs via .wallet`);
  }
}

/** Solana signer backed by a Privy wallet (policy-checked server signing). */
export class PrivySolanaSigner implements SolanaTxSigner {
  readonly kind = "solana" as const;
  readonly address: string;

  constructor(private readonly privy: PrivyClient, private readonly ref: PrivyWalletRef) {
    this.address = ref.address;
  }

  async signBase64(txBase64: string): Promise<string> {
    if (this.ref.guard) assertSolanaTxSafe(txBase64, { owner: this.address, ...this.ref.guard });
    const r = await this.privy.wallets().solana().signTransaction(this.ref.walletId, {
      transaction: txBase64,
      authorization_context: ctx(this.ref.authKey),
    });
    return (r as { signed_transaction: string }).signed_transaction;
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    const p = prepared.payload as { transaction?: string };
    if (!p?.transaction) throw new Error("payload has no transaction");
    return this.signBase64(p.transaction);
  }
}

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

/** The user's Privy embedded wallets. Server signing requires `delegated === true` (a signer was added). */
export async function userWallets(privy: PrivyClient, userId: string): Promise<{ evm?: UserWallet; solana?: UserWallet }> {
  const user = (await privy.users()._get(userId)) as unknown as { linked_accounts: LinkedAccount[] };
  const pick = (chain: string): UserWallet | undefined => {
    const embedded = user.linked_accounts.filter(
      (x) => x.type === "wallet" && x.chain_type === chain && x.connector_type === "embedded" && x.wallet_client_type === "privy" && x.id,
    );
    const a = embedded.find((x) => x.delegated === true) ?? embedded[0];
    return a ? { id: a.id!, address: a.address!, delegated: a.delegated === true } : undefined;
  };
  const out: { evm?: UserWallet; solana?: UserWallet } = {};
  const evm = pick("ethereum");
  const solana = pick("solana");
  if (evm) out.evm = evm;
  if (solana) out.solana = solana;
  return out;
}

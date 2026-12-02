import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { PreparedTx } from "../domain/types.js";
import type { EvmWalletSigner } from "../rails/RailAdapter.js";

/**
 * Local private-key EVM signer for dev/testnet only. Production signing moves to Privy server signers.
 * Hyperliquid signing is performed by the SDK using `wallet`; `sign` is for generic EVM payloads.
 */
export class LocalEvmSigner implements EvmWalletSigner {
  readonly kind = "evm" as const;
  readonly wallet: PrivateKeyAccount;
  readonly address: string;

  constructor(privateKey: `0x${string}`) {
    this.wallet = privateKeyToAccount(privateKey);
    this.address = this.wallet.address;
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    throw new Error(`LocalEvmSigner.sign not supported for rail ${prepared.rail}; HL uses .wallet via SDK`);
  }
}

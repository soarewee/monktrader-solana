import type { PreparedTx } from "../domain/types.js";
import type { SolanaTxSigner } from "../rails/RailAdapter.js";
import { assertPacificaMessageSafe } from "./messageGuard.js";
import { assertSolanaTxSafe } from "./solanaGuard.js";

/**
 * Runs the same pre-sign guard as the Privy signer in front of any Solana signer (the local dev key), so a local live
 * run proves that every venue transaction passes the checks production signing applies.
 */
export class GuardedSolanaSigner implements SolanaTxSigner {
  readonly kind = "solana" as const;
  readonly address: string;

  constructor(private readonly inner: SolanaTxSigner, private readonly allowedPrograms: readonly string[]) {
    this.address = inner.address;
  }

  async signBase64(txBase64: string): Promise<string> {
    assertSolanaTxSafe(txBase64, { owner: this.address, allowedPrograms: this.allowedPrograms });
    return this.inner.signBase64(txBase64);
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    if (!this.inner.signMessage) throw new Error("this signer cannot sign messages");
    assertPacificaMessageSafe(new TextDecoder().decode(message));
    return this.inner.signMessage(message);
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    const p = prepared.payload as { transaction?: string };
    if (!p?.transaction) throw new Error("payload has no transaction");
    return this.signBase64(p.transaction);
  }
}

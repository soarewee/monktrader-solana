import { getJson } from "../../lib/http.js";

export interface CctpFees {
  /** Fast-transfer minimum fee in bps of amount. */
  fastMinimumFeeBps: number;
  /** Forwarding fee, USDC subunits (6 dp), "high" estimate for maxFee headroom. */
  forwardFeeHigh: bigint;
}

export interface IrisMessage {
  status: string;
  attestation: string;
  message: string;
  eventNonce?: string;
  forwardState?: string;
  forwardTxHash?: string;
  delayReason?: string | null;
  decodedMessage?: unknown;
}

type Fetch = (url: string) => Promise<unknown>;

/** Circle Iris API (no key needed). */
export class IrisClient {
  constructor(private readonly base: string, private readonly fetchJson: Fetch = (u) => getJson(u)) {}

  async fees(src: number, dst: number, q: { forward?: boolean; hyperCoreDeposit?: boolean } = {}): Promise<CctpFees> {
    const qs = new URLSearchParams();
    if (q.forward) qs.set("forward", "true");
    if (q.hyperCoreDeposit) qs.set("hyperCoreDeposit", "true");
    const rows = (await this.fetchJson(`${this.base}/v2/burn/USDC/fees/${src}/${dst}?${qs}`)) as {
      finalityThreshold: number;
      minimumFee: number;
      forwardFee?: { high: number };
    }[];
    const fast = rows.find((r) => r.finalityThreshold === 1000);
    if (!fast) throw new Error("Iris returned no fast-transfer fee entry");
    return { fastMinimumFeeBps: fast.minimumFee, forwardFeeHigh: BigInt(fast.forwardFee?.high ?? 0) };
  }

  /**
   * Status of a Solana-sourced CCTP transfer, by source signature. COMPLETE forwardState means Circle
   * minted/forwarded on the destination (for HyperCore: credited). Unknown tx (404 / empty) = not complete.
   */
  async transferStatus(signature: string): Promise<{ complete: boolean; feeExecuted?: bigint }> {
    let msgs: IrisMessage[];
    try {
      msgs = await this.messages(5, signature);
    } catch {
      return { complete: false };
    }
    const m = msgs[0];
    if (!m || m.forwardState !== "COMPLETE") return { complete: false };
    const fee = (m.decodedMessage as { decodedMessageBody?: { feeExecuted?: string } } | undefined)?.decodedMessageBody?.feeExecuted;
    return fee !== undefined ? { complete: true, feeExecuted: BigInt(fee) } : { complete: true };
  }

  async messages(srcDomain: number, txHash: string): Promise<IrisMessage[]> {
    const r = (await this.fetchJson(`${this.base}/v2/messages/${srcDomain}?transactionHash=${encodeURIComponent(txHash)}`)) as { messages?: IrisMessage[] };
    return r.messages ?? [];
  }
}

/** maxFee = ceil(amount · bps / 10_000) + forwarding fee. */
export function computeMaxFee(amount: bigint, fees: CctpFees): bigint {
  const bps = BigInt(fees.fastMinimumFeeBps);
  return (amount * bps + 9_999n) / 10_000n + fees.forwardFeeHigh;
}

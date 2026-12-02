import { createHash } from "node:crypto";
import type { Fill } from "../../../domain/types.js";
import type { VenueQuote } from "../types.js";
import type { LimitlessVenueData } from "../venues/limitless.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const MICRO = 1_000_000;

export const LIMITLESS_ORDER_TYPES = {
  Order: [
    { name: "salt", type: "uint256" },
    { name: "maker", type: "address" },
    { name: "signer", type: "address" },
    { name: "taker", type: "address" },
    { name: "tokenId", type: "uint256" },
    { name: "makerAmount", type: "uint256" },
    { name: "takerAmount", type: "uint256" },
    { name: "expiration", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "feeRateBps", type: "uint256" },
    { name: "side", type: "uint8" },
    { name: "signatureType", type: "uint8" },
  ],
} as const;

export interface LimitlessOrderMessage {
  salt: bigint;
  maker: string;
  signer: string;
  taker: string;
  tokenId: bigint;
  makerAmount: bigint;
  takerAmount: bigint;
  expiration: bigint;
  nonce: bigint;
  feeRateBps: bigint;
  side: 0 | 1;
  signatureType: 0;
}

/**
 * FAK buy: `makerAmount` = USDC to spend (hard cap), `takerAmount` = minimum shares at the worst allowed price
 * (slippage guard). Expiration and nonce must be 0; new venues (fee module) sign feeRateBps 0 (docs: eip712-signing).
 */
export function buildBuyOrder(p: { maker: string; usd: number; feeUsd?: number; avgPrice: number; maxSlippageBps: number; venueData: LimitlessVenueData; salt: bigint; feeRateBps?: number }) {
  const worst = Math.min(0.999, p.avgPrice * (1 + p.maxSlippageBps / 10_000));
  // The fee module charges the taker fee in USDC on top, so the order spends the budget minus the quoted fee.
  const gross = Math.max(0, p.usd - (p.feeUsd ?? 0));
  const message: LimitlessOrderMessage = {
    salt: p.salt, maker: p.maker, signer: p.maker, taker: ZERO, tokenId: BigInt(p.venueData.tokenId),
    makerAmount: BigInt(Math.floor(gross * MICRO)), takerAmount: BigInt(Math.floor((gross / worst) * MICRO)),
    expiration: 0n, nonce: 0n, feeRateBps: BigInt(p.venueData.feeModule ? 0 : (p.feeRateBps ?? 0)), side: 0, signatureType: 0,
  };
  return {
    typedData: {
      domain: { name: "Limitless CTF Exchange", version: "1", chainId: 8453, verifyingContract: p.venueData.exchange },
      types: LIMITLESS_ORDER_TYPES,
      primaryType: "Order" as const,
      message,
    },
  };
}

export interface TypedDataSigner {
  address: string;
  signTypedData(td: unknown): Promise<string>;
}

type VenueFill = Omit<Fill, "legId" | "rail" | "mode" | "at">;

interface Execution {
  matched?: boolean;
  settlementStatus?: string;
  totalsRaw?: { sharesFilled?: string; collateralSpent?: string };
}

/**
 * Signs (user's own EOA via the Privy server signer, policy-pinned to Limitless Order on Base) and posts the order on
 * behalf of the user's partner sub-account. DELAYED (taker hold) is pending, not failed; transport errors are unknown.
 */
export async function limitlessSubmit(
  quote: VenueQuote,
  deps: {
    profileId: number;
    signer: TypedDataSigner;
    maxSlippageBps: number;
    postOrder: (body: Record<string, unknown>) => Promise<{ order?: { id?: string }; execution?: Execution }>;
    salt?: bigint;
  },
): Promise<VenueFill> {
  const v = quote.venueData as LimitlessVenueData;
  const salt = deps.salt ?? BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
  const { typedData } = buildBuyOrder({ maker: deps.signer.address, usd: quote.usd, feeUsd: quote.feeUsd, avgPrice: quote.avgPrice, maxSlippageBps: deps.maxSlippageBps, venueData: v, salt });
  const clientOrderId = createHash("sha256").update(`${deps.profileId}:${v.slug}:${v.tokenId}:${salt}`).digest("hex").slice(0, 32);
  try {
    const signature = await deps.signer.signTypedData(typedData);
    const m = typedData.message;
    const order = {
      salt: Number(m.salt), maker: m.maker, signer: m.signer, taker: m.taker, tokenId: m.tokenId.toString(),
      makerAmount: Number(m.makerAmount), takerAmount: Number(m.takerAmount), expiration: "0", nonce: 0,
      feeRateBps: Number(m.feeRateBps), side: m.side, signatureType: m.signatureType, signature,
    };
    const r = await deps.postOrder({ order, orderType: "FAK", marketSlug: v.slug, ownerId: deps.profileId, onBehalfOf: deps.profileId, clientOrderId });
    const ex = r.execution ?? {};
    const ref = r.order?.id ?? clientOrderId;
    if (ex.matched || ex.settlementStatus === "MATCHED" || ex.settlementStatus === "MINED" || ex.settlementStatus === "CONFIRMED") {
      const shares = Number(ex.totalsRaw?.sharesFilled ?? 0) / MICRO;
      const spent = Number(ex.totalsRaw?.collateralSpent ?? 0) / MICRO;
      return { status: "filled", filledSize: shares || quote.contracts, avgPrice: shares && spent ? spent / shares : quote.avgPrice, feeUsd: quote.feeUsd, ref };
    }
    if (ex.settlementStatus === "DELAYED" || ex.settlementStatus === "RETRYING") {
      return { status: "pending", filledSize: 0, avgPrice: 0, feeUsd: 0, ref, reason: `limitless ${ex.settlementStatus}` };
    }
    return { status: "rejected", filledSize: 0, avgPrice: 0, feeUsd: 0, ref, reason: `limitless ${ex.settlementStatus ?? "not matched"}` };
  } catch (e) {
    return { status: "unknown", filledSize: 0, avgPrice: 0, feeUsd: 0, ref: clientOrderId, reason: e instanceof Error ? e.message : String(e) };
  }
}

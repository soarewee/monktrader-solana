import { describe, expect, it } from "vitest";
import { fundPolymarket } from "../src/funding/toPolymarket.js";

const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
const BRIDGE = "0x4378B23bA6586F999a92c6f5Ff85cB9FdB48D852";

const deps = (o: { bridge?: string; status?: "confirmed" | "failed"; complete?: boolean; send?: () => Promise<string>; statusThrows?: boolean; irisThrows?: boolean } = {}) => {
  const signedWith: unknown[] = [];
  return {
    signedWith,
    d: {
      bridgeAddress: async () => o.bridge ?? BRIDGE,
      fees: async () => ({ fastMinimumFeeBps: 1, forwardFeeHigh: 59_237n }),
      sender: {
        latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n }),
        send: o.send ?? (async () => "SIG"),
        status: async () => { if (o.statusThrows) throw new Error("rpc 503"); return o.status ?? "confirmed"; },
        blockHeight: async () => 1n,
      },
      signerFor: (evmRecipients: { domain: number; recipient: string }[]) => {
        signedWith.push(evmRecipients);
        return { kind: "solana" as const, address: OWNER, signBase64: async (b: string) => b, sign: async () => "" };
      },
      transferStatus: async () => { if (o.irisThrows) throw new Error("iris 500"); return { complete: o.complete ?? true }; },
      sleep: async () => {},
      signatureOf: () => "SIGNED_SIG",
    },
  };
};

describe("fundPolymarket (Solana USDC → CCTP → user's Polymarket bridge address on Polygon → pUSD)", () => {
  it("burns to the user's own bridge address with the guard pinned to exactly that recipient", async () => {
    const { d, signedWith } = deps();
    const r = await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, d);
    expect(signedWith).toEqual([[{ domain: 7, recipient: BRIDGE }]]);
    expect(r).toMatchObject({ status: "done", signature: "SIG", bridgeAddress: BRIDGE });
    // maxFee = ceil(5e6 · 1bp) + forward fee → user receives ≈ $4.94 at the bridge
    expect(r.expectedUsd).toBeCloseTo((5_000_000 - 500 - 59_237) / 1e6, 6);
  });

  it("refuses amounts that would land under the bridge's $2 minimum", async () => {
    await expect(fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 2 }, deps().d)).rejects.toThrow(/minimum/);
  });

  it("a burn that fails to land is reported failed; an unconfirmed forward is pending (never re-sent blindly)", async () => {
    expect((await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ status: "failed" }).d)).status).toBe("failed");
    expect((await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ complete: false }).d)).status).toBe("pending");
  });

  // After the tx may have been broadcast, an error must not read as "refused" (the user would press again and pay twice).
  it("an ambiguous send error (timeout) returns pending with the tx signature, not a throw", async () => {
    const r = await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ send: async () => { throw new Error("fetch failed: timeout"); } }).d);
    expect(r.status).toBe("pending");
    expect(r.signature).toBe("SIGNED_SIG");
  });
  it("a pre-broadcast rejection (simulation failed) still throws, so the API can say refused", async () => {
    await expect(
      fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ send: async () => { throw new Error("Transaction simulation failed: insufficient funds"); } }).d),
    ).rejects.toThrow(/simulation failed/);
  });
  it("errors while polling a sent burn return pending with the signature", async () => {
    expect(await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ statusThrows: true }).d)).toMatchObject({ status: "pending", signature: "SIG" });
    expect(await fundPolymarket({ owner: OWNER, depositWallet: "0xdw", amountUsd: 5 }, deps({ irisThrows: true }).d)).toMatchObject({ status: "pending", signature: "SIG" });
  });
});

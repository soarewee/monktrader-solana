import { describe, expect, it, vi } from "vitest";
import { computeMaxFee } from "../src/funding/cctp/iris.js";
import { feePayerSignature, pollUntil, sendSolanaToHyperCore, type SolanaSender } from "../src/funding/transfers.js";
import { testSolanaSigner } from "./_solSigner.js";
import type { SolanaTxSigner } from "../src/rails/RailAdapter.js";

const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
const EVM = "0x847eE52a4487d2248b6990dE331D9a9F220f2317";
const fees = { fastMinimumFeeBps: 1, forwardFeeHigh: 247_677n };

const sender = (): SolanaSender & { sent: string[] } => {
  const sent: string[] = [];
  return {
    sent,
    latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 10n }),
    send: async (tx) => (sent.push(tx), "SIG123"),
    status: async () => "confirmed",
    blockHeight: async () => 1n,
  };
};
const signer = () => testSolanaSigner();

describe("sendSolanaToHyperCore", () => {
  it("builds the burn, has the signer sign it, sends once, returns signature + amounts", async () => {
    const s = sender();
    const g = await signer();
    let before: string | undefined;
    const r = await sendSolanaToHyperCore({ signer: g, sender: s, fees, amountUsd: 5, hyperCoreRecipient: EVM, beforeBroadcast: async (sig) => { before = sig; expect(s.sent).toHaveLength(0); } });
    expect(r).toEqual({ signature: "SIG123", amount: 5_000_000n, maxFee: computeMaxFee(5_000_000n, fees), lastValidBlockHeight: 10n });
    expect(g.signed).toHaveLength(1);
    expect(s.sent).toEqual([g.signed[0]]);
    expect(before).toBe(feePayerSignature(g.signed[0]!, g.address)); // tx id known before broadcast
  });

  it("refuses an amount that doesn't exceed the max fee", async () => {
    await expect(sendSolanaToHyperCore({ signer: await signer(), sender: sender(), fees, amountUsd: 0.2, hyperCoreRecipient: EVM })).rejects.toThrow(/fee/);
  });
});

describe("pollUntil", () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };
  it("returns the first defined value", async () => {
    const vals = [undefined, undefined, 7];
    expect(await pollUntil(async () => vals.shift(), { timeoutMs: 10_000, pollMs: 1000, ...clock() })).toBe(7);
  });
  it("returns undefined after the timeout", async () => {
    const check = vi.fn(async () => undefined);
    expect(await pollUntil(check, { timeoutMs: 3000, pollMs: 1000, ...clock() })).toBeUndefined();
    expect(check.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
  it("retries through transient errors", async () => {
    let n = 0;
    expect(await pollUntil(async () => { if (++n === 1) throw new Error("rpc"); return "ok"; }, { timeoutMs: 5000, pollMs: 1000, ...clock() })).toBe("ok");
  });
});

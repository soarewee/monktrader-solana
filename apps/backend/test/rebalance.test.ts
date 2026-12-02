import { describe, expect, it, vi } from "vitest";
import { CCTP } from "../src/funding/cctp/constants.js";
import { RebalanceExecutor, RebalanceInProgressError, SignerMissingError, type RebalanceDeps } from "../src/funding/rebalance.js";
import { associatedTokenAddress } from "../src/funding/solanaAta.js";
import type { SolanaSender } from "../src/funding/transfers.js";
import type { SolanaTxSigner } from "../src/rails/RailAdapter.js";
import { MemoryRebalanceState } from "../src/funding/rebalanceState.js";
import { testSolanaSigner } from "./_solSigner.js";
import { feePayerSignature } from "../src/funding/transfers.js";

const SOL = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
const EVM = "0x847eE52a4487d2248b6990dE331D9a9F220f2317";
const addresses = { evm: EVM, sol: SOL };
const fees = { fastMinimumFeeBps: 1, forwardFeeHigh: 247_677n };
const signer: SolanaTxSigner = await testSolanaSigner();
const toHc = { direction: "solana->hypercore" as const, amountUsd: 5, feeUsd: 0.35, reason: "hypercore short $4.65" };

type Opts = {
  status?: () => Promise<"confirmed" | "failed" | "pending">;
  blockHeight?: () => Promise<bigint>;
  iris?: () => Promise<{ complete: boolean; feeExecuted?: bigint }>;
  send?: () => Promise<string>;
  timeoutMs?: number;
  state?: MemoryRebalanceState;
};

function setup(o: Opts = {}) {
  let t = 0;
  let n = 0;
  const sender: SolanaSender = {
    latestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n }),
    send: vi.fn(o.send ?? (async () => `SIG${++n}`)),
    status: vi.fn(o.status ?? (async () => "confirmed" as const)),
    blockHeight: vi.fn(o.blockHeight ?? (async () => 50n)),
  };
  const transferStatus = vi.fn(o.iris ?? (async () => ({ complete: true, feeExecuted: 248_364n })));
  const deps: RebalanceDeps = {
    fees: async () => fees,
    sender,
    transferStatus,
    usdcMint: CCTP.solana.usdcMint.mainnet,
    timeoutMs: o.timeoutMs ?? 60_000,
    pollMs: 1000,
    ...(o.state ? { state: o.state } : {}),
    sleep: async (ms) => void (t += ms),
    now: () => t,
  };
  return { ex: new RebalanceExecutor(deps), sender, transferStatus, advance: (ms: number) => void (t += ms) };
}

describe("RebalanceExecutor", () => {
  it("no step or a skip step → nothing_to_do, nothing sent", async () => {
    const { ex, sender } = setup();
    expect(await ex.run("u", undefined, { addresses })).toEqual({ status: "nothing_to_do", reason: "balances already cover the basket" });
    expect(await ex.run("u", { skip: true, reason: "below minimum" }, { addresses })).toEqual({ status: "nothing_to_do", reason: "below minimum" });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("done only when Circle reports the forward complete; credited = amount − feeExecuted", async () => {
    let calls = 0;
    const { ex, sender, transferStatus } = setup({ iris: async () => (++calls < 3 ? { complete: false } : { complete: true, feeExecuted: 248_364n }) });
    const r = await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(r).toEqual({ status: "done", direction: "solana->hypercore", signature: "SIG1", credited: 4.751636 });
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(transferStatus).toHaveBeenCalledWith("SIG1");
  });

  it("tx never confirms and its blockhash expires → failed: dropped (nothing moved, retry allowed)", async () => {
    const { ex, sender } = setup({ status: async () => "pending", blockHeight: async () => 101n });
    const r = await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(r).toEqual({ status: "failed", direction: "solana->hypercore", signature: "SIG1", reason: "dropped" });
    await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(sender.send).toHaveBeenCalledTimes(2); // no in-flight record for a dropped tx
  });

  it("tx fails on-chain → failed: reverted", async () => {
    const { ex } = setup({ status: async () => "failed" });
    expect(await ex.run("u", toHc, { addresses, solanaSigner: signer })).toMatchObject({ status: "failed", reason: "reverted" });
  });

  it("confirmed but forward not complete in time → timeout with minCredit; next call is in_flight and sends nothing", async () => {
    let complete = false;
    const { ex, sender } = setup({ iris: async () => (complete ? { complete: true, feeExecuted: 248_364n } : { complete: false }), timeoutMs: 5000 });
    const r = await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(r).toEqual({ status: "timeout", direction: "solana->hypercore", signature: "SIG1", minCredit: 4.751823 });
    // in-flight is keyed by the real tx id (fee payer signature), recorded before broadcast
    const realSig = feePayerSignature((signer as unknown as { signed: string[] }).signed.at(-1)!, signer.address);
    expect(await ex.run("u", toHc, { addresses, solanaSigner: signer })).toEqual({ status: "in_flight", signature: realSig, minCredit: 4.751823 });
    expect(sender.send).toHaveBeenCalledTimes(1);
    complete = true; // Circle finishes later → the user can rebalance again
    expect((await ex.run("u", toHc, { addresses, solanaSigner: signer })).status).toBe("done");
    expect(sender.send).toHaveBeenCalledTimes(2);
  });

  it("in-flight record expires after its TTL", async () => {
    const { ex, sender, advance } = setup({ iris: async () => ({ complete: false }), timeoutMs: 1000 });
    await ex.run("u", toHc, { addresses, solanaSigner: signer });
    advance(11 * 60_000);
    await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(sender.send).toHaveBeenCalledTimes(2);
  });

  it("hypercore->solana → needs_user_signature with exact params; nothing server-signed", async () => {
    const { ex, sender } = setup();
    const r = await ex.run("u", { direction: "hypercore->solana", amountUsd: 20.5, feeUsd: 0.5, reason: "solana short" }, { addresses, solanaSigner: signer });
    if (r.status !== "needs_user_signature") throw new Error(r.status);
    expect(r.action.method).toBe("sendToEvmWithData");
    expect(r.action.params).toMatchObject({ token: "USDC", amount: "20.5", destinationChainId: 5, addressEncoding: "base58" });
    expect(r.action.params.destinationRecipient).toBe(await associatedTokenAddress(SOL, CCTP.solana.usdcMint.mainnet));
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("missing Solana signer → SignerMissingError, nothing sent", async () => {
    const { ex, sender } = setup();
    await expect(ex.run("u", toHc, { addresses })).rejects.toBeInstanceOf(SignerMissingError);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("lock: concurrent real transfers refused; released after success and after a throw", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    const { ex, sender } = setup({ send: async () => { if (first) { first = false; await gate; } return "SIGX"; } });
    const p = ex.run("u", toHc, { addresses, solanaSigner: signer });
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledTimes(1)); // first run now holds the gate
    await expect(ex.run("u", toHc, { addresses, solanaSigner: signer })).rejects.toBeInstanceOf(RebalanceInProgressError);
    expect((await ex.run("other", toHc, { addresses, solanaSigner: signer })).status).toBe("done"); // other users unaffected
    release();
    expect((await p).status).toBe("done");
    expect((await ex.run("u", toHc, { addresses, solanaSigner: signer })).status).toBe("done"); // released after success
    expect(sender.send).toHaveBeenCalledTimes(3);

    let fail = true;
    const f = setup({ send: async () => { if (fail) { fail = false; throw new Error("rpc down"); } return "SIGY"; } });
    await expect(f.ex.run("u", toHc, { addresses, solanaSigner: signer })).rejects.toThrow("rpc down");
    expect((await f.ex.run("u", toHc, { addresses, solanaSigner: signer })).status).toBe("done"); // released after throw
  });

  it("records the in-flight transfer BEFORE broadcasting (crash-safe no-resend)", async () => {
    const state = new MemoryRebalanceState();
    let seenAtSend: unknown;
    const { ex } = setup({ state, send: async () => { seenAtSend = await state.getInFlight("u"); return "SIG1"; } });
    await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(seenAtSend).toMatchObject({ minCredit: 4.751823 });
  });

  it("dropped tx clears the pre-recorded in-flight entry", async () => {
    const state = new MemoryRebalanceState();
    const { ex } = setup({ state, status: async () => "pending", blockHeight: async () => 101n });
    await ex.run("u", toHc, { addresses, solanaSigner: signer });
    expect(await state.getInFlight("u")).toBeUndefined();
  });

  it("lost the lock before sending (stale takeover) → nothing sent", async () => {
    const state = new MemoryRebalanceState();
    const { ex, sender } = setup({ state });
    const orig = state.stillHolds.bind(state);
    state.stillHolds = async () => false;
    await expect(ex.run("u", toHc, { addresses, solanaSigner: signer })).rejects.toThrow(/lock/);
    expect(sender.send).not.toHaveBeenCalled();
    state.stillHolds = orig;
  });

  it("an unlock failure does not hide the transfer outcome", async () => {
    const state = new MemoryRebalanceState();
    state.unlock = async () => { throw new Error("db blip"); };
    const { ex } = setup({ state });
    expect((await ex.run("u", toHc, { addresses, solanaSigner: signer })).status).toBe("done");
  });

  it("a send rejected at preflight (nothing broadcast) clears the in-flight record — no 10-min lockout", async () => {
    const state = new MemoryRebalanceState();
    const { ex } = setup({ state, send: async () => { throw new Error("Transaction simulation failed: Attempt to debit an account but found no record of a prior credit"); } });
    await expect(ex.run("u", toHc, { addresses, solanaSigner: signer })).rejects.toThrow(/simulation failed/);
    expect(await state.getInFlight("u")).toBeUndefined();
  });

  it("an ambiguous send error (timeout) keeps the in-flight record (the tx may have landed)", async () => {
    const state = new MemoryRebalanceState();
    const { ex } = setup({ state, send: async () => { throw new Error("The operation was aborted due to timeout"); } });
    await expect(ex.run("u", toHc, { addresses, solanaSigner: signer })).rejects.toThrow(/timeout/);
    expect(await state.getInFlight("u")).toBeDefined();
  });
});

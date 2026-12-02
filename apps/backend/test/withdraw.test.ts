import { describe, expect, it } from "vitest";
import { buildSendToSolanaParams, HYPERCORE_SOLANA_FORWARD_FEE_USDC } from "../src/funding/hyperCoreWithdraw.js";
import { encodeSolanaAtaHook } from "../src/funding/cctp/hookData.js";
import { associatedTokenAddress } from "../src/funding/solanaAta.js";
import { CCTP } from "../src/funding/cctp/constants.js";

const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";

describe("buildSendToSolanaParams", () => {
  it("fills sendToEvmWithData fields for Solana with the owner's USDC ATA and ATA-create hook", async () => {
    const mint = CCTP.solana.usdcMint.mainnet;
    const p = await buildSendToSolanaParams({ amountUsd: 10, solanaOwner: OWNER, usdcMint: mint, sourceDex: "spot" });
    expect(p).toMatchObject({
      token: "USDC",
      amount: "10",
      sourceDex: "spot",
      addressEncoding: "base58",
      destinationChainId: 5,
      gasLimit: 200000,
    });
    expect(p.destinationRecipient).toBe(await associatedTokenAddress(OWNER, mint));
    expect(p.destinationRecipient).not.toBe(OWNER);
    expect(p.data).toBe("0x" + Buffer.from(encodeSolanaAtaHook(OWNER)).toString("hex"));
  });

  it("rejects amounts that don't exceed the forwarding fee", async () => {
    expect(HYPERCORE_SOLANA_FORWARD_FEE_USDC).toBe(0.5);
    await expect(buildSendToSolanaParams({ amountUsd: 0.5, solanaOwner: OWNER, usdcMint: "x", sourceDex: "" })).rejects.toThrow(/exceeds? .*forwarding fee/);
  });

  it("formats amounts without float noise", async () => {
    const p = await buildSendToSolanaParams({ amountUsd: 1.1 + 2.2, solanaOwner: OWNER, usdcMint: CCTP.solana.usdcMint.mainnet, sourceDex: "" });
    expect(p.amount).toBe("3.3");
  });
});

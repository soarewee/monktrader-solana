import { describe, expect, it } from "vitest";
import { CCTP } from "../../src/funding/cctp/constants.js";
import { IrisClient } from "../../src/funding/cctp/iris.js";

describe("Iris (live)", () => {
  it("returns Solana→HyperEVM fast fee with forwarding", async () => {
    const f = await new IrisClient(CCTP.iris.mainnet).fees(5, 19, { forward: true, hyperCoreDeposit: true });
    expect(f.fastMinimumFeeBps).toBeGreaterThanOrEqual(0);
    expect(f.forwardFeeHigh).toBeGreaterThan(0n);
    expect(f.forwardFeeHigh).toBeLessThan(2_000_000n); // < $2 sanity
  });
});

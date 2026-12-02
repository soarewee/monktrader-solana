import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildEvmServerPolicy } from "../src/privy/policies.js";
import { limitlessHeaders } from "../src/rails/prediction/limitless/auth.js";
import { buildBuyOrder, limitlessSubmit } from "../src/rails/prediction/limitless/trade.js";

const EOA = "0x8f3cF7ad23Cd3CaDbD9735AFf958023239c6A063";

describe("limitlessHeaders", () => {
  it("signs `ts\\nMETHOD\\npath\\nbody` with the base64 secret (standard base64)", () => {
    const secret = Buffer.from("k").toString("base64");
    const h = limitlessHeaders({ tokenId: "tid", secret }, "POST", "/orders", '{"x":1}', "2026-11-28T00:00:00.000Z");
    const sig = createHmac("sha256", Buffer.from(secret, "base64")).update('2026-11-28T00:00:00.000Z\nPOST\n/orders\n{"x":1}').digest("base64");
    expect(h).toEqual({ "lmts-api-key": "tid", "lmts-timestamp": "2026-11-28T00:00:00.000Z", "lmts-signature": sig });
  });
});

describe("buildBuyOrder (FAK)", () => {
  const venueData = { slug: "trump-out-2027", tokenId: "123", exchange: "0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", feeModule: "0xFEE", negRiskAdapter: null };

  it("spends the quote budget (makerAmount) and protects a minimum share count at the worst allowed price", () => {
    const o = buildBuyOrder({ maker: EOA, usd: 10, avgPrice: 0.4, maxSlippageBps: 100, venueData, salt: 42n });
    expect(o.typedData.domain).toEqual({ name: "Limitless CTF Exchange", version: "1", chainId: 8453, verifyingContract: venueData.exchange });
    expect(o.typedData.primaryType).toBe("Order");
    const m = o.typedData.message;
    expect(m).toMatchObject({ maker: EOA, signer: EOA, taker: "0x0000000000000000000000000000000000000000", tokenId: 123n, expiration: 0n, nonce: 0n, side: 0, signatureType: 0, salt: 42n });
    expect(m.makerAmount).toBe(10_000_000n);
    // min shares = 10 / (0.4 · 1.01)
    expect(Number(m.takerAmount) / 1e6).toBeCloseTo(10 / 0.404, 5);
    // New venues (fee module present) sign feeRateBps = 0.
    expect(m.feeRateBps).toBe(0n);
  });
});

describe("limitlessSubmit", () => {
  const venueData = { slug: "trump-out-2027", tokenId: "123", exchange: "0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", feeModule: "0xFEE", negRiskAdapter: null };
  const quote = { venue: "limitless" as const, marketId: "trump-out-2027", outcome: "yes" as const, usd: 10, avgPrice: 0.4, contracts: 24.5, feeUsd: 0.24, slippageBps: 0, venueData };
  const signer = { address: EOA, signTypedData: async () => "0xsig" };
  const run = (execution: Record<string, unknown> | Error) =>
    limitlessSubmit(quote, {
      profileId: 77, signer, maxSlippageBps: 100, salt: 1n,
      postOrder: async (body) => { if (execution instanceof Error) throw execution; return { order: { id: "ord-1" }, execution, body } as never; },
    });

  it("matched → filled; DELAYED (taker hold) → pending; UNMATCHED → rejected; transport error → unknown", async () => {
    expect(await run({ matched: true, settlementStatus: "MATCHED", totalsRaw: { sharesFilled: "24500000", collateralSpent: "9800000" } })).toMatchObject({ status: "filled", ref: "ord-1", filledSize: 24.5 });
    expect((await run({ matched: false, settlementStatus: "DELAYED" })).status).toBe("pending");
    expect((await run({ matched: false, settlementStatus: "UNMATCHED" })).status).toBe("rejected");
    expect((await run(new Error("ECONNRESET"))).status).toBe("unknown");
  });

  it("posts the signed order on behalf of the user's sub-account with a deterministic clientOrderId", async () => {
    let posted: Record<string, unknown> | undefined;
    await limitlessSubmit(quote, {
      profileId: 77, signer, maxSlippageBps: 100, salt: 5n,
      postOrder: async (body) => { posted = body; return { order: { id: "x" }, execution: { matched: false, settlementStatus: "UNMATCHED" } }; },
    });
    expect(posted).toMatchObject({ orderType: "FAK", marketSlug: "trump-out-2027", ownerId: 77, onBehalfOf: 77 });
    expect((posted!.order as Record<string, unknown>).signature).toBe("0xsig");
    expect(typeof posted!.clientOrderId).toBe("string");
  });
});

describe("Privy EVM policy", () => {
  it("adds a Limitless Order rule pinned to Base and the allowlisted exchanges only when given", () => {
    expect(buildEvmServerPolicy().rules).toHaveLength(1);
    const p = buildEvmServerPolicy({ limitlessExchanges: ["0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5"] });
    const rule = p.rules.find((r) => r.name.includes("Limitless"))!;
    expect(rule.method).toBe("eth_signTypedData_v4");
    expect(rule.conditions).toEqual(expect.arrayContaining([
      { field_source: "ethereum_typed_data_domain", field: "chainId", operator: "eq", value: "8453" },
      { field_source: "ethereum_typed_data_domain", field: "verifyingContract", operator: "in", value: ["0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", "0x05c748e2f4dcde0ec9fa8ddc40de6b867f923fa5"] },
    ]));
  });
});

import { decodeFunctionData, parseAbi } from "viem";
import { LimitlessPartnerClient, limitlessApprovalTxs } from "../src/rails/prediction/limitless/client.js";

describe("LimitlessPartnerClient", () => {
  it("registers an EOA sub-account with the user's personal_sign proof and HMAC headers", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => { seen.push({ url, init }); return new Response(JSON.stringify({ profileId: 77 })); };
    const c = new LimitlessPartnerClient({ tokenId: "t", secret: Buffer.from("s").toString("base64") }, { fetch: fetchFn, now: () => new Date("2026-11-28T00:00:00Z") });
    expect(await c.createSubAccount(EOA, "Sign me", "0xsig")).toEqual({ profileId: 77 });
    const h = seen[0]!.init!.headers as Record<string, string>;
    expect(seen[0]!.url).toBe("https://api.limitless.exchange/profiles/partner-accounts");
    expect(h).toMatchObject({ "x-account": EOA, "x-signing-message": `0x${Buffer.from("Sign me").toString("hex")}`, "x-signature": "0xsig", "lmts-api-key": "t" });
  });
});

describe("limitlessApprovalTxs", () => {
  it("approves USDC to the exchange and fee module and positions to the exchange — nothing else", () => {
    const txs = limitlessApprovalTxs({ usdc: "0xUSDC", ctf: "0xCTF", exchange: "0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", feeModule: "0x7B6ffe5bA8B5ec7afB0AaBaE629D12dA5bC62565" });
    expect(txs.map((t) => t.to)).toEqual(["0xUSDC", "0xUSDC", "0xCTF"]);
    const abi = parseAbi(["function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)"]);
    expect(txs.map((t) => decodeFunctionData({ abi, data: t.data as `0x${string}` }).functionName)).toEqual(["approve", "approve", "setApprovalForAll"]);
  });
});

import { MemoryLimitlessAccounts } from "../src/rails/prediction/limitless/client.js";
import { limitlessLiveFor } from "../src/rails/prediction/limitless/wire.js";

describe("limitlessLiveFor", () => {
  const venueData = { slug: "trump-out-2027", tokenId: "123", exchange: "0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", feeModule: "0xFEE", negRiskAdapter: null };
  const quote = { venue: "limitless" as const, marketId: "trump-out-2027", outcome: "yes" as const, usd: 10, avgPrice: 0.4, contracts: 24.5, feeUsd: 0.24, slippageBps: 0, venueData };

  it("rejects until the user's EOA is registered as our sub-account, and without an EVM server signer", async () => {
    const accounts = new MemoryLimitlessAccounts();
    const live = limitlessLiveFor("u1", { accounts, postOrder: async () => { throw new Error("must not post"); } });
    expect(await live.submit(quote, { owner: {}, signers: {} })).toMatchObject({ status: "rejected", reason: expect.stringMatching(/onboarding required/) });
    await accounts.put({ userId: "u1", eoa: EOA, profileId: 77 });
    expect(await live.submit(quote, { owner: {}, signers: {} })).toMatchObject({ status: "rejected", reason: expect.stringMatching(/EVM server signer/) });
  });

  it("signs with the user's Privy EVM wallet and posts on behalf of their profile", async () => {
    const accounts = new MemoryLimitlessAccounts();
    await accounts.put({ userId: "u1", eoa: EOA, profileId: 77 });
    let posted: Record<string, unknown> | undefined;
    const live = limitlessLiveFor("u1", { accounts, postOrder: async (b) => { posted = b; return { order: { id: "o" }, execution: { matched: true, totalsRaw: { sharesFilled: "24500000", collateralSpent: "9800000" } } }; } });
    const evm = { kind: "evm" as const, address: EOA, wallet: { address: EOA, signTypedData: async () => "0xsig" }, sign: async () => "" };
    expect((await live.submit(quote, { owner: {}, signers: { evm } })).status).toBe("filled");
    expect(posted).toMatchObject({ onBehalfOf: 77, ownerId: 77 });
  });
});

describe("review fixes — Limitless amounts and policy", () => {
  it("signs gross collateral (budget minus fee) and min shares at the worst price, since the fee module charges on top", () => {
    const venueData = { slug: "s", tokenId: "1", exchange: "0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", feeModule: "0xFEE", negRiskAdapter: null };
    const o = buildBuyOrder({ maker: EOA, usd: 10, feeUsd: 0.25, avgPrice: 0.5, maxSlippageBps: 100, venueData, salt: 1n });
    expect(o.typedData.message.makerAmount).toBe(9_750_000n);
    expect(Number(o.typedData.message.takerAmount) / 1e6).toBeCloseTo(9.75 / 0.505, 5);
  });

  it("the policy rule pins the Order primary type and lists exchanges in both cases", () => {
    const p = buildEvmServerPolicy({ limitlessExchanges: ["0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5"] });
    const rule = p.rules.find((r) => r.name.includes("Limitless"))!;
    const msg = rule.conditions.find((c) => c.field_source === "ethereum_typed_data_message") as { typed_data: { primary_type: string } } | undefined;
    expect(msg?.typed_data.primary_type).toBe("Order");
    const vc = rule.conditions.find((c) => (c as { field?: string }).field === "verifyingContract") as { value: string[] };
    expect(vc.value).toEqual(expect.arrayContaining(["0x05c748E2f4DcDe0ec9Fa8DDc40DE6b867f923fa5", "0x05c748e2f4dcde0ec9fa8ddc40de6b867f923fa5"]));
  });
});

import { describe, expect, it, vi } from "vitest";
import { buildSolanaServerPolicy, SOLANA_BASE_PROGRAMS } from "../src/privy/policies.js";
import { PrivySolanaSigner, userWallets } from "../src/signers/privy.js";

describe("server signer policies", () => {
  it("Solana: DENY direct System/Token transfers, approvals and authority changes (DENY wins)", () => {
    const p = buildSolanaServerPolicy();
    const deny = p.rules.filter((r) => r.action === "DENY");
    expect(deny.map((r) => r.method)).toEqual(["signTransaction", "signTransaction"]);
    expect(deny).toContainEqual(expect.objectContaining({
      conditions: [{ field_source: "solana_system_program_instruction", field: "instructionName", operator: "in", value: expect.arrayContaining(["Transfer", "TransferWithSeed", "Assign"]) }],
    }));
    expect(deny).toContainEqual(expect.objectContaining({
      conditions: [{ field_source: "solana_token_program_instruction", field: "instructionName", operator: "in", value: expect.arrayContaining(["Transfer", "TransferChecked", "Approve", "ApproveChecked", "SetAuthority"]) }],
    }));
  });

  it("Solana: transactions only through allowlisted programs (messages are only Pacifica order types, tested with Pacifica)", () => {
    const p = buildSolanaServerPolicy(["Extra111111111111111111111111111111111111111"]);
    expect(p).toMatchObject({ version: "1.0", chain_type: "solana" });
    const allow = p.rules.filter((r) => r.action === "ALLOW" && r.method === "signTransaction");
    expect(allow).toHaveLength(1);
    expect(p.rules.every((r) => r.method === "signTransaction" || r.method === "signMessage")).toBe(true);
    const r = allow[0]!;
    expect(r).toMatchObject({ method: "signTransaction", action: "ALLOW" });
    const programs = (r.conditions[0] as { value: string[] }).value;
    expect(r.conditions[0]).toMatchObject({ field_source: "solana_program_instruction", field: "programId", operator: "in" });
    for (const id of ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "ComputeBudget111111111111111111111111111111", "Extra111111111111111111111111111111111111111", "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp"]) {
      expect(programs).toContain(id);
    }
    expect(new Set(programs).size).toBe(programs.length);
    expect(SOLANA_BASE_PROGRAMS.length).toBeLessThanOrEqual(100);
  });
});

describe("PrivySolanaSigner", () => {
  it("signs via wallets().solana().signTransaction with the authorization key", async () => {
    const signTransaction = vi.fn(async () => ({ signed_transaction: "SIGNED_B64", encoding: "base64" }));
    const privy = { wallets: () => ({ solana: () => ({ signTransaction }) }) } as any;
    const s = new PrivySolanaSigner(privy, { walletId: "w1", address: "Addr", authKey: "wallet-auth:KEY" });
    expect(s.kind).toBe("solana");
    expect(await s.signBase64("UNSIGNED_B64")).toBe("SIGNED_B64");
    expect(signTransaction).toHaveBeenCalledWith("w1", { transaction: "UNSIGNED_B64", authorization_context: { authorization_private_keys: ["wallet-auth:KEY"] } });
  });
});

describe("PrivySolanaSigner guard", () => {
  it("refuses unsafe transactions before calling Privy", async () => {
    const signTransaction = vi.fn(async () => ({ signed_transaction: "X" }));
    const privy = { wallets: () => ({ solana: () => ({ signTransaction }) }) } as any;
    const s = new PrivySolanaSigner(privy, {
      walletId: "w1", address: "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf", authKey: "k",
      guard: { allowedPrograms: ["11111111111111111111111111111111"] },
    });
    // a garbage tx can't be decoded/validated → refused, Privy never called
    await expect(s.signBase64("AAAA")).rejects.toThrow();
    expect(signTransaction).not.toHaveBeenCalled();
  });
});

describe("userWallets", () => {
  it("picks the embedded Solana wallet, ignoring external and EVM ones", async () => {
    const privy = {
      users: () => ({
        _get: async () => ({
          linked_accounts: [
            { type: "wallet", chain_type: "ethereum", address: "0xEXT", wallet_client_type: "metamask", connector_type: "injected" },
            { type: "wallet", id: "evm-1", chain_type: "ethereum", address: "0xEMB", wallet_client_type: "privy", connector_type: "embedded", delegated: true },
            { type: "wallet", id: "sol-1", chain_type: "solana", address: "SolEMB", wallet_client_type: "privy", connector_type: "embedded", delegated: false },
            { type: "email", address: "a@b.c" },
          ],
        }),
      }),
    } as any;
    expect(await userWallets(privy, "did:privy:u")).toEqual({ solana: { id: "sol-1", address: "SolEMB", delegated: false } });
  });
});

describe("userWallets prefers the delegated wallet (I8)", () => {
  it("picks a later delegated embedded wallet over an earlier non-delegated one", async () => {
    const privy = { users: () => ({ _get: async () => ({ linked_accounts: [
      { type: "wallet", id: "s1", chain_type: "solana", address: "S1", wallet_client_type: "privy", connector_type: "embedded", delegated: false },
      { type: "wallet", id: "s2", chain_type: "solana", address: "S2", wallet_client_type: "privy", connector_type: "embedded", delegated: true },
    ] }) }) } as any;
    expect((await userWallets(privy, "u")).solana).toEqual({ id: "s2", address: "S2", delegated: true });
  });
});

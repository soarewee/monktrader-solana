import { describe, expect, it, vi } from "vitest";
import { userWallets } from "../src/signers/privy.js";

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

import { describe, expect, it } from "vitest";
import { userWallets } from "../src/signers/privy.js";

const privyWith = (linked_accounts: unknown[]) => ({ users: () => ({ _get: async () => ({ linked_accounts }) }) }) as any;
const embedded = { type: "wallet", chain_type: "solana", address: "SolEMB", wallet_client_type: "privy", connector_type: "embedded" };

describe("userWallets", () => {
  it("uses the Privy wallet made on login when the user connected no Solana wallet", async () => {
    const privy = privyWith([
      { type: "wallet", chain_type: "ethereum", address: "0xEXT", wallet_client_type: "metamask", connector_type: "injected" },
      { type: "wallet", chain_type: "ethereum", address: "0xEMB", wallet_client_type: "privy", connector_type: "embedded" },
      embedded,
      { type: "email", address: "a@b.c" },
    ]);
    expect(await userWallets(privy, "did:privy:u")).toEqual({ solana: { address: "SolEMB", external: false }, privy: "SolEMB" });
  });

  it("a Solana wallet the user connected wins over the Privy one", async () => {
    const privy = privyWith([embedded, { type: "wallet", chain_type: "solana", address: "Phantom1", wallet_client_type: "phantom", connector_type: "solana_adapter", latest_verified_at: 10 }]);
    expect((await userWallets(privy, "u")).solana).toEqual({ address: "Phantom1", external: true });
    expect((await userWallets(privy, "u")).privy).toBe("SolEMB");
  });

  it("with several connected wallets, the one the user signed in with last", async () => {
    const privy = privyWith([
      { type: "wallet", chain_type: "solana", address: "Old", wallet_client_type: "phantom", connector_type: "solana_adapter", latest_verified_at: 10 },
      { type: "wallet", chain_type: "solana", address: "New", wallet_client_type: "solflare", connector_type: "solana_adapter", latest_verified_at: 20 },
    ]);
    expect((await userWallets(privy, "u")).solana?.address).toBe("New");
  });

  it("no Solana wallet at all", async () => {
    expect(await userWallets(privyWith([{ type: "email", address: "a@b.c" }]), "u")).toEqual({});
  });
});

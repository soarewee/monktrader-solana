import { describe, expect, it, vi } from "vitest";
import { isSolanaTxSigner, type SolanaTxSigner } from "../src/rails/RailAdapter.js";
import { JupiterClient } from "../src/rails/jupiter/client.js";
import { TokenRegistry } from "../src/rails/jupiter/tokens.js";
import { jupiterSpot } from "./_venue.js";

const NOW = 1_700_000_000_000;
const sol: SolanaTxSigner = { kind: "solana", address: "Sol", signBase64: async () => "SIGNED", sign: async () => "SIGNED" };

describe("signer guards", () => {
  it("recognise duck-typed Solana signers by capability", () => {
    expect(isSolanaTxSigner(sol)).toBe(true);
    expect(isSolanaTxSigner({ kind: "solana", address: "x", sign: async () => ({}) } as any)).toBe(false);
  });
});

describe("adapters accept any conforming signer (e.g. Privy)", () => {
  it("Jupiter submit uses a non-LocalSolanaSigner signer", async () => {
    const http = {
      get: async (url: string) =>
        url.includes("/tokens/")
          ? [{ id: "M", symbol: "TSLAx", decimals: 6, isVerified: true, tags: ["stocks", "xstocks"] }]
          : { requestId: "r", inAmount: "10000000", outAmount: "1000000", feeBps: 0, transaction: "TX" },
      post: async () => ({ status: "Success", signature: "s", totalInputAmount: "10000000", totalOutputAmount: "1000000" }),
    };
    const client = new JupiterClient("k", "https://api.jup.ag", http);
    const a = jupiterSpot({ client, tokens: new TokenRegistry(client), owner: "Sol", quoteMint: "USDC", now: () => NOW });
    const leg = { id: "j", entity: "T", productId: "M", rail: "spot" as const, assetClass: "equity" as const, side: "long" as const, weight: 1, sources: [], notionalUsd: 10 };
    const f = await a.submit(await a.buildTx(leg, await a.quote(leg)), sol);
    expect(f.status).toBe("filled");
  });
});

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeyPairFromBytes, getAddressFromPublicKey } from "@solana/kit";
import { webcrypto } from "node:crypto";
import { LocalSolanaSigner } from "../src/signers/localSolana.js";
import { GuardedSolanaSigner } from "../src/signers/guarded.js";
import { SOLANA_BASE_PROGRAMS } from "../src/signers/programs.js";
import { OWNER, tokenTransferIx, tx } from "./_tx.js";

describe("local dev signer behind the guard", () => {
  it("fromKeypairFile loads the address", async () => {
    const pair = (await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
    const pub = new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey));
    const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey));
    const secret = new Uint8Array([...pkcs8.slice(-32), ...pub]);
    const file = join(mkdtempSync(join(tmpdir(), "kp-")), "dev.json");
    writeFileSync(file, JSON.stringify([...secret]));
    const expected = await getAddressFromPublicKey((await createKeyPairFromBytes(secret)).publicKey);
    expect((await LocalSolanaSigner.fromKeypairFile(file)).address).toBe(expected);
  });

  it("GuardedSolanaSigner refuses a top-level token transfer and never calls the inner signer", async () => {
    const inner = { kind: "solana" as const, address: OWNER, signBase64: vi.fn(async (b: string) => b), sign: async () => "" };
    const g = new GuardedSolanaSigner(inner, SOLANA_BASE_PROGRAMS);
    await expect(g.signBase64(tx([tokenTransferIx()]))).rejects.toThrow(/Token Transfer/);
    expect(inner.signBase64).not.toHaveBeenCalled();
    expect(g.address).toBe(OWNER);
  });
});

import { describe, expect, it } from "vitest";
import { buildAdapters } from "../src/cli/buildAdapters.js";
import { loadEnv } from "../src/config/env.js";

const base = {
  PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", ALCHEMY_API_KEY: "x",
  DEV_SOL_ADDRESS: "SolOwner",
};

const hl = (adapters: ReturnType<typeof buildAdapters>) => adapters.find((a) => a.rail === "hyperliquid") as any;

describe("buildAdapters", () => {
  it("builds one adapter per rail", () => {
    expect(buildAdapters(loadEnv(base)).map((a) => a.rail).sort()).toEqual(["hyperliquid", "jupiter-prediction", "jupiter-swap", "prediction"]);
  });

  it("the prediction router connects Polymarket + Limitless, adds Opinion only with a key, and takes the sponsor policy from env", () => {
    const router = (env: Record<string, string>) => buildAdapters(loadEnv({ ...base, ...env })).find((a) => a.rail === "prediction") as any;
    const venues = (r: any) => [...r.venues.keys()].sort();
    expect(venues(router({}))).toEqual(["limitless", "polymarket"]);
    expect(venues(router({ OPINION_API_KEY: "k" }))).toEqual(["limitless", "opinion", "polymarket"]);
    expect(router({}).policy).toEqual({ sponsoredVenues: [], maxSponsorPremiumBps: 0 });
    expect(router({ PREDICTION_SPONSORED_VENUES: "limitless", PREDICTION_MAX_SPONSOR_PREMIUM_BPS: "25" }).policy).toEqual({ sponsoredVenues: ["limitless"], maxSponsorPremiumBps: 25 });
  });

  // Limitless can't trade live without the partner token, so until it arrives it is search-only (like Opinion): the
  // agent must not build takes on a venue the user can never take to real money.
  it("Limitless is executable only when the partner token is configured", () => {
    const lm = (env: Record<string, string>) => (buildAdapters(loadEnv({ ...base, ...env })).find((a) => a.rail === "prediction") as any).venues.get("limitless");
    expect(lm({}).executable).toBe(false);
    expect(lm({ LIMITLESS_TOKEN_ID: "id", LIMITLESS_TOKEN_SECRET: "secret" }).executable).toBe(true);
  });

  it("paper mode prices HL off mainnet even when HL_NETWORK=testnet", () => {
    const a = hl(buildAdapters(loadEnv({ ...base, HL_NETWORK: "testnet", EXECUTION_MODE: "paper" })));
    expect(a.opts.paperMarkets.network).toBe("mainnet");
    expect(a.opts.liveMarkets.network).toBe("testnet");
  });

  it("live mode prices HL off HL_NETWORK", () => {
    const a = hl(buildAdapters(loadEnv({ ...base, HL_NETWORK: "testnet", EXECUTION_MODE: "live" })));
    expect(a.opts.paperMarkets.network).toBe("testnet");
    expect(a.opts.liveMarkets.network).toBe("testnet");
  });

  it("wires an optional builder fee", () => {
    const a = hl(buildAdapters(loadEnv({ ...base, HL_BUILDER_ADDRESS: "0x0000000000000000000000000000000000000001", HL_BUILDER_FEE_TENTHS_BP: "10" })));
    expect(a.opts.builder).toEqual({ address: "0x0000000000000000000000000000000000000001", feeTenthsBp: 10 });
  });

  it("requires a Solana owner for Jupiter rails", () => {
    const { DEV_SOL_ADDRESS: _, ...noOwner } = base;
    expect(() => buildAdapters(loadEnv(noOwner))).toThrow(/DEV_SOL_ADDRESS/);
  });
});

describe("buildAdapters per-user + live routing (I3/I4)", () => {
  const jup = (a: ReturnType<typeof buildAdapters>) => a.find((x) => x.rail === "jupiter-swap") as any;
  it("solOwner overrides the Jupiter taker", () => {
    expect(jup(buildAdapters(loadEnv(base), { solOwner: "UserSol" })).opts.owner).toBe("UserSol");
  });
  it("live mode restricts Jupiter to Metis routes; paper doesn't", () => {
    expect(jup(buildAdapters(loadEnv({ ...base, EXECUTION_MODE: "live" }))).opts.excludeRouters).toBe("jupiterz,dflow,okx");
    expect(jup(buildAdapters(loadEnv(base))).opts.excludeRouters).toBeUndefined();
  });
});

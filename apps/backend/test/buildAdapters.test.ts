import { describe, expect, it } from "vitest";
import { buildAdapters, buildVenues } from "../src/cli/buildAdapters.js";
import { loadEnv } from "../src/config/env.js";

const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", DEV_SOL_ADDRESS: "SolOwner" };

describe("buildAdapters", () => {
  it("builds one category router per rail", () => {
    expect(buildAdapters(loadEnv(base)).map((a) => a.rail).sort()).toEqual(["earn", "loop", "lp", "perp", "prediction", "spot"]);
  });
  it("the spot router carries Jupiter and Raydium; prediction carries Jupiter", () => {
    const routers = buildAdapters(loadEnv(base));
    expect(routers.find((r) => r.rail === "spot")!.venue("jupiter")).toBeDefined();
    expect(routers.find((r) => r.rail === "spot")!.venue("raydium")).toBeDefined();
    expect(routers.find((r) => r.rail === "perp")!.venue("phoenix")).toBeDefined();
    expect(routers.find((r) => r.rail === "perp")!.venue("pacifica")).toBeDefined();
    expect(routers.find((r) => r.rail === "earn")!.venue("jupiter-lend")).toBeDefined();
    expect(routers.find((r) => r.rail === "earn")!.venue("kamino")).toBeDefined();
    expect(routers.find((r) => r.rail === "prediction")!.venue("jupiter")).toBeDefined();
    expect(routers.find((r) => r.rail === "lp")!.venue("meteora")).toBeDefined();
    expect(routers.find((r) => r.rail === "loop")!.venue("kamino-lend")).toBeDefined();
  });
  it("takes the sponsor policy from env", () => {
    const r = buildAdapters(loadEnv({ ...base, SPONSORED_VENUES: "raydium", MAX_SPONSOR_PREMIUM_BPS: "25" }))[0]!;
    expect(r.policy).toEqual({ sponsoredVenues: ["raydium"], maxSponsorPremiumBps: 25 });
    expect(() => loadEnv({ ...base, SPONSORED_VENUES: "binance" })).toThrow();
  });
  it("requires a Solana owner", () => {
    const { DEV_SOL_ADDRESS: _, ...noOwner } = base;
    expect(() => buildAdapters(loadEnv(noOwner))).toThrow(/DEV_SOL_ADDRESS/);
  });
});

describe("buildVenues per-user + live routing", () => {
  const jup = (env: Record<string, string>, owner = "SolOwner") => buildVenues(loadEnv({ ...base, ...env }), owner).spot[0] as any;
  it("the wallet owner is the Jupiter taker", () => {
    expect(jup({}, "UserSol").opts.owner).toBe("UserSol");
  });
  it("live mode restricts Jupiter to Metis routes; paper doesn't", () => {
    expect(jup({ EXECUTION_MODE: "live" }).opts.excludeRouters).toBe("jupiterz,dflow,okx");
    expect(jup({}).opts.excludeRouters).toBeUndefined();
  });
});

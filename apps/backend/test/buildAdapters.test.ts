import { describe, expect, it } from "vitest";
import { buildAdapters } from "../src/cli/buildAdapters.js";
import { loadEnv } from "../src/config/env.js";

const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", DEV_SOL_ADDRESS: "SolOwner" };

describe("buildAdapters", () => {
  it("builds one adapter per rail", () => {
    expect(buildAdapters(loadEnv(base)).map((a) => a.rail).sort()).toEqual(["jupiter-prediction", "jupiter-swap"]);
  });
  it("requires a Solana owner for Jupiter rails", () => {
    const { DEV_SOL_ADDRESS: _, ...noOwner } = base;
    expect(() => buildAdapters(loadEnv(noOwner))).toThrow(/DEV_SOL_ADDRESS/);
  });
});

describe("buildAdapters per-user + live routing", () => {
  const jup = (a: ReturnType<typeof buildAdapters>) => a.find((x) => x.rail === "jupiter-swap") as any;
  it("solOwner overrides the Jupiter taker", () => {
    expect(jup(buildAdapters(loadEnv(base), { solOwner: "UserSol" })).opts.owner).toBe("UserSol");
  });
  it("live mode restricts Jupiter to Metis routes; paper doesn't", () => {
    expect(jup(buildAdapters(loadEnv({ ...base, EXECUTION_MODE: "live" }))).opts.excludeRouters).toBe("jupiterz,dflow,okx");
    expect(jup(buildAdapters(loadEnv(base))).opts.excludeRouters).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";

const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", ALCHEMY_API_KEY: "x" };

describe("HL_ALLOWED_DEXES", () => {
  it("defaults to trade.xyz, EntropyIO and Paragon (the live USDC-margined HIP-3 dexes)", () => {
    expect(loadEnv(base).HL_ALLOWED_DEXES).toEqual(["xyz", "io", "para"]);
  });
  it("still takes an explicit list", () => {
    expect(loadEnv({ ...base, HL_ALLOWED_DEXES: "xyz" }).HL_ALLOWED_DEXES).toEqual(["xyz"]);
  });
});

describe("catalog sync env", () => {
  it("syncs once a day by default and has no sync token unless set", () => {
    const env = loadEnv(base);
    expect(env.CATALOG_SYNC_HOURS).toBe(24);
    expect(env.CATALOG_SYNC_TOKEN).toBeUndefined();
    expect(loadEnv({ ...base, CATALOG_SYNC_HOURS: "0" }).CATALOG_SYNC_HOURS).toBe(0);
  });
});

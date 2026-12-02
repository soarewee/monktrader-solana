import { describe, expect, it } from "vitest";
import { assertProductionConfig, corsOriginsFromEnv } from "../src/serverConfig.js";
import { loadEnv } from "../src/config/env.js";

const base = { PRIVY_APP_ID: "x", PRIVY_APP_SECRET: "x", JUPITER_API_KEY: "x", HELIUS_RPC_URL: "https://h", ALCHEMY_API_KEY: "x" };

describe("assertProductionConfig", () => {
  it("production without DATABASE_URL refuses to start (state would be lost on restart)", () => {
    expect(() => assertProductionConfig(loadEnv({ ...base, NODE_ENV: "production" }))).toThrow(/DATABASE_URL/);
  });
  it("production with dev auth refuses", () => {
    expect(() => assertProductionConfig(loadEnv({ ...base, NODE_ENV: "production", DATABASE_URL: "postgres://x", AUTH_MODE: "dev" }))).toThrow(/AUTH_MODE/);
  });
  it("production with DATABASE_URL + privy auth is fine; development needs neither", () => {
    expect(() => assertProductionConfig(loadEnv({ ...base, NODE_ENV: "production", DATABASE_URL: "postgres://x" }))).not.toThrow();
    expect(() => assertProductionConfig(loadEnv(base))).not.toThrow();
  });
});

describe("corsOriginsFromEnv", () => {
  it("parses CORS_ORIGINS, defaulting to the local dev servers", () => {
    expect(corsOriginsFromEnv(loadEnv(base))).toEqual(["http://localhost:3000", "http://localhost:5173"]);
    expect(corsOriginsFromEnv(loadEnv({ ...base, CORS_ORIGINS: "https://demo.up.railway.app, https://app.example.com" }))).toEqual(["https://demo.up.railway.app", "https://app.example.com"]);
  });
});

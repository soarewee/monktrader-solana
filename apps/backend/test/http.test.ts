import { describe, expect, it } from "vitest";
import { HttpError } from "../src/lib/http.js";

describe("HttpError", () => {
  it("redacts query strings (API keys) from the message", () => {
    const e = new HttpError(500, "boom", "https://mainnet.helius-rpc.com/?api-key=SECRET123");
    expect(e.message).not.toContain("SECRET123");
    expect(e.message).toContain("https://mainnet.helius-rpc.com/");
  });
  it("redacts path-embedded Alchemy keys", () => {
    const e = new HttpError(500, "boom", "https://arb-mainnet.g.alchemy.com/v2/alch_SECRET456");
    expect(e.message).not.toContain("alch_SECRET456");
  });
});

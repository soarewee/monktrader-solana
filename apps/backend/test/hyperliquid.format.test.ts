import { describe, expect, it } from "vitest";
import { formatPx, formatSz, walkBook } from "../src/rails/hyperliquid/format.js";

describe("formatPx", () => {
  it.each([
    [1234.56, 0, "1234.6"],
    [123456.7, 0, "123457"],
    [0.0012345, 0, "0.001235"],
    [0.012345, 1, "0.01235"],
    [100, 2, "100"],
    [99.99999, 2, "100"],
  ])("formatPx(%d, %d) = %s", (px, sz, want) => {
    expect(formatPx(px, sz, "perp")).toBe(want);
  });

  it("caps decimals at 6 - szDecimals for perps and 8 - szDecimals for spot", () => {
    expect(formatPx(0.123456, 4, "perp")).toBe("0.12");
    expect(formatPx(0.123456, 4, "spot")).toBe("0.1235");
  });
});

describe("formatSz", () => {
  it.each([
    [0.123456, 3, "0.123"],
    [1.0, 3, "1"],
    [0.0004, 3, "0"],
    [12.999, 0, "12"],
  ])("formatSz(%d, %d) = %s", (sz, d, want) => {
    expect(formatSz(sz, d)).toBe(want);
  });
});

describe("walkBook", () => {
  const asks = [
    { px: 100, sz: 1 },
    { px: 101, sz: 1 },
  ];
  it("averages across levels", () => {
    const w = walkBook(asks, 1.5);
    expect(w.filled).toBe(1.5);
    expect(w.worstPx).toBe(101);
    expect(w.avgPx).toBeCloseTo((100 + 0.5 * 101) / 1.5, 10);
  });
  it("reports partial fill when depth is short", () => {
    expect(walkBook(asks, 5).filled).toBe(2);
  });
});

import { describe, expect, it } from "vitest";
import { PhoenixMidFeed, type MidsUpdate } from "../src/rails/perp/phoenixMids.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("PhoenixMidFeed", () => {
  it("serves the pushed mids and stops serving them once the stream goes quiet", async () => {
    let now = 0;
    let push!: (u: MidsUpdate) => void;
    const feed = new PhoenixMidFeed({
      now: () => now,
      maxAgeMs: 20_000,
      open: async function* (signal) {
        while (!signal.aborted) yield await new Promise<MidsUpdate>((r) => (push = r));
      },
    }).start();
    expect(feed.mid("NVDA")).toBeUndefined();
    await tick();
    push({ mids: { NVDA: 134.26, DEAD: 0 } });
    await tick();
    expect(feed.mid("NVDA")).toBe(134.26);
    expect(feed.mid("DEAD")).toBeUndefined();
    expect(feed.mid("TSLA")).toBeUndefined();
    now = 20_001;
    expect(feed.mid("NVDA")).toBeUndefined();
    feed.close();
  });

  it("reconnects after the socket drops", async () => {
    let opens = 0;
    const errors: unknown[] = [];
    const feed = new PhoenixMidFeed({
      sleep: async () => {},
      onError: (e) => errors.push(e),
      open: async function* () {
        if (++opens === 1) throw new Error("socket closed");
        yield { mids: { SOL: 58.9 } };
        await new Promise(() => {});
      },
    }).start();
    for (let i = 0; i < 5 && feed.mid("SOL") === undefined; i++) await tick();
    expect(opens).toBe(2);
    expect(feed.mid("SOL")).toBe(58.9);
    expect(errors).toHaveLength(1);
    feed.close();
  });
});

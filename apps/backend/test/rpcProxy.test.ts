import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/api/app.js";
import { PaperLedger } from "../src/engine/paper/ledger.js";

const headers = { authorization: "Bearer x", "content-type": "application/json" };
function app() {
  const forward = vi.fn(async (body: unknown) => ({ jsonrpc: "2.0", id: (body as { id: number }).id, result: "ok" }));
  const a = createApp({
    adapters: [],
    auth: async () => ({ userId: "alice" }),
    ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "rpc-")), "l.json")),
    solanaRpc: forward,
  });
  return { a, forward };
}
const rpc = (a: ReturnType<typeof app>["a"], method: string) =>
  a.request("/v1/solana/rpc", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: [] }) });

describe("POST /v1/solana/rpc (reads for the browser wallet, our RPC key stays on the server)", () => {
  it("forwards read methods such as simulateTransaction", async () => {
    const { a, forward } = app();
    const r = await rpc(a, "simulateTransaction");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ jsonrpc: "2.0", id: 7, result: "ok" });
    expect(forward).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 7, method: "simulateTransaction", params: [] });
  });

  it("refuses anything that isn't a read, including sending transactions", async () => {
    const { a, forward } = app();
    for (const m of ["sendTransaction", "requestAirdrop", "getProgramAccounts"]) {
      const r = await rpc(a, m);
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ id: 7, error: { code: -32601 } });
    }
    expect(forward).not.toHaveBeenCalled();
  });

  it("requires a login", async () => {
    const a = createApp({ adapters: [], auth: async () => null, ledgerFor: () => new PaperLedger(join(mkdtempSync(join(tmpdir(), "rpc-")), "l.json")), solanaRpc: async () => ({}) });
    const r = await a.request("/v1/solana/rpc", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) });
    expect(r.status).toBe(401);
  });
});

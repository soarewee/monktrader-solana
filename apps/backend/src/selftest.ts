import type { Env } from "./config/env.js";
import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { parseJsonTolerant } from "./lib/http.js";

/**
 * Opt-in (SELFTEST=1) boot diagnostics, logged only: egress country and whether Jupiter Prediction lets this
 * server build an order (no signing, no cost). Never throws.
 */
export async function runSelfTest(env: Env & { SELFTEST?: string }): Promise<void> {
  if (process.env.SELFTEST !== "1") return;
  try {
    const ip = (await (await fetch("https://ipinfo.io/json")).json()) as { country?: string; city?: string };
    console.log(`[selftest] egress ${ip.country} ${ip.city}`);
    const H = { "x-api-key": env.JUPITER_API_KEY, "content-type": "application/json" };
    const B = "https://api.jup.ag/prediction/v1";
    const ev = parseJsonTolerant(await (await fetch(`${B}/events?includeMarkets=true&category=crypto&sortBy=volume&sortDirection=desc&start=0&end=3`, { headers: H })).text()) as {
      data: { markets?: { marketId: string; status: string }[] }[];
    };
    const m = ev.data.flatMap((e) => e.markets ?? []).find((x) => x.status === "open");
    if (!m) return console.log("[selftest] no open market found");
    // SELFTEST_OWNER: any funded public wallet — the order is only built (unsigned), never signed or sent.
    const owner = process.env.SELFTEST_OWNER || env.DEV_SOL_ADDRESS || "";
    const r = await fetch(`${B}/orders`, { method: "POST", headers: H, body: JSON.stringify({ ownerPubkey: owner, marketId: m.marketId, isYes: true, isBuy: true, depositAmount: "5000000" }) });
    const j = parseJsonTolerant(await r.text()) as {
      code?: string; message?: string; transaction?: string; execution?: { context?: { type?: string } };
      order?: { contractsDecimal?: string; orderCostUsd?: string; estimatedTotalFeeUsd?: string; newAvgPriceUsd?: string; payoutUsd?: string };
    };
    const o = j.order;
    console.log(
      `[selftest] prediction POST /orders ${m.marketId} (owner ${owner.slice(0, 6)}…): HTTP ${r.status} ${j.code ?? ""} ${j.message ?? ""}` +
        (j.transaction ? ` | unsigned tx built (${j.transaction.length} b64 chars, exec=${j.execution?.context?.type})` : "") +
        (o ? ` | contracts=${o.contractsDecimal} cost=$${Number(o.orderCostUsd) / 1e6} fee=$${Number(o.estimatedTotalFeeUsd) / 1e6} avg=$${Number(o.newAvgPriceUsd) / 1e6} payout=$${Number(o.payoutUsd) / 1e6}` : ""),
    );
    if (j.transaction) {
      // Which programs/fee payer the order tx uses (needed for the Privy policy + pre-sign guard allowlist).
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(j.transaction));
      const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
        staticAccounts: string[];
        instructions: { programAddressIndex: number }[];
        addressTableLookups?: unknown[];
      };
      const programs = [...new Set(msg.instructions.map((i) => msg.staticAccounts[i.programAddressIndex]))];
      const signers = Object.keys(tx.signatures);
      console.log(`[selftest] prediction tx feePayer=${msg.staticAccounts[0]} signers=${signers.join(",")} alts=${(msg.addressTableLookups ?? []).length} programs=${programs.join(",")}`);
      console.log(`[selftest] prediction execution=${JSON.stringify((j as { execution?: unknown }).execution)} requiredSigners=${JSON.stringify((j as { requiredSigners?: unknown }).requiredSigners)}`);
    }
  } catch (e) {
    console.log(`[selftest] error ${(e as Error).message}`);
  }
}

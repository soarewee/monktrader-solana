/**
 * Paper engine CLI. Real mainnet quotes, virtual fills, JSON ledger.
 *
 *   npm run paper -- examples/baskets/ai-bubble-pops.json
 *   npm run paper:pnl
 */
import { existsSync, readFileSync } from "node:fs";
import { loadEnv } from "../config/env.js";
import { Executor } from "../engine/executor.js";
import { PaperLedger } from "../engine/paper/ledger.js";
import { markToMarket } from "../engine/paper/pnl.js";
import { validateBasket } from "../engine/validate.js";
import { buildAdapters } from "./buildAdapters.js";

for (const f of [".env", ".env.devwallets"]) if (existsSync(f)) process.loadEnvFile(f);
const env = loadEnv();
if (env.EXECUTION_MODE !== "paper") throw new Error("paper CLI requires EXECUTION_MODE=paper");

const adapters = buildAdapters(env);
const byRail = new Map(adapters.map((a) => [a.rail, a]));
const ledger = new PaperLedger(env.PAPER_LEDGER_PATH);
const usd = (n: number) => (Number.isFinite(n) ? n.toFixed(n !== 0 && Math.abs(n) < 1 ? 4 : 2) : "—");

async function run(file: string) {
  const { basket, legs, warnings } = validateBasket(JSON.parse(readFileSync(file, "utf8")));
  const ex = new Executor(adapters, { mode: "paper", allowLive: false });
  const results = await ex.executeBasket(legs);
  const recorded = await ledger.record(basket.id, results);

  console.log(`\nBasket ${basket.id} — $${basket.notionalUsd} (paper, mainnet prices)\n`);
  console.table(
    results.map((r) => ({
      leg: r.leg.id,
      rail: r.leg.rail,
      side: r.leg.outcome ? `${r.leg.side} ${r.leg.outcome}` : r.leg.side,
      usd: r.leg.notionalUsd,
      size: r.fill ? +r.fill.filledSize.toPrecision(6) : "—",
      price: r.fill ? usd(r.fill.avgPrice) : "—",
      fee: r.fill ? usd(r.fill.feeUsd) : "—",
      slipBps: r.quote ? r.quote.slippageBps.toFixed(1) : "—",
      status: r.error ? `ERROR: ${r.error}` : r.fill?.status,
    })),
  );
  for (const r of results) if (r.warning) console.log(`  note ${r.leg.id}: ${r.warning}`);
  for (const w of warnings) console.log(`  ⚠ ${w}`);
  console.log(`\nrecorded ${recorded.length}/${results.length} legs → ${env.PAPER_LEDGER_PATH}`);
}

async function pnl() {
  const positions = await ledger.all();
  if (!positions.length) return console.log("ledger empty — run `npm run paper -- <basket.json>` first");
  const r = await markToMarket(positions, (p) => {
    const a = byRail.get(p.rail);
    if (!a) throw new Error(`no adapter for ${p.rail}`);
    return a.markPrice({ productId: p.productId, outcome: p.outcome, ...(p.venue ? { venue: p.venue } : {}) });
  });
  console.table(
    r.rows.map((x) => ({
      basket: x.basketId,
      leg: x.legId,
      side: x.outcome ? `${x.side} ${x.outcome}` : x.side,
      size: +x.size.toPrecision(6),
      entry: usd(x.entryPrice),
      mark: usd(x.mark),
      fees: usd(x.feesUsd),
      pnl: usd(x.pnlUsd),
    })),
  );
  for (const u of r.unmarked) console.log(`  unmarked ${u.legId}: ${u.error}`);
  console.log(`\nTotal PnL: $${r.totalPnlUsd.toFixed(4)}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "run" && arg) await run(arg);
else if (cmd === "pnl") await pnl();
else {
  console.error("usage: paper run <basket.json> | paper pnl");
  process.exit(1);
}

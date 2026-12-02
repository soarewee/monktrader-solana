import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { useSigners, useWallets } from "@privy-io/react-auth";
import { useCallback, useEffect, useState } from "react";
import { createWalletClient, custom } from "viem";
import { arbitrum } from "viem/chains";
import type { ApiResult } from "./api";

const STEPS: { stage: string; label: string }[] = [
  { stage: "needs_signer", label: "Delegate server signer (lets the backend place your orders — never withdraw)" },
  { stage: "needs_funding", label: "Fund your Solana wallet with USDC" },
  { stage: "needs_deposit", label: "Deposit $10 to Hyperliquid (creates your HL account)" },
  { stage: "deposit_pending", label: "Wait for Hyperliquid to register the deposit" },
  { stage: "needs_signature", label: "Enable Hyperliquid unified account (one signature)" },
  { stage: "ready", label: "Ready to trade live" },
];

type Call = (label: string, path: string, body?: unknown) => Promise<ApiResult>;

export function Onboarding({ call, walletCount, busy }: { call: Call; walletCount: number; busy: string | null }) {
  const [state, setState] = useState<ApiResult | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const { addSigners } = useSigners();
  const { wallets } = useWallets();

  const refresh = useCallback(async () => setState(await call("onboarding", "/v1/onboarding")), [call]);
  useEffect(() => {
    if (walletCount > 0) void refresh();
  }, [walletCount, refresh]);

  const run = async (fn: () => Promise<string>) => {
    setWorking(true);
    setMsg(null);
    try {
      setMsg(await fn());
    } catch (e) {
      setMsg(`✗ ${(e as Error).message}`);
    } finally {
      setWorking(false);
      await refresh();
    }
  };

  const b = state?.ok ? state.body : null;
  const idx = b ? STEPS.findIndex((s) => s.stage === b.stage) : -1;

  const action = () => {
    if (!b) return null;
    const next = b.next;
    switch (b.stage) {
      case "needs_signer":
        return (
          <button className="primary" disabled={working} onClick={() => run(async () => {
            // Skip wallets already delegated so a partial earlier attempt can't block the other wallet.
            if (!b.signers.evm) await addSigners({ address: b.hyperliquid.address, signers: [{ signerId: next.signerId, policyIds: [next.policyIds.evm] }] });
            if (!b.signers.solana) await addSigners({ address: b.solana.address, signers: [{ signerId: next.signerId, policyIds: [next.policyIds.solana] }] });
            return "✓ Server signer delegated for both wallets";
          })}>Delegate signer</button>
        );
      case "needs_funding":
        return (
          <div>
            Send at least <b>${next.minUsd} USDC</b> and <b>{next.minSol} SOL</b> (deposit fee) to <code>{next.address}</code>{" "}
            <button onClick={() => navigator.clipboard.writeText(next.address)}>Copy</button>{" "}
            <button disabled={working} onClick={() => run(async () => "Refreshed")}>I sent it — check</button>
            <div className="muted small">Current balance: ${b.solana.usdc} USDC · {b.solana.sol} SOL</div>
          </div>
        );
      case "needs_deposit":
        return (
          <button className="primary" disabled={working} onClick={() => run(async () => {
            const r = await call("deposit", "/v1/onboarding/deposit", {});
            if (!r.ok) throw new Error(`${r.body?.error?.code ?? r.status}: ${r.body?.error?.message ?? ""}`);
            const o = r.body.outcome;
            if (o.status === "done") return `✓ Deposited — credited $${o.credited.toFixed(2)} (tx ${o.signature.slice(0, 8)}…)`;
            if (o.status === "failed") throw new Error(`deposit failed (${o.reason}) — nothing moved, you can retry`);
            return `… Deposit ${o.status}${o.signature ? ` (tx ${o.signature.slice(0, 8)}…)` : ""} — funds in flight, check again in a minute`;
          })}>Deposit $10 to Hyperliquid</button>
        );
      case "deposit_pending":
        return (
          <span className="warn">
            Deposit sent — Hyperliquid usually shows it within a minute.{" "}
            <button disabled={working} onClick={() => run(async () => "Refreshed")}>Check again</button>
          </span>
        );
      case "unsupported_account":
        return <span className="bad">{next?.message}</span>;
      case "needs_signature":
        return (
          <button className="primary" disabled={working} onClick={() => run(async () => {
            const w = wallets.find((x) => x.address.toLowerCase() === String(b.hyperliquid.address).toLowerCase());
            if (!w) throw new Error("embedded EVM wallet not found");
            const provider = await w.getEthereumProvider();
            const wallet = createWalletClient({ account: w.address as `0x${string}`, chain: arbitrum, transport: custom(provider) });
            // The server says which HL network it reads state from; sign for the same one.
            const exchange = new ExchangeClient({ transport: new HttpTransport({ isTestnet: next.network === "testnet" }), wallet });
            await exchange.userSetAbstraction(next.params);
            return "✓ Unified account enabled";
          })}>Sign: enable unified account</button>
        );
      default:
        return <span className="ok">✓ All set</span>;
    }
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
        <b>Onboarding</b>
        <button disabled={!!busy || working} onClick={refresh}>Refresh</button>
      </div>
      {state && !state.ok && <div className="error">HTTP {state.status} {state.body?.error?.code} {state.body?.error?.message}</div>}
      {b && (
        <>
          <ol className="steps">
            {STEPS.map((s, i) => (
              <li key={s.stage} className={i < idx ? "done" : i === idx ? "current" : "todo"}>
                {i < idx ? "✓ " : ""}{s.label}
              </li>
            ))}
          </ol>
          <div style={{ margin: "10px 0" }}>{action()}</div>
          {msg && <div className={msg.startsWith("✗") ? "error" : msg.startsWith("✓") ? "ok" : "warn"}>{msg}</div>}
          <p className="muted small">
            HL ({b.hyperliquid.network}) account: {b.hyperliquid.role} · mode {b.hyperliquid.abstraction}
            {b.solana.usdc !== undefined ? ` · Solana ${b.solana.usdc} USDC / ${b.solana.sol} SOL` : ""} · signers EVM {b.signers.evm ? "✓" : "✗"} SOL{" "}
            {b.signers.solana ? "✓" : "✗"}
          </p>
        </>
      )}
    </div>
  );
}

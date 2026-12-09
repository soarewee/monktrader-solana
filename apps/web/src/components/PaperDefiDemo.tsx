import { useEffect, useReducer, useState } from "react";
import { pct, signedUsd, times, usd } from "../lib/format";
import { newAccount, previewLoop, previewPool, trade, validPosition, type DemoAccount, type Strategy } from "./paperDefiAccount";
import "./paper-defi.css";

const STORAGE_KEY = "monktrader.paper-defi.v1";
const strategies = {
  loop: { name: "Kamino", title: "Stock loop", logo: "/logos/kamino.png" },
  pool: { name: "Meteora", title: "Liquidity pool", logo: "/logos/meteora.svg" },
};
const money = (cents: number) => usd(cents / 100);

function readAccount(): DemoAccount {
  try {
    const saved: DemoAccount | null = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved && Number.isSafeInteger(saved.cash) && saved.cash >= 0 &&
      (saved.loop === null || validPosition("loop", saved.loop)) &&
      (saved.pool === null || validPosition("pool", saved.pool))) return saved;
  } catch { /* A new tab or unavailable storage starts with fresh paper cash. */ }
  return newAccount();
}

export default function PaperDefiDemo() {
  const [account, dispatch] = useReducer(trade, undefined, readAccount);
  const [strategy, setStrategy] = useState<Strategy>(() => account.pool && !account.loop ? "pool" : "loop");
  const [amount, setAmount] = useState("1000");
  const [leverage, setLeverage] = useState(1.5);
  const [split, setSplit] = useState(50);
  const [receipt, setReceipt] = useState("");
  const position = account[strategy];
  const entered = /^\d+(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : 0;
  const validAmount = Number.isSafeInteger(entered) && entered >= 100;
  const isLoop = strategy === "loop";
  const values = position ?? { principal: validAmount ? entered : 0, setting: isLoop ? leverage : split, nextDay: false };
  const loop = previewLoop(values);
  const pool = previewPool(values);
  const equity = isLoop ? loop.equity : pool.equity;
  const error = !validAmount ? "Enter at least $1, with up to two decimal places." :
    entered > account.cash ? "This amount exceeds your available demo cash." : "";

  useEffect(() => {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(account)); } catch { /* The in-memory demo still works. */ }
  }, [account]);

  function open() {
    if (error || position) return;
    dispatch({ type: "open", strategy, principal: entered, setting: values.setting });
    setReceipt(`${strategies[strategy].name} position opened with ${money(entered)} in paper cash.`);
  }

  function close() {
    dispatch({ type: "close", strategy });
    setReceipt(`${strategies[strategy].name} position closed. ${money(equity)} returned to demo cash.`);
  }

  return (
    <section id="paper-defi" className="frame paper-defi" aria-labelledby="paper-defi-title">
      <header className="pd-header">
        <div><p className="eyebrow">Paper trading demo</p><h3 id="paper-defi-title">Try a DeFi position</h3></div>
        <div className="pd-cash"><span>Available demo cash</span><strong>{money(account.cash)}</strong></div>
      </header>
      <div className="pd-choices" role="group" aria-label="Paper trading strategy">
        {(["loop", "pool"] as const).map((key) => (
          <button type="button" key={key} aria-pressed={strategy === key}
            onClick={() => { setStrategy(key); setReceipt(""); }}>
            <img src={strategies[key].logo} alt="" width={32} height={32} />
            <span><strong>{strategies[key].name}</strong><small>{strategies[key].title}{account[key] ? " · Open" : ""}</small></span>
          </button>
        ))}
      </div>
      <div className="pd-body">
        <div className="pd-controls">
          <h4>{isLoop ? "Loop tokenized Micron" : "Pool SPYx and QQQx"}</h4>
          <p>{isLoop
            ? "Deposit MU, borrow USDC against it, then buy and deposit more MU. The loan magnifies changes in your equity."
            : "Supply both stock tokens to a Meteora pool. Your share of swap fees depends on how much active liquidity you provide."}</p>
          {!position ? (
            <form onSubmit={(event) => { event.preventDefault(); open(); }} noValidate>
              <label className="pd-field">Paper amount (USD)
                <input type="number" inputMode="decimal" min="1" step=".01" max={account.cash / 100}
                  value={amount} onChange={(event) => { setAmount(event.target.value); setReceipt(""); }}
                  aria-invalid={Boolean(error)} aria-describedby={error ? "pd-error" : undefined} />
              </label>
              <label className="pd-field">{isLoop ? "Target exposure" : "SPYx / QQQx allocation"}
                {isLoop ? (
                  <select value={leverage} onChange={(event) => setLeverage(Number(event.target.value))}>
                    {[1.25, 1.5, 2].map((n) => <option key={n} value={n}>{times(n)}</option>)}
                  </select>
                ) : (
                  <select value={split} onChange={(event) => setSplit(Number(event.target.value))}>
                    {[25, 50, 75].map((n) => <option key={n} value={n}>{n}% / {100 - n}%</option>)}
                  </select>
                )}
              </label>
              {error && <small className="bad" id="pd-error">{error}</small>}
              <button type="submit" className="btn btn-ink" disabled={Boolean(error)}>Open paper {isLoop ? "loop" : "pool"}</button>
            </form>
          ) : (
            <div className="pd-actions">
              <p className="fine">{isLoop ? "Sample day assumes MU falls 5% and USDC costs 6% APR."
                : "Sample day holds prices flat and shares $200 in fees with $100,000 of existing in-range liquidity."}</p>
              {!position.nextDay && <button type="button" className="btn btn-line" onClick={() => {
                dispatch({ type: "advance", strategy });
                setReceipt("Sample day applied to your paper position.");
              }}>Simulate one day</button>}
              <button type="button" className="btn btn-ink" onClick={close}>{isLoop ? "Unwind paper loop" : "Withdraw paper liquidity"}</button>
            </div>
          )}
        </div>
        <div className="pd-preview">
          <p className="eyebrow">{position ? position.nextDay ? "Paper position · Day 1" : "Paper position · Open" : "Position preview"}</p>
          <strong className="pd-value">{money(equity)}</strong>
          <small>{position ? "Withdrawable paper equity" : "Starting paper equity"}</small>
          <dl>
            {isLoop ? <>
              <div><dt>MU collateral</dt><dd>{money(loop.collateral)}</dd></div>
              <div><dt>USDC debt</dt><dd>{money(loop.borrowed + loop.interest)}</dd></div>
              <div><dt>Loan to value</dt><dd>{pct(loop.collateral ? (loop.borrowed + loop.interest) / loop.collateral : 0)}</dd></div>
            </> : <>
              <div><dt>SPYx deposit</dt><dd>{money(pool.spy)}</dd></div>
              <div><dt>QQQx deposit</dt><dd>{money(pool.qqq)}</dd></div>
              <div><dt>Swap fees earned</dt><dd>{money(pool.fees)}</dd></div>
            </>}
            {position && <div><dt>Paper gain / loss</dt><dd>{signedUsd((equity - position.principal) / 100)}</dd></div>}
          </dl>
          <small>Illustrative prices and terms. Demo cash stays in this browser tab.</small>
        </div>
      </div>
      <p role="status" className="pd-status">{receipt}</p>
    </section>
  );
}

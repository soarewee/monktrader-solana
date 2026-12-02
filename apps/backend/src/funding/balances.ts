import { postJson } from "../lib/http.js";

interface SolTokenAccounts {
  result?: { value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] };
}

/** USDC (or any mint) the owner holds across its token accounts. */
export async function walletTokenBalance(owner: string, mint: string, rpcUrl: string): Promise<number> {
  const r = await postJson<SolTokenAccounts>(rpcUrl, {
    jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { mint }, { encoding: "jsonParsed" }],
  });
  return (r.result?.value ?? []).reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
}

/** Native SOL balance. */
export async function walletSol(owner: string, rpcUrl: string): Promise<number> {
  const r = await postJson<{ result?: { value: number } }>(rpcUrl, { jsonrpc: "2.0", id: 1, method: "getBalance", params: [owner] });
  return (r.result?.value ?? 0) / 1e9;
}

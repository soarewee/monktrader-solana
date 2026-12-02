import { encodeFunctionData, maxUint256, parseAbi } from "viem";
import { POLYMARKET } from "./constants.js";

export interface WalletCall {
  target: string;
  value: string;
  data: string;
}

/** EIP-712 `Batch` the Deposit Wallet owner signs. Built here, signed by the user in the app (never server-side). */
export interface BatchTypedData {
  domain: { name: "DepositWallet"; version: "1"; chainId: number; verifyingContract: string };
  types: {
    Call: { name: string; type: string }[];
    Batch: { name: string; type: string }[];
  };
  primaryType: "Batch";
  message: { wallet: string; nonce: string; deadline: string; calls: WalletCall[] };
}

const batch = (depositWallet: string, nonce: string, deadline: number, calls: WalletCall[]): BatchTypedData => ({
  domain: { name: "DepositWallet", version: "1", chainId: POLYMARKET.chainId, verifyingContract: depositWallet },
  types: {
    Call: [{ name: "target", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }],
    Batch: [{ name: "wallet", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "calls", type: "Call[]" }],
  },
  primaryType: "Batch",
  message: { wallet: depositWallet, nonce, deadline: String(deadline), calls },
});

/** One call: the wallet authorizes our per-user session signer (trade-only, cannot withdraw) for 180 days. */
export function sessionAuthorizationBatch(p: { depositWallet: string; nonce: string; deadline: number; sessionSigner: string; nowSec: number }) {
  const validUntil = Math.floor(p.nowSec) + POLYMARKET.sessionValiditySec;
  const data = encodeFunctionData({
    abi: parseAbi(["function authorizeSessionSigner(address sessionSigner, uint256 validUntil)"]),
    functionName: "authorizeSessionSigner",
    args: [p.sessionSigner as `0x${string}`, BigInt(validUntil)],
  });
  return { typedData: batch(p.depositWallet, p.nonce, p.deadline, [{ target: p.depositWallet, value: "0", data }]), validUntil };
}

/** The documented trading approvals: pUSD + outcome tokens for Polymarket's exchanges and neg-risk adapter only. */
export function approvalsBatch(p: { depositWallet: string; nonce: string; deadline: number }) {
  const erc20 = parseAbi(["function approve(address spender, uint256 amount)"]);
  const erc1155 = parseAbi(["function setApprovalForAll(address operator, bool approved)"]);
  const approve = (token: string, spender: string): WalletCall => ({
    target: token, value: "0", data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [spender as `0x${string}`, maxUint256] }),
  });
  const forAll = (token: string, operator: string): WalletCall => ({
    target: token, value: "0", data: encodeFunctionData({ abi: erc1155, functionName: "setApprovalForAll", args: [operator as `0x${string}`, true] }),
  });
  const calls = [
    approve(POLYMARKET.pUSD, POLYMARKET.v2Exchange),
    approve(POLYMARKET.pUSD, POLYMARKET.standardExchange),
    approve(POLYMARKET.pUSD, POLYMARKET.negRiskExchange),
    approve(POLYMARKET.pUSD, POLYMARKET.negRiskAdapter),
    forAll(POLYMARKET.positionManager, POLYMARKET.v2Exchange),
    forAll(POLYMARKET.conditionalTokens, POLYMARKET.standardExchange),
    forAll(POLYMARKET.conditionalTokens, POLYMARKET.negRiskExchange),
    forAll(POLYMARKET.conditionalTokens, POLYMARKET.negRiskAdapter),
  ];
  return { typedData: batch(p.depositWallet, p.nonce, p.deadline, calls) };
}

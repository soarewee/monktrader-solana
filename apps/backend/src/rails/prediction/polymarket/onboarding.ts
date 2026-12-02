import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { encryptSecret, type PolymarketAccounts } from "./accounts.js";
import { approvalsBatch, sessionAuthorizationBatch, type BatchTypedData } from "./batches.js";
import { POLYMARKET } from "./constants.js";

/** The relayer calls onboarding needs (builder-authenticated). See relayer.ts for the HTTP implementation. */
export interface PolymarketRelayerApi {
  deployWallet(owner: string): Promise<{ transactionId: string }>;
  waitConfirmed(transactionId: string): Promise<{ proxyAddress?: string }>;
  walletNonce(owner: string): Promise<string>;
  authorizeSession(body: Record<string, unknown>): Promise<{ transactionId: string }>;
  submitBatch(body: Record<string, unknown>): Promise<{ transactionId: string }>;
}

export interface OnboardingState {
  stage: "sign_session" | "sign_approvals" | "ready";
  depositWallet?: string;
  /** The owner (user's Privy EVM wallet) signs this in the app with eth_signTypedData_v4. */
  typedData?: BatchTypedData;
  nonce?: string;
  deadline?: number;
}

const DEADLINE_SEC = 10 * 60;

/** Everything still to sign, handed out at once so the app can sign it together with the Hyperliquid step. */
export interface OnboardingBundle {
  stage: "sign" | "ready";
  depositWallet?: string;
  deadline?: number;
  signatures: { kind: "session" | "approvals"; nonce: string; typedData: BatchTypedData }[];
}

/**
 * Polymarket onboarding for one user. The server deploys the Deposit Wallet (builder key, no user signature) and
 * creates a per-user session key; the user signs two owner batches in the app — authorize the session key, then the
 * trading approvals. The server never signs an owner batch (a Batch can carry any call, including withdrawals).
 */
export class PolymarketOnboarding {
  constructor(
    private readonly deps: { relayer: PolymarketRelayerApi; accounts: PolymarketAccounts; encKey: string; nowSec?: () => number },
  ) {}

  private now() {
    return Math.floor((this.deps.nowSec ?? (() => Date.now() / 1000))());
  }

  async state(userId: string, owner: string): Promise<OnboardingState> {
    let acct = await this.deps.accounts.get(userId);
    if (!acct || acct.owner.toLowerCase() !== owner.toLowerCase()) {
      const { transactionId } = await this.deps.relayer.deployWallet(owner);
      const { proxyAddress } = await this.deps.relayer.waitConfirmed(transactionId);
      if (!proxyAddress) throw new Error("deposit wallet deployment confirmed without a wallet address");
      const sessionKey = generatePrivateKey();
      acct = {
        userId, owner, depositWallet: proxyAddress, sessionAddress: privateKeyToAccount(sessionKey).address,
        sessionKeyEnc: encryptSecret(sessionKey, this.deps.encKey), validUntil: null, stage: "sign_session",
      };
      await this.deps.accounts.put(acct);
    }
    if (acct.stage === "ready") {
      // Session keys expire after 180 days; re-authorize a week ahead.
      if (acct.validUntil == null || acct.validUntil - this.now() < 7 * 86_400) {
        acct = { ...acct, stage: "sign_session" };
        await this.deps.accounts.put(acct);
      } else return { stage: "ready", depositWallet: acct.depositWallet };
    }
    const nonce = await this.deps.relayer.walletNonce(owner);
    const deadline = this.now() + DEADLINE_SEC;
    let typedData: BatchTypedData;
    if (acct.stage === "sign_session") {
      // The signed calldata embeds validUntil; remember it so the POST sends exactly what the user signed.
      const b = sessionAuthorizationBatch({ depositWallet: acct.depositWallet, nonce, deadline, sessionSigner: acct.sessionAddress, nowSec: this.now() });
      typedData = b.typedData;
      await this.deps.accounts.put({ ...acct, pendingValidUntil: b.validUntil });
    } else {
      typedData = approvalsBatch({ depositWallet: acct.depositWallet, nonce, deadline }).typedData;
    }
    return { stage: acct.stage, depositWallet: acct.depositWallet, typedData, nonce, deadline };
  }

  /** Both remaining batches with consecutive nonces (session n, approvals n+1); see submitBundle. */
  async bundle(userId: string, owner: string): Promise<OnboardingBundle> {
    const st = await this.state(userId, owner); // deploys the wallet / persists renewal as needed
    if (st.stage === "ready") return { stage: "ready", depositWallet: st.depositWallet, signatures: [] };
    const acct = (await this.deps.accounts.get(userId))!;
    const n = BigInt(st.nonce!);
    const deadline = st.deadline!;
    const signatures: OnboardingBundle["signatures"] = [];
    if (acct.stage === "sign_session") {
      signatures.push({ kind: "session", nonce: n.toString(), typedData: st.typedData! });
      signatures.push({ kind: "approvals", nonce: (n + 1n).toString(), typedData: approvalsBatch({ depositWallet: acct.depositWallet, nonce: (n + 1n).toString(), deadline }).typedData });
    } else {
      signatures.push({ kind: "approvals", nonce: n.toString(), typedData: st.typedData! });
    }
    return { stage: "sign", depositWallet: acct.depositWallet, deadline, signatures };
  }

  /** Submits the signed bundle in nonce order (session first, waiting for it to confirm, then approvals). */
  async submitBundle(userId: string, owner: string, b: { deadline: number; signatures: { kind: "session" | "approvals"; signature: string }[] }): Promise<OnboardingState> {
    const acct = await this.deps.accounts.get(userId);
    if (!acct) throw new Error("start onboarding first");
    const sig = (k: "session" | "approvals") => b.signatures.find((s) => s.kind === k)?.signature;
    let nonce = BigInt(await this.deps.relayer.walletNonce(owner));
    if (acct.stage === "sign_session") {
      const s = sig("session");
      if (!s) throw new Error("session signature missing");
      await this.submitSignature(userId, owner, { step: "sign_session", signature: s, nonce: nonce.toString(), deadline: b.deadline });
      nonce += 1n;
    }
    const a = sig("approvals");
    if (!a) return this.state(userId, owner);
    return this.submitSignature(userId, owner, { step: "sign_approvals", signature: a, nonce: nonce.toString(), deadline: b.deadline });
  }

  async submitSignature(userId: string, owner: string, s: { step: OnboardingState["stage"]; signature: string; nonce: string; deadline: number }): Promise<OnboardingState> {
    const acct = await this.deps.accounts.get(userId);
    if (!acct) throw new Error("start onboarding first");
    if (acct.stage !== s.step) throw new Error(`expected ${acct.stage}, got ${s.step}`);
    if (s.step === "sign_session") {
      const validUntil = acct.pendingValidUntil;
      if (validUntil == null) throw new Error("fetch the session batch (GET onboarding) before signing it");
      await this.deps.relayer.authorizeSession({
        walletAddress: acct.depositWallet, sessionSignerAddress: acct.sessionAddress, scopes: ["CLOB"],
        validUntil: String(validUntil), nonce: s.nonce, deadline: String(s.deadline), signature: s.signature,
      });
      await this.deps.accounts.put({ ...acct, validUntil, stage: "sign_approvals" });
    } else if (s.step === "sign_approvals") {
      const { typedData } = approvalsBatch({ depositWallet: acct.depositWallet, nonce: s.nonce, deadline: s.deadline });
      await this.deps.relayer.submitBatch({
        type: "WALLET", from: owner, to: POLYMARKET.depositWalletFactory,
        nonce: s.nonce, signature: s.signature, metadata: "Monktrader trading approvals",
        depositWalletParams: { depositWallet: acct.depositWallet, deadline: String(s.deadline), calls: typedData.message.calls },
      });
      await this.deps.accounts.put({ ...acct, stage: "ready" });
    }
    return this.state(userId, owner);
  }
}

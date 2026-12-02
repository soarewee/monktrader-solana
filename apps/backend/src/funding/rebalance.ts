import type { SolanaTxSigner } from "../rails/RailAdapter.js";
import { computeMaxFee, type CctpFees } from "./cctp/iris.js";
import { buildSendToSolanaParams } from "./hyperCoreWithdraw.js";
import type { RebalanceStep } from "./plan.js";
import { isPreBroadcastFailure, pollUntil, sendSolanaToHyperCore, type SolanaSender } from "./transfers.js";
import { MemoryRebalanceState, type InFlight, type RebalanceState } from "./rebalanceState.js";

/** Must stay well under the 10-minute stale-lock window so a live holder never overlaps a takeover. */
const SEND_DEADLINE_MS = 5 * 60_000;

export class RebalanceInProgressError extends Error {
  constructor() {
    super("a rebalance is already running for this user");
    this.name = "RebalanceInProgressError";
  }
}

export class SignerMissingError extends Error {
  constructor() {
    super("user has no delegated Solana signer");
    this.name = "SignerMissingError";
  }
}

type SendToSolanaParams = Awaited<ReturnType<typeof buildSendToSolanaParams>>;
type Dir = "solana->hypercore";

export type RebalanceOutcome =
  | { status: "nothing_to_do"; reason: string }
  | { status: "done"; direction: Dir; signature: string; credited: number }
  /** Burn confirmed on Solana but Circle hasn't completed the forward yet. Funds are in flight — do not retry. */
  | { status: "timeout"; direction: Dir; signature: string; minCredit: number }
  /** A previous transfer for this user is still in flight; nothing was sent. */
  | { status: "in_flight"; signature: string; minCredit: number }
  /** Nothing moved (dropped = blockhash expired unconfirmed; reverted = failed on-chain). Safe to retry. */
  | { status: "failed"; direction: Dir; signature: string; reason: "dropped" | "reverted" }
  | { status: "needs_user_signature"; direction: "hypercore->solana"; action: { method: "sendToEvmWithData"; params: SendToSolanaParams } };

export interface RebalanceDeps {
  fees: () => Promise<CctpFees>;
  sender: SolanaSender;
  /** Circle Iris status of the CCTP message burned in `signature` (forwardState COMPLETE). */
  transferStatus: (signature: string) => Promise<{ complete: boolean; feeExecuted?: bigint }>;
  usdcMint: string;
  timeoutMs?: number;
  pollMs?: number;
  inFlightTtlMs?: number;
  /** Lock + in-flight store. Defaults to in-memory (single instance); Postgres in production. */
  state?: RebalanceState;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Executes one planner step.
 *  - solana->hypercore: server-signed (user's delegated wallet; policy + guard pin the recipient).
 *    Confirms the Solana tx landed, then waits for Circle to report the forward COMPLETE (by signature,
 *    not by balance — balances move with PnL and other trades).
 *  - hypercore->solana: a withdrawal — never server-signed; returns the action for the user to sign.
 * One rebalance per user at a time, and no new send while a confirmed transfer is still in flight.
 */
export class RebalanceExecutor {
  private readonly state: RebalanceState;
  private readonly now: () => number;

  constructor(private readonly deps: RebalanceDeps) {
    this.now = deps.now ?? Date.now;
    this.state = deps.state ?? new MemoryRebalanceState();
  }

  async run(
    userId: string,
    step: RebalanceStep | undefined,
    ctx: { addresses: { evm: string; sol: string }; solanaSigner?: SolanaTxSigner },
  ): Promise<RebalanceOutcome> {
    if (!step) return { status: "nothing_to_do", reason: "balances already cover the basket" };
    if ("skip" in step) return { status: "nothing_to_do", reason: step.reason };
    const token = await this.state.tryLock(userId);
    if (!token) throw new RebalanceInProgressError();
    const lockedAt = this.now();
    try {
      const pending = await this.pendingTransfer(userId);
      if (pending) return { status: "in_flight", signature: pending.signature, minCredit: pending.minCredit };

      if (step.direction === "hypercore->solana") {
        const params = await buildSendToSolanaParams({ amountUsd: step.amountUsd, solanaOwner: ctx.addresses.sol, usdcMint: this.deps.usdcMint, sourceDex: "spot" });
        return { status: "needs_user_signature", direction: "hypercore->solana", action: { method: "sendToEvmWithData", params } };
      }
      if (!ctx.solanaSigner) throw new SignerMissingError();

      const fees = await this.deps.fees();
      const ttl = this.deps.inFlightTtlMs ?? 10 * 60_000;
      let sent: Awaited<ReturnType<typeof sendSolanaToHyperCore>>;
      try {
        sent = await sendSolanaToHyperCore({
        signer: ctx.solanaSigner,
        sender: this.deps.sender,
        fees,
        amountUsd: step.amountUsd,
        hyperCoreRecipient: ctx.addresses.evm,
        beforeBroadcast: async (signature, amount, maxFee) => {
          // A stale-lock takeover (holder stalled > 10 min) must never lead to a second send.
          if (this.now() - lockedAt > SEND_DEADLINE_MS || !(await this.state.stillHolds(userId, token))) {
            throw new Error("rebalance lock lost before send; nothing was sent");
          }
          // Persist before broadcasting so a crash mid-transfer still blocks re-sends.
          await this.state.setInFlight(userId, { signature, minCredit: Number(amount - maxFee) / 1e6, until: this.now() + ttl });
        },
        });
      } catch (e) {
        // Rejected at preflight → nothing was broadcast, so don't block retries for the in-flight TTL.
        if (isPreBroadcastFailure(e)) await this.state.clearInFlight(userId);
        throw e;
      }
      const minCredit = Number(sent.amount - computeMaxFee(sent.amount, fees)) / 1e6;
      const poll = { timeoutMs: this.deps.timeoutMs ?? 120_000, pollMs: this.deps.pollMs ?? 3_000, sleep: this.deps.sleep, now: this.deps.now };
      const dir = "solana->hypercore" as const;

      // 1) Did the burn land?
      const landed = await pollUntil(async () => {
        const s = await this.deps.sender.status(sent.signature);
        if (s !== "pending") return s;
        if ((await this.deps.sender.blockHeight()) > sent.lastValidBlockHeight) return "dropped" as const;
        return undefined;
      }, poll);
      if (landed === "failed" || landed === "dropped") {
        await this.state.clearInFlight(userId); // nothing moved → allow a retry
        return { status: "failed", direction: dir, signature: sent.signature, reason: landed === "failed" ? "reverted" : "dropped" };
      }

      // 2) Wait for Circle to complete the forward into HyperCore.
      const done = await pollUntil(async () => {
        const s = await this.deps.transferStatus(sent.signature);
        return s.complete ? s : undefined;
      }, poll);
      if (!done) return { status: "timeout", direction: dir, signature: sent.signature, minCredit };
      await this.state.clearInFlight(userId);
      const fee = done.feeExecuted ?? computeMaxFee(sent.amount, fees);
      return { status: "done", direction: dir, signature: sent.signature, credited: Number(sent.amount - fee) / 1e6 };
    } finally {
      // Never let an unlock error replace the outcome (it may carry the signature of a real transfer).
      await this.state.unlock(userId, token).catch((e) => console.error("[rebalance] unlock failed", e));
    }
  }

  /** Returns the user's unresolved transfer, clearing it if Circle completed it or the TTL passed. */
  private async pendingTransfer(userId: string): Promise<InFlight | undefined> {
    const f = await this.state.getInFlight(userId);
    if (!f) return undefined;
    if (this.now() > f.until) {
      await this.state.clearInFlight(userId);
      return undefined;
    }
    const s = await this.deps.transferStatus(f.signature).catch(() => ({ complete: false }));
    if (s.complete) {
      await this.state.clearInFlight(userId);
      return undefined;
    }
    return f;
  }
}

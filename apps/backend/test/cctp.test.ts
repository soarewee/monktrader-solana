import { describe, expect, it } from "vitest";
import { CCTP } from "../src/funding/cctp/constants.js";
import { encodeHyperCoreForwardHook, encodeSolanaAtaHook, evmToBytes32 } from "../src/funding/cctp/hookData.js";
import { computeMaxFee, IrisClient } from "../src/funding/cctp/iris.js";
import { buildDepositForBurnWithHookIx } from "../src/funding/cctp/solanaBurn.js";
import { getBase58Encoder } from "@solana/kit";

const EVM = "0x847eE52a4487d2248b6990dE331D9a9F220f2317";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const MAGIC24 = "6363 7470 2d66 6f72 7761 7264".replace(/ /g, "") + "00".repeat(12); // "cctp-forward" + 12 zero bytes

describe("hook data", () => {
  it("evmToBytes32 left-pads to 32 bytes", () => {
    expect(hex(evmToBytes32(EVM))).toBe("00".repeat(12) + "847ee52a4487d2248b6990de331d9a9f220f2317");
    expect(() => evmToBytes32("0x1234")).toThrow();
  });

  it("HyperCore forward hook is byte-exact (perps)", () => {
    const h = encodeHyperCoreForwardHook(EVM, "perps");
    expect(h.length).toBe(56);
    expect(hex(h)).toBe(MAGIC24 + "00000000" + "00000018" + "847ee52a4487d2248b6990de331d9a9f220f2317" + "00000000");
  });

  it("spot dex is 0xffffffff", () => {
    expect(hex(encodeHyperCoreForwardHook(EVM, "spot")).slice(-8)).toBe("ffffffff");
  });

  it("Solana ATA-create hook = magic24 + 0x01 + 32-byte owner", () => {
    const owner = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
    const h = encodeSolanaAtaHook(owner);
    expect(h.length).toBe(57);
    expect(hex(h)).toBe(MAGIC24 + "01" + hex(new Uint8Array(getBase58Encoder().encode(owner))));
  });
});

describe("fees", () => {
  it("computeMaxFee = ceil(amount·bps/1e4) + forwardFeeHigh", () => {
    expect(computeMaxFee(10_000_000n, { fastMinimumFeeBps: 1, forwardFeeHigh: 247_758n })).toBe(1_000n + 247_758n);
    expect(computeMaxFee(10_000_001n, { fastMinimumFeeBps: 1, forwardFeeHigh: 0n })).toBe(1_001n);
  });

  it("IrisClient.fees parses the fast (1000) entry", async () => {
    const iris = new IrisClient("https://iris", async () => [
      { finalityThreshold: 1000, minimumFee: 1, forwardFee: { low: 225423, med: 236550, high: 247677 } },
      { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 1, med: 2, high: 3 } },
    ]);
    expect(await iris.fees(5, 19, { forward: true, hyperCoreDeposit: true })).toEqual({ fastMinimumFeeBps: 1, forwardFeeHigh: 247_677n });
  });
});

describe("depositForBurnWithHook instruction", () => {
  const owner = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
  const event = "11111111111111111111111111111112";

  it("encodes discriminator + borsh params with forwarder as mintRecipient/destinationCaller", async () => {
    const ix = await buildDepositForBurnWithHookIx({ owner, amount: 10_000_000n, maxFee: 248_677n, hyperCoreRecipient: EVM, dex: "perps", eventAccount: event });
    const d = Buffer.from(ix.data!);
    expect([...d.subarray(0, 8)]).toEqual([111, 245, 62, 131, 204, 108, 223, 155]);
    expect(d.readBigUInt64LE(8)).toBe(10_000_000n);
    expect(d.readUInt32LE(16)).toBe(19);
    const fwd = hex(evmToBytes32(CCTP.hyperEvm.mainnet.cctpForwarder));
    expect(d.subarray(20, 52).toString("hex")).toBe(fwd); // mint_recipient
    expect(d.subarray(52, 84).toString("hex")).toBe(fwd); // destination_caller
    expect(d.readBigUInt64LE(84)).toBe(248_677n);
    expect(d.readUInt32LE(92)).toBe(1000);
    expect(d.readUInt32LE(96)).toBe(56);
    expect(d.subarray(100).toString("hex")).toBe(hex(encodeHyperCoreForwardHook(EVM, "perps")));
  });

  it("has no network switch: always the HyperEVM mainnet forwarder (testnet mix would strand funds)", async () => {
    const ix = await buildDepositForBurnWithHookIx({ owner, amount: 1n, maxFee: 0n, hyperCoreRecipient: EVM, dex: "perps", network: "testnet", eventAccount: event } as any);
    expect(Buffer.from(ix.data!).subarray(20, 52).toString("hex")).toBe(hex(evmToBytes32(CCTP.hyperEvm.mainnet.cctpForwarder)));
  });

  it("has the 18 IDL accounts in order with correct signer/writable roles", async () => {
    const ix = await buildDepositForBurnWithHookIx({ owner, amount: 1n, maxFee: 0n, hyperCoreRecipient: EVM, dex: "perps", eventAccount: event });
    expect(ix.programAddress).toBe(CCTP.solana.tokenMessengerMinterV2);
    const a = ix.accounts!;
    expect(a).toHaveLength(18);
    expect(a[0]!.address).toBe(owner);
    expect(a[11]!.address).toBe(event);
    expect(a[12]!.address).toBe(CCTP.solana.messageTransmitterV2);
    expect(a[13]!.address).toBe(CCTP.solana.tokenMessengerMinterV2);
    expect(a[17]!.address).toBe(CCTP.solana.tokenMessengerMinterV2); // program (event CPI)
    // roles: owner signer; event_rent_payer writable signer; message_sent_event_data writable signer
    const role = (i: number) => a[i]!.role;
    expect([role(0), role(1), role(11)]).toEqual([2, 3, 3]); // READONLY_SIGNER, WRITABLE_SIGNER, WRITABLE_SIGNER
    expect(role(3)).toBe(1); // burn token account writable
  });

  it("rejects zero amount", async () => {
    await expect(buildDepositForBurnWithHookIx({ owner, amount: 0n, maxFee: 0n, hyperCoreRecipient: EVM, dex: "perps", eventAccount: event })).rejects.toThrow(/amount/);
  });
});

describe("IrisClient.transferStatus", () => {
  it("complete when forwardState is COMPLETE; returns feeExecuted", async () => {
    const iris = new IrisClient("https://iris", async (url) => {
      expect(url).toBe("https://iris/v2/messages/5?transactionHash=SIG");
      return { messages: [{ status: "complete", forwardState: "COMPLETE", attestation: "0x", message: "0x", decodedMessage: { decodedMessageBody: { amount: "5000000", feeExecuted: "248364" } } }] };
    });
    expect(await iris.transferStatus("SIG")).toEqual({ complete: true, feeExecuted: 248_364n });
  });
  it("not complete while pending or before Iris knows the tx", async () => {
    expect(await new IrisClient("https://iris", async () => ({ messages: [{ status: "pending_confirmations", forwardState: "PENDING", attestation: "PENDING", message: "0x" }] })).transferStatus("S")).toEqual({ complete: false });
    expect(await new IrisClient("https://iris", async () => ({ messages: [] })).transferStatus("S")).toEqual({ complete: false });
    expect(await new IrisClient("https://iris", async () => { throw new HttpErrorLike(); }).transferStatus("S")).toEqual({ complete: false });
  });
});
class HttpErrorLike extends Error { status = 404; }

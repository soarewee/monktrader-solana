import { AccountRole, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address, type Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { compileUnsigned } from "../src/lib/solanaTx.js";

const OWNER = "DFtfs1RgiwLVrwnNA7DVsAQ3AJV4Kcd54k4kv3zU6ySY";
const latest = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n };

describe("compileUnsigned", () => {
  it("every tx we build carries a compute limit and a priority fee (unprioritized txs were seen not landing)", () => {
    const ix: Instruction = { programAddress: "PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH" as Address, accounts: [{ address: OWNER as Address, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([1]) };
    const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(compileUnsigned(OWNER, latest, [ix]))).messageBytes) as unknown as {
      staticAccounts: string[]; instructions: { programAddressIndex: number; data?: Uint8Array }[];
    };
    const progs = m.instructions.map((i) => m.staticAccounts[i.programAddressIndex]);
    expect(progs).toEqual(["ComputeBudget111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "PCFA5iYgmqK6MqPhWNKg7Yv7auX7VZ4Cx7T1eJyrAMH"]);
    expect([m.instructions[0]!.data![0], m.instructions[1]!.data![0]]).toEqual([2, 3]);
  });
});

import {
  AccountRole, appendTransactionMessageInstruction, compileTransaction, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type Address, type Instruction,
} from "@solana/kit";
import { TOKEN_PROGRAM } from "../src/signers/programs.js";

export const OWNER = "3kpmEJwRYbtj3idywLMDptw5daic8NxDZpYoHyXUzFzf";
export const OTHER = "11111111111111111111111111111112";
const BH = { blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 1n };

export const tx = (ixs: Instruction[], feePayer = OWNER) =>
  getBase64EncodedWireTransaction(
    compileTransaction(
      ixs.reduce(
        (m, ix) => appendTransactionMessageInstruction(ix, m) as unknown as typeof m,
        pipe(createTransactionMessage({ version: 0 }), (m) => setTransactionMessageFeePayer(feePayer as Address, m), (m) => setTransactionMessageLifetimeUsingBlockhash(BH, m)),
      ),
    ),
  );

export const tokenTransferIx = (): Instruction => ({
  programAddress: TOKEN_PROGRAM as Address,
  accounts: [{ address: OTHER as Address, role: AccountRole.WRITABLE }, { address: OWNER as Address, role: AccountRole.READONLY_SIGNER }],
  data: new Uint8Array([3, 1, 0, 0, 0, 0, 0, 0, 0]),
});


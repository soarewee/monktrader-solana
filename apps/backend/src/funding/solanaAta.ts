import { getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { CCTP } from "./cctp/constants.js";

/** Associated token account (classic SPL Token program). */
export async function associatedTokenAddress(owner: string, mint: string, tokenProgram: string = CCTP.solana.tokenProgram): Promise<string> {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: CCTP.solana.ataProgram as Address,
    seeds: [enc.encode(owner as Address), enc.encode(tokenProgram as Address), enc.encode(mint as Address)],
  });
  return ata;
}

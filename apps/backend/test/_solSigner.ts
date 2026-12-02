import { generateKeyPairSigner, getBase64EncodedWireTransaction, getBase64Encoder, getTransactionDecoder, partiallySignTransaction } from "@solana/kit";
import type { SolanaTxSigner } from "../src/rails/RailAdapter.js";

/** A real (throwaway) Solana signer for tests: produces genuinely signed wire transactions. */
export async function testSolanaSigner(): Promise<SolanaTxSigner & { signed: string[] }> {
  const kp = await generateKeyPairSigner();
  const signed: string[] = [];
  return {
    kind: "solana",
    address: kp.address,
    signed,
    signBase64: async (b64) => {
      const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b64));
      const out = getBase64EncodedWireTransaction(await partiallySignTransaction([kp.keyPair], tx));
      signed.push(out);
      return out;
    },
    sign: async () => "",
  };
}

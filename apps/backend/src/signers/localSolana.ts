import { readFile } from "node:fs/promises";
import {
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransaction,
  signBytes,
} from "@solana/kit";
import type { PreparedTx } from "../domain/types.js";
import type { SolanaTxSigner } from "../rails/RailAdapter.js";

/** Local Solana key signer for dev/Surfpool only. Production signing moves to Privy. */
export class LocalSolanaSigner implements SolanaTxSigner {
  readonly kind = "solana" as const;

  private constructor(private readonly keyPair: CryptoKeyPair, readonly address: string) {}

  /** `secret` is the base58-encoded 64-byte secret key (DEV_SOL_PRIVATE_KEY). */
  static async fromBase58(secret: string): Promise<LocalSolanaSigner> {
    const bytes = new Uint8Array(getBase58Encoder().encode(secret));
    const kp = await createKeyPairFromBytes(bytes);
    return new LocalSolanaSigner(kp, await getAddressFromPublicKey(kp.publicKey));
  }

  /** `path` is a solana-keygen JSON file (64-byte array). */
  static async fromKeypairFile(path: string): Promise<LocalSolanaSigner> {
    const bytes = new Uint8Array(JSON.parse(await readFile(path, "utf8")) as number[]);
    const kp = await createKeyPairFromBytes(bytes);
    return new LocalSolanaSigner(kp, await getAddressFromPublicKey(kp.publicKey));
  }

  /** Partially signs a base64 wire transaction (RFQ routes need the market maker's signature later). */
  async signBase64(txBase64: string): Promise<string> {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
    const signed = await partiallySignTransaction([this.keyPair], tx);
    return getBase64EncodedWireTransaction(signed);
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await signBytes(this.keyPair.privateKey, message));
  }

  async sign(prepared: PreparedTx): Promise<unknown> {
    const p = prepared.payload as { transaction?: string };
    if (!p?.transaction) throw new Error("payload has no transaction");
    return this.signBase64(p.transaction);
  }
}

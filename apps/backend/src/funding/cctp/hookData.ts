import { getBase58Encoder } from "@solana/kit";

const MAGIC = new TextEncoder().encode("cctp-forward");

/**
 * Circle Forwarding Service, version 0, no extra data: "cctp-forward" (24 bytes) | version 0 | length 0.
 * Used for plain EVM destinations (Circle mints to mintRecipient; destinationCaller must be zero).
 */
export function encodeEvmForwardHook(): Uint8Array {
  const out = new Uint8Array(32);
  out.set(MAGIC, 0);
  return out;
}

/** "cctp-forward" zero-padded to 24 bytes. */
function magic24(): Uint8Array {
  const out = new Uint8Array(24);
  out.set(MAGIC);
  return out;
}

/** 20-byte EVM address → 32 bytes left-padded (CCTP mintRecipient/destinationCaller format). */
export function evmToBytes32(addr: string): Uint8Array {
  const h = addr.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(h)) throw new Error(`invalid EVM address ${addr}`);
  const out = new Uint8Array(32);
  out.set(Buffer.from(h, "hex"), 12);
  return out;
}

const DEX = { perps: 0, spot: 0xffffffff } as const;

/**
 * Circle forwarding hook for Solana → HyperCore (56 bytes, big-endian):
 * magic(24) | version u32 = 0 | dataLength u32 = 24 | recipient (20) | destinationDex u32.
 * A wrong layout can strand funds — covered by a byte-exact test.
 */
export function encodeHyperCoreForwardHook(recipient: string, dex: keyof typeof DEX): Uint8Array {
  const out = new Uint8Array(56);
  const v = new DataView(out.buffer);
  out.set(magic24(), 0);
  v.setUint32(24, 0);
  v.setUint32(28, 24);
  out.set(evmToBytes32(recipient).subarray(12), 32);
  v.setUint32(52, DEX[dex]);
  return out;
}

/** HyperCore → Solana forwarding hook that creates the recipient's ATA: magic(24) | 0x01 | owner(32). */
export function encodeSolanaAtaHook(owner: string): Uint8Array {
  const pk = new Uint8Array(getBase58Encoder().encode(owner));
  if (pk.length !== 32) throw new Error(`invalid Solana address ${owner}`);
  const out = new Uint8Array(57);
  out.set(magic24(), 0);
  out[24] = 1;
  out.set(pk, 25);
  return out;
}

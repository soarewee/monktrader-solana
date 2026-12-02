import { Buffer } from "buffer";

// Privy's Solana signMessage (used for Pacifica withdrawals) calls Node's Buffer, which browsers don't have.
const g = globalThis as { Buffer?: typeof Buffer };
g.Buffer ??= Buffer;

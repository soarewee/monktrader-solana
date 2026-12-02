/**
 * Circle CCTP v2 protocol constants (sourced 2026-11-22 from developers.circle.com).
 * These are infrastructure addresses, not product IDs.
 */
export const CCTP = {
  domains: { ethereum: 0, arbitrum: 3, solana: 5, base: 6, polygon: 7, hyperEvm: 19 },
  solana: {
    tokenMessengerMinterV2: "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
    messageTransmitterV2: "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC",
    tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    systemProgram: "11111111111111111111111111111111",
    ataProgram: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    usdcMint: { mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" },
  },
  hyperEvm: {
    mainnet: { cctpForwarder: "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757", coreDepositWallet: "0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24" },
    testnet: { cctpForwarder: "0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2", coreDepositWallet: "0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206" },
  },
  iris: { mainnet: "https://iris-api.circle.com", sandbox: "https://iris-api-sandbox.circle.com" },
  /** Anchor discriminator of token_messenger_minter_v2::deposit_for_burn_with_hook (from Circle's IDL). */
  depositForBurnWithHookDiscriminator: [111, 245, 62, 131, 204, 108, 223, 155],
  fastFinality: 1000,
  standardFinality: 2000,
} as const;

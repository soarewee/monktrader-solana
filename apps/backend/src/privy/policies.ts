import type { PolicyCreateParams } from "@privy-io/node/resources";
import { CCTP } from "../funding/cctp/constants.js";
import { LIMITLESS_ORDER_TYPES } from "../rails/prediction/limitless/trade.js";

const LIMITLESS_ORDER_FIELDS = LIMITLESS_ORDER_TYPES.Order.map((f) => ({ name: f.name, type: f.type }));

/**
 * Server signer policies. Privy denies any method without a matching ALLOW rule, so these lists
 * are the complete set of things our server key can ever sign.
 */

/** Programs our Solana flows use: CCTP burns, Jupiter swaps, and the plumbing they need. */
export const SOLANA_BASE_PROGRAMS = [
  CCTP.solana.tokenMessengerMinterV2,
  CCTP.solana.messageTransmitterV2,
  CCTP.solana.systemProgram,
  CCTP.solana.tokenProgram,
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022 (xStocks are token-2022)
  CCTP.solana.ataProgram,
  "ComputeBudget111111111111111111111111111111",
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter aggregator v6 (Metis routes)
  "3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp", // Jupiter prediction markets (CreateOrder2; observed in a real POST /orders tx 2026-11-22)
];

const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * EVM: allow only Hyperliquid L1 actions (orders/cancels), whose EIP-712 domain is
 * {name:"Exchange", chainId:1337, verifyingContract:0x0}. Privy can't match on domain name, so
 * chainId + verifyingContract it is. User-signed HL actions (withdraw3, sendAsset, approveAgent,
 * approveBuilderFee, sendToEvmWithData) use the HyperliquidSignTransaction domain → no rule → denied.
 */
export function buildEvmServerPolicy(opts: { limitlessExchanges?: string[] } = {}): PolicyCreateParams {
  const limitless: PolicyCreateParams["rules"] = opts.limitlessExchanges?.length
    ? [
        {
          // Limitless orders: the user's own EOA signs EIP-712 `Order` on Base, pinned to the venue exchanges we trade.
          // An Order moves only collateral/positions between maker and the exchange — no transfers, no approvals.
          name: "Allow Limitless orders (Base)",
          method: "eth_signTypedData_v4",
          action: "ALLOW",
          conditions: [
            { field_source: "ethereum_typed_data_domain", field: "chainId", operator: "eq", value: "8453" },
            // Both cases: Privy's comparison may be case-sensitive and the API returns checksummed addresses.
            { field_source: "ethereum_typed_data_domain", field: "verifyingContract", operator: "in", value: [...new Set(opts.limitlessExchanges.flatMap((a) => [a, a.toLowerCase()]))] },
            {
              field_source: "ethereum_typed_data_message",
              typed_data: {
                primary_type: "Order",
                types: {
                  EIP712Domain: [
                    { name: "name", type: "string" },
                    { name: "version", type: "string" },
                    { name: "chainId", type: "uint256" },
                    { name: "verifyingContract", type: "address" },
                  ],
                  Order: LIMITLESS_ORDER_FIELDS,
                },
              },
              field: "taker",
              operator: "eq",
              value: ZERO,
            },
          ],
        },
      ]
    : [];
  return {
    version: "1.0",
    name: "narrative-agent server signer (HL L1 only)",
    chain_type: "ethereum",
    rules: [
      {
        name: "Allow Hyperliquid L1 actions",
        method: "eth_signTypedData_v4",
        action: "ALLOW",
        conditions: [
          { field_source: "ethereum_typed_data_domain", field: "chainId", operator: "eq", value: "1337" },
          { field_source: "ethereum_typed_data_domain", field: "verifyingContract", operator: "eq", value: ZERO },
          // User-signed HL actions (withdraw3, usdSend, sendAsset, approve*) let the client choose
          // signatureChainId, so chainId 1337 alone is bypassable. Pin the message to HL's L1 "Agent"
          // struct: user-signed actions use HyperliquidTransaction:* primary types and won't match.
          {
            field_source: "ethereum_typed_data_message",
            typed_data: {
              primary_type: "Agent",
              // Privy compares types exactly; the HL SDK (viem adapter) always prepends EIP712Domain.
              types: {
                EIP712Domain: [
                  { name: "name", type: "string" },
                  { name: "version", type: "string" },
                  { name: "chainId", type: "uint256" },
                  { name: "verifyingContract", type: "address" },
                ],
                Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }],
              },
            },
            field: "source",
            operator: "in",
            value: ["a", "b"], // a = mainnet, b = testnet
          },
        ],
      },
      ...limitless,
    ],
  };
}

/** Solana: signTransaction only; every instruction must target an allowlisted program. */
export function buildSolanaServerPolicy(extraPrograms: string[] = []): PolicyCreateParams {
  const programs = [...new Set([...SOLANA_BASE_PROGRAMS, ...extraPrograms])];
  if (programs.length > 100) throw new Error("Privy `in` conditions accept at most 100 values");
  return {
    version: "1.0",
    name: "narrative-agent server signer (allowlisted programs)",
    chain_type: "solana",
    rules: [
      // DENY wins over ALLOW. Allowlisted programs (System, Token) can move funds by themselves;
      // our flows never need these as top-level instructions (CPI inside Jupiter/CCTP is unaffected).
      {
        name: "Deny direct SOL transfers",
        method: "signTransaction",
        action: "DENY",
        conditions: [{ field_source: "solana_system_program_instruction", field: "instructionName", operator: "in", value: ["Transfer", "TransferWithSeed", "Assign", "AssignWithSeed"] }],
      },
      {
        name: "Deny direct token transfers/approvals",
        method: "signTransaction",
        action: "DENY",
        conditions: [{ field_source: "solana_token_program_instruction", field: "instructionName", operator: "in", value: ["Transfer", "TransferChecked", "Approve", "ApproveChecked", "SetAuthority", "CloseAccount"] }],
      },
      {
        name: "Allow allowlisted programs",
        method: "signTransaction",
        action: "ALLOW",
        conditions: [{ field_source: "solana_program_instruction", field: "programId", operator: "in", value: programs }],
      },
    ],
  };
}

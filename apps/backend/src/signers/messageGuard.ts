/**
 * Off-chain messages our server key may sign. Pacifica orders are signed JSON messages, and a withdrawal is the same
 * kind of message, so the type is checked before every signature. Only market orders (opening, and reduce-only closes)
 * are signable: no limit orders, builder-code approvals or account actions. The Privy policy pins the same message.
 */
export const PACIFICA_ALLOWED_TYPES = ["create_market_order"] as const;

/** Keys sorted recursively, compact separators: Pacifica's `prepare_message`. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(value));
}

/** Throws unless `text` is a canonical Pacifica message whose top-level type is on the allowlist. */
export function assertPacificaMessageSafe(text: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("message is not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("message is not a JSON object");
  const keys = Object.keys(parsed).sort().join(",");
  if (keys !== "data,expiry_window,timestamp,type" || canonicalJson(parsed) !== text) throw new Error("message is not a canonical Pacifica message");
  const type = (parsed as { type: unknown }).type;
  if (typeof type !== "string" || !(PACIFICA_ALLOWED_TYPES as readonly string[]).includes(type)) {
    throw new Error(`message type ${String(type)} is not allowed for the server key`);
  }
}

import { createHash } from "node:crypto";
import { join } from "node:path";
import { PaperLedger } from "../engine/paper/ledger.js";

/** Per-user ledger file. The userId is hashed so DIDs never appear in paths. */
export const ledgerPathFor = (userId: string, root = "data/paper/users") =>
  join(root, `${createHash("sha256").update(userId).digest("hex").slice(0, 16)}.json`);

export const ledgerForUser = (root?: string) => (userId: string) => new PaperLedger(ledgerPathFor(userId, root));

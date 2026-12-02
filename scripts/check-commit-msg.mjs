#!/usr/bin/env node
// commit-msg hook entry: node scripts/check-commit-msg.mjs <message-file>
import { readFileSync } from "node:fs";
import { checkMessage, parseMessage } from "./commit-message.mjs";

const raw = readFileSync(process.argv[2], "utf8");
const errors = checkMessage(raw);
if (errors.length > 0) {
  console.error(`✖ invalid commit message: "${parseMessage(raw).header}"`);
  for (const error of errors) console.error(`  - ${error}`);
  console.error("  Format: type(scope): subject / blank line / Why: ... — see CONTRIBUTING.md#커밋-메시지");
  process.exit(1);
}

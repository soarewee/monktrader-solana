import { existsSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { loadEnv, type Env } from "../src/config/env.js";

/** Loads .env then .env.devwallets (dev scripts only). */
export function scriptEnv(): Env & Record<string, string | undefined> {
  for (const f of [".env", ".env.devwallets"]) if (existsSync(f)) process.loadEnvFile(f);
  return { ...process.env, ...loadEnv() } as Env & Record<string, string | undefined>;
}

/** Sets or appends KEY=value in .env.devwallets without printing the value. */
export function upsertDevWallet(key: string, value: string) {
  appendEnvKey(".env.devwallets", key, value);
}

/**
 * Sets KEY=value in an env file without printing the value: fills an empty placeholder line
 * (`KEY=` optionally followed by a comment) in place, else appends. Refuses to overwrite a value.
 */
export function appendEnvKey(f: string, key: string, value: string) {
  const text = existsSync(f) ? readFileSync(f, "utf8") : "";
  const line = new RegExp(`^${key}=([^\\n]*)$`, "m").exec(text);
  if (line) {
    const current = line[1]!.replace(/\s*#.*$/, "").trim();
    if (current) throw new Error(`${key} already set in ${f}; remove it first`);
    const comment = line[1]!.match(/(\s*#.*)$/)?.[1] ?? "";
    // Replace at the anchored match position (not the first substring, which could be a comment).
    writeFileSync(f, text.slice(0, line.index) + `${key}=${value}${comment}` + text.slice(line.index + line[0].length), { mode: 0o600 });
    return;
  }
  appendFileSync(f, `${text.endsWith("\n") || !text ? "" : "\n"}${key}=${value}\n`, { mode: 0o600 });
}

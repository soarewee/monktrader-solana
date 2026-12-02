import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendEnvKey } from "../scripts/_env.js";

describe("appendEnvKey", () => {
  const file = (content: string) => {
    const f = join(mkdtempSync(join(tmpdir(), "env-")), ".env");
    writeFileSync(f, content);
    return f;
  };
  it("fills an empty placeholder in place (keeps trailing comment)", () => {
    const f = file("A=1\nPRIVY_AUTH_PRIVATE_KEY=      # server only\nB=2\n");
    appendEnvKey(f, "PRIVY_AUTH_PRIVATE_KEY", "secret");
    expect(readFileSync(f, "utf8")).toBe("A=1\nPRIVY_AUTH_PRIVATE_KEY=secret      # server only\nB=2\n");
  });
  it("appends when missing", () => {
    const f = file("A=1\n");
    appendEnvKey(f, "X", "y");
    expect(readFileSync(f, "utf8")).toBe("A=1\nX=y\n");
  });
  it("refuses to overwrite a non-empty value", () => {
    const f = file("X=old\n");
    expect(() => appendEnvKey(f, "X", "new")).toThrow(/already set/);
  });
  it("fills the real placeholder line, not a comment that mentions KEY=", () => {
    const f = file("# set PRIVY_AUTH_PRIVATE_KEY= via script\nPRIVY_AUTH_PRIVATE_KEY=\n");
    appendEnvKey(f, "PRIVY_AUTH_PRIVATE_KEY", "secret");
    expect(readFileSync(f, "utf8")).toBe("# set PRIVY_AUTH_PRIVATE_KEY= via script\nPRIVY_AUTH_PRIVATE_KEY=secret\n");
  });
});

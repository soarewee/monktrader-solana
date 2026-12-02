// Commit message rules from CONTRIBUTING.md, used by the commit-msg hook.

export const TYPES = ["feat", "fix", "docs", "refactor", "test", "perf", "build", "ci", "chore", "revert"];
// Keep in sync with the scope table in CONTRIBUTING.md.
export const SCOPES = ["agent", "backend", "web", "docs", "deps", "repo"];
const MAX_HEADER = 72;

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^)]*)\))?!?: (?<subject>\S.*)$/;
// Headers git writes itself (merge, revert, autosquash).
const GIT_GENERATED = /^(Merge |Revert "|fixup! |squash! |amend! )/;
const SECTION = /^(why|notes|open):\s*(.*)$/i;
const TRAILER = /^[A-Za-z][\w-]*: \S/;

// Splits a raw message into its header and the Why/Notes/Open sections.
// A section runs until a blank line, the next section label or a trailer such as Co-Authored-By.
export function parseMessage(raw) {
  const lines = raw.split("\n");
  const scissors = lines.findIndex((line) => line.startsWith("# ------------------------ >8"));
  const kept = (scissors === -1 ? lines : lines.slice(0, scissors)).filter((line) => !line.startsWith("#"));

  const headerIndex = kept.findIndex((line) => line.trim() !== "");
  const header = (kept[headerIndex] ?? "").trim();
  const sections = { why: "", notes: "", open: [] };

  let current = null;
  for (const line of kept.slice(headerIndex + 1)) {
    const label = SECTION.exec(line);
    if (label) {
      current = label[1].toLowerCase();
      if (current === "open") sections.open.push(label[2].trim());
      else sections[current] = label[2].trim();
    } else if (line.trim() === "" || (!/^\s/.test(line) && TRAILER.test(line))) {
      current = null;
    } else if (current === "open") {
      sections.open[sections.open.length - 1] += ` ${line.trim()}`;
    } else if (current) {
      sections[current] += `${sections[current] ? " " : ""}${line.trim()}`;
    }
  }
  sections.open = sections.open.map((question) => question.trim()).filter(Boolean);
  return { header, ...sections };
}

export function checkMessage(raw) {
  const { header, why } = parseMessage(raw);
  if (GIT_GENERATED.test(header)) return [];

  const match = HEADER.exec(header);
  if (!match) return ['header must look like "type(scope): subject" or "type: subject"'];

  const { type, scope, subject } = match.groups;
  const errors = [];
  if (!TYPES.includes(type)) errors.push(`unknown type "${type}" (use one of: ${TYPES.join(", ")})`);
  if (scope !== undefined && !SCOPES.includes(scope)) {
    errors.push(`unknown scope "${scope}" (use one of: ${SCOPES.join(", ")}, or omit it)`);
  }
  if (header.length > MAX_HEADER) errors.push(`header is ${header.length} chars (max ${MAX_HEADER})`);
  if (/\p{Script=Hangul}/u.test(header)) errors.push("header must be in English (the body may be Korean)");
  if (subject.endsWith(".")) errors.push("subject must not end with a period");
  if (type !== "revert" && !why) errors.push('body needs a "Why:" line saying why you made this change');
  return errors;
}

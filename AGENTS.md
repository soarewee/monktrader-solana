# AGENTS.md

Instructions for any coding agent working in this repo (Claude Code reads it through `CLAUDE.md`).

Monktrader is a vibe investing web app: a user types one line ("buy what Elon Musk is buying"), the agent asks
at most one question, proposes a basket with a sourced reason per leg, and on one approval the finance backend
places the orders across venues (Hyperliquid, Jupiter, Polymarket). Users pay nothing; venues pay to receive the
order. Planning docs and meeting minutes live in https://github.com/soarewee/Agentic-AdFi
(`docs/product/candidates/monktrader.md` for the plan, `monktrader-pricing.md` for what venues pay,
`monktrader-roadmap.md` for dates and owners, `docs/team/meetings/` for minutes). Product decisions are made there, not here.

- READMEs, code, identifiers and commit headers are in English. `CONTRIBUTING.md` and commit bodies may be Korean, in plain full sentences.
- `apps/agent`: take → intent → research with source check → product mapping → basket → quote with the sponsored
  venue. `apps/backend`: quotes, paper and live execution (moyed); its decisions and venue gotchas are in
  `apps/backend/CLAUDE.md`, read it before touching rails, signing or funding. `apps/web`: the web app (혜성, 성우).
- No leg without a source. A link from the take to an asset is kept only if the quoted sentence is in a page we
  fetched ourselves. The model never writes a product id; only what a venue lists becomes a leg.
- Best execution comes before sponsorship. A sponsored venue that costs the user more than the best quoted route
  is dropped, and a payback does not buy its way back in. At most one sponsor per leg.
- Every sponsored leg carries `sponsored: true`, the venue name and what the user gets back, in the text the user
  reads, not only in a field next to it.
- The ad side sees an order (product, side, size, quotes). Never send the user's sentence, the theme or any
  personal data to a venue or advertiser.
- Live orders go out only after the user's explicit approval. Paper is the default; live is never a default.
- The offer format and fee math come from the Agentic AdFi core. `apps/agent/src/ads/adfi.ts` is a copy; change the
  format in Agentic-AdFi first, then copy again.
- Never commit `.env`, API keys, Privy tokens or private keys.

## How this team works

Six part-time teammates, some non-developers. Full rules (Korean): `CONTRIBUTING.md`.

- **Commit straight to `main`.** `git pull --rebase` before you start and before `git push`. Never force-push `main`.
- **One commit per intent, not per edit.** Follow-up edits in the same sitting belong in that commit (amend or
  squash local commits before pushing, never after).
- **Commit as the human.** Never change git author settings. You may add a `Co-Authored-By:` trailer.
- **Commit messages carry the human's reasoning:**

  ```
  type(scope): subject            # English, ≤72 chars, no period; types/scopes in scripts/commit-message.mjs

  Why: what was missing or why this change (required, Korean or English)
  Notes: their thinking, alternatives considered, taste calls (optional)
  Open: a question for the weekly meeting (optional, one per line)
  ```

  Write `Why:`/`Notes:` from what the person told you, in their words where possible. If you don't know why they
  wanted the change, ask them in one line before committing.
- The format is enforced by `.githooks/commit-msg` → `scripts/check-commit-msg.mjs` → `scripts/commit-message.mjs`.
  Keep `SCOPES` there in sync with the table in `CONTRIBUTING.md`.

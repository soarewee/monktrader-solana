import { type IncomingMessage, type Server, createServer } from "node:http";
import { isAddress } from "viem";
import { universeHash } from "./ads/decision.js";
import { type AgentDeps, type QuoteDeps, type TakeState, quote, takeTurn } from "./agent.js";
import { BackendError } from "./backend.js";
import { type Proposal, flipLeg, removeLeg, setWeight } from "./compose.js";
import { renderProposal, renderQuote } from "./render.js";

const MAX_BODY = 256 * 1024;

export interface ServerConfig {
  agent: AgentDeps;
  quote: QuoteDeps;
  /** `access-control-allow-origin` for the web app. Calls carry a bearer token, not cookies. */
  allowOrigin?: string;
}

/**
 * The API the chat UI talks to. The server keeps no conversation: the client holds `state` and the proposal
 * and sends them back.
 *
 * POST /v1/takes        { message, state? }                → { kind: "proposal", proposal, notes, text }
 *                                                            `state` is `{ intent }` from the last proposal, so a
 *                                                            follow-up line changes that take instead of starting over
 * POST /v1/takes/edit   { proposal, op: { type: "remove" | "flip", legId } | { type: "weight", legId, weight } }
 *                                                          → { proposal, text }
 * POST /v1/takes/quote  { proposal, user? }  + Authorization: Bearer <the user's Privy token>
 *                                                          → Quoted + { text }. `user` is the user's EVM wallet
 *                                                            address; with it sponsored legs carry a Decision Record
 * GET  /v1/adfi/universe                                   → the venues we can quote and the hash records refer to
 * GET  /v1/health
 *
 * Paper and live execution go from the client to the finance backend with `quoted.proposal.basket`.
 */
export function createMonktraderServer(config: ServerConfig): Server {
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": config.allowOrigin ?? "*",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") return send(204, null);
      if (req.method === "GET" && req.url === "/v1/health") {
        return send(200, { ok: true, campaigns: config.quote.campaigns.length });
      }
      if (req.method === "GET" && req.url === "/v1/adfi/universe") {
        const manifest = config.quote.adfi?.manifest;
        return manifest ? send(200, { manifest, universe: universeHash(manifest) }) : send(404, { error: "not_configured" });
      }
      if (req.method !== "POST") return send(404, { error: "not_found" });
      const body = (await readJson(req)) as Record<string, unknown> | undefined;
      if (!body || typeof body !== "object") return send(400, { error: "bad_json" });

      if (req.url === "/v1/takes") {
        if (typeof body.message !== "string" || !body.message.trim()) return send(400, { error: "no_message" });
        const turn = await takeTurn(config.agent, body.message, body.state as TakeState | undefined);
        return send(200, { ...turn, text: renderProposal(turn.proposal, turn.notes) });
      }
      if (req.url === "/v1/takes/edit") {
        const proposal = body.proposal as Proposal | undefined;
        const op = body.op as { type: string; legId: string; weight?: number } | undefined;
        if (!Array.isArray(proposal?.legs) || !op) return send(400, { error: "bad_proposal" });
        let edited: Proposal;
        try {
          if (op.type === "remove") edited = removeLeg(proposal, op.legId);
          else if (op.type === "flip") edited = flipLeg(proposal, op.legId);
          else if (op.type === "weight") edited = setWeight(proposal, op.legId, Number(op.weight));
          else return send(400, { error: "bad_op" });
        } catch (err) {
          return send(422, { error: "cannot_edit", message: (err as Error).message });
        }
        return send(200, { proposal: edited, text: renderProposal(edited) });
      }
      if (req.url === "/v1/takes/quote") {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token) return send(401, { error: "unauthorized", message: "send the user's Privy access token" });
        const proposal = body.proposal as Proposal | undefined;
        if (!Array.isArray(proposal?.legs) || proposal.legs.length !== proposal.basket?.legs?.length) {
          return send(400, { error: "bad_proposal" });
        }
        if (body.user !== undefined && typeof body.user !== "string") {
          return send(400, { error: "bad_user", message: "user must be the user's wallet address" });
        }
        // The address only binds a sponsored leg's Decision Record, which settles on an EVM chain. This build's users
        // have a Solana wallet, so the web app sends that: the basket is quoted all the same, with no record.
        const user = body.user !== undefined && isAddress(body.user) ? body.user : undefined;
        const quoted = await quote(config.quote, token, proposal, user);
        return send(200, { ...quoted, text: renderQuote(quoted) });
      }
      return send(404, { error: "not_found" });
    } catch (err) {
      if (err instanceof BackendError) return send(err.status, { error: err.code, message: err.message, details: err.details });
      if (err instanceof TooLarge) return send(413, { error: "too_large" });
      console.error(err);
      return send(500, { error: "internal" });
    }
  });
}

class TooLarge extends Error {}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new TooLarge();
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

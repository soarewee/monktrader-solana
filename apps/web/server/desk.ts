/**
 * The Stock Risk Desk's server functions (api/desk/*.ts) as one small Node server, for hosts that are not Vercel.
 * On Fly the web image runs this next to nginx, which passes /api/desk/* to it (see nginx.conf and the Dockerfile).
 * It reads COINGECKO_API_KEY and the other server-only values from its own environment, like the Vercel functions.
 */
import { createServer } from "node:http";
import { GET as history } from "../api/desk/history.js";
import { GET as pools } from "../api/desk/pools.js";
import { GET as prices } from "../api/desk/prices.js";
import { GET as stocks } from "../api/desk/stocks.js";
import { GET as swap } from "../api/desk/swap.js";
import { GET as venues } from "../api/desk/venues.js";
import { GET as wallet } from "../api/desk/wallet.js";

const functions: Record<string, (request: Request) => Promise<Response>> = { history, pools, prices, stocks, swap, venues, wallet };
const port = Number(process.env.DESK_PORT ?? 8081);

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://desk.local");
  const fn = functions[url.pathname.match(/^\/api\/desk\/([a-z]+)$/)?.[1] ?? ""];
  if (!fn || req.method !== "GET") {
    res.writeHead(fn ? 405 : 404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: fn ? "GET only" : "not found" }));
    return;
  }
  try {
    const response = await fn(new Request(url));
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error("desk function failed", url.pathname, err);
    res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "desk function failed" }));
  }
}).listen(port, "127.0.0.1", () => console.log(`desk functions on 127.0.0.1:${port}`));

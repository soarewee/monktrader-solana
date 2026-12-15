import react from "@vitejs/plugin-react";
import { type Connect, type Plugin, defineConfig, loadEnv } from "vite";

// Match the production redirects before Vite serves the React app.
const whySolanaPath = /^\/(?:why-?solana|partners)(?:\.html)?$/;

const routes: Connect.NextHandleFunction = (req, res, next) => {
  const url = req.url ?? "";
  const path = url.split("?")[0];
  const rest = url.slice(path.length);
  const trimmed = path.replace(/(.)\/$/, "$1");
  let moved: string | undefined;
  if (whySolanaPath.test(trimmed)) moved = "/" + rest + "#why-solana";
  else if (trimmed === "/about" || trimmed === "/about.html") moved = "/" + rest;
  else if (path === "/app" || path.startsWith("/app/")) moved = (path.slice(4) || "/") + rest;
  if (moved) {
    res.statusCode = 301;
    res.setHeader("Location", moved);
    res.end();
    return;
  }
  next();
};

const siteRoutes = (): Plugin => ({
  name: "monktrader-routes",
  configureServer(server) {
    server.middlewares.use(routes);
  },
  configurePreviewServer(server) {
    server.middlewares.use(routes);
  },
});

/**
 * The Stock Risk Desk's server functions (api/desk/*.ts) run as Vercel functions in production. In `vite dev` this
 * serves them from the same files, with COINGECKO_API_KEY and the other server-only values read from .env.local
 * into the dev server's process only. Nothing without the VITE_ prefix reaches the browser bundle.
 */
const DESK_FUNCTIONS = new Set(["stocks", "history", "pools", "wallet", "venues", "swap", "prices"]);
const deskApi = (): Plugin => ({
  name: "monktrader-desk-api",
  configureServer(server) {
    const values = loadEnv(server.config.mode, server.config.root, "");
    for (const [k, v] of Object.entries(values)) if (!k.startsWith("VITE_") && process.env[k] === undefined) process.env[k] = v;
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const name = url.pathname.match(/^\/api\/desk\/([a-z]+)$/)?.[1];
      if (!name || !DESK_FUNCTIONS.has(name) || req.method !== "GET") return next();
      try {
        const mod = await server.ssrLoadModule(`/api/desk/${name}.ts`);
        const response: Response = await mod.GET(new Request(url));
        res.statusCode = response.status;
        response.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (err) {
        next(err);
      }
    });
  },
});

// 5173 is in the finance backend's default CORS list.
export default defineConfig({
  plugins: [react(), siteRoutes(), deskApi()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});

import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { type Connect, type Plugin, defineConfig } from "vite";

/**
 * One site, one address per screen:
 *   /why-solana   Why Solana   (why-solana.html, plain HTML)
 *   everything else            the web app (index.html, React): / is Home, then /c/:id, /take/:id, /takes, ...
 * Old addresses redirect: /app/... to the same path without /app, /about (the old landing page) to Home, and
 * /partners (the old partner page) and /why-solana.html to /why-solana. Vite's own fallback sends every other path
 * to index.html.
 * Hosts need the same rules in production (public/_redirects for Netlify, vercel.json for Vercel).
 */
const PAGES: Record<string, string> = { "/why-solana": "/why-solana.html" };
const MOVED: Record<string, string> = {
  "/about": "/",
  "/about.html": "/",
  "/partners": "/why-solana",
  "/partners.html": "/why-solana",
  "/why-solana.html": "/why-solana",
};

const routes: Connect.NextHandleFunction = (req, res, next) => {
  const url = req.url ?? "";
  const path = url.split("?")[0];
  const rest = url.slice(path.length);
  const trimmed = path.replace(/(.)\/$/, "$1");
  const moved = path === "/app" || path.startsWith("/app/") ? path.slice(4) || "/" : MOVED[trimmed];
  if (moved) {
    res.statusCode = 301;
    res.setHeader("Location", moved + rest);
    res.end();
    return;
  }
  if (PAGES[trimmed]) req.url = PAGES[trimmed] + rest;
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

// 5173 is in the finance backend's default CORS list.
export default defineConfig({
  plugins: [react(), siteRoutes()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  build: {
    rolldownOptions: {
      input: {
        app: resolve(import.meta.dirname, "index.html"),
        whySolana: resolve(import.meta.dirname, "why-solana.html"),
      },
    },
  },
});

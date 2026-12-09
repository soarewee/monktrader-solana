import react from "@vitejs/plugin-react";
import { type Connect, type Plugin, defineConfig } from "vite";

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

// 5173 is in the finance backend's default CORS list.
export default defineConfig({
  plugins: [react(), siteRoutes()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});

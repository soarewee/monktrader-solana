# The web app as a static site behind nginx. Build from the repository root, which holds the pnpm lockfile
# (apps/web/package-lock.json is behind package.json, so `npm ci` fails here):
#   fly deploy -c fly.web.toml --build-arg VITE_PRIVY_APP_ID=<app id>
# The VITE_ values are read at build time and end up in the page, so none of them may be a secret.
FROM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @monktrader/web --ignore-scripts
COPY tsconfig.base.json ./
COPY apps/web apps/web
ARG VITE_API_URL
ARG VITE_AGENT_URL
ARG VITE_PRIVY_APP_ID
ENV VITE_API_URL=$VITE_API_URL VITE_AGENT_URL=$VITE_AGENT_URL VITE_PRIVY_APP_ID=$VITE_PRIVY_APP_ID
RUN pnpm --filter @monktrader/web build
# The Stock Risk Desk's server functions (api/desk) as one Node file; see server/desk.ts.
RUN cd apps/web && pnpm exec vite build --ssr server/desk.ts --outDir dist-server

# nginx serves the pages; a Node process beside it answers /api/desk/* (it holds COINGECKO_API_KEY, a Fly secret).
FROM nginx:alpine
RUN apk add --no-cache nodejs
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY --from=build /repo/apps/web/dist-server/desk.js /srv/desk.mjs
EXPOSE 8080
# The loop restarts the desk functions if they exit; nginx stays the main process. nginx starts only once the desk
# functions listen (10 s at most): a stopped machine wakes on a visit, and Fly holds that visit until nginx is up,
# so the page's first /api/desk call no longer reaches nginx before Node and gets a 502.
CMD ["sh", "-c", "(while true; do node /srv/desk.mjs; sleep 1; done) & i=0; until nc -z 127.0.0.1 8081 || [ $i -ge 50 ]; do sleep 0.2; i=$((i+1)); done; exec nginx -g 'daemon off;'"]

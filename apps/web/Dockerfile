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

FROM nginx:alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080

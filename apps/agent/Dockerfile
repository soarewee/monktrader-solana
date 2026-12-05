# Build from the repository root, which holds the pnpm lockfile:
#   fly deploy -c fly.agent.toml        (or: docker build -f apps/agent/Dockerfile .)
FROM node:22-slim
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/agent/package.json apps/agent/package.json
# tsx (the runtime TypeScript loader) is a devDependency, so install everything. The root "prepare" script sets a
# git hook path and has no place in an image.
RUN pnpm install --frozen-lockfile --filter @monktrader/agent --ignore-scripts
COPY tsconfig.base.json ./
COPY apps/agent/tsconfig.json apps/agent/tsconfig.json
COPY apps/agent/src apps/agent/src
WORKDIR /repo/apps/agent
ENV NODE_ENV=production
EXPOSE 8790
CMD ["npx", "tsx", "src/main.ts"]

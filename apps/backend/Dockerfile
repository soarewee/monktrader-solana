FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
# tsx (runtime TS loader) is a devDependency, so install everything.
RUN npm ci --include=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
EXPOSE 8787
CMD ["npx", "tsx", "src/server.ts"]

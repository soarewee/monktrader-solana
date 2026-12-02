FROM node:22-slim AS build
WORKDIR /app
# Public build-time config (Railway passes service variables as build args).
ARG VITE_PRIVY_APP_ID
ARG VITE_API_URL
ENV VITE_PRIVY_APP_ID=$VITE_PRIVY_APP_ID VITE_API_URL=$VITE_API_URL
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx vite build

FROM node:22-slim
WORKDIR /app
RUN npm i -g serve@14 --no-audit --no-fund
COPY --from=build /app/dist ./dist
CMD ["sh", "-c", "serve -s dist -l tcp://0.0.0.0:${PORT:-8080}"]

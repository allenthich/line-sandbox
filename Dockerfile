# syntax=docker/dockerfile:1

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages/server/package.json packages/server/
COPY packages/liff-adapter/package.json packages/liff-adapter/
RUN npm ci --ignore-scripts
COPY packages/server packages/server
RUN npm run build -w @line-sandbox/server

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/server/package.json packages/server/
COPY packages/liff-adapter/package.json packages/liff-adapter/
RUN npm ci --omit=dev --ignore-scripts -w @line-sandbox/server

FROM node:24-alpine
# All interfaces inside the container; publish the port on 127.0.0.1 only (docker-compose.yml).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4568 \
    DB_PATH=/data/sandbox.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/packages/server/package.json ./packages/server/package.json
COPY --from=build /app/packages/server/dist ./packages/server/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4568
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4568/health || exit 1
CMD ["node", "packages/server/dist/main.js"]

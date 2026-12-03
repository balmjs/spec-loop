# Stage 1: Build Frontend (BalmJS 6) & Server Bundle
FROM node:22-alpine AS builder
RUN npm install -g pnpm@12
WORKDIR /app

COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
RUN apk add --no-cache python3 make g++ && pnpm install --frozen-lockfile

COPY . .
RUN pnpm lint:style && pnpm build && pnpm prune --prod

# Stage 2: Minimal Production Runtime
FROM node:22-alpine AS runner
WORKDIR /app
ARG SPECLOOP_COMMIT_SHA=""
ARG SPECLOOP_BUILD_DATE=""
ENV NODE_ENV=production \
    RUNTIME=node \
    PORT=3000 \
    DATA_DIR=/app/data \
    SPECLOOP_COMMIT_SHA=${SPECLOOP_COMMIT_SHA} \
    SPECLOOP_BUILD_DATE=${SPECLOOP_BUILD_DATE}

RUN mkdir -p /app/data/uploads && chown -R node:node /app

COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/dist-server ./dist-server
COPY --from=builder --chown=node:node /app/server/db ./server/db

USER node
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/health || exit 1

CMD ["node", "dist-server/node-entry.js"]

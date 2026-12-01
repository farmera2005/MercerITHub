# syntax=docker/dockerfile:1.7
# Mercer Landmark IT Hub — one Dockerfile; targets web, worker, migrate (and oidc-dev for trials).
#   docker compose build   (see compose.yaml)
ARG DOCKERHUB_PREFIX=docker.io/
ARG NODE_IMAGE=${DOCKERHUB_PREFIX}library/node:24-bookworm-slim

# ── base: Node 24 + pnpm (pinned by package.json "packageManager")
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app

# ── deps: all dependencies (dev included, needed to build)
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma
# Optional extra CA (build secret "extra_ca"), e.g. a TLS-inspecting firewall's CA.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm install --frozen-lockfile

# ── build: Next.js standalone app + bundled worker/scripts, then prune to prod deps
FROM deps AS build
COPY . .
# public/ holds static files; make sure it exists even if a checkout has none.
RUN mkdir -p public
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm build && pnpm build:node
RUN --mount=type=cache,id=pnpm,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    pnpm prune --prod --ignore-scripts

# ── web: Next.js standalone server
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 ITHUB_SERVICE=web
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
RUN mkdir -p /data/files && chown node:node /data/files
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

# ── runtime base for worker and migrate: prod node_modules + bundles
FROM ${NODE_IMAGE} AS node-runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/dist ./dist
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}

# ── worker: BullMQ jobs and schedules
FROM node-runtime AS worker
ENV ITHUB_SERVICE=worker WORKER_HEARTBEAT_FILE=/tmp/ithub-worker-heartbeat
RUN mkdir -p /data/files && chown node:node /data/files
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const fs=require('fs');const t=Date.parse(fs.readFileSync(process.env.WORKER_HEARTBEAT_FILE,'utf8'));process.exit(Date.now()-t<60000?0:1)"
CMD ["node", "--enable-source-maps", "dist/worker/index.mjs"]

# ── migrate: one-shot — apply migrations, then the idempotent bootstrap
FROM node-runtime AS migrate
ENV ITHUB_SERVICE=migrate
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/prisma.config.ts ./prisma.config.ts
USER node
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node --enable-source-maps dist/scripts/bootstrap.mjs"]

# ── oidc-dev: the Entra ID stand-in for trials and development (compose.dev.yaml). Not used in
# production. Reuses the deps layer (oidc-provider is a dev dependency).
FROM deps AS oidc-dev
COPY docker/dev/oidc ./docker/dev/oidc
USER node
EXPOSE 4400
CMD ["node", "docker/dev/oidc/server.mjs"]

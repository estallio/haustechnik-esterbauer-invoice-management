# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
FROM node:24-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@11.20.0

WORKDIR /repo

# Dependency layer: only manifests + lockfile, so source edits don't bust the install cache.
# (tsx and drizzle-kit are dev dependencies, so install everything; NODE_ENV=production is set afterwards.)
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hte/api..."

# Sources (tsx runs TypeScript directly; a compiled build can replace this later).
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api

ENV NODE_ENV=production
# File storage (volume `files-data`): owned by `node`, so a fresh named volume is writable.
RUN mkdir -p /data/files && chown node:node /data/files
WORKDIR /repo/apps/api
USER node
EXPOSE 3000
# Migrations are applied by src/index.ts on startup (RUN_MIGRATIONS=true).
# node directly (not pnpm) so SIGTERM reaches the app (graceful shutdown); compose adds tini (`init: true`).
CMD ["node", "--import", "tsx", "src/index.ts"]

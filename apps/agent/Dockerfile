# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
FROM node:24-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@11.20.0

WORKDIR /repo

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/agent/package.json apps/agent/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hte/agent..."

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/agent apps/agent

ENV NODE_ENV=production
WORKDIR /repo/apps/agent
USER node
EXPOSE 3302
CMD ["node", "--import", "tsx", "src/index.ts"]

# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
# The web app (static files) plus Caddy as the only public entry point: app, /api, /mcp and /agent on one origin.
FROM node:24-slim AS build

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@11.20.0

WORKDIR /repo

# Dependency layer: only manifests + lockfile (the app imports types from @hte/api).
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/app/package.json apps/app/
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hte/app..."

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/app apps/app
RUN pnpm --filter @hte/app build

FROM caddy:2

COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --chmod=755 deploy/web/entrypoint.sh /usr/local/bin/web-entrypoint
COPY --from=build /repo/apps/app/dist /srv

# A broken Caddyfile fails the build, not the server.
RUN PUBLIC_ORIGIN=http://localhost web-entrypoint caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

ENTRYPOINT ["web-entrypoint"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

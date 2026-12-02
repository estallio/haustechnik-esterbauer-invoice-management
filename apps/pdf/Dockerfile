# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).

# Pinned Typst release, same minor version as used for development (typst --version). Bump together with
# the local installation; the layout (page breaks) can change between minor versions.
ARG TYPST_VERSION=0.15.0

FROM debian:bookworm-slim AS typst
ARG TYPST_VERSION
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && rm -rf /var/lib/apt/lists/*
# Official release binaries (static musl builds) for linux x86_64 / aarch64.
RUN set -eux; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64|x86_64) arch=x86_64 ;; \
      arm64|aarch64) arch=aarch64 ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${arch}-unknown-linux-musl.tar.xz" \
      | tar -xJ --strip-components=1 -C /usr/local/bin "typst-${arch}-unknown-linux-musl/typst"; \
    typst --version

FROM node:24-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN npm install -g pnpm@11.20.0

COPY --from=typst /usr/local/bin/typst /usr/local/bin/typst

WORKDIR /repo

# Dependency layer: only manifests + lockfile (tsx is a dev dependency, so install everything).
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY apps/pdf/package.json apps/pdf/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hte/pdf..."

COPY tsconfig.base.json ./
COPY apps/pdf apps/pdf

ENV NODE_ENV=production \
    PORT=3001
WORKDIR /repo/apps/pdf
USER node
EXPOSE 3001
# node directly (not pnpm as PID 1) so SIGTERM reaches the service; compose adds tini (`init: true`).
CMD ["node", "--import", "tsx", "src/index.ts"]

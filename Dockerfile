# ==============================================================================
# Modern ERP Production Dockerfile (Next.js 16 Standalone + better-sqlite3 + Chromium)
# Compatible with x86_64 and ARM64 (Oracle Cloud Ampere A1)
# ==============================================================================

# Stages: deps (npm packages and the e-invoice validator) -> builder (next build)
# -> app (only the files that ship) -> runner (Chromium + those files).
#
# `app` can also come from outside: `--build-context app=<folder>` puts files that
# scripts/build-release.sh prepared straight into the runner, without building in
# the container. CI and scripts/deploy-direct.sh do that: their build starts from
# the previous one's cache. `docker build .` on its own still builds everything.

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Native compilation toolchain for better-sqlite3 (unzip: PINT AE artefacts)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    unzip \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --include=dev

# Official PINT AE validation artefacts (OpenPeppol), hash-verified and compiled
# for Saxon-JS. They are fetched at build time rather than committed
# (redistribution terms, docs/EINVOICING_PLAN.md 6.5). The build FAILS when the
# current release (1.0.5) cannot be downloaded, fails its pinned SHA-256 or does
# not compile: an image must never ship without the validator. The retired
# 1.0.4 artefacts are optional (a warning only). Before the source is copied, so
# that only a change of the script fetches them again.
COPY scripts/einvoicing/fetch-pint-artefacts.mjs ./scripts/einvoicing/
RUN mkdir -p /app/pint-artefacts \
    && ERP_PINT_ARTEFACTS_DIR=/app/pint-artefacts node scripts/einvoicing/fetch-pint-artefacts.mjs \
    && ERP_PINT_ARTEFACTS_DIR=/app/pint-artefacts node scripts/einvoicing/fetch-pint-artefacts.mjs --check --version 1.0.5

FROM deps AS builder
# Declared after dependency install so a new revision does not invalidate the
# cached npm ci layer.
ARG APP_REVISION=development
ENV APP_REVISION=${APP_REVISION}
COPY . .
RUN ERP_PINT_ARTEFACTS_DIR=/app/pint-artefacts bash scripts/build-release.sh /out

FROM scratch AS app
COPY --from=builder /out/ /

# The runtime without the app: changes rarely, so it stays in every cache.
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runner
WORKDIR /app

# Headless Chromium for PDF rendering: the headless-shell build only (no UI),
# about 2.6x faster per PDF and half the memory of the full browser on 1 OCPU.
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium-headless-shell \
    ca-certificates \
    fonts-liberation \
    curl \
    && rm -rf /var/lib/apt/lists/*

# puppeteer-core never downloads a browser; it uses the system Chromium.
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-headless-shell
ENV XDG_CONFIG_HOME=/tmp/chromium-config
ENV XDG_CACHE_HOME=/tmp/chromium-cache
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV ERP_DATA_DIR=/app/data
ENV ERP_MIGRATION_MODE=external
ENV ERP_PINT_ARTEFACTS_DIR=/app/pint-artefacts
RUN groupadd --gid 10001 erp && useradd --uid 10001 --gid erp --no-create-home erp \
    && mkdir -p /app/data /app/.next/cache \
    && chown erp:erp /app /app/data /app/.next /app/.next/cache

# What changes least comes first: a layer whose files are the same as last time
# comes from the build cache, and is neither uploaded nor downloaded again.
# --chown sets ownership while copying; a later `chown -R` would duplicate every
# file into another layer.
COPY --from=app --chown=erp:erp /pint-artefacts ./pint-artefacts
COPY --from=app --chown=erp:erp /node_modules ./node_modules
COPY --from=app --chown=erp:erp /server ./

ARG APP_REVISION=development
ENV APP_REVISION=${APP_REVISION}
LABEL org.opencontainers.image.source="https://github.com/MuhammadRayyan/erp-software-2.0" \
      org.opencontainers.image.revision=${APP_REVISION}
USER 10001:10001
VOLUME /app/data

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --start-interval=1s --retries=3 \
  CMD curl -f http://localhost:3000/api/health || exit 1

CMD ["node", "--require", "./node-preload.cjs", "server.js"]

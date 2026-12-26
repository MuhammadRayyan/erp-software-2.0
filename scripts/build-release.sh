#!/usr/bin/env bash
# Builds the app and puts exactly the files that ship into one folder, laid out
# for the Dockerfile's `runner` stage:
#   <out>/pint-artefacts   e-invoice validator (from ERP_PINT_ARTEFACTS_DIR)
#   <out>/node_modules     production packages, traced by Next.js
#   <out>/server           everything else that goes into /app
#
# Used inside the Docker build, by CI and by scripts/deploy-direct.sh. Types are
# not checked here: the pull request does that (npm run typecheck).
#   APP_REVISION=<sha> ERP_PINT_ARTEFACTS_DIR=<dir> bash scripts/build-release.sh <out>
set -Eeuo pipefail
out="${1:?output folder required}"
: "${APP_REVISION:?APP_REVISION required}" "${ERP_PINT_ARTEFACTS_DIR:?ERP_PINT_ARTEFACTS_DIR required}"
export NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 ERP_SKIP_TYPECHECK=1 NEXT_PHASE=phase-production-build
unset NEXT_DIST_DIR
# The build cache only grows; past this size reading it costs more than it saves.
if [[ "$(du -sm .next/cache/turbopack 2>/dev/null | cut -f1)" -gt 1500 ]]; then rm -rf .next/cache/turbopack; fi
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export ERP_DATA_DIR="$scratch/data"
mkdir -p "$ERP_DATA_DIR"

node scripts/einvoicing/fetch-pint-artefacts.mjs --check --version 1.0.5
npm run build:ops
node .ops/ops.cjs release-info > .ops/release.json
npm sbom --package-lock-only --omit=dev --sbom-format cyclonedx --sbom-type application > .ops/production-dependencies.cdx.json
node .ops/ops.cjs migrate > "$scratch/migrate.log" || { cat "$scratch/migrate.log" >&2; exit 1; }
npm run build

rm -rf -- "$out"
mkdir -p "$out/server/.next"
cp -a "$ERP_PINT_ARTEFACTS_DIR" "$out/pint-artefacts"
cp -a .next/standalone/. "$out/server/"
mv "$out/server/node_modules" "$out/node_modules"
rm -rf -- "$out/server/.next/static" "$out/server/public" "$out/server/tools"
# Build records and stray source files that nothing reads at run time.
find "$out/server/.next/server" -name '*.nft.json' -delete
rm -rf -- "$out/server/src"
cp -a .next/static "$out/server/.next/static"
node scripts/compress-static.mjs "$out/server/.next/static" .next/cache/brotli
cp -a public "$out/server/public"
cp -a .ops "$out/server/tools"
cp -a scripts/node-preload.cjs "$out/server/node-preload.cjs"
# Never ship secrets or business data, whatever the working folder holds.
if find "$out" \( -name '.env' -o -name '.env.*' -o -name '*.sqlite*' -o -name '*.manager' -o -name '*.erpbackup' \) | grep .; then
  echo "Refusing to ship the files above" >&2
  exit 1
fi

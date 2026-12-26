#!/usr/bin/env bash
# Exercise failure recovery with isolated command doubles; never contacts production.
set -Eeuo pipefail
workspace="$(pwd)"
temporary="$(mktemp -d)"
mkdir -p "$temporary/bin"
cat > "$temporary/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >> "$TEST_ROOT/docker-calls.log"
if [[ "$1" == pull && "$TEST_CASE" == pull-failure ]]; then exit 31; fi
if [[ "$1 $2" == 'image inspect' && "$*" != *--format* ]]; then exit 1; fi
if [[ "$*" == *'cat /etc/caddy/Caddyfile'* ]]; then cat "$TEST_ROOT/Caddyfile"; exit 0; fi
if [[ "$1 $2" == 'inspect modern-erp' ]]; then echo previous-image; exit 0; fi
if [[ "$1 $2" == 'image inspect' ]]; then echo "$TEST_REVISION"; exit 0; fi
if [[ "$1" == compose && "$*" == *'config --images'* ]]; then printf 'caddy:2-alpine@sha256:%064d\n' 0; exit 0; fi
if [[ "$*" == *'tools/ops.cjs schema-fingerprint'* ]]; then
  if [[ "$TEST_CASE" == incompatible-schema && -f "$TEST_ROOT/migrated" ]]; then echo new-schema; else echo old-schema; fi
elif [[ "$*" == *'tools/ops.cjs prepare '* ]]; then
  if [[ "$TEST_CASE" == rehearsal-failure ]]; then exit 33; fi
  if [[ "$TEST_CASE" == prepare-timeout ]]; then sleep 3; fi
  if [[ "$TEST_CASE" == swap* ]]; then echo swap; else echo migrate; fi
elif [[ "$*" == *'tools/ops.cjs backup '* && "$TEST_CASE" == backup-failure ]]; then exit 32
elif [[ "$*" == *'tools/ops.cjs backup '* && "$TEST_CASE" == backup-timeout ]]; then sleep 3
elif [[ "$*" == *'tools/ops.cjs migrate'* ]]; then
  touch "$TEST_ROOT/migrated"
  if [[ "$TEST_CASE" == migration-failure ]]; then exit 34; fi
elif [[ "$*" == *'previous-image tools/ops.cjs compatible'* && "$TEST_CASE" == incompatible-schema ]]; then exit 35
fi
exit 0
MOCK
cat > "$temporary/bin/curl" <<'MOCK'
#!/usr/bin/env bash
if [[ "$*" == *https://* && ( "$TEST_CASE" == health-failure || "$TEST_CASE" == swap-health-failure || "$TEST_CASE" == incompatible-schema ) ]]; then exit 22; fi
printf '{"status":"ok","revision":"%s"}\n' "$TEST_REVISION"
MOCK
cat > "$temporary/bin/sudo" <<'MOCK'
#!/usr/bin/env bash
# Ownership changes are no-ops here; rotation deletes run for real inside the test root.
[[ "${1:-}" == -n ]] && shift
if [[ "${1:-}" == rm ]]; then exec "$@"; fi
exit 0
MOCK
if ! command -v flock >/dev/null; then printf '#!/usr/bin/env bash\nexit 0\n' > "$temporary/bin/flock"; fi
cat > "$temporary/bin/python3" <<'MOCK'
#!/usr/bin/env bash
node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));if(j.status!=="ok"||j.revision!==process.argv[1])process.exit(1)' "$TEST_REVISION"
MOCK
chmod +x "$temporary/bin/"*
export PATH="$temporary/bin:$PATH"
export TEST_REVISION=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
image="ghcr.io/example/erp@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

for scenario in success swap pull-failure rehearsal-failure prepare-timeout backup-failure backup-timeout migration-failure health-failure swap-health-failure incompatible-schema; do
  export TEST_CASE="$scenario" TEST_ROOT="$temporary/$scenario" ERP_DEPLOY_ROOT="$temporary/$scenario"
  export ERP_BACKUP_TIMEOUT=1s
  mkdir -p "$TEST_ROOT/releases/$TEST_REVISION" "$TEST_ROOT/data"
  printf 'previous configuration\n' > "$TEST_ROOT/docker-compose.yml"
  printf 'previous caddy\n' > "$TEST_ROOT/Caddyfile"
  printf 'new configuration\n' > "$TEST_ROOT/releases/$TEST_REVISION/docker-compose.yml"
  printf 'new caddy\n' > "$TEST_ROOT/releases/$TEST_REVISION/Caddyfile"
  printf 'APP_DOMAIN=erp.example.invalid\n' > "$TEST_ROOT/runtime.env"
  # Older snapshots and releases that housekeeping should rotate down to ten.
  for day in 01 02 03 04 05 06 07 08 09 10 11 12; do
    mkdir -p "$TEST_ROOT/backups/202601${day}T000000Z-old" "$TEST_ROOT/releases/old-release-$day"
    touch -d "2026-01-$day" "$TEST_ROOT/releases/old-release-$day"
  done
  status=0
  bash "$workspace/scripts/deploy.sh" "$image" "$TEST_REVISION" > "$TEST_ROOT/output.log" 2>&1 || status=$?
  # Without a database change nothing is stopped by hand, backed up offline or migrated.
  if [[ "$scenario" == swap* ]]; then
    if grep -qE '^stop |ops.cjs (backup|migrate|schema-fingerprint)' "$TEST_ROOT/docker-calls.log"; then echo \"Unexpected in $scenario\" >\&2; exit 1; fi
  fi
  if [[ "$scenario" == success ]]; then
    # The rehearsal comes before the app is stopped, the backup and the migration after.
    [[ "$(grep -nE 'ops.cjs prepare' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" -lt "$(grep -nE '^stop ' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" ]]
    [[ "$(grep -nE '^stop ' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" -lt "$(grep -nE 'ops.cjs backup' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" ]]
    [[ "$(grep -nE 'ops.cjs backup' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" -lt "$(grep -nE 'ops.cjs migrate' "$TEST_ROOT/docker-calls.log" | cut -d: -f1)" ]]
  fi
  if [[ "$scenario" == success || "$scenario" == swap ]]; then
    [[ "$status" == 0 && -f "$TEST_ROOT/releases/$TEST_REVISION/deployed-image.txt" ]]
    grep -q '^image prune -f' "$TEST_ROOT/docker-calls.log"
    [[ "$(find "$TEST_ROOT/backups" -mindepth 1 -maxdepth 1 -type d | wc -l)" == 10 ]]
    [[ ! -d "$TEST_ROOT/backups/20260101T000000Z-old" && -d "$TEST_ROOT/backups/20260112T000000Z-old" ]]
    [[ "$(find "$TEST_ROOT/releases" -mindepth 1 -maxdepth 1 -type d | wc -l)" == 10 && -d "$TEST_ROOT/releases/$TEST_REVISION" ]]
    [[ ! -d "$TEST_ROOT/releases/old-release-01" && -d "$TEST_ROOT/releases/old-release-12" ]]
  else
    # A failed deployment never rotates anything away.
    [[ -d "$TEST_ROOT/backups/20260101T000000Z-old" && -d "$TEST_ROOT/releases/old-release-01" ]]
    [[ "$status" != 0 && ! -f "$TEST_ROOT/releases/$TEST_REVISION/deployed-image.txt" ]]
    # What fails before the app is stopped costs no downtime: nothing is stopped or started.
    if [[ "$scenario" == pull-failure || "$scenario" == rehearsal-failure || "$scenario" == prepare-timeout ]]; then
      if grep -qE '^stop |compose .* up ' "$TEST_ROOT/docker-calls.log"; then echo \"Unexpected in $scenario\" >\&2; exit 1; fi
      if [[ "$scenario" == prepare-timeout ]]; then grep -q '^rm -f erp-operation-' "$TEST_ROOT/docker-calls.log"; fi
    elif [[ "$scenario" != incompatible-schema ]]; then
      grep -q 'previous configuration' "$TEST_ROOT/docker-compose.yml"
      grep -q 'Previous release restored' "$TEST_ROOT/output.log"
      if [[ "$scenario" == backup-timeout ]]; then grep -q '^rm -f erp-operation-' "$TEST_ROOT/docker-calls.log"; fi
    fi
    if [[ "$scenario" == incompatible-schema ]]; then
      grep -q 'schema is incompatible' "$TEST_ROOT/output.log"
      if grep -q 'Previous release restored' "$TEST_ROOT/output.log"; then echo \"Unexpected in $scenario\" >\&2; exit 1; fi
    fi
  fi
  echo "Deployment scenario passed: $scenario"
done

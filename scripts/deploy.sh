#!/usr/bin/env bash
# Puts one image on this server. Everything that can happen while the current
# version keeps running does: download, checks, a backup and, when this version
# changes a database, a rehearsal of that change on a copy. Then:
#   swap     no database changes: the app is replaced (a few seconds, during which
#            Caddy holds requests instead of refusing them).
#   migrate  the app is stopped, backed up again, migrated and started.
# A failure at any point leaves, or puts back, the version that was running.
set -Eeuo pipefail
umask 077

image="${1:?immutable image digest required}"
revision="${2:?Git revision required}"
root="${ERP_DEPLOY_ROOT:-/opt/modern-erp}"
# localhost:5001 is this server's own registry (scripts/deploy-direct.sh).
repositories=(ghcr.io/muhammadrayyan/erp-software-2.0 localhost:5001/erp)
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || { echo "Invalid revision" >&2; exit 1; }
[[ "$image" =~ ^(ghcr\.io/[a-z0-9._/-]+|localhost:5001/erp)@sha256:[a-f0-9]{64}$ ]] || { echo "Deploy by registry digest only" >&2; exit 1; }
cd "$root"
exec 9>"$root/.deploy.lock"
flock -w 900 9 || { echo "Another deployment holds the host lock" >&2; exit 1; }
SECONDS=0
step() { echo "[$SECONDS s] $*"; }
release="$root/releases/$revision"
test -f "$release/docker-compose.yml"
test -f "$release/Caddyfile"
test -r "$root/runtime.env"
[[ "$(df --output=avail -k "$root" | tail -1 | tr -d ' ')" -gt 5242880 ]] || { echo "At least 5 GiB free disk is required" >&2; exit 1; }

step "Image and configuration"
pull() { docker image inspect "$1" >/dev/null 2>&1 || docker pull --quiet "$1"; }
pull "$image"
caddy_image="$(ERP_IMAGE="$image" ERP_RUNTIME_ENV_FILE="$root/runtime.env" docker compose --env-file "$root/runtime.env" -f "$release/docker-compose.yml" config --images | awk '/^caddy:/{print; exit}')"
[[ "$caddy_image" =~ ^caddy:.*@sha256:[a-f0-9]{64}$ ]] || { echo "Caddy must be pinned by digest" >&2; exit 1; }
pull "$caddy_image"
new_caddyfile=true
if docker exec erp-caddy cat /etc/caddy/Caddyfile 2>/dev/null | cmp -s - "$release/Caddyfile"; then new_caddyfile=false; fi
if [[ "$new_caddyfile" == true ]]; then
  docker run --rm --network none --env-file "$root/runtime.env" -v "$release/Caddyfile:/etc/caddy/Caddyfile:ro" "$caddy_image" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
fi
[[ "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" == "$revision" ]] || { echo "Image revision mismatch" >&2; exit 1; }
mkdir -p "$root/static" "$root/backups"
# The image's own checks, and its scripts and styles beside those of earlier
# releases: tabs that are still open keep loading the files they started with.
docker run --rm --user 0:0 --network none --env-file "$root/runtime.env" -v "$root/static:/assets" --entrypoint sh "$image" -c '
  set -e
  test ! -f /app/.env && test ! -f /app/.env.local && test ! -f /app/manager_backup_file.manager
  node tools/ops.cjs validate-env
  cp -Rn /app/.next/static/. /assets/'

previous="$(docker inspect modern-erp --format '{{.Image}}' 2>/dev/null || true)"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup="$root/backups/$stamp-$revision"
cp "$root/docker-compose.yml" "$release/previous-compose.yml"
cp "$root/Caddyfile" "$release/previous-Caddyfile"
if [[ -f "$root/.release.env" ]]; then cp "$root/.release.env" "$release/previous-release.env"; fi
if [[ -n "$previous" ]]; then docker tag "$previous" "modern-erp:rollback-$stamp"; fi

compose() { ERP_RUNTIME_ENV_FILE="$root/runtime.env" docker compose --project-name modern-erp --env-file "$root/runtime.env" --env-file "$root/.release.env" -f "$root/docker-compose.yml" "$@"; }
operation="erp-operation-${revision:0:12}-$$"
run_operation() {
  local limit="$1" status=0
  shift
  timeout --foreground --kill-after=5s "$limit" docker run --rm --name "$operation" --user 0:0 --network none --env-file "$root/runtime.env" "$@" || status=$?
  if [[ "$status" != 0 ]]; then docker rm -f "$operation" >/dev/null 2>&1 || true; fi
  return "$status"
}
ops() {
  local limit=120s
  if [[ "$1" == migrate ]]; then limit=300s; fi
  run_operation "$limit" -v "$root/data:/app/data" --entrypoint node "$image" tools/ops.cjs "$@"
}
before_schema=""
stopped=false
success=false
migration_started=false
on_exit() {
  status=$?
  docker rm -f "$operation" >/dev/null 2>&1 || true
  if [[ "$success" != true && "$stopped" == true && -n "$previous" ]]; then
    set +e
    echo "Deployment failed; checking whether the previous image can safely restart." >&2
    compatible=false
    if [[ "$migration_started" == false ]]; then compatible=true
    else
      after_schema="$(ops schema-fingerprint)"
      if [[ -n "$before_schema" && "$before_schema" == "$after_schema" ]]; then compatible=true; fi
    fi
    if [[ "$compatible" != true ]]; then
      if run_operation 120s -v "$root/data:/app/data:ro" --entrypoint node "$previous" tools/ops.cjs compatible; then compatible=true; fi
    fi
    if [[ "$compatible" == true ]]; then
      cp "$release/previous-compose.yml" "$root/docker-compose.yml"
      cp "$release/previous-Caddyfile" "$root/Caddyfile"
      if [[ -f "$release/previous-release.env" ]]; then cp "$release/previous-release.env" "$root/.release.env"; else printf 'ERP_IMAGE=%s\n' "$previous" > "$root/.release.env"; fi
      compose up -d --no-build --pull never modern-erp
      apply_caddyfile
      if curl --fail --silent --retry 10 --retry-delay 2 --retry-all-errors http://localhost/api/health >/dev/null; then
        echo "Previous release restored; the deployment is still marked FAILED." >&2
      else echo "CRITICAL: previous release did not recover. Backup: $backup" >&2; fi
    else
      compose stop modern-erp
      echo "CRITICAL: schema is incompatible with the previous release. Forward repair or an explicit coordinated restore is required. Backup: $backup" >&2
    fi
    status=1
  fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# The running Caddy reads this file through a bind mount; a mount that no longer follows it needs a new container.
apply_caddyfile() {
  if ! docker exec erp-caddy cat /etc/caddy/Caddyfile | cmp -s - "$root/Caddyfile"; then
    compose up -d --no-build --pull never --force-recreate caddy
  fi
  docker exec erp-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
}

step "Backup and rehearsal (the app keeps running)"
prepared="$(run_operation "${ERP_BACKUP_TIMEOUT:-180s}" -v "$root/data:/app/data" -v "$root/backups:/backups" --entrypoint node "$image" \
  tools/ops.cjs prepare "/backups/$(basename "$backup")")"
echo "$prepared"
change="$(tail -n 1 <<< "$prepared")"
[[ "$change" == swap || "$change" == migrate ]] || { echo "Unexpected answer from the preparation: $change" >&2; exit 1; }

if [[ "$change" == migrate ]]; then
  step "Migration (the app is stopped)"
  # SIGTERM drains in-flight work; no new app process can write during the snapshot/migration window.
  if [[ -n "$previous" ]]; then docker stop --time 30 modern-erp >/dev/null; fi
  stopped=true
  before_schema="$(ops schema-fingerprint)"
  run_operation "${ERP_BACKUP_TIMEOUT:-60s}" -e ERP_BACKUP_QUIESCED=true \
    -v "$root/data:/app/data:ro" -v "$root/backups:/backups" --entrypoint sh "$image" \
    -c 'node tools/ops.cjs backup "$1" && node tools/ops.cjs verify-backup "$1"' sh "/backups/$(basename "$backup")"
  migration_started=true
  ops migrate
fi
if [[ -f "$root/.invalidate-sessions" ]]; then ops invalidate-sessions; fi
sudo -n chown -R 10001:10001 "$root/data"
sudo -n chmod -R go-rwx "$root/data"

step "Start"
stopped=true
cp "$release/docker-compose.yml" "$root/docker-compose.yml"
cp "$release/Caddyfile" "$root/Caddyfile"
printf 'ERP_IMAGE=%s\n' "$image" > "$root/.release.env"
# Before the app is replaced: a reload would drop the requests Caddy is holding.
if [[ "$new_caddyfile" == true ]]; then apply_caddyfile; fi
compose up -d --no-build --pull never modern-erp caddy
healthy() { python3 -c 'import json,sys; j=json.load(sys.stdin); assert j["status"]=="ok" and j["revision"]==sys.argv[1]' "$revision" 2>/dev/null; }
for attempt in $(seq 1 300); do
  if curl --fail --silent --max-time 30 http://localhost/api/health | healthy; then break; fi
  sleep 0.2
done
step "Checks"
docker exec modern-erp node tools/ops.cjs check
curl --fail --silent --show-error --retry 8 --retry-delay 2 --retry-all-errors "https://$(sed -n 's/^APP_DOMAIN=//p' "$root/runtime.env")/api/health" | healthy
printf '%s\n' "$image" > "$release/deployed-image.txt"
if [[ -f "$root/.invalidate-sessions" ]]; then rm -- "$root/.invalidate-sessions"; fi
success=true

# Housekeeping after a verified release. Best effort: it never fails or rolls
# back a deployment that has already succeeded. Keeps the running image, the
# newest rollback tags and the newest backups and release directories.
prune_host() {
  local keep_rollbacks="${ERP_KEEP_ROLLBACKS:-3}" keep_backups="${ERP_KEEP_BACKUPS:-10}"
  docker images --format '{{.Repository}}:{{.Tag}}' modern-erp | grep ':rollback-' | sort -r \
    | tail -n "+$((keep_rollbacks + 1))" | xargs -r docker rmi || true
  # Release images are pulled by digest; drop every reference except the one now running.
  # An image still tagged as a kept rollback only loses its digest reference.
  for repository in "${repositories[@]}"; do
    docker images --digests --format '{{.Repository}}@{{.Digest}}' "$repository" | grep -v '@<none>$' \
      | grep -vxF "$image" | xargs -r docker rmi || true
  done
  docker image prune -f || true
  # Snapshots are written by root inside the operation container.
  find "$root/backups" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -r \
    | tail -n "+$((keep_backups + 1))" | sed "s#^#$root/backups/#" | xargs -r sudo -n rm -rf -- || true
  find "$root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -rn | awk '{print $2}' \
    | grep -vxF "$revision" | tail -n "+$keep_backups" | sed "s#^#$root/releases/#" | xargs -r rm -rf -- || true
}
prune_host > "$root/.last-prune.log" 2>&1 || echo "Host housekeeping skipped; see $root/.last-prune.log" >&2
step "Done"
echo "Verified release $revision deployed from $image ($change). Previous image retained: $previous. Backup: $backup"

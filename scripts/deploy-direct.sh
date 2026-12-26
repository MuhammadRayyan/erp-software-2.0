#!/usr/bin/env bash
# Puts a commit on the test server straight from the development machine, in
# about a minute, without waiting for GitHub:
#
#   npm run deploy:test                 the commit you are on
#   npm run deploy:test -- <commit>     any other commit or branch
#
# Only committed files are deployed: it builds in its own copy of the repository
# (~/.cache/erp-direct), which keeps the build cache, so mostly what changed is
# built and sent. On the server it is the same deployment as a release
# (scripts/deploy.sh): backup, rehearsal, health checks, and the previous version
# back when something fails. No tests run here; the pull request runs them.
#
# A new migration that reaches the server is frozen: never edit or renumber it
# afterwards (docs/DEPLOYMENT.md, Quick deploy).
set -Eeuo pipefail
host="${ERP_DEPLOY_HOST:-ubuntu@193.123.65.48}"
work="${ERP_DIRECT_CACHE:-$HOME/.cache/erp-direct}"
registry_image="registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586"
port=5001
repository="$(git rev-parse --show-toplevel)"
revision="$(git -C "$repository" rev-parse --verify "${1:-HEAD}^{commit}")"
SECONDS=0
step() { echo "[$SECONDS s] $*"; }
docker_() { if docker info >/dev/null 2>&1; then docker "$@"; else sudo -n docker "$@"; fi; }
step "Deploying $(git -C "$repository" log -1 --format='%h %s' "$revision")"
if [[ -n "$(git -C "$repository" status --porcelain --untracked-files=no)" && -z "${1:-}" ]]; then echo "Note: changes that are not committed are not deployed."; fi

mkdir -p "$work"
exec 9>"$work/.lock"
flock -n 9 || { echo "Another direct deploy is running on this machine" >&2; exit 1; }
control="$(mktemp -d)/ssh"
remote() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o ControlPath="$control" "$host" "$@"; }
cleanup() {
  status=$?
  trap - EXIT
  # The upload folder of the server's registry is only a cache; empty it when it gets large.
  remote "docker rm -f erp-registry >/dev/null 2>&1; [ \"\$(docker system df -v --format '{{range .Volumes}}{{if eq .Name \"erp_registry\"}}{{.Size}}{{end}}{{end}}' | grep -cE '^([2-9]|[0-9]{2,})(\.[0-9]+)?GB')\" = 0 ] || docker volume rm erp_registry >/dev/null" || true
  ssh -o ControlPath="$control" -O exit "$host" 2>/dev/null || true
  rm -rf -- "$(dirname "$control")"
  exit "$status"
}
# One connection for everything, and the server's registry on this machine's port.
ssh -o BatchMode=yes -o ConnectTimeout=15 -o ControlMaster=yes -o ControlPath="$control" -o ControlPersist=yes -o ExitOnForwardFailure=yes \
  -f -N -L "127.0.0.1:$port:127.0.0.1:$port" "$host"
trap cleanup EXIT

# The server gets its registry ready while the build runs.
remote "docker rm -f erp-registry >/dev/null 2>&1; docker run -d --name erp-registry -p 127.0.0.1:$port:5000 -v erp_registry:/var/lib/registry $registry_image >/dev/null" &
registry=$!

tree="$work/tree"
# A full copy (Git links the files, so it costs no space): one that borrows from the
# repository breaks once a deployed branch is deleted and cleaned up there.
if [[ ! -e "$tree/.git" ]]; then git clone --quiet --no-checkout "$repository" "$tree"; fi
git -C "$tree" fetch --quiet "$repository" "$revision"
git -C "$tree" checkout --quiet --force --detach "$revision"
git -C "$tree" clean --quiet -fdx -e node_modules -e .next -e .deps
cd "$tree"
lock="$(sha256sum package-lock.json | cut -d' ' -f1) $(node --version)"
if [[ "$(cat .deps 2>/dev/null)" != "$lock" ]]; then
  step "Installing packages"
  npm ci --no-audit --no-fund --loglevel=error
  echo "$lock" > .deps
fi
export ERP_PINT_ARTEFACTS_DIR="$work/pint-artefacts" APP_REVISION="$revision"
if ! node scripts/einvoicing/fetch-pint-artefacts.mjs --check --version 1.0.5 >/dev/null 2>&1; then
  step "Fetching the e-invoice validator"
  node scripts/einvoicing/fetch-pint-artefacts.mjs
fi
step "Building"
if ! bash scripts/build-release.sh "$work/out" > "$work/build.log" 2>&1; then tail -60 "$work/build.log" >&2; exit 1; fi
wait "$registry"
step "Making the image and sending what changed"
# Only the Dockerfile's last stage runs: the app's files come from the folder above.
# Layers the server already has are not sent.
rm -f "$work/image.json"
if ! docker_ buildx build --progress=plain --provenance=false --build-context "app=$work/out" --build-arg "APP_REVISION=$revision" \
  --output "type=image,name=localhost:$port/erp:direct,push=true,unpack=false,compression=zstd,compression-level=3" \
  --metadata-file "$work/image.json" - < Dockerfile > "$work/image.log" 2>&1; then tail -40 "$work/image.log" >&2; exit 1; fi
digest="localhost:$port/erp@$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))["containerimage.digest"]' "$work/image.json")"
[[ "$digest" =~ ^localhost:$port/erp@sha256:[a-f0-9]{64}$ ]]
step "Putting it on the server"
release="/opt/modern-erp/releases/$revision"
tar -cf - docker-compose.yml Caddyfile -C scripts deploy.sh | remote "umask 077; mkdir -p $release && tar -xf - -C $release"
remote "bash $release/deploy.sh '$digest' '$revision'"
step "Live: $(git log -1 --format='%h %s' "$revision")"

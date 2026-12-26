# Production releases and recovery

The supported production path is a pull request to `main`, required verification, an immutable ARM64 container image, and a serialized deployment to the Oracle VM. Use Node 24 LTS and npm 11 (bundled with Node 24; `packageManager` in `package.json` pins it) with `package-lock.json` (strict peer dependencies; no `legacy-peer-deps`); `.nvmrc` selects the supported major. `docker-compose.yml` is the canonical production definition. `compose.prod.yaml` includes it for compatibility.

## Everyday remote work

Current scope: a few businesses and 5–10 users in closed testing. The owner is keeping the repository public and deferring additional hardening/maintenance automation. Existing release gates remain enabled. This runbook does not authorize a host reboot or new infrastructure by itself.

1. Create a short branch from current `main`, make the change, and open a pull request.
2. The **Verify source and financial regressions** check is an aggregator over four parallel jobs and passes only if all succeed:
   - **Static checks**: validates the workflow and deployment failure recovery, typechecks (TypeScript 7, installed as `typescript-7` beside the 6.0 that ESLint needs: 6 s instead of a minute), lints (only files that changed, from a cache), checks permissions and the Drizzle schema, and audits production dependencies.
   - **Unit, accounting and integration tests**: 3 shares of `tests/{unit,accounting,platform,integration}/` (includes the production-hardening suite). `scripts/build-tests.mjs` first compiles all test files once (2 s), since loading TypeScript in each of the ~200 test processes took longer than the tests. They run with a cached Playwright Chromium for the PDF tests and the PINT AE validator for the Schematron tests.
   - **Browser tests**: 8 shares, each building production (from the build cache) and running its part of `tests/e2e/` (one retry in CI; failure evidence uploaded as an artifact).
   - **Speed check**: opens every page of a small and of a large business and fails when one got heavy ([ARCHITECTURE.md](ARCHITECTURE.md), Keeping it fast).

   Every job installs dependencies through `.github/actions/setup-deps`: `node_modules` is restored from a cache keyed on the runner, the exact Node version and `package-lock.json`, and built with `npm ci` only on a miss. Pull requests read `main`'s cache; the **Refresh the dependency cache** job on each push to `main` creates it when the lockfile changed.
3. **Verify ARM64 production image** runs at the same time as the source checks (it does not wait for them) and builds (Buildx with a GitHub Actions layer cache that only `main` writes, so pull requests reuse it without uploading) the actual Linux ARM64 image and exercises its runtime validation, migrations, checks, readiness, login route, non-root user, and secret-file exclusions. A deliberately interrupted synthetic process leaves committed system/tenant WAL files; CI snapshots the read-only source, checksums the backup, confirms committed rows/attachments survived, and rehearses restoration/migration.
4. Merge only after both required checks pass. When a pull request's source checks pass, its verify job records the Git tree it tested (artifact `verified-source-<tree>`, kept 14 days). On the push to `main` after the merge, **Find an earlier verification of this exact source** looks for that record: when `main` has exactly the same files (the branch must be up to date, so a squash or merge adds nothing) and the record comes from a pull request run of this repository (not a fork), the source, unit and browser jobs are skipped and the verify check passes, naming the run it reused. Anything else (no record, a direct push, an API error) runs every check, and so does a manual dispatch. The image is always rebuilt and tested on `main`: it is rebuilt and pushed to GHCR under a `candidate-<sha>` tag; **Publish verified release** then gives that exact digest its `<sha>` release tag (a registry re-tag, no rebuild) only after both checks pass, and the deployment uses that digest. Rollbacks resolve only `<sha>` tags, so an image whose checks failed can never be deployed. Candidate tags of failed runs stay in GHCR and can be deleted. The image carries the Git revision in its labels and health response.
5. Deployment is serialized by GitHub concurrency and a host `flock`. While the current version keeps running, `scripts/deploy.sh` pulls the image, checks it, takes a backup (SQLite's online backup) and, when the release changes a database, rehearses that on a copy. Without database changes the app is then only swapped: a few seconds in which Caddy holds requests instead of refusing them. With database changes it stops the app, takes the backup again with nothing writing, verifies it, migrates and starts. Then it verifies every registered tenant plus public HTTPS/revision. A failure before the app is stopped costs no downtime; a later one brings the previous version back.

The `production` GitHub environment must allow only protected branches. Protect `main` with the two check names above, strict up-to-date checks, required pull requests, no force pushes/deletion, and resolved conversations. A single-maintainer repository can require PRs with zero additional approvals; a second reviewer can be required when collaborators are available.

`npm run test:e2e` runs every Playwright spec; `npm run test:e2e:parallel` runs the same suite as one shard per CPU (each with its own server, port and data; results in `test-results/browser-shardN`), about 30% faster on a 3-core machine. Both need `NEXT_DIST_DIR=.next-validate npm run build` first. The single run goes under `tests/e2e/` from one config (`playwright.config.ts`) against a single production server on disposable data. The `gate` project holds the security, permission and release checks (business/action boundaries, settlement flows, payroll, PDFs, keyboard/mobile, reporting drill-downs, UAE workflows, Maker-Checker, Sprint 2/3 UI); `npm run test:e2e:gate` runs only those. The `workflows` project covers module flows (sales, purchases, inventory, banking, VAT, settings, activity log). CI splits the suite across 8 parallel jobs (`node scripts/run-shard.mjs browser n/8`, each with its own build and server), balanced by how long each file took (`tests/timings.json`; refresh it now and then with `node scripts/run-shard.mjs record` after downloading a run's `timings-*` artifacts into `test-results/`); locally, `ERP_BROWSER_PORT` lets shards run side by side. The fixture is `scripts/prepare-acceptance-fixture.ts`; failure evidence lands in `test-results/browser`. Each release from `main` must pass the full source + image gates (run on its pull request or on `main`) before promotion; a quick deploy is the one exception and never gets a release tag.

The workflow uses the existing `SERVER_HOST`, `SERVER_USER`, and `SSH_PRIVATE_KEY` secrets. `SERVER_KNOWN_HOSTS` is a repository variable containing the verified public SSH host key entry, not a key obtained blindly during deployment. Third-party Actions are pinned by commit SHA and the `node:24-bookworm-slim` and Caddy base images by digest; Dependabot proposes updates. Measured 26 December 2026: pull request checks 3.5 minutes (6–7 before), the image job 1.9 minutes on a pull request (3.1 before).

### Direct deploy from the development machine

`npm run deploy:test` puts the commit you are on (or `npm run deploy:test -- <commit or branch>`) on the test server in about a minute, without GitHub. `scripts/deploy-direct.sh` builds that commit in its own copy of the repository (`~/.cache/erp-direct`, which keeps the build cache, so uncommitted changes never slip in), makes the same image as CI (the last stage of the `Dockerfile`, from the files `scripts/build-release.sh` prepared), sends the layers that changed over SSH to a registry that runs on the server only for the upload, and runs the same `scripts/deploy.sh` as a release: backup, rehearsal, health checks, previous version back on failure. No tests run; the pull request runs them. The rules for quick deploys below (frozen migrations) apply to it too.

### Quick deploy to the test server

The server is a shared test server for now (nothing is live), so any branch can be put on it without waiting for the pull request checks: **Actions → Quick deploy to the test server → Run workflow**, keep *Use workflow from* on `main`, and enter the branch name (or `gh workflow run quick-deploy.yml -f ref=<branch>`).

`.github/workflows/quick-image.yml` builds the image of every pushed branch in the background (about two minutes: the production build from the build cache, without the type check, which the pull request does, then the full image smoke test; the branch must contain the current `main`) and pushes it as `quick-<sha>`. `quick-deploy.yml` then only looks that image up and runs the normal deployment through `.github/workflows/deploy-release.yml`, the same deploy job a release uses (backup, rehearsal, migration, health checks, automatic restore of the previous image on failure): about a minute. Pressed too early, it waits for the running build; for a commit without an image it builds one first. The static, unit and browser tests are skipped; they still run on the branch's pull request. Both files take effect once they are on `main`, and a branch builds its own image on push once it contains `quick-image.yml`.

- A `quick-<sha>` image never gets a release tag, so a rollback cannot select it.
- Runs started from another branch are refused: the `production` environment accepts only protected branches.
- Only a branch of this repository can be quick-deployed (not a tag, a bare SHA or a fork's pull request), and its own `scripts/deploy.sh` runs on the server. Any repository writer can start it, with no pull request or review: acceptable while the server holds only test data. **Remove this workflow, or put the `production` environment behind required reviewers, before real data lives on the server.**
- Migrations are one-way and are recorded by version and name only. Once a branch's new migration has run on the server, treat it as frozen: never edit its SQL (the server would keep the old version without noticing) and never renumber it or let another branch take the same version (every later deploy of `main` would then fail safely, keeping the branch's version running). Until that branch is merged unchanged, deploying `main` fails safely in the same way. The way back is the pre-deploy backup in `/opt/modern-erp/backups/<time>-<sha>` taken before the quick deploy (see Rollback and backups).
- A deploy without database changes pauses the app for about 4 seconds; requests made then simply wait. One with database changes takes a little longer, while the app is stopped, backed up and migrated.
- Quick deploys and releases wait in separate queues, so a quick deploy never cancels a waiting release; the host lock still runs them one at a time. Within the quick queue a newer waiting deploy replaces an older waiting one.

Each image includes `tools/release.json` with application/revision/schema versions and `tools/production-dependencies.cdx.json`, a CycloneDX inventory of locked production npm dependencies. CI validates and retains both as release evidence for 30 days. The inventory describes the production dependency graph; it is not a complete operating-system package inventory or proof that every dependency is traced into the standalone runtime.

The image test also invokes the application's actual HTML-template PDF renderer in an isolated, non-root, read-only container with no network, a writable temporary filesystem and bounded memory/PIDs. Chromium's XDG config/cache directories live under `/tmp`, allowing its profile/crash-report initialization without a writable application filesystem. `node tools/verify-html-pdf.cjs` runs the same synthetic render diagnostic manually.

Chromium runs with `--no-sandbox` inside the container: Ubuntu 24.04's AppArmor blocks the unprivileged user namespaces its sandbox needs, and `no-new-privileges` blocks the setuid fallback. The container boundary (non-root, read-only root filesystem, all Linux capabilities dropped) and the renderer's own isolation (JavaScript disabled, network requests outside `data:`/`about:`/`blob:` aborted) are the controls. The browser binary is Debian's `chromium-headless-shell` (`/usr/bin/chromium-headless-shell`, launched in `headless: "shell"` mode), driven by `puppeteer-core`; no browser is downloaded at install time. Measured in a 1-CPU/3 GB container (December 2026): about 195 ms for a one-page invoice and 189 MB idle, against about 520 ms and 356 MB for the full `chromium` package.

Builds can fail. The guarantee provided by the workflow is that an unverified build is not promoted, and a deployment failure is reported as a failure. A single application instance has a short maintenance interval; measure it rather than claiming zero downtime.

## Operational access — verified 11 November 2026

GitHub and verified SSH access work. The owner workstation also has separately approved read-only Oracle/Sentry API credentials; they are independent of the deployment secrets above. Check existing private configuration before asking for another login or creating another credential. Other workstations need their own authorized access.

- **OCI:** named profile `ERP_OPERATIONS` in `~/.oci/config`; API-only user `erp-operations-api`, group/policy `erp-operations-readonly`. The key/user are ACTIVE. Console login, auth tokens, customer secret keys, database/OAuth2/SMTP credentials are disabled. Infrastructure/monitoring reads and IAM metadata inspection are granted across the tenancy; ordinary self-service management of this user's own keys still applies. Fourteen actual local read-only checks passed with zero failures (`~/.oci/verify_erp_operations.py`).
- **Local OCI usage:** `~/.oci/ERP_API_SETUP.md` contains usage/revocation instructions; `~/.oci/ERP_API_VERIFICATION.json` contains dated results. Use `--profile ERP_OPERATIONS`; no DEFAULT profile was created.
- **Sentry:** private `~/.sentryclirc`, project `personal-bv0 / erp-20`, scopes `alerts:read`, `event:read`, `org:read`, `project:read`. Project/historical events and existing monitors/email workflow were verified. Current-release ingestion/association, source-map upload and notification delivery remain unproven. The DSN is not a management token, and the read-only token is not a CI write credential.
- Private keys/tokens remain outside Git and have restricted permissions. Never copy them into a report, workflow, image or production environment merely to run operational checks. Do not widen permissions to resolve a read error without identifying the missing operation first.

The verified production VM (`modern-erp`, `193.123.65.48`) is A1 Flex ARM64, 1 OCPU/6 GB RAM, with a 100 GB boot volume at 10 VPUs/GB (paired in the same `me-dubai-1` tenancy with `remote-dev-desktop` at 3 OCPUs/18 GB RAM and 80 GB boot volume). No boot-volume backup policy/backups, VNIC NSGs or root alarms were returned by the scoped checks. These are separate from local application deployment snapshots. Trial credit was observed; settled billing/free-tier eligibility remains unestablished. Kernel `7.0.0-1013-oracle` (`aarch64`) is active (`REBOOT_REQUIRED=no`). See [dated operations evidence](history/TESTING_PHASE_OPERATIONS_2026-10-26.md) for historical context.

## Runtime limits and monitoring

`docker-compose.yml` runs the app read-only and non-root with `mem_limit: 3g`, `pids_limit: 256`, `no-new-privileges`, and `HTML_PDF_CONCURRENCY=2` for the 1-OCPU host. `/tmp` is a 256 MB RAM-backed tmpfs counted against the memory limit, so only Chromium's small temp files live there. Large temporary files (backup exports, Manager.io imports) use `<ERP_DATA_DIR>/.scratch` on disk; it is excluded from backups and leftovers older than an hour are removed at startup.

The app samples its memory every 60 seconds against the container's cgroup limit and logs a warning (also sent to Sentry) above 75%, at most every 30 minutes. `/api/health` returns `status` and `revision` publicly; a request from inside the container also includes a memory snapshot:

```bash
docker exec modern-erp curl -s localhost:3000/api/health
```

Caddy writes an access log to `/data/access.log` in the Caddy volume (rotated at 10 MB, 5 files kept); `Cookie` and `Authorization` headers are redacted.

What each earlier release changed in the data is in [history/RELEASE_DATA_NOTES.md](history/RELEASE_DATA_NOTES.md).

## Runtime secrets

Production credentials live in `/opt/modern-erp/runtime.env`, mode 0600. They are injected at runtime and excluded from Docker's build context. The image must contain no `.env`, local keys, or business backup. Authentication refuses missing, short, and known placeholder secrets. Trusted origins come only from explicit configured origins, with HTTPS required for public production hosts.

For the initial migration to this setup, copy `scripts/provision-runtime.py` to the VM and execute it there with Python 3. It generates independent random authentication and setup secrets locally, preserves supported SMTP/Sentry environment settings, tightens the old `.env` permissions, and schedules invalidation of existing sessions/verification tokens on deployment. It does not print the new values. The script intentionally refuses to overwrite an existing runtime file.

This initial rotation signs users out.

Stored SMTP passwords are encrypted with AES-256-GCM using a key derived from `BETTER_AUTH_SECRET`. Rotating that secret, or restoring a backup onto an instance with a different secret, makes stored SMTP passwords unreadable: email sending stops until an administrator re-enters the password in **Settings → Email**. Invitation and password-reset tokens are stored only as SHA-256 hashes. Later ordinary image deployments keep the same runtime secrets and do not require a secret rotation. For a future rotation, coordinate a maintenance window, update the mode-0600 runtime file locally on the VM, schedule session invalidation with the marker, deploy, and verify. Never retain a known compromised signing key as a grace-period key.

Next.js Server Action encryption is separate from authentication. Each promoted image contains one consistent build key. Every release's hashed assets stay in one folder (`static/`), so open tabs keep working across releases and a browser downloads only the files that changed. There is no `deploymentId`: it added the revision to every file's address, so each deploy made every browser download the whole app again; Next.js notices a new release by its build id. This does not make different schema versions interchangeable.

## Business restore points

Beside the full snapshots a deployment takes, the app keeps restore points of each business (`<data>/restore-points/<business>/<point>/`: a copy of its database, and its attachments as hard links): one a day after a change (kept 7 days, then 4 weekly and 3 monthly), those made by hand, and one before every restore. Deployment snapshots leave the folder out. They are on the same disk as the data, so they protect against mistakes, not against losing the server.

A business whose data file is damaged or missing is closed by `migrate` and left out, and the others start as usual; its name is printed. Restore it in **Platform admin → Businesses → ⋯ → Backups**. A migration that fails on a healthy business still fails the release.

## Rollback and backups

The release directory stores the deployed digest and previous configuration; the prior image is tagged locally (`modern-erp:rollback-<timestamp>`) for recovery. Backup directories contain SQLite snapshots, attachments, and a SHA-256 manifest.

After a verified release, `scripts/deploy.sh` runs best-effort housekeeping that never fails or rolls back the release, logging to `/opt/modern-erp/.last-prune.log`: it keeps the 3 newest rollback tags (`ERP_KEEP_ROLLBACKS`), only the running registry digest, the 10 newest backups (`ERP_KEEP_BACKUPS`) and 10 release directories (always including the current one), and prunes dangling images and build cache.

To redeploy an earlier `main` release, dispatch `deploy.yml` (on `main`) with `rollback_revision` set to its full 40-character commit SHA. The workflow checks that the commit is on `main`, resolves its already-verified image digest from GHCR, skips the build/test jobs and runs the normal deployment (backup, rehearsal, migration, verification). It cannot roll back the database schema: an older image is refused if it is incompatible with the current schema.

The stopped application's database files and SQLite sidecars are first copied to a private writable staging directory. SQLite recovers/checks that copy and consolidates each database through its backup API; the original read-only data mount is untouched. Snapshot databases use DELETE journal mode so a read-only restore source does not need new WAL/SHM sidecars. Temporary snapshot/rehearsal data is removed. Deployment bounds backup/checksum operations to 60 seconds, restoration rehearsal to 120 seconds, and migration to 300 seconds, with named-container cleanup and the same compatibility-aware failure recovery. Investigate a timeout before increasing limits for larger data.

Failure before production migration restarts the previous release. After a migration, automatic fallback requires an unchanged schema fingerprint or a successful compatibility check by the old image. An incompatible schema stops automatic fallback and reports the backup location. Do not automatically restore a database after users have resumed writing: that can discard new transactions. Use a tested forward repair or an explicit coordinated restore.

Operations are bundled in the image as `/app/tools/ops.cjs`:

```text
validate-env                 validate runtime secrets and origins
migrate                      migrate all registered databases and reconcile
check                        integrity, foreign keys, schema, journal/payroll checks
compatible                   read-only schema compatibility check
schema-fingerprint           identify registered schema history
backup <directory>           full snapshot; requires coordinated write stop
verify-backup <directory>    verify the manifest and file checksums
rehearse <directory>         restore/migrate/check an isolated copy
invalidate-sessions          revoke sessions and pending verification tokens
```

Keep writes stopped for a coordinated full backup. Never tar a live SQLite directory as the default backup method. Every-release local snapshots improve deployment recovery, but they do not provide offsite disaster recovery. Scheduled encrypted offsite copies, retention, backup-age alerts, and a replacement-host drill remain required to establish the proposed 15-minute RPO / one-hour RTO.

For an emergency rebuild of the latest main release, dispatch `deploy.yml` on `main`. This reruns the same required build and image verification before deployment. Recovery still requires access to runtime secrets and the backup destination.

## Making the repository private

- The running app, users, domain, HTTPS certificate, and database paths do not change.
- Developers and collaborators need explicit repository access. Update integrations that previously depended on anonymous access.
- GitHub Actions remains available, but private repository minutes/storage use the account's included quota and can incur charges beyond it. [GitHub Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage)
- Private repository branch protection requires an eligible plan such as GitHub Pro/Team; verify the account plan before relying on the same protection after a visibility change. [Protected branch availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- This release path does not fetch Git on the server. Actions transfers the release configuration over SSH and streams its short-lived package token into a temporary Docker login configuration. This supports private GHCR pulls without keeping a permanent GitHub token on the VM. Manual private-image recovery needs an authorized short-lived login or a narrowly scoped `read:packages` credential. [GHCR authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
- GHCR package visibility/access is separate from repository visibility. Confirm that the package remains private and that the workflow repository has package access. [Package permissions](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages)
- Visibility changes do not retract historical downloads, clones, or public forks. Ignore rules stop future accidental additions; they do not untrack or erase an already committed backup. [GitHub visibility effects](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)

Repository visibility is an owner decision and is not changed by this implementation.

## Closed UAT scope & deferred operations

Closed user acceptance testing targets disposable synthetic businesses with both Administrator and restricted roles (never run destructive scenarios in customer businesses):

- **Core UAT pass flows**: assigned business/module access boundaries, Sales (`Quote -> Order -> Invoice -> Receipt/Credit`), Purchases (`Quote -> Order -> Bill -> Payment/Debit Note`), Inventory/Projects parity, Payroll draft/post/void cycles, PDF generation & responsive/keyboard UX, and synthetic business backup export/import verification.
- **Observed VM maintenance items**:
  - **OCI billing**: Trial credit was observed during operational checks; confirm billing/Always Free entitlement before trial expiration.
  - **Sentry delivery**: Historical events and monitors were read-only verified; current-release event ingestion, source maps, and notification delivery remain unverified until explicitly tested.
  - **Docker disk retention**: resolved; deployments now prune automatically (see Rollback and backups). Disk use was 11% of 96 GB on 27 November 2026.
- **Owner-deferred backlog** (not automated by this repository): scheduled offsite backups / retention / backup-age alerts / replacement-host restore drill (leaving proposed 15-minute RPO / 1-hour RTO unverified), production SMTP setup, large/untrusted import staging, immutable financial audit controls, narrower deployment SSH identity, load testing, and historical Git cleanup of `manager_backup_file.manager`. See archived planning notes in [docs/history/NEXT_STEPS.md](history/NEXT_STEPS.md) and [docs/history/IMPROVEMENT_ROADMAP.md](history/IMPROVEMENT_ROADMAP.md).

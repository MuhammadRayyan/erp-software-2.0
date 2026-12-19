# Production releases and recovery

The supported production path is a pull request to `main`, required verification, an immutable ARM64 container image, and a serialized deployment to the Oracle VM. Use Node 24 LTS and npm 11 (bundled with Node 24; `packageManager` in `package.json` pins it) with `package-lock.json` (strict peer dependencies; no `legacy-peer-deps`); `.nvmrc` selects the supported major. `docker-compose.yml` is the canonical production definition. `compose.prod.yaml` includes it for compatibility.

## Everyday remote work

Current scope: a few businesses and 5–10 users in closed testing. The owner is keeping the repository public and deferring additional hardening/maintenance automation. Existing release gates remain enabled. This runbook does not authorize a host reboot or new infrastructure by itself.

1. Create a short branch from current `main`, make the change, and open a pull request.
2. The **Verify source and financial regressions** check is an aggregator over three parallel jobs and passes only if all succeed:
   - **Static checks**: validates the workflow and deployment failure recovery, typechecks, lints, checks permissions and the Drizzle schema, and audits production dependencies.
   - **Unit, accounting and integration tests**: runs `npm test` (`tests/{unit,accounting,platform,integration}/`, which includes the production-hardening suite) with a cached Playwright Chromium for the PDF tests and the PINT AE validator for the Schematron tests.
   - **Browser tests**: 6 shards, each building production and running its share of `tests/e2e/` (one retry in CI; failure evidence uploaded as an artifact).

   Every job installs dependencies through `.github/actions/setup-deps`: `node_modules` is restored from a cache keyed on the runner, the exact Node version and `package-lock.json`, and built with `npm ci` only on a miss. Pull requests read `main`'s cache; the **Refresh the dependency cache** job on each push to `main` creates it when the lockfile changed.
3. **Verify ARM64 production image** runs at the same time as the source checks (it does not wait for them) and builds (Buildx with a GitHub Actions layer cache that only `main` writes, so pull requests reuse it without uploading) the actual Linux ARM64 image and exercises its runtime validation, migrations, checks, readiness, login route, non-root user, and secret-file exclusions. A deliberately interrupted synthetic process leaves committed system/tenant WAL files; CI snapshots the read-only source, checksums the backup, confirms committed rows/attachments survived, and rehearses restoration/migration.
4. Merge only after both required checks pass. When a pull request's source checks pass, its verify job records the Git tree it tested (artifact `verified-source-<tree>`, kept 14 days). On the push to `main` after the merge, **Find an earlier verification of this exact source** looks for that record: when `main` has exactly the same files (the branch must be up to date, so a squash or merge adds nothing) and the record comes from a pull request run of this repository (not a fork), the source, unit and browser jobs are skipped and the verify check passes, naming the run it reused. Anything else (no record, a direct push, an API error) runs every check, and so does a manual dispatch. The image is always rebuilt and tested on `main`: it is rebuilt and pushed to GHCR under a `candidate-<sha>` tag; **Publish verified release** then gives that exact digest its `<sha>` release tag (a registry re-tag, no rebuild) only after both checks pass, and the deployment uses that digest. Rollbacks resolve only `<sha>` tags, so an image whose checks failed can never be deployed. Candidate tags of failed runs stay in GHCR and can be deleted. The image carries the Git revision in its labels and health response.
5. Deployment is serialized by GitHub concurrency and a host `flock`. It pulls before maintenance, retains the prior image/assets, stops and drains the app, snapshots data, verifies checksums, rehearses restore/migration on a copy, migrates production, starts the release, and verifies every registered tenant plus public HTTPS/revision.

The `production` GitHub environment must allow only protected branches. Protect `main` with the two check names above, strict up-to-date checks, required pull requests, no force pushes/deletion, and resolved conversations. A single-maintainer repository can require PRs with zero additional approvals; a second reviewer can be required when collaborators are available.

`npm run test:e2e` runs every Playwright spec; `npm run test:e2e:parallel` runs the same suite as one shard per CPU (each with its own server, port and data; results in `test-results/browser-shardN`), about 30% faster on a 3-core machine. Both need `NEXT_DIST_DIR=.next-validate npm run build` first. The single run goes under `tests/e2e/` from one config (`playwright.config.ts`) against a single production server on disposable data. The `gate` project holds the security, permission and release checks (business/action boundaries, settlement flows, payroll, PDFs, keyboard/mobile, reporting drill-downs, UAE workflows, Maker-Checker, Sprint 2/3 UI); `npm run test:e2e:gate` runs only those. The `workflows` project covers module flows (sales, purchases, inventory, banking, VAT, settings, activity log). CI splits the suite across 6 parallel jobs (`--shard=n/6`, each with its own build and server; Playwright shards by test count, not time, and 6 keeps the slowest shard near 3 minutes of tests); locally, `ERP_BROWSER_PORT` lets shards run side by side. The fixture is `scripts/prepare-acceptance-fixture.ts`; failure evidence lands in `test-results/browser`. Each release from `main` must pass the full source + image gates (run on its pull request or on `main`) before promotion; a quick deploy is the one exception and never gets a release tag.

The workflow uses the existing `SERVER_HOST`, `SERVER_USER`, and `SSH_PRIVATE_KEY` secrets. `SERVER_KNOWN_HOSTS` is a repository variable containing the verified public SSH host key entry, not a key obtained blindly during deployment. Third-party Actions are pinned by commit SHA and the `node:24-bookworm-slim` and Caddy base images by digest; Dependabot proposes updates. Measured December 2026 before the changes below: pull request checks 7–8.5 minutes, and the push to `main` repeated them in 8.7–9.5 minutes before deploying. After them: pull request checks took 7 minutes on their first run with no dependency cache (slowest browser shard 6.7 minutes), with about a minute less expected once `main` has the cache; from merge to deployed is expected to take about 5 minutes when the pull request's verification is reused (image build, push and deploy). The deploy job itself takes under a minute.

### Quick deploy to the test server

The server is a shared test server for now (nothing is live), so any branch can be put on it in about 5 minutes without waiting for the pull request checks: **Actions → Quick deploy to the test server → Run workflow**, keep *Use workflow from* on `main`, and enter the branch name (or `gh workflow run quick-deploy.yml -f ref=<branch>`). `.github/workflows/quick-deploy.yml` builds the branch's image (the production build typechecks), runs the full image smoke test, pushes it as `quick-<sha>` and runs the normal deployment through `.github/workflows/deploy-release.yml`, the same deploy job a release uses (backup, rehearsal, migration, health checks, automatic restore of the previous image on failure). It skips the static, unit and browser tests; they still run on the branch's pull request.

- A `quick-<sha>` image never gets a release tag, so a rollback cannot select it.
- Runs started from another branch are refused: the `production` environment accepts only protected branches.
- Only a branch of this repository can be quick-deployed (not a tag, a bare SHA or a fork's pull request), and its own `scripts/deploy.sh` runs on the server. Any repository writer can start it, with no pull request or review: acceptable while the server holds only test data. **Remove this workflow, or put the `production` environment behind required reviewers, before real data lives on the server.**
- Migrations are one-way and are recorded by version and name only. Once a branch's new migration has run on the server, treat it as frozen: never edit its SQL (the server would keep the old version without noticing) and never renumber it or let another branch take the same version (every later deploy of `main` would then fail safely, keeping the branch's version running). Until that branch is merged unchanged, deploying `main` fails safely in the same way. The way back is the pre-deploy backup in `/opt/modern-erp/backups/<time>-<sha>` taken before the quick deploy (see Rollback and backups).
- Each deploy, quick or normal, briefly shows "The service is restarting" while the app is stopped, backed up and migrated.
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

## Pro forma invoices (business schema v77)

v77 only adds: the tables `sales_proformas`, `sales_proforma_lines`, `purchase_proformas`, `purchase_proforma_lines`; `receipts.sales_proforma_id` and `supplier_payments.purchase_proforma_id` (with indexes); and the number series columns `sales_proforma_*` (PF-, DRAFT-PF-) and `purchase_proforma_*` (PPF-, DRAFT-PPF-) on `business_accounting_settings`. No existing data changes and nothing is posted. Rolling the image back past v77 needs the pre-deploy backup (older images refuse a newer business schema).

## Billing purchase orders in parts (business schema v76)

v76 adds `purchase_orders.closed_by_invoicing` and an index on `debit_notes.purchase_invoice_id`, and changes existing data:

- Purchase orders made from a purchase quote carried our quote number as their reference; it is replaced by the supplier's quotation number from the quote (or cleared).
- Purchase invoice references that are only the linked order's number (or "PO …") are cleared; the order link shows it.
- Goods receipt references that are only the linked order's or bill's number are cleared (the field is now the supplier's delivery note number).
- Issued purchase orders whose **posted** bills (net of VAT, in the order's currency) already cover them are closed and marked closed by billing. Orders closed by hand keep their status.

Nothing in the ledger changes. Rolling the image back past v76 needs the pre-deploy backup (older images refuse a newer business schema).

## Partial invoicing of sales orders (business schema v75)

v75 adds `delivery_notes.sales_order_id`, `sales_orders.completed_by_invoicing` and an index on `sales_invoices.sales_order_id`, and changes existing data:

- Delivery notes made from an order (their reference was the order number) are linked to the order, and the reference is replaced by the order's customer PO (or cleared).
- Sales order references that are only the quote number, and invoice references that are only the linked order's or quote's number (or "Order …" / "Quote …"), are cleared; an invoice takes its order's customer PO instead.
- Completed orders with a live invoice are marked completed by invoicing; those whose **posted** invoices (net of VAT) are less than the order are set back to active (a draft no longer completes an order). An order closed by hand while partly invoiced cannot be told apart and is reopened too; close it again.

Rolling the image back past v75 needs the pre-deploy backup (older images refuse a newer business schema).

## Optional fields as tick boxes (business schema v74)

v74 adds one column, `business_accounting_settings.optional_fields_as_tick_boxes` (`INTEGER NOT NULL DEFAULT 1`), so every business starts with the Manager-style tick-box fields. Additive and instant. Rolling the image back past v74 needs the pre-deploy backup (older images refuse a newer business schema).

## E-invoicing foundations (business schema v44–v52)

The E-invoicing Phase 0 release ([EINVOICING_PLAN.md](EINVOICING_PLAN.md), [CHANGELOG](CHANGELOG.md)) changes customer, supplier, business, unit and item data. Before deploying it:

1. Take the usual pre-deploy backup, then run the migration report on a **copy** of each production business database; the source file is opened read-only and never changed:
   ```bash
   npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/migration-report.ts /path/to/copy/business.sqlite
   ```
   It exits non-zero if rows are lost, the integrity check fails or foreign keys break. Review the listed `data_migration_log` entries (values the migration discarded, such as a supplier TRN that differed between the two old columns) with the business owner.
2. The migrations run automatically at deploy like any other. They are one-way: rolling back the image after v44 needs the pre-deploy backup.

After the deployment, walk through the user-visible checklist in [EINVOICING_PLAN.md section 5.9](EINVOICING_PLAN.md#59-user-visible-changes-and-verification-checklist-phase-0) (settings, parties, items, draft numbering, VAT, units on PDFs, credit/debit-note amendments, batch void).

Runtime changes:

- **Background jobs**: a job runner starts with the server (one 15-second timer, a read-only scan of every business file every 10 minutes). E-invoicing (Phase 1) enqueues its submissions here. Set `ERP_BACKGROUND_JOBS=off` to disable it.
- **Restored backups** arrive with e-invoicing disabled, provider credentials removed and unsent e-invoices held; the activity log notes it and warns when another business uses the same TRN.
- **PINT AE validator**: the OpenPeppol artefacts are not in the repository (their redistribution terms are unclear). The image build fetches them during the image build (see the Phase 1 section below).

## E-invoicing Phase 1 (business schema v53)

Released 2026-11-30 after the owner's dev-server test ([EINVOICING_PLAN.md 6.7](EINVOICING_PLAN.md#67-verification-checklist-phase-1-for-the-dev-server-test)). **Production currently holds only test data** (owner, 2026-11-29): it may be wiped or reused, so this release needs no data-preservation step beyond the usual pre-deploy backup. Re-check this note before the first real business goes live.

- **Migration v53** is additive (columns, one table, triggers). E-invoicing stays off until a user with E-Invoicing "Configure" enables it; Phase 1 offers only the **mock** provider, so nothing leaves the server.
- **Validator artefacts** (updated 2026-12-10 for PINT AE 1.0.5, business v70): the image build downloads the OpenPeppol PINT AE **1.0.5** `resources.zip` from its versioned URL (`https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/resources.zip`), verifies the pinned SHA-256s, compiles the Schematron into `/app/pint-artefacts/v1.0.5` (`ERP_PINT_ARTEFACTS_DIR`) and re-checks it (`--check --version 1.0.5`). **The build fails** if any of that fails, and so do the CI jobs that fetch them (the static job before `npm test`, and each browser-test shard before its production build — a production build never sends an e-invoice it could not validate, so the browser tests need the validator too): an image never ships without the validator. The retired 1.0.4 artefacts are fetched too when the unversioned URL still serves them (a warning otherwise). In a production build a missing validator stops sending (documents stay Queued and retry); only a development machine may send to the mock without it. On a dev machine run `node scripts/einvoicing/fetch-pint-artefacts.mjs` once (writes to the gitignored `src/modules/einvoicing/pint-ae/v<version>/artefacts/`); `--check` verifies what is installed.
- **v70 (PINT AE 1.0.5)**: additive data changes only (CL → TL with a log entry, trigger column lists, the settings version). After deploy, unsent e-invoices are regenerated as 1.0.5 by the background runner; sent ones keep their XML. Nothing is transmitted by the migration itself. Rolling the image back past v70 needs the pre-deploy backup (older images refuse the newer schema).
- **Worker**: validation runs in `dist-workers/einvoice.worker.cjs` (built by `npm run build`); Saxon-JS is loaded from the standalone `node_modules` (traced by Next.js). Each validation briefly uses a worker thread with up to ~440 MB; it shares `ERP_WORKER_CONCURRENCY` (default 1) with imports and batch PDFs.
- **Background runner**: e-invoice jobs (`einvoice.validate`, `einvoice.submit`, `einvoice.poll`) run in the existing runner. `ERP_BACKGROUND_JOBS=off` stops submission; documents then stay Queued until it is turned back on.
- **Rollback**: migrations are one-way; rolling the image back to a release before v53 needs the pre-deploy backup.
- **Dev-server test data**: e-invoices created in the mock environment can be reset by turning e-invoicing off (sent mock documents return to Ready).

## Shared PDF templates (business schema v67)

v67 rebuilds `document_templates` as shared templates (the built-in "Standard" row; the invoice design becomes "My design", a type's own design "<Type> design") and adds `document_template_defaults` and `document_template_choices`. A table of a few rows per business, so the migration is instant. Rolling the image back to a v66 release needs the pre-deploy backup: v66 does not know the new columns and would refuse to start on a v67 database. The runner image now installs `chromium-headless-shell` instead of `chromium` (`PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-headless-shell`).

## Currency guards restored (business schema v66)

v66 only creates three missing triggers (`posted_debit_note_currency_immutable`, `posted_receipt_currency_immutable`, `posted_supplier_payment_currency_immutable`) where they are absent; it changes no data and is safe to roll back. After it, every production business database matches a freshly created one object for object.

## Business migrations squashed to the v65 baseline

The business migration steps 0–65 are replaced by one generated baseline. Production must already be at business v65 (deployed by the release before this one) — the deploy's restore rehearsal and migration step then find nothing to do. A business database or backup older than v65 can no longer be upgraded by this or later releases: restore it with an earlier release image (one before the squash), let it migrate to v65, then take a new backup. Rolling the image back to the previous release is safe (it understands v65).

## Template column cleanup (business schema v65)

v65 drops `document_templates.template_json`, which nothing has read since `settings_json` replaced it. Code before v65 still wrote it, so rolling the image back past v65 needs the pre-deploy backup (older code's template save would fail on the missing column).

## SaaS groundwork: plans and trials (system schema v12)

v12 adds `user.plan_key` (`trial` · `solo` · `business` · `plus` · `custom`, default `custom`), `user.trial_ends_at` (nullable ISO instant) and `user.account_status` (`active` · `trialing` · `read_only`, default `active`) on the account holder's row, next to `max_businesses`, `max_users` and `allowed_modules_json`. Every existing account becomes Custom / active with its limits and modules untouched, so nothing changes until a platform admin picks a plan. Additive, but **not** safe to roll back without the pre-deploy backup: older images refuse to open a system database newer than they know ("system database schema version 12 is newer than this application understands"), so the deploy's compatibility check stops a rollback. The same holds for system v11 and business v70.

- **Plans** (no longer offered since v15, below) live in code ([plans.ts](../src/core/admin/plans.ts)): Trial 1 business / 2 team members / every module but payroll / 50 of each document type / 14 days by default; Solo 1 / 2 (sales, purchases, banking, accounting, reports); Business 2 / 5 (+ inventory, projects, e-invoicing); Plus 5 / 15 (all); Custom = the admin's own limits. No billing.
- **Trial end** (until v15): the admin set the trial's last day (Asia/Dubai, inclusive); `trial_ends_at` is midnight after it in Dubai. From that instant every business of the account is read-only; nothing has to run for this to happen.
- **Read-only** (trial ended, or **Make read-only** in the account's menu): the team can open the businesses, run reports and download PDFs, exports and backups; every create, edit, post, void, delete, email, invite and import is refused with a plain message, and background jobs stay queued except e-invoicing (validate, submit, poll), which keeps reporting invoices already issued. Platform admins are never held back. Taking access away (suspending or removing a team member) still works, and the owner can still archive, restore or permanently delete a business (not rename it).
- **System v15** (owner decision 2026-12-18) removed the plan choice: every account is moved to Custom with its current limits and modules, any trial ends (no end date, no document cap, no TRIAL watermark) and a *trialing* account becomes *active*; an account the platform admin made read-only stays read-only. Plans and trials remain in code as groundwork only.
- **Trial accounts again** (owner decision 2026-12-18, no schema change): an account is *Full* (`plan_key = 'custom'`) or *Trial* (`plan_key = 'trial'` + `trial_ends_at`). The platform admin picks the type on **New account** or on the account page (**Limits → Account type**) with a length of 2, 5, 10, 15 or 30 days from today (Asia/Dubai, today is day one; `trial_ends_at` is midnight after the last day in Dubai). Picking a length again extends a trial, an ended one included; making it Full clears the end. A trial has the limits, modules and features the admin sets (no document cap); it adds only the end (then read-only, as above), a slim bar at the top of the app ("Trial account · ends 23 Dec 2026 · 5 days left", "Trial ended 23 Dec 2026 · read-only") and the TRIAL watermark on PDFs. The read-only switch stays on through any change of type. A platform admin's own account is never a trial. Recorded as `account.type_changed` / `account.trial_changed`.
- **Try it locally**: Platform admin → New account → Account type *Trial*, Trial length *2 days* → sign in as that account (another browser profile) and create a business: the bar shows "Trial account · ends … · 2 days left" and PDFs say TRIAL.

### Next steps (backlog, not built)

1. An `accounts` table (plan, trial, status, limits) with users pointing at it; the v12 columns move there unchanged.
2. Public sign-up with email verification and Cloudflare Turnstile, creating a trial account.
3. A demo company that resets nightly.
4. A billing provider (e.g. Stripe) driving the plan and account status through webhooks.
5. Dunning: reminders before a trial ends or a payment fails, then read-only, then suspension.

## Appearance per account (system schema v10)

v10 adds nullable `user_settings.theme_mode` and `user_settings.table_density`. Additive and safe to roll back (older code ignores them). NULL means "not saved yet": on the next page load the app saves the browser's current theme and density to the account.

## Platform accounts and email (system schema v8–v9)

v8 adds `user.allowed_modules_json` (NULL = every module) and v9 the `platform_settings` table. Both are additive. After deploying, open **Platform admin → Settings → Platform email**, save the platform's no-reply mailbox and send a test; until then platform emails use the server's SMTP environment settings if any, otherwise the admin is shown the link to share. Existing platform admins stay platform admins; existing tenants stay accounts with all modules allowed.

## Cheques, subject, email templates (business schema v62–v64)

- **v62** rebuilds `post_dated_cheques` (adds `cheque_type`, `receipt_id`, `supplier_payment_id`) with foreign keys off and links cheques cleared before it to their receipts / payments by reference (void ones are skipped). Rolling back past v62 needs the pre-deploy backup.
- **v63** adds `subject` to sales quotes, orders and invoices (nullable, safe for older code) and renames the default receipt email templates from "Payment Receipt …" to "Receipt …"; edited templates are left alone.
- **v64** only rewrites saved email templates (`{{total_amount}} {{currency}}` → `{{total_amount}}`); safe to roll back.

## Refunds from payments (business schema v61)

v61 rebuilds `customer_refunds` and `supplier_refunds` with foreign keys off, so a refund points at either a note or a payment (`receipt_id` / `supplier_payment_id`), and adds `credit_allocation_removals`, which records each un-applied allocation and the FX journal that undid it. Rolling back past v61 needs the pre-deploy backup.

## Sections on every document (business schema v60)

v60 adds `content_sections` and `terms_sections` to sales orders, invoices, credit notes, purchase quotes, orders, invoices and debit notes, and moves each document's notes and terms into sections (Notes / Terms & Conditions), keeping the plain text in `terms` and clearing `notes`. Documents locked by an issued e-invoice are left unchanged. Rolling back past v60 needs the pre-deploy backup (older code would show these documents without their notes).

## Discount on total (business schema v59)

v59 only adds columns (three on each of the eight document headers, three on each of their line tables), all with defaults, so existing documents read exactly as before (no discount). It is safe to roll the image back without restoring the backup; the extra columns are ignored by older code. Existing purchase invoices keep `amounts_include_tax = 0` even where they were entered tax-inclusive (the flag was not saved before v59); their stored amounts are correct.

## Quotes: draft numbering, revisions, sections and terms (business schema v56–v58)

Released 2026-12-03 after the owner's dev-server test. Production still holds only test data (owner, 2026-11-29), so the usual pre-deploy backup is the only data step. The migrations are one-way: v56 rebuilds the party and quote/order line tables, v57 adds draft series and revision tracking, v58 moves each sales quote's notes and terms into terms sections. Rolling the image back past them needs the pre-deploy backup.

## Email signatures and style (business schema v54–v55)

v54 adds the business signature (`email_settings.signature_html`), per-member signatures (`user_email_signatures`) and `sent_emails.bcc_addresses`; v55 adds `email_settings.email_style` (`plain` by default, or `branded`). Both are additive with defaults, so rolling the image back is safe; older code ignores them.

## Runtime secrets

Production credentials live in `/opt/modern-erp/runtime.env`, mode 0600. They are injected at runtime and excluded from Docker's build context. The image must contain no `.env`, local keys, or business backup. Authentication refuses missing, short, and known placeholder secrets. Trusted origins come only from explicit configured origins, with HTTPS required for public production hosts.

For the initial migration to this setup, copy `scripts/provision-runtime.py` to the VM and execute it there with Python 3. It generates independent random authentication and setup secrets locally, preserves supported SMTP/Sentry environment settings, tightens the old `.env` permissions, and schedules invalidation of existing sessions/verification tokens on deployment. It does not print the new values. The script intentionally refuses to overwrite an existing runtime file.

This initial rotation signs users out.

Stored SMTP passwords are encrypted with AES-256-GCM using a key derived from `BETTER_AUTH_SECRET`. Rotating that secret, or restoring a backup onto an instance with a different secret, makes stored SMTP passwords unreadable: email sending stops until an administrator re-enters the password in **Settings → Email**. Invitation and password-reset tokens are stored only as SHA-256 hashes. Later ordinary image deployments keep the same runtime secrets and do not require a secret rotation. For a future rotation, coordinate a maintenance window, update the mode-0600 runtime file locally on the VM, schedule session invalidation with the marker, deploy, and verify. Never retain a known compromised signing key as a grace-period key.

Next.js Server Action encryption is separate from authentication. Each promoted image contains one consistent build key. `deploymentId` is set from the revision, and prior hashed assets are retained to help browser tabs navigate across releases. This does not make different schema versions interchangeable.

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

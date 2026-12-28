# UAE Manager

Multi-tenant ERP & UAE VAT/Payroll accounting monolith built with Next.js 16 (App Router), React 19, TypeScript, Drizzle ORM, Better Auth, Tailwind CSS, and isolated per-business SQLite WAL databases.

## Documentation Map

Active living documentation: five core documents plus the e-invoicing plan.

| Document | Scope |
| :--- | :--- |
| **README** ([README.md](README.md)) | Quickstart, local scripts, test suites, and repository rules |
| **Architecture** ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)) | System topology, SQLite schemas/PRAGMAs, security/CSP, streaming ZIP/PDF engines, and domain test structure |
| **Design System** ([docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md)) | CSS tokens, App Shell, `Ctrl/Cmd+K` Command Palette, Radix primitives, 3 table paradigms, and document/settlement UX |
| **Deployment** ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)) | CI release gates, ARM64 Docker image, Caddy, OCI/Sentry read-only diagnostics, backups, recovery, and closed-UAT scope |
| **Changelog** ([docs/CHANGELOG.md](docs/CHANGELOG.md)) | Chronological log across modernization sprints and feature waves |
| **E-invoicing plan** ([docs/EINVOICING_PLAN.md](docs/EINVOICING_PLAN.md)) | UAE PINT AE design, owner decisions, Phase 0 and Phase 1 implementation records, later phases |

Superseded point-in-time reviews, specs, and plans (including the completed UX improvement plan) are preserved in [docs/history/](docs/history/README.md).

## Requirements & Local Setup

- **Runtime:** Node `24` LTS (see [.nvmrc](.nvmrc)) and npm with locked dependencies (`package-lock.json`).
- **Bootstrap:**
  ```bash
  npm ci
  cp .env.example .env
  npm run db:migrate
  npm run db:bootstrap
  npm run dev
  ```
- PDF rendering needs a Chromium binary: install one with `npx playwright install chromium` and set `PUPPETEER_EXECUTABLE_PATH` in `.env` (tests find Playwright's Chromium automatically).
- Open `http://localhost:3000`. Customer/workspace SQLite databases and attachments live under `data/`.

## Verification & Test Commands

Automated service/unit tests run in isolated temporary directories via [scripts/test-isolation.mjs](scripts/test-isolation.mjs) and never touch local `data/`.

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Development server on :3000 (compiles each page on first visit) |
| `npm run build` / `npm start` | Build workers then the production app / serve it |
| `npm run preview:build` / `npm run preview:start` | Production build into `.next-preview` and serve it on :3000 — the fast build used for manual testing on the dev machine |
| `npm run deploy:test` | Put the current commit on the test server, straight from the development machine (docs/DEPLOYMENT.md, Direct deploy) |
| `npm run build:workers` / `npm run build:ops` | Bundle the background workers / the ops CLI only |
| `npm run db:migrate` (alias `db:push`) | Migrate the system and every business database under `ERP_DATA_DIR` |
| `npm run db:bootstrap` / `npm run db:seed` / `npm run db:check` | First admin and demo business / demo data / database health check |
| `npm test` | Full Node domain suite (`tests/{unit,accounting,platform,integration}/**/*.test.ts`) |
| `npm run test:unit` | Pure math, FIFO allocation, grid layout, UI helpers, and CSP/config checks |
| `npm run test:accounting` | Double-entry GL, FX, VAT/FAF, payroll/WPS, PDC, banking rules, and reports |
| `npm run test:platform` | Auth, RBAC, multi-tenant quotas, approvals, activity logs, backups, and PDF pool |
| `npm run test:integration` | Multi-module commercial lifecycles, audits, and Manager.io migration |
| `npm run test:hardening` | Targeted production hardening & recovery suite |
| `npm run test:e2e` | Every Playwright browser spec in `tests/e2e/` against an isolated production server (`test:e2e:gate` runs only the release-gate checks; `test:e2e:parallel` shards them). Needs `NEXT_DIST_DIR=.next-validate npm run build` first, or point `ERP_BROWSER_DIST_DIR` at another build (e.g. `.next`) |
| `npm run speed:check` | Open every page of a small and of a large business on the newest production build; fails when one got heavy (docs/ARCHITECTURE.md, Keeping it fast). Needs `npm run preview:build` first |
| `npm run typecheck` | Generate `.next` route types and check `tsconfig.json` |
| `npm run typecheck:validate` | Isolated validation typecheck (`tsconfig.validate.json` against `.next-validate`) |
| `npm run lint` | ESLint across source and test trees |
| `npm run check:permissions` | Static verification that all 212 business command functions (and that commands behind a view/export guard refuse read-only accounts) enforce RBAC guards, and that every writer of sales invoices/credit notes calls `assertSourceMutable()` |
| `npm run check:schema` | Migrate a fresh temporary data directory, seed a business, and fail on any drift between the Drizzle schema and SQLite (tables, columns, indexes, UNIQUE constraints, foreign keys); runs in CI |
| `npm run db:verify-schema` | The same comparison, plus trigger drift, against the databases under `ERP_DATA_DIR` |
| `npm run data:copy` | In a git worktree: copy the main checkout's dev data into `./data` and point `.env` at it, so a branch's migrations never touch the shared data |
| `node scripts/einvoicing/fetch-pint-artefacts.mjs` | Download, hash-check and compile the official PINT AE 1.0.5 Schematron (1.0.4 optional, for old documents) (not committed); enables the validator test |
| `npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/migration-report.ts <db>` | Before/after report of migrating a copy of a business database (identity, units, discarded values) |
| `npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/spike-calculation.ts [count]` | Validate generated invoices from the app's calculator against the official Schematron |
| `NEXT_DIST_DIR=.next-validate npm run build` | Production validation build without overwriting `.next` or mutating `tsconfig.json` |

## Environment Variables

`.env.example` lists the ones a new checkout needs. The rest are optional:

| Variable | Purpose |
| :--- | :--- |
| `BETTER_AUTH_SECRET` | Session signing secret; required outside development |
| `APP_DOMAIN` / `APP_URL` / `APP_PROTOCOL` / `BETTER_AUTH_URL` | Public address of the app (`APP_DOMAIN` is enough; the others override parts of it) |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Extra comma-separated origins allowed to call auth endpoints |
| `ERP_DATA_DIR` | Where system and business SQLite databases live (default `./data`) |
| `SETUP_KEY` | Guards first-run setup in production (≥ 32 characters) |
| `PUPPETEER_EXECUTABLE_PATH` | Chromium used for HTML-to-PDF |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | Fallback sender when neither the business nor the platform has email set up (business SMTP wins) |
| `ERP_SMTP_ALLOW_PRIVATE_HOSTS` | `true` lets SMTP connect to private network addresses (off by default) |
| `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` | Server / browser error reporting |
| `ERP_BACKGROUND_JOBS` | `off` stops the background job runner |
| `ERP_APPROVALS` | `on` brings back the approval process (rules, queue, "always needs approval"), which is hidden and without effect otherwise |
| `ERP_EINVOICE_VALIDATION` | `inline` validates e-invoices in-process instead of in a worker |
| `ERP_PINT_ARTEFACTS_DIR` | Location of the compiled PINT AE Schematron |
| `ERP_SQLITE_SYNCHRONOUS` | `FULL` for SQLite `synchronous=FULL` (default NORMAL) |
| `ERP_MIGRATION_MODE` | `external` when migrations run outside the app (deploy script) |
| `NEXT_ALLOWED_DEV_ORIGINS` | Extra origins `next dev` accepts (e.g. a Tailscale URL) |

## Repository Rules

1. Never commit secrets (`.env`, private keys, cookies) or production/customer SQLite snapshots.
2. Run migrations or schema checks against test fixtures rather than live `data/` unless performing an explicit maintenance step.
3. Prefer extending existing module boundaries under `src/core/`, `src/modules/`, `src/components/`, and domain folders under `tests/` (`unit/`, `accounting/`, `platform/`, `integration/`, `e2e/`).

# UAE Manager — Architecture & Domain Specification

**Application:** `modern-erp` v2.7.0 · **Updated:** 8 December 2026
**Stack:** Next.js `16.4.6` (App Router), React `19.2.8`, Node `24` LTS (`.nvmrc`, `engines`), TypeScript `6.0.3`, SQLite (`better-sqlite3` `13.0.3`), Drizzle ORM `0.45.2`, Better Auth `1.7.28`, Tailwind CSS `4.3.3`, Radix UI, `@tanstack/react-table` `^9.2.4`, `@tanstack/react-virtual` `^3.14.26`, `nuqs` `^2.10.3`, `cmdk` `^1.1.1`, `yazl` `^3.3.1`, `puppeteer-core` `^25.19.0` (system Chromium), `@react-pdf/renderer` `^4.6.1`, `@sentry/nextjs` `10.75.2`, `saxon-js` `2.7.0` (PINT AE validation).

---

## 1. System Topology

UAE Manager runs as a single modular monolith ([next.config.ts](../next.config.ts)) backed by isolated local SQLite files with no external database daemon or separate microservice process.

```mermaid
flowchart LR
  Caddy["Caddy TLS / Reverse Proxy (HSTS, Security Headers)"] --> NextApp["Next.js App Router Monolith (Node 24)"]
  NextApp --> Proxy["Request Proxy (src/proxy.ts)"]
  NextApp --> SysDB[("System SQLite\ndata/system/system.sqlite\nSchema v9 · 11 tables")]
  NextApp --> Pool["Business DB LRU Pool (MAX_CONNECTIONS=12)"]
  Pool --> BizDB[("Per-Business SQLite WAL\ndata/businesses/<key>/business.sqlite\nSchema v64 · 103 tables")]
  NextApp --> PdfPool["Pooled Headless Chrome\n(incognito, no-JS, offline interceptor)"]
  NextApp --> ZipStream["yazl Streaming ZIP\n(Backups & Batch PDFs)"]
```

### Key Architectural Boundaries
- **Core platform (`src/core/`)**: Auth (`better-auth`), sessions, active-user guards, tenant & quota lifecycle (`admin/tenant-service.ts`), the platform admin area (`src/app/admin/`: accounts, platform admins, audit log, engine health, platform email — `admin/platform-admin-service.ts`, `admin/platform-email-service.ts`), business lifecycle & atomic backups (`businesses/`), granular RBAC (`permissions/`), migrations (`db/`), diagnostics, and formatting/logging.
- **Business modules (`src/modules/`)**: Double-entry accounting (`accounting/`), banking/rules/PDCs (`banking/`), customers, suppliers, inventory (items, locations, goods receipts, delivery notes, stock adjustments, valuation), sales & purchase commercial cycles (quotes, orders, invoices/bills, credit/debit notes, receipts, supplier payments), settlements (`settlement/`), shared query helpers (`shared/`), payroll & EOSB/WPS (`payroll/`), UAE VAT & FTA FAF (`tax/`), comparative & drill-down reports (`reports/`), HTML/React-PDF templates (`document-templates/`), document sections and terms (`document-sections/`), shared document engines and source locks (`documents/`), projects (`projects/`), email sending, templates and signatures (`email/`), e-invoicing (`einvoicing/`), onboarding, units of measure, currencies, custom fields, form defaults, payment terms, business profile, settings registry, permissions/roles (`permissions/`), Manager.io migration importer (`migration/`), approvals, notifications, and activity logs.
- **Presentation (`src/app/`, `src/components/`)**: Server Components load initial authorized slices directly from SQLite and hand interactive table/form workspaces to modular client components.

---

## 2. Database, Schema & PRAGMA Model

### Multi-Tenant SQLite Split
| Store | Location | Schema Version | Verified Drizzle Footprint | Migration Source |
| :--- | :--- | :---: | :--- | :--- |
| **System DB** | `data/system/system.sqlite` | **9** | 11 tables, 84 columns, 10 indexes | [system.ts](../src/core/db/migrations/system.ts) |
| **Business DB** (per workspace) | `data/businesses/<directoryKey>/business.sqlite` | **64** | 103 tables, 1663 columns, 237 indexes | [business-migrations.ts](../src/core/db/business-migrations.ts) |

- **Migrations are hand-written TypeScript** (no `drizzle-kit`): the migrated database is the source of truth and the Drizzle schema files mirror it for typed queries.
- **Schema verification**: `npm run check:schema` (CI static job) migrates a fresh temporary data directory, seeds a business, and fails if the Drizzle definitions differ from SQLite in tables, columns, indexes (name, column order, unique, partial) or inline UNIQUE constraints, or if foreign keys are violated. `npm run db:verify-schema` runs the same comparison against `ERP_DATA_DIR`.
- **Server-only modules**: every `src/core/db/*.ts` file except the client-shared constants in `account-types.ts` imports `server-only`, so Next.js fails the build if one reaches a client bundle. Plain Node entry points (tests, `db:*` scripts, Playwright fixtures) preload `scripts/server-only-node.mjs`, and `scripts/build-ops.mjs` aliases the package for the ops bundle.
- **Shared SQLite PRAGMAs** ([pragmas.ts](../src/core/db/pragmas.ts)): `applyStandardSqlitePragmas()` enforces `journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL` by default (overridable via `ERP_SQLITE_SYNCHRONOUS=FULL`), `foreign_keys = ON`, `temp_store = MEMORY`, `cache_size = -16000`, `mmap_size = 67108864`, and `wal_autocheckpoint = 1000`.
- **LRU Connection Pool** ([business.ts](../src/core/db/business.ts)): Caches up to `MAX_CONNECTIONS = 12` business handles (a soft cap), enforces `MIN_AGE_BEFORE_EVICTION_MS = 10_000` before LRU eviction so in-flight awaits are never truncated, and closes idle handles after `IDLE_TIMEOUT_MS = 300_000` (5 min) after running `checkpointAndOptimizeSqlite()` (`PRAGMA optimize` + `wal_checkpoint(TRUNCATE)`).
- **Prepared-statement memory** ([statement-cache.ts](../src/core/db/statement-cache.ts), [connection-limits.ts](../src/core/db/connection-limits.ts)): `better-sqlite3` keeps each prepared statement's native memory until its connection closes, so every connection gets a per-connection LRU statement cache (2,000 entries), and a connection that has created more than 20,000 statements (`ERP_SQLITE_RECYCLE_AFTER_STATEMENTS`) is replaced, with the old handle closed 60 s later.
- **Scratch space** ([paths.ts](../src/core/db/paths.ts)): large temporary files (backup exports, imports) go to `<ERP_DATA_DIR>/.scratch` via `makeScratchDirectory()`, not RAM-backed `/tmp`; `cleanStaleScratch()` removes leftovers older than an hour at startup, and backups exclude the folder.
- **Super-Admin & Document Immutability Triggers**:
  - `prevent_superadmin_deletion` (`BEFORE DELETE` on `"user"` when `OLD.is_super_admin = 1`) blocks root account removal at the database layer.
  - Posted commercial documents enforce SQLite triggers (e.g. `posted_debit_note_currency_immutable`) preventing currency/exchange-rate mutation after posting.
  - `einvoice_document_submitted_immutable` / `_undeletable` stop changes to the UUID, XML, hash or snapshot of an e-invoice that is being sent, submitted or accepted; `einvoice_document_production_accepted_final` keeps a production acceptance final; `einvoice_submission_append_only` / `_undeletable` keep the attempt log append-only.
  - `sales_invoices_einvoice_locked_*`, `sales_credit_notes_einvoice_locked_*` and the matching line triggers refuse fiscal updates, inserts and deletes on a document whose e-invoice is Submitting, Submitted or Accepted (ledger account and project columns stay editable) — the database backstop of `assertSourceMutable()`.
- **Recent Schema Milestones**:
  - **System v7** (`membership_approval_controls`): adds per-membership `requires_approval` Maker-Checker enforcement toggle.
  - **System v8** (`tenant_allowed_modules`): `user.allowed_modules_json` — the modules a super admin allows for an account (NULL = all), applied to every business it owns.
  - **System v9** (`platform_settings`): platform-wide key/value settings managed by platform admins (e.g. the invite/password-reset sender); secrets are sealed.
  - **Business v37** (`roadmap_pillars_1_2_3`): adds `show_on_pdf` on custom field definitions, UAE WPS employee/company fields (`mol_person_id`, `bank_routing_code`, `iban`, `mol_establishment_id`, `wps_bank_routing_code`), PDC clearing accounts & numbering settings, `saved_reports`, and `post_dated_cheques`.
  - **Business v38** (`38_settlement_date_indexes`): composite indexes on `receipts`, `supplier_payments`, and `sales_credit_notes` date/status columns for server-paginated queries.
  - **Business v39** (`statement_match_items`): `bank_statement_match_items`, one row per book entry matched to a statement line, so one bank deposit can clear several receipts (and vice versa).
  - **Business v40** (`document_status_date_indexes`): `(document_status, date)` indexes on quotes, orders, delivery notes, goods receipts and debit notes; drops two journal indexes that were prefixes of composite ones.
  - **Business v41** (`41_party_credit_allocations_and_refunds`): FX columns on credit-note allocations, `debit_note_allocations`, `customer_refunds`, `supplier_refunds`.
  - **Business v42** (`gratuity_accruals`): monthly EOSB accrual runs and per-employee lines.
  - **Business v43** (`foreign_currency_banking_and_fx_revaluation`): bank-currency amounts on journal lines, rates on bank transactions/transfers, `fx_revaluations` and lines.
  - **Business v44** (`einvoicing_identity_consolidation`): one TRN column and structured addresses for customers and suppliers, business TRN only in tax settings, e-invoice settings trimmed to e-invoice-only fields, `data_migration_log` for discarded values.
  - **Business v45** (`einvoicing_units_items_tax_codes`): UN/ECE unit codes and a default unit, `inventory_items.unit_id` / `item_type` / `hs_code`, tax-code exemption reason, line `unit_id`, credit-note line `item_id`; drops the unused `unit_of_measure` columns.
  - **Business v46** (`einvoicing_payment_means`): `bank_accounts.iban`, invoice payment means and receiving bank account.
  - **Business v47** (`einvoicing_draft_number_series`): draft reference series and `draft_number` on sales invoices and credit notes.
  - **Business v48** (`einvoicing_document_lifecycle_and_background_jobs`): rebuilt `einvoice_documents` (Phase 1 statuses, outbox columns, immutability triggers) and `background_jobs`.
  - **Business v49** (`calculation_version_category_vat`): `calculation_version` on sales invoices, credit notes, purchase invoices and debit notes (existing rows 1, new rows 2).
  - **Business v50** (`draft_series_and_line_units_across_documents`): draft series and `draft_number` for purchase invoices, debit notes, receipts and supplier payments; `unit_id` on every remaining document line table.
  - **Business v51** (`repair_settlement_journal_numbers_and_parties`): restores the number and the customer/supplier on receipt and supplier-payment journals posted as "… undefined"; logged in `data_migration_log`.
  - **Business v52** (`distinct_delivery_note_prefix`): delivery notes move to `DEL-` where they shared `DN-` with debit notes.
  - **Business v53** (`einvoicing_phase1_outbox_and_source_locks`): `report_due_date`, `rejection_stage` on `einvoice_documents`; `idempotency_key`, `payload_hash` on `einvoice_submissions`; `asp_config_json` on e-invoice settings; `inventory_items.service_accounting_code`; `einvoice_mock_transmissions`; source-document lock triggers.
  - **Business v54** (`email_signatures_and_bcc`) / **v55** (`email_style`): saved email signatures, BCC, and the email style settings.
  - **Business v56** (`drop_party_legal_name_and_quote_order_line_accounts`): customers and suppliers lose the separate legal name; quote and order lines lose ledger accounts.
  - **Business v57** (`quote_order_draft_numbers_and_revision_tracking`): sales/purchase quotes and orders get a draft reference and take their number when issued; revision tracking.
  - **Business v58** (`quote_content_and_terms_sections`): quote content and terms as named sections chosen from a list kept in Settings.
  - **Business v59** (`document_discount`): whole-document discount.
  - **Business v60** (`document_sections_on_all_documents`): document sections on every document type.
  - **Business v61** (`refunds_from_payments_and_allocation_removals`): `customer_refunds.receipt_id` / `supplier_refunds.supplier_payment_id` (a refund comes from a note or a payment, exactly one); `credit_allocation_removals` keeps each un-applied allocation.
  - **Business v62** (`cheque_types_and_settlement_link`): rebuilds `post_dated_cheques` with `cheque_type` (`post_dated` / `current`) and `receipt_id` / `supplier_payment_id` (the receipt or payment its clearing created); back-links cheques cleared before v62 by their reference.
  - **Business v63** (`sales_document_subject`): `subject` on `sales_quotes`, `sales_orders`, `sales_invoices`; default receipt email templates renamed "Receipt …".
  - **Business v64** (`email_templates_single_currency`): removes the duplicated `{{currency}}` after `{{total_amount}}` in saved email templates.

---

## 3. Security, Access Control & Maker-Checker Approvals

- **Authentication & Requests**: Handled by Better Auth (`src/core/auth/`) and `src/proxy.ts`. `assertActiveUser` rejects suspended or deleted users on mutations; production refuses missing or placeholder secrets and restricts `BETTER_AUTH_TRUSTED_ORIGINS`.
- **Permission Boundaries**:
  - Every business command invokes `assertMutationPermission`, `assertSavePermission`, or `assertBusinessAdministrator` (`src/core/permissions/`).
  - `npm run check:permissions` (`scripts/check-permissions.mjs`) statically verifies coverage across all **202** business command functions, then runs `scripts/check-source-mutability.mjs`: every function that writes sales invoices or credit notes must call `assertSourceMutable()` ([source-mutability.ts](../src/modules/documents/source-mutability.ts)) or be a documented exception.
  - Module `einvoicing` has its own actions `view`, `submit` and `configure`.
  - Super-admin workspace quotas (`max_businesses`, `max_users`) and per-account module limits (`user.allowed_modules_json`, system v8 — enforced in `permissions.ts`) are managed in [tenant-service.ts](../src/core/admin/tenant-service.ts).
- **Maker-Checker Approvals** (`src/modules/approvals/` & `src/modules/notifications/`): Supports per-membership `requires_approval`, configurable amount threshold rules, `pending_approval` document states, isolated approval queue transitions, and bi-directional notifications between maker and approver.
- **Content Security Policy (CSP)** ([csp.ts](../src/core/security/csp.ts), [proxy.ts](../src/proxy.ts)):
  - Pages: `src/proxy.ts` creates a 128-bit nonce per request and sets `script-src 'self' 'nonce-…' 'strict-dynamic'` on the request (Next.js reads it and nonces its own scripts) and on the response. The root layout passes the nonce (`x-nonce`) to the theme provider's inline script. No inline script runs without the nonce, so there is no `'unsafe-inline'` for scripts. Every page renders per request, which nonces require.
  - API and `/monitoring` responses get the same policy without a nonce (`script-src 'self'`), from [next.config.ts](../next.config.ts).
  - Other directives: `frame-ancestors 'self'`, `base-uri 'self'`, `form-action 'self'`, `worker-src 'self' blob:`, `object-src 'self' blob:`, `frame-src 'self' blob: data:` for Template Studio PDF previews, Sentry ingest allowlist on `connect-src`. Styles keep `'unsafe-inline'` (React `style` attributes cannot carry a nonce). `'unsafe-eval'` and `ws:`/`wss:` are added only in development.
- **Abuse limits**: public password-reset requests are rate-limited per IP and per email; business SMTP hosts must resolve to a public address (pinned per connection); backup imports enforce the business quota and cap ZIP entry count and inflated size ([zip-limits.ts](../src/core/businesses/zip-limits.ts)).
- **Secrets at rest**: SMTP passwords are stored as `enc:v1:` AES-256-GCM values keyed by HKDF from `BETTER_AUTH_SECRET` ([secret-box.ts](../src/core/security/secret-box.ts)); legacy plaintext is upgraded on read. Invitation and password-reset tokens are stored only as `sha256` hashes ([invitation-service.ts](../src/core/permissions/invitation-service.ts)), with a fallback for tokens issued before the change.
  - [next.config.ts](../next.config.ts) also emits `Strict-Transport-Security`, `Permissions-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, and `Referrer-Policy` across application routes, while [Caddyfile](../Caddyfile) layers TLS and default (`?`) fallback `X-Frame-Options`, `X-Content-Type-Options`, and `Referrer-Policy` headers on static/error responses without duplicating headers.

---

## 4. Accounting, Multi-Currency & UAE Regulatory Core

- **Exact Integer Precision**:
  - Monetary amounts are stored as signed minor-unit integers (`*_minor`; e.g., `1` AED = `100` fils; 3-decimal GCC currencies such as BHD/KWD/OMR use `1000` units).
  - Quantities are stored in `*_micros` columns at the app quantity scale of 10,000 (4 decimal places, `QUANTITY_SCALE` in `src/modules/accounting/calculations/money.ts`; despite the column name this is not `1e-6`), paired with `decimal.js` (`decimal.js` `10.6.0`) primitives for exchange conversion, tax splitting, and proportional allocations.
- **Double-Entry Integrity & Lock Dates**: All posted financial documents emit balanced journal entries ($\sum \text{Debits} = \sum \text{Credits}$), verified against GL reconciliation (`src/core/db/reconciliation.ts`). Financial and VAT lock dates guard backdated posting/voiding/edits.
- **Multi-Currency FX**: Unified base-per-foreign conversion model with immutable posted snapshots and base currency fallback via `resolveBaseCurrencyCode()` ([currency-fallback.ts](../src/modules/reports/currency-fallback.ts)).
  - **Foreign-currency bank accounts**: a bank account has a currency (fixed once used). Lines on a foreign bank ledger carry `currency_amount_minor` and `postTransaction` rejects them without it; the GL stays in base. Receipts/payments settle only their own currency from a foreign bank; cross-currency transfers take both amounts and post the difference to realized FX.
  - **Unrealized FX revaluation** ([fx-revaluation-service.ts](../src/modules/accounting/services/fx-revaluation-service.ts), page `accounting/fx-revaluation`): revalues open foreign AR/AP documents, unapplied receipts/payments and foreign bank balances at chosen rates; one journal to Unrealized FX Gain/Loss with an automatic next-day reversal, so realized FX at settlement stays complete.
- **Amending posted invoices** ([posting-amendment-service.ts](../src/modules/accounting/services/posting-amendment-service.ts)): editing a posted sales or purchase invoice, sales credit note or debit note marks the old journal and VAT rows `_superseded`, posts an `_amendment` reversal on the old date and reposts the new version; the activity log records before/after totals and line changes. Notes-only edits leave the ledger untouched. A total below the settled amount is refused.
- **Document numbering (D1)** ([numbering-service.ts](../src/modules/accounting/services/numbering-service.ts), `POSTING_NUMBERED`): sales invoices, credit notes, purchase invoices, debit notes, receipts and supplier payments hold a draft reference (own series per document) while draft or awaiting approval; posting allocates the fiscal number inside the posting transaction (`assignFiscalNumberAtPosting`) and keeps the draft reference in `draft_number`. Sales and purchase quotes and orders also hold a draft reference and take their number when issued (v57); only stock documents keep numbering at creation. A fiscal next number cannot be set at or below an issued number. Batch posting allocates in invoice-date order.
- **VAT calculation versions (D3)** ([document-line-calculator.ts](../src/modules/accounting/services/document-line-calculator.ts), [category-vat.ts](../src/modules/accounting/calculations/category-vat.ts)): version 2 computes VAT once per VAT category and rate on the summed line amounts and allocates it to the lines by largest remainder (tax-inclusive groups keep their gross); version 1 (documents created before v49) rounds per line. Issued documents keep their version when amended; drafts move to the current one. The form previews share the same pure function.
- **Source mutability**: one guard, `assertSourceMutable(sqlite, type, id, change)`, sits in front of every change to an existing sales invoice or credit note (`fiscal`, `internal`, `void`, `delete`, `post`). It always passes until e-invoicing goes live; then a submitted document can only be corrected by credit note (**Cancel with credit note** issues a full one with reason DL8.61.1.A). Amending a posted sales or purchase invoice's total or VAT follows the approval policy (D6).
- **Reversals never predate the original**: `reverseTransaction` and `reverseTaxEntries` date a void on the later of today and the original date, so voiding a future-dated document stays in its own period.
- **Credits and refunds** ([party-credit-service.ts](../src/modules/settlement/party-credit-service.ts)): party credit is never stored as a balance; it is what is left on its source document. A receipt / supplier payment larger than what it settles (an overpayment or advance) keeps the excess as credit; a credit note can go up to the invoice total (also when fully paid) and keeps what its invoice no longer needed. Either source can be applied to another open document of the party, refunded (`CRF-`/`SRF-` refunds, voidable; a payment with a posted refund cannot be voided), and an application can be removed again (logged in `credit_allocation_removals`; realized FX it booked is undone on the allocation date, and a later void of the payment also reverses that counter-entry). No credit note is raised for an overpayment: the supply and its VAT are unchanged. Debit notes settle bills through `debit_note_allocations`, at the bill's rate, releasing the bill's remaining carrying (difference to realized FX), as credit notes do. An allocation to a document dated after its payment is credit until that date; its realized FX is booked on the document's date under the allocation (`receipt_credit_allocation` / `supplier_payment_credit_allocation`), so aging ties out on every as-of date. The customer/supplier page lists the credit by source; the balance sheet shows customers' credit balances as *Customer credits* (liability) and suppliers' debit balances as *Supplier advances* (asset) instead of netting them in AR/AP.
- **Aging** ([aging-service.ts](../src/modules/reports/aging-service.ts)): AR/AP aging as of any date, with a tie-out row against the AR/AP control account balance at that date.
- **UAE Regulatory & Compliance Features**:
  - **UAE VAT 201 & TRN Validation**: 15-digit UAE TRN validation ([trn-validation.ts](../src/modules/tax/trn-validation.ts); the mod-10 check is the app's own heuristic, while `meetsPintAeTrnRule()` applies the e-invoicing rule ibr-132-ae: starts with 1, ends with 03), supply emirate attribution, reverse charge handling, VAT periods/adjustments/snapshots/audit trail, and FTA Audit File (**FAF**) export (`src/modules/tax/faf-service.ts`).
  - **Import VAT**: purchase lines with an import code are self-assessed like reverse charge (supplier owed the net; output VAT in VAT201 Box 6, recoverable input in Box 10). The VAT period page shows the VAT201 box view.
  - **Payroll & WPS**: UAE EOSB gratuity computation, monthly gratuity accrual to an EOSB provision (`payroll/gratuity`; idempotent per month, drawn down by gratuity payslip lines), pay runs, payslips + GL posting, and MOHRE **WPS `.SIF`** file generation (`src/modules/payroll/services/wps-service.ts`).
  - **Treasury & Banking**: Bank rules auto-categorization, statement reconciliation, and cheque register (post-dated and current cheques, received or issued; `held -> deposited -> cleared | bounced`, or `cancelled` while held). Cheques stay off the ledger until cleared; clearing creates the receipt / supplier payment on the clearing date and links it (`post_dated_cheques.receipt_id` / `supplier_payment_id`), and voiding that settlement returns the cheque to deposited. Cheques registered before Nov 2026 keep their original journal at receipt through the clearing accounts (`acct-pdc-receivable-1120`, `acct-pdc-payable-2020`).
  - **Migration**: Universal Manager.io `.manager` backup inspector and business importer (`src/modules/migration/manager-importer.ts`).
  - **UAE e-invoicing (PINT AE 1.0.4)** ([src/modules/einvoicing/](../src/modules/einvoicing/), plan in [EINVOICING_PLAN.md](EINVOICING_PLAN.md), as built in section 6.6):
    - *Snapshot at posting*: `outbox/document-service.ts#recordEInvoiceAtPosting()` runs in a savepoint inside the posting transaction of sales invoices and credit notes (and amendments, tax recodes, voids). It builds the versioned canonical model (`domain/canonical.ts`) from the document and master data (`mapping/`), decides applicability (`mapping/applicability.ts`), applies the readiness rules (`readiness/rules.ts`, shared with the forms), generates UBL through the version registry (`pint-ae/registry.ts` → `v1.0.4/xml-generator.ts`) and stores everything on `einvoice_documents`. Failures are recorded, never thrown. Nothing is created while e-invoicing is off.
    - *Outbox*: jobs `einvoice.validate`, `einvoice.submit`, `einvoice.poll` on `background_jobs` (`outbox/processor.ts`, registered in `instrumentation.ts`). Idempotency key `uuid:payload_hash`; an attempt row is written before each provider call; transport errors back off and end in `Failed` for a manual retry. Statuses: NotApplicable · NeedsData · Ready · Queued · Submitting · Submitted · Accepted · Rejected (with `rejection_stage`) · Failed · Held.
    - *Validation*: official Schematron via Saxon-JS in the `einvoice.worker` thread (`outbox/validation.ts`); artefacts located by `pint-ae/v1.0.4/artefacts-path.ts` (`ERP_PINT_ARTEFACTS_DIR`, fetched at image build / CI, never committed). Saxon-JS is kept external to the worker bundle.
    - *Providers*: `providers/types.ts` (`AspProvider`), `providers/mock.ts` (scenarios, idempotent via `einvoice_mock_transmissions`), `providers/registry.ts`.
    - *Lock*: `guard.ts` feeds `assertSourceMutable()`; DB triggers back it up.
    - *UI*: Settings › E-invoicing, register at `/b/[id]/einvoicing` (grouped filters: open, needs attention, ready, in progress, accepted, not applicable, all), an **E-invoice tab** on invoice and credit-note pages (`ui/einvoice-tab.tsx`: header badge, one-line attention notice, status card with progress, what to fix grouped by record, problem card, sending history, technical details with the XML download), an E-invoice column on the sales invoice and credit-note lists (`eInvoiceStatusesForList`, shown once e-invoicing is in use), XML route `/api/businesses/[id]/einvoicing/[documentId]/xml`, readiness hints on forms. User actions and read models: `einvoice-service.ts`; server actions: `actions.ts`.
    - *Document tabs*: `DocumentViewLayout` takes `extraTabs` (module tabs beside the paper and ledger views) and keeps the open tab in `?tab=` (native `history.replaceState`), so badges and list cells can link straight to a tab. Amended invoices (sales and purchase) show an "Amended N×" badge and a Posting history table on the ledger tab (`components/documents/posting-history.tsx`).
    - Also: generated code lists and emirate mapping (`domain/codelists`), party identity helpers ([party-identity.ts](../src/modules/shared/party-identity.ts), [document-party-snapshot.ts](../src/modules/shared/document-party-snapshot.ts)), restore sanitiser.

---

## 5. Performance, Streaming Exports & PDF Pipelines

- **Server-Driven Pagination & Filter State**:
  - Shared `nuqs/server` loaders ([list-query-params.ts](../src/lib/list-query-params.ts)) and SQLite query builders ([list-query-helpers.ts](../src/modules/shared/list-query-helpers.ts)) drive server pagination (`DEFAULT_LIST_PAGE_SIZE = 50`, `MAX_LIST_PAGE_SIZE = 200`), multi-column sorting, and `LIKE ... ESCAPE '\'` escaping for Customers, Suppliers, Sales Invoices, Purchase Invoices, Receipts, and Supplier Payments.
  - Legacy short URL status links (e.g., `?status=unpaid` from Overview cards) normalize cleanly into canonical tokens (`payment:open`).
- **Overview Tab SSR Deferral** ([overview/page.tsx](../src/app/b/[businessId]/overview/page.tsx)): Initial Financial view skips chart/aging/cash-flow runway calculations; Chart view skips financial KPI and recent transaction queries.
- **Streaming ZIP Archives** ([streaming-zip.ts](../src/lib/streaming-zip.ts)):
  - Powered by `yazl` streaming directly into Web `ReadableStream<Uint8Array>` with consumer backpressure (`output.pause()` / `output.resume()`), `AbortSignal` early cancellation, filename sanitization/deduplication (`deduplicateArchiveFilename`), and once-only temp file cleanup.
  - Used by both atomic business SQLite `.backup()` exports ([backup-service.ts](../src/core/businesses/backup-service.ts)) and batch PDF downloads ([batch-pdf/route.ts](../src/app/api/businesses/[businessId]/documents/[documentType]/batch-pdf/route.ts), capped at 100 documents).
- **Pooled HTML-to-PDF Rendering** ([browser-pool.ts](../src/modules/document-templates/html-templates/browser-pool.ts) & [render.ts](../src/modules/document-templates/html-templates/render.ts)):
  - Maintains a warm `puppeteer-core` browser singleton (defaults: 4 concurrent renders, overridden to 2 in production by `HTML_PDF_CONCURRENCY`; idle close after 60 s via an `.unref()` timer; recycle after 100 renders). The executable comes from `PUPPETEER_EXECUTABLE_PATH` or a system Chromium path; there is no bundled browser. In tests, [test-isolation.mjs](../scripts/test-isolation.mjs) falls back to Playwright's Chromium.
  - Each render opens an isolated incognito browser context with `page.setJavaScriptEnabled(false)`, aborts non-local network requests (`data:`/`about:`/`blob:` only), and enforces a `15_000ms` timeout.

- **Worker threads** ([src/core/workers/](../src/core/workers/)): Manager.io import, backup snapshot/inspect/restore checks and batch PDF rendering run in worker threads (bundled by `scripts/build-workers.mjs` into `dist-workers/`, traced into the standalone output), so the main event loop stays responsive. Concurrency 1 by default (`ERP_WORKER_CONCURRENCY`), bounded queue (`ERP_WORKER_MAX_QUEUE`, 503 when full), timeouts and abort.
- **Document engine** ([src/modules/documents/engine/](../src/modules/documents/engine/)): sales/purchase quotes and orders share `trade-document-engine.ts`; delivery notes and goods receipts share `stock-document-engine.ts` with per-document hooks for stock and COGS. Invoices, credit/debit notes, receipts and payments stay bespoke. A characterization snapshot test pins every DB write. The UI mirrors this: the four quote/order modules render one form, list table and header-actions component (`src/components/documents/trade-document-{form,table,view-actions}.tsx`), each module passing a small config (party, labels, statuses, row links, actions) from a thin client wrapper; revision switchers map rows with `toRevisionItems()`. Receipts and supplier payments likewise share one config (`settlement-document-config.ts`), header and row actions (`settlement-document-actions.tsx`), list (`modules/shared/settlement-document-table.tsx` on `CashDocumentTable`) and form helpers around `SettlementAllocationForm`.
- **Line units** ([line-units.ts](../src/modules/units-of-measure/line-units.ts)): every document line table stores `unit_id` (the item's unit, else the default unit), assigned after the lines are written; PDFs show it after the quantity.
- **Background jobs** ([src/core/jobs/](../src/core/jobs/)): durable per-business queue (`background_jobs`) with leases claimed in an IMMEDIATE transaction (safe across processes), exponential backoff capped at one hour and dead-lettering. The runner starts from `instrumentation.ts` (`ERP_BACKGROUND_JOBS=off` disables it), opens a business database only when it has a due job, learns of jobs from enqueues and a 10-minute read-only scan of every database file, and leaves idle connections to close normally. Its state (handlers, due map, timer) lives on `globalThis` because Next.js loads the module once per bundle; it claims only job kinds with a registered handler, and `kickBackgroundRunner()` lets a server action start queued work immediately.
- **PINT AE validation cost**: about 90–330 ms and ~440 MB RSS per process with the compiled Schematron (plus worker start-up, ~0.5 s), so it runs in the `einvoice.worker` thread under the shared worker concurrency limit.
- **Memory monitoring** ([memory-monitor.ts](../src/core/memory-monitor.ts), [instrumentation.ts](../src/instrumentation.ts)): reads the cgroup memory limit, samples RSS every 60 s and warns (log + Sentry) above 75%; `/api/health` includes the snapshot only for requests from inside the container.

---

## 6. Build Isolation & Domain Test Architecture

### Isolated Validation TypeScript Configs
- [tsconfig.json](../tsconfig.json) scopes `"include"` explicitly to active source, test, script, root config, and `.next/` generated types, excluding `.next-validate` to avoid redundant directory scans and prevent Next.js validation builds from mutating the shared config.
- [tsconfig.validate.json](../tsconfig.validate.json) extends `./tsconfig.json` and includes `.next-validate/types/**/*.ts`. Whenever `NEXT_DIST_DIR=.next-validate`, [next.config.ts](../next.config.ts) sets `typescript.tsconfigPath = "tsconfig.validate.json"`.

### Domain-Organized `tests/` Tree
| Directory | Coverage Focus | Runner / Config |
| :--- | :--- | :--- |
| `tests/unit/` | Pure math, FIFO allocation, CSP/config guards, TSV grid & UI helpers | `npm run test:unit` |
| `tests/accounting/` | GL posting, multi-currency FX, VAT/FAF, payroll/WPS, PDC, reports, e-invoicing Phase 1 (scenarios, outbox, locks, property test) | `npm run test:accounting` |
| `tests/platform/` | Auth, RBAC, quotas, approvals, activity logs, backups, PDF pool, e-invoicing migrations and infrastructure | `npm run test:platform` |
| `tests/integration/` | Multi-module commercial lifecycles, audits, Manager.io migration | `npm run test:integration` |
| `tests/e2e/` | Playwright browser specs: `gate` project (acceptance, pillars, hardening, Sprint 2/3) and `workflows` project (module flows) | `npm run test:e2e` / `playwright.config.ts` |

- `npm test` runs all 4 Node test domains via native glob discovery (`"tests/unit/**/*.test.ts"` … `"tests/integration/**/*.test.ts"`) inside isolated temp directories ([scripts/test-isolation.mjs](../scripts/test-isolation.mjs)) so customer SQLite files in `data/` are never touched.

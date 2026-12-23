# What earlier releases changed in the data

Moved out of [DEPLOYMENT.md](../DEPLOYMENT.md) on 2026-12-23. Later releases are described in [CHANGELOG.md](../CHANGELOG.md) and [ARCHITECTURE.md](../ARCHITECTURE.md).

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

The E-invoicing Phase 0 release ([EINVOICING_PLAN.md](../EINVOICING_PLAN.md), [CHANGELOG](../CHANGELOG.md)) changes customer, supplier, business, unit and item data. Before deploying it:

1. Take the usual pre-deploy backup, then run the migration report on a **copy** of each production business database; the source file is opened read-only and never changed:
   ```bash
   npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/migration-report.ts /path/to/copy/business.sqlite
   ```
   It exits non-zero if rows are lost, the integrity check fails or foreign keys break. Review the listed `data_migration_log` entries (values the migration discarded, such as a supplier TRN that differed between the two old columns) with the business owner.
2. The migrations run automatically at deploy like any other. They are one-way: rolling back the image after v44 needs the pre-deploy backup.

After the deployment, walk through the user-visible checklist in [EINVOICING_PLAN.md section 5.9](../EINVOICING_PLAN.md#59-user-visible-changes-and-verification-checklist-phase-0) (settings, parties, items, draft numbering, VAT, units on PDFs, credit/debit-note amendments, batch void).

Runtime changes:

- **Background jobs**: a job runner starts with the server (one 15-second timer, a read-only scan of every business file every 10 minutes). E-invoicing (Phase 1) enqueues its submissions here. Set `ERP_BACKGROUND_JOBS=off` to disable it.
- **Restored backups** arrive with e-invoicing disabled, provider credentials removed and unsent e-invoices held; the activity log notes it and warns when another business uses the same TRN.
- **PINT AE validator**: the OpenPeppol artefacts are not in the repository (their redistribution terms are unclear). The image build fetches them during the image build (see the Phase 1 section below).

## E-invoicing Phase 1 (business schema v53)

Released 2026-11-30 after the owner's dev-server test ([EINVOICING_PLAN.md 6.7](../EINVOICING_PLAN.md#67-verification-checklist-phase-1-for-the-dev-server-test)). **Production currently holds only test data** (owner, 2026-11-29): it may be wiped or reused, so this release needs no data-preservation step beyond the usual pre-deploy backup. Re-check this note before the first real business goes live.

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

- **Plans** (no longer offered since v15, below) live in code ([plans.ts](../../src/core/admin/plans.ts)): Trial 1 business / 2 team members / every module but payroll / 50 of each document type / 14 days by default; Solo 1 / 2 (sales, purchases, banking, accounting, reports); Business 2 / 5 (+ inventory, projects, e-invoicing); Plus 5 / 15 (all); Custom = the admin's own limits. No billing.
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

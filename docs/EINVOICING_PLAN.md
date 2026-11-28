# E-Invoicing (UAE PINT AE) — Phase 0 and Phase 1 Plan

Status: Phase 0 implemented on branch `feat/einvoicing-phase-0` (2026-11-28), including D3 (category-level VAT). Written 2026-11-27.
Sources: OpenPeppol PINT AE 1.0.4 and 1.0.5 spec pages and `resources.zip`, MoF E-Invoicing Guidelines v1.0 (23 Feb 2026), Ministerial Decision 243/2025, a code trace of this repo, and the removed module at `git show 5cf329e^:src/modules/einvoicing/`.

**How to use this plan.** This is a direction, not a set of hard rules. Before implementing any step, re-check the current code and the current spec, research how the step is best done for this app and its future, and choose the better approach if one is found. Where the implementation departs from this plan, update the plan and note why. The parts that are fixed are the recorded owner decisions in section 8 and the legal requirements of the spec; column names, file layout, step order and technical choices are proposals.

Items marked **[RESEARCH]** are not settled and must be investigated during the step that names them. Items marked **[DECISION]** need the owner's answer before that step starts (summary in section 8).

---

## 1. Verdict on the old module: rebuild, reuse selectively

Do not restore `src/modules/einvoicing` wholesale. It was a narrow prototype and its foundations conflict with the goal of one source of truth.

| Problem in the removed module | Consequence |
|---|---|
| Seller identity lived in `business_einvoice_settings` (legal name, address, city, emirate, country, registration id), synced from `business_profile` | Duplicate fields; the sync still runs today (`business-profile-service.ts:296`) and writes the emirate as "Dubai" instead of a code |
| Buyer data was read live from `customers` at prepare time | Editing a customer after posting changed the e-invoice; nothing was frozen |
| Targeted PINT AE 1.0.4 | 1.0.5 was released 17 Nov 2026 with 34 changes |
| Emirate code list had `AJ` | Spec value is `AJM`; rule ibr-128-ae is enforced in 1.0.5 |
| Only VAT categories S and Z, AED only, all transaction flags rejected, discounts ignored | Exempt, out-of-scope, FX and discounted invoices could never be sent |
| Missing mandatory terms: payment means (IBT-081), gross price and base quantity (IBT-148/149), line amount in AED (BTAE-10), line VAT in AED (BTAE-08), registration id type (BTAE-15/16) | Output would fail the official validator on normal invoices |
| Units guessed from the free-text `inventory_items.unit_name` | Unmapped names blocked the invoice; non-item lines defaulted silently to C62 |
| Manual "prepare" then "submit" clicks, in-request, no retry | Not usable for a legal deadline (14 days, AED 100 per late document) |
| Mock provider only; settings schema rejected `sandbox` and `production` | No path to a real ASP |

Worth carrying over as ideas (re-typed into the new structure, not restored as files):

- Version registry (`pint-ae/registry.ts`): one generator and validator per spec version, version stamped on every document.
- Official Schematron run locally through Saxon-JS, with hashes of the artefacts recorded.
- `einvoice_submissions` as an append-only attempt log; document UUID plus payload hash.
- `AspProvider` interface shape and the mock scenarios (accepted, provider rejected, exchange rejected, reporting rejected, transport error).
- `assertEInvoiceSourceEditable` as the guard concept.
- Inbound tables and their immutability triggers stay untouched until the inbound phase.

---

## 2. What PINT AE needs from us (target: 1.0.4)

> **Correction (2026-11-28).** No PINT AE 1.0.5 is published. docs.peppol.eu (including `/poac/ae/upcoming/`) serves 1.0.4, released 2026-06-02; its `resources.zip` has sha256 `1e8b0bd5…e491f`. Phase 0 targets 1.0.4. A later release is a new `pint-ae/vX.Y.Z/` folder plus regenerated code lists (principle 7).

Identifiers: CustomizationID `urn:peppol:pint:billing-1@ae-1`, ProfileID `urn:peppol:bis:billing`, UBL 2.1. Type codes: 380 tax invoice, 381 tax credit note, 480 / 81 out-of-scope invoice / credit note.

### 2.1 Field map: spec term → where it lives in our app

"Exists" means a usable column exists today. "New" means Phase 0 adds it. "Derived" means computed by the mapper, never stored as its own user field.

| Group | Term | Source in our app | State |
|---|---|---|---|
| Header | IBT-001 number | `sales_invoices.invoice_number` / `credit_note_number` | Exists |
| | IBT-002 issue date | `invoice_date` / `date` | Exists |
| | IBT-003 type code | Derived (380/381; 480/81 when not a tax document) | Derived |
| | IBT-005 currency | `currency_code` | Exists |
| | IBT-007 VAT point date | `tax_date`, emitted only when strictly before issue date; never on credit notes | Derived |
| | IBT-009 due date | `due_date` (required when amount due > 0) | Exists |
| | BTAE-02 transaction flags | `einvoice_transaction_flags_json` → 8-char `0/1` string | Exists, not on any form |
| | BTAE-07 UUID | `einvoice_documents.uuid` | Exists |
| | IBT-010 buyer reference, IBT-013 PO number | `customers.buyer_reference`, `sales_invoices.reference` | Exists, not on forms |
| Seller | IBT-027 name | `business_profile.legal_name` | Exists |
| | IBT-031 TRN | `business_tax_settings.trn` | Exists (duplicated in `business_profile.tax_id`) |
| | IBT-034 endpoint | Derived: scheme `0235`, value = first 10 digits of TRN | Derived |
| | IBT-030 legal registration id | `business_profile.company_registration_number` | Exists |
| | BTAE-15 id type, BTAE-12 authority | — | **New** |
| | IBT-035/037/039/040 address | `business_profile.address_line_1`, `city`, `state_or_emirate`, `country_code` | Exists; emirate needs code mapping |
| Buyer | IBT-044 name | `customers.legal_name` falling back to `name` | Exists, hidden |
| | IBT-048 TRN | `customers.trn` | Exists; unvalidated mirror of `tax_reference` |
| | IBT-049 endpoint | `customers.electronic_address(+_scheme)`; default derived from TRN | Exists, hidden |
| | IBT-047 legal registration id | `customers.legal_registration_identifier` | Exists, hidden |
| | BTAE-16 id type, BTAE-11 authority | — | **New** |
| | IBT-050/052/054/055 address | `customers.address_line_1`, `city`, `country_subdivision`, `country_code` | Exists, hidden; form writes free-text `billing_address` instead |
| Payment | IBT-081 payment means code | — | **New** (mandatory on invoices) |
| | IBT-084 account (when code 30) | `bank_accounts.iban` via `sales_invoices.payment_bank_account_id` | **New** (Phase 0.3; bank accounts only had a masked number) |
| | IBT-020 payment terms text | `payment_terms` / `terms` | Exists |
| Totals | IBT-106/109/110/112/115 | `subtotal_minor`, `tax_minor`, `total_minor`, allocations | Exists |
| FX | IBT-006 = AED, BTAE-04 rate, IBT-111 VAT in AED, BTAE-20 total in AED | `exchange_rate_to_base`, `base_tax_minor`, `base_total_minor` | Exists |
| VAT breakdown | IBT-116/117/118/119 | Grouped from lines by category and rate | Derived |
| | Exemption reason code (category E) | — | **New** on `tax_codes` |
| Line | IBT-126 id | Line `position` (line UUIDs change on every save) | Derived |
| | IBT-129 quantity | `quantity_micros` (real scale is 10^4) | Exists |
| | IBT-130 unit code | — (line `unit_of_measure` column exists physically but is dead) | **New** wiring |
| | IBT-131 line net | `net_amount_minor` | Exists |
| | IBT-146/148/149 net price, gross price, base quantity | Derived from `unit_price_minor`, discount, base quantity 1 | Derived |
| | IBT-136 line allowance | `discount_type`, `discount_value` | Exists |
| | IBT-153 item name, IBT-154 description | Item name; line `description` | Exists; rule needed for lines without an item |
| | IBT-151/152 category, rate | `tax_entries` snapshot of the tax code | Exists |
| | BTAE-10 line amount AED, BTAE-08 line VAT AED | `tax_entries.base_net_minor + base_vat_minor`, `base_vat_minor` | Exists. **BTAE-10 is the line amount including VAT** (official example: 10486 + 524.3 = 11010.3), not the net |
| | BTAE-13 item type (G/S/B), IBT-158 HS code | — | **New** on items and lines |
| Credit note | BTAE-03 reason code | `sales_credit_notes.einvoice_reason_code` | Exists, never read or written |
| | IBT-025 preceding invoice | `source_invoice_id` (NOT NULL) | Exists |
| | Line item, line unit | — (`sales_credit_note_lines` has no `item_id`, no unit) | **New** |

### 2.2 Rules that shape the design

- **Credit notes only for corrections.** No negative invoices, no "amended invoice" document type. Amounts on credit notes are positive.
- **Endpoint is the TIN** (first 10 digits of the TRN), scheme `0235`. Predefined buyer endpoints: `9900000097` deemed supply, `9900000098` buyer not on UAE e-invoicing, `9900000099` export to a buyer not on Peppol. These are reported to the FTA only, so the PDF still has to be sent.
- **Emirate codes**: `AUH, DXB, SHJ, UAQ, FUJ, AJM, RAK`.
- **VAT categories**: S (rate must be 5.00), Z, E (needs reason code DL8.46.1–4), O, AE (reverse charge; needs BTAE-09 nature code, buyer TRN and a GTIN per line), N (margin scheme).
- **Credit note reasons**: DL8.61.1.A–E and `VD` (volume discount; the only one that may omit the invoice reference).
- **Payment means**: 1, 10 cash, 20 cheque, 21 draft, 30 credit transfer, 49 direct debit, 54 credit card, 55 debit card, 68 online service.
- **Flag consequences**: free zone needs a beneficiary id; margin scheme forces category N; summary invoice needs an invoicing period; disclosed agent needs the principal's TRN; e-commerce and export need a deliver-to address (export: country not AE).
- **Arithmetic** (enforced by Schematron):
  - line net = quantity × (net price ÷ base quantity) + charges − allowances, ±0.02 in 1.0.5;
  - IBT-106 = Σ line net, IBT-110 = Σ category tax, IBT-112 = IBT-109 + IBT-110, all exact at 2 decimals;
  - category tax = category taxable × rate ÷ 100, ±0.02;
  - unit price and quantity decimals are unrestricted; exchange rate max 6 decimals.
- **Storage**: e-invoices and associated data must be kept for the Tax Procedures Law period (5 years, 7 for real estate), retrievable for the FTA.
- **Timing**: Ministerial Decision 197/2026 (in force 1 Oct 2026) sets **14 business days**; it also excludes transactions within a tax group for 24 months from 1 Jan 2027.
- **TRN** (ibr-132-ae): 15 digits, starts with 1, **ends with 03**, no checksum. The app keeps its Luhn check as a heuristic only; `meetsPintAeTrnRule()` is the e-invoicing rule. Endpoint = first 10 digits (the TIN); a tax-group member uses its own TRN.
- **Item type** (BTAE-13) is `CommodityClassification/CommodityCode`; goods (G) need an HS code (`ItemClassificationCode listID="HS"`), whose length is not enforced (ibr-187-ae is `true()`).
- **Price** (ibr-126-ae): every line needs IBT-148 gross price and IBT-149 base quantity, i.e. a price `AllowanceCharge` with `BaseAmount`, even when the price discount is 0.
- **Tax invoice content** (ibr-151-ae): a 380/381 document may not consist of E/O lines only.
- **Code list quirk**: `Aligned-TaxCategoryCodes.gc` spells the margin-scheme code with a Greek capital Nu; the generator normalises it to Latin N.

---

## 3. Design principles

1. **One owner per fact.** A legal name, TRN or address is stored once. E-invoicing reads it; it never keeps its own copy in master data.
2. **E-invoice-only fields sit in one clearly labelled section** per screen ("E-invoicing" on business settings, customer, supplier, item). These are fields that have no meaning outside Peppol: registration id type, issuing authority, electronic address override, buyer reference, item type, HS code.
3. **Freeze at posting.** When a sales document is posted, the mapper writes a structured snapshot (`einvoice_documents.canonical_json`) in the same transaction. XML is generated from the snapshot, never from live master data.
4. **Posting never depends on the provider.** Submission is an asynchronous outbox step after the ledger commit.
5. **Derive, don't ask.** Endpoint from TRN, type code from tax content, emirate code from the emirate slug, AED amounts from stored base amounts.
6. **Readiness is visible early.** The same readiness rules run on the customer form, the invoice form and at posting, so missing data is found before the invoice is posted.
7. **Spec versions are data.** Every document records the spec version it was built with; a new PINT release is a new folder plus a registry entry.
8. **A submitted document is immutable in every code path**, enforced by one guard function called from the services and backed by a DB trigger.

---

## 4. Target data model

### 4.1 Business identity

| Fact | Single owner after Phase 0 | Remove / change |
|---|---|---|
| Legal name, trading name, address, city, emirate, country | `business_profile` | Drop the same columns from `business_einvoice_settings` |
| TRN | `business_tax_settings.trn` | `business_profile.tax_id` becomes read-through (drop the two-way sync; both read paths use tax settings) |
| Legal registration id | `business_profile.company_registration_number` | Drop `business_einvoice_settings.legal_registration_identifier` |
| Endpoint / participant id | Derived from TRN | Drop `participant_identifier(+_scheme)`; keep one nullable `endpoint_identifier` override only if a tax-group case needs it **[RESEARCH]** |

`business_einvoice_settings` shrinks to e-invoice-only data:

- `enabled`, `asp_provider_key`, `asp_environment` (`disabled | mock | sandbox | production`), `specification_version`
- **new** `asp_credentials` (sealed with `core/security/secret-box.ts`, same as SMTP passwords)
- **new** `legal_registration_type` (`TL | EID | PAS | CD`), `legal_registration_authority`
- **new** `default_payment_means_code`, `default_payment_bank_account_id`
- **new** `submission_mode` (`manual | auto_on_post`)

Delete the sync block at `business-profile-service.ts:296–318`.

### 4.2 Customers and suppliers

| Fact | Owner | Change |
|---|---|---|
| Display name | `name` | none |
| Legal name | `legal_name`, optional, "only if different from name" | Show on form |
| Tax registration number | `trn` | Migrate `tax_reference` → `trn`, then drop `tax_reference`. Form field binds to `trn`. Validate as UAE TRN (15 digits, starts with 1; spec also requires ending `03`) when `country_code = AE`, free text otherwise |
| Address | `address_line_1`, **new** `address_line_2`, `city`, `country_subdivision`, **new** `postal_code`, `country_code` | Form switches to structured fields. `billing_address` is migrated into `address_line_1` and then dropped **[RESEARCH]**: check every reader (PDF templates, statements, importer, CSV export) before dropping |
| Emirate | `country_subdivision` stores the same slug enum as `supply_emirate` when country is AE | One mapping module converts slug ↔ PINT code ↔ label |
| Suppliers | same rules | Drop the mirrors `registered_address` and `tax_reference`; add structured address columns to match customers |

E-invoicing section on the party form (the only e-invoice-specific party fields):

- `legal_registration_identifier`, **new** `legal_registration_type`, **new** `legal_registration_authority`
- `electronic_address_scheme`, `electronic_address` — shown as "auto (from TRN)" unless overridden; quick choices for "not on UAE e-invoicing" and "export, not on Peppol"
- `buyer_reference`
- **new** `einvoice_party_kind` (`business | government | consumer`) so B2C can be excluded **[RESEARCH]**: confirm how B2C is identified in practice and whether a per-invoice override is needed

### 4.3 Units, items, tax codes

- `units_of_measure`: **new** `unece_code` (required for active units). Seed mapping for existing codes (pcs→H87, hrs→HUR, days→DAY, kg→KGM, m→MTR, ltr→LTR, box→XBX, sqm→MTK, …). Units settings page gets a code picker limited to the PINT list.
- `inventory_items`: replace free-text `unit_name` with `unit_id` → `units_of_measure` (migrate by matching names; unmatched names become new units flagged "needs code"). Add `item_type` (`G | S | B`) and `hs_code`. The physical dead column `unit_of_measure` is dropped.
- Document lines (`sales_invoice_lines`, `sales_credit_note_lines`, and the other line tables for consistency): real `unit_id` column, defaulted from the item, with a business default unit for free-text lines. Remove the dead v27 `unit_of_measure` text columns. `sales_credit_note_lines` also gains `item_id`.
- `tax_codes`: **new** `exemption_reason_code` (required when `vat_category = exempt` and e-invoicing is enabled). Category mapping is a pure function: standard→S, zero_rated→Z, exempt→E, out_of_scope→O, reverse_charge→AE. `import` is purchase-only and never mapped outbound.

### 4.4 Sales documents

- `sales_invoices`: **new** `payment_means_code`, `payment_bank_account_id` (defaulted from settings). Transaction flags stay in the existing column.
- `sales_credit_notes`: use the existing `einvoice_reason_code` (required at posting when e-invoicing is enabled).
- The six flat snapshot columns (`seller_*`, `customer_*`) stay as they are for PDFs. The structured snapshot for e-invoicing is `einvoice_documents.canonical_json`. No new snapshot columns on invoices.

### 4.5 E-invoice tables (reshape now, they hold no real data)

`einvoice_documents`:

- status enum becomes `NotApplicable | NeedsData | Ready | Queued | Submitting | Submitted | Accepted | Rejected | Failed`
- **new** `environment`, `attempt_count`, `next_attempt_at`, `lease_until`, `not_applicable_reason`, `provider_document_id`
- keeps `uuid`, `specification_version`, `canonical_json`, `xml_payload`, `payload_hash`, `validation_json`, timestamps
- DB trigger: `xml_payload`, `payload_hash`, `uuid` cannot change once status is `Submitted` or `Accepted` (same pattern as the inbound triggers in migration v8)

`einvoice_submissions`: unchanged, append-only.

Status meaning:

| Status | Meaning | Source document editable? |
|---|---|---|
| NotApplicable | Disabled, B2C, or outside scope | Yes |
| NeedsData | Readiness or validation issues | Yes |
| Ready | Valid XML built, waiting for the user or the queue | Yes (edit rebuilds the snapshot) |
| Queued / Submitting | In the outbox | No |
| Submitted | Provider has it, final status pending | No |
| Accepted | Delivered and/or reported | No, permanently |
| Rejected | Provider or network refused it | **[RESEARCH]** depends on whether the rejection happened before or after FTA reporting; default: editable only for validation rejections |
| Failed | Transport error, will retry | No |

---

## 5. Phase 0 — foundations (no e-invoicing feature visible yet)

Each step is independently shippable and leaves the app working. Order matters where noted.

### 0.1 Identity consolidation
- Migrations and form changes from 4.1 and 4.2. Data migration must be idempotent and covered by a test using a copy of a real business file.
- One TRN validator used everywhere (`modules/tax/trn-validation.ts`); today the customer form's visible field is only length-checked and `party-schemas.ts` skips the checksum.
- Fix: a posted invoice whose customer is changed keeps the old customer's snapshot (`invoice-service.ts:1113–1143`).
- Update Manager importer, seed, backups baseline (`migrations/business-baseline.ts`), CSV import/export and PDF data extractor to the single columns.
- **[RESEARCH]** list every reader of `tax_reference`, `billing_address`, `registered_address`, `business_profile.tax_id` and `inventory_items.unit_name` before dropping them (grep plus the document-template extractor and saved reports).

### 0.2 Code lists and master data
- New `src/modules/einvoicing/domain/codelists/` holding emirates, units, VAT categories, exemption reasons, credit note reasons, payment means, registration types — generated from the genericode files in the 1.0.5 `resources.zip`, with the zip hash recorded.
- Units, items and tax-code changes from 4.3.
- Replace the three hard-coded emirate arrays (for example `sales/invoices/new/page.tsx:104`) with the shared mapping.

### 0.3 Document model additions
- Line unit and credit-note line item (4.3), payment means and credit note reason on the forms (4.4).
- Item name rule for lines without an inventory item: IBT-153 = first line of the description, IBT-154 = full description. **[RESEARCH]** confirm against the validator that identical name and description pass.

### 0.4 Lifecycle hardening
These are needed regardless of e-invoicing and are the largest behavioural change.

- **Mutability guard.** Add `assertSourceMutable(sqlite, sourceType, sourceId, change)` next to the VAT lock asserts (`tax/tax-lock-service.ts`) and call it from every writer of posted sales documents: `updateInvoice`, `voidInvoice`, `batchVoidInvoices`, `saveCreditNote`, `voidCreditNote`, `recodeSelectedLines`. In Phase 0 it always passes; Phase 1 plugs the e-invoice status in. `change` distinguishes fiscal changes from internal ones (account, project) so Find & Recode can still re-code accounts on a submitted invoice.
- Extend `scripts/check-permissions.mjs` (or add a sibling check) so a new writer of these tables without the guard fails CI.
- **Cancel by credit note.** Add a "Cancel with credit note" action that creates a full credit note with reason DL8.61.1.A. This replaces void for locked invoices.
- **Credit note amendments** rewrite the journal in place while invoices use the supersede pattern (`posting-amendment-service.ts`). Align credit notes to supersede.
- **Posted amendments bypass approval** (`invoice-service.ts:1089`). Decide and fix.
- **Find & Recode bugs**: base totals written equal to foreign amounts (`find-and-recode-service.ts:575`), tax recode ignores tax-inclusive documents, no check against allocated amount.
- **`batchVoidInvoices` hard-deletes drafts** silently; make it explicit.
- **Numbering [DECISION]**: numbers are allocated at draft creation, so deleted drafts leave gaps, and an admin can lower the counter. Recommended: allocate at posting for sales invoices and credit notes, show drafts as "Draft", and forbid lowering the counter below the highest issued number. **[RESEARCH]** whether FTA guidance requires gap-free sequences or only uniqueness.

### 0.5 Calculation conformance
- **Spike first**: build a throwaway generator for totals only and run 200+ generated invoices (many lines, mixed rates, discounts, tax-inclusive, FX) through the 1.0.5 Schematron.
- Known risk: VAT is rounded per line and summed. The validator checks category tax = taxable × rate within ±0.02, so an invoice with many lines can fail. **[DECISION]** after the spike: keep per-line rounding and block the rare failing invoice at readiness, or move to category-level VAT with remainder allocation to lines for new documents (touches `document-line-calculator.ts`, journals and VAT return; needs a calculation-version stamp so old documents are not recomputed).
- Tax-inclusive documents: emit tax-exclusive amounts with a high-precision net unit price (price decimals are unrestricted). Verify in the spike.
- Line discounts: emit as a line allowance (reason code 95) so line net = quantity × price − allowance.
- Reverse-charge sales lines currently give `total ≠ subtotal + tax` (`document-line-calculator.ts:87–108`). Fix or document before any AE-category support.
- `quantity_micros` is really 10^4. Do not rename the column; add one conversion helper and use it in the mapper.
- Exchange rate: confirm stored precision fits the 6-decimal limit.

### 0.6 Infrastructure
- **Background runner.** The app has no persistent queue, scheduler or retry; email is sent in-request. Add a small ticker started from `instrumentation.ts` that, per business database, picks due outbox rows with a lease. **[RESEARCH]**: how to enumerate businesses and open their SQLite files safely alongside the idle-close logic (`core/db/business.ts:71`); behaviour with more than one Node process; whether to make it a generic `background_jobs` table that email can later use.
- **Restore sanitisation hook.** `importBusinessBackup` copies the file verbatim, including provider environment, credentials and document statuses, into a new business. Add a post-restore step: set `asp_environment = 'disabled'`, clear credentials, move `Queued/Submitting/Failed` rows to a held state, and warn that another business with the same TRN exists.
- **Permissions.** Register module key `einvoicing` with actions `view`, `submit`, `configure` in `core/permissions/module-access.ts`, nav and settings registry.
- **Validator runtime.** Re-add `saxon-js` and compile the 1.0.5 Schematron to SEF with `xslt3`. **[RESEARCH]**: transform time and memory per invoice (run inside the existing worker-thread pool if slow); licence terms of saxon-js and of the Peppol artefacts for redistribution; whether `phive-rules` (Java) is useful as a second opinion in CI only.

### 0.7 Remove leftovers
- Demo e-invoice seed rows (`core/db/seed.ts:225–271`), dropped columns from 4.1–4.3, the profile sync, hidden form defaults that round-trip empty strings.

### 5.8 Phase 0 implementation record (2026-11-28)

What was built, and where it departs from the steps above.

| Step | Implemented | Notes / departures |
|---|---|---|
| 0.1 | Migration v44; shared party schema and form sections; snapshot helper; posted-invoice customer switch takes the new snapshot | TRN conflicts kept the form-visible `tax_reference`; every discarded value is in `data_migration_log`. The business-profile emirate still seeds the default VAT supply emirate (a tested feature); only the TRN sync was removed. Supplier `address`/`registered_address` became structured columns like customers. |
| 0.2 | Code lists generated from the 1.0.4 zip (`scripts/einvoicing/generate-codelists.mjs`); emirate slug/code/label module; v45 units with UN/ECE code and a default unit (`ea`/C62), `inventory_items.unit_id`, item type, HS code, tax-code exemption reason | Unknown unit spellings become units flagged "needs code"; a unit cannot be activated without a code. |
| 0.3 | v45 line `unit_id` (sales invoice and credit note lines) and credit-note `item_id`; v46 IBAN and invoice payment means; credit-note reason code on the form | The line unit is derived (item unit, else the default unit) rather than chosen per line, following "derive, don't ask". `unit_id` on quote, order and purchase lines is deferred until a document that needs it is e-invoiced. Identical item name and description pass the validator (spike). |
| 0.4 | `assertSourceMutable` + `scripts/check-source-mutability.mjs` (CI via `check:permissions`); Cancel with credit note (DL8.61.1.A); credit-note amendments supersede; D6; Find & Recode fixes; batch void no longer deletes drafts; D1 numbering (v47) | D1 shape: `invoice_number` / `credit_note_number` stay NOT NULL and hold the draft reference while a draft (so every list, search and PDF keeps working); posting replaces it with the fiscal number; `draft_number` keeps the draft reference. Existing drafts keep their number. D6: a posted change to total/VAT is refused for users who would need approval (a posted document cannot go back to "pending approval"); approvers can make it. Numbering research: MoF documents require a unique number; "sequential" comes from VAT Executive Regulation Art. 59; no explicit gap-free rule was found, and D1 removes draft gaps anyway. |
| 0.5 | Spike `scripts/einvoicing/spike-calculation.ts` (results below); quantity helper `storedQuantityToDecimal` | Tax-inclusive lines are emitted tax-exclusive with a derived net price (12 decimals) and the discount converted to an allowance; this passes. Reverse-charge sales lines (`total ≠ subtotal + tax`) remain out of scope until AE support. |
| 0.6 | v48: `einvoice_documents` rebuilt with the 4.5 statuses plus `Held`, outbox columns, triggers for immutability and append-only attempts; `background_jobs` + runner (`src/core/jobs`); restore sanitiser; permission module `einvoicing` (view, submit, configure); saxon-js validator | Validator artefacts are **not committed**: OpenPeppol states the documents may not be redistributed without consent and the zip carries no licence. `scripts/einvoicing/fetch-pint-artefacts.mjs` downloads, verifies hashes and compiles SEF into a gitignored folder; the validator test skips when they are absent. saxon-js/xslt3 2.7.0 licence permits binary redistribution inside an application. Validation costs 90–330 ms and ~440 MB RSS per process, so Phase 1 runs it in the worker pool. Nav and settings entries arrive with the Phase 1 pages. `Held` is the state of documents in a restored copy. |
| 0.7 | Duplicated columns and the profile→e-invoice sync removed; hidden empty form fields gone | The seed's DEMO-EINVOICE invoice/credit note are ordinary documents and were kept. |

**Calculation spike (250 invoices, official 1.0.4 Schematron, 2026-11-28):**

| Strategy | Failing | Rule |
|---|---|---|
| A. Category VAT = sum of rounded line VAT (current app) | 11/250 (1-5 lines 0/156, 6-25 lines 1/59, 26-100 lines 10/35) | aligned-ibrp-s-09 (S category tolerance ±0.02) |
| B. Category VAT = round(taxable × rate), allocated to lines | 0/250 | — |

Largest observed gap between summed line VAT and taxable × rate: 7.15 fils. Strategy B changes the total VAT of about 100 of the 250 invoices by a fil or two.

**D3 implementation (migration v49).** `calculation_version` on sales invoices, sales credit notes, purchase invoices and debit notes: existing documents were set to 1 (VAT rounded per line) and keep it when amended; new documents and drafts on their next save use 2 (VAT computed once per VAT category and rate on the summed amounts, allocated to lines by largest remainder; tax-inclusive groups keep their gross). Quotes and orders have no ledger effect and always use the current method. The rule lives in `accounting/calculations/category-vat.ts` and is shared by the server calculator and the form previews (parity test). Find & Recode re-allocates version-2 documents. Re-running the spike with the app's own calculator: version 1 fails 11/250, version 2 fails 0/250.

**Phase 0 exit criteria**
- No fact from section 4 is stored in two places; schema verification (`db:verify-schema`) and all test suites pass.
- A copy of a real business database migrates with no data loss (before/after report of party and item fields).
- The guard is called from every posted-sales-document writer and the CI check proves it.
- The calculation spike report exists and the VAT rounding decision is recorded.

---

## 6. Phase 1 — e-invoicing core, mock provider only

Scope in: sales invoices and sales credit notes; type codes 380/381/480/81; categories S, Z, E, O; AED only; line discounts; standard transactions (`00000000`); buyers on Peppol, buyers not on e-invoicing (`…98`) and B2C exclusion.
Scope out (clear "not supported yet" readiness message, model already carries the fields): foreign currency, transaction flags, reverse charge, margin scheme, exports, self-billing, document-level allowances, inbound, real ASP.

### 6.1 Module layout

```
src/modules/einvoicing/
  domain/          canonical model, code lists, flag helpers, emirate/unit/tax mapping
  readiness/       party, item and document checks (pure functions, shared with forms)
  mapping/         posted source → canonical snapshot
  pint-ae/v1.0.5/  xml generator, validator, artefacts + README with hashes
  providers/       AspProvider interface, mock provider, registry
  outbox/          state machine, queue pick/lease/retry, ticker handler
  guard.ts         plugs e-invoice status into assertSourceMutable
  ui/              settings form, status badge, document panel, register
```

### 6.2 Steps
1. **Canonical model** covering everything in 2.1 (parties with id types, payment, FX block, allowances, line item type and HS, AED line amounts). Versioned and JSON-serialisable.
2. **Readiness rules** with stable rule ids and field paths; surfaced on customer, item and invoice forms as warnings and at posting as the document status.
3. **Mapper** run inside the posting transaction: creates or replaces the `einvoice_documents` row with the snapshot; status `NotApplicable`, `NeedsData` or `Ready`. A mapper failure must never roll back posting.
4. **XML generator 1.0.5** for Invoice and CreditNote, tested against the ~30 example XMLs shipped in `resources.zip`.
5. **Validator** (PINT shared rules + AE rules), result stored in `validation_json`.
6. **State machine and outbox**: `Ready → Queued → Submitting → Submitted → Accepted | Rejected`, `Failed` with backoff; idempotency key = UUID + payload hash; one submission row per attempt.
7. **Mock provider** with scenarios, including delayed acceptance so the polling path is exercised.
8. **Guard activation**: statuses from 4.5 lock the source; "Cancel with credit note" becomes the offered action.
9. **UI**: E-invoicing settings page (only the fields in 4.1), status badge and panel on invoice and credit note pages, register with filters for `NeedsData`, `Rejected`, `Failed`, XML download, manual submit and retry, submission mode setting.
10. **Environment rules**: every document records its environment. Leaving `mock` or `sandbox` resets non-production documents to `Ready` and keeps the attempt log; production statuses can never be reset.
11. **Activity log** entries for submit, accept, reject, reset.

### 6.3 Tests
- Unit: mapping functions, code list conversions, flag string, endpoint derivation, readiness rules.
- Golden files: canonical JSON → XML for each supported scenario, validated by the official Schematron in CI.
- Property test: random invoices through calculator → mapper → validator (extends the Phase 0 spike).
- Integration: post → snapshot → queue → mock accept; reject; transport failure and retry; edit blocked after submit; restore does not resubmit; customer edit after posting does not change the XML.
- E2E: one Playwright flow for readiness warning → fix → submit → accepted badge.

**Phase 1 exit criteria**
- Every supported scenario produces XML with zero Schematron failures on 1.0.5.
- No path can modify a `Submitted` or `Accepted` document (service guard and DB trigger both tested).
- Killing the server mid-submission and restarting neither loses nor double-sends a document.
- Switching `mock → sandbox` needs only settings and a provider adapter, no schema change.

---

## 7. Later phases (outline only)

- **Phase 2**: one real ASP sandbox adapter, status polling (self-hosted installs may have no public webhook URL), provider onboarding fields, exports and free-zone flags, document-level allowances.
- **Phase 3**: inbound supplier invoices (existing inbound tables), matching to purchase invoices.
- **Phase 4**: production cut-over checklist, archive export of XML for the retention period, reverse charge, margin scheme, self-billing.

---

## 8. Decisions needed from the owner

Owner's answers recorded 2026-11-28.

| # | Decision | Outcome |
|---|---|---|
| D1 | Allocate invoice and credit note numbers at posting instead of at draft creation | **Decided: yes**, with a separate draft series (details below) |
| D2 | Submission mode default | **Decided: `manual`** |
| D3 | VAT rounding: keep per-line or move to category level | **Decided 2026-11-28: category level** for new documents (calculation version 2), after the spike (5.8) |
| D4 | Drop free-text `billing_address` in favour of structured address fields | **Decided: yes**, after the reader audit |
| D5 | Foreign-currency invoices in Phase 1 | **Decided: no.** Phase 1 is AED only; a foreign-currency document gets `NotApplicable`/"not supported yet". The canonical model still carries the FX block so Phase 2 needs no schema change |
| D6 | Should posted-invoice amendments require approval again | **Decided: yes** when the total or tax changes |
| D7 | ASP shortlist for Phase 2 (affects adapter shape only) | **Decided:** compare two with free sandboxes before Phase 2 |

### D1 detail: draft series and numbering at posting

Applies to sales invoices and sales credit notes only. Other documents keep today's behaviour.

- Saving a draft allocates a **draft reference** (for example `DRAFT-0012`) from its own counter, with its own prefix and padding in Settings > Numbering. It is shown and searchable in lists, the document page, and any draft PDF or email.
- Posting allocates the **fiscal number** (for example `INV-0458`) from the invoice or credit note counter, inside the posting transaction. The draft reference stays stored on the document for traceability.
- Deleting a draft leaves a gap only in the draft series. The fiscal series has no gaps from drafts.
- Fiscal numbers cannot be typed by users. Prefix, next number and padding stay admin-configurable, but the next number cannot be set below the highest issued number.
- The customer's own number (PO number) goes in the existing `reference` field, which maps to IBT-013.
- Revision history, activity log, allocations and quote → order → invoice → credit note links are keyed by internal id and are not affected.
- Optional additions, not required for e-invoicing: user-typed numbers on quotes and orders; a "document trail" panel showing the chain, the draft reference and the e-invoice status.

Implementation notes for step 0.4:

- `sales_invoices.invoice_number` and `sales_credit_notes.credit_note_number` are `NOT NULL` and unique today. **[RESEARCH]** choose between making them nullable until posting plus a new `draft_number` column, or another shape; check every reader that assumes a number exists (lists, search, sorting, PDFs, emails, statements, approvals for `pending_approval`, CSV export, Manager importer, duplicate and convert actions).
- Decide which number a `pending_approval` document shows (draft reference recommended, fiscal number only on approval and posting).
- Existing drafts at migration time already hold a fiscal-series number. **[RESEARCH]** decide whether they keep it or are moved to the draft series; do not renumber anything already posted.
- `batchPostInvoices` must allocate numbers in a deterministic order (invoice date, then creation time).

---

## 9. Open research list (do during the named step)

| Topic | Step | What to find out |
|---|---|---|
| 1.0.5 effective date | 1.4 | **Answered:** no 1.0.5 is published; target 1.0.4 |
| MoF "Mandatory Fields" document and Decision 244/2025 | 0.2 | Not read; cross-check against section 2.1 |
| Decision 197/2026 | 0.4 | **Answered:** 14 business days; tax-group transactions excluded for 24 months from 2027-01-01. System-failure duties still to read |
| Rejection semantics | 1.6 | Which rejections happen before FTA reporting (document may be edited and resent with the same number) and which after (credit note required) |
| Buyer subdivision for non-AE addresses | Phase 2 | IBT-054 is mandatory; expected value for foreign buyers |
| Tax-group endpoint | 0.1 | **Answered:** the member's own TRN (MoF guidelines §1); `endpoint_identifier` override kept for exceptions |
| B2C identification | 0.1 | How B2C exclusion is evidenced; whether a simplified tax invoice flag is needed |
| Out-of-scope documents (480/81) | 1.1 | Exactly when a non-VAT-registered business or an all-`O` invoice must use 480 |
| Sequential numbering | 0.4 | **Answered:** unique number required; no explicit gap-free rule found; D1 removes draft gaps |
| HS code length | 0.2 | **Answered:** not enforced (ibr-187-ae is `true()`); the app accepts 4-12 digits |
| Bank account data for IBT-084 | 0.3 | **Answered:** it did not; `bank_accounts.iban` added (v46) |
| ASP API shapes | Phase 2 | Do real ASPs accept UBL XML or their own JSON; sync or async status; webhooks or polling; idempotency support. Compare at least two before fixing the provider interface |
| Archive form | Phase 4 | Whether the XML itself must be retained and whether the ASP's archive satisfies the rule |
| How comparable products model it | 0.1 | Odoo `account_edi_ubl_cii` / `l10n_ae` and ERPNext UAE e-invoicing: where they store party identifiers and unit codes, how they lock submitted invoices |
| Artefact licences | 0.6 | **Partly answered:** saxon-js may be redistributed in binary form within an application; Peppol artefacts have no licence file and the BIS text forbids redistribution without consent, so they are fetched at setup, not committed. Ask OpenPeppol before shipping them inside the product |

---

## 10. Effect on future development (rules to follow from Phase 0 on)

- A new field on a sales document that affects amounts, tax, parties, dates or items must be added to the canonical model, the mapper and a golden test in the same change. Internal fields (projects, custom fields, notes) need nothing.
- Any new code path that writes posted sales invoices or credit notes must call `assertSourceMutable`; CI enforces it.
- New units, tax codes and items must carry their codes (UN/ECE unit, exemption reason, item type/HS) at creation.
- Never read party or business identity from master data when rendering or transmitting a posted document; use the snapshot.
- New PINT version: add `pint-ae/vX.Y.Z/`, regenerate code lists, run the golden suite, switch the default in settings. Existing documents keep their version.
- Calculation changes need a calculation-version stamp so issued documents are never recomputed.

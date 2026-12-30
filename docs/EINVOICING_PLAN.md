# E-Invoicing (UAE PINT AE) — Phase 0 and Phase 1 Plan

Status: Phase 0 complete (2026-11-28), including D3 (category-level VAT) and the quality changes applied across modules; verified by the owner and released to production. Release-check fixes (schema v51–v52) released 2026-11-29. **Phase 1 (mock provider, schema v53)**: built 2026-11-29, UI rework 2026-11-30; tested by the owner on the dev server and released to production 2026-11-30. The code has since moved on (business schema v64 as of 2026-12-08); Phase 2–4 in section 7 are not started. **PINT AE 1.0.5 upgrade (business schema v70)**: built 2026-12-10, section 6.8; awaiting the owner's test. **Buyer TIN and report-by dates (business schema v79)**: built 2026-12-16 after the Guidelines V2.1 check (sections 2.2 and 9); awaiting the owner's test. What was built and where it departs from this plan: section 6.6; verification checklist: 6.7. Written 2026-11-27.
Sources: OpenPeppol PINT AE 1.0.4 and 1.0.5 spec pages and `resources.zip` files, the [PINT AE 1.0.5 release notes](https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/specialized-release-notes/), MoF E-Invoicing Guidelines v1.0 (23 Feb 2026) and **V2.1 (25 Nov 2026)**, the MoF mandatory-field list **V1.1 (28 Oct 2026)**, Ministerial Decisions 243/2025, 244/2025, **66/2026** and **197/2026**, Cabinet Decision **173/2026** (penalties), a code trace of this repo, and the removed module at `git show 5cf329e^:src/modules/einvoicing/`.

**Regulation update (checked 2026-12-15).** Cabinet Decision No. 149 of 2026 (issued 1 Sep 2026, effective 1 Oct 2026) amended the VAT Executive Regulation, including Art. 60(1)(a) (the words "Tax Credit Note" on a tax credit note). Art. 59(16) provides that, where a tax invoice is issued as an Electronic Invoice (required under Art. 65(5) of the Decree-Law, or voluntarily), Clauses 2, 3, 5, 7, 8 and 15 of Art. 59 (among them simplified tax invoices) and any clause a Minister's decision names do not apply. Art. 60(1)(e) requires the value on the tax invoice (after earlier credit notes), the correct value, the difference and the VAT on it in AED; Art. 60(8) disapplies that paragraph (e), and Clauses 2 and 3 of Art. 60, for a tax credit note issued as an Electronic Credit Note (Art. 70(4) of the Decree-Law, or voluntarily). A PDF credit note still needs them. Source: MoF consolidated Executive Regulation, https://tax.gov.ae/datafolder/Files/Legislation/2026/Law-No-8-of-2017-and-its-amendments--09-2026.pdf. PDF templates print these items (see CHANGELOG 2026-12-15, PDF templates: one editor).

**Update 2026-12-23 (business schema v86).** Re-checked at mof.gov.ae: dates unchanged (under AED 50m: provider by 31 Mar 2027, live by 1 Jul 2027), Guidelines V2.1 and PINT AE 1.0.5 still current. Ministerial Decision 269/2026 replaces Art. 4(1) of MD 243/2025: new exclusions are board members' duties, transactions carried out by a natural person who is not a Taxable Person (built: an unregistered seller with an Emirates ID or passport registration gets "Not needed"), and small imports through a VAT-registered agent. Built for ease of use: three-step setup, start date (`start_date`; `outbox/refresh.ts` lists earlier posted documents and never sends them), automatic check after a customer, item, tax code, unit, bank account or business detail is saved, sidebar count, no notes about optional codes. Next without a provider: sellers that are not VAT registered (needed by 1 Jul 2027).

**Update 2026-12-23 (business schema v88): more cases.** Foreign currency, exports and customers abroad, sellers not registered for VAT, part invoices of an order and the same Tax Group are built (practice mode only), with one module for the status words and one function per rule. Details, sources and what is left out on purpose: section 6.9.

**Provider model (researched 2026-12-23, owner decision).** Every customer uses e-invoicing through our subscription, with one accredited provider (ASP) that we contract and resell. There is no "enter your own provider key" screen, and sending stays manual until a real provider has been tested.

- *Dates* ([MD 244/2025 as amended by MD 66/2026](https://tax.gov.ae/Datafolder/Files/Pdf/2026/legislation/Ministerial%20Decision%20No.%20244%20of%202025%20on%20The%20Implementation%20of%20the%20Electronic%20Invoicing%20System%20-%20publishing%20-%2007%202026.pdf)): under AED 50m, appoint by 31 Mar 2027 and live by 1 Jul 2027; AED 50m or more, 30 Oct 2026 and 1 Jan 2027; government, 31 Mar 2027 and 1 Oct 2027.
- *Appointing*: only the business can, in EmaraTax (E-Invoicing → choose the provider → "Proceed to ASP" → confirm TIN and details), Guidelines V2.1 §13.2. The app can guide it, not do it, and the provider's own name shows there.
- *One provider per legal entity*, for sending and receiving ([FTA FAQ, 27 Nov 2026](https://tax.gov.ae/en/content/uae.einvoicing.aspx), Guidelines §6.1). A customer who already has another provider unlinks it in EmaraTax and links ours; the Peppol ID (0235 + TIN) stays. Until then they can use the app without e-invoicing.
- *Reselling*: Peppol's service provider agreement (cl. 9.2) allows the contract to go through an intermediary. No UAE text on resellers was found, so the provider must confirm in writing that terms accepted through us are enough, and how the 100 free exchanges a year (MD 168/2026, Art. 9) work.
- *Candidates on the [MoF list](https://mof.gov.ae/en/about-us/initiatives/einvoicing/einvoicing-accredited-service-providers-asps/)*: A-Cube and DocFlow take our PINT AE XML; Wafeq publishes prices (AED 89 a month or 890 a year per company, AED 0.20–0.35 a document) but takes its own JSON and is a competitor.
- *Next step*: free sandboxes at A-Cube and DocFlow, about five of our XML files sent from a script, then choose one and build the adapter with the provider account held by the platform and a link state per business. Missing in the code: credentials and link, receive and webhook methods in `providers/types.ts`, the platform account in the admin settings, a link state per business, the EmaraTax step in the setup, incoming e-invoices as draft bills, and a count per business. After a customer switches provider, a failed e-invoice that may have reached the old one must not be sent again automatically.

**How to use this plan.** This is a direction, not a set of hard rules. Before implementing any step, re-check the current code and the current spec, research how the step is best done for this app and its future, and choose the better approach if one is found. Where the implementation departs from this plan, update the plan and note why. The parts that are fixed are the recorded owner decisions in section 8 and the legal requirements of the spec; column names, file layout, step order and technical choices are proposals.

Items marked **[RESEARCH]** are not settled and must be investigated during the step that names them. Items marked **[DECISION]** need the owner's answer before that step starts (summary in section 8).

---

## 1. Verdict on the old module: rebuild, reuse selectively

Do not restore `src/modules/einvoicing` wholesale. It was a narrow prototype and its foundations conflict with the goal of one source of truth.

| Problem in the removed module | Consequence |
|---|---|
| Seller identity lived in `business_einvoice_settings` (legal name, address, city, emirate, country, registration id), synced from `business_profile` | Duplicate fields; the sync still runs today (`business-profile-service.ts:296`) and writes the emirate as "Dubai" instead of a code |
| Buyer data was read live from `customers` at prepare time | Editing a customer after posting changed the e-invoice; nothing was frozen |
| Hard-wired to PINT AE 1.0.4 file paths | Versions must be data (principle 7); 1.0.4 is still the current release (see 2) |
| Emirate code list had `AJ` | Spec value is `AJM` (rule ibr-128-ae) |
| Only VAT categories S and Z, AED only, all transaction flags rejected, discounts ignored | Exempt, out-of-scope, FX and discounted invoices could never be sent |
| Missing mandatory terms: payment means (IBT-081), gross price and base quantity (IBT-148/149), line amount in AED (BTAE-10), line VAT in AED (BTAE-08), registration id type (BTAE-15/16) | Output would fail the official validator on normal invoices |
| Units guessed from the free-text `inventory_items.unit_name` | Unmapped names blocked the invoice; non-item lines defaulted silently to C62 |
| Manual "prepare" then "submit" clicks, in-request, no retry | Not usable for a legal deadline (14 days; fines below) |
| Mock provider only; settings schema rejected `sandbox` and `production` | No path to a real ASP |

Worth carrying over as ideas (re-typed into the new structure, not restored as files):

- Version registry (`pint-ae/registry.ts`): one generator and validator per spec version, version stamped on every document.
- Official Schematron run locally through Saxon-JS, with hashes of the artefacts recorded.
- `einvoice_submissions` as an append-only attempt log; document UUID plus payload hash.
- `AspProvider` interface shape and the mock scenarios (accepted, provider rejected, exchange rejected, reporting rejected, transport error).
- `assertEInvoiceSourceEditable` as the guard concept.
- Inbound tables and their immutability triggers stay untouched until the inbound phase.

---

## 2. What PINT AE needs from us (target: 1.0.5; 1.0.4 until 2026-12-10)

> **Update (2026-12-10).** PINT AE **1.0.5** was released on 2026-11-17 ([release notes](https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/specialized-release-notes/); `https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/resources.zip`, sha256 `93197ec3…41fbb9`). The app generates 1.0.5 since business schema v70 (section 6.8). The earlier note here ("no 1.0.5 is published", 2026-11-28) was true then and is superseded. 1.0.4 (released 2026-06-02, sha256 `1e8b0bd5…e491f`) has no versioned URL; on 2026-12-10 the unversioned `…/poac/ae/pint-ae/resources.zip` still served it. The date from which receivers refuse 1.0.4 was reported to us as 2026-12-03; **confirmed (2026-12-16)** by OpenPeppol's [specification table](https://peppol.org/documentation/technical-documentation/post-award-documentation/), which shows 1.0.5 mandatory from 3 Dec 2026.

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
- **Endpoint is the TIN**, scheme `0235`: the first 10 digits of the TRN, except for a tax-group member, whose TIN is the first 10 digits of its own Corporate Tax TRN, not the group's (mandatory-field list V1.1, §2 Highlights); customers have their own `tin` (v79). Predefined buyer endpoints: `9900000097` deemed supply, `9900000098` buyer not on UAE e-invoicing, `9900000099` export to a buyer not on Peppol. These are reported to the FTA only, so the PDF still has to be sent.
- **Emirate codes**: `AUH, DXB, SHJ, UAQ, FUJ, AJM, RAK`.
- **VAT categories**: S (rate must be 5.00), Z, E (needs reason code DL8.46.1–4), O, AE (reverse charge; needs BTAE-09 nature code, buyer TRN and a GTIN per line), N (margin scheme).
- **Credit note reasons**: DL8.61.1.A–E and `VD` (volume discount; the only one that may omit the invoice reference).
- **Payment means**: 1, 10 cash, 20 cheque, 21 draft, 30 credit transfer, 49 direct debit, 54 credit card, 55 debit card, 68 online service.
- **Flag consequences**: free zone needs a beneficiary id; margin scheme forces category N; summary invoice needs an invoicing period; disclosed agent needs the principal's TRN; e-commerce and export need a deliver-to address (export: country not AE).
- **Arithmetic** (enforced by Schematron):
  - line net = quantity × (net price ÷ base quantity) + charges − allowances: 1.0.4 compared after floating-point rounding with no tolerance; 1.0.5 calculates with exact decimals and accepts ±0.02, as do the allowance/charge percentage checks ibr-131-ae and ibr-146-ae (Change 24). Our mapper is exact either way;
  - IBT-106 = Σ line net, IBT-110 = Σ category tax, IBT-112 = IBT-109 + IBT-110, all exact at 2 decimals;
  - category tax = category taxable × rate ÷ 100, ±0.02;
  - unit price and quantity decimals are unrestricted; exchange rate max 6 decimals.
- **Storage**: e-invoices and associated data must be kept for the Tax Procedures Law period (5 years; 15 for real estate records, VAT Executive Regulation Art. 71(2)), retrievable for the FTA.
- **Fines** (Cabinet Decision 173 of 2026, which replaces 106 of 2025; read 2026-12-29 at [mof.gov.ae](https://mof.gov.ae/wp-content/uploads/2026/10/Cabinet-Decision-No.-173-of-2026-On-the-Violations-and-Administrative-Penalties-Resulting-from-Violation-of-the-Legislation-Regulating-the-Electronic-Invoicing-System_En.pdf)): AED 5,000 at once and 5,000 a month for not being set up in time, at most 50,000 in 12 months; 100 for each e-invoice and each e-credit note not sent, at most 5,000 a month for each kind; 250 a day for not telling the provider about changed data, at most 5,000 a month.
- **Timing** (re-read 2026-12-16): MD 243/2025 Art. 6(5), as amended by Ministerial Decision 197/2026 (in force 1 Oct 2026), sets **14 business days** from the transaction, "subject to Clause 4"; Art. 6(4), not amended, has a VAT registrant issue and transmit e-invoices and e-credit notes "within the timeline prescribed by the VAT Law", which is **14 calendar days** for a tax invoice (VAT Decree-Law Art. 67(1)) and a tax credit note (Art. 62(2)). So a VAT-registered seller's 380/381 are due 14 calendar days after the date of supply and everything else (480/81, sellers not registered for VAT) 14 business days (`domain/deadline.ts`, v79). This is our reading of the texts; the MoF press release does not address it. MD 197/2026 also excludes transactions within a tax group for 24 months from 1 Jan 2027.
- **TRN** (ibr-132-ae): 15 digits, starts with 1, **ends with 03**, no checksum. The app keeps its Luhn check as a heuristic only; `meetsPintAeTrnRule()` is the e-invoicing rule. Endpoint = the TIN (first 10 digits of the TRN, or the customer's own TIN, see above).
- **Item type** (BTAE-13) is `CommodityClassification/CommodityCode`; an HS code (`ItemClassificationCode listID="HS"`, length not enforced: ibr-187-ae is `true()`) is optional ("HSN codes are currently optional", [MoF Guidelines V2.1](https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoicing-Guidelines_En.pdf) §12.2 no. 28). Only sending the kind "goods" or "both" asks for one (ibr-184-ae, ibr-186-ae), so for goods without a code neither is sent. Reverse-charge goods would still need their kind (ibr-166-ae); those sales can't be made here yet.
- **Price** (ibr-126-ae): every line needs IBT-148 gross price and IBT-149 base quantity, i.e. a price `AllowanceCharge` with `BaseAmount`, even when the price discount is 0.
- **Tax invoice content** (ibr-151-ae): a 380/381 document may not consist of E/O lines only.
- **Code list quirk**: the 1.0.4 `Aligned-TaxCategoryCodes.gc` spelt the margin-scheme code with a Greek capital Nu (fixed to Latin N in 1.0.5, Change 4); `generate-codelists.mjs` still normalises it.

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
- New `src/modules/einvoicing/domain/codelists/` holding emirates, units, VAT categories, exemption reasons, credit note reasons, payment means, registration types — generated from the genericode files in the 1.0.4 `resources.zip`, with the zip hash recorded.
- Units, items and tax-code changes from 4.3.
- Replace the three hard-coded emirate arrays (for example `sales/invoices/new/page.tsx:104`) with the shared mapping.

### 0.3 Document model additions
- Line unit and credit-note line item (4.3), payment means and credit note reason on the forms (4.4).
- Item name rule for lines without an inventory item: IBT-153 = first line of the description, IBT-154 = full description. **[RESEARCH]** confirm against the validator that identical name and description pass.

### 0.4 Lifecycle hardening
These are needed regardless of e-invoicing and are the largest behavioural change.

- **Mutability guard.** Add `assertSourceMutable(sqlite, sourceType, sourceId, change)` next to the VAT lock asserts (`tax/tax-lock-service.ts`) and call it from every writer of posted sales documents: `updateInvoice`, `voidInvoice`, `batchVoidInvoices`, `saveCreditNote`, `voidCreditNote`, `recodeSelectedLines`. In Phase 0 it always passes; Phase 1 plugs the e-invoice status in. `change` distinguishes fiscal changes from internal ones (account, project) so Find & Recode can still re-code accounts on a submitted invoice.
- Extend `scripts/check-permissions.mjs` (or add a sibling check) so a new writer of these tables without the guard fails CI.
- **Cancel by credit note.** A full credit note with reason DL8.61.1.A takes the place of a void for locked invoices. Since 2026-12-28 this is part of **Cancel or correct**, the one action on a posted invoice (`cancel-or-correct.ts`), which also makes the corrected copy.
- **Credit note amendments** rewrite the journal in place while invoices use the supersede pattern (`posting-amendment-service.ts`). Align credit notes to supersede.
- **Posted amendments bypass approval** (`invoice-service.ts:1089`). Decide and fix.
- **Find & Recode bugs**: base totals written equal to foreign amounts (`find-and-recode-service.ts:575`), tax recode ignores tax-inclusive documents, no check against allocated amount.
- **`batchVoidInvoices` hard-deletes drafts** silently; make it explicit.
- **Numbering [DECISION]**: numbers are allocated at draft creation, so deleted drafts leave gaps, and an admin can lower the counter. Recommended: allocate at posting for sales invoices and credit notes, show drafts as "Draft", and forbid lowering the counter below the highest issued number. **[RESEARCH]** whether FTA guidance requires gap-free sequences or only uniqueness.

### 0.5 Calculation conformance
- **Spike first**: build a throwaway generator for totals only and run 200+ generated invoices (many lines, mixed rates, discounts, tax-inclusive, FX) through the 1.0.4 Schematron.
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
- **Validator runtime.** Re-add `saxon-js` and compile the 1.0.4 Schematron to SEF with `xslt3`. **[RESEARCH]**: transform time and memory per invoice (run inside the existing worker-thread pool if slow); licence terms of saxon-js and of the Peppol artefacts for redistribution; whether `phive-rules` (Java) is useful as a second opinion in CI only.

### 0.7 Remove leftovers
- Demo e-invoice seed rows (`core/db/seed.ts:225–271`), dropped columns from 4.1–4.3, the profile sync, hidden form defaults that round-trip empty strings.

### 5.8 Phase 0 implementation record (2026-11-28)

What was built, and where it departs from the steps above.

| Step | Implemented | Notes / departures |
|---|---|---|
| 0.1 | Migration v44; shared party schema and form sections; snapshot helper; posted-invoice customer switch takes the new snapshot | TRN conflicts kept the form-visible `tax_reference`; every discarded value is in `data_migration_log`. The business-profile emirate still seeds the default VAT supply emirate (a tested feature); only the TRN sync was removed. Supplier `address`/`registered_address` became structured columns like customers. |
| 0.2 | Code lists generated from the 1.0.4 zip (`scripts/einvoicing/generate-codelists.mjs`); emirate slug/code/label module; v45 units with UN/ECE code and a default unit (`ea`/C62), `inventory_items.unit_id`, item type, HS code, tax-code exemption reason | Unknown unit spellings become units flagged "needs code"; a unit cannot be activated without a code. |
| 0.3 | v45 line `unit_id` (sales invoice and credit note lines) and credit-note `item_id`; v46 IBAN and invoice payment means; credit-note reason code on the form | The line unit is derived (item unit, else the default unit) rather than chosen per line, following "derive, don't ask". `unit_id` on quote, order and purchase lines is deferred until a document that needs it is e-invoiced. Identical item name and description pass the validator (spike). |
| 0.4 | `assertSourceMutable` + `scripts/check-source-mutability.mjs` (CI via `check:permissions`); cancelling with a full credit note (DL8.61.1.A; now through *Cancel or correct*); credit-note amendments supersede; D6; Find & Recode fixes; batch void no longer deletes drafts; D1 numbering (v47) | D1 shape: `invoice_number` / `credit_note_number` stay NOT NULL and hold the draft reference while a draft (so every list, search and PDF keeps working); posting replaces it with the fiscal number; `draft_number` keeps the draft reference. Existing drafts keep their number. D6: a posted change to total/VAT is refused for users who would need approval (a posted document cannot go back to "pending approval"); approvers can make it. Numbering research: MoF documents require a unique number; "sequential" comes from VAT Executive Regulation Art. 59; no explicit gap-free rule was found, and D1 removes draft gaps anyway. |
| 0.5 | Spike `scripts/einvoicing/spike-calculation.ts` (results below); quantity helper `storedQuantityToDecimal` | Tax-inclusive lines are emitted tax-exclusive with a derived net price (12 decimals) and the discount converted to an allowance; this passes. Reverse-charge sales lines (`total ≠ subtotal + tax`) remain out of scope until AE support. |
| 0.6 | v48: `einvoice_documents` rebuilt with the 4.5 statuses plus `Held`, outbox columns, triggers for immutability and append-only attempts; `background_jobs` + runner (`src/core/jobs`); restore sanitiser; permission module `einvoicing` (view, submit, configure); saxon-js validator | Validator artefacts are **not committed**: OpenPeppol states the documents may not be redistributed without consent and the zip carries no licence. `scripts/einvoicing/fetch-pint-artefacts.mjs` downloads, verifies hashes and compiles SEF into a gitignored folder; the validator test skips when they are absent. saxon-js/xslt3 2.7.0 licence permits binary redistribution inside an application. Validation costs 90–330 ms and ~440 MB RSS per process, so Phase 1 runs it in the worker pool. Nav and settings entries arrive with the Phase 1 pages. `Held` is the state of documents in a restored copy. |
| 0.7 | Duplicated columns and the profile→e-invoice sync removed; hidden empty form fields gone | The seed's DEMO-EINVOICE invoice/credit note are ordinary documents and were kept. |

**Calculation spike (250 invoices, official 1.0.4 Schematron, 2026-11-28):**

| Strategy | Failing | Rule |
|---|---|---|
| A. VAT rounded per line and summed (calculation version 1, the app before D3) | 11/250 (1-5 lines 0/156, 6-25 lines 1/59, 26-100 lines 10/35) | aligned-ibrp-s-09 (S category tolerance ±0.02) |
| B. VAT per category and rate, allocated to lines (calculation version 2, chosen) | 0/250 | — |

Largest observed gap between summed line VAT and taxable × rate: 7.15 fils. Strategy B changes the total VAT of about 100 of the 250 invoices by a fil or two.

**D3 implementation (migration v49).** `calculation_version` on sales invoices, sales credit notes, purchase invoices and debit notes: existing documents were set to 1 (VAT rounded per line) and keep it when amended; new documents and drafts on their next save use 2 (VAT computed once per VAT category and rate on the summed amounts, allocated to lines by largest remainder; tax-inclusive groups keep their gross). Quotes and orders have no ledger effect and always use the current method. The rule lives in `accounting/calculations/category-vat.ts` and is shared by the server calculator and the form previews (parity test). Find & Recode re-allocates version-2 documents. Re-running the spike with the app's own calculator: version 1 fails 11/250, version 2 fails 0/250.

**Applied across modules (2026-11-28, migration v50).** At the owner's request, the Phase 0 quality changes that are not e-invoicing-specific now apply app-wide: numbering at posting also for purchase invoices, debit notes, receipts and supplier payments (quotes, orders and stock documents keep numbering at creation); debit-note amendments supersede; D6 and the batch-void fix also cover purchase invoices; every document line stores its unit and PDFs show it; edit forms preview older posted documents with their stored calculation version. E-invoicing-specific pieces stay sales-only: the source-mutability guard, the credit note reason code and payment means. Locking supplier bills and a supplier snapshot belong to Phase 3 (inbound).

### 5.9 User-visible changes and verification checklist (Phase 0)

Phase 0 shows no e-invoicing feature yet, but it changes everyday screens. Check these after each deployment of this work (verified by the owner on the dev server, 2026-11-28; all items re-run on 2026-11-29 against the production image on a copy of production data, all passing; the defects found alongside are fixed in schema v51–v52, see the [CHANGELOG](CHANGELOG.md)).

**Settings**
- [ ] *Business profile*: country is a picker; the emirate is a picker when the country is the UAE (free text otherwise). The TRN field edits the single TRN stored in tax settings (the same value shows in *Tax settings*).
- [ ] *Numbering*: draft series appear next to each posting-numbered document (sales invoice, credit note, purchase invoice, debit note, receipt, supplier payment). Lowering a "next number" to or below an issued number is refused; a draft prefix equal to its document prefix is refused; two document types with the same prefix are refused (delivery notes use `DEL-`).
- [ ] *Units of Measure*: each unit has an e-invoice (UN/ECE) code picker shown while e-invoicing is on, and optional (sent as C62 without one); one unit is the default (`ea`); a used or default unit cannot be deleted.
- [ ] *Tax codes*: exempt codes offer an exemption reason (DL8.46.x).
- [ ] *Bank accounts*: IBAN field, validated (UAE: AE + 21 digits).
- [ ] *Users & permissions*: the new module "E-Invoicing" with View / Submit / Configure appears in permission editing.

**Customers and suppliers**
- [ ] Forms: TRN (validated for the UAE, free text for foreign tax ids), legal name, structured address (lines, city, country, emirate, postal code), delivery address shown only when different, collapsible *E-invoicing* section (registration number/type/authority, electronic address with "auto from TRN" and quick choices, buyer reference and customer type for customers).
- [ ] Detail pages show the formatted address and TRN; statements and PDFs print the structured address.

**Items**
- [ ] Unit is a picker from Units of Measure; item type (goods/services/both) and HS code in an *E-invoicing* section.

**Documents (all modules)**
- [ ] Draft numbers: saving a draft (or submitting for approval) gives `DRAFT-…`; posting gives the next real number; deleting a draft leaves no gap. Applies to sales invoices, credit notes, purchase invoices, debit notes, receipts and supplier payments. Quotes, orders, delivery notes and goods receipts are unchanged.
- [ ] VAT: new documents compute VAT per tax rate (e.g. 30 lines of 0.10 at 5% = 0.15 VAT); form totals equal saved totals; editing a document posted before the change keeps its old per-line VAT.
- [ ] Line units: every document's PDF shows the unit after the quantity ("2 pcs"); free-text lines show `ea`.
- [ ] Sales invoice form: *Payment method* and *Pay into* (bank account with IBAN).
- [ ] Credit note form: *Credit reason code* (DL8.61.1.A–E, VD); creating a credit note from an invoice carries the items.
- [ ] Posted sales invoice: More → *Cancel or correct* → *Cancel it*, the customer has it: *Yes* → *Issue credit note* issues and posts a full credit note (reason DL8.61.1.A).
- [ ] Editing a posted credit note or debit note: the journal keeps one entry with the new amounts, and the History of the note shows the version before.
- [ ] A user who needs approval cannot change the total or VAT of a posted sales or purchase invoice; an approver can.
- [ ] Batch void (sales and purchase invoices) voids only posted documents and leaves drafts untouched.
- [ ] Find & Recode (tax code): foreign-currency documents keep correct base totals; tax-inclusive documents keep their gross; a change that would drop a total below the paid amount is refused; the entry is overwritten and the History shows the version before.
- [ ] Receipts and supplier payments: the journal reads "Customer Receipt REC-…" / "Supplier Payment PAY-…" (never "undefined") and the customer or supplier statement lists them.
- [ ] PDFs of quotes, credit notes and purchase documents keep their own title when only the sales invoice has a custom template.

**Data and operations**
- [ ] After migration, `data_migration_log` lists any value the identity migration discarded (for example a supplier TRN that differed between the two old columns); review them with the business.
- [ ] Restoring a backup creates a business with e-invoicing disabled and an activity-log note (with a warning if the TRN is used by another business).

**Phase 0 exit criteria**
- No fact from section 4 is stored in two places; schema verification (`db:verify-schema`) and all test suites pass.
- A copy of a real business database migrates with no data loss (before/after report of party and item fields).
- The guard is called from every posted-sales-document writer and the CI check proves it.
- The calculation spike report exists and the VAT rounding decision is recorded.

---

## 6. Phase 1 — e-invoicing core, mock provider only

Revised 2026-11-28 after Phase 0. Target: **PINT AE 1.0.4**. Phase 1 builds on what Phase 0 left in place; it adds no new master data except where noted.

Scope in: sales invoices and sales credit notes; type codes 380/381 (480/81 for out-of-scope documents); categories S, Z, E, O; AED only (D5); line discounts; standard transactions (`00000000`); buyers on Peppol (endpoint from TRN), buyers not on e-invoicing (`9900000098`) and B2C exclusion (`einvoice_party_kind = consumer`); submission mode `manual` by default (D2), `auto_on_post` optional.
Scope out (clear "not supported yet" readiness message; the canonical model already carries the fields): foreign currency, transaction flags, reverse charge (AE) and margin scheme (N), exports and deemed supply endpoints `…97`/`…99`, self-billing, document-level allowances and charges, inbound, a real ASP.

### 6.0 What Phase 0 already provides

| Need | Where it is now |
|---|---|
| Seller identity | `business_profile` (name, address, emirate slug, registration number) + `business_tax_settings.trn`; e-invoice-only fields in `business_einvoice_settings` (`legal_registration_type/authority`, `default_payment_means_code`, `default_payment_bank_account_id`, `submission_mode`, `asp_*`, `endpoint_identifier` override) read by `einvoicing/settings-service.ts` |
| Buyer identity | `customers`: `legal_name`, `trn`, structured address, `country_subdivision` (emirate slug), `legal_registration_*`, `electronic_address(_scheme)`, `buyer_reference`, `einvoice_party_kind` |
| Frozen party snapshot | `sales_invoices` / `sales_credit_notes` `seller_*` / `customer_*` columns (text) via `shared/document-party-snapshot.ts`; Phase 1 adds the structured snapshot in `canonical_json` |
| Code lists and mappings | `einvoicing/domain/codelists` (generated from the 1.0.4 zip; emirate slug ↔ `DXB`; `pintVatCategory()`; `endpointFromTrn()`; registration types; payment means; credit reasons; exemption reasons; UN/ECE units) |
| Lines | `unit_id` (→ `units_of_measure.unece_code`), `item_id` (→ `item_type`, `hs_code`), tax code (→ `vat_category`, `exemption_reason_code`), quantity via `storedQuantityToDecimal()` |
| Payment | `sales_invoices.payment_means_code`, `payment_bank_account_id` → `bank_accounts.iban` |
| Credit notes | `einvoice_reason_code`, `source_invoice_id`; *Cancel or correct* (DL8.61.1.A) |
| Amounts | Calculation version 2: category VAT equals taxable × rate exactly (D3); tax-inclusive lines emitted tax-exclusive with a derived net price (proven in the spike) |
| Numbers | Fiscal number allocated at posting (D1); drafts never reach e-invoicing |
| Document table | `einvoice_documents` with statuses `NotApplicable · NeedsData · Ready · Queued · Submitting · Submitted · Accepted · Rejected · Failed · Held`, outbox columns, DB immutability triggers; `einvoice_submissions` append-only |
| Lock seam | `assertSourceMutable()` called by every writer (CI-enforced); `einvoicing/guard.ts` returns null today |
| Queue | `background_jobs` + `src/core/jobs` runner (lease, backoff, dead letter), started from `instrumentation.ts` |
| Validator | `pint-ae/v1.0.4/validator.ts` (saxon-js); artefacts fetched by `scripts/einvoicing/fetch-pint-artefacts.mjs` |
| Restore safety | `restore-sanitizer.ts` disables the provider and holds unsent documents in a restored copy |
| Permissions | module `einvoicing`: `view`, `submit`, `configure` |

### 6.1 Module layout

```
src/modules/einvoicing/
  domain/           code lists, canonical model, flags, deadline, quantity
  readiness/        party, item, document checks (pure; shared by forms, posting and the register)
  mapping/          posted source → canonical snapshot (parties, applicability)
  pint-ae/          registry; v1.0.4/ xml generator, validator, artefacts-path, artefacts (fetched, gitignored)
  providers/        AspProvider interface, mock provider, registry
  outbox/           document-service (snapshot + statuses), processor (job handlers), validation, jobs
  einvoice-service.ts  user actions and read models (panel, register, settings overview)
  actions.ts        server actions
  guard.ts          e-invoice status → assertSourceMutable
  restore-sanitizer.ts
  settings-service.ts reader + writer (environment rules)
  ui/               settings form, status badge, document panel, register actions, readiness hints
```
As built (2026-11-29); see 6.6.

### 6.2 Steps

1. **Canonical model** (`domain/canonical.ts`): seller, buyer (with registration type/authority, endpoint), payment (means, IBAN), totals, VAT breakdown, lines (unit code, item type, HS, exemption reason, allowance), credit-note reference and reason, FX block (unused in Phase 1). Versioned (`canonicalVersion`) and JSON-serialisable. Amounts as decimal strings, never floats.
2. **Readiness rules** (`readiness/`): stable rule ids and field paths, e.g. seller TRN meets ibr-132-ae (`meetsPintAeTrnRule`), seller registration type, emirate present for AE addresses, buyer TRN or a predefined endpoint, a unit without a UN/ECE code is sent as C62, goods without an HS code go out without their kind, exempt tax codes have an exemption reason, credit note has a reason, payment means 30 has an IBAN, AED only, invoice not only E/O lines (otherwise 480/81). Surfaced as warnings on the customer, item, tax-code and invoice forms and as `NeedsData` at posting.
3. **Mapper** (`mapping/`), run inside the posting transaction of invoices and credit notes: creates or replaces the `einvoice_documents` row with `canonical_json` and status `NotApplicable` (disabled, consumer, out of Phase 1 scope — with `not_applicable_reason`), `NeedsData` or `Ready`. It reads master data once, at posting; XML is built only from the snapshot. A mapper failure is caught and recorded; it never rolls back posting. Amendments of a document that is still `Ready`/`NeedsData` rebuild the snapshot. Line ids are `position` + 1. Item name rule: item name, else the first line of the description.
4. **XML generator 1.0.4** (`pint-ae/v1.0.4/xml-generator.ts`) for Invoice and CreditNote from the canonical model. Rules learnt in the spike: price `AllowanceCharge` with `BaseAmount` on every line (ibr-126-ae); `CommodityCode` for BTAE-13 and `ItemClassificationCode listID="HS"`; BTAE-10 is the line amount *including* VAT; E lines carry no line VAT; discounts as line allowances (reason 95); tax-inclusive lines emitted tax-exclusive. Golden tests against the official example XMLs (local, from the fetched zip) and committed fixtures we build ourselves.
5. **Validation**: run the validator in the worker pool (`src/core/workers`; 90–330 ms and ~440 MB per process), store the result in `validation_json`; fatal issues → `NeedsData` with the rule ids mapped to readiness messages.
6. **State machine and outbox** (`outbox/`): `Ready → Queued → Submitting → Submitted → Accepted | Rejected`, `Failed` with the queue's backoff and dead letter. Job kinds `einvoice.submit` and `einvoice.poll` on `background_jobs` (dedupe key = document id). Idempotency key = UUID + payload hash. One `einvoice_submissions` row per attempt. `Submitting` is entered inside the job's lease, so a crash leaves a reclaimable job, never a double send.
7. **Mock provider** (`providers/mock`) with scenarios: accepted, provider rejected, exchange rejected, reporting rejected, transport error, delayed acceptance (exercises polling).
8. **Guard activation** (`guard.ts`): `Queued`, `Submitting`, `Submitted`, `Accepted` and `Failed` block `fiscal`, `void` and `delete`; `internal` (accounts, projects) stays allowed; the error says "Use Cancel or correct on the invoice." `Rejected`: editable only for validation rejections before reporting (see 9, rejection semantics).
9. **UI**: Settings › E-invoicing page (`configure`): enable, environment (`mock` only in Phase 1), submission mode, seller registration type/authority, default payment means and bank account, endpoint override; nav entry and settings registry (`view`). Status badge and panel on invoice and credit-note pages (snapshot, validation issues, attempts, XML download, submit/retry with `submit`). Register page with filters for `NeedsData`, `Rejected`, `Failed`, `Held`. Readiness warnings on the party, item and tax-code forms.
10. **Environment rules**: every document records its `environment`. Leaving `mock`/`sandbox` resets non-production documents to `Ready` and keeps the attempt log; production statuses are never reset. `Held` documents (restored copies) need an explicit release by a `configure` user.
11. **Activity log** entries for queue, submit, accept, reject, retry, reset and release.
12. **Deadline tracking**: show the due date per document and flag overdue documents in the register. *(Revised 2026-12-16: 14 **calendar** days from the date of supply for a VAT-registered seller's tax invoices and tax credit notes, 14 business days otherwise; see 2.2 Timing.)*

### 6.3 Tests
- Unit: canonical mapping, code-list conversions, flag string, endpoint derivation, readiness rules, state transitions.
- Golden files: canonical JSON → XML for each supported scenario, validated by the official Schematron (skipped where artefacts are not fetched; see 6.5).
- Property test: random invoices through calculator → mapper → generator → validator (extends `scripts/einvoicing/spike-calculation.ts`).
- Integration: post → snapshot → queue → mock accept; reject; transport failure and retry; edit blocked after submit (service guard and DB trigger); restore does not resubmit; customer edit after posting does not change the XML; amendment while `Ready` rebuilds the snapshot.
- E2E: readiness warning → fix → submit → accepted badge.

### 6.4 Exit criteria
- Every supported scenario produces XML with zero fatal Schematron failures on 1.0.4.
- No path can modify a `Submitted` or `Accepted` document (service guard and DB trigger both tested).
- Killing the server mid-submission and restarting neither loses nor double-sends a document.
- Switching `mock → sandbox` needs only settings and a provider adapter, no schema change.

### 6.5 Open items carried into Phase 1

| Item | Needed by | Note |
|---|---|---|
| Peppol artefact redistribution | step 5, CI | **Decided for Phase 1:** fetched (hash-verified) during the image build and in CI; still ask OpenPeppol before shipping them inside a distributed product. |
| Rejection semantics | steps 6, 8 | **Default implemented (6.6):** provider-stage rejection editable, exchange/reporting locked. Confirm with the ASP in Phase 2. |
| Out-of-scope documents (480/81) | steps 2, 4 | **Implemented:** all-E/O documents use 480/81. Non-VAT-registered businesses: still open (not supported yet). |
| B2C evidence | step 3 | **Phase 1:** the customer type is enough; revisit if users need a per-invoice override. |
| MD 197/2026 system-failure duties | step 12 | **Closed (2026-12-10):** MD 197/2026 removes the definition of system failure and repeals Article 12 of MD 243/2025, so there is no duty to report a system or ASP outage to the FTA ([MD 197/2026](https://mof.gov.ae/wp-content/uploads/2026/10/Ministerial-Decision-No.-197-of-2026-–-Amending-Certain-Provisions-of-Ministerial-Decision-No.-243-of-2025-on-the-Electronic-Invoicing-System_En.pdf); [MoF news](https://mof.gov.ae/en/news/ministry-of-finance-amends-electronic-invoicing-regulations-to-ease-the-burden-on-businesses/)). Nothing to build. |
| Line unit override | step 9 | Every line takes the item's unit or the default (all document types since v50); add a per-line choice only if users need it. |
| Item type of free-text lines | Phase 2 | BTAE-13 is not required by the 1.0.4 or 1.0.5 Schematron. **Answered 2026-12-16:** the mandatory-field list V1.1 (28 Oct 2026) does not list it for tax or commercial invoices, and Guidelines V2.1 (§12, note 6) says goods and services "can be differentiated" by it. Phase 1 omits it for lines without an item (warning only). |
| Public holidays in the deadline | Phase 2 | The 14-business-day date (480/81) counts Mon–Fri only. The 14-calendar-day date (380/381, v79) is not moved off weekends or holidays. |

### 6.6 Phase 1 implementation record (2026-11-29)

Built on `feat/einvoicing-phase-1`; one migration, **v53** (`einvoicing_phase1_outbox_and_source_locks`). Production holds only test data at this point (owner, 2026-11-29), so no data-preservation step is needed for this release; the normal backup still runs.

| Step | Implemented | Notes / departures |
|---|---|---|
| 1 Canonical model | `domain/canonical.ts` (`CANONICAL_VERSION = 1`), `domain/flags.ts`, `domain/deadline.ts` | Amounts are 2-decimal strings, net prices up to 12 decimals. Carries the FX block and transaction flags unused. |
| 2 Readiness | `readiness/rules.ts`: stable rule ids, field paths and the official rule each pre-empts | Same functions run on the customer and item forms (live), in the invoice form (customer warning via a server action), at posting and in the register. **Departure:** services need a **service accounting code** (BTAE-17, scheme SAC; rules ibr-185/186-ae), which Phase 0 did not have: v53 adds `inventory_items.service_accounting_code` and the item form field. Free-text lines (no item) emit no item type; that is a warning, not a blocker (the validator does not require BTAE-13; see 6.5). |
| 3 Mapper | `mapping/build-canonical.ts`, `mapping/parties.ts`, `mapping/applicability.ts`; `outbox/document-service.ts#recordEInvoiceAtPosting` | Runs in a savepoint inside the posting transaction of invoices, credit notes, their amendments, tax recodes (Find & Recode) and voids; a failure is stored as `NeedsData` with `BUILD_ERROR`, never thrown. **No row is created while e-invoicing is off** (documents posted before enabling get a "Prepare e-invoice" action). Master-data edits never rebuild a snapshot by themselves; **Re-check** (per document or all `NeedsData` in the register) rebuilds unsent documents from current data. The UUID is kept across rebuilds. Type code 480/81 when every line is E or O (ibr-151-ae). |
| 4 XML 1.0.4 | `pint-ae/v1.0.4/xml-generator.ts`, `pint-ae/registry.ts` | Output passes the official Schematron **and** the OASIS UBL 2.1 XSD (element order; checked with `xmllint` when `ERP_UBL_XSD_DIR` is set). Buyers on `9900000098` without a TRN are identified by their registration number in `PartyIdentification` (ibr-135-ae). *Superseded by v79: by their TIN, scheme 0235 (Guidelines V2.1 §18.2.1).* |
| 5 Validation | `outbox/validation.ts` + worker entry `src/core/workers/einvoice.worker.ts` | A `einvoice.validate` job validates each new payload in the worker right after posting, so failures show before submission; submission re-validates if the payload changed. Fatal rules → `NeedsData`. **Saxon-JS cannot be bundled** (compiled stylesheets refer to its internal names, which esbuild renames): it is external in the worker bundle and resolved from the standalone `node_modules`. Validator missing: the mock still accepts (recorded as "unavailable"); sandbox/production will refuse. |
| 6 Outbox | `outbox/processor.ts` (`einvoice.validate`, `einvoice.submit`, `einvoice.poll`), `outbox/jobs.ts` | Dedupe key = document id; idempotency key = `uuid:payload_hash`; one `einvoice_submissions` row per attempt written **before** the provider call (a crash leaves an attempt with no response and the job is reclaimed after its lease). Transport errors → `Failed` with the queue's backoff; after the last attempt the document stays `Failed` for a manual retry. The runner's state moved to `globalThis` (Next.js loads modules once per bundle, so a job noted by a server action never reached the timer) and claims only kinds it has handlers for; server actions kick it so queued work starts at once. |
| 7 Mock provider | `providers/mock.ts`, `providers/registry.ts`, `providers/types.ts` | Scenarios: accepted, delayed acceptance, provider/exchange/reporting rejected, transport error, and **flaky** (first response lost, retry accepted). What it received is kept in `einvoice_mock_transmissions` so a resend gets the original outcome. The scenario is a setting (`asp_config_json.mockScenario`). |
| 8 Guard | `guard.ts` + v53 triggers | Queued/Submitting/Submitted/Accepted/Failed/Held block `fiscal`, `void`, `delete` (Queued does not while the platform admin has the account's e-invoicing module switched off: the change first cancels the queued submission, as *Cancel* does; added 2026-12-16); `internal` stays allowed; `Rejected` blocks unless `rejection_stage = 'provider'`. v53 also adds **database triggers on `sales_invoices`, `sales_credit_notes` and their lines** that refuse fiscal updates, inserts and deletes while the e-invoice is Submitting/Submitted/Accepted (account and project columns stay editable), and freezes the payload while Submitting. Edit/Void buttons are hidden when locked. |
| 9 UI | Settings › E-invoicing; **E-Invoicing** register (Sales nav); **E-invoice tab** on invoice and credit-note pages; E-invoice column on the invoice and credit-note lists; XML download route; readiness on customer, item, tax-code and invoice forms | Reworked on 2026-11-30 after the owner's first test (the panel above the document made the page long and showed too much): see *UI rework* below. The tab refreshes itself while a document is in flight. |
| 10 Environments | `settings-service.ts#resetDocumentsForEnvironmentChange` | Leaving mock/sandbox resets that environment's sent documents to Ready and cancels their jobs; the attempt log is kept. A trigger makes a production acceptance final. Held documents are released by a `configure` user. |
| 11 Activity log | `logEInvoiceActivity` | Entries on the source document (`einvoice_built`, `_queued`, `_submitted`, `_accepted`, `_rejected`, `_failed`, `_retried`, `_cancelled`, `_released`, `_rechecked`, `_validation_failed`, and since v79 `_not_sent`); background entries are by "E-invoicing". |
| 12 Deadline | `report_due_date` = 14 business days (Mon–Fri) from the VAT point date. *Since v79: 14 calendar days for a VAT-registered seller's 380/381 (2.2 Timing); the migration recomputed every open document (OPEN_STATUSES, sent but not accepted included); accepted ones kept theirs.* | Public holidays are not modelled, so the business-day date is conservative. Overdue documents are flagged in the panel and register. |

**Decisions taken in Phase 1 (proposals; the owner may revise):**
- **Rejection semantics (6.5):** only a provider-stage (validation) rejection leaves the document editable and resendable under the same number; exchange and reporting rejections lock it, cannot be sent again (service check, since 2026-11-30) and need a credit note, which the tab offers. Resending an unchanged file returns the provider's earlier answer (same idempotency key), so the user corrects the document and clicks Check again first. To be confirmed against the chosen ASP in Phase 2.
- **Out-of-scope documents (6.5):** 480/81 is used when every line is exempt or out of scope (a 380/381 may not consist only of E/O lines, ibr-151-ae); such documents need the buyer's registration number (ibr-136-ae). Businesses that are not VAT registered are "not supported yet".
- **B2C (6.5):** `einvoice_party_kind = consumer` is enough for Phase 1; no per-invoice override.
- **Unsupported scope** (foreign currency, transaction flags, reverse charge, exports and predefined endpoints `…97`/`…99`) gives `NotApplicable` with a reason starting "Not supported yet", listed in the register.
- **Artefacts (6.5):** fetched and hash-verified during the Docker image build into `/app/pint-artefacts` (`ERP_PINT_ARTEFACTS_DIR`), and in CI before the tests; never committed. Since 2026-12-10 (6.8) a missing or mismatching current release **fails** the image build and the CI job.

**UI rework (2026-11-30)**, after the owner's first dev-server test:
- The e-invoice moved from a panel above the document into an **E-invoice tab** next to *Document View* and *Operational & Ledger* (generic `extraTabs` on `DocumentViewLayout`; the open tab is kept in `?tab=`). The header shows a small "E-invoice: <status>" badge that opens the tab, and a one-line notice only when the user has to act (missing data, rejected, retries used up, on hold, overdue).
- The tab shows, in order: a status card (plain-language headline, what it means, the one or two actions that apply, a Prepare → Check → Send → Result tracker, type, report-by date with "in N days", accepted date, provider reference); **What to fix**, grouped by the record to change with one *Edit customer / Edit item / Open settings* button each (official rule ids moved to a tooltip); a problem card for rejections and failures (with *Create credit note* after a post-transmission rejection); the sending history; and a collapsed *Technical details* section (UUID, specification, provider, official check, **Download XML**). The XML stays available there for accountants, auditors and support; end users no longer see it by default.
- Button wording: *Send e-invoice*, *Send again*, *Check again*, *Cancel sending*, *Retry now*; register bulk actions *Send N ready* / *Check N again*.
- Lists: an **E-invoice** column on sales invoices and credit notes (only once e-invoicing is enabled or has been used, and only for users with E-Invoicing View); the badge opens the tab. The list's Edit action is hidden while an e-invoice locks the document.
- Register: seven grouped filters (Open, Needs attention, Ready to send, In progress, Accepted, Not applicable, All) instead of twelve; single-status links still work. "Test mode" banner for the mock provider; report-by shows "in N days".
- Amended invoices (sales and purchase): the "Amended N× · earlier postings …" line left the header; an "Amended N×" badge opens the ledger tab, which lists the earlier postings in a *Posting history* table.

**Tests:** `tests/accounting/einvoicing-phase1.test.ts` (25: golden file, scenarios S/Z/E/O, discounts, tax-inclusive, 40 lines, 480, VAT point, card payment, 381/81/cancellation; readiness; not applicable; predefined endpoint; validation job; submit/accept and the service + DB locks; customer edit vs. amendment; void; polling; each rejection; transport errors, backoff, exhaustion and manual retry; crash mid-submission; auto-on-post; environment reset; held/release; register and grouped filters; list statuses; user mistakes such as double send, wrong-state actions, consumer switch, drafts and switched-off e-invoicing; permissions), `tests/accounting/einvoicing-property.test.ts` (random invoices and credit notes through the posting path; 150 passed locally, 30 in CI), `tests/unit/einvoicing-domain.test.ts` (deadline, flags, endpoint, pricing, readiness ids, canonical round-trip, golden XML `tests/unit/fixtures/einvoicing/golden-invoice-1.0.4.xml`, guard), `tests/e2e/einvoicing.spec.ts` (three scenarios through the tab: not prepared → Needs data → fix the customer → Check again → provider rejection → correct → Accepted, list column; credit note missing its reason code → reporting rejection locks it with no resend; transport error → in progress; register filters; a junk `?tab=`, an amendment's posting history, phone width, and a Sales-view-only user who sees no e-invoice data; `EINVOICE_SHOTS=<dir>` saves screenshots of every state, including dark theme and phone width).

### 6.7 Verification checklist (Phase 1, for the dev-server test)

**Setup**
- [ ] Business profile has a registration (trade licence) number and a UAE address with emirate; VAT settings mark the business VAT registered with a valid TRN (15 digits, starts 1, ends 03).
- [ ] *Settings › E-invoicing*: enable, environment **Mock**, registration type and authority, default payment method (and a bank account with IBAN for credit transfer). The "Your business on e-invoices" card shows **Ready**; the validator shows "installed" on a server where the artefacts were fetched.
- [ ] *Users & permissions*: a user without E-Invoicing "Submit" sees the E-invoice tab but no send buttons; without "View" the tab, header badge, list column and register are hidden.

**Documents**
- [ ] Post an invoice for a complete UAE customer: the header shows "E-invoice: Ready"; the **E-invoice** tab shows *Ready to send*, type "Tax invoice", "Report by" date with "in N days"; *Technical details* shows the official check **Passed**; **Download XML** works. A reload keeps the tab open (`?tab=einvoice`).
- [ ] **Send e-invoice** → Waiting/Sending → **Accepted** within ~15 seconds (the tab refreshes itself; the tracker ticks through Prepare → Check → Send → Result); Edit disappears (also from the list's row menu); More → *Cancel or correct* no longer offers a void ("its e-invoice was sent"), its *Issue credit note* works and the credit note gets its own e-invoice (Tax credit note).
- [ ] Customer with missing data (no address/emirate or no TRN): the customer form lists what is missing; the invoice form warns under the customer; the posted invoice shows a one-line notice above the tabs and **What to fix** grouped under *Customer* with an **Edit customer** button. Fix the customer, **Check again** → Ready to send (the notice disappears).
- [ ] An item of type Services without a SAC, or an exempt tax code without an exemption reason → Needs data with the matching message.
- [ ] Consumer customer → Not applicable; a USD invoice → "Not supported yet".
- [ ] Editing a Ready invoice rebuilds the e-invoice (new XML, same UUID); editing a customer after posting fills in what the invoice and its e-invoice were missing, both at once; a name, TRN or address that was there stays on both until *Check again*, *Use the new ones* on the invoice, or Edit and Save. In a closed month or a finalized VAT return nothing is filled in; an old address of which only the text is known waits as Needs details, never with the new city and emirate.
- [ ] Mock outcomes (Settings › E-invoicing › Mock outcome): *Delayed acceptance* → Submitted then Accepted; *Rejected by the provider* → Rejected, the invoice stays editable; correct it (edit the invoice or the customer), **Check again**, switch the outcome to Accepted and **Send** → Accepted; *Rejected by FTA reporting* → Rejected and locked, no *Send again*, a **Create credit note** button; *Transport error* → Failed with "Next automatic attempt"; switch back to Accepted and **Retry now** → Accepted; *Transport error, then accepted* → Failed, then Accepted on the automatic retry (~1 minute).
- [ ] *Submission: Automatic* → posting a complete invoice queues it by itself.

**Register and settings**
- [ ] *E-Invoicing* (Sales menu): seven grouped filters with counts (Needs attention in red), report-by with "in N days" and overdue, search; **Send N ready** and **Check N again** bulk actions. The status badge opens the document's E-invoice tab.
- [ ] Sales invoice and credit-note lists show an **E-invoice** column once e-invoicing is enabled (Columns menu can hide it); the badge opens the tab.
- [ ] An amended invoice shows an "Amended N×" badge; it opens the *Operational & Ledger* tab with the *Posting history* table.
- [ ] Turning e-invoicing off (or leaving Mock) resets mock-sent documents to Ready (activity log says how many) and unlocks them.
- [ ] Activity log of an invoice shows the e-invoice events (built, queued, submitted/accepted, rejected, failed, retried).

### 6.8 PINT AE 1.0.5 upgrade (2026-12-10, business schema v70)

PINT AE 1.0.5 ([release notes](https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/specialized-release-notes/), released 2026-11-17, 34 numbered changes, 16 of which change validation outcomes) replaces 1.0.4 as the version every new or rebuilt e-invoice is generated with. Each change was checked against the notes **and** by diffing the 1.0.4 and 1.0.5 Schematron and code lists; the rule changes that matter to us are pinned by tests that run the official 1.0.5 Schematron.

**Versions.** `pint-ae/versions.ts` holds `CURRENT_PINT_AE_VERSION = "1.0.5"` and the versions that can still be validated (1.0.5, 1.0.4). The registry keeps the 1.0.4 generator **retired**: `generateXml()` refuses it unless `allowRetired` is passed, so it can only reproduce an old snapshot (golden test, audit) and never produce a new payload. The validator is shared (`pint-ae/validator.ts`) and always uses the artefacts of the version the payload was built for. The business setting `specification_version` is now only a record (v70 sets it to 1.0.5; the app always uses the build's current version).

**What happens to existing e-invoices**

| Status when the app is upgraded | Treatment |
|---|---|
| NotApplicable | Nothing (no payload). |
| NeedsData (with a snapshot), Ready, Queued, Rejected at the provider stage | v70 queues an `einvoice.validate` job for each. The job (and also *Send*, the submit job and *Release*) calls `upgradeStaleSpecification()`: the **frozen canonical snapshot** is re-run through the 1.0.5 readiness rules and regenerated as 1.0.5 XML (new payload hash, same UUID), never rebuilt from live master data. Queued stays Queued (its submit job is re-created if missing); a snapshot that fails the new rules becomes NeedsData and its submission is cancelled. Logged as `einvoice_upgraded`. Documents that were NeedsData only because of the old SAC rule become Ready. |
| Failed (retrying) | Kept as 1.0.4: the attempt may have reached the provider, and a new payload would get a new idempotency key (a second transmission). The retry resends the same payload; if a provider refuses it at the provider stage it becomes upgradable. |
| Submitting, Submitted, Accepted, Rejected after transmission | Kept as 1.0.4 with their stored XML. For Submitting, Submitted and Accepted the v48 trigger refuses any change to `xml_payload`, `canonical_json` or `specification_version` (tested); a document rejected after transmission is protected by code (`upgradable()` skips it), not by the trigger. |
| Held (restored copy) | Untouched until released. On release it is upgraded before sending **only if it was never sent before** (see D9); a document released from Failed or Submitting keeps its stored version. A restore sanitises after migrating, so the v70 jobs are cancelled with the rest. |

**Pre-v79 buyer identifier (v79).** A snapshot built before v79 may identify a buyer without a TRN by its registration number in IBT-046 (no scheme; `hasLegacyBuyerIdentifier()`). Such a document is **never sent as it is** unless that exact payload was already transmitted (`blocksLegacyBuyerIdentifier()`): *Send* refuses with "Check again first: the customer's TIN replaces the registration number."; *Send all* skips it and writes that message to `last_error` (shown in the register); the submit job moves a queued one back to Ready with the same message and logs `einvoice_not_sent`; a document released from *Held* is Ready and goes through *Send*. *Check again* then does the full rebuild from the customer, applicability included (a customer switched to Consumer becomes NotApplicable). **The one exception (D9):** when the document still counts an attempt and an `einvoice_submissions` row exists for its current payload hash in its current environment (in practice Failed and its retries, Submitting, and their releases from Held), the stored payload is resent unchanged, old identifier included, because the provider may already hold it. A provider-stage rejection (the provider refused that payload), a document reset by an environment change (count cleared) and an attempt count without a matching submission all need *Check again*. No real provider had been connected when v79 shipped, so no such document is expected. On the E-invoice tab *Check again* replaces *Send* and the technical details read "Customer identifier: Registration number: check again before sending"; the register's *Send N ready* leaves such documents out.

**Rule (D9):** `upgradable()` never rebuilds a document that has any earlier submission attempt in its own environment (`attempt_count > 0` or an `einvoice_submissions` row): a new payload would change the hash and idempotency key of a document the provider may already hold. Attempts made in the mock or sandbox environment don't count, because switching environments resets the document to Ready.

**Rule-by-rule status**

| Change | What 1.0.5 changes | Effect on our documents | Status |
|---|---|---|---|
| 1, 21 | BTAE-06 removed; frequency of billing in IBT-008 (`InvoicePeriod/DescriptionCode`) | We never emit it (continuous supplies are "not supported yet") | No change; Phase 2 backlog |
| 2 | ibr-128-ae (emirate code) now checked on seller, buyer and deliver-to addresses | Readiness already requires a valid emirate on both parties; no deliver-to address is emitted | Spec reference added; tested |
| 3 | ibr-149-ae tests IBT-047, exempts only ten-digit addresses starting 1 or 9 | A customer with a 0235 address override that is not a TIN needs its registration number | New readiness check (`BUYER_REGISTRATION`, ibr-149-ae); Schematron test |
| 4 | AETaxCat: Latin N | Code lists regenerated from the 1.0.5 zip | Done (normaliser kept) |
| 5 | ibr-122-ae: 480/81 accept only E and O | Our 480/81 are only built when every line is E/O, and allowances follow the line categories | Tested (480 with Z is refused by the Schematron) |
| 6 | ibr-185-ae removed; ibr-186-ae needs only the HS code | A service without a SAC was NeedsData | `LINE_SERVICE_CODE` is now a **warning**; the SAC is still sent when the item has one; "both" still needs HS |
| 7 | AE-GoodsType adds DL8.48.8.3 | Reverse charge is "not supported yet" | Phase 2 backlog |
| 8 | Reverse-charge allowance/charge rate > 0 | Reverse charge not supported | Phase 2 backlog |
| 13 | ibr-168/169-ae test the exemption reason **code** IBT-196/198 on exempt allowances/charges | **Our 1.0.4 output failed this** for a discount on the total over exempt lines | Fixed in the 1.0.5 generator (exemption code and text on E allowances); Schematron test shows 1.0.4 output failing and 1.0.5 passing |
| 14 | ibr-123/145-ae: exactly one line VAT category with an ID | We always emit one | Tested |
| 15 | ibr-132-ae also on IBT-063 and BTAE-14 | Neither is emitted | No change |
| 16, 25 | Processor errors removed | — | No change |
| 17 | ibr-198-ae: at most one credit note reason (BTAE-03) | The generator emits one; readiness refuses a stored value that is not exactly one listed code (e.g. `A,VD`) | Readiness check + Schematron test |
| 18 | ibr-183-ae drops `CL`; only TIN addresses exempt | `CL` was offered as "Commercial licence (buyer only)" | Removed from the list and forms; v70 moves stored CL to TL (logged in `data_migration_log`); readiness refuses CL with an explicit message, so it never reaches XML |
| 19 | ibr-177-ae: seller tax identifier on every document | 480/81 documents without a seller TRN passed before | `SELLER_TRN` now applies to 480/81 too |
| 20 | ibr-180/183/101-ae waived for 9900000098/99 | Buyers "not on UAE e-invoicing" needed a type and authority | Readiness waives type and TL authority on those addresses (a CL or invalid value is still refused; the passport country is still required) |
| 24 | ibr-147/131/146-ae: exact decimals, ±0.02 | Our amounts are exact | Boundary test (121.61–121.64 pass, 121.60/121.65 fail); 150-line random test |
| 34 | IBG-39 1..1, BTAE-08 0..1, IBT-095/102 1..1 | Already emitted that way | No change |
| PINT General 1.1.4 | ibr-079 (no empty elements) now enforced; currency-precision checks; new ibr-sr-64..70; EAS adds 9960 | — | The writer never emits an empty element or aggregate; code lists regenerated |

**Fields added recently: mapped or deliberately not**

| Field | E-invoice | Test |
|---|---|---|
| Discount on the total (v59) | IBG-20 allowance per VAT category (reason 95), IBT-107; E allowances carry IBT-196 | Posting-path scenarios with line + total discounts, tax-inclusive, S/Z/E/O, 480 |
| Subject (v63) | IBT-022 note (credit notes: the reason text) | Posting path |
| Content sections (v60) | Not sent (PDF layout content) | Posting path asserts absence |
| Terms / terms sections (v60) | The plain-text terms go to IBT-020, cut at 1,000 characters (emoji-safe) | Unit + posting path |
| Units of measure | IBT-130 UN/ECE code; none is sent as C62, an unknown code is a readiness error | Unit |
| Payment means, bank account, SWIFT/BIC (v68) | IBT-081/084; IBT-085 is the seller's legal name; IBT-086 the SWIFT/BIC; the account is the one the PDF prints (`printedBankDetails`: invoice → e-invoicing default → main bank) | Posting path |
| Corrected copy (*Cancel or correct*; re-issue in v69) | Ready: void → NotApplicable, the copy gets its own e-invoice and UUID. **Queued: blocked** ("cancel the submission first"; was a credit note), except while the account's e-invoicing module is switched off: then as Ready. Submitting/Accepted: full credit note DL8.61.1.A referencing the original | Posting path |
| Duplicate / custom fields (v69) | Header and line custom fields and internal notes are not sent; a duplicate gets its own e-invoice when posted | Posting path |
| Draft numbers (D1) | Only the fiscal number is sent; a number equal to the draft reference is a readiness error | Unit + posting path |

**Safeguards added after adversarial tests**

- Text: every snapshot string drops characters XML 1.0 forbids (C0 controls, U+FFFE/FFFF, lone surrogates), collapses line breaks in single-line fields, trims, and treats values made only of invisible characters (zero-width, BOM, bidi marks) as blank, so readiness reports them; identifiers lose embedded invisible characters. The writer skips empty elements and aggregates.
- Lock triggers (v70) also cover `terms`, `subject` and the discount on the total (header and line shares) once an e-invoice is sent.
- A cached "validator not installed" result is re-run as soon as the validator is present; the mock may skip the validator only outside a production build.
- A document lease: a second worker cannot re-enter `Submitting` while another holds it (it retries later instead of finishing the job).
- Credit notes with reason VD omit the preceding-invoice reference (ibr-055-ae). Credit notes for an invoice that was never e-invoiced get a warning.
- Artefacts: the 1.0.5 zip is fetched from its **versioned** URL with pinned SHA-256s; the Docker build and CI fail when it is missing or mismatched (`--check` verifies the installed SEF files too); 1.0.4 is optional.

**Legal timeline (checked 2026-12-10).** Businesses with revenue of AED 50m or more: appoint an ASP by 30 Oct 2026 (extended from 31 Jul 2026), live 1 Jan 2027; below AED 50m: appoint by 31 Mar 2027, live 1 Jul 2027 ([BDO](https://www.bdo.global/en-gb/insights/tax/indirect-tax/united-arab-emirates-appointment-deadline-for-e-invoicing-accredited-services-providers-extended), [Sovos](https://sovos.com/regulatory-updates/global-vat/uae-e-invoicing-service-provider-appointment-deadline-for-phase-1-businesses-extended/)); government entities: live 1 Oct 2027 ([Deloitte](https://www.deloitte.com/middle-east/en/services/tax/perspectives/release-of-uae-einvoicing-legislation.html)). Penalties: Cabinet Decision 173/2026 replaces 106/2025 ([Crowe](https://www.crowe.com/ae/news/new-violations-and-administrative-penalties), [Sovos](https://sovos.com/regulatory-updates/global-vat/uae-issues-new-e-invoicing-penalties-under-cabinet-decision-no-173-of-2026/)). MoF guidelines: **V2.1 (25 Nov 2026) read on 2026-12-16** ([MoF E-Invoicing Guidelines V2.1](https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoicing-Guidelines_En.pdf); copies of v1.0, V2.0, V2.1 and MD 197/2026 in `research_notes/einvoicing-sources-2026-12-16/`; owner report `reports/E-invoicing guidelines V2.1 check 2026-12-16.md`). §8.3 confirms the dates above (government: appoint by 31 Mar 2027, live 1 Oct 2027); penalties follow [Cabinet Decision 173/2026](https://mof.gov.ae/wp-content/uploads/2026/10/Cabinet-Decision-No.-173-of-2026-On-the-Violations-and-Administrative-Penalties-Resulting-from-Violation-of-the-Legislation-Regulating-the-Electronic-Invoicing-System_En.pdf); implementation dates are in MD 244/2025 as amended by [MD 66/2026](https://mof.gov.ae/wp-content/uploads/2026/05/Ministerial-Resolution-No.-66-of-2026-Amending-Certain-Provisions-of-Ministerial-Resolution-No.-244-of-2025-Regarding-the-Implementation-of-the-Electronic-Invoicing-System-En-20260514.pdf).

**Tests (new):** `tests/unit/einvoicing-pint-105.test.ts` (golden 1.0.5 invoice and credit note, registry, code lists, Schematron rule tests for changes 3, 5, 6, 13, 17, 18, 19, 20, 24, edge amounts, hostile text incl. well-formedness, readiness rules), `tests/accounting/einvoicing-105-adversarial.test.ts` (upgrade of every status, Send on a stale document, v70 data migration and triggers, field mapping, hostile text and numbers through posting, identity cases, credit notes, amend/void/corrected copy per status, Schematron failure never sent, missing validator dev vs production, retries and idempotency, off/on, restored backup, concurrent runners), `tests/platform/einvoicing-artefacts.test.ts` (fetch script failure modes, `--check`, Dockerfile and CI steps). Updated: phase 1, property and infrastructure tests run the 1.0.5 Schematron.

### 6.9 More cases and one flow (2026-12-23, business schema v88)

Sources checked 2026-12-23: [MoF Guidelines V2.1](https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoicing-Guidelines_En.pdf) (25 Nov 2026, unchanged), [PINT AE 1.0.5](https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/) (still current), [Ministerial Decision 269 of 2026](https://mof.gov.ae/wp-content/uploads/2026/12/Ministerial-Decision-No.-269-of-2026-amending-MD-No.-243-of-2025-En.pdf). Every case below is tested against the vendored 1.0.5 Schematron, and against the [UBL 2.1 XSD](https://docs.oasis-open.org/ubl/os-UBL-2.1/UBL-2.1.zip) when `ERP_UBL_XSD_DIR` points at its `xsd` folder (not vendored). Research and samples: `reports/E-invoicing cases and flow 2026-12-23.md`.

| Case | What is sent | Where |
|---|---|---|
| Seller not VAT registered (in scope 1 Jul 2027; V2.1 §18.1.1) | Type 480 / 81, lines O (an exempt code stays E), no TRN, one `PartyTaxScheme` with the TIN and scheme `TAX` (IBT-032). The TIN is typed in *Settings → E-invoicing* step 1 (`business_einvoice_settings.seller_tin`; never the VAT group address override) and is also the electronic address; it is never derived (§18.1.2; §13.2c: generated in EmaraTax, or the first 10 digits of another tax's TRN). Registered or not is read **as at the document's tax date** (`vatRegisteredOn`: effective and deregistration dates of *Settings → Tax*, else today's answer); a credit note follows the invoice it corrects. A document that charges VAT while not registered on its date is held | `mapping/parties.ts`, `mapping/build-canonical.ts` (`vatOf`), `domain/document-type.ts` |
| Foreign currency (V2.1 §12.2 notes 16–17; closes D5) | `TaxCurrencyCode` AED, `TaxExchangeRate` (the stored rate rounded to 6 decimals, ibr-002-ae), a second `TaxTotal` with the AED VAT, the AED total as `AdditionalDocumentReference` `aedtotal-incl-vat`. Amounts use the currency's own decimals (JPY 0, KWD 3). The AED line amounts are converted the way posting converts them, so they add up to the ledger's base amounts. Only where the books are in AED | `aedLineAmounts` in `mapping/build-canonical.ts` |
| Export (V2.1 §10.4 no. 8, §18.2.2, §18.3.3) | Flag `00000001` when a line's tax code is ticked **Export** (`tax_codes.is_export`, zero-rated sales codes; owner decision). One export line is enough: the flags are independent (§18.3.2). Deliver-to address = the customer's address (ibr-152-ae). No buyer tax identifier needed | tax code form, `mapping/build-canonical.ts` |
| Buyer address | On the network: its Peppol ID, else 0235 + TIN (a UAE-format TRN gives the TIN whatever the country: non-resident registrants). On the network with neither: held, never a silent predefined address. Scheme 0235 takes a UAE TIN only; a customer abroad must give its Peppol ID's scheme. Not on the network: `9900000099` on an export, else `9900000098`. The customer choice is now only *On the UAE network* / *Not on the network* (v88 moved "deemed supply" and "export" customers to the second) | `buyerFromCustomerRow`, `domain/codelists/buyer-delivery.ts` |
| Buyer abroad, no export | A zero-rated line abroad without the export flag is held ("if this is an export, use a tax code with Export ticked"): it would pass the official check but say the wrong thing. Otherwise `9900000098`, its VAT number as typed (IBT-048; the UAE format applies to UAE parties only, ibr-132-ae) or its own tax number in IBT-046 without a scheme (`customers.tin`, any format abroad) | `readiness/rules.ts` |
| Part invoices of a sales order (V2.1 §17.1.1) | A later invoice names the posted invoices issued before it for the same order (`BillingReference`); voided ones, drafts and invoices credited in full are left out, and waiting unsent e-invoices of the order are built again when one is voided or credited | `precedingInvoices` |
| What a part invoice's lines say (v98, 2026-12-30) | A line that is a part of what was agreed is sent as one unit at the part's amount (or as whole units at the agreed price), and its description ends with the part, as on paper: "30% of 5 at AED 2,750.00". Goods invoiced in part before keep the agreed quantity and price; what was invoiced is in the line allowance (IBT-136), reason "Already invoiced". Not a negative line: PINT AE allows one only through a negative quantity (prices may never be negative: ibr-027, ibr-028, and "The Price Amount must always be positive", PINT AE BIS §1.4), and allowances need no exception. The paper prints the same amount as a line of its own, *Less: already invoiced*. Checked 2026-12-30 against the 1.0.5 Schematron and [docs.peppol.eu/poac/ae/pint-ae/bis](https://docs.peppol.eu/poac/ae/pint-ae/bis/) (page of 2026-07-29) | `documents/line-part.ts`, `mapping/build-canonical.ts` |
| Same Tax Group (MD 269/2026 Art. 4(1)(f), 24 months from 1 Jan 2027) | No e-invoice: customer option *Same tax group (no e-invoice)* (`customers.einvoice_same_tax_group`), reason code `excluded` | `mapping/applicability.ts` |

**Flow.**

- `einvoice_documents.not_applicable_code` (`consumer`, `individual`, `before_start`, `voided`, `off`, `excluded`, `unsupported`) replaces matching on the reason text. `unsupported` documents need an e-invoice this app cannot make: they show as **Can't be made here**, count under *Needs attention*, and the check job looks at them again (v88 queues it once, so documents refused before are picked up). Still unsupported: transaction types other than an export, reverse charge on a sale, a foreign-currency document of a business whose books are not in AED.
- One place for the words (`domain/status-words.ts`: Send, Sent, Delivered, Needs details) and one function per rule (`domain/status.ts`: needs attention, in progress, locks, rebuildable, with the SQL built from the same lists; `domain/document-type.ts`: 380 / 480).
- The invoice form has *Payment method* (optional) and one quiet line with what its e-invoice would miss and links to fix it (`draftEInvoiceIssues`); it never blocks saving or posting. The e-invoice tab reminds to email the PDF when the customer is not on the network (§10.2.2).
- The register is server-paged: `listEInvoiceRegister(businessId, userId, { status, q, from, to, customerId, sort, dir, page, pageSize })`.

**Element order.** Confirmed against the UBL 2.1 XSD: `TaxExchangeRate` follows `AllowanceCharge` in an Invoice and precedes it in a CreditNote; `Delivery` sits between the customer party and `PaymentMeans`.

**Not built, on purpose:** reverse charge on sales (needs sales reverse-charge codes, GTIN, goods type and a VAT return decision), free-zone flag (needs the beneficiary, and an adviser's answer on which zones), deemed supply, margin scheme, summary invoices, agent billing, exempt financial services as an exclusion (MD 269 Art. 4(1)(e)), receiving e-invoices, a real provider.

**For the provider, when one is chosen:** `TAX` or `TIN` as the scheme code of IBT-032 (the syntax page says `TAX`; the Schematron accepts both); whether they want the AED line amounts computed another way.

**Tests:** `tests/unit/einvoicing-pint-105.test.ts` (golden USD invoice and credit note, each case and its refusals, status rules against their SQL, the words), `tests/accounting/einvoicing-more-cases.test.ts` (posted documents: 12-decimal rate, KWD, JPY, free line, credit note, exports, a customer joining Peppol or moving to the UAE, the v88 backfill and refresh, tax group, part invoices, register paging, draft hint, unregistered seller).

## 7. Later phases (outline only)

- **Phase 2**: one real ASP sandbox adapter, status polling (self-hosted installs may have no public webhook URL), provider onboarding fields, exports and free-zone flags. Backlog collected so far:
  - **Provider**: compare two ASPs with free sandboxes (D7); only fully accredited providers may operate (MD 168/2026); add the adapter behind `providers/types.ts`, allow `sandbox`/`production` in the settings schema, store `asp_credentials` encrypted, confirm idempotency (same key → same answer), the rejection stages (6.5), whether status comes by polling or webhook, and whether a resent 1.0.4 payload (Failed before the upgrade) is refused at the provider stage.
  - **Transaction types now "not supported yet"**: exports (9900000099, deliver-to address whose emirate is checked by ibr-128-ae since 1.0.5), free zone, deemed supply (9900000097: 1.0.5 does *not* waive BTAE-16 for it), continuous supplies (frequency of billing in IBT-008 `DescriptionCode`, `OTH` needs IBT-022, ibr-160-ae), summary invoices, disclosed agent (BTAE-14 checked by ibr-132-ae since 1.0.5).
  - **Reverse charge**: BTAE-09 from the AE-GoodsType list (generate it; 1.0.5 adds DL8.48.8.3), document-level allowance/charge rate > 0 (aligned-ibrp-ae-06/07).
  - ~~**Foreign currency (D5)**~~ (done 2026-12-23, see 6.9).
  - ~~**Non-VAT-registered sellers**~~ (done 2026-12-23, see 6.9).
  - ~~**Foreign buyers' TIN or equivalent**~~ (done 2026-12-23: `customers.tin` holds a foreign tax number, see 6.9).
  - **IBT-020**: send structured payment terms ("Net 30") instead of the terms-and-conditions text when the app has them.
  - ~~Re-read the MoF guidelines v2.1 and the mandatory-field list~~ (done 2026-12-16; buyer TIN and deadline fixed in v79; still open from that check: non-VAT-registered sellers (IBT-032 TIN, 480/81, from 1 Jul 2027), later part invoices referencing earlier ones (§17.1.1), exports decided per document not by the buyer's country (§18.2.2), excluded customers (VAT group, exempt financial services)); public holidays in the deadline; drop the optional 1.0.4 artefacts once no Failed 1.0.4 document remains.
- **Phase 3**: inbound supplier invoices (existing inbound tables), matching to purchase invoices.
- **Phase 4**: production cut-over checklist, archive export of XML for the retention period, reverse charge, margin scheme, self-billing.

---

## 8. Decisions needed from the owner

Owner's answers recorded 2026-11-28; D8–D9 on 2026-12-10.

| # | Decision | Outcome |
|---|---|---|
| D1 | Allocate invoice and credit note numbers at posting instead of at draft creation | **Decided: yes**, with a separate draft series (details below) |
| D2 | Submission mode default | **Decided: `manual`** |
| D3 | VAT rounding: keep per-line or move to category level | **Decided 2026-11-28: category level** for new documents (calculation version 2), after the spike (5.8) |
| D4 | Drop free-text `billing_address` in favour of structured address fields | **Decided: yes**, after the reader audit |
| D5 | Foreign-currency invoices in Phase 1 | **Decided: no.** Phase 1 is AED only; a foreign-currency document gets `NotApplicable`/"not supported yet". The canonical model still carries the FX block so Phase 2 needs no schema change **2026-12-23: foreign-currency documents are now e-invoiced (6.9).** |
| D6 | Should posted-invoice amendments require approval again | **Decided: yes** when the total or tax changes |
| D7 | ASP shortlist for Phase 2 (affects adapter shape only) | **Decided:** compare two with free sandboxes before Phase 2 |
| D8 | Read-only accounts (trial ended or switched by the platform admin) and e-invoicing | **Decided 2026-12-10:** e-invoice jobs (validate, submit, poll) keep running so invoices already posted are still reported; every other job and every write pauses |
| D9 | Rebuilding an e-invoice in a newer PINT AE version | **Decided 2026-12-10:** only when it was never sent; a document with any earlier attempt in its environment keeps its stored version (no second transmission) |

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
| 1.0.5 effective date | 1.4 | **Answered 2026-12-10:** 1.0.5 released 2026-11-17 and implemented (6.8). The cut-off for 1.0.4 (2026-12-03) is **confirmed 2026-12-16** by OpenPeppol's specification table; it does not matter to us because every unsent document is regenerated as 1.0.5. |
| MoF "Mandatory Fields" document and Decision 244/2025 | 0.2 | **Read 2026-12-16:** [mandatory-field list V1.1 (28 Oct 2026)](https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoice-Mandatory-Field-Requirements.pdf): 51 fields for a tax invoice; no item type (BTAE-13); a tax-group member's TIN is its own (v79). MD 244/2025 as amended by MD 66/2026: implementation dates (section 6.6 legal timeline). |
| Decision 197/2026 | 0.4 | **Answered:** 14 business days, subject to Art. 6(4) (registrants: the VAT Law's 14 calendar days for tax invoices and tax credit notes; 2.2 Timing, re-read 2026-12-16); tax-group transactions excluded for 24 months from 2027-01-01; the system-failure definition and Article 12 (reporting an outage) are repealed; e-invoice data no longer has to be stored in the UAE (Article 11). |
| Rejection semantics | 1.6 | Which rejections happen before FTA reporting (document may be edited and resent with the same number) and which after (credit note required) |
| Buyer subdivision for non-AE addresses | Phase 2 | IBT-054 is mandatory; expected value for foreign buyers |
| Tax-group endpoint | 0.1 | **Answered:** the member's own TIN, the first 10 digits of its Corporate Tax TRN, not the group's (mandatory-field list V1.1); customers have their own `tin` (v79); the business's `endpoint_identifier` override is kept for the seller |
| B2C identification | 0.1 | **Partly answered by Guidelines V2.1 §6.2:** supplies to natural persons not acting in business are outside e-invoicing, so the customer type *Consumer* is the right switch; no simplified-invoice flag is needed for e-invoicing. How the exclusion is evidenced is still not prescribed. |
| Out-of-scope documents (480/81) | 1.1 | **Answered by Guidelines V2.1 §18.3.1 and §18.1.1:** 480 for transactions outside the scope of VAT and for invoices entirely of exempt and/or non-VAT supplies (what the app does); a seller not registered for VAT puts its 10-digit TIN in IBT-032 and issues 480/81 (Phase 2, due 1 Jul 2027). |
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
- Codes on new units, items and tax codes (UN/ECE, HS, service accounting code, exemption reason) are optional and asked for only while e-invoicing is on; of these only the exemption reason holds an e-invoice up.
- Any new path that posts, amends or voids a sales invoice or credit note must call `recordEInvoiceAtPosting()` / `recordSourceVoided()` inside its transaction, like the existing ones.
- Never read party or business identity from master data when rendering or transmitting a posted document; use the snapshot.
- New PINT version (done for 1.0.5, section 6.8): add `pint-ae/vX.Y.Z/xml-generator.ts` and its registry entry (mark the old one `retired`), set `CURRENT_PINT_AE_VERSION` and `VALIDATABLE_SPEC_VERSIONS` in `pint-ae/versions.ts`, pin the **versioned** zip URL and hashes in `scripts/einvoicing/fetch-pint-artefacts.mjs` (the old version becomes optional), regenerate code lists (`scripts/einvoicing/generate-codelists.mjs <zip> <version>`), add golden files and Schematron rule tests, update the readiness rules for changed rules, and add a business migration that queues `einvoice.validate` for unsent documents (they are regenerated from their snapshot). Sent documents keep their version and XML.
- Calculation changes need a new `calculation_version` (see `document-line-calculator.ts`) so issued documents are never recomputed; form previews must use the same shared rule (`accounting/calculations/category-vat.ts`).
- Sales invoice and credit note numbers come from the draft series until posting; never assume a draft carries its fiscal number.
- Party addresses are structured; build display text with `formatPartyAddress()` / `partyAddressLines()`, never by concatenating columns.

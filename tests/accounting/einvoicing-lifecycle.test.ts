import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { withApprovals } from "../support/approvals";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-lifecycle-")),
  BETTER_AUTH_SECRET: "einvoicing-lifecycle-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, updateInvoice, getInvoice, batchVoidInvoices } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote, getCreditNote, cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveApprovalRules } = await import("../../src/modules/approvals/approval-policy");
const { updateInvoiceNumbering, getAccountingSettings } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { postInvoice, deleteInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");

test("E-invoicing Phase 0.4 lifecycle hardening", async (t) => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  const salesAccount = (sqlite.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND vat_category = 'standard' AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const zero = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const bank = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const customerId = createCustomer(businessId, adminId, { name: "Lifecycle Customer LLC", trn: "100123456700003", countryCode: "AE" });

  const invoice = (lines: { unitPrice: string; taxCodeId?: string }[], extra: Record<string, unknown> = {}) => createInvoice(businessId, adminId, {
    customerId,
    invoiceDate: "2026-11-02",
    dueDate: "2026-12-02",
    currencyCode: "AED",
    exchangeRateToBase: "1",
    amountsIncludeTax: false,
    ...extra,
    lines: lines.map((line) => ({ description: "Service", quantity: "1", unitPrice: line.unitPrice, salesAccountId: salesAccount, taxCodeId: line.taxCodeId ?? vat5 })),
  } as never, "post");
  const header = (id: string) => sqlite.prepare("SELECT * FROM sales_invoices WHERE id = ?").get(id) as Record<string, number | string>;
  const firstLine = (id: string) => (sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position").get(id) as { id: string }).id;

  await t.test("Find & Recode keeps base totals in base currency for foreign invoices", () => {
    saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: "2026-11-02", rateToBase: "3.672500", source: "CBUAE", sourceReference: "lifecycle test" });
    const id = invoice([{ unitPrice: "100.00" }], { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2026-11-02", exchangeRateSource: "CBUAE" });
    recodeSelectedLines(businessId, adminId, { lines: [{ lineId: firstLine(id), sourceType: "sales_invoice", sourceId: id }], action: { type: "taxCode", targetTaxCodeId: zero } });
    const row = header(id);
    assert.equal(row.total_minor, 10000);
    assert.equal(row.base_total_minor, 36725, "USD 100.00 at 3.6725 is AED 367.25, not 100.00");
    assert.equal(row.base_tax_minor, 0);
  });

  await t.test("Find & Recode keeps the gross of tax-inclusive invoices", () => {
    const id = invoice([{ unitPrice: "105.00", taxCodeId: zero }], { amountsIncludeTax: true });
    assert.equal(header(id).total_minor, 10500);
    recodeSelectedLines(businessId, adminId, { lines: [{ lineId: firstLine(id), sourceType: "sales_invoice", sourceId: id }], action: { type: "taxCode", targetTaxCodeId: vat5 } });
    const row = header(id);
    assert.equal(row.total_minor, 10500, "the agreed gross does not change");
    assert.equal(row.subtotal_minor, 10000);
    assert.equal(row.tax_minor, 500);
  });

  await t.test("Find & Recode refuses to reduce a total below the amount received", () => {
    const id = invoice([{ unitPrice: "100.00" }]);
    createReceipt(businessId, adminId, { customerId, invoiceId: id, date: "2026-11-03", bankAccountId: bank, amount: "105.00", reference: "LC-RCPT" } as never);
    assert.throws(
      () => recodeSelectedLines(businessId, adminId, { lines: [{ lineId: firstLine(id), sourceType: "sales_invoice", sourceId: id }], action: { type: "taxCode", targetTaxCodeId: zero } }),
      /below the amount already received/,
    );
    assert.equal(header(id).total_minor, 10500);
  });

  await t.test("Batch void never deletes drafts", () => {
    const draft = createInvoice(businessId, adminId, {
      customerId, invoiceDate: "2026-11-02", dueDate: "2026-12-02", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Draft", quantity: "1", unitPrice: "10.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    } as never, "draft");
    const result = batchVoidInvoices(businessId, adminId, [draft]);
    assert.equal(result.failedCount, 1);
    assert.match(result.errors[0].error, /Delete drafts/);
    assert.equal(getInvoice(businessId, adminId, draft)?.invoice.documentStatus, "draft");
  });

  await t.test("D6: changing the total of a posted invoice follows the approval policy", () => withApprovals(() => {
    const id = invoice([{ unitPrice: "200.00" }]);
    saveApprovalRules(businessId, adminId, [{ entityType: "sales_invoice", isEnabled: true, thresholdMinor: 0, requireCheckerSeparation: true }]);
    const record = getInvoice(businessId, adminId, id)!;
    const edit = (unitPrice: string, notes = "") => ({
      customerId, invoiceDate: record.invoice.invoiceDate, dueDate: record.invoice.dueDate, currencyCode: "AED", exchangeRateToBase: "1",
      exchangeRateDate: record.invoice.exchangeRateDate, exchangeRateSource: "Base", amountsIncludeTax: false, notes,
      lines: [{ description: "Service", quantity: "1", unitPrice, salesAccountId: salesAccount, taxCodeId: vat5 }],
    }) as never;
    assert.throws(() => updateInvoice(businessId, seeded.standard.id, id, edit("250.00"), "post"), /needs approval/);
    updateInvoice(businessId, seeded.standard.id, id, edit("200.00", "notes only"), "post");
    updateInvoice(businessId, adminId, id, edit("250.00"), "post");
    assert.equal(header(id).total_minor, 26250);
    saveApprovalRules(businessId, adminId, [{ entityType: "sales_invoice", isEnabled: false, thresholdMinor: 0, requireCheckerSeparation: true }]);
  }));

  await t.test("An amended credit note supersedes its journal instead of rewriting it", () => {
    const id = invoice([{ unitPrice: "300.00" }]);
    const input = (unitPrice: string) => ({
      customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: "2026-11-05", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Refund", quantity: "1", unitPrice, salesAccountId: salesAccount, taxCodeId: vat5 }],
    }) as never;
    const noteId = saveCreditNote(businessId, adminId, input("100.00"), "post");
    const original = sqlite.prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'sales_credit_note' AND source_id = ?").get(noteId) as { id: string; entry_number: string };
    saveCreditNote(businessId, adminId, input("120.00"), "post", noteId);
    const journals = sqlite.prepare("SELECT id, source_type FROM journal_entries WHERE source_id IN (?, ?) ORDER BY posted_at").all(noteId, `${noteId}:1`) as { id: string; source_type: string }[];
    assert.deepEqual(journals.map((j) => j.source_type).sort(), ["sales_credit_note", "sales_credit_note_amendment", "sales_credit_note_superseded"]);
    assert.equal(journals.find((j) => j.source_type === "sales_credit_note_superseded")?.id, original.id, "the original entry is kept, relabelled");
    const vat = sqlite.prepare("SELECT COALESCE(SUM(vat_amount_minor), 0) AS vat FROM tax_entries WHERE source_id IN (?, ?)").get(noteId, `${noteId}:1`) as { vat: number };
    assert.equal(vat.vat, -600, "VAT nets to the amended credit (120.00 at 5%)");
    // An edit that does not change the posting adds no amendment.
    saveCreditNote(businessId, adminId, { ...(input("120.00") as object), notes: "memo" } as never, "post", noteId);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type = 'sales_credit_note_superseded' AND source_id LIKE ?").get(`${noteId}:%`) as { n: number }).n, 1);
  });

  await t.test("Cancel with credit note issues a full credit note with reason DL8.61.1.A", () => {
    const id = invoice([{ unitPrice: "80.00" }, { unitPrice: "20.00", taxCodeId: zero }]);
    const noteId = cancelInvoiceWithCreditNote(businessId, adminId, id);
    const note = getCreditNote(businessId, adminId, noteId)!;
    assert.equal(note.note.documentStatus, "posted");
    assert.equal(note.note.totalMinor, header(id).total_minor);
    assert.equal(note.note.eInvoiceReasonCode, "DL8.61.1.A");
    assert.equal(getInvoice(businessId, adminId, id)?.balanceMinor, 0);
    assert.throws(() => cancelInvoiceWithCreditNote(businessId, adminId, id), /is credited in full already/);
  });

  await t.test("D1: drafts carry a draft reference; the fiscal number is allocated at posting", () => {
    const draftInput = (description: string) => ({
      customerId, invoiceDate: "2026-11-10", dueDate: "2026-12-10", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description, quantity: "1", unitPrice: "10.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    }) as never;
    const fiscalBefore = getAccountingSettings(businessId, adminId).invoiceNextNumber;
    const a = createInvoice(businessId, adminId, draftInput("A"), "draft");
    const b = createInvoice(businessId, adminId, draftInput("B"), "draft");
    const draftA = header(a);
    assert.match(String(draftA.invoice_number), /^DRAFT-INV-\d+$/);
    assert.equal(draftA.draft_number, draftA.invoice_number);
    deleteInvoice(businessId, adminId, b);
    postInvoice(businessId, adminId, a, "post");
    const postedA = header(a);
    const settings = getAccountingSettings(businessId, adminId);
    assert.equal(postedA.invoice_number, `${settings.invoicePrefix}${String(fiscalBefore).padStart(settings.invoicePadding, "0")}`, "a deleted draft leaves no gap in the fiscal series");
    assert.equal(postedA.draft_number, draftA.invoice_number, "the draft reference is kept for traceability");
    const journal = sqlite.prepare("SELECT description FROM journal_entries WHERE source_type = 'sales_invoice' AND source_id = ?").get(a) as { description: string };
    assert.match(journal.description, new RegExp(String(postedA.invoice_number)));

    // An invoice posted directly never has a draft reference.
    const direct = invoice([{ unitPrice: "10.00" }]);
    assert.equal(header(direct).draft_number, null);

    // Legacy drafts created before D1 keep the fiscal number they already hold.
    const legacy = createInvoice(businessId, adminId, draftInput("Legacy"), "draft");
    sqlite.prepare("UPDATE sales_invoices SET invoice_number = 'LEGACY-0001', draft_number = NULL WHERE id = ?").run(legacy);
    postInvoice(businessId, adminId, legacy, "post");
    assert.equal(header(legacy).invoice_number, "LEGACY-0001");
  });

  await t.test("D1: the fiscal counter cannot be set at or below an issued number", () => {
    const settings = getAccountingSettings(businessId, adminId);
    const input = {
      ...settings,
      prefix: settings.invoicePrefix, nextNumber: 1, padding: settings.invoicePadding,
    } as never;
    assert.throws(() => updateInvoiceNumbering(businessId, adminId, input), /must be above/);
    assert.throws(() => updateInvoiceNumbering(businessId, adminId, { ...(input as object), nextNumber: settings.invoiceNextNumber, invoiceDraftPrefix: settings.invoicePrefix } as never), /draft prefix must differ/);
  });

  await t.test("D1: credit notes follow the same draft series rule", () => {
    const id = invoice([{ unitPrice: "50.00" }]);
    const input = {
      customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: "2026-11-11", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Partial", quantity: "1", unitPrice: "10.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    } as never;
    const noteId = saveCreditNote(businessId, adminId, input, "draft");
    const draft = getCreditNote(businessId, adminId, noteId)!.note;
    assert.match(draft.creditNoteNumber, /^DRAFT-CN-\d+$/);
    saveCreditNote(businessId, adminId, input, "post", noteId);
    const posted = getCreditNote(businessId, adminId, noteId)!.note;
    assert.doesNotMatch(posted.creditNoteNumber, /^DRAFT-/);
    assert.equal(posted.draftNumber, draft.creditNoteNumber);
  });
});

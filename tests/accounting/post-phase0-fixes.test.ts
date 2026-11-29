import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-post-phase0-")),
  BETTER_AUTH_SECRET: "post-phase0-fixes-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { repairSettlementJournals } = await import("../../src/core/db/business-migrations");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const { getTemplateSettings, saveTemplateSettings } = await import("../../src/modules/document-templates/template-service");
const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
const { createUnitOfMeasure, deleteUnitOfMeasure } = await import("../../src/modules/units-of-measure/uom-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { exportBusinessBackup, importBusinessBackup } = await import("../../src/core/businesses/backup-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { exemptionReasons } = await import("../../src/modules/einvoicing/domain/codelists");
const { taxIdLabel } = await import("../../src/modules/tax/trn-validation");
const { formatIban } = await import("../../src/modules/banking/iban");

test("fixes from the production-copy release check", async (t) => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  const settings = getAccountingSettings(businessId, adminId);
  const vatOut = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const vatIn = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('purchases', 'both') LIMIT 1").get() as { id: string }).id;
  const zeroOut = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const customerId = createCustomer(businessId, adminId, { name: "Fixes Customer LLC", trn: "100765432155003", countryCode: "AE" });
  const supplierId = createSupplier(businessId, adminId, { name: "Fixes Supplier LLC", trn: "100765432166003", countryCode: "AE" });
  const invoice = (unitPrice = "100.00") => createInvoice(businessId, adminId, {
    customerId, invoiceDate: "2026-11-15", dueDate: "2026-12-15", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    lines: [{ description: "Service", quantity: "1", unitPrice, salesAccountId: settings.defaultSalesAccountId, taxCodeId: vatOut }],
  } as never, "post");
  let billSeq = 0;
  const bill = () => savePurchaseInvoice(businessId, adminId, {
    supplierId, supplierInvoiceNumber: `FIX-${++billSeq}`, invoiceDate: "2026-11-15", dueDate: "2026-12-15", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    lines: [{ description: "Materials", quantity: "1", unitPrice: "100.00", expenseAccountId: settings.defaultPurchaseExpenseAccountId, taxCodeId: vatIn }],
  } as never, "post");
  const journal = (sourceType: string, sourceId: string) => {
    const entry = sqlite.prepare("SELECT id, description FROM journal_entries WHERE source_type = ? AND source_id = ?").get(sourceType, sourceId) as { id: string; description: string };
    const lines = sqlite.prepare("SELECT description, reference, customer_id, supplier_id, account_id FROM journal_lines WHERE journal_entry_id = ? ORDER BY position").all(entry.id) as Record<string, string | null>[];
    return { ...entry, lines };
  };

  await t.test("receipts post with their number and the customer on the AR line", () => {
    const invoiceId = invoice();
    const receipt = createReceipt(businessId, adminId, { customerId, invoiceId, date: "2026-11-16", bankAccountId: settings.defaultBankAccountId, amount: "105.00" } as never) as { id: string };
    const number = (sqlite.prepare("SELECT receipt_number AS n FROM receipts WHERE id = ?").get(receipt.id) as { n: string }).n;
    const entry = journal("receipt", receipt.id);
    assert.equal(entry.description, `Customer Receipt ${number}`);
    assert.ok(entry.lines.every((line) => line.reference === number && !String(line.description).includes("undefined")));
    const ar = entry.lines.find((line) => line.account_id === settings.accountsReceivableAccountId)!;
    assert.equal(ar.customer_id, customerId);

    voidReceipt(businessId, adminId, receipt.id);
    const reversal = journal("receipt_void", receipt.id);
    assert.equal(reversal.lines.find((line) => line.account_id === settings.accountsReceivableAccountId)!.customer_id, customerId);
  });

  await t.test("supplier payments post with their number and the supplier on the AP line", () => {
    const billId = bill();
    const payment = createSupplierPayment(businessId, adminId, { supplierId, purchaseInvoiceId: billId, date: "2026-11-16", bankAccountId: settings.defaultBankAccountId, amount: "105.00" } as never) as { id: string };
    const number = (sqlite.prepare("SELECT payment_number AS n FROM supplier_payments WHERE id = ?").get(payment.id) as { n: string }).n;
    const entry = journal("supplier_payment", payment.id);
    assert.equal(entry.description, `Supplier Payment ${number}`);
    assert.equal(entry.lines.find((line) => line.account_id === settings.accountsPayableAccountId)!.supplier_id, supplierId);
  });

  await t.test("v51 repairs journals posted with 'undefined' and logs each one", () => {
    const invoiceId = invoice();
    const receipt = createReceipt(businessId, adminId, { customerId, invoiceId, date: "2026-11-17", bankAccountId: settings.defaultBankAccountId, amount: "105.00" } as never) as { id: string };
    const number = (sqlite.prepare("SELECT receipt_number AS n FROM receipts WHERE id = ?").get(receipt.id) as { n: string }).n;
    const { id: entryId } = journal("receipt", receipt.id);
    // Reproduce what the old code wrote.
    sqlite.prepare("UPDATE journal_entries SET description = 'Customer Receipt undefined' WHERE id = ?").run(entryId);
    sqlite.prepare("UPDATE journal_lines SET description = 'Receipt undefined', reference = NULL, customer_id = NULL WHERE journal_entry_id = ?").run(entryId);

    repairSettlementJournals(sqlite);
    const repaired = journal("receipt", receipt.id);
    assert.equal(repaired.description, `Customer Receipt ${number}`);
    assert.ok(repaired.lines.every((line) => line.description === `Receipt ${number}` && line.reference === number));
    const withParty = repaired.lines.filter((line) => line.customer_id === customerId);
    assert.equal(withParty.length, 1, "only the AR line carries the customer");
    assert.equal(withParty[0].account_id, settings.accountsReceivableAccountId);
    const log = sqlite.prepare("SELECT kept_value, dropped_value FROM data_migration_log WHERE migration_version = 51 AND entity_id = ?").get(entryId) as { kept_value: string; dropped_value: string };
    assert.deepEqual(log, { kept_value: `Customer Receipt ${number}`, dropped_value: "Customer Receipt undefined" });

    const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 51").get() as { n: number }).n;
    repairSettlementJournals(sqlite);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 51").get() as { n: number }).n, before, "re-running changes nothing");
  });

  await t.test("v52 gives delivery notes their own prefix; prefixes must be distinct", () => {
    const current = getAccountingSettings(businessId, adminId);
    assert.equal(current.deliveryNotePrefix, "DEL-");
    assert.equal(current.debitNotePrefix, "DN-");
    assert.throws(
      () => updateInvoiceNumbering(businessId, adminId, { ...current, prefix: current.invoicePrefix, nextNumber: current.invoiceNextNumber, padding: current.invoicePadding, deliveryNotePrefix: "dn-" } as never),
      /Delivery Note prefix "dn-" is already used by Supplier Debit Note/,
    );
  });

  await t.test("business profile refuses an invalid TRN even when not VAT-registered", () => {
    sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0 WHERE id = 'default'").run();
    assert.throws(() => updateBusinessProfile(businessId, adminId, { legalName: "Demo LLC", country: "United Arab Emirates", countryCode: "AE", taxId: "12345" } as never), /TRN/);
    updateBusinessProfile(businessId, adminId, { legalName: "Demo LLC", country: "United Arab Emirates", countryCode: "AE", taxId: "" } as never);
    sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1 WHERE id = 'default'").run();
  });

  await t.test("other documents borrow the invoice template's branding but not its wording", () => {
    saveTemplateSettings(businessId, adminId, "sales-invoice", { ...defaultSettings, primaryColor: "#123456", customDocumentTitle: "COMMERCIAL INVOICE", customTotalLabel: "Total Amount Due" });
    assert.equal(getTemplateSettings(businessId, adminId, "sales-invoice").customDocumentTitle, "COMMERCIAL INVOICE");
    const quote = getTemplateSettings(businessId, adminId, "sales-quote");
    assert.equal(quote.primaryColor, "#123456");
    assert.equal(quote.customDocumentTitle, "");
    assert.equal(quote.customTotalLabel, "");
  });

  await t.test("a unit used only on a purchase invoice line cannot be deleted", () => {
    createUnitOfMeasure(businessId, adminId, "drm", "Drum", "X1A");
    const unitId = (sqlite.prepare("SELECT id FROM units_of_measure WHERE code = 'drm'").get() as { id: string }).id;
    const billId = bill();
    sqlite.prepare("UPDATE purchase_invoice_lines SET unit_id = ? WHERE purchase_invoice_id = ?").run(unitId, billId);
    assert.throws(() => deleteUnitOfMeasure(businessId, adminId, unitId), /used by items or documents/);
  });

  await t.test("Find & Recode supersedes the invoice journal instead of rewriting it", () => {
    const invoiceId = invoice();
    const original = journal("sales_invoice", invoiceId);
    const lineId = (sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ?").get(invoiceId) as { id: string }).id;
    recodeSelectedLines(businessId, adminId, { lines: [{ lineId, sourceType: "sales_invoice", sourceId: invoiceId }], action: { type: "taxCode", targetTaxCodeId: zeroOut } });
    const types = (sqlite.prepare("SELECT source_type FROM journal_entries WHERE source_id = ? OR source_id LIKE ? ORDER BY entry_number").all(invoiceId, `${invoiceId}:%`) as { source_type: string }[]).map((row) => row.source_type).sort();
    assert.deepEqual(types, ["sales_invoice", "sales_invoice_amendment", "sales_invoice_superseded"]);
    const superseded = sqlite.prepare("SELECT id FROM journal_entries WHERE source_type = 'sales_invoice_superseded' AND source_id LIKE ?").get(`${invoiceId}:%`) as { id: string };
    assert.equal(superseded.id, original.id, "the original entry is kept, not rewritten");
    const vat = sqlite.prepare("SELECT COALESCE(SUM(credit_minor - debit_minor), 0) AS n FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE (je.source_id = ? OR je.source_id LIKE ?) AND jl.account_id = ?").get(invoiceId, `${invoiceId}:%`, settings.vatOutputAccountId) as { n: number };
    assert.equal(vat.n, 0, "net output VAT is zero after recoding to zero-rated");
  });

  await t.test("a restored business shows the history from before the backup", async () => {
    const before = listActivityLogs(businessId, adminId, {}).total;
    assert.ok(before > 0);
    const importedId = await importBusinessBackup(Uint8Array.from(await exportBusinessBackup(businessId, adminId)).buffer, adminId);
    assert.ok(listActivityLogs(importedId, adminId, {}).total > before, "old events plus the restore note");
  });

  await t.test("labels and code list text", () => {
    assert.equal(exemptionReasons.name("DL8.46.1"), "Certain financial services");
    assert.equal(taxIdLabel("100-1234-5678-9003"), "TRN");
    assert.equal(taxIdLabel("GB 123 4567 89"), "Tax ID");
    assert.equal(formatIban("ae070331234567890123456"), "AE07 0331 2345 6789 0123 456");
  });
});

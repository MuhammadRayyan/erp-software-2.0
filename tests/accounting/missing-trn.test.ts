import assert from "node:assert/strict";
import test from "node:test";

// 5% VAT claimed from a supplier without a TRN: pointed out when a page is read, never refused, and gone once the TRN is filled in.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { savePurchaseInvoice, voidPurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { listSuppliersWithoutTrn } = await import("../../src/modules/tax/missing-trn-service");
const { listVatFromAbroad } = await import("../../src/modules/tax/vat-report-service");

const { admin } = await seedDemoData();
const u = admin.id;
const b = createBusiness({ name: "No TRN LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const code = (where: string) => sqlite.prepare(`SELECT id FROM tax_codes WHERE direction IN ('purchases', 'both') AND is_active = 1 AND ${where} LIMIT 1`).pluck().get() as string;
const vat = code("vat_category = 'standard' AND is_recoverable = 1"), noVat = code("vat_category = 'out_of_scope'"), reverse = code("vat_category = 'reverse_charge'");
const supplier = (name: string, extra: object = {}) => createSupplier(b, u, { name, ...extra } as never) as unknown as string;
let next = 0;
const line = (taxCodeId: string) => ({ description: "Work", quantity: "1", unitPrice: "1000", expenseAccountId: "acct-purchases-6100", taxCodeId, discountType: "none", discountValue: "0" });
const bill = (supplierId: string, date = "2026-12-10", taxCodeId = vat, intent: "draft" | "post" = "post") =>
  savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `S-${++next}`, invoiceDate: date, taxDate: date, dueDate: date, lines: [line(taxCodeId)] } as never, intent);
const flagged = (period?: { from: string; to: string }) => listSuppliersWithoutTrn(b, u, period).map(({ name, bills }) => [name, bills]);

test("only posted purchase invoices that claim 5% VAT count, by supplier; the TRN ends it", () => {
  const garage = supplier("No TRN Garage");
  bill(garage, "2026-12-10", noVat);
  bill(garage, "2026-12-10", reverse);
  bill(garage, "2026-12-10", vat, "draft");
  assert.deepEqual(flagged(), []);
  const first = bill(garage);
  bill(garage, "2026-11-10");
  bill(supplier("With TRN", { trn: "100123456700003" }));
  assert.deepEqual(flagged(), [["No TRN Garage", 2]]);
  assert.deepEqual(flagged({ from: "2026-12-01", to: "2026-12-31" }), [["No TRN Garage", 1]]);
  voidPurchaseInvoice(b, u, first);
  assert.deepEqual(flagged(), [["No TRN Garage", 1]]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM vat_data_review").pluck().get(), 0, "nothing is stored");
  sqlite.prepare("UPDATE suppliers SET trn = '100123456700003' WHERE id = ?").run(garage);
  assert.deepEqual(flagged(), []);
});

test("one debited in full no longer claims, and a supplier abroad has his own line", () => {
  const returned = supplier("Returned Goods"), abroad = supplier("Overseas Ltd", { countryCode: "GB" });
  const cancelled = bill(returned);
  saveDebitNote(b, u, { supplierId: returned, purchaseInvoiceId: cancelled, date: "2026-12-11", currencyCode: "AED", lines: [line(vat)] } as never, "post");
  bill(abroad);
  assert.deepEqual(flagged(), []);
  assert.equal(listVatFromAbroad(b, u).length, 1);
});

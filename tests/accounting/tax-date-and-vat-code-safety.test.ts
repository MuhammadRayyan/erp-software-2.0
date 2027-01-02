import assert from "node:assert/strict";
import test from "node:test";
import { businessDay } from "../support/business-day";

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { updateTaxCode } = await import("../../src/modules/accounting/services/tax-code-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const tax = sqlite.prepare("SELECT * FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as Record<string, string>;
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Safety Customer", isActive: true });
const today = businessDay();
const input = (extra: Record<string, unknown> = {}) => ({ customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "150", salesAccountId: income, taxCodeId: tax.id }], ...extra }) as never;
const taxDateOf = (id: string) => (sqlite.prepare("SELECT tax_date AS d FROM sales_invoices WHERE id = ?").get(id) as { d: string }).d;

test("editing an invoice keeps a tax date of its own; one that follows the invoice date still follows it", () => {
  const own = invoices.createInvoice(businessId, userId, input({ taxDate: "2026-11-30" }), "draft");
  invoices.updateInvoice(businessId, userId, own, input({ subject: "Edited" }), "draft");
  assert.equal(taxDateOf(own), "2026-11-30");
  const following = invoices.createInvoice(businessId, userId, input({ invoiceDate: "2026-12-01", dueDate: today }), "draft");
  invoices.updateInvoice(businessId, userId, following, input({ invoiceDate: "2026-12-02", dueDate: today }), "draft");
  assert.equal(taxDateOf(following), "2026-12-02");
});

test("a tax code on posted documents keeps its rate, so cancelling credits exactly what was invoiced", () => {
  const id = invoices.createInvoice(businessId, userId, input({ reference: "LPO-55" }), "post");
  const change = (extra: Record<string, unknown>) => updateTaxCode(businessId, userId, tax.id, {
    name: tax.name, rate: "5", direction: tax.direction, vatCategory: tax.vat_category, isRecoverable: Boolean(tax.is_recoverable), isActive: true,
    salesTaxAccountId: tax.sales_tax_account_id ?? "", purchaseTaxAccountId: tax.purchase_tax_account_id ?? "", ...extra,
  } as never);
  assert.throws(() => change({ rate: "0", vatCategory: "zero_rated" }), /used on posted documents/);
  change({ name: "VAT 5% (renamed)" });

  const note = cancelInvoiceWithCreditNote(businessId, userId, id, { reason: "Cancelled" });
  const stored = sqlite.prepare("SELECT total_minor AS total, tax_minor AS tax, reference FROM sales_credit_notes WHERE id = ?").get(note);
  assert.deepEqual(stored, { total: 15_750, tax: 750, reference: "LPO-55" }, "the customer's PO, not our invoice number");
});

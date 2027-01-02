import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { businessDay } from "../support/business-day";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-invoice-reissue-")),
  BETTER_AUTH_SECRET: "e2e-secret-invoice-reissue",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const { getCorrectionLinks } = await import("../../src/modules/documents/engine/cancel-or-correct");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { createCustomFieldDefinition, getCustomFieldValuesForEntities } = await import("../../src/modules/custom-fields/custom-field-service");
const { copyHeaderCustomFields } = await import("../../src/modules/documents/document-extras");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const incomeAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Portal Customer", isActive: true });

const headerField = createCustomFieldDefinition(businessId, userId, { entityType: "sales_invoice", name: "Portal PO", fieldType: "text" });
const lineField = createCustomFieldDefinition(businessId, userId, { entityType: "sales_invoice_line", name: "Serial", fieldType: "text" });
const creditLineField = createCustomFieldDefinition(businessId, userId, { entityType: "sales_credit_note_line", name: "Return ref", fieldType: "text" });

const today = businessDay();
const invoiceInput = (extra: Record<string, unknown> = {}) =>
  ({
    customerId, invoiceDate: today, dueDate: today, currencyCode: "AED",
    lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: incomeAccount, taxCodeId: salesTax, customFields: { [lineField]: "SN-1" } }],
    ...extra,
  }) as never;
const orderInput = () => ({ customerId, date: today, lines: [{ description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: salesTax }] }) as never;
const headerValues = (id: string) => getCustomFieldValuesForEntities(businessId, userId, "sales_invoice", [id]).get(id) ?? {};
const lineValues = (invoiceId: string) => {
  const lines = invoices.getInvoice(businessId, userId, invoiceId)!.lines;
  return lines.map((line) => line.customFields?.[lineField] ?? "");
};

test("Duplicate copies header and line custom fields and starts unlinked from the order", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, orderInput(), "issue");
  const orderNumber = orders.getSalesOrder(businessId, userId, orderId)!.order.orderNumber;
  const original = invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: orderId, reference: "LPO-77" }), "post", { [headerField]: "PO-77" });
  assert.equal(invoices.getInvoice(businessId, userId, original)!.invoice.salesOrderId, orderId);
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.order.documentStatus, "completed");

  // The order is completed by the original; the copy starts unlinked and waits for its own PO number.
  const copy = invoices.duplicateInvoice(businessId, userId, original);
  copyHeaderCustomFields(businessId, userId, "sales-invoice", original, copy);
  const copied = invoices.getInvoice(businessId, userId, copy)!.invoice;
  assert.equal(copied.salesOrderId, null);
  assert.equal(copied.reference, null);
  assert.notEqual(orderNumber, copied.reference);
  assert.equal(headerValues(copy)[headerField], "PO-77");
  assert.deepEqual(lineValues(copy), ["SN-1"]);
});

test("Duplicate leaves the customer's PO number empty: it was given for one job", () => {
  const original = invoices.createInvoice(businessId, userId, invoiceInput({ reference: "CUST-PO-123" }), "draft");
  const copy = invoices.duplicateInvoice(businessId, userId, original);
  assert.equal(invoices.getInvoice(businessId, userId, copy)!.invoice.reference, null);
});

test("Re-issue voids the invoice with its reason and links a draft copy that keeps the order", () => {
  const orderId = orders.saveSalesOrder(businessId, userId, orderInput(), "issue");
  const original = invoices.createInvoice(businessId, userId, invoiceInput({ salesOrderId: orderId }), "post", { [headerField]: "PO-9" });
  assert.deepEqual(reissue.getReissuePlan(businessId, userId, original), { method: "void" });

  const { newInvoiceId, method } = reissue.reissueInvoice(businessId, userId, original, "Rejected on customer portal");
  assert.equal(method, "void");

  const old = invoices.getInvoice(businessId, userId, original)!.invoice;
  assert.equal(old.documentStatus, "void");
  assert.equal(old.voidReason, "Rejected on customer portal");

  const replacement = invoices.getInvoice(businessId, userId, newInvoiceId)!.invoice;
  assert.equal(replacement.documentStatus, "draft");
  assert.equal(replacement.replacesInvoiceId, original);
  assert.equal(replacement.salesOrderId, orderId, "the replacement takes the voided invoice's place on the order");
  // The order is open again until the replacement is posted (a draft does not complete it).
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.order.documentStatus, "active");
  assert.equal(orders.getSalesOrder(businessId, userId, orderId)!.invoicing.remainingMinor, 0, "the replacement draft holds the order's amount");
  assert.equal(headerValues(newInvoiceId)[headerField], "PO-9");
  assert.deepEqual(lineValues(newInvoiceId), ["SN-1"]);

  const links = getCorrectionLinks(businessId, userId, "sales", original);
  assert.equal(links.replacedBy?.id, newInvoiceId);
  assert.equal(getCorrectionLinks(businessId, userId, "sales", newInvoiceId).replaces?.id, original);

  // The voided original can't be re-issued again.
  assert.equal(reissue.getReissuePlan(businessId, userId, original).method, "blocked");
  assert.throws(() => reissue.reissueInvoice(businessId, userId, original, "again"), /Only a posted sales invoice/);
});

test("Re-issue needs a reason", () => {
  const original = invoices.createInvoice(businessId, userId, invoiceInput(), "post");
  assert.throws(() => reissue.reissueInvoice(businessId, userId, original, "  "), /Enter a reason/);
  assert.equal(invoices.getInvoice(businessId, userId, original)!.invoice.documentStatus, "posted", "nothing changed");
});

test("Re-issue cancels with a credit note when the invoice is in a locked period", () => {
  const original = invoices.createInvoice(businessId, userId, invoiceInput({ invoiceDate: "2026-01-15", dueDate: "2026-02-15" }), "post");
  sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = '2026-01-31' WHERE id = 'default'").run();
  try {
    const plan = reissue.getReissuePlan(businessId, userId, original);
    assert.equal(plan.method, "credit_note");

    const { newInvoiceId, method, creditNoteId } = reissue.reissueInvoice(businessId, userId, original, "Wrong PO number");
    assert.equal(method, "credit_note");
    const note = creditNotes.getCreditNote(businessId, userId, creditNoteId!)!.note;
    assert.equal(note.documentStatus, "posted");
    assert.match(note.reason ?? "", /Wrong PO number/);
    assert.equal(invoices.getInvoice(businessId, userId, original)!.balanceMinor, 0, "the original is settled by the credit note");
    assert.equal(invoices.getInvoice(businessId, userId, newInvoiceId)!.invoice.replacesInvoiceId, original);
  } finally {
    sqlite.prepare("UPDATE business_accounting_settings SET financial_lock_date = NULL WHERE id = 'default'").run();
  }
});

test("An invoice its credit note cancelled already gets a copy, once", () => {
  const original = invoices.createInvoice(businessId, userId, invoiceInput(), "post");
  creditNotes.cancelInvoiceWithCreditNote(businessId, userId, original);
  assert.equal(reissue.getReissuePlan(businessId, userId, original).method, "copy_only");
  const { newInvoiceId, creditNoteId } = reissue.reissueInvoice(businessId, userId, original, "x");
  assert.equal(creditNoteId, null, "no second credit note");
  const { invoiceNumber } = invoices.getInvoice(businessId, userId, newInvoiceId)!.invoice;
  assert.throws(() => reissue.reissueInvoice(businessId, userId, original, "x"), new RegExp(`already has a corrected copy, ${invoiceNumber}\\.`));
});

test("Posting a draft credit note from its page keeps its line custom fields", () => {
  const invoiceId = invoices.createInvoice(businessId, userId, invoiceInput(), "post");
  const noteId = creditNotes.saveCreditNote(businessId, userId, {
    customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, taxDate: today, currencyCode: "AED",
    lines: [{ description: "Return", quantity: "1", unitPrice: "10", salesAccountId: incomeAccount, taxCodeId: salesTax, customFields: { [creditLineField]: "RMA-5" } }],
  } as never, "draft");
  creditNotes.postDraftCreditNote(businessId, userId, noteId);
  const lineId = creditNotes.getCreditNote(businessId, userId, noteId)!.lines[0]!.id;
  assert.equal(getCustomFieldValuesForEntities(businessId, userId, "sales_credit_note_line", [lineId]).get(lineId)?.[creditLineField], "RMA-5");
});

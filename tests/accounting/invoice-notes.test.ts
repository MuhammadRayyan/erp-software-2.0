import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { businessDay } from "../support/business-day";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-invoice-notes-")),
  BETTER_AUTH_SECRET: "e2e-secret-invoice-notes",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sales = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const purchases = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { createReceipt, voidReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyPartyCredit } = await import("../../src/modules/settlement/party-credit-service");
const { recordStatementLineHref } = await import("../../src/modules/banking/statement-line-links");
const { getReceiptFormData } = await import("../../src/modules/receipts/receipt-form-data");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const one = (sql: string) => (sqlite.prepare(sql).get() as { id: string }).id;
const VAT5 = one("SELECT id FROM tax_codes WHERE id = 'tax-uae-vat-5'");
const INCOME = one("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const EXPENSE = one("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const BANK = one("SELECT ledger_account_id AS id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const customer = createCustomer(b, u, { name: "Notes Customer", isActive: true });
const otherCustomer = createCustomer(b, u, { name: "Other Customer", isActive: true });
const supplier = createSupplier(b, u, { name: "Notes Supplier", isActive: true } as never);
const otherSupplier = createSupplier(b, u, { name: "Other Supplier", isActive: true } as never);
const today = businessDay();

const line = (price: string, account: Record<string, string>) => ({ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: VAT5, ...account });
const invoiceInput = (price: string, extra: Record<string, unknown> = {}) => ({ customerId: customer, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line(price, { salesAccountId: INCOME })], ...extra }) as never;
let bills = 0;
const billInput = (price: string, extra: Record<string, unknown> = {}) => ({ supplierId: supplier, supplierInvoiceNumber: `SUP-${++bills}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line(price, { expenseAccountId: EXPENSE })], ...extra }) as never;
const invoice = (price = "100") => sales.createInvoice(b, u, invoiceInput(price), "post");
const idOf = (result: unknown) => (typeof result === "string" ? result : (result as { id: string }).id);
const bill = (price = "100") => idOf(purchases.savePurchaseInvoice(b, u, billInput(price), "post"));
const credit = (invoiceId: string, price: string, intent: "draft" | "post" = "post") => creditNotes.saveCreditNote(b, u, { customerId: customer, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, taxDate: today, currencyCode: "AED", lines: [line(price, { salesAccountId: INCOME })] } as never, intent);
const debit = (billId: string, price: string, intent: "draft" | "post" = "post") => idOf(debitNotes.saveDebitNote(b, u, { supplierId: supplier, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: [line(price, { expenseAccountId: EXPENSE })] } as never, intent));
const receipt = (invoiceId: string, amount: string) => createReceipt(b, u, { customerId: customer, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId, amount }] } as never).id;
const payment = (billId: string, amount: string) => createSupplierPayment(b, u, { supplierId: supplier, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId: billId, amount }] } as never).id;
const view = (id: string) => sales.getInvoice(b, u, id)!;
const billView = (id: string) => purchases.getPurchaseInvoice(b, u, id)!;
/** An invoice paid, then cancelled by a full credit note, then left without its receipt. */
function cancelledWithoutReceipt() {
  const id = invoice();
  const receiptId = receipt(id, "105.00");
  const noteId = creditNotes.cancelInvoiceWithCreditNote(b, u, id);
  return { id, receiptId, noteId, number: creditNotes.getCreditNote(b, u, noteId)!.note.creditNoteNumber };
}

test("a paid invoice cancelled by a credit note lists the note and says it is cancelled, though nothing is allocated", () => {
  const { id, noteId } = cancelledWithoutReceipt();
  const record = view(id);
  assert.deepEqual(record.creditNotes.map((note) => [note.id, note.issued, note.status, note.totalMinor, note.allocatedMinor]), [[noteId, true, "posted", 10_500, null]]);
  assert.deepEqual(record.cancelledBy.map((note) => note.id), [noteId]);
  assert.equal(record.paymentStatus, "paid", "the status word stays as the owner decided");
});

test("an invoice its credit note cancels cannot be voided once its receipt is gone", () => {
  const { id, receiptId, noteId, number } = cancelledWithoutReceipt();
  voidReceipt(b, u, receiptId);
  const refusal = new RegExp(`Credit note ${number} already cancels this invoice\\. Cancel it first\\.$`);
  assert.throws(() => sales.voidInvoice(b, u, id), refusal);
  assert.equal(reissue.canVoidInvoice(b, u, id), false);
  assert.equal(reissue.getReissuePlan(b, u, id).method, "copy_only", "only a corrected copy is left to make");
  assert.match(sales.batchVoidInvoices(b, u, [id]).errors[0].error, refusal, "the list's batch void says the same");
  assert.equal(view(id).invoice.documentStatus, "posted");

  // With the note out of the way the invoice can go.
  creditNotes.voidCreditNote(b, u, noteId);
  assert.deepEqual(view(id).cancelledBy, []);
  assert.equal(reissue.canVoidInvoice(b, u, id), true);
  sales.voidInvoice(b, u, id);
  assert.equal(view(id).invoice.documentStatus, "void");
});

test("an invoice with posted credit notes keeps its customer and does not go below what they took off", () => {
  const id = invoice("100");
  const receiptId = receipt(id, "105.00");
  credit(id, "20");
  credit(id, "10.01");
  voidReceipt(b, u, receiptId);
  assert.equal(sales.allocatedForInvoice(sqlite, id), 3_151, "without the receipt the notes settle their own invoice again");
  assert.deepEqual(view(id).cancelledBy, [], "credited in part is not cancelled");
  assert.throws(() => sales.voidInvoice(b, u, id), /^Error: Credit notes CN-\d+, CN-\d+ are issued against this invoice\. Cancel it on its own page\.$/);
  assert.throws(() => sales.updateInvoice(b, u, id, invoiceInput("100", { customerId: otherCustomer }), "post"), /are issued against this invoice, so its customer stays\. For another customer, cancel it with a corrected copy\./);
  // 30.01 + 5% (1.00 + 0.50) = 31.51 credited.
  assert.throws(() => sales.updateInvoice(b, u, id, invoiceInput("30.00"), "post"), /take AED 31\.51 off this invoice, so its total can't be lower than that/);
  sales.updateInvoice(b, u, id, invoiceInput("30.01"), "post");
  assert.equal(view(id).invoice.totalMinor, 3_151);
  assert.equal(view(id).cancelledBy.length, 2, "now they cover all of it");
});

test("a draft credit note is listed and has to be deleted before a void, and a note applied from another invoice does not cancel this one", () => {
  const drafted = invoice("50");
  const draft = credit(drafted, "50", "draft");
  assert.deepEqual(view(drafted).creditNotes.map((note) => [note.id, note.status]), [[draft, "draft"]]);
  assert.deepEqual(view(drafted).cancelledBy, []);
  // Left behind on a void invoice it could never be posted (bills had this rule already).
  assert.equal(reissue.canVoidInvoice(b, u, drafted), false);
  assert.throws(() => sales.voidInvoice(b, u, drafted), /Credit note DRAFT-\S+ is a draft on this invoice\. Delete or post it first\./);
  creditNotes.deleteCreditNote(b, u, draft);
  assert.equal(reissue.canVoidInvoice(b, u, drafted), true);

  const { id: source, noteId } = cancelledWithoutReceipt();
  const target = invoice("100");
  applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: noteId, documentId: target, amount: "105.00" });
  assert.deepEqual(view(target).creditNotes.map((note) => [note.id, note.issued, note.allocatedMinor]), [[noteId, false, 10_500]]);
  assert.deepEqual(view(target).cancelledBy, [], "it is paid by the credit, not cancelled");
  assert.deepEqual(view(source).cancelledBy.map((note) => note.id), [noteId]);
});

test("a bill its debit note cancels: listed, not voidable, and no other supplier or lower total", () => {
  const id = bill("100");
  const paymentId = payment(id, "105.00");
  const noteId = debit(id, "100");
  const record = billView(id);
  assert.deepEqual(record.debitNotes.map((note) => [note.id, note.issued, note.totalMinor, note.allocatedMinor]), [[noteId, true, 10_500, null]]);
  assert.deepEqual(record.cancelledBy.map((note) => note.id), [noteId]);
  voidSupplierPayment(b, u, paymentId);
  assert.equal(billView(id).paidMinor, 10_500, "without the payment the debit note settles its own bill again");

  assert.throws(() => purchases.voidPurchaseInvoice(b, u, id), /^Error: Debit note \S+ already cancels this purchase invoice\. Cancel it first\.$/);
  assert.throws(() => purchases.savePurchaseInvoice(b, u, billInput("100", { supplierId: otherSupplier }), "post", id), /so its supplier stays/);
  assert.throws(() => purchases.savePurchaseInvoice(b, u, billInput("99.99"), "post", id), /takes AED 105\.00 off this purchase invoice/);

  debitNotes.voidDebitNote(b, u, noteId);
  const draft = debit(id, "1", "draft");
  assert.throws(() => purchases.voidPurchaseInvoice(b, u, id), /is a draft on this purchase invoice\. Delete or post it first/);
  debitNotes.deleteDebitNote(b, u, draft);
  purchases.voidPurchaseInvoice(b, u, id);
  assert.equal(billView(id).invoice.documentStatus, "void");
});

test("receivables and payables still equal the ledger after all of this", () => {
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0);
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0);
});

test("recording a statement line opens the form with the account the line is on, not the first one", () => {
  const options = getReceiptFormData(b, u, "AED").bankAccounts;
  const accounts = sqlite.prepare("SELECT id, ledger_account_id FROM bank_accounts WHERE is_active = 1").all() as { id: string; ledger_account_id: string }[];
  assert.ok(accounts.length > 1);
  for (const account of accounts) {
    const href = recordStatementLineHref(b, { ledgerAccountId: account.ledger_account_id, currency: "AED" }, { id: "line-1", amountMinor: 123_456, transactionDate: "2026-12-01", reference: "A&B #1", description: "From = X" });
    const url = new URL(href, "http://erp.test");
    assert.equal(url.pathname, `/b/${b}/sales/receipts/new`);
    assert.ok(options.some((option) => option.id === url.searchParams.get("bankAccountId")), "the form offers this account");
    assert.equal(url.searchParams.get("amount"), "1234.56");
    assert.equal(url.searchParams.get("reference"), "A&B #1");
    assert.equal(url.searchParams.get("description"), "From = X");
  }
  const out = new URL(recordStatementLineHref(b, { ledgerAccountId: BANK, currency: "AED" }, { id: "line-2", amountMinor: -5, transactionDate: "2026-12-01", reference: null, description: "Fee" }), "http://erp.test");
  assert.equal(out.pathname, `/b/${b}/purchases/payments/new`);
  assert.equal(out.searchParams.get("amount"), "0.05");
});

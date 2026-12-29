import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import test, { afterEach } from "node:test";
import { approvalTest } from "../support/approvals";

// "Cancel or correct" on sales and purchase invoices: which way is offered and
// why, what the dialog says will happen, and that afterwards the money, the
// VAT, the order, the deliveries and the stock are where it said.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const { addDaysIso } = await import("../../src/core/dates");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { applyPartyCredit, listPartyCredits } = await import("../../src/modules/settlement/party-credit-service");
const { createCustomFieldDefinition, getCustomFieldValuesForEntities } = await import("../../src/modules/custom-fields/custom-field-service");
const { listDocumentAttachments, readDocumentAttachment, uploadDocumentAttachment } = await import("../../src/modules/attachments/document-attachment-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const formData = await import("../../src/modules/inventory/stock-document-form-data");
const { deliveryNoteInvoiceInput } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");
const { cancelledInvoiceOf } = await import("../../src/modules/documents/engine/invoice-deliveries");
const { SALES_FULFILMENT, PURCHASE_FULFILMENT } = await import("../../src/modules/documents/engine/order-fulfilment");
const { addDeliveriesToInvoice } = await import("../../src/modules/documents/engine/delivery-links");
const { cancelOrCorrectInvoice, getCancelPlan, getCorrectionLinks } = await import("../../src/modules/documents/engine/cancel-or-correct");

type Side = "sales" | "purchases";
type Choice = "cancel" | "copy";
type Way = "void" | "note" | "none";

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite, paths } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const yesterday = addDaysIso(today, -1);
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const INVENTORY = "acct-inventory-1210";
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
const location = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Cancel Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Cancel Supplier" } as never));
const otherSupplier = idOf(createSupplier(b, u, { name: "The right supplier" } as never));
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
const rate = (rateDate: string, rateToBase: string) => saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "CBUAE", sourceReference: "cancel test" } as never);

let clock = Date.now() - 86_400_000;
const stamp = () => new Date((clock += 1_000)).toISOString();
/** Two saves can share a millisecond here, never in use: each document is a second after the one before. */
const dated = (table: string, id: string) => {
  const at = stamp();
  sqlite.prepare(`UPDATE ${table} SET created_at = ? ${table.endsWith("invoices") ? ", posted_at = CASE WHEN posted_at IS NULL THEN NULL ELSE ? END" : ""} WHERE id = ?`).run(at, ...(table.endsWith("invoices") ? [at] : []), id);
  return id;
};
type Line = { itemId?: string; description: string; quantity: string; unitPrice?: string; [key: string]: unknown };
const work: Line = { description: "Work", quantity: "1" };
const priced = (lines: Line[], extra: object) => lines.map((line) => ({ discountType: "none", discountValue: "0", unitPrice: "100", ...extra, ...line }));
const invoice = (lines: Line[] = [work], extra: object = {}, intent: "draft" | "post" = "post") =>
  dated("sales_invoices", invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { salesAccountId: INCOME, taxCodeId: VAT }), ...extra } as never, intent));
let supplierNo = 0;
const bill = (lines: Line[] = [work], extra: object = {}, intent: "draft" | "post" = "post") =>
  dated("purchase_invoices", idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `S-${++supplierNo}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced(lines, { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }), ...extra } as never, intent)));
const receipt = (invoiceId: string, amount: string) => createReceipt(b, u, { customerId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId, amount }] } as never).id;
const payment = (billId: string, amount: string, extra: object = {}) => createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId: billId, amount }], ...extra } as never).id;
const newItem = (name: string) => idOf(saveInventoryItem(b, u, {
  sku: `CNC-${randomUUID().slice(0, 6)}`, name, unitId: pluck<string>("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10",
  salesAccountId: INCOME, inventoryAssetAccountId: INVENTORY, costOfSalesAccountId: "acct-cost-sales-5000", isActive: true,
} as never));
const deliver = (lines: Line[], extra: object = {}) => dated("delivery_notes", deliveries.saveDeliveryNote(b, u, { customerId, date: today, locationId: location, updatesStock: false, lines, ...extra } as never, "post"));
const receive = (lines: (Line & { unitCost?: string })[], extra: object = {}) => dated("goods_receipts", receipts.saveGoodsReceipt(b, u, { supplierId, date: today, locationId: location, lines: lines.map((line) => ({ unitCost: "10", ...line })), ...extra } as never, "post"));

const NUMBERS: Record<string, string> = { sales_invoices: "invoice_number", purchase_invoices: "internal_number", sales_credit_notes: "credit_note_number", debit_notes: "debit_note_number", delivery_notes: "delivery_number", goods_receipts: "receipt_number" };
const nr = (id: string) => Object.entries(NUMBERS).map(([table, column]) => pluck<string | undefined>(`SELECT ${column} FROM ${table} WHERE id = ?`, id)).find(Boolean)!;
const on = (id: string) => pluck<string | null>("SELECT sales_invoice_id FROM delivery_notes WHERE id = ? UNION ALL SELECT purchase_invoice_id FROM goods_receipts WHERE id = ?", id, id);
const statusOf = (id: string) => pluck<string>("SELECT document_status FROM sales_invoices WHERE id = ? UNION ALL SELECT document_status FROM purchase_invoices WHERE id = ?", id, id);
const activity = (id: string) => pluck<string>("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", id);
const plan = (side: Side, id: string, by = u) => getCancelPlan(b, by, side, id);
const outcome = (side: Side, id: string, choice: Choice, way: Way, by = u) => plan(side, id, by).outcomes.find((entry) => entry.choice === choice && entry.way === way);
const offered = (side: Side, id: string, by = u) => plan(side, id, by).outcomes.map((entry) => `${entry.choice}:${entry.way}${entry.blocked ? " blocked" : ""}`);
const run = (side: Side, id: string, choice: Choice, way: Way, reason = "", by = u) => cancelOrCorrectInvoice(b, by, side, id, { choice, way, reason });
const gap = () => pluck<number>("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?", INVENTORY)
  - pluck<number>("SELECT COALESCE(SUM(m.value_delta_minor), 0) FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id WHERE i.inventory_asset_account_id = ?", INVENTORY);
/** Runs with the books closed up to yesterday; the documents given are dated yesterday first. */
const closed = <T>(ids: string[], work_: () => T): T => {
  for (const table of ["sales_invoices", "purchase_invoices"]) for (const id of ids) sqlite.prepare(`UPDATE ${table} SET invoice_date = ? WHERE id = ?`).run(yesterday, id);
  setFinancialLockDate(b, u, yesterday);
  try {
    return work_();
  } finally {
    setFinancialLockDate(b, u, null);
  }
};
const vatInput = () => pluck<number>("SELECT COALESCE(SUM(vat_amount_minor), 0) FROM tax_entries WHERE direction = 'purchases'");

afterEach(() => {
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.equal(pluck("SELECT COUNT(*) FROM (SELECT 1 FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor))"), 0, "every journal balances");
  assert.equal(getReceivablesAging(b, u).tieOut.differenceMinor, 0, "receivables equal the ledger");
  assert.equal(getPayablesAging(b, u).tieOut.differenceMinor, 0, "payables equal the ledger");
});

test("sales, both ways open: asked whether the customer has it; emailed says yes; a void needs no reason", () => {
  const id = invoice();
  const n = nr(id);
  assert.deepEqual(plan("sales", id).question, { yes: false });
  assert.deepEqual(offered("sales", id), ["cancel:void", "cancel:note", "copy:void", "copy:note"]);
  assert.deepEqual(outcome("sales", id, "cancel", "void"), { choice: "cancel", way: "void", lines: [`${n} is voided. It stays in the list and no longer counts.`], blocked: null, reasonRequired: false });
  assert.deepEqual(outcome("sales", id, "cancel", "note"), { choice: "cancel", way: "note", lines: ["A credit note for the full AED 105.00 is issued today."], blocked: null, reasonRequired: true });
  assert.deepEqual(outcome("sales", id, "copy", "void")!.lines, [`${n} is voided. It stays in the list and no longer counts.`, "A draft copy with a new number opens for you to correct and post."]);

  const mail = sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, subject, body_html, body_text, status, related_entity_type, related_entity_id, created_by, created_at) VALUES (?, 'm', 'a@b.c', 'd@e.f', 's', '', '', ?, 'sales_invoice', ?, ?, ?)");
  mail.run(randomUUID(), "failed", id, u, stamp());
  assert.deepEqual(plan("sales", id).question, { yes: false }, "an email that did not go out");
  mail.run(randomUUID(), "sent", id, u, stamp());
  assert.deepEqual(plan("sales", id).question, { yes: true });

  assert.throws(() => run("sales", id, "cancel", "note", "  "), /Enter a reason/);
  assert.throws(() => run("sales", id, "copy", "void"), /Enter a reason/);
  assert.deepEqual(run("sales", id, "cancel", "void"), { noteId: null, copyId: null });
  assert.equal(statusOf(id), "void");
  assert.deepEqual(offered("sales", id), ["cancel:none blocked"]);
});

test("sales, paid in part: credit note only, the money becomes customer credit and is offered on the corrected copy", () => {
  const id = invoice([{ description: "Work", quantity: "3", unitPrice: "33.33" }], { amountsIncludeTax: true, documentDiscountType: "percentage", documentDiscountValue: "7" });
  const total = pluck<number>("SELECT total_minor FROM sales_invoices WHERE id = ?", id);
  const receiptId = receipt(id, "40.00");
  assert.equal(plan("sales", id).question, null, "one way only, so nothing is asked");
  const full = `AED ${(total / 100).toFixed(2)}`;
  assert.deepEqual(outcome("sales", id, "cancel", "note")!.lines, [`A credit note for the full ${full} is issued today. ${nr(id)} can't be voided, because receipts or credit are applied to it.`, "AED 40.00 already applied to it becomes customer credit. You can refund it or use it on another invoice."]);
  assert.match(outcome("sales", id, "copy", "note")!.lines[1], /use it on the corrected copy\.$/);

  const { noteId, copyId } = run("sales", id, "copy", "note", "Wrong price");
  assert.deepEqual([pluck("SELECT total_minor FROM sales_credit_notes WHERE id = ?", noteId), statusOf(copyId!)], [total, "draft"]);
  assert.match(pluck<string>("SELECT reason FROM sales_credit_notes WHERE id = ?", noteId), /: Wrong price$/);
  assert.equal(pluck("SELECT SUM(amount_minor) FROM receipt_allocations WHERE receipt_id = ?", receiptId), 4_000, "the receipt stays on the original");
  assert.deepEqual(getCorrectionLinks(b, u, "sales", copyId!).replaces?.id, id);
  assert.equal(getCorrectionLinks(b, u, "sales", id).replacedBy?.id, copyId);
  invoices.postInvoice(b, u, copyId!);
  const credits = listPartyCredits(b, u, "customer", customerId, { applicableToDocumentId: copyId! } as never).filter((credit) => credit.sourceId === noteId);
  assert.deepEqual(credits.map((credit) => credit.unallocatedMinor), [4_000]);
  applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: noteId!, documentId: copyId!, amount: "40.00" });
  assert.equal(invoices.getInvoice(b, u, copyId!)!.balanceMinor, total - 4_000);
  assert.equal(invoices.getInvoice(b, u, id)!.balanceMinor, 0);
});

test("sales, cancelled already: a corrected copy alone, with its order and its delivery notes; the note's message says so", () => {
  const orderId = orders.saveSalesOrder(b, u, { customerId, date: today, lines: priced([work], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "issue");
  const id = invoice([work], { salesOrderId: orderId });
  const noteId = deliver([work]);
  addDeliveriesToInvoice(b, u, "delivery-note", id, [noteId]);
  assert.deepEqual(outcome("sales", id, "cancel", "void")!.lines[1], `Delivery note ${nr(noteId)} comes off it and can be invoiced again.`);
  assert.deepEqual(outcome("sales", id, "cancel", "note")!.lines[1], `Delivery note ${nr(noteId)} stays on it. To invoice the goods again, make a corrected copy.`);
  const { noteId: creditId, copyId: none } = run("sales", id, "cancel", "note", "Not needed");
  assert.deepEqual([none, on(noteId)], [null, id]);
  assert.throws(() => deliveryNoteInvoiceInput(b, u, noteId, undefined), { message: `Delivery note ${nr(noteId)} is already on sales invoice ${nr(id)}. That invoice is cancelled: make a corrected copy of it with Cancel or correct.` });

  assert.deepEqual(plan("sales", id), { question: null, outcomes: [{ links: [{ number: nr(creditId!), path: `sales/credit-notes/${creditId}` }], choice: "copy", way: "none", lines: [`${nr(id)} stays cancelled with credit note ${nr(creditId!)}. A draft copy with a new number opens for you to correct and post.`, `Delivery note ${nr(noteId)} goes to the copy.`], blocked: null, reasonRequired: true }] });
  for (const way of ["void", "note"] as const) assert.throws(() => run("sales", id, "cancel", way, "Twice"), /has changed since this window was opened/);
  const { copyId } = run("sales", id, "copy", "none", "Needed after all");
  assert.deepEqual([on(noteId), pluck("SELECT sales_order_id FROM sales_invoices WHERE id = ?", copyId)], [copyId, orderId]);
  assert.equal(pluck("SELECT COUNT(*) FROM sales_credit_notes WHERE source_invoice_id = ?", id), 1);
  assert.deepEqual(plan("sales", id).outcomes.map((entry) => entry.blocked), [`${nr(id)} already has a corrected copy, ${nr(copyId!)}.`]);
  // The copy given up again: the note goes back, and another copy can be made.
  invoices.deleteInvoice(b, u, copyId!);
  assert.deepEqual([on(noteId), offered("sales", id)], [id, ["copy:none"]]);
});

test("sales, why it can't be voided: closed period, finalized VAT return, another VAT period, stock delivered", () => {
  const because = (id: string) => /can't be voided, because (.+)\.$/.exec(outcome("sales", id, "cancel", "note")!.lines[0])?.[1];
  const id = invoice();
  closed([id], () => assert.equal(because(id), "it is in a closed period"));

  const [first, last] = [invoice([work], { invoiceDate: yesterday, dueDate: today }), invoice()];
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(yesterday);
  assert.equal(because(first), "its VAT return is finalized");
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ? WHERE id = 'default'").run(today);
  assert.equal(outcome("sales", last, "cancel", "note")!.blocked, `This VAT period is finalized, up to ${formatDate(today)}. Choose a later date, or reopen the period in UAE VAT return.`, "neither way");
  assert.throws(() => run("sales", last, "cancel", "note", "x"), /VAT period is finalized/);
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = NULL WHERE id = 'default'").run();

  sqlite.prepare("INSERT INTO vat_periods (id, period_reference, start_date, end_date, filing_due_date, created_at, updated_at) VALUES ('p-old', 'P-OLD', ?, ?, ?, 'x', 'x')").run(addDaysIso(yesterday, -30), yesterday, today);
  assert.equal(because(first), undefined, "an older return that is still open is no obstacle");
  sqlite.prepare("DELETE FROM vat_periods WHERE id = 'p-old'").run();

  const item = newItem("Lamp");
  receive([{ itemId: item, description: "Lamp", quantity: "5" }]);
  const goods = invoice([{ itemId: item, description: "Lamp", quantity: "2" }]);
  const moved = dated("delivery_notes", deliveries.saveDeliveryNote(b, u, { ...formData.newDeliveryNoteInput(b, u, { invoiceId: goods }), locationId: location, updatesStock: true } as never, "post"));
  assert.equal(because(goods), `delivery note ${nr(moved)} moved stock for this sales invoice`);
  const { copyId } = run("sales", goods, "copy", "note", "Wrong address");
  assert.equal(on(moved), copyId, "delivered goods are invoiced on the copy");
});

test("notes on it already: a draft goes first, and after a part credit the rest is credited", () => {
  const id = invoice();
  const credit = (price: string, intent: "draft" | "post") => creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: today, taxDate: today, currencyCode: "AED", lines: priced([{ ...work, unitPrice: price }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, intent);
  const draft = credit("10", "draft");
  assert.deepEqual(plan("sales", id).outcomes.map((entry) => entry.blocked), [`Credit note ${nr(draft)} is a draft on this invoice. Delete or post it first.`]);
  creditNotes.deleteCreditNote(b, u, draft);
  const part = credit("10", "post");
  assert.deepEqual([plan("sales", id).question, offered("sales", id)], [null, ["cancel:note", "copy:note"]], "the customer has the first note, so nothing is voided");
  assert.deepEqual(outcome("sales", id, "cancel", "note")!.lines, [`A credit note for the rest, AED 94.50, is issued today. Credit note ${nr(part)} for AED 10.50 stays.`]);
  assert.deepEqual(outcome("sales", id, "cancel", "note")!.links, [{ number: nr(part), path: `sales/credit-notes/${part}` }]);
  const { noteId } = run("sales", id, "cancel", "note", "Not needed");
  assert.equal(pluck("SELECT total_minor FROM sales_credit_notes WHERE id = ?", noteId), 9_450);
  assert.deepEqual(offered("sales", id), ["copy:none"], "credited in full by two notes");

});

test("a future-dated invoice is not credited before its own date", () => {
  const later = addDaysIso(today, 5);
  const id = invoice([work], { invoiceDate: later, dueDate: later });
  const { noteId } = run("sales", id, "cancel", "note", "Too early");
  assert.equal(pluck("SELECT date FROM sales_credit_notes WHERE id = ?", noteId), later);
});

test("what changed meanwhile, or fails half way, changes nothing", () => {
  const id = invoice();
  assert.deepEqual(plan("sales", id).question, { yes: false });
  receipt(id, "5.00");
  assert.throws(() => run("sales", id, "cancel", "void"), { message: `${nr(id)} has changed since this window was opened. Close it and try again.` });
  assert.equal(statusOf(id), "posted");

  const billId = bill();
  const paymentId = payment(billId, "105.00");
  // The void goes through, the copy does not.
  const setCategory = (category: string | null) => sqlite.prepare("UPDATE tax_codes SET vat_category = ? WHERE id = ?").run(category, VAT_IN);
  setCategory(null);
  const before = pluck("SELECT COUNT(*) FROM journal_entries");
  assert.throws(() => run("purchases", billId, "copy", "void", "Wrong price"), /needs a VAT category/);
  setCategory("standard");
  assert.deepEqual([statusOf(billId), pluck("SELECT COUNT(*) FROM supplier_payment_allocations WHERE payment_id = ?", paymentId), pluck("SELECT COUNT(*) FROM journal_entries")], ["posted", 1, before]);
});

approvalTest("rights and approval: nobody cancels alone what they could not have posted alone", async () => {
  const member = async (name: string, sales: string[], requiresApproval = false) =>
    (await createAndAddBusinessUser(b, u, { name, email: `${name}@cancel.test`, password: "password123", role: "standard", capabilities: { sales, purchases: sales }, requiresApproval } as never)).userId;
  const [viewer, voider, poster, bound] = [await member("viewer", ["view"]), await member("voider", ["view", "delete"]), await member("poster", ["view", "create", "edit", "post"]), await member("bound", ["view", "create", "edit", "post", "delete"], true)];
  const id = invoice();
  assert.deepEqual(offered("sales", id, voider), ["cancel:void", "cancel:note blocked", "copy:void blocked", "copy:note blocked"]);
  assert.ok(plan("sales", id, voider).question, "still asked: a void is wrong when the customer has it");
  assert.deepEqual(offered("sales", id, poster), ["cancel:note", "copy:note"]);
  assert.match(outcome("sales", id, "cancel", "note", poster)!.lines[0], /because you don't have the right to void it\.$/);
  assert.equal(outcome("sales", id, "cancel", "note", bound)!.blocked, "Ask an approver to cancel this invoice.");
  assert.deepEqual(plan("sales", id, viewer).outcomes.map((entry) => entry.blocked), ["You don't have the right to post credit notes. Ask someone who does.", "You don't have the right to post credit notes. Ask someone who does."]);
  for (const way of ["void", "note"] as const) assert.throws(() => run("sales", id, "cancel", way, "x", viewer), /PERMISSION_DENIED/);
  assert.throws(() => run("sales", id, "cancel", "note", "x", bound), /Ask an approver to cancel this invoice/);
  assert.equal(statusOf(id), "posted");

  const billId = bill();
  assert.deepEqual(plan("purchases", billId, poster).outcomes.map((entry) => entry.blocked), ["You don't have the right to void purchase invoices. Ask someone who does."], "a debit note is no way round it");
  closed([billId], () => assert.equal(outcome("purchases", billId, "cancel", "note", bound)!.blocked, "Ask an approver to cancel this purchase invoice."));
  run("sales", id, "cancel", "note", "Not needed", poster);
});

test("a paid bill is voided: its payments, and credit from another bill, come off first and stay as supplier credit", () => {
  const source = bill();
  const sourcePayment = payment(source, "105.00");
  const debitId = idOf(debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: source, date: today, currencyCode: "AED", lines: priced([{ ...work, unitPrice: "20" }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post"));
  const id = bill();
  const paymentId = payment(id, "60.00");
  applyPartyCredit(b, u, "supplier", { sourceKind: "note", sourceId: debitId, documentId: id, amount: "21.00" });
  assert.equal(plan("purchases", id).question, null);
  assert.deepEqual(outcome("purchases", id, "cancel", "void")!.lines, [`${nr(id)} is voided. It stays in the list and no longer counts.`, "AED 81.00 already applied to it stays as supplier credit. You can use it on another purchase invoice, or record a refund."]);
  const vat = vatInput();
  run("purchases", id, "cancel", "void", "Sent twice");
  assert.deepEqual([statusOf(id), pluck("SELECT void_reason FROM purchase_invoices WHERE id = ?", id), vatInput()], ["void", "Sent twice", vat - 500]);
  const left = (sourceId: string) => listPartyCredits(b, u, "supplier", supplierId).find((credit) => credit.sourceId === sourceId)?.unallocatedMinor;
  assert.deepEqual([left(paymentId), left(debitId), left(sourcePayment)], [6_000, 2_100, undefined]);
  assert.match(activity(paymentId), new RegExp(`^Removed AED 60\\.00 of \\S+ from ${nr(id)}$`));
  assert.equal(activity(id), `Voided purchase invoice ${nr(id)} (Sent twice)`);
});

test("a paid bill in US dollars: the exchange difference goes with the payment, and the copy keeps date and rate", () => {
  rate(yesterday, "3.700000");
  rate(today, "3.672500");
  const id = bill([work], { currencyCode: "USD", invoiceDate: yesterday, dueDate: today, exchangeRateToBase: "3.700000", exchangeRateDate: yesterday, exchangeRateSource: "CBUAE" });
  const usdBank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1");
  payment(id, "105.00", { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: today, exchangeRateSource: "CBUAE", bankAccountId: usdBank });
  const { copyId } = run("purchases", id, "copy", "void", "Wrong account");
  assert.deepEqual(sqlite.prepare("SELECT invoice_date, tax_date, exchange_rate_to_base AS rate FROM purchase_invoices WHERE id = ?").get(copyId), { invoice_date: yesterday, tax_date: yesterday, rate: "3.700000" });
  bills.postPurchaseInvoiceDoc(b, u, copyId!);
  assert.equal(statusOf(copyId!), "posted");

  // A sales copy is dated today: it takes the rate that counts today, the last one published when there is none for today.
  const old = invoice([work], { currencyCode: "USD", invoiceDate: yesterday, dueDate: today, exchangeRateToBase: "3.700000", exchangeRateDate: yesterday, exchangeRateSource: "CBUAE" });
  const { copyId: salesCopy } = run("sales", old, "copy", "void", "Wrong rate");
  assert.equal(pluck("SELECT exchange_rate_to_base FROM sales_invoices WHERE id = ?", salesCopy), "3.672500");
  sqlite.prepare("UPDATE exchange_rates SET rate_date = '2020-01-01' WHERE currency_code = 'USD' AND rate_date = ?").run(today);
  const dateless = invoice([work], { currencyCode: "USD", invoiceDate: yesterday, dueDate: today, exchangeRateToBase: "3.700000", exchangeRateDate: yesterday, exchangeRateSource: "CBUAE" });
  assert.equal(outcome("sales", dateless, "copy", "void")!.blocked, null);
  assert.equal(outcome("sales", dateless, "cancel", "void")!.blocked, null);
  const { copyId: later } = run("sales", dateless, "copy", "void", "Wrong price");
  assert.deepEqual(sqlite.prepare("SELECT invoice_date, exchange_rate_to_base AS rate, exchange_rate_date AS day FROM sales_invoices WHERE id = ?").get(later), { invoice_date: today, rate: "3.700000", day: yesterday });
});

test("a corrected bill: same supplier number, order, receipts, fields and files; its stock follows the copy's cost", async () => {
  const start = gap();
  const field = createCustomFieldDefinition(b, u, { entityType: "purchase_invoice", name: "Site", fieldType: "text" });
  const item = newItem("Pump");
  const orderId = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, currencyCode: "AED", lines: priced([{ itemId: item, description: "Pump", quantity: "3", unitPrice: "40" }], { taxCodeId: VAT_IN }) } as never, "issue"));
  const input = formData.newGoodsReceiptInput(b, u, { orderId });
  const receiptId = dated("goods_receipts", receipts.saveGoodsReceipt(b, u, { ...input, locationId: location } as never, "post"));
  const lines = [{ itemId: item, description: "Pump", quantity: "3", unitPrice: "40" }];
  const id = bill(lines, { purchaseOrderId: orderId, supplierInvoiceNumber: "PUMP-77", customFields: { [field]: "Marina" }, invoiceDate: yesterday });
  addDeliveriesToInvoice(b, u, "goods-receipt", id, [receiptId]);
  assert.equal(gap(), start);
  await uploadDocumentAttachment(b, u, "purchase_invoice", id, new File([Buffer.from("%PDF-1.4 supplier bill\n%%EOF")], "bill.pdf", { type: "application/pdf" }));
  const scanPath = `bill-scans/${randomUUID()}`;
  (await import("../../src/core/files/stored-files")).writeStoredFile(paths.attachments, scanPath, Buffer.from("%PDF-1.4 scan"));
  sqlite.prepare("INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, purchase_invoice_id, uploaded_by, created_at, updated_at) VALUES (?, 'scan.pdf', ?, 'application/pdf', 13, 'used', ?, ?, ?, ?)").run(randomUUID(), scanPath, id, u, stamp(), stamp());
  assert.deepEqual(outcome("purchases", id, "copy", "void")!.lines.slice(1), [`Goods receipt ${nr(receiptId)} goes to the copy.`, "A draft copy with a new number opens for you to correct and post."]);

  const { copyId } = run("purchases", id, "copy", "void", "Wrong price");
  assert.equal(activity(id), `Made corrected copy ${nr(copyId!)} of purchase invoice ${nr(id)} (Wrong price)`);
  const copy = sqlite.prepare("SELECT supplier_invoice_number AS number, purchase_order_id AS orderId, replaces_invoice_id AS replaces, invoice_date AS date FROM purchase_invoices WHERE id = ?").get(copyId);
  assert.deepEqual(copy, { number: "PUMP-77", orderId, replaces: id, date: yesterday });
  assert.deepEqual(getCorrectionLinks(b, u, "purchases", id), { reason: "Wrong price", replaces: null, replacedBy: { id: copyId, number: nr(copyId!) } });
  assert.deepEqual([on(receiptId), getCustomFieldValuesForEntities(b, u, "purchase_invoice", [copyId!]).get(copyId!)?.[field]], [copyId, "Marina"]);
  const files = (billId: string) => listDocumentAttachments(b, u, "purchase_invoice", billId);
  assert.deepEqual(files(copyId!).map((file) => [file.kind, file.name]), [["bill", "scan.pdf"], ["file", "bill.pdf"]]);

  // Posted at another price: stock and ledger still agree.
  const { invoice: header } = bills.getPurchaseInvoice(b, u, copyId!)!;
  bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: header.supplierInvoiceNumber, purchaseOrderId: orderId, invoiceDate: header.invoiceDate, dueDate: header.dueDate, currencyCode: "AED", lines: priced([{ ...lines[0], unitPrice: "33.33" }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post", copyId!);
  assert.deepEqual([gap(), pluck("SELECT SUM(value_delta_minor) FROM inventory_movements WHERE item_id = ?", item), pluck("SELECT status FROM purchase_orders WHERE id = ?", orderId)], [start, 9_999, "issued"]);

  // Each has its own files: a second copy deleted takes only its own.
  const second = run("purchases", copyId!, "copy", "void", "Again").copyId!;
  bills.deletePurchaseInvoice(b, u, second);
  assert.equal(on(receiptId), null, "both originals are void, so the goods can be billed again");
  for (const file of files(copyId!)) assert.ok(readDocumentAttachment(b, u, "purchase_invoice", copyId!, file.id)!.data?.length);
  assert.ok(existsSync(path.join(paths.attachments, scanPath)));
});

approvalTest("settled by credit alone: nobody says money was received; receipts and payments waiting for approval are named", async () => {
  const other = invoice();
  receipt(other, "105.00");
  const credited = creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: other, date: today, taxDate: today, currencyCode: "AED", lines: priced([{ ...work, unitPrice: "50" }], { salesAccountId: INCOME, taxCodeId: VAT }) } as never, "post");
  const id = invoice();
  applyPartyCredit(b, u, "customer", { sourceKind: "note", sourceId: credited, documentId: id, amount: "52.50" });
  assert.deepEqual(outcome("sales", id, "cancel", "note")!.lines, [`A credit note for the full AED 105.00 is issued today. ${nr(id)} can't be voided, because receipts or credit are applied to it.`, "AED 52.50 already applied to it becomes customer credit. You can refund it or use it on another invoice."]);

  const bound = (await createAndAddBusinessUser(b, u, { name: "Cashier", email: "cashier@cancel.test", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit", "post"], purchases: ["view", "create", "edit", "post"] }, requiresApproval: true } as never)).userId;
  const waits = (invoiceId: string, amount: string) => createReceipt(b, bound, { customerId, date: today, bankAccountId: BANK, amount, allocations: [{ invoiceId, amount }] } as never).id;
  const number = (receiptId: string) => pluck<string>("SELECT receipt_number FROM receipts WHERE id = ?", receiptId);
  const open = invoice();
  const first = waits(open, "5.00");
  assert.equal(pluck("SELECT document_status FROM receipts WHERE id = ?", first), "pending_approval");
  const line = `Receipt ${number(first)} is waiting for approval and can't be posted until ${nr(open)} is taken off it.`;
  for (const [choice, way] of [["cancel", "void"], ["cancel", "note"], ["copy", "void"], ["copy", "note"]] as const) assert.equal(outcome("sales", open, choice, way)!.lines[1], line);
  const second = waits(open, "6.00");
  assert.equal(outcome("sales", open, "cancel", "void")!.lines[1], `Receipts ${number(first)} and ${number(second)} are waiting for approval and can't be posted until ${nr(open)} is taken off them.`);

  const billId = bill();
  const paymentId = createSupplierPayment(b, bound, { supplierId, date: today, bankAccountId: BANK, amount: "5.00", allocations: [{ invoiceId: billId, amount: "5.00" }] } as never).id;
  assert.deepEqual(outcome("purchases", billId, "cancel", "void")!.lines.slice(1), [`Payment ${pluck("SELECT payment_number FROM supplier_payments WHERE id = ?", paymentId)} is waiting for approval and can't be posted until ${nr(billId)} is taken off it.`]);
});

test("a delivery note or goods receipt on a cancelled invoice says how to invoice the goods again", () => {
  const advice = (id: string) => cancelledInvoiceOf(sqlite, SALES_FULFILMENT, id)?.advice ?? cancelledInvoiceOf(sqlite, PURCHASE_FULFILMENT, id)?.advice ?? null;
  const copyIt = "To invoice these goods again, make a corrected copy of it.";
  const id = invoice();
  const noteId = deliver([work]);
  assert.equal(advice(noteId), null, "on no invoice");
  addDeliveriesToInvoice(b, u, "delivery-note", id, [noteId]);
  assert.equal(advice(noteId), null, "on a live one");
  run("sales", id, "cancel", "note", "Not needed");
  assert.equal(advice(noteId), copyIt);
  const { copyId } = run("sales", id, "copy", "none", "Needed after all");
  assert.equal(advice(noteId), null, "it went to the copy");
  sqlite.prepare("UPDATE delivery_note_lines SET sales_invoice_line_id = NULL WHERE delivery_note_id = ?").run(noteId);
  sqlite.prepare("UPDATE delivery_notes SET sales_invoice_id = ? WHERE id = ?").run(id, noteId);
  assert.equal(advice(noteId), null, "one left on an original that has its copy");
  invoices.deleteInvoice(b, u, copyId!);
  assert.equal(advice(noteId), copyIt, "the copy is gone");
  deliveries.voidDeliveryNote(b, u, noteId);
  assert.equal(advice(noteId), null, "void");

  // A bill debited in full: with stock there is no copy to make before the debit note is void.
  const debited = (lines: Line[]) => {
    const billId = bill(lines);
    const receiptId = receive([{ description: "Cleaning", quantity: "1" }]);
    addDeliveriesToInvoice(b, u, "goods-receipt", billId, [receiptId]);
    debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED", lines: priced([work], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post");
    return { billId, receiptId };
  };
  const free = debited([{ ...work, description: "Cleaning" }]);
  assert.deepEqual([advice(free.receiptId), offered("purchases", free.billId)], [copyIt, ["copy:none"]]);
  const stock = debited([{ itemId: newItem("Consulting"), description: "Consulting", quantity: "1" }]);
  assert.deepEqual([advice(stock.receiptId), offered("purchases", stock.billId)], ["To invoice these goods again, void its debit note, then use Cancel or correct on it.", ["copy:none blocked"]]);
});

test("a bill in a closed period: a full debit note, and its copy takes the supplier's number and receipts over", () => {
  const id = bill([{ description: "Cleaning", quantity: "0.33", unitPrice: "99.99", discountType: "percentage", discountValue: "7.5" }, { ...work, unitPrice: "10.01" }], { supplierInvoiceNumber: "CLEAN-1", amountsIncludeTax: true, documentDiscountType: "fixed", documentDiscountValue: "1.37" });
  const total = pluck<number>("SELECT total_minor FROM purchase_invoices WHERE id = ?", id);
  const proof = receive([{ description: "Cleaning", quantity: "0.33" }]);
  addDeliveriesToInvoice(b, u, "goods-receipt", id, [proof]);
  payment(id, "5.00");
  const { noteId, copyId } = closed([id], () => {
    assert.deepEqual(outcome("purchases", id, "copy", "note")!.lines, [
      `A debit note for the full AED ${(total / 100).toFixed(2)} is issued today. ${nr(id)} can't be voided, because it is in a closed period.`,
      "AED 5.00 already applied to it becomes supplier credit. You can use it on the corrected copy, or record a refund.",
      `Goods receipt ${nr(proof)} goes to the copy.`, "A draft copy with a new number opens for you to correct and post.",
    ]);
    const result = run("purchases", id, "copy", "note", "Wrong supplier");
    assert.equal(pluck("SELECT invoice_date FROM purchase_invoices WHERE id = ?", result.copyId), today, "its own date is closed");
    return result;
  });
  assert.deepEqual(sqlite.prepare("SELECT total_minor AS total, notes, document_status AS status FROM debit_notes WHERE id = ?").get(noteId), { total, notes: "Cancellation of invoice CLEAN-1: Wrong supplier", status: "posted" });
  assert.deepEqual([bills.getPurchaseInvoice(b, u, id)!.cancelledBy.map((note) => note.id), on(proof), pluck("SELECT supplier_invoice_number FROM purchase_invoices WHERE id = ?", copyId)], [[noteId], copyId, "CLEAN-1"]);
  bills.postPurchaseInvoiceDoc(b, u, copyId!);
  assert.throws(() => bill([work], { supplierInvoiceNumber: "clean-1" }), /Supplier invoice number clean-1 is already on PI-\d+\.$/, "the copy holds the number now");
  assert.throws(() => debitNotes.voidDebitNote(b, u, noteId!), { message: `${nr(id)} has a corrected copy, ${nr(copyId!)}. Void or delete ${nr(copyId!)} first.` });

  // The copy voided: the receipt goes back to the bill, which is cancelled but not void.
  run("purchases", copyId!, "cancel", "void");
  assert.equal(on(proof), id);
  assert.equal(activity(proof), `Moved goods receipt ${nr(proof)} back to purchase invoice ${nr(id)} from its voided corrected copy ${nr(copyId!)}`);
  // Again, for another supplier: the receipt is not theirs.
  const again = run("purchases", id, "copy", "none", "Wrong supplier").copyId!;
  assert.equal(on(proof), again);
  bills.savePurchaseInvoice(b, u, { supplierId: otherSupplier, supplierInvoiceNumber: "CLEAN-1", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: priced([work], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "draft", again);
  assert.equal(on(proof), id);
  bills.deletePurchaseInvoice(b, u, again);
  debitNotes.voidDebitNote(b, u, noteId!);
  assert.equal(bills.getPurchaseInvoice(b, u, id)!.cancelledBy.length, 0);
});

const NO_DEBIT_NOTE = "It has inventory items, and a debit note can't take their cost off the inventory account. Reopen the closed period or VAT return, then void it.";

test("a bill with stock: never by debit note, and a receipt made from it goes first", () => {
  const start = gap();
  const item = newItem("Valve");
  const id = bill([{ itemId: item, description: "Valve", quantity: "2", unitPrice: "50" }]);
  closed([id], () => {
    assert.deepEqual(outcome("purchases", id, "cancel", "note"), { choice: "cancel", way: "note", lines: [`${nr(id)} can't be voided, because it is in a closed period.`], blocked: NO_DEBIT_NOTE, reasonRequired: false });
    assert.throws(() => run("purchases", id, "copy", "note", "x"), { message: NO_DEBIT_NOTE });
    assert.throws(() => debitNotes.cancelPurchaseInvoiceWithDebitNote(b, u, id), { message: NO_DEBIT_NOTE });
  });
  const receiptId = dated("goods_receipts", receipts.saveGoodsReceipt(b, u, { ...formData.newGoodsReceiptInput(b, u, { invoiceId: id }), locationId: location } as never, "post"));
  assert.deepEqual(plan("purchases", id), { question: null, outcomes: [{ choice: "cancel", way: "none", lines: [], blocked: `Goods receipt ${nr(receiptId)} moved stock for this purchase invoice. Void the goods receipt first.`, reasonRequired: false }] });
  assert.throws(() => run("purchases", id, "copy", "void", "x"), /Void the goods receipt first/);

  // Debited in full by hand: a copy would put the goods on the inventory account twice.
  const debitId = idOf(debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: id, date: today, currencyCode: "AED", lines: priced([{ description: "Back", quantity: "1", unitPrice: "100" }], { expenseAccountId: EXPENSE, taxCodeId: VAT_IN }) } as never, "post"));
  assert.match(plan("purchases", id).outcomes[0].blocked!, new RegExp(`a copy would count it twice\\. Void debit note ${nr(debitId)} first`));
  debitNotes.voidDebitNote(b, u, debitId);
  receipts.voidGoodsReceipt(b, u, receiptId);
  run("purchases", id, "cancel", "void");
  assert.equal(gap(), start);
});

test("the books hold together after all of this", () => {
  const checks = reconcileBusinessDatabase(sqlite);
  assert.deepEqual(Object.entries(checks).filter(([, value]) => value !== 0), []);
});

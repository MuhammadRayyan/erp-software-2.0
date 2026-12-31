import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { approvalTest } from "../support/approvals";

// Revisions and the documents linked to them: pro formas follow the current
// revision, only the current revision changes, links to quotes are checked,
// and cancelled documents nothing refers to can be deleted.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-revision-links-")),
  BETTER_AUTH_SECRET: "e2e-secret-revision-links",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(b, u, { name: "Revision Customer LLC", isActive: true });
const otherCustomer = createCustomer(b, u, { name: "Another Customer LLC", isActive: true });
const supplierId = createSupplier(b, u, { name: "Revision Supplier LLC" } as never) as unknown as string;
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const sLine = (price: string) => ({ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: vat5, projectId: "" });
const pLine = (price: string, extra: Record<string, unknown> = {}) => ({ description: "Parts", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: PVAT5, projectId: "", ...extra });
const order = (extra: Record<string, unknown> = {}, intent: "draft" | "issue" = "issue", orderId?: string) =>
  id(so.saveSalesOrder(b, u, { customerId, date: today, lines: [sLine("1000")], ...extra } as never, intent, orderId));
const quote = (extra: Record<string, unknown> = {}) => id(sq.saveSalesQuote(b, u, { customerId, date: today, lines: [sLine("1000")], ...extra } as never, "issue"));
const proforma = (extra: Record<string, unknown>, intent: "draft" | "issue" = "issue") =>
  id(spf.saveSalesProforma(b, u, { customerId, date: today, requestMode: "percentage", requestValue: "40", lines: [sLine("1000")], ...extra } as never, intent));
const O = (orderId: string) => sqlite.prepare("SELECT order_number AS n, document_status AS s, is_latest_revision AS l, sales_quote_id AS q FROM sales_orders WHERE id = ?").get(orderId) as { n: string; s: string; l: number; q: string | null } | undefined;
const Q = (quoteId: string) => sqlite.prepare("SELECT quote_number AS n, document_status AS s FROM sales_quotes WHERE id = ?").get(quoteId) as { n: string; s: string } | undefined;
const pfOrder = (proformaId: string) => (sqlite.prepare("SELECT sales_order_id AS o, sales_quote_id AS q FROM sales_proformas WHERE id = ?").get(proformaId) as { o: string | null; q: string | null });

test("a pro forma follows its order to the new revision, and back", () => {
  const r0 = order();
  const pf = proforma({ salesOrderId: r0 });
  const r1 = so.createSalesOrderRevision(b, u, r0);
  assert.equal(pfOrder(pf).o, r0, "a draft revision takes nothing along");
  so.deleteSalesOrder(b, u, r1);
  assert.equal(pfOrder(pf).o, r0);
  assert.equal(O(r0)!.s, "active");
  // Revise and issue: the invoice copied from the pro forma counts towards R1.
  const r2 = so.createSalesOrderRevision(b, u, r0);
  order({}, "issue", r2);
  assert.equal(spf.listSalesProformasFor(b, u, "order", r2).length, 1);
  assert.equal(spf.listSalesProformasFor(b, u, "order", r0).length, 0);
  // Make current R0 again (R2 has no invoice yet): the pro forma goes back to R0.
  so.makeSalesOrderRevisionCurrent(b, u, r0);
  assert.equal(pfOrder(pf).o, r0);
  so.makeSalesOrderRevisionCurrent(b, u, r2);
  assert.equal(pfOrder(pf).o, r2);
  const invoiceId = id(spf.createInvoiceFromSalesProforma(b, u, pf, { mode: "percentage", value: "40" }));
  const invoice = sqlite.prepare("SELECT sales_order_id AS o FROM sales_invoices WHERE id = ?").get(invoiceId) as { o: string };
  assert.equal(invoice.o, r2, "the invoice counts towards the current revision");
  assert.equal(so.getSalesOrder(b, u, r2)!.invoicing.amounts.inDraft.net, 40_000);
});

test("a pro forma made for a quote follows the quote's revision; supplier pro formas follow their PO", () => {
  const q0 = quote();
  const pf = proforma({ salesQuoteId: q0 });
  const q1 = sq.createSalesQuoteRevision(b, u, q0);
  assert.equal(pfOrder(pf).q, q0);
  sq.issueSalesQuote(b, u, q1);
  assert.equal(pfOrder(pf).q, q1);
  const p0 = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("500")] } as never, "issue"));
  const ppfId = id(ppf.savePurchaseProforma(b, u, { supplierId, date: today, purchaseOrderId: p0, requestMode: "full", lines: [pLine("500")] } as never, "issue"));
  const p1 = po.createPurchaseOrderRevision(b, u, p0);
  // The new PO revision starts afresh: no issue time copied from R0.
  assert.equal((sqlite.prepare("SELECT issued_at FROM purchase_orders WHERE id = ?").get(p1) as { issued_at: string | null }).issued_at, null);
  po.issuePurchaseOrder(b, u, p1);
  assert.equal((sqlite.prepare("SELECT purchase_order_id AS o FROM purchase_proformas WHERE id = ?").get(ppfId) as { o: string }).o, p1);
});

test("only the current revision is saved, issued, closed or cancelled (a stale tab)", () => {
  const r0 = order();
  const r1 = so.createSalesOrderRevision(b, u, r0);
  so.issueSalesOrder(b, u, r1);
  for (const intent of ["issue", "draft"] as const) {
    assert.throws(() => order({ lines: [sLine("1200")] }, intent, r0), /replaced by a newer revision/);
  }
  assert.throws(() => so.cancelSalesOrder(b, u, r0), /replaced by a newer revision/);
  assert.throws(() => so.closeSalesOrder(b, u, r0), /replaced by a newer revision/);
  assert.deepEqual([O(r0)!.s, O(r0)!.l, O(r1)!.s], ["superseded", 0, "active"]);
  const p0 = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("100")] } as never, "issue"));
  po.issuePurchaseOrder(b, u, po.createPurchaseOrderRevision(b, u, p0));
  assert.throws(() => po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("120")] } as never, "issue", p0), /replaced by a newer revision/);
  const q0 = quote();
  sq.issueSalesQuote(b, u, sq.createSalesQuoteRevision(b, u, q0));
  assert.throws(() => sq.cancelSalesQuote(b, u, q0), /replaced by a newer revision/);
});

test("links to quotes: the party's own, current revision, not cancelled or rejected", () => {
  const q0 = quote();
  const q1 = sq.createSalesQuoteRevision(b, u, q0);
  assert.throws(() => order({ salesQuoteId: q1 }), /is a draft. Issue it first/, "the quote in force is ordered, not its draft revision");
  sq.issueSalesQuote(b, u, q1);
  assert.throws(() => order({ salesQuoteId: q0 }), /replaced by a newer revision/);
  const theirs = id(sq.saveSalesQuote(b, u, { customerId: otherCustomer, date: today, lines: [sLine("100")] } as never, "issue"));
  assert.throws(() => order({ salesQuoteId: theirs }), /for another customer/);
  assert.equal(Q(theirs)!.s, "sent", "the other customer's quote is untouched");
  const invoiceInput = (quoteId: string) => ({ customerId, invoiceDate: today, dueDate: today, quoteId, lines: [{ ...sLine("100"), salesAccountId: income }] });
  assert.throws(() => si.createInvoice(b, u, invoiceInput(q0) as never, "draft"), /replaced by a newer revision/);
  const fromRevision = order({ salesQuoteId: q1 });
  assert.equal(O(fromRevision)!.q, q1);
});

test("deleting a draft order: its pro formas, live or cancelled, just let go of it", () => {
  const draft = order({}, "draft");
  const live = proforma({ salesOrderId: draft });
  const cancelled = proforma({ salesOrderId: draft }, "draft");
  spf.cancelSalesProforma(b, u, cancelled);
  so.deleteSalesOrder(b, u, draft);
  assert.equal(O(draft), undefined);
  assert.deepEqual([pfOrder(live).o, pfOrder(cancelled).o], [null, null]);
  assert.equal(spf.getSalesProforma(b, u, live)!.proforma.documentStatus, "sent");
});

test("an order's draft revision without the quote: the order holds its quote until that is issued", () => {
  const q = quote();
  const r0 = order({ salesQuoteId: q });
  assert.equal(Q(q)!.s, "accepted");
  const r1 = so.createSalesOrderRevision(b, u, r0);
  order({ salesQuoteId: "" }, "draft", r1);
  assert.equal(Q(q)!.s, "accepted", "unlinked on the draft revision only");
  so.deleteSalesOrder(b, u, r1);
  assert.deepEqual([O(r0)!.s, Q(q)!.s], ["active", "accepted"]);
  // Issued: the order in force has no quote any more, so the quote is open again and can be revised.
  const r2 = so.createSalesOrderRevision(b, u, r0);
  order({ salesQuoteId: "" }, "issue", r2);
  assert.equal(Q(q)!.s, "sent");
  sq.issueSalesQuote(b, u, sq.createSalesQuoteRevision(b, u, q));
  assert.throws(() => so.makeSalesOrderRevisionCurrent(b, u, r0), /has been replaced by a newer revision/);
  assert.equal(O(r0)!.s, "superseded", "nothing changed");
});

test("a revision keeps the original number as its base, even when the prefix ends in R", () => {
  const r0 = order();
  sqlite.prepare("UPDATE sales_orders SET order_number = 'SO-R0010' WHERE id = ?").run(r0);
  const r1 = so.createSalesOrderRevision(b, u, r0);
  assert.equal(O(r1)!.n, "SO-R0010-R1");
});

test("reopen and cancel an order closed by hand; one closed by its invoices stays", () => {
  const r0 = order();
  so.closeSalesOrder(b, u, r0);
  so.reopenSalesOrder(b, u, r0);
  assert.equal(O(r0)!.s, "active");
  assert.throws(() => so.reopenSalesOrder(b, u, r0), /cancelled or closed by hand/);
  so.closeSalesOrder(b, u, r0);
  so.cancelSalesOrder(b, u, r0);
  assert.equal(O(r0)!.s, "cancelled");
  const billed = order();
  si.postInvoice(b, u, id(so.createInvoiceFromSalesOrder(b, u, billed, { mode: "remaining" })));
  assert.equal(O(billed)!.s, "completed");
  assert.throws(() => so.reopenSalesOrder(b, u, billed), /cancelled or closed by hand/);
  assert.throws(() => so.cancelSalesOrder(b, u, billed), /was invoiced on this order, so it isn't cancelled\. It is completed already\./);
  const p = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("100")] } as never, "issue"));
  po.closePurchaseOrder(b, u, p);
  po.reopenPurchaseOrder(b, u, p);
  assert.equal((sqlite.prepare("SELECT status, closed_at FROM purchase_orders WHERE id = ?").get(p) as { status: string; closed_at: string | null }).closed_at, null);
});

test("deleting cancelled documents: only when nothing refers to them, with all their revisions", () => {
  // An order with a void invoice is kept: the invoice still names it.
  const withVoid = order();
  const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, withVoid, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  si.voidInvoice(b, u, invoiceId);
  so.cancelSalesOrder(b, u, withVoid);
  assert.throws(() => so.deleteSalesOrder(b, u, withVoid), /referred to by invoice/);
  // A cancelled order with revisions goes with all of them; its quote stays as it is.
  const q = quote();
  const r0 = order({ salesQuoteId: q });
  const r1 = so.createSalesOrderRevision(b, u, r0);
  so.issueSalesOrder(b, u, r1);
  so.cancelSalesOrder(b, u, r1);
  assert.equal(Q(q)!.s, "sent");
  assert.throws(() => sq.deleteSalesQuote(b, u, q), /Only a draft or cancelled/);
  sq.cancelSalesQuote(b, u, q);
  assert.throws(() => sq.deleteSalesQuote(b, u, q), /referred to by order/);
  so.deleteSalesOrder(b, u, r1);
  assert.equal(O(r0), undefined);
  assert.equal(O(r1), undefined);
  sq.deleteSalesQuote(b, u, q);
  assert.equal(Q(q), undefined);
  const log = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? AND action = 'deleted'").get(r1) as { summary: string };
  assert.match(log.summary, /^Deleted cancelled sales order/);
  // Completed orders are never deleted.
  const done = order();
  so.closeSalesOrder(b, u, done);
  assert.throws(() => so.deleteSalesOrder(b, u, done), /Only a draft or cancelled/);
  // A cancelled purchase quote with no order goes.
  const pqId = id(pq.savePurchaseQuote(b, u, { supplierId, date: today, lines: [pLine("100")] } as never, "issue"));
  pq.cancelPurchaseQuote(b, u, pqId);
  pq.deletePurchaseQuote(b, u, pqId);
  assert.equal(sqlite.prepare("SELECT 1 FROM purchase_quotes WHERE id = ?").get(pqId), undefined);
});

test("to receive: a revised purchase order is counted once: the one in force", () => {
  const assetAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'asset' LIMIT 1").get() as { id: string }).id;
  const cogs = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").get() as { id: string }).id;
  const itemId = id(items.saveInventoryItem(b, u, { trackStock: true, name: "Valve", sku: "VLV-REV", unitId: "ea", salesAccountId: income, inventoryAssetAccountId: assetAccount, costOfSalesAccountId: cogs, purchasePrice: "10.00", salesPrice: "20.00" } as never));
  const toReceive = () => (items.listInventoryItems(b, u).find((row) => row.id === itemId) as unknown as { to_receive_micros: number }).to_receive_micros;
  const p0 = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("10", { itemId, quantity: "5" })] } as never, "issue"));
  const five = (sqlite.prepare("SELECT quantity_micros AS q FROM purchase_order_lines WHERE purchase_order_id = ?").get(p0) as { q: number }).q;
  assert.equal(toReceive(), five);
  const p1 = po.createPurchaseOrderRevision(b, u, p0);
  assert.equal(toReceive(), five, "R0 is in force, R1 still a draft");
  po.issuePurchaseOrder(b, u, p1);
  assert.equal(toReceive(), five);
  assert.equal(items.getInventoryItem(b, u, itemId)!.toReceiveMicros, five);
});

test("an order whose only invoice was credited in full is open again: it can be revised or cancelled", () => {
  const r0 = order();
  const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, r0, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  assert.throws(() => so.createSalesOrderRevision(b, u, r0), /linked to invoice/);
  creditNotes.cancelInvoiceWithCreditNote(b, u, invoiceId);
  assert.equal(O(r0)!.s, "active");
  const r1 = so.createSalesOrderRevision(b, u, r0);
  so.deleteSalesOrder(b, u, r1);
  so.cancelSalesOrder(b, u, r0);
  assert.equal(O(r0)!.s, "cancelled");
  // It still can't be deleted: the credited invoice names it.
  assert.throws(() => so.deleteSalesOrder(b, u, r0), /referred to by invoice/);
});

test("a cancelled purchase order is deleted with its revisions; its pending approval is withdrawn on cancel", () => {
  const p0 = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("100")] } as never, "issue"));
  const p1 = po.createPurchaseOrderRevision(b, u, p0);
  po.issuePurchaseOrder(b, u, p1);
  po.cancelPurchaseOrder(b, u, p1);
  po.deletePurchaseOrder(b, u, p1);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM purchase_orders WHERE id IN (?, ?)").get(p0, p1) as { c: number }).c, 0);
});

test("voiding the credit note is refused once the order was revised or cancelled (the invoice would count twice)", () => {
  const r0 = order();
  const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, r0, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  creditNotes.cancelInvoiceWithCreditNote(b, u, invoiceId);
  const noteId = (sqlite.prepare("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ? AND document_status = 'posted'").get(invoiceId) as { id: string }).id;
  const r1 = so.createSalesOrderRevision(b, u, r0);
  so.issueSalesOrder(b, u, r1);
  assert.throws(() => creditNotes.voidCreditNote(b, u, noteId), /would count again on SO-\d+, which has been replaced by a revision/);
  // Reducing the credit note, or raising the invoice, would bring it back the same way.
  const noteLines = (price: string) => [{ ...sLine(price), salesAccountId: income }];
  assert.throws(() => creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: today, reason: "Less", currencyCode: "AED", lines: noteLines("100") } as never, "post", noteId), /would count again/);
  // While the order is still live the note can be voided: the invoice counts again on it.
  const live = order();
  const liveInvoice = id(so.createInvoiceFromSalesOrder(b, u, live, { mode: "remaining" }));
  si.postInvoice(b, u, liveInvoice);
  creditNotes.cancelInvoiceWithCreditNote(b, u, liveInvoice);
  const liveNote = (sqlite.prepare("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ? AND document_status = 'posted'").get(liveInvoice) as { id: string }).id;
  creditNotes.voidCreditNote(b, u, liveNote);
  assert.equal(O(live)!.s, "completed");
});

test("a quote is open again when its only order is credited and cancelled", () => {
  const q = quote();
  const o = order({ salesQuoteId: q });
  const invoiceId = id(so.createInvoiceFromSalesOrder(b, u, o, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  creditNotes.cancelInvoiceWithCreditNote(b, u, invoiceId);
  so.cancelSalesOrder(b, u, o);
  assert.equal(Q(q)!.s, "sent");
});

test("reopening an order its invoices already cover is refused; changing the customer re-checks the quote", () => {
  const o = order();
  so.closeSalesOrder(b, u, o);
  si.postInvoice(b, u, id(so.createInvoiceFromSalesOrder(b, u, o, { mode: "remaining" })));
  assert.throws(() => so.reopenSalesOrder(b, u, o), /invoiced in full/);
  assert.equal(O(o)!.s, "completed");
  const q = quote();
  const linked = order({ salesQuoteId: q }, "draft");
  assert.throws(() => order({ customerId: otherCustomer, salesQuoteId: q }, "draft", linked), /for another customer/);
});

approvalTest("cancelling a purchase order awaiting approval withdraws the request", () => {
  const p = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("100")] } as never, "submit_approval"));
  assert.equal((sqlite.prepare("SELECT status FROM purchase_orders WHERE id = ?").get(p) as { status: string }).status, "pending_approval");
  po.cancelPurchaseOrder(b, u, p);
  assert.equal((sqlite.prepare("SELECT status FROM approval_requests WHERE entity_id = ? ORDER BY requested_at DESC LIMIT 1").get(p) as { status: string }).status, "withdrawn");
  po.deletePurchaseOrder(b, u, p);
});

test("an invoice made straight from a quote: credited in full it lets the quote go; another customer can't keep the quote", () => {
  const q = quote();
  const invoiceId = id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, quoteId: q, lines: [{ ...sLine("1000"), salesAccountId: income }] } as never, "post"));
  sqlite.prepare("UPDATE sales_quotes SET document_status = 'accepted' WHERE id = ?").run(q);
  creditNotes.cancelInvoiceWithCreditNote(b, u, invoiceId);
  assert.equal(Q(q)!.s, "sent");
  const q2 = quote();
  const draft = id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, quoteId: q2, lines: [{ ...sLine("100"), salesAccountId: income }] } as never, "draft"));
  assert.throws(() => si.updateInvoice(b, u, draft, { customerId: otherCustomer, invoiceDate: today, dueDate: today, quoteId: q2, lines: [{ ...sLine("100"), salesAccountId: income }] } as never, "draft"), /for another customer/);
});

test("a quote with two direct invoices: one credited, the other voided, leaves the quote open again", () => {
  const q = quote();
  const direct = (price: string) => id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, quoteId: q, lines: [{ ...sLine(price), salesAccountId: income }] } as never, "post"));
  const a = direct("600");
  const bInvoice = direct("400");
  sqlite.prepare("UPDATE sales_quotes SET document_status = 'accepted' WHERE id = ?").run(q);
  creditNotes.cancelInvoiceWithCreditNote(b, u, a);
  assert.equal(Q(q)!.s, "accepted", "the other invoice still holds it");
  si.voidInvoice(b, u, bInvoice);
  assert.equal(Q(q)!.s, "sent");
  const log = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Cancelled sales invoice%'").get(a) as { summary: string };
  assert.match(log.summary, /^Cancelled sales invoice .* with credit note /);
  // Voiding that credit note brings the invoice back: the quote is accepted again, and the invoice's history says so.
  const note = (sqlite.prepare("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ? AND document_status = 'posted'").get(a) as { id: string }).id;
  creditNotes.voidCreditNote(b, u, note);
  assert.equal(Q(q)!.s, "accepted");
  assert.ok(sqlite.prepare("SELECT 1 FROM activity_logs WHERE entity_id = ? AND summary LIKE 'Credit note % cancelled'").get(a));
});

test("Void is offered only when the server would accept it", async () => {
  const { canVoidInvoice } = await import("../support/reissue");
  const plain = id(si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, lines: [{ ...sLine("100"), salesAccountId: income }] } as never, "post"));
  assert.equal(canVoidInvoice(b, u, plain), true);
  creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: plain, date: today, reason: "Discount", currencyCode: "AED", lines: [{ ...sLine("10"), salesAccountId: income }] } as never, "post");
  assert.equal(canVoidInvoice(b, u, plain), false, "credited against it");
});

test("purchases: quote links, a draft PO revision retakes its quote, a stale PO revision is refused", () => {
  const otherSupplier = createSupplier(b, u, { name: "Other Supplier LLC" } as never) as unknown as string;
  const pqOf = (supplier: string) => id(pq.savePurchaseQuote(b, u, { supplierId: supplier, date: today, lines: [pLine("300")] } as never, "issue"));
  const theirs = pqOf(otherSupplier);
  assert.throws(() => po.savePurchaseOrder(b, u, { supplierId, date: today, purchaseQuoteId: theirs, lines: [pLine("300")] } as never, "issue"), /for another supplier/);
  const q = pqOf(supplierId);
  const p0 = id(po.savePurchaseOrder(b, u, { supplierId, date: today, purchaseQuoteId: q, lines: [pLine("300")] } as never, "issue"));
  const PQ = () => (sqlite.prepare("SELECT document_status AS s FROM purchase_quotes WHERE id = ?").get(q) as { s: string }).s;
  assert.equal(PQ(), "accepted");
  const p1 = po.createPurchaseOrderRevision(b, u, p0);
  po.savePurchaseOrder(b, u, { supplierId, date: today, purchaseQuoteId: "", lines: [pLine("300")] } as never, "draft", p1);
  assert.equal(PQ(), "accepted", "R0 is in force with its quote");
  po.issuePurchaseOrder(b, u, p1);
  assert.equal(PQ(), "sent");
  assert.throws(() => po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [pLine("350")] } as never, "draft", p0), /replaced by a newer revision/);
  po.makePurchaseOrderRevisionCurrent(b, u, p0);
  assert.equal(PQ(), "accepted", "R0 is back with its quote");
});

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { approvalTest } from "../support/approvals";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-quote-revisions-")),
  BETTER_AUTH_SECRET: "e2e-secret-quote-revisions",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const purchaseTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const customerId = createCustomer(businessId, userId, { name: "Revision Flow Customer", isActive: true });
const supplierId = createSupplier(businessId, userId, { name: "Revision Flow Supplier", isActive: true });
const line = (price: string, taxCodeId = salesTax) => ({ description: "Work", quantity: "1", unitPrice: price, discountType: "none" as const, discountValue: "0", taxCodeId });
const quoteInput = (price = "100") => ({ customerId, date: "2026-12-01", lines: [line(price)] }) as never;

const quote = (id: string) => quotes.getSalesQuote(businessId, userId, id)!.quote;
const nextQuoteNumber = () => (sqlite.prepare("SELECT sales_quote_prefix AS p, sales_quote_next_number AS n FROM business_accounting_settings").get() as { p: string; n: number });

test("a draft quote carries a draft reference; its number is given when issued, so deleted drafts leave no gap", () => {
  const before = nextQuoteNumber();
  const thrownAway = quotes.saveSalesQuote(businessId, userId, quoteInput(), "draft");
  assert.match(quote(thrownAway).quoteNumber, /^DRAFT-SQ-/);
  quotes.deleteSalesQuote(businessId, userId, thrownAway);

  const kept = quotes.saveSalesQuote(businessId, userId, quoteInput(), "draft");
  assert.match(quote(kept).quoteNumber, /^DRAFT-SQ-/);
  assert.deepEqual(nextQuoteNumber(), before, "drafts do not use the quote series");

  quotes.issueSalesQuote(businessId, userId, kept);
  const issued = quote(kept);
  assert.equal(issued.quoteNumber, `${before.p}${String(before.n).padStart(4, "0")}`);
  assert.equal(issued.baseQuoteNumber, issued.quoteNumber, "the revision family takes the issued number");
  assert.match(issued.draftNumber ?? "", /^DRAFT-SQ-/, "the draft reference is kept for traceability");

  // Issuing straight away takes the next number, with no draft reference.
  const direct = quotes.saveSalesQuote(businessId, userId, quoteInput(), "issue");
  assert.equal(quote(direct).quoteNumber, `${before.p}${String(before.n + 1).padStart(4, "0")}`);
  assert.equal(quote(direct).draftNumber, null);
});

test("revisions: delete a draft revision, go back to an earlier one, and keep numbering forward", () => {
  const root = quotes.saveSalesQuote(businessId, userId, quoteInput("100"), "issue");
  const base = quote(root).quoteNumber;

  // A draft can be edited directly; it can't be revised.
  const draft = quotes.saveSalesQuote(businessId, userId, quoteInput(), "draft");
  assert.throws(() => quotes.createSalesQuoteRevision(businessId, userId, draft), /draft can be edited directly/);

  // R1 drafted then deleted: the original was in force all along, and R1 is free.
  const discardedR1 = quotes.createSalesQuoteRevision(businessId, userId, root);
  assert.equal(quote(discardedR1).quoteNumber, `${base}-R1`);
  assert.equal(quote(root).documentStatus, "sent");
  assert.throws(() => quotes.createSalesQuoteRevision(businessId, userId, root), new RegExp(`${base}-R1 is already a draft`), "one draft at a time");
  quotes.deleteSalesQuote(businessId, userId, discardedR1);
  assert.equal(quote(root).documentStatus, "sent");
  assert.equal(quote(root).isLatestRevision, true);

  const r1 = quotes.createSalesQuoteRevision(businessId, userId, root);
  assert.equal(quote(r1).quoteNumber, `${base}-R1`, "a deleted draft revision's number is reused");
  quotes.saveSalesQuote(businessId, userId, quoteInput("90"), "issue", r1);
  assert.equal(quote(r1).quoteNumber, `${base}-R1`, "a revision keeps its family number when issued");
  const r2 = quotes.createSalesQuoteRevision(businessId, userId, r1);
  quotes.issueSalesQuote(businessId, userId, r2);
  assert.equal(quote(r2).quoteNumber, `${base}-R2`);

  // Only the current revision can be revised.
  assert.throws(() => quotes.createSalesQuoteRevision(businessId, userId, r1), /Only the current revision/);

  // The customer prefers R1: make it current again.
  assert.equal(quotes.makeSalesQuoteRevisionCurrent(businessId, userId, r1), "sent");
  assert.equal(quote(r1).documentStatus, "sent");
  assert.equal(quote(r1).isLatestRevision, true);
  assert.equal(quote(r2).documentStatus, "superseded");
  assert.equal(quote(r2).isLatestRevision, false);
  assert.throws(() => quotes.makeSalesQuoteRevisionCurrent(businessId, userId, r1), /earlier, superseded revision/);

  // More changes after going back: R3, because the customer already holds R2.
  const r3 = quotes.createSalesQuoteRevision(businessId, userId, r1);
  assert.equal(quote(r3).quoteNumber, `${base}-R3`);

  // Deleting R3 leaves R1, the revision in force.
  quotes.deleteSalesQuote(businessId, userId, r3);
  assert.equal(quote(r1).documentStatus, "sent");
  assert.equal(quote(r1).isLatestRevision, true);
  assert.equal(quote(r2).documentStatus, "superseded");

  const family = quotes.listSalesQuoteRevisions(businessId, userId, r1).map((rev) => [rev.quote_number, rev.document_status]);
  assert.deepEqual(family, [[`${base}-R2`, "superseded"], [`${base}-R1`, "sent"], [base, "superseded"]]);
});

test("a revision comes back with its real status, and a quote with a live order can't be replaced", () => {
  // An accepted quote that is revised and the draft discarded is accepted again (not "sent").
  const accepted = quotes.saveSalesQuote(businessId, userId, quoteInput(), "issue");
  quotes.closeSalesQuote(businessId, userId, accepted);
  const revision = quotes.createSalesQuoteRevision(businessId, userId, accepted);
  quotes.deleteSalesQuote(businessId, userId, revision);
  assert.equal(quote(accepted).documentStatus, "accepted");

  // Converted to an order: a draft binds nobody, an issued order does.
  const sent = quotes.saveSalesQuote(businessId, userId, quoteInput(), "issue");
  const orderId = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", salesQuoteId: sent, lines: [line("100")] } as never, "draft");
  assert.equal(quote(sent).documentStatus, "accepted");
  assert.match(orders.getSalesOrder(businessId, userId, orderId)!.order.orderNumber, /^DRAFT-SO-/);
  quotes.deleteSalesQuote(businessId, userId, quotes.createSalesQuoteRevision(businessId, userId, sent));

  // Cancelling the order (not only deleting it) frees the quote again.
  orders.issueSalesOrder(businessId, userId, orderId);
  assert.throws(() => quotes.createSalesQuoteRevision(businessId, userId, sent), /linked to order SO-.* Changes are made there/);
  assert.match(orders.getSalesOrder(businessId, userId, orderId)!.order.orderNumber, /^SO-/);
  orders.cancelSalesOrder(businessId, userId, orderId);
  assert.equal(quote(sent).documentStatus, "sent");
  assert.equal(quotes.getSalesQuote(businessId, userId, sent)!.linkedOrders.length, 0, "a cancelled order is no longer linked");
  const r1 = quotes.createSalesQuoteRevision(businessId, userId, sent);

  // Make current is refused while the current revision has a live order.
  quotes.issueSalesQuote(businessId, userId, r1);
  const r1Order = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", salesQuoteId: r1, lines: [line("100")] } as never, "issue");
  assert.throws(() => quotes.makeSalesQuoteRevisionCurrent(businessId, userId, sent), /linked to order/);
  orders.cancelSalesOrder(businessId, userId, r1Order);
  assert.equal(quotes.makeSalesQuoteRevisionCurrent(businessId, userId, sent), "sent");
});

approvalTest("purchase orders: draft reference until issued, including through approval", () => {
  const input = { supplierId, date: "2026-12-01", lines: [line("100", purchaseTax)] } as never;
  const before = sqlite.prepare("SELECT purchase_order_prefix AS p, purchase_order_next_number AS n FROM business_accounting_settings").get() as { p: string; n: number };
  const draft = purchaseOrders.savePurchaseOrder(businessId, userId, input, "draft");
  const draftNumber = purchaseOrders.getPurchaseOrder(businessId, userId, draft)!.order.orderNumber;
  assert.match(draftNumber, /^DRAFT-PO-/);
  purchaseOrders.issuePendingPurchaseOrder(businessId, userId, draft);
  const issued = purchaseOrders.getPurchaseOrder(businessId, userId, draft)!.order;
  assert.equal(issued.status, "issued");
  assert.equal(issued.orderNumber, `${before.p}${String(before.n).padStart(4, "0")}`);
  assert.equal(issued.draftNumber, draftNumber);
});

test("audit fixes: completed orders supersede, Make current re-takes the quote, a typed quote reference links nothing", () => {
  // A completed order stays completed while its revision is a draft, and is replaced when that is issued.
  const completed = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", lines: [line("100")] } as never, "issue");
  orders.closeSalesOrder(businessId, userId, completed);
  const completedR1 = orders.createSalesOrderRevision(businessId, userId, completed);
  assert.equal(orders.getSalesOrder(businessId, userId, completed)!.order.documentStatus, "completed");
  orders.issueSalesOrder(businessId, userId, completedR1);
  assert.equal(orders.getSalesOrder(businessId, userId, completed)!.order.documentStatus, "superseded");
  orders.makeSalesOrderRevisionCurrent(businessId, userId, completed);
  assert.equal(orders.getSalesOrder(businessId, userId, completed)!.order.documentStatus, "completed", "it comes back with the status it had");

  // Order R0 from a quote, revised to R1, R1 cancelled (quote freed), then R0 made current: the quote is taken again.
  const quoteId = quotes.saveSalesQuote(businessId, userId, quoteInput(), "issue");
  const r0 = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", salesQuoteId: quoteId, lines: [line("100")] } as never, "issue");
  const r1 = orders.createSalesOrderRevision(businessId, userId, r0);
  orders.issueSalesOrder(businessId, userId, r1);
  orders.cancelSalesOrder(businessId, userId, r1);
  assert.equal(quote(quoteId).documentStatus, "sent");
  orders.makeSalesOrderRevisionCurrent(businessId, userId, r0);
  assert.equal(quote(quoteId).documentStatus, "accepted", "the order brought back takes its quote again");

  // A sales order's reference is the customer's PO (v75): a quote's number or draft reference typed there links nothing.
  const drafted = quotes.saveSalesQuote(businessId, userId, quoteInput(), "draft");
  const draftReference = quote(drafted).quoteNumber;
  quotes.issueSalesQuote(businessId, userId, drafted);
  const linked = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", reference: draftReference, lines: [line("100")] } as never, "draft");
  assert.equal(orders.getSalesOrder(businessId, userId, linked)!.order.salesQuoteId, null);
  const unrelated = orders.saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", reference: "DRAFT-SQ-9999", lines: [line("100")] } as never, "draft");
  assert.equal(orders.getSalesOrder(businessId, userId, unrelated)!.order.salesQuoteId, null);
});

test("audit fixes: a customer's currency follows the latest document, not the last one saved", async () => {
  const usd = sqlite.prepare("SELECT code FROM currencies WHERE code = 'USD'").get();
  if (!usd) return;
  sqlite.prepare("UPDATE currencies SET is_active = 1 WHERE code = 'USD'").run();
  const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
  saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2026-12-01", rateToBase: "3.672500", source: "Manual", sourceReference: "audit" });
  const partyCurrency = () => (sqlite.prepare("SELECT default_currency_code AS c FROM customers WHERE id = ?").get(customerId) as { c: string }).c;
  const older = quotes.saveSalesQuote(businessId, userId, { ...(quoteInput() as object), currencyCode: seeded.business.currency } as never, "draft");
  const newer = quotes.saveSalesQuote(businessId, userId, { ...(quoteInput() as object), currencyCode: "USD" } as never, "draft");
  assert.equal(partyCurrency(), "USD");
  quotes.saveSalesQuote(businessId, userId, { ...(quoteInput("120") as object), currencyCode: seeded.business.currency } as never, "draft", older);
  assert.equal(partyCurrency(), "USD", "re-saving an older document keeps the latest document's currency");
  quotes.deleteSalesQuote(businessId, userId, newer);
  assert.notEqual(partyCurrency(), "USD", "deleting the latest document falls back to the one before");
});

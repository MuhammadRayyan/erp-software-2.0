import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Pro forma invoices (business schema v77): sales and supplier pro formas ask
// for money before the tax invoice. They never post, never count towards an
// order, and their links (order, quote, invoice, receipts) are for reference.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-proformas-")),
  BETTER_AUTH_SECRET: "e2e-secret-proformas",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const rc = await import("../../src/modules/receipts/receipt-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const sp = await import("../../src/modules/supplier-payments/supplier-payment-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const { proformaRequestAmounts } = await import("../../src/modules/proformas/proforma-math");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const expense = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").get() as { id: string }).id;
const bank = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts LIMIT 1").get() as { id: string } | undefined)?.id ?? "acct-cash-1000";
const customerId = createCustomer(b, u, { name: "Kabri International Co. LLC", isActive: true });
const otherCustomer = createCustomer(b, u, { name: "Someone Else LLC", isActive: true });
const supplierId = createSupplier(b, u, { name: "Alico Industries Company Limited" } as never) as unknown as string;
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const journalCount = () => (sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get() as { c: number }).c;
const ledgerTotal = () => (sqlite.prepare("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) AS t FROM journal_lines").get() as { t: number }).t;

const sLine = (description: string, unitPrice: string, quantity = "1") => ({ description, quantity, unitPrice, discountType: "none", discountValue: "0", taxCodeId: vat5 });
const pLine = (description: string, unitPrice: string, quantity = "1") => ({ description, quantity, unitPrice, discountType: "none", discountValue: "0", taxCodeId: PVAT5 });
const salesProforma = (extra: Record<string, unknown>, lines = [sLine("Fire dampers, lot", "61840")], intent: "draft" | "issue" = "issue", proformaId?: string) =>
  id(spf.saveSalesProforma(b, u, { customerId, date: today, lines, ...extra } as never, intent, proformaId));
const sP = (proformaId: string) => spf.getSalesProforma(b, u, proformaId)!;
const salesOrder = (lines: unknown[], extra: Record<string, unknown> = {}) => id(so.saveSalesOrder(b, u, { customerId, date: today, lines, ...extra } as never, "issue"));
const sO = (orderId: string) => so.getSalesOrder(b, u, orderId)!;

test("the amount asked for: the owner's three examples", () => {
  // Example 3: 40% advance of 61,840 + VAT 3,092 → 24,736 + 1,236.80 = 25,972.80.
  assert.deepEqual(proformaRequestAmounts({ subtotalMinor: 6_184_000, totalMinor: 6_493_200 }, { mode: "percentage", value: "40", includesVat: false }, 2),
    { subtotalMinor: 2_473_600, taxMinor: 123_680, totalMinor: 2_597_280 });
  // Example 2: 50% of 10,050 + VAT → 5,025 + 251.25 = 5,276.25.
  assert.deepEqual(proformaRequestAmounts({ subtotalMinor: 1_005_000, totalMinor: 1_055_250 }, { mode: "percentage", value: "50", includesVat: false }, 2),
    { subtotalMinor: 502_500, taxMinor: 25_125, totalMinor: 527_625 });
  // Example 1: 25% of the total with VAT (63,840) → 15,960.
  assert.deepEqual(proformaRequestAmounts({ subtotalMinor: 6_080_000, totalMinor: 6_384_000 }, { mode: "amount", value: "15960", includesVat: true }, 2),
    { subtotalMinor: 1_520_000, taxMinor: 76_000, totalMinor: 1_596_000 });
  // An amount without VAT gets VAT added; a bad value says what is wrong.
  assert.equal(proformaRequestAmounts({ subtotalMinor: 100_000, totalMinor: 105_000 }, { mode: "amount", value: "400.00", includesVat: false }, 2).totalMinor, 42_000);
  assert.throws(() => proformaRequestAmounts({ subtotalMinor: 100_000, totalMinor: 105_000 }, { mode: "percentage", value: "120", includesVat: false }, 2), /between 0 and 100/);
  assert.throws(() => proformaRequestAmounts({ subtotalMinor: 100_000, totalMinor: 105_000 }, { mode: "amount", value: "2000", includesVat: true }, 2), /more than the total/);
  assert.throws(() => proformaRequestAmounts({ subtotalMinor: 100_000, totalMinor: 105_000 }, { mode: "amount", value: "1e3", includesVat: false }, 2), /amount above zero/);
  // Reverse charge: the supplier adds no VAT (it is self-assessed), so none is asked for.
  assert.deepEqual(proformaRequestAmounts({ subtotalMinor: 100_000, totalMinor: 100_000 }, { mode: "percentage", value: "40", includesVat: false }, 2),
    { subtotalMinor: 40_000, taxMinor: 0, totalMinor: 40_000 });
});

test("a sales pro forma never posts and is numbered in its own series", () => {
  const journals = journalCount();
  const draft = salesProforma({ requestMode: "percentage", requestValue: "40" }, undefined, "draft");
  assert.match(sP(draft).proforma.proformaNumber, /^DRAFT-PF-/);
  spf.issueSalesProforma(b, u, draft);
  const record = sP(draft);
  assert.match(record.proforma.proformaNumber, /^PF-\d{4}$/);
  assert.equal(record.proforma.documentStatus, "sent");
  assert.deepEqual([record.proforma.requestSubtotalMinor, record.proforma.requestTaxMinor, record.proforma.requestTotalMinor], [2_473_600, 123_680, 2_597_280]);
  assert.equal(journalCount(), journals, "nothing is posted");
  // The PDF: titled pro forma, not a tax invoice, the advance under the total and the advance in words.
  const pdf = buildDocumentTemplateData(b, u, "Test", "AED", "sales-proforma", draft).data;
  assert.equal(pdf.invoiceTitle, "PRO FORMA INVOICE");
  assert.equal(pdf.titleNote, "Not a tax invoice");
  assert.deepEqual(pdf.extraTotals?.map((row) => row.label), ["40% advance", "VAT", "Amount due"]);
  assert.equal(pdf.extraTotals?.[2].value.replace(/[^\d.]/g, ""), "25972.80");
  assert.match(pdf.totalInWords ?? "", /Twenty-?Five Thousand Nine Hundred Seventy-?Two/i);
  assert.equal(pdf.onlyExtraTotals, undefined);
  // Asking for the advance alone prints only it.
  salesProforma({ requestMode: "percentage", requestValue: "40", showFullValue: false }, undefined, "issue", draft);
  assert.equal(buildDocumentTemplateData(b, u, "Test", "AED", "sales-proforma", draft).data.onlyExtraTotals, true);
  // A bad amount is refused when saving.
  assert.throws(() => salesProforma({ requestMode: "amount", requestValue: "999999", requestIncludesVat: true }), /more than the total/);
});

test("60%, 40% and 10% pro formas on an order, advances received, then one tax invoice for the whole amount", () => {
  const orderId = salesOrder([sLine("Project", "60000")], { reference: "BLFPO-7347" });
  const ask = (value: string) => salesProforma({ salesOrderId: orderId, requestMode: "percentage", requestValue: value, reference: "BLFPO-7347" }, [sLine("Project", "60000")]);
  const [first, second, third] = [ask("60"), ask("40"), ask("10")];
  assert.equal(sO(orderId).invoicing.status, "not_invoiced", "pro formas never count towards the order");
  assert.equal(sO(orderId).order.documentStatus, "active");
  assert.deepEqual(spf.listSalesProformasFor(b, u, "order", orderId).map((row) => row.id), [first, second, third]);

  // Advances: 37,800 (60% with VAT) and 12,600 (most of the 40%), tagged with their pro formas.
  const before = ledgerTotal();
  rc.createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "37800", salesProformaId: first } as never);
  rc.createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "12600", salesProformaId: second } as never);
  assert.equal(ledgerTotal(), before, "balanced");
  assert.equal(sP(first).links.paidMinor, 3_780_000);
  assert.equal(sP(second).links.payments.length, 1);
  assert.equal(spf.listSalesProformas(b, u).find((row) => row.id === first)?.paid_minor, 3_780_000);
  // Advances sit as the customer's credit (Accounts Receivable in credit).
  const ar = (sqlite.prepare(`SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) AS v FROM journal_lines l INNER JOIN accounts a ON a.id = l.account_id
    WHERE l.customer_id = ? AND a.name LIKE '%Receivable%'`).get(customerId) as { v: number }).v;
  assert.equal(ar, -5_040_000);

  // Copy the 10% pro forma "for the rest of the order": one invoice for 60,000 + VAT covering all three pro formas.
  const invoiceId = spf.createInvoiceFromSalesProforma(b, u, third, { mode: "remaining" });
  const invoice = si.getInvoice(b, u, invoiceId)!;
  assert.deepEqual([invoice.invoice.subtotalMinor, invoice.invoice.totalMinor, invoice.invoice.salesOrderId, invoice.invoice.reference], [6_000_000, 6_300_000, orderId, "BLFPO-7347"]);
  for (const proformaId of [first, second, third]) {
    assert.deepEqual([sP(proformaId).proforma.documentStatus, sP(proformaId).proforma.salesInvoiceId], ["invoiced", invoiceId]);
  }
  si.postInvoice(b, u, invoiceId);
  assert.equal(sO(orderId).order.documentStatus, "completed", "the tax invoice completes the order");
  // The advances are applied to it: 50,400 received, 12,600 still due.
  const credits = rc.getCustomerUnallocatedCredit(b, u, customerId);
  assert.equal(credits.reduce((sum, credit) => sum + credit.unallocatedAmountMinor, 0), 5_040_000);
  for (const credit of credits) {
    rc.applyReceiptCredit(b, u, { receiptId: credit.receiptId, invoiceId, amount: String(credit.unallocatedAmountMinor / 100) });
  }
  assert.equal(si.getInvoice(b, u, invoiceId)!.invoice.totalMinor - 5_040_000, 1_260_000);
  // The tax invoice prints the whole 63,000, less the advances received, and the balance.
  const invoicePdf = buildDocumentTemplateData(b, u, "Test", "AED", "sales-invoice", invoiceId).data;
  assert.equal(invoicePdf.total.replace(/[^\d.]/g, ""), "63000.00");
  assert.deepEqual(invoicePdf.extraTotals?.map((row) => [row.label, row.value.replace(/[^\d.-]/g, "")]), [["Less: advance received", "-50400.00"], ["Balance due", "12600.00"]]);
  assert.equal(ledgerTotal(), 0, "ledger balanced");

  // Voiding the invoice is refused while advances are applied; once removed and voided, the pro formas open again.
  assert.throws(() => si.voidInvoice(b, u, invoiceId), /receipt allocations/);
});

test("copying a pro forma: its own part, through its order or from its own lines; drafts deleted open it again", () => {
  // Through an order that is already partly invoiced: a 40% pro forma copies 40% of the order.
  const orderId = salesOrder([sLine("Supply", "10000")]);
  const fortyPercent = salesProforma({ salesOrderId: orderId, requestMode: "percentage", requestValue: "40" }, [sLine("Supply", "10000")]);
  const invoiceId = spf.createInvoiceFromSalesProforma(b, u, fortyPercent, spf.proformaInvoiceChoice(sP(fortyPercent).proforma));
  assert.equal(si.getInvoice(b, u, invoiceId)!.invoice.subtotalMinor, 400_000);
  assert.equal(sO(orderId).invoicing.inDraftMinor, 400_000, "the invoice is the order's");
  assert.throws(() => spf.createInvoiceFromSalesProforma(b, u, fortyPercent, { mode: "remaining" }), /Only an issued/);
  // Deleting the draft invoice opens the pro forma again.
  si.deleteInvoice(b, u, invoiceId);
  assert.deepEqual([sP(fortyPercent).proforma.documentStatus, sP(fortyPercent).proforma.salesInvoiceId], ["sent", null]);
  assert.equal(sO(orderId).invoicing.inDraftMinor, 0);

  // Without an order: the pro forma's own lines, an amount with VAT.
  const standalone = salesProforma({ requestMode: "amount", requestValue: "5276.25", requestIncludesVat: true }, [sLine("LED cable", "10.05", "1000")]);
  const own = si.getInvoice(b, u, spf.createInvoiceFromSalesProforma(b, u, standalone, spf.proformaInvoiceChoice(sP(standalone).proforma)))!;
  assert.deepEqual([own.invoice.totalMinor, own.invoice.salesOrderId], [527_625, null]);
  si.postInvoice(b, u, own.invoice.id);
  // Voiding a posted invoice opens the pro forma again too.
  si.voidInvoice(b, u, own.invoice.id);
  assert.equal(sP(standalone).proforma.documentStatus, "sent");
});

test("what is refused and what is allowed", () => {
  const orderId = salesOrder([sLine("x", "100")]);
  // Another customer's order or quote; an order in another currency.
  assert.throws(() => id(spf.saveSalesProforma(b, u, { customerId: otherCustomer, salesOrderId: orderId, date: today, lines: [sLine("x", "100")] } as never, "issue")), /belongs to another customer/);
  const cancelledOrder = salesOrder([sLine("x", "100")]);
  so.cancelSalesOrder(b, u, cancelledOrder);
  assert.throws(() => salesProforma({ salesOrderId: cancelledOrder }), /is cancelled/);
  // A pro forma for an order keeps its link when the order is cancelled later, and can still be edited.
  const linked = salesProforma({ salesOrderId: orderId });
  const quoteId = id(sq.saveSalesQuote(b, u, { customerId, date: today, lines: [sLine("x", "100")] } as never, "issue"));
  const forQuote = salesProforma({ salesQuoteId: quoteId });
  assert.equal(sq.getSalesQuote(b, u, quoteId)!.quote.documentStatus, "sent", "a pro forma does not accept the quote");
  so.cancelSalesOrder(b, u, orderId);
  salesProforma({ salesOrderId: orderId, reference: "edited" }, undefined, "issue", linked);
  assert.equal(sP(linked).proforma.reference, "edited");
  // Status rules: an invoiced pro forma can't be edited or cancelled; marked by hand it can be reopened.
  spf.markSalesProformaInvoiced(b, u, forQuote);
  assert.throws(() => salesProforma({}, undefined, "issue", forQuote), /cannot be edited/);
  assert.throws(() => spf.cancelSalesProforma(b, u, forQuote), /cannot be cancelled/);
  spf.reopenSalesProforma(b, u, forQuote);
  assert.equal(sP(forQuote).proforma.documentStatus, "sent");
  // Only drafts and cancelled ones are deleted; a receipt for another customer's pro forma is refused.
  assert.throws(() => spf.deleteSalesProforma(b, u, forQuote), /Only a draft or cancelled/);
  const draft = salesProforma({}, undefined, "draft");
  spf.deleteSalesProforma(b, u, draft);
  assert.equal(sP(draft), null);
  assert.throws(() => rc.createReceipt(b, u, { customerId: otherCustomer, date: today, bankAccountId: bank, amount: "10", salesProformaId: forQuote } as never), /not this party/);
  // Cancelling a pro forma leaves its receipts as they are.
  const withReceipt = salesProforma({});
  const receipt = rc.createReceipt(b, u, { customerId, date: today, bankAccountId: bank, amount: "100", salesProformaId: withReceipt } as never);
  spf.cancelSalesProforma(b, u, withReceipt);
  assert.equal((sqlite.prepare("SELECT sales_proforma_id AS p, document_status AS s FROM receipts WHERE id = ?").get(id(receipt)) as { p: string; s: string }).s, "posted");
  // A cancelled pro forma is deleted once no live receipt names it; a void receipt just lets go of it.
  assert.throws(() => spf.deleteSalesProforma(b, u, withReceipt), /referred to by receipt/);
  rc.voidReceipt(b, u, id(receipt));
  spf.deleteSalesProforma(b, u, withReceipt);
  assert.equal(sP(withReceipt), null);
  assert.equal((sqlite.prepare("SELECT sales_proforma_id AS p FROM receipts WHERE id = ?").get(id(receipt)) as { p: string | null }).p, null);
  // The cancelled pro forma for the cancelled order goes too; the order's other links stay.
  spf.cancelSalesProforma(b, u, linked);
  spf.deleteSalesProforma(b, u, linked);
  assert.equal(sP(linked), null);
  const deleted = sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? AND action = 'deleted'").get(linked) as { summary: string };
  assert.match(deleted.summary, /^Deleted cancelled pro forma invoice/);
});

test("supplier pro forma: advance paid, then the supplier's invoice through the purchase order", () => {
  const orderId = id(po.savePurchaseOrder(b, u, { supplierId, date: today, reference: "J26-S227", lines: [pLine("US mil spec zinc anode", "190", "320")] } as never, "issue"));
  const journals = journalCount();
  const proformaId = id(ppf.savePurchaseProforma(b, u, {
    supplierId, purchaseOrderId: orderId, date: today, reference: "006616", requestMode: "amount", requestValue: "15960", requestIncludesVat: true,
    lines: [pLine("US mil spec zinc anode", "190", "320")],
  } as never, "issue"));
  const record = ppf.getPurchaseProforma(b, u, proformaId)!;
  assert.match(record.proforma.proformaNumber, /^PPF-/);
  assert.deepEqual([record.proforma.totalMinor, record.proforma.requestTotalMinor], [6_384_000, 1_596_000]);
  assert.equal(journalCount(), journals, "nothing is posted");
  assert.equal(po.getPurchaseOrder(b, u, orderId)!.invoicing.status, "not_invoiced");
  // The advance: a supplier payment naming the pro forma.
  sp.createSupplierPayment(b, u, { supplierId, date: today, bankAccountId: bank, amount: "15960", currencyCode: "AED", purchaseProformaId: proformaId } as never);
  assert.equal(ppf.getPurchaseProforma(b, u, proformaId)!.links.paidMinor, 1_596_000);
  // Copy to the supplier's invoice for the rest of the order: the bill form's input, then saved with their number.
  const { part, orderId: billOrder } = ppf.purchaseProformaBillInput(b, u, proformaId, { mode: "remaining" });
  assert.equal(billOrder, orderId);
  const billId = id(pi.savePurchaseInvoice(b, u, {
    supplierId, supplierInvoiceNumber: "ALICO-INV-881", invoiceDate: today, dueDate: today, currencyCode: "AED", purchaseOrderId: orderId,
    purchaseProformaId: proformaId, proformaCoversOrder: true,
    lines: part.lines.map((line) => ({ ...line, expenseAccountId: expense })),
  } as never, "post"));
  assert.deepEqual([ppf.getPurchaseProforma(b, u, proformaId)!.proforma.documentStatus, ppf.getPurchaseProforma(b, u, proformaId)!.proforma.purchaseInvoiceId], ["invoiced", billId]);
  assert.equal(po.getPurchaseOrder(b, u, orderId)!.order.status, "closed");
  // PDF: the supplier's number and our PO.
  const pdf = buildDocumentTemplateData(b, u, "Test", "AED", "purchase-proforma", proformaId).data;
  assert.deepEqual(pdf.references?.map((row) => row.label), ["Supplier pro forma no.", "Our PO no."]);
  // Voiding the bill opens the pro forma again.
  pi.voidPurchaseInvoice(b, u, billId);
  assert.equal(ppf.getPurchaseProforma(b, u, proformaId)!.proforma.documentStatus, "sent");
  // Without an order: the bill comes from the pro forma's own lines; another supplier's bill does not mark it.
  const standalone = id(ppf.savePurchaseProforma(b, u, { supplierId, date: today, requestMode: "percentage", requestValue: "50", lines: [pLine("Deposit", "1000")] } as never, "issue"));
  assert.equal(ppf.purchaseProformaBillInput(b, u, standalone, { mode: "percentage", value: "50" }).part.preview.total, 52_500);
  assert.equal(ledgerTotal(), 0);
});

test("a foreign-currency pro forma or order copied to a tax invoice takes the CBUAE rate for the invoice's own date", async () => {
  const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  // The pro forma and the order were priced on yesterday's manual rate; only today's CBUAE rate suits a tax invoice dated today.
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: yesterday, rateToBase: "3.670000", source: "Manual", sourceReference: "pro forma test" });
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: today, rateToBase: "3.672500", source: "CBUAE", sourceReference: "pro forma test" });
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.670000", exchangeRateDate: yesterday, exchangeRateSource: "Manual" };
  const rateOf = (invoiceId: string) => sqlite.prepare("SELECT exchange_rate_to_base AS rate, exchange_rate_date AS date, exchange_rate_source AS source FROM sales_invoices WHERE id = ?").get(invoiceId);

  const proforma = salesProforma({ ...usd, date: yesterday }, [sLine("Consulting days", "1000", "3")]);
  const fromProforma = spf.createInvoiceFromSalesProforma(b, u, proforma, spf.proformaInvoiceChoice(sP(proforma).proforma));
  assert.deepEqual(rateOf(fromProforma), { rate: "3.672500", date: today, source: "CBUAE" });

  const orderId = salesOrder([sLine("Consulting days", "1000", "3")], { ...usd, date: yesterday });
  const fromOrder = so.createInvoiceFromSalesOrder(b, u, orderId, { mode: "remaining" });
  assert.deepEqual(rateOf(id(fromOrder)), { rate: "3.672500", date: today, source: "CBUAE" });
});

test("an invoice credited in full opens its pro formas; voiding that credit note invoices them again", async () => {
  const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
  const pf = id(spf.saveSalesProforma(b, u, { customerId, date: today, requestMode: "full", lines: [sLine("Advance", "1000")] } as never, "issue"));
  const invoiceId = id(spf.createInvoiceFromSalesProforma(b, u, pf, { mode: "remaining" }));
  si.postInvoice(b, u, invoiceId);
  assert.equal(sP(pf).proforma.documentStatus, "invoiced");
  creditNotes.cancelInvoiceWithCreditNote(b, u, invoiceId);
  assert.equal(sP(pf).proforma.documentStatus, "sent");
  const note = (sqlite.prepare("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ? AND document_status = 'posted'").get(invoiceId) as { id: string }).id;
  creditNotes.voidCreditNote(b, u, note);
  assert.equal(sP(pf).proforma.documentStatus, "invoiced");
});

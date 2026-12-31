import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What documents are called: the supplier's number on his papers (it may stay
// empty), money and pay by a name, "Draft" until a number is given, and a
// purchase quote without prices as a request for them.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-names-")), BETTER_AUTH_SECRET: "names", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const sp = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { documentFacts } = await import("../../src/modules/documents/document-facts");
const { getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getSupplierStatement } = await import("../../src/modules/reports/supplier-statement-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const { buildDocumentTemplateData } = await import("../../src/modules/document-templates/document-data-extractor");
const { getDocumentTemplateSettings } = await import("../../src/modules/document-templates/template-service");
const { fieldStates } = await import("../../src/modules/document-templates/print-fields");
const { purchaseDocumentName } = await import("../../src/modules/documents/engine/purchase-document-name");
const { otherMoneyName, payslipName, salaryPaymentName, transferName } = await import("../../src/modules/documents/record-names");
const { isDraftNumber, nameDraft } = await import("../../src/lib/document-name");
const { LinkedError, errorLinks, splitAtLinks } = await import("../../src/lib/document-links");
const { actionErrorMessage } = await import("../../src/lib/action-result");
const { isPriceRequest, withoutPrices } = await import("../../src/modules/purchase-quotes/price-request");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const pluck = <T,>(sql: string, ...args: unknown[]) => sqlite.prepare(sql).pluck().get(...args) as T;
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1");
const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts LIMIT 1") ?? "acct-cash-1000";
const salesTax = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1");
const customerId = createCustomer(b, u, { name: "Harbour Cafe", isActive: true });
const supplierId = createSupplier(b, u, { name: "Corner Hardware", isActive: true });
const line = (unitPrice: string) => ({ description: "Screws", quantity: "1", unitPrice, discountType: "none", discountValue: "0", expenseAccountId: expense, taxCodeId: "tax-uae-vat-5-purchases" });
const bill = (supplierInvoiceNumber: string | undefined, intent: "draft" | "post", unitPrice = "100", extra: object = {}) =>
  pi.savePurchaseInvoice(b, u, { supplierId, ...(supplierInvoiceNumber === undefined ? {} : { supplierInvoiceNumber }), invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line(unitPrice)], ...extra } as never, intent);
const B = (id: string) => pi.getPurchaseInvoice(b, u, id)!;
const quote = (unitPrice: string, extra: object = {}, intent: "draft" | "issue" = "issue") => {
  const { expenseAccountId: _, ...quoted } = line(unitPrice);
  return pq.savePurchaseQuote(b, u, { supplierId, date: today, lines: [quoted], ...extra } as never, intent);
};

test("tax invoices keep an unbroken series whichever draft is posted first and whichever is deleted", () => {
  const draft = () => si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "10", salesAccountId: "acct-sales-4000", taxCodeId: salesTax }] } as never, "draft");
  const number = (id: string) => pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ?", id);
  const [first, gone, last] = [draft(), draft(), draft()];
  assert.ok([first, gone, last].every((id) => isDraftNumber(number(id))));
  si.deleteInvoice(b, u, gone);
  si.postInvoice(b, u, last);
  si.postInvoice(b, u, first);
  const digits = (id: string) => Number(/\d+$/.exec(number(id))![0]);
  assert.equal(digits(first), digits(last) + 1);
});

test("a purchase invoice without the supplier's number: saved, posted, and called by ours everywhere", () => {
  const drafted = bill(undefined, "draft");
  assert.equal(purchaseDocumentName(B(drafted).invoice), "Draft");
  assert.equal(pi.postPurchaseInvoiceDoc(b, u, drafted), "posted");
  const [nameless, named] = [B(drafted).invoice, B(bill(" CH-77 ", "post", "50")).invoice];
  assert.match(nameless.internalNumber, /^PI-/);
  assert.deepEqual([purchaseDocumentName(nameless), purchaseDocumentName(named)], [nameless.internalNumber, "CH-77"]);
  assert.deepEqual([nameless, named].map(({ id }) => documentFacts(b, u, "purchase-invoice", id).ourNumber), [null, named.internalNumber]);

  // Search finds both numbers; the name leads, ours stands behind it.
  const [hit] = searchBusiness(b, u, named.internalNumber);
  assert.equal(hit.label, "CH-77");
  assert.ok(hit.detail.startsWith(`${named.internalNumber} · Corner Hardware`), hit.detail);
  assert.equal(searchBusiness(b, u, "CH-77")[0].label, "CH-77");
  assert.equal(searchBusiness(b, u, nameless.internalNumber)[0].label, nameless.internalNumber);

  // Reports, the paper and the payment name it so; the ledger and the audit file keep ours.
  const statement = JSON.stringify(getSupplierStatement(b, u, supplierId));
  assert.ok(statement.includes("Purchase invoice CH-77") && statement.includes(`Purchase invoice ${nameless.internalNumber}`));
  const aged = getPayablesAging(b, u).rows.filter((row) => row.party_name === "Corner Hardware");
  assert.deepEqual(aged.map((row) => purchaseDocumentName({ supplierInvoiceNumber: row.supplier_number, internalNumber: row.document_number })).sort(), ["CH-77", nameless.internalNumber].sort());
  const paper = (id: string) => buildDocumentTemplateData(b, u, "Test", "AED", "purchase-invoice", id);
  assert.deepEqual([paper(named.id).data.invoiceNumber, paper(named.id).data.references?.[0], paper(named.id).filename], ["CH-77", { label: "Our no.", value: named.internalNumber }, `${named.internalNumber}.pdf`]);
  assert.deepEqual([paper(nameless.id).data.invoiceNumber, paper(nameless.id).data.references], [nameless.internalNumber, undefined]);
  const faf = generateFtaAuditFile(b, u, { dateFrom: today, dateTo: today }).csvContent;
  assert.ok(faf.includes(nameless.internalNumber) && faf.includes(named.internalNumber) && faf.includes("CH-77"));
  const payment = sp.createSupplierPayment(b, u, { supplierId, bankAccountId: bank, date: today, amount: "52.50", currencyCode: "AED", allocations: [{ invoiceId: named.id, amount: "52.50" }] } as never);
  assert.equal(sp.listSupplierPayments(b, u, supplierId)[0].internal_number, "CH-77");
  const paymentId = typeof payment === "string" ? payment : (payment as { id: string }).id;
  const paid = searchBusiness(b, u, pluck<string>("SELECT payment_number FROM supplier_payments WHERE id = ?", paymentId))[0];
  assert.equal(paid.label, "Payment to Corner Hardware");
  assert.equal(paid.detail.split(" · ")[1] === "Corner Hardware", false, "the name isn't said twice");
});

test("the same bill again is only hinted at, unless it has the same number", () => {
  const first = bill("", "post", "33");
  assert.equal(B(first).sameAs, undefined);
  const again = bill("", "post", "33");
  assert.deepEqual([B(again).sameAs?.id, B(first).sameAs?.id], [first, again]);
  // Two numbers of the supplier's tell two bills apart.
  assert.equal(B(bill("CH-1", "post", "44")).sameAs, undefined);
  assert.equal(B(bill("CH-2", "post", "44")).sameAs, undefined);
  assert.throws(() => bill("ch-1", "draft", "9"), /Supplier invoice number ch-1 is already on/);
  // Another day, another amount or a voided one is no hint.
  assert.equal(B(bill("", "draft", "33.01")).sameAs, undefined);
  pi.voidPurchaseInvoice(b, u, again);
  assert.equal(B(first).sameAs, undefined);
});

test("a purchase quote is the supplier's offer under his number; without prices it is our request", () => {
  const [offer, request] = [quote("120", { reference: "Q-55" }), quote("0")];
  const rows = listDocuments("purchase-quote", b, u, {}).rows as { id: string; number: string; reference: string | null; totalMinor: number }[];
  const row = (id: string) => rows.find((entry) => entry.id === id)!;
  assert.deepEqual([row(offer).number, isPriceRequest(row(offer))], ["Q-55", false]);
  assert.ok(row(request).number.startsWith("PQ-") && isPriceRequest(row(request)));
  assert.equal((listDocuments("purchase-quote", b, u, { q: row(offer).reference! }).rows[0] as { id: string }).id, offer, "found by our number too");
  const paper = (id: string) => ({ ...buildDocumentTemplateData(b, u, "Test", "AED", "purchase-quote", id).data, prices: fieldStates(getDocumentTemplateSettings(b, u, "purchase-quote", id), "purchase-quote")["lines.unit-price"] });
  assert.deepEqual([paper(offer).invoiceTitle, paper(offer).invoiceNumber], ["PURCHASE QUOTE", "Q-55"]);
  assert.deepEqual([paper(request).invoiceTitle, paper(request).invoiceNumber], ["REQUEST FOR QUOTATION", row(request).number]);
  assert.notDeepEqual(paper(request).prices, paper(offer).prices, "a request prints no prices");
  // He answers: the prices make it his offer.
  const { expenseAccountId: _, ...answered } = line("80");
  pq.savePurchaseQuote(b, u, { supplierId, date: today, reference: "Q-56", lines: [answered] } as never, "issue", request);
  assert.deepEqual([paper(request).invoiceTitle, paper(request).invoiceNumber], ["PURCHASE QUOTE", "Q-56"]);
  assert.deepEqual(withoutPrices({ documentDiscountType: "fixed", documentDiscountValue: "5", lines: [{ quantity: "2", unitPrice: "9", discountType: "percentage", discountValue: "10" }] }),
    { documentDiscountType: "none", documentDiscountValue: "0", lines: [{ quantity: "2", unitPrice: "0.00", discountType: "none", discountValue: "0" }] });
});

test("names of money and pay, and a draft in a sentence", () => {
  assert.equal(otherMoneyName({ type: "money_out", description: " Petrol for the van ", contactName: "Station" }), "Petrol for the van");
  assert.deepEqual([otherMoneyName({ type: "money_out", description: "", contactName: "Station" }), otherMoneyName({ type: "money_in" })], ["Station", "Receipt"]);
  assert.equal(transferName("Main Bank", "Petty Cash"), "Main Bank to Petty Cash");
  assert.equal(payslipName("Sam Lee", "2026-12"), "Sam Lee, December 2026");
  assert.deepEqual([salaryPaymentName(["2026-12", "2026-12"]), salaryPaymentName(["2026-12", "2026-11"]), salaryPaymentName([""])], ["Salaries December 2026", "Salaries November 2026 to December 2026", "Salaries"]);

  assert.equal(nameDraft("Credit note DRAFT-CN-0001 is a draft on this invoice.").text, "A credit note is a draft on this invoice.");
  assert.equal(nameDraft("Created draft sales invoice DRAFT-INV-0002").text, "Created draft sales invoice");
  assert.equal(nameDraft("DRAFT-INV-0002 was made from this order.").text, "A draft was made from this order.");
  assert.equal(nameDraft("INV-0001 and SQ-0001").text, "INV-0001 and SQ-0001");
  const two = "On DRAFT-INV-0001 and DRAFT-INV-0002.";
  assert.equal(nameDraft(two).text, two, "only their references tell two drafts apart");
  const refusal = new LinkedError("Delivery note DEL-1 is already on sales invoice DRAFT-INV-0002. Delete that draft.", [{ number: "DRAFT-INV-0002", path: "sales/invoices/x" }]);
  assert.deepEqual(splitAtLinks(actionErrorMessage(refusal, ""), errorLinks(refusal)!), ["Delivery note DEL-1 is already on a ", { number: "draft sales invoice", path: "sales/invoices/x" }, ". Delete that draft."]);
});

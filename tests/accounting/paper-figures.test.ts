import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// What the customer and the supplier get on paper: headings that say which
// figures hold VAT, amounts in AED that agree with the e-invoice, the title
// the VAT law asks for, and nothing that is only ours to know.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-paper-figures-")),
  BETTER_AUTH_SECRET: "paper-figures-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { isPrintedAddress } = await import("../../src/modules/einvoicing/mapping/parties");
const { buildCanonicalDocument } = await import("../../src/modules/einvoicing/mapping/build-canonical");
const { readEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { bringBuyerUpToDate, buyerDiffers, buyerOnSave } = await import("../../src/modules/documents/engine/buyer-details");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { composeHtmlTemplate } = await import("../../src/modules/document-templates/html-templates/render");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const { expandPage, presetPage } = await import("../../src/modules/document-templates/layout/parts");
const { formatPartyAddress, isAddressOf } = await import("../../src/modules/shared/party-identity");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const SALES = "acct-sales-4000";
const COST = "acct-purchases-6100";
const DATE = "2026-12-29";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customer = { name: "Paper Customer LLC", isActive: true, trn: "100000000000003", addressLine1: "Office 12, Souk Tower", city: "Sharjah", countrySubdivision: "sharjah", postalCode: "12345", countryCode: "AE" };
const customerId = id(createCustomer(b, u, customer as never));
const supplierId = id(createSupplier(b, u, { name: "Paper Supplier LLC", addressLine1: "Shed 4", city: "Dubai", countryCode: "AE", postalCode: "P.O. Box 77" } as never));
const euro = { currencyCode: "EUR", exchangeRateToBase: "4.10", exchangeRateDate: DATE, exchangeRateSource: "Manual" as const };

type Line = { quantity: string; unitPrice: string; taxCodeId?: string; description?: string; unitId?: string };
const line = (entry: Line) => ({ description: "Works", taxCodeId: "tax-uae-vat-5", discountType: "none", discountValue: "0", ...entry });
const invoice = (lines: Line[], extra: object = {}, intent = "post", fields?: Record<string, string>) =>
  id(createInvoice(b, u, { customerId, currencyCode: "AED", invoiceDate: DATE, dueDate: DATE, lines: lines.map((entry) => ({ ...line(entry), salesAccountId: SALES })), ...extra } as never, intent as never, fields));
const bill = (lines: Line[], extra: object = {}) =>
  id(savePurchaseInvoice(b, u, { supplierId, currencyCode: "AED", supplierInvoiceNumber: `JE-${randomUUID().slice(0, 6)}`, invoiceDate: DATE, dueDate: DATE, lines: lines.map((entry) => ({ ...line(entry), expenseAccountId: COST })), ...extra } as never, "post"));
const view = (type: string, documentId: string) => getDocumentViewData(b, u, "Demo", "AED", type, documentId);
/** The page of a design as text, its hidden placeholders left out. */
function page(type: string, documentId: string, settings: object = {}) {
  const shown = view(type, documentId);
  const look = { ...shown.settings, templateType: "layout" as const, ...settings };
  return renderLayoutDocument({ root: { props: {} }, content: [...expandPage(presetPage("modern")).content, { type: "Text", props: { text: "Thank you for your business." } }] }, { data: shown.data, settings: look, variant: resolveDocumentVariant(type, look, shown.data) })
    .split("<body")[1].replace(/<div class="l-empty"[^>]*>[^<]*<\/div>/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/[\s\u00a0]+/g, " ");
}
const minor = (text: string | undefined) => Math.round(Number((text ?? "").replace(/[^\d.-]/g, "")) * 100);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

test("3 x 333.33 before VAT: the amount payable is 1,049.99 and the heading says that it holds VAT", () => {
  const before = view("sales-invoice", invoice([{ quantity: "3", unitPrice: "333.33" }], { amountsIncludeTax: false })).data;
  assert.deepEqual([before.unitPriceLabel, before.amountLabel, minor(before.lines[0].amount), minor(before.subtotal), minor(before.total)], ["Unit price", "Amount incl. VAT", 104999, 99999, 104999]);
  const inclusive = view("sales-invoice", invoice([{ quantity: "3", unitPrice: "333.33" }], { amountsIncludeTax: true })).data;
  assert.deepEqual([inclusive.unitPriceLabel, inclusive.amountLabel, minor(inclusive.lines[0].amount)], ["Unit price incl. VAT", "Amount incl. VAT", 99999]);
  // Nothing to say where no line carries VAT, whatever the prices were typed as.
  const zero = view("sales-invoice", invoice([{ quantity: "1", unitPrice: "10", taxCodeId: "tax-zero-rated-sales" }], { amountsIncludeTax: true })).data;
  assert.deepEqual([zero.unitPriceLabel, zero.amountLabel], ["Unit price", "Amount"]);
  // The same on the buying side.
  const bought = view("purchase-invoice", bill([{ quantity: "3", unitPrice: "333.33", taxCodeId: "tax-uae-vat-5-purchases" }], { amountsIncludeTax: false })).data;
  assert.deepEqual([bought.amountLabel, minor(bought.lines[0].amount)], ["Amount incl. VAT", 104999]);
});

test("headings and titles typed in a template win", () => {
  const documentId = invoice([{ quantity: "1", unitPrice: "100" }], { amountsIncludeTax: true });
  const printed = page("sales-invoice", documentId, { customAmountLabel: "Line total", customUnitPriceLabel: "Rate", customDocumentTitle: "FACTURE" });
  assert.match(printed, /FACTURE/);
  assert.match(printed, /Rate .*Line total/);
  assert.doesNotMatch(printed, /incl\. VAT|TAX INVOICE/);
  assert.match(page("sales-invoice", documentId), /TAX INVOICE .*Unit price incl\. VAT .*Amount incl\. VAT .*Total before VAT/);
});

test("an invoice in euros at 4.10: the dirhams of its lines are the e-invoice's own and add up to its total", () => {
  const lines = [{ quantity: "3", unitPrice: "33.33" }, { quantity: "7", unitPrice: "0.17" }, { quantity: "0.5", unitPrice: "77.77", taxCodeId: "tax-zero-rated-sales" }];
  const einvoice = (sourceType: "sales_invoice" | "sales_credit_note", sourceId: string) =>
    buildCanonicalDocument(sqlite, { sourceType, sourceId, uuid: randomUUID(), settings: readEInvoiceSettings(sqlite) }).document.lines.map((entry) => minor(entry.lineAmountAed ?? undefined));
  for (const extra of [{ amountsIncludeTax: false }, { amountsIncludeTax: true }, { amountsIncludeTax: false, documentDiscountType: "percentage", documentDiscountValue: "10" }]) {
    const documentId = invoice(lines, { ...euro, ...extra });
    const paper = view("sales-invoice", documentId).data;
    const printed = paper.lines.map((entry) => minor(entry.baseAmount));
    assert.deepEqual(printed, einvoice("sales_invoice", documentId));
    const stored = sqlite.prepare("SELECT base_total_minor AS total, base_tax_minor AS vat FROM sales_invoices WHERE id = ?").get(documentId) as { total: number; vat: number };
    if (!("documentDiscountType" in extra)) assert.equal(sum(printed), stored.total);
    const [, total, vat] = paper.foreignDetail!.split(" • ");
    assert.match(total, /^Total in AED: /);
    assert.match(vat, /^VAT in AED: /);
    assert.deepEqual([minor(total.split(":")[1]), minor(vat.split(":")[1])], [stored.total, stored.vat]);
  }
  // A credit note on it, at the invoice's rate.
  const source = invoice(lines, { ...euro, amountsIncludeTax: false });
  const note = id(saveCreditNote(b, u, { ...euro, customerId, sourceInvoiceId: source, einvoiceReasonCode: "DL8.61.1.D", reason: "Returned", date: DATE, amountsIncludeTax: false, lines: [{ ...line({ ...lines[0], quantity: "1" }), salesAccountId: SALES }] } as never, "post"));
  const paper = view("sales-credit-note", note).data;
  assert.deepEqual(paper.lines.map((entry) => minor(entry.baseAmount)), einvoice("sales_credit_note", note));
  assert.match(paper.foreignDetail!, /^Rate of the invoice: 1 EUR = 4\.10? AED • Total in AED: 143\.50 • VAT in AED: 6\.8/);
  // In dirhams there is nothing to add, and other papers don't need it.
  assert.equal(view("sales-invoice", invoice([lines[0]])).data.lines[0].baseAmount, undefined);
  const quote = id(quotes.saveSalesQuote(b, u, { ...euro, customerId, date: DATE, lines: [line(lines[0])] } as never, "issue"));
  assert.deepEqual([view("sales-quote", quote).data.lines[0].baseAmount, view("sales-quote", quote).title], [undefined, "QUOTATION"]);
});

test("TAX INVOICE only where something on it is within VAT", () => {
  const title = (...codes: string[]) => view("sales-invoice", invoice(codes.map((taxCodeId) => ({ quantity: "1", unitPrice: "100", taxCodeId })))).title;
  assert.equal(title("tax-exempt-sales"), "INVOICE");
  assert.equal(title("tax-exempt-sales", "tax-out-of-scope"), "INVOICE");
  assert.equal(title("tax-zero-rated-sales"), "TAX INVOICE");
  assert.equal(title("tax-exempt-sales", "tax-uae-vat-5"), "TAX INVOICE");
  const exempt = invoice([{ quantity: "2", unitPrice: "100", taxCodeId: "tax-exempt-sales" }]);
  const note = id(saveCreditNote(b, u, { customerId, sourceInvoiceId: exempt, einvoiceReasonCode: "DL8.61.1.D", reason: "Returned", date: DATE, lines: [{ ...line({ quantity: "1", unitPrice: "100", taxCodeId: "tax-exempt-sales" }), salesAccountId: SALES }] } as never, "post"));
  assert.equal(view("sales-credit-note", note).title, "CREDIT NOTE");
});

test("reverse charge on a bill: the total adds up, and a line says what the rest is", () => {
  const own = view("purchase-invoice", bill([{ quantity: "1", unitPrice: "1000", taxCodeId: "tax-reverse-charge-purchases" }])).data;
  assert.deepEqual([minor(own.subtotal), minor(own.tax), minor(own.total)], [100000, 0, 100000]);
  assert.match(own.reverseChargeNote!.replace(/\u00a0/g, " "), /VAT of AED 50\.00 is not in the total/);
  // Beside a line on which the supplier does charge VAT, in euros.
  const mixed = view("purchase-invoice", bill([{ quantity: "1", unitPrice: "1000", taxCodeId: "tax-reverse-charge-purchases" }, { quantity: "1", unitPrice: "1000", taxCodeId: "tax-uae-vat-5-purchases" }], { ...euro, amountsIncludeTax: false })).data;
  assert.deepEqual([minor(mixed.subtotal), minor(mixed.tax), minor(mixed.total)], [200000, 5000, 205000]);
  assert.match(mixed.reverseChargeNote!.replace(/\u00a0/g, " "), /VAT of EUR 50\.00 \(AED 205\.00\) is not in the total/);
  assert.match(mixed.foreignDetail!, /Total in AED: 8,405\.00 • VAT in AED: 205\.00/);
  assert.equal(view("purchase-invoice", bill([{ quantity: "1", unitPrice: "10", taxCodeId: "tax-uae-vat-5-purchases" }])).data.reverseChargeNote, undefined);
});

test("the supplier reads his own invoice number and its date on our debit note, ours only when he gave none", () => {
  const code = "tax-uae-vat-5-purchases";
  const debit = (purchaseInvoiceId: string, reference?: string) => id(saveDebitNote(b, u, { supplierId, purchaseInvoiceId, date: DATE, reference, reason: "Short", lines: [{ ...line({ quantity: "1", unitPrice: "10", taxCodeId: code }), expenseAccountId: COST }] } as never, "draft" as never));
  const named = view("debit-note", debit(bill([{ quantity: "2", unitPrice: "10", taxCodeId: code }], { supplierInvoiceNumber: "JE-INV-200" }), "JE-INV-200")).data;
  assert.deepEqual([named.dueLabel, named.dueDate, named.references], ["Invoice", "JE-INV-200 (29 Dec 2026)", undefined]);
  assert.equal(named.customerAddress, "Shed 4, P.O. Box 77, Dubai, United Arab Emirates");
  assert.equal(named.noThanks, true);
});

test("one address on drafts and posted papers, with the P.O. Box, and the customer has not moved", () => {
  sqlite.prepare("UPDATE business_profile SET address_line_1 = 'Al Khaleej Road', address_line_2 = NULL, city = 'Dubai', state_or_emirate = 'dubai', postal_code = '900', country_code = 'AE' WHERE id = 'default'").run();
  const draft = view("sales-invoice", invoice([{ quantity: "1", unitPrice: "10" }], {}, "draft")).data;
  const posted = invoice([{ quantity: "1", unitPrice: "10" }]);
  assert.equal(draft.companyAddress, "Al Khaleej Road, P.O. Box 900, Dubai, United Arab Emirates");
  assert.equal(view("sales-invoice", posted).data.companyAddress, draft.companyAddress);
  assert.equal(draft.customerAddress, "Office 12, Souk Tower, P.O. Box 12345, Sharjah, United Arab Emirates");
  // Posted before the P.O. Box had its place: the same address, so nothing to bring up to date.
  sqlite.prepare("UPDATE sales_invoices SET customer_address = 'Office 12, Souk Tower, Sharjah, Sharjah 12345, United Arab Emirates' WHERE id = ?").run(posted);
  assert.equal(buyerDiffers(sqlite, "sales_invoice", posted), false);
  updateCustomer(b, u, customerId, { ...customer, addressLine1: "Office 14, Souk Tower" } as never);
  assert.equal(buyerDiffers(sqlite, "sales_invoice", posted), true);
  updateCustomer(b, u, customerId, customer as never);
  assert.equal(formatPartyAddress({ addressLine1: "PO Box 5, Port Road", city: "Dubai", postalCode: "5", countryCode: "AE" }), "PO Box 5, Port Road, Dubai, United Arab Emirates");
  assert.equal(formatPartyAddress({ addressLine1: "1 High St", city: "London", postalCode: "SW1A 1AA", countryCode: "GB" }), "1 High St, London, SW1A 1AA, United Kingdom of Great Britain and Northern Ireland");
  assert.equal(isAddressOf({ addressLine1: "Tower 1", city: "Dubai" }, "Tower 2, Dubai"), false);
});

test("the same words in another order are another address, on paper and e-invoice", () => {
  const at = (addressLine1: string, more: object = {}) => ({ ...customer, addressLine1, city: "Dubai", countrySubdivision: "dubai", ...more });
  const move = (to: object) => updateCustomer(b, u, customerId, to as never);
  move(at("Office 12, Floor 5, Bay Tower"));
  const posted = invoice([{ quantity: "1", unitPrice: "10" }]);
  const printed = "Office 12, Floor 5, Bay Tower, P.O. Box 12345, Dubai, United Arab Emirates";
  const former = "Office 12, Floor 5, Bay Tower, Dubai, Dubai 12345, United Arab Emirates";
  const paper = (text: string) => sqlite.prepare("UPDATE sales_invoices SET customer_address = ? WHERE id = ?").run(text, posted);
  for (const text of [printed, former]) {
    paper(text);
    move(at("Office 12, Floor 5, Bay Tower"));
    assert.equal(buyerDiffers(sqlite, "sales_invoice", posted), false, text);
    // Saved again in the same place: the customer's details were not changed on it.
    assert.equal(buyerOnSave(sqlite, "sales_invoice", posted, customerId).changed, false);
    for (const other of [at("Office 5, Floor 12, Bay Tower"), at("Office 12, Floor 5, Bay Tower", { postalCode: "54321" }), at("Office 12, Floor 12, Bay Tower 5")]) {
      move(other);
      assert.equal(buyerDiffers(sqlite, "sales_invoice", posted), true, `${text} / ${JSON.stringify(other)}`);
      // Nobody asked: the paper keeps its address, and the e-invoice is told it isn't the present one.
      const kept = bringBuyerUpToDate(sqlite, "sales_invoice", posted, false)!;
      assert.deepEqual([kept.changed, kept.presentAddress, kept.buyer.address], [false, false, text]);
    }
  }
  const parts = { line1: "Office 12, Floor 5, Bay Tower", line2: null, city: "Dubai", subdivision: "DXB", postalCode: "12345", countryCode: "AE" };
  assert.ok(isPrintedAddress(parts, printed) && isPrintedAddress(parts, former));
  assert.equal(isPrintedAddress({ ...parts, line1: "Office 5, Floor 12, Bay Tower" }, printed), false);
  // Asked for: the present address comes onto the paper.
  assert.deepEqual([bringBuyerUpToDate(sqlite, "sales_invoice", posted, true)!.changed, buyerDiffers(sqlite, "sales_invoice", posted)], [true, false]);
  move(customer);
});

test("a cancelled quote says CANCELLED and thanks nobody; own footers stay", () => {
  const quote = id(quotes.saveSalesQuote(b, u, { customerId, date: DATE, lines: [line({ quantity: "1", unitPrice: "10" })] } as never, "issue"));
  assert.match(page("sales-quote", quote), /Thank you for your business/);
  quotes.cancelSalesQuote(b, u, quote);
  const { data } = view("sales-quote", quote);
  assert.match(page("sales-quote", quote), /CANCELLED/);
  assert.doesNotMatch(page("sales-quote", quote), /Thank you/);
  const own = composeHtmlTemplate("<body>{{invoiceTitle}}|{{settings.footerText}}</body>", data, { footerText: "Thank you for your business" });
  assert.match(own, /QUOTATION\|<.*CANCELLED/);
  assert.match(composeHtmlTemplate("<body>{{settings.footerText}}</body>", data, { footerText: "See you soon" }), /See you soon/);
  const voided = invoice([{ quantity: "1", unitPrice: "10" }]);
  assert.match(page("sales-invoice", voided), /Thank you/);
  voidInvoice(b, u, voided);
  assert.doesNotMatch(page("sales-invoice", voided), /Thank you/);
  const order = id(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: DATE, lines: [line({ quantity: "1", unitPrice: "10", taxCodeId: "tax-uae-vat-5-purchases" })] } as never, "issue" as never));
  assert.doesNotMatch(page("purchase-order", order), /Thank you/);
});

test("an empty custom field and a unit nobody chose print nothing", () => {
  const field = createCustomFieldDefinition(b, u, { entityType: "sales_invoice", name: "Site contact", fieldType: "text", showOnPdf: true, options: [], isRequired: false } as never);
  createCustomFieldDefinition(b, u, { entityType: "sales_invoice", name: "Urgent", fieldType: "checkbox", showOnPdf: true, options: [], isRequired: false } as never);
  const plain = view("sales-invoice", invoice([{ quantity: "1", unitPrice: "10" }])).data;
  assert.equal(plain.customFields, undefined);
  assert.equal(plain.lines[0].unit, undefined);
  const filled = invoice([{ quantity: "1", unitPrice: "10" }, { quantity: "2", unitPrice: "10" }], {}, "post", { [field]: "Omar" });
  assert.deepEqual(view("sales-invoice", filled).data.customFields, [{ name: "Site contact", value: "Omar" }]);
  // One line with another unit: then every line says its own.
  const other = sqlite.prepare("SELECT id, code FROM units_of_measure WHERE is_default = 0 LIMIT 1").get() as { id: string; code: string };
  sqlite.prepare("UPDATE sales_invoice_lines SET unit_id = ? WHERE invoice_id = ? AND position = (SELECT MIN(position) FROM sales_invoice_lines WHERE invoice_id = ?)").run(other.id, filled, filled);
  const units = view("sales-invoice", filled).data.lines.map((entry) => entry.unit);
  assert.equal(units[0], other.code);
  assert.ok(units[1], "the default unit beside it");
});

test("bank details without an IBAN: the document knows which account lacks it", () => {
  sqlite.prepare("UPDATE bank_accounts SET iban = NULL").run();
  const documentId = invoice([{ quantity: "1", unitPrice: "10" }]);
  const shown = view("sales-invoice", documentId);
  assert.equal(shown.data.bank, undefined);
  const lacking = shown.templatePicker.missingBank!;
  assert.ok(lacking.reason === "no-iban" && lacking.name);
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(lacking.id);
  const put = view("sales-invoice", documentId);
  assert.ok(put.data.bank?.iban && put.templatePicker.missingBank === undefined);
  const billId = bill([{ quantity: "1", unitPrice: "10", taxCodeId: "tax-uae-vat-5-purchases" }]);
  assert.equal(view("purchase-invoice", billId).templatePicker.missingBank, undefined, "a bill never prints ours");
  // The main account inactive, another one there: it has to be chosen, a new one wouldn't print either.
  const reason = () => view("sales-invoice", documentId).templatePicker.missingBank?.reason;
  sqlite.prepare("UPDATE bank_accounts SET iban = NULL").run();
  sqlite.prepare("UPDATE bank_accounts SET is_active = 0 WHERE is_cash_account = 0").run();
  assert.equal(reason(), "inactive");
  const second = saveBankAccount(b, u, { name: "Second Bank", currencyCode: "AED", iban: "AE070331234567890123456", isCashAccount: false, isActive: true } as never);
  assert.equal(reason(), "none-chosen");
  sqlite.prepare("UPDATE business_einvoice_settings SET default_payment_bank_account_id = ? WHERE id = 'default'").run(second);
  assert.equal(reason(), undefined);
  assert.ok(view("sales-invoice", documentId).data.bank?.iban, "the chosen one prints");
  sqlite.prepare("UPDATE business_einvoice_settings SET default_payment_bank_account_id = NULL WHERE id = 'default'").run();
  sqlite.prepare("UPDATE bank_accounts SET is_cash_account = 1").run();
  assert.equal(reason(), "no-account", "cash alone is no bank account");
});

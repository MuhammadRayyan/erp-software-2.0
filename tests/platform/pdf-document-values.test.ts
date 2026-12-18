import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// What real documents put on their PDF: every value the data carries belongs
// to a print field offered for the type (so it can be switched off), the tax
// date / date of supply and the exchange-rate line through the shared
// registry, and the place of supply (emirate) on sales invoices and credit notes.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-pdf-document-values-")),
  BETTER_AUTH_SECRET: "pdf-document-values-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const { saveSalesProforma } = await import("../../src/modules/sales-proformas/proforma-service");
const { savePurchaseProforma } = await import("../../src/modules/purchase-proformas/proforma-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { buildDocumentTemplateData, getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { foreignCurrencyDetail: shared } = await import("../../src/modules/document-templates/foreign-detail");
const F = await import("../../src/modules/document-templates/print-fields");
const parts = await import("../../src/modules/document-templates/layout/parts");
const { renderLayoutDocument, parseLayout } = await import("../../src/modules/document-templates/layout/layout-html");
const { pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const { resolveDocumentVariant } = await import("../../src/modules/document-templates/document-variant");
const { defaultSettings, templateSettingsSchema } = await import("../../src/modules/document-templates/template-settings");
const templates = await import("../../src/modules/document-templates/template-service");

type Settings = import("../../src/modules/document-templates/template-settings").TemplateSettings;
type Data = import("../../src/modules/document-templates/types").DocumentTemplateData;

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const SALES = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const BANK = "acct-bank-1010";
const VAT5 = "tax-uae-vat-5";
const PVAT5 = "tax-uae-vat-5-purchases";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(businessId, userId, { name: "Values Customer LLC", isActive: true, trn: "100000000000003" } as never) as unknown as string;
const supplierId = createSupplier(businessId, userId, { name: "Values Supplier LLC", trn: "100000000000011" } as never) as unknown as string;
saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2036-05-08", rateToBase: "3.672500", source: "CBUAE", sourceReference: "pdf values" });
const usd = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2036-05-08", exchangeRateSource: "CBUAE" as const };
const DATE = "2036-05-10";
const TAX_DATE = "2036-05-08";
const tradeLine = { description: "Fit-out", quantity: "2", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: VAT5 };
const purchaseTradeLine = { ...tradeLine, taxCodeId: PVAT5 };
const saleLine = { description: "Fit-out", quantity: "2", unitPrice: "100", salesAccountId: SALES, taxCodeId: VAT5 };
const billLine = { description: "Goods", quantity: "2", unitPrice: "100", expenseAccountId: EXPENSE, taxCodeId: PVAT5 };

/** One document of every priced type with templates, in US dollars, with a reference (and a tax date where there is one). */
const docs: Record<string, string> = {
  "sales-quote": quotes.saveSalesQuote(businessId, userId, { ...usd, customerId, date: DATE, reference: "RFQ-SQ", lines: [tradeLine] } as never, "issue"),
  "sales-order": orders.saveSalesOrder(businessId, userId, { ...usd, customerId, date: DATE, reference: "PO-SO", lines: [tradeLine] } as never, "issue"),
  "sales-proforma": id(saveSalesProforma(businessId, userId, { ...usd, customerId, date: DATE, reference: "PO-PF", lines: [tradeLine] } as never, "issue" as never)),
  "purchase-quote": purchaseQuotes.savePurchaseQuote(businessId, userId, { ...usd, supplierId, date: DATE, reference: "SQ-PQ", lines: [purchaseTradeLine] } as never, "issue" as never),
  "purchase-order": purchaseOrders.savePurchaseOrder(businessId, userId, { ...usd, supplierId, date: DATE, reference: "Q-PO", lines: [purchaseTradeLine] } as never, "issue" as never),
  "purchase-proforma": id(savePurchaseProforma(businessId, userId, { ...usd, supplierId, date: DATE, reference: "SP-PF", lines: [purchaseTradeLine] } as never, "issue" as never)),
};
docs["sales-invoice"] = id(createInvoice(businessId, userId, { ...usd, customerId, invoiceDate: DATE, taxDate: TAX_DATE, dueDate: "2036-06-10", reference: "PO-SI", supplyEmirate: "sharjah", lines: [saleLine] } as never, "post"));
docs["sales-credit-note"] = id(saveCreditNote(businessId, userId, { ...usd, customerId, sourceInvoiceId: docs["sales-invoice"], date: DATE, taxDate: TAX_DATE, reference: "RMA-CN", reason: "Returned", lines: [{ ...saleLine, quantity: "1" }] } as never, "post"));
docs["purchase-invoice"] = id(savePurchaseInvoice(businessId, userId, { ...usd, supplierId, supplierInvoiceNumber: "SUP-PI-1", invoiceDate: DATE, taxDate: TAX_DATE, dueDate: "2036-06-10", reference: "REF-PI", lines: [billLine] } as never, "post"));
docs["debit-note"] = id(saveDebitNote(businessId, userId, { ...usd, supplierId, purchaseInvoiceId: docs["purchase-invoice"], date: DATE, taxDate: TAX_DATE, reference: "REF-DN", reason: "Short delivery", lines: [{ ...billLine, quantity: "1" }] } as never, "post"));
const receiptId = id(createReceipt(businessId, userId, { ...usd, customerId, invoiceId: docs["sales-invoice"], date: DATE, bankAccountId: BANK, amount: "50", reference: "TT-REC-1" } as never));
const paymentId = id(createSupplierPayment(businessId, userId, { ...usd, supplierId, invoiceId: docs["purchase-invoice"], date: DATE, bankAccountId: BANK, amount: "50", reference: "TT-PAY-1" } as never));

const data = (type: string, docId: string) => buildDocumentTemplateData(businessId, userId, "Values", "AED", type, docId).data;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const preset = (key: string): Settings =>
  ({ ...defaultSettings, templateType: "layout", fieldsVersion: F.PRINT_FIELDS_VERSION, layout: { root: { props: { model: parts.PAGE_MODEL } }, content: parts.presetPage(key).content } }) as Settings;
/** Everything a template can print switched on. */
const everything = { ...F.applyFieldChoices(preset("modern"), Object.fromEntries(F.PRINT_FIELDS.map((field) => [field.key, true]))), logoUrl: PNG } as Settings;
const html = (type: string, values: Data, settings: Settings = everything) =>
  renderLayoutDocument(parts.expandPage(parseLayout(settings.layout)), { data: values, variant: resolveDocumentVariant(type, settings, values), settings });

/** Each optional value a document's data carries, the field that prints it, and the text it prints. */
const VALUE_FIELDS: [keyof Data, string, (values: Data) => string][] = [
  ["supplyDate", "details.supply-date", (values) => values.supplyDate!],
  ["supplyEmirate", "details.supply-emirate", (values) => `Place of supply</td><td class="l-colon">:</td><td>${values.supplyEmirate}`],
  ["foreignDetail", "totals.foreign", (values) => values.foreignDetail!.split(" • ")[0]],
  ["references", "details.references", (values) => values.references![0].value],
  ["revisedDate", "details.revised", (values) => values.revisedDate!],
  ["reverseChargeNote", "totals.reverse-charge", () => "Reverse charge:"],
  ["totalInWords", "totals.words", (values) => values.totalInWords!],
  ["customerTrn", "party.trn", (values) => values.customerTrn!],
];

test("the exchange-rate line reads the same for every document type as before it was shared", () => {
  // Money prints with a no-break space after the currency code.
  const foreignCurrencyDetail = (input: Parameters<typeof shared>[0]) => shared(input)?.replace(/\u00a0/g, " ");
  const base = { currency: "USD", baseCurrency: "AED", rate: "3.6725", baseTotalMinor: 385613 };
  const source = { source: "CBUAE", date: "2026-08-24" };
  // Sales and purchase invoices.
  assert.equal(foreignCurrencyDetail({ ...base, rateSource: source, baseTaxMinor: 18363 }), "Rate: 1 USD = 3.6725 AED (CBUAE, 2026-08-24) • Base Total: AED 3,856.13 • Base VAT: AED 183.63");
  // Quotes, orders and pro formas (no rate source stored on the document).
  assert.equal(foreignCurrencyDetail(base), "Rate: 1 USD = 3.6725 AED • Base Total: AED 3,856.13");
  // Credit notes (the invoice's rate).
  assert.equal(
    foreignCurrencyDetail({ ...base, rateSource: source, baseTaxMinor: 18363, rateLabel: "Original Rate", totalLabel: "Base Carrying Reduction" }),
    "Original Rate: 1 USD = 3.6725 AED (CBUAE, 2026-08-24) • Base Carrying Reduction: AED 3,856.13 • Base VAT: AED 183.63",
  );
  // Debit notes.
  assert.equal(foreignCurrencyDetail({ ...base, rateSource: source }), "Rate: 1 USD = 3.6725 AED (CBUAE, 2026-08-24) • Base Total: AED 3,856.13");
  // Receipts and payments: the realised difference only when there is one (negative too).
  const receipt = { currency: "USD", baseCurrency: "AED", rate: "3.67", rateSource: { source: "Manual", date: "2026-09-01" }, baseTotalMinor: 367000 };
  assert.equal(foreignCurrencyDetail({ ...receipt, realizedFxMinor: -125 }), "Rate: 1 USD = 3.67 AED (Manual, 2026-09-01) • Base Total: AED 3,670.00 • Realized FX: -AED 1.25");
  assert.equal(foreignCurrencyDetail({ ...receipt, realizedFxMinor: 0 }), "Rate: 1 USD = 3.67 AED (Manual, 2026-09-01) • Base Total: AED 3,670.00");
  // A base-currency document has none; a zero base total still prints.
  assert.equal(foreignCurrencyDetail({ ...base, currency: "AED" }), undefined);
  assert.equal(foreignCurrencyDetail({ ...base, baseTotalMinor: 0 }), "Rate: 1 USD = 3.6725 AED • Base Total: AED 0.00");
});

test("real documents: every value their data carries belongs to a field offered for the type, and switching it off removes it", () => {
  for (const [type, docId] of Object.entries(docs)) {
    const values = data(type, docId);
    const all = html(type, values);
    // Each type shows its exchange rate and its reference (made in USD, with one).
    assert.ok(values.foreignDetail, `${type}: exchange rate`);
    assert.ok(values.references?.length, `${type}: reference`);
    for (const [key, fieldKey, printedText] of VALUE_FIELDS) {
      const value = values[key];
      if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) continue;
      const field = F.printFieldByKey(fieldKey)!;
      const text = printedText(values);
      // Carried but not printed (a supplier's TRN on a purchase quote): not offered either.
      const prints = all.includes(text);
      assert.equal(F.fieldForType(field, type), prints, `${type}: ${String(key)} ${prints ? "prints but is not offered" : "is offered but does not print"}`);
      if (prints) assert.ok(!html(type, values, F.applyFieldChoices(everything, { [fieldKey]: false })).includes(text), `${type}: ${fieldKey} off hides it`);
    }
  }
});

test("tax date: purchase invoices and debit notes print it as Tax date, sales documents as Date of supply; each is offered under that name", () => {
  for (const type of ["purchase-invoice", "debit-note"]) {
    const values = data(type, docs[type]);
    assert.deepEqual([values.supplyDate, values.supplyDateLabel], ["08 May 2036", "Tax date"], type);
    assert.match(html(type, values), /Tax date<\/td><td class="l-colon">:<\/td><td>08 May 2036/);
    assert.equal(F.fieldLabel(F.printFieldByKey("details.supply-date")!, type), "Tax date");
  }
  for (const type of ["sales-invoice", "sales-credit-note"]) {
    const values = data(type, docs[type]);
    assert.deepEqual([values.supplyDate, values.supplyDateLabel], ["08 May 2036", "Date of supply"], type);
    assert.equal(F.fieldLabel(F.printFieldByKey("details.supply-date")!, type), "Date of supply");
  }
  // Types that cannot print it never carry it (quotes have no tax date), nor its label.
  const quote = data("sales-quote", docs["sales-quote"]);
  assert.deepEqual([quote.supplyDate, quote.supplyDateLabel], [undefined, undefined]);
  // The template's own list (all documents) says Date of supply.
  assert.equal(F.fieldLabel(F.printFieldByKey("details.supply-date")!, null), "Date of supply");
});

test("debit note and purchase invoice: the Fields popover lists the tax date (and the exchange rate), and switching them off hides them in the paper view, the PDF and a batch", async () => {
  for (const type of ["purchase-invoice", "debit-note"]) {
    const picker = getDocumentViewData(businessId, userId, "Values", "AED", type, docs[type]).templatePicker;
    assert.equal(picker.templateFields?.["details.supply-date"], true, `${type}: tax date offered, on`);
    assert.equal(picker.templateFields?.["totals.foreign"], true, `${type}: exchange rate offered, on`);
  }
  const type = "debit-note";
  const docId = docs[type];
  templates.setDocumentFieldOverrides(businessId, userId, type, docId, { "details.supply-date": false, "totals.foreign": false });
  const values = data(type, docId);
  const rate = values.foreignDetail!.split(" • ")[0];
  const printedBy = (settings: Settings) => renderLayoutDocument(pageLayoutOf(settings)!, { data: values, variant: resolveDocumentVariant(type, settings, values), settings });
  const stored = templates.getDocumentTemplateSettings(businessId, userId, type, docId);
  const paths = {
    single: printedBy(parts.normalizeTemplateSettings(templateSettingsSchema.parse({ ...defaultSettings, ...stored }))),
    batch: printedBy(templateSettingsSchema.parse(stored)),
    paper: printedBy(getDocumentViewData(businessId, userId, "Values", "AED", type, docId).settings),
  };
  for (const [name, printed] of Object.entries(paths)) {
    assert.ok(!printed.includes("Tax date") && !printed.includes(rate), `${name}: hidden`);
    assert.ok(printed.includes("REF-DN"), `${name}: the reference still prints`);
  }
  assert.equal(paths.batch, paths.single);
  assert.equal(paths.paper, paths.single);
  // Back to the template: printed again.
  templates.setDocumentFieldOverrides(businessId, userId, type, docId, null);
  const again = printedBy(templates.getDocumentTemplateSettings(businessId, userId, type, docId));
  assert.ok(again.includes("Tax date") && again.includes(rate));
});

test("receipts and payments print their reference and exchange rate unless the template hides References / the exchange rate", () => {
  for (const [type, docId, reference] of [["receipt", receiptId, "TT-REC-1"], ["supplier-payment", paymentId, "TT-PAY-1"]] as const) {
    const values = data(type, docId);
    assert.deepEqual(values.references, [{ label: "Reference", value: reference }], type);
    assert.match(values.foreignDetail ?? "", /^Rate: 1 USD = 3\.672500 AED \(CBUAE, 2036-05-08\) • Base Total: AED\s/, type);
    // The settings a receipt prints with: the template's page read by the Standard layout.
    const shown = templates.getDocumentTemplateSettings(businessId, userId, type, docId);
    assert.deepEqual([shown.showReferences, shown.showForeign], [true, true], `${type}: the default template shows both`);
  }
  const look = (settings: Settings) => parts.standardLookFromPage(settings);
  const hidden = look(F.applyFieldChoices(preset("modern"), { "details.references": false, "totals.foreign": false }));
  assert.deepEqual([hidden.showReferences, hidden.showForeign], [false, false]);
  // A page with no details block or totals has nowhere to say: shown (as before).
  const bare = look({ ...preset("modern"), layout: { root: { props: { model: parts.PAGE_MODEL } }, content: [] } } as Settings);
  assert.deepEqual([bare.showReferences, bare.showForeign], [true, true]);
});

test("receipts and payments: the Standard layout's paper view and PDF leave out what the template hides", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { DocumentPaperSheet } = await import("../../src/modules/document-templates/components/document-paper-sheet");
  const { renderDocumentPdf } = await import("../../src/modules/document-templates/template-registry");
  const { execFileSync } = await import("node:child_process");
  const { existsSync, writeFileSync } = await import("node:fs");
  const values = data("receipt", receiptId);
  const shownLook = parts.standardLookFromPage(preset("modern"));
  const hiddenLook = parts.standardLookFromPage(F.applyFieldChoices(preset("modern"), { "details.references": false, "totals.foreign": false }));
  const paper = (settings: Settings) => renderToStaticMarkup(createElement(DocumentPaperSheet, { data: values, settings, variant: resolveDocumentVariant("receipt", settings, values) }));
  assert.ok(paper(shownLook).includes("TT-REC-1") && paper(shownLook).includes("Rate: 1 USD"));
  assert.ok(!paper(hiddenLook).includes("TT-REC-1") && !paper(hiddenLook).includes("Rate: 1 USD"));
  if (!existsSync("/usr/bin/pdftotext")) return;
  const text = async (settings: Settings) => {
    const file = path.join(process.env.ERP_DATA_DIR!, `receipt-${Math.random().toString(36).slice(2)}.pdf`);
    writeFileSync(file, await renderDocumentPdf(businessId, userId, "receipt", values, settings));
    return execFileSync("pdftotext", ["-layout", file, "-"]).toString();
  };
  const shown = await text(shownLook);
  const hidden = await text(hiddenLook);
  assert.match(shown, /TT-REC-1/);
  assert.match(shown, /Rate: 1 USD/);
  assert.doesNotMatch(hidden, /TT-REC-1|Rate: 1 USD/);
  assert.match(hidden, /RECEIPT/);
});

// ---------------------------------------------------------------- place of supply (emirate)

const setDefaultEmirate = (emirate: string | null) => sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = ? WHERE id = 'default'").run(emirate);
const ZERO = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const invoice = (extra: Record<string, unknown>, intent: "draft" | "post", lines = [saleLine]) =>
  id(createInvoice(businessId, userId, { customerId, currencyCode: "AED", exchangeRateToBase: "1", invoiceDate: DATE, dueDate: "2036-06-10", lines, ...extra } as never, intent));
const emirateOf = (type: string, docId: string) => data(type, docId).supplyEmirate;
const PLACE = /Place of supply<\/td><td class="l-colon">:<\/td><td>([^<]*)</;

test("place of supply: the emirate chosen on the document, else the business default (drafts), else nothing", () => {
  setDefaultEmirate("dubai");
  assert.equal(emirateOf("sales-invoice", invoice({ supplyEmirate: "abu_dhabi" }, "draft")), "Abu Dhabi", "explicit");
  const noEmirate = invoice({}, "draft");
  assert.equal(sqlite.prepare("SELECT supply_emirate FROM sales_invoices WHERE id = ?").pluck().get(noEmirate), null, "nothing stored on the invoice");
  assert.equal(emirateOf("sales-invoice", noEmirate), "Dubai", "the business default");
  assert.equal(PLACE.exec(html("sales-invoice", data("sales-invoice", noEmirate)))?.[1], "Dubai", "printed after the date of supply");
  // No default either: nothing printed, not even the label.
  setDefaultEmirate(null);
  assert.equal(emirateOf("sales-invoice", noEmirate), undefined);
  assert.ok(!html("sales-invoice", data("sales-invoice", noEmirate)).includes("Place of supply"));
  // Only zero-rated lines: posting reports no emirate, so the draft names none either (unless one was chosen).
  setDefaultEmirate("dubai");
  const zeroRated = [{ ...saleLine, taxCodeId: ZERO }];
  assert.equal(emirateOf("sales-invoice", invoice({}, "draft", zeroRated)), undefined);
  assert.equal(emirateOf("sales-invoice", invoice({ supplyEmirate: "fujairah" }, "draft", zeroRated)), "Fujairah");
});

test("place of supply: a posted invoice keeps the emirate it reported after the default changes; its credit notes print the invoice's", () => {
  setDefaultEmirate("dubai");
  const posted = invoice({}, "post");
  assert.equal(sqlite.prepare("SELECT supply_emirate FROM tax_entries WHERE source_type = 'sales_invoice' AND source_id = ? LIMIT 1").pluck().get(posted), "dubai");
  setDefaultEmirate("ajman");
  assert.equal(emirateOf("sales-invoice", posted), "Dubai", "what the VAT return has, not today's default");
  // A posted zero-rated invoice reported none: none printed, whatever the default.
  const zero = invoice({}, "post", [{ ...saleLine, taxCodeId: ZERO }]);
  assert.equal(emirateOf("sales-invoice", zero), undefined);

  // Credit notes take the invoice's emirate when saved; drafts and posted ones print it.
  const sharjah = invoice({ supplyEmirate: "sharjah" }, "post");
  const draftNote = id(saveCreditNote(businessId, userId, { customerId, currencyCode: "AED", exchangeRateToBase: "1", sourceInvoiceId: sharjah, date: DATE, reason: "Returned", lines: [{ ...saleLine, quantity: "1" }] } as never, "draft"));
  assert.equal(emirateOf("sales-credit-note", draftNote), "Sharjah");
  const postedNote = id(saveCreditNote(businessId, userId, { customerId, currencyCode: "AED", exchangeRateToBase: "1", sourceInvoiceId: sharjah, date: DATE, reason: "Returned", lines: [{ ...saleLine, quantity: "1" }] } as never, "post"));
  setDefaultEmirate("ras_al_khaimah");
  assert.equal(emirateOf("sales-credit-note", postedNote), "Sharjah");
  // Only sales invoices and credit notes print it.
  for (const type of ["sales-quote", "sales-order", "purchase-invoice", "debit-note"]) assert.equal(data(type, docs[type]).supplyEmirate, undefined, type);
  setDefaultEmirate("dubai");
});

test("place of supply field: on for templates saved before it and for new ones; off stays off; offered on invoices and credit notes only", () => {
  const field = F.printFieldByKey("details.supply-emirate")!;
  assert.deepEqual([...field.types!].sort(), ["sales-credit-note", "sales-invoice"]);
  const doc = { ...data("sales-invoice", docs["sales-invoice"]) };
  assert.equal(doc.supplyEmirate, "Sharjah");
  // A template saved at registry version 1 (before the field): reading it prints the emirate.
  const v1 = { ...preset("modern"), fieldsVersion: 1 } as Settings;
  const read = parts.normalizeTemplateSettings(v1);
  assert.equal(read.fieldsVersion, F.PRINT_FIELDS_VERSION);
  assert.equal(F.fieldStates(read, "sales-invoice")["details.supply-emirate"].on, true);
  assert.equal(PLACE.exec(html("sales-invoice", doc, read))?.[1], "Sharjah");
  // Unstamped (older still) too; a new template (current version) too.
  const unstamped = { ...preset("classic") } as Settings;
  delete unstamped.fieldsVersion;
  assert.equal(F.fieldStates(parts.normalizeTemplateSettings(unstamped), "sales-invoice")["details.supply-emirate"].on, true);
  assert.equal(F.fieldStates(preset("modern"), "sales-invoice")["details.supply-emirate"].on, true);
  // Switched off and saved at the current version: it stays off when read again; a document can show it.
  const off = F.applyFieldChoices(preset("modern"), { "details.supply-emirate": false });
  const reread = parts.normalizeTemplateSettings(templateSettingsSchema.parse(off));
  assert.equal(F.fieldStates(reread, "sales-invoice")["details.supply-emirate"].on, false);
  assert.ok(!html("sales-invoice", doc, reread).includes("Place of supply"));
  assert.equal(F.fieldStates(F.applyFieldChoices(reread, { "details.supply-emirate": true }), "sales-invoice")["details.supply-emirate"].on, true);
  // Not offered on a quote; a quote never prints it even when its data had one.
  assert.equal(F.fieldStates(preset("modern"), "sales-quote")["details.supply-emirate"], undefined);
  // Per document: hidden on one invoice only.
  const invoiceId = docs["sales-invoice"];
  templates.setDocumentFieldOverrides(businessId, userId, "sales-invoice", invoiceId, { "details.supply-emirate": false });
  const own = templates.getDocumentTemplateSettings(businessId, userId, "sales-invoice", invoiceId);
  assert.ok(!renderLayoutDocument(pageLayoutOf(own)!, { data: doc, variant: resolveDocumentVariant("sales-invoice", own, doc), settings: own }).includes("Place of supply"));
  templates.setDocumentFieldOverrides(businessId, userId, "sales-invoice", invoiceId, null);
});

test("a document's row height, page fill and spacing print the same in the paper view, the single PDF and a batch", () => {
  const type = "sales-invoice";
  const docId = docs[type];
  const content = (templates.getDocumentTemplateSettings(businessId, userId, type, docId).layout as { content: { type: string; props: Record<string, unknown> }[] }).content;
  const totals = String(content.find((item) => item.type === "TotalsPart")!.props.id);
  templates.setDocumentFieldOverrides(businessId, userId, type, docId, null, { rowPadding: 9, pageFill: "lines" }, { [totals]: 36 });
  const values = data(type, docId);
  const printedBy = (settings: Settings) => renderLayoutDocument(pageLayoutOf(settings)!, { data: values, variant: resolveDocumentVariant(type, settings, values), settings });
  const stored = templates.getDocumentTemplateSettings(businessId, userId, type, docId);
  const single = printedBy(parts.normalizeTemplateSettings(templateSettingsSchema.parse({ ...defaultSettings, ...stored })));
  const batch = printedBy(templateSettingsSchema.parse(stored));
  const view = getDocumentViewData(businessId, userId, "Values", "AED", type, docId);
  const paper = printedBy(view.settings);
  assert.equal(batch, single);
  assert.equal(paper, single);
  assert.ok(single.includes('<tr class="l-fill">') && single.includes(".l-table td{padding:9px 6px;") && single.includes('style="margin-top:calc(10px + 36pt)"'));
  // The popover reads the template's values and the document's own.
  assert.deepEqual(view.templatePicker.templateOptions, { rowPadding: 5, pageFill: "none" });
  assert.deepEqual(view.templatePicker.fieldOverrides?.options, { rowPadding: 9, pageFill: "lines" });
  assert.deepEqual(view.templatePicker.fieldOverrides?.gaps, { [totals]: 36 });
  templates.setDocumentFieldOverrides(businessId, userId, type, docId, null, null);
  const reset = printedBy(templates.getDocumentTemplateSettings(businessId, userId, type, docId));
  assert.ok(!reset.includes("l-fill") && !reset.includes(' style="margin-top:'));
});

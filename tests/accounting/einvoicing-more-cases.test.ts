import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// E-invoices for more cases (business schema v88, 23 Dec 2026), from real posted documents:
// foreign currency, exports and buyers abroad, a seller that is not VAT registered, part invoices of an
// order, the same tax group, the reason code of "not needed" documents and the refresh that picks up
// documents refused before, the paged register and the draft hint. Every payload is checked against the
// official PINT AE 1.0.5 Schematron (and the UBL 2.1 XSD when ERP_UBL_XSD_DIR is set).

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateEInvoiceCases } = await import("../../src/core/db/business-migrations");
const { createCustomer, updateCustomer, getCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, postInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { convertToBase } = await import("../../src/modules/currency/conversion");
const { createTaxCode, updateTaxCode, listTaxCodes } = await import("../../src/modules/accounting/services/tax-code-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, parseValidation } = await import("../../src/modules/einvoicing/outbox/document-service");
const { JOB_REFRESH } = await import("../../src/modules/einvoicing/outbox/job-kinds");
const { handleRefreshJob } = await import("../../src/modules/einvoicing/outbox/refresh");
const service = await import("../../src/modules/einvoicing/einvoice-service");
const { parseCanonical } = await import("../../src/modules/einvoicing/domain/canonical");
const { addBusinessDays } = await import("../../src/modules/einvoicing/domain/deadline");
const { pintArtefactsAvailable, validatePintAe } = await import("../../src/modules/einvoicing/pint-ae/validator");

const XSD_DIR = process.env.ERP_UBL_XSD_DIR;
const HAS_XSD = Boolean(XSD_DIR && existsSync(path.join(XSD_DIR, "maindoc", "UBL-Invoice-2.1.xsd")));
const scratch = mkdtempSync(path.join(tmpdir(), "einv-cases-"));

function assertOfficiallyValid(xml: string | null, label: string) {
  assert.ok(xml, `${label}: has a payload`);
  if (pintArtefactsAvailable("1.0.5")) {
    const fatal = validatePintAe("1.0.5", xml).issues.filter((issue) => issue.flag === "fatal");
    assert.deepEqual(fatal.map((issue) => `${issue.ruleId}: ${issue.message}`), [], `${label}: official PINT AE 1.0.5 Schematron`);
  }
  if (HAS_XSD) {
    const file = path.join(scratch, `${label.replace(/\W+/g, "_")}.xml`);
    writeFileSync(file, xml);
    execFileSync("xmllint", ["--noout", "--schema", path.join(XSD_DIR!, "maindoc", xml.includes("<CreditNote") ? "UBL-CreditNote-2.1.xsd" : "UBL-Invoice-2.1.xsd"), file], { stdio: "pipe" });
  }
}

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const income = one<{ id: string }>("SELECT default_sales_account_id AS id FROM business_accounting_settings").id;
const code = (id: string) => one<{ id: string; is_export: number }>("SELECT id, is_export FROM tax_codes WHERE id = ?", id);
const vat5 = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction = 'both' AND is_active = 1 LIMIT 1").id;
const zero = "tax-zero-rated-sales";
const zeroExport = "tax-zero-rated-export-sales";
const noVat = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND direction = 'both' AND is_active = 1 LIMIT 1").id;
sqlite.prepare(`UPDATE business_profile SET legal_name = 'Northstar Technical Services LLC', company_registration_number = '112345678900003',
  address_line_1 = '1 Sheikh Zayed Road', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
const sellerTrn = one<{ trn: string }>("SELECT trn FROM business_tax_settings WHERE id = 'default'").trn;
const settings = (extra: Record<string, unknown> = {}) => saveEInvoiceSettings(b, u, { enabled: true, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10", ...extra } as never);
settings();

const DAY = "2026-12-21";
const NEXT_DAY = "2026-12-22";
const licence = { legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED" };
const uaeAddress = { countryCode: "AE", addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi" };
const kuwaitAddress = { countryCode: "KW", addressLine1: "12 Port Road", city: "Kuwait City", countrySubdivision: "Hawalli" };
const customer = (name: string, extra: Record<string, unknown> = {}) => createCustomer(b, u, { name, ...uaeAddress, ...extra } as never);
const uae = customer("Gulf Buyer LLC", { trn: "100234567800003", ...licence });

type Line = { description?: string; quantity?: string; unitPrice: string; taxCodeId?: string; itemId?: string; discountType?: string; discountValue?: string };
const invoiceInput = (customerId: string, lines: Line[], extra: Record<string, unknown> = {}) => ({
  customerId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", ...extra,
  lines: lines.map((line) => ({ description: "Service", quantity: "1", salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "0", ...line })),
}) as never;
const post = (customerId: string, lines: Line[], extra: Record<string, unknown> = {}) => createInvoice(b, u, invoiceInput(customerId, lines, extra), "post");
const doc = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => getEInvoiceDocumentBySource(sqlite, sourceType, sourceId)!;
const canonical = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => parseCanonical(doc(sourceId, sourceType).canonical_json)!;
const errors = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") =>
  parseValidation(doc(sourceId, sourceType).validation_json).readiness.filter((issue) => issue.severity === "error").map((issue) => issue.ruleId);
const cents = (value: string) => Math.round(Number(value) * 100);
const fxOf = (currencyCode: string, rate: string, date = DAY) => {
  saveExchangeRate(b, u, { currencyCode, rateDate: date, rateToBase: rate, source: "CBUAE" });
  return { currencyCode, exchangeRateToBase: rate, exchangeRateDate: date, exchangeRateSource: "CBUAE", invoiceDate: date, dueDate: date };
};
const header = (id: string, table = "sales_invoices") => one<{ base_subtotal_minor: number; base_tax_minor: number; base_total_minor: number; total_minor: number }>(`SELECT base_subtotal_minor, base_tax_minor, base_total_minor, total_minor FROM ${table} WHERE id = ?`, id);
const ledger = (id: string, sourceType = "sales_invoice") => one<{ debit: number; credit: number }>(
  "SELECT SUM(l.debit_minor) AS debit, SUM(l.credit_minor) AS credit FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = ? AND e.source_id = ?", sourceType, id);
/** The AED line amounts add up to the ledger: lines − the converted discount on the total = the posted base amounts. */
function assertAedLinesMatchLedger(id: string, decimals: number, table = "sales_invoices", lineTable = "sales_invoice_lines", parent = "invoice_id") {
  const snapshot = canonical(id, table === "sales_invoices" ? "sales_invoice" : "sales_credit_note");
  const base = header(id, table);
  const rate = one<{ rate: string }>(`SELECT exchange_rate_to_base AS rate FROM ${table} WHERE id = ?`, id).rate;
  const discounts = sqlite.prepare(`SELECT document_discount_net_minor AS net, document_discount_tax_minor AS tax FROM ${lineTable} WHERE ${parent} = ?`).all(id) as { net: number; tax: number }[];
  const discountNet = discounts.reduce((sum, row) => sum + convertToBase(row.net, decimals, 2, rate), 0);
  const discountTax = discounts.reduce((sum, row) => sum + convertToBase(row.tax, decimals, 2, rate), 0);
  const lineTotal = snapshot.lines.reduce((sum, line) => sum + cents(line.lineAmountAed), 0);
  const lineVat = snapshot.lines.reduce((sum, line) => sum + cents(line.lineVatAed), 0);
  assert.equal(lineVat - discountTax, base.base_tax_minor, "line VAT in AED adds up to the ledger's VAT");
  assert.equal(lineTotal - discountNet - discountTax, base.base_total_minor, "line amounts in AED add up to the ledger's total");
  assert.deepEqual([cents(snapshot.fx!.taxAmountAed), cents(snapshot.fx!.totalAmountAed)], [base.base_tax_minor, base.base_total_minor]);
  const posted = ledger(id, table === "sales_invoices" ? "sales_invoice" : "sales_credit_note");
  assert.equal(posted.debit, posted.credit, "the posting balances");
  assert.equal(posted.debit, base.base_total_minor, "and is the amount the e-invoice reports in AED");
}

test("tax codes: a new business has a Zero Rated Export code; the tick is kept only on a zero-rated sales code", () => {
  assert.deepEqual([code(zero).is_export, code(zeroExport).is_export, code(vat5).is_export], [0, 1, 0]);
  const liability = one<{ id: string }>("SELECT sales_tax_account_id AS id FROM tax_codes WHERE id = ?", vat5).id;
  const base = { rate: "0", salesTaxAccountId: "", purchaseTaxAccountId: "", isRecoverable: false, isActive: true, exemptionReasonCode: "" };
  createTaxCode(b, u, { ...base, name: "Exports of services", direction: "sales", vatCategory: "zero_rated", isExport: true } as never);
  createTaxCode(b, u, { ...base, name: "Zero purchases", direction: "purchases", vatCategory: "zero_rated", isExport: true } as never);
  createTaxCode(b, u, { ...base, name: "Standard ticked", rate: "5", direction: "sales", vatCategory: "standard", salesTaxAccountId: liability, isExport: true } as never);
  createTaxCode(b, u, { ...base, name: "Exempt ticked", direction: "sales", vatCategory: "exempt", isExport: true } as never);
  const byName = (name: string) => listTaxCodes(b, u).find((entry) => entry.name === name)!;
  assert.deepEqual(["Exports of services", "Zero purchases", "Standard ticked", "Exempt ticked"].map((name) => byName(name).isExport), [true, false, false, false]);
  // Unticking is an ordinary edit, and is logged.
  const services = byName("Exports of services");
  updateTaxCode(b, u, services.id, { ...base, name: services.name, direction: "sales", vatCategory: "zero_rated", isExport: false } as never);
  assert.equal(byName("Exports of services").isExport, false);
  const logged = one<{ summary: string; details_json: string }>("SELECT summary, details_json FROM activity_logs WHERE entity_type = 'tax_code' AND entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", services.id);
  assert.match(logged.summary, /^Updated tax code/);
  assert.deepEqual([JSON.parse(logged.details_json).isExport, JSON.parse(logged.details_json).previous.isExport], [false, true]);
});

test("foreign currency: a USD invoice with a 12-decimal rate, line and total discounts", () => {
  const id = post(uae, [
    { description: "Laptop", quantity: "2", unitPrice: "500.00" },
    { description: "Support", quantity: "3", unitPrice: "33.33", discountType: "percentage", discountValue: "10" },
    { description: "Freight", unitPrice: "40.00", taxCodeId: zero },
  ], { ...fxOf("USD", "3.672512345678"), documentDiscountType: "fixed", documentDiscountValue: "50" });
  assert.equal(doc(id).status, "Ready", JSON.stringify(errors(id)));
  const snapshot = canonical(id);
  assert.deepEqual([snapshot.currency, snapshot.taxCurrency, snapshot.typeCode, snapshot.transactionFlags], ["USD", "AED", "380", "00000000"]);
  assert.equal(snapshot.fx!.rate, "3.672512", "BTAE-04 keeps 6 decimals of the stored 12 (ibr-002-ae)");
  assertAedLinesMatchLedger(id, 2);
  const xml = doc(id).xml_payload!;
  assert.match(xml, /<cbc:CalculationRate>3.672512<\/cbc:CalculationRate>/);
  assert.match(xml, new RegExp(`<cbc:DocumentDescription>${snapshot.fx!.totalAmountAed.replace(".", "\\.")}</cbc:DocumentDescription>`));
  assert.match(xml, new RegExp(`<cbc:PayableAmount currencyID="USD">${snapshot.totals.payable.replace(".", "\\.")}</cbc:PayableAmount>`));
  assertOfficiallyValid(xml, "USD invoice");
  // The same invoice with the prices including VAT.
  const inclusive = post(uae, [{ unitPrice: "105.00" }, { unitPrice: "19.99", quantity: "7" }], { ...fxOf("USD", "3.672512345678"), amountsIncludeTax: true });
  assert.equal(doc(inclusive).status, "Ready", JSON.stringify(errors(inclusive)));
  assertAedLinesMatchLedger(inclusive, 2);
  assertOfficiallyValid(doc(inclusive).xml_payload, "USD invoice, prices including VAT");
});

test("foreign currency: three decimals (KWD), none (JPY), and a fully discounted line", () => {
  saveCurrency(b, u, { code: "KWD", name: "Kuwaiti Dinar", minorUnit: 3, isActive: true });
  saveCurrency(b, u, { code: "JPY", name: "Japanese Yen", minorUnit: 0, isActive: true });
  const dinar = post(uae, [{ quantity: "2.5", unitPrice: "10.125" }, { unitPrice: "0.333", quantity: "3" }], { ...fxOf("KWD", "11.951234"), documentDiscountType: "percentage", documentDiscountValue: "5" });
  assert.equal(doc(dinar).status, "Ready", JSON.stringify(errors(dinar)));
  assert.match(doc(dinar).xml_payload!, /<cbc:PriceAmount currencyID="KWD">10\.125<\/cbc:PriceAmount>/);
  assert.match(doc(dinar).xml_payload!, /<cbc:PayableAmount currencyID="KWD">\d+\.\d{3}<\/cbc:PayableAmount>/);
  assert.match(doc(dinar).xml_payload!, /<cbc:Amount currencyID="AED">\d+\.\d{2}<\/cbc:Amount>/, "the AED line amounts keep two decimals");
  assertAedLinesMatchLedger(dinar, 3);
  assertOfficiallyValid(doc(dinar).xml_payload, "KWD invoice");

  const yen = post(uae, [{ quantity: "3", unitPrice: "1500" }, { unitPrice: "333", discountType: "fixed", discountValue: "33" }], fxOf("JPY", "0.024512"));
  assert.equal(doc(yen).status, "Ready", JSON.stringify(errors(yen)));
  assert.match(doc(yen).xml_payload!, /<cbc:PayableAmount currencyID="JPY">\d+<\/cbc:PayableAmount>/);
  assert.doesNotMatch(doc(yen).xml_payload!, /currencyID="JPY">\d+\.\d/, "no decimals on a yen amount");
  assertAedLinesMatchLedger(yen, 0);
  assertOfficiallyValid(doc(yen).xml_payload, "JPY invoice");

  const free = post(uae, [{ unitPrice: "25.00", quantity: "4", discountType: "percentage", discountValue: "100" }, { unitPrice: "10.00" }], fxOf("USD", "3.672512345678"));
  assert.equal(doc(free).status, "Ready", JSON.stringify(errors(free)));
  assert.deepEqual([canonical(free).lines[0].netAmount, canonical(free).lines[0].lineAmountAed, canonical(free).lines[0].lineVatAed], ["0.00", "0.00", "0.00"]);
  assertAedLinesMatchLedger(free, 2);
  assertOfficiallyValid(doc(free).xml_payload, "USD invoice with a free line");
});

test("foreign currency: a credit note keeps its invoice's rate, whatever the rate of its own day, and reports its own AED amounts", () => {
  const invoice = post(uae, [{ unitPrice: "1000.00" }], fxOf("USD", "3.672512345678"));
  // Another rate exists for the credit note's day: the app credits at the invoice's rate, and so does the e-credit note.
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: NEXT_DAY, rateToBase: "3.6731", source: "CBUAE" });
  const note = saveCreditNote(b, u, {
    customerId: uae, sourceInvoiceId: invoice, date: NEXT_DAY, taxDate: NEXT_DAY, reason: "Price reduced", einvoiceReasonCode: "DL8.61.1.C",
    currencyCode: "USD", exchangeRateToBase: "3.6731", exchangeRateDate: NEXT_DAY, exchangeRateSource: "CBUAE", documentDiscountType: "fixed", documentDiscountValue: "5",
    lines: [{ description: "Price reduction", quantity: "1", unitPrice: "200.00", salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "0" }],
  } as never, "post");
  const noteId = typeof note === "string" ? note : (note as { id: string }).id;
  assert.equal(doc(noteId, "sales_credit_note").status, "Ready", JSON.stringify(errors(noteId, "sales_credit_note")));
  const snapshot = canonical(noteId, "sales_credit_note");
  assert.equal(one<{ rate: string }>("SELECT exchange_rate_to_base AS rate FROM sales_credit_notes WHERE id = ?", noteId).rate, "3.672512345678");
  assert.deepEqual([snapshot.typeCode, snapshot.currency, snapshot.fx!.rate, canonical(invoice).fx!.rate], ["381", "USD", "3.672512", "3.672512"]);
  assert.equal(snapshot.creditNote!.precedingInvoice!.id, invoice);
  assertAedLinesMatchLedger(noteId, 2, "sales_credit_notes", "sales_credit_note_lines", "credit_note_id");
  const xml = doc(noteId, "sales_credit_note").xml_payload!;
  assert.ok(xml.indexOf("<cac:TaxExchangeRate>") < xml.indexOf("<cbc:AllowanceChargeReasonCode>95"), "UBL order of a credit note");
  assertOfficiallyValid(xml, "USD credit note");
});

const kuwait = customer("Kuwait Trading Co", { ...kuwaitAddress, einvoiceDelivery: "not_on_einvoicing" });

test("exports: the Export tick on the tax code sets the flag, the address 9900000099 and the delivery address", () => {
  const exported = post(kuwait, [{ description: "Cosmetics", quantity: "10", unitPrice: "120.00", taxCodeId: zeroExport }]);
  assert.equal(doc(exported).status, "Ready", JSON.stringify(errors(exported)));
  const snapshot = canonical(exported);
  assert.deepEqual([snapshot.transactionFlags, snapshot.buyer.endpoint, snapshot.typeCode], ["00000001", { scheme: "0235", id: "9900000099" }, "380"]);
  assert.deepEqual(snapshot.delivery, { line1: "12 Port Road", line2: null, city: "Kuwait City", subdivision: "Hawalli", postalCode: null, countryCode: "KW" });
  assert.match(doc(exported).xml_payload!, /<cac:Delivery>[\s\S]*<cbc:CountrySubentity>Hawalli<\/cbc:CountrySubentity>/);
  assertOfficiallyValid(doc(exported).xml_payload, "export");

  // Mixed lines: one export line makes the document an export; the standard-rated line stays S.
  const mixed = post(kuwait, [{ unitPrice: "300.00", taxCodeId: zeroExport }, { unitPrice: "100.00" }]);
  assert.equal(doc(mixed).status, "Ready", JSON.stringify(errors(mixed)));
  assert.deepEqual([canonical(mixed).transactionFlags, canonical(mixed).lines.map((line) => line.vat.category)], ["00000001", ["Z", "S"]]);
  assertOfficiallyValid(doc(mixed).xml_payload, "export with a standard-rated line");

  // The plain zero-rated code abroad: held with the export question, not sent as an ordinary sale on 9900000098
  // (it would pass the official check), and not asked for a tax number an export does not need.
  const plain = post(kuwait, [{ unitPrice: "300.00", taxCodeId: zero }]);
  assert.deepEqual([doc(plain).status, errors(plain), canonical(plain).buyer.endpoint?.id, canonical(plain).transactionFlags], ["NeedsData", ["EXPORT_NOT_MARKED"], "9900000098", "00000000"]);
  assert.equal(canonical(plain).delivery, undefined);
  const withVatNumber = post(customer("GB VAT Ltd", { countryCode: "GB", addressLine1: "1 High St", city: "London", countrySubdivision: "London", trn: "GB123456789", einvoiceDelivery: "not_on_einvoicing" }), [{ unitPrice: "100.00", taxCodeId: zero }]);
  assert.deepEqual([doc(withVatNumber).status, errors(withVatNumber), doc(withVatNumber).xml_payload], ["NeedsData", ["EXPORT_NOT_MARKED"], null], "a foreign VAT number does not make it an ordinary sale");
  // Ticking Export on the code answers it: the waiting document is checked again as an export.
  sqlite.prepare("UPDATE tax_codes SET is_export = 1 WHERE id = ?").run(zero);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(withVatNumber).status, canonical(withVatNumber).transactionFlags, canonical(withVatNumber).buyer.endpoint?.id], ["Ready", "00000001", "9900000099"]);
  assertOfficiallyValid(doc(withVatNumber).xml_payload, "zero-rated abroad, marked as an export");
  sqlite.prepare("UPDATE tax_codes SET is_export = 0 WHERE id = ?").run(zero);
  // A standard-rated sale to the same kind of customer is an ordinary sale: its VAT number identifies it.
  const standard = post(customer("GB VAT 2 Ltd", { countryCode: "GB", addressLine1: "1 High St", city: "London", countrySubdivision: "London", trn: "GB123456789", einvoiceDelivery: "not_on_einvoicing" }), [{ unitPrice: "100.00" }]);
  assert.deepEqual([doc(standard).status, canonical(standard).buyer.endpoint?.id], ["Ready", "9900000098"]);

  // An export in USD to a UAE customer on the network keeps that customer's own address.
  const uaeExport = post(uae, [{ unitPrice: "300.00", taxCodeId: zeroExport }], fxOf("USD", "3.672512345678"));
  assert.equal(doc(uaeExport).status, "Ready", JSON.stringify(errors(uaeExport)));
  assert.deepEqual([canonical(uaeExport).transactionFlags, canonical(uaeExport).buyer.endpoint?.id, canonical(uaeExport).delivery?.subdivision], ["00000001", "1002345678", "AUH"]);
  assertOfficiallyValid(doc(uaeExport).xml_payload, "export to a UAE address in USD");

  // An export customer that joins Peppol: checked again, the unsent e-invoice goes to its own address; the flag stays.
  const before = doc(exported).payload_hash;
  updateCustomer(b, u, kuwait, { name: "Kuwait Trading Co", ...kuwaitAddress, einvoiceDelivery: "network", electronicAddress: "5901234123457", electronicAddressScheme: "0088" } as never);
  service.recheckEInvoice(b, u, "sales_invoice", exported);
  assert.deepEqual([canonical(exported).buyer.endpoint, canonical(exported).transactionFlags, doc(exported).status], [{ scheme: "0088", id: "5901234123457" }, "00000001", "Ready"]);
  assert.notEqual(doc(exported).payload_hash, before);
  assertOfficiallyValid(doc(exported).xml_payload, "export to a buyer on Peppol");
  // The credit note of an export is an export too (its lines carry the same code).
  const note = saveCreditNote(b, u, {
    customerId: kuwait, sourceInvoiceId: exported, date: NEXT_DAY, taxDate: NEXT_DAY, reason: "Returned", einvoiceReasonCode: "DL8.61.1.D",
    lines: [{ description: "Cosmetics", quantity: "2", unitPrice: "120.00", salesAccountId: income, taxCodeId: zeroExport, discountType: "none", discountValue: "0" }],
  } as never, "post");
  const noteId = typeof note === "string" ? note : (note as { id: string }).id;
  assert.deepEqual([doc(noteId, "sales_credit_note").status, canonical(noteId, "sales_credit_note").transactionFlags], ["Ready", "00000001"]);
  assertOfficiallyValid(doc(noteId, "sales_credit_note").xml_payload, "export credit note");
});

test("a customer moved from abroad to the UAE while its documents wait is checked again as a UAE buyer", () => {
  const moving = customer("Relocating Trading", { countryCode: "GB", addressLine1: "1 High St", city: "London", countrySubdivision: "Greater London", einvoiceDelivery: "network" });
  const waiting = post(moving, [{ unitPrice: "150.00" }]);
  // "On the UAE network" chosen for a customer abroad, with no Peppol ID and no UAE TRN: asked, never a silent 9900000098.
  assert.deepEqual([doc(waiting).status, errors(waiting), canonical(waiting).buyer.endpoint], ["NeedsData", ["BUYER_ENDPOINT"], null]);
  assert.match(parseValidation(doc(waiting).validation_json).readiness[0].message, /no Peppol ID or UAE TRN/);
  // A non-resident registrant: abroad with a UAE TRN, addressed by its TIN.
  const nonResident = post(customer("UAE TRN Abroad Ltd", { countryCode: "GB", addressLine1: "1 High St", city: "London", countrySubdivision: "London", trn: "100234567800003" }), [{ unitPrice: "100.00" }]);
  assert.deepEqual([doc(nonResident).status, canonical(nonResident).buyer.endpoint, canonical(nonResident).buyer.trn], ["Ready", { scheme: "0235", id: "1002345678" }, "100234567800003"]);
  assertOfficiallyValid(doc(nonResident).xml_payload, "non-resident with a UAE TRN");
  // A foreign Peppol ID needs its scheme: the form refuses it without one, and one saved before is held.
  assert.throws(() => customer("Peppol DE", { countryCode: "DE", addressLine1: "1 Str", city: "Berlin", countrySubdivision: "BE", electronicAddress: "DE123456789" }), /Choose the scheme of the Peppol ID/);
  const german = customer("Peppol DE", { countryCode: "DE", addressLine1: "1 Str", city: "Berlin", countrySubdivision: "BE", electronicAddress: "DE123456789", electronicAddressScheme: "9930" });
  sqlite.prepare("UPDATE customers SET electronic_address_scheme = '0235' WHERE id = ?").run(german);
  const wrongScheme = post(german, [{ unitPrice: "100.00", taxCodeId: zeroExport }]);
  assert.deepEqual([doc(wrongScheme).status, errors(wrongScheme)], ["NeedsData", ["BUYER_ENDPOINT_FORMAT"]]);
  sqlite.prepare("UPDATE customers SET electronic_address_scheme = '9930' WHERE id = ?").run(german);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(wrongScheme).status, canonical(wrongScheme).buyer.endpoint], ["Ready", { scheme: "9930", id: "DE123456789" }]);
  assertOfficiallyValid(doc(wrongScheme).xml_payload, "export to a German Peppol ID");
  sqlite.prepare("UPDATE background_jobs SET status = 'done' WHERE kind = ?").run(JOB_REFRESH);
  updateCustomer(b, u, moving, { name: "Relocating Trading", ...uaeAddress, trn: "100345678900003", ...licence } as never);
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM background_jobs WHERE kind = ? AND status = 'pending'", JOB_REFRESH).n, 1, "saving the customer queues the check");
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(waiting).status, canonical(waiting).buyer.endpoint, canonical(waiting).buyer.trn], ["Ready", { scheme: "0235", id: "1003456789" }, "100345678900003"]);
  assertOfficiallyValid(doc(waiting).xml_payload, "customer moved to the UAE");
  // And the other way: a UAE customer's TIN is not carried abroad as a UAE identifier.
  const leaving = customer("Leaving Trading", { tin: "1987654321", ...licence });
  updateCustomer(b, u, leaving, { name: "Leaving Trading", ...kuwaitAddress, tin: "KW-7788", einvoiceDelivery: "not_on_einvoicing", ...licence } as never);
  const sold = post(leaving, [{ unitPrice: "80.00" }]);
  assert.deepEqual([doc(sold).status, canonical(sold).buyer.identifier, canonical(sold).buyer.identifierScheme, canonical(sold).buyer.endpoint?.id], ["Ready", "KW-7788", null, "9900000098"]);
  assertOfficiallyValid(doc(sold).xml_payload, "customer abroad with its own tax number");
});

test("v88: reason codes are filled from the text, and a document refused before is picked up by the check", () => {
  const consumer = post(customer("Walk-in", { einvoicePartyKind: "consumer" }), [{ unitPrice: "10.00" }]);
  const refused = post(uae, [{ unitPrice: "700.00" }], fxOf("USD", "3.672512345678"));
  const early = post(uae, [{ unitPrice: "20.00" }]);
  const sent = post(uae, [{ unitPrice: "30.00" }]);
  const old = sqlite.prepare("UPDATE einvoice_documents SET status = 'NotApplicable', not_applicable_code = NULL, not_applicable_reason = ?, xml_payload = NULL, payload_hash = NULL, report_due_date = NULL WHERE id = ?");
  // As the release before v88 left them.
  old.run("Consumer (B2C) customer: no e-invoice is issued.", doc(consumer).id);
  old.run("Not supported yet: USD documents (e-invoicing currently covers AED documents only).", doc(refused).id);
  old.run("Dated before e-invoicing started (01/01/2027).", doc(early).id);
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Accepted', environment = 'mock', accepted_at = ? WHERE id = ?").run(new Date().toISOString(), doc(sent).id);
  const sentBefore = { ...doc(sent) };
  const invoiceBefore = one<{ updated_at: string }>("SELECT updated_at FROM sales_invoices WHERE id = ?", sent).updated_at;
  const offNetwork = customer("Old Deemed Choice", { trn: "100234567800003" });
  const oldExport = customer("Old Export Choice", kuwaitAddress);
  sqlite.prepare("UPDATE customers SET einvoice_delivery = 'deemed_supply' WHERE id = ?").run(offNetwork);
  sqlite.prepare("UPDATE customers SET einvoice_delivery = 'export_not_on_peppol' WHERE id = ?").run(oldExport);
  sqlite.prepare("UPDATE background_jobs SET status = 'done' WHERE kind = ?").run(JOB_REFRESH);

  migrateEInvoiceCases(sqlite);
  migrateEInvoiceCases(sqlite); // running it again changes nothing

  assert.deepEqual([consumer, refused, early].map((id) => doc(id).not_applicable_code), ["consumer", "unsupported", "before_start"]);
  assert.deepEqual(doc(sent), sentBefore, "a sent e-invoice is not touched");
  assert.equal(one<{ updated_at: string }>("SELECT updated_at FROM sales_invoices WHERE id = ?", sent).updated_at, invoiceBefore, "nor is any invoice");
  assert.deepEqual([offNetwork, oldExport].map((id) => getCustomer(b, u, id)!.einvoiceDelivery), ["not_on_einvoicing", "not_on_einvoicing"]);
  assert.deepEqual(
    (sqlite.prepare("SELECT entity_id, kept_value, dropped_value FROM data_migration_log WHERE migration_version = 88 ORDER BY id").all() as Record<string, string>[]).map((row) => [row.entity_id, row.kept_value, row.dropped_value]),
    [[offNetwork, "not_on_einvoicing", "deemed_supply"], [oldExport, "not_on_einvoicing", "export_not_on_peppol"]],
  );
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM background_jobs WHERE kind = ? AND status = 'pending'", JOB_REFRESH).n, 1, "the check is queued once");

  // Before the check runs: "Can't be made here", needing attention; never under "Not needed".
  const unsupported = service.listEInvoiceRegister(b, u, { status: "unsupported" });
  assert.deepEqual(unsupported.rows.map((row) => [row.sourceId, row.status, row.notApplicableCode]), [[refused, "NotApplicable", "unsupported"]]);
  assert.equal(unsupported.counts.unsupported, 1);
  assert.ok(service.listEInvoiceRegister(b, u, { status: "attention", pageSize: 200 }).rows.some((row) => row.sourceId === refused));
  assert.ok(service.listEInvoiceRegister(b, u, { status: "open", pageSize: 200 }).rows.some((row) => row.sourceId === refused));
  const notNeeded = service.listEInvoiceRegister(b, u, { status: "NotApplicable", pageSize: 200 });
  assert.ok(notNeeded.rows.some((row) => row.sourceId === consumer) && !notNeeded.rows.some((row) => row.sourceId === refused));
  assert.equal(notNeeded.counts.NotApplicable, notNeeded.total, "the Not needed count leaves the unsupported ones out");
  assert.deepEqual(service.eInvoiceStatusesForList(b, u, "sales_invoice", [refused, consumer]), { [refused]: "Unsupported" }, "one that needs none shows nothing");
  const panel = service.getEInvoicePanel(b, u, "sales_invoice", refused).document!;
  assert.deepEqual([panel.status, panel.notApplicableCode, panel.rebuildable], ["NotApplicable", "unsupported", true]);
  const toDo = service.countEInvoicesToDo(b, u);

  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(refused).status, doc(refused).not_applicable_code, doc(refused).not_applicable_reason], ["Ready", null, null]);
  assertOfficiallyValid(doc(refused).xml_payload, "USD invoice refused before v88");
  assert.equal(doc(consumer).status, "NotApplicable", "a consumer's invoice still needs none");
  assert.equal(doc(early).status, "Ready", "no start date is set, so the early one is listed again");
  assert.equal(service.countEInvoicesToDo(b, u), toDo + 1, "one moved from needing attention to ready, and the early one is now ready to send");
  assert.match(one<{ summary: string }>("SELECT summary FROM activity_logs WHERE entity_id = ? AND action = 'einvoice_rechecked' ORDER BY created_at DESC, rowid DESC LIMIT 1", refused).summary, /: ready to send$/);
  assert.equal(service.listEInvoiceRegister(b, u, { status: "unsupported" }).total, 0);
});

test("a document this app cannot e-invoice stays \"Can't be made here\", and Send refuses it in plain words", () => {
  const id = post(uae, [{ unitPrice: "90.00" }]);
  sqlite.prepare("UPDATE sales_invoices SET einvoice_transaction_flags_json = ? WHERE id = ?").run(JSON.stringify({ marginScheme: true }), id);
  const result = service.recheckEInvoice(b, u, "sales_invoice", id);
  assert.deepEqual([result.status, result.unsupported, doc(id).not_applicable_code], ["NotApplicable", true, "unsupported"]);
  assert.match(doc(id).not_applicable_reason!, /Special transaction types \(flags 00100000\)/);
  assert.equal(doc(id).report_due_date, null);
  assert.throws(() => service.submitEInvoice(b, u, doc(id).id), /can't be sent: it is "Can't be made here"/);
  const logs = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM activity_logs WHERE entity_id = ?", id).n;
  const before = logs();
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(id).status, doc(id).not_applicable_code, logs()], ["NotApplicable", "unsupported", before], "checked again, nothing changed, nothing logged");
  // An export flag stored on the document counts as an export, like the tax code's tick.
  sqlite.prepare("UPDATE sales_invoices SET einvoice_transaction_flags_json = ? WHERE id = ?").run(JSON.stringify({ export: true }), id);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([doc(id).status, canonical(id).transactionFlags, canonical(id).delivery?.subdivision], ["Ready", "00000001", "AUH"]);
  assertOfficiallyValid(doc(id).xml_payload, "export flag on the document");
});

test("the same tax group: no e-invoice while the customer is ticked", () => {
  const sister = customer("Sister Company LLC", { trn: "100234567800003", ...licence, einvoiceSameTaxGroup: true });
  assert.equal(getCustomer(b, u, sister)!.einvoiceSameTaxGroup, true);
  const id = post(sister, [{ unitPrice: "500.00" }]);
  assert.deepEqual([doc(id).status, doc(id).not_applicable_code, doc(id).report_due_date], ["NotApplicable", "excluded", null]);
  assert.equal(service.eInvoiceStatusesForList(b, u, "sales_invoice", [id])?.[id], undefined, "it needs none, so the list says nothing");
  assert.deepEqual(service.draftEInvoiceIssues(b, u, { customerId: sister, lines: [{ taxCodeId: vat5, description: "x" }] }), []);
  updateCustomer(b, u, sister, { name: "Sister Company LLC", ...uaeAddress, trn: "100234567800003", ...licence, einvoiceSameTaxGroup: false } as never);
  assert.equal(service.recheckEInvoice(b, u, "sales_invoice", id).status, "Ready");
  assert.equal(doc(id).not_applicable_code, null);
});

test("a part invoice says its part in the e-invoice as on paper, and what was invoiced before is an allowance: officially valid", () => {
  const orderId = orders.saveSalesOrder(b, u, { customerId: uae, date: DAY, lines: [{ description: "Generator 5 kVA", quantity: "5", unitPrice: "2750", discountType: "percentage", discountValue: "4", taxCodeId: vat5 }, { description: "Installation", quantity: "17.5", unitPrice: "68", discountType: "none", discountValue: "0", taxCodeId: vat5 }] } as never, "issue");
  const part = orders.createInvoiceFromSalesOrder(b, u, orderId, { mode: "percentage", value: "30" });
  postInvoice(b, u, part);
  const [generator, installation] = canonical(part).lines;
  assert.deepEqual([generator.quantity, generator.netPrice, generator.netAmount, generator.allowance?.amount, generator.item.name, generator.item.description], ["1", "4125.00", "3960.00", "165.00", "Generator 5 kVA", "Generator 5 kVA\n30% of 5 at AED 2,750.00"]);
  assert.equal(installation.item.description, "Installation\n30% of 17.5 at AED 68.00");
  assertOfficiallyValid(doc(part).xml_payload, "part invoice");
  // Goods after an advance: the agreed price, and no line or price below zero (ibr-027).
  const goods = createInvoice(b, u, { customerId: uae, salesOrderId: orderId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ description: "Generator 5 kVA", quantity: "5", unitPrice: "2750", discountType: "fixed", discountValue: "4510", alreadyInvoiced: "3960", salesAccountId: income, taxCodeId: vat5 }] } as never, "post");
  const [rest] = canonical(goods).lines;
  assert.deepEqual([rest.quantity, rest.netPrice, rest.netAmount, rest.allowance], ["5", "2750.00", "9240.00", { amount: "4510.00", reasonCode: "95", reason: "Discount and already invoiced" }]);
  assertOfficiallyValid(doc(goods).xml_payload, "goods after an advance");
});

test("part invoices of one sales order: a later one names the earlier posted ones", () => {
  const orderId = orders.saveSalesOrder(b, u, { customerId: uae, date: DAY, reference: "LPO-4471", lines: [{ description: "Fit-out works", quantity: "1", unitPrice: "50000", discountType: "none", discountValue: "0", taxCodeId: vat5 }] } as never, "issue");
  const part = (value: string) => orders.createInvoiceFromSalesOrder(b, u, orderId, { mode: "percentage", value });
  const first = part("50");
  postInvoice(b, u, first);
  const second = part("30");
  postInvoice(b, u, second);
  const cancelled = part("10");
  postInvoice(b, u, cancelled);
  voidInvoice(b, u, cancelled);
  const draft = part("5");
  const last = orders.createInvoiceFromSalesOrder(b, u, orderId, { mode: "remaining" });
  postInvoice(b, u, last);
  const numbers = (id: string) => (canonical(id).precedingInvoices ?? []).map((entry) => entry.id);
  assert.deepEqual([numbers(first), numbers(second)], [[], [first]]);
  assert.deepEqual(numbers(last), [first, second], "posted invoices only: not the voided one, not the draft");
  assert.ok(!numbers(last).includes(draft));
  const xml = doc(last).xml_payload!;
  assert.equal((xml.match(/<cac:BillingReference>/g) ?? []).length, 2);
  assert.match(xml, /<cac:OrderReference>\s*<cbc:ID>LPO-4471<\/cbc:ID>\s*<\/cac:OrderReference>\s*<cac:BillingReference>/);
  assertOfficiallyValid(xml, "final part invoice");
  // Sent first, the earlier invoice does not change when a later one is posted.
  assert.equal(doc(first).xml_payload!.includes("<cac:BillingReference>"), false);
  // An invoice outside an order names none.
  assert.equal(canonical(post(uae, [{ unitPrice: "10.00" }])).precedingInvoices, undefined);

  // An earlier invoice credited in full is no longer named: the waiting (unsent) later invoices are built again
  // when the credit note is posted; a partly credited one stays; one already on its way is left as it is.
  const credit = (invoiceId: string, unitPrice: string) => {
    const note = saveCreditNote(b, u, {
      customerId: uae, sourceInvoiceId: invoiceId, date: DAY, taxDate: DAY, reason: "Cancelled", einvoiceReasonCode: "DL8.61.1.D",
      lines: [{ description: "Fit-out works", quantity: "1", unitPrice, salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "0" }],
    } as never, "post");
    return typeof note === "string" ? note : (note as { id: string }).id;
  };
  credit(second, "5000.00");
  assert.deepEqual(numbers(last), [first, second], "partly credited: still named");
  const before = doc(last).payload_hash;
  const full = credit(second, "10000.00");
  assert.deepEqual(numbers(last), [first], "credited in full (15,000 of 15,000): no longer named");
  assert.notEqual(doc(last).payload_hash, before);
  assert.equal(doc(last).status, "Ready");
  assertOfficiallyValid(doc(last).xml_payload, "final part invoice after a full credit");
  // Voiding the first invoice rebuilds it again; an invoice that names nothing has no BillingReference.
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Queued' WHERE id = ?").run(doc(second).id);
  voidInvoice(b, u, first);
  assert.deepEqual([numbers(last), doc(last).xml_payload!.includes("<cac:BillingReference>")], [[], false]);
  assert.deepEqual(numbers(second), [first], "the one waiting to be sent keeps the snapshot it will be sent with");
  sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready' WHERE id = ?").run(doc(second).id);
  assert.ok(full);
});

test("the payment method chosen on the invoice wins over the default", () => {
  const cheque = post(uae, [{ unitPrice: "10.00" }], { paymentMeansCode: "20" });
  const usual = post(uae, [{ unitPrice: "10.00" }]);
  assert.deepEqual([canonical(cheque).payment?.meansCode, canonical(usual).payment?.meansCode], ["20", "10"]);
  assert.match(doc(cheque).xml_payload!, /<cbc:PaymentMeansCode>20<\/cbc:PaymentMeansCode>/);
});

test("the draft hint: what an invoice being typed would miss, once per fact, and nothing when no e-invoice is due", () => {
  const assets = one<{ asset: string; cogs: string }>("SELECT default_inventory_asset_account_id AS asset, default_cost_of_sales_account_id AS cogs FROM business_accounting_settings");
  const unit = one<{ id: string }>("SELECT id FROM units_of_measure WHERE is_default = 1").id;
  const goods = saveInventoryItem(b, u, { name: "Pump", sku: "PUMP-1", unitId: unit, itemType: "G", hsCode: "", serviceAccountingCode: "", salesAccountId: income, inventoryAssetAccountId: assets.asset, costOfSalesAccountId: assets.cogs, isActive: true } as never);
  const goodsId = typeof goods === "string" ? goods : (goods as { id: string }).id;
  const bare = customer("Bare Buyer", { addressLine1: "", city: "" });
  const hint = (customerId: string, lines: { itemId?: string; taxCodeId?: string; description?: string }[], extra: Record<string, unknown> = {}) =>
    service.draftEInvoiceIssues(b, u, { customerId, lines, ...extra }).map((issue) => issue.ruleId);
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5, description: "Service" }]), []);
  assert.deepEqual(hint(bare, [{ taxCodeId: vat5 }]), ["BUYER_ENDPOINT", "BUYER_ADDRESS_LINE", "BUYER_ADDRESS_CITY"]);
  assert.deepEqual(hint(uae, [{ itemId: goodsId, taxCodeId: vat5 }, { itemId: goodsId, taxCodeId: vat5 }, { taxCodeId: vat5, description: "" }]), [], "goods without an HS code are complete; an empty description is the form's own business");
  // Out of scope only: a commercial invoice needs the customer's licence number.
  const noLicence = customer("No Licence LLC", { trn: "100234567800003" });
  assert.deepEqual(hint(noLicence, [{ taxCodeId: noVat }]), ["BUYER_REGISTRATION", "BUYER_REGISTRATION_TYPE", "BUYER_REGISTRATION_AUTHORITY"]);
  assert.deepEqual(hint(noLicence, [{ taxCodeId: noVat }, { taxCodeId: vat5 }]), []);
  // An export needs no buyer tax number; a plain zero-rated sale abroad does.
  const abroad = customer("Abroad Ltd", { ...kuwaitAddress, einvoiceDelivery: "not_on_einvoicing" });
  assert.deepEqual([hint(abroad, [{ taxCodeId: zeroExport }]), hint(abroad, [{ taxCodeId: zero }]), hint(abroad, [{ taxCodeId: vat5 }])], [[], ["EXPORT_NOT_MARKED"], ["BUYER_IDENTIFIER"]]);
  assert.deepEqual(service.draftEInvoiceIssues(b, u, { customerId: abroad, lines: [{ taxCodeId: zero }] })[0].fix, { target: "tax-code" });
  // The business's own gaps show too: every invoice would wait for them.
  sqlite.prepare("UPDATE business_profile SET company_registration_number = NULL").run();
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5 }]), ["SELLER_REGISTRATION"]);
  sqlite.prepare("UPDATE business_profile SET company_registration_number = '112345678900003'").run();
  // A case this app cannot e-invoice is said before posting: a foreign-currency invoice while the books are not in AED.
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5 }], { currencyCode: "USD" }), []);
  sqlite.prepare("UPDATE business_currency_settings SET base_currency_code = 'USD' WHERE id = 'default'").run();
  const cannot = service.draftEInvoiceIssues(b, u, { customerId: uae, currencyCode: "KWD", lines: [{ taxCodeId: vat5 }] });
  assert.deepEqual(cannot.map((issue) => [issue.ruleId, issue.fix.target]), [["UNSUPPORTED", "document"]]);
  assert.match(cannot[0].message, /^Can't be made here: KWD documents need the books in AED/);
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5 }], { currencyCode: "AED" }), []);
  sqlite.prepare("UPDATE business_currency_settings SET base_currency_code = 'AED' WHERE id = 'default'").run();
  assert.equal(service.eInvoiceHintsActive(b, u), true);
  // No payment method anywhere.
  settings({ defaultPaymentMeansCode: "" });
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5 }]), ["PAYMENT_MEANS"]);
  assert.deepEqual(hint(uae, [{ taxCodeId: vat5 }], { paymentMeansCode: "30" }), ["PAYMENT_ACCOUNT"], "no bank account has an IBAN to pay into");
  settings();
  // Nothing when the invoice needs no e-invoice, or e-invoicing is off.
  assert.deepEqual(hint(customer("Walk-in 2", { einvoicePartyKind: "consumer", addressLine1: "" }), [{ taxCodeId: vat5 }]), []);
  settings({ startDate: "2027-01-01" });
  assert.deepEqual(hint(bare, [{ taxCodeId: vat5 }], { invoiceDate: "2026-12-31" }), []);
  assert.equal(hint(bare, [{ taxCodeId: vat5 }], { invoiceDate: "2027-01-01" }).length, 3);
  settings({ enabled: false, aspEnvironment: "disabled" });
  assert.deepEqual(hint(bare, [{ taxCodeId: vat5 }]), []);
  assert.equal(service.eInvoiceHintsActive(b, u), false, "the form does not ask the server at all while e-invoicing is off");
  settings();
});

test("the register: pages, sorting, dates, customer and search, with counts over everything", () => {
  const all = service.listEInvoiceRegister(b, u, { pageSize: 200 });
  assert.ok(all.total > 12 && all.total === all.rows.length && all.total === all.counts.all);
  assert.deepEqual([all.page, all.pageSize, all.totalPages], [1, 200, 1]);
  assert.equal(service.listEInvoiceRegister(b, u, { status: "" }).total, all.total, "no status means all");
  // Pages: every row once, the last page short, a page past the end clamped.
  const pageSize = 5;
  const pages = Math.ceil(all.total / pageSize);
  const paged = Array.from({ length: pages }, (_, index) => service.listEInvoiceRegister(b, u, { pageSize, page: index + 1 }));
  assert.deepEqual(paged.flatMap((page) => page.rows.map((row) => row.id)), all.rows.map((row) => row.id));
  assert.ok(paged.every((page) => page.totalPages === pages && page.total === all.total));
  const beyond = service.listEInvoiceRegister(b, u, { pageSize, page: 999 });
  assert.deepEqual([beyond.page, beyond.rows.map((row) => row.id)], [pages, paged.at(-1)!.rows.map((row) => row.id)]);
  assert.equal(service.listEInvoiceRegister(b, u, { pageSize: 100_000 }).pageSize, 200, "the page size is capped");
  assert.deepEqual([service.listEInvoiceRegister(b, u, { page: -3, pageSize: 0 }).page, service.listEInvoiceRegister(b, u, { page: -3, pageSize: 0 }).pageSize], [1, 50]);
  // Sorting, both ways, stable; an unknown column keeps the default order.
  const sorted = (sort: string, dir: "asc" | "desc") => service.listEInvoiceRegister(b, u, { sort, dir, pageSize: 200 }).rows;
  const totals = sorted("totalMinor", "asc").map((row) => row.totalMinor);
  assert.deepEqual(totals, [...totals].sort((x, y) => x - y));
  assert.deepEqual(sorted("totalMinor", "desc").map((row) => row.totalMinor), [...totals].reverse());
  const dates = sorted("documentDate", "desc").map((row) => row.documentDate);
  assert.deepEqual(dates, [...dates].sort().reverse());
  const names = sorted("customerName", "asc").map((row) => row.customerName.toLowerCase());
  assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y)));
  const due = sorted("reportDueDate", "desc").map((row) => row.reportDueDate);
  assert.deepEqual(due.filter(Boolean), [...due.filter(Boolean)].sort().reverse());
  assert.ok(due.indexOf(null) === -1 || due.slice(due.indexOf(null)).every((value) => value === null), "documents without a deadline come last");
  assert.deepEqual(sorted("number", "asc").map((row) => row.id), sorted("number", "asc").map((row) => row.id), "the same order twice");
  assert.deepEqual(sorted("; DROP TABLE customers", "asc").map((row) => row.id), all.rows.map((row) => row.id));
  // By status means by what needs work first, not by the stored name ("NeedsData" before "Ready" before delivered, "Not needed" last).
  const workOrder = ["Failed", "Rejected", "NeedsData", "Unsupported", "Held", "Ready", "Queued", "Submitting", "Submitted", "Accepted", "NotApplicable"];
  const rank = (row: { status: string; notApplicableCode: string | null }) => workOrder.indexOf(row.status === "NotApplicable" && row.notApplicableCode === "unsupported" ? "Unsupported" : row.status);
  const byStatus = sorted("status", "asc").map(rank);
  assert.deepEqual(byStatus, [...byStatus].sort((x, y) => x - y));
  assert.ok(new Set(byStatus).size >= 2, "more than one status is in the list");
  assert.deepEqual(sorted("status", "desc").map(rank), [...byStatus].reverse());
  const defaultRanks = all.rows.map((row) => Math.min(rank(row), workOrder.indexOf("Ready") + 1));
  assert.deepEqual(defaultRanks, [...defaultRanks].sort((x, y) => x - y), "the default order starts with what needs work");
  // Dates (inclusive), customer and search.
  assert.ok(service.listEInvoiceRegister(b, u, { from: NEXT_DAY, to: NEXT_DAY, pageSize: 200 }).rows.every((row) => row.documentDate === NEXT_DAY));
  assert.equal(service.listEInvoiceRegister(b, u, { from: DAY, pageSize: 200 }).total + service.listEInvoiceRegister(b, u, { to: "2026-12-20", pageSize: 200 }).total, all.total);
  assert.equal(service.listEInvoiceRegister(b, u, { from: "not-a-date" }).total, all.total, "an invalid date is ignored");
  const ofKuwait = service.listEInvoiceRegister(b, u, { customerId: kuwait, pageSize: 200 });
  assert.ok(ofKuwait.total >= 4 && ofKuwait.rows.every((row) => row.customerId === kuwait && row.customerName === "Kuwait Trading Co"));
  assert.equal(ofKuwait.counts.all, all.counts.all, "counts cover every document, whatever the filter");
  assert.equal(service.listEInvoiceRegister(b, u, { q: "kuwait trading", pageSize: 200 }).total, ofKuwait.total);
  assert.equal(service.listEInvoiceRegister(b, u, { q: "100%" }).total, 0, "% is searched as typed");
  assert.equal(service.listEInvoiceRegister(b, u, { q: "_" }).total, 0, "_ too");
  assert.equal(service.listEInvoiceRegister(b, u, { status: "Ready", customerId: kuwait, q: "kuwait", from: DAY, to: NEXT_DAY }).rows.every((row) => row.status === "Ready"), true);
  // Rows carry what the list needs to format and link them.
  const kwd = all.rows.find((row) => row.currencyCode === "KWD")!;
  const yen = all.rows.find((row) => row.currencyCode === "JPY")!;
  assert.deepEqual([kwd.currencyMinorUnit, yen.currencyMinorUnit, all.rows.find((row) => row.currencyCode === "AED")!.currencyMinorUnit], [3, 0, 2]);
  // The customers of the filter: those with e-invoice documents, by name, once each.
  const customers = service.listEInvoiceRegisterCustomers(b, u);
  assert.deepEqual(customers.map((entry) => entry.name), [...new Set(all.rows.map((row) => row.customerName))].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: "base" })));
});

test("a business that is not VAT registered: commercial invoices and credit notes with its TIN", () => {
  const charged = post(uae, [{ unitPrice: "400.00" }]);
  assert.deepEqual([doc(charged).status, canonical(charged).typeCode], ["Ready", "380"]);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0 WHERE id = 'default'").run();

  // Without the TIN typed in the settings: asked for there, and never derived from the TRN still on file.
  const overview = () => service.getEInvoiceSettingsOverview(b, u);
  assert.deepEqual([overview().vatRegistered, overview().sellerIssues.map((issue) => issue.ruleId), overview().seller.trn, overview().seller.endpoint], [false, ["SELLER_TIN"], null, null]);
  const noTin = post(uae, [{ unitPrice: "250.00", taxCodeId: noVat }]);
  assert.deepEqual([doc(noTin).status, errors(noTin)], ["NeedsData", ["SELLER_TIN"]]);
  // The VAT group's address override is not the TIN: an unregistered business has its own field for it.
  settings({ endpointIdentifier: "1999999999" });
  assert.deepEqual([overview().sellerIssues.map((issue) => issue.ruleId), overview().seller.endpoint, overview().seller.taxRegistrationId], [["SELLER_TIN"], null, null]);
  assert.throws(() => settings({ sellerTin: "13579" }), /10 digits starting with 1/);
  assert.throws(() => settings({ sellerTin: "2357902468" }), /10 digits starting with 1/);
  settings({ sellerTin: "135 790-2468", endpointIdentifier: "1999999999" });
  assert.deepEqual(overview().sellerIssues, []);
  assert.match(one<{ summary: string }>("SELECT summary FROM activity_logs WHERE entity_type = 'einvoice_settings' ORDER BY created_at DESC, rowid DESC LIMIT 1").summary, /TIN 1357902468/);
  handleRefreshJob(sqlite, b);

  assert.equal(doc(noTin).status, "Ready", JSON.stringify(errors(noTin)));
  const snapshot = canonical(noTin);
  assert.deepEqual([snapshot.typeCode, snapshot.sellerVatRegistered, snapshot.seller.trn, snapshot.seller.taxRegistrationId, snapshot.seller.endpoint], ["480", false, null, "1357902468", { scheme: "0235", id: "1357902468" }]);
  assert.deepEqual(snapshot.lines.map((line) => [line.vat.category, line.vat.rate, line.lineVatAed]), [["O", null, "0.00"]]);
  const xml = doc(noTin).xml_payload!;
  assert.match(xml, /<cbc:CompanyID>1357902468<\/cbc:CompanyID>\s*<cac:TaxScheme>\s*<cbc:ID>TAX<\/cbc:ID>/);
  assert.equal(xml.includes(sellerTrn), false, "the TRN on file is not sent");
  assert.equal(doc(noTin).report_due_date, addBusinessDays(DAY, 14), "14 business days, not the VAT Law's 14 calendar days");
  assertOfficiallyValid(xml, "commercial invoice of an unregistered seller");

  // Zero-rated and 0% standard codes go out as out of scope too; an exempt code stays exempt.
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.1' WHERE id = 'tax-exempt-sales'").run();
  const mixed = post(uae, [{ unitPrice: "100.00", taxCodeId: zero }, { unitPrice: "50.00", taxCodeId: "tax-exempt-sales" }, { unitPrice: "25.00", taxCodeId: zeroExport }]);
  assert.equal(doc(mixed).status, "Ready", JSON.stringify(errors(mixed)));
  assert.deepEqual([canonical(mixed).typeCode, canonical(mixed).lines.map((line) => line.vat.category), canonical(mixed).transactionFlags], ["480", ["O", "E", "O"], "00000001"]);
  assertOfficiallyValid(doc(mixed).xml_payload, "unregistered seller, mixed codes and an export line");

  // Its credit note is a commercial one (81).
  const note = saveCreditNote(b, u, {
    customerId: uae, sourceInvoiceId: noTin, date: NEXT_DAY, taxDate: NEXT_DAY, reason: "Returned", einvoiceReasonCode: "DL8.61.1.D",
    lines: [{ description: "Service", quantity: "1", unitPrice: "100.00", salesAccountId: income, taxCodeId: noVat, discountType: "none", discountValue: "0" }],
  } as never, "post");
  const noteId = typeof note === "string" ? note : (note as { id: string }).id;
  assert.deepEqual([doc(noteId, "sales_credit_note").status, canonical(noteId, "sales_credit_note").typeCode], ["Ready", "81"]);
  assertOfficiallyValid(doc(noteId, "sales_credit_note").xml_payload, "commercial credit note of an unregistered seller");

  // A commercial invoice needs the buyer's licence number (ibr-136-ae).
  const noLicence = post(customer("TRN Only LLC", { trn: "100234567800003" }), [{ unitPrice: "10.00", taxCodeId: noVat }]);
  assert.deepEqual([doc(noLicence).status, errors(noLicence)], ["NeedsData", ["BUYER_REGISTRATION", "BUYER_REGISTRATION_TYPE", "BUYER_REGISTRATION_AUTHORITY"]]);

  // The invoice that charged 5% while the business was registered: held with a plain message, not sent as a broken 480.
  service.recheckEInvoice(b, u, "sales_invoice", charged);
  assert.deepEqual([doc(charged).status, errors(charged)], ["NeedsData", ["SELLER_NOT_VAT_REGISTERED"]]);
  const held = parseValidation(doc(charged).validation_json).readiness[0];
  assert.match(held.message, /charges VAT, but the business was not VAT registered on its date\. Check the registration dates in your VAT settings, or set an e-invoicing start date after this document\./);
  assert.equal(held.fix.target, "tax-settings");

  // With the dates filled in, each document is read as the business was on its tax date: deregistered on NEXT_DAY,
  // the invoice of DAY is a tax invoice again, and so is the credit note that corrects it, although it is dated later.
  sqlite.prepare("UPDATE business_tax_settings SET vat_registration_effective_date = '2018-01-01', vat_deregistration_date = ? WHERE id = 'default'").run(NEXT_DAY);
  service.recheckEInvoice(b, u, "sales_invoice", charged);
  assert.deepEqual([doc(charged).status, canonical(charged).typeCode, canonical(charged).seller.trn, canonical(charged).sellerVatRegistered], ["Ready", "380", sellerTrn, undefined]);
  const laterNote = saveCreditNote(b, u, {
    customerId: uae, sourceInvoiceId: charged, date: NEXT_DAY, taxDate: NEXT_DAY, reason: "Returned", einvoiceReasonCode: "DL8.61.1.D",
    lines: [{ description: "Service", quantity: "1", unitPrice: "400.00", salesAccountId: income, taxCodeId: vat5, discountType: "none", discountValue: "0" }],
  } as never, "post");
  const laterNoteId = typeof laterNote === "string" ? laterNote : (laterNote as { id: string }).id;
  assert.deepEqual([doc(laterNoteId, "sales_credit_note").status, canonical(laterNoteId, "sales_credit_note").typeCode, canonical(laterNoteId, "sales_credit_note").totals.tax], ["Ready", "381", "20.00"]);
  assertOfficiallyValid(doc(laterNoteId, "sales_credit_note").xml_payload, "tax credit note after deregistration");
  // A sale of the day of deregistration is a commercial one; the commercial invoice of before stays what it is only if dated after.
  const after = post(uae, [{ unitPrice: "60.00", taxCodeId: noVat }], { invoiceDate: NEXT_DAY, dueDate: NEXT_DAY });
  assert.deepEqual([doc(after).status, canonical(after).typeCode, canonical(after).seller.taxRegistrationId], ["Ready", "480", "1357902468"]);
  // The other way round: registered from NEXT_DAY, a waiting document dated before it stays a commercial one.
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, vat_registration_effective_date = ?, vat_deregistration_date = NULL WHERE id = 'default'").run(NEXT_DAY);
  service.recheckEInvoice(b, u, "sales_invoice", noTin);
  service.recheckEInvoice(b, u, "sales_invoice", after);
  assert.deepEqual([canonical(noTin).typeCode, canonical(noTin).seller.trn, canonical(noTin).seller.taxRegistrationId, doc(noTin).status], ["480", null, "1357902468", "Ready"]);
  assert.deepEqual([canonical(after).typeCode, canonical(after).seller.trn, doc(after).report_due_date], ["480", sellerTrn, addBusinessDays(NEXT_DAY, 14)], "from the registration date on the TRN is sent; a no-VAT sale is still a commercial invoice");
  assert.deepEqual(service.draftEInvoiceIssues(b, u, { customerId: uae, invoiceDate: DAY, lines: [{ taxCodeId: noVat }] }), [], "the draft hint reads the same date");
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0, vat_registration_effective_date = '2018-01-01', vat_deregistration_date = NULL WHERE id = 'default'").run();

  // An individual who is not a Taxable Person issues none (MD 269 of 2026, Art. 4(1)(h)).
  settings({ sellerTin: "1357902468", legalRegistrationType: "EID", legalRegistrationAuthority: "" });
  const personal = post(uae, [{ unitPrice: "10.00", taxCodeId: noVat }]);
  assert.deepEqual([doc(personal).status, doc(personal).not_applicable_code], ["NotApplicable", "individual"]);

  // Registered again: the TRN and its own TIN address are back; the TIN typed for the unregistered time is not used.
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1 WHERE id = 'default'").run();
  settings({ sellerTin: "1357902468" });
  service.recheckEInvoice(b, u, "sales_invoice", charged);
  assert.deepEqual([doc(charged).status, canonical(charged).typeCode, canonical(charged).seller.trn, canonical(charged).seller.taxRegistrationId, canonical(charged).seller.endpoint?.id], ["Ready", "380", sellerTrn, undefined, sellerTrn.slice(0, 10)]);
});

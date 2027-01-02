import assert from "node:assert/strict";
import test from "node:test";
import { addDaysIso } from "../../src/core/dates";
import { getBusinessTodayIso } from "../../src/core/format";
import { defaultTaxCodeId, isAbroad, taxDefaultsFrom } from "../../src/modules/tax/default-tax-code";
import { agreedTerm, dueDateFor, termLabel } from "../../src/modules/payment-terms/terms";
import { filterComboboxOptions } from "../../src/components/ui/combobox";
import { createdSupplier } from "../../src/modules/suppliers/supplier-events";
import { partyOptions } from "../../src/components/documents/party-options";

// Rules many screens share: the default VAT code, whether the VAT question was
// answered, payment terms, the emirate of a posted document, and records made
// inactive since.

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const customersService = await import("../../src/modules/customers/customer-service");
const suppliersService = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const taxCodeService = await import("../../src/modules/accounting/services/tax-code-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { getTaxDefaults } = await import("../../src/modules/tax/tax-defaults-service");
const taxSettings = await import("../../src/modules/tax/tax-settings-service");
const { differingSupplyEmirate } = await import("../../src/modules/tax/tax-entry-service");
const { listVatFromAbroad } = await import("../../src/modules/tax/vat-report-service");
const { VatQuestion } = await import("../../src/modules/tax/vat-question");
const { VatQuestionCallout } = await import("../../src/modules/tax/vat-question-callout");
const { vatAnswered } = await import("../../src/modules/tax/vat-answer");
const { getSetupChecklist } = await import("../../src/modules/onboarding/setup-checklist-service");
const { updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const terms = await import("../../src/modules/payment-terms/payment-terms-service");
const { saveFormDefaults } = await import("../../src/modules/form-defaults/form-defaults-service");
const { importCsv } = await import("../../src/modules/csv-import/csv-import-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { buildBillPrefill } = await import("../../src/modules/bill-scans/bill-prefill");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const INCOME = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const priced = (extra: object = {}) => ({ itemId: "", description: "Works", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: "tax-uae-vat-5", projectId: "", ...extra });
const newCustomer = (name: string, extra: object = {}) => customersService.createCustomer(b, u, { name, isActive: true, ...extra } as never);
const newSupplier = (name: string, extra: object = {}) => idOf(suppliersService.createSupplier(b, u, { name, ...extra } as never));
const invoiceOf = (customerId: string, extra: object = {}, intent: "draft" | "post" = "post", lines = [priced({ salesAccountId: INCOME })]) =>
  invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines, ...extra } as never, intent);
const vatRows = (id: string, type = "sales_invoice") => sqlite.prepare("SELECT supply_emirate FROM tax_entries WHERE source_type = ? AND source_id = ?").pluck().all(type, id);

test("the default tax: No VAT before and after registration, reverse charge for a supplier abroad, never the first by name", () => {
  const code = (id: string, vatCategory: string, rateBasisPoints: number, isRecoverable = true) => ({ id, vatCategory, rateBasisPoints, isRecoverable });
  const codes = [code("tax-exempt", "exempt", 0), code("tax-out", "out_of_scope", 0), code("tax-no-vat", "out_of_scope", 0), code("blocked", "standard", 500, false), code("tax-reverse-charge-purchases", "reverse_charge", 500), code("tax-uae-vat-5", "standard", 500)];
  const vat = { vatRegistered: true, effectiveDate: "2026-03-01", deregistrationDate: "2026-09-01" };
  const buying = taxDefaultsFrom(codes, "purchases", vat);
  const abroad = { countryCode: "CN", trn: "" };
  assert.deepEqual([defaultTaxCodeId(buying, "2026-02-28"), defaultTaxCodeId(buying, "2026-03-01"), defaultTaxCodeId(buying, "2026-09-01")], ["tax-no-vat", "tax-uae-vat-5", "tax-no-vat"]);
  assert.deepEqual([defaultTaxCodeId(buying, "2026-05-01", abroad), defaultTaxCodeId(buying, "2026-01-01", abroad)], ["tax-reverse-charge-purchases", "tax-no-vat"], "a business that isn't registered owes no reverse charge");
  assert.equal(defaultTaxCodeId(taxDefaultsFrom(codes, "sales", vat), "2026-05-01", abroad), "tax-uae-vat-5", "sales start with 5%");
  assert.deepEqual([isAbroad({ countryCode: "AE" }), isAbroad({ countryCode: null }), isAbroad({ countryCode: "SA", trn: "100000000000003" }), isAbroad(null)], [false, false, false, false]);
  // The code of Document defaults counts for a registered business; one without VAT keeps only a 0% choice.
  assert.equal(defaultTaxCodeId(taxDefaultsFrom(codes, "purchases", vat, "blocked"), "2026-05-01"), "blocked");
  assert.equal(defaultTaxCodeId(taxDefaultsFrom(codes, "purchases", { ...vat, vatRegistered: false, effectiveDate: null, deregistrationDate: null }, "blocked"), "2026-05-01"), "tax-no-vat");
  assert.equal(defaultTaxCodeId(taxDefaultsFrom(codes, "purchases", vat, "tax-exempt"), "2026-01-01"), "tax-exempt");
  // Without the built-in code: one whose VAT can be claimed; without any, still something.
  assert.equal(taxDefaultsFrom([code("a-blocked", "standard", 500, false), code("b-other", "standard", 500)], "purchases", vat).standard, "b-other");
  assert.deepEqual(taxDefaultsFrom([], "sales", vat), { vat, standard: "", noVat: "", reverseCharge: "" });
});

test("a new code doesn't become the default of a real business", () => {
  taxCodeService.createTaxCode(b, u, { name: "Blocked VAT 5% (entertainment)", rate: "5", direction: "purchases", vatCategory: "standard", isRecoverable: false, salesTaxAccountId: "", purchaseTaxAccountId: "", isActive: true } as never);
  assert.equal(defaultTaxCodeId(getTaxDefaults(b, u, "purchases"), today), "tax-uae-vat-5");
  assert.equal(defaultTaxCodeId(getTaxDefaults(b, u, "purchases"), today, { countryCode: "CN" }), "tax-reverse-charge-purchases");
});

test("5% claimed from a supplier abroad is listed for review, reverse charge and a UAE TRN are not", () => {
  const bill = (supplierId: string, taxCodeId: string, number: string) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: number, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [priced({ expenseAccountId: EXPENSE, taxCodeId })] } as never, "post"));
  const abroad = newSupplier("Ningbo Fans", { countryCode: "CN" });
  const wrong = bill(abroad, "tax-uae-vat-5", "N-1");
  bill(abroad, "tax-reverse-charge-purchases", "N-2");
  bill(newSupplier("Local"), "tax-uae-vat-5", "N-3");
  assert.deepEqual(listVatFromAbroad(b, u).filter((row) => /Ningbo|Local/.test(row.details)).map((row) => [row.source_id, row.details]), [[wrong, "UAE VAT 5% is claimed, but Ningbo Fans is abroad and has no TRN. Use Reverse Charge."]]);
});

test("the VAT step of the setup is done only once it was answered", () => {
  const fresh = createBusiness({ name: "Nobody Asked LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u);
  const db = getBusinessDb(fresh.id, u).sqlite;
  const done = () => getSetupChecklist(fresh.id, u).steps.find((step) => step.key === "company")!.done;
  updateBusinessProfile(fresh.id, u, { legalName: "Nobody Asked LLC", addressLine1: "Office 1", city: "Sharjah", stateOrEmirate: "sharjah", country: "United Arab Emirates", countryCode: "AE" } as never);
  assert.deepEqual([done(), vatAnswered(db), taxSettings.getTaxSettings(fresh.id, u).defaultSupplyEmirate], [false, false, "sharjah"], "the address fills the empty VAT emirate, and answers nothing");
  assert.equal(defaultTaxCodeId(getTaxDefaults(fresh.id, u, "sales"), today), "tax-no-vat");
  taxSettings.answerNotVatRegistered(fresh.id, u);
  assert.deepEqual([done(), taxSettings.getTaxSettings(fresh.id, u).defaultSupplyEmirate], [true, "sharjah"]);

  // The VAT emirate set on its own page: the address stays, and no longer moves it.
  const address = () => db.prepare("SELECT state_or_emirate FROM business_profile").pluck().get();
  const register = { vatRegistered: true, trn: "100000000000003", vatRegistrationEffectiveDate: "2026-01-01", vatDeregistrationDate: "" } as const;
  taxSettings.updateTaxSettings(fresh.id, u, { ...register, defaultSupplyEmirate: "ajman" });
  assert.equal(address(), "sharjah");
  updateBusinessProfile(fresh.id, u, { legalName: "Nobody Asked LLC", stateOrEmirate: "dubai", country: "United Arab Emirates", countryCode: "AE" } as never);
  assert.deepEqual([address(), taxSettings.getTaxSettings(fresh.id, u).defaultSupplyEmirate], ["dubai", "ajman"]);
  taxSettings.updateTaxSettings(fresh.id, u, { ...register, defaultSupplyEmirate: "dubai" });
  updateBusinessProfile(fresh.id, u, { legalName: "Nobody Asked LLC", stateOrEmirate: "fujairah", country: "United Arab Emirates", countryCode: "AE" } as never);
  assert.equal(taxSettings.getTaxSettings(fresh.id, u).defaultSupplyEmirate, "fujairah", "one emirate for both moves with the address");
});

test("while nobody answered, an administrator is asked and everybody else is told whom to ask", () => {
  const shown = (userId: string) => { const element = VatQuestion({ businessId: b, userId }) as { type: unknown; props: { children?: unknown } } | null; return element && [element.type === VatQuestionCallout, element.props.children ?? null]; };
  assert.deepEqual([shown(u), shown(seeded.standard.id)], [null, null]);
  sqlite.exec("BEGIN; UPDATE business_tax_settings SET vat_registered = 0, trn = NULL; DELETE FROM form_defaults WHERE form_type = 'vat-registration'");
  assert.deepEqual(shown(u), [true, null]);
  assert.deepEqual(shown(seeded.standard.id), [false, "Nobody has said yet whether this business is registered for VAT. Ask an administrator."]);
  sqlite.exec("ROLLBACK");
});

test("payment terms: nothing agreed means the default, 'Due on receipt' is a term", () => {
  const eom = { id: "eom", name: "End of month", days: 0, isEom: true };
  const receipt = { id: "now", name: "Due on receipt", days: 0, isEom: false };
  const rules = { terms: [eom, receipt], fallback: { id: "n30", name: "Net 30", days: 30, isEom: false } };
  assert.deepEqual([null, { paymentTermsDays: 0 }, { paymentTermsDays: 45 }, { paymentTermsId: "now", paymentTermsDays: 0 }, { paymentTermsId: "eom" }, { paymentTermsId: "gone", paymentTermsDays: 7 }].map((party) => [termLabel(party, rules), dueDateFor("2026-01-31", party, rules)]), [
    ["Net 30 (default)", "2026-03-02"], ["Net 30 (default)", "2026-03-02"], ["45 days", "2026-03-17"], ["Due on receipt", "2026-01-31"], ["End of month", "2026-01-31"], ["7 days", "2026-02-07"],
  ]);
  assert.equal(agreedTerm([eom], { paymentTermsDays: 0 }), null);
  assert.equal(dueDateFor("2028-02-10", null, { terms: [], fallback: { ...eom, days: 15 } }), "2028-03-15", "15 days after the end of February");
});

test("the customer's term from the list, the form's default and copies go by one rule", () => {
  const plain = newCustomer("Plain Terms");
  const onReceipt = newCustomer("Cash Terms", { paymentTermsId: "pt_due_on_receipt" });
  const inMay = (customerId: string) => dueDateFor("2026-05-10", customersService.getCustomer(b, u, customerId), terms.getPaymentTermRules(b, u, "sales"));
  assert.deepEqual([inMay(plain), inMay(onReceipt)], ["2026-06-09", "2026-05-10"]);
  saveFormDefaults(b, u, "sales-invoice", { defaultPaymentTermId: "pt_end_of_month" });
  assert.deepEqual([inMay(plain), inMay(onReceipt)], ["2026-05-31", "2026-05-10"]);
  const copy = invoices.duplicateInvoice(b, u, invoiceOf(plain));
  const dueOf = (id: string) => pluck<string>("SELECT due_date FROM sales_invoices WHERE id = ?", id);
  assert.equal(dueOf(copy), dueDateFor(today, null, terms.getPaymentTermRules(b, u, "sales")));
  const orderId = orders.saveSalesOrder(b, u, { customerId: onReceipt, date: today, lines: [priced()] } as never, "issue");
  assert.equal(dueOf(orders.createInvoiceFromSalesOrder(b, u, orderId)), today);
  saveFormDefaults(b, u, "sales-invoice", {});

  // A deleted term leaves its days; a term nobody has is refused.
  const term = terms.createPaymentTerm(b, u, { name: "Net 21", days: 21 });
  const agreed = newCustomer("Net 21 Customer", { paymentTermsId: term.id });
  terms.deletePaymentTerm(b, u, term.id);
  assert.equal(inMay(agreed), "2026-05-31");
  assert.throws(() => newCustomer("Wrong", { paymentTermsId: "nope" }), /Choose a payment term from the list/);

  // From a file: 0 is "Due on receipt", a number of a term is that term, anything else stays days, empty is the default.
  importCsv(b, u, "customers", Buffer.from("Name,Payment terms (days)\nZero,0\nThirty,30\nOdd,37\nNone,\n"), { mapping: { name: 0, paymentTermsDays: 1 }, commit: true } as never);
  assert.deepEqual(["Zero", "Thirty", "Odd", "None"].map((name) => sqlite.prepare("SELECT payment_terms_id AS term, payment_terms_days AS days FROM customers WHERE name = ?").get(name)), [
    { term: "pt_due_on_receipt", days: 0 }, { term: "pt_net_30", days: 30 }, { term: null, days: 37 }, { term: null, days: 0 },
  ]);
});

test("the corrected copy of a bill keeps the supplier's due date, or today when that has passed", () => {
  const supplierId = newSupplier("Due Supplier");
  let number = 0;
  const bill = (dueDate: string, back: number) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `D-${++number}`, invoiceDate: addDaysIso(today, -back), dueDate, currencyCode: "AED", lines: [priced({ expenseAccountId: EXPENSE })] } as never, "post"));
  const dueOfCopy = (id: string) => (bills.voidPurchaseInvoice(b, u, id), pluck<string>("SELECT due_date FROM purchase_invoices WHERE id = ?", bills.duplicatePurchaseInvoice(b, u, id, { replacesInvoiceId: id })));
  assert.equal(dueOfCopy(bill(addDaysIso(today, 2), 55)), addDaysIso(today, 2));
  assert.equal(dueOfCopy(bill(addDaysIso(today, -10), 40)), today);
});

test("a posted invoice stays in its emirate after the business moves; a new one goes to the new emirate", () => {
  const settings = taxSettings.getTaxSettings(b, u);
  const move = (emirate: string) => taxSettings.updateTaxSettings(b, u, { vatRegistered: true, trn: settings.trn!, vatRegistrationEffectiveDate: settings.vatRegistrationEffectiveDate!, vatDeregistrationDate: "", defaultSupplyEmirate: emirate as never });
  const customerId = newCustomer("Emirate Customer");
  move("dubai");
  const [kept, old, recoded, corrected] = [1, 2, 3, 4].map(() => invoiceOf(customerId));
  assert.equal(pluck("SELECT supply_emirate FROM sales_invoices WHERE id = ?", kept), "dubai", "written on the document");
  // One from before the emirate was written on the document.
  sqlite.prepare("UPDATE sales_invoices SET supply_emirate = NULL WHERE id = ?").run(old);
  move("sharjah");
  for (const id of [kept, old]) {
    // A word (nothing in the ledger), then the price (reversed and posted again).
    invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [priced({ salesAccountId: INCOME, description: "Works (site B)" })] } as never, "post");
    assert.deepEqual(vatRows(id), ["dubai"]);
    invoices.updateInvoice(b, u, id, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [priced({ salesAccountId: INCOME, unitPrice: "120" })] } as never, "post");
    assert.deepEqual([vatRows(id), pluck("SELECT supply_emirate FROM sales_invoices WHERE id = ?", id)], [["dubai"], "dubai"]);
  }
  sqlite.prepare("UPDATE sales_invoices SET supply_emirate = NULL WHERE id = ?").run(recoded);
  const lineId = pluck<string>("SELECT id FROM sales_invoice_lines WHERE invoice_id = ?", recoded);
  recodeSelectedLines(b, u, { lines: [{ sourceType: "sales_invoice", sourceId: recoded, lineId }], action: { type: "project", targetProjectId: null } } as never);
  assert.deepEqual(vatRows(recoded), ["dubai"], "find & recode");
  const note = idOf(creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: recoded, date: today, currencyCode: "AED", lines: [priced({ salesAccountId: INCOME, unitPrice: "10" })] } as never, "post"));
  assert.deepEqual([vatRows(note, "sales_credit_note"), pluck("SELECT supply_emirate FROM sales_credit_notes WHERE id = ?", note)], [["dubai"], "dubai"]);
  const { copyId } = cancelOrCorrectInvoice(b, u, "sales", corrected, { choice: "copy", way: "void", reason: "x" } as never);
  assert.equal(pluck("SELECT supply_emirate FROM sales_invoices WHERE id = ?", copyId), "dubai", "the corrected copy is the same supply");
  const duplicate = invoices.duplicateInvoice(b, u, kept);
  invoices.postInvoice(b, u, duplicate);
  assert.deepEqual([pluck("SELECT supply_emirate FROM sales_invoices WHERE id = ?", duplicate) ?? "sharjah", vatRows(invoiceOf(customerId))], ["sharjah", ["sharjah"]]);
  move(settings.defaultSupplyEmirate ?? "dubai");
});

test("posted in the wrong emirate: the form shows it once Settings are right, and it can be changed there", () => {
  const settings = taxSettings.getTaxSettings(b, u);
  const move = (emirate: string) => taxSettings.updateTaxSettings(b, u, { vatRegistered: true, trn: settings.trn!, vatRegistrationEffectiveDate: settings.vatRegistrationEffectiveDate!, vatDeregistrationDate: "", defaultSupplyEmirate: emirate as never });
  const customerId = newCustomer("Wrong Emirate Customer");
  move("ajman");
  const id = invoiceOf(customerId);
  const old = invoiceOf(customerId);
  sqlite.prepare("UPDATE sales_invoices SET supply_emirate = NULL WHERE id = ?").run(old);
  const noVat = invoiceOf(customerId, {}, "post", [priced({ salesAccountId: INCOME, taxCodeId: "tax-out-of-scope" })]);
  const note = idOf(creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: today, currencyCode: "AED", lines: [priced({ salesAccountId: INCOME, unitPrice: "10" })] } as never, "post"));
  const shown = (documentId: string, type: "sales_invoice" | "sales_credit_note" = "sales_invoice", vatCategory = "standard") =>
    differingSupplyEmirate(sqlite, type, { id: documentId, supplyEmirate: pluck(`SELECT supply_emirate FROM ${type}s WHERE id = ?`, documentId) }, [{ vatCategory }]);
  assert.equal(shown(id), null, "the same as in Settings: nothing to show");
  move("dubai");
  assert.deepEqual([shown(id), shown(old), shown(noVat, "sales_invoice", "out_of_scope"), shown(note, "sales_credit_note")], ["ajman", "ajman", null, "ajman"]);
  const entries = (documentId: string) => pluck<number>("SELECT COUNT(*) FROM journal_entries WHERE source_id LIKE ? || '%'", documentId);
  const save = (documentId: string, extra: object) => invoices.updateInvoice(b, u, documentId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [priced({ salesAccountId: INCOME })], ...extra } as never, "post");
  // The form sends the emirate it shows: saving something else posts nothing again.
  const before = entries(old);
  save(old, { supplyEmirate: "ajman", reference: "PO 9" });
  assert.deepEqual([entries(old), vatRows(old)], [before, ["ajman"]]);
  save(id, { supplyEmirate: "dubai" });
  assert.deepEqual([vatRows(id), pluck("SELECT supply_emirate FROM sales_invoices WHERE id = ?", id), shown(id)], [["dubai"], "dubai", null]);
  creditNotes.saveCreditNote(b, u, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: id, date: today, supplyEmirate: "dubai", currencyCode: "AED", lines: [priced({ salesAccountId: INCOME, unitPrice: "10" })] } as never, "post", note);
  assert.deepEqual(vatRows(note, "sales_credit_note"), ["dubai"]);
  assert.equal(pluck("SELECT SUM(l.debit_minor - l.credit_minor) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_id LIKE ? || '%'", id), 0);
  move(settings.defaultSupplyEmirate ?? "dubai");
});

test("a supplier added from a bill brings its country, TRN and terms along", () => {
  const defaults = getTaxDefaults(b, u, "purchases", undefined);
  const added = (values: object) => createdSupplier("new-supplier", { name: "From a bill", ...values } as never);
  assert.equal(defaultTaxCodeId(defaults, today, added({ countryCode: "CN" })), "tax-reverse-charge-purchases");
  assert.equal(defaultTaxCodeId(defaults, today, added({ countryCode: "CN", trn: "100000000000003" })), "tax-uae-vat-5");
  assert.equal(defaultTaxCodeId(defaults, today, added({ countryCode: "AE" })), "tax-uae-vat-5");
  assert.equal(defaultTaxCodeId(defaults, today, added({ countryCode: "" })), "tax-uae-vat-5");
  const rules = terms.getPaymentTermRules(b, u, "purchases");
  assert.equal(dueDateFor("2026-05-10", added({ paymentTermsId: "pt_due_on_receipt" }), rules), "2026-05-10");
  assert.equal(dueDateFor("2026-05-10", added({ paymentTermsDays: 45 }), rules), "2026-06-24");
});

test("inactive customers, suppliers and cancelled projects stay usable where they are, and in what is made from there", () => {
  const customerId = newCustomer("Quiet Corner");
  const supplierId = newSupplier("Quiet Supplier");
  const projectId = idOf(createProject(b, u, { code: "GONE-1", name: "Gone Tower", customerId, status: "active" } as never));
  const sales = { customerId, projectId, date: today, lines: [priced({ projectId })] };
  const quoteId = idOf(quotes.saveSalesQuote(b, u, sales as never, "issue"));
  const orderId = idOf(orders.saveSalesOrder(b, u, sales as never, "issue"));
  const billOrder = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, projectId, date: today, lines: [priced()] } as never, "issue"));
  const billQuote = idOf(purchaseQuotes.savePurchaseQuote(b, u, { supplierId, projectId, date: today, lines: [priced()] } as never, "issue"));
  sqlite.prepare("UPDATE customers SET is_active = 0 WHERE id = ?").run(customerId);
  sqlite.prepare("UPDATE suppliers SET is_active = 0 WHERE id = ?").run(supplierId);
  sqlite.prepare("UPDATE projects SET is_active = 0, status = 'cancelled' WHERE id = ?").run(projectId);

  quotes.saveSalesQuote(b, u, { ...sales, reference: "A" } as never, "issue", quoteId);
  orders.saveSalesOrder(b, u, { ...sales, reference: "B" } as never, "issue", orderId);
  orders.saveSalesOrder(b, u, { ...sales, salesQuoteId: quoteId } as never, "issue");
  purchaseOrders.savePurchaseOrder(b, u, { supplierId, projectId, date: today, purchaseQuoteId: billQuote, lines: [priced()] } as never, "issue");
  orders.createInvoiceFromSalesOrder(b, u, orderId);
  deliveries.saveDeliveryNote(b, u, { customerId, projectId, salesOrderId: orderId, date: today, updatesStock: false, lines: [{ description: "Works", quantity: "1" }] } as never, "post");
  bills.savePurchaseInvoice(b, u, { supplierId, projectId, purchaseOrderId: billOrder, supplierInvoiceNumber: "Q-1", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [priced({ expenseAccountId: EXPENSE })] } as never, "post");

  // What starts from nothing needs active ones, and the message says what to do.
  assert.throws(() => quotes.saveSalesQuote(b, u, sales as never, "issue"), /Choose an active customer/);
  assert.throws(() => purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, lines: [priced()] } as never, "issue"), /Choose an active supplier/);
  assert.throws(() => invoiceOf(customerId, { projectId }), { message: "Project GONE-1 Gone Tower is cancelled. Choose another project, or set it to active first." });
});

test("an inactive customer is found by typing, marked, and only to choose while it owes money", () => {
  const options = partyOptions([{ id: "a", name: "Al Noor", isActive: true }, { id: "b", name: "Al Safa", isActive: false }]);
  assert.deepEqual(filterComboboxOptions(options, "").map((option) => option.value), ["a"]);
  assert.deepEqual(filterComboboxOptions(options, "al safa"), [{ value: "b", label: "Al Safa", badge: "Inactive", disabled: true, onlyWhenTyped: true }]);
  assert.deepEqual(filterComboboxOptions(partyOptions([{ id: "b", name: "Al Safa", isActive: false }], () => true), "").map((option) => [option.value, option.badge, option.disabled]), [["b", "Inactive", false]]);
});

test("a bill read for a business without VAT books the printed VAT as cost", () => {
  const extraction = { documentKind: "invoice", supplier: { name: "X", trn: null, address: null, email: null, phone: null }, invoiceNumber: "1", invoiceDate: today, dueDate: null, currency: "AED", purchaseOrderNumber: null, amountsIncludeTax: false,
    lines: [{ description: "Paper", quantity: 2, unit: null, unitPrice: 100, discountPercent: null, discountAmount: null, vatRatePercent: 5, lineTotal: 200, itemCode: null }], subtotal: 200, documentDiscountPercent: null, documentDiscountAmount: null, vatTotal: 10, total: 210, terms: [], otherFields: [] };
  const taxes = taxCodeService.getActiveTaxCodes(b, u).filter((code) => code.direction !== "sales");
  const read = (registered: boolean) => buildBillPrefill(b, u, extraction as never, { today, baseCurrency: "AED", activeCurrencies: [{ code: "AED", minorUnit: 2 }], suppliers: [], taxes, items: [], defaultExpenseAccountId: EXPENSE,
    taxDefaults: taxDefaultsFrom(taxes, "purchases", { vatRegistered: registered, effectiveDate: null, deregistrationDate: null }), paymentTerms: terms.getPaymentTermRules(b, u, "purchases") });
  assert.deepEqual(read(true).lines.map((line) => [line.unitPrice, line.taxCodeId]), [["100.00", "tax-uae-vat-5"]]);
  const without = read(false);
  assert.deepEqual([without.lines.map((line) => [line.unitPrice, line.taxCodeId]), without.calculated?.total, without.warnings.filter((text) => /differs/.test(text))], [[["105.00", "tax-no-vat"]], 210, []]);
});

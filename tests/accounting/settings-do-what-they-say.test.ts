import assert from "node:assert/strict";
import test from "node:test";

// Settings: a name is given once, a tax code keeps VAT where VAT belongs, what
// was never used can be deleted, and every change is in the activity log.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const codes = await import("../../src/modules/accounting/services/tax-code-service");
const currency = await import("../../src/modules/currency/exchange-rate");
const { currencyList } = await import("../../src/modules/currency/currency-list");
const terms = await import("../../src/modules/payment-terms/payment-terms-service");
const fields = await import("../../src/modules/custom-fields/custom-field-service");
const profile = await import("../../src/modules/business-profile/business-profile-service");
const formDefaults = await import("../../src/modules/form-defaults/form-defaults-service");
const { invoiceNumberingInputSchema } = await import("../../src/modules/accounting/numbering-input");
const { getAccountingSettings, updateInvoiceNumbering } = await import("../../src/modules/accounting/services/accounting-settings-service");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { getBusinessTodayIso } = await import("../../src/core/format");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const lastLog = () => pluck<string>("SELECT summary FROM activity_logs ORDER BY rowid DESC LIMIT 1");
const accounts = codes.getTaxCodeAccounts(b, u);
const vat = { rate: "5", direction: "both", vatCategory: "standard", isRecoverable: true, isActive: true, salesTaxAccountId: accounts.defaultSalesAccountId, purchaseTaxAccountId: accounts.defaultPurchaseAccountId } as const;
const PAYABLE = pluck<string>("SELECT accounts_payable_account_id FROM business_accounting_settings");
const BANK = pluck<string>("SELECT ledger_account_id FROM bank_accounts LIMIT 1");

test("a tax code starts with the VAT accounts, and no other part of the app's account is offered or taken", () => {
  assert.equal(pluck("SELECT name FROM accounts WHERE id = ?", accounts.defaultSalesAccountId), "VAT charged on sales");
  assert.equal(pluck("SELECT name FROM accounts WHERE id = ?", accounts.defaultPurchaseAccountId), "VAT paid on purchases");
  assert.ok([...accounts.sales, ...accounts.purchases].every((account) => account.fits && account.id !== PAYABLE && account.id !== BANK));
  assert.throws(() => codes.createTaxCode(b, u, { ...vat, name: "Wrong payable", salesTaxAccountId: PAYABLE }), /can't keep VAT\. Choose VAT charged on sales/);
  assert.throws(() => codes.createTaxCode(b, u, { ...vat, name: "Wrong bank", purchaseTaxAccountId: BANK }), /can't keep VAT\. Choose VAT paid on purchases/);
});

test("a tax code that stands on a wrong account is shown, can be changed and is put right", () => {
  codes.createTaxCode(b, u, { ...vat, name: "Old and wrong" });
  const id = pluck<string>("SELECT id FROM tax_codes WHERE name = 'Old and wrong'");
  sqlite.prepare("UPDATE tax_codes SET sales_tax_account_id = ? WHERE id = ?").run(PAYABLE, id);
  assert.equal(codes.getTaxCodeAccounts(b, u).sales.find((account) => account.id === PAYABLE)?.fits, false);
  codes.updateTaxCode(b, u, id, { ...vat, name: "Old and wrong", salesTaxAccountId: PAYABLE, isActive: false });
  assert.equal(lastLog(), 'Deactivated tax code "Old and wrong"');
  codes.updateTaxCode(b, u, id, { ...vat, name: "Old and right" });
  assert.match(lastLog(), /Name: Old and wrong → Old and right; Sales tax account: .* → VAT charged on sales$/);
  assert.throws(() => codes.updateTaxCode(b, u, id, { ...vat, name: "Old and right", salesTaxAccountId: PAYABLE }), /can't keep VAT/);
  codes.deleteTaxCode(b, u, id);
});

test("a name is given once; doubles from before stay and can be changed", () => {
  codes.createTaxCode(b, u, { ...vat, name: "Hotel VAT" });
  assert.throws(() => codes.createTaxCode(b, u, { ...vat, name: " hotel  vat" }), /already a tax code with this name\./);
  const first = pluck<string>("SELECT id FROM tax_codes WHERE name = 'Hotel VAT'");
  codes.updateTaxCode(b, u, first, { ...vat, name: "Hotel VAT", isActive: false });
  assert.throws(() => codes.createTaxCode(b, u, { ...vat, name: "Hotel VAT" }), /inactive\. Activate it instead\./);
  codes.createTaxCode(b, u, { ...vat, name: "Second" });
  const second = pluck<string>("SELECT id FROM tax_codes WHERE name = 'Second'");
  sqlite.prepare("UPDATE tax_codes SET name = 'Hotel VAT' WHERE id = ?").run(second);
  codes.updateTaxCode(b, u, second, { ...vat, name: "Hotel VAT", direction: "sales", isRecoverable: false });
  assert.throws(() => codes.updateTaxCode(b, u, second, { ...vat, name: pluck<string>("SELECT name FROM tax_codes WHERE id NOT IN (?, ?) LIMIT 1", first, second) }), /already a tax code/);

  const term = terms.createPaymentTerm(b, u, { name: "Net 77", days: 77 });
  assert.throws(() => terms.createPaymentTerm(b, u, { name: "net 77", days: 7 }), /already a payment term with this name/);
  terms.updatePaymentTerm(b, u, term.id, { name: "Net 77", days: 78 });
  assert.match(lastLog(), /Due: 77 days from invoice date → 78 days from invoice date/);

  const field = { name: "Plot number", fieldType: "text", entityType: "customer" };
  const id = fields.createCustomFieldDefinition(b, u, field);
  assert.throws(() => fields.createCustomFieldDefinition(b, u, { ...field, name: "PLOT number" }), /already a custom field with this name/);
  const other = fields.createCustomFieldDefinition(b, u, { ...field, entityType: "supplier" });
  assert.throws(() => fields.updateCustomFieldDefinition(b, u, other, field), /already a custom field/, "moved to where the name is taken");
  fields.updateCustomFieldDefinition(b, u, id, { ...field, isRequired: true });
  assert.equal(lastLog(), 'Updated custom field "Plot number": Required: no → yes');
});

test("there is always a default payment term", () => {
  const byDefault = () => sqlite.prepare("SELECT id FROM payment_terms WHERE is_default = 1").pluck().all() as string[];
  const [id] = byDefault();
  assert.throws(() => terms.deletePaymentTerm(b, u, id), /Make another one the default first/);
  terms.updatePaymentTerm(b, u, id, { name: "Our term", days: 30, is_default: false });
  assert.deepEqual(byDefault(), [id]);
  const next = terms.createPaymentTerm(b, u, { name: "Net 9", days: 9 });
  terms.setDefaultPaymentTerm(b, u, next.id);
  assert.equal(lastLog(), "Default payment term: Our term → Net 9");
  assert.throws(() => terms.setDefaultPaymentTerm(b, u, "gone"), /not found/);
  assert.deepEqual(byDefault(), [next.id], "a term that is gone takes the default from nobody");
  terms.deletePaymentTerm(b, u, id);
});

test("a tax code can be deleted while nothing uses it, also no draft and no start value", () => {
  codes.createTaxCode(b, u, { ...vat, name: "By mistake" });
  const id = pluck<string>("SELECT id FROM tax_codes WHERE name = 'By mistake'");
  formDefaults.saveFormDefaults(b, u, "sales-invoice", { defaultTaxCodeId: id });
  assert.match(lastLog(), /^Defaults of a new sales invoice: Tax code: business default → By mistake$/);
  assert.throws(() => codes.deleteTaxCode(b, u, id), /in use.*Deactivate it instead/);
  formDefaults.saveFormDefaults(b, u, "sales-invoice", {});
  const customerId = createCustomer(b, u, { name: "Draft customer", isActive: true });
  const day = getBusinessTodayIso();
  const draft = invoices.createInvoice(b, u, { customerId, invoiceDate: day, dueDate: day, supplyDate: day, notes: "", projectId: "", amountsIncludeTax: false, lines: [{ description: "Work", quantity: "1", unitPrice: "10", discountType: "none", discountValue: "0", salesAccountId: "acct-sales-4000", taxCodeId: id }] } as never, "draft");
  assert.throws(() => codes.deleteTaxCode(b, u, id), /in use/);
  invoices.deleteInvoice(b, u, typeof draft === "string" ? draft : (draft as { id: string }).id);
  codes.deleteTaxCode(b, u, id);
  assert.equal(pluck("SELECT COUNT(*) FROM tax_codes WHERE id = ?", id), 0);
  assert.equal(lastLog(), 'Deleted tax code "By mistake"');
  assert.throws(() => codes.deleteTaxCode(b, u, "tax-no-vat"), /The app itself uses "No VAT"/);
});

test("currencies come from the list; an unused one goes with its rates, a typed one from before stays", () => {
  const add = (code: string) => currency.saveCurrency(b, u, { code, name: currencyList().find((item) => item.code === code)?.name ?? "Nonsense", minorUnit: 2, isActive: true });
  assert.throws(() => add("ZZZ"), /ZZZ is not a currency in use/);
  sqlite.prepare("INSERT INTO currencies (code, name, minor_unit, is_base, is_active, created_at, updated_at) VALUES ('ZZZ', 'Nonsense', 2, 0, 1, '', '')").run();
  add("ZZZ");
  currency.deleteCurrency(b, u, "ZZZ");
  add("CHF");
  currency.saveExchangeRate(b, u, { currencyCode: "CHF", rateDate: "2026-01-05", rateToBase: "4.1", source: "Manual" });
  currency.saveExchangeRate(b, u, { currencyCode: "CHF", rateDate: "2026-01-05", rateToBase: "4.2", source: "Manual" });
  assert.match(lastLog(), /4\.1 → 4\.2$/);
  const customerId = createCustomer(b, u, { name: "Zurich", isActive: true, defaultCurrencyCode: "CHF" } as never);
  assert.throws(() => currency.deleteCurrency(b, u, "CHF"), /in use.*Disable it instead/);
  sqlite.prepare("UPDATE customers SET default_currency_code = NULL WHERE id = ?").run(typeof customerId === "string" ? customerId : (customerId as { id: string }).id);
  currency.deleteCurrency(b, u, "CHF");
  assert.equal(pluck("SELECT COUNT(*) FROM exchange_rates WHERE currency_code = 'CHF'"), 0);
  assert.throws(() => currency.deleteCurrency(b, u, pluck<string>("SELECT code FROM currencies WHERE is_base = 1")), /base currency can't be deleted/);
  const list = currencyList();
  assert.equal(new Set(list.map((item) => item.code)).size, list.length);
  assert.ok(list.every((item) => item.name !== item.code), list.filter((item) => item.name === item.code).map((item) => item.code).join(" "));
  assert.deepEqual(["AED", "JPY", "KWD"].map((code) => list.find((item) => item.code === code)!.minorUnit), [2, 0, 3]);
});

test("regional formats and numbering say in the log what changed; { and } are refused in a prefix", () => {
  profile.updateLocalization(b, u, { dateFormat: "DD/MM/YYYY", financialYearStartMonth: 4 });
  assert.equal(lastLog(), "Regional formats: Dates on documents: 31 Dec 2026 → 31/12/2026; Financial year starts: January → April");
  assert.equal(getBusinessAccess(b, u)!.business.financialYearStartMonth, 4, "the periods read it from here");
  const settings = getAccountingSettings(b, u) as Record<string, unknown>;
  const numbering = Object.fromEntries(Object.keys(invoiceNumberingInputSchema.shape).map((key) => [key, settings[{ prefix: "invoicePrefix", nextNumber: "invoiceNextNumber", padding: "invoiceNumberPadding" }[key] ?? key] ?? undefined])) as never as Parameters<typeof updateInvoiceNumbering>[2];
  updateInvoiceNumbering(b, u, { ...numbering, prefix: "TI-", nextNumber: 1, padding: 5 });
  assert.match(lastLog(), /^Updated document numbering: .*→ TI-/);
  assert.throws(() => updateInvoiceNumbering(b, u, { ...numbering, prefix: "I-{YY}-", nextNumber: 1, padding: 5 }), /Plain text only, without \{ and \}/);
});

test("the books still agree", () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0)));

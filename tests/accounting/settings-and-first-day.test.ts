import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

// The first day of a new business: what it starts with, the money that is in
// the bank already, a menu that grows with use, and one page of defaults.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-first-day-")), BETTER_AUTH_SECRET: "first-day-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { setUpNewBusiness } = await import("../../src/modules/onboarding/new-business-starter");
const { getBusinessBasics, saveBusinessBasics } = await import("../../src/modules/onboarding/business-basics-service");
const { businessBasicsSchema } = await import("../../src/modules/onboarding/business-basics-input");
const { getStartedFor, hasOpeningBalances, hasPostedAnything } = await import("../../src/modules/onboarding/setup-checklist-service");
const { getBankAccount, saveBankAccount, listBankAccounts } = await import("../../src/modules/banking/bank-account-service");
const { readStartingBalance, getStartingBalanceForForm } = await import("../../src/modules/banking/starting-balance-service");
const { getOpeningBalances, saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getActiveTaxCodes } = await import("../../src/modules/accounting/services/tax-code-service");
const { getFormDefaults, saveFormDefaults } = await import("../../src/modules/form-defaults/form-defaults-service");
const { getSideDefaults, saveSideDefaults } = await import("../../src/modules/form-defaults/side-defaults-service");
const { getHiddenNavPaths, readNavCustomization, saveNavCustomization } = await import("../../src/modules/preferences/nav-customization-service");
const { getTaxDefaults } = await import("../../src/modules/tax/tax-defaults-service");
const { getTaxSettings } = await import("../../src/modules/tax/tax-settings-service");
const { getBusinessProfile, updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");

const seeded = await seedDemoData();
const u = seeded.admin.id;
test.after(closeAllBusinessConnections);

const [BANK, CASH, OPENING] = ["acct-bank-1010", "acct-cash-1000", "acct-opening-balance-equity"];
const DAY = "2026-01-31";
let made = 0;
function business(starter = true) {
  const b = createBusiness({ name: `First Day ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  if (starter) setUpNewBusiness(b, u);
  const { sqlite } = getBusinessDb(b, u);
  setOtherCurrencies(sqlite);
  /** The one opening entry: account → [debit less credit, in its own currency]. */
  const opening = () => {
    const entries = sqlite.prepare("SELECT id, date FROM journal_entries WHERE source_type = 'opening_balance'").all() as { id: string; date: string }[];
    assert.ok(entries.length <= 1, "never a second opening entry");
    const lines = sqlite.prepare("SELECT account_id, debit_minor - credit_minor AS net, currency_amount_minor AS own FROM journal_lines WHERE journal_entry_id = ?").all(entries[0]?.id ?? "") as { account_id: string; net: number; own: number | null }[];
    assert.equal(lines.reduce((sum, line) => sum + line.net, 0), 0, "balanced");
    assert.equal(new Set(lines.map((line) => line.account_id)).size, lines.length, "one line for each account");
    return { date: entries[0]?.date, of: Object.fromEntries(lines.map((line) => [line.account_id, line.own === null ? line.net : [line.net, line.own]])) };
  };
  const agrees = () => { for (const [what, wrong] of Object.entries(reconcileBusinessDatabase(sqlite))) assert.equal(wrong, 0, what); };
  const account = (name: string, startingBalance?: { amount: string; date?: string; rate?: string }, more: object = {}, id?: string) =>
    saveBankAccount(b, u, { name, currencyCode: "AED", ...more, ...(startingBalance ? { startingBalance: { date: DAY, rate: "", ...startingBalance } } : {}) } as never, id);
  const balance = (id: string) => getBankAccount(b, u, id)!.book_balance_minor;
  return { b, sqlite, opening, agrees, account, balance };
}

test("a new business starts with ten everyday costs, the owner's money and six tax codes; one brought over keeps the standard chart", () => {
  const { b, sqlite } = business();
  const costs = sqlite.prepare("SELECT name FROM accounts WHERE type = 'expense' AND is_active = 1 AND is_system = 0 AND id <> 'acct-operating-expenses-6000' ORDER BY sort_order").pluck().all();
  assert.deepEqual(costs, ["Rent", "Fuel and vehicles", "Phone and internet", "Electricity and water", "Bank charges", "Government fees and visas", "Tools and spare parts", "Marketing", "Insurance", "Travel"]);
  assert.equal(sqlite.prepare("SELECT type FROM accounts WHERE name = 'Owner''s money'").pluck().get(), "equity");
  assert.deepEqual(getActiveTaxCodes(b, u).map((code) => code.id).sort(), ["tax-exempt-sales", "tax-import-vat-purchases", "tax-no-vat", "tax-reverse-charge-purchases", "tax-uae-vat-5", "tax-zero-rated-sales"]);
  setUpNewBusiness(b, u);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM accounts WHERE name LIKE 'Rent%'").pluck().get(), 1, "run twice, nothing doubles");

  const plain = business(false);
  assert.equal(getActiveTaxCodes(plain.b, u).length, 10);
  assert.equal(plain.sqlite.prepare("SELECT COUNT(*) FROM accounts WHERE id IN ('acct-rent', 'acct-owners-money')").pluck().get(), 0);
  assert.deepEqual(readNavCustomization(plain.b, u), { hiddenPaths: [], groups: null, waiting: [] });
  assert.equal(getSideDefaults(plain.b, u, "purchases").amountsIncludeTax, true);
});

test("the first step: each answer lands where it belongs, and nothing is assumed", () => {
  const { b } = business();
  const empty = getBusinessBasics(b, u);
  assert.deepEqual([empty.legalName, empty.vatRegistered, empty.pricesIncludeVat], [`First Day ${made} LLC`, "", ""]);
  const answers = { legalName: "Harbour Repairs LLC", addressLine1: "Office 4", city: "Dubai", emirate: "dubai", vatRegistered: "yes", trn: "1000 0000 0000 003", pricesIncludeVat: "no" } as const;
  const asked = (over: object) => { const result = businessBasicsSchema.safeParse({ ...answers, ...over }); return result.success ? [] : result.error.issues.map((issue) => issue.path.join(".")).sort(); };
  assert.deepEqual(asked({}), []);
  assert.deepEqual(asked({ vatRegistered: "" }), ["vatRegistered"]);
  assert.deepEqual(asked({ trn: "", emirate: "", pricesIncludeVat: "" }), ["emirate", "pricesIncludeVat", "trn"]);
  assert.deepEqual(asked({ vatRegistered: "no", trn: "", emirate: "", pricesIncludeVat: "" }), [], "without VAT there is no question about prices");

  updateBusinessProfile(b, u, { ...getBusinessProfile(b, u), phone: "+97140000000" } as never);
  saveBusinessBasics(b, u, answers);
  const profile = getBusinessProfile(b, u);
  assert.deepEqual([profile.legalName, profile.tradingName, profile.addressLine1, profile.phone], ["Harbour Repairs LLC", `First Day ${made} LLC`, "Office 4", "+97140000000"]);
  assert.deepEqual([getTaxSettings(b, u).vatRegistered, getTaxSettings(b, u).trn, getTaxSettings(b, u).defaultSupplyEmirate], [true, "100000000000003", "dubai"]);
  for (const form of ["sales-quote", "sales-order", "sales-invoice", "sales-credit-note", "purchase-invoice", "debit-note"]) assert.equal(getFormDefaults(b, u, form).amountsIncludeTax, false, form);
  assert.equal(getTaxDefaults(b, u, "sales").standard, "tax-uae-vat-5");
  assert.equal(getTaxDefaults(b, u, "purchases").standard, "tax-uae-vat-5");
  assert.equal(getBusinessBasics(b, u).pricesIncludeVat, "no");
  assert.equal(getStartedFor(b, u)?.steps.find((step) => step.key === "company")?.done, true);

  saveBusinessBasics(b, u, { ...answers, pricesIncludeVat: "yes" });
  assert.deepEqual([getSideDefaults(b, u, "sales").amountsIncludeTax, getSideDefaults(b, u, "purchases").amountsIncludeTax], [true, false], "the answer is about sales; bills stay without");
  assert.throws(() => saveBusinessBasics(b, seeded.standard.id, answers));
});

test("starting balances add to the one opening entry and never replace it", () => {
  const { b, account, opening, balance, agrees } = business();
  const main = account("Emirates Bank", { amount: "25,000.50" });
  assert.equal(getBankAccount(b, u, main)!.ledger_account_id, BANK, "it takes the place of the ready-made Bank");
  assert.deepEqual(opening(), { date: DAY, of: { [BANK]: 25_000_50, [OPENING]: -25_000_50 } });
  assert.equal(hasPostedAnything(b, u), false, "a balance alone is no first document");
  assert.equal(hasOpeningBalances(b, u), true);

  // A loan and equipment typed on the page of all opening balances stay.
  saveOpeningBalances(b, u, DAY, [{ accountId: "acct-fixed-assets-1500", debitMinor: 9_000_00, creditMinor: 0 }]);
  const cash = listBankAccounts(b, u).find((row) => row.is_cash_account)!;
  account("Cash", { amount: "300" }, { isCashAccount: true }, cash.id);
  const card = account("Company card", { amount: "-1,200" });
  const cardLedger = getBankAccount(b, u, card)!.ledger_account_id;
  assert.deepEqual(opening().of, { [BANK]: 25_000_50, "acct-fixed-assets-1500": 9_000_00, [CASH]: 300_00, [cardLedger]: -1_200_00, [OPENING]: -33_100_50 });
  assert.deepEqual([balance(main), balance(cash.id), balance(card)], [25_000_50, 300_00, -1_200_00]);

  // Changed, saved again unchanged, and taken back.
  account("Emirates Bank", { amount: "20000" }, {}, main);
  const posted = opening();
  account("Emirates Bank", { amount: "20,000.00" }, {}, main);
  assert.deepEqual(opening(), posted);
  account("Company card", { amount: "" }, {}, card);
  assert.deepEqual(opening().of, { [BANK]: 20_000_00, "acct-fixed-assets-1500": 9_000_00, [CASH]: 300_00, [OPENING]: -29_300_00 });
  agrees();
});

test("one day for all: alone it moves, shared it doesn't, and the last amount taken away removes the entry", () => {
  const { sqlite, account, opening, agrees } = business();
  const main = account("Main", { amount: "100" });
  account("Main", { amount: "100", date: "2026-02-28" }, {}, main);
  assert.equal(opening().date, "2026-02-28");
  assert.equal(readStartingBalance(sqlite, null).dayIsShared, true, "a second account takes the day there is");
  assert.equal(readStartingBalance(sqlite, null).date, "2026-02-28");
  assert.throws(() => account("Second", { amount: "50", date: DAY }), /one day, 28 Feb 2026/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM bank_accounts WHERE name = 'Second'").pluck().get(), 0, "refused as a whole");
  account("Main", { amount: "0", date: "2026-02-28" }, {}, main);
  assert.deepEqual(opening(), { date: undefined, of: {} });
  account("Third", { amount: "", date: getBusinessTodayIso() });
  assert.deepEqual(opening().of, {}, "no balance, no entry");
  for (const [amount, message] of [["abc", /positive number/], ["1.234", /2 decimal/], ["--5", /positive number/]] as const) assert.throws(() => account("Bad", { amount }), message);
  agrees();
});

test("another currency: typed in it, with the rate of the day; kept when others change", () => {
  const { b, sqlite, account, opening, balance, agrees } = business();
  assert.throws(() => account("Dollar", { amount: "1000" }, { currencyCode: "USD" }), /how much AED one USD/);
  const dollar = account("Dollar", { amount: "1000", rate: "3.6725" }, { currencyCode: "USD" });
  const ledger = getBankAccount(b, u, dollar)!.ledger_account_id;
  assert.deepEqual(opening().of, { [ledger]: [3_672_50, 1_000_00], [OPENING]: -3_672_50 });
  assert.equal(balance(dollar), 1_000_00);
  assert.deepEqual(readStartingBalance(sqlite, ledger), { amount: "1000.00", date: DAY, rate: "3.6725", dayIsShared: false });

  account("Main", { amount: "500" });
  assert.deepEqual(opening().of[ledger], [3_672_50, 1_000_00]);
  // The page of all opening balances sends what it shows: the dollars stay, and can't be changed there.
  const shown = getOpeningBalances(b, u).accounts.map(({ accountId, debitMinor, creditMinor }) => ({ accountId, debitMinor, creditMinor }));
  saveOpeningBalances(b, u, "2026-02-28", shown);
  assert.deepEqual([opening().date, opening().of[ledger], balance(dollar)], ["2026-02-28", [3_672_50, 1_000_00], 1_000_00]);
  assert.throws(() => saveOpeningBalances(b, u, DAY, [{ accountId: ledger, debitMinor: 100, creditMinor: 0 }]), /starting balance of Dollar on the account itself, in USD/);
  account("Dollar", { amount: "-200", date: "2026-02-28", rate: "3.67" }, { currencyCode: "USD" }, dollar);
  assert.deepEqual(opening().of[ledger], [-734_00, -200_00]);
  assert.equal(getOpeningBalances(b, u).accounts.find((row) => row.accountId === ledger)?.foreignCurrency, "USD");
  agrees();
});

test("closed books and missing rights: the balance is refused, the rest of the account can still be saved", async () => {
  const { b, account, opening } = business();
  const main = account("Main", { amount: "100" });
  const { userId: clerk } = await createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@first-day.test", password: "password123", role: "standard", capabilities: { banking: ["view", "create", "edit"] } } as never);
  const save = (who: string, name: string, amount?: string) => saveBankAccount(b, who, { name, currencyCode: "AED", ...(amount === undefined ? {} : { startingBalance: { amount, date: DAY, rate: "" } }) } as never, main);
  assert.equal(getStartingBalanceForForm(b, clerk, BANK), null, "the form doesn't ask him");
  save(clerk, "Main renamed");
  assert.throws(() => save(clerk, "Main", "999"));
  assert.equal(getBankAccount(b, u, main)!.name, "Main renamed", "refused as a whole");
  setFinancialLockDate(b, u, "2026-06-30");
  save(u, "Main again", "100");
  assert.throws(() => save(u, "Main", "150"), /closed|locked/i);
  assert.equal(opening().of[BANK], 100_00);
});

test("the menu is short on the first day and grows with use; what somebody hides stays hidden", () => {
  const { b } = business();
  const shown = (path: string) => !getHiddenNavPaths(b, u).includes(path);
  assert.deepEqual(["/overview", "/customers", "/sales/invoices", "/banking/accounts", "/reports", "/tax/vat"].map(shown), Array(6).fill(true));
  assert.deepEqual(["/sales/orders", "/projects", "/einvoicing", "/accounting/chart-of-accounts", "/accounting/fx-revaluation"].map(shown), Array(5).fill(false));

  createProject(b, u, { name: "Villa 12", code: "", customerId: "", status: "active" } as never);
  saveBankAccount(b, u, { name: "Dollar", currencyCode: "USD" } as never);
  assert.deepEqual([shown("/projects"), shown("/accounting/fx-revaluation"), shown("/sales/orders")], [true, true, false]);

  // Settings → Menu: one page ticked, one with records unticked; the rest still waits.
  const now = readNavCustomization(b, u).hiddenPaths;
  saveNavCustomization(b, u, { hiddenPaths: [...now.filter((path) => path !== "/sales/orders"), "/projects"], groups: null });
  assert.deepEqual([shown("/sales/orders"), shown("/projects")], [true, false]);
  assert.ok(readNavCustomization(b, u).waiting.includes("/purchases/orders"));
  assert.ok(!readNavCustomization(b, u).waiting.includes("/projects"), "hidden on purpose");

  saveEInvoiceSettings(b, u, { enabled: true, aspEnvironment: "mock", submissionMode: "manual" } as never);
  assert.equal(shown("/einvoicing"), true, "e-invoicing shows once it is on");
});

test("defaults: one block writes every document of its side, exceptions from before are named", () => {
  const { b } = business(false);
  saveFormDefaults(b, u, "sales-quote", { amountsIncludeTax: false, defaultTaxCodeId: "tax-zero-rated-sales", defaultNotes: "Old note" });
  assert.deepEqual(getSideDefaults(b, u, "sales").differs, { amountsIncludeTax: ["Sales quote"], taxCodeId: ["Sales quote"], accountId: [] });

  saveSideDefaults(b, u, "sales", { accountId: "acct-sales-4000" });
  assert.equal(getFormDefaults(b, u, "sales-quote").amountsIncludeTax, false, "what isn't touched stays as it is");
  saveSideDefaults(b, u, "sales", { amountsIncludeTax: true });
  assert.deepEqual(getSideDefaults(b, u, "sales").differs.amountsIncludeTax, []);
  assert.deepEqual([getFormDefaults(b, u, "sales-quote").defaultTaxCodeId, getFormDefaults(b, u, "sales-quote").defaultNotes], ["tax-zero-rated-sales", "Old note"]);
  assert.deepEqual([getFormDefaults(b, u, "sales-credit-note").defaultSalesAccountId, getFormDefaults(b, u, "sales-order").defaultSalesAccountId], ["acct-sales-4000", undefined], "an order has no account");
  assert.equal(getSideDefaults(b, u, "purchases").accountId, "");

  saveSideDefaults(b, u, "purchases", { notes: "Checked by", stockNotes: "Counted by" });
  assert.deepEqual(["goods-receipt", "stock-adjustment", "delivery-note", "purchase-invoice"].map((form) => getFormDefaults(b, u, form).defaultNotes), ["Checked by", "Counted by", undefined, undefined]);

  saveFormDefaults(b, u, "purchase-invoice", { defaultPaymentTermsDays: 21 });
  assert.equal(getSideDefaults(b, u, "purchases").paymentTermDays, 21);
  const before = listActivityLogs(b, u, {}).total;
  saveSideDefaults(b, u, "purchases", { notes: "Checked by" });
  assert.equal(listActivityLogs(b, u, {}).total, before, "nothing changed, nothing logged");
  saveSideDefaults(b, u, "purchases", { amountsIncludeTax: false, taxCodeId: "tax-uae-vat-5" });
  assert.equal(listActivityLogs(b, u, {}).total, before + 1, "one line for the four documents");
  assert.throws(() => saveSideDefaults(b, seeded.standard.id, "sales", { amountsIncludeTax: false }));
});

test("from nothing to the first posted invoice", () => {
  const { b, account, agrees } = business();
  saveBusinessBasics(b, u, { legalName: "Creek Cooling LLC", addressLine1: "Shop 4", city: "Dubai", emirate: "dubai", vatRegistered: "yes", trn: "100000000000003", pricesIncludeVat: "no" });
  account("Main", { amount: "25000" });
  const customerId = createCustomer(b, u, { name: "First Customer LLC" } as never);
  createInvoice(b, u, { customerId, invoiceDate: "2026-03-10", dueDate: "2026-03-10", amountsIncludeTax: getFormDefaults(b, u, "sales-invoice").amountsIncludeTax, lines: [{ description: "Repair", quantity: "1", unitPrice: "1000", salesAccountId: "acct-sales-4000", taxCodeId: getTaxDefaults(b, u, "sales").standard }] } as never, "post");
  assert.equal(getBusinessDb(b, u).sqlite.prepare("SELECT total_minor FROM sales_invoices").pluck().get(), 1_050_00);
  assert.equal(hasPostedAnything(b, u), true);
  assert.deepEqual(getStartedFor(b, u)?.steps.filter((step) => !step.done).map((step) => step.key), ["email", "logo"]);
  agrees();
});

test("old addresses lead on, with what they carried", async () => {
  const b = "b1";
  const goes = async (load: Promise<{ default: (props: never) => Promise<unknown> }>, query: Record<string, string>, extra: object = {}) => {
    const { default: page } = await load;
    try { await page({ params: Promise.resolve({ businessId: b, ...extra }), searchParams: Promise.resolve(query) } as never); } catch (error) { return String((error as { digest?: string }).digest).split(";")[2]; }
    return null;
  };
  const defaults = () => import("../../src/app/b/[businessId]/settings/form-defaults/page") as never;
  for (const [tab, to] of [["numbering", "numbering"], ["payment-terms", "payment-terms"], ["terms", "terms"], ["units", "units-of-measure"]]) assert.equal(await goes(defaults(), { tab }), `/b/${b}/settings/${to}`);
  assert.equal(await goes(import("../../src/app/b/[businessId]/settings/tax/page") as never, { tab: "einvoicing", field: "einv-tin" }), `/b/${b}/settings/einvoicing?field=einv-tin`);
  assert.equal(await goes(import("../../src/app/b/[businessId]/settings/opening-balances/page") as never, { tab: "lock-date" }), `/b/${b}/settings/lock-date`);
  assert.equal(await goes(import("../../src/app/b/[businessId]/settings/form-defaults/[formId]/page") as never, {}, { formId: "sales-quote" }), `/b/${b}/settings/form-defaults`);
});

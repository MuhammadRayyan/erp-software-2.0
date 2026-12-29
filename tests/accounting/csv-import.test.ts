import assert from "node:assert/strict";
import test from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";

// CSV import of customers, suppliers, items and opening balances: the rows go
// through the same services as the forms, all or none.

// Route handlers read the session through next/headers: a minimal request scope with a stubbed session.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const ImportRoute = await import("../../src/app/api/businesses/[businessId]/csv-import/[type]/route");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const M = await import("../../src/core/permissions/membership-service");
const T = await import("../../src/core/admin/tenant-service");
const { importCsv, inspectImportFile } = await import("../../src/modules/csv-import/csv-import-service");
const { matchHeadings } = await import("../../src/modules/csv-import/import-definitions");
const { getOpeningBalances, saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
type ImportType = import("../../src/modules/csv-import/import-definitions").ImportType;

const seeded = await seedDemoData();
const owner = seeded.admin.id;
const newBusiness = (name: string, currency = "AED") => createBusiness({ name, country: "United Arab Emirates", currency, financialYearStartMonth: 1 }, owner).id;
const b = newBusiness("Import Test LLC");
const { sqlite } = getBusinessDb(b, owner);
const count = (table: string, db = sqlite) => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const bytes = (text: string) => new TextEncoder().encode(text);

/** Previews and then imports `text`, its columns matched by their headings. */
function run(type: ImportType, text: string, options: { commit?: boolean; date?: string; business?: string; user?: string } = {}) {
  const { commit = true, business = b, user = owner, date = "2026-01-01" } = options;
  const file = inspectImportFile(business, user, type, bytes(text));
  return importCsv(business, user, type, bytes(text), { mapping: file.mapping, fileName: "list.csv", date, commit });
}
const notes = (result: ReturnType<typeof run>) => result.rows.map((row) => [row.row, row.result, ...row.notes]);
const ledgerBalances = (db = sqlite) => assert.deepEqual(db.prepare("SELECT journal_entry_id FROM journal_lines GROUP BY journal_entry_id HAVING SUM(debit_minor) <> SUM(credit_minor)").all(), []);

test("customers: read, defaulted and logged as the form does; the preview saves nothing", () => {
  const text = [
    "Customer Name;E-mail;Phone;TRN;Address;Emirate;Country;Payment terms;Credit limit;Status;Colour",
    "Al Noor Trading;info@alnoor.ae;'+971 4 555 0101;100-2345-6780-0003;\"Office 5\nBusiness Bay\";dubai;U.A.E.;Net 30;AED 50,000.00;Active;red",
    "",
    "=HYPERLINK(\"x\");;;;;;;;;;",
    "Acme GmbH;;;DE123456789;;Bayern;germany;due on receipt;;inactive;",
  ].join("\r\n");
  const logs = count("activity_logs");
  const preview = run("customers", text, { commit: false });
  assert.deepEqual([preview.added, preview.skipped, preview.problems, preview.imported], [3, 0, 0, false]);
  assert.deepEqual([count("customers"), count("activity_logs")], [0, logs]);

  assert.equal(run("customers", text).imported, true);
  const rows = sqlite.prepare("SELECT name, email, phone, trn, address_line_1 AS address, country_subdivision AS region, country_code AS country, payment_terms_days AS days, credit_limit_minor AS credit, is_active AS active, einvoice_delivery AS delivery FROM customers ORDER BY name").all();
  assert.deepEqual(rows, [
    { name: '=HYPERLINK("x")', email: null, phone: null, trn: null, address: null, region: null, country: "AE", days: 0, credit: null, active: 1, delivery: "network" },
    { name: "Acme GmbH", email: null, phone: null, trn: "DE123456789", address: null, region: "Bayern", country: "DE", days: 0, credit: null, active: 0, delivery: "not_on_einvoicing" },
    { name: "Al Noor Trading", email: "info@alnoor.ae", phone: "+971 4 555 0101", trn: "100234567800003", address: "Office 5, Business Bay", region: "dubai", country: "AE", days: 30, credit: 5_000_000, active: 1, delivery: "network" },
  ]);
  const log = sqlite.prepare("SELECT action, entity_type AS type, summary FROM activity_logs ORDER BY rowid DESC LIMIT 4").all() as { action: string; type: string; summary: string }[];
  assert.deepEqual(log[0], { action: "imported", type: "customer", summary: "Imported 3 customers from list.csv" });
  assert.equal(log.filter((entry) => entry.action === "created").length, 3);
});

test("customers: names already in use or twice in the file are skipped, never updated", () => {
  const before = sqlite.prepare("SELECT * FROM customers WHERE name = 'Al Noor Trading'").get();
  const result = run("customers", "Name,Email\nAL  NOOR trading,new@x.ae\nFresh One,a@x.ae\nfresh one,b@x.ae\n");
  assert.deepEqual(notes(result), [[2, "skip", "Customer name is already in your customers"], [3, "add"], [4, "skip", "Same customer name as row 3"]]);
  assert.deepEqual(sqlite.prepare("SELECT * FROM customers WHERE name = 'Al Noor Trading'").get(), before);
  assert.equal(sqlite.prepare("SELECT email FROM customers WHERE name = 'Fresh One'").pluck().get(), "a@x.ae");
  // The same file again adds nothing, and is not logged as an import.
  const logs = count("activity_logs");
  const again = run("customers", "Name\nFresh One\n");
  assert.deepEqual([again.added, again.skipped, again.imported, count("activity_logs")], [0, 1, false, logs]);
});

test("customers: every problem is listed by row in plain words, and one bad row keeps all out", () => {
  const before = count("customers");
  const result = run("customers", [
    "Name,Email,Phone,TRN,Country,Emirate,Payment terms",
    "Good Co,,,,,,",
    ",x@y.ae,,,,,",
    "Bad Co,not-an-email,9.7150E+11,1.00235E+14,Atlantis,,soon",
    `${"N".repeat(161)},,,12345,,Dubay,400`,
  ].join("\n"));
  assert.deepEqual([result.added, result.problems, result.imported], [1, 3, false]);
  assert.equal(count("customers"), before);
  const [, blank, bad, long] = result.rows.map((row) => row.notes);
  assert.deepEqual(blank, ["Customer name: Enter a customer name"]);
  assert.match(bad.join("\n"), /Phone “9.7150E\+11”: Excel shortened this number[\s\S]*TRN “1.00235E\+14”: Excel shortened[\s\S]*Country “Atlantis”: No country has this name or code[\s\S]*Payment terms \(days\) “soon”: Enter a number of days[\s\S]*Email “not-an-email”: Enter a valid email/);
  assert.equal(bad.length, 5);
  assert.deepEqual(long.map((note) => note.replace(/“.*”/, "“”")), [
    "Customer name “”: Use at most 160 characters", "Payment terms (days) “”: Use 365 or less",
    "TRN “”: UAE TRN must be exactly 15 numeric digits starting with 1", "Emirate or region “”: Choose an emirate",
  ]);
});

test("suppliers: vendor headings, notes with line breaks and a Windows-1252 file", () => {
  const text = 'Vendor Name,Notes,Tax Registration Number\nCafé Supplies,"Pays late\nCall first",\n';
  const latin1 = Uint8Array.from(text, (char) => char.charCodeAt(0));
  const mapping = inspectImportFile(b, owner, "suppliers", latin1).mapping;
  assert.equal(importCsv(b, owner, "suppliers", latin1, { mapping, commit: true }).imported, true);
  assert.deepEqual(sqlite.prepare("SELECT name, notes, trn, country_code AS country FROM suppliers").all(), [{ name: "Café Supplies", notes: "Pays late\nCall first", trn: null, country: "AE" }]);
});

test("items: units and accounts by name, the form's defaults, and opening stock posted", () => {
  const income = sqlite.prepare("SELECT id, name FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> (SELECT default_sales_account_id FROM business_accounting_settings) LIMIT 1").get() as { id: string; name: string };
  const defaults = sqlite.prepare("SELECT default_sales_account_id AS sales, default_cost_of_sales_account_id AS cost FROM business_accounting_settings").get();
  const unit = sqlite.prepare("SELECT id, code, name FROM units_of_measure WHERE is_active = 1 AND code <> 'pcs' LIMIT 1").get() as { id: string; code: string; name: string };
  const result = run("inventory_items", [
    "Item code,Item name,Unit,Type,HS code,Sales price,Income account,Opening stock,Unit cost,Opening stock date",
    `V-1,Valve,${unit.name.toUpperCase()},Goods,8481.80,"AED 1,250.00",${income.name.toLowerCase()},"1,000.5000",10.25,15/01/2026`,
    "V-2,Pump,,,,,,0,99,",
    "V-3,Repair,,services,,20,,,,",
  ].join("\n"));
  assert.deepEqual(notes(result), [[2, "add"], [3, "add"], [4, "add"]]);
  const items = sqlite.prepare("SELECT sku, unit_id AS unit, item_type AS type, hs_code AS hs, sales_price_minor AS price, sales_account_id AS sales, cost_of_sales_account_id AS cost FROM inventory_items ORDER BY sku").all() as Record<string, unknown>[];
  assert.deepEqual(items[0], { sku: "V-1", unit: unit.id, type: "G", hs: "848180", price: 125_000, sales: income.id, cost: (defaults as { cost: string }).cost });
  assert.equal(items[1].sales, (defaults as { sales: string }).sales);
  assert.equal(sqlite.prepare("SELECT code FROM units_of_measure WHERE id = ?").pluck().get(items[1].unit), "pcs");
  assert.equal(items[2].type, "S");
  // 1,000.5 × 10.25 = 10,255.125, rounded once.
  assert.deepEqual(sqlite.prepare("SELECT date, quantity_delta_micros AS quantity, value_delta_minor AS value FROM inventory_movements").all(), [{ date: "2026-01-15", quantity: 10_005_000, value: 1_025_513 }]);
  ledgerBalances();
});

test("items: SKU or name in use skips; unknown units and accounts, bad quantities and prices are problems", () => {
  const before = [count("inventory_items"), count("stock_adjustments"), count("journal_entries")];
  const next = () => sqlite.prepare("SELECT stock_adjustment_next_number FROM business_accounting_settings").pluck().get();
  const number = next();
  const result = run("inventory_items", [
    "SKU,Name,Unit,Sales price,Sales account,Opening quantity,Opening unit cost,Opening date",
    "v-1,Something else,,,,,,",
    ",VAL VE,,,,,,",
    "N-1,New,,,,5,2,",
    "n-1,Newer,,,,,,",
    "N-2,Box,crate-x,12.345,Nowhere,,,",
    "N-3,Short,,\"1.234,50\",,-3,2,31/02/2026",
    "N-4,No cost,,,,5,,",
  ].join("\n"));
  assert.deepEqual(notes(result).slice(0, 4), [[2, "skip", "SKU is already in your items"], [3, "skip", "Item name is already in your items"], [4, "add"], [5, "skip", "Same SKU as row 4"]]);
  assert.deepEqual(result.rows[4].notes, ["Unit “crate-x”: No active unit has this code or name", "Sales account “Nowhere”: No active income account has this name", "Sales price “12.345”: Enter an amount with up to 2 decimals"]);
  assert.deepEqual(result.rows[5].notes, ["Sales price “1.234,50”: Enter an amount in AED, such as 1234.50", "Opening date “31/02/2026”: Enter a date as DD/MM/YYYY or YYYY-MM-DD", "Opening quantity “-3”: Enter a quantity with up to 4 decimals"]);
  assert.deepEqual(result.rows[6].notes, ["Opening unit cost: Enter a unit cost greater than zero"]);
  // The good row's stock adjustment, its number and its journal went with it.
  assert.deepEqual([count("inventory_items"), count("stock_adjustments"), count("journal_entries"), next()], [...before, number]);
});

const balance = (name: string, business = b) => {
  const { debitMinor, creditMinor } = getOpeningBalances(business, owner).accounts.find((account) => account.name === name)!;
  return debitMinor - creditMinor;
};
const byType = (type: string, skip = "") => sqlite.prepare("SELECT name FROM accounts WHERE type = ? AND is_active = 1 AND subtype NOT IN ('accounts_receivable','accounts_payable') AND id NOT IN (SELECT default_inventory_asset_account_id FROM business_accounting_settings) AND id <> 'acct-opening-balance-equity' AND name <> ? ORDER BY sort_order, name").pluck().all(type, skip) as string[];
const [cash, bank] = byType("asset");
const [loan] = byType("liability");
const [capital] = byType("equity");

test("opening balances: a trial balance, its difference in Opening Balance Equity", () => {
  const text = `Account,Debit,Credit\n${cash.toUpperCase()},"1,000.00",\n${loan},,(0)\n${capital},0.00,"AED 900.50"\nTotal,1000,900.50\n`;
  const preview = run("opening_balances", text, { commit: false });
  assert.deepEqual(preview.rows.map((row) => [row.result, ...row.notes]), [["add"], ["skip", "No amount"], ["add"], ["skip", "A total, not an account"]]);
  assert.match(preview.note!, /Debits are .*99\.50 more\. The difference goes to Opening Balance Equity\./);
  assert.equal(balance(cash), 0, "a preview saves nothing");
  assert.equal(run("opening_balances", text).imported, true);
  assert.deepEqual([balance(cash), balance(capital), balance("Opening Balance Equity")], [100_000, -90_050, -9_950]);
  assert.equal(getOpeningBalances(b, owner).openingDate, "2026-01-01");
  ledgerBalances();
});

test("opening balances: a second file adds accounts, keeps those entered and takes signed amounts", () => {
  const result = run("opening_balances", `Ledger,Balance\n${cash},5\n${bank},"1,500.25"\n${loan},(300)\nOpening Balance Equity,-1200.25\n`);
  assert.deepEqual(result.rows.map((row) => [row.result, ...row.notes]), [["skip", "Already has an opening balance"], ["add"], ["add"], ["skip", "Already has an opening balance"]]);
  assert.equal(result.imported, true);
  assert.deepEqual([balance(cash), balance(bank), balance(loan)], [100_000, 150_025, -30_000]);
  assert.equal(getOpeningBalances(b, owner).differenceMinor, 0, "the equity side covers all of it");
  assert.equal(count("journal_entries WHERE source_type = 'opening_balance'"), 1);
  ledgerBalances();
});

test("opening balances: the page's rules are listed by row", () => {
  const other = newBusiness("Balances Rules LLC");
  const db = getBusinessDb(other, owner).sqlite;
  const name = (sql: string) => db.prepare(`SELECT name FROM accounts WHERE ${sql} LIMIT 1`).pluck().get() as string;
  const inventory = name("id = (SELECT default_inventory_asset_account_id FROM business_accounting_settings)");
  // Stock entered on an item: its account would count twice.
  assert.equal(run("inventory_items", "Name,Opening quantity,Unit cost\nBolt,10,1\n", { business: other }).imported, true);
  const result = run("opening_balances", [
    "Account,Debit,Credit",
    `${name("subtype = 'accounts_receivable'")},100,`, `${name("subtype = 'accounts_payable'")},,100`, `${inventory},50,`, `${name("type = 'income'")},,10`,
    `Mystery,10,`, `${cash},10,`, `${cash},20,`, `${bank},5,5`, `${loan},-5,`, `${capital},ten,`, ",5,",
  ].join("\n"), { business: other });
  const expected = [/Accounts receivable cannot take an opening balance/, /Accounts payable cannot take/, /already has opening stock, entered on the items/, /Income and expense accounts have no opening balance/, /Account “Mystery”: No active account has this name/, null, /is also on row 7/, /a debit or a credit, not both/, /non-negative/, /Debit “ten”: Enter an amount in AED/, /Account: Enter an account/];
  result.rows.forEach((row, index) => {
    if (expected[index]) assert.match(row.notes.join(), expected[index]!, `row ${row.row}`);
    else assert.equal(row.result, "add");
  });
  assert.equal(result.imported, false);
  assert.equal(result.note, undefined);
  assert.equal(db.prepare("SELECT COUNT(*) FROM journal_entries WHERE source_type = 'opening_balance'").pluck().get(), 0);
  assert.throws(() => run("opening_balances", `Account,Debit\n${cash},5`, { business: other, date: "31/12/2025" }), /Choose the opening balances date/);
  setFinancialLockDate(other, owner, "2026-01-31");
  assert.throws(() => run("opening_balances", `Account,Debit\n${cash},5`, { business: other }), /financial period on or before 31 Jan 2026 is closed/);
  // And the other way round: opening stock on an account the balances page has.
  const third = newBusiness("Balances First LLC");
  assert.equal(run("opening_balances", `Account,Debit\n${inventory},5`, { business: third }).imported, true);
  assert.match(run("inventory_items", "Name,Opening quantity,Unit cost\nBolt,10,1\n", { business: third }).rows[0].notes.join(), /would count twice/);
});

test("opening balances: hand-entered equity and the difference read back as one amount", () => {
  const other = newBusiness("Equity LLC");
  const id = (name: string) => getOpeningBalances(other, owner).accounts.find((account) => account.name === name)!.accountId;
  const lines = [{ accountId: id(cash), debitMinor: 1000, creditMinor: 0 }];
  saveOpeningBalances(other, owner, "2026-01-01", lines);
  saveOpeningBalances(other, owner, "2026-01-01", [{ ...lines[0], debitMinor: 1500 }, { accountId: "acct-opening-balance-equity", debitMinor: 0, creditMinor: 1000 }]);
  assert.equal(balance("Opening Balance Equity", other), -1500);
  assert.equal(getOpeningBalances(other, owner).differenceMinor, 0);
});

test("another currency: its decimals and its code", () => {
  const kuwait = newBusiness("Dinar LLC", "KWD");
  assert.equal(run("opening_balances", `Account,Debit\n${cash},"KWD 1,000.125"`, { business: kuwait }).imported, true);
  assert.equal(balance(cash, kuwait), 1_000_125);
  assert.match(run("customers", "Name,Credit limit\nA Co,AED 5", { business: kuwait }).rows[0].notes[0], /Enter an amount in KWD/);
});

test("files that can't be read, and columns that can't be used", () => {
  const inspect = (content: Uint8Array | string) => () => inspectImportFile(b, owner, "customers", typeof content === "string" ? bytes(content) : content);
  assert.throws(inspect(""), /The file is empty/);
  assert.throws(inspect("Name,Email\n\n"), /headings but no rows/);
  assert.throws(inspect(new Uint8Array([0x50, 0x4b, 3, 4])), /Excel workbook/);
  assert.throws(inspect("a\0b\n1"), /not a CSV/);
  assert.throws(inspect(new Uint8Array(5 * 1024 * 1024 + 1).fill(97)), /5 MB/);
  assert.throws(inspect(`Name\n${"x\n".repeat(2001)}`), /up to 2,000 rows. This one has 2,001/);
  const go = (mapping: Record<string, number>) => () => importCsv(b, owner, "customers", bytes("Name,Email\nZed,z@z.ae"), { mapping, commit: true });
  assert.throws(go({ email: 1 }), /Choose the Customer name column/);
  assert.throws(go({ name: 0, email: 0 }), /used once/);
  assert.throws(go({ name: 7 }), /not in the file/);
  assert.throws(() => importCsv(b, owner, "opening_balances", bytes("Account\nCash"), { mapping: { account: 0 }, date: "2026-01-01" }), /Debit and Credit columns/);
  assert.deepEqual(matchHeadings("customers", ["", "", "Name"]), { name: 2 }, "empty and repeated headings are allowed");
});

test("2,000 rows, with opening stock, go in at once and without keeping the server busy for long", () => {
  const big = newBusiness("Large LLC");
  const db = getBusinessDb(big, owner).sqlite;
  const text = `SKU,Name,Opening quantity,Unit cost\n${Array.from({ length: 2000 }, (_, index) => `L-${index},Large ${index},3,0.33`).join("\n")}`;
  const started = performance.now();
  assert.equal(run("inventory_items", text, { business: big }).imported, true);
  const seconds = (performance.now() - started) / 1000;
  assert.ok(seconds < 30, `took ${seconds.toFixed(1)} s`);
  assert.deepEqual([count("inventory_items", db), db.prepare("SELECT SUM(value_delta_minor) FROM inventory_movements").pluck().get()], [2000, 2000 * 99]);
  ledgerBalances(db);
});

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let signedIn: string | null = null;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => (signedIn ? { user: { id: signedIn, status: "active" }, session: { id: "s", userId: signedIn } } : null);

async function post(user: string | null, type: string, file: string | Uint8Array, fields: Record<string, string> = {}, from = origin) {
  signedIn = user;
  const body = new FormData();
  body.set("file", new File([file as BlobPart], "upload.csv"));
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request(`${origin}/api`, { method: "POST", body, headers: { origin: from } });
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  const response = await workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, () => ImportRoute.POST(request, { params: Promise.resolve({ businessId: b, type }) })));
  return { status: response!.status, body: (await response!.json()) as Record<string, never> };
}

test("the route: columns, preview, import, and what it refuses", async () => {
  const file = "Name,Email\nRoute Co,r@x.ae";
  assert.deepEqual(await post(owner, "customers", file), { status: 200, body: { headings: ["Name", "Email"], mapping: { name: 0, email: 1 }, rowCount: 1 } });
  const mapping = JSON.stringify({ name: 0 });
  const customers = count("customers");
  assert.equal((await post(owner, "customers", file, { mapping })).body.imported, false);
  assert.equal(count("customers"), customers);
  assert.equal((await post(owner, "customers", file, { mapping, commit: "1" })).body.imported, true);
  assert.equal(count("customers"), customers + 1);
  assert.equal((await post(owner, "opening_balances", `Account,Debit\n${cash},1`)).body.date, "2026-01-01", "the date already entered");

  assert.equal((await post(null, "customers", file)).status, 401);
  assert.equal((await post(owner, "customers", file, { mapping, commit: "1" }, "https://elsewhere.example")).status, 403);
  assert.equal((await post(seeded.standard.id, "customers", file)).status, 403);
  assert.equal((await post(owner, "invoices", file)).status, 404);
  assert.equal((await post(owner, "customers", new Uint8Array(5 * 1024 * 1024 + 1))).status, 413);
  assert.deepEqual(await post(owner, "customers", file, { mapping: '{"name":-1}' }), { status: 400, body: { error: "Choose the columns again." } });
  assert.deepEqual(await post(owner, "customers", file, { mapping: "{}" }), { status: 422, body: { error: "Choose the Customer name column." } });
});

test("rights, read-only accounts and other businesses", async () => {
  const member = async (name: string, capabilities: Record<string, string[]>) => (await M.createAndAddBusinessUser(b, owner, { name, email: `${name}@import.test`, password: "password123", capabilities: capabilities as never })).userId;
  const viewer = await member("viewer", { sales: ["view"], purchases: ["view"], inventory: ["view"], settings: ["view"] });
  const seller = await member("seller", { sales: ["view", "create"] });
  const keeper = await member("keeper", { inventory: ["view", "create"] });
  const settings = await member("settings", { settings: ["view", "edit"] });
  const files: Record<ImportType, string> = { customers: "Name\nP Co", suppliers: "Name\nP Co", inventory_items: "Name\nP Item", employees: "Name\nP Employee", opening_balances: `Account,Debit\n${cash},5` };
  for (const type of Object.keys(files) as ImportType[]) {
    for (const user of [viewer, type === "customers" ? keeper : seller]) {
      assert.throws(() => inspectImportFile(b, user, type, bytes(files[type])), /PERMISSION_DENIED/, type);
      assert.throws(() => importCsv(b, user, type, bytes(files[type]), { mapping: matchHeadings(type, files[type].split("\n")[0].split(",")), date: "2026-01-01", commit: true }), /PERMISSION_DENIED/, type);
    }
  }
  assert.throws(() => run("opening_balances", files.opening_balances, { user: settings }), /PERMISSION_DENIED/, "it also needs the right to post");
  assert.equal(run("customers", files.customers, { user: seller }).imported, true);
  assert.equal(run("inventory_items", files.inventory_items, { user: keeper }).imported, true);
  assert.match(run("inventory_items", "Name,Opening quantity,Unit cost\nQ Item,1,1", { user: keeper }).rows[0].notes.join(), /right to post in Inventory/);

  // One business's records neither block nor reach another's.
  const other = newBusiness("Neighbour LLC");
  createCustomer(other, owner, { name: "Only Next Door", isActive: true });
  assert.equal(run("customers", "Name\nOnly Next Door").added, 1);
  assert.equal(count("customers", getBusinessDb(other, owner).sqlite), 1);
  assert.throws(() => run("customers", "Name\nIntruder", { business: other, user: seller }));

  const now = new Date();
  getSystemDb().insert(users).values({ id: "root-import", name: "Root", email: "root@import.test", emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active" }).run();
  getSystemDb().$client.prepare(`UPDATE "user" SET is_super_admin = 0 WHERE id = ?`).run(owner);
  T.setAccountReadOnly(owner, true, "root-import");
  for (const type of Object.keys(files) as ImportType[]) assert.throws(() => run(type, files[type]), /read.only/i, type);
  T.setAccountReadOnly(owner, false, "root-import");
});

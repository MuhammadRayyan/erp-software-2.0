import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Ctrl+K's record search (what it finds, in what order, and for whom), and the
// PDFs of the reports: the same figures as the page's services, on the
// business's letterhead, for people who may export reports.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-search-reports-")),
  BETTER_AUTH_SECRET: "search-and-reports-test-secret",
  NODE_ENV: "test",
});

(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { formatAmount, formatDate, getBusinessTodayIso } = await import("../../src/core/format");
const M = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { REPORT_PRINTS, REPORT_PDF_MAX_ROWS } = await import("../../src/modules/reports/report-prints");
const { getTrialBalance, getGeneralLedger, getLedgerOpenings } = await import("../../src/modules/reports/report-service");
const { getReceivablesAging } = await import("../../src/modules/reports/aging-service");
const { getCashFlowForecast } = await import("../../src/modules/reports/cash-flow-forecast-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createVatPeriod } = await import("../../src/modules/tax/vat-period-service");
const { getVatTransactionDetail, getVatWorkingPaper } = await import("../../src/modules/tax/vat-report-service");
const { renderReportPdf } = await import("../../src/modules/document-templates/template-registry");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const parts = await import("../../src/modules/document-templates/layout/parts");
const { updateLocalization } = await import("../../src/modules/business-profile/business-profile-service");
const Route = await import("../../src/app/api/businesses/[businessId]/reports/[report]/pdf/route");
const CsvRoute = await import("../../src/app/api/businesses/[businessId]/reports/[report]/csv/route");
const SearchRoute = await import("../../src/app/api/businesses/[businessId]/search/route");

const seeded = await seedDemoData();
const b = seeded.business.id;
const owner = seeded.admin.id;
const { sqlite } = getBusinessDb(b, owner);
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const member = async (name: string, capabilities: Record<string, string[]>) =>
  (await M.createAndAddBusinessUser(b, owner, { name, email: `${name}@search.test`, password: "password123", role: "standard", capabilities } as never)).userId;

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let actor = owner;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  ({ user: { id: actor, name: "x", email: "x@search.test", status: "active" }, session: { id: "s", userId: actor } });
function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  actor = userId;
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers({ origin }) } as never, fn));
}

const build = (key: keyof typeof REPORT_PRINTS, query: Record<string, string> = {}) => REPORT_PRINTS[key].build({ businessId: b, userId: owner, currency: "AED", query, day: (iso) => formatDate(iso).replaceAll(" ", "\u00a0") });
const odd = id(createCustomer(b, owner, { name: "50%_Off \\ Traders", email: "deal@odd.example", isActive: true } as never));

// ---------------------------------------------------------------- search

test("search finds records by name, number and reference: exact first, then what starts with it", () => {
  const invoice = sqlite.prepare("SELECT id, invoice_number AS number FROM sales_invoices WHERE document_status = 'posted' ORDER BY rowid LIMIT 1").get() as { id: string; number: string };
  const byNumber = searchBusiness(b, owner, ` ${invoice.number.toLowerCase()} `);
  assert.deepEqual([byNumber[0].kind, byNumber[0].label, byNumber[0].path], ["Sales invoice", invoice.number, `/sales/invoices/${invoice.id}`]);
  assert.match(byNumber[0].detail, / · \d\d \w+ \d{4} · AED/);
  const customer = sqlite.prepare("SELECT id, name FROM customers WHERE name LIKE 'ABC%'").get() as { id: string; name: string };
  assert.deepEqual(searchBusiness(b, owner, "abc tr").map((row) => [row.kind, row.path])[0], ["Customer", `/customers/${customer.id}`]);
  assert.ok(searchBusiness(b, owner, "DEMO-PAID").some((row) => row.kind === "Sales invoice"), "by reference");
  for (const kind of ["Purchase invoice", "Payment", "Receipt", "Item", "Journal entry"]) {
    const table = { "Purchase invoice": ["purchase_invoices", "internal_number"], Payment: ["supplier_payments", "payment_number"], Receipt: ["receipts", "receipt_number"], Item: ["inventory_items", "name"], "Journal entry": ["journal_entries", "entry_number"] }[kind]!;
    // Found by its number, whatever it is called.
    const record = sqlite.prepare(`SELECT id, ${table[1]} AS name FROM ${table[0]} WHERE ${table[1]} IS NOT NULL LIMIT 1`).get() as { id: string; name: string };
    assert.ok(searchBusiness(b, owner, record.name).some((row) => row.kind === kind && row.path.endsWith(`/${record.id}`)), `${kind} ${record.name}`);
  }
});

test("search treats wildcards as text, needs two characters, and is limited", () => {
  assert.deepEqual(searchBusiness(b, owner, "%_").map((row) => row.path), [`/customers/${odd}`]);
  assert.deepEqual(searchBusiness(b, owner, "50%_off \\").map((row) => row.path), [`/customers/${odd}`]);
  assert.deepEqual(searchBusiness(b, owner, "a"), []);
  assert.deepEqual(searchBusiness(b, owner, "'; DROP TABLE customers; --"), []);
  for (let index = 0; index < 8; index++) createCustomer(b, owner, { name: `Many ${index}`, isActive: true } as never);
  assert.equal(searchBusiness(b, owner, "Many").length, 5, "five of a kind");
  assert.ok(searchBusiness(b, owner, "00").length <= 25);
});

test("search shows each kind only to people who may view it", async () => {
  const buyer = await member("buyer", { purchases: ["view"] });
  const kinds = (userId: string, text: string) => new Set(searchBusiness(b, userId, text).map((row) => row.kind));
  assert.deepEqual([...kinds(buyer, "INV-")].filter((kind) => !["Purchase invoice", "Supplier", "Payment", "Purchase order", "Goods receipt", "Debit note", "Purchase quote", "Supplier pro forma"].includes(kind)), []);
  assert.equal(kinds(buyer, "ABC").has("Customer"), false);
  const nobody = await member("nobody", {});
  assert.deepEqual(searchBusiness(b, nobody, "00"), []);
  const search = (userId: string) => as(userId, () => SearchRoute.GET(new Request(`${origin}/api/businesses/${b}/search?q=ABC`), { params: Promise.resolve({ businessId: b }) }));
  assert.ok(((await (await search(owner))!.json()) as { results: unknown[] }).results.length > 0);
  assert.equal((await search("stranger"))!.status, 403);
});

test("an employee opens their own page, and records of the same name stay apart", () => {
  const columns = (sqlite.pragma("table_info(employees)") as { name: string; notnull: number; dflt_value: unknown; type: string }[]).filter((column) => column.notnull && column.dflt_value === null && !["id", "name", "code"].includes(column.name));
  for (const code of ["TWIN-1", "TWIN-2"]) {
    sqlite.prepare(`INSERT INTO employees (id, name, code${columns.map((column) => `, ${column.name}`).join("")}) VALUES (?, 'Twin Person', ?${columns.map((column) => (column.type.toUpperCase().includes("INT") ? ", 0" : `, '${today}'`)).join("")})`).run(`emp-${code}`, code);
  }
  const twins = searchBusiness(b, owner, "Twin Person");
  assert.deepEqual(twins.map((row) => [row.kind, row.path]).sort(), [["Employee", "/payroll/employees/emp-TWIN-1"], ["Employee", "/payroll/employees/emp-TWIN-2"]]);
  assert.equal(new Set(twins.map((row) => row.id)).size, 2);
});

test("amounts print with the decimals of their currency", () => {
  assert.deepEqual([formatAmount(1500, "VND"), formatAmount(1500, "TND"), formatAmount(1500, "INR"), formatAmount(1500, "INR", 0)], ["1,500", "1.500", "15.00", "1,500"]);
  // A currency the business set up itself, with four decimals.
  // No currency of the list has four decimals; one typed by hand before the list came can.
  sqlite.prepare("INSERT INTO currencies (code, name, minor_unit, is_base, is_active, created_at, updated_at) VALUES ('XTS', 'Test money', 4, 0, 1, '', '')").run();
  saveExchangeRate(b, owner, { currencyCode: "XTS", rateDate: today, rateToBase: "0.5", source: "Manual" });
  createInvoice(b, owner, { customerId: id(createCustomer(b, owner, { name: "Pays in XTS", isActive: true } as never)), invoiceDate: today, dueDate: today, currencyCode: "XTS", lines: [{ description: "Work", quantity: "1", unitPrice: "1234.5678", salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }] } as never, "post");
  const number = (sqlite.prepare("SELECT invoice_number AS number FROM sales_invoices WHERE currency_code = 'XTS'").get() as { number: string }).number;
  assert.match(searchBusiness(b, owner, number)[0].detail, /1,234\.5678/);
  const row = build("accounts-receivable").tables[1].rows.find((entry) => entry.cells[0] === number)!;
  assert.match(row.cells[4], /1,234\.5678/);
});

// ---------------------------------------------------------------- report PDFs

const period = createVatPeriod(b, owner, { periodReference: "Year", startDate: `${today.slice(0, 4)}-01-01`, endDate: `${today.slice(0, 4)}-12-31`, filingDueDate: `${Number(today.slice(0, 4)) + 1}-01-28`, notes: "" } as never);
const cell = (report: ReturnType<typeof build>, first: string, table = 0) => report.tables[table].rows.find((row) => row.cells[0] === first)?.cells;

test("every report builds rows as wide as its columns, with and without filters", () => {
  for (const key of Object.keys(REPORT_PRINTS) as (keyof typeof REPORT_PRINTS)[]) {
    for (const query of [{ periodId: period }, { periodId: period, dateFrom: "2026-01-01", dateTo: "2026-12-31", throughDate: today, compareMode: "last_4_quarters", basis: "cash", horizon: "90" }, { periodId: period, dateFrom: "not-a-date", compareMode: "prior_year", asOf: "2020-01-01" }]) {
      const report = build(key, query as never);
      assert.ok(report.title === report.title.toUpperCase() && report.tables.length > 0 || key === "bank-transactions", key);
      for (const table of report.tables) for (const row of table.rows) {
        assert.equal(row.cells.length, table.columns.length, `${key}: ${row.cells.join("|")}`);
        assert.ok(row.cells.every((value) => typeof value === "string" && !/undefined|NaN|null/.test(value)), `${key}: ${row.cells.join("|")}`);
      }
    }
  }
});

test("the printed figures are the reports' own", () => {
  const amount = (minor: number) => formatAmount(minor, "AED");
  const trial = getTrialBalance(b, owner, today);
  assert.deepEqual(cell(build("trial-balance"), "Total"), ["Total", "", amount(trial.debitMinor), amount(trial.creditMinor)]);
  const sheet = build("balance-sheet");
  assert.equal(cell(sheet, "Total assets")![1], cell(sheet, "Total liabilities & equity")![1]);
  // The profit of all time is on the balance sheet, apart for this year and the years before.
  const plain = (value?: string) => Number((value ?? "0").replaceAll(",", ""));
  assert.equal(plain(cell(build("profit-loss"), "Net profit / (loss)")![1]).toFixed(2), (plain(cell(sheet, "Profit this year")?.[1]) + plain(cell(sheet, "Profit of earlier years")?.[1])).toFixed(2));
  const aging = getReceivablesAging(b, owner, today);
  const receivable = build("accounts-receivable");
  assert.equal(cell(receivable, "Total", 1)![5], amount(aging.tieOut.subledgerMinor));
  assert.equal(receivable.tables[0].rows[0].cells.at(-1), amount(aging.tieOut.subledgerMinor));
  assert.equal(cell(build("vat-return", { periodId: period }), "14")![3], amount(getVatWorkingPaper(b, owner, period).vat201.box14PayableMinor));

  // The ledger, account by account: brought forward + entries = the closing balance, no line lost.
  const query = { dateFrom: today };
  const ledger = build("general-ledger", query).tables[0].rows;
  const rows = getGeneralLedger(b, owner, query);
  assert.equal(ledger.filter((row) => !row.kind && row.cells[6]).length, rows.length);
  const closings = new Map([...getLedgerOpenings(b, owner, query)].filter(([, balance]) => balance));
  assert.ok([...closings.keys()].some((account) => !rows.some((row) => row.account_id === account)), "an account that only carries a balance");
  for (const row of rows) closings.set(row.account_id, row.balanceMinor);
  assert.deepEqual(ledger.filter((row) => row.kind === "total").map((row) => row.cells[5]).sort(), [...closings.values()].map(amount).sort());
  assert.throws(() => build("vat-return"), /not found/);
});

test("the cash forecast lists the documents its totals count", () => {
  const later = new Date(Date.parse(today) + 45 * 86_400_000).toISOString().slice(0, 10);
  createInvoice(b, owner, { customerId: odd, invoiceDate: today, dueDate: later, lines: [{ description: "Later", quantity: "1", unitPrice: "777", salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }] } as never, "post");
  for (const horizon of ["30", "60"] as const) {
    const { summary } = getCashFlowForecast(b, owner, { horizonDays: Number(horizon) as 30 | 60 });
    const print = build("cash-flow-forecast", { horizon });
    const listed = (title: string) => print.tables.find((table) => table.title === title)?.rows.at(-1)!.cells[3];
    assert.equal(listed("Money in"), formatAmount(summary.totalInflowsMinor, "AED"), horizon);
    if (summary.totalOutflowsMinor) assert.equal(listed("Money out"), formatAmount(summary.totalOutflowsMinor, "AED"), horizon);
    assert.equal(print.tables.some((table) => table.rows.some((row) => row.cells.includes("777.00") && row.cells[0].startsWith("50%"))), horizon === "60");
  }
});

test("filters: a blank date is no date, and the VAT header names every filter in use", () => {
  const all = getVatTransactionDetail(b, owner, {});
  assert.ok(all.length > 0);
  assert.equal(getVatTransactionDetail(b, owner, { dateFrom: "", dateTo: "" }).length, all.length);
  assert.equal(getVatTransactionDetail(b, owner, { dateFrom: "nonsense" }).length, all.length);
  const { details } = build("vat-transactions", { sourceType: "sales_invoice", bucket: "standard_sales", dateFrom: "" });
  const named = Object.fromEntries(details.map((detail) => [detail.label, detail.value]));
  assert.deepEqual([named["Period"], named["Document type"], named["Return line"]], ["All dates", "Sales invoice", "Standard-rated supplies"]);
  assert.equal(build("trial-balance", { throughDate: "" }).details[0].value?.replaceAll("\u00a0", " "), build("trial-balance", { throughDate: today }).details[0].value?.replaceAll("\u00a0", " "));
});

test("ageing shows the check against the ledger, and the bank report what is reconciled", () => {
  const { tieOut } = getReceivablesAging(b, owner, today);
  const check = build("accounts-receivable").tables.at(-1)!;
  assert.equal(check.title, "Check against the ledger");
  assert.deepEqual(check.rows.map((row) => row.cells[1]), [tieOut.subledgerMinor, ...tieOut.revaluations.map((run) => run.amountMinor), tieOut.glMinor, tieOut.differenceMinor].map((minor) => formatAmount(minor, "AED")));
  const bank = build("bank-transactions");
  assert.ok(bank.tables.length > 0);
  const column = bank.tables[0].columns.findIndex((entry) => entry.label === "Bank statement");
  assert.ok(column > 0);
  assert.ok(bank.tables.every((table) => table.rows.every((row) => row.kind || ["", "Reconciled", "Matched", "Not on the statement yet"].includes(row.cells[column]))));
});

test("a report prints on the letterhead whatever the template hides, escaped, and nothing of a document", async () => {
  createInvoice(b, owner, { customerId: id(createCustomer(b, owner, { name: "<img src=x onerror=1>", isActive: true } as never)), invoiceDate: today, dueDate: today, lines: [{ description: "Work", quantity: "1", unitPrice: "10", salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }] } as never, "post");
  const report = build("accounts-receivable");
  const data = { companyName: "Biz", invoiceTitle: report.title, invoiceNumber: "", invoiceDate: "", references: [{ label: "As at", value: "today" }], customerName: "", lines: [], subtotal: "", tax: "", total: "", report: { tables: report.tables } };
  const variant = { title: report.title, partyLabel: "CUSTOMER", totalLabel: "Total", showDueDate: false, showBuyerTrn: false, showTax: false, showBank: false, showLineDetails: false };
  const { defaultSettings } = await import("../../src/modules/document-templates/template-settings");
  for (const preset of parts.PAGE_PRESETS) {
    const settings = { ...defaultSettings, ...preset.look, templateType: "layout" as const, watermarkText: "COPY" };
    const html = renderLayoutDocument(parts.expandPage(parts.presetPage(preset.key)), { data, variant, settings });
    const body = html.slice(html.indexOf("<body"));
    for (const expected of ["ACCOUNTS RECEIVABLE", "As at", "&lt;img src=x onerror=1&gt;", "Unused credits"]) assert.ok(body.includes(expected), `${preset.key}: ${expected}`);
    for (const absent of ["<img src=x", "CUSTOMER<", "Authorized Signatory", "Thank you", "COPY", "For customer"]) assert.ok(!body.includes(absent), `${preset.key}: ${absent}`);
  }
  const bare = renderLayoutDocument({ content: [] }, { data, variant, settings: defaultSettings });
  for (const expected of ["ACCOUNTS RECEIVABLE", "As at", "Unused credits"]) assert.ok(bare.includes(expected), `an empty page: ${expected}`);
  assert.equal((await renderReportPdf(b, owner, "Biz", report)).subarray(0, 4).toString(), "%PDF");
});

test("the PDF address: filters, who may use it, unknown reports, and reports too long to print", async () => {
  const pdf = (userId: string, report: string, query = "") => as(userId, () => Route.GET(new Request(`${origin}/api/businesses/${b}/reports/${report}/pdf${query}`), { params: Promise.resolve({ businessId: b, report }) }));
  const response = (await pdf(owner, "profit-loss", "?dateFrom=2026-01-01&compareMode=prior_year"))!;
  assert.deepEqual([response.status, response.headers.get("content-type")], [200, "application/pdf"]);
  assert.match(response.headers.get("content-disposition")!, /profit-loss-\d{4}-\d\d-\d\d\.pdf/);
  assert.equal((await pdf(owner, "nothing"))!.status, 404);
  assert.equal((await pdf(owner, "constructor"))!.status, 404);
  assert.equal((await pdf(owner, "vat-return"))!.status, 404);
  const viewer = await member("viewer", { reports: ["view"] });
  assert.equal((await pdf(viewer, "profit-loss"))!.status, 403, "export is a right of its own");
  const exporter = await member("exporter", { reports: ["view", "export"] });
  assert.equal((await pdf(exporter, "trial-balance"))!.status, 200);
  assert.equal((await pdf(exporter, "stock-on-hand"))!.status, 403, "needs Inventory too");
  assert.equal((await pdf(exporter, "bank-transactions"))!.status, 403, "needs Banking too");

  const original = REPORT_PRINTS["trial-balance"].build;
  const written: string[] = [];
  REPORT_PRINTS["trial-balance"].build = (context) => { written.push(context.day("2026-01-05")); return original(context); };
  updateLocalization(b, owner, { dateFormat: "DD/MM/YYYY", financialYearStartMonth: 1 });
  await pdf(owner, "trial-balance");
  await as(owner, () => CsvRoute.GET(new Request(`${origin}/api/businesses/${b}/reports/trial-balance/csv`), { params: Promise.resolve({ businessId: b, report: "trial-balance" }) }));
  assert.deepEqual(written, ["05/01/2026", "05\u00a0Jan\u00a02026"], "the PDF in the business's format, the CSV in one no spreadsheet misreads");
  REPORT_PRINTS["trial-balance"].build = () => ({ title: "X", details: [], tables: [{ columns: [{ label: "A" }], rows: Array.from({ length: REPORT_PDF_MAX_ROWS + 1 }, () => ({ cells: ["x"] })) }] });
  const long = (await pdf(owner, "trial-balance"))!;
  REPORT_PRINTS["trial-balance"].build = original;
  assert.equal(long.status, 422);
  assert.match(await long.text(), /2,001 lines, too many for a PDF/);
});

test("a report's CSV has the same tables, with amounts a spreadsheet can add up", async () => {
  const csv = async (userId: string, report: string, query = "") => as(userId, () => CsvRoute.GET(new Request(`${origin}/api/businesses/${b}/reports/${report}/csv${query}`), { params: Promise.resolve({ businessId: b, report }) }));
  const response = (await csv(owner, "trial-balance"))!;
  assert.match(response.headers.get("content-disposition")!, /attachment; filename="trial-balance-\d{4}-\d\d-\d\d\.csv"/);
  // Read as bytes: text() drops the mark that tells Excel the file is UTF-8.
  const text = Buffer.from(await response.arrayBuffer()).toString("utf8");
  assert.ok(text.startsWith("\uFEFFTrial balance\r\n"));
  const total = getTrialBalance(b, owner, today);
  assert.ok(text.endsWith(`Total,,${(total.debitMinor / 100).toFixed(2)},${(total.creditMinor / 100).toFixed(2)}`), text.slice(-80));
  assert.ok(!text.includes("–"), "a zero is an empty cell");
  // A name that looks like a formula stays text, a negative amount a number.
  createInvoice(b, owner, { customerId: id(createCustomer(b, owner, { name: "=1+1", isActive: true } as never)), invoiceDate: today, dueDate: today, lines: [{ description: "Work", quantity: "1", unitPrice: "1234.5", salesAccountId: "acct-sales-4000", taxCodeId: "tax-out-of-scope" }] } as never, "post");
  const aging = Buffer.from(await (await csv(owner, "accounts-receivable"))!.arrayBuffer()).toString("utf8");
  assert.match(aging, /'=1\+1,,,,,1234\.50/);
  for (const key of Object.keys(REPORT_PRINTS)) assert.equal((await csv(owner, key, `?periodId=${period}`))!.status, 200, key);
  // A currency stays in front of its number, a percentage is a number, a name is never touched.
  const { reportCsv } = await import("../../src/modules/reports/report-export");
  const cells = (...values: string[]) => reportCsv({ title: "X", details: [], tables: [{ columns: [{ label: "Name" }, ...values.map(() => ({ label: "N", right: true }))], rows: [{ cells: ["-1,5%", ...values] }] }] }).split("\r\n").at(-1);
  assert.equal(cells("-USD\u00a01,234.56", "+12.5%", "-3%", "–", "1,000 pcs", "BHD 1.250"), `"'-1,5%",USD -1234.56,12.5,-3,,"1,000 pcs",BHD 1.250`);
  const reader = await member("csvreader", { reports: ["view"] });
  assert.equal((await csv(reader, "trial-balance"))!.status, 403);
  assert.equal((await csv(owner, "nothing"))!.status, 404);
});

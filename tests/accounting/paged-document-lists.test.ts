import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Quotes, orders, pro formas, notes, stock documents and the journal are
// filtered, sorted, totalled and paged by the server (2026-12-23). The lists
// used to load every row and do this in the browser: what those rules gave is
// worked out here from all rows and compared with each page.

// The CSV action reads the session through next/headers (as document-attachments does).
Object.assign(process.env, { BETTER_AUTH_SECRET: "paged-document-lists-secret-0123456789-0123456789" });
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { exportDocumentListAction } = await import("../../src/modules/documents/lists/document-list-actions");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const M = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const cn = await import("../../src/modules/sales-credit-notes/credit-note-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const deb = await import("../../src/modules/debit-notes/debit-note-service");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { savePurchaseProforma } = await import("../../src/modules/purchase-proformas/proforma-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveMonth } = await import("../support/payroll-month");
const { listUnpaidPayslips, saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { getOrderInvoicing, listOrderInvoicing, SALES_ORDER_SIDE } = await import("../../src/modules/documents/engine/order-invoicing");
const { DOCUMENT_LISTS, listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { loadDocumentListParams } = await import("../../src/lib/list-query-params");
type Kind = keyof typeof DOCUMENT_LISTS;

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const day = (n: number) => `2026-10-${String(n).padStart(2, "0")}`;
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");

const plain = idOf(createCustomer(b, u, { name: "Paged Customer", isActive: true }));
const odd = idOf(createCustomer(b, u, { name: "50%_off \\ Trading شركة", isActive: true }));
const lower = idOf(createCustomer(b, u, { name: "aardvark llc", isActive: true }));
const supplierId = idOf(createSupplier(b, u, { name: "Paged Supplier" } as never));
const project = idOf(createProject(b, u, { code: "PGD", name: "Paged tower", status: "active", customerId: "", customerIds: [plain] } as never));
const line = (price = "100", extra: object = {}) => ({ itemId: "", description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope", projectId: "", ...extra });
const quote = (customerId: string, n: number, price: string, intent: "draft" | "issue" = "draft", extra: object = {}) =>
  idOf(sq.saveSalesQuote(b, u, { customerId, date: day(n), expiryDate: "", lines: [line(price)], ...extra } as never, intent));
const order = (price: string, intent: "draft" | "issue" = "issue", extra: object = {}) =>
  idOf(so.saveSalesOrder(b, u, { customerId: plain, date: day(5), lines: [line(price)], ...extra } as never, intent));
const invoice = (price: string, extra: object = {}) =>
  idOf(si.createInvoice(b, u, { customerId: plain, invoiceDate: day(6), dueDate: day(6), currencyCode: "AED", lines: [{ ...line(price), salesAccountId: income }], ...extra } as never, "post"));

// 60 quotes, so more than one page; many share a date and an amount.
for (let n = 0; n < 60; n += 1) quote([plain, odd, lower][n % 3]!, (n % 9) + 1, String(100 + (n % 5)));
const projectQuote = quote(plain, 3, "70", "draft", { lines: [line("70", { projectId: project })] });
const cancelled = quote(plain, 4, "5000", "issue");
sq.cancelSalesQuote(b, u, cancelled);
const first = quote(plain, 5, "300", "issue");
const revision = sq.createSalesQuoteRevision(b, u, first);

const open = order("1000");
const part = order("1000");
invoice("400", { salesOrderId: part });
const done = order("500");
invoice("500", { salesOrderId: done });
order("250", "draft");
so.cancelSalesOrder(b, u, order("9999"));
idOf(spf.saveSalesProforma(b, u, { customerId: plain, date: day(7), lines: [line("800")], requestMode: "percentage", requestValue: "50", salesOrderId: open } as never, "issue"));
const credited = invoice("600", { lines: [{ ...line("600", { projectId: project }), salesAccountId: income }] });
const creditNote = (intent: "draft" | "post") => idOf(cn.saveCreditNote(b, u, { customerId: plain, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: credited, date: day(8), reason: "Returned", lines: [{ ...line("50", { projectId: project }), salesAccountId: income }] } as never, intent));
const voided = creditNote("post");
cn.voidCreditNote(b, u, voided);
creditNote("draft");
idOf(pq.savePurchaseQuote(b, u, { supplierId, date: day(2), lines: [line("90")] } as never, "draft"));
idOf(savePurchaseProforma(b, u, { supplierId, date: day(2), lines: [line("90")] } as never, "draft"));
const billed = idOf(po.savePurchaseOrder(b, u, { supplierId, date: day(2), lines: [line("90")] } as never, "issue"));
const bill = idOf(pi.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "PG-1", invoiceDate: day(3), dueDate: day(3), currencyCode: "AED", purchaseOrderId: billed, lines: [{ ...line("90"), expenseAccountId: expense }] } as never, "post"));
idOf(deb.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: bill, date: day(4), reference: "RMA-7", lines: [{ ...line("20"), expenseAccountId: expense }] } as never, "post"));
const note = idOf(saveDeliveryNote(b, u, { customerId: plain, salesOrderId: open, date: day(9), updatesStock: false, lines: [{ itemId: "", description: "Goods", quantity: "2.5", projectId: "" }] } as never, "post"));
idOf(saveGoodsReceipt(b, u, { supplierId, purchaseOrderId: billed, date: day(9), updatesStock: false, lines: [{ itemId: "", description: "Goods", quantity: "3", unitCost: "0.00", projectId: "" }] } as never, "draft"));
const draftJournal = saveManualJournal(b, u, { date: day(9), narration: "Paged 100% draft", lines: [{ accountId: expense, debit: "12.34" }, { accountId: "acct-equity-3000", credit: "12.34" }] }, "draft");

// 30 employees of whom many earn the same: more than one page of payslips and advances, and payments with one or more employees.
const bankAccountId = pluck<string>("SELECT id FROM bank_accounts WHERE is_active = 1 AND currency_code = 'AED' LIMIT 1");
const staff = Array.from({ length: 30 }, (_, n) => saveEmployee(b, u, { name: `Worker ${String(n % 20).padStart(2, "0")}`, payMethod: n % 2 ? "wps" : "cash", joiningDate: "2024-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 200_000 + (n % 4) * 10_000 }] } as never));
staff.forEach((employeeId, n) => saveAdvance(b, u, { employeeId, date: day((n % 6) + 1), amountMinor: 10_000 * ((n % 3) + 1), deductFrom: "2026-11", bankAccountId } as never, n % 5 ? "post" : "draft"));
saveMonth(b, u, "2026-09", staff);
saveMonth(b, u, "2026-10", staff.slice(0, 5), { date: day(9), post: false });
listUnpaidPayslips(b, u).forEach((payslip, n) => { if (n < 28) saveSalaryPayment(b, u, { date: day((n % 4) + 1), bankAccountId, lines: [{ payslipId: payslip.id, amountMinor: n % 3 ? payslip.balanceMinor : 50_000 }] } as never, n % 7 ? "post" : "draft"); });

const kinds = Object.keys(DOCUMENT_LISTS) as Kind[];
const list = (kind: Kind, query: Parameters<typeof listDocuments>[3] = {}, options = {}) => listDocuments(kind, b, u, query, options);
const total = (kind: Kind, query = {}) => list(kind, query).total;
const pages = (kind: Kind, query: object) => {
  const found = [list(kind, { ...query, pageSize: 25 })];
  while (found.length < found[0]!.totalPages) found.push(list(kind, { ...query, pageSize: 25, page: found.length + 1 }));
  return found.flatMap((page) => page.rows);
};

// ---------------------------------------------------------------- pages and sorting

test("every list, sorted by every column both ways: pages join up to the whole list, in order", () => {
  for (const kind of kinds) {
    const everything = list(kind, {}, { all: true }).rows.map((row) => row.id);
    assert.ok(everything.length > 0, kind);
    assert.equal(new Set(everything).size, everything.length, `${kind}: no row twice`);
    for (const sort of Object.keys(DOCUMENT_LISTS[kind].sort)) {
      for (const dir of ["asc", "desc"] as const) {
        const ids = pages(kind, { sort, dir }).map((row) => row.id);
        assert.deepEqual(ids, list(kind, { sort, dir }, { all: true }).rows.map((row) => row.id), `${kind} ${sort} ${dir}`);
        assert.deepEqual([...ids].sort(), [...everything].sort(), `${kind} ${sort} ${dir}: same rows`);
      }
    }
  }
  const sorted = (sort: string, dir: "asc" | "desc", field: "totalMinor" | "date" | "number") => pages("sales-quote", { sort, dir }).map((row) => (row as never as Record<string, string | number>)[field]!);
  for (const [sort, field] of [["total_minor", "totalMinor"], ["date", "date"], ["quote_number", "number"]] as const) {
    const up = sorted(sort, "asc", field);
    assert.deepEqual(up, [...up].sort((a, c) => (a < c ? -1 : a > c ? 1 : 0)), sort);
    assert.deepEqual(sorted(sort, "desc", field), [...up].reverse(), sort);
  }
  const names = [...new Set(pages("sales-quote", { sort: "customer_name", dir: "asc" }).map((row) => (row as unknown as { partyName: string }).partyName))];
  assert.ok(names.indexOf("aardvark llc") < names.indexOf("Paged Customer"), "names sort whatever their case");
});

test("a page past the end is the last one; odd pages, sizes and sort keys fall back", () => {
  const all = total("sales-quote");
  const last = list("sales-quote", { page: 999, pageSize: 25 });
  assert.equal(last.page, Math.ceil(all / 25));
  assert.equal(last.rows.length, all - (last.page - 1) * 25);
  assert.equal(list("sales-quote", { page: -3 }).page, 1);
  assert.equal(list("sales-quote", { pageSize: 7 }).pageSize, 50);
  const plainOrder = list("sales-quote").rows.map((row) => row.id);
  for (const sort of ["__proto__", "constructor", "d.id; DROP TABLE sales_quotes", "nope"]) assert.deepEqual(list("sales-quote", { sort }).rows.map((row) => row.id), plainOrder);
  const none = list("sales-quote", { q: "no such quote", page: 4 });
  assert.deepEqual([none.total, none.page, none.totalPages, none.rows.length, none.currencies.length], [0, 1, 1, 0, 0]);
  assert.ok(none.unfilteredTotal > 60, "the list is not empty, only the search is");
});

// ---------------------------------------------------------------- search

test("search looks through every page and takes %, _ and \\ as typed", () => {
  const quotes = sq.listSalesQuotes(b, u).filter((row) => row.documentStatus !== "superseded");
  const old = (needle: string) => quotes.filter((row) => `${row.quote_number} ${row.customer_name}`.toLowerCase().includes(needle.trim().toLowerCase())).map((row) => row.id).sort();
  for (const needle of ["50%", "%", "_", "\\", "50%_off \\", "شركة", " AARDVARK ", "paged customer", "sq-", quotes.at(-1)!.quote_number, "'", "x".repeat(500)]) {
    assert.deepEqual(list("sales-quote", { q: needle }, { all: true }).rows.map((row) => row.id).sort(), old(needle), JSON.stringify(needle));
  }
  assert.equal(total("sales-quote", { q: "%" }), 20, "only the customer with a % in its name");

  const invoiceNumber = pluck<string>("SELECT invoice_number FROM sales_invoices WHERE id = ?", credited);
  assert.equal(total("sales-credit-note", { q: invoiceNumber }), 2, "a credit note by its invoice");
  assert.equal(total("sales-credit-note", { q: "paged TOWER" }), 2, "and by its project");
  const orderNumber = pluck<string>("SELECT order_number FROM sales_orders WHERE id = ?", open);
  assert.deepEqual(list("delivery-note", { q: orderNumber }).rows.map((row) => row.id), [note], "a delivery note by its order");
  assert.deepEqual(list("journal", { q: "100% draft" }).rows.map((row) => row.id), [draftJournal]);
  assert.equal(total("journal", { q: "credit note void" }), list("journal", { type: "sales_credit_note_void" }).total, "an entry by its source's name");
});

// ---------------------------------------------------------------- filters, old links, revisions

test("old links still filter: party id or name, project, dates, status, invoicing, source", async () => {
  const link = async (kind: Kind, query: string) => list(kind, await loadDocumentListParams(Promise.resolve(Object.fromEntries(new URLSearchParams(query)))));
  assert.equal((await link("sales-quote", `customerId=${odd}`)).total, 20);
  assert.equal((await link("sales-quote", `customerId=${odd}&from=${day(2)}&to=${day(2)}`)).rows.every((row) => (row as { date: string }).date === day(2)), true);
  assert.equal((await link("sales-quote", "from=2026-02-31")).total, total("sales-quote"), "a date that does not exist is no filter");
  assert.deepEqual((await link("sales-quote", `projectId=${project}`)).rows.map((row) => row.id), [projectQuote]);
  assert.equal((await link("purchase-order", `supplierId=${supplierId}`)).total, 1);
  assert.equal((await link("sales-credit-note", "customerId=Paged+Customer")).total, 2, "credit notes and delivery notes filter by name");
  assert.equal((await link("sales-credit-note", `projectId=${project}`)).total, 2);
  assert.equal((await link("delivery-note", "customerId=Paged+Customer&status=posted")).total, 1);
  assert.equal((await link("journal", "type=manual_journal")).rows.some((row) => row.id === draftJournal), true);
  assert.deepEqual((await link("sales-order", `customerId=${plain}&invoicing=partly_invoiced`)).rows.map((row) => row.id), [part]);
  assert.equal((await link("sales-order", `customerId=${plain}&invoicing=nonsense`)).total, total("sales-order", { customerId: plain }));
  assert.equal((await link("sales-quote", "status=nonsense")).total, 0);

  const { options } = list("sales-quote", { q: "nothing at all" });
  assert.ok(options.parties!.some((option) => option.value === odd), "choices do not depend on the filters");
  assert.ok(options.projects!.some((option) => option.value === project && option.label === "Paged tower"));
  assert.ok(list("journal").options.sources!.some((option) => option.value === "sales_credit_note_void" && option.label === "Sales credit note void"));
});

test("a draft revision is listed beside the quote in force; a replaced one only when asked for", () => {
  const ids = (query = {}) => list("sales-quote", query, { all: true }).rows.map((row) => row.id);
  assert.ok(ids().includes(revision) && ids().includes(first));
  assert.ok(ids({ status: "draft" }).includes(revision));
  sq.issueSalesQuote(b, u, revision);
  assert.ok(ids().includes(revision) && !ids().includes(first));
  assert.deepEqual(ids({ status: "superseded" }), [first]);
  assert.equal(list("sales-quote").unfilteredTotal, sq.listSalesQuotes(b, u).length);
});

// ---------------------------------------------------------------- totals

test("totals are over all pages, leave out the same documents as before, and keep currencies apart", () => {
  if (!pluck("SELECT 1 FROM currencies WHERE code = 'USD' AND is_active = 1")) saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: day(9), rateToBase: "3.6725", source: "Manual", sourceReference: "test" });
  const usd = quote(plain, 9, "11", "issue", { currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: day(9), exchangeRateSource: "Manual" });
  const quotes = sq.listSalesQuotes(b, u);
  const sum = (rows: { currency_code: string; total_minor: number }[], currency: string) => rows.filter((row) => row.currency_code === currency).reduce((value, row) => value + row.total_minor, 0);
  const counted = quotes.filter((row) => !["draft", "cancelled", "superseded", "rejected"].includes(row.documentStatus));
  const page = list("sales-quote", { pageSize: 25, page: 2 });
  assert.deepEqual(Object.fromEntries(page.currencies.map((entry) => [entry.currencyCode, entry.amounts.total])), { AED: sum(counted, "AED"), USD: sum(counted, "USD") });
  assert.equal(page.counts.highlighted, quotes.filter((row) => row.documentStatus === "accepted").length);
  assert.deepEqual(list("sales-quote", { status: "cancelled", customerId: plain }).currencies.map((entry) => entry.amounts.total), [500000], "filtered to cancelled: exactly those");
  assert.deepEqual(list("sales-quote", { status: "draft" }).currencies.map((entry) => entry.amounts.total), [quotes.filter((row) => row.documentStatus === "draft").reduce((value, row) => value + row.total_minor, 0)], "drafts only when asked for");
  assert.deepEqual(list("sales-quote", { q: pluck("SELECT quote_number FROM sales_quotes WHERE id = ?", usd) }).currencies.map((entry) => entry.currencyCode), ["USD"]);

  assert.deepEqual(list("sales-credit-note", { customerId: "Paged Customer" }).currencies.map((entry) => entry.amounts.total), [5000], "a void note is not in the total");
  assert.deepEqual(list("sales-credit-note", { customerId: "Paged Customer", status: "void" }).currencies, []);
  assert.deepEqual(list("sales-proforma", { customerId: plain }).currencies.map((entry) => entry.amounts.total), [40000], "a pro forma adds up what it asks for");

  const posted = sqlite.prepare(`SELECT je.id, je.date, je.entry_number AS number, SUM(l.debit_minor) AS debit, SUM(l.credit_minor) AS credit
    FROM journal_entries je INNER JOIN journal_lines l ON l.journal_entry_id = je.id WHERE je.status = 'posted' GROUP BY je.id`).all() as { id: string; date: string; number: string; debit: number; credit: number }[];
  const drafts = sqlite.prepare("SELECT id, date, journal_number AS number FROM manual_journals WHERE document_status = 'draft'").all() as { id: string; date: string; number: string }[];
  const entries = [...posted, ...drafts].sort((x, y) => (x.date === y.date ? (x.number < y.number ? 1 : -1) : x.date < y.date ? 1 : -1));
  const journal = list("journal", { pageSize: 25 });
  assert.equal(journal.unfilteredTotal, entries.length);
  assert.deepEqual(journal.currencies[0]!.amounts, { debit: posted.reduce((value, entry) => value + entry.debit, 0), credit: posted.reduce((value, entry) => value + entry.credit, 0) });
  assert.deepEqual(list("journal", {}, { all: true }).rows.map((row) => row.id), entries.map((entry) => entry.id), "in the same order as before");
  assert.equal((list("journal", { q: "100% draft" }).rows[0] as { debit_minor: number }).debit_minor, 1234);
});

test("orders: invoicing per row, filter, sort and invoiced total follow the order page's rules", () => {
  const old = so.listSalesOrders(b, u);
  const rows = list("sales-order", {}, { all: true }).rows as unknown as { id: string; status: string; invoicingStatus: string; invoicedMinor: number }[];
  for (const row of rows) {
    const before = old.find((entry) => entry.id === row.id)!;
    assert.deepEqual([row.invoicingStatus, row.invoicedMinor], [before.invoicing_status, before.invoiced_minor]);
  }
  const summaries = listOrderInvoicing(sqlite, SALES_ORDER_SIDE, old.map((entry) => entry.id));
  for (const entry of old) {
    const one = getOrderInvoicing(sqlite, SALES_ORDER_SIDE, entry.id)!;
    assert.deepEqual(summaries.get(entry.id), { status: one.status, invoicedTotalMinor: one.amounts.invoiced.total }, "all at once is the same as one by one");
  }
  const mine = list("sales-order", { customerId: plain });
  assert.deepEqual(mine.currencies.map((entry) => entry.amounts), [{ total: 250000, invoiced: 90000 }], "cancelled ones and drafts left out");
  assert.deepEqual(list("sales-order", { customerId: plain, invoicing: "not_invoiced" }).rows.map((row) => row.id), [open], "a draft and a cancelled order have no invoicing");
  assert.deepEqual(list("sales-order", { customerId: plain, invoicing: "invoiced" }).rows.map((row) => row.id), [done]);
  assert.deepEqual(list("sales-order", { customerId: plain, sort: "invoiced_minor", dir: "desc" }).rows.slice(0, 2).map((row) => row.id), [done, part]);
  assert.deepEqual(list("purchase-order", { supplierId, invoicing: "invoiced" }).rows.map((row) => row.id), [billed]);
});

// ---------------------------------------------------------------- columns, rights

test("stock documents show what they are linked to and how much moved", () => {
  const [row] = list("delivery-note", { q: "Paged" }).rows as unknown as { linkedTo: string; quantityMicros: number; locationCode: string | null }[];
  assert.deepEqual([row!.linkedTo, row!.quantityMicros, row!.locationCode], [pluck("SELECT order_number FROM sales_orders WHERE id = ?", open), 25000, null]);
});

test("a custom field marked Shows in list comes with the page of any of these documents", () => {
  const shown = createCustomFieldDefinition(b, u, { entityType: "sales_quote", name: "Site", fieldType: "text", showInList: true });
  createCustomFieldDefinition(b, u, { entityType: "sales_quote", name: "Form only", fieldType: "text" });
  const id = quote(plain, 1, "1", "draft", { customFields: { [shown]: "Al Quoz" } });
  const page = list("sales-quote", { q: pluck("SELECT quote_number FROM sales_quotes WHERE id = ?", id) });
  assert.deepEqual(page.customFields.map((field) => field.name), ["Site"]);
  assert.equal(page.rows[0]!.customValues![shown], "Al Quoz");
  assert.equal(list("sales-quote", { q: "aardvark" }).rows[0]!.customValues, undefined);
});

test("each list needs view on its own module", async () => {
  const member = async (capabilities: Record<string, string[]>) =>
    (await M.createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@lists.test`, password: "password123", role: "standard", capabilities } as never)).userId;
  const seen = (userId: string) => kinds.filter((kind) => {
    try {
      listDocuments(kind, b, userId);
      return true;
    } catch (error) {
      assert.match(String(error), /PERMISSION_DENIED/);
      return false;
    }
  });
  assert.deepEqual(seen(await member({ accounting: ["view"] })), ["journal"]);
  assert.deepEqual(seen(await member({ purchases: ["view"] })), ["purchase-quote", "purchase-order", "purchase-proforma", "debit-note", "goods-receipt", "receipts", "payments"]);
  assert.deepEqual(seen(await member({ inventory: ["view"] })), ["delivery-note", "goods-receipt"]);
  assert.throws(() => listDocuments("sales-quote", b, randomUUID()), /./, "a stranger");
});

test("a CSV holds every matching row of all pages, and needs the export right", async () => {
  const member = async (sales: string[]) =>
    (await M.createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@lists.test`, password: "password123", role: "standard", capabilities: { sales } } as never)).userId;
  const run = (userId: string, kind: string, state: unknown) => {
    (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@lists.test", status: "active" }, session: { id: "s", userId } });
    return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false } as never, () =>
      workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers() } as never, () => exportDocumentListAction(b, kind as Kind, state)));
  };
  const state = { q: "", status: "", customerId: "", sort: "total_minor", dir: "asc", page: 2, pageSize: 25 };
  const all = await run(u, "sales-quote", state);
  assert.equal(all.rows!.length, total("sales-quote"));
  assert.deepEqual(all.rows!.slice(0, 50).map((row) => row.id), list("sales-quote", { sort: "total_minor", dir: "asc" }).rows.map((row) => row.id));
  assert.equal((await run(u, "sales-quote", { ...state, customerId: odd })).rows!.length, 20);
  assert.equal((await run(u, "sales-quote", { customerId: { $ne: "" }, "__proto__": 1, nope: "x" })).rows!.length, total("sales-quote"), "only text filters are read");
  assert.match((await run(u, "constructor", state)).error!, /can't be exported/);

  assert.ok((await run(await member(["view", "export"]), "sales-quote", state)).rows);
  const viewer = await member(["view"]);
  assert.ok(listDocuments("sales-quote", b, viewer).total);
  assert.ok((await run(viewer, "sales-quote", state)).error);
  assert.ok((await run(await member(["view", "export"]), "journal", state)).error, "another module's list");
});

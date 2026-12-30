import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { approvalTest } from "../support/approvals";
import { createElement, type ReactNode } from "react";
import { renderNode } from "../support/render-node";

// Receipts and Payments list every kind of money in and out (customers,
// suppliers, others) and one form records them: whose money it is comes first,
// and each person sees and records only what their own modules allow.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-money-")),
  BETTER_AUTH_SECRET: "money-in-and-out-secret-0123456789-0123456789",
  NODE_ENV: "test",
});
// Pages and actions read the session through next/headers (as paged-document-lists does).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, PathParamsContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { auth } = await import("../../src/core/auth/auth");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const { hasPermission, moduleForBusinessPath } = await import("../../src/core/permissions/module-access");
const { PermissionsProvider } = await import("../../src/components/permissions-provider");
const { approvalsEnabled } = await import("../../src/modules/approvals/approvals-switch");
const { TooltipProvider } = await import("../../src/components/ui/tooltip");
const { allocateFifo, computeAllocationTotals } = await import("../../src/components/documents/settlement-allocation-math");
const { isNavItemActive, isNavItemAllowed, primaryNav } = await import("../../src/components/app-shell/nav-items");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { bankTransactionToInput, getBankTransaction, saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { bankTransactionInputSchema } = await import("../../src/modules/banking/bank-transaction-input");
const { getBankTransactionFormData, newBankTransactionInput } = await import("../../src/modules/banking/bank-transaction-form-data");
const { listCashMovements } = await import("../../src/modules/banking/cash-movement-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { exportDocumentListAction } = await import("../../src/modules/documents/lists/document-list-actions");
const { batchMoneyDocumentsAction } = await import("../../src/modules/settlement/money-list-actions");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { RefundForm } = await import("../../src/modules/settlement/refund-form");
const { getRefundFormData } = await import("../../src/modules/settlement/refund-form-data");
const { MoneyFormPage } = await import("../../src/modules/settlement/money-form-page");
const { RefundEditPage } = await import("../../src/modules/settlement/refund-edit-page");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const newBank = (name: string, currencyCode = "AED") => {
  const id = saveBankAccount(b, u, { name, currencyCode } as never) as unknown as string;
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
};
const bank = newBank("Money bank");
const dollars = newBank("Money dollars", "USD");
saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2026-03-01", rateToBase: "3.600000", source: "Manual" });
const usd = { currencyCode: "USD", exchangeRateToBase: "3.600000", exchangeRateDate: "2026-03-01", exchangeRateSource: "Manual" as const };

const DAY = "2026-03-10";
const LATER = "2026-03-20";
const all = ["view", "create", "edit", "delete", "post", "export"];
const member = async (capabilities: Record<string, string[]>, extra: object = {}) =>
  (await createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@money.test`, password: "password123", role: "standard", capabilities, ...extra } as never)).userId;
const other = (type: "money_in" | "money_out", amount: string, extra: object = {}, intent: "draft" | "post" = "post") =>
  saveBankTransaction(b, u, {
    bankAccountId: bank.id, date: DAY, type, description: "Scrap sold",
    lines: [{ accountId: type === "money_in" ? income : expense, taxCodeId: "tax-out-of-scope", description: "Scrap", amount }], ...extra,
  } as never, intent);

const buyer = idOf(createCustomer(b, u, { name: "Money Buyer" } as never));
const seller = idOf(createSupplier(b, u, { name: "Money Seller" } as never));
const base = { date: DAY, bankAccountId: bank.ledger, currencyCode: "AED", allocations: [] };
const received = createReceipt(b, u, { ...base, customerId: buyer, amount: "500.00", reference: "IN-1" } as never);
const receivedUsd = createReceipt(b, u, { ...base, ...usd, bankAccountId: dollars.ledger, customerId: buyer, amount: "100.00" } as never);
const paid = createSupplierPayment(b, u, { ...base, supplierId: seller, amount: "300.00" } as never);
const paidLater = createSupplierPayment(b, u, { ...base, date: LATER, supplierId: seller, amount: "80.00" } as never);
const refund = (side: "customer" | "supplier", sourceId: string, amount: string) =>
  refunds.createRefund(b, u, side, { date: LATER, bankAccountId: bank.ledger, lines: [{ sourceKind: "payment", sourceId, amount }] } as never);
const toBuyer = refund("customer", received.id, "120.00");
const fromSeller = refund("supplier", paid.id, "70.00");
const scrap = other("money_in", "55.55", { contactName: "  Walk-in Ltd " });
const nameless = other("money_in", "10.00", { description: "Found in the till" });
const fuel = other("money_out", "33.00", { contactName: "Petrol station" });
const draftOut = other("money_out", "5.00", {}, "draft");

/** The seeded business has its own receipts and payments; only those made here count. */
const mine = new Set([received.id, receivedUsd.id, paid.id, paidLater.id, toBuyer.id, fromSeller.id, scrap, nameless, fuel, draftOut]);
const rows = (list: "receipts" | "payments", query: object = {}, userId = u) => listDocuments(list, b, userId, query, {}).rows.filter((row) => mine.has(row.id));
const ids = (list: "receipts" | "payments", query: object = {}, userId = u) => rows(list, query, userId).map((row) => row.id).sort();
const sorted = (...values: string[]) => [...values].sort();

const asUser = <T>(userId: string, run: () => Promise<T>, phase: "action" | "render" = "action"): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@money.test", status: "active" }, session: { id: "s", userId } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase, headers: new Headers() } as never, run)) as Promise<T>;
};
const html = (userId: string, pathname: string, node: ReactNode) => {
  const access = getBusinessAccess(b, userId)!;
  const permissions: Parameters<typeof PermissionsProvider>[0] = { capabilities: access.capabilities, isAdministrator: access.membership.role === "administrator", approvalsEnabled: approvalsEnabled(), requiresApproval: access.requiresApproval, children: createElement(TooltipProvider, null, node) };
  return renderNode(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(PathnameContext.Provider, { value: pathname },
      createElement(PathParamsContext.Provider, { value: { businessId: b } },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, createElement(PermissionsProvider, permissions))))));
};
const newPage = (list: "receipts" | "payments", query: Record<string, string>, userId = u) =>
  asUser(userId, () => MoneyFormPage({ list, params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve(query) }), "render");
/** What the form on a page starts with (inputs get their values in the browser only). */
const initialOf = (node: ReactNode): Record<string, unknown> | undefined => {
  if (Array.isArray(node)) return node.map(initialOf).find(Boolean);
  const props = (node as { props?: { initial?: Record<string, unknown>; children?: ReactNode } } | null)?.props;
  return props && (props.initial ?? initialOf(props.children));
};
const form = async (list: "receipts" | "payments", query: Record<string, string> = {}, userId = u) => {
  const page = await newPage(list, query, userId);
  return await html(userId, `/b/${b}/${list === "receipts" ? "sales/receipts" : "purchases/payments"}/new`, page);
};
/** The kinds offered, the chosen one first marked with a star. */
const kindsOf = (markup: string) => [...markup.matchAll(/role="radio" aria-checked="(true|false)"[^>]*>([^<]+)</g)].map(([, on, label]) => `${label}${on === "true" ? "*" : ""}`);

test.afterEach(() => {
  reconcileBusinessDatabase(sqlite);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("Receipts lists customers' receipts, suppliers' refunds and money in; Payments the opposite", () => {
  assert.deepEqual(ids("receipts"), sorted(received.id, receivedUsd.id, fromSeller.id, scrap, nameless));
  assert.deepEqual(ids("payments"), sorted(paid.id, paidLater.id, toBuyer.id, fuel, draftOut));
  const row = (list: "receipts" | "payments", id: string) => {
    const { kind, number, partyId, partyName, date, amountMinor, baseMinor, currencyCode, bankAccountName, status } = rows(list).find((entry) => entry.id === id)!;
    return [kind, number, partyId, partyName, date, amountMinor, baseMinor, currencyCode, bankAccountName, status];
  };
  assert.deepEqual(row("receipts", fromSeller.id), ["supplier", fromSeller.refundNumber, seller, "Money Seller", LATER, 7_000, 7_000, "AED", "Money bank", "posted"]);
  assert.deepEqual(row("receipts", receivedUsd.id).slice(5, 9), [10_000, 36_000, "USD", "Money dollars"]);
  assert.deepEqual(row("payments", toBuyer.id).slice(0, 4), ["customer", toBuyer.refundNumber, buyer, "Money Buyer"]);
  assert.deepEqual([row("receipts", scrap)[0], row("receipts", scrap)[3], row("receipts", nameless)[3]], ["other", "Walk-in Ltd", null]);
  assert.equal(row("payments", draftOut).at(-1), "draft");
});

test("the list filters by type, status and date, searches names and descriptions, and sorts", () => {
  assert.deepEqual(ids("receipts", { type: "supplier" }), [fromSeller.id]);
  assert.deepEqual(ids("receipts", { type: "other" }), sorted(scrap, nameless));
  assert.deepEqual(ids("payments", { type: "customer", status: "posted" }), [toBuyer.id]);
  assert.deepEqual(ids("payments", { status: "draft" }), [draftOut]);
  assert.deepEqual(ids("payments", { from: LATER, to: LATER }), sorted(paidLater.id, toBuyer.id));
  assert.deepEqual(ids("receipts", { type: "'; DROP TABLE receipts" }), []);
  for (const [q, expected] of [["walk-in", [scrap]], ["FOUND IN", [nameless]], ["money seller", [fromSeller.id]], ["in-1", [received.id]], [fromSeller.refundNumber, [fromSeller.id]], ["money dollars", [receivedUsd.id]], ["%", []]] as const) {
    assert.deepEqual(ids("receipts", { q }), [...expected], q);
  }
  assert.deepEqual(rows("receipts", { type: "other", sort: "amount_minor", dir: "asc" }).map((row) => row.id), [nameless, scrap]);
  // The names of the columns from before still sort, by whoever's name it is.
  assert.deepEqual(rows("payments", { sort: "supplier_name", dir: "asc" }).map((row) => row.partyName ?? row.description), ["Money Buyer", "Money Seller", "Money Seller", "Petrol station", "Scrap sold"]);
});

test("totals count every matching row once, per currency, without voided ones", () => {
  const page = (query: object) => listDocuments("receipts", b, u, { q: "money", ...query });
  assert.deepEqual(page({}).currencies.map((entry) => [entry.currencyCode, entry.amounts.total, entry.amounts.base]), [["AED", 50_000 + 7_000 + 5_555 + 1_000, 50_000 + 7_000 + 5_555 + 1_000], ["USD", 10_000, 36_000]]);
  const gone = createReceipt(b, u, { ...base, customerId: buyer, amount: "1.00" } as never);
  const before = page({}).currencies[0]!.amounts.total;
  return asUser(u, () => batchMoneyDocumentsAction(b, "receipts", "deletePosted", [{ kind: "customer", id: gone.id }])).then((result) => {
    assert.equal(result.successCount, 1);
    assert.equal(before - page({}).currencies[0]!.amounts.total, 100);
    assert.equal(page({ status: "void" }).total, 0, "deleted is not void: it is gone from the list");
  });
});

test("each person sees, exports and changes only the kinds of their own modules", async () => {
  const [sales, purchases, banking, inventory, viewer] = await Promise.all([
    member({ sales: all }), member({ purchases: all }), member({ banking: all }), member({ inventory: all }), member({ sales: ["view", "export"], purchases: ["view"] }),
  ]);
  const kinds = (list: "receipts" | "payments", userId: string) => [...new Set(listDocuments(list, b, userId).rows.map((row) => row.kind))].sort();
  for (const list of ["receipts", "payments"] as const) {
    assert.deepEqual([kinds(list, sales), kinds(list, purchases), kinds(list, banking)], [["customer"], ["supplier"], ["other"]]);
    assert.throws(() => listDocuments(list, b, inventory), /PERMISSION_DENIED/);
    assert.equal(listDocuments(list, b, sales, { type: "supplier" }).total, 0, "asking for another kind shows nothing");
  }
  assert.deepEqual(kinds("receipts", viewer), ["customer", "supplier"]);
  const exported = await asUser(viewer, () => exportDocumentListAction(b, "receipts", {}));
  assert.deepEqual([...new Set((exported.rows as { kind?: string }[]).map((row) => row.kind))], ["customer"], "purchases may be seen, not exported");
  assert.ok((await asUser(purchases, () => exportDocumentListAction(b, "receipts", {}))).rows);

  // Deleting a mixed selection: what is theirs goes, the rest says why not.
  const theirs = createReceipt(b, u, { ...base, customerId: buyer, amount: "2.00" } as never);
  const result = await asUser(sales, () => batchMoneyDocumentsAction(b, "receipts", "deletePosted", [{ kind: "customer", id: theirs.id }, { kind: "supplier", id: fromSeller.id }, { kind: "other", id: scrap }]));
  assert.deepEqual([result.successCount, result.failedCount, result.errors.map((error) => error.id).sort()], [1, 2, sorted(fromSeller.id, scrap)]);
  assert.deepEqual([pluck("SELECT document_status FROM supplier_refunds WHERE id = ?", fromSeller.id), pluck("SELECT document_status FROM bank_transactions WHERE id = ?", scrap)], ["posted", "posted"]);
  // A row sent as another kind is not found there, so its own rights can't be gone round.
  const disguised = await asUser(sales, () => batchMoneyDocumentsAction(b, "receipts", "deletePosted", [{ kind: "customer", id: fromSeller.id }]));
  assert.equal(disguised.failedCount, 1);

  // The menu and the address follow: the lists and the new page are shared, a receipt's own page is Sales'.
  const nav = (path: string) => primaryNav.flatMap((group) => group.items).find((item) => item.path === path)!;
  for (const modules of [["sales"], ["purchases"], ["banking"]]) assert.ok(isNavItemAllowed(nav("/sales/receipts"), modules) && isNavItemAllowed(nav("/purchases/payments"), modules));
  assert.ok(!isNavItemAllowed(nav("/sales/receipts"), ["inventory"]));
  assert.deepEqual(["sales/receipts", "sales/receipts/new", "sales/receipts/x", "sales/receipts/x/edit", "purchases/payments", "purchases/payments/new", "purchases/payments/x", "sales/invoices", "purchases/invoices/new"].map((where) => moduleForBusinessPath(`/b/x/${where}`)!.module),
    ["payments", "payments", "sales", "sales", "payments", "payments", "purchases", "sales", "purchases"]);
  assert.ok(hasPermission(getBusinessAccess(b, banking)!.capabilities, "payments", "create"));
});

test("a mixed selection is deleted, posted ones and drafts, each by its own rules", async () => {
  const receipt = createReceipt(b, u, { ...base, customerId: buyer, amount: "9.00" } as never);
  const back = refund("supplier", paid.id, "1.00");
  const cash = other("money_in", "3.00");
  const done = await asUser(u, () => batchMoneyDocumentsAction(b, "receipts", "deletePosted", [{ kind: "customer", id: receipt.id }, { kind: "supplier", id: back.id }, { kind: "other", id: cash }, { kind: "other", id: cash }]));
  assert.deepEqual([done.successCount, done.failedCount], [3, 0]);
  const again = await asUser(u, () => batchMoneyDocumentsAction(b, "receipts", "deletePosted", [{ kind: "other", id: cash }]));
  assert.deepEqual([again.failedCount, again.errors[0]!.error], [1, "Other money not found."]);
  assert.deepEqual(sqlite.prepare("SELECT action FROM document_history WHERE document_id = ?").pluck().all(cash), ["deleted"], "and its history keeps it");
  const draft = other("money_out", "4.00", {}, "draft");
  assert.equal((await asUser(u, () => batchMoneyDocumentsAction(b, "payments", "deleteDraft", [{ kind: "other", id: draft }, { kind: "supplier", id: paid.id }]))).successCount, 1);
  assert.equal(getBankTransaction(b, u, draft), null);
  await assert.rejects(asUser(u, () => batchMoneyDocumentsAction(b, "constructor" as never, "deletePosted", [])), /Unknown command/);
});

test("custom fields that show in lists fill the receipts' rows only", () => {
  const field = createCustomFieldDefinition(b, u, { entityType: "receipt", name: "Collected by", fieldType: "text", showInList: true });
  const receipt = createReceipt(b, u, { ...base, customerId: buyer, amount: "6.00", customFields: { [field]: "Omar" } } as never);
  const page = listDocuments("receipts", b, u);
  assert.deepEqual(page.customFields.map((entry) => entry.name), ["Collected by"]);
  assert.equal(page.rows.find((row) => row.id === receipt.id)!.customValues![field], "Omar");
  assert.equal(page.rows.find((row) => row.id === scrap)!.customValues, undefined);
});

test("the name on other money is kept, edited, listed, printed and optional", () => {
  assert.equal(getBankTransaction(b, u, scrap)!.transaction.contact_name, "Walk-in Ltd");
  assert.equal(getBankTransaction(b, u, nameless)!.transaction.contact_name, null);
  const draft = other("money_out", "8.00", { contactName: "Old name" }, "draft");
  const input = bankTransactionToInput(getBankTransaction(b, u, draft)!);
  assert.equal(input.contactName, "Old name");
  saveBankTransaction(b, u, { ...input, contactName: "" }, "draft", draft);
  assert.equal(getBankTransaction(b, u, draft)!.transaction.contact_name, null);
  assert.throws(() => other("money_in", "1.00", { contactName: "x".repeat(201) }));
  assert.deepEqual(searchBusiness(b, u, "walk-in").map((found) => [found.path, found.detail.split(" · ")[0]]), [[`/banking/transactions/${scrap}`, "Walk-in Ltd"]]);
  const movements = listCashMovements(b, u);
  assert.deepEqual([movements.find((row) => row.id === scrap)!.contactName, movements.find((row) => row.id === nameless)!.contactName], ["Walk-in Ltd", null]);
  assert.match(JSON.stringify(getDocumentViewData(b, u, "Demo", "AED", "money-in", scrap).data), /Walk-in Ltd/);
});

test("the tax date follows the date until another one is given, and the description is typed once", () => {
  const taxDates = (id: string) => sqlite.prepare("SELECT date, tax_date, (SELECT MAX(tax_date) FROM tax_entries WHERE source_type = 'bank_transaction' AND source_id = bt.id) AS vat FROM bank_transactions bt WHERE id = ?").get(id);
  const VAT = "tax-uae-vat-5";
  const line = (extra: object = {}) => ({ accountId: expense, taxCodeId: VAT, projectId: "", amount: "105.00", ...extra });
  const save = (extra: object, intent: "draft" | "post" = "post", id?: string) => saveBankTransaction(b, u, { bankAccountId: bank.id, date: "2026-08-14", type: "money_out", description: "Fuel", lines: [line()], ...extra } as never, intent, id);
  const start = newBankTransactionInput(b, u, getBankTransactionFormData(b, u), { type: "money_out", description: "Fuel" });
  assert.deepEqual([start.taxDate, start.lines[0].description], ["", ""], "a new one has neither of its own");
  assert.deepEqual(taxDates(save({})), { date: "2026-08-14", tax_date: "2026-08-14", vat: "2026-08-14" });
  assert.deepEqual(taxDates(save({ taxDate: "2026-07-31" })), { date: "2026-08-14", tax_date: "2026-07-31", vat: "2026-07-31" });
  // A draft opened again: its own tax date stays, one that was the date's goes on following it.
  const draft = save({}, "draft");
  const input = () => bankTransactionToInput(getBankTransaction(b, u, draft)!);
  save({ ...input(), date: "2026-08-20" }, "draft", draft);
  assert.deepEqual(taxDates(draft), { date: "2026-08-20", tax_date: "2026-08-20", vat: null });
  save({ ...input(), taxDate: "2026-08-01" }, "draft", draft);
  assert.equal(input().taxDate, "2026-08-01");

  const words = (id: string) => [pluck("SELECT description FROM bank_transactions WHERE id = ?", id), ...sqlite.prepare("SELECT description FROM bank_transaction_lines WHERE bank_transaction_id = ? ORDER BY position").pluck().all(id)];
  assert.deepEqual(words(save({ description: "", lines: [line(), line({ description: "Diesel" })] })), ["Diesel", "Diesel", "Diesel"], "typed on a line only");
  assert.deepEqual(words(save({ lines: [line(), line({ description: "Car wash" })] })), ["Fuel", "Fuel", "Car wash"]);
  assert.throws(() => save({ description: " " }), /Enter a description/);
});

test("a new receipt or payment starts with whose money it is, and shows the form of that kind", async () => {
  const receipt = await form("receipts");
  assert.deepEqual(kindsOf(receipt), ["Customer*", "Supplier", "Employee", "Other"]);
  assert.match(receipt, /Received from[\s\S]*Receipt details/);
  assert.deepEqual(kindsOf(await form("payments")), ["Supplier*", "Customer", "Employee", "Other"]);

  const fromSupplier = await form("receipts", { from: "supplier" });
  assert.deepEqual(kindsOf(fromSupplier), ["Customer", "Supplier*", "Employee", "Other"]);
  for (const expected of ["Refund details", "What they owe you", "Paid into", "Amount received", "Post refund"]) assert.ok(fromSupplier.includes(expected), expected);
  assert.ok(!fromSupplier.includes("Pay oldest first"));
  const toCustomer = await form("payments", { to: "customer" });
  for (const expected of ["Credit to pay back", "Paid from", "Amount paid"]) assert.ok(toCustomer.includes(expected), expected);

  const cash = await form("payments", { to: "other" });
  assert.deepEqual(kindsOf(cash), ["Supplier", "Customer", "Employee", "Other*"]);
  assert.ok(/<label[^>]*>Name</.test(cash) && cash.includes("Payment details") && !cash.includes('id="type"'));
  assert.deepEqual(kindsOf(await form("receipts", { from: "landlord" })), ["Customer*", "Supplier", "Employee", "Other"], "an unknown kind is the first");
});

test("what was typed goes along to the other kind, the bank account by either of its ids", async () => {
  const typed = { bankAccountId: bank.ledger, amount: "42.50", date: LATER, reference: "TT-7", description: "Deposit back" };
  for (const query of [typed, { ...typed, bankAccountId: bank.id }]) {
    for (const [list, kind] of [["receipts", { from: "supplier" }], ["receipts", { from: "customer" }], ["payments", { to: "customer" }], ["payments", { to: "supplier" }]] as const) {
      const initial = initialOf(await newPage(list, { ...query, ...kind }))!;
      assert.deepEqual(Object.fromEntries(Object.keys(typed).map((key) => [key, initial[key]])), { ...typed, bankAccountId: bank.ledger });
    }
    const cash = initialOf(await newPage("receipts", { ...query, from: "other" }))! as { lines: { amount: string }[] } & Record<string, unknown>;
    assert.deepEqual([cash.type, cash.bankAccountId, cash.date, cash.taxDate, cash.reference, cash.description, cash.lines[0]!.amount], ["money_in", bank.id, LATER, "", "TT-7", "Deposit back", "42.50"]);
  }
  // An amount typed in dollars never turns into dirhams.
  for (const [list, kind, expected] of [["receipts", { from: "supplier" }, "42.50"], ["receipts", { from: "other" }, ""], ["receipts", { from: "employee" }, ""]] as const) {
    const initial = initialOf(await newPage(list, { ...typed, currency: "USD", ...kind }))! as { amount?: string; lines?: { amount: string }[] };
    assert.equal(Number(initial.lines?.length ? initial.lines[0]!.amount : initial.amount) || "", Number(expected) || "", `${kind.from} in dollars`);
  }
  assert.match(await form("receipts", { ...typed, currency: "USD", from: "supplier" }), /Amount received \((?:<!-- -->)?USD/);
  // A dollar account only takes dollars, so the form starts in them.
  assert.match(await form("receipts", { ...typed, bankAccountId: dollars.id }), /Amount received \((?:<!-- -->)?USD/);
});

test("from a bank statement line, other money is tied to the line", async () => {
  importBankStatement(b, u, bank.id, "money.csv", `Date,Description,Amount\n${LATER},Interest,12.34\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  const line = pluck<string>("SELECT id FROM bank_statement_lines WHERE description = 'Interest'");
  const query = { from: "other", statementLineId: line, bankAccountId: bank.id, amount: "99.00" };
  assert.match(await form("receipts", query), /matches a bank statement line, so its (?:<!-- -->)?total can’t change/);
  const initial = initialOf(await newPage("receipts", query))! as { lines: { amount: string }[] } & Record<string, unknown>;
  assert.deepEqual([initial.statementLineId, initial.lines[0]!.amount, initial.date, initial.description], [line, "12.34", LATER, "Interest"], "the line's own amount, whatever the address says");
});

approvalTest("a kind the person may not record is not offered; with one left there is no row", async () => {
  const seller = await member({ sales: all });
  assert.deepEqual(kindsOf(await form("receipts", {}, seller)), []);
  assert.match(await form("payments", {}, seller), /Credit to pay back/, "their only payment is a customer's refund");
  assert.match(await form("receipts", { from: "supplier" }, seller), /open this page/);

  const teller = await member({ banking: ["view", "create"], purchases: ["view", "create"] });
  const undecided = await form("payments", {}, teller);
  assert.deepEqual(kindsOf(undecided), ["Supplier", "Other"], "purchases without post can't pay: the supplier is shown, and nothing is chosen for them");
  assert.match(undecided, /<button[^>]*disabled=""[^>]*>Supplier</);
  assert.ok(undecided.includes("Supplier: needs the right to post") && !undecided.includes("Save draft"), "nobody is led to Other");
  const page = await form("payments", { to: "other" }, teller);
  assert.deepEqual(kindsOf(page), ["Supplier", "Other*"]);
  assert.ok(/<label[^>]*>Name</.test(page) && page.includes("Save draft") && !page.includes("Post payment"), "other money can be kept as a draft");

  const maker = await member({ sales: ["view", "create", "edit"], purchases: ["view", "create", "edit"] }, { requiresApproval: true });
  const asks = await form("receipts", {}, maker);
  assert.deepEqual(kindsOf(asks), ["Customer*", "Supplier"]);
  assert.match(asks, /Submit for approval/);
  assert.match(await form("receipts", { from: "supplier" }, maker), /Submit for approval/);
  assert.match(await form("receipts", {}, await member({ sales: ["view"], banking: ["view"] })), /open this page/);
});

test("employees: unpaid payslips are paid and advances handed back, for people with payroll rights only, and never in the two lists", async () => {
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
  const { saveSalaryPayment, listUnpaidPayslips } = await import("../../src/modules/payroll/services/salary-payment-service");
  const { getAdvance, listOpenAdvances, recordAdvanceRepayments, saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const BASIC = "item-basic-salary";
  const worker = idOf(saveEmployee(b, u, { name: "Private Worker", joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: 300_000 }] } as never));
  const payslipId = idOf(savePayslip(b, u, {
    employeeId: worker, period: DAY.slice(0, 7), date: DAY, autoPost: true,
    lines: [{ itemId: BASIC, type: "earnings", description: "Basic salary", accountId: pluck("SELECT account_id FROM payslip_items WHERE id = ?", BASIC), amountMinor: 300_000 }],
  } as never));
  const give = (amountMinor: number, date: string) => saveAdvance(b, u, { employeeId: worker, date, amountMinor, bankAccountId: bank.id, deductFrom: "2035-01" } as never, "post");
  const [older, newer] = [give(50_000, DAY), give(20_000, LATER)];

  const pay = await form("payments", { to: "employee", bankAccountId: bank.ledger, date: LATER, reference: "TT-9" });
  assert.deepEqual(kindsOf(pay), ["Supplier", "Customer", "Employee*", "Other"]);
  for (const expected of ["Private Worker", "Give advance", `value="${LATER}"`, "TT-9", "Post payment"]) assert.ok(pay.includes(expected), expected);
  assert.ok(!/data-state="checked"[^>]*aria-label="Pay |aria-label="Pay [^"]*"[^>]*data-state="checked"/.test(pay), "nobody is ticked for them");
  const repay = await form("receipts", { from: "employee" });
  assert.deepEqual(kindsOf(repay), ["Customer", "Supplier", "Employee*", "Other"]);
  for (const expected of ["Advances to pay back", "Paid into", "Post receipt"]) assert.ok(repay.includes(expected), expected);
  assert.ok(!repay.includes("Currency") && !repay.includes("Submit for approval"));

  // Two advances at once, all or none.
  const repayment = (lines: { advanceId: string; amountMinor: number }[]) => recordAdvanceRepayments(b, u, { date: "2026-03-25", bankAccountId: bank.id, reference: "TT-10", lines });
  assert.throws(() => repayment([{ advanceId: older, amountMinor: 50_000 }, { advanceId: newer, amountMinor: 20_001 }]), /AED.200\.00 is left on ADV-\d+/);
  assert.equal(listOpenAdvances(b, u).filter((row) => row.employeeId === worker).length, 2, "nothing was recorded");
  repayment([{ advanceId: older, amountMinor: 50_000 }, { advanceId: newer, amountMinor: 5_000 }]);
  assert.deepEqual(listOpenAdvances(b, u).filter((row) => row.employeeId === worker).map((row) => [row.id, row.balanceMinor]), [[newer, 15_000]]);
  assert.equal(getAdvance(b, u, older)!.advance.balanceMinor, 0);
  const paid = saveSalaryPayment(b, u, { date: LATER, bankAccountId: bank.id, reference: "", notes: "", lines: [{ payslipId, amountMinor: 300_000 }] } as never, "post");
  assert.ok(!listUnpaidPayslips(b, u).some((row) => row.id === payslipId));

  // Pay stays in payroll: not in the lists, their totals, their CSV or their filter.
  for (const list of ["receipts", "payments"] as const) {
    const page = listDocuments(list, b, u, { pageSize: 200 });
    assert.ok(!JSON.stringify(page).includes("Private Worker") && !page.rows.some((row) => [older, newer, ...paid].includes(row.id)), list);
    assert.ok(page.rows.every((row) => ["customer", "supplier", "other"].includes(row.kind)));
  }
  // Without payroll rights there is no such choice, and the address does not open it.
  const cashier = await member({ sales: all, purchases: all, banking: all });
  assert.deepEqual(kindsOf(await form("payments", {}, cashier)), ["Supplier*", "Customer", "Other"]);
  for (const [list, query] of [["payments", { to: "employee" }], ["receipts", { from: "employee" }]] as const) {
    const refused = await form(list, query, cashier);
    assert.match(refused, /open this page/);
    assert.ok(!refused.includes("Private Worker"));
  }
  assert.throws(() => recordAdvanceRepayments(b, cashier, { date: LATER, bankAccountId: bank.id, reference: "", lines: [{ advanceId: newer, amountMinor: 1 }] }), /PERMISSION_DENIED/);
  // Creating without posting: salaries can be drafted, a repayment can't be recorded.
  const clerk = await member({ purchases: all, sales: all, payroll: ["view", "create"] });
  assert.deepEqual(kindsOf(await form("payments", {}, clerk)), ["Supplier*", "Customer", "Employee"]);
  assert.deepEqual(kindsOf(await form("receipts", {}, clerk)), ["Customer*", "Supplier"]);
});

approvalTest("paying an employee follows the approval rule of payments: who needs approval drafts, an approver posts", async () => {
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
  const { getSalaryPayment, paySalaries, postDraftSalaryPayment, saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
  const { getAdvance, postDraftAdvance, saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const { saveApprovalRule } = await import("../../src/modules/approvals/approval-policy");
  const BASIC = "item-basic-salary";
  const payslipOf = (name: string) => {
    const employeeId = idOf(saveEmployee(b, u, { name, joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: 100_000 }] } as never));
    const id = idOf(savePayslip(b, u, { employeeId, period: DAY.slice(0, 7), date: DAY, autoPost: true, lines: [{ itemId: BASIC, type: "earnings", description: "Basic salary", accountId: pluck("SELECT account_id FROM payslip_items WHERE id = ?", BASIC), amountMinor: 100_000 }] } as never));
    return { employeeId, id };
  };
  const [first, second] = [payslipOf("Approval One"), payslipOf("Approval Two")];
  const pay = (userId: string, payslips: string[], intent: "draft" | "post", extra: object = {}) => saveSalaryPayment(b, userId, { date: LATER, bankAccountId: bank.id, reference: "", notes: "", lines: payslips.map((payslipId) => ({ payslipId, amountMinor: 100_000 })), ...extra } as never, intent);
  const asked = /Ask an approver to post this\./;

  const maker = await member({ payroll: all, purchases: all }, { requiresApproval: true });
  assert.throws(() => pay(maker, [first.id], "post"), asked);
  assert.throws(() => paySalaries(b, maker, { date: LATER, reference: "", groups: [{ bankAccountId: bank.id, lines: [{ payslipId: first.id, amountMinor: 100_000 }] }] } as never), asked);
  const [draft] = pay(maker, [first.id], "draft");
  assert.throws(() => postDraftSalaryPayment(b, maker, draft!), asked);
  assert.equal(getSalaryPayment(b, u, draft!)!.payment.status, "draft");
  postDraftSalaryPayment(b, u, draft!);
  assert.equal(getSalaryPayment(b, u, draft!)!.payment.status, "posted");
  assert.throws(() => saveSalaryPayment(b, maker, { id: draft, date: "2026-03-26", bankAccountId: bank.id, reference: "", notes: "", lines: [{ payslipId: first.id, amountMinor: 90_000 }] } as never, "post"), /This change to a posted salary payment needs approval/);

  const advance = (userId: string, intent: "draft" | "post", bankAccountId = bank.id) => saveAdvance(b, userId, { employeeId: second.employeeId, date: DAY, amountMinor: 10_000, bankAccountId, deductFrom: "2035-01" } as never, intent);
  assert.throws(() => advance(maker, "post"), asked);
  const waiting = advance(maker, "draft");
  assert.throws(() => postDraftAdvance(b, maker, waiting), asked);
  postDraftAdvance(b, u, waiting);
  assert.equal(getAdvance(b, u, waiting)!.advance.status, "posted");

  // Changed into one given before the books started, a posted advance still needs someone else.
  assert.throws(() => saveAdvance(b, maker, { id: waiting, employeeId: second.employeeId, date: DAY, amountMinor: 90_000, bankAccountId: "", deductFrom: "2035-01" } as never, "post"), /This change to a posted advance needs approval/);
  // Money an employee hands back follows the rule of receipts, and the choice is not offered to who may not post it.
  const { recordAdvanceRepayments } = await import("../../src/modules/payroll/services/advance-service");
  assert.throws(() => recordAdvanceRepayments(b, maker, { date: LATER, bankAccountId: bank.id, reference: "", lines: [{ advanceId: waiting, amountMinor: 10_000 }] }), asked);
  assert.ok(!kindsOf(await form("receipts", {}, await member({ sales: all, payroll: all }, { requiresApproval: true }))).some((label) => label.startsWith("Employee")));
  // A whole month can be kept as drafts, one for each account.
  const month = { date: LATER, reference: "", groups: [{ bankAccountId: bank.id, lines: [{ payslipId: second.id, amountMinor: 100_000 }] }] };
  const [kept] = paySalaries(b, maker, month as never, "draft");
  assert.equal(getSalaryPayment(b, u, kept!)!.payment.status, "draft");

  // The limit of the Payments rule counts for the whole payment, also when it is split per employee.
  const payer = await member({ payroll: all, purchases: all });
  const third = payslipOf("Approval Three");
  saveApprovalRule(b, u, { entityType: "supplier_payment", isEnabled: true, thresholdMinor: 150_000, requireCheckerSeparation: true } as never);
  assert.throws(() => pay(payer, [second.id, third.id], "post", { separately: true }), asked);
  assert.equal(pay(payer, [second.id], "post").length, 1);
  saveApprovalRule(b, u, { entityType: "supplier_payment", isEnabled: false, thresholdMinor: 0, requireCheckerSeparation: true } as never);
});

test("a refund is edited in the same form, its own share counted as left", async () => {
  const edit = (side: "customer" | "supplier", id: string, userId = u) =>
    asUser(userId, () => RefundEditPage({ side, params: Promise.resolve({ businessId: b, refundId: id }) }), "render");
  const node = await edit("supplier", fromSeller.id);
  const page = await html(u, `/b/${b}/purchases/refunds/${fromSeller.id}/edit`, node);
  assert.deepEqual(kindsOf(page), []);
  const initial = initialOf(node)!;
  assert.deepEqual([initial.partyId, initial.amount, initial.lines], [seller, "70.00", [{ sourceKind: "payment", sourceId: paid.id, amount: "70.00" }]]);
  // 300 paid in advance: 70 of it is this refund's.
  assert.match(page, new RegExp(`${paid.paymentNumber}[\\s\\S]*AED.300\\.00[\\s\\S]*AED.300\\.00[\\s\\S]*value="70\\.00"`));
  assert.match(page, /Save changes/);
  await assert.rejects(edit("customer", fromSeller.id), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
  await assert.rejects(edit("supplier", fromSeller.id, await member({ purchases: ["view"] })), /PERMISSION_DENIED/);
  refunds.voidRefund(b, u, "supplier", fromSeller.id);
  await assert.rejects(edit("supplier", fromSeller.id), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/, "a void refund is not edited");
});

test("the amount of a refund and its lines always say the same", () => {
  const credit = (id: string, date: string, balanceMinor: number, minorUnit = 2) => ({ id, documentNumber: id, counterpartyId: "p", invoiceDate: date, dueDate: "", totalMinor: balanceMinor, balanceMinor, currencyCode: "AED", minorUnit });
  const credits = [credit("new", "2026-03-03", 5_000), credit("old", "2026-03-01", 2_050), credit("used", "2026-02-01", 0)];
  assert.deepEqual(allocateFifo(credits, 3_000), { old: "20.50", new: "9.50" }, "oldest first, nothing on a used-up credit");
  for (const minor of [1, 2_049, 2_050, 2_051, 7_050]) {
    const spread = allocateFifo(credits, minor);
    assert.equal(computeAllocationTotals("", spread, credits, 2).totalAllocatedMinor, minor);
  }
  assert.equal(computeAllocationTotals("", allocateFifo(credits, 7_051), credits, 2).totalAllocatedMinor, 7_050, "more than the credits can't be spread");
  assert.deepEqual(allocateFifo([credit("fils", "2026-03-01", 1_234, 3)], 1_000), { fils: "1.000" });
});

test("more than the credit there is, or none at all, is refused with what to do about it", async () => {
  const page = async (side: "customer" | "supplier", partyId: string, amount: string, lines: { sourceKind: "payment"; sourceId: string; amount: string }[] = []) => {
    const { minorUnitOf, ...data } = getRefundFormData(b, u, side, "AED");
    assert.equal(minorUnitOf("AED"), 2);
    return (await html(u, `/b/${b}/sales/receipts/new`, createElement(RefundForm, { businessId: b, side, ...data, initial: { partyId, amount, lines, date: LATER, bankAccountId: bank.ledger, currencyCode: "AED" } }))).replaceAll("<!-- -->", "");
  };
  const text = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/\u00a0/g, " ");
  const stranger = idOf(createSupplier(b, u, { name: "New Supplier" } as never));
  const none = await page("supplier", stranger, "");
  assert.match(text(none), /New Supplier owes you nothing in AED\. Make a debit note first\./);
  assert.ok(none.includes(`href="/b/${b}/purchases/debit-notes/new?supplierId=${stranger}&amp;cancelTo=%2Fsales%2Freceipts%2Fnew"`));

  const left = createSupplierPayment(b, u, { ...base, supplierId: stranger, amount: "50.00" } as never);
  const line = (amount: string) => [{ sourceKind: "payment" as const, sourceId: left.id, amount }];
  assert.match(text(await page("supplier", stranger, "50.01", line("50.00"))), /AED 50\.01 is more than New Supplier owes you\. Make a debit note for the rest first\./);
  assert.match(await page("supplier", stranger, "50.01", line("50.00")), /<button[^>]*disabled=""[^>]*>[^<]*Post refund/);
  assert.match(text(await page("supplier", stranger, "50.01", line("50.01"))), /Only AED 50\.00 is left\./);
  const exact = await page("supplier", stranger, "50.00", line("50.00"));
  assert.ok(!/more than|is left\./.test(text(exact)) && !/<button[^>]*disabled=""[^>]*>[^<]*Post refund/.test(exact));

  const newcomer = idOf(createCustomer(b, u, { name: "New Customer" } as never));
  assert.match(text(await page("customer", newcomer, "")), /You owe New Customer nothing in AED\. Make a credit note first\./);
  assert.ok((await page("customer", newcomer, "")).includes(`href="/b/${b}/sales/credit-notes/new?customerId=${newcomer}&amp;cancelTo=%2Fsales%2Freceipts%2Fnew"`));
});

const plain = (markup: string) => markup.replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");

test("other money: the account is chosen, and a line without a description takes the one above", async () => {
  type Initial = { lines: { accountId: string; description: string; amount: string }[] } & Record<string, unknown>;
  for (const [list, kind] of [["receipts", { from: "other" }], ["payments", { to: "other" }]] as const) {
    const initial = initialOf(await newPage(list, { ...kind, description: "Owner put money in", amount: "1000" }))! as Initial;
    assert.deepEqual([initial.description, initial.lines[0]!.accountId, initial.lines[0]!.description, initial.lines[0]!.amount], ["Owner put money in", "", "", "1000"]);
    const page = await form(list, kind);
    assert.match(page, new RegExp(`>${list === "receipts" ? "Paid into" : "Paid from"}<`));
    assert.match(plain(page), list === "receipts" ? /Post receipt/ : /Post payment/);
    const refused = bankTransactionInputSchema.safeParse({ ...initial, description: "x" });
    assert.deepEqual(refused.error?.issues.map((issue) => issue.message), ["Choose an account"]);
  }
  // Opened from Banking it is asked for as well: money in never starts as a cost.
  const { default: NewBankTransactionPage } = await import("../../src/app/b/[businessId]/banking/transactions/new/page");
  for (const type of ["money_in", "money_out"]) {
    const node = await asUser(u, () => NewBankTransactionPage({ params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({ type, accountId: bank.id }) }), "render");
    assert.equal((initialOf(node)! as Initial).lines[0]!.accountId, "");
  }

  const id = other("money_in", "0", { description: "  Till ", lines: [
    { accountId: income, taxCodeId: "tax-out-of-scope", amount: "7.00" },
    { accountId: income, taxCodeId: "tax-out-of-scope", description: "   ", amount: "8.00" },
    { accountId: income, taxCodeId: "tax-out-of-scope", description: "Scrap", amount: "9.00" },
  ] });
  assert.deepEqual(getBankTransaction(b, u, id)!.lines.map((line) => line.description), ["Till", "Till", "Scrap"]);
});

test("other money leads back to Receipts or Payments, and says only what applies to it", async () => {
  const { default: TransactionPage } = await import("../../src/app/b/[businessId]/banking/transactions/[transactionId]/page");
  const { default: EditTransactionPage } = await import("../../src/app/b/[businessId]/banking/transactions/[transactionId]/edit/page");
  const { saveBankTransactionAction } = await import("../../src/modules/banking/actions");
  const open = async (transactionId: string) => await html(u, `/b/${b}/banking/transactions/${transactionId}`, await asUser(u, () => TransactionPage({ params: Promise.resolve({ businessId: b, transactionId }) }), "render"));
  const trail = (page: string) => plain(page.slice(page.indexOf('aria-label="Breadcrumb"'), page.indexOf("</nav>")));
  const moneyIn = await open(nameless);
  assert.match(trail(moneyIn), /Receipts/);
  assert.ok(moneyIn.includes(`href="/b/${b}/sales/receipts"`));
  assert.match(plain(moneyIn), /Paid into Money bank/);
  assert.doesNotMatch(plain(moneyIn), /Emirate/, "only with the standard rate");
  const waiting = other("money_out", "6.00", {}, "draft");
  const moneyOut = await open(waiting);
  assert.match(trail(moneyOut), /Payments/);
  assert.match(plain(moneyOut), /Paid from Money bank/);
  assert.ok(!/Emirate|Source|Entered by hand/.test(plain(moneyOut)));
  const edit = await html(u, `/b/${b}/banking/transactions/${waiting}/edit`, await asUser(u, () => EditTransactionPage({ params: Promise.resolve({ businessId: b, transactionId: waiting }) }), "render"));
  assert.match(trail(edit), /Payments .*Edit/);
  assert.match(plain(edit), /Edit payment DRAFT-PAY-\d+/);

  for (const [type, message] of [["money_in", "Receipt posted"], ["money_out", "Payment posted"]] as const) {
    const input = { ...bankTransactionToInput(getBankTransaction(b, u, waiting)!), type };
    const redirected = await asUser(u, () => saveBankTransactionAction(b, null, "post", input)).then(() => "", (error: { digest?: string }) => error.digest ?? String(error));
    assert.ok(redirected.includes(`notice=${message.replace(" ", "+")}`), redirected);
  }
});

test("the menu marks the entry a page belongs to", () => {
  const marked = (path: string) => primaryNav.flatMap((group) => group.items).filter((item) => isNavItemActive(item, path)).map((item) => item.label);
  for (const [path, label] of [
    ["/sales/refunds/1", "Payments"], ["/purchases/refunds/1/edit", "Receipts"], ["/payroll/items", "Payslips"], ["/payroll/departments", "Employees"], ["/banking/transfers/1", "Account transfers"],
    ["/sales/receipts", "Receipts"], ["/purchases/payments/new", "Payments"], ["/payroll/payments/1", "Salary payments"], ["/overview", "Overview"],
  ] as const) assert.deepEqual(marked(path), [label], path);
  for (const path of ["/overview/x", "/sales/receiptsx", "/settings", ""]) assert.deepEqual(marked(path), [], path);
});

test("the amount in the base currency starts hidden while it only repeats the amount", async () => {
  const { MoneyDocumentTable } = await import("../../src/modules/settlement/money-document-table");
  const { NuqsTestingAdapter } = await import("nuqs/adapters/testing");
  const table = async (query: object, serverSnapshot: Record<string, boolean> = {}) => {
    const page = listDocuments("receipts", b, u, query, {});
    assert.ok(page.total > 0);
    const list = createElement(MoneyDocumentTable, { list: "receipts", businessId: b, baseCurrency: "AED", page, serverSnapshot });
    const markup = await html(u, `/b/${b}/sales/receipts`, createElement(NuqsTestingAdapter, null, list));
    return { column: />In AED</.test(markup), total: markup.includes("Total in AED"), headers: plain(markup.slice(markup.indexOf("<thead"), markup.indexOf("</thead>"))) };
  };
  const dirhams = await table({ q: received.paymentNumber });
  assert.deepEqual([dirhams.column, dirhams.total], [false, false]);
  assert.match(dirhams.headers, /Paid into/);
  const mixed = await table({});
  assert.deepEqual([mixed.column, mixed.total], [true, true], "one receipt is in dollars");
  assert.equal((await table({ q: received.paymentNumber }, { base_amount_minor: true })).column, true, "ticked under Columns, it stays");
  assert.equal((await table({}, { base_amount_minor: false })).column, false, "and off stays off");
});

test("a receipt or payment being edited shows what was refunded, and offers only the rest as credit", async () => {
  const { default: EditReceiptPage } = await import("../../src/app/b/[businessId]/sales/receipts/[receiptId]/edit/page");
  const { default: EditPaymentPage } = await import("../../src/app/b/[businessId]/purchases/payments/[paymentId]/edit/page");
  const receipt = createReceipt(b, u, { ...base, customerId: buyer, amount: "1300.00" } as never);
  const payment = createSupplierPayment(b, u, { ...base, supplierId: seller, amount: "1300.00" } as never);
  const editReceipt = async () => plain(await html(u, "/x", await asUser(u, () => EditReceiptPage({ params: Promise.resolve({ businessId: b, receiptId: receipt.id }) }), "render")));
  const editPayment = async () => plain(await html(u, "/x", await asUser(u, () => EditPaymentPage({ params: Promise.resolve({ businessId: b, paymentId: payment.id }) }), "render")));
  for (const text of [await editReceipt(), await editPayment()]) assert.ok(!text.includes("Refunded") && /Unused AED 1,300\.00/.test(text), text);
  refund("customer", receipt.id, "100.00");
  refund("supplier", payment.id, "100.00");
  assert.match(await editReceipt(), /Refunded AED 100\.00 Unused AED 1,200\.00/);
  assert.match(await editPayment(), /Refunded AED 100\.00 Unused AED 1,200\.00/);
  for (const text of [await editReceipt(), await editPayment()]) assert.ok(!text.includes("Includes AED"), "said once");
  assert.match(await editReceipt(), /AED 100\.00 of REC-\d+ was paid back with CRF-\d+ ?, so the customer stays\./);
  assert.match(await editPayment(), /AED 100\.00 of PAY-\d+ was paid back with SRF-\d+ ?, so the supplier stays\./);
  assert.deepEqual(computeAllocationTotals("13", { a: "12.01" }, [{ id: "a", documentNumber: "a", counterpartyId: "p", invoiceDate: DAY, dueDate: "", totalMinor: 5_000, balanceMinor: 5_000, currencyCode: "AED", minorUnit: 2 }], 2, 100), { totalAmountMinor: 1_300, totalAllocatedMinor: 1_201, unallocatedMinor: 0, isOverAllocated: true });
});

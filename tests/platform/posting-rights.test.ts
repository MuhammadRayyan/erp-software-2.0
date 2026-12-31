import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { Writable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement, type ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";
import { withApprovals } from "../support/approvals";

// The right to post, on its own: whoever has it posts a draft as it was saved
// and changes nothing; whoever has not keeps drafts. Pages offer Post, Edit and
// "Record …" by the same rules the server applies, and a refusal names the
// right and the module as Users does.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-posting-rights-")),
  BETTER_AUTH_SECRET: "posting-rights-secret-0123456789-0123456789",
  NODE_ENV: "test",
});
delete process.env.ERP_APPROVALS;
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { auth } = await import("../../src/core/auth/auth");
const { seedDemoData } = await import("../../src/core/db/seed");
const { closeAllBusinessConnections, getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { describeLog } = await import("../../src/core/logging/describe-log");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { permissionRefusal } = await import("../../src/core/permissions/module-access");
const { assertMutationPermission } = await import("../../src/core/permissions/mutation-permissions");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const { requirePermission } = await import("../../src/core/permissions/require-module");
const { PermissionsProvider } = await import("../../src/components/permissions-provider");
const { TooltipProvider } = await import("../../src/components/ui/tooltip");
const { saveApprovalRules } = await import("../../src/modules/approvals/approval-policy");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const banking = await import("../../src/modules/banking/bank-transaction-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const salesOrders = await import("../../src/modules/sales-orders/sales-order-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const credits = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debits = await import("../../src/modules/debit-notes/debit-note-service");
const advances = await import("../../src/modules/payroll/services/advance-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { MoneyFormPage } = await import("../../src/modules/settlement/money-form-page");
const { MoneyListPage } = await import("../../src/modules/settlement/money-list-page");
const { getSystemSqlite } = await import("../../src/core/db/system");
const action = {
  invoice: await import("../../src/modules/sales-invoices/actions"),
  bill: await import("../../src/modules/purchase-invoices/actions"),
  order: await import("../../src/modules/purchase-orders/actions"),
  receipt: await import("../../src/modules/receipts/actions"),
  payment: await import("../../src/modules/supplier-payments/actions"),
  refund: await import("../../src/modules/settlement/refund-actions"),
  credit: await import("../../src/modules/sales-credit-notes/actions"),
  debit: await import("../../src/modules/debit-notes/actions"),
  bank: await import("../../src/modules/banking/actions"),
};
type Page = (props: never) => Promise<ReactNode>;
const page = {
  forbidden: (await import("../../src/app/b/[businessId]/forbidden/page")).default as Page,
  invoice: (await import("../../src/app/b/[businessId]/sales/invoices/[invoiceId]/page")).default as Page,
  bill: (await import("../../src/app/b/[businessId]/purchases/invoices/[invoiceId]/page")).default as Page,
  receipt: (await import("../../src/app/b/[businessId]/sales/receipts/[receiptId]/page")).default as Page,
  credit: (await import("../../src/app/b/[businessId]/sales/credit-notes/[creditNoteId]/page")).default as Page,
  order: (await import("../../src/app/b/[businessId]/sales/orders/[orderId]/page")).default as Page,
  advance: (await import("../../src/app/b/[businessId]/payroll/advances/[advanceId]/page")).default as Page,
  bank: (await import("../../src/app/b/[businessId]/banking/transactions/[transactionId]/page")).default as Page,
};

const admin = (await seedDemoData()).admin.id;
const b = createBusiness({ name: "Posting LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, admin).id;
test.after(closeAllBusinessConnections);
const db = () => getBusinessDb(b, admin).sqlite;
const pluck = <T>(sql: string, ...params: unknown[]) => db().prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const DAY = "2026-03-10";
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1");
const bankId = saveBankAccount(b, admin, { name: "Bank", currencyCode: "AED" } as never) as unknown as string;
const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bankId);
const customerId = idOf(createCustomer(b, admin, { name: "Customer" } as never));
const supplierId = idOf(createSupplier(b, admin, { name: "Supplier" } as never));

const member = async (capabilities: Record<string, string[]>) => (await createAndAddBusinessUser(b, admin, {
  name: "Member", email: `${randomUUID()}@posting.test`, password: "password123", role: "standard", capabilities,
} as never)).userId;
const everywhere = (actions: string[]) => member(Object.fromEntries(["sales", "purchases", "banking", "payroll"].map((key) => [key, actions])));
/** Checks and posts what others type. */
const poster = await everywhere(["view", "post"]);
/** Types, and posts nothing. */
const typist = await everywhere(["view", "create", "edit"]);
const viewer = await everywhere(["view"]);

const line = (unitPrice: string) => ({ description: "Work", quantity: "3", unitPrice, taxCodeId: "tax-out-of-scope", salesAccountId: income, expenseAccountId: expense });
const invoiceInput = (amount: string) => ({ customerId, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)] }) as never;
const billInput = (amount: string, supplierInvoiceNumber = randomUUID().slice(0, 8)) => ({ supplierId, supplierInvoiceNumber, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)] }) as never;
const orderInput = (party: object, amount: string) => ({ ...party, date: DAY, lines: [line(amount)] }) as never;
const moneyInput = (party: object, amount: string) => ({ ...party, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, allocations: [] }) as never;
const invoice = idOf(invoices.createInvoice(b, admin, invoiceInput("500.00"), "post"));
const bill = idOf(bills.savePurchaseInvoice(b, admin, billInput("500.00"), "post"));
const overpaid = receipts.createReceipt(b, admin, moneyInput({ customerId }, "9000.00")).id;
const refundInput = (amount: string) => ({ date: DAY, bankAccountId: bank, lines: [{ sourceKind: "payment", sourceId: overpaid, amount }] }) as never;
const creditInput = (amount: string) => ({ customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoice, date: DAY, reason: "Returned", lines: [line(amount)] }) as never;
const debitInput = (amount: string) => ({ supplierId, purchaseInvoiceId: bill, date: DAY, lines: [line(amount)] }) as never;
const bankInput = (type: "money_in" | "money_out", amount: string, extra: object = {}) => ({ bankAccountId: bankId, date: DAY, type, contactName: "Owner", reference: "R-1", description: "Other money", lines: [{ accountId: type === "money_in" ? income : expense, taxCodeId: "tax-out-of-scope", description: "Other", amount }], ...extra }) as never;

/** A receipt, payment or refund has no draft of its own: one that waited for approval is a draft once approvals are off. */
const draftOf = (table: string, make: () => string) => {
  const id = make();
  db().prepare(`UPDATE ${table} SET document_status = 'draft' WHERE id = ?`).run(id);
  return id;
};
type Answer = { error?: string };
/** Every document with Post on its page: how its draft is made, posted (from the page, and by the service) and changed. */
const documents: Record<string, { table: string; status?: string; draft: () => string; act: (id: string) => Promise<Answer>; post: (user: string, id: string) => unknown; change: (user: string, id: string) => unknown; module: string }> = {
  "sales invoice": {
    table: "sales_invoices", module: "Sales & invoicing", draft: () => idOf(invoices.createInvoice(b, typist, invoiceInput("33.33"), "draft")),
    act: (id) => action.invoice.postInvoiceAction(b, id), post: (user, id) => invoices.postInvoice(b, user, id), change: (user, id) => invoices.updateInvoice(b, user, id, invoiceInput("1.00"), "post"),
  },
  "purchase invoice": {
    table: "purchase_invoices", module: "Purchases", draft: () => idOf(bills.savePurchaseInvoice(b, typist, billInput("33.33"), "draft")),
    act: (id) => action.bill.postPurchaseInvoiceAction(b, id), post: (user, id) => bills.postPurchaseInvoiceDoc(b, user, id), change: (user, id) => bills.savePurchaseInvoice(b, user, billInput("1.00"), "post", id),
  },
  "purchase order": {
    table: "purchase_orders", status: "issued", module: "Purchases", draft: () => idOf(purchaseOrders.savePurchaseOrder(b, typist, orderInput({ supplierId }, "33.33"), "draft")),
    act: (id) => action.order.issuePurchaseOrderAction(b, id), post: (user, id) => purchaseOrders.issuePurchaseOrder(b, user, id), change: (user, id) => purchaseOrders.savePurchaseOrder(b, user, orderInput({ supplierId }, "1.00"), "issue", id),
  },
  receipt: {
    table: "receipts", module: "Sales & invoicing", draft: () => draftOf("receipts", () => withApprovals(() => receipts.createReceipt(b, waits, moneyInput({ customerId }, "12.34")).id)),
    act: (id) => action.receipt.submitOrPostDraftReceiptAction(b, id), post: (user, id) => receipts.submitOrPostDraftReceipt(b, user, id), change: (user, id) => receipts.updateReceipt(b, user, id, moneyInput({ customerId }, "1.00")),
  },
  payment: {
    table: "supplier_payments", module: "Purchases", draft: () => draftOf("supplier_payments", () => withApprovals(() => payments.createSupplierPayment(b, waits, moneyInput({ supplierId }, "12.34")).id)),
    act: (id) => action.payment.submitOrPostDraftSupplierPaymentAction(b, id), post: (user, id) => payments.submitOrPostDraftSupplierPayment(b, user, id), change: (user, id) => payments.updateSupplierPayment(b, user, id, moneyInput({ supplierId }, "1.00")),
  },
  refund: {
    table: "customer_refunds", module: "Sales & invoicing", draft: () => draftOf("customer_refunds", () => withApprovals(() => refunds.createRefund(b, waits, "customer", refundInput("12.34")).id)),
    act: (id) => action.refund.submitOrPostDraftRefundAction(b, "customer", id), post: (user, id) => refunds.submitOrPostDraftRefund(b, user, "customer", id), change: (user, id) => refunds.updateRefund(b, user, "customer", id, refundInput("1.00")),
  },
  "credit note": {
    table: "sales_credit_notes", module: "Sales & invoicing", draft: () => idOf(credits.saveCreditNote(b, typist, creditInput("3.33"), "draft")),
    act: (id) => action.credit.postDraftCreditNoteAction(b, id), post: (user, id) => credits.postDraftCreditNote(b, user, id), change: (user, id) => credits.saveCreditNote(b, user, creditInput("1.00"), "post", id),
  },
  "debit note": {
    table: "debit_notes", module: "Purchases", draft: () => idOf(debits.saveDebitNote(b, typist, debitInput("3.33"), "draft")),
    act: (id) => action.debit.postDraftDebitNoteAction(b, id), post: (user, id) => debits.postDraftDebitNote(b, user, id), change: (user, id) => debits.saveDebitNote(b, user, debitInput("1.00"), "post", id),
  },
  "other money": {
    table: "bank_transactions", module: "Banking & accounts", draft: () => idOf(banking.saveBankTransaction(b, typist, bankInput("money_out", "44.44"), "draft")),
    act: (id) => action.bank.postDraftBankTransactionAction(b, id), post: (user, id) => banking.postDraftBankTransaction(b, user, id), change: (user, id) => banking.saveBankTransaction(b, user, bankInput("money_out", "1.00"), "post", id),
  },
};
/** Always needs approval, while approvals are on. */
const waits = (await createAndAddBusinessUser(b, admin, { name: "Waits", email: "waits@posting.test", password: "password123", role: "standard", requiresApproval: true, capabilities: { sales: ["view", "create", "edit"], purchases: ["view", "create", "edit"] } } as never)).userId;
const DENIED = /PERMISSION_DENIED: /;
/** The document without what posting itself sets. */
const contents = (table: string, id: string) => {
  const row = db().prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(row).filter(([column]) => !/status|_at$|number|journal|exchange_rate_date|carrying/.test(column)).map(([column, value]) => [column, value === "" ? null : value]));
};
const statusOf = (table: string, id: string) => pluck<string>(`SELECT ${table === "purchase_orders" ? "status" : "document_status"} FROM ${table} WHERE id = ?`, id);

const asUser = <T>(userId: string, run: () => Promise<T>, phase: "render" | "action" = "render"): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@posting.test", status: "active" }, session: { id: "s", userId } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase, headers: new Headers(), cookies: { get: () => undefined, getAll: () => [], has: () => false } } as never, run)) as Promise<T>;
};
const html = (userId: string, address: string, node: ReactNode): Promise<string> => {
  const access = getBusinessAccess(b, userId)!;
  const permissions: Parameters<typeof PermissionsProvider>[0] = { capabilities: access.capabilities, isAdministrator: access.membership.role === "administrator", requiresApproval: access.requiresApproval, children: createElement(TooltipProvider, null, node) };
  const tree = createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(PathnameContext.Provider, { value: `/b/${b}${address}` },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, createElement(NuqsTestingAdapter, null, createElement(PermissionsProvider, permissions)))));
  return new Promise((resolve, reject) => {
    let markup = "";
    const sink = new Writable({ write(chunk, _encoding, done) { markup += chunk; done(); }, final(done) { resolve(markup); done(); } });
    const stream = renderToPipeableStream(tree, { onAllReady: () => { stream.pipe(sink); }, onError: reject, onShellError: reject });
  });
};
const open = (load: Page, userId: string, address: string, params: object) =>
  asUser(userId, async () => html(userId, address, await load({ params: Promise.resolve({ businessId: b, ...params }), searchParams: Promise.resolve({}) } as never)));
const plain = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

for (const [name, { table, status = "posted", module, draft, act, post, change }] of Object.entries(documents)) {
  test(`${name}: posting a draft as it was saved takes Post alone, changing it does not`, async () => {
    const fromPage = draft();
    const before = contents(table, fromPage);
    assert.equal(statusOf(table, fromPage), "draft");

    const refusal = `You don't have the right to post in ${module}. Ask an administrator.`;
    for (const user of [typist, viewer]) {
      assert.throws(() => post(user, fromPage), DENIED);
      // One's own expense could be posted with either right.
      assert.equal((await asUser(user, () => act(fromPage), "action")).error?.replace(/(Banking & accounts) or Purchases/, "$1"), refusal);
    }
    assert.throws(() => change(poster, fromPage), (error: Error) => DENIED.test(error.message) && error.message.includes(`right to edit in ${module}`));
    assert.deepEqual([statusOf(table, fromPage), contents(table, fromPage)], ["draft", before], "a refusal leaves the draft as it was");

    assert.equal((await asUser(poster, () => act(fromPage), "action")).error, undefined);
    assert.deepEqual([statusOf(table, fromPage), contents(table, fromPage)], [status, before]);
    const byService = draft();
    post(poster, byService);
    assert.equal(statusOf(table, byService), status);
    // Posted, it is still not theirs to change.
    assert.throws(() => change(poster, byService), DENIED);
    assert.ok(Object.values(reconcileBusinessDatabase(db())).every((count) => count === 0));
  });
}

test("several drafts posted from the list", async () => {
  const drafts = [documents["sales invoice"]!.draft(), documents["sales invoice"]!.draft()];
  await assert.rejects(asUser(typist, () => action.invoice.batchPostInvoicesAction(b, drafts), "action"), DENIED);
  const result = await asUser(poster, () => action.invoice.batchPostInvoicesAction(b, drafts), "action");
  assert.deepEqual([result.postedCount, result.errors], [2, []]);
  const billed = await asUser(poster, () => action.bill.batchPostPurchaseInvoicesAction(b, [documents["purchase invoice"]!.draft()]), "action");
  assert.deepEqual([billed.postedCount, billed.errors], [1, []]);
});

test("with approvals on: sending a draft for approval still takes Edit, posting it Post", () => {
  saveApprovalRules(b, admin, [{ entityType: "sales_invoice", isEnabled: true, thresholdMinor: 9_000, requireCheckerSeparation: true }]);
  const [small, large] = ["10.00", "33.33"].map((amount) => idOf(invoices.createInvoice(b, typist, invoiceInput(amount), "draft")));
  withApprovals(() => {
    assert.equal(invoices.postInvoice(b, poster, small!), "posted", "below the amount of the rule");
    assert.throws(() => invoices.postInvoice(b, poster, large!), /right to edit/);
    assert.throws(() => invoices.postInvoice(b, poster, large!, "submit_approval"), /right to edit/);
    assert.equal(statusOf("sales_invoices", large!), "draft");
    assert.equal(invoices.postInvoice(b, typist, large!, "submit_approval"), "pending_approval");
  });
});

test("a draft says who can finish it, to those who can't; a posted document doesn't", async () => {
  const HINT = /Someone with the right to post in ([^<]+?) can (post|issue) this\./;
  const invoice = (intent: "draft" | "post") => idOf(invoices.createInvoice(b, admin, invoiceInput("10.00"), intent));
  const said = async (which: Page, user: string, address: string, params: Record<string, string>) => HINT.exec((await open(which, user, address, params)).replaceAll("&amp;", "&"))?.slice(1);
  const [draft, posted] = [invoice("draft"), invoice("post")];
  for (const user of [typist, viewer]) assert.deepEqual(await said(page.invoice, user, `/sales/invoices/${draft}`, { invoiceId: draft }), ["Sales & invoicing", "post"]);
  for (const user of [admin, poster]) assert.equal(await said(page.invoice, user, `/sales/invoices/${draft}`, { invoiceId: draft }), undefined);
  assert.equal(await said(page.invoice, typist, `/sales/invoices/${posted}`, { invoiceId: posted }), undefined);
  const order = idOf(salesOrders.saveSalesOrder(b, admin, orderInput({ customerId }, "5.00"), "draft"));
  assert.deepEqual(await said(page.order, typist, `/sales/orders/${order}`, { orderId: order }), ["Sales & invoicing", "issue"]);
  const money = idOf(banking.saveBankTransaction(b, admin, bankInput("money_in", "7.00"), "draft"));
  assert.equal((await said(page.bank, typist, `/banking/transactions/${money}`, { transactionId: money }))?.[1], "post");
});

test("a draft of other money is posted from its page: same lines, VAT and bank statement line", async () => {
  const vat = pluck<string>("SELECT id FROM tax_codes WHERE direction = 'purchases' AND rate_basis_points = 500 AND vat_category = 'standard' AND is_active = 1 LIMIT 1");
  const id = idOf(banking.saveBankTransaction(b, typist, bankInput("money_out", "105.00", { lines: [{ accountId: expense, taxCodeId: vat, description: "Fuel", amount: "105.00" }, { accountId: expense, taxCodeId: "tax-out-of-scope", description: "Tip", amount: "0.05" }] }), "draft"));
  const lines = () => db().prepare("SELECT account_id, tax_code_id, description, net_amount_minor, tax_amount_minor, gross_amount_minor FROM bank_transaction_lines WHERE bank_transaction_id = ? ORDER BY position").all(id);
  const before = lines();
  const address = `/banking/transactions/${id}`;
  for (const [user, label] of [[admin, "Post payment"], [poster, "Post payment"], [typist, null], [viewer, null]] as const) {
    assert.equal(/Post payment/.test(await open(page.bank, user, address, { transactionId: id })), label !== null);
  }
  const income = idOf(banking.saveBankTransaction(b, typist, bankInput("money_in", "7.00"), "draft"));
  assert.match(await open(page.bank, poster, `/banking/transactions/${income}`, { transactionId: income }), /Post receipt/);

  assert.deepEqual(await asUser(poster, () => action.bank.postDraftBankTransactionAction(b, id), "action"), {});
  assert.deepEqual(lines(), before);
  assert.deepEqual(db().prepare("SELECT debit_minor, credit_minor FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'bank_transaction' AND e.source_id = ? ORDER BY l.position").raw().all(id), [[10_000, 0], [500, 0], [5, 0], [0, 10_505]]);
  assert.doesNotMatch(await open(page.bank, poster, address, { transactionId: id }), /Post payment/);
  assert.match((await asUser(poster, () => action.bank.postDraftBankTransactionAction(b, id), "action")).error!, /Only a draft/);
  assert.match((await asUser(poster, () => action.bank.postDraftBankTransactionAction(b, "none"), "action")).error!, /not found/);

  // With approvals on, whoever needs one is told to ask instead.
  saveApprovalRules(b, admin, [{ entityType: "receipt", isEnabled: true, thresholdMinor: 0, requireCheckerSeparation: true }]);
  await withApprovals(async () => {
    const markup = await open(page.bank, poster, `/banking/transactions/${income}`, { transactionId: income });
    assert.ok(/Ask an approver to post this/.test(markup) && !/Post receipt/.test(markup));
    assert.throws(() => banking.postDraftBankTransaction(b, poster, income), /Ask an approver/);
  });
});

test("Edit is offered on a posted document only to people who may post it again", async () => {
  const employeeId = idOf(saveEmployee(b, admin, { name: "Worker", joiningDate: "2024-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 100_000 }] } as never));
  const advance = (intent: "draft" | "post") => advances.saveAdvance(b, admin, { employeeId, date: DAY, amountMinor: 10_000, bankAccountId: bankId, deductFrom: "2035-01" } as never, intent);
  const order = (intent: "draft" | "issue") => idOf(salesOrders.saveSalesOrder(b, admin, orderInput({ customerId }, "5.00"), intent));
  const invoiceAs = (intent: "draft" | "post") => idOf(invoices.createInvoice(b, admin, invoiceInput("5.00"), intent));
  const billAs = (intent: "draft" | "post") => idOf(bills.savePurchaseInvoice(b, admin, billInput("5.00"), intent));
  const creditAs = (intent: "draft" | "post") => idOf(credits.saveCreditNote(b, admin, creditInput("1.00"), intent));
  const checks: [Page, string, string, string, string][] = [
    [page.invoice, "/sales/invoices", "invoiceId", invoiceAs("draft"), invoiceAs("post")],
    [page.bill, "/purchases/invoices", "invoiceId", billAs("draft"), billAs("post")],
    [page.receipt, "/sales/receipts", "receiptId", documents.receipt!.draft(), receipts.createReceipt(b, admin, moneyInput({ customerId }, "5.00")).id],
    [page.credit, "/sales/credit-notes", "creditNoteId", creditAs("draft"), creditAs("post")],
    [page.order, "/sales/orders", "orderId", order("draft"), order("issue")],
    [page.advance, "/payroll/advances", "advanceId", advance("draft"), advance("post")],
  ];
  const editor = await everywhere(["view", "edit", "post"]);
  for (const [load, list, param, draft, posted] of checks) {
    const offersEdit = async (user: string, id: string) => (await open(load, user, `${list}/${id}`, { [param]: id })).includes(`${list}/${id}/edit"`);
    assert.deepEqual([await offersEdit(typist, draft), await offersEdit(typist, posted)], [true, false], `${list}: without Post`);
    assert.deepEqual([await offersEdit(editor, draft), await offersEdit(editor, posted)], [true, true], `${list}: with Edit and Post`);
    assert.deepEqual([await offersEdit(poster, draft), await offersEdit(poster, posted)], [false, false], `${list}: without Edit`);
  }
});

test("Record receipt and Record payment are offered to whoever the form opens for", async () => {
  const seller = await member({ sales: ["view", "create", "edit"] });
  const teller = await member({ sales: ["view"], banking: ["view", "create"] });
  const cashier = await member({ sales: ["view", "create", "post"] });
  for (const [list, address, record] of [["receipts", "/sales/receipts", "Record receipt"], ["payments", "/purchases/payments", "Record payment"]] as const) {
    for (const [user, may] of [[seller, false], [viewer, false], [teller, true], [cashier, true], [admin, true]] as const) {
      const button = async () => plain(await asUser(user, async () => html(user, address, await MoneyListPage({ list, params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({}) })))).includes(record);
      const form = plain(await asUser(user, async () => html(user, `${address}/new`, await MoneyFormPage({ list, params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({}) }))));
      assert.deepEqual([await button(), !form.includes("Ask an administrator")], [may, may], `${list}, ${JSON.stringify(getBusinessAccess(b, user)!.capabilities.sales)}`);
    }
  }
  // Opened by its address, the page says which right is missing, and where.
  const refused = async (user: string, query: Record<string, string>) => /Ask an administrator for the right to [^.]*\./.exec(plain(await asUser(user, async () => html(user, "/sales/receipts/new", await MoneyFormPage({ list: "receipts", params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve(query) })))))?.[0];
  assert.equal(await refused(seller, {}), "Ask an administrator for the right to post in Sales & invoicing.");
  assert.equal(await refused(seller, { from: "customer" }), "Ask an administrator for the right to post in Sales & invoicing.");
  assert.equal(await refused(seller, { from: "supplier" }), "Ask an administrator for the right to create in Purchases.");
  assert.equal(await refused(await member({ sales: ["view"] }), {}), "Ask an administrator for the right to create in Sales & invoicing.");
  assert.equal(await refused(await member({ banking: ["view"], sales: ["view"] }), {}), "Ask an administrator for the right to create in Sales & invoicing or Banking & accounts.");
});

test("a refusal names the right and the module as Users does, wherever it comes from", async () => {
  const post = "You don't have the right to post in Sales & invoicing. Ask an administrator.";
  assert.equal(permissionRefusal("sales", "post"), post);
  assert.equal(permissionRefusal("sales", "approve"), post, "Approve and Post are one right, called Post");
  assert.equal(permissionRefusal("banking"), "You don't have the right to view Banking & accounts. Ask an administrator.");
  assert.equal(permissionRefusal("payments", "create"), "You don't have the right to create in Sales & invoicing, Purchases or Banking & accounts. Ask an administrator.");
  assert.equal(permissionRefusal("sales,delivery-notes"), "You don't have the right to view Sales & invoicing or Inventory. Ask an administrator.");
  assert.equal(permissionRefusal("settings", "backup"), "You don't have the right to back up and restore in Settings & administration. Ask an administrator.");
  assert.equal(permissionRefusal(undefined), "You don't have the right to view this page. Ask an administrator.");

  for (const right of ["post", "approve"]) {
    assert.throws(() => assertMutationPermission(b, typist, "sales", right), { message: `PERMISSION_DENIED: ${post}` });
    await assert.rejects(requirePermission(b, typist, "sales", right), { message: `PERMISSION_DENIED: ${post}` });
  }
  const forbidden = plain(await asUser(typist, async () => html(typist, "/forbidden", await page.forbidden({ params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({ module: "inventory" }) } as never))));
  assert.match(forbidden, /You can't open this page Ask an administrator for the right to view Inventory\. Go back/);
  assert.equal(describeLog({ level: "error", message: `Action failed: ${post}` }).cause, "The person did not have permission for this.");
});

test("suspended while the business was open: its settings say so too; a stranger goes to their businesses", async () => {
  const layout = (await import("../../src/app/b/[businessId]/settings/layout")).default as Page;
  const log = (await import("../../src/app/b/[businessId]/settings/activity-log/page")).default as Page;
  const sentTo = async (user: string, target: Page) => {
    try {
      await asUser(user, () => target({ children: null, params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({}) } as never));
      return null;
    } catch (error) {
      return String((error as { digest?: unknown }).digest).split(";")[2];
    }
  };
  const person = await everywhere(["view"]);
  assert.equal(await sentTo(person, layout), null);
  getSystemSqlite().prepare("UPDATE business_memberships SET status = 'suspended' WHERE user_id = ?").run(person);
  const stranger = await everywhere(["view"]);
  getSystemSqlite().prepare("DELETE FROM business_memberships WHERE user_id = ?").run(stranger);
  for (const target of [layout, log]) {
    assert.equal(await sentTo(person, target), `/b/${b}/forbidden`);
    assert.equal(await sentTo(stranger, target), "/businesses");
  }
});

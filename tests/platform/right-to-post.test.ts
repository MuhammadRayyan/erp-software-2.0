import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement, type ReactNode } from "react";
import { renderNode } from "../support/render-node";

// Receipts, payments and refunds are posted as they are saved, the other
// documents are kept as drafts until somebody posts them: who may post does so
// alone, who may not keeps the draft or is refused.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-right-to-post-")),
  BETTER_AUTH_SECRET: "right-to-post-secret-0123456789-0123456789",
  NODE_ENV: "test",
});
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { auth } = await import("../../src/core/auth/auth");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const { PermissionsProvider } = await import("../../src/components/permissions-provider");
const { TooltipProvider } = await import("../../src/components/ui/tooltip");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const credits = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debits = await import("../../src/modules/debit-notes/debit-note-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { MoneyFormPage } = await import("../../src/modules/settlement/money-form-page");

const seeded = await seedDemoData();
const b = seeded.business.id;
const admin = seeded.admin.id;
const db = () => getBusinessDb(b, admin).sqlite;
const pluck = <T>(sql: string, ...params: unknown[]) => db().prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const DAY = "2026-03-10";
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1");
const bankId = saveBankAccount(b, admin, { name: "Off bank", currencyCode: "AED" } as never) as unknown as string;
const bank = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", bankId);
const customerId = idOf(createCustomer(b, admin, { name: "Off Customer" } as never));
const supplierId = idOf(createSupplier(b, admin, { name: "Off Supplier" } as never));

const noPost = ["view", "create", "edit"];
const all = [...noPost, "delete", "post", "approve"];
const modules = ["sales", "purchases", "banking", "payroll"];
const member = async (actions: string[]) => (await createAndAddBusinessUser(b, admin, {
  name: "Member", email: `${randomUUID()}@off.test`, password: "password123", role: "standard", capabilities: Object.fromEntries(modules.map((key) => [key, actions])),
} as never)).userId;
const clerk = await member(all);
/** Without the right to post. */
const typist = await member(noPost);

type Type = "sales_invoice" | "purchase_invoice" | "purchase_order" | "receipt" | "supplier_payment" | "customer_refund" | "supplier_refund";
type Intent = "draft" | "post";
const line = (unitPrice: string) => ({ description: "Work", quantity: "1", unitPrice, taxCodeId: "tax-out-of-scope", salesAccountId: income, expenseAccountId: expense });
const invoiceInput = (amount: string) => ({ customerId, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)] }) as never;
const billInput = (amount: string, supplierInvoiceNumber = randomUUID().slice(0, 8)) => ({ supplierId, supplierInvoiceNumber, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)] }) as never;
const orderInput = (amount: string) => ({ supplierId, date: DAY, lines: [line(amount)] }) as never;
const moneyInput = (party: object, amount: string) => ({ ...party, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, allocations: [] }) as never;
const overpaid = {
  customer: receipts.createReceipt(b, admin, moneyInput({ customerId }, "9000.00")).id,
  supplier: payments.createSupplierPayment(b, admin, moneyInput({ supplierId }, "9000.00")).id,
};
const refundInput = (side: "customer" | "supplier", amount: string) => ({ date: DAY, bankAccountId: bank, lines: [{ sourceKind: "payment", sourceId: overpaid[side], amount }] }) as never;
const refundOf = (side: "customer" | "supplier") => ({
  create: (user: string) => refunds.createRefund(b, user, side, refundInput(side, "100.00")).id,
  edit: (user: string, id: string, amount: string) => refunds.updateRefund(b, user, side, id, refundInput(side, amount)),
  post: (user: string, id: string) => refunds.postDraftRefund(b, user, side, id),
  remove: (user: string, id: string) => refunds.deleteDraftRefund(b, user, side, id),
});
/** A receipt, payment or refund has no draft of its own: it is posted as it is saved. */
const documents: Record<Type, {
  create: (user: string, intent: Intent) => string;
  edit: (user: string, id: string, amount: string) => unknown;
  post: (user: string, id: string) => unknown;
  remove: (user: string, id: string) => unknown;
}> = {
  sales_invoice: {
    create: (user, intent) => idOf(invoices.createInvoice(b, user, invoiceInput("100.00"), intent)),
    edit: (user, id, amount) => invoices.updateInvoice(b, user, id, invoiceInput(amount), "draft"),
    post: (user, id) => invoices.postInvoice(b, user, id),
    remove: (user, id) => invoices.deleteInvoice(b, user, id),
  },
  purchase_invoice: {
    create: (user, intent) => idOf(bills.savePurchaseInvoice(b, user, billInput("100.00"), intent)),
    edit: (user, id, amount) => bills.savePurchaseInvoice(b, user, billInput(amount), "draft", id),
    post: (user, id) => bills.postPurchaseInvoiceDoc(b, user, id),
    remove: (user, id) => bills.deletePurchaseInvoice(b, user, id),
  },
  purchase_order: {
    create: (user, intent) => idOf(orders.savePurchaseOrder(b, user, orderInput("100.00"), intent === "post" ? "issue" : intent)),
    edit: (user, id, amount) => orders.savePurchaseOrder(b, user, orderInput(amount), "draft", id),
    post: (user, id) => orders.issuePurchaseOrder(b, user, id),
    remove: (user, id) => orders.deletePurchaseOrder(b, user, id),
  },
  receipt: {
    create: (user) => receipts.createReceipt(b, user, moneyInput({ customerId }, "100.00")).id,
    edit: (user, id, amount) => receipts.updateReceipt(b, user, id, moneyInput({ customerId }, amount)),
    post: (user, id) => receipts.postDraftReceipt(b, user, id),
    remove: (user, id) => receipts.deleteDraftReceipt(b, user, id),
  },
  supplier_payment: {
    create: (user) => payments.createSupplierPayment(b, user, moneyInput({ supplierId }, "100.00")).id,
    edit: (user, id, amount) => payments.updateSupplierPayment(b, user, id, moneyInput({ supplierId }, amount)),
    post: (user, id) => payments.postDraftSupplierPayment(b, user, id),
    remove: (user, id) => payments.deleteDraftSupplierPayment(b, user, id),
  },
  customer_refund: refundOf("customer"),
  supplier_refund: refundOf("supplier"),
};
const TYPES = Object.keys(documents) as Type[];
const statusOf = (type: Type, id: string) => pluck<string>(`SELECT ${type === "purchase_order" ? "status" : "document_status"} FROM ${type}s WHERE id = ?`, id);
const amountOf = (type: Type, id: string) => pluck<number>(`SELECT ${["sales_invoice", "purchase_invoice", "purchase_order"].includes(type) ? "total_minor" : "amount_minor"} FROM ${type}s WHERE id = ?`, id);
const DONE = (type: Type) => (type === "purchase_order" ? "issued" : "posted");
const DENIED = /PERMISSION_DENIED/;

for (const type of TYPES) {
  test(`${type}: posted and changed afterwards by whoever may post`, () => {
    for (const user of [admin, clerk]) {
      const id = documents[type].create(user, "draft");
      if (statusOf(type, id) === "draft") documents[type].post(user, id);
      assert.equal(statusOf(type, id), DONE(type));
      documents[type].edit(user, id, "250.00");
      assert.deepEqual([statusOf(type, id), amountOf(type, id)], [DONE(type), 25_000]);
    }
    reconcileBusinessDatabase(db());
  });
}

test("notes, other money and Refund or cancel by whoever may post", async () => {
  const { postDraftCreditNote, saveCreditNote } = credits;
  const { postDraftDebitNote, saveDebitNote } = debits;
  const invoice = documents.sales_invoice.create(clerk, "post");
  const creditInput = (amount: string) => ({ customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoice, date: DAY, reason: "Returned", lines: [line(amount)] }) as never;
  const credit = idOf(saveCreditNote(b, clerk, creditInput("10.00"), "draft"));
  postDraftCreditNote(b, clerk, credit);
  saveCreditNote(b, clerk, creditInput("20.00"), "post", credit);
  assert.deepEqual(db().prepare("SELECT document_status, total_minor FROM sales_credit_notes WHERE id = ?").raw().get(credit), ["posted", 2_000]);

  const bill = documents.purchase_invoice.create(clerk, "post");
  const debitInput = (amount: string) => ({ supplierId, purchaseInvoiceId: bill, date: DAY, lines: [line(amount)] }) as never;
  const debit = idOf(saveDebitNote(b, clerk, debitInput("10.00"), "draft"));
  postDraftDebitNote(b, clerk, debit);
  saveDebitNote(b, clerk, debitInput("20.00"), "post", debit);
  assert.deepEqual(db().prepare("SELECT document_status, total_minor FROM debit_notes WHERE id = ?").raw().get(debit), ["posted", 2_000]);

  for (const moneyType of ["money_in", "money_out"]) {
    const input = (amount: string) => ({ bankAccountId: bankId, date: DAY, type: moneyType, description: "Other", lines: [{ accountId: moneyType === "money_in" ? income : expense, taxCodeId: "tax-out-of-scope", description: "Other", amount }] }) as never;
    const id = idOf(saveBankTransaction(b, clerk, input("40.00"), "post"));
    assert.deepEqual(db().prepare("SELECT document_status, total_minor FROM bank_transactions WHERE id = ?").raw().get(id), ["posted", 4_000]);
  }

  for (const [side, type] of [["sales", "sales_invoice"], ["purchases", "purchase_invoice"]] as const) {
    const id = documents[type].create(clerk, "post");
    const open = getCancelPlan(b, clerk, side, id).outcomes.filter((outcome) => outcome.choice === "cancel" && !outcome.blocked);
    assert.ok(open.length, type);
    cancelOrCorrectInvoice(b, clerk, side, id, { choice: "cancel", way: open[0]!.way, reason: "Entered twice" });
  }
  reconcileBusinessDatabase(db());
});

test("salaries, advances and their repayment are recorded by whoever may post", async () => {
  const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
  const { savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
  const { getSalaryPayment, saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
  const { recordAdvanceRepayments, saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
  const BASIC = "item-basic-salary";
  const employeeId = idOf(saveEmployee(b, admin, { name: "Off Employee", joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: 100_000 }] } as never));
  const payslipId = idOf(savePayslip(b, admin, { employeeId, period: DAY.slice(0, 7), date: DAY, autoPost: true, lines: [{ itemId: BASIC, type: "earnings", description: "Basic salary", accountId: pluck("SELECT account_id FROM payslip_items WHERE id = ?", BASIC), amountMinor: 100_000 }] } as never));
  const salary = (amountMinor: number, extra: object = {}) => ({ date: DAY, bankAccountId: bankId, reference: "", notes: "", lines: [{ payslipId, amountMinor }], ...extra }) as never;

  const [kept] = saveSalaryPayment(b, typist, salary(10_000), "draft");
  assert.equal(getSalaryPayment(b, admin, kept!)!.payment.status, "draft", "without the right to post it is kept as a draft");
  assert.throws(() => saveSalaryPayment(b, typist, salary(10_000), "post"), DENIED);
  const [paid] = saveSalaryPayment(b, clerk, salary(50_000), "post");
  saveSalaryPayment(b, clerk, salary(60_000, { id: paid }), "post");
  assert.deepEqual([getSalaryPayment(b, admin, paid!)!.payment.status, getSalaryPayment(b, admin, paid!)!.payment.totalMinor], ["posted", 60_000]);

  const advance = saveAdvance(b, clerk, { employeeId, date: DAY, amountMinor: 10_000, bankAccountId: bankId, deductFrom: "2035-01" } as never, "post");
  recordAdvanceRepayments(b, clerk, { date: DAY, bankAccountId: bankId, reference: "", lines: [{ advanceId: advance, amountMinor: 4_000 }] });
  reconcileBusinessDatabase(db());
});

test("without the right to post: a draft is kept where there is one and nothing is posted", () => {
  for (const type of TYPES) {
    const { create, edit, post } = documents[type];
    if (["sales_invoice", "purchase_invoice", "purchase_order"].includes(type)) {
      const id = create(typist, "draft");
      edit(typist, id, "120.00");
      assert.throws(() => post(typist, id), DENIED, type);
      assert.deepEqual([statusOf(type, id), amountOf(type, id)], ["draft", 12_000], type);
    } else {
      const table = `${type}s`;
      const before = pluck<number>(`SELECT COUNT(*) FROM ${table}`);
      assert.throws(() => create(typist, "post"), DENIED, type);
      assert.equal(pluck<number>(`SELECT COUNT(*) FROM ${table}`), before, `${type}: nothing is left behind`);
    }
  }
});

// ---------------------------------------------------------------- screens

const asUser = <T>(userId: string, run: () => Promise<T>): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@off.test", status: "active" }, session: { id: "s", userId } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "render", headers: new Headers() } as never, run)) as Promise<T>;
};
const html = (userId: string, address: string, node: ReactNode) => {
  const access = getBusinessAccess(b, userId)!;
  const permissions: Parameters<typeof PermissionsProvider>[0] = { capabilities: access.capabilities, isAdministrator: access.membership.role === "administrator", children: createElement(TooltipProvider, null, node) };
  return renderNode(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(PathnameContext.Provider, { value: `/b/${b}${address}` },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, createElement(NuqsTestingAdapter, null, createElement(PermissionsProvider, permissions))))));
};
const params = <T extends object>(extra: T = {} as T) => Promise.resolve({ businessId: b, ...extra });
test("the forms and pages of money: Post for whoever may, no dead end for whoever may not", async () => {
  const form = async (list: "receipts" | "payments", userId: string, query: Record<string, string> = {}) =>
    html(userId, list === "receipts" ? "/sales/receipts/new" : "/purchases/payments/new", await asUser(userId, () => MoneyFormPage({ list, params: params(), searchParams: Promise.resolve(query) })));
  for (const list of ["receipts", "payments"] as const) {
    const param = list === "receipts" ? "from" : "to";
    for (const kind of ["customer", "supplier", "other"]) {
      for (const user of [admin, clerk]) {
        const markup = await form(list, user, { [param]: kind });
        assert.match(markup, /Post (receipt|payment|refund)/, `${list} ${kind}`);
      }
    }
    // What takes the right to post is greyed with the reason, and nothing is chosen for them; other money can be kept as a draft.
    const theirs = await form(list, typist);
    assert.ok(theirs.includes("Needs the right to post") && !/Save draft|Post (receipt|payment|refund)/.test(theirs));
    const other = await form(list, typist, { [param]: "other" });
    assert.ok(other.includes("Needs the right to post") && other.includes("Save draft") && !/Post (receipt|payment|refund)/.test(other));
    const refused = await form(list, typist, { [param]: "customer" });
    assert.ok(refused.includes("open this page") && refused.includes("Go back"));
  }
});

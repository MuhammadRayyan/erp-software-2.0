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

// Money that waits, money that comes back and money that was refunded, where
// something else changed meanwhile: what a review of refunds and "Cancel or
// correct" found. Every rule holds on both sides, so most tests run twice.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-money-review-")),
  BETTER_AUTH_SECRET: "money-review-secret-0123456789-0123456789",
  NODE_ENV: "test",
});
// Pages read the session through next/headers (as money-in-and-out does).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { auth } = await import("../../src/core/auth/auth");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const { PermissionsProvider } = await import("../../src/components/permissions-provider");
const { approvalsEnabled } = await import("../../src/modules/approvals/approvals-switch");
const { TooltipProvider } = await import("../../src/components/ui/tooltip");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveCreditNote, voidCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote, voidDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const credit = await import("../../src/modules/settlement/party-credit-service");
const refunds = await import("../../src/modules/settlement/refund-service");
const { getRefundFormData } = await import("../../src/modules/settlement/refund-form-data");
const { saveApprovalRule } = await import("../../src/modules/approvals/approval-policy");
const { approveDocumentRequest, listApprovalRequests, rejectDocumentRequest } = await import("../../src/modules/approvals/approval-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { getProfitAndLoss } = await import("../../src/modules/reports/report-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { applyBankRule, createBankRule } = await import("../../src/modules/banking/bank-rule-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { MoneyFormPage } = await import("../../src/modules/settlement/money-form-page");
const { default: NewBankTransactionPage } = await import("../../src/app/b/[businessId]/banking/transactions/new/page");
const { default: CustomerPage } = await import("../../src/app/b/[businessId]/customers/[customerId]/page");
const { default: SupplierPage } = await import("../../src/app/b/[businessId]/suppliers/[supplierId]/page");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const newBank = (name: string, currencyCode = "AED") => {
  const id = saveBankAccount(b, u, { name, currencyCode } as never) as unknown as string;
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
};
const main = newBank("Review main");
const RATES = { "3.700000": "2026-03-02", "3.672500": "2026-03-03" } as const;
for (const [rateToBase, rateDate] of Object.entries(RATES)) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "Manual" });
const usd = (rate: keyof typeof RATES) => ({ currencyCode: "USD", exchangeRateToBase: rate, exchangeRateDate: RATES[rate], exchangeRateSource: "Manual" as const });

const DAY = "2026-03-10";
const LATER = "2026-03-20";
const MAY = "2026-05-05";
type Side = "customer" | "supplier";
const SIDES = ["customer", "supplier"] as const;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const line = (unitPrice: string) => ({ description: "Work", quantity: "1", unitPrice, taxCodeId: "tax-out-of-scope", salesAccountId: income, expenseAccountId: expense });

/** The same documents on either side: invoices, receipts and credit notes, or purchase invoices, payments and debit notes. */
const books = {
  customer: {
    party: (name: string) => idOf(createCustomer(b, u, { name: `${name} ${randomUUID().slice(0, 4)}` } as never)),
    invoiceInput: (party: string, amount: string, extra: object) => ({ customerId: party, invoiceDate: DAY, dueDate: DAY, lines: [line(amount)], ...extra }),
    invoice: (party: string, amount: string, extra: object = {}) => idOf(invoices.createInvoice(b, u, books.customer.invoiceInput(party, amount, extra) as never, "post")),
    editInvoice: (id: string, party: string, amount: string) => invoices.updateInvoice(b, u, id, books.customer.invoiceInput(party, amount, {}) as never, "post"),
    voidInvoice: (id: string) => invoices.voidInvoice(b, u, id),
    owed: (id: string) => invoices.getInvoice(b, u, id)!.balanceMinor,
    pays: (party: string, amount: string, on: [string, string][] = [], extra: object = {}, userId = u) =>
      receipts.createReceipt(b, userId, { customerId: party, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: on.map(([invoiceId, share]) => ({ invoiceId, amount: share })), ...extra } as never).id,
    editPayment: (id: string, party: string, amount: string, on: [string, string][] = [], extra: object = {}) =>
      receipts.updateReceipt(b, u, id, { customerId: party, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: on.map(([invoiceId, share]) => ({ invoiceId, amount: share })), ...extra } as never),
    postDraft: (id: string) => receipts.submitOrPostDraftReceipt(b, u, id),
    voidPayment: (id: string) => receipts.voidReceipt(b, u, id),
    note: (party: string, source: string, amount: string, id?: string, extra: object = {}) =>
      idOf(saveCreditNote(b, u, { customerId: party, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: source, date: LATER, reason: "Returned", lines: [line(amount)], ...extra } as never, "post", id)),
    voidNote: (id: string) => voidCreditNote(b, u, id),
    aging: (asOf: string) => getReceivablesAging(b, u, asOf).tieOut.differenceMinor,
    fxType: "sales_credit_note_allocation",
    paymentTable: "receipts",
  },
  supplier: {
    party: (name: string) => idOf(createSupplier(b, u, { name: `${name} ${randomUUID().slice(0, 4)}` } as never)),
    invoiceInput: (party: string, amount: string, extra: object) => ({ supplierId: party, supplierInvoiceNumber: randomUUID().slice(0, 8), invoiceDate: DAY, dueDate: DAY, lines: [line(amount)], ...extra }),
    invoice: (party: string, amount: string, extra: object = {}) => idOf(bills.savePurchaseInvoice(b, u, books.supplier.invoiceInput(party, amount, extra) as never, "post")),
    editInvoice: (id: string, party: string, amount: string) => { bills.savePurchaseInvoice(b, u, books.supplier.invoiceInput(party, amount, {}) as never, "post", id); },
    voidInvoice: (id: string) => bills.voidPurchaseInvoice(b, u, id),
    owed: (id: string) => bills.listPurchaseInvoices(b, u, {}).find((row) => row.id === id)!.balanceMinor,
    pays: (party: string, amount: string, on: [string, string][] = [], extra: object = {}, userId = u) =>
      payments.createSupplierPayment(b, userId, { supplierId: party, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: on.map(([invoiceId, share]) => ({ invoiceId, amount: share })), ...extra } as never).id,
    editPayment: (id: string, party: string, amount: string, on: [string, string][] = [], extra: object = {}) =>
      payments.updateSupplierPayment(b, u, id, { supplierId: party, date: DAY, bankAccountId: main.ledger, amount, currencyCode: "AED", allocations: on.map(([invoiceId, share]) => ({ invoiceId, amount: share })), ...extra } as never),
    postDraft: (id: string) => payments.submitOrPostDraftSupplierPayment(b, u, id),
    voidPayment: (id: string) => payments.voidSupplierPayment(b, u, id),
    note: (party: string, source: string, amount: string, id?: string, extra: object = {}) =>
      idOf(saveDebitNote(b, u, { supplierId: party, purchaseInvoiceId: source, date: LATER, lines: [line(amount)], ...extra } as never, "post", id)),
    voidNote: (id: string) => voidDebitNote(b, u, id),
    aging: (asOf: string) => getPayablesAging(b, u, asOf).tieOut.differenceMinor,
    fxType: "debit_note_allocation",
    paymentTable: "supplier_payments",
  },
};
type Share = [kind: "payment" | "note", sourceId: string, amount: string];
const refundInput = (lines: Share[], extra: object = {}) => ({ date: LATER, bankAccountId: main.ledger, lines: lines.map(([sourceKind, sourceId, amount]) => ({ sourceKind, sourceId, amount })), ...extra }) as never;
const refund = (side: Side, lines: Share[], extra: object = {}) => refunds.createRefund(b, u, side, refundInput(lines, extra)).id;
const left = (side: Side, kind: "payment" | "note", id: string) => credit.getCreditState(sqlite, side, kind, id)!.unallocatedMinor;
const apply = (side: Side, noteId: string, documentId: string, amount: string) => credit.applyPartyCredit(b, u, side, { sourceKind: "note", sourceId: noteId, documentId, amount });
const summaries = (entityId: string) => sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at, rowid").pluck().all(entityId) as string[];
const statusOf = (table: string, id: string) => pluck<string>(`SELECT document_status FROM ${table} WHERE id = ?`, id);
const all = ["view", "create", "edit", "delete", "post"];
const member = async (capabilities: Record<string, string[]>, extra: object = {}) =>
  (await createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@review.test`, password: "password123", role: "standard", capabilities, ...extra } as never)).userId;

/** Every entry balances, and the aging reports equal the ledger, on every date that matters. */
const sound = () => {
  reconcileBusinessDatabase(sqlite);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  for (const asOf of [DAY, LATER, "2026-03-31", "2026-04-02", MAY, "2026-06-30", getBusinessTodayIso(), "9999-12-30"]) {
    assert.deepEqual(SIDES.map((side) => books[side].aging(asOf)), [0, 0], `aging equals the ledger at ${asOf}`);
  }
};
test.afterEach(() => {
  setFinancialLockDate(b, u, null);
  sound();
});

const asUser = <T>(userId: string, run: () => Promise<T>): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@review.test", status: "active" }, session: { id: "s", userId } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "render", headers: new Headers() } as never, run)) as Promise<T>;
};
const html = (userId: string, node: ReactNode) => {
  const access = getBusinessAccess(b, userId)!;
  const permissions: Parameters<typeof PermissionsProvider>[0] = { capabilities: access.capabilities, isAdministrator: access.membership.role === "administrator", approvalsEnabled: approvalsEnabled(), requiresApproval: access.requiresApproval, children: createElement(TooltipProvider, null, node) };
  return renderNode(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(PathnameContext.Provider, { value: `/b/${b}` },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, createElement(PermissionsProvider, permissions)))));
};

// ---------------------------------------------------------------- 1. waiting money

approvalTest("money that waits for approval is not posted onto an invoice that was voided or given to someone else meanwhile", async () => {
  const maker = await member({ sales: ["view", "create", "edit"], purchases: ["view", "create", "edit"] }, { requiresApproval: true });
  for (const side of SIDES) {
    const s = books[side];
    for (const change of ["voided", "moved"] as const) {
      const [who, other] = [s.party("Waiting"), s.party("Other")];
      const target = s.invoice(who, "100.00");
      const waiting = s.pays(who, "140.00", [[target, "100.00"]], {}, maker);
      const request = () => listApprovalRequests(b, u, { status: "pending" }).find((row) => row.entityId === waiting)!;
      if (change === "voided") s.voidInvoice(target); else s.editInvoice(target, other, "100.00");

      const noun = side === "customer" ? "receipt" : "payment";
      const refusal = new RegExp(`INV-\\d+ ${change === "voided" ? "is void now" : `belongs to another ${side} now`}\\. (Reject this ${noun}, then edit it and take the invoice off|Edit this ${noun} and take the invoice off)\\.`.replace("INV-", side === "customer" ? "INV-" : "PI-"));
      const id = request().id;
      assert.throws(() => approveDocumentRequest(b, u, id), refusal);
      assert.equal(statusOf(s.paymentTable, waiting), "pending_approval");
      sound();

      // What the sentence says works: rejected it is a draft, which posts once the invoice is off it.
      rejectDocumentRequest(b, u, id, "Voided");
      assert.throws(() => s.postDraft(waiting), refusal);
      s.editPayment(waiting, who, "140.00");
      s.postDraft(waiting);
      assert.deepEqual([statusOf(s.paymentTable, waiting), left(side, "payment", waiting)], ["posted", 14_000]);
      sound();
    }
  }
});

approvalTest("a draft that waits is checked when it is sent for approval too, and one whose invoice was paid meanwhile says which", async () => {
  const maker = await member({ sales: ["view", "create", "edit"] }, { requiresApproval: true });
  const s = books.customer;
  const who = s.party("Draft");
  const target = s.invoice(who, "100.00");
  const waiting = s.pays(who, "100.00", [[target, "100.00"]], {}, maker);
  const request = listApprovalRequests(b, u, { status: "pending" }).find((row) => row.entityId === waiting)!;
  const quick = s.pays(who, "30.00", [[target, "30.00"]]);
  assert.throws(() => approveDocumentRequest(b, u, request.id), /INV-\d+ no longer has enough open balance for this receipt\. Reject this receipt, then edit it\./);
  rejectDocumentRequest(b, u, request.id, "Paid");
  assert.throws(() => receipts.submitOrPostDraftReceipt(b, maker, waiting), /no longer has enough open balance for this receipt\. Edit this receipt first\./);
  s.voidPayment(quick);
  s.voidInvoice(target);
  assert.throws(() => receipts.submitOrPostDraftReceipt(b, maker, waiting), /is void now\. Edit this receipt/);
});

// ---------------------------------------------------------------- 2. a cancelled invoice stays settled

test("a cancelled invoice stays settled when its own note gets credit back from a refund", () => {
  for (const side of SIDES) {
    const s = books[side];
    /** Cancelled while paid, the note's credit partly refunded, then the payment bounced. */
    const start = (refunded: string, extra: Share[] = []) => {
      const who = s.party("Refunded");
      const target = s.invoice(who, "1000.00");
      const paid = s.pays(who, "1000.00", [[target, "1000.00"]]);
      const note = s.note(who, target, "1000.00");
      const back = refund(side, [["note", note, refunded], ...extra]);
      s.voidPayment(paid);
      return { who, target, note, back };
    };
    const voided = start("1000.00");
    assert.deepEqual([s.owed(voided.target), left(side, "note", voided.note)], [100_000, 0], "nothing left to cover it with");
    refunds.voidRefund(b, u, side, voided.back);
    assert.deepEqual([s.owed(voided.target), left(side, "note", voided.note)], [0, 0], "the refund voided");
    assert.match(summaries(voided.note).join("\n"), /Applied AED 1,000\.00 of [CD]N-\d+ credit to (INV|PI)-\d+, which it was issued against/);

    const reduced = start("700.00");
    assert.equal(s.owed(reduced.target), 70_000);
    refunds.updateRefund(b, u, side, reduced.back, refundInput([["note", reduced.note, "400.00"]]));
    assert.deepEqual([s.owed(reduced.target), left(side, "note", reduced.note)], [40_000, 0], "the refund edited down");

    // The note's line taken off a refund that pays back something else as well.
    const advanceOf = s.party("Line");
    const target = s.invoice(advanceOf, "1000.00");
    const paid = s.pays(advanceOf, "1000.00", [[target, "1000.00"]]);
    const advance = s.pays(advanceOf, "50.00");
    const note = s.note(advanceOf, target, "1000.00");
    const both = refund(side, [["note", note, "600.00"], ["payment", advance, "50.00"]]);
    s.voidPayment(paid);
    assert.deepEqual([s.owed(target), left(side, "note", note)], [60_000, 0]);
    refunds.updateRefund(b, u, side, both, refundInput([["payment", advance, "50.00"]]));
    assert.deepEqual([s.owed(target), left(side, "note", note)], [0, 0], "its line removed");
    sound();
  }
});

test("a cancelled invoice stays settled when its note comes off another invoice, a second note goes, or its total is raised", () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Elsewhere");
    const [target, other] = [s.invoice(who, "1000.00"), s.invoice(who, "300.00")];
    const paid = s.pays(who, "1000.00", [[target, "1000.00"]]);
    const note = s.note(who, target, "1000.00");
    const applied = apply(side, note, other, "300.00").allocationId;
    s.voidPayment(paid);
    assert.deepEqual([s.owed(target), s.owed(other), left(side, "note", note)], [30_000, 0, 0]);
    credit.removeCreditAllocation(b, u, side, "note", applied);
    assert.deepEqual([s.owed(target), s.owed(other), left(side, "note", note)], [0, 30_000, 0], "taken off another invoice");

    // Two notes: the second is made smaller, then voided; the first has credit left each time.
    const twice = s.invoice(who, "1000.00");
    s.pays(who, "500.00", [[twice, "500.00"]]);
    const first = s.note(who, twice, "600.00"); // 500 settles it, 100 left
    assert.deepEqual([s.owed(twice), left(side, "note", first)], [0, 10_000]);
    const elsewhere = s.invoice(who, "100.00");
    const used = apply(side, first, elsewhere, "100.00").allocationId;
    s.editInvoice(twice, who, "1200.00"); // 200 open again
    assert.equal(s.owed(twice), 20_000);
    const second = s.note(who, twice, "200.00");
    assert.equal(s.owed(twice), 0);
    credit.removeCreditAllocation(b, u, side, "note", used);
    assert.equal(left(side, "note", first), 10_000);
    s.note(who, twice, "150.00", second);
    assert.deepEqual([s.owed(twice), left(side, "note", first)], [0, 5_000], "a second note reduced");
    s.voidNote(second);
    assert.deepEqual([s.owed(twice), left(side, "note", first)], [10_000, 0], "a second note voided: what the first had left covers half of its 200");

    // The total raised while the note still has credit.
    const raised = s.invoice(who, "500.00");
    s.pays(who, "500.00", [[raised, "500.00"]]);
    const full = s.note(who, raised, "500.00");
    s.editInvoice(raised, who, "650.00");
    assert.deepEqual([s.owed(raised), left(side, "note", full)], [0, 35_000], "its total raised");
    sound();
  }
});

test("credit is applied by hand to an invoice the note is on already: the allocation grows", () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Topped up");
    const [source, other] = [s.invoice(who, "500.00"), s.invoice(who, "400.00")];
    s.pays(who, "500.00", [[source, "500.00"]]);
    const note = s.note(who, source, "500.00");
    const first = apply(side, note, other, "100.00");
    const offered = credit.getCreditPanelData(b, u, side, "note", note)!.openDocuments.map((row) => row.id);
    assert.ok(offered.includes(other), "still offered on the note's page");
    assert.ok(credit.getPartyCreditOverview(b, u, side, who).sources.find((row) => row.sourceId === note)!.openDocuments.some((row) => row.id === other), "and on the party's");
    assert.ok(credit.listPartyCredits(b, u, side, who, { applicableToDocumentId: other }).some((row) => row.sourceId === note), "and on the invoice's");
    assert.equal(apply(side, note, other, "250.00").allocationId, first.allocationId);
    assert.deepEqual([s.owed(other), left(side, "note", note)], [5_000, 15_000]);
    assert.throws(() => apply(side, note, other, "60.00"), /still open on/);
    credit.removeCreditAllocation(b, u, side, "note", first.allocationId);
    assert.deepEqual([s.owed(other), left(side, "note", note)], [40_000, 50_000]);
  }
});

// ---------------------------------------------------------------- 3. closed months

test("a payment in an open month is voided or edited although its invoice is in a closed one: the rounding goes to an open day", () => {
  // Amounts whose shares of the invoice and of the note round differently when they come off one by one.
  const parts = ["0.41", "0.35", "0.50", "0.50"];
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Closed month");
    const target = s.invoice(who, "1.76", usd("3.672500"));
    const paid = parts.map((amount) => s.pays(who, amount, [[target, amount]], { date: MAY, ...usd("3.700000") }));
    const note = s.note(who, target, "1.76");
    const entries = () => sqlite.prepare(`
      SELECT source_type AS type, date FROM journal_entries WHERE source_type LIKE '${s.fxType}%'
        AND substr(source_id, 1, 36) IN (SELECT id FROM ${side === "customer" ? "sales_credit_note_allocations WHERE credit_note_id" : "debit_note_allocations WHERE debit_note_id"} = ?) ORDER BY date, posted_at, entry_number
    `).all(note) as { type: string; date: string }[];
    setFinancialLockDate(b, u, "2026-03-31");
    s.voidPayment(paid[3]);
    assert.deepEqual([s.owed(target), entries().map((row) => row.date)], [0, [getBusinessTodayIso()]]);
    sound();
    s.editPayment(paid[2], who, "0.50", [], { date: MAY, ...usd("3.700000") });
    assert.equal(s.owed(target), 0);
    sound();
    s.voidPayment(paid[1]);
    s.voidPayment(paid[0]);
    assert.deepEqual([s.owed(target), left(side, "note", note)], [0, 0]);
    assert.ok(entries().every((row) => row.date > "2026-03-31"), "nothing is booked in the closed month");
    sound();
    setFinancialLockDate(b, u, null);
    s.voidNote(note);
    sound();
  }
});

test("a rounding booked before the month was closed is replaced in an open one", () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Closed later");
    const target = s.invoice(who, "1.76", usd("3.672500"));
    const paid = ["0.41", "0.35", "0.50", "0.50"].map((amount) => s.pays(who, amount, [[target, amount]], { date: MAY, ...usd("3.700000") }));
    const note = s.note(who, target, "1.76");
    const live = () => pluck<string | undefined>(`SELECT date FROM journal_entries WHERE source_type = ? AND source_id IN (SELECT id FROM ${side === "customer" ? "sales_credit_note_allocations WHERE credit_note_id" : "debit_note_allocations WHERE debit_note_id"} = ?)`, s.fxType, note);
    s.voidPayment(paid[3]);
    assert.equal(live(), LATER, "while everything is open it goes on the note's own date");
    setFinancialLockDate(b, u, "2026-03-31");
    s.voidPayment(paid[2]);
    s.voidPayment(paid[1]);
    assert.equal(s.owed(target), 0);
    assert.equal(books[side].aging(getBusinessTodayIso()), 0);
    assert.equal(books[side].aging("2026-03-31"), 0, "and the closed month still agrees with the ledger");
    setFinancialLockDate(b, u, null);
  }
});

test("saving a foreign note again after its invoice opened books what it takes off now", () => {
  for (const side of SIDES) {
    const s = books[side];
    for (const voided of [0, 1, 2, 3]) {
      const who = s.party("Saved again");
      const target = s.invoice(who, "1.76", usd("3.672500"));
      const paid = ["0.41", "0.35", "0.50", "0.50"].map((amount) => s.pays(who, amount, [[target, amount]], usd("3.700000")));
      const note = s.note(who, target, "1.76");
      s.voidPayment(paid[voided]);
      s.note(who, target, "1.76", note);
      assert.equal(s.owed(target), 0);
      sound();
    }
  }
});

// ---------------------------------------------------------------- 4. other money follows the approval rules

approvalTest("other money follows the approval rules: payments for money out, receipts for money in", async () => {
  const other = (type: "money_in" | "money_out", amount: string, userId: string, intent: "draft" | "post" = "post", extra: object = {}, id?: string) =>
    saveBankTransaction(b, userId, {
      bankAccountId: main.id, date: DAY, type, description: "Other",
      lines: [{ accountId: type === "money_in" ? income : expense, taxCodeId: "tax-out-of-scope", description: "Other", amount }], ...extra,
    } as never, intent, id);
  const maker = await member({ banking: all }, { requiresApproval: true });
  const clerk = await member({ banking: all });
  for (const type of ["money_in", "money_out"] as const) {
    assert.throws(() => other(type, "0.01", maker), /^Error: Ask an approver to post this\.$/);
    const draft = other(type, "80.00", maker, "draft");
    assert.equal(statusOf("bank_transactions", draft), "draft");
    assert.throws(() => other(type, "80.00", maker, "post", {}, draft), /Ask an approver to post this\./);
    other(type, "80.00", clerk, "post", {}, draft);
    assert.equal(statusOf("bank_transactions", draft), "posted");
  }

  // By amount, each kind by its own rule, on the amount in the base currency.
  const rule = (entityType: string, isEnabled: boolean) => saveApprovalRule(b, u, { entityType, isEnabled, thresholdMinor: 5_000, requireCheckerSeparation: true });
  rule("supplier_payment", true);
  assert.equal(statusOf("bank_transactions", other("money_out", "49.99", clerk)), "posted");
  assert.throws(() => other("money_out", "50.00", clerk), /Ask an approver/);
  other("money_in", "50.00", clerk);
  other("money_out", "50.00", u);
  const dollars = newBank("Review dollars", "USD");
  assert.throws(() => other("money_out", "14.00", clerk, "post", { bankAccountId: dollars.id }), /Ask an approver/, "14 dollars are more than 50 dirhams");
  rule("supplier_payment", false);
  rule("receipt", true);
  other("money_out", "50.00", clerk);
  assert.throws(() => other("money_in", "50.00", clerk), /Ask an approver/);
  rule("receipt", false);
  assert.throws(() => other("money_out", "1.00", clerk, "post", { statementLineId: randomUUID() }), /belongs to another bank account/);

  // On a bank statement line the money has moved already: recording it needs nobody's approval, by hand or by a rule.
  importBankStatement(b, u, main.id, "review.csv", `Date,Description,Amount\n${DAY},Bank fee one,-500.00\n${DAY},Bank fee two,-600.00\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  const lineOf = (description: string) => pluck<string>("SELECT id FROM bank_statement_lines WHERE description = ?", description);
  assert.equal(statusOf("bank_transactions", other("money_out", "500.00", maker, "post", { statementLineId: lineOf("Bank fee one") })), "posted");
  const ruleId = idOf(createBankRule(b, u, { name: "Fees", direction: "money_out", matchField: "description", matchType: "contains", matchText: "Bank fee", bankAccountId: main.id, targetAccountId: expense, targetTaxCodeId: "", autoDescription: "", isActive: true } as never));
  assert.equal(statusOf("bank_transactions", applyBankRule(b, maker, ruleId, lineOf("Bank fee two")).transactionId), "posted");
});

approvalTest("whoever needs approval saves a draft: the form offers no Post and says who to ask", async () => {
  const maker = await member({ banking: all }, { requiresApproval: true });
  const paymentPage = (userId: string, query: Record<string, string> = {}) => asUser(userId, async () => html(userId, await MoneyFormPage({ list: "payments", params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve({ to: "other", ...query }) })));
  const bankingPage = (userId: string, query: Record<string, string> = {}) => asUser(userId, async () => html(userId, await NewBankTransactionPage({ params: Promise.resolve({ businessId: b }), searchParams: Promise.resolve(query) } as never)));
  for (const page of [await paymentPage(maker), await bankingPage(maker), await bankingPage(maker, { type: "money_in" })]) {
    assert.ok(page.includes("Ask an approver to post this.") && page.includes("Save draft"));
    assert.ok(!/Post (payment|receipt)/.test(page));
  }
  for (const page of [await paymentPage(u), await bankingPage(u)]) assert.ok(/Post payment/.test(page) && !page.includes("Ask an approver"));
  importBankStatement(b, u, main.id, "form.csv", `Date,Description,Amount\n${DAY},Form fee,-12.00\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  const onLine = await bankingPage(maker, { accountId: main.id, statementLineId: pluck<string>("SELECT id FROM bank_statement_lines WHERE description = 'Form fee'") });
  assert.ok(onLine.includes("Post payment") && !onLine.includes("Ask an approver"));
});

// ---------------------------------------------------------------- the pages of cancelled invoices and of notes

test("a void invoice says why, once; a cancelled one offers nothing more to make from it; a note says things once", async () => {
  const text = (markup: string) => markup.replaceAll("<!-- -->", "").replace(/<[^>]+>/g, " ").replace(/[\s\u00a0]+/g, " ");
  const pages = {
    customer: { invoice: await import("../../src/app/b/[businessId]/sales/invoices/[invoiceId]/page"), note: await import("../../src/app/b/[businessId]/sales/credit-notes/[creditNoteId]/page"), noteKey: "creditNoteId", side: "sales", goods: "goodsToDeliver" },
    supplier: { invoice: await import("../../src/app/b/[businessId]/purchases/invoices/[invoiceId]/page"), note: await import("../../src/app/b/[businessId]/purchases/debit-notes/[debitNoteId]/page"), noteKey: "debitNoteId", side: "purchases", goods: "goodsToReceive" },
  } as const;
  const open = (page: { default: unknown }, params: Record<string, string>, userId = u) =>
    asUser(userId, () => (page.default as (input: object) => Promise<ReactNode>)({ params: Promise.resolve({ businessId: b, ...params }), searchParams: Promise.resolve({}) }));
  /** The props of the element that has `key` among them. */
  const propsWith = (node: ReactNode, key: string): Record<string, unknown> | undefined => {
    if (Array.isArray(node)) return node.map((entry) => propsWith(entry, key)).find(Boolean);
    const props = (node as { props?: Record<string, unknown> } | null)?.props;
    return props && (key in props ? props : propsWith(props.children as ReactNode, key));
  };
  for (const side of SIDES) {
    const s = books[side];
    const p = pages[side];
    const run = (id: string, choice: "cancel" | "copy", way: "void" | "note", reason: string) => cancelOrCorrectInvoice(b, u, p.side, id, { choice, way, reason } as never);
    const who = s.party("Pages");

    const alone = s.invoice(who, "100.00");
    run(alone, "cancel", "void", "Entered twice");
    const voided = text(await html(u, await open(p.invoice, { invoiceId: alone })));
    assert.match(voided, /AED 100\.00 Entered twice · Reversal JE-\d+/);
    assert.ok(!/Voided|0\.00 balance|\(reversed\)/.test(voided), voided);

    const wrong = s.invoice(who, "100.00");
    const { copyId } = run(wrong, "copy", "void", "Wrong quantity");
    const original = text(await html(u, await open(p.invoice, { invoiceId: wrong })));
    assert.equal(original.split("Wrong quantity").length - 1, 1, "the reason once, beside the corrected copy");
    assert.match(original, /Corrected copy:/);
    assert.match(text(await html(u, await open(p.invoice, { invoiceId: copyId! }))), /Corrects \S+ · Wrong quantity/);
    const clerk = await member({ [p.side]: ["view"] });
    const theirs = text(await html(clerk, await open(p.invoice, { invoiceId: alone }, clerk)));
    assert.ok(theirs.includes("Entered twice") && !theirs.includes("Reversal"), "no journal for who may not open it");

    const paid = s.invoice(who, "100.00");
    s.pays(who, "100.00", [[paid, "100.00"]]);
    const live = propsWith(await open(p.invoice, { invoiceId: paid }), "cancelledState")!;
    assert.deepEqual([live.cancelledState, live[p.goods]], ["live", true], "goods can be handed over on a live one");
    const noteId = s.note(who, paid, "100.00");
    const cancelled = propsWith(await open(p.invoice, { invoiceId: paid }), "cancelledState")!;
    assert.deepEqual([cancelled.cancelledState, cancelled[p.goods]], ["cancelled", false]);

    const note = text(await html(u, await open(p.note, { [p.noteKey]: noteId })));
    assert.match(note, /Unallocated AED 100\.00/);
    assert.ok(!/credit not yet used|Applied to/.test(note), note);
    if (side === "customer") assert.match(note, /For invoice INV-/);
  }
});

// ---------------------------------------------------------------- 5. several credits in dollars

test("a foreign refund of several credits is converted once, so the bank line is what the bank takes", () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Thirds");
    const advances = ["33.33", "33.33", "33.34"].map((amount) => s.pays(who, amount, [], usd("3.672500")));
    const id = refund(side, advances.map((source, index): Share => ["payment", source, index === 2 ? "33.34" : "33.33"]), usd("3.672500"));
    const record = refunds.getRefund(b, u, side, id)!;
    assert.equal(record.refund.base_amount_minor, 36_725, "USD 100.00 at 3.6725");
    const type = side === "customer" ? "customer_refund" : "supplier_refund";
    assert.equal(pluck("SELECT ABS(jl.debit_minor - jl.credit_minor) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = ? AND je.source_id = ? AND jl.account_id = ?", type, id, main.ledger), 36_725);
    const table = side === "customer" ? "customer_refund_lines" : "supplier_refund_lines";
    const fx = sqlite.prepare(`SELECT realized_fx_amount_minor FROM ${table} WHERE refund_id = ? ORDER BY position`).pluck().all(id) as number[];
    assert.deepEqual(fx, [0, 0, side === "customer" ? -1 : 1], "the rounding is on the last line");
    assert.equal(record.refund.realized_fx_amount_minor, fx[2]);
    assert.deepEqual(advances.map((source) => left(side, "payment", source)), [0, 0, 0]);
    refunds.updateRefund(b, u, side, id, refundInput([["payment", advances[0], "33.33"]], usd("3.672500")));
    assert.equal(refunds.getRefund(b, u, side, id)!.refund.base_amount_minor, 12_240);
  }
});

// ---------------------------------------------------------------- 6. dates around a voided refund

test("money that a voided refund paid back can't be dated after that refund", () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Moved");
    const advance = s.pays(who, "719.98");
    const id = refund(side, [["payment", advance, "350.08"]]);
    refunds.voidRefund(b, u, side, id);
    const noun = side === "customer" ? "receipt" : "payment";
    assert.throws(() => s.editPayment(advance, who, "719.98", [], { date: "2026-04-04" }), new RegExp(`Refund [CS]RF-\\d+ was taken from this ${noun} on 20 Mar 2026 and voided later, so the ${noun} can't be dated after that\\. Choose 20 Mar 2026 or earlier\\.`));
    s.editPayment(advance, who, "719.98", [], { date: LATER });
    sound();

    // The same for a note, which a voided refund paid back.
    const target = s.invoice(who, "100.00");
    s.pays(who, "100.00", [[target, "100.00"]]);
    const note = s.note(who, target, "100.00");
    refunds.voidRefund(b, u, side, refund(side, [["note", note, "40.00"]], { date: "2026-03-25" }));
    assert.throws(() => s.note(who, target, "100.00", note, { date: "2026-04-04" }), /can't be dated after that\. Choose 25 Mar 2026 or earlier\./);
    s.note(who, target, "100.00", note, { date: "2026-03-22" });
  }
});

// ---------------------------------------------------------------- 7. inactive parties

test("the refund form lists an inactive customer or supplier who still has credit, and no other", () => {
  for (const side of SIDES) {
    const s = books[side];
    const [withCredit, without] = [s.party("Left with credit"), s.party("Left with nothing")];
    s.pays(withCredit, "300.00");
    sqlite.prepare(`UPDATE ${side}s SET is_active = 0 WHERE id IN (?, ?)`).run(withCredit, without);
    const { parties, credits } = getRefundFormData(b, u, side, "AED");
    const row = parties.find((party) => party.id === withCredit);
    assert.match(row?.name ?? "", /^Left with credit/);
    assert.ok(credits.some((entry) => entry.partyId === withCredit));
    assert.ok(!parties.some((party) => party.id === without));
    assert.equal(new Set(parties.map((party) => party.id)).size, parties.length);
  }
});

// ---------------------------------------------------------------- 8. party pages

test("the page of a customer or supplier lists their refunds, and takes them off what was received or paid", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Page");
    const advance = s.pays(who, "500.00");
    const id = refund(side, [["payment", advance, "200.00"]], { reference: "TT-44" });
    const number = refunds.getRefund(b, u, side, id)!.refund.refund_number;
    const page = (query: Record<string, string>) => asUser(u, async () => side === "customer"
      ? html(u, await CustomerPage({ params: Promise.resolve({ businessId: b, customerId: who }), searchParams: Promise.resolve(query) }))
      : html(u, await SupplierPage({ params: Promise.resolve({ businessId: b, supplierId: who }), searchParams: Promise.resolve(query) })));
    const markup = await page({ tab: "transactions", view: "refunds" });
    const href = `/b/${b}/${side === "customer" ? "sales" : "purchases"}/refunds/${id}`;
    assert.ok(markup.includes(`href="${href}"`) && markup.includes(number) && markup.includes("TT-44") && markup.includes("200.00"));
    assert.match(markup, /view=refunds/);
    assert.match(markup.replace(/<[^>]+>/g, " ").replace(/&nbsp;|\u00a0/g, " "), side === "customer" ? /Total received\s+AED 300\.00/ : /Total paid\s+AED 300\.00/);
  }
});

// ---------------------------------------------------------------- 9. cash basis

test("the list behind a cash-basis figure adds up to it, refunds included", () => {
  const accounts = [income, expense];
  const agrees = () => {
    const rows = getProfitAndLoss(b, u, undefined, undefined, "cash") as { id: string; name: string; net_minor: number }[];
    for (const account of rows) {
      const { totalNetMinor, rows: list } = getReportDrilldown(b, u, { kind: "cash_pnl", accountId: account.id });
      assert.equal(totalNetMinor, account.net_minor, account.name);
      assert.equal(new Set(list.map((row) => row.id)).size, list.length, "one row each");
    }
    assert.ok(accounts.every((id) => rows.some((row) => row.id === id)));
  };
  agrees();
  for (const side of SIDES) {
    const s = books[side];
    const who = s.party("Cash");
    const vat = { ...line("50.00"), taxCodeId: pluck<string>("SELECT id FROM tax_codes WHERE is_active = 1 AND rate_basis_points = 500 AND vat_category = 'standard' AND direction IN ('both', ?) ORDER BY direction LIMIT 1", side === "customer" ? "sales" : "purchases") };
    const target = s.invoice(who, "0", { lines: [vat, { ...vat, unitPrice: "33.33" }] });
    s.pays(who, "87.50", [[target, "87.50"]]);
    const note = s.note(who, target, "0", undefined, { lines: [vat] });
    const id = refund(side, [["note", note, "17.77"]]);
    refund(side, [["note", note, "9.99"]]);
    agrees();
    const { rows } = getReportDrilldown(b, u, { kind: "cash_pnl", accountId: side === "customer" ? income : expense });
    const row = rows.find((entry) => entry.sourceHref === `/b/${b}/${side === "customer" ? "sales" : "purchases"}/refunds/${id}`)!;
    assert.ok(Math.abs(row.netMinor + 1_692) <= 1, `17.77 less its VAT, taken off: ${row.netMinor}`);
    assert.match(row.description, /^[CD]N-\d+: Work$/);
  }
});

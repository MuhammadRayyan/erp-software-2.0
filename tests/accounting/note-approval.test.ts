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

// Whoever needs approval to post an invoice needs it for its credit or debit
// note too, or the note would cancel the invoice without a second person.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-note-approval-")),
  BETTER_AUTH_SECRET: "note-approval-secret-0123456789-0123456789",
  NODE_ENV: "test",
});
// Pages read the session through next/headers (as money-in-and-out does).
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
const { PermissionsProvider } = await import("../../src/components/permissions-provider");
const { approvalsEnabled } = await import("../../src/modules/approvals/approvals-switch");
const { TooltipProvider } = await import("../../src/components/ui/tooltip");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const credits = await import("../../src/modules/sales-credit-notes/credit-note-service");
const debits = await import("../../src/modules/debit-notes/debit-note-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { saveApprovalRule } = await import("../../src/modules/approvals/approval-policy");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const PAGES = {
  sales: {
    fresh: (await import("../../src/app/b/[businessId]/sales/credit-notes/new/page")).default,
    edit: (await import("../../src/app/b/[businessId]/sales/credit-notes/[creditNoteId]/edit/page")).default,
    view: (await import("../../src/app/b/[businessId]/sales/credit-notes/[creditNoteId]/page")).default,
  },
  purchases: {
    fresh: (await import("../../src/app/b/[businessId]/purchases/debit-notes/new/page")).default,
    edit: (await import("../../src/app/b/[businessId]/purchases/debit-notes/[debitNoteId]/edit/page")).default,
    view: (await import("../../src/app/b/[businessId]/purchases/debit-notes/[debitNoteId]/page")).default,
  },
} as const;

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const DAY = "2026-03-02";
const LATER = "2026-03-20";
const [income, otherIncome] = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 2").pluck().all() as string[];
const [expense, otherExpense] = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 2").pluck().all() as string[];
saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
saveExchangeRate(b, u, { currencyCode: "USD", rateDate: DAY, rateToBase: "3.672500", source: "Manual" });
const USD = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: DAY, exchangeRateSource: "Manual" };

type Side = "sales" | "purchases";
type Extra = Record<string, unknown>;
const SIDES = ["sales", "purchases"] as const;
const all = ["view", "create", "edit", "delete", "post"];
const member = async (requiresApproval: boolean) =>
  (await createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@note.test`, password: "password123", role: "standard", capabilities: { sales: all, purchases: all }, requiresApproval } as never)).userId;
const maker = await member(true);
const clerk = await member(false);

const customerId = createCustomer(b, u, { name: "Note Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Note Supplier" } as never));
const otherSupplier = idOf(createSupplier(b, u, { name: "Other Supplier" } as never));
const line = (amount: string, extra: Extra = {}) => ({ description: "Work", quantity: "1", unitPrice: amount, discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope", projectId: "", salesAccountId: income, expenseAccountId: expense, ...extra });
const books = {
  sales: {
    table: "sales_credit_notes", type: "sales_credit_note", rule: "sales_invoice", noun: "credit note", otherAccount: { salesAccountId: otherIncome }, vat: "tax-uae-vat-5-sales",
    invoice: (amount: string, extra: Extra = {}) => idOf(invoices.createInvoice(b, u, { customerId, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)], ...extra } as never, "post")),
    note: (userId: string, intent: "draft" | "post", invoiceId: string, amount: string, id?: string, extra: Extra = {}) =>
      idOf(credits.saveCreditNote(b, userId, { customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: LATER, reason: "Returned", lines: [line(amount)], ...extra } as never, intent, id)),
    post: (userId: string, id: string) => credits.postDraftCreditNote(b, userId, id),
    void: (userId: string, id: string) => credits.voidCreditNote(b, userId, id),
  },
  purchases: {
    table: "debit_notes", type: "debit_note", rule: "purchase_invoice", noun: "debit note", otherAccount: { expenseAccountId: otherExpense }, vat: "tax-uae-vat-5-purchases",
    invoice: (amount: string, extra: Extra = {}) => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: randomUUID().slice(0, 8), currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line(amount)], ...extra } as never, "post")),
    note: (userId: string, intent: "draft" | "post", invoiceId: string, amount: string, id?: string, extra: Extra = {}) =>
      idOf(debits.saveDebitNote(b, userId, { supplierId, purchaseInvoiceId: invoiceId, date: LATER, lines: [line(amount)], ...extra } as never, intent, id)),
    post: (userId: string, id: string) => debits.postDraftDebitNote(b, userId, id),
    void: (userId: string, id: string) => debits.voidDebitNote(b, userId, id),
  },
};
const statusOf = (side: Side, id: string) => pluck<string>(`SELECT document_status FROM ${books[side].table} WHERE id = ?`, id);
const totalOf = (side: Side, id: string) => pluck<number>(`SELECT total_minor FROM ${books[side].table} WHERE id = ?`, id);
const counts = () => ["journal_entries", "tax_entries", "sales_credit_notes", "debit_notes", "activity_logs"].map((table) => pluck<number>(`SELECT COUNT(*) FROM ${table}`));
/** Refused with exactly this sentence, and nothing is left of the attempt. */
const refused = (run: () => unknown, message: string) => {
  const before = counts();
  assert.throws(run, { message });
  assert.deepEqual(counts(), before);
};
const ASK = "Ask an approver to post this.";
const change = (side: Side) => `This change to a posted ${books[side].noun} needs approval. Ask an approver to make it.`;
const rule = (side: Side, isEnabled: boolean, thresholdMinor = 10_000) => saveApprovalRule(b, u, { entityType: books[side].rule, isEnabled, thresholdMinor, requireCheckerSeparation: true });

test.afterEach(() => {
  for (const side of SIDES) rule(side, false);
  reconcileBusinessDatabase(sqlite);
  for (const asOf of [DAY, LATER, "9999-12-30"]) assert.deepEqual([getReceivablesAging(b, u, asOf).tieOut.differenceMinor, getPayablesAging(b, u, asOf).tieOut.differenceMinor], [0, 0]);
});

approvalTest("whoever always needs approval saves a draft note, and an approver posts it", () => {
  for (const side of SIDES) {
    const s = books[side];
    const invoiceId = s.invoice("100.00");
    refused(() => s.note(maker, "post", invoiceId, "0.01"), ASK);
    const draft = s.note(maker, "draft", invoiceId, "100.00");
    refused(() => s.post(maker, draft), ASK);
    refused(() => s.note(maker, "post", invoiceId, "40.00", draft), ASK);
    s.note(maker, "draft", invoiceId, "60.00", draft);
    assert.deepEqual([statusOf(side, draft), totalOf(side, draft)], ["draft", 6_000]);
    s.post(clerk, draft);
    assert.equal(statusOf(side, draft), "posted");
    // Voiding keeps its own right.
    s.void(maker, draft);
    assert.equal(statusOf(side, draft), "void");
  }
});

approvalTest("a posted note keeps its amounts, lines and party unless an approver changes them; its wording and dates are free", () => {
  for (const side of SIDES) {
    const s = books[side];
    const invoiceId = s.invoice("200.00");
    const id = s.note(clerk, "post", invoiceId, "100.00");
    for (const intent of ["post", "draft"] as const) {
      for (const amount of ["150.00", "50.00", "0.01"]) refused(() => s.note(maker, intent, invoiceId, amount, id), change(side));
      refused(() => s.note(maker, intent, invoiceId, "", id, { lines: [line("100.00", s.otherAccount)] }), change(side));
      refused(() => s.note(maker, intent, invoiceId, "", id, { lines: [line("60.00"), line("40.00")] }), change(side));
      refused(() => s.note(maker, intent, invoiceId, "", id, { lines: [line("95.24", { taxCodeId: s.vat })] }), change(side));
    }
    const entries = pluck<number>("SELECT COUNT(*) FROM journal_entries");
    s.note(maker, "post", invoiceId, "", id, { reference: "PO 7", lines: [line("100.00", { description: "Work, returned" })] });
    assert.equal(pluck<number>("SELECT COUNT(*) FROM journal_entries"), entries, "wording leaves the ledger alone");
    s.note(maker, "post", invoiceId, "100.00", id, { date: "2026-03-21" });
    assert.deepEqual([statusOf(side, id), totalOf(side, id)], ["posted", 10_000]);
    s.note(clerk, "post", invoiceId, "150.00", id);
    assert.equal(totalOf(side, id), 15_000);
  }

  // A debit note without a purchase invoice can go to another supplier.
  const alone = books.purchases.note(clerk, "post", "", "30.00");
  refused(() => books.purchases.note(maker, "post", "", "30.00", alone, { supplierId: otherSupplier }), change("purchases"));
  books.purchases.note(clerk, "post", "", "30.00", alone, { supplierId: otherSupplier });
});

approvalTest("the project of the whole note counts as that of its lines, so new wording is still only wording", () => {
  const projectId = pluck<string>("SELECT id FROM projects WHERE customer_id IS NULL AND status <> 'cancelled' LIMIT 1") ?? pluck<string>("SELECT id FROM projects WHERE status <> 'cancelled' LIMIT 1");
  const owner = pluck<string | null>("SELECT customer_id FROM projects WHERE id = ?", projectId) ?? customerId;
  const party: Record<Side, Extra> = { sales: { customerId: owner }, purchases: {} };
  for (const side of SIDES) {
    const s = books[side];
    const invoiceId = s.invoice("80.00", party[side]);
    const id = s.note(clerk, "post", invoiceId, "80.00", undefined, { ...party[side], projectId });
    const entries = pluck<number>("SELECT COUNT(*) FROM journal_entries");
    s.note(maker, "post", invoiceId, "80.00", id, { ...party[side], projectId, reference: "New" });
    assert.equal(pluck<number>("SELECT COUNT(*) FROM journal_entries"), entries);
    refused(() => s.note(maker, "post", invoiceId, "80.00", id, { ...party[side], projectId: "" }), change(side));
  }
});

approvalTest("by amount: each side by its own rule, on the total with VAT in the base currency, and the larger of the two for a change", () => {
  for (const side of SIDES) {
    const s = books[side];
    rule(side === "sales" ? "purchases" : "sales", true);
    const free = s.note(clerk, "post", s.invoice("500.00"), "500.00");
    assert.equal(statusOf(side, free), "posted", "the other side's rule doesn't count");
    rule(side === "sales" ? "purchases" : "sales", false);

    const invoiceId = s.invoice("1000.00");
    const large = s.note(clerk, "post", invoiceId, "150.00");
    rule(side, true);
    const small = s.note(clerk, "post", invoiceId, "99.99");
    refused(() => s.note(clerk, "post", invoiceId, "100.00"), ASK);
    const draft = s.note(clerk, "draft", invoiceId, "100.00");
    refused(() => s.post(clerk, draft), ASK);
    s.post(u, draft);
    refused(() => s.note(clerk, "post", invoiceId, "50.00", large), change(side));
    refused(() => s.note(clerk, "post", invoiceId, "120.00", small), change(side));
    s.note(clerk, "post", invoiceId, "20.00", small);
    s.note(clerk, "post", invoiceId, "150.00", large, { reference: "Same amounts" });

    const taxed = s.invoice("96.00", { lines: [line("96.00", { taxCodeId: s.vat })] });
    refused(() => s.note(clerk, "post", taxed, "", undefined, { lines: [line("96.00", { taxCodeId: s.vat })] }), ASK);
    refused(() => s.note(clerk, "post", taxed, "", undefined, { amountsIncludeTax: true, lines: [line("100.00", { taxCodeId: s.vat })] }), ASK);
    s.note(clerk, "post", taxed, "", undefined, { amountsIncludeTax: true, lines: [line("99.99", { taxCodeId: s.vat })] });

    const dollars = s.invoice("100.00", USD);
    refused(() => s.note(clerk, "post", dollars, "28.00", undefined, { currencyCode: "USD" }), ASK);
    s.note(clerk, "post", dollars, "27.00", undefined, { currencyCode: "USD" });
  }
});

approvalTest("Cancel or correct answers as before: it names the approver first, and lets everyone else through", () => {
  for (const side of SIDES) {
    const s = books[side];
    const large = s.invoice("100.00");
    rule(side, true);
    // A purchase invoice offers no debit note while it can be voided.
    if (side === "sales") {
      const byNote = getCancelPlan(b, clerk, side, large).outcomes.find((outcome) => outcome.choice === "cancel" && outcome.way === "note");
      assert.equal(byNote!.blocked, "Ask an approver to cancel this invoice.");
      refused(() => cancelOrCorrectInvoice(b, clerk, side, large, { choice: "cancel", way: "note", reason: "x" }), "Ask an approver to cancel this invoice.");
      const { noteId } = cancelOrCorrectInvoice(b, clerk, side, s.invoice("99.99"), { choice: "cancel", way: "note", reason: "Not needed" });
      assert.equal(statusOf(side, noteId!), "posted");
    }
    refused(() => (side === "sales" ? credits.cancelInvoiceWithCreditNote : debits.cancelPurchaseInvoiceWithDebitNote)(b, clerk, large), ASK);
    (side === "sales" ? credits.cancelInvoiceWithCreditNote : debits.cancelPurchaseInvoiceWithDebitNote)(b, clerk, s.invoice("99.99"));
  }
});

const asUser = <T>(userId: string, run: () => Promise<T>): Promise<T> => {
  (auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: userId, name: "x", email: "x@note.test", status: "active" }, session: { id: "s", userId } });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "render", headers: new Headers() } as never, run)) as Promise<T>;
};
const html = (userId: string, side: Side, node: ReactNode) => {
  const access = getBusinessAccess(b, userId)!;
  const permissions: Parameters<typeof PermissionsProvider>[0] = { capabilities: access.capabilities, isAdministrator: access.membership.role === "administrator", approvalsEnabled: approvalsEnabled(), requiresApproval: access.requiresApproval, children: createElement(TooltipProvider, null, node) };
  return renderNode(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(PathnameContext.Provider, { value: `/b/${b}/${side}/notes` },
      createElement(PathParamsContext.Provider, { value: { businessId: b } },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, createElement(PermissionsProvider, permissions))))));
};
/** The header of the draft's page: its first element with the note's own actions. */
const actionsOf = (node: ReactNode): ReactNode => {
  const found: ReactNode[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    const element = value as { props?: Record<string, unknown> } | null;
    if (!element || typeof element !== "object" || !element.props) return;
    if ("needsApproval" in element.props) found.push(element as ReactNode);
    else Object.values(element.props).forEach(walk);
  };
  walk(node);
  assert.equal(found.length, 1);
  return found[0];
};

approvalTest("the form and the draft's page: Save draft and who to ask instead of Post", async () => {
  for (const side of SIDES) {
    const s = books[side];
    const invoiceId = s.invoice("100.00");
    const draft = s.note(clerk, "draft", invoiceId, "100.00");
    const params = Promise.resolve({ businessId: b, creditNoteId: draft, debitNoteId: draft });
    const query = { invoiceId };
    const page = (kind: "fresh" | "edit" | "view", userId: string) => asUser(userId, async () => {
      const node = await (PAGES[side][kind] as unknown as (props: unknown) => Promise<ReactNode>)({ params, searchParams: Promise.resolve(kind === "fresh" ? query : {}) });
      return html(userId, side, kind === "view" ? actionsOf(node) : node);
    });
    const post = `Post ${s.noun}`;
    const says = async (userId: string) => Promise.all((["fresh", "edit", "view"] as const).map(async (kind) => {
      const shown = await page(kind, userId);
      if (kind !== "view") assert.ok(shown.includes("Save draft"));
      return `${shown.includes(ASK) ? "ask" : "-"}${shown.includes(post) ? " post" : ""}`;
    }));
    assert.deepEqual(await says(maker), ["ask", "ask", "ask"]);
    assert.deepEqual(await says(clerk), ["-", "-", "- post"]);
    rule(side, true);
    assert.deepEqual(await says(clerk), ["ask", "ask", "ask"], "the total reaches the limit");
    assert.deepEqual(await says(u), ["-", "-", "- post"]);
    rule(side, true, 10_001);
    assert.deepEqual(await says(clerk), ["-", "-", "- post"], "just below the limit");

    // In dollars it is the value in dirhams that counts.
    rule(side, true);
    query.invoiceId = s.invoice("28.00", USD);
    assert.ok((await page("fresh", clerk)).includes(ASK));

    // Once posted there is nothing left to ask for.
    s.post(u, draft);
    assert.deepEqual([await page("view", maker), await page("edit", maker)].map((shown) => shown.includes(ASK)), [false, false]);
  }
});

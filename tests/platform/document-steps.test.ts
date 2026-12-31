import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import test from "node:test";

// One list of steps for each kind of document and status, which its page and
// the menu of its row both go by. Each step is refused on the server to whoever
// lacks the right it is offered with, and drafts of stock documents are posted
// as they were saved by whoever may post.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer, getCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier, getSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveCurrency } = await import("../../src/modules/currency/exchange-rate");
const { DOCUMENT_STEPS, offersOf, STEP_GROUPS } = await import("../../src/modules/documents/document-steps");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const proformas = await import("../../src/modules/sales-proformas/proforma-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const receipts = await import("../../src/modules/inventory/goods-receipt-service");
const adjustments = await import("../../src/modules/inventory/stock-adjustment-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
type Kind = keyof typeof DOCUMENT_STEPS;

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const today = getBusinessTodayIso();
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const EXPENSE = "acct-purchases-6100";
const customerId = createCustomer(b, u, { name: "Steps Customer", isActive: true });
const supplierId = idOf(createSupplier(b, u, { name: "Steps Supplier" } as never));
const line = (unitPrice = "100", extra: object = {}) => ({ itemId: "", description: "Work", quantity: "1", unitPrice, discountType: "none", discountValue: "0", projectId: "", taxCodeId: VAT, ...extra });

let signedIn = u;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: signedIn, name: "x", email: "x@steps.test", status: "active" }, session: { id: "s", userId: signedIn } });
const as = <T>(user: string, work: () => Promise<T>): Promise<T> => {
  signedIn = user;
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false, pendingRevalidatedTags: [] } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers({ origin: getTrustedOrigins()[0] ?? "http://localhost:3000" }) } as never, work));
};
/** What a step says, or the page it was sent to. */
const answerOf = async (user: string, work: () => Promise<unknown>): Promise<string> => {
  try {
    return ((await as(user, work)) as { error?: string } | undefined)?.error ?? "";
  } catch (error) {
    return String((error as { digest?: unknown }).digest ?? (error as Error).message);
  }
};
const DENIED = /forbidden|PERMISSION_DENIED|don.t have permission|do not have permission|can.t|Ask an administrator/i;
const ALL = ["view", "create", "edit", "delete", "post", "approve", "export"];
const member = async (capabilities: Record<string, string[]>) => (await createAndAddBusinessUser(b, u, { name: "Member", email: `${randomUUID()}@steps.test`, password: "password123", role: "standard", capabilities } as never)).userId;

test("the steps offered exist, in one order; a draft has one way out, notes have no Duplicate, what is taken back no Email", () => {
  const order = STEP_GROUPS.flat();
  for (const kind of Object.keys(DOCUMENT_STEPS) as Kind[]) {
    const { steps, offers } = DOCUMENT_STEPS[kind];
    for (const [status, names] of Object.entries(offers)) {
      for (const name of names) assert.ok(steps[name], `${kind} ${status}: ${name} has no step`);
      assert.deepEqual([...names].sort((a, c) => order.indexOf(a) - order.indexOf(c)), [...new Set(names)].sort((a, c) => order.indexOf(a) - order.indexOf(c)), `${kind} ${status}: each once`);
      if (status === "cancelled" || status === "void") assert.ok(!names.includes("email"), `${kind} ${status}: no Email`);
    }
    const draft = offersOf(kind, "draft");
    assert.deepEqual(draft.filter((name) => ["cancel", "void", "delete", "deleteDraft"].includes(name)), ["deleteDraft"], `${kind}: only Delete draft`);
    assert.ok(draft.includes("issue"), `${kind}: a draft can be posted or issued from its page`);
  }
  for (const kind of ["sales-credit-note", "debit-note"] as const) assert.ok(!Object.values(DOCUMENT_STEPS[kind].offers).some((names) => names.includes("duplicate")));
  assert.deepEqual(offersOf("sales-quote", "something else"), ["pdf"]);
});

test("the server refuses each step to whoever lacks the right it is offered with", async () => {
  // Posting and approving are one right.
  const workflow = ["post", "approve"];
  const members = new Map<string, string>();
  const without = async (missing: string) => {
    if (!members.has(missing)) members.set(missing, await member(Object.fromEntries(["sales", "purchases", "inventory"].map((key) => [key, ALL.filter((right) => right !== missing && !(workflow.includes(missing) && workflow.includes(right)))]))));
    return members.get(missing)!;
  };
  let asked = 0;
  for (const kind of Object.keys(DOCUMENT_STEPS) as Kind[]) {
    for (const [name, step] of Object.entries(DOCUMENT_STEPS[kind].steps)) {
      if (!step.run) continue;
      for (const right of [step.permission].flat()) {
        const answer = await answerOf(await without(right), () => step.run!(b, randomUUID(), false));
        // Bringing an earlier version back in force asks for the right to approve when it is about to: there is none here.
        if (name === "current" && right === "approve") continue;
        assert.match(answer, DENIED, `${kind} ${name} without ${right}: ${answer}`);
        assert.doesNotMatch(answer, /not found/i, `${kind} ${name} without ${right}`);
        asked += 1;
      }
    }
  }
  assert.ok(asked > 70, `${asked} steps asked`);
});

test("drafts of delivery notes, goods receipts and adjustments are posted as saved by somebody who may view and post only", async () => {
  const poster = await member({ sales: ["view", "post"], purchases: ["view", "post"], inventory: ["view", "post"] });
  const typist = await member({ sales: ["view", "create", "edit"], purchases: ["view", "create", "edit"], inventory: ["view", "create", "edit"] });
  const itemId = saveInventoryItem(b, u, { trackStock: true, sku: "STEPS", name: "Steps cable", unitId: pluck("SELECT id FROM units_of_measure LIMIT 1"), salesPrice: "20", purchasePrice: "10", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never) as unknown as string;
  const locationId = pluck<string>("SELECT id FROM inventory_locations WHERE is_active = 1 LIMIT 1");
  const onHand = () => pluck<number>("SELECT COALESCE(SUM(quantity_delta_micros), 0) FROM inventory_movements WHERE item_id = ?", itemId) / 1_000;
  const stock = { date: today, locationId, updatesStock: true, projectId: "" };
  const drafts = [
    ["goods-receipt", "goods_receipts", receipts.saveGoodsReceipt(b, u, { ...stock, supplierId, lines: [{ itemId, description: "Steps cable", quantity: "5", unitCost: "10" }] } as never, "draft"), 5],
    ["delivery-note", "delivery_notes", deliveries.saveDeliveryNote(b, u, { ...stock, customerId, lines: [{ itemId, description: "Steps cable", quantity: "2", unitPrice: "20" }] } as never, "draft"), 3],
    ["stock-adjustment", "stock_adjustments", adjustments.saveStockAdjustment(b, u, { date: today, locationId, itemId, quantityChange: "-1", unitCost: "", reason: "Damaged", accountId: "", projectId: "", notes: "" } as never, "draft"), 2],
  ] as const;
  let before = onHand();
  for (const [kind, table, id, after] of drafts) {
    const post = DOCUMENT_STEPS[kind].steps.issue!;
    assert.match(await answerOf(typist, () => post.run!(b, id, false)), DENIED);
    assert.equal(pluck(`SELECT document_status FROM ${table} WHERE id = ?`, id), "draft");
    assert.equal(onHand(), before, "a draft moved nothing");
    assert.equal(await answerOf(poster, () => post.run!(b, id, false)), "", kind);
    assert.equal(pluck(`SELECT document_status FROM ${table} WHERE id = ?`, id), "posted");
    assert.equal(onHand(), after * 10, `${kind}: stock`);
    before = onHand();
    assert.match(await answerOf(poster, () => post.run!(b, id, false)), /Only a draft/, "and once only");
  }
  reconcileBusinessDatabase(sqlite);
});

test("changing an issued quote or order is logged as a change, with the old and the new total", () => {
  const last = (type: string, id: string) => sqlite.prepare("SELECT action, summary FROM activity_logs WHERE entity_type = ? AND entity_id = ? ORDER BY rowid DESC LIMIT 1").get(type, id) as { action: string; summary: string };
  const number = (table: string, column: string, id: string) => pluck<string>(`SELECT ${column} FROM ${table} WHERE id = ?`, id);
  const input = (unitPrice: string, extra: object = {}) => ({ customerId, date: today, lines: [line(unitPrice)], ...extra }) as never;

  const quote = quotes.saveSalesQuote(b, u, input("1000"), "draft");
  quotes.saveSalesQuote(b, u, input("1100"), "draft", quote);
  assert.equal(last("sales_quote", quote).action, "updated");
  quotes.saveSalesQuote(b, u, input("1288.04"), "issue", quote);
  const quoteNumber = number("sales_quotes", "quote_number", quote);
  assert.deepEqual(last("sales_quote", quote), { action: "posted", summary: `Issued sales quote ${quoteNumber}` });
  quotes.saveSalesQuote(b, u, input("1338.05"), "issue", quote);
  assert.deepEqual(last("sales_quote", quote), { action: "updated", summary: `Updated sales quote ${quoteNumber}: total AED 1,352.44 → AED 1,404.95` });
  quotes.saveSalesQuote(b, u, input("1338.05", { reference: "RFQ-1" }), "issue", quote);
  assert.equal(last("sales_quote", quote).summary, `Updated sales quote ${quoteNumber}`, "the total stayed");

  const order = orders.saveSalesOrder(b, u, input("100"), "issue");
  assert.match(last("sales_order", order).summary, /^(Issued|Confirmed) sales order/);
  orders.saveSalesOrder(b, u, input("0"), "issue", order);
  assert.match(last("sales_order", order).summary, /^Updated sales order .*: total AED 105\.00 → AED 0\.00$/);
  const purchase = idOf(purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, lines: [line("100", { taxCodeId: VAT_IN })] } as never, "issue"));
  purchaseOrders.savePurchaseOrder(b, u, { supplierId, date: today, lines: [line("200", { taxCodeId: VAT_IN })] } as never, "issue", purchase);
  assert.match(last("purchase_order", purchase).summary, /^Updated purchase order .*: total AED 105\.00 → AED 210\.00$/);
  assert.equal(last("purchase_order", purchase).action, "updated");
});

test("a copy is valid as many days as the original; the customer's PO number stays on quotes only", async () => {
  const copyOf = async (kind: Kind, table: string, id: string) => {
    const known = new Set(sqlite.prepare(`SELECT id FROM ${table}`).pluck().all());
    await answerOf(u, () => DOCUMENT_STEPS[kind].steps.duplicate!.run!(b, id, false) as Promise<unknown>);
    const made = (sqlite.prepare(`SELECT id FROM ${table}`).pluck().all() as string[]).filter((entry) => !known.has(entry));
    assert.equal(made.length, 1, `${kind}: one copy`);
    return sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(made[0]) as Record<string, unknown>;
  };
  const past = addDaysIso(today, -40);
  const head = { date: past, reference: "LPO-7781", lines: [line()] };
  const quote = quotes.saveSalesQuote(b, u, { customerId, expectedDate: addDaysIso(past, 30), ...head } as never, "issue");
  const quoteCopy = await copyOf("sales-quote", "sales_quotes", quote);
  assert.deepEqual([quoteCopy.quote_date, quoteCopy.expiry_date, quoteCopy.reference], [today, addDaysIso(today, 30), "LPO-7781"]);
  const open = quotes.saveSalesQuote(b, u, { customerId, expectedDate: "", ...head } as never, "issue");
  assert.equal((await copyOf("sales-quote", "sales_quotes", open)).expiry_date, "", "none stays none");
  const asked = idOf(purchaseQuotes.savePurchaseQuote(b, u, { supplierId, date: past, expiryDate: addDaysIso(past, 7), reference: "JQ-901", lines: [line("5", { taxCodeId: VAT_IN })] } as never, "issue"));
  const askedCopy = await copyOf("purchase-quote", "purchase_quotes", asked);
  assert.deepEqual([askedCopy.expiry_date, askedCopy.reference || ""], [addDaysIso(today, 7), ""]);
  const proforma = idOf(proformas.saveSalesProforma(b, u, { customerId, ...head, expectedDate: addDaysIso(past, 3), salesQuoteId: "", salesOrderId: "", requestMode: "full", requestValue: "", requestIncludesVat: false, showFullValue: true } as never, "issue"));
  const proformaCopy = await copyOf("sales-proforma", "sales_proformas", proforma);
  assert.deepEqual([proformaCopy.expiry_date, proformaCopy.reference || ""], [addDaysIso(today, 3), ""]);
  assert.equal((await copyOf("sales-order", "sales_orders", orders.saveSalesOrder(b, u, { customerId, ...head } as never, "issue"))).reference || "", "");
  const invoice = invoices.createInvoice(b, u, { customerId, invoiceDate: past, dueDate: past, currencyCode: "AED", reference: "LPO-7781", lines: [line("100", { salesAccountId: "acct-sales-4000" })] } as never, "post");
  assert.equal((await copyOf("sales-invoice", "sales_invoices", invoice)).reference || "", "");
});

test("the lists find what the customer or supplier reads out: his number, the subject, the total, an earlier version", () => {
  const found = (kind: Parameters<typeof listDocuments>[0], q: string) => listDocuments(kind, b, u, { q }).rows.map((row) => (row as { id: string }).id);
  const all = { lines: [line("7283.31")], subject: "AC works, Villa 12", date: today };
  const quote = quotes.saveSalesQuote(b, u, { customerId, reference: "RFQ-778", ...all } as never, "draft");
  const draftNumber = pluck<string>("SELECT quote_number FROM sales_quotes WHERE id = ?", quote);
  quotes.issueSalesQuote(b, u, quote);
  const second = quotes.createSalesQuoteRevision(b, u, quote);
  quotes.issueSalesQuote(b, u, second);
  const third = quotes.createSalesQuoteRevision(b, u, second);
  quotes.issueSalesQuote(b, u, third);
  const base = pluck<string>("SELECT quote_number FROM sales_quotes WHERE id = ?", quote);
  for (const q of ["rfq-778", "villa 12", "7647.48", "7,647.48", "AED 7,647.48", "7647", "7,647", base, `${base}-R1`, `${base.toLowerCase()}-r2`]) assert.deepEqual(found("sales-quote", q), [third], q);
  assert.deepEqual(found("sales-quote", "7647.4"), [], "not a part of an amount");
  assert.deepEqual(found("sales-quote", "7648"), []);
  assert.equal(draftNumber, base, "its number is final from the first save");

  const order = orders.saveSalesOrder(b, u, { customerId, reference: "LPO-4433", ...all, lines: [line("0.5")] } as never, "issue");
  assert.deepEqual([found("sales-order", "LPO-4433"), found("sales-order", "0.53")], [[order], [order]]);
  const row = listDocuments("sales-order", b, u, { q: "LPO-4433" }).rows[0] as { reference: string | null; partyId: string };
  assert.deepEqual([row.reference, row.partyId], ["LPO-4433", customerId]);
  const purchase = idOf(purchaseQuotes.savePurchaseQuote(b, u, { supplierId, reference: "JQ-901-X", date: today, subject: "Cables", lines: [line("11", { taxCodeId: VAT_IN })] } as never, "issue"));
  assert.deepEqual([found("purchase-quote", "jq-901-x"), found("purchase-quote", "cables")], [[purchase], [purchase]]);
  const receipt = receipts.saveGoodsReceipt(b, u, { supplierId, date: today, reference: "JDN-31", updatesStock: false, lines: [{ description: "Cable", quantity: "40", unitCost: "1" }] } as never, "post");
  assert.deepEqual(found("goods-receipt", "JDN-31"), [receipt]);
  assert.equal((listDocuments("goods-receipt", b, u, { q: "JDN-31" }).rows[0] as { number: string }).number, "JDN-31");
  const bill = idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "JE-INV-200", invoiceDate: today, dueDate: today, currencyCode: "AED", subject: "Panel boards", lines: [line("40", { taxCodeId: VAT_IN, expenseAccountId: EXPENSE })] } as never, "post"));
  const note = idOf(debitNotes.saveDebitNote(b, u, { supplierId, purchaseInvoiceId: bill, date: today, reference: "JE-CN-7", lines: [line("10", { taxCodeId: VAT_IN, expenseAccountId: EXPENSE })] } as never, "post"));
  for (const q of ["JE-INV-200", "JE-CN-7", "10.50"]) assert.deepEqual(found("debit-note", q), [note], q);
  assert.deepEqual(bills.listPurchaseInvoicesPaginated(b, u, { q: "panel boards" }).rows.map((entry) => entry.id), [bill]);
  assert.ok(bills.listPurchaseInvoicesPaginated(b, u, { q: "42" }).rows.some((entry) => entry.id === bill));
  const invoice = invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", subject: "Lift shaft", lines: [line("14800", { salesAccountId: "acct-sales-4000" })] } as never, "post");
  for (const q of ["15540", "15,540", "15,540.00", "lift shaft"]) assert.deepEqual(invoices.listInvoicesPaginated(b, u, { q }).rows.map((entry) => entry.id), [invoice], q);
});

test("a figure is looked up in the document's own currency, whatever its decimals", () => {
  saveCurrency(b, u, { code: "BHD", name: "Bahraini Dinar", symbol: "BD", minorUnit: 3, isActive: true } as never);
  const quote = quotes.saveSalesQuote(b, u, { customerId, date: today, currencyCode: "BHD", exchangeRateToBase: "9.74", exchangeRateDate: today, exchangeRateSource: "Manual", lines: [line("321.120", { taxCodeId: pluck("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' LIMIT 1") })] } as never, "draft");
  for (const q of ["321.12", "321.120", "321"]) assert.deepEqual(listDocuments("sales-quote", b, u, { q }).rows.map((row) => row.id), [quote], q);
});

test("a new supplier or customer starts in the currency given for it; a switched-off one is refused", () => {
  saveCurrency(b, u, { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isActive: true } as never);
  assert.equal(getSupplier(b, u, idOf(createSupplier(b, u, { name: "Euro Supplier", defaultCurrencyCode: "eur" } as never)))!.defaultCurrencyCode, "EUR");
  assert.equal(getCustomer(b, u, createCustomer(b, u, { name: "Euro Customer", defaultCurrencyCode: "EUR", isActive: true }))!.defaultCurrencyCode, "EUR");
  assert.equal(getSupplier(b, u, idOf(createSupplier(b, u, { name: "Plain Supplier" } as never)))!.defaultCurrencyCode, "AED");
  saveCurrency(b, u, { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0, isActive: false } as never);
  assert.throws(() => createSupplier(b, u, { name: "Yen Supplier", defaultCurrencyCode: "JPY" } as never), /JPY is switched off/);
});

test("a page shows a question only for steps that have one: a quote is accepted without", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("src/components/documents/trade-document-view-actions.tsx", "utf8");
  assert.match(page, /onClose=\{ends && stepOf\(ends\)\.asks \?/, "accepting or completing is asked only when there is something to ask");
  // What the trade documents' page asks about without looking first.
  for (const [kind, { steps }] of Object.entries(DOCUMENT_STEPS)) {
    for (const name of ["cancel", "deleteDraft", "delete", "void"] as const) if (name in steps) assert.ok((steps as Record<string, { asks?: object }>)[name].asks, `${kind}: ${name} asks`);
    if ("complete" in steps && "cancel" in steps) assert.ok((steps as Record<string, { asks?: object }>).complete.asks, `${kind}: complete asks`);
  }
});

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What each ready-made role sees and what the server refuses it: by the
// services, the actions and the routes themselves, not the menu.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-roles-")), BETTER_AUTH_SECRET: "ready-made-roles-secret-0123456789", NODE_ENV: "test" });
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");

const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");
const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getEmptyCapabilities, mayOpen, moduleKeys } = await import("../../src/core/permissions/module-access");
const { listOwnDrafts } = await import("../../src/core/permissions/own-drafts");
const { capabilitiesForPreset, PERMISSION_PRESETS } = await import("../../src/core/permissions/permission-presets");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const BankTransactions = await import("../../src/modules/banking/bank-transaction-service");
const { copiedBankTransactionInput, getBankTransactionFormData } = await import("../../src/modules/banking/bank-transaction-form-data");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const Items = await import("../../src/modules/inventory/inventory-item-service");
const { getInventoryMovementReport, getStockOnHandReport } = await import("../../src/modules/inventory/inventory-report-service");
const { getDefaultInventoryLocation, listInventoryLocations } = await import("../../src/modules/inventory/inventory-location-service");
const Receipts = await import("../../src/modules/inventory/goods-receipt-service");
const { listStockAdjustments, saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const { getStockDocumentFormOptions, newGoodsReceiptInput } = await import("../../src/modules/inventory/stock-document-form-data");
const { savePurchaseOrder } = await import("../../src/modules/purchase-orders/purchase-order-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { getTradeByParty } = await import("../../src/modules/reports/trade-report-service");
const Invoices = await import("../../src/modules/sales-invoices/invoice-service");
const InvoiceActions = await import("../../src/modules/sales-invoices/actions");
const { moneyKinds } = await import("../../src/modules/settlement/money-rights");
const { getBusinessAccess } = await import("../../src/core/permissions/permissions");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const V = await import("../../src/modules/tax/vat-period-service");
const VatActions = await import("../../src/modules/tax/actions");
const { buildDocumentTemplateData, getDocumentViewData, resolveDocumentVariant } = await import("../../src/modules/document-templates/document-data-extractor");
const { setDocumentFieldOverridesAction } = await import("../../src/modules/document-templates/actions");
const { getDocumentTemplateSettings } = await import("../../src/modules/document-templates/template-service");
const { renderLayoutDocument } = await import("../../src/modules/document-templates/layout/layout-html");
const { pageLayoutOf } = await import("../../src/modules/document-templates/layout/page-layout");
const { getDocumentHistory } = await import("../../src/modules/history/history-view");
const { versionFacts, versionLines } = await import("../../src/modules/history/history-changes");
const Deliveries = await import("../../src/modules/inventory/delivery-note-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { listProjectOtherResults } = await import("../../src/modules/projects/project-view-service");
const DrilldownRoute = await import("../../src/app/api/businesses/[businessId]/reports/drilldown/route");
const CsvRoute = await import("../../src/app/api/businesses/[businessId]/reports/[report]/csv/route");
const { exportInvoiceListAction } = await import("../../src/modules/documents/lists/invoice-list-actions");
const { REPORT_GROUPS } = await import("../../src/modules/reports/report-list");
const FafRoute = await import("../../src/app/api/businesses/[businessId]/tax/vat/faf/route");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let signedIn = "";
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () => ({ user: { id: signedIn, name: signedIn, email: "x@roles.test", status: "active" }, session: { id: "s", userId: signedIn } });
/** Runs `fn` as a server action or route of `userId`. */
function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  signedIn = userId;
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false } as never, () => workUnitAsyncStorage.run({ type: "request", phase: "action", headers: new Headers({ origin }) } as never, fn));
}

const DAY = "2026-03-10";
const b = createBusiness({ name: "Roles LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
let made = 0;
const person = async (capabilities: object) => (await createAndAddBusinessUser(b, u, { name: `Person ${++made}`, email: `person${made}@roles.test`, password: "password123", role: "standard", capabilities } as never)).userId;
const who = Object.fromEntries(await Promise.all(PERMISSION_PRESETS.map(async ({ id }) => [id, await person(capabilitiesForPreset(id, moduleKeys))]))) as Record<(typeof PERMISSION_PRESETS)[number]["id"], string>;
const typist = await person({ ...getEmptyCapabilities(), sales: ["view", "create"], purchases: ["view", "create"] });
/** Added before the roles changed: the ticks of the old "Sales". */
const earlier = await person({ ...getEmptyCapabilities(), sales: ["view", "create", "edit", "delete", "post", "approve", "export"], inventory: ["view"], projects: ["view"], reports: ["view"] });

const idOf = (saved: unknown) => (typeof saved === "string" ? saved : (saved as { id: string }).id);
const customerId = idOf(createCustomer(b, u, { name: "Palm Trading", countryCode: "AE" } as never));
const supplierId = idOf(createSupplier(b, u, { name: "Jebel Electric", countryCode: "AE" } as never));
const bankAccountId = saveBankAccount(b, u, { name: "Main Bank", currencyCode: "AED", isActive: true } as never) as unknown as string;
const itemId = idOf(Items.saveInventoryItem(b, u, { ...Items.newInventoryItemInput(b, u), trackStock: true, name: "Pump", sku: "P-1", salesPrice: "90", purchasePrice: "27.50" }));
const locationId = getDefaultInventoryLocation(b, u)!.id;
const invoiceInput = (unitPrice: string) => ({ customerId, invoiceDate: DAY, dueDate: DAY, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId: "tax-uae-vat-5", salesAccountId: "acct-sales-4000", projectId: "" }] });
const invoice = (user: string, unitPrice = "100", intent: "draft" | "post" = "draft") => idOf(Invoices.createInvoice(b, user, invoiceInput(unitPrice) as never, intent));
invoice(u, "100", "post");

const PAGES = {
  profit: "reports/profit-loss", balance: "reports/balance-sheet", ledger: "reports/general-ledger", trial: "reports/trial-balance", cash: "reports/cash-flow-statement", forecast: "reports/cash-flow-forecast", vat: "tax/vat", vatDetail: "reports/vat-transactions",
  sales: "reports/sales-by-customer", salesItem: "reports/sales-by-item", owedToUs: "reports/accounts-receivable", customerStatement: "reports/customer-statement",
  purchases: "reports/purchases-by-supplier", weOwe: "reports/accounts-payable", supplierStatement: "reports/supplier-statement",
  stock: "reports/stock-on-hand", movement: "reports/inventory-movement", bankReport: "reports/bank-transactions",
  bank: "banking/accounts", journal: "accounting/journal", payslips: "payroll/payslips", bills: "purchases/invoices", invoices: "sales/invoices", users: "settings/users",
} as const;
const SALES = ["sales", "salesItem", "owedToUs", "customerStatement", "invoices"], PURCHASES = ["purchases", "weOwe", "supplierStatement", "bills"], STOCK = ["stock", "movement"];
const BOOKS = ["profit", "balance", "ledger", "trial", "cash", "forecast", "vat", "vatDetail", "bankReport", "bank", "journal"];

test("each role opens the pages of its job and no other", () => {
  const opens: Record<string, readonly string[]> = {
    sales: [...SALES, ...STOCK], purchasing: [...PURCHASES, ...STOCK], hr: ["payslips"], inventory: STOCK,
    accountant: [...SALES, ...PURCHASES, ...STOCK, ...BOOKS], view_only: [...SALES, ...PURCHASES, ...STOCK, ...BOOKS],
  };
  for (const { id } of PERMISSION_PRESETS) {
    const { capabilities } = getBusinessAccess(b, who[id])!;
    assert.deepEqual(Object.keys(PAGES).filter((page) => mayOpen(capabilities, `/b/${b}/${PAGES[page as keyof typeof PAGES]}`)).sort(), [...opens[id]].sort(), id);
    assert.equal(mayOpen(capabilities, `/b/${b}/reports`), id !== "hr", `${id}: the list of reports`);
  }
  // Nobody who was there before loses or needs anything: the old Sales still opens the profit until an administrator changes it.
  const before = getBusinessAccess(b, earlier)!.capabilities;
  assert.ok(mayOpen(before, `/b/${b}/${PAGES.profit}`) && mayOpen(before, `/b/${b}/${PAGES.ledger}`) && mayOpen(before, `/b/${b}/${PAGES.stock}`));
  // Accounting alone opens ledger and profit.
  assert.ok(mayOpen({ ...getEmptyCapabilities(), accounting: ["view"] }, `/b/${b}/${PAGES.profit}`));
});

test("the routes behind the reports ask for the same rights", async () => {
  const drill = (user: string, query: string) => as(user, async () => (await DrilldownRoute.GET(new Request(`${origin}/x?${query}`, { headers: { origin } }), { params: Promise.resolve({ businessId: b }) }))!.status);
  const csv = (user: string, report: string) => as(user, async () => (await CsvRoute.GET(new Request(`${origin}/x`, { headers: { origin } }), { params: Promise.resolve({ businessId: b, report }) })).status);
  const faf = (user: string) => as(user, async () => (await FafRoute.GET(new Request(`${origin}/x`, { headers: { origin } }), { params: Promise.resolve({ businessId: b }) }))!.status);
  for (const role of ["sales", "purchasing", "hr", "inventory"] as const) {
    assert.notEqual(await drill(who[role], "kind=account&accountId=acct-sales-4000"), 200, role);
    assert.notEqual(await drill(who[role], "kind=profit"), 200, role);
    for (const report of ["profit-loss", "general-ledger", "trial-balance", "balance-sheet", "cash-flow-statement", "vat-transactions", "bank-transactions", "project-profitability"]) assert.equal(await csv(who[role], report), 403, `${role}: ${report}`);
    assert.equal(await faf(who[role]), 403, role);
  }
  assert.equal(await drill(who.sales, `kind=sales&partyId=${customerId}`), 200);
  assert.notEqual(await drill(who.sales, `kind=purchases&partyId=${supplierId}`), 200);
  assert.equal(await csv(who.sales, "sales-by-customer"), 200);
  assert.equal(await csv(who.sales, "purchases-by-supplier"), 403);
  assert.equal(await csv(who.sales, "stock-on-hand"), 403, "Inventory is there to look at, not to take away");
  assert.equal(await csv(who.purchasing, "purchases-by-supplier"), 200);
  assert.equal(await csv(who.inventory, "stock-on-hand"), 200);
  for (const role of ["accountant", "view_only"] as const) {
    for (const report of ["profit-loss", "general-ledger", "sales-by-customer", "stock-on-hand", "bank-transactions"]) assert.equal(await csv(who[role], report), 200, `${role}: ${report}`);
    assert.equal(await faf(who[role]), 200);
  }
  assert.throws(() => generateFtaAuditFile(b, who.sales, {}), /right to export/);
  assert.throws(() => getReportDrilldown(b, who.inventory, { kind: "profit" }), /PERMISSION_DENIED/);
  // The check at the end of a trade report holds the profit and loss: not for who can't open that.
  assert.equal(getTradeByParty(b, who.sales, "sales", {}).check, null);
  assert.ok(getTradeByParty(b, who.accountant, "sales", {}).check);
});

test("the bookkeeper makes the VAT return; filed and opening it again are for an administrator", async () => {
  const period = { periodReference: "Q1 2026", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28" };
  for (const role of ["sales", "purchasing", "hr", "inventory", "view_only"] as const) {
    assert.throws(() => V.createVatPeriod(b, who[role], period), /right to post in General ledger & accounting/, role);
    assert.match((await as(who[role], () => VatActions.createVatPeriodAction(b, period))).error!, /right to post/);
  }
  const { id, error } = await as(who.accountant, () => VatActions.createVatPeriodAction(b, period));
  assert.equal(error, undefined);
  const adjustment = { reportBucket: "output_vat_adjustment", amount: "0", vatAmount: "1", reason: "Rounding" };
  assert.deepEqual(await as(who.accountant, () => VatActions.addVatAdjustmentAction(b, id!, adjustment)), {});
  assert.throws(() => V.addVatAdjustment(b, who.sales, id!, adjustment as never), /PERMISSION_DENIED/);
  assert.deepEqual(await as(who.accountant, () => VatActions.prepareVatPeriodAction(b, id!)), {});
  assert.equal((await as(who.accountant, () => VatActions.finalizeVatPeriodAction(b, id!))).error, undefined);
  const filed = { filedAt: "2026-04-20", filingReference: "R-1" }, reopen = { reason: "A bill came late" };
  assert.ok((await as(who.accountant, () => VatActions.fileVatPeriodExternallyAction(b, id!, filed))).error);
  assert.ok((await as(who.accountant, () => VatActions.reopenVatPeriodAction(b, id!, reopen))).error);
  assert.throws(() => V.markVatPeriodFiledExternally(b, who.accountant, id!, filed), /PERMISSION_DENIED/);
  assert.throws(() => V.reopenVatPeriod(b, who.accountant, id!, reopen), /PERMISSION_DENIED/);
  V.reopenVatPeriod(b, u, id!, reopen);
  V.addVatAdjustment(b, who.accountant, id!, adjustment as never);
});

test("a storekeeper receives goods without seeing what they cost, and the stock is worth what it is", () => {
  const order = idOf(savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [{ itemId, description: "Pump", quantity: "10", unitPrice: "30", taxCodeId: "tax-uae-vat-5", expenseAccountId: "acct-inventory-1300", projectId: "" }] } as never, "issue"));
  const cost = (id: string) => sqlite.prepare("SELECT unit_cost_minor FROM goods_receipt_lines WHERE goods_receipt_id = ? ORDER BY position").pluck().all(id);
  const keeper = who.inventory;

  // From an order: its price, whatever is sent.
  const fromOrder = newGoodsReceiptInput(b, keeper, { orderId: order });
  assert.deepEqual(fromOrder.lines.map((line) => line.unitCost), ["0.00"]);
  assert.doesNotMatch(JSON.stringify([fromOrder, getStockDocumentFormOptions("goods-receipt", b, keeper, undefined as never).items]), /30\.00|2750/);
  const first = Receipts.saveGoodsReceipt(b, keeper, { ...fromOrder, updatesStock: true, locationId, lines: [{ ...fromOrder.lines[0], quantity: "4", unitCost: "999" }] }, "post");
  assert.deepEqual(cost(first), [3_000]);
  // Without one: the item's.
  const second = Receipts.saveGoodsReceipt(b, keeper, { supplierId, date: DAY, updatesStock: true, locationId, lines: [{ itemId, description: "Pump", quantity: "2", unitCost: "0.00" }, { itemId: "", description: "Pallet", quantity: "1", unitCost: "5" }] } as never, "draft");
  assert.deepEqual(cost(second), [2_750, 0]);
  // An edit keeps what an administrator typed, line by line.
  const kept = Receipts.goodsReceiptToInput(Receipts.getGoodsReceipt(b, u, second)!);
  Receipts.saveGoodsReceipt(b, u, { ...kept, lines: [{ ...kept.lines[0], unitCost: "26.10" }, { ...kept.lines[0], unitCost: "28.90" }] }, "draft", second);
  Receipts.saveGoodsReceipt(b, keeper, { ...kept, lines: [{ ...kept.lines[0], quantity: "3", unitCost: "0.00" }, { ...kept.lines[0], unitCost: "0.00" }, { ...kept.lines[0], unitCost: "0.00" }] }, "post", second);
  assert.deepEqual(cost(second), [2_610, 2_890, 2_890]);

  // Lists, pages and reports of stock: quantities, no money.
  const value = Items.getInventoryItem(b, u, itemId)!.valueMinor;
  assert.equal(value, 4 * 3_000 + 3 * 2_610 + 2 * 2_890 + 2 * 2_890);
  saveStockAdjustment(b, u, { date: getBusinessTodayIso(), locationId, itemId, quantityChange: "-1", unitCost: "", reason: "Damaged", accountId: "acct-operating-expenses-6000", projectId: "", notes: "" } as never, "post");
  for (const user of [keeper, who.sales]) {
    const page = Items.getInventoryItem(b, user, itemId)!;
    assert.deepEqual([page.showsCosts, page.valueMinor, page.averageUnitCostMicros, page.item.purchase_price_minor, page.quantityMicros > 0], [false, 0, 0, null, true]);
    const money = [page.movements.map((row) => [row.value_delta_minor, row.unit_cost_micros]), Items.listInventoryItems(b, user).map((row) => [row.value_minor, row.average_unit_cost_micros, row.purchase_price_minor]),
      Items.listInventoryItemOptions(b, user).map((row) => row.purchasePriceMinor), getStockOnHandReport(b, user, {}).map((row) => [row.value_minor, row.average_unit_cost_micros]),
      getInventoryMovementReport(b, user, {}).map((row) => [row.value_delta_minor, row.unit_cost_micros]), listInventoryLocations(b, user).map((row) => row.value_minor), listStockAdjustments(b, user).map((row) => (row as { value_minor: number }).value_minor)];
    assert.ok(money.flat(3).every((amount) => !amount), JSON.stringify(money));
  }
  assert.ok(Items.getInventoryItem(b, who.purchasing, itemId)!.valueMinor > 0, "who buys sees it");
  // Editing the item leaves its price alone.
  const item = Items.inventoryItemToInput(Items.getInventoryItem(b, keeper, itemId)!.item);
  assert.equal(item.purchasePrice, "");
  Items.saveInventoryItem(b, keeper, { ...item, name: "Pump 2", purchasePrice: "1" }, itemId);
  assert.equal(Items.getInventoryItem(b, u, itemId)!.item.purchase_price_minor, 2_750);
});

// Purchase prices nobody types elsewhere, so that a search of everything handed out finds them: 43.21, then 47.89.
const LEAK = /43[.,]?21|47[.,]?89|129[.,]?63|143[.,]?67/;
const costlyItem = idOf(Items.saveInventoryItem(b, u, { ...Items.newInventoryItemInput(b, u), trackStock: true, name: "Valve", sku: "V-1", salesPrice: "90", purchasePrice: "" }));
const received = Receipts.saveGoodsReceipt(b, u, { supplierId, date: DAY, updatesStock: true, locationId, lines: [{ itemId: costlyItem, description: "Valve", quantity: "3", unitCost: "43.21" }] } as never, "post");

test("the paper of a goods receipt has its prices only for who may see them, whatever is switched on", async () => {
  const columns = { "lines.unit-price": true, "lines.amount": true, "totals.totals": true };
  // The storekeeper may choose what prints, prices included.
  assert.deepEqual(await as(who.inventory, () => setDocumentFieldOverridesAction(b, "goods-receipt", received, columns)), {});
  const paper = (user: string) => {
    const { data } = buildDocumentTemplateData(b, user, "Roles LLC", "AED", "goods-receipt", received);
    const settings = getDocumentTemplateSettings(b, user, "goods-receipt", received) as never;
    // The PDF, the batch and the email all print this.
    const html = renderLayoutDocument(pageLayoutOf(settings)!, { data, variant: resolveDocumentVariant("goods-receipt", settings, data), settings });
    return { data, html, view: getDocumentViewData(b, user, "Roles LLC", "AED", "goods-receipt", received) };
  };
  for (const user of [who.inventory, who.sales]) {
    const { data, html, view } = paper(user);
    assert.doesNotMatch(JSON.stringify([data, view]) + html, LEAK);
    assert.deepEqual([data.lines[0].unitPrice, data.lines[0].amount, data.subtotal, data.total, view.totalMinor, data.lines[0].quantity], ["", "", "", "", 0, "3"]);
    assert.match(html, /Valve/);
    assert.doesNotMatch(html, /AED\s*0\.00/, "no total of nothing either");
  }
  for (const user of [u, who.purchasing]) {
    const { data, html, view } = paper(user);
    assert.match(data.lines[0].unitPrice, /43\.21/);
    assert.match(data.total, /129\.63/);
    assert.ok(/43\.21/.test(html) && /129\.63/.test(html));
    assert.equal(view.totalMinor, 12_963);
  }
});

test("the history of stock documents says what goods cost only to who may see it", () => {
  const input = Receipts.goodsReceiptToInput(Receipts.getGoodsReceipt(b, u, received)!);
  Receipts.saveGoodsReceipt(b, u, { ...input, notes: "Two boxes", lines: [{ ...input.lines[0], unitCost: "47.89" }] }, "post", received);
  const projectId = idOf(createProject(b, u, { code: "", name: "Site", status: "active", customerId } as never));
  const delivery = Deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, updatesStock: true, locationId, projectId, lines: [{ itemId: costlyItem, description: "Valve", quantity: "1", unitPrice: "90", projectId }] } as never, "post");
  const delivered = Deliveries.deliveryNoteToInput(Deliveries.getDeliveryNote(b, u, delivery)!);
  Deliveries.saveDeliveryNote(b, u, { ...delivered, lines: [{ ...delivered.lines[0], quantity: "2" }] }, "post", delivery);
  // A version from before whole documents were kept: only its entry, whose accounts are compared.
  const old = { children: {}, vat: [], files: [], names: { "acct-inventory-1300": "Inventory" }, entries: [{ number: "J-1", date: DAY, sourceType: "delivery_note", description: "", postedAt: DAY, lines: [{ account_id: "acct-inventory-1300", debit_minor: 0, credit_minor: 4_321 }] }] };
  sqlite.prepare("INSERT INTO document_history (id, document_type, document_id, document_number, revision, action, reason, user_id, user_name, created_at, content_hash, snapshot_json) VALUES ('old-note', 'delivery_note', ?, 'D', 0, 'edited', NULL, '', 'x', ?, 'x', ?)").run(delivery, DAY, JSON.stringify(old));
  const opening = { date: DAY, locationId, itemId: costlyItem, quantityChange: "1", unitCost: "43.21", reason: "Opening Balance", accountId: "", projectId: "", notes: "" };
  const adjustment = idOf(saveStockAdjustment(b, u, opening as never, "post"));
  saveStockAdjustment(b, u, { ...opening, unitCost: "47.89" } as never, "post", adjustment);

  const documents = [["goods_receipt", received], ["delivery_note", delivery], ["stock_adjustment", adjustment]] as const;
  const read = (user: string, [type, id]: (typeof documents)[number]) => {
    const steps = getDocumentHistory(b, user, type, id);
    return { steps, all: JSON.stringify([steps, steps.map((step) => [versionFacts(step.before, "AED"), versionLines(step.before, "AED")])]) };
  };
  for (const document of documents) {
    for (const user of [who.inventory, who.sales]) {
      const { steps, all } = read(user, document);
      assert.ok(steps.length, document[0]);
      assert.doesNotMatch(all, LEAK, document[0]);
      assert.ok(steps.every((step) => step.before.entries.every((entry) => entry.date === DAY && !entry.lines.length)));
    }
    assert.match(read(u, document).all, LEAK, document[0]);
  }
  // What isn't about money is still told.
  const [step] = read(who.inventory, documents[0]).steps;
  assert.deepEqual(step.changes, [{ what: "Notes", from: "none", to: "Two boxes" }]);
  assert.ok(read(u, documents[0]).steps[0].changes.some((change) => /Cost$/.test(change.what)));
  // The list of adjustments goes to the browser as it is.
  for (const user of [who.inventory, who.sales]) assert.doesNotMatch(JSON.stringify(listStockAdjustments(b, user)), LEAK);
  assert.match(JSON.stringify(listStockAdjustments(b, u)), LEAK);
});

test("what goods on a project cost asks for the right to purchase prices", async () => {
  const projectId = idOf(createProject(b, u, { code: "", name: "Tower", status: "active", customerId } as never));
  Deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, updatesStock: true, locationId, projectId, lines: [{ itemId: costlyItem, description: "Valve", quantity: "1", unitPrice: "90", projectId }] } as never, "post");
  saveStockAdjustment(b, u, { date: DAY, locationId, itemId: costlyItem, quantityChange: "-1", unitCost: "", reason: "Damaged", accountId: "acct-operating-expenses-6000", projectId, notes: "" } as never, "post");
  const siteKeeper = await person({ ...getEmptyCapabilities(), projects: ["view"], inventory: ["view"], sales: ["view"] });
  for (const user of [who.inventory, who.sales, siteKeeper]) assert.deepEqual(listProjectOtherResults(b, user, projectId, "expense"), { rows: [], leftOut: true });
  for (const user of [u, who.accountant]) {
    const { rows, leftOut } = listProjectOtherResults(b, user, projectId, "expense");
    assert.deepEqual([rows.map((row) => row.sourceType).sort(), leftOut], [["delivery_note", "stock_adjustment"], false]);
    assert.ok(rows.every((row) => row.amountMinor > 0));
  }
});

test("the right to create is enough for the drafts one made oneself, and for no others", async () => {
  const [mine, theirs] = [invoice(typist), invoice(u)];
  const posted = invoice(u, "50", "post");
  const input = { ...invoiceInput("120"), reference: "Corrected" } as never;
  Invoices.updateInvoice(b, typist, mine, input, "draft");
  assert.throws(() => Invoices.updateInvoice(b, typist, mine, input, "post"), /right to post/);
  for (const id of [theirs, posted]) {
    assert.throws(() => Invoices.updateInvoice(b, typist, id, input, "draft"), /right to edit/);
    assert.match(String((await as(typist, () => InvoiceActions.deleteInvoiceAction(b, id))).error), /right to delete/);
  }
  const rights = getBusinessAccess(b, typist)!.capabilities;
  const own = new Set(listOwnDrafts(b, typist));
  assert.deepEqual([own.has(mine), own.has(theirs), own.has(posted)], [true, false, false]);
  assert.deepEqual([mine, theirs].map((id) => mayOpen(rights, `/b/${b}/sales/invoices/${id}/edit`, own)), [true, false]);
  assert.deepEqual(await as(typist, () => InvoiceActions.deleteInvoiceAction(b, mine)), {});
  // Once somebody posted it, it is a document like any other.
  const handed = invoice(typist);
  Invoices.postInvoice(b, u, handed, "post");
  assert.throws(() => Invoices.updateInvoice(b, typist, handed, input, "draft"), /right to edit/);
  // Whoever may only look makes and changes nothing; the list is read for nobody who needs it not.
  assert.throws(() => invoice(who.view_only), /right to create/);
  assert.deepEqual([listOwnDrafts(b, u), listOwnDrafts(b, who.view_only)], [[], []]);
});

test("who buys may enter an expense, sees the own ones, and no other money", () => {
  const input = (type: "money_in" | "money_out", amount: string) => ({ bankAccountId, date: DAY, type, description: "Petrol", contactName: "Station", lines: [{ accountId: type === "money_out" ? "acct-operating-expenses-6000" : "acct-sales-4000", amount, taxCodeId: "tax-out-of-scope", projectId: "" }] }) as never;
  const buyer = who.purchasing;
  const mine = BankTransactions.saveBankTransaction(b, buyer, input("money_out", "50"), "post");
  const rent = BankTransactions.saveBankTransaction(b, u, input("money_out", "7000"), "post");
  assert.throws(() => BankTransactions.saveBankTransaction(b, buyer, input("money_in", "50"), "draft"), /PERMISSION_DENIED/);
  assert.throws(() => BankTransactions.saveBankTransaction(b, buyer, input("money_out", "1"), "post", rent), /PERMISSION_DENIED/, "somebody else's");
  assert.throws(() => BankTransactions.saveBankTransaction(b, buyer, input("money_in", "50"), "post", mine), /PERMISSION_DENIED/, "nor turned into income");
  assert.throws(() => deletePostedDocument(b, buyer, "bank_transaction", rent), /PERMISSION_DENIED/);
  assert.throws(() => BankTransactions.saveBankTransaction(b, who.sales, input("money_out", "50"), "draft"), /PERMISSION_DENIED/);
  assert.deepEqual(listDocuments("payments", b, buyer, {}).rows.map((row) => row.id), [mine]);
  assert.equal(listDocuments("payments", b, u, {}).rows.length, 2);
  assert.equal(copiedBankTransactionInput(b, buyer, getBankTransactionFormData(b, buyer), rent, "money_out"), null);
  const allowed = (user: string, list: "payments" | "receipts") => moneyKinds(b, user, getBusinessAccess(b, user)!, list).allowed.map((kind) => kind.value);
  assert.deepEqual([allowed(buyer, "payments"), allowed(buyer, "receipts")], [["supplier", "other"], ["supplier"]]);
  deletePostedDocument(b, buyer, "bank_transaction", mine);
});

test("the invoice list exports every invoice its filters match, for who may export them", async () => {
  const all = await as(u, () => exportInvoiceListAction(b, "customer", { status: "", page: "1", pageSize: "1" }));
  assert.equal(all.rows?.length, Invoices.listInvoices(b, u).length);
  const posted = await as(u, () => exportInvoiceListAction(b, "customer", { status: "document:posted" }));
  assert.equal(posted.rows?.length, Invoices.listInvoices(b, u, { status: "document:posted" }).length);
  assert.deepEqual((await as(typist, () => exportInvoiceListAction(b, "customer", {}))).rows, undefined);
  assert.deepEqual((await as(who.sales, () => exportInvoiceListAction(b, "supplier", {}))).rows, undefined);
});

test("the search and the Reports page list a report only for who may open it", () => {
  const listed = (user: string) => REPORT_GROUPS.flatMap((group) => group.reports).map(({ path }) => path).filter((path) => mayOpen(getBusinessAccess(b, user)!.capabilities, `/b/${b}${path}`));
  assert.ok(listed(who.sales).includes("/reports/sales-by-customer"));
  for (const hidden of ["/reports/profit-loss", "/reports/general-ledger", "/reports/purchases-by-supplier"]) assert.ok(!listed(who.sales).includes(hidden), hidden);
  assert.ok(listed(who.accountant).includes("/reports/profit-loss"));
});

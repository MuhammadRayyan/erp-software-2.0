import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The project overview's summary cards: To invoice (what is left on the sales
// orders), Committed (what is not billed yet on issued purchase orders), pro
// formas counting in no figure, the Clients tab adding up, and which cards each
// user may see.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-project-cards-")),
  BETTER_AUTH_SECRET: "project-cards-test-key",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const projects = await import("../../src/modules/projects/project-service");
const { getProjectOperationalView } = await import("../../src/modules/projects/project-view-service");
const { projectInvoiceFigures } = await import("../../src/modules/projects/project-figures");
const { buildProjectSummaryCards } = await import("../../src/modules/projects/project-summary");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const rc = await import("../../src/modules/receipts/receipt-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const settings = sqlite.prepare(`
  SELECT default_sales_account_id AS sales, default_bank_account_id AS bank, default_purchase_expense_account_id AS expense
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { sales: string; bank: string; expense: string };
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Cards Client LLC" });
const supplierId = id(createSupplier(b, u, { name: "Cards Supplier LLC" } as never));

const newProject = (name: string) =>
  projects.createProject(b, u, { name, code: "", customerId, status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" });
const docLine = (unitPrice: string, projectId = "", taxCodeId = vat5) => ({ description: `Work ${unitPrice}`, quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId, projectId });
const saleLine = (unitPrice: string, projectId = "") => ({ description: "Works", quantity: "1", unitPrice, salesAccountId: settings.sales, taxCodeId: vat5, projectId });
const metrics = (projectId: string) => getProjectOperationalView(b, u, projectId).metrics;
const salesOrder = (lines: unknown[], extra: Record<string, unknown> = {}, intent: "issue" | "draft" = "issue") =>
  id(so.saveSalesOrder(b, u, { customerId, date: "2034-07-01", lines, ...extra } as never, intent));
const purchaseOrder = (lines: unknown[], intent: "issue" | "draft" = "issue") =>
  id(po.savePurchaseOrder(b, u, { supplierId, date: "2034-07-01", lines } as never, intent));
let billNo = 0;
const billFromOrder = (orderId: string, mode: "remaining" | "percentage" | "amount", value = "", intent: "draft" | "post" = "post") => {
  const part = po.purchaseOrderBillInput(b, u, orderId, { mode, value, amountIncludesVat: false });
  const header = po.getPurchaseOrder(b, u, orderId)!.order;
  return id(pi.savePurchaseInvoice(b, u, {
    supplierId, supplierInvoiceNumber: `CARDS-${++billNo}`, invoiceDate: "2034-07-05", dueDate: "2034-08-05", currencyCode: header.currencyCode,
    purchaseOrderId: orderId, amountsIncludeTax: header.amountsIncludeTax,
    documentDiscountType: part.documentDiscountType, documentDiscountValue: part.documentDiscountValue,
    lines: part.lines.map((line) => ({ ...line, expenseAccountId: settings.expense })),
  } as never, intent));
};

test("To invoice: a sales order on two projects gives each its share of what is left, drafts held back, never below 0", () => {
  const p1 = newProject("Order split one");
  const p2 = newProject("Order split two");
  const orderId = salesOrder([docLine("600.00", p1), docLine("400.00", p2)]);
  assert.deepEqual([metrics(p1).toInvoiceMinor, metrics(p2).toInvoiceMinor], [60_000, 40_000], "net of VAT, by each project's lines");

  // A 50% draft invoice is held back (as the order page's Remaining does).
  const half = so.createInvoiceFromSalesOrder(b, u, orderId, { mode: "percentage", value: "50" });
  assert.deepEqual([metrics(p1).toInvoiceMinor, metrics(p2).toInvoiceMinor], [30_000, 20_000]);
  si.postInvoice(b, u, half);
  assert.deepEqual([metrics(p1).toInvoiceMinor, metrics(p2).toInvoiceMinor], [30_000, 20_000], "posting changes nothing left");

  // Invoiced above the order's amount: nothing left, not a negative figure.
  si.postInvoice(b, u, so.createInvoiceFromSalesOrder(b, u, orderId, { mode: "amount", value: "800" }));
  assert.equal(so.getSalesOrder(b, u, orderId)!.invoicing.aboveOrderMinor, 30_000);
  assert.deepEqual([metrics(p1).toInvoiceMinor, metrics(p2).toInvoiceMinor], [0, 0]);
});

test("To invoice: draft and cancelled orders count nothing; a revised order counts once, at its current revision", () => {
  const projectId = newProject("Order states");
  salesOrder([docLine("1000.00", projectId)], {}, "draft");
  const cancelled = salesOrder([docLine("2000.00", projectId)]);
  so.cancelSalesOrder(b, u, cancelled);
  assert.equal(metrics(projectId).toInvoiceMinor, 0);

  const original = salesOrder([docLine("1000.00")], { projectId });
  assert.equal(metrics(projectId).toInvoiceMinor, 100_000, "the header's project covers every line");
  const revision = so.createSalesOrderRevision(b, u, original);
  so.saveSalesOrder(b, u, { customerId, projectId, date: "2034-07-02", lines: [docLine("1500.00")] } as never, "issue", revision);
  const current = sqlite.prepare("SELECT id, document_status FROM sales_orders WHERE is_latest_revision = 1 AND id IN (?, ?)").all(original, revision) as { id: string; document_status: string }[];
  assert.deepEqual(current, [{ id: revision, document_status: "active" }]);
  assert.equal(metrics(projectId).toInvoiceMinor, 150_000, "the superseded revision is not counted");

  // Completed by hand: nothing more is expected, as for a purchase order closed by hand.
  so.closeSalesOrder(b, u, revision);
  assert.equal(metrics(projectId).toInvoiceMinor, 0);
});

test("To invoice: a USD order is converted to base currency at the order's rate", () => {
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2034-07-01", rateToBase: "3.672500", source: "CBUAE", sourceReference: "project cards" });
  const dollarClient = createCustomer(b, u, { name: "Dollar Cards Inc" });
  const projectId = projects.createProject(b, u, { name: "Dollar order", code: "", customerId: dollarClient, status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" });
  salesOrder([docLine("1000.00", projectId)], { customerId: dollarClient, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2034-07-01", exchangeRateSource: "CBUAE" });
  assert.equal(metrics(projectId).toInvoiceMinor, 367_250, "USD 1,000 net × 3.6725");
});

test("quotes and orders whose currency has no rate yet are left out of the figures and counted", () => {
  saveCurrency(b, u, { code: "CHF", name: "Swiss franc", symbol: "", minorUnit: 2, isActive: true });
  const client = createCustomer(b, u, { name: "Franc Cards AG" });
  const projectId = projects.createProject(b, u, { name: "Franc order", code: "", customerId: client, status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" });
  salesOrder([docLine("500.00", projectId)], { customerId: client });
  salesOrder([docLine("1000.00", projectId)], { customerId: client, currencyCode: "CHF" });
  const figures = metrics(projectId);
  assert.deepEqual([figures.orderedMinor, figures.toInvoiceMinor], [50_000, 50_000]);
  assert.deepEqual(figures.withoutRate, { quoted: 0, ordered: 1, toInvoice: 1, committed: 0 });
  const cards = buildProjectSummaryCards({ incomeMinor: 0, expensesMinor: 0, marginPercent: null, ...figures }, { canViewSales: true, canViewPurchases: true });
  assert.deepEqual(cards.filter((card) => card.note).map((card) => [card.id, card.note]), [["ordered", "1 without a rate"], ["to-invoice", "1 without a rate"], ["outstanding", "incl. VAT"], ["collected", "incl. VAT"], ["to-pay", "incl. VAT"], ["paid", "incl. VAT"]]);
  const feed = getProjectOperationalView(b, u, projectId).activity.filter((row) => row.id.startsWith("sorder-")).map((row) => row.amountMinor);
  assert.deepEqual(feed.map((amount) => amount === null).sort(), [false, true], "no AED 0.00 for the one without a rate");
});

test("Committed: issued purchase orders less what is billed (drafts held back); closed and draft orders count nothing", () => {
  const p1 = newProject("PO split one");
  const p2 = newProject("PO split two");
  const orderId = purchaseOrder([docLine("700.00", p1, PVAT5), docLine("300.00", p2, PVAT5)]);
  assert.deepEqual([metrics(p1).committedMinor, metrics(p2).committedMinor], [70_000, 30_000]);
  const draftBill = billFromOrder(orderId, "percentage", "50", "draft");
  assert.deepEqual([metrics(p1).committedMinor, metrics(p2).committedMinor], [35_000, 15_000], "a draft bill is held back");
  pi.postPurchaseInvoiceDoc(b, u, draftBill);
  assert.deepEqual([metrics(p1).committedMinor, metrics(p2).committedMinor], [35_000, 15_000]);
  po.closePurchaseOrder(b, u, orderId);
  assert.deepEqual([metrics(p1).committedMinor, metrics(p2).committedMinor], [0, 0], "closed by hand: nothing more to bill");

  const p3 = newProject("PO states");
  purchaseOrder([docLine("500.00", p3, PVAT5)], "draft");
  assert.equal(metrics(p3).committedMinor, 0);
  const billed = purchaseOrder([docLine("500.00", p3, PVAT5)]);
  billFromOrder(billed, "remaining");
  assert.equal(po.getPurchaseOrder(b, u, billed)!.order.status, "closed");
  assert.equal(metrics(p3).committedMinor, 0, "billed in full");
});

test("a pro forma counts in no project figure: a receipt carrying its id is a plain receipt; cancelling or deleting it changes nothing", () => {
  const p1 = newProject("Pro forma one");
  const p2 = newProject("Pro forma two");
  const before = [metrics(p1), metrics(p2)];
  const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: "2034-07-01", lines: [docLine("600.00", p1), docLine("400.00", p2)] } as never, "issue"));
  assert.deepEqual([metrics(p1), metrics(p2)], before, "issuing it changes nothing");
  // An old form or request may still send a pro forma id: it is ignored, and the money is the customer's unallocated credit.
  const receipt = id(rc.createReceipt(b, u, { customerId, date: "2034-07-02", bankAccountId: settings.bank, amount: "525.00", salesProformaId: proformaId } as never));
  assert.equal((sqlite.prepare("SELECT sales_proforma_id AS p FROM receipts WHERE id = ?").get(receipt) as { p: string | null }).p, null);
  assert.deepEqual([metrics(p1), metrics(p2)], before, "an unallocated receipt is in no project figure");

  // Applied to a tax invoice on the project, it is collected there like any receipt.
  const invoiceId = si.createInvoice(b, u, { customerId, invoiceDate: "2034-07-10", dueDate: "2034-08-10", lines: [saleLine("200.00", p1)] }, "post");
  rc.applyReceiptCredit(b, u, { receiptId: receipt, invoiceId, amount: "210.00" });
  const applied = [metrics(p1), metrics(p2)];
  assert.equal(applied[0]!.collectedMinor, before[0]!.collectedMinor + 21_000);
  assert.deepEqual(applied[1], before[1]);

  spf.cancelSalesProforma(b, u, proformaId);
  assert.deepEqual([metrics(p1), metrics(p2)], applied, "cancelling it changes nothing");
  spf.deleteSalesProforma(b, u, proformaId);
  assert.deepEqual([metrics(p1), metrics(p2)], applied, "deleting it changes nothing");
});

test("Clients tab: Invoiced is net of credit notes, so Invoiced − Collected = Outstanding on every row", () => {
  const projectId = newProject("Clients add up");
  const invoiceId = si.createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-08-01", dueDate: "2034-09-01", lines: [saleLine("1000.00")] }, "post");
  rc.createReceipt(b, u, { customerId, invoiceId, date: "2034-08-02", bankAccountId: settings.bank, amount: "300.00" });
  saveCreditNote(b, u, { customerId, projectId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: invoiceId, date: "2034-08-03", taxDate: "2034-08-03", reason: "Discount", lines: [saleLine("100.00")] }, "post");
  const row = projects.listProjectCustomers(b, u, projectId).find((r) => r.customerId === customerId)!;
  assert.deepEqual([row.invoicedMinor, row.collectedMinor, row.outstandingMinor], [94_500, 30_000, 64_500], "1,050 − 105 credited; 300 paid; 645 owed");
  assert.equal(row.invoicedMinor - row.collectedMinor, row.outstandingMinor);
  assert.equal(metrics(projectId).outstandingMinor, row.outstandingMinor);
});

test("receipts shared over two projects with odd cents still add up: a paid invoice leaves nothing open on either", () => {
  const p1 = newProject("Odd cents one");
  const p2 = newProject("Odd cents two");
  const invoiceId = si.createInvoice(b, u, { customerId, invoiceDate: "2034-08-05", dueDate: "2034-09-05", lines: [saleLine("100.00", p1), saleLine("100.00", p2)] }, "post");
  for (const amount of ["70.01", "70.01", "69.98"]) rc.createReceipt(b, u, { customerId, invoiceId, date: "2034-08-06", bankAccountId: settings.bank, amount });
  const f1 = projectInvoiceFigures(sqlite, p1, "sales");
  const f2 = projectInvoiceFigures(sqlite, p2, "sales");
  assert.deepEqual([f1.invoices[0]!.openMinor, f2.invoices[0]!.openMinor], [0, 0], "rounding each receipt on its own used to leave 0.01 open on one project");
  assert.deepEqual([f1.invoices[0]!.settledMinor, f2.invoices[0]!.settledMinor], [10_500, 10_500]);
  for (const figures of [f1, f2]) {
    assert.equal(figures.settlements.reduce((sum, row) => sum + row.allocated_minor, 0), figures.invoices[0]!.settledMinor, "the listed receipts add up to the project's collected");
    assert.equal(figures.settlements.length, 3);
  }
  assert.equal(f1.settlements.reduce((s, r) => s + r.allocated_minor, 0) + f2.settlements.reduce((s, r) => s + r.allocated_minor, 0), 21_000);
});

test("summary cards: six by default, the rest hidden; sales and purchase cards follow the user's access", () => {
  const figures = {
    incomeMinor: 100_000, expensesMinor: 60_000, marginPercent: 40, quotedMinor: 1, orderedMinor: 2, toInvoiceMinor: 3, outstandingMinor: 4,
    collectedMinor: 5, committedMinor: 25_000, toPayMinor: 7, paidMinor: 8,
  };
  const all = buildProjectSummaryCards(figures, { canViewSales: true, canViewPurchases: true });
  assert.deepEqual(all.filter((card) => !card.hidden).map((card) => card.id), ["income", "expenses", "profit", "to-invoice", "outstanding", "committed"]);
  assert.deepEqual(all.filter((card) => card.hidden).map((card) => card.id), ["revised-profit", "quoted", "ordered", "collected", "to-pay", "paid"]);
  const byId = Object.fromEntries(all.map((card) => [card.id, card]));
  assert.equal(byId.profit!.valueMinor, 40_000);
  assert.equal(byId.profit!.note, "40.0% margin");
  assert.equal(byId["revised-profit"]!.valueMinor, 15_000, "profit less committed");
  assert.deepEqual(all.filter((card) => card.note === "incl. VAT").map((card) => card.id), ["outstanding", "collected", "to-pay", "paid"]);
  assert.equal(buildProjectSummaryCards({ ...figures, incomeMinor: 0, marginPercent: null }, { canViewSales: true, canViewPurchases: true })[2]!.note, null, "no margin without income");

  const noSales = buildProjectSummaryCards(figures, { canViewSales: false, canViewPurchases: true }).map((card) => card.id);
  assert.deepEqual(noSales, ["income", "expenses", "profit", "revised-profit", "committed", "to-pay", "paid"]);
  const noPurchases = buildProjectSummaryCards(figures, { canViewSales: true, canViewPurchases: false }).map((card) => card.id);
  assert.deepEqual(noPurchases, ["income", "expenses", "profit", "quoted", "ordered", "to-invoice", "outstanding", "collected"]);
  assert.deepEqual(buildProjectSummaryCards(figures, { canViewSales: false, canViewPurchases: false }).map((card) => card.id), ["income", "expenses", "profit"]);
});

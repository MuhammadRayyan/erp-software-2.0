import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Project figures: each project gets its share of the invoices and bills it is
// on (its lines' gross over the invoice gross, in base currency). Receipts,
// payments, credit/debit notes and the open balance are split by that share,
// so the overview and the Clients tab agree and projects add up to the invoice.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-project-figures-")),
  BETTER_AUTH_SECRET: "project-figures-test-key",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const projects = await import("../../src/modules/projects/project-service");
const { getProjectOperationalView, getProjectProfitability } = await import("../../src/modules/projects/project-view-service");
const { projectInvoiceFigures, prorateMinor } = await import("../../src/modules/projects/project-figures");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const settings = sqlite.prepare(`
  SELECT default_sales_account_id AS sales, default_bank_account_id AS bank,
    default_purchase_expense_account_id AS expense
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { sales: string; bank: string; expense: string };
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

const newProject = (name: string, customerId = "") =>
  projects.createProject(b, u, { name, code: "", customerId, status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" });
const saleLine = (unitPrice: string, projectId = "") => ({ description: "Works", quantity: "1", unitPrice, salesAccountId: settings.sales, taxCodeId: vat5, projectId });
const billLine = (unitPrice: string, projectId = "") => ({ description: "Materials", quantity: "1", unitPrice, expenseAccountId: settings.expense, taxCodeId: PVAT5, projectId });
const view = (projectId: string) => getProjectOperationalView(b, u, projectId);
const client = (projectId: string, customerId: string) => projects.listProjectCustomers(b, u, projectId).find((row) => row.customerId === customerId)!;
const invoiceBase = (invoiceId: string) => (sqlite.prepare("SELECT base_total_minor FROM sales_invoices WHERE id = ?").get(invoiceId) as { base_total_minor: number }).base_total_minor;

test("prorateMinor: exact shares for zero, negative and rounding cases", () => {
  assert.deepEqual(prorateMinor(10_001, [600, 400]), [6_001, 4_000], "largest remainder keeps the sum");
  assert.deepEqual(prorateMinor(94_999, [600, 400]), [56_999, 38_000]);
  assert.deepEqual(prorateMinor(0, [600, 400]), [0, 0]);
  assert.deepEqual(prorateMinor(-10_001, [600, 400]), [-6_001, -4_000]);
  assert.deepEqual(prorateMinor(500, [0, 0]), [500, 0], "no weight: the first (largest) takes it all");
  assert.deepEqual(prorateMinor(500, [-100, 0, 300]), [-250, 0, 750]);
  const mixed = prorateMinor(1_001, [-1, 3, 5]);
  assert.equal(mixed.reduce((a, c) => a + c, 0), 1_001);
  assert.deepEqual(prorateMinor(123, []), []);
});

test("credit notes reduce Outstanding on both the overview and the Clients tab", () => {
  const customerId = createCustomer(b, u, { name: "Credit Case LLC" });
  const projectId = newProject("Credit case", customerId);

  // Partial credit, like Northstar PRJ-00001: 1,050 incl. VAT − receipt 100 − credit 525 = 425.
  const partialId = createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-02-01", dueDate: "2034-03-01", lines: [saleLine("1000.00")] }, "post");
  createReceipt(b, u, { customerId, invoiceId: partialId, date: "2034-02-05", bankAccountId: settings.bank, amount: "100.00" });
  saveCreditNote(b, u, { customerId, projectId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: partialId, date: "2034-02-06", taxDate: "2034-02-06", reason: "Partly returned", lines: [saleLine("500.00")] }, "post");

  // Full credit: nothing left to collect.
  const fullId = createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-02-10", dueDate: "2034-03-10", lines: [saleLine("1000.00")] }, "post");
  saveCreditNote(b, u, { customerId, projectId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: fullId, date: "2034-02-11", taxDate: "2034-02-11", reason: "Cancelled", lines: [saleLine("1000.00")] }, "post");

  // A draft invoice changes nothing.
  createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-02-12", dueDate: "2034-03-12", lines: [saleLine("9999.00")] }, "draft");

  const operational = view(projectId);
  assert.equal(operational.metrics.collectedMinor, 10_000);
  assert.equal(operational.metrics.outstandingMinor, 42_500);
  const row = client(projectId, customerId);
  assert.equal(row.invoicedMinor, 52_500, "invoiced less credit notes, VAT included: 2,100 − 525 − 1,050");
  assert.equal(row.invoicedMinor - row.collectedMinor, row.outstandingMinor, "the row adds up");
  assert.equal(row.collectedMinor, 10_000);
  assert.equal(row.outstandingMinor, 42_500, "credit notes are not still owed");
  const shares = projectInvoiceFigures(sqlite, projectId, "sales");
  assert.equal(shares.invoices.find((s) => s.invoiceId === fullId)?.creditedMinor, 105_000);
  assert.equal(shares.invoices.find((s) => s.invoiceId === fullId)?.openMinor, 0);
});

test("a USD invoice is shown in base currency on the Clients tab", () => {
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2034-03-01", rateToBase: "3.672500", source: "CBUAE", sourceReference: "project figures" });
  const customerId = createCustomer(b, u, { name: "Dollar Client Inc" });
  const projectId = newProject("Dollar project", customerId);
  const usd = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2034-03-01", exchangeRateSource: "CBUAE" as const };
  const invoiceId = createInvoice(b, u, { ...usd, customerId, projectId, invoiceDate: "2034-03-01", dueDate: "2034-04-01", lines: [saleLine("1000.00")] }, "post");
  createReceipt(b, u, { ...usd, customerId, invoiceId, date: "2034-03-02", bankAccountId: settings.bank, amount: "250.00" });

  const base = invoiceBase(invoiceId);
  assert.notEqual(base, 105_000, "USD 1,050 is not AED 1,050");
  assert.equal(base, 385_613, "USD 1,050 × 3.6725, rounded");
  const released = (sqlite.prepare("SELECT SUM(base_carrying_amount_released) AS v FROM receipt_allocations WHERE sales_invoice_id = ?").get(invoiceId) as { v: number }).v;
  const row = client(projectId, customerId);
  assert.equal(row.invoicedMinor, base);
  assert.equal(row.collectedMinor, released);
  assert.equal(row.outstandingMinor, base - released);
  const operational = view(projectId);
  assert.equal(operational.metrics.collectedMinor, released);
  assert.equal(operational.metrics.outstandingMinor, base - released);
});

test("an invoice split 600/400 across two projects gives each its share, and they add up to the invoice", () => {
  const customerId = createCustomer(b, u, { name: "Split Client LLC" });
  const p1 = newProject("Split one", customerId);
  const p2 = newProject("Split two", customerId);
  const invoiceId = createInvoice(b, u, { customerId, invoiceDate: "2034-04-01", dueDate: "2034-05-01", lines: [saleLine("600.00", p1), saleLine("400.00", p2)] }, "post");

  // Before any receipt: all open, split 630 / 420.
  assert.equal(view(p1).metrics.outstandingMinor, 63_000);
  assert.equal(view(p2).metrics.outstandingMinor, 42_000);

  // Partial receipt with an odd cent: 100.01 → 60.01 / 40.00.
  createReceipt(b, u, { customerId, invoiceId, date: "2034-04-05", bankAccountId: settings.bank, amount: "100.01" });
  let v1 = view(p1);
  let v2 = view(p2);
  assert.equal(v1.metrics.collectedMinor, 6_001);
  assert.equal(v2.metrics.collectedMinor, 4_000);
  assert.equal(v1.metrics.collectedMinor + v2.metrics.collectedMinor, 10_001);
  assert.equal(v1.metrics.outstandingMinor + v2.metrics.outstandingMinor, 94_999);
  assert.deepEqual([v1.metrics.outstandingMinor, v2.metrics.outstandingMinor], [56_999, 38_000]);
  assert.deepEqual([client(p1, customerId).collectedMinor, client(p2, customerId).collectedMinor], [6_001, 4_000], "Clients tab no longer takes the whole receipt for both");
  assert.deepEqual([client(p1, customerId).outstandingMinor, client(p2, customerId).outstandingMinor], [56_999, 38_000]);
  assert.equal(v1.receipts.length, 1, "the receipt is listed with the project's share");
  assert.equal(v1.receipts[0]?.allocated_minor, 6_001);

  // Full receipt of the rest.
  createReceipt(b, u, { customerId, invoiceId, date: "2034-04-20", bankAccountId: settings.bank, amount: "949.99" });
  v1 = view(p1);
  v2 = view(p2);
  assert.equal(v1.metrics.collectedMinor + v2.metrics.collectedMinor, 105_000);
  assert.deepEqual([v1.metrics.outstandingMinor, v2.metrics.outstandingMinor], [0, 0]);
  const s1 = projectInvoiceFigures(sqlite, p1, "sales").invoices[0]!;
  const s2 = projectInvoiceFigures(sqlite, p2, "sales").invoices[0]!;
  assert.deepEqual([s1.baseMinor, s2.baseMinor], [63_000, 42_000]);
  assert.equal(s1.baseMinor + s2.baseMinor, invoiceBase(invoiceId));
  assert.equal(client(p1, customerId).invoicedMinor + client(p2, customerId).invoicedMinor, invoiceBase(invoiceId));
  assert.equal(client(p1, customerId).collectedMinor, v1.metrics.collectedMinor, "overview and Clients tab agree");
  assert.equal(client(p2, customerId).collectedMinor, v2.metrics.collectedMinor);
  // The Sales tab still shows each project's own lines, net.
  assert.deepEqual([v1.salesInvoices[0]?.netMinor, v2.salesInvoices[0]?.netMinor], [60_000, 40_000]);
});

test("an invoice with an unassigned line keeps that share out of every project", () => {
  const customerId = createCustomer(b, u, { name: "Partly Assigned LLC" });
  const projectId = newProject("Partly assigned", customerId);
  const invoiceId = createInvoice(b, u, { customerId, invoiceDate: "2034-04-02", dueDate: "2034-05-02", lines: [saleLine("750.00", projectId), saleLine("250.00")] }, "post");
  createReceipt(b, u, { customerId, invoiceId, date: "2034-04-06", bankAccountId: settings.bank, amount: "210.00" });
  const operational = view(projectId);
  assert.equal(operational.metrics.collectedMinor, 15_750);
  assert.equal(operational.metrics.outstandingMinor, 63_000);
  assert.equal(client(projectId, customerId).invoicedMinor, 78_750);
});

test("bills split across projects: supplier payments are shared out, debit notes are not payments", () => {
  const supplierId = id(createSupplier(b, u, { name: "Split Supplier LLC" } as never));
  const p1 = newProject("Bill split one");
  const p2 = newProject("Bill split two");
  const billId = savePurchaseInvoice(b, u, {
    supplierId, supplierInvoiceNumber: "PF-SPLIT-1", invoiceDate: "2034-05-01", taxDate: "2034-05-01", dueDate: "2034-06-01",
    lines: [billLine("700.00", p1), billLine("300.00", p2)],
  }, "post");
  createSupplierPayment(b, u, { supplierId, purchaseInvoiceId: billId, date: "2034-05-05", bankAccountId: settings.bank, amount: "500.00" });
  saveDebitNote(b, u, { supplierId, purchaseInvoiceId: billId, date: "2034-05-06", taxDate: "2034-05-06", lines: [billLine("200.00", p1)] }, "post");

  const v1 = view(p1);
  const v2 = view(p2);
  assert.deepEqual([v1.metrics.paidMinor, v2.metrics.paidMinor], [35_000, 15_000]);
  assert.equal(v1.metrics.paidMinor + v2.metrics.paidMinor, 50_000);
  assert.equal(v1.payments[0]?.allocated_minor, 35_000);
  const f1 = projectInvoiceFigures(sqlite, p1, "purchases").invoices[0]!;
  const f2 = projectInvoiceFigures(sqlite, p2, "purchases").invoices[0]!;
  assert.deepEqual([f1.baseMinor, f2.baseMinor], [73_500, 31_500]);
  assert.deepEqual([f1.creditedMinor, f2.creditedMinor], [14_700, 6_300], "the 210.00 debit note is shared by the bill's split");
  assert.equal(f1.openMinor + f2.openMinor, 105_000 - 50_000 - 21_000);
  assert.deepEqual([v1.purchaseInvoices[0]?.netMinor, v2.purchaseInvoices[0]?.netMinor], [70_000, 30_000], "the Purchases tab shows each project's own lines");
  assert.deepEqual([v1.metrics.toPayMinor, v2.metrics.toPayMinor], [f1.openMinor, f2.openMinor], "To pay is the open part of the bill, VAT included");
});

test("deleting a project used only on a sales order or a pro forma gives the friendly message", () => {
  const customerId = createCustomer(b, u, { name: "Order Only LLC" });
  const line = { description: "Fit-out", quantity: "1", unitPrice: "1000.00", discountType: "none", discountValue: "0", taxCodeId: vat5 };
  const orderProject = newProject("Order only", customerId);
  so.saveSalesOrder(b, u, { customerId, projectId: orderProject, date: "2034-06-01", lines: [line] } as never, "draft");
  assert.throws(() => projects.deleteProject(b, u, orderProject), /Cannot delete this project because it has related documents or activity\./);

  // A pro forma names a project only as a label: the project can still be deleted, and the pro forma lets go of it.
  const proformaProject = newProject("Pro forma only", customerId);
  const proformaId = spf.saveSalesProforma(b, u, { customerId, projectId: proformaProject, date: "2034-06-01", lines: [{ ...line, projectId: proformaProject }] } as never, "draft") as unknown as string;
  projects.deleteProject(b, u, proformaProject);
  assert.equal(sqlite.prepare("SELECT 1 FROM projects WHERE id = ?").get(proformaProject), undefined);
  assert.deepEqual(sqlite.prepare("SELECT project_id FROM sales_proformas WHERE id = ?").get(proformaId), { project_id: null });
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM sales_proforma_lines WHERE proforma_id = ? AND project_id IS NOT NULL").get(proformaId) as { n: number }).n, 0);

  const unused = newProject("Unused", customerId);
  projects.deleteProject(b, u, unused);
  assert.equal(sqlite.prepare("SELECT 1 FROM projects WHERE id = ?").get(unused), undefined);
});

test("the delete guard covers every table that refers to a project", () => {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  const referencing = tables
    .filter(({ name }) => (sqlite.prepare(`PRAGMA foreign_key_list("${name}")`).all() as { table: string }[]).some((fk) => fk.table === "projects"))
    .map(({ name }) => name)
    .filter((name) => name !== "project_customers");
  const guarded = new Set<string>([...projects.PROJECT_REFERENCE_TABLES, ...projects.PROJECT_LABEL_TABLES]);
  assert.deepEqual(referencing.filter((name) => !guarded.has(name)), [], "every referencing table is checked (or cleared) before delete");
  for (const table of guarded) assert.ok(referencing.includes(table), `${table} refers to projects`);
});

test("changing the primary client is refused when a sales order belongs to an unassociated customer", () => {
  const orderCustomer = createCustomer(b, u, { name: "Order Customer LLC" });
  const newPrimary = createCustomer(b, u, { name: "New Primary LLC" });
  const projectId = newProject("Unowned project");
  const line = { description: "Survey", quantity: "1", unitPrice: "100.00", discountType: "none", discountValue: "0", taxCodeId: vat5 };
  so.saveSalesOrder(b, u, { customerId: orderCustomer, projectId, date: "2034-06-02", lines: [line] } as never, "draft");
  const input = { name: "Unowned project", code: "", customerId: newPrimary, status: "active" as const, description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" };
  assert.throws(() => projects.updateProject(b, u, projectId, input), /documents belonging to an unassociated customer/);
  // With the order's customer on the project, the change goes through.
  projects.addProjectCustomer(b, u, projectId, { customerId: orderCustomer, role: "tenant", notes: "", isPrimary: false } as never);
  projects.updateProject(b, u, projectId, input);
  assert.throws(() => projects.removeProjectCustomer(b, u, projectId, orderCustomer), /Cannot remove customer because transactions/);
});

test("the profitability report filters to one project when asked", () => {
  const all = getProjectProfitability(b, u, {});
  assert.ok(all.length > 1);
  const target = all[1]!;
  const one = getProjectProfitability(b, u, { projectId: target.id });
  assert.deepEqual(one.map((row) => row.id), [target.id]);
  assert.equal(getProjectProfitability(b, u, { projectId: "" }).length, all.length, "empty means all");
});

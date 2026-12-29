import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Project figures: each project gets its share of the invoices and bills it is
// on (its lines' gross over the invoice gross, in base currency). A credit or
// debit note belongs to the projects of its own lines; receipts, payments and
// the open balance are split by what the notes leave of the shares. So the
// overview and the Clients tab agree and projects add up to the invoice.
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
const { projectInvoiceFigures, projectInvoiceTotals, prorateMinor } = await import("../../src/modules/projects/project-figures");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const { createRefund, voidRefund } = await import("../../src/modules/settlement/refund-service");
const { applyCreditNoteToInvoice, applyDebitNoteToPurchaseInvoice } = await import("../../src/modules/settlement/party-credit-service");
const { createProjectNote } = await import("../../src/modules/projects/project-note-service");
const { getProjectAttachment, uploadProjectAttachment } = await import("../../src/modules/projects/project-attachment-service");
const { listProjectOtherResults } = await import("../../src/modules/projects/project-view-service");
const { marginPercent } = await import("../../src/modules/projects/project-summary");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { saveManualJournal, voidManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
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
  // 735 less its own 210, and 315: the 500 paid is shared 525 to 315.
  assert.deepEqual([v1.metrics.paidMinor, v2.metrics.paidMinor], [31_250, 18_750]);
  assert.equal(v1.payments[0]?.allocated_minor, 31_250);
  const f1 = projectInvoiceFigures(sqlite, p1, "purchases").invoices[0]!;
  const f2 = projectInvoiceFigures(sqlite, p2, "purchases").invoices[0]!;
  assert.deepEqual([f1.baseMinor, f2.baseMinor], [73_500, 31_500]);
  assert.deepEqual([f1.creditedMinor, f2.creditedMinor], [21_000, 0], "the debit note is for the project on its line, as in the ledger");
  assert.equal(f1.openMinor + f2.openMinor, 105_000 - 50_000 - 21_000);
  assert.deepEqual([v1.purchaseInvoices[0]?.netMinor, v2.purchaseInvoices[0]?.netMinor], [70_000, 30_000], "the Purchases tab shows each project's own lines");
  assert.deepEqual([v1.metrics.toPayMinor, v2.metrics.toPayMinor], [f1.openMinor, f2.openMinor], "To pay is the open part of the bill, VAT included");
});

test("deleting a project used only on a sales order or a pro forma names what is in the way", () => {
  const customerId = createCustomer(b, u, { name: "Order Only LLC" });
  const line = { description: "Fit-out", quantity: "1", unitPrice: "1000.00", discountType: "none", discountValue: "0", taxCodeId: vat5 };
  const orderProject = newProject("Order only", customerId);
  so.saveSalesOrder(b, u, { customerId, projectId: orderProject, date: "2034-06-01", lines: [line] } as never, "draft");
  assert.throws(() => projects.deleteProject(b, u, orderProject), /^Error: \S+ Order only is on 1 sales order, so it can't be deleted\. Mark it as completed instead\.$/);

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
    .map(({ name }) => name);
  const guarded = new Set<string>([...projects.PROJECT_REFERENCE_TABLES, ...projects.PROJECT_LABEL_TABLES, ...projects.PROJECT_OWN_TABLES]);
  assert.deepEqual(referencing.filter((name) => !guarded.has(name)), [], "every referencing table is checked, cleared or deleted along");
  for (const table of guarded) assert.ok(referencing.includes(table), `${table} refers to projects`);
});

test("a project has one primary client: the former one becomes a co-client, and who has documents on it stays", () => {
  const orderCustomer = createCustomer(b, u, { name: "Order Customer LLC" });
  const first = createCustomer(b, u, { name: "First Primary LLC" });
  const second = createCustomer(b, u, { name: "Second Primary LLC" });
  const projectId = newProject("Unowned project");
  const line = { description: "Survey", quantity: "1", unitPrice: "100.00", discountType: "none", discountValue: "0", taxCodeId: vat5 };
  so.saveSalesOrder(b, u, { customerId: orderCustomer, projectId, date: "2034-06-02", lines: [line] } as never, "draft");
  assert.equal(projects.listProjectCustomers(b, u, projectId).length, 0, "a project of nobody stays open to everyone");
  const input = { name: "Unowned project", code: "", customerId: first, status: "active" as const, description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" };
  const clients = () => projects.listProjectCustomers(b, u, projectId).map((row) => [row.customerName, row.role, row.isPrimary, row.notes]);
  projects.updateProject(b, u, projectId, input);
  assert.deepEqual(clients(), [["First Primary LLC", "primary_client", true, null], ["Order Customer LLC", "co_client", false, null]]);
  projects.updateProject(b, u, projectId, { ...input, customerId: second });
  assert.deepEqual(clients(), [["Second Primary LLC", "primary_client", true, null], ["First Primary LLC", "co_client", false, null], ["Order Customer LLC", "co_client", false, null]]);
  // From the Clients tab the same, and another role is kept.
  projects.addProjectCustomer(b, u, projectId, { customerId: orderCustomer, role: "tenant", notes: "Unit 4", isPrimary: false } as never);
  projects.addProjectCustomer(b, u, projectId, { customerId: first, role: "primary_client" } as never);
  assert.deepEqual(clients().map(([name, role]) => [name, role]), [["First Primary LLC", "primary_client"], ["Second Primary LLC", "co_client"], ["Order Customer LLC", "tenant"]]);
  projects.updateProject(b, u, projectId, { ...input, customerId: "" });
  assert.ok(clients().every(([, role, primary]) => role !== "primary_client" && !primary), "no customer: no primary client");
  // A project of before: two with the role, and the word as a note.
  sqlite.prepare("UPDATE project_customers SET role = 'primary_client', notes = 'Primary Client' WHERE project_id = ?").run(projectId);
  assert.deepEqual(clients().map(([, role, , notes]) => [role, notes]), [["co_client", null], ["co_client", null], ["co_client", null]]);
  assert.throws(() => projects.removeProjectCustomer(b, u, projectId, orderCustomer), /Cannot remove customer because transactions/);
});

test("a project is deleted with its notes and files; the log names its number", async () => {
  const projectId = newProject("Note only");
  const code = projects.getProject(b, u, projectId)!.code;
  assert.match(code, /^PRJ-/);
  assert.equal(sqlite.prepare("SELECT entity_number FROM activity_logs WHERE entity_id = ? AND action = 'created'").pluck().get(projectId), code);
  createProjectNote(b, u, projectId, "Call the site engineer");
  await uploadProjectAttachment(b, u, projectId, new File(["plan"], "plan.txt", { type: "text/plain" }));
  const attachment = sqlite.prepare("SELECT id FROM project_attachments WHERE project_id = ?").pluck().get(projectId) as string;
  const file = getProjectAttachment(b, u, attachment)!.fullPath;
  assert.ok(existsSync(file));
  projects.deleteProject(b, u, projectId);
  assert.equal(existsSync(file), false, "the file is gone too");
  assert.equal(sqlite.prepare("SELECT (SELECT COUNT(*) FROM project_notes WHERE project_id = @id) + (SELECT COUNT(*) FROM project_attachments WHERE project_id = @id)").pluck().get({ id: projectId }), 0);
  assert.equal(sqlite.prepare("SELECT entity_number FROM activity_logs WHERE entity_id = ? AND action = 'deleted'").pluck().get(projectId), code);
});

test("completed and reopened from the menu, logged once each", () => {
  const projectId = newProject("Finish me");
  const log = () => sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid").pluck().all(projectId).slice(1);
  projects.setProjectCompleted(b, u, projectId, true);
  projects.setProjectCompleted(b, u, projectId, true);
  assert.equal(projects.getProject(b, u, projectId)!.status, "completed");
  projects.setProjectCompleted(b, u, projectId, false);
  assert.deepEqual([projects.getProject(b, u, projectId)!.status, projects.getProject(b, u, projectId)!.isActive], ["active", true]);
  assert.deepEqual(log(), ['Completed project "Finish me"', 'Reopened project "Finish me"']);
});

/** What the ledger's documents say came in and went back, in AED, for figures worked out another way. */
const cashOf = (projectId: string) => (sqlite.prepare(`
  SELECT (SELECT COALESCE(SUM(a.base_carrying_amount_released), 0) FROM receipt_allocations a INNER JOIN sales_invoices i ON i.id = a.sales_invoice_id WHERE i.project_id = @p)
    - (SELECT COALESCE(SUM(l.released_carrying_amount_minor), 0) FROM customer_refund_lines l INNER JOIN customer_refunds r ON r.id = l.refund_id AND r.document_status = 'posted'
        INNER JOIN sales_credit_notes n ON n.id = l.credit_note_id WHERE n.project_id = @p)
`).pluck().get({ p: projectId }) as number);
const refundOf = (sourceId: string, amount: string, side: "customer" | "supplier" = "customer") =>
  createRefund(b, u, side, { date: "2034-09-20", bankAccountId: settings.bank, lines: [{ sourceKind: "note", sourceId, amount }] } as never);

test("a refunded project collected nothing, in full and in parts, and a void refund counts again", () => {
  const customerId = createCustomer(b, u, { name: "Refund Client LLC" });
  const sell = (projectId: string, amount: string) => createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-09-01", dueDate: "2034-10-01", lines: [saleLine(amount)] }, "post");
  const credit = (projectId: string, sourceInvoiceId: string, amount: string) => id(saveCreditNote(b, u, { einvoiceReasonCode: "DL8.61.1.D", customerId, projectId, sourceInvoiceId, date: "2034-09-10", taxDate: "2034-09-10", reason: "Returned", lines: [saleLine(amount)] }, "post"));
  const figures = (projectId: string) => { const row = client(projectId, customerId); return [row.invoicedMinor, row.collectedMinor, row.outstandingMinor]; };

  const whole = newProject("Refunded in full", customerId);
  const invoiceId = sell(whole, "1000.00");
  createReceipt(b, u, { customerId, invoiceId, date: "2034-09-02", bankAccountId: settings.bank, amount: "1050.00" });
  const noteId = credit(whole, invoiceId, "1000.00");
  assert.deepEqual(figures(whole), [0, 105_000, -105_000], "credited, not paid back yet: the business owes it");
  const { id: refundId } = refundOf(noteId, "1050.00") as { id: string };
  assert.deepEqual(figures(whole), [0, 0, 0]);
  assert.equal(view(whole).metrics.collectedMinor, cashOf(whole));
  assert.deepEqual(view(whole).receipts.map((row) => [row.kind, row.against.kind, row.allocated_minor]), [["refund", "note", -105_000], ["payment", "invoice", 105_000]]);
  voidRefund(b, u, "customer", refundId);
  assert.deepEqual(figures(whole), [0, 105_000, -105_000]);

  const part = newProject("Refunded in part", customerId);
  const bigger = sell(part, "8000.00");
  createReceipt(b, u, { customerId, invoiceId: bigger, date: "2034-09-02", bankAccountId: settings.bank, amount: "4400.00" });
  refundOf(credit(part, bigger, "4000.00"), "200.00");
  assert.deepEqual(figures(part), [420_000, 420_000, 0]);
  assert.equal(view(part).metrics.collectedMinor, cashOf(part));
  assert.equal(view(part).receipts.reduce((sum, row) => sum + row.allocated_minor, 0), 420_000, "the list adds up to Collected");
});

test("credit of one project used on another: the money moves with it, once", () => {
  const customerId = createCustomer(b, u, { name: "Moves Credit LLC" });
  const [from, to] = [newProject("Credit from", customerId), newProject("Credit to", customerId)];
  const sell = (projectId: string) => createInvoice(b, u, { customerId, projectId, invoiceDate: "2034-09-01", dueDate: "2034-10-01", lines: [saleLine("1000.00")] }, "post");
  const [paid, open] = [sell(from), sell(to)];
  createReceipt(b, u, { customerId, invoiceId: paid, date: "2034-09-02", bankAccountId: settings.bank, amount: "1050.00" });
  const noteId = id(saveCreditNote(b, u, { einvoiceReasonCode: "DL8.61.1.D", customerId, projectId: from, sourceInvoiceId: paid, date: "2034-09-10", taxDate: "2034-09-10", reason: "Moved", lines: [saleLine("1000.00")] }, "post"));
  applyCreditNoteToInvoice(b, u, { noteId, documentId: open, amount: "1050.00" });
  const figures = (projectId: string) => { const row = client(projectId, customerId); return [row.invoicedMinor, row.collectedMinor, row.outstandingMinor]; };
  assert.deepEqual([figures(from), figures(to)], [[0, 0, 0], [105_000, 105_000, 0]]);
  assert.deepEqual([view(from).receipts.map((row) => row.allocated_minor), view(to).receipts.map((row) => [row.kind, row.allocated_minor])], [[-105_000, 105_000], [["note", 105_000]]]);
});

// Notes over several projects, on both sides: the projects together are the invoices less the notes, and the cash.
for (const side of ["sales", "purchases"] as const) {
  test(`${side}: a note over two projects is shared by its own lines, wherever it is used`, () => {
    const partyId = side === "sales" ? createCustomer(b, u, { name: "Two Projects LLC" }) : id(createSupplier(b, u, { name: "Two Projects Trading" } as never));
    let number = 0;
    type Lines = readonly [amount: string, projectId?: string][];
    const issue = (lines: Lines) => side === "sales"
      ? createInvoice(b, u, { customerId: partyId, invoiceDate: "2034-09-01", dueDate: "2034-10-01", lines: lines.map(([amount, projectId]) => saleLine(amount, projectId)) }, "post")
      : savePurchaseInvoice(b, u, { supplierId: partyId, supplierInvoiceNumber: `PF-TWO-${++number}`, invoiceDate: "2034-09-01", taxDate: "2034-09-01", dueDate: "2034-10-01", lines: lines.map(([amount, projectId]) => billLine(amount, projectId)) }, "post");
    const pay = (invoiceId: string, amount: string) => side === "sales"
      ? createReceipt(b, u, { customerId: partyId, invoiceId, date: "2034-09-02", bankAccountId: settings.bank, amount })
      : createSupplierPayment(b, u, { supplierId: partyId, purchaseInvoiceId: invoiceId, date: "2034-09-02", bankAccountId: settings.bank, amount });
    const note = (sourceId: string, lines: Lines) => id(side === "sales"
      ? saveCreditNote(b, u, { einvoiceReasonCode: "DL8.61.1.D", customerId: partyId, sourceInvoiceId: sourceId, date: "2034-09-10", taxDate: "2034-09-10", reason: "Returned", lines: lines.map(([amount, projectId]) => saleLine(amount, projectId)) }, "post")
      : saveDebitNote(b, u, { supplierId: partyId, purchaseInvoiceId: sourceId, date: "2034-09-10", taxDate: "2034-09-10", lines: lines.map(([amount, projectId]) => billLine(amount, projectId)) }, "post"));
    const use = (noteId: string, documentId: string, amount: string) => (side === "sales" ? applyCreditNoteToInvoice : applyDebitNoteToPurchaseInvoice)(b, u, { noteId, documentId, amount });
    /** [invoiced, collected, outstanding] of new projects on what `make` does with them, and that the rows of each add up to it. */
    const figures = (make: (projectIds: string[]) => void) => {
      const ids = ["A", "B", "C"].map((name) => newProject(`Case ${side} ${++number} ${name}`));
      make(ids);
      return ids.map((projectId) => {
        const all = projectInvoiceFigures(sqlite, projectId, side);
        const totals = projectInvoiceTotals(all);
        assert.equal(all.settlements.reduce((sum, row) => sum + row.allocated_minor, 0), totals.settledMinor, "the list adds up");
        return [totals.invoicedMinor, totals.settledMinor, totals.openMinor];
      });
    };
    const sum = (rows: number[][]) => [0, 1, 2].map((at) => rows.reduce((total, row) => total + row[at], 0));

    // 210 paid, 210 credited, used on an invoice of A alone: 420 invoiced less 210, 210 in the bank.
    let result = figures(([a, second]) => {
      const shared = issue([["100.00", a], ["100.00", second]]);
      pay(shared, "210.00");
      const other = issue([["200.00", a]]);
      use(note(shared, [["100.00", a], ["100.00", second]]), other, "210.00");
    });
    assert.deepEqual(result, [[21_000, 21_000, 0], [0, 0, 0], [0, 0, 0]]);

    // On an unpaid invoice of A alone: B's part paid it, so the two add up to nothing.
    result = figures(([a, second]) => { note(issue([["200.00", a]]), [["100.00", a], ["100.00", second]]); });
    assert.deepEqual(result, [[10_500, 10_500, 0], [-10_500, -10_500, 0], [0, 0, 0]]);
    assert.deepEqual(sum(result), [0, 0, 0]);

    // One line of a shared invoice: only its project is credited, and what is paid then is the other's.
    result = figures(([a, second]) => { note(issue([["100.00", a], ["100.00", second]]), [["100.00", a]]); });
    assert.deepEqual(result, [[0, 0, 0], [10_500, 0, 10_500], [0, 0, 0]]);
    result = figures(([a, second]) => { const invoice = issue([["100.00", a], ["100.00", second]]); note(invoice, [["100.00", a]]); pay(invoice, "50.00"); });
    assert.deepEqual(result, [[0, 0, 0], [10_500, 5_000, 5_500], [0, 0, 0]]);

    // More credit than A has on it: the rest pays what B owes there.
    result = figures(([a, second]) => { note(issue([["100.00", a], ["100.00", second]]), [["150.00", a]]); });
    assert.deepEqual(result, [[-5_250, -5_250, 0], [10_500, 5_250, 5_250], [0, 0, 0]]);
    assert.deepEqual(sum(result), [5_250, 0, 5_250]);

    // A note without a project credits whoever is on its own invoice.
    result = figures(([a, second]) => { note(issue([["100.00", a], ["300.00", second]]), [["200.00"]]); });
    assert.deepEqual(result, [[5_250, 0, 5_250], [15_750, 0, 15_750], [0, 0, 0]]);

    // Odd amounts, three projects, a note used on two invoices and paid back in part: to the fils.
    result = figures(([a, second, third]) => {
      const first = issue([["33.33", a], ["33.33", second], ["33.35", third]]);
      pay(first, "105.01");
      const noteId = note(first, [["33.33", a], ["33.33", second], ["33.35", third]]);
      use(noteId, issue([["20.00", a], ["0.01", third]]), "17.77");
      use(noteId, issue([["70.00", second]]), "31.13");
      refundOf(noteId, "11.11", side === "sales" ? "customer" : "supplier");
    });
    assert.deepEqual(sum(result), [2_101 + 7_350, 10_501 - 1_111, 2_101 + 7_350 - (10_501 - 1_111)]);
  });
}

test("Paid is less what a supplier paid back; costs open line by line and add up", async () => {
  const supplierId = id(createSupplier(b, u, { name: "Refunding Supplier LLC" } as never));
  const projectId = newProject("Supplier refund");
  const billId = savePurchaseInvoice(b, u, { supplierId, projectId, supplierInvoiceNumber: "PF-REF-1", invoiceDate: "2034-09-01", taxDate: "2034-09-01", dueDate: "2034-10-01", lines: [billLine("1000.00")] }, "post");
  createSupplierPayment(b, u, { supplierId, purchaseInvoiceId: billId, date: "2034-09-02", bankAccountId: settings.bank, amount: "1050.00" });
  const noteId = id(saveDebitNote(b, u, { supplierId, projectId, purchaseInvoiceId: billId, date: "2034-09-10", taxDate: "2034-09-10", lines: [billLine("400.00")] }, "post"));
  refundOf(noteId, "420.00", "supplier");
  assert.deepEqual([view(projectId).metrics.paidMinor, view(projectId).metrics.toPayMinor], [63_000, 0]);
  assert.deepEqual(view(projectId).debitNotes.map((row) => [row.id, row.netMinor]), [[noteId, 40_000]]);

  // Money out and a journal entry with the project, and a journal entry taken back.
  const out = id(saveBankTransaction(b, u, { type: "money_out", date: "2034-09-12", bankAccountId: sqlite.prepare("SELECT id FROM bank_accounts WHERE ledger_account_id = ?").pluck().get(settings.bank), payee: "Porter", description: "Porter", lines: [{ accountId: settings.expense, taxCodeId: "tax-out-of-scope", projectId, description: "Porter", amount: "100.00" }] } as never, "post"));
  const accrued = sqlite.prepare("SELECT id FROM accounts WHERE type = 'equity' AND is_active = 1 AND id <> 'acct-opening-balance-equity' LIMIT 1").pluck().get() as string;
  const entry = (amount: string) => id(saveManualJournal(b, u, { date: "2034-09-13", narration: "Site salaries", lines: [{ accountId: settings.expense, debit: amount, projectId }, { accountId: accrued, credit: amount }] } as never, "post"));
  const kept = entry("250.00");
  voidManualJournal(b, u, entry("999.00"));

  const cost = projects.getProject(b, u, projectId)!.costMinor;
  assert.equal(cost, 100_000 - 40_000 + 10_000 + 25_000);
  const { rows: other, leftOut } = listProjectOtherResults(b, u, projectId, "expense");
  assert.equal(leftOut, false);
  assert.deepEqual(other.map((row) => [row.sourceType, row.sourceId, row.amountMinor]), [["manual_journal", kept, 25_000], ["bank_transaction", out, 10_000]], "invoices and notes are listed by themselves, a void entry not at all");
  // Each entry only for who may view where it is from; the others are not even numbers to them.
  const seenBy = async (name: string, capabilities: object) => {
    const member = (await createAndAddBusinessUser(b, u, { name, email: `${name}@projects.test`, password: "password123", role: "standard", capabilities: { projects: ["view"], ...capabilities } } as never)).userId;
    const seen = listProjectOtherResults(b, member, projectId, "expense");
    assert.equal(listProjectOtherResults(b, member, projectId, "income").leftOut, false, "nothing there, nothing left out");
    return [seen.rows.map((row) => row.sourceType), seen.leftOut];
  };
  assert.deepEqual(await seenBy("buyer", { purchases: ["view"] }), [[], true]);
  assert.deepEqual(await seenBy("cashier", { purchases: ["view"], banking: ["view"] }), [["bank_transaction"], true]);
  assert.deepEqual(await seenBy("bookkeeper", { accounting: ["view"], banking: ["view"] }), [["manual_journal", "bank_transaction"], false]);

  const lines = getReportDrilldown(b, u, { kind: "project", projectId, lineKey: "expense" });
  assert.equal(lines.totalNetMinor, cost);
  assert.equal(lines.rows.reduce((sum, row) => sum + row.debitMinor - row.creditMinor, 0), cost);
  assert.equal(getReportDrilldown(b, u, { kind: "project", projectId, lineKey: "income" }).rows.length, 0);
});

test("no margin while income is zero or below", () => {
  assert.deepEqual([marginPercent(100, 60), marginPercent(100, 250), marginPercent(0, 60), marginPercent(-2_000, 630), marginPercent(0, 0)], [40, -150, null, null, null]);
});

test("the profitability report filters to one project when asked", () => {
  const all = getProjectProfitability(b, u, {});
  assert.ok(all.length > 1);
  const target = all[1]!;
  const one = getProjectProfitability(b, u, { projectId: target.id });
  assert.deepEqual(one.map((row) => row.id), [target.id]);
  assert.equal(getProjectProfitability(b, u, { projectId: "" }).length, all.length, "empty means all");
});

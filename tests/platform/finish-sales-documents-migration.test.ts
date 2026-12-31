import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// v99 on a business with invoices from before, one of them sent as an e-invoice: the ledger, the VAT and every
// printed line stay as they were, and running it again changes nothing.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-finish-sales-")), BETTER_AUTH_SECRET: "finish-sales-test-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { finishSalesDocuments, migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");

const { business, admin } = await seedDemoData();
const [b, u] = [business.id, admin.id];
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Older Customer LLC", isActive: true });
const supplierId = id(createSupplier(b, u, { name: "Older Supplier LLC" } as never));
const SALES = sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").pluck().get() as string;
const COST = sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1").pluck().get() as string;
// As parts were written before: all pieces at a lowered price, and a discount for what an advance had.
const lines = (taxCodeId: string, account: object) => [
  { itemId: "", description: "Generator", quantity: "5", unitPrice: "825.00", discountType: "none", discountValue: "0", projectId: "", taxCodeId, ...account },
  { itemId: "", description: "Cable", quantity: "2.5", unitPrice: "99.99", discountType: "fixed", discountValue: "20.01", projectId: "", taxCodeId, ...account },
];
const orderLine = { itemId: "", description: "Generator", quantity: "5", unitPrice: "2750", discountType: "none", discountValue: "0", projectId: "" };
const orderId = id(so.saveSalesOrder(b, u, { customerId, date: today, lines: [{ ...orderLine, taxCodeId: "tax-uae-vat-5" }] } as never, "issue"));
const billOrder = id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [{ ...orderLine, taxCodeId: "tax-uae-vat-5-purchases" }] } as never, "issue"));
const invoice = (intent: "draft" | "post") => si.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, salesOrderId: orderId, documentDiscountType: "percentage", documentDiscountValue: "3", lines: lines("tax-uae-vat-5", { salesAccountId: SALES }) } as never, intent);
const invoices = [invoice("post"), invoice("post"), invoice("draft")];
const bill = id(pi.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "OLD-1", invoiceDate: today, dueDate: today, purchaseOrderId: billOrder, lines: lines("tax-uae-vat-5-purchases", { expenseAccountId: COST }) } as never, "post"));
const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: today, lines: [{ ...orderLine, taxCodeId: "tax-uae-vat-5" }] } as never, "issue"));
sqlite.prepare("UPDATE sales_proformas SET sales_invoice_id = ? WHERE id = ?").run(invoices[0], proformaId);
sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(invoices[1]);
sqlite.prepare("INSERT INTO einvoice_documents (id, source_type, source_id, document_type, uuid, specification_version, status, environment, validation_json, attempt_count, created_at, updated_at) VALUES ('old-sent', 'sales_invoice', ?, 'invoice', 'old-sent', '1', 'Accepted', 'sandbox', '{}', 1, 'x', 'x')").run(invoices[1]);

/** What v99 added taken away again. */
const TABLES = ["sales_invoices", "sales_invoice_lines", "purchase_invoices", "purchase_invoice_lines", "sales_orders", "purchase_orders"];
const ADDED = ["part_quantity_micros", "part_unit_price_minor", "already_invoiced_minor", "sales_proforma_id", "purchase_proforma_id", "taken_from_quote_json"];
const columnsOf = (table: string) => sqlite.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all() as string[];
const schema = () => JSON.stringify(sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name").all());
const paper = () => JSON.stringify([...invoices.map((invoiceId) => getDocumentViewData(b, u, business.name, "AED", "sales-invoice", invoiceId)), getDocumentViewData(b, u, business.name, "AED", "purchase-invoice", bill)]);
const [schemaBefore, paperBefore] = [schema(), paper()];
sqlite.pragma("foreign_keys = OFF");
sqlite.exec("DROP INDEX sales_invoices_proforma_idx; DROP INDEX purchase_invoice_proforma_idx;");
const removed = TABLES.flatMap((table) => columnsOf(table).filter((column) => ADDED.includes(column)).map((column) => { sqlite.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`); return `${table}.${column}`; }));
sqlite.exec("DELETE FROM schema_migrations WHERE version >= 99");
sqlite.pragma("foreign_keys = ON");
const books = () => JSON.stringify(["journal_entries", "journal_lines", "tax_entries", "einvoice_documents", "document_history", "sales_proformas"].map((table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
const rows = () => JSON.stringify(TABLES.map((table) => sqlite.prepare(`SELECT ${columnsOf(table).filter((column) => !ADDED.includes(column)).join(", ")} FROM ${table} ORDER BY id`).all()));
const [booksBefore, rowsBefore] = [books(), rows()];
migrateBusinessDatabase(sqlite, b);

test("the ledger, the VAT, the e-invoice and every stored figure are identical", () => {
  assert.equal(removed.length, 10);
  assert.equal(sqlite.prepare("SELECT name FROM schema_migrations WHERE version = 99").pluck().get(), "finish_sales_documents");
  assert.equal(books(), booksBefore);
  assert.equal(rows(), rowsBefore);
  assert.equal(schema(), schemaBefore);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
});

test("older invoices print as they did: no part, nothing already invoiced", () => {
  assert.equal(paper(), paperBefore);
  assert.deepEqual(sqlite.prepare("SELECT DISTINCT part_quantity_micros, part_unit_price_minor, already_invoiced_minor FROM sales_invoice_lines").raw().all(), [[null, null, 0]]);
});

test("an older pro forma still counts the invoice it names, and once more changes nothing", () => {
  assert.equal(spf.salesProformaInvoicingBasis(b, u, spf.getSalesProforma(b, u, proformaId)!).copied, true);
  sqlite.transaction(() => finishSalesDocuments(sqlite))();
  assert.equal(books() + rows(), booksBefore + rowsBefore);
});

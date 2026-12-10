import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-open-filters-")),
  BETTER_AUTH_SECRET: "open-invoice-filters-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { listInvoices } = await import("../../src/modules/sales-invoices/invoice-service");
const { listPurchaseInvoices } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");

// The receipt, payment, credit/debit note, delivery note and cheque forms now ask
// SQL for open or posted documents instead of loading every invoice and filtering
// in JavaScript. The SQL filter must pick exactly the documents the old JS filter did.
const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

test("sales: payment:open in SQL equals posted with a balance in JS", () => {
  const all = listInvoices(businessId, userId);
  assert.ok(all.some((invoice) => invoice.documentStatus === "posted" && invoice.balanceMinor === 0), "fixture has a paid invoice");
  assert.ok(all.some((invoice) => invoice.documentStatus !== "posted"), "fixture has a draft or void invoice");
  assert.deepEqual(
    ids(listInvoices(businessId, userId, { status: "payment:open" })),
    ids(all.filter((invoice) => invoice.documentStatus === "posted" && invoice.balanceMinor > 0)),
  );
  assert.deepEqual(
    ids(listInvoices(businessId, userId, { status: "document:posted" })),
    ids(all.filter((invoice) => invoice.documentStatus === "posted")),
  );
});

test("purchases: payment:open in SQL equals posted with a balance in JS", () => {
  const all = listPurchaseInvoices(businessId, userId);
  assert.ok(all.length > 0, "fixture has bills");
  assert.deepEqual(
    ids(listPurchaseInvoices(businessId, userId, { status: "payment:open" })),
    ids(all.filter((invoice) => invoice.document_status === "posted" && invoice.balanceMinor > 0)),
  );
  assert.deepEqual(
    ids(listPurchaseInvoices(businessId, userId, { status: "document:posted" })),
    ids(all.filter((invoice) => invoice.document_status === "posted")),
  );
});

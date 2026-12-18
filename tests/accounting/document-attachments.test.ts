import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Attachments on every document (2026-12-18): one service, one route pair and
// one panel for quotes, orders, pro formas, invoices, credit notes, receipts,
// delivery notes, goods receipts, debit notes and supplier payments, with an
// account feature per module.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-document-attachments-")),
  BETTER_AUTH_SECRET: "document-attachments-secret-document-attachments-0123456789",
  NODE_ENV: "test",
});

// Route handlers and server actions read the session through next/headers (as account-feature-gates does).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage;
const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
const { auth } = await import("../../src/core/auth/auth");
const { getTrustedOrigins } = await import("../../src/core/config/app-url");

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users } = await import("../../src/core/db/system-schema");
const { documentAttachments } = await import("../../src/core/db/business-schema");
const { writeStoredFile } = await import("../../src/core/files/stored-files");
const T = await import("../../src/core/admin/tenant-service");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const rc = await import("../../src/modules/receipts/receipt-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const dn = await import("../../src/modules/debit-notes/debit-note-service");
const cn = await import("../../src/modules/sales-credit-notes/credit-note-service");
const sp = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveDeliveryNote, deleteDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt, deleteGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const A = await import("../../src/modules/attachments/document-attachment-service");
const { ATTACHMENT_DOCUMENTS, attachmentDocumentTypes, attachmentDocumentTypeFromUrl } = await import("../../src/modules/attachments/attachment-documents");
const { attachmentsTab } = await import("../../src/modules/attachments/attachments-tab");
const { removeDocumentAttachmentAction } = await import("../../src/modules/attachments/actions");
const UploadRoute = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/attachments/route");
const FileRoute = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/attachments/[attachmentId]/route");
const OldFileRoute = await import("../../src/app/api/businesses/[businessId]/purchase-invoices/[invoiceId]/attachments/[attachmentId]/route");
const { getBusinessTodayIso } = await import("../../src/core/format");

type DocType = keyof typeof ATTACHMENT_DOCUMENTS;

const seeded = await seedDemoData();
const b = seeded.business.id;
const owner = seeded.admin.id;
const { sqlite, paths } = getBusinessDb(b, owner);
const root = paths.attachments;
const today = getBusinessTodayIso();

const superAdmin = `root-${randomUUID().slice(0, 8)}`;
{
  const now = new Date();
  getSystemDb().insert(users).values({ id: superAdmin, name: "Root", email: "root@attachments.test", emailVerified: true, createdAt: now, updatedAt: now, isSuperAdmin: true, status: "active" }).run();
}
const viewer = await M.createAndAddBusinessUser(b, owner, {
  name: "Viewer", email: "viewer@attachments.test", password: "password123", role: "standard",
  capabilities: { sales: ["view"], purchases: ["view"], inventory: ["view"] },
});
const salesOnly = await M.createAndAddBusinessUser(b, owner, {
  name: "Sales clerk", email: "sales@attachments.test", password: "password123", role: "standard",
  capabilities: { sales: ["view", "create", "edit", "delete"] },
});
// Receipts and supplier payments become drafts only by way of approval: a maker's go to approval, the owner returns them.
const maker = await M.createAndAddBusinessUser(b, owner, {
  name: "Maker", email: "maker@attachments.test", password: "password123", role: "standard", requiresApproval: true,
  capabilities: { sales: ["view", "create", "edit"], purchases: ["view", "create", "edit"] },
});

const setFeatures = (features: Record<string, boolean> | null) =>
  getSystemSqlite().prepare(`UPDATE "user" SET account_features_json = ? WHERE id = ?`).run(features ? JSON.stringify(features) : null, owner);
test.afterEach(() => {
  setFeatures(null);
  T.setAccountReadOnly(owner, false, superAdmin);
});

const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const income = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const expense = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const bank = (sqlite.prepare("SELECT ledger_account_id AS id FROM bank_accounts WHERE is_active = 1 LIMIT 1").get() as { id: string }).id;
const location = (sqlite.prepare("SELECT id FROM inventory_locations WHERE is_default = 1 LIMIT 1").get() as { id: string }).id;
const item = sqlite.prepare("SELECT id, name FROM inventory_items WHERE is_active = 1 AND sku IS NOT NULL LIMIT 1").get() as { id: string; name: string };
const customerId = createCustomer(b, owner, { name: "Attachments Customer LLC", isActive: true }) as unknown as string;
const supplierId = createSupplier(b, owner, { name: "Attachments Supplier LLC", isActive: true } as never) as unknown as string;
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

const sLine = (price = "100") => ({ description: "Work", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: vat5 });
const pLine = (price = "100") => ({ description: "Parts", quantity: "1", unitPrice: price, discountType: "none", discountValue: "0", taxCodeId: PVAT5 });
const billLine = (price = "100") => ({ ...pLine(price), expenseAccountId: expense });

const make = {
  sales_quote: (intent: "draft" | "issue" = "draft") => id(sq.saveSalesQuote(b, owner, { customerId, date: today, lines: [sLine()] } as never, intent)),
  sales_order: (intent: "draft" | "issue" = "draft", extra: Record<string, unknown> = {}) => id(so.saveSalesOrder(b, owner, { customerId, date: today, lines: [sLine()], ...extra } as never, intent)),
  sales_proforma: (intent: "draft" | "issue" = "draft") => id(spf.saveSalesProforma(b, owner, { customerId, date: today, lines: [sLine()] } as never, intent)),
  sales_invoice: (intent: "draft" | "post" = "post") => id(si.createInvoice(b, owner, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ description: "Work", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat5 }] } as never, intent)),
  sales_credit_note: () => id(cn.saveCreditNote(b, owner, { customerId, sourceInvoiceId: make.sales_invoice(), date: today, reason: "Returned", lines: [{ description: "Work", quantity: "1", unitPrice: "40", salesAccountId: income, taxCodeId: vat5 }] } as never, "draft")),
  receipt: (userId = owner) => rc.createReceipt(b, userId, { customerId, bankAccountId: bank, date: today, amount: "50.00", currencyCode: "AED" } as never).id,
  purchase_quote: () => id(pq.savePurchaseQuote(b, owner, { supplierId, date: today, lines: [pLine()] } as never, "draft")),
  purchase_order: () => id(po.savePurchaseOrder(b, owner, { supplierId, date: today, lines: [pLine()] } as never, "draft")),
  purchase_proforma: () => id(ppf.savePurchaseProforma(b, owner, { supplierId, date: today, lines: [pLine()] } as never, "draft")),
  purchase_invoice: (intent: "draft" | "post" = "draft") => id(pi.savePurchaseInvoice(b, owner, { supplierId, supplierInvoiceNumber: `ATT-${randomUUID().slice(0, 6)}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [billLine()] } as never, intent)),
  debit_note: () => id(dn.saveDebitNote(b, owner, { supplierId, purchaseInvoiceId: make.purchase_invoice("post"), date: today, lines: [billLine("40")] } as never, "draft")),
  supplier_payment: (userId = owner) => sp.createSupplierPayment(b, userId, { supplierId, bankAccountId: bank, date: today, amount: "50.00", currencyCode: "AED" } as never).id,
  delivery_note: () => id(saveDeliveryNote(b, owner, {
    customerId, salesInvoiceId: "", salesOrderId: "", date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  } as never, "draft")),
  goods_receipt: () => id(saveGoodsReceipt(b, owner, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", unitCost: "2.00", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  } as never, "draft")),
};

let counter = 0;
const pdf = (name = `file-${++counter}.pdf`) => new File([`%PDF-1.4\n${name}\n%%EOF`], name, { type: "application/pdf" });
const csv = (name = `rows-${++counter}.csv`) => new File([`a,b\n${counter},2`], name, { type: "text/csv" });
const rows = (type: DocType, documentId: string) =>
  sqlite.prepare("SELECT id, storage_path AS storagePath FROM document_attachments WHERE document_type = ? AND document_id = ?").all(type, documentId) as { id: string; storagePath: string }[];
const onDisk = (storagePath: string) => existsSync(path.join(root, storagePath));
const attach = (type: DocType, documentId: string, file: File = pdf(), userId = owner) => A.uploadDocumentAttachment(b, userId, type, documentId, file);
const activity = (documentId: string) =>
  (sqlite.prepare("SELECT action, entity_type AS entityType, summary FROM activity_logs WHERE entity_id = ? ORDER BY created_at, rowid").all(documentId) as { action: string; entityType: string; summary: string }[]);

/** A receipt or supplier payment back in draft: made by the maker (pending approval), returned by the owner. */
function draftReceipt() {
  const receiptId = make.receipt(maker.userId);
  rc.revertReceiptToDraft(b, owner, receiptId);
  return receiptId;
}
function draftSupplierPayment() {
  const paymentId = make.supplier_payment(maker.userId);
  sp.revertSupplierPaymentToDraft(b, owner, paymentId);
  return paymentId;
}

// ---------------------------------------------------------------- the registry

test("every attachable type is in the schema's list, and the URL form maps back", () => {
  assert.deepEqual([...documentAttachments.documentType.enumValues].sort(), [...attachmentDocumentTypes].sort());
  for (const type of attachmentDocumentTypes) {
    assert.equal(attachmentDocumentTypeFromUrl(type.replace(/_/g, "-")), type);
    const target = ATTACHMENT_DOCUMENTS[type];
    // The table and number column exist.
    assert.doesNotThrow(() => sqlite.prepare(`SELECT ${target.numberColumn} FROM ${target.table} LIMIT 0`).all(), type);
    assert.equal(target.feature, `${target.module}.attachments`);
  }
  assert.equal(attachmentDocumentTypeFromUrl("payslip"), null);
  assert.equal(attachmentDocumentTypeFromUrl("__proto__"), null);
  assert.equal(attachmentDocumentTypeFromUrl("constructor"), null);
  // Purchase invoices keep their storage folder (v72).
  assert.equal(ATTACHMENT_DOCUMENTS.purchase_invoice.folder, "purchase-invoices");
});

// ---------------------------------------------------------------- per type: upload, list, read, remove

test("each document type takes, lists, serves and removes its own files, and logs it on the document", async () => {
  const documents: [DocType, string][] = [
    ["sales_quote", make.sales_quote()],
    ["sales_order", make.sales_order("issue")],
    ["sales_proforma", make.sales_proforma("issue")],
    ["sales_invoice", make.sales_invoice()],
    ["sales_credit_note", make.sales_credit_note()],
    ["receipt", make.receipt()],
    ["purchase_quote", make.purchase_quote()],
    ["purchase_order", make.purchase_order()],
    ["purchase_proforma", make.purchase_proforma()],
    ["purchase_invoice", make.purchase_invoice()],
    ["debit_note", make.debit_note()],
    ["supplier_payment", make.supplier_payment()],
    ["delivery_note", make.delivery_note()],
    ["goods_receipt", make.goods_receipt()],
  ];
  assert.equal(new Set(documents.map(([type]) => type)).size, attachmentDocumentTypes.length);

  for (const [type, documentId] of documents) {
    const target = ATTACHMENT_DOCUMENTS[type];
    const attachmentId = await attach(type, documentId, pdf(`${type}.pdf`));
    const listed = A.listDocumentAttachments(b, owner, type, documentId);
    assert.deepEqual(listed.map((row) => [row.id, row.kind, row.name, row.mimeType]), [[attachmentId, "file", `${type}.pdf`, "application/pdf"]], type);
    const [stored] = rows(type, documentId);
    assert.equal(stored!.storagePath, `documents/${target.folder}/${documentId}/${attachmentId}`, type);
    assert.ok(onDisk(stored!.storagePath), type);
    const read = A.readDocumentAttachment(b, owner, type, documentId, attachmentId)!;
    assert.equal(read.inline, true, type);
    assert.match(read.data.toString(), new RegExp(`${type}\\.pdf`));
    // The viewer reads too.
    assert.equal(A.listDocumentAttachments(b, viewer.userId, type, documentId).length, 1, type);
    assert.ok(A.readDocumentAttachment(b, viewer.userId, type, documentId, attachmentId), type);

    A.removeDocumentAttachment(b, owner, type, documentId, attachmentId);
    assert.deepEqual(A.listDocumentAttachments(b, owner, type, documentId), [], type);
    assert.ok(!onDisk(stored!.storagePath), `${type}: the file is deleted`);
    assert.throws(() => A.removeDocumentAttachment(b, owner, type, documentId, attachmentId), /Attachment not found/);

    const log = activity(documentId).filter((row) => /^(Attached|Removed) /.test(row.summary));
    assert.equal(log.length, 2, type);
    assert.ok(log.every((row) => row.action === "updated" && row.entityType === type), type);
    assert.match(log[0]!.summary, new RegExp(`^Attached ${type}\\.pdf to ${target.label}`));
    assert.match(log[1]!.summary, new RegExp(`^Removed ${type}\\.pdf from ${target.label}`));
  }
});

// ---------------------------------------------------------------- isolation

test("a file is only ever served with its own document and type", async () => {
  const quoteA = make.sales_quote();
  const quoteB = make.sales_quote();
  const fileA = await attach("sales_quote", quoteA, csv("a.csv"));
  await attach("sales_quote", quoteB, csv("b.csv"));

  assert.equal(A.readDocumentAttachment(b, owner, "sales_quote", quoteB, fileA), null, "another quote's id never reaches the file");
  assert.equal(A.readDocumentAttachment(b, owner, "sales_order", quoteA, fileA), null, "the wrong type for the right id");
  assert.equal(A.readDocumentAttachment(b, owner, "purchase_invoice", quoteA, fileA), null);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_order", quoteA), []);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", quoteB).map((row) => row.name), ["b.csv"]);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", randomUUID()), []);
  await assert.rejects(attach("sales_order", quoteA), /Sales order not found/);
  await assert.rejects(attach("sales_quote", randomUUID()), /Sales quote not found/);
  assert.throws(() => A.removeDocumentAttachment(b, owner, "sales_quote", quoteB, fileA), /Attachment not found/);
  assert.throws(() => A.removeDocumentAttachment(b, owner, "sales_order", quoteA, fileA), /Sales order not found/);
  assert.equal(rows("sales_quote", quoteA).length, 1, "nothing was removed");
});

// ---------------------------------------------------------------- limits and names

test("Arabic names are kept, only allowed types, 10 MB, and the 11th file is refused", async () => {
  const orderId = make.sales_order();
  const arabic = "فاتورة المورد – نسخة.pdf";
  const arabicId = await attach("sales_order", orderId, pdf(arabic));
  assert.equal(A.listDocumentAttachments(b, owner, "sales_order", orderId)[0]!.name, arabic);
  assert.equal(A.readDocumentAttachment(b, owner, "sales_order", orderId, arabicId)!.name, arabic);
  // A path in the name is flattened, never followed.
  const pathId = await attach("sales_order", orderId, new File(["../x"], "../../etc/passwd.txt"));
  assert.equal(A.listDocumentAttachments(b, owner, "sales_order", orderId).find((row) => row.id === pathId)!.name, ".._.._etc_passwd.txt");
  assert.ok(rows("sales_order", orderId).every((row) => row.storagePath.startsWith(`documents/sales-orders/${orderId}/`)));

  await assert.rejects(attach("sales_order", orderId, new File(["<script>"], "page.html", { type: "text/html" })), /Attach a PDF/);
  await assert.rejects(attach("sales_order", orderId, new File(["nope"], "fake.pdf", { type: "application/pdf" })), /valid PDF/);
  await assert.rejects(attach("sales_order", orderId, new File([Buffer.alloc(11 * 1024 * 1024)], "big.png", { type: "image/png" })), /10 MB/);
  await assert.rejects(attach("sales_order", orderId, new File([], "empty.txt")), /Choose a file/);
  for (let index = 3; index <= 10; index += 1) await attach("sales_order", orderId, csv());
  assert.equal(A.listDocumentAttachments(b, owner, "sales_order", orderId).length, 10);
  await assert.rejects(attach("sales_order", orderId, csv("eleventh.csv")), /A sales order can have up to 10 attachments/);
  assert.equal(rows("sales_order", orderId).length, 10);
  // A refused upload leaves no file behind.
  const folder = path.join(root, "documents", "sales-orders", orderId);
  assert.equal(readdirSync(folder).length, 10);
});

// ---------------------------------------------------------------- permissions

test("a view-only role and a read-only account can open files but not attach or remove", async () => {
  const quoteId = make.sales_quote();
  const fileId = await attach("sales_quote", quoteId);
  await assert.rejects(attach("sales_quote", quoteId, pdf(), viewer.userId), /PERMISSION_DENIED/);
  assert.throws(() => A.removeDocumentAttachment(b, viewer.userId, "sales_quote", quoteId, fileId), /PERMISSION_DENIED/);
  // Sales rights don't reach purchase documents.
  const orderId = make.purchase_order();
  await assert.rejects(attach("purchase_order", orderId, pdf(), salesOnly.userId), /PERMISSION_DENIED/);
  assert.throws(() => A.listDocumentAttachments(b, salesOnly.userId, "purchase_order", orderId), /PERMISSION_DENIED/);
  assert.ok(await attach("sales_quote", quoteId, pdf(), salesOnly.userId));

  T.setAccountReadOnly(owner, true, superAdmin);
  await assert.rejects(attach("sales_quote", quoteId), /read-only|read only|ACCOUNT_READ_ONLY/i);
  assert.throws(() => A.removeDocumentAttachment(b, owner, "sales_quote", quoteId, fileId), /read-only|read only|ACCOUNT_READ_ONLY/i);
  assert.equal(A.listDocumentAttachments(b, owner, "sales_quote", quoteId).length, 2, "still listed");
  assert.ok(A.readDocumentAttachment(b, owner, "sales_quote", quoteId, fileId), "still opens");
});

// ---------------------------------------------------------------- the account feature

test("with a module's Attachments feature off: nothing is attached or removed, files are kept and come back; the uploaded bill stays", async () => {
  const quoteId = make.sales_quote();
  const fileId = await attach("sales_quote", quoteId);
  const orderId = make.purchase_order();
  const deliveryId = make.delivery_note();

  setFeatures({ "sales.attachments": false });
  assert.equal(P.hasAccountFeature(b, owner, "sales.attachments"), false);
  await assert.rejects(attach("sales_quote", quoteId), /FEATURE_NOT_ENABLED/);
  assert.throws(() => A.removeDocumentAttachment(b, owner, "sales_quote", quoteId, fileId), /FEATURE_NOT_ENABLED/);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", quoteId), []);
  assert.equal(A.readDocumentAttachment(b, owner, "sales_quote", quoteId, fileId), null);
  assert.deepEqual(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "sales_quote", quoteId), [], "the tab is hidden");
  assert.equal(rows("sales_quote", quoteId).length, 1, "the row is kept");
  assert.ok(onDisk(rows("sales_quote", quoteId)[0]!.storagePath), "the file is kept");
  // The other modules are untouched.
  assert.ok(await attach("purchase_order", orderId));
  assert.ok(await attach("delivery_note", deliveryId));

  setFeatures({ "inventory.attachments": false });
  await assert.rejects(attach("delivery_note", deliveryId), /FEATURE_NOT_ENABLED/);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", quoteId).map((row) => row.id), [fileId], "back when switched on");

  setFeatures(null);
  assert.equal(A.listDocumentAttachments(b, owner, "delivery_note", deliveryId).length, 1);
  const tab = attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "sales_quote", quoteId);
  assert.deepEqual(tab.map((entry) => [entry.value, entry.label]), [["attachments", "Attachments (1)"]]);
  assert.deepEqual(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "sales_quote", make.sales_quote()).map((entry) => entry.label), ["Attachments"]);
  assert.deepEqual(attachmentsTab(b, salesOnly.userId, P.getBusinessAccess(b, salesOnly.userId)!, "purchase_order", orderId), [], "no module view, no tab");

  // A purchase invoice's uploaded bill (bill scanning) stays listed, readable and removable.
  const invoiceId = make.purchase_invoice();
  const billId = randomUUID();
  const billPath = `bill-scans/${billId}`;
  writeStoredFile(root, billPath, Buffer.from("%PDF-1.4 bill"));
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, purchase_invoice_id, uploaded_by, created_at, updated_at)
    VALUES (?, 'bill.pdf', ?, 'application/pdf', 13, 'used', ?, ?, ?, ?)`).run(billId, billPath, invoiceId, owner, now, now);
  const extra = await attach("purchase_invoice", invoiceId, csv("extra.csv"));
  setFeatures({ "purchases.attachments": false });
  assert.deepEqual(A.listDocumentAttachments(b, owner, "purchase_invoice", invoiceId).map((row) => [row.id, row.kind]), [[billId, "bill"]]);
  assert.ok(A.readDocumentAttachment(b, owner, "purchase_invoice", invoiceId, billId));
  assert.equal(A.readDocumentAttachment(b, owner, "purchase_invoice", invoiceId, extra), null);
  const [billTab] = attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "purchase_invoice", invoiceId);
  assert.equal(billTab?.label, "Attachments (1)", "the tab stays for the uploaded bill");
  assert.equal((billTab!.content as { props: { canAttach: boolean } }).props.canAttach, false, "without Attach file");
  await assert.rejects(attach("purchase_invoice", invoiceId), /FEATURE_NOT_ENABLED/);
  A.removeDocumentAttachment(b, owner, "purchase_invoice", invoiceId, billId);
  assert.ok(!onDisk(billPath));
  assert.equal(rows("purchase_invoice", invoiceId).length, 1, "the other file is kept");
});

// ---------------------------------------------------------------- hard deletes

test("deleting a document deletes its files after the delete commits; a refused delete keeps them", async () => {
  const cases: [DocType, string, () => void][] = [];
  const add = (type: DocType, documentId: string, remove: (documentId: string) => void) => cases.push([type, documentId, () => remove(documentId)]);
  add("sales_quote", make.sales_quote(), (x) => sq.deleteSalesQuote(b, owner, x));
  add("sales_order", make.sales_order(), (x) => so.deleteSalesOrder(b, owner, x));
  add("sales_proforma", make.sales_proforma(), (x) => spf.deleteSalesProforma(b, owner, x));
  add("purchase_quote", make.purchase_quote(), (x) => pq.deletePurchaseQuote(b, owner, x));
  add("purchase_order", make.purchase_order(), (x) => po.deletePurchaseOrder(b, owner, x));
  add("purchase_proforma", make.purchase_proforma(), (x) => ppf.deletePurchaseProforma(b, owner, x));
  add("purchase_invoice", make.purchase_invoice(), (x) => pi.deletePurchaseInvoice(b, owner, x));
  add("debit_note", make.debit_note(), (x) => dn.deleteDebitNote(b, owner, x));
  add("sales_invoice", make.sales_invoice("draft"), (x) => si.deleteInvoice(b, owner, x));
  add("sales_credit_note", make.sales_credit_note(), (x) => cn.deleteCreditNote(b, owner, x));
  add("delivery_note", make.delivery_note(), (x) => deleteDeliveryNote(b, owner, x));
  add("goods_receipt", make.goods_receipt(), (x) => deleteGoodsReceipt(b, owner, x));
  add("receipt", draftReceipt(), (x) => rc.deleteDraftReceipt(b, owner, x));
  add("supplier_payment", draftSupplierPayment(), (x) => sp.deleteDraftSupplierPayment(b, owner, x));

  for (const [type, documentId, remove] of cases) {
    await attach(type, documentId);
    await attach(type, documentId, csv());
    const stored = rows(type, documentId).map((row) => row.storagePath);
    assert.equal(stored.length, 2, type);
    remove();
    const target = ATTACHMENT_DOCUMENTS[type];
    assert.equal((sqlite.prepare(`SELECT COUNT(*) AS c FROM ${target.table} WHERE id = ?`).get(documentId) as { c: number }).c, 0, `${type} is deleted`);
    assert.equal(rows(type, documentId).length, 0, `${type}: rows go with it`);
    assert.ok(stored.every((storagePath) => !onDisk(storagePath)), `${type}: files go with it`);
  }

  // A delete that is refused keeps everything.
  const posted = make.sales_quote("issue");
  await attach("sales_quote", posted);
  assert.throws(() => sq.deleteSalesQuote(b, owner, posted), /Only a draft or cancelled/);
  const postedReceipt = make.receipt();
  await attach("receipt", postedReceipt);
  assert.throws(() => rc.deleteDraftReceipt(b, owner, postedReceipt));
  const postedDelivery = make.delivery_note();
  await attach("delivery_note", postedDelivery);
  sqlite.prepare("UPDATE delivery_notes SET document_status = 'void' WHERE id = ?").run(postedDelivery);
  assert.throws(() => deleteDeliveryNote(b, owner, postedDelivery), /Only draft/);
  for (const [type, documentId] of [["sales_quote", posted], ["receipt", postedReceipt], ["delivery_note", postedDelivery]] as const) {
    assert.equal(rows(type, documentId).length, 1, type);
    assert.ok(onDisk(rows(type, documentId)[0]!.storagePath), type);
  }
});

test("revisions: deleting a draft revision takes only its files; deleting a cancelled family takes every revision's", async () => {
  const r0 = make.sales_quote("issue");
  await attach("sales_quote", r0, pdf("r0.pdf"));
  const r1 = sq.createSalesQuoteRevision(b, owner, r0);
  assert.equal(A.listDocumentAttachments(b, owner, "sales_quote", r1).length, 0, "a revision starts without the files");
  await attach("sales_quote", r1, pdf("r1.pdf"));
  const r1Files = rows("sales_quote", r1).map((row) => row.storagePath);
  sq.deleteSalesQuote(b, owner, r1);
  assert.equal(rows("sales_quote", r1).length, 0);
  assert.ok(r1Files.every((storagePath) => !onDisk(storagePath)));
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", r0).map((row) => row.name), ["r0.pdf"], "the revision brought back keeps its own");

  const r2 = sq.createSalesQuoteRevision(b, owner, r0);
  sq.issueSalesQuote(b, owner, r2);
  await attach("sales_quote", r2, pdf("r2.pdf"));
  sq.cancelSalesQuote(b, owner, r2);
  const familyFiles = [...rows("sales_quote", r0), ...rows("sales_quote", r2)].map((row) => row.storagePath);
  assert.equal(familyFiles.length, 2);
  sq.deleteSalesQuote(b, owner, r2);
  assert.equal(rows("sales_quote", r0).length + rows("sales_quote", r2).length, 0);
  assert.ok(familyFiles.every((storagePath) => !onDisk(storagePath)));
});

// ---------------------------------------------------------------- copies never carry files

test("convert, copy, duplicate and revise start without files; void keeps them", async () => {
  const quoteId = make.sales_quote("issue");
  await attach("sales_quote", quoteId);
  const orderId = make.sales_order("issue", { salesQuoteId: quoteId });
  assert.equal(rows("sales_order", orderId).length, 0, "quote → order");
  await attach("sales_order", orderId);
  const invoiceId = so.createInvoiceFromSalesOrder(b, owner, orderId);
  assert.equal(rows("sales_invoice", invoiceId).length, 0, "order → invoice");

  const proformaId = make.sales_proforma("issue");
  await attach("sales_proforma", proformaId);
  const fromProforma = spf.createInvoiceFromSalesProforma(b, owner, proformaId, { mode: "remaining" });
  assert.equal(rows("sales_invoice", fromProforma).length, 0, "pro forma → invoice");

  const debitId = make.debit_note();
  await attach("debit_note", debitId);
  const copy = id(dn.duplicateDebitNote(b, owner, debitId));
  assert.notEqual(copy, debitId);
  assert.equal(rows("debit_note", copy).length, 0, "duplicate");

  const billId = make.purchase_invoice();
  await attach("purchase_invoice", billId);
  const billCopy = id(pi.duplicatePurchaseInvoice(b, owner, billId));
  assert.equal(rows("purchase_invoice", billCopy).length, 0, "duplicate bill");

  const receiptId = make.receipt();
  await attach("receipt", receiptId);
  rc.voidReceipt(b, owner, receiptId);
  assert.equal(A.listDocumentAttachments(b, owner, "receipt", receiptId).length, 1, "a void document keeps its files");
  assert.ok(await attach("receipt", receiptId), "and still takes more (any status)");
});

// ---------------------------------------------------------------- routes and the remove action

const origin = getTrustedOrigins()[0] ?? "http://localhost:3000";
let signedIn: string | null = null;
(auth.api as unknown as { getSession: () => Promise<unknown> }).getSession = async () =>
  signedIn ? { user: { id: signedIn, name: signedIn, email: `${signedIn}@attachments.test`, status: "active" }, session: { id: "s", userId: signedIn } } : null;
function as<R>(userId: string, fn: () => Promise<R>): Promise<R> {
  signedIn = userId;
  const workStore = { route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false };
  const requestStore = { type: "request", phase: "action", headers: new Headers({ origin }) };
  return workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(requestStore as never, fn));
}
const base = (urlType: string, documentId: string) => `${origin}/api/businesses/${b}/documents/${urlType}/${documentId}/attachments`;
function post(userId: string, urlType: string, documentId: string, file: File) {
  const form = new FormData();
  form.set("file", file);
  const request = new Request(base(urlType, documentId), { method: "POST", body: form, headers: { origin } });
  return as(userId, () => UploadRoute.POST(request, { params: Promise.resolve({ businessId: b, documentType: urlType, documentId }) }));
}
function get(userId: string, urlType: string, documentId: string, attachmentId: string, query = "") {
  const request = new Request(`${base(urlType, documentId)}/${attachmentId}${query}`);
  return as(userId, () => FileRoute.GET(request, { params: Promise.resolve({ businessId: b, documentType: urlType, documentId, attachmentId }) }));
}

test("routes: upload and download by URL type, with the same refusals", async () => {
  const deliveryId = make.delivery_note();
  const uploaded = await post(owner, "delivery-note", deliveryId, pdf("دليل التسليم.pdf"));
  assert.equal(uploaded.status, 200);
  const { attachmentId } = await uploaded.json() as { attachmentId: string };
  const opened = await get(viewer.userId, "delivery-note", deliveryId, attachmentId);
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get("content-type"), "application/pdf");
  assert.equal(opened.headers.get("x-content-type-options"), "nosniff");
  assert.match(opened.headers.get("content-disposition")!, /^inline;/);
  assert.match(opened.headers.get("content-disposition")!, /filename\*=UTF-8''/);
  assert.match((await get(owner, "delivery-note", deliveryId, attachmentId, "?download=1")).headers.get("content-disposition")!, /^attachment;/);

  // Another document, another type, a type that takes no files, a bad id.
  const otherDelivery = make.delivery_note();
  assert.equal((await get(owner, "delivery-note", otherDelivery, attachmentId)).status, 404);
  assert.equal((await get(owner, "goods-receipt", deliveryId, attachmentId)).status, 404);
  assert.equal((await get(owner, "payslip", deliveryId, attachmentId)).status, 404);
  assert.equal((await post(owner, "payslip", deliveryId, pdf())).status, 404);
  assert.equal((await get(owner, "delivery-note", "not-a-uuid", attachmentId)).status, 400);

  // Rights: the viewer can't upload; sales-only can't open inventory files.
  assert.equal((await post(viewer.userId, "delivery-note", deliveryId, pdf())).status, 403);
  assert.equal((await get(salesOnly.userId, "delivery-note", deliveryId, attachmentId)).status, 403);
  T.setAccountReadOnly(owner, true, superAdmin);
  assert.equal((await post(owner, "delivery-note", deliveryId, pdf())).status, 403);
  assert.equal((await get(owner, "delivery-note", deliveryId, attachmentId)).status, 200);
  T.setAccountReadOnly(owner, false, superAdmin);

  setFeatures({ "inventory.attachments": false });
  const refused = await post(owner, "delivery-note", deliveryId, pdf());
  assert.equal(refused.status, 422);
  assert.doesNotMatch(((await refused.json()) as { error: string }).error, /FEATURE_NOT_ENABLED/, "no internal code on screen");
  assert.equal((await get(owner, "delivery-note", deliveryId, attachmentId)).status, 404);
  const actionOff = await as(owner, () => removeDocumentAttachmentAction(b, "delivery_note", deliveryId, attachmentId));
  assert.ok(actionOff.error);
  setFeatures(null);

  // The remove action: the module's edit right, and only a known type.
  assert.ok((await as(viewer.userId, () => removeDocumentAttachmentAction(b, "delivery_note", deliveryId, attachmentId))).error);
  assert.deepEqual(await as(owner, () => removeDocumentAttachmentAction(b, "sales_widget", deliveryId, attachmentId)), { error: "Attachment not found." });
  assert.deepEqual(await as(owner, () => removeDocumentAttachmentAction(b, "delivery_note", deliveryId, attachmentId)), {});
  assert.equal(rows("delivery_note", deliveryId).length, 0);

  // The purchase invoice's own route still serves its files.
  const billId = make.purchase_invoice();
  const fileId = await attach("purchase_invoice", billId, csv("old-route.csv"));
  const old = await as(owner, () => OldFileRoute.GET(new Request(`${origin}/api/businesses/${b}/purchase-invoices/${billId}/attachments/${fileId}`), { params: Promise.resolve({ businessId: b, invoiceId: billId, attachmentId: fileId }) }));
  assert.equal(old.status, 200);
  assert.match(old.headers.get("content-disposition")!, /^attachment;/);
  assert.equal((await get(owner, "purchase-invoice", billId, fileId)).status, 200, "and the generic one does too");
});

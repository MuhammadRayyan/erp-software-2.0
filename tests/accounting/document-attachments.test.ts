import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { withApprovals } from "../support/approvals";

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
const { removeDocumentAttachmentAction, renameDocumentAttachmentAction } = await import("../../src/modules/attachments/actions");
const { migrateAttachmentsToRevisionFamilies } = await import("../../src/core/db/business-migrations");
const UploadRoute = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/attachments/route");
const FileRoute = await import("../../src/app/api/businesses/[businessId]/documents/[documentType]/[documentId]/attachments/[attachmentId]/route");
const { deleteManualJournal, saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { deleteDraftBankTransaction, saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { createBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createCustomerRefund, createSupplierRefund } = await import("../../src/modules/settlement/refund-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { postPayslipToLedger, savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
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
  capabilities: { sales: ["view"], purchases: ["view"], inventory: ["view"], accounting: ["view"], payroll: ["view"], banking: ["view"] },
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
const basicPayAccount = (sqlite.prepare("SELECT account_id AS id FROM payslip_items WHERE id = 'item-basic-salary'").get() as { id: string }).id;
const banks = [0, 1].map((n) => saveBankAccount(b, owner, { name: `Attachments bank ${n}`, currencyCode: "AED" }));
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
  customer_refund: () => createCustomerRefund(b, owner, { sourceKind: "payment", sourceId: make.receipt(), bankAccountId: bank, date: today, amount: "20.00" }).id,
  supplier_refund: () => createSupplierRefund(b, owner, { sourceKind: "payment", sourceId: make.supplier_payment(), bankAccountId: bank, date: today, amount: "20.00" }).id,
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
  manual_journal: () => saveManualJournal(b, owner, { date: today, lines: [{ accountId: expense, debit: "10" }, { accountId: "acct-equity-3000", credit: "10" }] }, "draft"),
  bank_transaction: () => saveBankTransaction(b, owner, { bankAccountId: banks[0]!, date: today, type: "money_out", description: "Bank charges", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", description: "Charges", amount: "10" }] }, "draft"),
  bank_transfer: () => createBankTransfer(b, owner, { fromBankAccountId: banks[0]!, toBankAccountId: banks[1]!, date: today, amount: "10" }),
  goods_receipt: () => id(saveGoodsReceipt(b, owner, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: today, locationId: location, reference: "", projectId: "", notes: "",
    lines: [{ itemId: item.id, description: item.name, quantity: "1", unitCost: "2.00", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  } as never, "draft")),
  employee: () => saveEmployee(b, owner, { name: "Attached Worker", payItems: [{ itemId: "item-basic-salary", amountMinor: 300_000 }] } as never),
  payslip: (post = false) => {
    const payslipId = savePayslip(b, owner, { employeeId: make.employee(), period: today.slice(0, 7), date: today, lines: [{ itemId: "item-basic-salary", type: "earnings", description: "Basic salary", accountId: basicPayAccount, amountMinor: 300_000 }] } as never);
    if (post) postPayslipToLedger(b, owner, payslipId);
    return payslipId;
  },
  employee_advance: () => saveAdvance(b, owner, { employeeId: make.employee(), date: today, amountMinor: 10_000, deductFrom: today.slice(0, 7), bankAccountId: banks[0]! } as never, "draft"),
  salary_payment: () => saveSalaryPayment(b, owner, { date: today, bankAccountId: banks[0]!, lines: [{ payslipId: make.payslip(true), amountMinor: 300_000 }] } as never, "draft")[0]!,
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
  const receiptId = withApprovals(() => make.receipt(maker.userId));
  rc.revertReceiptToDraft(b, owner, receiptId);
  return receiptId;
}
function draftSupplierPayment() {
  const paymentId = withApprovals(() => make.supplier_payment(maker.userId));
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
    // Delivery notes and goods receipts work without the inventory module, and so do their files; banking shares accounting's switch.
    const featureModule = { delivery_note: "sales", goods_receipt: "purchases", bank_transaction: "accounting", bank_transfer: "accounting" }[type as string] ?? target.module;
    assert.equal(target.feature, `${featureModule}.attachments`);
  }
  assert.equal(attachmentDocumentTypeFromUrl("customer"), null);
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
    ["customer_refund", make.customer_refund()],
    ["supplier_refund", make.supplier_refund()],
    ["purchase_quote", make.purchase_quote()],
    ["purchase_order", make.purchase_order()],
    ["purchase_proforma", make.purchase_proforma()],
    ["purchase_invoice", make.purchase_invoice()],
    ["debit_note", make.debit_note()],
    ["supplier_payment", make.supplier_payment()],
    ["delivery_note", make.delivery_note()],
    ["goods_receipt", make.goods_receipt()],
    ["manual_journal", make.manual_journal()],
    ["bank_transaction", make.bank_transaction()],
    ["bank_transfer", make.bank_transfer()],
    ["employee", make.employee()],
    ["payslip", make.payslip()],
    ["employee_advance", make.employee_advance()],
    ["salary_payment", make.salary_payment()],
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
  // A delivery note belongs to sales; the other modules are untouched.
  await assert.rejects(attach("delivery_note", deliveryId), /FEATURE_NOT_ENABLED/);
  assert.ok(await attach("purchase_order", orderId));

  setFeatures({ "inventory.attachments": false });
  assert.ok(await attach("delivery_note", deliveryId));
  assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", quoteId).map((row) => row.id), [fileId], "back when switched on");
  // Payroll has its own switch.
  const employeeId = make.employee();
  assert.ok(await attach("employee", employeeId));
  setFeatures({ "payroll.attachments": false });
  await assert.rejects(attach("employee", employeeId), /FEATURE_NOT_ENABLED/);
  await assert.rejects(attach("payslip", make.payslip()), /FEATURE_NOT_ENABLED/);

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
  add("manual_journal", make.manual_journal(), (x) => deleteManualJournal(b, owner, x));
  add("bank_transaction", make.bank_transaction(), (x) => deleteDraftBankTransaction(b, owner, x));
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

// ---------------------------------------------------------------- revisions share their files

/** The four documents with revisions: make one issued, issue a draft, revise, cancel, delete. */
const revisable = {
  sales_quote: { make: () => make.sales_quote("issue"), issue: (x: string) => sq.issueSalesQuote(b, owner, x), revise: (x: string) => sq.createSalesQuoteRevision(b, owner, x), cancel: (x: string) => sq.cancelSalesQuote(b, owner, x), remove: (x: string) => sq.deleteSalesQuote(b, owner, x), current: (x: string) => sq.makeSalesQuoteRevisionCurrent(b, owner, x) },
  sales_order: { make: () => make.sales_order("issue"), issue: (x: string) => so.issueSalesOrder(b, owner, x), revise: (x: string) => so.createSalesOrderRevision(b, owner, x), cancel: (x: string) => so.cancelSalesOrder(b, owner, x), remove: (x: string) => so.deleteSalesOrder(b, owner, x), current: (x: string) => so.makeSalesOrderRevisionCurrent(b, owner, x) },
  purchase_quote: { make: () => { const x = make.purchase_quote(); pq.issuePurchaseQuote(b, owner, x); return x; }, issue: (x: string) => pq.issuePurchaseQuote(b, owner, x), revise: (x: string) => pq.createPurchaseQuoteRevision(b, owner, x), cancel: (x: string) => pq.cancelPurchaseQuote(b, owner, x), remove: (x: string) => pq.deletePurchaseQuote(b, owner, x), current: (x: string) => pq.makePurchaseQuoteRevisionCurrent(b, owner, x) },
  purchase_order: { make: () => { const x = make.purchase_order(); po.issuePurchaseOrder(b, owner, x); return x; }, issue: (x: string) => po.issuePurchaseOrder(b, owner, x), revise: (x: string) => po.createPurchaseOrderRevision(b, owner, x), cancel: (x: string) => po.cancelPurchaseOrder(b, owner, x), remove: (x: string) => po.deletePurchaseOrder(b, owner, x), current: (x: string) => po.makePurchaseOrderRevisionCurrent(b, owner, x) },
} as const;
const names = (type: DocType, documentId: string) => A.listDocumentAttachments(b, owner, type, documentId).map((row) => row.name).sort();

test("every revision of a quote or order lists the same files, wherever they were attached, removed or renamed", async () => {
  for (const [type, ops] of Object.entries(revisable) as [keyof typeof revisable, (typeof revisable)[keyof typeof revisable]][]) {
    const target = ATTACHMENT_DOCUMENTS[type];
    const r0 = ops.make();
    const onR0 = await attach(type, r0, pdf(`${type}-r0.pdf`));
    const r1 = ops.revise(r0);
    assert.deepEqual(names(type, r1), [`${type}-r0.pdf`], `${type}: a new revision lists the family's files`);
    ops.issue(r1);
    const onR1 = await attach(type, r1, csv(`${type}-r1.csv`));
    const r2 = ops.revise(r1);
    const onR2 = await attach(type, r2, pdf(`${type}-r2.pdf`));
    const all = [`${type}-r0.pdf`, `${type}-r1.csv`, `${type}-r2.pdf`].sort();
    for (const revision of [r0, r1, r2]) {
      assert.deepEqual(names(type, revision), all, `${type}: every revision lists all three`);
      for (const attachmentId of [onR0, onR1, onR2]) assert.ok(A.readDocumentAttachment(b, owner, type, revision, attachmentId), `${type}: and opens each`);
    }
    // One row per file, kept under the first revision; nothing is copied.
    const stored = rows(type, r0);
    assert.equal(stored.length, 3, type);
    assert.equal(rows(type, r1).length + rows(type, r2).length, 0, type);
    assert.ok(stored.every((row) => row.storagePath.startsWith(`documents/${target.folder}/${r0}/`) && onDisk(row.storagePath)), type);

    // Rename on one revision, remove on another: every revision sees it.
    A.renameDocumentAttachment(b, owner, type, r2, onR0, "first version");
    A.removeDocumentAttachment(b, owner, type, r0, onR1);
    for (const revision of [r0, r1, r2]) assert.deepEqual(names(type, revision), ["first version.pdf", `${type}-r2.pdf`], type);
    // The log names the revision that was acted on.
    assert.ok(activity(r2).some((row) => row.summary.startsWith(`Renamed ${type}-r0.pdf to first version.pdf on ${target.label}`)), type);
    assert.ok(activity(r0).some((row) => row.summary.startsWith(`Removed ${type}-r1.csv from ${target.label}`)), type);

    // Deleting the draft revision keeps the family's files; making an older revision current changes nothing.
    ops.remove(r2);
    assert.deepEqual(names(type, r1), ["first version.pdf", `${type}-r2.pdf`], `${type}: deleting a draft revision keeps the files`);
    assert.ok(rows(type, r0).every((row) => onDisk(row.storagePath)), type);
    ops.current(r0);
    assert.deepEqual(names(type, r0), names(type, r1), type);

    // Deleting the whole (cancelled) family takes them.
    const files = rows(type, r0).map((row) => row.storagePath);
    ops.cancel(r0);
    ops.remove(r0);
    assert.equal((sqlite.prepare(`SELECT COUNT(*) AS c FROM ${target.table} WHERE id IN (?, ?)`).get(r0, r1) as { c: number }).c, 0, `${type}: the family is deleted`);
    assert.equal(rows(type, r0).length, 0, type);
    assert.ok(files.every((storagePath) => !onDisk(storagePath)), `${type}: and its files`);
  }
});

test("a family counts as one document for the 10-file limit; the feature switch hides its files on every revision", async () => {
  const r0 = make.sales_quote("issue");
  for (let index = 0; index < 6; index += 1) await attach("sales_quote", r0, csv());
  const r1 = sq.createSalesQuoteRevision(b, owner, r0);
  for (let index = 0; index < 4; index += 1) await attach("sales_quote", r1, csv());
  await assert.rejects(attach("sales_quote", r1, csv("eleventh.csv")), /A sales quote can have up to 10 attachments/);
  await assert.rejects(attach("sales_quote", r0, csv("eleventh.csv")), /up to 10 attachments/);

  setFeatures({ "sales.attachments": false });
  for (const revision of [r0, r1]) {
    assert.deepEqual(A.listDocumentAttachments(b, owner, "sales_quote", revision), []);
    assert.deepEqual(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "sales_quote", revision), []);
  }
  const fileId = rows("sales_quote", r0)[0]!.id;
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", r1, fileId, "x"), /FEATURE_NOT_ENABLED/);
  setFeatures(null);
  assert.equal(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "sales_quote", r1)[0]?.label, "Attachments (10)");
});

test("a quote's files never reach the order or invoice made from any of its revisions", async () => {
  const r0 = make.sales_quote("issue");
  await attach("sales_quote", r0, pdf("quote.pdf"));
  const r1 = sq.createSalesQuoteRevision(b, owner, r0);
  sq.issueSalesQuote(b, owner, r1);
  const orderId = make.sales_order("issue", { salesQuoteId: r1 });
  assert.deepEqual(names("sales_order", orderId), []);
  await attach("sales_order", orderId, pdf("order.pdf"));
  assert.deepEqual(names("sales_quote", r1), ["quote.pdf"]);
  assert.deepEqual(names("sales_order", orderId), ["order.pdf"]);
  // A quote id never opens through the order's type, nor the other way round.
  const quoteFile = rows("sales_quote", r0)[0]!.id;
  assert.equal(A.readDocumentAttachment(b, owner, "sales_order", orderId, quoteFile), null);
  assert.equal(A.readDocumentAttachment(b, owner, "sales_quote", randomUUID(), quoteFile), null);
  // Another family's revision doesn't reach it either.
  const other = make.sales_quote("issue");
  const otherR1 = sq.createSalesQuoteRevision(b, owner, other);
  assert.equal(A.readDocumentAttachment(b, owner, "sales_quote", otherR1, quoteFile), null);
  assert.throws(() => A.removeDocumentAttachment(b, owner, "sales_quote", otherR1, quoteFile), /Attachment not found/);
});

test("v81 moves files attached to later revisions to the first, once, without touching the stored files", async () => {
  const r0 = make.sales_quote("issue");
  const r1 = sq.createSalesQuoteRevision(b, owner, r0);
  sq.issueSalesQuote(b, owner, r1);
  const r2 = sq.createSalesQuoteRevision(b, owner, r1);
  const order = make.sales_order("issue");
  const orderR1 = so.createSalesOrderRevision(b, owner, order);
  const lone = make.purchase_order();
  // Rows as the previous release stored them: each against its own revision.
  const insert = (type: DocType, documentId: string, name: string) => {
    const attachmentId = randomUUID();
    const storagePath = `documents/${ATTACHMENT_DOCUMENTS[type].folder}/${documentId}/${attachmentId}`;
    writeStoredFile(root, storagePath, Buffer.from(name));
    sqlite.prepare(`INSERT INTO document_attachments (id, document_type, document_id, original_name, storage_path, mime_type, size_bytes, uploaded_by, created_at)
      VALUES (?, ?, ?, ?, ?, 'text/plain', ?, ?, ?)`).run(attachmentId, type, documentId, name, storagePath, name.length, owner, new Date().toISOString());
    return { attachmentId, storagePath };
  };
  const old = [insert("sales_quote", r0, "r0.txt"), insert("sales_quote", r1, "r1.txt"), insert("sales_quote", r2, "r2.txt")];
  const oldOrder = insert("sales_order", orderR1, "order-r1.txt");
  const loneFile = insert("purchase_order", lone, "lone.txt");
  // A sales order row whose id happens to be a quote revision's is left alone (types are separate).
  const crossType = insert("sales_order", r1, "cross.txt");
  const before = (sqlite.prepare("SELECT COUNT(*) AS c FROM document_attachments").get() as { c: number }).c;

  migrateAttachmentsToRevisionFamilies(sqlite);
  migrateAttachmentsToRevisionFamilies(sqlite);

  assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM document_attachments").get() as { c: number }).c, before, "no row added or lost");
  assert.deepEqual(rows("sales_quote", r0).map((row) => row.id).sort(), old.map((file) => file.attachmentId).sort());
  assert.deepEqual(rows("sales_order", order).map((row) => row.id), [oldOrder.attachmentId]);
  assert.deepEqual(rows("purchase_order", lone).map((row) => row.id), [loneFile.attachmentId]);
  assert.deepEqual(rows("sales_order", r1).map((row) => row.id), [crossType.attachmentId]);
  for (const file of [...old, oldOrder, loneFile]) {
    const row = sqlite.prepare("SELECT storage_path AS storagePath FROM document_attachments WHERE id = ?").get(file.attachmentId) as { storagePath: string };
    assert.equal(row.storagePath, file.storagePath, "the stored path is kept");
    assert.ok(onDisk(file.storagePath));
  }
  for (const revision of [r0, r1, r2]) assert.deepEqual(names("sales_quote", revision), ["r0.txt", "r1.txt", "r2.txt"]);
  assert.ok(A.readDocumentAttachment(b, owner, "sales_quote", r2, old[1]!.attachmentId), "a moved file still opens from its old folder");
  sqlite.prepare("DELETE FROM document_attachments WHERE id = ?").run(crossType.attachmentId);
});

// ---------------------------------------------------------------- rename

test("rename: the name only, the extension kept, empty and long names refused, the module's edit right", async () => {
  const quoteId = make.sales_quote();
  const fileId = await attach("sales_quote", quoteId, pdf("scan 001.pdf"));
  const storagePath = rows("sales_quote", quoteId)[0]!.storagePath;
  const nameOf = () => A.listDocumentAttachments(b, owner, "sales_quote", quoteId).find((row) => row.id === fileId)!.name;

  assert.equal(A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "  quote v1  "), "quote v1.pdf", "the extension is added back");
  assert.equal(nameOf(), "quote v1.pdf");
  assert.equal(rows("sales_quote", quoteId)[0]!.storagePath, storagePath, "the stored file stays");
  assert.equal(A.readDocumentAttachment(b, owner, "sales_quote", quoteId, fileId)!.name, "quote v1.pdf", "downloads take the new name");
  assert.equal(A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "Quote R1.PDF"), "Quote R1.PDF", "a name with the extension is kept as typed");
  assert.equal(A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "quote.v2"), "quote.v2.PDF", "another extension can't change the file's type (the current one is kept as it is)");
  assert.equal(A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "عرض السعر/نهائي"), "عرض السعر_نهائي.PDF", "Arabic kept, a path flattened");
  const logged = activity(quoteId).filter((row) => row.summary.startsWith("Renamed "));
  assert.equal(logged.length, 4);
  assert.equal(logged[0]!.summary, `Renamed scan 001.pdf to quote v1.pdf on sales quote ${sqlite.prepare("SELECT quote_number AS n FROM sales_quotes WHERE id = ?").pluck().get(quoteId)}`.trimEnd());
  assert.ok(logged.every((row) => row.action === "updated" && row.entityType === "sales_quote"));
  // The same name again changes and logs nothing.
  A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "عرض السعر_نهائي.PDF");
  assert.equal(activity(quoteId).filter((row) => row.summary.startsWith("Renamed ")).length, 4);

  for (const empty of ["", "   ", "\n"]) assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, empty), /Enter a name/);
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "x".repeat(121)), /up to 120 characters/);
  assert.equal(A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "y".repeat(120)), `${"y".repeat(120)}.PDF`, "120 is allowed");
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, randomUUID(), "x"), /Attachment not found/);
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", make.sales_quote(), fileId, "x"), /Attachment not found/, "another document's file");
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_order", quoteId, fileId, "x"), /Sales order not found/);

  // Rights: as for removing.
  assert.throws(() => A.renameDocumentAttachment(b, viewer.userId, "sales_quote", quoteId, fileId, "x"), /PERMISSION_DENIED/);
  const orderId = make.purchase_order();
  const orderFile = await attach("purchase_order", orderId);
  assert.throws(() => A.renameDocumentAttachment(b, salesOnly.userId, "purchase_order", orderId, orderFile, "x"), /PERMISSION_DENIED/);
  assert.equal(A.renameDocumentAttachment(b, salesOnly.userId, "sales_quote", quoteId, fileId, "by clerk"), "by clerk.PDF");
  T.setAccountReadOnly(owner, true, superAdmin);
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "x"), /read-only|read only|ACCOUNT_READ_ONLY/i);
  T.setAccountReadOnly(owner, false, superAdmin);
  setFeatures({ "sales.attachments": false });
  assert.throws(() => A.renameDocumentAttachment(b, owner, "sales_quote", quoteId, fileId, "x"), /FEATURE_NOT_ENABLED/);
  setFeatures(null);
  assert.equal(nameOf(), "by clerk.PDF");

  // A purchase invoice's uploaded bill can be renamed with the feature off, like it can be removed.
  const invoiceId = make.purchase_invoice();
  const billId = randomUUID();
  writeStoredFile(root, `bill-scans/${billId}`, Buffer.from("%PDF-1.4 bill"));
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, purchase_invoice_id, uploaded_by, created_at, updated_at)
    VALUES (?, 'IMG_2231.pdf', ?, 'application/pdf', 13, 'used', ?, ?, ?, ?)`).run(billId, `bill-scans/${billId}`, invoiceId, owner, now, now);
  setFeatures({ "purchases.attachments": false });
  assert.equal(A.renameDocumentAttachment(b, owner, "purchase_invoice", invoiceId, billId, "supplier bill"), "supplier bill.pdf");
  assert.deepEqual(A.listDocumentAttachments(b, owner, "purchase_invoice", invoiceId).map((row) => [row.kind, row.name]), [["bill", "supplier bill.pdf"]]);
  assert.equal(A.readDocumentAttachment(b, owner, "purchase_invoice", invoiceId, billId)!.name, "supplier bill.pdf");
});

// ---------------------------------------------------------------- copies never carry files

test("convert, copy and duplicate start without files; void keeps them", async () => {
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
  assert.equal((await get(owner, "customer", deliveryId, attachmentId)).status, 404);
  assert.equal((await post(owner, "customer", deliveryId, pdf())).status, 404);
  assert.equal((await get(owner, "delivery-note", "not-a-uuid", attachmentId)).status, 400);

  // Rights: the viewer can't upload; sales-only opens a delivery note's files, not a goods receipt's.
  assert.equal((await post(viewer.userId, "delivery-note", deliveryId, pdf())).status, 403);
  assert.equal((await get(salesOnly.userId, "delivery-note", deliveryId, attachmentId)).status, 200);
  const receiptId = make.goods_receipt();
  const received = await (await post(owner, "goods-receipt", receiptId, pdf())).json() as { attachmentId: string };
  assert.equal((await get(salesOnly.userId, "goods-receipt", receiptId, received.attachmentId)).status, 403);
  T.setAccountReadOnly(owner, true, superAdmin);
  assert.equal((await post(owner, "delivery-note", deliveryId, pdf())).status, 403);
  assert.equal((await get(owner, "delivery-note", deliveryId, attachmentId)).status, 200);
  T.setAccountReadOnly(owner, false, superAdmin);

  setFeatures({ "sales.attachments": false });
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

  const billId = make.purchase_invoice();
  const fileId = await attach("purchase_invoice", billId, csv("rows of a bill.csv"));
  const served = await get(owner, "purchase-invoice", billId, fileId);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-disposition")!, /^attachment;/);

  // The rename action: the module's edit right, only a known type, the service's refusals as messages.
  assert.ok((await as(viewer.userId, () => renameDocumentAttachmentAction(b, "purchase_invoice", billId, fileId, "x"))).error);
  assert.deepEqual(await as(owner, () => renameDocumentAttachmentAction(b, "sales_widget", billId, fileId, "x")), { error: "Attachment not found." });
  assert.deepEqual(await as(owner, () => renameDocumentAttachmentAction(b, "purchase_invoice", billId, fileId, "  ")), { error: "Enter a name." });
  assert.deepEqual(await as(owner, () => renameDocumentAttachmentAction(b, "purchase_invoice", billId, fileId, "rows")), {});
  assert.deepEqual(A.listDocumentAttachments(b, owner, "purchase_invoice", billId).map((row) => row.name), ["rows.csv"]);
});

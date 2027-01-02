import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { businessDay } from "../support/business-day";

// Files on bank transactions and transfers, and custom fields on delivery notes and goods receipts (2026-12-23).

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getSystemSqlite } = await import("../../src/core/db/system");
const M = await import("../../src/core/permissions/membership-service");
const P = await import("../../src/core/permissions/permissions");
const A = await import("../../src/modules/attachments/document-attachment-service");
const { attachmentsTab } = await import("../../src/modules/attachments/attachments-tab");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { createRestorePoint, restoreBusinessToPoint } = await import("../../src/core/businesses/restore-point-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const bt = await import("../../src/modules/banking/bank-transaction-service");
const tr = await import("../../src/modules/banking/bank-transfer-service");
const cf = await import("../../src/modules/custom-fields/custom-field-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const dn = await import("../../src/modules/inventory/delivery-note-service");
const gr = await import("../../src/modules/inventory/goods-receipt-service");
const form = await import("../../src/modules/inventory/stock-document-form-data");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");

const seeded = await seedDemoData();
const b = seeded.business.id;
const owner = seeded.admin.id;
const { sqlite, paths } = getBusinessDb(b, owner);
const today = businessDay();
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1");
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);

const bankOf = (businessId: string, name: string) => saveBankAccount(businessId, owner, { name, currencyCode: "AED" });
const [bankA, bankB] = [bankOf(b, "Files bank A"), bankOf(b, "Files bank B")];
const transaction = (intent: "draft" | "post" = "draft", id?: string) =>
  bt.saveBankTransaction(b, owner, { bankAccountId: bankA, date: today, type: "money_out", description: "Charges", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", description: "Charges", amount: "10.00" }] }, intent, id);
const transfer = () => tr.createBankTransfer(b, owner, { fromBankAccountId: bankA, toBankAccountId: bankB, date: today, amount: "25.00" });
const pdf = (name: string) => new File([`%PDF-1.4\n${name}\n%%EOF`], name, { type: "application/pdf" });
const stored = (documentId: string) => sqlite.prepare("SELECT storage_path FROM document_attachments WHERE document_id = ?").pluck().all(documentId) as string[];

const member = async (name: string, capabilities: Record<string, string[]>) =>
  (await M.createAndAddBusinessUser(b, owner, { name, email: `${randomUUID()}@files.test`, password: "password123", role: "standard", capabilities } as never)).userId;

// ---------------------------------------------------------------- bank files

test("files stay on a bank transaction from draft to posted to void, and on a transfer", async () => {
  const id = transaction();
  await A.uploadDocumentAttachment(b, owner, "bank_transaction", id, pdf("slip.pdf"));
  transaction("post", id);
  await A.uploadDocumentAttachment(b, owner, "bank_transaction", id, pdf("advice.pdf"));
  bt.voidBankTransaction(b, owner, id);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "bank_transaction", id).map((file) => file.name), ["slip.pdf", "advice.pdf"]);

  const moved = transfer();
  await A.uploadDocumentAttachment(b, owner, "bank_transfer", moved, pdf("transfer.pdf"));
  tr.voidBankTransfer(b, owner, moved);
  assert.equal(A.listDocumentAttachments(b, owner, "bank_transfer", moved).length, 1);
  assert.deepEqual(A.listDocumentAttachments(b, owner, "bank_transaction", moved), [], "a transfer's files are not a transaction's");
  const summaries = (listActivityLogs(b, owner) as unknown as { entries?: { summary: string }[]; items?: { summary: string }[] });
  assert.ok(JSON.stringify(summaries).includes("Attached transfer.pdf to bank transfer TRF-"));
});

test("deleting a draft deletes its files; a refused delete keeps them", async () => {
  const draft = transaction();
  await A.uploadDocumentAttachment(b, owner, "bank_transaction", draft, pdf("gone.pdf"));
  const [file] = stored(draft);
  assert.ok(existsSync(path.join(paths.attachments, file!)));
  bt.deleteDraftBankTransaction(b, owner, draft);
  assert.deepEqual(stored(draft), []);
  assert.ok(!existsSync(path.join(paths.attachments, file!)));

  const posted = transaction("post");
  await A.uploadDocumentAttachment(b, owner, "bank_transaction", posted, pdf("kept.pdf"));
  assert.throws(() => bt.deleteDraftBankTransaction(b, owner, posted), /Only a draft/);
  assert.ok(existsSync(path.join(paths.attachments, stored(posted)[0]!)));
});

test("banking rights and the account's Attachments switch decide who sees and adds bank files", async () => {
  const id = transaction("post");
  const fileId = await A.uploadDocumentAttachment(b, owner, "bank_transaction", id, pdf("rights.pdf"));
  const viewer = await member("Bank viewer", { banking: ["view"] });
  const accountant = await member("Journals only", { accounting: ["view", "create", "edit", "delete"] });
  assert.ok(A.readDocumentAttachment(b, viewer, "bank_transaction", id, fileId));
  await assert.rejects(A.uploadDocumentAttachment(b, viewer, "bank_transaction", id, pdf("no.pdf")), /PERMISSION_DENIED/);
  assert.throws(() => A.removeDocumentAttachment(b, viewer, "bank_transaction", id, fileId), /PERMISSION_DENIED/);
  assert.throws(() => A.listDocumentAttachments(b, accountant, "bank_transaction", id), /PERMISSION_DENIED/, "accounting rights are not banking rights");
  assert.deepEqual(attachmentsTab(b, accountant, P.getBusinessAccess(b, accountant)!, "bank_transaction", id), []);

  const setFeatures = (json: string | null) => getSystemSqlite().prepare(`UPDATE "user" SET account_features_json = ? WHERE id = ?`).run(json, owner);
  setFeatures('{"accounting.attachments":false}');
  try {
    await assert.rejects(A.uploadDocumentAttachment(b, owner, "bank_transaction", id, pdf("off.pdf")), /FEATURE_NOT_ENABLED/);
    assert.deepEqual(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "bank_transaction", id), []);
  } finally {
    setFeatures(null);
  }
  assert.equal(attachmentsTab(b, owner, P.getBusinessAccess(b, owner)!, "bank_transaction", id)[0]?.label, "Attachments (1)");
});

test("a restore brings bank files back", async () => {
  const other = createBusiness({ name: "Bank files LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, owner).id;
  const db = getBusinessDb(other, owner);
  const [from, to] = [bankOf(other, "One"), bankOf(other, "Two")];
  const id = tr.createBankTransfer(other, owner, { fromBankAccountId: from, toBankAccountId: to, date: today, amount: "5" });
  const fileId = await A.uploadDocumentAttachment(other, owner, "bank_transfer", id, pdf("restore.pdf"));
  const point = await createRestorePoint(other, owner);
  A.removeDocumentAttachment(other, owner, "bank_transfer", id, fileId);
  assert.equal(A.readDocumentAttachment(other, owner, "bank_transfer", id, fileId), null);
  await restoreBusinessToPoint(other, owner, point);
  assert.match(A.readDocumentAttachment(other, owner, "bank_transfer", id, fileId)!.data.toString(), /restore\.pdf/);
  assert.ok(db.paths.attachments);
});

// ---------------------------------------------------------------- custom fields

const customerId = idOf(createCustomer(b, owner, { name: "Fields Customer", isActive: true }));
const supplierId = idOf(createSupplier(b, owner, { name: "Fields Supplier" } as never));
const field = (entityType: string, name: string, extra: object = {}) => cf.createCustomFieldDefinition(b, owner, { entityType, name, fieldType: "text", ...extra });
const values = (entityId: string) => sqlite.prepare("SELECT value FROM custom_field_values WHERE entity_id = ? ORDER BY value").pluck().all(entityId) as string[];

for (const kind of ["delivery-note", "goods-receipt"] as const) {
  const sales = kind === "delivery-note";
  const entity = sales ? "delivery_note" : "goods_receipt";
  const save = (customFields: Record<string, string> | undefined, lines: { description: string; customFields?: Record<string, string> }[], intent: "draft" | "post" = "draft", id?: string) => {
    const shared = { date: today, updatesStock: false, customFields };
    return sales
      ? dn.saveDeliveryNote(b, owner, { ...shared, customerId, lines: lines.map((line) => ({ itemId: "", quantity: "1", projectId: "", ...line })) }, intent, id)
      : gr.saveGoodsReceipt(b, owner, { ...shared, supplierId, lines: lines.map((line) => ({ itemId: "", quantity: "1", projectId: "", unitCost: "0.00", ...line })) }, intent, id);
  };
  const input = (id: string) => (sales ? dn.deliveryNoteToInput(dn.getDeliveryNote(b, owner, id)!) : gr.goodsReceiptToInput(gr.getGoodsReceipt(b, owner, id)!));
  const lineIds = (id: string) => sqlite.prepare(`SELECT id FROM ${entity}_lines WHERE ${entity}_id = ? ORDER BY position`).pluck().all(id) as string[];
  const remove = (id: string) => (sales ? dn.deleteDeliveryNote(b, owner, id) : gr.deleteGoodsReceipt(b, owner, id));

  test(`${kind}: header and line fields are saved, edited, printed, listed and deleted with it`, () => {
    const driver = field(entity, "Driver", { showInList: true });
    const internal = field(entity, "Internal", { showOnPdf: false });
    const serial = field(`${entity}_line`, "Serial no.");
    const checked = field(`${entity}_line`, "Checked", { fieldType: "checkbox" });

    const id = save({ [driver]: "Ali", [internal]: "secret" }, [{ description: "Pump", customFields: { [serial]: "S-1", [checked]: "true" } }, { description: "Valve", customFields: { [serial]: "S-2" } }]);
    assert.deepEqual(input(id).lines.map((line) => line.customFields), [{ [serial]: "S-1", [checked]: "true" }, { [serial]: "S-2", [checked]: "false" }]);
    const options = form.getStockDocumentFormOptions(kind, b, owner, {}, id);
    assert.deepEqual([options.formExtras.customFieldValues[driver], options.formExtras.customFields.length, options.lineCustomFields.length], ["Ali", 2, 2]);

    // The paper: only what is set to print, and no unticked box.
    const { data } = getDocumentViewData(b, owner, "Files LLC", "AED", kind, id);
    assert.deepEqual(data.customFields, [{ name: "Driver", value: "Ali" }]);
    assert.deepEqual(data.lines.map((line) => line.customFields?.map(({ name, value }) => `${name}: ${value}`)), [["Serial no.: S-1", "Checked: Yes"], ["Serial no.: S-2"]]);

    // Lines swap and one goes: its values move with it, and the old ones are not left behind.
    const old = lineIds(id);
    const edited = input(id);
    save({ [driver]: "Omar" }, [{ description: "Valve", customFields: edited.lines[1]!.customFields as never }], "post", id);
    assert.deepEqual(input(id).lines.map((line) => line.customFields?.[serial]), ["S-2"]);
    assert.ok(old.every((lineId) => values(lineId).length === 0));
    // Saved without them (another caller), the header keeps what it had.
    save(undefined, [{ description: "Valve", customFields: {} }], "post", id);
    assert.deepEqual(values(id), ["", "Omar"]);

    const list = listDocuments(kind, b, owner, { q: "fields" });
    assert.deepEqual(list.customFields.map((entry) => entry.name), ["Driver"]);
    assert.equal(list.rows.find((row) => row.id === id)!.customValues![driver], "Omar");

    const draft = save({ [driver]: "Gone" }, [{ description: "X", customFields: { [serial]: "S-9" } }]);
    const [line] = lineIds(draft);
    remove(draft);
    assert.deepEqual([values(draft), values(line!)], [[], []]);
  });

  test(`${kind}: required and wrong values are refused and nothing is saved`, () => {
    const required = field(entity, "Gate pass", { isRequired: true });
    const quantity = field(`${entity}_line`, "Boxes", { fieldType: "number" });
    const table = sales ? "delivery_notes" : "goods_receipts";
    const before = pluck<number>(`SELECT COUNT(*) FROM ${table}`);
    assert.throws(() => save({ [required]: " " }, [{ description: "A" }]), /"Gate pass" is required/);
    assert.throws(() => save({ [required]: "7" }, [{ description: "A", customFields: { [quantity]: "many" } }]), /"Boxes" must be a number/);
    assert.equal(pluck<number>(`SELECT COUNT(*) FROM ${table}`), before);
    assert.ok(save({ [required]: "7", "no-such-field": "ignored" }, [{ description: "A", customFields: { [quantity]: "2.5" } }]));
  });
}

test("receipts and payments can have fields defined; writing a note's values needs the note's own right", async () => {
  assert.ok(field("receipt", "Collected by"));
  assert.ok(field("supplier_payment", "Paid by"));
  assert.throws(() => field("payslip", "No"), /Invalid/);
  const clerk = await member("Sales clerk", { sales: ["view", "edit"] });
  assert.throws(() => cf.saveCustomFieldValues(b, clerk, "goods_receipt", randomUUID(), {}), /PERMISSION_DENIED/);
  assert.throws(() => cf.saveCustomFieldValues(b, clerk, "supplier_payment", randomUUID(), {}), /PERMISSION_DENIED/);
});

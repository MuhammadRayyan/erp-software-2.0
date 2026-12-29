import assert from "node:assert/strict";
import test from "node:test";

// A tax credit note says why it was made (VAT Executive Regulation, Article
// 60(1)(f)): one reason, asked before posting, printed, and sent as its code.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { actionFieldErrors } = await import("../../src/lib/action-result");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { cancelOrCorrectInvoice } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");
const { CREDIT_NOTE_REASON_CODES } = await import("../../src/modules/einvoicing/domain/codelists");
const { CREDIT_REASON_OPTIONS } = await import("../../src/modules/sales-credit-notes/credit-reasons");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const today = getBusinessTodayIso();
const customerId = createCustomer(b, u, { name: "Reason Customer", isActive: true });
const VAT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const line = (unitPrice: string) => ({ description: "Panel", quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId: VAT, salesAccountId: "acct-sales-4000", projectId: "" });
const invoice = () => invoices.createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line("100")] } as never, "post");
const save = (intent: "draft" | "post", extra: object, id?: string, sourceInvoiceId: string = invoice()) => notes.saveCreditNote(b, u, { customerId, sourceInvoiceId, date: today, lines: [line("10")], ...extra } as never, intent, id);
const printed = (id: string) => {
  const { data } = getDocumentViewData(b, u, "Demo", "AED", "sales-credit-note", id);
  return [data.subjectLabel, data.subject];
};

test("the words cover the official codes, each once", () => {
  assert.deepEqual(CREDIT_REASON_OPTIONS.map((option) => option.value).sort(), CREDIT_NOTE_REASON_CODES.map((entry) => entry.code).sort());
});

test("a draft needs no reason, posting does, from the form and from the page", () => {
  const id = save("draft", {});
  const source = notes.getCreditNote(b, u, id)!.note.sourceInvoiceId;
  let refusal: unknown;
  assert.throws(() => { try { save("post", { reason: "typed only" }, id, source); } catch (error) { refusal = error; throw error; } }, /^FieldInputError: Choose a reason\.$|Choose a reason\./);
  assert.deepEqual(actionFieldErrors(refusal), { einvoiceReasonCode: ["Choose a reason."] });
  assert.throws(() => notes.postDraftCreditNote(b, u, id), /Choose a reason\./);
  assert.equal(notes.getCreditNote(b, u, id)!.note.documentStatus, "draft");
  assert.equal(pluck("SELECT COUNT(*) FROM journal_entries WHERE source_id = ?", id), 0);
  save("draft", { einvoiceReasonCode: "DL8.61.1.D" }, id, source);
  notes.postDraftCreditNote(b, u, id);
  assert.equal(notes.getCreditNote(b, u, id)!.note.documentStatus, "posted");
  assert.throws(() => save("post", {}, id, source), /Choose a reason\./, "and it can't be taken away again");
});

test("the paper prints what was typed, else the chosen words", () => {
  assert.deepEqual(printed(save("post", { einvoiceReasonCode: "DL8.61.1.D" })), ["Reason", "Goods returned"]);
  assert.deepEqual(printed(save("post", { einvoiceReasonCode: "DL8.61.1.C", reason: "Price agreed by phone" })), ["Reason", "Price agreed by phone"]);
  assert.equal(printed(save("draft", {}))[1], undefined);
});

test("a note posted before a reason was asked can still be corrected without one", () => {
  const id = save("post", { einvoiceReasonCode: "VD" });
  sqlite.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = NULL WHERE id = ?").run(id);
  save("post", { reference: "Later" }, id, notes.getCreditNote(b, u, id)!.note.sourceInvoiceId);
  assert.equal(notes.getCreditNote(b, u, id)!.note.reference, "Later");
});

test("Cancel or correct fills it in", () => {
  const id = invoice();
  cancelOrCorrectInvoice(b, u, "sales", id, { choice: "cancel", way: "note", reason: "Ordered twice" });
  const note = pluck<string>("SELECT id FROM sales_credit_notes WHERE source_invoice_id = ?", id);
  assert.equal(notes.getCreditNote(b, u, note)!.note.eInvoiceReasonCode, "DL8.61.1.A");
  assert.match(String(printed(note)[1]), /Ordered twice/);
});

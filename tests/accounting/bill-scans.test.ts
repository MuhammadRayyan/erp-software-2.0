import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-bill-scans-")),
  BETTER_AUTH_SECRET: "e2e-secret-bill-scans",
  NODE_ENV: "test",
  GEMINI_API_KEY: "test-key",
  GEMINI_MODEL: "gemini-test-main",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const purchaseInvoices = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const scans = await import("../../src/modules/bill-scans/bill-scan-service");
const { buildBillPrefill, matchSupplier } = await import("../../src/modules/bill-scans/bill-prefill");
const { billExtractionSchema } = await import("../../src/modules/bill-scans/bill-extraction");

const { getTaxDefaults } = await import("../../src/modules/tax/tax-defaults-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);

const taxes = (sqlite.prepare("SELECT id, rate_basis_points AS rateBasisPoints, vat_category AS vatCategory FROM tax_codes WHERE is_active = 1 AND direction IN ('purchases','both')").all() as { id: string; rateBasisPoints: number; vatCategory: string }[]);
const purchaseVat = taxes.find((tax) => tax.vatCategory === "standard" && tax.rateBasisPoints === 500)!.id;
const expenseAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const supplierId = createSupplier(businessId, userId, { name: "Gulf Hydraulics Trading L.L.C.", trn: "100234567800003", isActive: true } as never);
const otherSupplier = createSupplier(businessId, userId, { name: "Desert Paper Supplies", isActive: true } as never);
const seededItem = sqlite.prepare("SELECT id, sku, name FROM inventory_items WHERE sku IS NOT NULL AND is_active = 1 LIMIT 1").get() as { id: string; sku: string; name: string };
const itemId = seededItem.id;

const suppliers = () => sqlite.prepare("SELECT id, name, trn, payment_terms_days AS paymentTermsDays, default_currency_code AS defaultCurrencyCode FROM suppliers WHERE is_active = 1").all() as never[];
const extraction = (overrides: Record<string, unknown> = {}) => billExtractionSchema.parse({
  documentKind: "invoice",
  supplier: { name: "Gulf Hydraulics Trading LLC", trn: "100-2345-6780-0003", address: null, email: null, phone: null },
  invoiceNumber: "GH/INV/2026/0457",
  invoiceDate: "2026-12-03",
  dueDate: "2027-01-02",
  purchaseOrderNumber: null,
  currency: "AED",
  amountsIncludeTax: false,
  lines: [
    { description: "Hydraulic fitting type 1", itemCode: seededItem.sku.toLowerCase(), quantity: 3, unit: "pcs", unitPrice: 45, discountPercent: null, discountAmount: null, vatRatePercent: 5, lineTotal: 135 },
    { description: "Export part", itemCode: "X-9", quantity: 2, unit: "pcs", unitPrice: 50, discountPercent: 10, discountAmount: null, vatRatePercent: 0, lineTotal: 90 },
  ],
  documentDiscountPercent: null,
  documentDiscountAmount: null,
  subtotal: 225,
  vatTotal: 6.75,
  total: 231.75,
  otherFields: [{ label: "Delivery note", value: "DN-88812" }],
  ...overrides,
});
const context = () => ({
  today: "2026-12-10",
  baseCurrency: "AED",
  activeCurrencies: [{ code: "AED", minorUnit: 2 }, { code: "BHD", minorUnit: 3 }],
  suppliers: suppliers(),
  taxes,
  items: [seededItem],
  defaultExpenseAccountId: expenseAccount,
  taxDefaults: getTaxDefaults(businessId, userId, "purchases", purchaseVat),
  paymentTerms: { terms: [], fallback: { id: null, name: "30 days", days: 30, isEom: false } },
});

test("the supplier is matched by TRN whatever its punctuation, else by name without LLC", () => {
  assert.equal(matchSupplier(suppliers(), extraction())?.id, supplierId);
  assert.equal(matchSupplier(suppliers(), extraction({ supplier: { name: "Desert Paper Supplies LLC", trn: null } }))?.id, otherSupplier);
  assert.equal(matchSupplier(suppliers(), extraction({ supplier: { name: "Someone New FZE", trn: "100999999900003" } })), null);
});

test("a bill fills the lines: item by code, 0% VAT, line discount, and totals that agree", () => {
  const bill = buildBillPrefill(businessId, userId, extraction(), context());
  assert.equal(bill.supplierId, supplierId);
  assert.equal(bill.lines.length, 2);
  assert.equal(bill.lines[0]!.itemId, itemId);
  assert.equal(bill.lines[0]!.taxCodeId, purchaseVat, "5% uses the default purchase VAT code");
  assert.deepEqual([bill.lines[1]!.discountType, bill.lines[1]!.discountValue], ["percentage", "10"]);
  assert.match(bill.lines[1]!.description, /X-9/, "an unmatched item keeps its code in the description");
  assert.equal(bill.calculated?.total, 231.75);
  assert.ok(!bill.warnings.some((warning) => /total|VAT here/.test(warning)), bill.warnings.join(" | "));
  assert.ok(bill.warnings.some((warning) => /line 2\b/.test(warning)), "no zero-rated purchase code: line 2 is flagged");
});

test("a total that doesn't match the bill is flagged", () => {
  const bill = buildBillPrefill(businessId, userId, extraction({ total: 999 }), context());
  assert.ok(bill.warnings.some((warning) => /differs from the bill's total/.test(warning)));
});

test("a whole-document discount, a PO number and a missing date", () => {
  const orderId = purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: "2026-12-01", lines: [{ description: "x", quantity: "1", unitPrice: "1", discountType: "none", discountValue: "0", taxCodeId: purchaseVat }] } as never, "issue");
  const orderNumber = purchaseOrders.getPurchaseOrder(businessId, userId, orderId)!.order.orderNumber;
  const bill = buildBillPrefill(businessId, userId, extraction({ documentDiscountPercent: 2, documentDiscountAmount: 4.5, purchaseOrderNumber: orderNumber, invoiceDate: "03/12/2026", subtotal: null, vatTotal: null, total: null }), context());
  assert.deepEqual([bill.documentDiscountType, bill.documentDiscountValue], ["percentage", "2"], "a percentage wins over the amount printed beside it");
  assert.equal(bill.purchaseOrderId, orderId);
  assert.equal(bill.invoiceDate, "2026-12-10", "an unreadable date becomes today");
  assert.equal(bill.dueDate, "2027-01-02");
  assert.equal(bill.dueDatePrinted, true);
  assert.ok(bill.warnings.some((warning) => /invoice date couldn't be read/.test(warning)));
});

test("an unknown supplier, an inactive currency, too many lines and a non-invoice are all explained", () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: 1, unitPrice: 1, vatRatePercent: 5, lineTotal: 1 }));
  const bill = buildBillPrefill(businessId, userId, extraction({ documentKind: "purchase_order", supplier: { name: "Brand New Supplier FZCO", trn: "100555555500003" }, currency: "USD", lines: many, subtotal: null, vatTotal: null, total: null }), context());
  assert.equal(bill.supplierId, "");
  assert.deepEqual(bill.supplierToCreate && [bill.supplierToCreate.name, bill.supplierToCreate.trn], ["Brand New Supplier FZCO", "100555555500003"]);
  assert.equal(bill.currencyCode, "AED");
  assert.equal(bill.lines.length, 100);
  const text = bill.warnings.join(" | ");
  for (const expected of [/purchase order/, /USD/, /120 lines/]) assert.match(text, expected);
  assert.doesNotMatch(text, /supplier couldn't be read/, "a named supplier is offered to add, not warned about");
});

test("a bill with no readable lines still opens with one empty line", () => {
  const bill = buildBillPrefill(businessId, userId, extraction({ lines: [], subtotal: null, vatTotal: null, total: null }), context());
  assert.equal(bill.lines.length, 1);
  assert.ok(bill.warnings.some((warning) => /No lines could be read/.test(warning)));
});

test("a 3-decimal currency keeps its fils", () => {
  const bill = buildBillPrefill(businessId, userId, extraction({ currency: "BHD", lines: [{ description: "Bolt", quantity: 4, unitPrice: 1.125, vatRatePercent: 5, lineTotal: 4.5 }], subtotal: 4.5, vatTotal: 0.225, total: 4.725 }), { ...context(), activeCurrencies: [{ code: "AED", minorUnit: 2 }, { code: "BHD", minorUnit: 3 }] });
  assert.equal(bill.currencyCode, "BHD");
  assert.equal(bill.lines[0]!.unitPrice, "1.125");
  assert.equal(bill.calculated?.total, 4.725);
});

// --- Upload, link and discard, with Google's API replaced by a stub ---------------------------------

const realFetch = globalThis.fetch;
function stubGemini(responses: { status: number; body: unknown }[]) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL) => {
    calls.push(String(url));
    const next = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return calls;
}
const ok = (data: unknown) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] } });
const pdf = (name = "bill.pdf") => new File([Buffer.from("%PDF-1.4\n% test bill\n")], name, { type: "application/pdf" });

test("Upload bill is refused while the business has it turned off", async () => {
  assert.equal(scans.getBillReadingSettings(businessId, userId).available, false);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, pdf()), /turned off/);
});

test("an upload is read, stored, linked once when saved, and can't be discarded after", async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  scans.setBillReadingEnabled(businessId, userId, true);
  const calls = stubGemini([ok(extraction())]);
  const scanId = await scans.uploadAndReadBill(businessId, userId, pdf("gulf.pdf"));
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /gemini-test-main/);
  const scan = scans.getBillScan(businessId, userId, scanId)!;
  assert.equal(scan.status, "read");
  assert.ok(existsSync(scan.fullPath));
  assert.equal(scan.extraction?.invoiceNumber, "GH/INV/2026/0457");

  const bill = buildBillPrefill(businessId, userId, scan.extraction!, context());
  const invoiceId = purchaseInvoices.savePurchaseInvoice(businessId, userId, {
    supplierId: bill.supplierId, supplierInvoiceNumber: bill.supplierInvoiceNumber, invoiceDate: bill.invoiceDate, dueDate: bill.dueDate,
    currencyCode: "AED", lines: bill.lines, billScanId: scanId,
  } as never, "draft");
  assert.equal(scans.getBillScanForPurchaseInvoice(businessId, userId, invoiceId)?.id, scanId);
  assert.equal(scans.getBillScan(businessId, userId, scanId)!.status, "used");

  assert.throws(() => purchaseInvoices.savePurchaseInvoice(businessId, userId, {
    supplierId: bill.supplierId, supplierInvoiceNumber: "OTHER-1", invoiceDate: bill.invoiceDate, dueDate: bill.dueDate,
    currencyCode: "AED", lines: bill.lines, billScanId: scanId,
  } as never, "draft"), /already used/);
  assert.throws(() => scans.discardBillScan(businessId, userId, scanId), /already saved/);
});

test("a busy model is retried, then the fallback model reads the bill", async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  const busy = { status: 503, body: { error: { code: 503, status: "UNAVAILABLE", message: "high demand" } } };
  const calls = stubGemini([busy, busy, ok(extraction())]);
  const scanId = await scans.uploadAndReadBill(businessId, userId, pdf());
  assert.equal(calls.length, 3);
  assert.match(calls[2]!, /gemini-2\.5-flash/);
  assert.equal((sqlite.prepare("SELECT model FROM bill_scans WHERE id = ?").get(scanId) as { model: string }).model, "gemini-2.5-flash");
  scans.discardBillScan(businessId, userId, scanId);
  assert.equal(scans.getBillScan(businessId, userId, scanId), null);
});

test("a failed read keeps nothing, and bad files are refused before any call", async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  const before = (sqlite.prepare("SELECT COUNT(*) AS c FROM bill_scans").get() as { c: number }).c;
  stubGemini([{ status: 200, body: { candidates: [{ content: { parts: [{ text: "not json" }] } }] } }]);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, pdf()), /couldn't be read/);
  stubGemini([{ status: 429, body: { error: { status: "RESOURCE_EXHAUSTED", message: "quota" } } }]);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, pdf()), /limit is reached/);

  const calls = stubGemini([]);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, new File([Buffer.from("hello")], "fake.pdf", { type: "application/pdf" })), /isn't a valid PDF/);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, new File([Buffer.from("x")], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })), /Upload a PDF or a photo/);
  await assert.rejects(scans.uploadAndReadBill(businessId, userId, new File([Buffer.alloc(11 * 1024 * 1024)], "big.pdf", { type: "application/pdf" })), /10 MB/);
  assert.equal(calls.length, 0);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM bill_scans").get() as { c: number }).c, before);
});

test("without a server key the switch can't make Upload bill appear", () => {
  const saved = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "";
  try {
    const settings = scans.getBillReadingSettings(businessId, userId);
    assert.equal(settings.enabled, true);
    assert.equal(settings.available, false);
  } finally {
    process.env.GEMINI_API_KEY = saved;
  }
});

// --- Units, line numbers, terms, attachments ---------------------------------------------------------

const attachments = await import("../../src/modules/attachments/document-attachment-service");
const { matchUnit } = await import("../../src/modules/units-of-measure/unit-words");
const units = sqlite.prepare("SELECT id, code, name FROM units_of_measure WHERE is_active = 1").all() as { id: string; code: string; name: string }[];
const unitId = (code: string) => units.find((unit) => unit.code === code)!.id;

test("a printed unit maps to the business's unit; a line number is not an item code; terms keep their headings", () => {
  assert.equal(matchUnit(units, "PCS"), unitId("pcs"));
  assert.equal(matchUnit(units, "Nos"), unitId("ea"));
  assert.equal(matchUnit(units, "Mtrs"), unitId("m"));
  assert.equal(matchUnit(units, "m²"), unitId("sqm"));
  assert.equal(matchUnit(units, null), "");
  const bill = buildBillPrefill(businessId, userId, extraction({
    lines: [
      { description: "Pole", itemCode: "1.)", quantity: 2, unit: "Roll", unitPrice: 10, vatRatePercent: 5, lineTotal: 20 },
      { description: "Box", itemCode: "23.)", quantity: 1, unit: "pcs", unitPrice: 10, vatRatePercent: 5, lineTotal: 10 },
      { description: "Cable", itemCode: "CB-10", quantity: 1, unit: null, unitPrice: 10, vatRatePercent: 5, lineTotal: 10 },
    ],
    subtotal: 40, vatTotal: 2, total: 42,
    otherFields: [{ label: "Payment terms", value: "Net 45 days" }],
    supplier: { name: "Technopole Industries L.L.C.", trn: "100261542300003" },
    terms: [{ heading: "Payment", text: "50% advance\n- 50% before collection" }, { heading: "Empty", text: "  " }],
  }), { ...context(), units });
  assert.deepEqual(bill.lines.map((line) => line.description), ["Pole", "Box", "CB-10 · Cable"], "line numbers are dropped, a real code is kept");
  assert.deepEqual(bill.lines.map((line) => line.unitId), ["", unitId("pcs"), ""]);
  assert.ok(bill.warnings.some((warning) => /Roll isn't in Settings/.test(warning)));
  assert.equal(bill.termsSections.length, 1, "an empty terms entry is left out");
  assert.equal(bill.termsSections[0]!.title, "Payment");
  assert.ok(JSON.stringify(bill.termsSections[0]!.body).includes("50% advance"));
  assert.equal(bill.supplierToCreate?.paymentTermsDays, 45);
});

test("a purchase invoice line keeps the bill's unit, an item's unit wins, and an unknown unit falls back to the default", () => {
  const defaultUnit = (sqlite.prepare("SELECT id FROM units_of_measure WHERE is_default = 1").get() as { id: string }).id;
  const line = (extra: Record<string, unknown>) => ({ description: "x", quantity: "1", unitPrice: "10", discountType: "none", discountValue: "0", expenseAccountId: expenseAccount, taxCodeId: purchaseVat, ...extra });
  const id = purchaseInvoices.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "UNITS-1", invoiceDate: "2026-12-05", dueDate: "2026-12-30", currencyCode: "AED",
    lines: [line({ unitId: unitId("pcs") }), line({ unitId: "no-such-unit" }), line({})],
  } as never, "draft");
  const stored = () => (sqlite.prepare("SELECT unit_id FROM purchase_invoice_lines WHERE purchase_invoice_id = ? ORDER BY position").all(id) as { unit_id: string }[]).map((row) => row.unit_id);
  assert.deepEqual(stored(), [unitId("pcs"), defaultUnit, defaultUnit]);
  const copy = purchaseInvoices.duplicatePurchaseInvoice(businessId, userId, id);
  assert.equal((sqlite.prepare("SELECT unit_id FROM purchase_invoice_lines WHERE purchase_invoice_id = ? AND position = 0").get(copy) as { unit_id: string }).unit_id, unitId("pcs"), "a duplicate keeps it");
});

test("attachments: allowed types only, 10 MB and 10 per invoice (the uploaded bill counts), remove, and a deleted draft takes its files", async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  stubGemini([ok(extraction())]);
  const scanId = await scans.uploadAndReadBill(businessId, userId, pdf("from-supplier.pdf"));
  const bill = buildBillPrefill(businessId, userId, scans.getBillScan(businessId, userId, scanId)!.extraction!, context());
  const invoiceId = purchaseInvoices.savePurchaseInvoice(businessId, userId, {
    supplierId: bill.supplierId, supplierInvoiceNumber: "ATT-1", invoiceDate: bill.invoiceDate, dueDate: bill.dueDate, currencyCode: "AED", lines: bill.lines, billScanId: scanId,
  } as never, "draft");
  const scanFile = scans.getBillScan(businessId, userId, scanId)!.fullPath;

  await assert.rejects(attachments.uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, new File(["<script>"], "page.html", { type: "text/html" })), /Attach a PDF/);
  await assert.rejects(attachments.uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, new File(["nope"], "fake.pdf", { type: "application/pdf" })), /valid PDF/);
  await assert.rejects(attachments.uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, new File([Buffer.alloc(11 * 1024 * 1024)], "big.png", { type: "image/png" })), /10 MB/);
  const ids: string[] = [];
  for (let i = 1; i <= 9; i += 1) ids.push(await attachments.uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, new File([`row ${i}`], `delivery-${i}.csv`, { type: "text/csv" })));
  await assert.rejects(attachments.uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, new File(["x"], "eleventh.txt")), /up to 10 attachments/);
  const listed = attachments.listDocumentAttachments(businessId, userId, "purchase_invoice", invoiceId);
  assert.equal(listed.length, 10);
  assert.equal(listed[0]!.kind, "bill");

  const csv = attachments.readDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, ids[0]!)!;
  assert.equal(csv.inline, false, "only PDFs and images open in the browser");
  assert.equal(attachments.readDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, scanId)!.inline, true);
  assert.equal(attachments.readDocumentAttachment(businessId, userId, "purchase_invoice", otherSupplier, ids[0]!), null, "an attachment is only served with its own invoice");

  attachments.removeDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, ids[0]!);
  attachments.removeDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, scanId);
  assert.ok(!existsSync(scanFile), "removing the uploaded bill deletes its file");
  assert.equal(attachments.listDocumentAttachments(businessId, userId, "purchase_invoice", invoiceId).length, 8);

  const kept = (sqlite.prepare("SELECT storage_path FROM document_attachments WHERE document_id = ?").all(invoiceId) as { storage_path: string }[]);
  purchaseInvoices.deletePurchaseInvoice(businessId, userId, invoiceId);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM document_attachments WHERE document_id = ?").get(invoiceId) as { c: number }).c, 0);
  const root = getBusinessDb(businessId, userId).paths.attachments;
  assert.ok(kept.every((row) => !existsSync(path.join(root, row.storage_path))), "the files are deleted with the draft");
});

test("uploads never saved are deleted after 7 days, on the next upload", async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  stubGemini([ok(extraction()), ok(extraction())]);
  const old = await scans.uploadAndReadBill(businessId, userId, pdf("old.pdf"));
  const oldFile = scans.getBillScan(businessId, userId, old)!.fullPath;
  sqlite.prepare("UPDATE bill_scans SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString(), old);
  const fresh = await scans.uploadAndReadBill(businessId, userId, pdf("new.pdf"));
  assert.equal(scans.getBillScan(businessId, userId, old), null);
  assert.ok(!existsSync(oldFile));
  assert.ok(scans.getBillScan(businessId, userId, fresh));
});

test("a negative line on the bill (a return) is pointed out", () => {
  const bill = buildBillPrefill(businessId, userId, extraction({
    lines: [
      { description: "Pump", quantity: 1, unitPrice: 500, vatRatePercent: 5, lineTotal: 500 },
      { description: "Returned seal", quantity: -2, unitPrice: 10, vatRatePercent: 5, lineTotal: -20 },
    ],
    subtotal: 480, vatTotal: 24, total: 504,
  }), context());
  assert.ok(bill.warnings.some((warning) => /Line 2 on the bill is negative/.test(warning)), bill.warnings.join(" | "));
});

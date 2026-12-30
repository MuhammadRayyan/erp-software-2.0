import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Two forms open on the same order, quote or pro forma: the second save knows what was made meanwhile, says so
// and offers what is left. Nothing is billed or delivered twice by accident, and more on purpose stays possible.
const child = process.env.MEANWHILE_CHILD ? (JSON.parse(process.env.MEANWHILE_CHILD) as { dataDir: string; b: string; u: string; orderId: string }) : null;
const dataDir = child?.dataDir ?? mkdtempSync(path.join(tmpdir(), "modern-erp-meanwhile-"));
Object.assign(process.env, { ERP_DATA_DIR: dataDir, BETTER_AUTH_SECRET: "e2e-secret-meanwhile", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const pi = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { invoiceInputSchema } = await import("../../src/modules/sales-invoices/invoice-input");
const { purchaseInvoiceInputSchema } = await import("../../src/modules/purchase-invoices/purchase-invoice-input");
const { salesInvoiceMeanwhile, salesInvoicePart, salesInvoiceStart } = await import("../../src/modules/sales-invoices/invoice-start");
const { purchaseInvoiceMeanwhile, purchaseInvoicePart, purchaseInvoiceStart } = await import("../../src/modules/purchase-invoices/bill-start");
const { deliveryNoteInvoiceStart } = await import("../../src/modules/sales-invoices/invoice-from-delivery-note");
const { goodsReceiptBillStart } = await import("../../src/modules/purchase-invoices/bill-from-receipt");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const { saveGoodsReceipt } = await import("../../src/modules/inventory/goods-receipt-service");
const { newDeliveryNoteInput, newGoodsReceiptInput, stockDocumentMeanwhile } = await import("../../src/modules/inventory/stock-document-form-data");
const { deliveryNoteLinks, goodsReceiptLinks } = await import("../../src/modules/documents/engine/job-documents");

if (child) {
  // A second process with its form open already: it says so, waits for the start, and saves.
  const { b, u, orderId } = child;
  const { initial } = salesInvoiceStart(b, u, { orderId })!;
  process.stdout.write("READY\n");
  await new Promise((resolve) => process.stdin.once("data", resolve));
  let outcome = "SAVED";
  try { si.createInvoice(b, u, initial as never, "post"); } catch (error) { outcome = (error as Error).name; }
  await new Promise<void>((resolve) => process.stdout.write(`${outcome}\n`, () => resolve()));
  process.exit(0);
}

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Two Tabs Customer LLC", isActive: true });
const supplierId = id(createSupplier(b, u, { name: "Two Tabs Supplier LLC" } as never));
const line = (taxCodeId: string, quantity = "5") => ({ itemId: "", description: "Generator", quantity, unitPrice: "2500", discountType: "none", discountValue: "0", projectId: "", taxCodeId });
const VAT = "tax-uae-vat-5", VAT_IN = "tax-uae-vat-5-purchases";
const quote = () => id(sq.saveSalesQuote(b, u, { customerId, date: today, lines: [line(VAT)] } as never, "issue"));
const order = (extra: object = {}, intent: "draft" | "issue" = "issue") => id(so.saveSalesOrder(b, u, { customerId, date: today, lines: [line(VAT)], ...extra } as never, intent));
const purchaseOrder = () => id(po.savePurchaseOrder(b, u, { supplierId, date: today, lines: [line(VAT_IN)] } as never, "issue"));
const number = (table: string, column: string, documentId: string) => sqlite.prepare(`SELECT ${column} FROM ${table} WHERE id = ?`).pluck().get(documentId) as string;
const invoiced = (orderId: string) => so.getSalesOrder(b, u, orderId)!.invoicing.amounts.invoiced.total;
const rows = () => ["sales_invoices", "purchase_invoices", "journal_entries", "delivery_notes", "goods_receipts", "activity_logs"].map((table) => sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get());
const refused = (save: () => unknown) => {
  const before = rows();
  try { save(); } catch (error) { assert.deepEqual(rows(), before, "nothing of it is stored"); return error as Error; }
  throw new assert.AssertionError({ message: "It was saved." });
};

type Opened = Record<string, unknown> & { lines: unknown[] };
const open = (ids: object) => salesInvoiceStart(b, u, ids)!.initial as unknown as Opened;
const save = (form: Opened, intent: "draft" | "post" = "post") => si.createInvoice(b, u, form as never, intent);
const part = (form: Opened, ids: object, value: string): Opened => {
  const { lines, documentDiscountType, documentDiscountValue } = salesInvoicePart(b, u, ids, { mode: "percentage", value, amountIncludesVat: false });
  return { ...form, lines, documentDiscountType, documentDiscountValue };
};
/** The answer of a stopped save, as the form gets it. */
const answer = (form: Opened, error: unknown) => salesInvoiceMeanwhile(b, u, invoiceInputSchema.parse(form), error)!;
const goOn = (form: Opened, { meanwhile }: ReturnType<typeof answer>, fillIn: boolean): Opened => ({
  ...form, known: meanwhile.known, ...(meanwhile.order ? { salesOrderId: meanwhile.order.id } : {}), ...(fillIn ? meanwhile.fill : {}),
} as Opened);

test("a second form on the same order is stopped, names the invoice, and fills in what is left", () => {
  const orderId = order();
  const [one, two] = [open({ orderId }), { ...open({ orderId }), notes: "Typed in the second tab" }];
  const first = save(part(one, { orderId }, "30"));
  const error = refused(() => save(two));
  const { error: text, links, meanwhile } = answer(two, error);
  const firstNumber = number("sales_invoices", "invoice_number", first);
  assert.equal(text, `${firstNumber} was made from this order after you opened this form. Fill in what is left, or save again to keep your lines.`);
  assert.deepEqual(links, [{ number: firstNumber, path: `sales/invoices/${first}` }]);
  assert.deepEqual([meanwhile.partOf!.remaining.total, meanwhile.partOf!.start.mode], [918_750, "remaining"]);
  const second = save(goOn(two, answer(two, error), true));
  assert.equal(invoiced(orderId), 1_312_500, "together the order, to the fils");
  assert.equal(number("sales_invoices", "notes", second), "Typed in the second tab");
});

test("saving again keeps the lines, above the order too; a third invoice stops it once more", () => {
  const orderId = order();
  const [one, two] = [open({ orderId }), open({ orderId })];
  save(part(one, { orderId }, "30"));
  const known = goOn(two, answer(two, refused(() => save(two))), false);
  const third = save(part(open({ orderId }), { orderId }, "10"), "draft");
  const again = refused(() => save(known));
  assert.match(again.message, new RegExp(`^${number("sales_invoices", "invoice_number", third)} was made`), "a draft counts too, and only the new one is named");
  save(goOn(known, answer(known, again), false));
  assert.equal(invoiced(orderId), 393_750 + 1_312_500);
});

test("nothing left is said; one form alone, a void or a smaller invoice, and a form without a source are never stopped", () => {
  const orderId = order();
  const [one, two, three] = [open({ orderId }), open({ orderId }), open({ orderId })];
  const first = save(one);
  const { error: text, meanwhile } = answer(two, refused(() => save(two)));
  assert.match(text, /after you opened this form\. Nothing is left to invoice\. Save again if you want this one all the same\.$/);
  assert.equal(meanwhile.fill, null);
  si.voidInvoice(b, u, first, { reason: "Test" });
  save(three);
  assert.equal(invoiced(orderId), 1_312_500, "the void one no longer counts");
  save({ ...three, known: undefined });
  assert.equal(invoiced(orderId), 2_625_000, "typed by hand on the order");
});

test("an invoice made bigger and an order made smaller count as news; the other way round not", () => {
  const orderId = order();
  const draft = save(part(open({ orderId }), { orderId }, "30"), "draft");
  const form = open({ orderId });
  const edit = (value: string) => {
    const other = open({ orderId });
    si.updateInvoice(b, u, draft, { ...part({ ...other, known: undefined }, { orderId }, value) } as never, "draft");
  };
  edit("20");
  const smaller = open({ orderId });
  edit("50");
  assert.match(refused(() => save(form)).message, /^\S+ was changed after you opened this form\.$/);
  edit("10");
  save(smaller);
  const other = order();
  const late = open({ orderId: other });
  so.saveSalesOrder(b, u, { customerId, date: today, lines: [line(VAT, "3")] } as never, "issue", other);
  assert.match(refused(() => save(late)).message, new RegExp(`^${number("sales_orders", "order_number", other)} was changed`));
});

test("a form from a quote goes on the order that was made from it meanwhile", () => {
  const quoteId = quote();
  const form = open({ quoteId });
  const orderId = order({ salesQuoteId: quoteId });
  const { error: text, meanwhile } = answer(form, refused(() => save(form)));
  const orderNumber = number("sales_orders", "order_number", orderId);
  assert.equal(text, `${orderNumber} was made from this quote after you opened this form. This one goes on ${orderNumber}. Fill in what is left, or save again to keep your lines.`);
  assert.deepEqual([meanwhile.order!.id, meanwhile.partOf!.noun], [orderId, "order"]);
  const invoiceId = save(goOn(form, { meanwhile } as never, false));
  assert.deepEqual([number("sales_invoices", "sales_order_id", invoiceId), invoiced(orderId)], [orderId, 1_312_500]);
  // Another invoice of the quote itself.
  const plain = quote();
  const [one, two] = [open({ quoteId: plain }), open({ quoteId: plain })];
  save(part(one, { quoteId: plain }, "30"));
  const left = answer(two, refused(() => save(two)));
  assert.match(left.error, /was made from this quote after/);
  save(goOn(two, left, true));
  assert.equal(sq.getSalesQuote(b, u, plain)!.invoicing.invoicing.amounts.remaining.net, 0);
});

test("pro formas and delivery notes: the invoice made beside them is named", () => {
  const proformaId = id(spf.saveSalesProforma(b, u, { customerId, date: today, lines: [line(VAT)] } as never, "issue"));
  const [one, two] = [open({ proformaId }), open({ proformaId })];
  save(part(one, { proformaId }, "30"));
  const stopped = answer(two, refused(() => save(two)));
  assert.match(stopped.error, /was made from this pro forma after/);
  save(goOn(two, stopped, true));
  // Both parts are remembered as its own, though the pro forma names the last one only.
  assert.equal(spf.salesProformaInvoicingBasis(b, u, spf.getSalesProforma(b, u, proformaId)!).amounts.remaining.net, 0);

  const orderId = order();
  const noteId = id(saveDeliveryNote(b, u, { customerId, date: today, salesOrderId: orderId, updatesStock: false, lines: [{ description: "Generator", quantity: "5" }] } as never, "post"));
  const start = deliveryNoteInvoiceStart(b, u, noteId);
  const form = { ...open({ orderId }), ...start.initial, lines: start.lines } as Opened;
  save(part(open({ orderId }), { orderId }, "30"));
  const note = answer(form, refused(() => save(form)));
  save(goOn(form, note, true));
  assert.equal(invoiced(orderId), 1_312_500, "the goods less what was invoiced meanwhile");
});

test("purchases the same: an order, and goods received", () => {
  let bills = 0;
  const openBill = (orderId: string) => ({ ...purchaseInvoiceStart(b, u, { orderId })!.initial, supplierInvoiceNumber: `TABS-${++bills}` }) as unknown as Opened;
  const saveBill = (form: Opened) => id(pi.savePurchaseInvoice(b, u, form as never, "post"));
  const told = (form: Opened, error: unknown) => purchaseInvoiceMeanwhile(b, u, purchaseInvoiceInputSchema.parse(form), error)!;
  const billed = (orderId: string) => po.getPurchaseOrder(b, u, orderId)!.invoicing.amounts.invoiced.total;
  const orderId = purchaseOrder();
  const [one, two] = [openBill(orderId), openBill(orderId)];
  const thirty = purchaseInvoicePart(b, u, { orderId }, { mode: "percentage", value: "30", amountIncludesVat: false });
  saveBill({ ...one, lines: thirty.lines });
  const stopped = told(two, refused(() => saveBill(two)));
  assert.match(stopped.error, /was made from this order after you opened this form\. Fill in/);
  saveBill({ ...two, known: stopped.meanwhile.known, ...stopped.meanwhile.fill } as Opened);
  assert.equal(billed(orderId), 1_312_500);

  const other = purchaseOrder();
  const receiptId = id(saveGoodsReceipt(b, u, { supplierId, date: today, purchaseOrderId: other, updatesStock: false, lines: [{ description: "Generator", quantity: "5", unitCost: "2500" }] } as never, "post"));
  const start = goodsReceiptBillStart(b, u, receiptId);
  const form = { ...openBill(other), ...start.initial, lines: start.lines } as Opened;
  saveBill({ ...openBill(other), lines: purchaseInvoicePart(b, u, { orderId: other }, { mode: "percentage", value: "30", amountIncludesVat: false }).lines });
  const note = told(form, refused(() => saveBill(form)));
  saveBill({ ...form, known: note.meanwhile.known, ...note.meanwhile.fill } as Opened);
  assert.equal(billed(other), 1_312_500);
});

test("goods are not delivered or received twice by two forms, and can be on purpose", () => {
  const orderId = order();
  const forms = [1, 2].map(() => newDeliveryNoteInput(b, u, { orderId }));
  const first = id(saveDeliveryNote(b, u, { ...forms[0], updatesStock: false, lines: [{ ...forms[0].lines[0], quantity: "2" }] } as never, "post"));
  const second = { ...forms[1], updatesStock: false };
  const error = refused(() => saveDeliveryNote(b, u, second as never, "post"));
  const told = stockDocumentMeanwhile("delivery-note", b, u, deliveryNoteLinks(second), error)!;
  assert.equal(told.error, `${number("delivery_notes", "delivery_number", first)} was made from this order after you opened this form. Fill in what is left, or save again to keep your lines.`);
  assert.equal((told.meanwhile.fill!.lines as { quantity: string }[])[0].quantity, "3");
  saveDeliveryNote(b, u, { ...second, known: told.meanwhile.known } as never, "post");
  assert.equal(so.getSalesOrder(b, u, orderId)!.fulfilment.surplusMicros, 20_000, "more than was ordered, asked for");

  // From a quote whose order came meanwhile: the goods count on the order.
  const quoteId = quote();
  const note = { ...newDeliveryNoteInput(b, u, { quoteId }), updatesStock: false };
  const made = order({ salesQuoteId: quoteId });
  const onOrder = stockDocumentMeanwhile("delivery-note", b, u, deliveryNoteLinks(note), refused(() => saveDeliveryNote(b, u, note as never, "post")))!;
  assert.deepEqual([onOrder.meanwhile.order!.id, onOrder.meanwhile.fill!.lines.length], [made, 1]);
  saveDeliveryNote(b, u, { ...note, known: onOrder.meanwhile.known, salesOrderId: made } as never, "post");

  const purchase = purchaseOrder();
  const receipts = [1, 2].map(() => ({ ...newGoodsReceiptInput(b, u, { orderId: purchase }), updatesStock: false }));
  saveGoodsReceipt(b, u, receipts[0] as never, "post");
  const last = stockDocumentMeanwhile("goods-receipt", b, u, goodsReceiptLinks(receipts[1]), refused(() => saveGoodsReceipt(b, u, receipts[1] as never, "post")))!;
  assert.match(last.error, /Nothing is left to receive\. Save again if you want this one all the same\.$/);
  assert.equal(last.meanwhile.fill, null);
});

test("two processes saving at the same moment: one invoice, the other is told", async () => {
  const orderId = order();
  const args = [...process.execArgv.filter((arg) => !arg.startsWith("--test")), process.argv[1]];
  const children = [1, 2].map(() => {
    const child = spawn(process.execPath, args, { env: { ...process.env, MEANWHILE_CHILD: JSON.stringify({ dataDir, b, u, orderId }), NODE_TEST_CONTEXT: undefined }, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    const ready = new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk) => { out += chunk; if (out.includes("READY")) resolve(); });
      child.on("exit", () => reject(new Error(`It stopped early: ${out}`)));
    });
    return { child, ready, done: new Promise<string>((resolve) => child.on("close", () => resolve(out))) };
  });
  await Promise.all(children.map(({ ready }) => ready));
  for (const { child } of children) child.stdin.write("GO\n");
  const outcomes = (await Promise.all(children.map(({ done }) => done))).map((out) => out.trim().split("\n").at(-1)).sort();
  assert.deepEqual(outcomes, ["MadeMeanwhileError", "SAVED"]);
  assert.equal(invoiced(orderId), 1_312_500);
});

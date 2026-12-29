import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Audit fixes, verification round: documents made from other documents keep
// what the source carried (line discounts above all), goods received against a
// foreign-currency order are costed in the base currency, a discount on the
// total above the lines is refused, and an old purchase-only tax code on a
// sales line is named, not hidden.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-conversion-prefill-")),
  BETTER_AUTH_SECRET: "document-conversion-prefill-secret",
  NODE_ENV: "test",
});

const { noteFormStart } = await import("../../src/modules/documents/note-start-service");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const creditNotes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const salesQuotes = await import("../../src/modules/sales-quotes/quote-service");
const salesOrders = await import("../../src/modules/sales-orders/sales-order-service");
const purchaseQuotes = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const purchaseOrders = await import("../../src/modules/purchase-orders/purchase-order-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const debitNotes = await import("../../src/modules/debit-notes/debit-note-service");
const { saveGoodsReceipt, goodsReceiptLinesFromSource, receiptSourceUnitCostMinor } = await import("../../src/modules/inventory/goods-receipt-service");
const { getDefaultInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const prefill = await import("../../src/modules/documents/engine/document-prefill");
const { documentDiscountInputOf, documentDiscountTooLargeMessage, priceDocumentLines } = await import("../../src/modules/accounting/calculations/document-pricing");
const { documentDiscountError } = await import("../../src/components/documents/document-calculations");
const { documentSectionsInputOf } = await import("../../src/modules/document-sections/sections");
const { FieldInputError, actionFieldErrors } = await import("../../src/lib/action-result");
const { salesTaxCodesForEdit, PURCHASES_ONLY_TAX_CODE_SUFFIX } = await import("../../src/modules/tax/uae-vat-config");
const { getActiveTaxCodes } = await import("../../src/modules/accounting/services/tax-code-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);
const SALES = "acct-sales-4000";
const EXPENSE = "acct-purchases-6100";
const VAT5 = "tax-uae-vat-5";
const PVAT5 = "tax-uae-vat-5-purchases";
const today = "2026-12-10";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(businessId, userId, { name: "Prefill Customer LLC", isActive: true } as never) as unknown as string;
const supplierId = createSupplier(businessId, userId, { name: "Prefill Supplier LLC" } as never) as unknown as string;
const { createProject } = await import("../../src/modules/projects/project-service");
const projectId = createProject(businessId, userId, { name: "Prefill Fit-out", code: "PREFILL", customerId, status: "active" } as never) as unknown as string;
const header = (table: string, docId: string) =>
  sqlite.prepare(`SELECT subtotal_minor, tax_minor, total_minor, document_discount_minor FROM ${table} WHERE id = ?`).get(docId) as { subtotal_minor: number; tax_minor: number; total_minor: number; document_discount_minor: number };
const discounts = (lines: readonly { discountType: string; discountValue: string }[]) => lines.map((line) => `${line.discountType}:${line.discountValue}`);

// Lines with every kind of line discount, mixed tax, a project on one line.
const tradeLines = (taxCodeId: string) => [
  { description: "Consulting <&> مرحبا", quantity: "1.5", unitPrice: "1000.00", discountType: "percentage" as const, discountValue: "10", taxCodeId, projectId },
  { description: "Fee", quantity: "3", unitPrice: "333.33", discountType: "fixed" as const, discountValue: "12.34", taxCodeId },
  { description: "Plain", quantity: "1", unitPrice: "50.00", discountType: "none" as const, discountValue: "0", taxCodeId },
];

test("credit note from an invoice keeps line discounts and the discount on the total: a full credit is exactly the invoice", () => {
  for (const [label, extra] of [
    ["percentage on the total", { documentDiscountType: "percentage", documentDiscountValue: "10" }],
    ["fixed on the total, tax inclusive", { documentDiscountType: "fixed", documentDiscountValue: "100.00", amountsIncludeTax: true }],
    ["no discount on the total", {}],
  ] as const) {
    const invoiceId = invoices.createInvoice(businessId, userId, {
      customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", ...extra,
      lines: tradeLines(VAT5).map((line) => ({ ...line, salesAccountId: SALES })),
    } as never, "post");
    const source = creditNotes.creditableSourceInvoice(businessId, userId, invoiceId)!;
    const lines = noteFormStart(businessId, userId, "sales", invoiceId)!.lines as any[];
    assert.deepEqual(discounts(lines), ["percentage:10", "fixed:12.34", "none:0"], label);
    assert.deepEqual(lines.map((line) => line.salesAccountId), [SALES, SALES, SALES]);
    assert.equal(lines[0].projectId, projectId);
    const input = {
      customerId, sourceInvoiceId: invoiceId, date: today, currencyCode: "AED",
      amountsIncludeTax: Boolean(source.invoice.amountsIncludeTax), ...documentDiscountInputOf(source.invoice), lines,
    };
    const noteId = creditNotes.saveCreditNote(businessId, userId, input as never, "draft");
    assert.equal(header("sales_credit_notes", noteId).total_minor, header("sales_invoices", invoiceId).total_minor, `${label}: credit = invoice`);
    // A partial credit (first line only) with a percentage on the total stays within the maximum.
    if (extra && "documentDiscountType" in extra && extra.documentDiscountType === "percentage") {
      creditNotes.deleteCreditNote(businessId, userId, noteId);
      const partial = creditNotes.saveCreditNote(businessId, userId, { ...input, lines: [lines[0]] } as never, "post");
      assert.ok(header("sales_credit_notes", partial).total_minor < header("sales_invoices", invoiceId).total_minor);
    }
  }
});

test("a credit note or debit note is only prefilled from a posted source with something left", () => {
  const draftInvoice = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...tradeLines(VAT5)[2], salesAccountId: SALES }] } as never, "draft");
  assert.equal(creditNotes.creditableSourceInvoice(businessId, userId, draftInvoice), null, "draft invoice");
  const voided = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...tradeLines(VAT5)[2], salesAccountId: SALES }] } as never, "post");
  invoices.voidInvoice(businessId, userId, voided);
  assert.equal(creditNotes.creditableSourceInvoice(businessId, userId, voided), null, "void invoice");
  assert.equal(creditNotes.creditableSourceInvoice(businessId, userId, undefined), null);
  assert.equal(creditNotes.creditableSourceInvoice(businessId, userId, "00000000-0000-4000-8000-000000000000"), null);

  const billLine = { description: "Goods", quantity: "1", unitPrice: "100.00", expenseAccountId: EXPENSE, taxCodeId: PVAT5 };
  const draftBill = id(bills.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "PF-DRAFT", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [billLine] } as never, "draft"));
  assert.equal(debitNotes.debitableSourceBill(businessId, userId, draftBill), null, "draft bill");
  const postedBill = id(bills.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "PF-POSTED", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [billLine] } as never, "post"));
  assert.equal(debitNotes.debitableSourceBill(businessId, userId, postedBill)?.invoice.id, postedBill);
  debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: postedBill, date: today, lines: [{ ...billLine, discountType: "none", discountValue: "0" }] } as never, "post");
  assert.equal(debitNotes.debitableSourceBill(businessId, userId, postedBill), null, "fully debited bill");
});

test("debit note from a bill keeps line discounts: a full debit is exactly the bill", () => {
  const billId = id(bills.savePurchaseInvoice(businessId, userId, {
    supplierId, supplierInvoiceNumber: "PF-DISC", invoiceDate: today, dueDate: today, currencyCode: "AED",
    documentDiscountType: "percentage", documentDiscountValue: "5",
    lines: tradeLines(PVAT5).map((line) => ({ ...line, expenseAccountId: EXPENSE })),
  } as never, "post"));
  const source = debitNotes.debitableSourceBill(businessId, userId, billId)!;
  const lines = noteFormStart(businessId, userId, "purchases", billId)!.lines as any[];
  assert.deepEqual(discounts(lines), ["percentage:10", "fixed:12.34", "none:0"]);
  assert.equal(lines[0].itemId, "", "a debit note has no item lines");
  const noteId = debitNotes.saveDebitNote(businessId, userId, {
    supplierId, purchaseInvoiceId: billId, date: today, currencyCode: "AED",
    amountsIncludeTax: Boolean(source.invoice.amountsIncludeTax), ...documentDiscountInputOf(source.invoice), lines,
  } as never, "draft");
  assert.equal(header("debit_notes", noteId).total_minor, header("purchase_invoices", billId).total_minor);
  // Duplicating the debit note (lines without a project) keeps it whole.
  const copy = debitNotes.duplicateDebitNote(businessId, userId, noteId);
  assert.equal(header("debit_notes", copy).total_minor, header("debit_notes", noteId).total_minor);
});

test("purchase quote → order → bill and sales quote → order → invoice keep line discounts, the total discount, tax-inclusive, items and projects", () => {
  for (const amountsIncludeTax of [false, true]) {
    const common = { amountsIncludeTax, documentDiscountType: "fixed", documentDiscountValue: "25.00", subject: "Fit-out, Block B" };
    // Purchases.
    const pq = id(purchaseQuotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, ...common, lines: tradeLines(PVAT5) } as never, "issue"));
    const quote = purchaseQuotes.getPurchaseQuote(businessId, userId, pq)!;
    const poLines = prefill.orderLinesFromQuote(quote.lines, "AED", 2, PVAT5);
    assert.deepEqual(discounts(poLines), ["percentage:10", "fixed:12.34", "none:0"]);
    const po = id(purchaseOrders.savePurchaseOrder(businessId, userId, {
      supplierId, date: today, purchaseQuoteId: pq, amountsIncludeTax: Boolean(quote.quote.amountsIncludeTax),
      ...documentDiscountInputOf(quote.quote), ...documentSectionsInputOf(quote.quote), lines: poLines,
    } as never, "issue"));
    assert.equal(header("purchase_orders", po).total_minor, header("purchase_quotes", pq).total_minor, `PO = PQ (inclusive ${amountsIncludeTax})`);
    const order = purchaseOrders.getPurchaseOrder(businessId, userId, po)!;
    const billLines = prefill.invoiceLinesFromOrder(order.lines, "AED", 2, { field: "expenseAccountId", id: EXPENSE }, PVAT5);
    assert.deepEqual(discounts(billLines), ["percentage:10", "fixed:12.34", "none:0"]);
    assert.equal(billLines[0].projectId, projectId);
    const bill = id(bills.savePurchaseInvoice(businessId, userId, {
      supplierId, supplierInvoiceNumber: `PF-PO-${amountsIncludeTax}`, invoiceDate: today, dueDate: today, purchaseOrderId: po,
      amountsIncludeTax: Boolean(order.order.amountsIncludeTax), ...documentDiscountInputOf(order.order), ...documentSectionsInputOf(order.order), lines: billLines,
    } as never, "draft"));
    assert.equal(header("purchase_invoices", bill).total_minor, header("purchase_orders", po).total_minor, "bill = PO");

    // Sales.
    const sq = id(salesQuotes.saveSalesQuote(businessId, userId, { customerId, date: today, ...common, lines: tradeLines(VAT5) } as never, "issue"));
    const squote = salesQuotes.getSalesQuote(businessId, userId, sq)!;
    const so = id(salesOrders.saveSalesOrder(businessId, userId, {
      customerId, date: today, salesQuoteId: sq, amountsIncludeTax: Boolean(squote.quote.amountsIncludeTax),
      ...documentDiscountInputOf(squote.quote), ...documentSectionsInputOf(squote.quote), lines: prefill.orderLinesFromQuote(squote.lines, "AED", 2, VAT5),
    } as never, "issue"));
    assert.equal(header("sales_orders", so).total_minor, header("sales_quotes", sq).total_minor, "SO = SQ");
    const sorder = salesOrders.getSalesOrder(businessId, userId, so)!;
    assert.equal(sorder.order.subject, "Fit-out, Block B");
    const invoiceId = invoices.createInvoice(businessId, userId, {
      customerId, invoiceDate: today, dueDate: today, salesOrderId: so, amountsIncludeTax: Boolean(sorder.order.amountsIncludeTax),
      ...documentDiscountInputOf(sorder.order), ...documentSectionsInputOf(sorder.order),
      lines: prefill.invoiceLinesFromOrder(sorder.lines, "AED", 2, { field: "salesAccountId", id: SALES }, VAT5),
    } as never, "draft");
    assert.equal(header("sales_invoices", invoiceId).total_minor, header("sales_orders", so).total_minor, "invoice = SO");
    assert.equal(invoices.getInvoice(businessId, userId, invoiceId)!.invoice.subject, "Fit-out, Block B");
  }
});

test("goods receipt from a foreign-currency order is costed in the base currency at the order's rate (BHD, USD, JPY)", () => {
  saveCurrency(businessId, userId, { code: "BHD", name: "Bahraini Dinar", symbol: "BD", minorUnit: 3, isActive: true });
  saveCurrency(businessId, userId, { code: "JPY", name: "Japanese Yen", symbol: "¥", minorUnit: 0, isActive: true });
  saveCurrency(businessId, userId, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true });
  for (const [code, rate] of [["BHD", "9.741000"], ["JPY", "0.024500"], ["USD", "3.672500"]] as const) {
    saveExchangeRate(businessId, userId, { currencyCode: code, rateDate: today, rateToBase: rate, source: "Manual", sourceReference: "prefill test" });
  }
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get() as string;
  const itemId = saveInventoryItem(businessId, userId, { sku: "FX-STOCK", name: "FX stock", unitId, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: SALES, inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never) as unknown as string;
  const location = getDefaultInventoryLocation(businessId, userId)!;
  const cases = [
    // BHD 4 × 1.255 = 5.020 × 9.741 = AED 48.90 over 4 units = 12.225 → 12.23 (was 12.55: 3 decimals read as 2, no rate).
    { code: "BHD", rate: "9.741000", price: "1.255", quantity: "4", discount: { discountType: "none", discountValue: "0" }, expected: "12.23" },
    // ¥1000 × 0.0245 = AED 24.50 (was 10.00).
    { code: "JPY", rate: "0.024500", price: "1000", quantity: "3", discount: { discountType: "none", discountValue: "0" }, expected: "24.50" },
    // USD 2 × 10 less 10% = 18.00 × 3.6725 = AED 66.11 over 2 units = 33.055 → 33.06 (was 10.00, the dollar price taken as dirhams).
    { code: "USD", rate: "3.672500", price: "10.00", quantity: "2", discount: { discountType: "percentage", discountValue: "10" }, expected: "33.06" },
    // AED with a fixed line discount: 100 − 10 over 2 units = 45.00.
    { code: "AED", rate: "1", price: "50.00", quantity: "2", discount: { discountType: "fixed", discountValue: "10" }, expected: "45.00" },
  ];
  for (const sample of cases) {
    const po = id(purchaseOrders.savePurchaseOrder(businessId, userId, {
      supplierId, date: today, currencyCode: sample.code, exchangeRateToBase: sample.rate, exchangeRateDate: today, exchangeRateSource: sample.code === "AED" ? "Base" : "Manual",
      lines: [{ itemId, description: "FX stock", quantity: sample.quantity, unitPrice: sample.price, taxCodeId: PVAT5, ...sample.discount }],
    } as never, "issue"));
    const [line] = goodsReceiptLinesFromSource(businessId, userId, { orderId: po });
    assert.equal(line.unitCost, sample.expected, sample.code);
    assert.equal(line.quantity, sample.quantity);
    const receiptId = id(saveGoodsReceipt(businessId, userId, { supplierId, purchaseOrderId: po, date: today, locationId: location.id, lines: [line] } as never, "post"));
    const value = sqlite.prepare("SELECT SUM(value_delta_minor) AS v FROM inventory_movements WHERE source_type = 'goods_receipt' AND source_id = ?").get(receiptId) as { v: number };
    assert.equal(value.v, Math.round(Number(sample.expected) * 100) * Number(sample.quantity), `${sample.code}: stock valued in AED`);
  }
  // Non-recoverable VAT is part of the cost, as on a bill.
  assert.equal(receiptSourceUnitCostMinor({ quantity_micros: 20_000, net_amount_minor: 10_000, tax_amount_minor: 500, currency_code: "AED", exchange_rate_to_base: "1", currency_minor_unit: 2, is_recoverable: 0 }, 2), 5_250);
});

test("a fixed discount on the total above the lines is refused on every document, on the server and in the form", () => {
  const big = { documentDiscountType: "fixed", documentDiscountValue: "500.01" };
  const line = { description: "Item", quantity: "1", unitPrice: "500.00", discountType: "none", discountValue: "0" };
  const refused = (fn: () => unknown, label: string, limit = "500.00") => {
    let caught: unknown;
    try { fn(); } catch (error) { caught = error; }
    assert.ok(caught instanceof FieldInputError, `${label}: refused with a field error`);
    assert.equal((caught as InstanceType<typeof FieldInputError>).field, "documentDiscountValue");
    assert.equal((caught as Error).message, `The discount on the total can't be more than the lines it comes off (${limit}).`);
    assert.deepEqual(Object.keys(actionFieldErrors(caught)!), ["documentDiscountValue"]);
  };
  const posted = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line, salesAccountId: SALES, taxCodeId: VAT5 }] } as never, "post");
  const postedBill = id(bills.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: "PF-BIG", invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line, expenseAccountId: EXPENSE, taxCodeId: PVAT5 }] } as never, "post"));
  for (const intent of ["draft", "post"] as const) {
    refused(() => invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", ...big, lines: [{ ...line, salesAccountId: SALES, taxCodeId: VAT5 }] } as never, intent), `invoice ${intent}`);
    refused(() => bills.savePurchaseInvoice(businessId, userId, { supplierId, supplierInvoiceNumber: `PF-BIG-${intent}`, invoiceDate: today, dueDate: today, currencyCode: "AED", ...big, lines: [{ ...line, expenseAccountId: EXPENSE, taxCodeId: PVAT5 }] } as never, intent), `bill ${intent}`);
    refused(() => creditNotes.saveCreditNote(businessId, userId, { customerId, sourceInvoiceId: posted, date: today, ...big, lines: [{ ...line, salesAccountId: SALES, taxCodeId: VAT5 }] } as never, intent), `credit note ${intent}`);
    refused(() => debitNotes.saveDebitNote(businessId, userId, { supplierId, purchaseInvoiceId: postedBill, date: today, ...big, lines: [{ ...line, expenseAccountId: EXPENSE, taxCodeId: PVAT5 }] } as never, intent), `debit note ${intent}`);
  }
  refused(() => salesQuotes.saveSalesQuote(businessId, userId, { customerId, date: today, ...big, lines: [{ ...line, taxCodeId: VAT5 }] } as never, "draft"), "sales quote");
  refused(() => salesOrders.saveSalesOrder(businessId, userId, { customerId, date: today, ...big, lines: [{ ...line, taxCodeId: VAT5 }] } as never, "draft"), "sales order");
  refused(() => purchaseQuotes.savePurchaseQuote(businessId, userId, { supplierId, date: today, ...big, lines: [{ ...line, taxCodeId: PVAT5 }] } as never, "draft"), "purchase quote");
  refused(() => purchaseOrders.savePurchaseOrder(businessId, userId, { supplierId, date: today, ...big, lines: [{ ...line, taxCodeId: PVAT5 }] } as never, "draft"), "purchase order");
  // After line discounts: 500 less 10% = 450 is the limit.
  refused(() => invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", documentDiscountType: "fixed", documentDiscountValue: "450.01", lines: [{ ...line, discountType: "percentage", discountValue: "10", salesAccountId: SALES, taxCodeId: VAT5 }] } as never, "draft"), "after a line discount", "450.00");

  // Exactly the lines' amount is allowed (a 100% discount, like 100 percent), and so is anything below.
  const exact = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", documentDiscountType: "fixed", documentDiscountValue: "500.00", lines: [{ ...line, salesAccountId: SALES, taxCodeId: VAT5 }] } as never, "draft");
  assert.equal(header("sales_invoices", exact).total_minor, 0);
  // Posting a zero total says why it cannot, instead of how journals work.
  assert.throws(() => invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", supplyEmirate: "dubai", documentDiscountType: "percentage", documentDiscountValue: "100", lines: [{ ...line, salesAccountId: SALES, taxCodeId: VAT5 }] } as never, "post"), /^Error: There is nothing to post: the document's total is zero\.$/);
  // BHD: 3 decimals decide the comparison.
  assert.equal(documentDiscountTooLargeMessage(1_255, { type: "fixed", value: "1.255" }, 3), null);
  assert.match(documentDiscountTooLargeMessage(1_255, { type: "fixed", value: "1.256" }, 3)!, /\(1\.255\)/);
  assert.equal(documentDiscountTooLargeMessage(0, { type: "percentage", value: "100" }, 2), null, "percentages are capped at 100 elsewhere");
  assert.throws(() => priceDocumentLines([{ baseMinor: 100, rateBasisPoints: 500, selfAssessed: false, groupKey: "s" }], { amountsIncludeTax: false, calculationVersion: 2, discount: { type: "fixed", value: "1.01" }, minorUnit: 2 }), FieldInputError);

  // The form check: same rule from the typed values, before anything is sent.
  const values = (discount: string, lines = [{ unitPrice: "500.00", quantity: "1", discountType: "none", discountValue: "0" }]) => ({ documentDiscountType: "fixed", documentDiscountValue: discount, lines });
  assert.match(documentDiscountError(values("500.01"), 2)!, /\(500\.00\)/);
  assert.equal(documentDiscountError(values("500"), 2), null);
  assert.equal(documentDiscountError(values("450.01", [{ unitPrice: "250", quantity: "2", discountType: "percentage", discountValue: "10" }]), 2)?.includes("450.00"), true);
  assert.equal(documentDiscountError({ documentDiscountType: "none", documentDiscountValue: "", lines: [] }, 2), null);
  assert.ok(documentDiscountError(values("1", []), 2), "a fixed discount on an empty document is refused too");
});

test("an older reverse-charge code saved as 'both' stays on its sales line when editing, marked, and the save names the line", () => {
  const now = new Date().toISOString();
  sqlite.prepare(`INSERT INTO tax_codes (id, name, rate_basis_points, sales_tax_account_id, purchase_tax_account_id, direction, vat_category, is_recoverable, is_active, created_at, updated_at)
    VALUES ('tax-legacy-rc-prefill', 'Legacy RC 5%', 500, 'acct-vat-payable-2100', 'acct-input-vat-2110', 'both', 'reverse_charge', 1, 1, ?, ?)`).run(now, now);
  // A draft saved before the rule (written directly, as an old version would have).
  const invoiceId = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", supplyEmirate: "dubai", lines: [{ ...tradeLines(VAT5)[2], salesAccountId: SALES }, { ...tradeLines(VAT5)[2], salesAccountId: SALES }] } as never, "draft");
  sqlite.prepare("UPDATE sales_invoice_lines SET tax_code_id = 'tax-legacy-rc-prefill' WHERE invoice_id = ? AND position = 1").run(invoiceId);
  const record = invoices.getInvoice(businessId, userId, invoiceId)!;

  const options = salesTaxCodesForEdit(getActiveTaxCodes(businessId, userId), record.lines.map((line) => line.taxCodeId));
  const legacy = options.find((code) => code.id === "tax-legacy-rc-prefill");
  assert.ok(legacy, "the line's own code is offered");
  assert.equal(legacy!.name, `Legacy RC 5%${PURCHASES_ONLY_TAX_CODE_SUFFIX}`);
  assert.equal(legacy!.rateBasisPoints, 500, "so the form total keeps its VAT");
  // Not offered on a document that does not carry it, and purchase-only codes stay out.
  assert.equal(salesTaxCodesForEdit(getActiveTaxCodes(businessId, userId), [VAT5]).some((code) => code.id === "tax-legacy-rc-prefill"), false);
  assert.equal(options.some((code) => code.id === PVAT5), false);

  let caught: unknown;
  try {
    invoices.updateInvoice(businessId, userId, invoiceId, {
      customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", supplyEmirate: "dubai",
      lines: record.lines.map((line) => ({ description: line.description, quantity: "1", unitPrice: "50.00", salesAccountId: SALES, taxCodeId: line.taxCodeId })),
    } as never, "draft");
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof FieldInputError);
  assert.equal((caught as InstanceType<typeof FieldInputError>).field, "lines.1.taxCodeId");
  assert.match((caught as Error).message, /^Line 2: Legacy RC 5% can only be used on purchases/);
  assert.match((caught as Error).message, /for purchases only/);
});

test("delivery note edit lists posted invoices, keeping the note's own invoice if it was voided since", () => {
  const draft = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...tradeLines(VAT5)[2], salesAccountId: SALES }] } as never, "draft");
  const voided = invoices.createInvoice(businessId, userId, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...tradeLines(VAT5)[2], salesAccountId: SALES }] } as never, "post");
  invoices.voidInvoice(businessId, userId, voided);
  const plain = invoices.listPostedInvoicesKeeping(businessId, userId, null);
  assert.equal(plain.some((row) => row.id === draft || row.id === voided), false);
  assert.ok(plain.length > 0);
  const keeping = invoices.listPostedInvoicesKeeping(businessId, userId, voided);
  assert.equal(keeping.filter((row) => row.id === voided).length, 1);
  assert.deepEqual(Object.keys(keeping[keeping.length - 1]).sort(), ["customerId", "id", "invoiceNumber"]);
});

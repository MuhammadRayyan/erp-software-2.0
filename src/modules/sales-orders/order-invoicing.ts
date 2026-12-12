import "server-only";

import type Database from "better-sqlite3";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToDecimalString } from "@/core/format";
import { documentDiscountInputOf, normalizeDocumentDiscount } from "@/modules/accounting/calculations/document-pricing";
import { pricedLinesToInput, type StoredPricedLine } from "@/modules/documents/engine/document-prefill";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import {
  computeOrderInvoicing,
  parsePositiveNumber,
  planOrderInvoice,
  type InvoiceForOrder,
  type OrderInvoiceMode,
  type OrderInvoicing,
  type OrderLineForInvoicing,
} from "./order-invoicing-math";

type Sqlite = Database.Database;

type OrderHeaderRow = {
  id: string;
  document_status: string;
  completed_by_invoicing: number;
  currency_code: string;
  subtotal_minor: number;
  base_subtotal_minor: number;
  amounts_include_tax: number;
  document_discount_type: string | null;
  document_discount_value: string | null;
};

type OrderLineRow = {
  id: string;
  quantity_micros: number;
  unit_price_minor: number;
  net_amount_minor: number;
  document_discount_net_minor: number;
  discount_type: string | null;
  discount_value: string | null;
};

/** An amount typed in a field ("50", "50.00") as minor units; 0 when it is not a positive amount. */
function fixedAmountMinor(value: string | null | undefined, minorUnit: number) {
  const number = Number(String(value ?? "").trim());
  return Number.isFinite(number) && number > 0 ? Math.round(number * 10 ** minorUnit) : 0;
}

/**
 * The order's live invoices: not void, and not replaced by a re-issue that is
 * itself live (a credit-noted invoice and its replacement would count twice).
 */
function liveOrderInvoices(sqlite: Sqlite, order: OrderHeaderRow): InvoiceForOrder[] {
  const invoices = sqlite.prepare(`SELECT si.id, si.currency_code, si.subtotal_minor, si.base_subtotal_minor
    FROM sales_invoices si
    WHERE si.sales_order_id = ? AND si.document_status <> 'void'
      AND NOT EXISTS (SELECT 1 FROM sales_invoices r WHERE r.replaces_invoice_id = si.id AND r.document_status <> 'void' AND r.sales_order_id = si.sales_order_id)
    ORDER BY si.invoice_date, si.created_at`).all(order.id) as { id: string; currency_code: string; subtotal_minor: number; base_subtotal_minor: number }[];
  if (invoices.length === 0) return [];
  const lines = sqlite.prepare(`SELECT sil.invoice_id, sil.sales_order_line_id, sil.quantity_micros, sil.net_amount_minor + sil.document_discount_net_minor AS value_minor
    FROM sales_invoice_lines sil INNER JOIN sales_invoices si ON si.id = sil.invoice_id
    WHERE si.sales_order_id = ? AND si.document_status <> 'void'`).all(order.id) as { invoice_id: string; sales_order_line_id: string | null; quantity_micros: number; value_minor: number }[];
  const linesByInvoice = new Map<string, InvoiceForOrder["lines"]>();
  for (const line of lines) {
    const list = linesByInvoice.get(line.invoice_id) ?? [];
    list.push({ orderLineId: line.sales_order_line_id, quantityMicros: line.quantity_micros, valueMinor: line.value_minor });
    linesByInvoice.set(line.invoice_id, list);
  }
  // An invoice in another currency counts at its base value, at the order's rate.
  const toOrderCurrency = (invoice: (typeof invoices)[number]) => invoice.currency_code === order.currency_code
    ? invoice.subtotal_minor
    : order.base_subtotal_minor !== 0 ? Math.round((invoice.base_subtotal_minor * order.subtotal_minor) / order.base_subtotal_minor) : 0;
  return invoices.map((invoice) => ({ id: invoice.id, subtotalMinor: toOrderCurrency(invoice), lines: linesByInvoice.get(invoice.id) ?? [] }));
}

function loadOrder(sqlite: Sqlite, orderId: string) {
  const order = sqlite.prepare(`SELECT id, document_status, completed_by_invoicing, currency_code, subtotal_minor, base_subtotal_minor,
      amounts_include_tax, document_discount_type, document_discount_value
    FROM sales_orders WHERE id = ?`).get(orderId) as OrderHeaderRow | undefined;
  if (!order) return null;
  const minorUnit = documentCurrencyMinorUnit(sqlite, order.currency_code);
  const lines = (sqlite.prepare(`SELECT id, quantity_micros, unit_price_minor, net_amount_minor, document_discount_net_minor, discount_type, discount_value
    FROM sales_order_lines WHERE order_id = ? ORDER BY position`).all(orderId) as OrderLineRow[]).map((line): OrderLineForInvoicing => ({
    id: line.id,
    quantityMicros: line.quantity_micros,
    unitPriceMinor: line.unit_price_minor,
    discountType: line.discount_type === "percentage" || line.discount_type === "fixed" ? line.discount_type : "none",
    discountValue: line.discount_value ?? "0",
    valueMinor: line.net_amount_minor + (line.document_discount_net_minor ?? 0),
    netAmountMinor: line.net_amount_minor,
  }));
  return { order, lines, minorUnit };
}

/** How much of the order its invoices cover; null when the order does not exist. */
export function getOrderInvoicing(sqlite: Sqlite, orderId: string): OrderInvoicing | null {
  const loaded = loadOrder(sqlite, orderId);
  if (!loaded) return null;
  return computeOrderInvoicing({ subtotalMinor: loaded.order.subtotal_minor }, loaded.lines, liveOrderInvoices(sqlite, loaded.order));
}

/**
 * Keeps the order's status in step with its invoices (call inside the
 * transaction that changed them):
 *  - an active order its invoices now cover in full is completed;
 *  - an order completed that way reopens when they no longer cover it;
 *  - any completed order with no live invoice left reopens (as before v75).
 * An order closed by hand while partly invoiced stays closed.
 */
export function syncSalesOrderInvoicing(sqlite: Sqlite, orderId: string | null | undefined) {
  if (!orderId) return;
  const loaded = loadOrder(sqlite, orderId);
  if (!loaded) return;
  const { order } = loaded;
  if (order.document_status !== "active" && order.document_status !== "completed") return;
  const invoices = liveOrderInvoices(sqlite, order);
  const invoicing = computeOrderInvoicing({ subtotalMinor: order.subtotal_minor }, loaded.lines, invoices);
  if (order.document_status === "active" && invoicing.status === "invoiced") {
    sqlite.prepare("UPDATE sales_orders SET document_status = 'completed', completed_by_invoicing = 1 WHERE id = ? AND document_status = 'active'").run(orderId);
  } else if (order.document_status === "completed" && (invoices.length === 0 || (order.completed_by_invoicing && invoicing.status !== "invoiced"))) {
    sqlite.prepare("UPDATE sales_orders SET document_status = 'active', completed_by_invoicing = 0 WHERE id = ? AND document_status = 'completed'").run(orderId);
  }
}

export type OrderInvoiceChoice = { mode: OrderInvoiceMode; value?: string };

type OrderForInvoice = {
  order: { id: string; currencyCode: string };
  lines: readonly (StoredPricedLine & { id: string })[];
};

/**
 * The lines (and discount on the total) of the next invoice for an order, as
 * invoice form input: every line points at its order line. Throws an
 * `OrderInvoicingError` the person can act on (nothing left, bad percentage…).
 */
export function orderInvoiceLinesInput(sqlite: Sqlite, source: OrderForInvoice, choice: OrderInvoiceChoice) {
  const loaded = loadOrder(sqlite, source.order.id);
  if (!loaded) throw new Error("Order not found.");
  const { order, minorUnit } = loaded;
  const invoicing = computeOrderInvoicing({ subtotalMinor: order.subtotal_minor }, loaded.lines, liveOrderInvoices(sqlite, order));
  // The same plain-number rule as the dialog: "40", "12.5", "5,000.00" (not "1e3", "40%" or text).
  const number = parsePositiveNumber(String(choice.value ?? "").slice(0, 40)) ?? Number.NaN;
  const discount = normalizeDocumentDiscount(order.document_discount_type, order.document_discount_value);
  const plan = planOrderInvoice(loaded.lines, invoicing, {
    mode: choice.mode,
    percentage: choice.mode === "percentage" ? number : undefined,
    amountMinor: choice.mode === "amount" ? (Number.isFinite(number) ? Math.round(number * 10 ** minorUnit) : 0) : undefined,
  }, {
    minorUnit,
    amountsIncludeTax: Boolean(order.amounts_include_tax),
    documentDiscount: { type: discount.type, minor: discount.type === "fixed" ? fixedAmountMinor(discount.value, minorUnit) : 0 },
  });
  const planned = new Map(plan.lines.map((line) => [line.orderLineId, line]));
  const inputs = pricedLinesToInput(source.lines, source.order.currencyCode, { minorUnit });
  const lines = source.lines.flatMap((line, index) => {
    const part = planned.get(line.id);
    if (!part) return [];
    return [{
      ...inputs[index],
      quantity: quantityMicrosToInput(part.quantityMicros),
      unitPrice: minorToDecimalString(part.unitPriceMinor, source.order.currencyCode, minorUnit),
      discountValue: inputs[index].discountType === "none" ? inputs[index].discountValue : part.discountValue,
      salesOrderLineId: line.id,
    }];
  });
  const documentDiscount = plan.fixedDocumentDiscountMinor !== null
    ? { documentDiscountType: "fixed" as const, documentDiscountValue: minorToDecimalString(plan.fixedDocumentDiscountMinor, source.order.currencyCode, minorUnit) }
    : documentDiscountInputOf({ documentDiscountType: order.document_discount_type, documentDiscountValue: order.document_discount_value });
  return { lines, ...documentDiscount };
}

/** Invoicing status of each listed order that has invoices (orders without any are not invoiced). */
export function listOrderInvoicingStatuses(sqlite: Sqlite, orderIds: readonly string[]) {
  const statuses = new Map<string, OrderInvoicing["status"]>();
  for (const orderId of orderIds) {
    const invoicing = getOrderInvoicing(sqlite, orderId);
    if (invoicing) statuses.set(orderId, invoicing.status);
  }
  return statuses;
}

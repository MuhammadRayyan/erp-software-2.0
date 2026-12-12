import "server-only";

import type Database from "better-sqlite3";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToDecimalString } from "@/core/format";
import { normalizeDocumentDiscount } from "@/modules/accounting/calculations/document-pricing";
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
  total_minor: number;
  base_subtotal_minor: number;
  amounts_include_tax: number;
  document_discount_type: string | null;
  document_discount_value: string | null;
};

function loadOrder(sqlite: Sqlite, orderId: string) {
  return sqlite.prepare(`SELECT id, document_status, completed_by_invoicing, currency_code, subtotal_minor, total_minor, base_subtotal_minor,
      amounts_include_tax, document_discount_type, document_discount_value
    FROM sales_orders WHERE id = ?`).get(orderId) as OrderHeaderRow | undefined;
}

/**
 * The order's invoices that count: not void, and not replaced by a re-issue
 * that is itself live (a credit-noted invoice and its replacement would count twice).
 */
function orderInvoices(sqlite: Sqlite, order: OrderHeaderRow): InvoiceForOrder[] {
  const rows = sqlite.prepare(`SELECT si.id, si.document_status, si.currency_code, si.subtotal_minor, si.base_subtotal_minor
    FROM sales_invoices si
    WHERE si.sales_order_id = ? AND si.document_status <> 'void'
      AND NOT EXISTS (SELECT 1 FROM sales_invoices r WHERE r.replaces_invoice_id = si.id AND r.document_status <> 'void' AND r.sales_order_id = si.sales_order_id)`)
    .all(order.id) as { id: string; document_status: string; currency_code: string; subtotal_minor: number; base_subtotal_minor: number }[];
  // An invoice in another currency (made before v75) counts at its base value, at the order's rate.
  return rows.map((row) => ({
    id: row.id,
    posted: row.document_status === "posted",
    subtotalMinor: row.currency_code === order.currency_code
      ? row.subtotal_minor
      : order.base_subtotal_minor !== 0 ? Math.round((row.base_subtotal_minor * order.subtotal_minor) / order.base_subtotal_minor) : 0,
  }));
}

/** How much of the order its invoices cover; null when the order does not exist. */
export function getOrderInvoicing(sqlite: Sqlite, orderId: string): OrderInvoicing | null {
  const order = loadOrder(sqlite, orderId);
  return order ? computeOrderInvoicing({ subtotalMinor: order.subtotal_minor }, orderInvoices(sqlite, order)) : null;
}

/** Invoicing status of each listed order (orders without invoices are not invoiced). */
export function listOrderInvoicingStatuses(sqlite: Sqlite, orderIds: readonly string[]) {
  const statuses = new Map<string, OrderInvoicing["status"]>();
  for (const orderId of orderIds) {
    const invoicing = getOrderInvoicing(sqlite, orderId);
    if (invoicing) statuses.set(orderId, invoicing.status);
  }
  return statuses;
}

/**
 * Keeps the order's status in step with its invoices (call inside the
 * transaction that changed them, after any posting):
 *  - an active order its posted invoices now cover is completed;
 *  - an order completed that way reopens when they no longer cover it;
 *  - any completed order with no live invoice left reopens (as before v75).
 * Drafts never complete an order. An order closed by hand stays closed.
 */
export function syncSalesOrderInvoicing(sqlite: Sqlite, orderId: string | null | undefined) {
  if (!orderId) return;
  const order = loadOrder(sqlite, orderId);
  if (!order || (order.document_status !== "active" && order.document_status !== "completed")) return;
  const invoices = orderInvoices(sqlite, order);
  const invoicing = computeOrderInvoicing({ subtotalMinor: order.subtotal_minor }, invoices);
  if (order.document_status === "active" && invoicing.status === "invoiced") {
    sqlite.prepare("UPDATE sales_orders SET document_status = 'completed', completed_by_invoicing = 1 WHERE id = ? AND document_status = 'active'").run(orderId);
  } else if (order.document_status === "completed" && (invoices.length === 0 || (order.completed_by_invoicing && invoicing.status !== "invoiced"))) {
    sqlite.prepare("UPDATE sales_orders SET document_status = 'active', completed_by_invoicing = 0 WHERE id = ? AND document_status = 'completed'").run(orderId);
  }
}

export type OrderInvoiceChoice = { mode: OrderInvoiceMode; value?: string; amountIncludesVat?: boolean };

type OrderForInvoice = {
  order: { id: string; currencyCode: string };
  lines: readonly (StoredPricedLine & { id: string })[];
};

/**
 * The lines (and discount on the total) of the next invoice for an order, as
 * invoice form input. Only a starting point: the invoice's lines can be
 * changed freely, the order counts its total. Throws an `OrderInvoicingError`
 * the person can act on (nothing left, bad percentage…).
 */
export function orderInvoiceLinesInput(sqlite: Sqlite, source: OrderForInvoice, choice: OrderInvoiceChoice) {
  const order = loadOrder(sqlite, source.order.id);
  if (!order) throw new Error("Order not found.");
  const minorUnit = documentCurrencyMinorUnit(sqlite, order.currency_code);
  const invoicing = computeOrderInvoicing({ subtotalMinor: order.subtotal_minor }, orderInvoices(sqlite, order));
  const rates = new Map((sqlite.prepare(`SELECT sol.id, tc.rate_basis_points, tc.vat_category FROM sales_order_lines sol
      INNER JOIN tax_codes tc ON tc.id = sol.tax_code_id WHERE sol.order_id = ?`).all(order.id) as { id: string; rate_basis_points: number; vat_category: string | null }[])
    .map((row) => [row.id, row]));
  const lines: OrderLineForInvoicing[] = source.lines.map((line) => {
    const rate = rates.get(line.id);
    const rateBasisPoints = rate?.rate_basis_points ?? 0;
    return {
      id: line.id,
      quantityMicros: line.quantityMicros,
      unitPriceMinor: line.unitPriceMinor,
      discountType: line.discountType === "percentage" || line.discountType === "fixed" ? line.discountType : "none",
      discountValue: line.discountValue ?? "0",
      rateBasisPoints,
      vatGroupKey: `${rate?.vat_category ?? ""}|${rateBasisPoints}|charged`,
    };
  });
  // The same plain-number rule as the dialog: "40", "12.5", "5,000.00" (not "1e3", "40%" or text).
  const number = parsePositiveNumber(String(choice.value ?? "").slice(0, 40)) ?? Number.NaN;
  const discount = normalizeDocumentDiscount(order.document_discount_type, order.document_discount_value);
  const plan = planOrderInvoice(lines, { subtotalMinor: order.subtotal_minor, totalMinor: order.total_minor }, invoicing, {
    mode: choice.mode,
    percentage: choice.mode === "percentage" ? number : undefined,
    amountMinor: choice.mode === "amount" ? (Number.isFinite(number) ? Math.round(number * 10 ** minorUnit) : 0) : undefined,
    amountIncludesVat: Boolean(choice.amountIncludesVat),
  }, { minorUnit, amountsIncludeTax: Boolean(order.amounts_include_tax), documentDiscount: discount });

  const planned = new Map(plan.lines.map((line) => [line.orderLineId, line]));
  const inputs = pricedLinesToInput(source.lines, source.order.currencyCode, { minorUnit });
  const inputLines = source.lines.flatMap((line, index) => {
    const part = planned.get(line.id);
    if (!part) return [];
    return [{
      ...inputs[index],
      quantity: quantityMicrosToInput(part.quantityMicros),
      unitPrice: minorToDecimalString(part.unitPriceMinor, source.order.currencyCode, minorUnit),
      discountValue: inputs[index].discountType === "none" ? inputs[index].discountValue : part.discountValue,
    }];
  });
  return {
    lines: inputLines,
    documentDiscountType: plan.documentDiscount.type,
    documentDiscountValue: plan.documentDiscount.type === "none" ? "" : plan.documentDiscount.value,
  };
}

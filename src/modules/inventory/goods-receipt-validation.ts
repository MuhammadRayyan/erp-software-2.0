import type Database from "better-sqlite3";

export type GoodsReceiptLineForValidation = {
  itemId: string;
  quantityMicros: number;
  purchaseOrderLineId: string | null;
  purchaseInvoiceLineId: string | null;
};

type GoodsReceiptSourceInput = {
  supplierId: string;
  purchaseOrderId: string | null;
  purchaseInvoiceId: string | null;
  lines: readonly GoodsReceiptLineForValidation[];
};

function sourceLineIds(
  lines: readonly GoodsReceiptLineForValidation[],
  key: "purchaseOrderLineId" | "purchaseInvoiceLineId",
) {
  return new Set(lines.flatMap((line) => (line[key] ? [line[key]] : [])));
}

export function validateGoodsReceiptSources(
  sqlite: Database.Database,
  input: GoodsReceiptSourceInput,
) {
  if (!sqlite.inTransaction) {
    throw new Error("Goods receipt source validation must run inside a database transaction.");
  }

  if (input.purchaseOrderId) {
    const order = sqlite.prepare(`
      SELECT supplier_id, status
      FROM purchase_orders
      WHERE id = ?
    `).get(input.purchaseOrderId) as { supplier_id: string; status: string } | undefined;
    if (!order || order.supplier_id !== input.supplierId) {
      throw new Error("Choose a purchase order for the selected supplier.");
    }
    // A closed order still takes goods (closed when its bills cover it, before everything arrived).
    if (order.status !== "issued" && order.status !== "closed") {
      throw new Error("Only an issued or closed purchase order can be received.");
    }

    // A line for an item not (or no longer) on the order stays unlinked and shows as over-received, as in Manager.
    // No quantity limit: more can be received than ordered (shown on the order as over-received).
    for (const sourceLineId of sourceLineIds(input.lines, "purchaseOrderLineId")) {
      const orderLine = sqlite.prepare(`
        SELECT item_id, purchase_order_id
        FROM purchase_order_lines
        WHERE id = ?
      `).get(sourceLineId) as {
        item_id: string | null;
        purchase_order_id: string;
      } | undefined;
      const items = new Set(
        input.lines
          .filter((line) => line.purchaseOrderLineId === sourceLineId)
          .map((line) => line.itemId),
      );
      if (
        !orderLine
        || orderLine.purchase_order_id !== input.purchaseOrderId
        || items.size !== 1
        || !items.has(orderLine.item_id ?? "")
      ) {
        throw new Error("A goods receipt line does not match the linked purchase order.");
      }
    }
  } else if (input.lines.some((line) => line.purchaseOrderLineId)) {
    throw new Error("Remove purchase order line links or choose the matching purchase order.");
  }

  if (input.purchaseInvoiceId) {
    const invoice = sqlite.prepare(`
      SELECT supplier_id, document_status
      FROM purchase_invoices
      WHERE id = ?
    `).get(input.purchaseInvoiceId) as {
      supplier_id: string;
      document_status: string;
    } | undefined;
    if (!invoice || invoice.supplier_id !== input.supplierId) {
      throw new Error("Choose a purchase invoice for the selected supplier.");
    }
    if (invoice.document_status !== "posted") {
      throw new Error("Only a posted purchase invoice can be received.");
    }

    if (input.lines.some((line) => !line.purchaseInvoiceLineId)) {
      throw new Error("Every goods receipt line must link to a line on the selected purchase invoice.");
    }
    for (const sourceLineId of sourceLineIds(input.lines, "purchaseInvoiceLineId")) {
      const invoiceLine = sqlite.prepare(`
        SELECT item_id, purchase_invoice_id
        FROM purchase_invoice_lines
        WHERE id = ?
      `).get(sourceLineId) as {
        item_id: string | null;
        purchase_invoice_id: string;
      } | undefined;
      const items = new Set(
        input.lines
          .filter((line) => line.purchaseInvoiceLineId === sourceLineId)
          .map((line) => line.itemId),
      );
      if (
        !invoiceLine
        || invoiceLine.purchase_invoice_id !== input.purchaseInvoiceId
        || items.size !== 1
        || !items.has(invoiceLine.item_id ?? "")
      ) {
        throw new Error("A goods receipt line does not match the linked purchase invoice.");
      }
    }
  } else if (input.lines.some((line) => line.purchaseInvoiceLineId)) {
    throw new Error("Remove purchase invoice line links or choose the matching purchase invoice.");
  }
}

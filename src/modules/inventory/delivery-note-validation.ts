import type Database from "better-sqlite3";

export type DeliveryLineForValidation = {
  itemId: string;
  quantityMicros: number;
  salesInvoiceLineId: string | null;
};

export function validateDeliveryNoteSource(
  sqlite: Database.Database,
  input: {
    customerId: string;
    salesInvoiceId: string | null;
    lines: readonly DeliveryLineForValidation[];
  },
) {
  if (!sqlite.inTransaction) {
    throw new Error("Delivery note source validation must run inside a database transaction.");
  }

  if (!input.salesInvoiceId) {
    if (input.lines.some((line) => line.salesInvoiceLineId)) {
      throw new Error("Remove sales invoice line links or choose the matching sales invoice.");
    }
    return;
  }

  const invoice = sqlite.prepare(`
    SELECT customer_id, document_status
    FROM sales_invoices
    WHERE id = ?
  `).get(input.salesInvoiceId) as {
    customer_id: string;
    document_status: string;
  } | undefined;
  if (!invoice || invoice.customer_id !== input.customerId) {
    throw new Error("Choose a sales invoice for the selected customer.");
  }
  if (invoice.document_status !== "posted") {
    throw new Error("Only a posted sales invoice can be delivered.");
  }
  if (input.lines.some((line) => !line.salesInvoiceLineId)) {
    throw new Error("Every delivery note line must link to a line on the selected sales invoice.");
  }

  // No quantity limit: more can be delivered than invoiced (stock on hand is still checked when posting).
  for (const sourceLineId of new Set(input.lines.map((line) => line.salesInvoiceLineId!))) {
    const invoiceLine = sqlite.prepare(`
      SELECT item_id, invoice_id
      FROM sales_invoice_lines
      WHERE id = ?
    `).get(sourceLineId) as {
      item_id: string | null;
      invoice_id: string;
    } | undefined;
    const items = new Set(
      input.lines
        .filter((line) => line.salesInvoiceLineId === sourceLineId)
        .map((line) => line.itemId),
    );
    if (
      !invoiceLine
      || invoiceLine.invoice_id !== input.salesInvoiceId
      || items.size !== 1
      || !items.has(invoiceLine.item_id ?? "")
    ) {
      throw new Error("A delivery note line does not match the linked sales invoice.");
    }
  }
}

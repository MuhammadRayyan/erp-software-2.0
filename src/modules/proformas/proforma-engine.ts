import { statusLabel } from "@/lib/status-label";
import "server-only";

import { shownNumberSql } from "@/lib/document-name";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { supplierPaperNameSql } from "@/modules/documents/record-names";
import type Database from "better-sqlite3";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import type { OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { proformaRequestAmounts, type ProformaRequestMode } from "./proforma-math";

/**
 * Rules shared by sales pro forma invoices and supplier pro formas (v77).
 *
 * A pro forma is just a document (owner rule 2026-12-19): it asks for money
 * before the tax invoice but is never posted and is linked to nothing that
 * counts. No receipt or supplier payment is ever recorded against it (an
 * advance gets a real tax invoice, and the receipt is against that invoice;
 * v83 untagged the receipts and payments that named one), and no project
 * figure, ledger total or report reads it. It is never locked or tied to what
 * comes after it: issued, it stays "sent" until cancelled. Its links are
 * related information only:
 *  - an order or quote it was made for (never counted towards the order's
 *    invoicing, never changes the order's or quote's status; deleting that
 *    draft order or quote just clears the link). What was invoiced on them is
 *    shown when it is copied (`getProformaInvoicing`), and stops nothing;
 *  - the invoice it was last copied to ("copied to", shown on both pages; the
 *    invoice itself belongs to the order, never to the pro forma; voiding or
 *    crediting it changes nothing here, deleting it clears the link).
 */

type Sqlite = Database.Database;

export type ProformaSide = {
  module: "sales" | "purchases";
  entityType: "sales_proforma" | "purchase_proforma";
  /** "pro forma invoice" / "supplier pro forma", in messages. */
  noun: string;
  table: "sales_proformas" | "purchase_proformas";
  lineTable: "sales_proforma_lines" | "purchase_proforma_lines";
  lineParent: "proforma_id";
  party: { table: "customers" | "suppliers"; column: "customer_id" | "supplier_id"; noun: "customer" | "supplier" };
  /** `live`: the statuses in which the order can still be invoiced (a copy then goes through it). */
  order: { table: "sales_orders" | "purchase_orders"; column: "sales_order_id" | "purchase_order_id"; statusColumn: "document_status" | "status"; label: string; live: readonly string[] };
  quote: { table: "sales_quotes" | "purchase_quotes"; column: "sales_quote_id" | "purchase_quote_id"; label: string };
  invoice: { table: "sales_invoices" | "purchase_invoices"; column: "sales_invoice_id" | "purchase_invoice_id"; numberColumn: "invoice_number" | "internal_number"; label: string };
  /** Purchases: reverse-charge lines are self-assessed. */
  selfAssessable: boolean;
};

export const SALES_PROFORMA_SIDE: ProformaSide = {
  module: "sales",
  entityType: "sales_proforma",
  noun: "pro forma invoice",
  table: "sales_proformas",
  lineTable: "sales_proforma_lines",
  lineParent: "proforma_id",
  party: { table: "customers", column: "customer_id", noun: "customer" },
  order: { table: "sales_orders", column: "sales_order_id", statusColumn: "document_status", label: "sales order", live: ["active", "completed"] },
  quote: { table: "sales_quotes", column: "sales_quote_id", label: "sales quote" },
  invoice: { table: "sales_invoices", column: "sales_invoice_id", numberColumn: "invoice_number", label: "invoice" },
  selfAssessable: false,
};

export const PURCHASE_PROFORMA_SIDE: ProformaSide = {
  module: "purchases",
  entityType: "purchase_proforma",
  noun: "supplier pro forma",
  table: "purchase_proformas",
  lineTable: "purchase_proforma_lines",
  lineParent: "proforma_id",
  party: { table: "suppliers", column: "supplier_id", noun: "supplier" },
  order: { table: "purchase_orders", column: "purchase_order_id", statusColumn: "status", label: "purchase order", live: ["issued", "closed"] },
  quote: { table: "purchase_quotes", column: "purchase_quote_id", label: "purchase quote" },
  invoice: { table: "purchase_invoices", column: "purchase_invoice_id", numberColumn: "internal_number", label: "purchase invoice" },
  selfAssessable: true,
};


/**
 * The order and quote a pro forma names must be the same customer's
 * (supplier's) and still live; the order must be in the pro forma's currency.
 * A link it already has is kept even if that document was cancelled since.
 */
export function assertProformaLinks(
  sqlite: Sqlite,
  side: ProformaSide,
  input: { partyId: string; orderId: string; quoteId: string; currencyCode: string | undefined },
  current?: { orderId: string | null; quoteId: string | null },
) {
  if (input.orderId) {
    const order = sqlite.prepare(`SELECT order_number, ${side.party.column} AS party_id, ${side.order.statusColumn} AS status, currency_code FROM ${side.order.table} WHERE id = ?`)
      .get(input.orderId) as { order_number: string; party_id: string; status: string; currency_code: string } | undefined;
    if (!order) throw new Error(`Choose a ${side.order.label}.`);
    if (order.party_id !== input.partyId) throw new Error(`${capitalize(side.order.label)} ${order.order_number} belongs to another ${side.party.noun}.`);
    if (input.orderId !== current?.orderId && isDeadStatus(order.status)) throw new Error(`${capitalize(side.order.label)} ${order.order_number} is ${statusLabel(order.status).toLowerCase()}.`);
    if (input.currencyCode && order.currency_code !== input.currencyCode) throw new Error(`${capitalize(side.order.label)} ${order.order_number} is in ${order.currency_code}: use the same currency.`);
  }
  if (input.quoteId) {
    const quote = sqlite.prepare(`SELECT quote_number, ${side.party.column} AS party_id, document_status AS status FROM ${side.quote.table} WHERE id = ?`)
      .get(input.quoteId) as { quote_number: string; party_id: string; status: string } | undefined;
    if (!quote) throw new Error(`Choose a ${side.quote.label}.`);
    if (quote.party_id !== input.partyId) throw new Error(`${capitalize(side.quote.label)} ${quote.quote_number} belongs to another ${side.party.noun}.`);
    if (input.quoteId !== current?.quoteId && isDeadStatus(quote.status)) throw new Error(`${capitalize(side.quote.label)} ${quote.quote_number} is ${statusLabel(quote.status).toLowerCase()}.`);
  }
}

/** The order and quote a saved pro forma names now (a link it already has is kept even if since cancelled). */
export function currentProformaLinks(sqlite: Sqlite, side: ProformaSide, proformaId: string | undefined) {
  if (!proformaId) return undefined;
  return sqlite.prepare(`SELECT ${side.order.column} AS orderId, ${side.quote.column} AS quoteId FROM ${side.table} WHERE id = ?`).get(proformaId) as
    { orderId: string | null; quoteId: string | null } | undefined;
}

/** The request columns of a pro forma's header, from its form input (the amounts are worked out after the save). */
export function proformaRequestHeader(data: Record<string, unknown>) {
  return {
    request_mode: (data.requestMode as string) || "full",
    request_value: data.requestMode === "full" ? "" : String(data.requestValue ?? "").trim(),
    request_includes_vat: data.requestMode === "amount" && data.requestIncludesVat ? 1 : 0,
    show_full_value: data.showFullValue === false ? 0 : 1,
  };
}

/** Cancelled, or replaced by a revision. */
export const isDeadStatus = (status: string) => status === "cancelled" || status === "superseded";

/** Whether the order a pro forma names can still be invoiced (the copy then goes through it). */
export function isLiveOrderStatus(side: ProformaSide, status: string | null | undefined) {
  return Boolean(status && side.order.live.includes(status));
}

/**
 * What the invoice window starts on: what the pro forma asks for, or the rest
 * once it was invoiced itself (`copied`) or less than it asks for is left.
 */
export function proformaStartChoice(choice: OrderInvoiceChoice, requestSubtotalMinor: number, invoiced: { copied: boolean; remainingMinor: number }): OrderInvoiceChoice {
  return invoiced.copied || requestSubtotalMinor > invoiced.remainingMinor ? { mode: "remaining" } : choice;
}

/** Works out and stores what the pro forma asks for (inside its save, after its lines and totals are written). */
export function storeProformaRequest(sqlite: Sqlite, side: ProformaSide, proformaId: string) {
  const row = sqlite.prepare(`SELECT subtotal_minor, total_minor, currency_code, request_mode, request_value, request_includes_vat FROM ${side.table} WHERE id = ?`)
    .get(proformaId) as { subtotal_minor: number; total_minor: number; currency_code: string; request_mode: ProformaRequestMode; request_value: string; request_includes_vat: number } | undefined;
  if (!row) return;
  const amounts = proformaRequestAmounts(
    { subtotalMinor: row.subtotal_minor, totalMinor: row.total_minor },
    { mode: row.request_mode, value: row.request_value, includesVat: Boolean(row.request_includes_vat) },
    documentCurrencyMinorUnit(sqlite, row.currency_code),
  );
  sqlite.prepare(`UPDATE ${side.table} SET request_subtotal_minor = ?, request_tax_minor = ?, request_total_minor = ? WHERE id = ?`)
    .run(amounts.subtotalMinor, amounts.taxMinor, amounts.totalMinor, proformaId);
}

export type ProformaLinks = {
  order: { id: string; number: string; status: string } | null;
  quote: { id: string; number: string; status: string } | null;
  invoice: { id: string; number: string; status: string } | null;
};

export function proformaLinks(sqlite: Sqlite, side: ProformaSide, header: { orderId: string | null; quoteId: string | null; invoiceId: string | null }): ProformaLinks {
  const order = header.orderId
    ? (sqlite.prepare(`SELECT id, order_number AS number, ${side.order.statusColumn} AS status FROM ${side.order.table} WHERE id = ?`).get(header.orderId) as ProformaLinks["order"] | undefined) ?? null
    : null;
  const quote = header.quoteId
    ? (sqlite.prepare(`SELECT id, ${side.quote.table === "purchase_quotes" ? supplierPaperNameSql("purchase_quotes", "quote_number") : "quote_number"} AS number, document_status AS status FROM ${side.quote.table} WHERE id = ?`).get(header.quoteId) as ProformaLinks["quote"] | undefined) ?? null
    : null;
  const invoice = header.invoiceId
    ? (sqlite.prepare(`SELECT id, ${side.invoice.table === "purchase_invoices" ? purchaseDocumentNameSql("purchase_invoices") : shownNumberSql("invoice_number")} AS number, document_status AS status FROM ${side.invoice.table} WHERE id = ?`).get(header.invoiceId) as ProformaLinks["invoice"] | undefined) ?? null
    : null;
  return { order, quote, invoice };
}

/** Pro formas made for an order or a quote, or copied to an invoice (shown there for reference), oldest first. */
export function listProformasFor(sqlite: Sqlite, side: ProformaSide, link: "order" | "quote" | "invoice", documentId: string) {
  const column = side[link].column;
  return sqlite.prepare(`SELECT id, ${side.table === "purchase_proformas" ? supplierPaperNameSql("purchase_proformas", "proforma_number") : "proforma_number"} AS proforma_number, proforma_date, document_status, request_mode, request_value, request_total_minor, total_minor, currency_code
      FROM ${side.table} WHERE ${column} = ? AND document_status <> 'cancelled' ORDER BY proforma_date, created_at`).all(documentId) as {
    id: string; proforma_number: string; proforma_date: string; document_status: string; request_mode: ProformaRequestMode; request_value: string;
    request_total_minor: number; total_minor: number; currency_code: string;
  }[];
}

/**
 * After a save: a pro forma moved to another customer (supplier) no longer
 * names the invoice it was copied to, which is still the first party's.
 */
export function forgetInvoiceOfAnotherParty(sqlite: Sqlite, side: ProformaSide, proformaId: string) {
  sqlite.prepare(`UPDATE ${side.table} SET ${side.invoice.column} = NULL
      WHERE id = ? AND ${side.invoice.column} IS NOT NULL
        AND ${side.party.column} IS NOT (SELECT i.${side.party.column} FROM ${side.invoice.table} i WHERE i.id = ${side.table}.${side.invoice.column})`).run(proformaId);
}

/**
 * A pro forma was copied to an invoice: it remembers that invoice ("copied
 * to", the last copy wins) and nothing else changes; it stays issued. Each
 * invoice remembers the pro forma, so that its parts are counted together.
 */
export function linkProformaToInvoice(sqlite: Sqlite, side: ProformaSide, proformaId: string, invoiceId: string) {
  sqlite.prepare(`UPDATE ${side.table} SET ${side.invoice.column} = ?, updated_at = ? WHERE id = ?`).run(invoiceId, new Date().toISOString(), proformaId);
  sqlite.prepare(`UPDATE ${side.invoice.table} SET ${side.table === "sales_proformas" ? "sales_proforma_id" : "purchase_proforma_id"} = ? WHERE id = ?`).run(proformaId, invoiceId);
}

/** An invoice is deleted: the pro formas copied to it forget it (they are otherwise untouched). */
export function unlinkProformasOfInvoice(sqlite: Sqlite, side: ProformaSide, invoiceId: string) {
  sqlite.prepare(`UPDATE ${side.table} SET ${side.invoice.column} = NULL, updated_at = ? WHERE ${side.invoice.column} = ?`)
    .run(new Date().toISOString(), invoiceId);
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

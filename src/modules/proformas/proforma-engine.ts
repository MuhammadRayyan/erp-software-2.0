import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { logDocumentActivity } from "@/modules/documents/engine/document-sql";
import { proformaRequestAmounts, type ProformaRequestMode } from "./proforma-math";

/**
 * Rules shared by sales pro forma invoices and supplier pro formas (v77).
 *
 * A pro forma asks for money before the tax invoice. It is never posted and
 * changes nothing in the accounts. Its links are for reference only:
 *  - an order or quote it was made for (never counted towards the order's
 *    invoicing, never changes the order's or quote's status);
 *  - the invoice it was copied to (it is then "invoiced"; voiding or deleting
 *    that invoice opens it again);
 *  - the receipts (supplier payments) that name it: ordinary advances, applied
 *    to the invoice later like any other credit.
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
  payment: { table: "receipts" | "supplier_payments"; column: "sales_proforma_id" | "purchase_proforma_id"; numberColumn: "receipt_number" | "payment_number" };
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
  payment: { table: "receipts", column: "sales_proforma_id", numberColumn: "receipt_number" },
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
  payment: { table: "supplier_payments", column: "purchase_proforma_id", numberColumn: "payment_number" },
  selfAssessable: true,
};

const DEAD = ["cancelled", "superseded"];

/**
 * Deleting a pro forma (draft or cancelled): a live receipt (supplier
 * payment) recorded against it keeps it; a void one just lets go of it.
 */
export function proformaDeleteRules(side: ProformaSide) {
  const { table, column, numberColumn } = side.payment;
  const label = side.module === "sales" ? "receipt" : "payment";
  return {
    referencedBy(sqlite: Sqlite, proformaId: string) {
      const live = sqlite.prepare(`SELECT ${numberColumn} AS number FROM ${table} WHERE ${column} = ? AND document_status <> 'void' LIMIT 1`).get(proformaId) as { number: string } | undefined;
      return live ? `${label} ${live.number}` : null;
    },
    detachOnDelete(sqlite: Sqlite, proformaId: string) {
      sqlite.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(proformaId);
    },
  };
}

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
    if (input.orderId !== current?.orderId && DEAD.includes(order.status)) throw new Error(`${capitalize(side.order.label)} ${order.order_number} is ${order.status}.`);
    if (input.currencyCode && order.currency_code !== input.currencyCode) throw new Error(`${capitalize(side.order.label)} ${order.order_number} is in ${order.currency_code}: use the same currency.`);
  }
  if (input.quoteId) {
    const quote = sqlite.prepare(`SELECT quote_number, ${side.party.column} AS party_id, document_status AS status FROM ${side.quote.table} WHERE id = ?`)
      .get(input.quoteId) as { quote_number: string; party_id: string; status: string } | undefined;
    if (!quote) throw new Error(`Choose a ${side.quote.label}.`);
    if (quote.party_id !== input.partyId) throw new Error(`${capitalize(side.quote.label)} ${quote.quote_number} belongs to another ${side.party.noun}.`);
    if (input.quoteId !== current?.quoteId && DEAD.includes(quote.status)) throw new Error(`${capitalize(side.quote.label)} ${quote.quote_number} is ${quote.status}.`);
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

/** Whether the order a pro forma names can still be invoiced (the copy then goes through it). */
export function isLiveOrderStatus(side: ProformaSide, status: string | null | undefined) {
  return Boolean(status && side.order.live.includes(status));
}

/** The invoice dialog's amounts for a pro forma with no live order: its own value, nothing invoiced yet. */
export function proformaOwnAmounts(proforma: { subtotalMinor: number; totalMinor: number }) {
  // VAT is what it adds to its net (a supplier's reverse-charge VAT is self-assessed, not on the bill).
  const full = { net: proforma.subtotalMinor, vat: proforma.totalMinor - proforma.subtotalMinor, total: proforma.totalMinor };
  const none = { net: 0, vat: 0, total: 0 };
  return { ordered: full, invoiced: none, inDraft: none, remaining: full };
}

/** An invoiced pro forma without a live invoice (marked by hand, or its invoice voided) is open again. */
export function reopenProforma(businessId: string, userId: string, side: ProformaSide, proformaId: string) {
  assertMutationPermission(businessId, userId, side.module, "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare(`SELECT p.proforma_number, p.document_status, i.${side.invoice.numberColumn} AS invoice_number, i.document_status AS invoice_status
    FROM ${side.table} p LEFT JOIN ${side.invoice.table} i ON i.id = p.${side.invoice.column} WHERE p.id = ?`).get(proformaId) as
    { proforma_number: string; document_status: string; invoice_number: string | null; invoice_status: string | null } | undefined;
  if (!row) throw new Error(`${capitalize(side.noun)} not found.`);
  if (row.document_status !== "invoiced") throw new Error(`Only an invoiced ${side.noun} can be reopened.`);
  if (row.invoice_number && row.invoice_status !== "void") throw new Error(`It was copied to ${side.invoice.label} ${row.invoice_number}: void or delete that invoice to reopen it.`);
  sqlite.prepare(`UPDATE ${side.table} SET document_status = 'sent', ${side.invoice.column} = NULL, updated_at = ? WHERE id = ?`).run(new Date().toISOString(), proformaId);
  logDocumentActivity(businessId, "reopen", { userId, action: "updated", entityType: side.entityType, entityId: proformaId, entityNumber: row.proforma_number, summary: `Reopened ${side.noun} ${row.proforma_number}`, sqlite });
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
  /** Receipts (supplier payments) that name the pro forma, oldest first. */
  payments: { id: string; number: string; date: string; status: string; amountMinor: number; currencyCode: string }[];
  /** Posted payments in the pro forma's currency. */
  paidMinor: number;
};

export function proformaLinks(sqlite: Sqlite, side: ProformaSide, header: { id: string; orderId: string | null; quoteId: string | null; invoiceId: string | null; currencyCode: string }): ProformaLinks {
  const order = header.orderId
    ? (sqlite.prepare(`SELECT id, order_number AS number, ${side.order.statusColumn} AS status FROM ${side.order.table} WHERE id = ?`).get(header.orderId) as ProformaLinks["order"] | undefined) ?? null
    : null;
  const quote = header.quoteId
    ? (sqlite.prepare(`SELECT id, quote_number AS number, document_status AS status FROM ${side.quote.table} WHERE id = ?`).get(header.quoteId) as ProformaLinks["quote"] | undefined) ?? null
    : null;
  const invoice = header.invoiceId
    ? (sqlite.prepare(`SELECT id, ${side.invoice.numberColumn} AS number, document_status AS status FROM ${side.invoice.table} WHERE id = ?`).get(header.invoiceId) as ProformaLinks["invoice"] | undefined) ?? null
    : null;
  const payments = (sqlite.prepare(`SELECT id, ${side.payment.numberColumn} AS number, date, document_status AS status, amount_minor AS amountMinor, currency_code AS currencyCode
      FROM ${side.payment.table} WHERE ${side.payment.column} = ? AND document_status <> 'void' ORDER BY date, created_at`).all(header.id)) as ProformaLinks["payments"];
  const paidMinor = payments.filter((payment) => payment.status === "posted" && payment.currencyCode === header.currencyCode).reduce((sum, payment) => sum + payment.amountMinor, 0);
  return { order, quote, invoice, payments, paidMinor };
}

/** Pro formas made for an order or a quote (shown there for reference), oldest first. */
export function listProformasFor(sqlite: Sqlite, side: ProformaSide, link: "order" | "quote", documentId: string) {
  const column = link === "order" ? side.order.column : side.quote.column;
  return sqlite.prepare(`SELECT id, proforma_number, proforma_date, document_status, request_mode, request_value, request_total_minor, total_minor, currency_code
      FROM ${side.table} WHERE ${column} = ? AND document_status <> 'cancelled' ORDER BY proforma_date, created_at`).all(documentId) as {
    id: string; proforma_number: string; proforma_date: string; document_status: string; request_mode: ProformaRequestMode; request_value: string;
    request_total_minor: number; total_minor: number; currency_code: string;
  }[];
}

/**
 * The pro formas an invoice was copied from are invoiced. With `wholeOrder`
 * (the invoice is for the rest of the order), the order's other open pro
 * formas are covered by it too.
 */
export function markProformasInvoiced(sqlite: Sqlite, side: ProformaSide, proformaId: string, invoiceId: string, wholeOrder: boolean) {
  const now = new Date().toISOString();
  sqlite.prepare(`UPDATE ${side.table} SET document_status = 'invoiced', ${side.invoice.column} = ?, updated_at = ? WHERE id = ? AND document_status = 'sent'`).run(invoiceId, now, proformaId);
  if (!wholeOrder) return;
  const orderId = (sqlite.prepare(`SELECT ${side.order.column} AS order_id FROM ${side.table} WHERE id = ?`).get(proformaId) as { order_id: string | null } | undefined)?.order_id;
  if (orderId) {
    sqlite.prepare(`UPDATE ${side.table} SET document_status = 'invoiced', ${side.invoice.column} = ?, updated_at = ? WHERE ${side.order.column} = ? AND document_status = 'sent'`).run(invoiceId, now, orderId);
  }
}

/**
 * An invoice is credited in full (open: the pro formas copied to it are open
 * again, keeping the link) or that credit note is voided (closed: they are
 * invoiced again).
 */
export function setProformasOfCreditedInvoice(sqlite: Sqlite, side: ProformaSide, invoiceId: string, open: boolean) {
  const [from, to] = open ? ["invoiced", "sent"] : ["sent", "invoiced"];
  sqlite.prepare(`UPDATE ${side.table} SET document_status = ?, updated_at = ? WHERE ${side.invoice.column} = ? AND document_status = ?`)
    .run(to, new Date().toISOString(), invoiceId, from);
}

/** An invoice is voided or deleted: the pro formas copied to it are open again. */
export function releaseProformasOfInvoice(sqlite: Sqlite, side: ProformaSide, invoiceId: string) {
  sqlite.prepare(`UPDATE ${side.table} SET document_status = 'sent', ${side.invoice.column} = NULL, updated_at = ? WHERE ${side.invoice.column} = ?`)
    .run(new Date().toISOString(), invoiceId);
}

/**
 * A receipt (supplier payment) recorded against a pro forma names it, when it
 * is the same party's and in the same currency; otherwise it is left plain.
 */
export function tagPaymentWithProforma(sqlite: Sqlite, side: ProformaSide, paymentId: string, proformaId: unknown) {
  if (typeof proformaId !== "string" || !proformaId) return;
  const ok = sqlite.prepare(`SELECT 1 FROM ${side.table} p INNER JOIN ${side.payment.table} pay ON pay.id = ?
      WHERE p.id = ? AND p.${side.party.column} = pay.${side.party.column} AND p.currency_code = pay.currency_code AND p.document_status IN ('sent', 'invoiced')`).get(paymentId, proformaId);
  if (!ok) throw new Error("That pro forma is not this party's, is in another currency, or is not issued.");
  sqlite.prepare(`UPDATE ${side.payment.table} SET ${side.payment.column} = ? WHERE id = ?`).run(proformaId, paymentId);
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

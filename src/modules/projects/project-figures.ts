import type Database from "better-sqlite3";
import { allocateByLargestRemainder } from "@/modules/accounting/calculations/category-vat";
import { roundMinorRatio } from "@/modules/accounting/calculations/money";
import { convertToBase } from "@/modules/currency/conversion";
import { getOrderInvoicing, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";

/**
 * A project's share of the invoices (sales) or bills (purchases) it appears on.
 *
 * An invoice can carry several projects, one per line. Each project gets a
 * share of the invoice equal to its lines' gross over the invoice's gross;
 * lines without a project form their own share that no project gets. What
 * was credited (credit or debit notes), settled (receipts or payments) and
 * is still open on the invoice is split by those shares with largest
 * remainder, in a fixed order, so the projects on one invoice always add up
 * to the invoice exactly, whichever project is looked at.
 *
 * Everything is in base currency (the invoice's base total and the base
 * carrying amounts the settlements released), as AR/AP ageing uses.
 *
 * Also here: what is left to invoice (bill) on a project's orders, and the
 * advances received against its pro formas.
 */

type Sqlite = Database.Database;

export type ProjectInvoiceShare = {
  invoiceId: string;
  invoiceNumber: string;
  partyId: string;
  /** The project's share of the invoice's base total (VAT included): credited + settled + open. */
  baseMinor: number;
  /** Receipts (sales) or supplier payments (purchases). */
  settledMinor: number;
  /** Credit notes (sales) or debit notes (purchases) allocated to the invoice. */
  creditedMinor: number;
  /** What is still owed on the invoice. */
  openMinor: number;
};

export type ProjectSettlementRow = {
  id: string;
  number: string;
  date: string;
  invoice_id: string;
  invoice_number: string;
  /** The project's share of what this receipt (payment) settled on the invoice. */
  allocated_minor: number;
};

export type ProjectInvoiceFigures = {
  invoices: ProjectInvoiceShare[];
  settlements: ProjectSettlementRow[];
};

/** Table and column names are code constants, never user input. */
const SIDES = {
  sales: {
    invoices: "sales_invoices", lines: "sales_invoice_lines", lineParent: "invoice_id",
    number: "invoice_number", party: "customer_id",
    settlements: "receipt_allocations", settlementParent: "receipt_id", settlementInvoice: "sales_invoice_id",
    settlementDocuments: "receipts", settlementNumber: "receipt_number",
    credits: "sales_credit_note_allocations", creditParent: "credit_note_id", creditInvoice: "sales_invoice_id",
    creditDocuments: "sales_credit_notes",
  },
  purchases: {
    invoices: "purchase_invoices", lines: "purchase_invoice_lines", lineParent: "purchase_invoice_id",
    number: "internal_number", party: "supplier_id",
    settlements: "supplier_payment_allocations", settlementParent: "payment_id", settlementInvoice: "purchase_invoice_id",
    settlementDocuments: "supplier_payments", settlementNumber: "payment_number",
    credits: "debit_note_allocations", creditParent: "debit_note_id", creditInvoice: "purchase_invoice_id",
    creditDocuments: "debit_notes",
  },
} as const;

export type ProjectInvoiceSide = keyof typeof SIDES;

/**
 * Splits `total` over `weights` pro rata; the shares add up to `total`
 * exactly. Largest remainder when no weight is negative; otherwise each share
 * is rounded and the difference goes to the largest weight. With no positive
 * weight in total, the largest weight takes it all.
 */
export function prorateMinor(total: number, weights: readonly number[]): number[] {
  if (weights.length === 0) return [];
  if (total === 0) return weights.map(() => 0);
  if (total < 0) return prorateMinor(-total, weights).map((share) => -share);
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const largest = weights.reduce((best, weight, index) => (weight > weights[best] ? index : best), 0);
  if (sum <= 0) return weights.map((_, index) => (index === largest ? total : 0));
  if (weights.every((weight) => weight >= 0)) {
    return allocateByLargestRemainder(total, weights.map((weight) => BigInt(weight) * BigInt(total)), BigInt(sum));
  }
  const shares = weights.map((weight) => roundMinorRatio(BigInt(weight) * BigInt(total), BigInt(sum)));
  shares[largest] += total - shares.reduce((acc, share) => acc + share, 0);
  return shares;
}

export function projectInvoiceFigures(sqlite: Sqlite, projectId: string, side: ProjectInvoiceSide): ProjectInvoiceFigures {
  const s = SIDES[side];
  const touched = `touched AS (
    SELECT DISTINCT d.id FROM ${s.invoices} d
    INNER JOIN ${s.lines} l ON l.${s.lineParent} = d.id
    WHERE d.document_status = 'posted' AND COALESCE(l.project_id, d.project_id) = @projectId
  )`;
  // One row per invoice and project share, in a fixed order (unassigned first).
  const buckets = sqlite.prepare(`
    WITH ${touched}
    SELECT d.id, d.${s.number} AS number, d.${s.party} AS party_id, d.base_total_minor,
      COALESCE(l.project_id, d.project_id) AS project_id,
      SUM(l.gross_amount_minor) AS gross_minor
    FROM touched t
    INNER JOIN ${s.invoices} d ON d.id = t.id
    INNER JOIN ${s.lines} l ON l.${s.lineParent} = d.id
    GROUP BY d.id, COALESCE(l.project_id, d.project_id)
    ORDER BY d.id, project_id
  `).all({ projectId }) as {
    id: string; number: string; party_id: string; base_total_minor: number; project_id: string | null; gross_minor: number;
  }[];
  if (!buckets.length) return { invoices: [], settlements: [] };

  // Oldest first, so each receipt's share can be worked out from the running total.
  const settlementRows = sqlite.prepare(`
    WITH ${touched}
    SELECT a.${s.settlementInvoice} AS invoice_id, sd.id, sd.${s.settlementNumber} AS number, sd.date,
      a.base_carrying_amount_released AS base_minor
    FROM ${s.settlements} a
    INNER JOIN ${s.settlementDocuments} sd ON sd.id = a.${s.settlementParent} AND sd.document_status = 'posted'
    WHERE a.${s.settlementInvoice} IN (SELECT id FROM touched)
    ORDER BY sd.date, sd.created_at, sd.id DESC
  `).all({ projectId }) as { invoice_id: string; id: string; number: string; date: string; base_minor: number }[];

  const creditRows = sqlite.prepare(`
    WITH ${touched}
    SELECT a.${s.creditInvoice} AS invoice_id, COALESCE(SUM(a.base_carrying_amount_released), 0) AS base_minor
    FROM ${s.credits} a
    INNER JOIN ${s.creditDocuments} cd ON cd.id = a.${s.creditParent} AND cd.document_status = 'posted'
    WHERE a.${s.creditInvoice} IN (SELECT id FROM touched)
    GROUP BY a.${s.creditInvoice}
  `).all({ projectId }) as { invoice_id: string; base_minor: number }[];

  type Invoice = { number: string; partyId: string; baseTotalMinor: number; weights: number[]; index: number };
  const invoices = new Map<string, Invoice>();
  for (const row of buckets) {
    let invoice = invoices.get(row.id);
    if (!invoice) {
      invoice = { number: row.number, partyId: row.party_id, baseTotalMinor: Number(row.base_total_minor), weights: [], index: -1 };
      invoices.set(row.id, invoice);
    }
    if (row.project_id === projectId) invoice.index = invoice.weights.length;
    invoice.weights.push(Number(row.gross_minor));
  }
  const share = (invoice: Invoice, amount: number) => prorateMinor(amount, invoice.weights)[invoice.index] ?? 0;

  const creditTotals = new Map(creditRows.map((row) => [row.invoice_id, Number(row.base_minor)]));
  const settledTotals = new Map<string, number>();
  for (const row of settlementRows) settledTotals.set(row.invoice_id, (settledTotals.get(row.invoice_id) ?? 0) + Number(row.base_minor));

  // The invoice's base total is split into credited, settled and open, and each part is
  // shared out on its own, so a project's row always adds up (credited + settled + open =
  // its share of the invoice) and the projects add up to each part of the invoice. Credits
  // and settlements above the invoice (none in practice) are customer credit, not the project's.
  const parts = new Map<string, { credited: number; settled: number; open: number }>();
  for (const [invoiceId, invoice] of invoices) {
    const room = Math.max(0, invoice.baseTotalMinor);
    const credited = Math.min(Math.max(0, creditTotals.get(invoiceId) ?? 0), room);
    const settled = Math.min(Math.max(0, settledTotals.get(invoiceId) ?? 0), room - credited);
    parts.set(invoiceId, { credited, settled, open: invoice.baseTotalMinor - credited - settled });
  }

  // Each receipt (payment) gets the step in the project's share of the running total, so
  // the listed rows add up to the project's settled share exactly.
  const settlements: ProjectSettlementRow[] = [];
  const runningTotals = new Map<string, number>();
  for (const row of settlementRows) {
    const invoice = invoices.get(row.invoice_id);
    const part = parts.get(row.invoice_id);
    if (!invoice || !part) continue;
    const before = runningTotals.get(row.invoice_id) ?? 0;
    const after = before + Number(row.base_minor);
    runningTotals.set(row.invoice_id, after);
    const allocated = share(invoice, Math.min(after, part.settled)) - share(invoice, Math.min(before, part.settled));
    if (allocated === 0) continue;
    settlements.push({ id: row.id, number: row.number, date: row.date, invoice_id: row.invoice_id, invoice_number: invoice.number, allocated_minor: allocated });
  }
  settlements.reverse(); // newest first

  const result: ProjectInvoiceShare[] = [];
  for (const [invoiceId, invoice] of invoices) {
    const part = parts.get(invoiceId)!;
    const creditedMinor = share(invoice, part.credited);
    const settledMinor = share(invoice, part.settled);
    const openMinor = share(invoice, part.open);
    result.push({ invoiceId, invoiceNumber: invoice.number, partyId: invoice.partyId, baseMinor: creditedMinor + settledMinor + openMinor, settledMinor, creditedMinor, openMinor });
  }
  return { invoices: result, settlements };
}

/** Documents shared out by line, for the order and pro forma figures below. Code constants. */
const SHARED_DOCUMENTS = {
  salesOrders: {
    table: "sales_orders", lines: "sales_order_lines", parent: "order_id", weight: "net_amount_minor",
    where: "d.is_latest_revision = 1 AND d.document_status = 'active'",
  },
  purchaseOrders: {
    table: "purchase_orders", lines: "purchase_order_lines", parent: "purchase_order_id", weight: "net_amount_minor",
    where: "d.is_latest_revision = 1 AND d.status = 'issued'",
  },
  salesProformas: {
    table: "sales_proformas", lines: "sales_proforma_lines", parent: "proforma_id", weight: "gross_amount_minor",
    where: "1 = 1",
  },
} as const;

type SharedDocument = { id: string; minorUnit: number; rateToBase: string; weights: number[]; index: number };

/**
 * The documents of one kind that carry the project on the header or a line,
 * each with its lines' amounts per project (unassigned lines too) in a fixed
 * order, and which of them is this project's.
 */
function projectSharedDocuments(sqlite: Sqlite, projectId: string, kind: keyof typeof SHARED_DOCUMENTS): SharedDocument[] {
  const d = SHARED_DOCUMENTS[kind];
  const rows = sqlite.prepare(`
    WITH touched AS (
      SELECT DISTINCT d.id FROM ${d.table} d
      INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
      WHERE ${d.where} AND COALESCE(l.project_id, d.project_id) = @projectId
    )
    SELECT d.id, ccy.minor_unit, d.exchange_rate_to_base,
      COALESCE(l.project_id, d.project_id) AS project_id, SUM(l.${d.weight}) AS weight
    FROM touched t
    INNER JOIN ${d.table} d ON d.id = t.id
    INNER JOIN currencies ccy ON ccy.code = d.currency_code
    INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
    GROUP BY d.id, COALESCE(l.project_id, d.project_id)
    ORDER BY d.id, project_id
  `).all({ projectId }) as { id: string; minor_unit: number; exchange_rate_to_base: string; project_id: string | null; weight: number }[];
  const documents = new Map<string, SharedDocument>();
  for (const row of rows) {
    let document = documents.get(row.id);
    if (!document) {
      document = { id: row.id, minorUnit: Number(row.minor_unit), rateToBase: String(row.exchange_rate_to_base), weights: [], index: -1 };
      documents.set(row.id, document);
    }
    if (row.project_id === projectId) document.index = document.weights.length;
    document.weights.push(Number(row.weight));
  }
  return [...documents.values()];
}

function documentShareInBase(document: SharedDocument, amountMinor: number, baseMinorUnit: number) {
  const share = prorateMinor(amountMinor, document.weights)[document.index] ?? 0;
  return share === 0 ? 0 : convertToBase(share, document.minorUnit, baseMinorUnit, document.rateToBase);
}

/**
 * What is left to invoice on the project's active sales orders or to bill on
 * its issued purchase orders, net of VAT, in base currency.
 * Per order it is the order page's "Remaining" (draft invoices held back,
 * never below 0); an order on several projects gives each the share of its
 * lines' net, converted at the order's rate. Completed or closed orders count
 * 0 (by their invoices nothing is left; by hand nothing more is expected).
 */
export function projectOrderBacklogMinor(sqlite: Sqlite, projectId: string, side: ProjectInvoiceSide, baseMinorUnit: number) {
  const orderSide = side === "sales" ? SALES_ORDER_SIDE : PURCHASE_ORDER_SIDE;
  let total = 0;
  for (const order of projectSharedDocuments(sqlite, projectId, side === "sales" ? "salesOrders" : "purchaseOrders")) {
    const remaining = getOrderInvoicing(sqlite, orderSide, order.id)?.remainingMinor ?? 0;
    total += documentShareInBase(order, remaining, baseMinorUnit);
  }
  return total;
}

/**
 * Advances received: the part of posted receipts recorded against the
 * project's pro formas that is not yet allocated to an invoice or refunded
 * (customer credit), VAT included, in base currency at the receipt's rate. A
 * pro forma on several projects gives each the share of its lines' gross.
 */
export function projectAdvancesMinor(sqlite: Sqlite, projectId: string, baseMinorUnit: number) {
  const proformas = projectSharedDocuments(sqlite, projectId, "salesProformas");
  if (!proformas.length) return 0;
  const byId = new Map(proformas.map((proforma) => [proforma.id, proforma]));
  // Unallocated as the customer's credit list works it out (allocations and refunds, in the receipt's currency).
  const receipts = sqlite.prepare(`
    SELECT r.sales_proforma_id AS proforma_id, ccy.minor_unit, r.exchange_rate_to_base,
      r.amount_minor
        - COALESCE((SELECT SUM(ra.foreign_amount_allocated) FROM receipt_allocations ra WHERE ra.receipt_id = r.id), 0)
        - COALESCE((SELECT SUM(cr.amount_minor) FROM customer_refunds cr WHERE cr.receipt_id = r.id AND cr.document_status = 'posted'), 0)
        AS unallocated_minor
    FROM receipts r
    INNER JOIN currencies ccy ON ccy.code = r.currency_code
    WHERE r.document_status = 'posted' AND r.sales_proforma_id IN (${proformas.map(() => "?").join(", ")})
    ORDER BY r.id
  `).all(...proformas.map((proforma) => proforma.id)) as { proforma_id: string; minor_unit: number; exchange_rate_to_base: string; unallocated_minor: number }[];
  let total = 0;
  for (const receipt of receipts) {
    const proforma = byId.get(receipt.proforma_id);
    const unallocated = Number(receipt.unallocated_minor);
    if (!proforma || unallocated <= 0) continue;
    // The share is taken in the receipt's currency and converted at the receipt's rate.
    total += documentShareInBase({ ...proforma, minorUnit: Number(receipt.minor_unit), rateToBase: String(receipt.exchange_rate_to_base) }, unallocated, baseMinorUnit);
  }
  return total;
}

/** Totals of a set of invoice shares. */
export function sumProjectInvoiceShares(rows: readonly ProjectInvoiceShare[]) {
  return rows.reduce(
    (sum, row) => ({
      baseMinor: sum.baseMinor + row.baseMinor,
      settledMinor: sum.settledMinor + row.settledMinor,
      creditedMinor: sum.creditedMinor + row.creditedMinor,
      openMinor: sum.openMinor + row.openMinor,
    }),
    { baseMinor: 0, settledMinor: 0, creditedMinor: 0, openMinor: 0 },
  );
}

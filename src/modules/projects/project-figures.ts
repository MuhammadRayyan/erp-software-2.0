import type Database from "better-sqlite3";
import { allocateByLargestRemainder } from "@/modules/accounting/calculations/category-vat";
import { roundMinorRatio } from "@/modules/accounting/calculations/money";
import { convertToBase } from "@/modules/currency/conversion";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";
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
 * A credit (debit) note is shared out the same way by its own lines. What it
 * took off an invoice of the project is that invoice's credit. The rest of it
 * still belongs to the project: paid back in a refund, or used on an invoice
 * of another project, it is money that left the project again; not used yet, it
 * is owed the other way round. So a fully refunded project collected nothing.
 *
 * Everything is in base currency (the invoice's base total and the base
 * carrying amounts the settlements released), as AR/AP ageing uses.
 *
 * Also here: what is left to invoice (bill) on a project's orders.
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
  /** Its credit notes (sales) or debit notes (purchases); credit from another project counts as settled. */
  creditedMinor: number;
  /** What is still owed on the invoice. */
  openMinor: number;
};

export type ProjectSettlementRow = {
  /** What moved the money: a receipt (payment), a refund, or credit used on another project's invoice. */
  kind: "payment" | "refund" | "note";
  id: string;
  number: string;
  date: string;
  /** The invoice it settled, or the credit (debit) note a refund paid back. */
  against: { kind: "invoice" | "note"; id: string; number: string };
  /** The project's share of it; below zero for what left the project again. */
  allocated_minor: number;
};

/** What of a credit (debit) note is on none of the project's invoices: gone again (refunded or used elsewhere), or still open. */
export type ProjectNoteShare = { noteId: string; partyId: string; leftMinor: number; openMinor: number };

export type ProjectInvoiceFigures = {
  invoices: ProjectInvoiceShare[];
  notes: ProjectNoteShare[];
  /** Newest first; together the project's Collected (Paid). */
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
    creditDocuments: "sales_credit_notes", creditNumber: "credit_note_number", creditDate: "date", creditSource: "source_invoice_id",
    creditLines: "sales_credit_note_lines", refundLines: REFUND_LINES.customer,
  },
  purchases: {
    invoices: "purchase_invoices", lines: "purchase_invoice_lines", lineParent: "purchase_invoice_id",
    number: "internal_number", party: "supplier_id",
    settlements: "supplier_payment_allocations", settlementParent: "payment_id", settlementInvoice: "purchase_invoice_id",
    settlementDocuments: "supplier_payments", settlementNumber: "payment_number",
    credits: "debit_note_allocations", creditParent: "debit_note_id", creditInvoice: "purchase_invoice_id",
    creditDocuments: "debit_notes", creditNumber: "debit_note_number", creditDate: "debit_note_date", creditSource: "purchase_invoice_id",
    creditLines: "debit_note_lines", refundLines: REFUND_LINES.supplier,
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

type SharedInvoice = { id: string; number: string; partyId: string; baseTotalMinor: number; weights: number[]; index: number };

/** The posted invoices (or notes) the project is on, each with its lines' gross per project, unassigned first. */
function postedShares(sqlite: Sqlite, projectId: string, d: { table: string; lines: string; parent: string; number: string; party: string }) {
  const rows = sqlite.prepare(`
    WITH touched AS (
      SELECT DISTINCT d.id FROM ${d.table} d
      INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
      WHERE d.document_status = 'posted' AND COALESCE(l.project_id, d.project_id) = @projectId
    )
    SELECT d.id, d.${d.number} AS number, d.${d.party} AS party_id, d.base_total_minor,
      COALESCE(l.project_id, d.project_id) AS project_id,
      SUM(l.gross_amount_minor) AS gross_minor
    FROM touched t
    INNER JOIN ${d.table} d ON d.id = t.id
    INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
    GROUP BY d.id, COALESCE(l.project_id, d.project_id)
    ORDER BY d.id, project_id
  `).all({ projectId }) as { id: string; number: string; party_id: string; base_total_minor: number; project_id: string | null; gross_minor: number }[];
  const documents = new Map<string, SharedInvoice>();
  for (const row of rows) {
    let document = documents.get(row.id);
    if (!document) {
      document = { id: row.id, number: row.number, partyId: row.party_id, baseTotalMinor: Number(row.base_total_minor), weights: [], index: -1 };
      documents.set(row.id, document);
    }
    if (row.project_id === projectId) document.index = document.weights.length;
    document.weights.push(Number(row.gross_minor));
  }
  return documents;
}

const shareOf = (document: SharedInvoice, amount: number) => prorateMinor(amount, document.weights)[document.index] ?? 0;

type MoneyRow = Omit<ProjectSettlementRow, "allocated_minor"> & { documentId: string; base_minor: number; created_at: string };

/**
 * Each row gets the step in the project's share of its document's running
 * total (up to `mostOf`), so the listed rows add up to the project's share exactly.
 */
function shareRows(documents: ReadonlyMap<string, SharedInvoice>, rows: readonly MoneyRow[], mostOf: (documentId: string) => number, sign: 1 | -1): ProjectSettlementRow[] {
  const running = new Map<string, number>();
  return rows.flatMap(({ kind, id, number, date, against, documentId, base_minor }) => {
    const document = documents.get(documentId)!;
    const before = running.get(documentId) ?? 0;
    const after = before + Number(base_minor);
    running.set(documentId, after);
    const most = mostOf(documentId);
    const share = shareOf(document, Math.min(after, most)) - shareOf(document, Math.min(before, most));
    return share === 0 ? [] : [{ kind, id, number, date, against, allocated_minor: sign * share }];
  });
}

export function projectInvoiceFigures(sqlite: Sqlite, projectId: string, side: ProjectInvoiceSide): ProjectInvoiceFigures {
  const s = SIDES[side];
  const invoices = postedShares(sqlite, projectId, { table: s.invoices, lines: s.lines, parent: s.lineParent, number: s.number, party: s.party });
  const notes = postedShares(sqlite, projectId, { table: s.creditDocuments, lines: s.creditLines, parent: s.creditParent, number: s.creditNumber, party: s.party });
  if (!invoices.size && !notes.size) return { invoices: [], notes: [], settlements: [] };
  const ids = { invoices: JSON.stringify([...invoices.keys()]), notes: JSON.stringify([...notes.keys()]) };

  // Oldest first, so each receipt's share can be worked out from the running total.
  const receipts = (sqlite.prepare(`
    SELECT a.${s.settlementInvoice} AS invoice_id, sd.id, sd.${s.settlementNumber} AS number, sd.date, sd.created_at, a.base_carrying_amount_released AS base_minor
    FROM ${s.settlements} a
    INNER JOIN ${s.settlementDocuments} sd ON sd.id = a.${s.settlementParent} AND sd.document_status = 'posted'
    WHERE a.${s.settlementInvoice} IN (SELECT value FROM json_each(@invoices))
    ORDER BY sd.date, sd.created_at, sd.rowid
  `).all(ids) as { invoice_id: string; id: string; number: string; date: string; created_at: string; base_minor: number }[]);

  const credits = sqlite.prepare(`
    SELECT a.${s.creditParent} AS note_id, cd.${s.creditNumber} AS note_number, cd.${s.creditDate} AS date, cd.created_at, cd.${s.creditSource} AS source_id,
      a.${s.creditInvoice} AS invoice_id, d.${s.number} AS invoice_number, a.base_carrying_amount_released AS base_minor
    FROM ${s.credits} a
    INNER JOIN ${s.creditDocuments} cd ON cd.id = a.${s.creditParent} AND cd.document_status = 'posted'
    INNER JOIN ${s.invoices} d ON d.id = a.${s.creditInvoice}
    WHERE a.${s.creditInvoice} IN (SELECT value FROM json_each(@invoices)) OR a.${s.creditParent} IN (SELECT value FROM json_each(@notes))
    ORDER BY cd.${s.creditDate}, cd.created_at, cd.rowid
  `).all(ids) as { note_id: string; note_number: string; date: string; created_at: string; source_id: string | null; invoice_id: string; invoice_number: string; base_minor: number }[];

  const refunds = sqlite.prepare(`
    SELECT r.id, r.refund_number AS number, r.date, r.created_at, r.${s.creditParent} AS note_id, r.released_carrying_amount_minor AS base_minor
    FROM ${s.refundLines} r
    WHERE r.document_status = 'posted' AND r.${s.creditParent} IN (SELECT value FROM json_each(@notes))
    ORDER BY r.date, r.created_at
  `).all(ids) as { id: string; number: string; date: string; created_at: string; note_id: string; base_minor: number }[];

  const add = (totals: Map<string, number>, key: string, amount: number) => totals.set(key, (totals.get(key) ?? 0) + Number(amount));
  const credited = new Map<string, number>();
  const settled = new Map<string, number>();
  const settledRows: MoneyRow[] = [];
  for (const { invoice_id, ...row } of receipts) {
    add(settled, invoice_id, row.base_minor);
    settledRows.push({ ...row, kind: "payment", documentId: invoice_id, against: { kind: "invoice", id: invoice_id, number: invoices.get(invoice_id)!.number } });
  }
  // On the notes: what stayed on the project's own invoices, and what left the project.
  const kept = new Map<string, number>();
  const left = new Map<string, number>();
  const leftRows: MoneyRow[] = [];
  for (const row of credits) {
    const onProject = notes.has(row.note_id);
    const against = { kind: "invoice", id: row.invoice_id, number: row.invoice_number } as const;
    if (invoices.has(row.invoice_id)) {
      if (onProject) add(kept, row.note_id, row.base_minor);
      if (onProject || row.source_id === row.invoice_id) add(credited, row.invoice_id, row.base_minor);
      else {
        // Credit of another project: it pays this one's invoice.
        add(settled, row.invoice_id, row.base_minor);
        settledRows.push({ kind: "note", id: row.note_id, number: row.note_number, date: row.date, created_at: row.created_at, base_minor: row.base_minor, documentId: row.invoice_id, against });
      }
    } else {
      add(left, row.note_id, row.base_minor);
      leftRows.push({ kind: "note", id: row.note_id, number: row.note_number, date: row.date, created_at: row.created_at, base_minor: row.base_minor, documentId: row.note_id, against });
    }
  }
  for (const { note_id, ...row } of refunds) {
    add(left, note_id, row.base_minor);
    leftRows.push({ ...row, kind: "refund", documentId: note_id, against: { kind: "note", id: note_id, number: notes.get(note_id)!.number } });
  }
  for (const rows of [settledRows, leftRows]) rows.sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at));

  // The invoice's base total is split into credited, settled and open, and each part is
  // shared out on its own, so a project's row always adds up (credited + settled + open =
  // its share of the invoice) and the projects add up to each part of the invoice. Credits
  // and settlements above the invoice (none in practice) are customer credit, not the project's.
  const parts = new Map([...invoices.values()].map((invoice) => {
    const room = Math.max(0, invoice.baseTotalMinor);
    const creditedPart = Math.min(Math.max(0, credited.get(invoice.id) ?? 0), room);
    const settledPart = Math.min(Math.max(0, settled.get(invoice.id) ?? 0), room - creditedPart);
    return [invoice.id, { credited: creditedPart, settled: settledPart, open: invoice.baseTotalMinor - creditedPart - settledPart }];
  }));

  const settlements = [
    ...shareRows(invoices, settledRows, (id) => parts.get(id)!.settled, 1),
    ...shareRows(notes, leftRows, (id) => left.get(id) ?? 0, -1),
  ].map((row, index) => ({ row, index })).sort((a, b) => b.row.date.localeCompare(a.row.date) || b.index - a.index).map(({ row }) => row);

  return {
    invoices: [...invoices.values()].map((invoice) => {
      const part = parts.get(invoice.id)!;
      const creditedMinor = shareOf(invoice, part.credited);
      const settledMinor = shareOf(invoice, part.settled);
      const openMinor = shareOf(invoice, part.open);
      return { invoiceId: invoice.id, invoiceNumber: invoice.number, partyId: invoice.partyId, baseMinor: creditedMinor + settledMinor + openMinor, settledMinor, creditedMinor, openMinor };
    }),
    notes: [...notes.values()].flatMap((note) => {
      const leftMinor = shareOf(note, left.get(note.id) ?? 0);
      const openMinor = shareOf(note, note.baseTotalMinor - (kept.get(note.id) ?? 0) - (left.get(note.id) ?? 0));
      return leftMinor || openMinor ? [{ noteId: note.id, partyId: note.partyId, leftMinor, openMinor }] : [];
    }),
    settlements,
  };
}

/** Documents shared out by line, for the order figures below. Code constants. */
const SHARED_DOCUMENTS = {
  salesOrders: {
    table: "sales_orders", lines: "sales_order_lines", parent: "order_id", weight: "net_amount_minor",
    where: "d.is_latest_revision = 1 AND d.document_status = 'active'",
  },
  purchaseOrders: {
    table: "purchase_orders", lines: "purchase_order_lines", parent: "purchase_order_id", weight: "net_amount_minor",
    where: "d.is_latest_revision = 1 AND d.status = 'issued'",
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
 * Invoiced less credit notes, what came in (less what went back) and what is
 * still owed, for the project or one customer (supplier) on it. Invoiced −
 * settled = open, always; below zero, the project owes them.
 */
export function projectInvoiceTotals({ invoices, notes }: Pick<ProjectInvoiceFigures, "invoices" | "notes">, partyId?: string) {
  const totals = { invoicedMinor: 0, settledMinor: 0, openMinor: 0 };
  for (const row of invoices) {
    if (partyId && row.partyId !== partyId) continue;
    totals.invoicedMinor += row.baseMinor - row.creditedMinor;
    totals.settledMinor += row.settledMinor;
    totals.openMinor += row.openMinor;
  }
  for (const row of notes) {
    if (partyId && row.partyId !== partyId) continue;
    totals.invoicedMinor -= row.leftMinor + row.openMinor;
    totals.settledMinor -= row.leftMinor;
    totals.openMinor -= row.openMinor;
  }
  return totals;
}

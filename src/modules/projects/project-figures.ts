import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import type Database from "better-sqlite3";
import { allocateByLargestRemainder } from "@/modules/accounting/calculations/category-vat";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { convertToBase } from "@/modules/currency/conversion";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";
import { hasRate } from "@/modules/currency/rates";
import { getOrderInvoicing, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";

/**
 * A project's share of the invoices (sales) or bills (purchases) it appears on.
 *
 * An invoice can carry several projects, one per line. Each gets a share of
 * its total equal to its lines' gross over the invoice's gross; lines without
 * a project form their own share that no project gets.
 *
 * A credit (debit) note is shared out the same way by its own lines. What a
 * project's part of it takes off an invoice is credit on that project's share
 * there, as far as that goes. The rest is money from one project to another:
 * it left the project of the note and pays the others on the invoice. Without
 * a project, a note credits whoever is on the invoice it was made for. Paid
 * back in a refund, the project's part left it too; not used yet, it is owed
 * the other way round. So a fully refunded project collected nothing.
 *
 * What was settled (receipts or payments, and that money of other projects) is
 * shared by what is left of each share, and the rest is open. Every split is a
 * largest remainder in a fixed order, so the projects on a document always add
 * up to it exactly, whichever project is looked at.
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
  /** The project's own credit notes (sales) or debit notes (purchases); credit from another project counts as settled. */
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

/** What of the project's part of a credit (debit) note is not credit on its own invoices: gone again (refunded, or paid another project's invoice), or still open. */
export type ProjectNoteShare = { noteId: string; partyId: string; leftMinor: number; openMinor: number };

export type ProjectInvoiceFigures = {
  invoices: ProjectInvoiceShare[];
  notes: ProjectNoteShare[];
  /** Newest first; together the project's Collected (Paid). */
  settlements: ProjectSettlementRow[];
};

/** Table and column names are code constants, never user input. */
/** What a document is called, with its table as `d`: a purchase invoice by the supplier's number. */
const nameSql = (number: string) => (number === "internal_number" ? purchaseDocumentNameSql("d") : `d.${number}`);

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

type SharedInvoice = { id: string; number: string; partyId: string; baseTotalMinor: number; projects: (string | null)[]; weights: number[]; /** Where the project stands in them; -1 when it is not on it. */ index: number };

/** The posted invoices (or notes) the project is on, and those of `others`, each with its lines' gross per project, unassigned first. */
function postedShares(sqlite: Sqlite, projectId: string, d: { table: string; lines: string; parent: string; number: string; party: string }, others: readonly string[] = []) {
  const rows = sqlite.prepare(`
    WITH touched AS (
      SELECT DISTINCT d.id FROM ${d.table} d
      INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
      WHERE d.document_status = 'posted' AND COALESCE(l.project_id, d.project_id) = @projectId
      ${others.length ? `UNION SELECT id FROM ${d.table} WHERE document_status = 'posted' AND id IN (SELECT value FROM json_each(@others))` : ""}
    )
    SELECT d.id, ${nameSql(d.number)} AS number, d.${d.party} AS party_id, d.base_total_minor,
      COALESCE(l.project_id, d.project_id) AS project_id,
      SUM(l.gross_amount_minor) AS gross_minor
    FROM touched t
    INNER JOIN ${d.table} d ON d.id = t.id
    INNER JOIN ${d.lines} l ON l.${d.parent} = d.id
    GROUP BY d.id, COALESCE(l.project_id, d.project_id)
    ORDER BY d.id, project_id
  `).all({ projectId, ...(others.length ? { others: JSON.stringify(others) } : {}) }) as { id: string; number: string; party_id: string; base_total_minor: number; project_id: string | null; gross_minor: number }[];
  const documents = new Map<string, SharedInvoice>();
  for (const row of rows) {
    let document = documents.get(row.id);
    if (!document) {
      document = { id: row.id, number: row.number, partyId: row.party_id, baseTotalMinor: Number(row.base_total_minor), projects: [], weights: [], index: -1 };
      documents.set(row.id, document);
    }
    if (row.project_id === projectId) document.index = document.weights.length;
    document.projects.push(row.project_id);
    document.weights.push(Number(row.gross_minor));
  }
  return documents;
}

/** How an amount is shared, and which of the shares is the project's. */
type Split = Pick<SharedInvoice, "weights" | "index">;
const shareOf = (document: Split, amount: number) => prorateMinor(amount, document.weights)[document.index] ?? 0;

type SettlementEntry = Omit<ProjectSettlementRow, "allocated_minor"> & { created_at: string };
type MoneyRow = SettlementEntry & { invoiceId: string; base_minor: number };

/**
 * Each row gets the step in the project's share of its invoice's running
 * total (up to what is settled of it), so the listed rows add up to the project's share exactly.
 */
function shareRows(invoices: ReadonlyMap<string, Split & { settled: number }>, rows: readonly MoneyRow[]) {
  const running = new Map<string, number>();
  return rows.flatMap(({ invoiceId, base_minor, ...entry }) => {
    const invoice = invoices.get(invoiceId)!;
    const before = running.get(invoiceId) ?? 0;
    const after = before + Number(base_minor);
    running.set(invoiceId, after);
    const share = shareOf(invoice, Math.min(after, invoice.settled)) - shareOf(invoice, Math.min(before, invoice.settled));
    return share === 0 ? [] : [{ ...entry, allocated_minor: share }];
  });
}

export function projectInvoiceFigures(sqlite: Sqlite, projectId: string, side: ProjectInvoiceSide): ProjectInvoiceFigures {
  const s = SIDES[side];
  const invoices = postedShares(sqlite, projectId, { table: s.invoices, lines: s.lines, parent: s.lineParent, number: s.number, party: s.party });
  // Every note on them counts, whichever projects it is for.
  const notesOnThem = invoices.size ? sqlite.prepare(`SELECT DISTINCT ${s.creditParent} FROM ${s.credits} WHERE ${s.creditInvoice} IN (SELECT value FROM json_each(?))`).pluck().all(JSON.stringify([...invoices.keys()])) as string[] : [];
  const notes = postedShares(sqlite, projectId, { table: s.creditDocuments, lines: s.creditLines, parent: s.creditParent, number: s.creditNumber, party: s.party }, notesOnThem);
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
      a.${s.creditInvoice} AS invoice_id, ${nameSql(s.number)} AS invoice_number, a.base_carrying_amount_released AS base_minor
    FROM ${s.credits} a
    INNER JOIN ${s.creditDocuments} cd ON cd.id = a.${s.creditParent} AND cd.document_status = 'posted'
    INNER JOIN ${s.invoices} d ON d.id = a.${s.creditInvoice}
    WHERE a.${s.creditParent} IN (SELECT value FROM json_each(@notes))
    ORDER BY cd.${s.creditDate}, cd.created_at, cd.rowid, a.rowid
  `).all(ids) as { note_id: string; note_number: string; date: string; created_at: string; source_id: string | null; invoice_id: string; invoice_number: string; base_minor: number }[];

  const refunds = sqlite.prepare(`
    SELECT r.id, r.refund_number AS number, r.date, r.created_at, r.${s.creditParent} AS note_id, r.released_carrying_amount_minor AS base_minor
    FROM ${s.refundLines} r
    WHERE r.document_status = 'posted' AND r.${s.creditParent} IN (SELECT value FROM json_each(@notes))
    ORDER BY r.date, r.created_at
  `).all(ids) as { id: string; number: string; date: string; created_at: string; note_id: string; base_minor: number }[];

  const add = (totals: Map<string, number>, key: string, amount: number) => totals.set(key, (totals.get(key) ?? 0) + Number(amount));
  const settled = new Map<string, number>();
  const settledRows: MoneyRow[] = [];
  for (const { invoice_id, ...row } of receipts) {
    add(settled, invoice_id, row.base_minor);
    settledRows.push({ ...row, kind: "payment", invoiceId: invoice_id, against: { kind: "invoice", id: invoice_id, number: invoices.get(invoice_id)!.number } });
  }

  // Per invoice, each project's share of its total and how much of that the notes took off.
  const shares = new Map([...invoices.values()].map((invoice) => {
    const totals = prorateMinor(invoice.baseTotalMinor, invoice.weights);
    return [invoice.id, { totals, credited: totals.map(() => 0) }];
  }));
  // Per note, what was used so far, and what of the project's part left the project.
  const used = new Map<string, number>();
  const left = new Map<string, number>();
  const leftRows: (SettlementEntry & { allocated_minor: number })[] = [];
  /** The next `amount` of a note, by project: the step in its running total, so all steps add up to the note. */
  const takeOf = (note: SharedInvoice, amount: number) => {
    const before = used.get(note.id) ?? 0;
    used.set(note.id, before + amount);
    const earlier = prorateMinor(before, note.weights);
    return prorateMinor(before + amount, note.weights).map((share, index) => share - earlier[index]);
  };
  const leaves = (noteId: string, amount: number, row: SettlementEntry) => {
    if (!amount) return;
    add(left, noteId, amount);
    leftRows.push({ ...row, allocated_minor: -amount });
  };
  for (const row of credits) {
    const note = notes.get(row.note_id)!;
    const parts = takeOf(note, Number(row.base_minor));
    const entry = { kind: "note", id: row.note_id, number: row.note_number, date: row.date, created_at: row.created_at, against: { kind: "invoice", id: row.invoice_id, number: row.invoice_number } } as const;
    const share = shares.get(row.invoice_id);
    if (!share) {
      leaves(note.id, parts[note.index] ?? 0, entry);
      continue;
    }
    const invoice = invoices.get(row.invoice_id)!;
    const room = () => share.totals.map((total, index) => Math.max(0, total - share.credited[index]));
    // What of the note is no credit on the shares of its own projects.
    const rest = parts.map((part, index) => {
      const at = invoice.projects.indexOf(note.projects[index]);
      const taken = at < 0 ? 0 : Math.min(part, room()[at]);
      if (at >= 0) share.credited[at] += taken;
      return part - taken;
    });
    leaves(note.id, rest[note.index] ?? 0, entry);
    const noProject = note.projects.indexOf(null);
    if (noProject >= 0 && row.source_id === row.invoice_id) {
      const rooms = room();
      const taken = Math.min(rest[noProject], addMinor(rooms));
      prorateMinor(taken, rooms).forEach((part, index) => { share.credited[index] += part; });
      rest[noProject] -= taken;
    }
    const paid = addMinor(rest);
    if (!paid) continue;
    add(settled, row.invoice_id, paid);
    settledRows.push({ ...entry, base_minor: paid, invoiceId: row.invoice_id });
  }
  for (const { note_id, base_minor, ...row } of refunds) {
    const note = notes.get(note_id)!;
    leaves(note_id, takeOf(note, Number(base_minor))[note.index] ?? 0, { ...row, kind: "refund", against: { kind: "note", id: note_id, number: note.number } });
  }
  const oldestFirst = (a: SettlementEntry, b: SettlementEntry) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at);
  settledRows.sort(oldestFirst);

  // What is left of the shares after the notes is settled and open: a project's row always adds
  // up (credited + settled + open = its share of the invoice). Settlements above that (none in
  // practice) are customer credit, not the project's.
  const parts = new Map([...invoices.values()].map((invoice) => {
    const { totals, credited } = shares.get(invoice.id)!;
    const weights = totals.map((total, index) => total - credited[index]);
    return [invoice.id, { weights, index: invoice.index, settled: Math.min(Math.max(0, settled.get(invoice.id) ?? 0), Math.max(0, addMinor(weights))) }];
  }));

  const settlements = [...shareRows(parts, settledRows), ...leftRows].sort(oldestFirst).reverse()
    .map(({ kind, id, number, date, against, allocated_minor }) => ({ kind, id, number, date, against, allocated_minor }));

  return {
    invoices: [...invoices.values()].map((invoice) => {
      const part = parts.get(invoice.id)!;
      const { totals, credited } = shares.get(invoice.id)!;
      const settledMinor = shareOf(part, part.settled);
      return { invoiceId: invoice.id, invoiceNumber: invoice.number, partyId: invoice.partyId, baseMinor: totals[invoice.index], settledMinor, creditedMinor: credited[invoice.index], openMinor: part.weights[invoice.index] - settledMinor };
    }),
    notes: [...notes.values()].flatMap((note) => {
      const leftMinor = left.get(note.id) ?? 0;
      const openMinor = shareOf(note, note.baseTotalMinor) - shareOf(note, used.get(note.id) ?? 0);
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
 * Orders whose currency has no rate yet are left out and counted.
 */
export function projectOrderBacklogMinor(sqlite: Sqlite, projectId: string, side: ProjectInvoiceSide, baseMinorUnit: number) {
  const orderSide = side === "sales" ? SALES_ORDER_SIDE : PURCHASE_ORDER_SIDE;
  let minor = 0;
  let withoutRate = 0;
  for (const order of projectSharedDocuments(sqlite, projectId, side === "sales" ? "salesOrders" : "purchaseOrders")) {
    const remaining = getOrderInvoicing(sqlite, orderSide, order.id)?.remainingMinor ?? 0;
    if (hasRate(order.rateToBase)) minor += documentShareInBase(order, remaining, baseMinorUnit);
    else if (remaining > 0) withoutRate += 1;
  }
  return { minor, withoutRate };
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

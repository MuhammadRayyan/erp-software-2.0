import { supplierPaperNameSql } from "@/modules/documents/record-names";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { getBusinessDb } from "@/core/db/business";
import { reportEnd } from "@/modules/reports/report-periods";
import { validIsoDate } from "@/core/dates";
import type { ProjectStatus } from "./project-input";
import { convertToBase } from "@/modules/currency/conversion";
import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { journalSourceHref } from "@/modules/accounting/journal-source";
import { hasRate } from "@/modules/currency/rates";
import { listProjectCustomers } from "./project-service";
import { projectInvoiceFigures, projectOrderBacklogMinor, projectInvoiceTotals } from "./project-figures";

export type ProjectDocumentRow = {
  id: string;
  number: string;
  date: string;
  party: string;
  status: string;
  /** In the base currency; 0 while its currency has no rate (`hasRate`). */
  netMinor: number;
  totalMinor: number;
  hasRate: boolean;
  foreignNetMinor: number;
  foreignTotalMinor: number;
  currencyCode: string;
};

function salesInvoices(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  return sqlite.prepare(`
    SELECT i.id, i.invoice_number AS number, i.invoice_date AS date, c.name AS party,
      i.document_status AS status, i.total_minor, i.base_total_minor, i.currency_code,
      i.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, i.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM sales_invoices i
    INNER JOIN customers c ON c.id = i.customer_id
    INNER JOIN currencies ccy ON ccy.code = i.currency_code
    INNER JOIN sales_invoice_lines l ON l.invoice_id = i.id
    GROUP BY i.id
    HAVING net_minor <> 0 OR i.project_id = ?
    ORDER BY i.invoice_date DESC, i.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

function creditNotes(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  return sqlite.prepare(`
    SELECT n.id, n.credit_note_number AS number, n.date, c.name AS party,
      n.document_status AS status, n.total_minor, n.base_total_minor, n.currency_code,
      n.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, n.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM sales_credit_notes n
    INNER JOIN customers c ON c.id = n.customer_id
    INNER JOIN currencies ccy ON ccy.code = n.currency_code
    INNER JOIN sales_credit_note_lines l ON l.credit_note_id = n.id
    GROUP BY n.id
    HAVING net_minor <> 0 OR n.project_id = ?
    ORDER BY n.date DESC, n.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

function debitNotes(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  return sqlite.prepare(`
    SELECT n.id, COALESCE(n.debit_note_number, n.draft_number) AS number, n.debit_note_date AS date, s.name AS party,
      n.document_status AS status, n.total_minor, n.base_total_minor, n.currency_code,
      n.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, n.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM debit_notes n
    INNER JOIN suppliers s ON s.id = n.supplier_id
    INNER JOIN currencies ccy ON ccy.code = n.currency_code
    INNER JOIN debit_note_lines l ON l.debit_note_id = n.id
    GROUP BY n.id
    HAVING net_minor <> 0 OR n.project_id = ?
    ORDER BY n.debit_note_date DESC, n.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

function purchaseOrders(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  return sqlite.prepare(`
    SELECT o.id, o.order_number AS number, o.date, s.name AS party, o.status,
      o.total_minor, o.base_total_minor, o.currency_code, o.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, o.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM purchase_orders o
    INNER JOIN suppliers s ON s.id = o.supplier_id
    INNER JOIN currencies ccy ON ccy.code = o.currency_code
    INNER JOIN purchase_order_lines l ON l.purchase_order_id = o.id
    WHERE o.is_latest_revision = 1 AND o.status <> 'superseded'
    GROUP BY o.id
    HAVING net_minor <> 0 OR o.project_id = ?
    ORDER BY o.date DESC, o.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

function purchaseInvoices(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], projectId: string) {
  return sqlite.prepare(`
    SELECT i.id, ${purchaseDocumentNameSql("i")} AS number, i.invoice_date AS date, s.name AS party,
      i.document_status AS status, i.total_minor, i.base_total_minor, i.currency_code,
      i.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, i.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM purchase_invoices i
    INNER JOIN suppliers s ON s.id = i.supplier_id
    INNER JOIN currencies ccy ON ccy.code = i.currency_code
    INNER JOIN purchase_invoice_lines l ON l.purchase_invoice_id = i.id
    GROUP BY i.id
    HAVING net_minor <> 0 OR i.project_id = ?
    ORDER BY i.invoice_date DESC, i.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

/**
 * Quotes and orders that carry this project on the header or a line. Only the
 * current revision of each counts (superseded revisions are history).
 */
function revisedDocuments(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  projectId: string,
  spec: { table: string; lineTable: string; lineParent: string; number: string; date: string; partyTable: string; partyColumn: string },
) {
  return sqlite.prepare(`
    SELECT d.id, ${spec.table === "purchase_quotes" ? supplierPaperNameSql("d", spec.number) : `d.${spec.number}`} AS number, d.${spec.date} AS date, p.name AS party,
      d.document_status AS status, d.total_minor, d.base_total_minor, d.currency_code,
      d.exchange_rate_to_base, ccy.minor_unit,
      SUM(CASE WHEN COALESCE(l.project_id, d.project_id) = ? THEN l.net_amount_minor ELSE 0 END) AS net_minor
    FROM ${spec.table} d
    INNER JOIN ${spec.partyTable} p ON p.id = d.${spec.partyColumn}
    INNER JOIN currencies ccy ON ccy.code = d.currency_code
    INNER JOIN ${spec.lineTable} l ON l.${spec.lineParent} = d.id
    WHERE d.is_latest_revision = 1 AND d.document_status <> 'superseded'
    GROUP BY d.id
    HAVING net_minor <> 0 OR d.project_id = ?
    ORDER BY d.${spec.date} DESC, d.created_at DESC
  `).all(projectId, projectId) as Record<string, string | number>[];
}

function normalizeDocuments(rows: Record<string, string | number>[], baseMinorUnit: number): ProjectDocumentRow[] {
  return rows.map((row) => ({
    id: String(row.id), number: String(row.number), date: String(row.date), party: String(row.party),
    status: String(row.status),
    netMinor: convertToBase(Number(row.net_minor), Number(row.minor_unit), baseMinorUnit, String(row.exchange_rate_to_base)),
    totalMinor: Number(row.base_total_minor),
    hasRate: hasRate(String(row.exchange_rate_to_base)),
    foreignNetMinor: Number(row.net_minor), foreignTotalMinor: Number(row.total_minor),
    currencyCode: String(row.currency_code),
  }));
}

export function getProjectOperationalView(businessId: string, userId: string, projectId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const baseMinorUnit = (sqlite.prepare(`SELECT c.minor_unit FROM currencies c INNER JOIN business_currency_settings bcs ON bcs.base_currency_code = c.code WHERE bcs.id = 'default'`).get() as { minor_unit: number }).minor_unit;
  const salesQuotes = normalizeDocuments(revisedDocuments(sqlite, projectId, { table: "sales_quotes", lineTable: "sales_quote_lines", lineParent: "quote_id", number: "quote_number", date: "quote_date", partyTable: "customers", partyColumn: "customer_id" }), baseMinorUnit);
  const salesOrders = normalizeDocuments(revisedDocuments(sqlite, projectId, { table: "sales_orders", lineTable: "sales_order_lines", lineParent: "order_id", number: "order_number", date: "order_date", partyTable: "customers", partyColumn: "customer_id" }), baseMinorUnit);
  const purchaseQuotes = normalizeDocuments(revisedDocuments(sqlite, projectId, { table: "purchase_quotes", lineTable: "purchase_quote_lines", lineParent: "quote_id", number: "quote_number", date: "quote_date", partyTable: "suppliers", partyColumn: "supplier_id" }), baseMinorUnit);
  const invoices = normalizeDocuments(salesInvoices(sqlite, projectId), baseMinorUnit);
  const notes = normalizeDocuments(creditNotes(sqlite, projectId), baseMinorUnit);
  const supplierNotes = normalizeDocuments(debitNotes(sqlite, projectId), baseMinorUnit);
  const orders = normalizeDocuments(purchaseOrders(sqlite, projectId), baseMinorUnit);
  const bills = normalizeDocuments(purchaseInvoices(sqlite, projectId), baseMinorUnit);
  // Each project's share of the invoices and bills it is on (shared with the Clients tab).
  const salesFigures = projectInvoiceFigures(sqlite, projectId, "sales");
  const purchaseFigures = projectInvoiceFigures(sqlite, projectId, "purchases");
  const receipts = salesFigures.settlements;
  const payments = purchaseFigures.settlements;
  const salesTotals = projectInvoiceTotals(salesFigures);
  const purchaseTotals = projectInvoiceTotals(purchaseFigures);

  const projectNotes = sqlite.prepare(`SELECT id, body, created_by, created_at, updated_at FROM project_notes WHERE project_id = ? ORDER BY created_at DESC`).all(projectId) as {
    id: string; body: string; created_by: string; created_at: string; updated_at: string | null;
  }[];
  const attachments = sqlite.prepare(`SELECT id, original_name, mime_type, size_bytes, created_at FROM project_attachments WHERE project_id = ? ORDER BY created_at DESC`).all(projectId) as {
    id: string; original_name: string; mime_type: string; size_bytes: number; created_at: string;
  }[];

  const activity = [
    ...salesQuotes.map((row) => ({ id: `squote-${row.id}`, at: row.date, label: `Sales Quote ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/sales/quotes/${row.id}` })),
    ...salesOrders.map((row) => ({ id: `sorder-${row.id}`, at: row.date, label: `Sales Order ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/sales/orders/${row.id}` })),
    ...purchaseQuotes.map((row) => ({ id: `pquote-${row.id}`, at: row.date, label: `Purchase Quote ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/purchases/quotes/${row.id}` })),
    ...invoices.map((row) => ({ id: `invoice-${row.id}`, at: row.date, label: `Sales Invoice ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/sales/invoices/${row.id}` })),
    ...notes.map((row) => ({ id: `credit-${row.id}`, at: row.date, label: `Sales Credit Note ${row.number} ${row.status}`, amountMinor: -row.totalMinor, href: `/sales/credit-notes/${row.id}` })),
    ...orders.map((row) => ({ id: `order-${row.id}`, at: row.date, label: `Purchase Order ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/purchases/orders/${row.id}` })),
    ...bills.map((row) => ({ id: `bill-${row.id}`, at: row.date, label: `Purchase Invoice ${row.number} ${row.status}`, amountMinor: row.hasRate ? row.totalMinor : null, href: `/purchases/invoices/${row.id}` })),
    ...supplierNotes.map((row) => ({ id: `debit-${row.id}`, at: row.date, label: `Debit Note ${row.number} ${row.status}`, amountMinor: -row.totalMinor, href: `/purchases/debit-notes/${row.id}` })),
    ...projectNotes.map((row) => ({ id: `note-${row.id}`, at: row.created_at, label: "Project note added", amountMinor: null, href: null })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);

  const projectCustomers = listProjectCustomers(businessId, userId, projectId, salesFigures);

  // Quotes sent or accepted (drafts, declined and cancelled ones are not an offer).
  // A quote being revised counts again once its new revision is sent.
  const quoted = salesQuotes.filter((row) => row.status === "sent" || row.status === "accepted");
  const ordered = salesOrders.filter((row) => row.status === "active" || row.status === "completed");
  // Left to invoice on the sales orders, net (draft invoices held back).
  const toInvoice = projectOrderBacklogMinor(sqlite, projectId, "sales", baseMinorUnit);
  // Committed = what is not billed yet on issued purchase orders, net.
  const committed = projectOrderBacklogMinor(sqlite, projectId, "purchases", baseMinorUnit);
  const withoutRate = (rows: readonly ProjectDocumentRow[]) => rows.filter((row) => !row.hasRate).length;

  return {
    projectCustomers,
    salesQuotes,
    salesOrders,
    purchaseQuotes,
    salesInvoices: invoices,
    creditNotes: notes,
    debitNotes: supplierNotes,
    purchaseOrders: orders,
    purchaseInvoices: bills,
    receipts,
    payments,
    notes: projectNotes,
    attachments,
    activity,
    metrics: {
      quotedMinor: quoted.reduce((sum, row) => sum + row.netMinor, 0),
      orderedMinor: ordered.reduce((sum, row) => sum + row.netMinor, 0),
      toInvoiceMinor: toInvoice.minor,
      collectedMinor: salesTotals.settledMinor,
      outstandingMinor: salesTotals.openMinor,
      committedMinor: committed.minor,
      toPayMinor: purchaseTotals.openMinor,
      paidMinor: purchaseTotals.settledMinor,
      withoutRate: { quoted: withoutRate(quoted), ordered: withoutRate(ordered), toInvoice: toInvoice.withoutRate, committed: committed.withoutRate },
    },
  };
}

/** What a project's Income or Expenses consists of. */
export type ProjectResultSide = "income" | "expense";
const SIDE_SIGN: Record<ProjectResultSide, string> = { income: "jl.credit_minor - jl.debit_minor", expense: "jl.debit_minor - jl.credit_minor" };
/** The number of the document behind a ledger line; a journal entry's reference is whatever was typed. */
const LINE_DOCUMENT_NUMBER = "CASE WHEN je.source_type LIKE 'manual_journal%' THEN (SELECT mj.journal_number FROM manual_journals mj WHERE mj.id = je.source_id) ELSE COALESCE(jl.reference, je.entry_number) END";

/** Every ledger line of a project's Income or Expenses, oldest first: together they are that figure. */
export function getProjectLedgerLines(businessId: string, userId: string, projectId: string, side: ProjectResultSide) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(`
    SELECT je.id AS entryId, jl.position, je.date, je.source_type AS sourceType, je.source_id AS sourceId, ${LINE_DOCUMENT_NUMBER} AS number,
      a.name AS accountName, jl.description, jl.debit_minor AS debitMinor, jl.credit_minor AS creditMinor, ${SIDE_SIGN[side]} AS amountMinor
    FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    INNER JOIN accounts a ON a.id = jl.account_id AND a.type = ?
    WHERE jl.project_id = ?
    ORDER BY je.date, je.entry_number, jl.position
  `).all(side, projectId) as {
    entryId: string; position: number; date: string; sourceType: string; sourceId: string; number: string;
    accountName: string; description: string; debitMinor: number; creditMinor: number; amountMinor: number;
  }[];
}

/** How many of a project's other costs (income) its page lists; Expenses (Income) opens them all. */
export const PROJECT_OTHER_LIMIT = 100;
/** Entries of the documents the project's tabs list by themselves. */
const LISTED_DOCUMENTS: Record<ProjectResultSide, string> = {
  income: "je.source_type NOT LIKE 'sales_invoice%' AND je.source_type NOT LIKE 'sales_credit_note%'",
  expense: "je.source_type NOT LIKE 'purchase_invoice%' AND je.source_type NOT LIKE 'debit_note%'",
};

/**
 * What somebody must be able to view for an entry to be listed: the document's
 * own area; for one without a page the journal; for goods delivered, received
 * or adjusted the right to purchase prices, because the amount is what they
 * cost; other money is Banking's, whoever may enter an expense.
 */
const areaOf = (businessId: string, sourceType: string) => (["delivery_note", "goods_receipt", "stock_adjustment"].includes(sourceType) ? "costs" : sourceType === "bank_transaction" ? "banking"
  : moduleForBusinessPath((journalSourceHref(businessId, sourceType, "-") ?? `/b/${businessId}/accounting/journal`).split("?")[0])?.module ?? "accounting");

/**
 * Income or costs of a project that are on no invoice or note: other money,
 * journal entries, goods delivered. One row for each document, newest first; a
 * document that was voided, or an earlier version of it, adds up to nothing.
 * Only what this person may view; `leftOut`: there are others.
 */
export function listProjectOtherResults(businessId: string, userId: string, projectId: string, side: ProjectResultSide) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const type = `CASE WHEN je.source_type LIKE '%\\_void' ESCAPE '\\' THEN substr(je.source_type, 1, length(je.source_type) - 5)
      WHEN je.source_type LIKE '%\\_superseded' ESCAPE '\\' THEN substr(je.source_type, 1, length(je.source_type) - 11)
      WHEN je.source_type LIKE '%\\_amendment' ESCAPE '\\' THEN substr(je.source_type, 1, length(je.source_type) - 10) ELSE je.source_type END`;
  const documents = `FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    INNER JOIN accounts a ON a.id = jl.account_id AND a.type = @side
    WHERE jl.project_id = @project AND ${LISTED_DOCUMENTS[side]}`;
  const net = `SUM(${SIDE_SIGN[side]})`;
  const types = sqlite.prepare(`SELECT DISTINCT sourceType FROM (SELECT ${type} AS sourceType ${documents} GROUP BY 1, substr(je.source_id, 1, instr(je.source_id || ':', ':') - 1) HAVING ${net} <> 0)`)
    .pluck().all({ side, project: projectId }) as string[];
  const visible = types.filter((sourceType) => hasActionPermission(businessId, userId, areaOf(businessId, sourceType), "view"));
  const rows = visible.length ? sqlite.prepare(`
    SELECT ${type} AS sourceType, substr(je.source_id, 1, instr(je.source_id || ':', ':') - 1) AS sourceId, MAX(je.date) AS date,
      ${LINE_DOCUMENT_NUMBER} AS number, GROUP_CONCAT(DISTINCT a.name) AS accountNames, jl.description, ${net} AS amountMinor
    ${documents} AND ${type} IN (SELECT value FROM json_each(@visible))
    GROUP BY 1, 2 HAVING amountMinor <> 0
    ORDER BY date DESC, number DESC LIMIT ${PROJECT_OTHER_LIMIT}
  `).all({ side, project: projectId, visible: JSON.stringify(visible) }) as { sourceType: string; sourceId: string; date: string; number: string; accountNames: string; description: string; amountMinor: number }[] : [];
  return { rows, leftOut: visible.length < types.length };
}

export function getProjectProfitability(
  businessId: string,
  userId: string,
  filters: { dateFrom?: string; dateTo?: string; status?: string; customerId?: string; projectId?: string },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions = ["je.status = 'posted'", "a.type IN ('income', 'expense')"];
  const values: string[] = [];
  const dateFrom = validIsoDate(filters.dateFrom);
  const dateTo = reportEnd(filters.dateTo, filters.dateFrom);
  if (dateFrom) { conditions.push("je.date >= ?"); values.push(dateFrom); }
  conditions.push("je.date <= ?");
  values.push(dateTo);
  const outerConditions: string[] = [];
  if (filters.status && ["draft", "active", "on_hold", "completed", "cancelled"].includes(filters.status)) { outerConditions.push("p.status = ?"); values.push(filters.status); }
  if (filters.projectId) { outerConditions.push("p.id = ?"); values.push(filters.projectId); }
  if (filters.customerId) {
    outerConditions.push("(p.customer_id = ? OR EXISTS (SELECT 1 FROM project_customers pc WHERE pc.project_id = p.id AND pc.customer_id = ?))");
    values.push(filters.customerId, filters.customerId);
  }
  return sqlite.prepare(`
    WITH actuals AS (
      SELECT jl.project_id,
        SUM(CASE WHEN a.type = 'income' THEN jl.credit_minor - jl.debit_minor ELSE 0 END) AS revenue_minor,
        SUM(CASE WHEN a.type = 'expense' THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS cost_minor
      FROM journal_lines jl
      INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      INNER JOIN accounts a ON a.id = jl.account_id
      WHERE jl.project_id IS NOT NULL AND ${conditions.join(" AND ")}
      GROUP BY jl.project_id
    )
    SELECT p.id, p.code, p.name, p.status, p.customer_id, c.name AS customer_name,
      COALESCE(actuals.revenue_minor, 0) AS revenue_minor,
      COALESCE(actuals.cost_minor, 0) AS cost_minor
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN actuals ON actuals.project_id = p.id
    ${outerConditions.length ? `WHERE ${outerConditions.join(" AND ")}` : ""}
    ORDER BY p.code
  `).all(...values) as {
    id: string; code: string; name: string; status: ProjectStatus; customer_id: string | null;
    customer_name: string | null; revenue_minor: number; cost_minor: number;
  }[];
}

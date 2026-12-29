import { getBusinessDb } from "@/core/db/business";
import { reportEnd } from "@/modules/reports/report-periods";
import { validIsoDate } from "@/core/dates";
import type { ProjectStatus } from "./project-input";
import { convertToBase } from "@/modules/currency/conversion";
import { hasRate } from "@/modules/currency/rates";
import { listProjectCustomers } from "./project-service";
import { projectInvoiceFigures, projectOrderBacklogMinor, sumProjectInvoiceShares } from "./project-figures";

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
    SELECT i.id, i.internal_number AS number, i.invoice_date AS date, s.name AS party,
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
    SELECT d.id, d.${spec.number} AS number, d.${spec.date} AS date, p.name AS party,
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
  const orders = normalizeDocuments(purchaseOrders(sqlite, projectId), baseMinorUnit);
  const bills = normalizeDocuments(purchaseInvoices(sqlite, projectId), baseMinorUnit);
  // Each project's share of the invoices and bills it is on (shared with the Clients tab).
  const salesFigures = projectInvoiceFigures(sqlite, projectId, "sales");
  const purchaseFigures = projectInvoiceFigures(sqlite, projectId, "purchases");
  const receipts = salesFigures.settlements;
  const payments = purchaseFigures.settlements;
  const salesTotals = sumProjectInvoiceShares(salesFigures.invoices);
  const purchaseTotals = sumProjectInvoiceShares(purchaseFigures.invoices);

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

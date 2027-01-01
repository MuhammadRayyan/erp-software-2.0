import { assertHasLines } from "@/modules/documents/document-lines";
import { makeRoom, paymentsOnlyFor, putBack } from "@/modules/settlement/paid-document-edit";
import { EditQuestionError, type EditAnswers } from "@/modules/documents/edit-question";
import { chosenVoidDay, earliestInvoiceVoid, laterOf, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { countEdits, keepVersion } from "@/modules/history/history-service";
import { CORRECT_IT } from "@/lib/undo-words";
import { payCopyFromOriginal } from "@/modules/settlement/copy-credit";
import { listOpenCredits } from "@/modules/settlement/credit-sources";
import { openInvoicesToday } from "@/modules/reports/aging-service";
import { reportEnd } from "@/modules/reports/report-periods";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor } from "@/modules/payment-terms/terms";
import { assertUnchanged } from "@/modules/shared/record-version";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import { assertQuoteLinkable } from "@/modules/documents/engine/document-sql";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { linkProformaToInvoice, SALES_PROFORMA_SIDE, unlinkProformasOfInvoice } from "@/modules/proformas/proforma-engine";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { returnChequesOfCopy } from "@/modules/banking/invoice-cheques";
import { syncSalesOrderInvoicing } from "@/modules/sales-orders/order-invoicing";
import { cancelledWithNotes, notFullyCredited, releaseSalesQuoteIfUnused, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { assertCanBeInvoiced, assertDeliveriesKeepParty, assertDeliveriesOfOrder, deliveryVoidBlock, holdDeliveryLines, listInvoiceDeliveries, logDeliveries, moveDeliveriesToOrder, putOnInvoice, releaseDeliveries, returnDeliveries, suppliedOnInvoice, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { keptRecords, type KeptFrom } from "@/modules/documents/engine/kept-records";
import { buyerOnSave, logBuyerDetails } from "@/modules/documents/engine/buyer-details";
import { assertInvoiceEditable, invoiceEditLock } from "@/modules/documents/engine/invoice-edit-lock";
import { invoiceLineProjects, moveNotesWithInvoice } from "@/modules/documents/engine/note-project";
import { assertEditBillsOnce, assertKnowsJob, invoiceJob, salesInvoiceLinks } from "@/modules/documents/engine/job-documents";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { assertNoteNotNeeded, assertNotesStillFit, listInvoiceNotes, notesCancelling, notesOnInvoice, noteVoidBlock, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { assertMutationPermission, assertPostDraftPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import {
  customers,
  salesInvoiceLines,
  salesInvoices,
} from "@/core/db/business-schema";
import { addMinor, quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { postSalesInvoice } from "@/modules/accounting/services/invoice-posting-service";
import {
  describeAmendment,
  postingChangeBetween,
  keepLineIds,
  takeBackPosting,
  type DocumentSnapshot,
} from "@/modules/accounting/services/posting-amendment-service";
import { allocateNumber, hasDraftReference } from "@/modules/accounting/services/numbering-service";
import { addCustomerToProjects } from "@/modules/projects/project-clients";
import { effectiveProjectId, validateProjectReferences } from "@/modules/projects/project-validation";
import { keepSupplyEmirate, postedSupplyEmirate, moveTaxEntriesToProjects, renameTaxEntryParty, replaceTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked, overdueVatReturn } from "@/modules/tax/tax-lock-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { saveCustomFieldValuesInTransaction, saveLineCustomFieldValuesInTransaction, getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { invoiceInputSchema, type InvoiceInput } from "./invoice-input";
import type { ListSortDir } from "@/lib/list-query-params";
import {
  amountSearch,
  buildLikePattern,
  clampPositiveInt,
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
  pushInvoiceStatusConditions,
  resolveSortSql,
  SALES_ALLOCATED_BASE_EXPR,
  SALES_ALLOCATED_CTE,
  SALES_ALLOCATED_FOREIGN_EXPR, SALES_PAID_FOREIGN_EXPR,
  type InvoiceListSummary,
} from "@/modules/shared/list-query-helpers";
import { convertDocumentLinesToBase, minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { getBaseCurrency, getCurrency, partyStartCurrency } from "@/modules/currency/currency";
import { typedRateNote } from "@/modules/currency/rates";
import { correctedCopyRate, moveToRate, rateOfPostedEdit, rememberTypedRate, resolveRateSnapshot } from "@/modules/currency/validation";
import { calculateLines, calculationVersionFor, postedLinesOf, totalsForLines, type StoredLine, documentDiscountLineFields, documentDiscountOf, saveDocumentDiscountHeader, saveDocumentSections } from "@/modules/accounting/services/document-line-calculator";
import { getCustomerUnallocatedCredit, receiptConfig } from "@/modules/receipts/receipt-service";
import { takeBackClosedRests } from "@/modules/settlement/closed-rest-service";
import { coverWithSourceNotes } from "@/modules/settlement/note-credit";
import { applySettlementCredit } from "@/modules/settlement/settlement-service";
import { paymentStatusOf, type PaymentStatus } from "@/modules/shared/payment-status";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertSourceMutable } from "@/modules/documents/source-mutability";
import { recordEInvoiceAtPosting, recordSourceVoided } from "@/modules/einvoicing/outbox/document-service";
import { assignLineUnits } from "@/modules/units-of-measure/line-units";
import { sellerSnapshot, customerSnapshot } from "@/modules/shared/document-party-snapshot";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { evaluateApprovalRequirement, recordPendingApprovalInTransaction } from "@/modules/approvals/approval-policy";
import { addDaysIso, daysBetweenIso, validIsoDate } from "@/core/dates";

export type DocumentStatus = "draft" | "pending_approval" | "posted" | "void";
export type { PaymentStatus };
export type InvoiceSaveIntent = "draft" | "submit_approval" | "post";

/** What settles an invoice: the money that came in for it, and the credit used on it. */
export function settledForInvoice(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) {
  return sqlite
    .prepare(`
      SELECT
        COALESCE((SELECT SUM(ra.amount_minor) FROM receipt_allocations ra
          INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted'
          WHERE ra.sales_invoice_id = ?), 0) AS receivedMinor,
        COALESCE((SELECT SUM(scna.amount_minor) FROM sales_credit_note_allocations scna
          INNER JOIN sales_credit_notes scn ON scn.id = scna.credit_note_id AND scn.document_status = 'posted'
          WHERE scna.sales_invoice_id = ?), 0) AS creditedMinor
    `)
    .get(invoiceId, invoiceId) as { receivedMinor: number; creditedMinor: number };
}

export function allocatedForInvoice(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) {
  const { receivedMinor, creditedMinor } = settledForInvoice(sqlite, invoiceId);
  return receivedMinor + creditedMinor;
}


import { drizzle } from "drizzle-orm/better-sqlite3";
import * as businessSchema from "@/core/db/business-schema";

/**
 * Stores the payment instructions (payment means and the receiving bank
 * account). Runs inside the caller's transaction after the header is written.
 */
function savePaymentInstructions(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string, data: { paymentMeansCode?: string; paymentBankAccountId?: string }) {
  const bankAccountId = data.paymentBankAccountId || null;
  if (bankAccountId) {
    const account = sqlite.prepare("SELECT is_active, is_cash_account FROM bank_accounts WHERE id = ?").get(bankAccountId) as { is_active: number; is_cash_account: number } | undefined;
    if (!account || !account.is_active || account.is_cash_account) throw new Error("Choose an active bank account to receive the payment.");
  }
  sqlite.prepare("UPDATE sales_invoices SET payment_means_code = ?, payment_bank_account_id = ? WHERE id = ?")
    .run(data.paymentMeansCode || null, bankAccountId, invoiceId);
}

function insertLines(
  dbOrSqlite: ReturnType<typeof getBusinessDb>["db"] | ReturnType<typeof getBusinessDb>["sqlite"],
  invoiceId: string,
  lines: StoredLine[],
) {
  if (lines.length === 0) return;
  const db = "insert" in dbOrSqlite ? dbOrSqlite : drizzle(dbOrSqlite, { schema: businessSchema });
  const linesArray = lines.map((line) => ({
    id: line.id,
    invoiceId,
    description: line.description,
    descriptionRich: storedFormattedDescription(line),
    quantityMicros: line.quantityMicros,
    unitPriceMinor: line.unitPriceMinor,
    discountType: (line.discountType as "none" | "percentage" | "fixed") || "none",
    discountValue: line.discountValue || "0",
    salesAccountId: line.salesAccountId,
    taxCodeId: line.taxCodeId,
    projectId: line.projectId || null,
    itemId: line.itemId || null,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
    grossAmountMinor: line.grossAmountMinor,
    ...documentDiscountLineFields(line),
    ...line.linePart,
    position: line.lineIndex,
  }));
  db.insert(salesInvoiceLines).values(linesArray).run();
  assignLineUnits(db, "sales_invoice_lines", "invoice_id", invoiceId);
}


export type InvoiceListFilters = {
  status?: string;
  q?: string;
  customerId?: string;
  projectId?: string;
  /** Inclusive lower bound on invoice_date (YYYY-MM-DD). Invalid values are ignored. */
  from?: string;
  /** Inclusive upper bound on invoice_date (YYYY-MM-DD). Invalid values are ignored. */
  to?: string;
  sort?: string;
  dir?: ListSortDir;
  /** Maximum rows to return (server-side LIMIT). Used by the paginated list path. */
  take?: number;
  /** Number of rows to skip (server-side OFFSET). Used by the paginated list path. */
  skip?: number;
};

/**
 * Paginated invoice list result. The rows slice contains just the rows
 * for the requested page; `total` is the filtered count for the active filters
 * and `summary` holds database-wide aggregates over all matching rows.
 */
export type PaginatedInvoices = {
  rows: (ReturnType<typeof listInvoiceRows>[number] & { cancelledWithNote: boolean })[];
  total: number;
  summary: InvoiceListSummary;
  /** 1-indexed page number actually returned (clamped to the last valid page). */
  page: number;
  /** Rows per page that were requested. */
  pageSize: number;
  /** Total number of pages computed from `total` / `pageSize`. */
  totalPages: number;
};

function buildSalesInvoiceWhere(
  customerId: string | undefined,
  filters: InvoiceListFilters | undefined,
  businessToday: string,
) {
  const conditions: string[] = [];
  const values: Array<string | number> = [];
  const scopedCustomerId = customerId ?? (filters?.customerId?.trim() || undefined);
  if (scopedCustomerId) {
    conditions.push("i.customer_id = ?");
    values.push(scopedCustomerId);
  }
  const projectId = filters?.projectId?.trim();
  if (projectId) {
    conditions.push(
      "(EXISTS (SELECT 1 FROM sales_invoice_lines sil WHERE sil.invoice_id = i.id AND COALESCE(sil.project_id, i.project_id) = ?) OR (i.project_id = ? AND NOT EXISTS (SELECT 1 FROM sales_invoice_lines sil WHERE sil.invoice_id = i.id)))",
    );
    values.push(projectId, projectId);
  }
  const { unposted } = pushInvoiceStatusConditions(filters?.status, {
    tableAlias: "i",
    allocatedExpr: SALES_ALLOCATED_FOREIGN_EXPR,
    paymentsExpr: SALES_PAID_FOREIGN_EXPR,
    businessToday,
    conditions,
    values,
  });
  const likePattern = buildLikePattern(filters?.q);
  if (likePattern) {
    const amount = amountSearch(filters?.q, ["i.total_minor"], "(SELECT minor_unit FROM currencies WHERE code = i.currency_code)");
    conditions.push(
      // The invoice number, customer, customer PO no., subject, the order it is part of or the total.
      "(lower(i.invoice_number) LIKE ? ESCAPE '\\' OR lower(c.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(i.reference, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE((SELECT so.order_number FROM sales_orders so WHERE so.id = i.sales_order_id), '')) LIKE ? ESCAPE '\\' OR lower(CONCAT_WS(' ', i.subject, i.draft_number)) LIKE ? ESCAPE '\\'" + (amount ? ` OR ${amount.sql})` : ")"),
    );
    values.push(likePattern, likePattern, likePattern, likePattern, likePattern, ...(amount?.values ?? []));
  }
  const dateFrom = validIsoDate(filters?.from);
  const dateTo = validIsoDate(filters?.to);
  if (dateFrom) {
    conditions.push("i.invoice_date >= ?");
    values.push(dateFrom);
  }
  if (dateTo) {
    conditions.push("i.invoice_date <= ?");
    values.push(dateTo);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, values, unposted };
}

export function listInvoiceFilterOptions(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const customerRows = sqlite
    .prepare(
      `SELECT DISTINCT c.id, c.name
       FROM customers c
       INNER JOIN sales_invoices i ON i.customer_id = c.id
       ORDER BY c.name ASC`,
    )
    .all() as Array<{ id: string; name: string }>;
  const projectRows = sqlite
    .prepare(
      `SELECT p.id, p.name
       FROM projects p
       WHERE EXISTS (SELECT 1 FROM sales_invoices i WHERE i.project_id = p.id)
          OR EXISTS (SELECT 1 FROM sales_invoice_lines l WHERE l.project_id = p.id)
       ORDER BY p.name ASC`,
    )
    .all() as Array<{ id: string; name: string }>;
  return {
    customers: customerRows.map((c) => [c.id, c.name] as [string, string]),
    projects: projectRows.map((p) => [p.id, p.name] as [string, string]),
  };
}

/**
 * Paginated list of invoices for the list page with SQL-driven filtering,
 * sorting, and DB-wide multi-currency totals across all matching rows.
 */
export function listInvoicesPaginated(
  businessId: string,
  userId: string,
  filters: InvoiceListFilters & { page?: number; pageSize?: number } = {},
): PaginatedInvoices {
  const { sqlite } = getBusinessDb(businessId, userId);
  const page = clampPositiveInt(filters.page, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampPositiveInt(filters.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);
  const businessToday = getBusinessTodayIso();
  const { where, values, unposted } = buildSalesInvoiceWhere(undefined, filters, businessToday);

  const unfilteredRow = sqlite.prepare("SELECT COUNT(*) AS total FROM sales_invoices").get() as { total: number };
  const summaryRows = sqlite
    .prepare(`
      WITH ${SALES_ALLOCATED_CTE}
      SELECT
        i.currency_code,
        cur.minor_unit AS currency_minor_unit,
        COUNT(*) AS row_count,
        SUM(CASE WHEN i.document_status = 'posted' THEN 1 ELSE 0 END) AS posted_count,
        SUM(CASE WHEN ? = 1 OR i.document_status = 'posted' THEN i.total_minor ELSE 0 END) AS total_minor,
        SUM(CASE WHEN i.document_status = 'posted' THEN MAX(0, i.total_minor - (${SALES_ALLOCATED_FOREIGN_EXPR})) ELSE 0 END) AS balance_minor,
        SUM(CASE WHEN i.document_status = 'posted' AND i.total_minor > (${SALES_ALLOCATED_FOREIGN_EXPR}) AND i.due_date < ? THEN 1 ELSE 0 END) AS overdue_count
      FROM sales_invoices i
      INNER JOIN customers c ON c.id = i.customer_id
      INNER JOIN currencies cur ON cur.code = i.currency_code
      LEFT JOIN receipt_alloc ra ON ra.invoice_id = i.id
      LEFT JOIN credit_alloc ca ON ca.invoice_id = i.id
      ${where}
      GROUP BY i.currency_code, cur.minor_unit
      ORDER BY i.currency_code ASC
    `)
    .all(unposted ? 1 : 0, businessToday, ...values) as Array<{
    currency_code: string;
    currency_minor_unit: number;
    row_count: number;
    posted_count: number;
    total_minor: number;
    balance_minor: number;
    overdue_count: number;
  }>;

  const filteredTotal = summaryRows.reduce((sum, row) => sum + Number(row.row_count || 0), 0);
  const overdueCount = summaryRows.reduce((sum, row) => sum + Number(row.overdue_count || 0), 0);
  const summary: InvoiceListSummary = {
    unfilteredTotal: unfilteredRow.total,
    unposted,
    filteredTotal,
    overdueCount,
    currencyTotals: summaryRows.map((row) => ({
      currencyCode: row.currency_code,
      currencyMinorUnit: row.currency_minor_unit,
      totalMinor: Number(row.total_minor || 0),
      balanceMinor: Number(row.balance_minor || 0),
      hasPosted: Number(row.posted_count || 0) > 0,
    })),
  };

  const maxPage = Math.max(1, Math.ceil(filteredTotal / pageSize));
  const effectivePage = Math.min(page, maxPage);
  const offset = (effectivePage - 1) * pageSize;
  const rows = listInvoiceRows(businessId, userId, undefined, { ...filters, take: pageSize, skip: offset });
  const cancelled = cancelledWithNotes(sqlite, SALES_ORDER_SIDE, rows.map((row) => row.id));
  return { rows: rows.map((row) => ({ ...row, cancelledWithNote: cancelled.has(row.id) })), total: filteredTotal, summary, page: effectivePage, pageSize, totalPages: maxPage };
}

function listInvoiceRows(
  businessId: string,
  userId: string,
  customerId?: string,
  filters?: InvoiceListFilters,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const businessToday = getBusinessTodayIso();
  const { where, values } = buildSalesInvoiceWhere(customerId, filters, businessToday);
  const sortColumns: Record<string, string> = {
    invoiceNumber: "i.invoice_number",
    reference: "COALESCE(i.reference, '')",
    customerName: "c.name",
    orderNumber: "COALESCE((SELECT so.order_number FROM sales_orders so WHERE so.id = i.sales_order_id), '')",
    invoiceDate: "i.invoice_date",
    dueDate: "i.due_date",
    totalMinor: "i.total_minor",
    balanceMinor: `CASE WHEN i.document_status = 'posted' THEN MAX(0, i.total_minor - (${SALES_ALLOCATED_FOREIGN_EXPR})) ELSE 0 END`,
    documentStatus: "i.document_status",
    paymentStatus: `CASE WHEN i.document_status <> 'posted' THEN 5 WHEN i.total_minor <= (${SALES_ALLOCATED_FOREIGN_EXPR}) THEN 4 WHEN i.due_date < '${businessToday}' THEN 1 WHEN (${SALES_PAID_FOREIGN_EXPR}) > 0 THEN 2 ELSE 3 END`,
  };
  const orderByClause = resolveSortSql(
    filters?.sort,
    filters?.dir,
    sortColumns,
    "i.invoice_date DESC, i.created_at DESC, i.rowid DESC",
  );
  const limitClause = filters?.take !== undefined && Number.isFinite(filters.take) && filters.take >= 0 ? `LIMIT ${Math.floor(filters.take)}` : "";
  const offsetClause = filters?.skip !== undefined && Number.isFinite(filters.skip) && filters.skip >= 0 ? `OFFSET ${Math.floor(filters.skip)}` : "";
  const pagination = `${limitClause} ${offsetClause}`.trim();
  const rows = sqlite
    .prepare(`
      WITH ${SALES_ALLOCATED_CTE},
      inv_projects AS (
        SELECT l.invoice_id, GROUP_CONCAT(DISTINCT COALESCE(l.project_id, si.project_id)) AS project_ids
        FROM sales_invoice_lines l
        INNER JOIN sales_invoices si ON si.id = l.invoice_id
        GROUP BY l.invoice_id
      )
      SELECT i.id, i.invoice_number, i.customer_id, c.name AS customer_name, c.email AS customer_email,
             i.invoice_date, i.due_date, i.total_minor, i.base_total_minor, i.currency_code,
             cur.minor_unit AS currency_minor_unit,
             i.exchange_rate_to_base, i.exchange_rate_date, i.exchange_rate_source, i.document_status,
             i.updated_at, i.reference, i.sales_order_id,
             (SELECT so.order_number FROM sales_orders so WHERE so.id = i.sales_order_id) AS order_number,
             COALESCE(ip.project_ids, i.project_id) AS project_ids,
             (${SALES_ALLOCATED_FOREIGN_EXPR}) AS allocated_minor,
             (${SALES_PAID_FOREIGN_EXPR}) AS paid_minor,
             (${SALES_ALLOCATED_BASE_EXPR}) AS allocated_base_minor
      FROM sales_invoices i
      INNER JOIN customers c ON c.id = i.customer_id
      INNER JOIN currencies cur ON cur.code = i.currency_code
      LEFT JOIN receipt_alloc ra ON ra.invoice_id = i.id
      LEFT JOIN credit_alloc ca ON ca.invoice_id = i.id
      LEFT JOIN inv_projects ip ON ip.invoice_id = i.id
      ${where}
      ORDER BY ${orderByClause}
      ${pagination}
    `)
    .all(...values) as {
      id: string;
      invoice_number: string;
      customer_id: string;
      customer_name: string;
      customer_email: string | null;
      invoice_date: string;
      due_date: string;
      total_minor: number;
      base_total_minor: number;
      currency_code: string;
      currency_minor_unit: number;
      exchange_rate_to_base: string;
      exchange_rate_date: string;
      exchange_rate_source: string;
      document_status: DocumentStatus;
      updated_at: string;
      reference: string | null;
      sales_order_id: string | null;
      order_number: string | null;
      allocated_minor: number;
      paid_minor: number;
      allocated_base_minor: number;
      project_ids: string | null;
    }[];
  const referencedProjectIds = Array.from(
    new Set(rows.flatMap((row) => row.project_ids?.split(",").filter(Boolean) ?? [])),
  );
  const projectById = new Map<string, { id: string; code: string; name: string }>();
  if (referencedProjectIds.length > 0) {
    const placeholders = referencedProjectIds.map(() => "?").join(", ");
    const projects = sqlite
      .prepare(`SELECT id, code, name FROM projects WHERE id IN (${placeholders})`)
      .all(...referencedProjectIds) as { id: string; code: string; name: string }[];
    for (const project of projects) projectById.set(project.id, project);
  }
  return rows.map((row) => {
    const projectIds = row.project_ids?.split(",").filter(Boolean) ?? [];
    return {
      id: row.id,
      invoiceNumber: row.invoice_number,
      customerId: row.customer_id,
      customerName: row.customer_name,
      customerEmail: row.customer_email ?? null,
      invoiceDate: row.invoice_date,
      dueDate: row.due_date,
      totalMinor: row.total_minor,
      baseTotalMinor: row.base_total_minor,
      currencyCode: row.currency_code,
      currencyMinorUnit: row.currency_minor_unit,
      exchangeRateToBase: row.exchange_rate_to_base,
      exchangeRateDate: row.exchange_rate_date,
      exchangeRateSource: row.exchange_rate_source,
      allocatedMinor: row.allocated_minor,
      balanceMinor: row.document_status === "posted" ? row.total_minor - row.allocated_minor : 0,
      baseBalanceMinor: row.document_status === "posted" ? row.base_total_minor - row.allocated_base_minor : 0,
      documentStatus: row.document_status,
      paymentStatus: paymentStatusOf({ documentStatus: row.document_status, totalMinor: row.total_minor, settledMinor: row.allocated_minor, ownNotesMinor: row.allocated_minor - row.paid_minor, dueDate: row.due_date }),
      projectIds,
      projectNames: projectIds.map((id) => projectById.get(id)?.name ?? id),
      updatedAt: row.updated_at,
      /** The customer's PO number. */
      reference: row.reference ?? "",
      /** The sales order the invoice is part of. */
      orderId: row.sales_order_id ?? null,
      orderNumber: row.order_number ?? null,
    };
  });
}

export function listInvoices(businessId: string, userId: string, filters?: InvoiceListFilters) {
  return listInvoiceRows(businessId, userId, undefined, filters);
}

/**
 * Posted invoices for a picker, plus the invoice a document is already linked
 * to when it is no longer posted (voided since), so the edit form still shows it.
 */
export function listPostedInvoicesKeeping(businessId: string, userId: string, linkedInvoiceId?: string | null): { id: string; invoiceNumber: string; customerId: string }[] {
  const posted = listInvoices(businessId, userId, { status: "document:posted" })
    .filter((row) => row.documentStatus === "posted")
    .map((row) => ({ id: row.id, invoiceNumber: row.invoiceNumber, customerId: row.customerId }));
  if (!linkedInvoiceId || posted.some((row) => row.id === linkedInvoiceId)) return posted;
  const linked = getBusinessDb(businessId, userId).sqlite
    .prepare("SELECT id, invoice_number AS invoiceNumber, customer_id AS customerId FROM sales_invoices WHERE id = ?")
    .get(linkedInvoiceId) as { id: string; invoiceNumber: string; customerId: string } | undefined;
  return linked ? [...posted, linked] : posted;
}

export function listInvoicesForCustomer(businessId: string, userId: string, customerId: string) {
  return listInvoiceRows(businessId, userId, customerId);
}

type OverviewRecentInvoice = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  invoiceDate: string;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  documentStatus: DocumentStatus;
  paymentStatus: PaymentStatus | null;
};

export type OverviewInvoiceMetrics = {
  /** Invoices less credit notes, each by its own date: a corrected invoice counts once. */
  salesBaseMinor: number;
  /** Without those that credit notes cancelled in full. */
  salesCount: number;
  outstandingBaseMinor: number;
  openCount: number;
  overdueBaseMinor: number;
  overdueCount: number;
  recentInvoices: OverviewRecentInvoice[];
};

/**
 * Aggregate Overview KPI totals (period sales, open receivables, overdue) in SQLite
 * and load only the 6 most recent sales invoices, avoiding an unbounded `listInvoices()` scan.
 */
export function getOverviewInvoiceMetrics(
  businessId: string,
  userId: string,
  filters?: { from?: string; to?: string },
): OverviewInvoiceMetrics {
  const { sqlite } = getBusinessDb(businessId, userId);
  const dateFrom = validIsoDate(filters?.from) ?? null;
  const dateTo = reportEnd(filters?.to, filters?.from);

  const sales = sqlite
    .prepare(`
      SELECT
        COALESCE((SELECT SUM(i.base_subtotal_minor) FROM sales_invoices i
            WHERE i.document_status = 'posted' AND (@from IS NULL OR i.invoice_date >= @from) AND i.invoice_date <= @to), 0)
          - COALESCE((SELECT SUM(cn.base_subtotal_minor) FROM sales_credit_notes cn
              WHERE cn.document_status = 'posted' AND (@from IS NULL OR cn.date >= @from) AND cn.date <= @to), 0) AS salesBaseMinor,
        (SELECT COUNT(*) FROM sales_invoices si
          WHERE si.document_status = 'posted' AND (@from IS NULL OR si.invoice_date >= @from) AND si.invoice_date <= @to
            AND ${notFullyCredited(SALES_ORDER_SIDE)}) AS salesCount
    `)
    .get({ from: dateFrom, to: dateTo }) as { salesBaseMinor: number; salesCount: number };
  // The open invoices of the receivables ageing, so the cards and the reports say the same today.
  const open = openInvoicesToday(businessId, userId);
  const overdue = open.filter((row) => row.overdue_minor > 0);

  const recentRows = sqlite
    .prepare(`
      WITH ${SALES_ALLOCATED_CTE}
      SELECT
        i.id,
        i.invoice_number,
        c.name AS customer_name,
        i.invoice_date,
        i.due_date,
        i.total_minor,
        i.currency_code,
        cur.minor_unit AS currency_minor_unit,
        i.document_status,
        (${SALES_ALLOCATED_FOREIGN_EXPR}) AS allocated_minor,
        (${SALES_PAID_FOREIGN_EXPR}) AS paid_minor
      FROM sales_invoices i
      INNER JOIN customers c ON c.id = i.customer_id
      INNER JOIN currencies cur ON cur.code = i.currency_code
      LEFT JOIN receipt_alloc ra ON ra.invoice_id = i.id
      LEFT JOIN credit_alloc ca ON ca.invoice_id = i.id
      ORDER BY i.invoice_date DESC, i.created_at DESC, i.rowid DESC
      LIMIT 6
    `)
    .all() as Array<{
    id: string;
    invoice_number: string;
    customer_name: string;
    invoice_date: string;
    due_date: string;
    total_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    document_status: DocumentStatus;
    allocated_minor: number;
    paid_minor: number;
  }>;

  return {
    ...sales,
    outstandingBaseMinor: addMinor(open.map((row) => row.base_carrying_minor)),
    openCount: open.length,
    overdueBaseMinor: addMinor(overdue.map((row) => row.base_carrying_minor)),
    overdueCount: overdue.length,
    recentInvoices: recentRows.map((row) => ({
      id: row.id,
      invoiceNumber: row.invoice_number,
      customerName: row.customer_name,
      invoiceDate: row.invoice_date,
      totalMinor: row.total_minor,
      currencyCode: row.currency_code,
      currencyMinorUnit: row.currency_minor_unit,
      documentStatus: row.document_status,
      paymentStatus: paymentStatusOf({ documentStatus: row.document_status, totalMinor: row.total_minor, settledMinor: row.allocated_minor, ownNotesMinor: row.allocated_minor - row.paid_minor, dueDate: row.due_date }),
    })),
  };
}

export function getInvoice(businessId: string, userId: string, invoiceId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db
    .select({ invoice: salesInvoices, customer: customers })
    .from(salesInvoices)
    .innerJoin(customers, eq(customers.id, salesInvoices.customerId))
    .where(eq(salesInvoices.id, invoiceId))
    .get();
  if (!header) return null;
  const lines = context.db
    .select()
    .from(salesInvoiceLines)
    .where(eq(salesInvoiceLines.invoiceId, invoiceId))
    .orderBy(asc(salesInvoiceLines.position))
    .all();
  const lineAccountIds = [...new Set(lines.map(l => l.salesAccountId))];
  const lineTaxCodeIds = [...new Set(lines.map(l => l.taxCodeId))];
  const lineItemIds = [...new Set(lines.map(l => l.itemId).filter(Boolean))] as string[];
  const projectIds = [...new Set([header.invoice.projectId, ...lines.map(l => l.projectId)].filter(Boolean))] as string[];

  const accountRows = lineAccountIds.length > 0
    ? context.sqlite.prepare(`SELECT id, name FROM accounts WHERE id IN (${lineAccountIds.map(() => '?').join(',')})`).all(...lineAccountIds) as { id: string; name: string }[]
    : [];
  const taxCodeRows = lineTaxCodeIds.length > 0
    ? context.sqlite.prepare(`SELECT id, name, rate_basis_points FROM tax_codes WHERE id IN (${lineTaxCodeIds.map(() => '?').join(',')})`).all(...lineTaxCodeIds) as { id: string; name: string; rate_basis_points: number }[]
    : [];
  const projectRows = projectIds.length > 0
    ? context.sqlite.prepare(`SELECT id, code, name FROM projects WHERE id IN (${projectIds.map(() => '?').join(',')})`).all(...projectIds) as { id: string; code: string; name: string }[]
    : [];
  const itemRows = lineItemIds.length > 0
    ? context.sqlite.prepare(`SELECT id, sku, name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit_name, item_type AS itemType FROM inventory_items WHERE id IN (${lineItemIds.map(() => '?').join(',')})`).all(...lineItemIds) as { id: string; sku: string | null; name: string; unit_name: string; itemType: string }[]
    : [];

  const accountById = new Map(accountRows.map((account) => [account.id, account]));
  const taxCodeById = new Map(taxCodeRows.map((taxCode) => [taxCode.id, taxCode]));
  const projectById = new Map(projectRows.map((project) => [project.id, project]));
  const itemById = new Map(itemRows.map((item) => [item.id, item]));
  const deliveredByLine = suppliedOnInvoice(context.sqlite, SALES_FULFILMENT, invoiceId, lines.map((line) => ({ id: line.id, item_id: line.itemId, quantity_micros: line.quantityMicros })));
  const allocatedMinor = allocatedForInvoice(context.sqlite, invoiceId);
  const receipts = context.sqlite
    .prepare(`
      SELECT r.id, r.receipt_number, r.date, r.amount_minor, r.reference, ra.id AS allocation_id, ra.amount_minor AS allocated_minor
      FROM receipt_allocations ra
      INNER JOIN receipts r ON r.id = ra.receipt_id
      WHERE ra.sales_invoice_id = ? AND r.document_status = 'posted'
      ORDER BY r.date DESC, r.created_at DESC
    `)
    .all(invoiceId) as {
      id: string;
      receipt_number: string;
      date: string;
      amount_minor: number;
      reference: string | null;
      allocated_minor: number;
      allocation_id: string;
    }[];
  const journal = context.sqlite
    .prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'sales_invoice' AND source_id = ?")
    .get(invoiceId) as { id: string; entry_number: string } | undefined;
  const reversalJournal = context.sqlite
    .prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'sales_invoice_void' AND source_id = ?")
    .get(invoiceId) as { id: string; entry_number: string } | undefined;
  const creditNotes = listInvoiceNotes(context.sqlite, SALES_NOTES, invoiceId);
  const cancelledBy = header.invoice.documentStatus === "posted" ? notesCancelling(creditNotes, header.invoice.totalMinor) : [];
  const ownNotes = notesOnInvoice(creditNotes);
  const lineCustomFieldsMap = getCustomFieldValuesForEntities(
    businessId,
    userId,
    "sales_invoice_line",
    lines.map((l) => l.id),
  );
  return {
    ...header,
    project: header.invoice.projectId ? projectById.get(header.invoice.projectId) ?? null : null,
    lines: lines.map((line) => ({
      ...line,
      item: line.itemId ? itemById.get(line.itemId) ?? null : null,
      deliveredMicros: deliveredByLine.get(line.id) ?? 0,
      remainingToDeliverMicros: Math.max(0, line.quantityMicros - (deliveredByLine.get(line.id) ?? 0)),
      salesAccount: accountById.get(line.salesAccountId) ?? null,
      taxCode: taxCodeById.get(line.taxCodeId) ?? null,
      project: effectiveProjectId(line.projectId, header.invoice.projectId) ? projectById.get(effectiveProjectId(line.projectId, header.invoice.projectId)!) ?? null : null,
      customFields: lineCustomFieldsMap.get(line.id) ?? {},
    })),
    allocatedMinor,
    balanceMinor:
      header.invoice.documentStatus === "posted"
        ? Math.max(0, header.invoice.totalMinor - allocatedMinor)
        : 0,
    paymentStatus: paymentStatusOf({
      documentStatus: header.invoice.documentStatus,
      totalMinor: header.invoice.totalMinor,
      settledMinor: allocatedMinor,
      ownNotesMinor: ownNotes.totalMinor,
      dueDate: header.invoice.dueDate,
    }),
    /** The posted credit notes on the invoice itself and what they took off its balance; empty when they cancel it. */
    lessNotes: cancelledBy.length ? null : ownNotes,
    receipts: receipts.map((receipt) => ({
      id: receipt.id,
      receiptNumber: receipt.receipt_number,
      date: receipt.date,
      amountMinor: receipt.amount_minor,
      allocatedMinor: receipt.allocated_minor,
      allocationId: receipt.allocation_id,
      reference: receipt.reference,
    })),
    /** Credit notes issued against the invoice or applied to it, drafts and voided ones too. */
    creditNotes,
    /** The posted credit notes that cancel it in full, paid or not; empty when it still stands. */
    cancelledBy,
    journal: journal ? { id: journal.id, entryNumber: journal.entry_number } : null,
    reversalJournal: reversalJournal ? { id: reversalJournal.id, entryNumber: reversalJournal.entry_number } : null,
    /** How often it was changed after posting. */
    edits: countEdits(context.sqlite, "sales_invoice", invoiceId),
    deliveryNotes: listInvoiceDeliveries(context.sqlite, SALES_FULFILMENT, invoiceId),
    /** Why only its due date, reference and wording can be edited, or null. */
    editLock: invoiceEditLock(context.sqlite, SALES_FULFILMENT, header.invoice),
    linkedOrder: header.invoice.salesOrderId
      ? (context.sqlite.prepare("SELECT id, order_number, document_status, sales_quote_id FROM sales_orders WHERE id = ?").get(header.invoice.salesOrderId) as { id: string; order_number: string; document_status: string; sales_quote_id: string | null } | undefined)
      : undefined,
    linkedQuote: header.invoice.quoteId
      ? (context.sqlite.prepare("SELECT id, quote_number, document_status FROM sales_quotes WHERE id = ?").get(header.invoice.quoteId) as { id: string; quote_number: string; document_status: string } | undefined)
      : header.invoice.salesOrderId
      ? (context.sqlite.prepare("SELECT sq.id, sq.quote_number, sq.document_status FROM sales_quotes sq INNER JOIN sales_orders so ON so.sales_quote_id = sq.id WHERE so.id = ?").get(header.invoice.salesOrderId) as { id: string; quote_number: string; document_status: string } | undefined)
      : undefined,
  };
}

/** An invoice made from an order also belongs to the order's quote. */
function quoteOfOrder(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], orderId: string | null): string | null {
  if (!orderId) return null;
  return (sqlite.prepare("SELECT sales_quote_id FROM sales_orders WHERE id = ?").get(orderId) as { sales_quote_id: string | null } | undefined)?.sales_quote_id ?? null;
}

/** What a posted invoice's own lines and projects are, for its edit and its corrected copy: they may be inactive since. */
function postedVersionOf(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string | null | undefined) {
  const postedLines = postedLinesOf(sqlite, "sales_invoice_lines", invoiceId);
  const projectId = invoiceId ? (sqlite.prepare("SELECT project_id FROM sales_invoices WHERE id = ?").pluck().get(invoiceId) as string | null) : null;
  return { postedLines, keptProjectIds: [projectId, ...postedLines.map((line) => line.projectId)] };
}

/** What the saved invoice, and the documents it is made from, use already. */
const keptOf = (sqlite: ReturnType<typeof getBusinessDb>["sqlite"], data: { salesOrderId?: string; quoteId?: string; deliveryNoteId?: string; salesProformaId?: string }, invoiceId?: string, copiedFrom?: KeptFrom) =>
  keptRecords(sqlite, [...(copiedFrom ? [copiedFrom] : []), ["sales_invoices", invoiceId], ["sales_orders", data.salesOrderId], ["sales_quotes", data.quoteId], ["delivery_notes", data.deliveryNoteId], ["sales_proformas", data.salesProformaId]]);

/**
 * Checks a new link from an invoice to a sales order: the customer's own,
 * issued (active, or completed: an order can be invoiced above its amount, as
 * in Manager), not a draft, a replaced revision or cancelled, and in the
 * invoice's currency. An invoice already on the order (being edited or posted)
 * or the corrected copy of one keeps its link whatever the order's state.
 */
function assertOrderLinkable(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  orderId: string,
  invoice: { customerId: string; currencyCode: string; keepsLinkOf?: (string | null | undefined)[] },
) {
  const order = sqlite.prepare("SELECT order_number, customer_id, currency_code, document_status FROM sales_orders WHERE id = ?").get(orderId) as
    | { order_number: string; customer_id: string; currency_code: string; document_status: string }
    | undefined;
  if (!order) throw new Error("The sales order was not found.");
  if (order.customer_id !== invoice.customerId) throw new Error(`Sales order ${order.order_number} belongs to another customer.`);
  const keeps = (invoice.keepsLinkOf ?? []).filter(Boolean) as string[];
  if (keeps.some((id) => sqlite.prepare("SELECT 1 FROM sales_invoices WHERE id = ? AND sales_order_id = ?").get(id, orderId))) return;
  if (order.document_status === "cancelled") throw new Error(`Sales order ${order.order_number} is cancelled.`);
  if (order.document_status === "draft" || order.document_status === "pending_approval") throw new Error(`Sales order ${order.order_number} is a draft: issue it before invoicing it.`);
  if (order.document_status === "superseded") throw new Error(`Sales order ${order.order_number} was replaced by a newer revision: invoice the current one.`);
  if (order.currency_code !== invoice.currencyCode) throw new Error(`The invoice must be in the sales order's currency (${order.currency_code}).`);
}


export function createInvoice(
  businessId: string,
  userId: string,
  input: InvoiceInput,
  intent: InvoiceSaveIntent,
  customFieldValues?: Record<string, string>,
  /** Corrected copy: the invoice this one replaces. */
  options: { replacesInvoiceId?: string; /** What it was copied from: the projects of that stay usable. */ copiedFrom?: KeptFrom } = {},
) {
  assertSavePermission(businessId, userId, "sales", undefined, "draft");
  const data = invoiceInputSchema.parse(input);
  if (intent !== "draft") assertHasLines(data.lines);
  const context = getBusinessDb(businessId, userId);
  const customer = context.db.select().from(customers).where(eq(customers.id, data.customerId)).get();
  if (!customer) throw new Error("Customer not found.");
  const taxDate = data.taxDate || data.invoiceDate;
  const kept = keptOf(context.sqlite, data, options.replacesInvoiceId, options.copiedFrom);
  const rateInput = {
    currencyCode: input.currencyCode ?? partyStartCurrency(context.sqlite, customer.defaultCurrencyCode),
    // Also what the customer paid in before there was an invoice.
    follows: [...kept.currencyCodes, ...(data.currencyCode && data.currencyCode !== getBaseCurrency(context.sqlite).code ? listOpenCredits(context.sqlite, "customer", data.customerId).map((credit) => credit.currencyCode) : [])],
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    relevantDate: taxDate,
    taxCodeIds: data.lines.map((line) => line.taxCodeId),
    enforceVatPolicy: true,
    draft: intent === "draft",
  };
  const rate = resolveRateSnapshot(context.sqlite, rateInput);
  const { postedLines, keptProjectIds } = postedVersionOf(context.sqlite, options.replacesInvoiceId);
  validateProjectReferences(context.sqlite, { headerProjectId: data.projectId, lineProjectIds: data.lines.map((line) => line.projectId), keptProjectIds: [...keptProjectIds, ...kept.projectIds] });
  const lines = calculateLines(context.sqlite, data.lines, rate.currencyMinorUnit, { accountTypeFilter: "income", taxDirection: "sales", supportItems: true, accountFieldOnLine: "salesAccountId", amountsIncludeTax: data.amountsIncludeTax, documentDiscount: documentDiscountOf(data), postedLines });
  const totals = totalsForLines(lines);
  const base = convertDocumentLinesToBase(lines, rate);

  const approvalEval =
    intent === "draft"
      ? { requiresApproval: false, requireCheckerSeparation: true }
      : evaluateApprovalRequirement(businessId, userId, "sales_invoice", base.baseTotalMinor, context.sqlite);
  const effectiveIntent: InvoiceSaveIntent =
    intent === "draft"
      ? "draft"
      : intent === "submit_approval" || approvalEval.requiresApproval
        ? "submit_approval"
        : "post";
  if (effectiveIntent === "post") {
    assertMutationPermission(businessId, userId, "sales", "post");
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  let recordedInvoiceNumber = "";
  let invoicedDeliveries: Delivery[] = [];
  let copiedProforma: { id: string; number: string } | null = null;
  const effectiveSalesOrderId = data.salesOrderId || null;
  const effectiveQuoteId = data.quoteId || quoteOfOrder(context.sqlite, effectiveSalesOrderId) || null;
  if (data.quoteId && data.quoteId !== quoteOfOrder(context.sqlite, effectiveSalesOrderId)) {
    assertQuoteLinkable(context.sqlite, { table: "sales_quotes", id: data.quoteId, partyColumn: "customer_id", partyId: data.customerId });
  }

  const seller = sellerSnapshot(context.sqlite, getBusinessProfile(businessId, userId), taxDate);
  const buyer = customerSnapshot(context.sqlite, data.customerId);
  const { legalName: sellerLegalName, trn: sellerTrn, address: sellerAddress } = seller;
  const { legalName: customerLegalName, trn: customerTrn, address: customerAddress } = buyer;

  context.sqlite.transaction(() => {
    if (data.deliveryNoteId) assertCanBeInvoiced(context.sqlite, SALES_FULFILMENT, data.deliveryNoteId);
    if (data.known) assertKnowsJob(invoiceJob(context.sqlite, SALES_FULFILMENT, salesInvoiceLinks(data)), data.known, salesInvoiceLinks(data));
    if (effectiveIntent === "post") {
      rememberTypedRate(context.sqlite, businessId, userId, rate, rateInput);
      assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
    }
    // D1: only a posted invoice takes a fiscal number; drafts and invoices awaiting
    // approval carry a draft reference until they are posted.
    const isDraftReference = effectiveIntent !== "post";
    addCustomerToProjects(context.sqlite, businessId, userId, data.customerId, [data.projectId, ...data.lines.map((line) => line.projectId)], { module: "sales" });
    assertDocumentCapacity(businessId, context.sqlite, "sales_invoices");
    const invoiceNumber = allocateNumber(context.sqlite, isDraftReference ? "invoiceDraft" : "invoice");
    recordedInvoiceNumber = invoiceNumber;
    context.sqlite
      .prepare(`
        INSERT INTO sales_invoices (
          id, invoice_number, customer_id, invoice_date, tax_date, supply_emirate, due_date, reference, subject,
          project_id, document_status, subtotal_minor, tax_minor, total_minor,
          currency_code, exchange_rate_to_base, exchange_rate_date, exchange_rate_source,
          base_subtotal_minor, base_tax_minor, base_total_minor, notes, terms,
          sales_order_id, quote_id, amounts_include_tax,
          seller_legal_name, seller_trn, seller_address,
          customer_legal_name, customer_trn, customer_address,
          created_by, created_at, updated_at, posted_at, voided_at, replaces_invoice_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
      `)
      .run(
        id,
        invoiceNumber,
        data.customerId,
        data.invoiceDate,
        taxDate,
        data.supplyEmirate || null,
        data.dueDate,
        data.reference || null,
        data.subject || null,
        data.projectId || null,
        totals.subtotalMinor,
        totals.taxMinor,
        totals.totalMinor,
        rate.currencyCode,
        rate.exchangeRateToBase,
        rate.exchangeRateDate,
        rate.exchangeRateSource,
        base.baseSubtotalMinor,
        base.baseTaxMinor,
        base.baseTotalMinor,
        data.notes || null,
        data.terms || null,
        effectiveSalesOrderId,
        effectiveQuoteId,
        data.amountsIncludeTax ? 1 : 0,
        sellerLegalName || null,
        sellerTrn || null,
        sellerAddress || null,
        customerLegalName || null,
        customerTrn || null,
        customerAddress || null,
        userId,
        now,
        now,
        options.replacesInvoiceId || null,
      );
    if (isDraftReference) context.sqlite.prepare("UPDATE sales_invoices SET draft_number = ? WHERE id = ?").run(invoiceNumber, id);
    saveDocumentDiscountHeader(context.sqlite, "sales_invoices", id, documentDiscountOf(data), lines, Boolean(data.amountsIncludeTax));
    saveDocumentSections(context.sqlite, "sales_invoices", id, data);
    insertLines(context.db, id, lines);
    savePaymentInstructions(context.sqlite, id, data);
    saveLineCustomFieldValuesInTransaction(
      context.sqlite,
      "sales_invoice_line",
      lines.map((l) => ({ lineId: l.id, customFields: l.customFields })),
    );

    if (effectiveSalesOrderId) {
      assertOrderLinkable(context.sqlite, effectiveSalesOrderId, { customerId: data.customerId, currencyCode: rate.currencyCode, keepsLinkOf: [options.replacesInvoiceId] });
    }
    if (data.deliveryNoteId) invoicedDeliveries = [putOnInvoice(context.sqlite, SALES_FULFILMENT, data.deliveryNoteId, { id, partyId: data.customerId })];
    if (data.salesProformaId) {
      const proforma = context.sqlite.prepare("SELECT customer_id, document_status, proforma_number FROM sales_proformas WHERE id = ?").get(data.salesProformaId) as { customer_id: string; document_status: string; proforma_number: string } | undefined;
      if (proforma && proforma.customer_id === data.customerId && proforma.document_status === "sent") {
        linkProformaToInvoice(context.sqlite, SALES_PROFORMA_SIDE, data.salesProformaId, id);
        copiedProforma = { id: data.salesProformaId, number: proforma.proforma_number };
      }
    }
    if (effectiveQuoteId) {
      context.sqlite.prepare(
        "UPDATE sales_quotes SET document_status = 'accepted' WHERE id = ? AND document_status = 'sent'"
      ).run(effectiveQuoteId);
    }
    if (customFieldValues) {
      saveCustomFieldValuesInTransaction(context.sqlite, "sales_invoice", id, customFieldValues);
    }
    // An invoice made from an order or quote keeps its template.
    recordDocumentTemplateInTransaction(context.sqlite, "sales-invoice", id, [
      { documentType: "sales-order", documentId: data.salesOrderId },
      { documentType: "sales-quote", documentId: data.quoteId },
    ]);
    if (effectiveIntent === "submit_approval") {
      context.sqlite
        .prepare("UPDATE sales_invoices SET document_status = 'pending_approval' WHERE id = ?")
        .run(id);
      recordPendingApprovalInTransaction(context.sqlite, {
        businessId,
        userId,
        entityType: "sales_invoice",
        entityId: id,
        entityNumber: invoiceNumber,
        amountMinor: totals.totalMinor,
        baseAmountMinor: base.baseTotalMinor,
        currencyCode: rate.currencyCode,
        targetIntent: "post",
      });
    }
    if (effectiveIntent === "post") {
      assertDateNotLocked(context.sqlite, data.invoiceDate, "Sales invoice");
      postSalesInvoice(
        context.sqlite,
        {
          id,
          invoiceNumber,
          customerId: data.customerId,
          invoiceDate: data.invoiceDate,
          totalMinor: totals.totalMinor,
          rate,
        },
        lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) })),
      );
      replaceTaxEntries(context.sqlite, {
        sourceType: "sales_invoice", sourceId: id, sourceNumber: invoiceNumber,
        partyName: customer.name, taxDate, direction: "sales",
        supplyEmirate: data.supplyEmirate || null,
        rate,
      }, lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) })));
      keepSupplyEmirate(context.sqlite, "sales_invoice", id);
      context.sqlite
        .prepare("UPDATE sales_invoices SET document_status = 'posted', posted_at = ? WHERE id = ?")
        .run(now, id);
      // Freeze the e-invoice snapshot in the posting transaction (never fails the posting).
      recordEInvoiceAtPosting(context.sqlite, { businessId, userId, sourceType: "sales_invoice", sourceId: id, reason: "posted" });

      if (data.applyAvailableCredit) {
        const availableCredits = getCustomerUnallocatedCredit(businessId, userId, data.customerId)
          .filter((c) => c.currencyCode === rate.currencyCode && c.unallocatedAmountMinor > 0);

        if (availableCredits.length > 0) {
          let remainingInvoiceMinor = totals.totalMinor;

          if (data.applyCreditReceiptId) {
            const target = availableCredits.find((c) => c.receiptId === data.applyCreditReceiptId);
            if (target) {
              const maxApplicable = Math.min(remainingInvoiceMinor, target.unallocatedAmountMinor);
              const customAmountMinor = data.applyCreditAmount
                ? parseCurrencyAmountToMinor(data.applyCreditAmount, rate.currencyMinorUnit)
                : maxApplicable;
              const allocMinor = Math.min(customAmountMinor, maxApplicable);
              if (allocMinor > 0) {
                applySettlementCredit(context.sqlite, receiptConfig, {
                  paymentId: target.receiptId,
                  documentId: id,
                  amount: allocMinor,
                });
              }
            }
          } else {
            // Auto-allocate FIFO across candidate credits
            for (const credit of availableCredits) {
              if (remainingInvoiceMinor <= 0) break;
              const allocMinor = Math.min(remainingInvoiceMinor, credit.unallocatedAmountMinor);
              if (allocMinor > 0) {
                applySettlementCredit(context.sqlite, receiptConfig, {
                  paymentId: credit.receiptId,
                  documentId: id,
                  amount: allocMinor,
                });
                remainingInvoiceMinor -= allocMinor;
              }
            }
          }
        }
      }
    }
    // The order follows: completed once its posted invoices cover it (a draft never does).
    syncSalesOrderInvoicing(context.sqlite, effectiveSalesOrderId);
  }).immediate();

  const formattedTotal = minorToCurrencyInput(totals.totalMinor, rate.currencyMinorUnit);
  recordActivity(businessId, {
    userId,
    action: effectiveIntent === "post" ? "posted" : "created",
    entityType: "sales_invoice",
    entityId: id,
    entityNumber: recordedInvoiceNumber,
    summary: `${effectiveIntent === "post" ? "Posted" : effectiveIntent === "submit_approval" ? "Submitted for approval" : "Created draft"} sales invoice ${recordedInvoiceNumber} for ${rate.currencyCode} ${formattedTotal}${typedRateNote(rate)}`,
    details: { customerId: data.customerId, totalMinor: totals.totalMinor, currency: rate.currencyCode, status: effectiveIntent === "post" ? "posted" : effectiveIntent === "submit_approval" ? "pending_approval" : "draft" },
  });
  logDeliveries(businessId, userId, SALES_FULFILMENT, invoicedDeliveries, (note) => `Added ${note} to sales invoice ${recordedInvoiceNumber}`, { salesInvoiceId: id });
  // Assigned inside the transaction callback; TypeScript cannot see that.
  const copied = copiedProforma as { id: string; number: string } | null;
  if (copied) recordActivity(businessId, { userId, action: "updated", entityType: "sales_proforma", entityId: copied.id, entityNumber: copied.number, summary: `Copied pro forma invoice ${copied.number} to an invoice`, details: { invoiceId: id }, sqlite: context.sqlite });

  return id;
}

export function updateInvoice(
  businessId: string,
  userId: string,
  invoiceId: string,
  input: InvoiceInput,
  intent: InvoiceSaveIntent,
  customFieldValues?: Record<string, string>,
  options?: { /** A person saves a form: what only that person can say is asked (`EditQuestionError`). */ ask?: { answers: EditAnswers }; bypassApprovalPolicy?: boolean; /** A draft posted as it was saved: nothing in `input` is new. */ asSaved?: boolean },
) {
  if (options?.bypassApprovalPolicy || options?.asSaved) {
    assertMutationPermission(businessId, userId, "sales", "post");
  } else {
    assertSavePermission(businessId, userId, "sales", invoiceId, "draft");
  }
  const data = invoiceInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const current = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId)).get();
  if (!current) throw new Error("Invoice not found.");
  if (current.documentStatus === "void") throw new Error("A cancelled invoice cannot be edited.");
  if (current.documentStatus === "pending_approval" && !options?.bypassApprovalPolicy) {
    throw new Error("This invoice is pending approval. Withdraw or reject it to draft before editing.");
  }
  const customer = context.db.select().from(customers).where(eq(customers.id, data.customerId)).get();
  if (!customer) throw new Error("Customer not found.");
  // The form has no tax date: one set apart from the invoice date (an import, a date of supply) stays when the invoice is edited.
  const ownTaxDate = current.taxDate && current.taxDate !== current.invoiceDate ? current.taxDate : null;
  const taxDate = data.taxDate || ownTaxDate || data.invoiceDate;
  // The posted invoice itself, or for a corrected copy the one it replaces.
  const { postedLines, keptProjectIds } = postedVersionOf(context.sqlite, current.documentStatus === "posted" ? invoiceId : current.replacesInvoiceId);
  const kept = keptOf(context.sqlite, data, invoiceId);
  const rateInput = {
    currencyCode: data.currencyCode,
    follows: kept.currencyCodes,
    exchangeRateToBase: data.exchangeRateToBase,
    exchangeRateDate: data.exchangeRateDate,
    exchangeRateSource: data.exchangeRateSource,
    relevantDate: taxDate,
    taxCodeIds: data.lines.map((line) => line.taxCodeId),
    enforceVatPolicy: true,
    draft: current.documentStatus !== "posted" && intent === "draft",
  };
  const allocatedMinor = allocatedForInvoice(context.sqlite, invoiceId);
  const resolvedRate = current.documentStatus === "posted"
    ? rateOfPostedEdit(context.sqlite, current, rateInput, allocatedMinor > 0)
    : resolveRateSnapshot(context.sqlite, rateInput);
  // Base-currency documents carry their tax date as the (meaningless) rate
  // date. Keep the posted snapshot so a posted document's date can be amended.
  const rate = current?.documentStatus === "posted" && resolvedRate.exchangeRateSource === "Base"
    && current.currencyCode === resolvedRate.currencyCode && current.exchangeRateSource === "Base"
    ? { ...resolvedRate, exchangeRateDate: current.exchangeRateDate }
    : resolvedRate;
  const rateMoves = current.documentStatus === "posted" && taxDate !== current.taxDate && current.currencyCode === rate.currencyCode && current.exchangeRateSource !== "Base";
  if (current.documentStatus === "posted" && !rateMoves && (
    current.currencyCode !== rate.currencyCode
    || current.exchangeRateToBase !== rate.exchangeRateToBase
    || current.exchangeRateDate !== rate.exchangeRateDate
    || current.exchangeRateSource !== rate.exchangeRateSource
  )) throw new Error(`The currency and exchange rate of a posted invoice stay. For another one, ${CORRECT_IT}.`);
  validateProjectReferences(context.sqlite, { headerProjectId: data.projectId, lineProjectIds: data.lines.map((line) => line.projectId), keptProjectIds: [...keptProjectIds, ...kept.projectIds] });
  // Issued invoices keep the VAT rounding they were calculated with (D3); drafts move to the current method.
  const calculationVersion = calculationVersionFor(current);
  const lines = calculateLines(context.sqlite, data.lines, rate.currencyMinorUnit, { accountTypeFilter: "income", taxDirection: "sales", supportItems: true, accountFieldOnLine: "salesAccountId", amountsIncludeTax: data.amountsIncludeTax, documentDiscount: documentDiscountOf(data), calculationVersion, postedLines });
  const totals = totalsForLines(lines);
  const base = convertDocumentLinesToBase(lines, rate);
  // An edit of a posted invoice overwrites its journal entry and VAT rows, unless nothing that drives the ledger has changed.
  const isPostedAmendment = current.documentStatus === "posted";
  const previousLines = isPostedAmendment
    ? context.db.select().from(salesInvoiceLines).where(eq(salesInvoiceLines.invoiceId, invoiceId)).orderBy(asc(salesInvoiceLines.position)).all()
    : [];
  const beforeSnapshot: DocumentSnapshot | null = isPostedAmendment
    ? {
        date: current.invoiceDate,
        taxDate: current.taxDate,
        partyId: current.customerId,
        currencyCode: current.currencyCode,
        exchangeRateToBase: current.exchangeRateToBase,
        subtotalMinor: current.subtotalMinor,
        taxMinor: current.taxMinor,
        totalMinor: current.totalMinor,
        baseTotalMinor: current.baseTotalMinor,
        lines: previousLines.map((line) => ({
          description: line.description,
          descriptionRich: line.descriptionRich,
          quantityMicros: line.quantityMicros,
          unitPriceMinor: line.unitPriceMinor,
          accountId: line.salesAccountId,
          taxCodeId: line.taxCodeId,
          netAmountMinor: line.netAmountMinor,
          taxAmountMinor: line.taxAmountMinor,
          grossAmountMinor: line.grossAmountMinor,
        })),
      }
    : null;
  const postingBefore = previousLines.map((line) => ({
    id: line.id,
    accountId: line.salesAccountId,
    taxCodeId: line.taxCodeId,
    projectId: effectiveProjectId(line.projectId, current.projectId),
    itemId: line.itemId,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
  }));
  const postingAfter = lines.map((line) => ({
    accountId: line.salesAccountId!,
    taxCodeId: line.taxCodeId,
    projectId: effectiveProjectId(line.projectId, data.projectId),
    itemId: line.itemId,
    netAmountMinor: line.netAmountMinor,
    taxAmountMinor: line.taxAmountMinor,
  }));
  // A posted invoice keeps the emirate it was posted with unless another one is named.
  const postedEmirate = isPostedAmendment ? current.supplyEmirate ?? postedSupplyEmirate(context.sqlite, "sales_invoice", invoiceId) : null;
  const supplyEmirate = data.supplyEmirate || postedEmirate;
  const postingChange = isPostedAmendment ? postingChangeBetween(
    { partyId: current.customerId, date: current.invoiceDate, taxDate: current.taxDate, supplyEmirate: postedEmirate, lines: postingBefore },
    { partyId: data.customerId, date: data.invoiceDate, taxDate, supplyEmirate, lines: postingAfter },
  ) : "none";
  const postingChanged = postingChange !== "none";
  /** It is posted for the first time, or its figures change: then VAT and settlement follow. */
  const figuresPosted = !isPostedAmendment || postingChange === "figures";
  const effectiveSalesOrderId = data.salesOrderId || ("salesOrderId" in input ? null : current.salesOrderId) || null;
  const periodHolds = isPostedAmendment && assertInvoiceEditable(context.sqlite, SALES_FULFILMENT, current, {
    posting: postingChange, before: previousLines, after: lines, orderChanged: (current.salesOrderId ?? null) !== effectiveSalesOrderId,
  });
  const partyChanged = current.customerId !== data.customerId;
  assertNotesStillFit(context.sqlite, SALES_NOTES, invoiceId, { partyChanged, totalMinor: totals.totalMinor, currencyCode: rate.currencyCode, minorUnit: rate.currencyMinorUnit });
  if (isPostedAmendment && options?.ask) {
    const { answers } = options.ask;
    const changed = partyChanged || totals.totalMinor !== current.totalMinor || totals.taxMinor !== current.taxMinor || data.invoiceDate !== current.invoiceDate;
    const emailed = changed && !answers.emailed && wasEmailed(context.sqlite, invoiceId);
    const move = partyChanged && answers.move === undefined ? paymentsOnlyFor(context.sqlite, "customer", invoiceId).map((entry) => entry.number) : [];
    if (emailed || move.length) throw new EditQuestionError({ emailed: emailed ? { totalText: moneyText(current.totalMinor, current.currencyCode, rate.currencyMinorUnit) } : null, move: move.length ? { numbers: move, to: customer.name } : null });
  }
  if (!figuresPosted) keepLineIds(lines, postingBefore, postingAfter);
  let amendment: ReturnType<typeof takeBackPosting> | null = null;
  let repostedEntryNumber: string | null = null;
  const now = new Date().toISOString();
  const approvalEval =
    current.documentStatus === "posted" || intent === "draft" || options?.bypassApprovalPolicy
      ? { requiresApproval: false }
      : evaluateApprovalRequirement(businessId, userId, "sales_invoice", base.baseTotalMinor, context.sqlite);
  // Owner decision D6: amending a posted invoice's total or VAT is subject to the
  // same approval policy as posting it. A posted document cannot return to
  // "pending approval", so a user who would need approval cannot make the change.
  if (
    current.documentStatus === "posted"
    && !options?.bypassApprovalPolicy
    && (totals.totalMinor !== current.totalMinor || totals.taxMinor !== current.taxMinor)
    && evaluateApprovalRequirement(businessId, userId, "sales_invoice", Math.max(base.baseTotalMinor, current.baseTotalMinor), context.sqlite).requiresApproval
  ) {
    throw new Error("This change alters the total or VAT of a posted invoice and needs approval. Ask an approver to make it, or issue a credit note.");
  }
  const shouldPost =
    current.documentStatus === "posted" || (intent === "post" && !approvalEval.requiresApproval);
  const shouldSubmitApproval =
    !shouldPost &&
    (intent === "submit_approval" || (intent === "post" && approvalEval.requiresApproval));
  if (shouldPost || shouldSubmitApproval) assertHasLines(data.lines);

  // The invoice keeps its number, except that a draft reference is replaced by
  // the next fiscal number when the invoice is posted (D1).
  let documentNumber = current.invoiceNumber;
  let returnedDeliveries: Delivery[] = [];
  let money: string | null = null;
  runImmediateTransaction(context.sqlite, () => {
    assertUnchanged(context.sqlite, "sales_invoices", invoiceId, data.version, "invoice");
    keepVersion(context.sqlite, { type: "sales_invoice", id: invoiceId, action: "edited", userId });
    assertSourceMutable(context.sqlite, "sales_invoice", invoiceId, "fiscal", { businessId, userId });
    addCustomerToProjects(context.sqlite, businessId, userId, data.customerId, [data.projectId, ...data.lines.map((line) => line.projectId)], { module: "sales", id: invoiceId });
    if (shouldPost && !isPostedAmendment) rememberTypedRate(context.sqlite, businessId, userId, rate, rateInput);
    if (postingChanged) {
      assertDateNotLocked(context.sqlite, current.invoiceDate, "Sales invoice");
      if (figuresPosted) assertVatSourceUnlocked(context.sqlite, "sales_invoice", invoiceId, current.taxDate);
    }
    if (isPostedAmendment && figuresPosted) assertMutationPermission(businessId, userId, "sales", "post");
    const room = isPostedAmendment && figuresPosted ? makeRoom(businessId, userId, context.sqlite, receiptConfig, { id: invoiceId, partyId: current.customerId, currencyCode: current.currencyCode, totalMinor: current.totalMinor }, { totalMinor: totals.totalMinor, partyChanged, move: Boolean(options?.ask?.answers.move) }) : null;
    if (shouldPost) assertMutationPermission(businessId, userId, "sales", "post");
    if (shouldPost && figuresPosted) {
      assertDateNotLocked(context.sqlite, data.invoiceDate, "Sales invoice");
      assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
    }
    const effectiveQuoteId = data.quoteId || quoteOfOrder(context.sqlite, effectiveSalesOrderId) || ("quoteId" in input ? null : current.quoteId) || null;
    // A new quote, or the same quote for a different customer, is checked (not the linked order's own quote).
    if (data.quoteId && (data.quoteId !== current.quoteId || data.customerId !== current.customerId) && data.quoteId !== quoteOfOrder(context.sqlite, effectiveSalesOrderId)) {
      assertQuoteLinkable(context.sqlite, { table: "sales_quotes", id: data.quoteId, partyColumn: "customer_id", partyId: data.customerId });
    }
    if (effectiveSalesOrderId) {
      assertOrderLinkable(context.sqlite, effectiveSalesOrderId, { customerId: data.customerId, currencyCode: rate.currencyCode, keepsLinkOf: [invoiceId, current.replacesInvoiceId] });
    }
    returnedDeliveries = returnDeliveries(context.sqlite, SALES_FULFILMENT, invoiceId, { partyId: data.customerId, orderId: effectiveSalesOrderId });
    assertDeliveriesKeepParty(context.sqlite, SALES_FULFILMENT, invoiceId, data.customerId);

    const seller = sellerSnapshot(context.sqlite, getBusinessProfile(businessId, userId), taxDate);
    // Corrected at the customer since: saving the invoice takes his present details, for the paper and the e-invoice.
    const buyer = buyerOnSave(context.sqlite, "sales_invoice", invoiceId, data.customerId);
    const { legalName: sellerLegalName, trn: sellerTrn, address: sellerAddress } = seller;
    const { legalName: customerLegalName, trn: customerTrn, address: customerAddress } = buyer;

    const projectsBefore = postingChanged ? invoiceLineProjects(context.sqlite, SALES_NOTES, invoiceId) : null;
    if (rateMoves) moveToRate(context.sqlite, "sales_invoices", invoiceId, rate);
    context.sqlite
      .prepare(`
        UPDATE sales_invoices
        SET customer_id = ?, project_id = ?, invoice_date = ?, tax_date = ?, supply_emirate = ?, due_date = ?, reference = ?, subject = ?,
            subtotal_minor = ?, tax_minor = ?, total_minor = ?,
            currency_code = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
            base_subtotal_minor = ?, base_tax_minor = ?, base_total_minor = ?,
            notes = ?, terms = ?, sales_order_id = ?, quote_id = ?, amounts_include_tax = ?,
            seller_legal_name = CASE WHEN document_status = 'posted' AND seller_legal_name IS NOT NULL THEN seller_legal_name ELSE ? END,
            seller_trn = CASE WHEN document_status = 'posted' AND seller_trn IS NOT NULL THEN seller_trn ELSE ? END,
            seller_address = CASE WHEN document_status = 'posted' AND seller_address IS NOT NULL THEN seller_address ELSE ? END,
            customer_legal_name = ?, customer_trn = ?, customer_address = ?,
            updated_at = ?
        WHERE id = ?
      `)
      .run(
        data.customerId,
        data.projectId || null,
        data.invoiceDate,
        taxDate,
        supplyEmirate,
        data.dueDate,
        data.reference || null,
        data.subject || null,
        totals.subtotalMinor,
        totals.taxMinor,
        totals.totalMinor,
        rate.currencyCode,
        rate.exchangeRateToBase,
        rate.exchangeRateDate,
        rate.exchangeRateSource,
        base.baseSubtotalMinor,
        base.baseTaxMinor,
        base.baseTotalMinor,
        data.notes || null,
        data.terms || null,
        effectiveSalesOrderId,
        effectiveQuoteId,
        data.amountsIncludeTax ? 1 : 0,
        sellerLegalName || null,
        sellerTrn || null,
        sellerAddress || null,
        customerLegalName || null,
        customerTrn || null,
        customerAddress || null,
        now,
        invoiceId,
      );
    const oldLineIds = (
      context.sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ?").all(invoiceId) as { id: string }[]
    ).map((r) => r.id);
    const relinkDeliveries = holdDeliveryLines(context.sqlite, SALES_FULFILMENT, invoiceId);
    context.sqlite.prepare("DELETE FROM sales_invoice_lines WHERE invoice_id = ?").run(invoiceId);
    saveDocumentDiscountHeader(context.sqlite, "sales_invoices", invoiceId, documentDiscountOf(data), lines, Boolean(data.amountsIncludeTax));
    saveDocumentSections(context.sqlite, "sales_invoices", invoiceId, data);
    insertLines(context.db, invoiceId, lines);
    relinkDeliveries();
    moveDeliveriesToOrder(context.sqlite, SALES_FULFILMENT, invoiceId, current.salesOrderId, effectiveSalesOrderId);
    assertDeliveriesOfOrder(context.sqlite, SALES_FULFILMENT, invoiceId);
    context.sqlite.prepare("UPDATE sales_invoices SET calculation_version = ? WHERE id = ?").run(calculationVersion, invoiceId);
    // Callers that rebuild the input without payment fields keep the stored ones.
    if ("paymentMeansCode" in input || "paymentBankAccountId" in input) savePaymentInstructions(context.sqlite, invoiceId, data);
    saveLineCustomFieldValuesInTransaction(
      context.sqlite,
      "sales_invoice_line",
      lines.map((l) => ({ lineId: l.id, customFields: l.customFields })),
      oldLineIds,
    );

    if (effectiveQuoteId) {
      context.sqlite.prepare(
        "UPDATE sales_quotes SET document_status = 'accepted' WHERE id = ? AND document_status = 'sent'"
      ).run(effectiveQuoteId);
    }
    if (customFieldValues) {
      saveCustomFieldValuesInTransaction(context.sqlite, "sales_invoice", invoiceId, customFieldValues);
    }
    recordDocumentTemplateInTransaction(context.sqlite, "sales-invoice", invoiceId);
    if (shouldSubmitApproval) {
      context.sqlite
        .prepare("UPDATE sales_invoices SET document_status = 'pending_approval' WHERE id = ?")
        .run(invoiceId);
      recordPendingApprovalInTransaction(context.sqlite, {
        businessId,
        userId,
        entityType: "sales_invoice",
        entityId: invoiceId,
        entityNumber: current.invoiceNumber,
        amountMinor: totals.totalMinor,
        baseAmountMinor: base.baseTotalMinor,
        currencyCode: rate.currencyCode,
        targetIntent: "post",
      });
    }
    if (shouldPost) {
      if (current.documentStatus !== "posted" && hasDraftReference({ draftNumber: current.draftNumber, number: current.invoiceNumber })) {
        documentNumber = allocateNumber(context.sqlite, "invoice");
        context.sqlite.prepare("UPDATE sales_invoices SET invoice_number = ? WHERE id = ?").run(documentNumber, invoiceId);
      }
      if (postingChanged) {
        amendment = takeBackPosting(context.sqlite, {
          sourceType: "sales_invoice",
          documentId: invoiceId,
          documentLabel: "Sales Invoice",
          documentNumber,
        });
      }
      if (!isPostedAmendment || postingChanged) {
        repostedEntryNumber = postSalesInvoice(
          context.sqlite,
          {
            id: invoiceId,
            invoiceNumber: documentNumber,
            customerId: data.customerId,
            invoiceDate: data.invoiceDate,
            totalMinor: totals.totalMinor,
            rate,
          },
          lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) })),
        ).entryNumber;
      }
      const taxLines = lines.map((line) => ({ ...line, projectId: effectiveProjectId(line.projectId, data.projectId) }));
      if (figuresPosted) {
        replaceTaxEntries(context.sqlite, {
          sourceType: "sales_invoice", sourceId: invoiceId, sourceNumber: documentNumber,
          partyName: customer.name, taxDate, direction: "sales",
          supplyEmirate,
          rate,
        }, taxLines);
        keepSupplyEmirate(context.sqlite, "sales_invoice", invoiceId);
      } else {
        // The same figures: the VAT rows are in the return as they are, and only follow to another project.
        if (postingChange === "coding") moveTaxEntriesToProjects(context.sqlite, "sales_invoice", invoiceId, taxLines);
        if (!periodHolds) renameTaxEntryParty(context.sqlite, "sales_invoice", invoiceId, customer.name);
      }
      context.sqlite
        .prepare(`
          UPDATE sales_invoices
          SET document_status = 'posted', posted_at = COALESCE(posted_at, ?)
          WHERE id = ?
        `)
        .run(now, invoiceId);
      recordEInvoiceAtPosting(context.sqlite, { businessId, userId, sourceType: "sales_invoice", sourceId: invoiceId, reason: isPostedAmendment ? "amended" : "posted" });
      if (isPostedAmendment && figuresPosted) {
        assertNoteNotNeeded(context.sqlite, SALES_NOTES, invoiceId);
        // A higher total is covered by what its own credit notes have left.
        coverWithSourceNotes(businessId, userId, context.sqlite, receiptConfig, [invoiceId]);
        // A lower one no longer needs all of what was closed without money.
        takeBackClosedRests(businessId, userId, context.sqlite, receiptConfig, invoiceId, { charges: true });
        money = putBack(businessId, userId, context.sqlite, receiptConfig, room, { id: invoiceId, number: documentNumber, partyId: data.customerId, currencyCode: rate.currencyCode, totalMinor: totals.totalMinor });
      }
      if (!isPostedAmendment) payCopyFromOriginal(businessId, userId, context.sqlite, "customer", invoiceId);
    }
    if (buyer.changed) logBuyerDetails(context.sqlite, businessId, { userId }, "sales_invoice", invoiceId, documentNumber);
    if (projectsBefore) moveNotesWithInvoice(context.sqlite, { businessId, userId }, SALES_NOTES, invoiceId, projectsBefore);
    // Both the order it is on now and the one it left follow the change (once posted, the invoice counts).
    syncSalesOrderInvoicing(context.sqlite, effectiveSalesOrderId);
    if (current.salesOrderId && current.salesOrderId !== effectiveSalesOrderId) syncSalesOrderInvoicing(context.sqlite, current.salesOrderId);
    assertEditBillsOnce(context.sqlite, SALES_FULFILMENT, invoiceId, data.known, { net: current.subtotalMinor, orderId: current.salesOrderId });
  });

  const formattedTotal = minorToCurrencyInput(totals.totalMinor, rate.currencyMinorUnit);
  if (beforeSnapshot) {
    const change = describeAmendment(beforeSnapshot, {
      date: data.invoiceDate,
      taxDate,
      partyId: data.customerId,
      currencyCode: rate.currencyCode,
      exchangeRateToBase: rate.exchangeRateToBase,
      subtotalMinor: totals.subtotalMinor,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      baseTotalMinor: base.baseTotalMinor,
      lines: lines.map((line) => ({
        description: line.description,
        descriptionRich: storedFormattedDescription(line),
        quantityMicros: line.quantityMicros,
        unitPriceMinor: line.unitPriceMinor,
        accountId: line.salesAccountId!,
        taxCodeId: line.taxCodeId,
        netAmountMinor: line.netAmountMinor,
        taxAmountMinor: line.taxAmountMinor,
        grossAmountMinor: line.grossAmountMinor,
      })),
    });
    const minorUnit = rate.currencyMinorUnit;
    // Assigned inside the transaction callback; TypeScript cannot see that.
    const amendmentResult = amendment as ReturnType<typeof takeBackPosting> | null;
    const journalNote = amendmentResult
      ? `; journal entry ${repostedEntryNumber} updated`
      : "; ledger unchanged";
    recordActivity(businessId, {
      userId,
      action: "updated",
      entityType: "sales_invoice",
      entityId: invoiceId,
      entityNumber: current.invoiceNumber,
      summary: `Amended posted sales invoice ${current.invoiceNumber}: total ${beforeSnapshot.currencyCode} ${minorToDecimalString(beforeSnapshot.totalMinor, undefined, minorUnit)} → ${rate.currencyCode} ${minorToDecimalString(totals.totalMinor, undefined, minorUnit)} (${change.lineChangeSummary})${journalNote}`,
      details: {
        customerId: data.customerId,
        totalMinor: totals.totalMinor,
        currency: rate.currencyCode,
        status: "posted",
        amendment: amendmentResult
          ? { journalEntry: repostedEntryNumber }
          : null,
        ...change,
      },
    });
    return { money };
  }
  const action = shouldPost && current.documentStatus !== "posted" ? "posted" : "updated";
  const finalStatus = shouldPost ? "posted" : shouldSubmitApproval ? "pending_approval" : current.documentStatus;
  recordActivity(businessId, {
    userId,
    action,
    entityType: "sales_invoice",
    entityId: invoiceId,
    entityNumber: documentNumber,
    summary: `${action === "posted" ? "Posted" : shouldSubmitApproval ? "Submitted for approval" : "Updated"} sales invoice ${documentNumber}${documentNumber !== current.invoiceNumber ? ` (draft ${current.invoiceNumber})` : ""} for ${rate.currencyCode} ${formattedTotal}${typedRateNote(rate)}`,
    details: { customerId: data.customerId, totalMinor: totals.totalMinor, currency: rate.currencyCode, status: finalStatus },
  });
  logDeliveries(businessId, userId, SALES_FULFILMENT, returnedDeliveries, (note, returnedTo) => `Moved ${note} back to sales invoice ${returnedTo}: its corrected copy ${documentNumber} is for another customer or order`);
  return { money };
}

export function deleteInvoice(businessId: string, userId: string, invoiceId: string) {
  assertDeleteDraftPermission(businessId, userId, "sales", invoiceId);
  const context = getBusinessDb(businessId, userId);
  const invoice = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId)).get();
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.documentStatus !== "draft") throw new Error("Only draft invoices can be deleted.");

  let filesToRemove: string[] = [];
  let released: Delivery[] = [];
  context.sqlite.transaction(() => {
    assertSourceMutable(context.sqlite, "sales_invoice", invoiceId, "delete", { businessId, userId });
    // Pro formas copied to this draft forget it (before the row goes: they point at it).
    unlinkProformasOfInvoice(context.sqlite, SALES_PROFORMA_SIDE, invoiceId);
    // So do delivery notes: the goods stay delivered and can be invoiced again (a corrected copy gives them back to a credited original).
    released = releaseDeliveries(context.sqlite, SALES_FULFILMENT, invoiceId, "deleted");
    returnChequesOfCopy(businessId, userId, context.sqlite, "sales_invoice_id", { id: invoiceId, number: invoice.invoiceNumber, replacesId: invoice.replacesInvoiceId });
    filesToRemove = detachDocumentAttachmentsInTransaction(context.sqlite, "sales_invoice", invoiceId);
    context.db.delete(salesInvoices).where(eq(salesInvoices.id, invoiceId)).run();

    // The order reopens when what is left no longer covers it.
    syncSalesOrderInvoicing(context.sqlite, invoice.salesOrderId);
    releaseSalesQuoteIfUnused(context.sqlite, invoice.quoteId);
  })();
  removeStoredFiles(context.paths.attachments, filesToRemove);

  recordActivity(businessId, {
    userId,
    action: "deleted",
    entityType: "sales_invoice",
    entityId: invoiceId,
    entityNumber: invoice.invoiceNumber,
    summary: `Deleted draft sales invoice ${invoice.invoiceNumber}`,
  });
  logDeliveries(businessId, userId, SALES_FULFILMENT, released, (note, returnedTo) => (returnedTo ? `Moved ${note} back to sales invoice ${returnedTo} from its deleted corrected copy ${invoice.invoiceNumber}` : `Took ${note} off deleted draft sales invoice ${invoice.invoiceNumber}`));
}

export function duplicateInvoice(
  businessId: string,
  userId: string,
  invoiceId: string,
  /** A corrected copy keeps the original's order and quote; a plain duplicate starts unlinked. */
  options: { links?: { salesOrderId: string; quoteId: string }; replacesInvoiceId?: string } = {},
) {
  assertMutationPermission(businessId, userId, "sales", "create");
  const record = getInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Invoice not found.");
  const context = getBusinessDb(businessId, userId);
  const baseCurrency = getBaseCurrency(context.sqlite);
  const minorUnit = getCurrency(context.sqlite, record.invoice.currencyCode).minor_unit;

  const today = getBusinessTodayIso();
  // A corrected copy has as many days as its original; a plain duplicate the customer's terms.
  const dueDate = options.replacesInvoiceId
    ? addDaysIso(today, Math.max(0, daysBetweenIso(record.invoice.invoiceDate, record.invoice.dueDate)))
    : dueDateFor(today, record.customer, getPaymentTermRules(businessId, userId, "sales"));
  // The customer's PO number is given for one job: it stays on a corrected copy, like the order link; a plain duplicate waits for its own.
  const reference = options.replacesInvoiceId ? record.invoice.reference ?? "" : "";

  return createInvoice(
    businessId,
    userId,
    {
      customerId: record.invoice.customerId,
      currencyCode: record.invoice.currencyCode,
      exchangeRateToBase: record.invoice.exchangeRateToBase,
      exchangeRateDate: record.invoice.currencyCode === baseCurrency.code ? today : record.invoice.exchangeRateDate,
      exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
      ...correctedCopyRate(context.sqlite, record.invoice, today, { replaces: Boolean(options.replacesInvoiceId) }),
      projectId: record.invoice.projectId ?? "",
      invoiceDate: today,
      taxDate: today,
      // A corrected copy is the same supply; a plain duplicate is a new one, in the business's emirate of today.
      supplyEmirate: options.replacesInvoiceId ? record.invoice.supplyEmirate ?? postedSupplyEmirate(context.sqlite, "sales_invoice", invoiceId) ?? "" : "",
      paymentMeansCode: (record.invoice.paymentMeansCode ?? "") as InvoiceInput["paymentMeansCode"],
      paymentBankAccountId: record.invoice.paymentBankAccountId ?? "",
      dueDate,
      reference,
      ...(options.links ?? {}),
      notes: record.invoice.notes ?? "",
      terms: record.invoice.terms ?? "",
      amountsIncludeTax: Boolean(record.invoice.amountsIncludeTax),
      ...documentDiscountInputOf(record.invoice),
      ...documentSectionsInputOf(record.invoice),
      lines: record.lines.map((line) => ({
        itemId: line.itemId ?? "",
        description: line.description,
        ...formattedDescription(line),
        ...linePartInput(line, minorUnit),
        quantity: quantityMicrosToInput(line.quantityMicros),
        unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
        discountType: ((line as any).discountType as any) || "none",
        discountValue: String((line as any).discountValue ?? "0"),
        salesAccountId: line.salesAccountId,
        taxCodeId: line.taxCodeId,
        projectId: line.projectId ?? "",
        customFields: line.customFields ?? {},
      })),
    },
    "draft",
    undefined,
    { replacesInvoiceId: options.replacesInvoiceId, copiedFrom: ["sales_invoices", invoiceId] },
  );
}

/** The customer has it: it is corrected by a credit note, unless the person says otherwise (`cancel-or-correct.ts`). */
export const wasEmailed = (sqlite: ReturnType<typeof getBusinessDb>["sqlite"], invoiceId: string) =>
  Boolean(sqlite.prepare("SELECT 1 FROM sent_emails WHERE related_entity_type = 'sales_invoice' AND related_entity_id = ? AND status IN ('sent', 'delivered') LIMIT 1").get(invoiceId));

/** `keepDeliveries`: a corrected copy takes the delivery notes over. */
export function voidInvoice(businessId: string, userId: string, invoiceId: string, options: { reason?: string; keepDeliveries?: boolean; /** When it leaves the books (void-day-service.ts); on its own day by itself, which must be open. */ day?: string } = {}) {
  assertMutationPermission(businessId, userId, "sales", "delete");
  const context = getBusinessDb(businessId, userId);
  const invoice = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId)).get();
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.documentStatus !== "posted") throw new Error("Only posted invoices can be cancelled.");
  const noteBlock = noteVoidBlock(context.sqlite, SALES_NOTES, invoice);
  if (noteBlock) throw new Error(noteBlock);
  if (allocatedForInvoice(context.sqlite, invoiceId) > 0) {
    throw new Error(`Receipts or credit are applied to it. Cancel ${invoice.invoiceNumber} on its own page.`);
  }
  const deliveryBlock = deliveryVoidBlock(context.sqlite, SALES_FULFILMENT, invoiceId);
  if (deliveryBlock) throw new Error(deliveryBlock.message);
  const now = new Date().toISOString();
  let released: Delivery[] = [];
  let takenOut = "";
  context.sqlite.transaction(() => {
    assertSourceMutable(context.sqlite, "sales_invoice", invoiceId, "void", { businessId, userId });
    const source = { type: "sales_invoice", id: invoiceId, date: invoice.invoiceDate, taxDate: invoice.taxDate };
    const day = chosenVoidDay(context.sqlite, source, laterOf(options.day, earliestInvoiceVoid(context.sqlite, "sales", source)));
    const due = overdueVatReturn(context.sqlite, invoice.taxDate, getBusinessTodayIso());
    if (due) throw new Error(`The VAT return ${due.name} was due on ${formatDate(due.dueDate)} and is probably filed. Cancel ${invoice.invoiceNumber} on its own page: it gets a credit note.`);
    keepVersion(context.sqlite, { type: "sales_invoice", id: invoiceId, action: "voided", reason: options.reason });
    takeOutOfBooks(context.sqlite, source, day);
    takenOut = onDayText(day);
    context.sqlite
      .prepare("UPDATE sales_invoices SET document_status = 'void', voided_at = ?, void_reason = ?, updated_at = ? WHERE id = ?")
      .run(now, options.reason?.trim() || null, now, invoiceId);
    recordSourceVoided(context.sqlite, { businessId, userId, sourceType: "sales_invoice", sourceId: invoiceId });
    // What was delivered stays delivered and can be invoiced again (a corrected copy gives them back to a credited original).
    if (!options.keepDeliveries) released = releaseDeliveries(context.sqlite, SALES_FULFILMENT, invoiceId, "voided");

    // The order reopens when what is left no longer covers it.
    syncSalesOrderInvoicing(context.sqlite, invoice.salesOrderId);
    releaseSalesQuoteIfUnused(context.sqlite, invoice.quoteId);
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "voided",
    entityType: "sales_invoice",
    entityId: invoiceId,
    entityNumber: invoice.invoiceNumber,
    summary: `Cancelled sales invoice ${invoice.invoiceNumber}${takenOut}${options.reason?.trim() ? ` (${options.reason.trim()})` : ""}`,
    details: { customerId: invoice.customerId },
  });
  logDeliveries(businessId, userId, SALES_FULFILMENT, released, (note, returnedTo) => (returnedTo ? `Moved ${note} back to sales invoice ${returnedTo} from its cancelled corrected copy ${invoice.invoiceNumber}` : `Took ${note} off cancelled sales invoice ${invoice.invoiceNumber}`));
}

function buildInvoiceInputFromRecord(
  context: ReturnType<typeof getBusinessDb>,
  record: NonNullable<ReturnType<typeof getInvoice>>,
): InvoiceInput {
  const minorUnit = getCurrency(context.sqlite, record.invoice.currencyCode).minor_unit;
  return {
    customerId: record.invoice.customerId,
    currencyCode: record.invoice.currencyCode,
    exchangeRateToBase: record.invoice.exchangeRateToBase,
    exchangeRateDate: record.invoice.exchangeRateDate,
    exchangeRateSource: record.invoice.exchangeRateSource as "Base" | "Manual" | "CBUAE" | "Typed",
    projectId: record.invoice.projectId ?? "",
    invoiceDate: record.invoice.invoiceDate,
    taxDate: record.invoice.taxDate,
    supplyEmirate: record.invoice.supplyEmirate ?? "",
    paymentMeansCode: (record.invoice.paymentMeansCode ?? "") as InvoiceInput["paymentMeansCode"],
    paymentBankAccountId: record.invoice.paymentBankAccountId ?? "",
    dueDate: record.invoice.dueDate,
    reference: record.invoice.reference ?? "",
    notes: record.invoice.notes ?? "",
    terms: record.invoice.terms ?? "",
    salesOrderId: record.invoice.salesOrderId ?? "",
    quoteId: record.invoice.quoteId ?? "",
    amountsIncludeTax: Boolean(record.invoice.amountsIncludeTax),
    ...documentDiscountInputOf(record.invoice),
    ...documentSectionsInputOf(record.invoice),
    lines: record.lines.map((line) => ({
      itemId: line.itemId ?? "",
      description: line.description,
      ...formattedDescription(line),
      ...linePartInput(line, minorUnit),
      quantity: quantityMicrosToInput(line.quantityMicros),
      unitPrice: minorToCurrencyInput(line.unitPriceMinor, minorUnit),
      discountType: (line.discountType ?? "none") as any,
      discountValue: line.discountValue ?? "0",
      salesAccountId: line.salesAccountId,
      taxCodeId: line.taxCodeId,
      projectId: line.projectId ?? "",
      customFields: line.customFields ?? {},
    })),
  };
}

export function postInvoice(
  businessId: string,
  userId: string,
  invoiceId: string,
  intent: "post" | "submit_approval" = "post",
): DocumentStatus {
  const context = getBusinessDb(businessId, userId);
  const record = getInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Invoice not found.");
  const forApproval = intent === "submit_approval" || evaluateApprovalRequirement(businessId, userId, "sales_invoice", record.invoice.baseTotalMinor, context.sqlite).requiresApproval;
  assertPostDraftPermission(businessId, userId, "sales", forApproval);
  if (record.invoice.documentStatus === "posted") return "posted";
  if (record.invoice.documentStatus === "void") throw new Error("A cancelled invoice cannot be posted.");
  if (record.invoice.documentStatus === "pending_approval") {
    throw new Error("This invoice is pending approval and must be finalized through the approval queue.");
  }

  updateInvoice(businessId, userId, invoiceId, buildInvoiceInputFromRecord(context, record), forApproval ? "submit_approval" : "post", undefined, { asSaved: !forApproval });
  return forApproval ? "pending_approval" : "posted";
}

export function postPendingSalesInvoice(businessId: string, userId: string, invoiceId: string) {
  assertMutationPermission(businessId, userId, "sales", "post");
  const record = getInvoice(businessId, userId, invoiceId);
  if (!record) throw new Error("Invoice not found.");
  if (record.invoice.documentStatus === "posted") return;
  if (record.invoice.documentStatus === "void") throw new Error("A cancelled invoice cannot be posted.");
  const context = getBusinessDb(businessId, userId);
  updateInvoice(
    businessId,
    userId,
    invoiceId,
    buildInvoiceInputFromRecord(context, record),
    "post",
    undefined,
    { bypassApprovalPolicy: true },
  );
}

export function revertSalesInvoiceToDraft(businessId: string, userId: string, invoiceId: string) {
  assertMutationPermission(businessId, userId, "sales", "post");
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite
    .prepare("SELECT id, document_status FROM sales_invoices WHERE id = ?")
    .get(invoiceId) as { id: string; document_status: string } | undefined;
  if (!row) throw new Error("Invoice not found.");
  if (row.document_status !== "pending_approval") {
    throw new Error(`Cannot return invoice in "${row.document_status}" status to draft.`);
  }
  assertSourceMutable(context.sqlite, "sales_invoice", invoiceId, "fiscal", { businessId, userId });
  context.sqlite
    .prepare("UPDATE sales_invoices SET document_status = 'draft', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), invoiceId);
}

export type { BatchActionResult } from "@/modules/shared/batch";
import type { BatchActionResult } from "@/modules/shared/batch";
import { moneyText, getBusinessTodayIso, minorToDecimalString, formatDate } from "@/core/format";
import { documentDiscountInputOf } from "@/modules/accounting/calculations/document-pricing";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { linePartInput } from "@/modules/documents/line-part";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";

export function batchPostInvoices(
  businessId: string,
  userId: string,
  invoiceIds: string[],
  intent: "post" | "submit_approval" = "post",
): BatchActionResult {
  const access = getBusinessAccess(businessId, userId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");
  assertPostDraftPermission(businessId, userId, "sales", intent === "submit_approval" || access.requiresApproval);
  const result: BatchActionResult = {
    successCount: 0,
    postedCount: 0,
    pendingApprovalCount: 0,
    failedCount: 0,
    errors: [],
  };
  // Fiscal numbers are allocated in posting order, so post in a deterministic
  // order: invoice date, then creation time (D1).
  const order = new Map((getBusinessDb(businessId, userId).sqlite.prepare(
    `SELECT id FROM sales_invoices WHERE id IN (${invoiceIds.map(() => "?").join(",") || "''"}) ORDER BY invoice_date, created_at, rowid`,
  ).all(...invoiceIds) as { id: string }[]).map((row, index) => [row.id, index]));
  const orderedIds = [...invoiceIds].sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER));
  for (const id of orderedIds) {
    let invoiceNumber: string | undefined;
    try {
      const record = getInvoice(businessId, userId, id);
      if (!record) {
        result.failedCount++;
        result.errors.push({ id, error: "Invoice not found" });
        continue;
      }
      invoiceNumber = record.invoice.invoiceNumber;
      if (record.invoice.documentStatus === "posted") {
        result.successCount++;
        result.postedCount = (result.postedCount ?? 0) + 1;
        continue;
      }
      if (record.invoice.documentStatus === "void") {
        result.failedCount++;
        result.errors.push({ id, number: invoiceNumber, error: "Cannot post a cancelled invoice" });
        continue;
      }
      const nextStatus = postInvoice(businessId, userId, id, intent);
      result.successCount++;
      if (nextStatus === "pending_approval") {
        result.pendingApprovalCount = (result.pendingApprovalCount ?? 0) + 1;
      } else {
        result.postedCount = (result.postedCount ?? 0) + 1;
      }
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, number: invoiceNumber, error: err instanceof Error ? err.message : "Posting failed" });
    }
  }
  return result;
}

export function batchVoidInvoices(businessId: string, userId: string, invoiceIds: string[]): BatchActionResult {
  assertMutationPermission(businessId, userId, "sales", "delete");
  const result: BatchActionResult = { successCount: 0, failedCount: 0, errors: [] };
  for (const id of invoiceIds) {
    try {
      const record = getInvoice(businessId, userId, id);
      if (!record) {
        result.failedCount++;
        result.errors.push({ id, error: "Invoice not found" });
        continue;
      }
      if (record.invoice.documentStatus === "void") {
        result.successCount++;
        continue;
      }
      if (record.invoice.documentStatus !== "posted") {
        // Voiding never deletes: drafts and pending invoices are removed only by an explicit Delete.
        result.failedCount++;
        result.errors.push({ id, number: record.invoice.invoiceNumber, error: "Only posted invoices can be cancelled. Delete drafts instead." });
        continue;
      }
      // Here nobody is asked whether the customer has the invoice, as the window Cancel does.
      if (wasEmailed(getBusinessDb(businessId, userId).sqlite, id)) throw new Error(`It was emailed to the customer. Cancel ${record.invoice.invoiceNumber} on its own page: it gets a credit note.`);
      voidInvoice(businessId, userId, id);
      result.successCount++;
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, number: (getInvoice(businessId, userId, id)?.invoice.invoiceNumber) || id, error: err instanceof Error ? err.message : "Cancel failed" });
    }
  }
  return result;
}

export function batchDeleteInvoices(businessId: string, userId: string, invoiceIds: string[]): BatchActionResult {
  assertMutationPermission(businessId, userId, "sales", "delete");
  const result: BatchActionResult = { successCount: 0, failedCount: 0, errors: [] };
  for (const id of invoiceIds) {
    try {
      deleteInvoice(businessId, userId, id);
      result.successCount++;
    } catch (err) {
      result.failedCount++;
      result.errors.push({ id, error: err instanceof Error ? err.message : "Delete failed" });
    }
  }
  return result;
}
